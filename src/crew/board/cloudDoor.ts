import { randomUUID } from 'node:crypto'
import { withoutRecordHeads } from '../../engine/message-shapes/crewFrames.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import {
  SEAT_NAME_REFUSAL,
  boardLabelKey,
  boardSeatKey,
  checkBoardSeatIdentity,
  type BoardEvent,
  type BoardPost,
  type BoardStore,
  type CloudBoardEvent,
  type CloudDoor,
  type CloudDoorOptions,
  type CloudPostResult,
  type CloudReadResult,
} from './contracts.js'
import { storeContextOf, type StoreContext } from './store/context.js'
import { digest, validTeam } from './store/shared.js'
import { boardNamesSeat, matchesBoardWait } from './waits.js'

export const CLOUD_OP_MAX_BYTES = 65_536
export const CLOUD_TEXT_MAX_BYTES = 8_192
export const CLOUD_ABOUT_MAX_CHARS = 200
export const CLOUD_MENTIONS_MAX = 8
export const CLOUD_ACK_MAX = 32
export const CLOUD_WINDOW_POSTS = 20
export const CLOUD_WINDOW_MS = 10 * 60_000
export const CLOUD_RUN_POSTS = 200
export const CLOUD_WAKE_INTERVAL_MS = 60_000
export const CLOUD_OPS_PER_SECOND = 10
export const CLOUD_OPS_WINDOW_MS = 1_000

export const CLOUD_DOOR_STOPPED = 'This cloud seat was stopped; it can no longer post or read.'
const ADDRESS_REFUSAL = 'A cloud seat posts to main, its captain and its team, or in reply to a post it was sent; nothing was posted.'
const REPLY_REFUSAL = 'replyTo must name a post this seat was sent; nothing was posted.'
const CORRECTS_REFUSAL = 'corrects must name one of this seat’s own posts; nothing was posted.'
const RUN_LIMIT_REFUSAL = 'A cloud seat posts 200 times a run and this run has; nothing was posted. Put what is left in your result.'
const ACK_REFUSAL = 'acknowledge must name posts this seat was sent.'
const RATE_LIMIT_POST = 'Too many board operations per second; nothing was posted. Wait a second and try again.'
const RATE_LIMIT_READ = 'Too many board operations per second. Wait a second and try again.'
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}]/gu
const ALLOWED_POST_FIELDS = new Set(['key', 'kind', 'text', 'mentions', 'about', 'replyTo', 'corrects'])
const ALLOWED_READ_FIELDS = new Set(['acknowledge'])
const ALLOWED_KINDS = new Set<BoardPost['kind']>(['ask', 'answer', 'blocker', 'result', 'correction'])
const MAX_OBJECT_DEPTH = 16
const MAX_ID_CHARS = 160

const folded = (word: string): string => word.replace(/^@/, '').toLowerCase()
const stripCloudControls = (text: string): string => text.replace(CONTROL_CHARS, '')
const cleanFieldName = (name: string): string => stripCloudControls(name).slice(0, 40)
const windowLimitRefusal = (minutes: number): string =>
  `A cloud seat posts 20 times in 10 minutes; nothing was posted. Post again in ${minutes} min, or put it in your result.`

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function measureWithin(value: unknown, budget: { left: number }, depth: number, seen: Set<unknown>): boolean {
  if (budget.left < 0 || depth > MAX_OBJECT_DEPTH) return false
  if (value === null || value === undefined) { budget.left -= 4; return budget.left >= 0 }
  if (typeof value === 'boolean') { budget.left -= 5; return budget.left >= 0 }
  if (typeof value === 'number') { budget.left -= 16; return budget.left >= 0 }
  if (typeof value === 'string') { budget.left -= Buffer.byteLength(value, 'utf8') + 2; return budget.left >= 0 }
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    budget.left -= 2
    for (const item of value) {
      budget.left -= 1
      if (!measureWithin(item, budget, depth + 1, seen)) return false
    }
    return budget.left >= 0
  }
  if (!isPlainObject(value)) return false
  budget.left -= 2
  for (const [k, v] of Object.entries(value)) {
    budget.left -= Buffer.byteLength(k, 'utf8') + 4
    if (!measureWithin(v, budget, depth + 1, seen)) return false
  }
  return budget.left >= 0
}

function parseBoundedObject(raw: unknown, allowEmpty: boolean, suffix: string): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  if (raw === undefined && allowEmpty) return { ok: true, value: {} }
  if (raw instanceof Uint8Array) {
    if (raw.byteLength > CLOUD_OP_MAX_BYTES) return { ok: false, reason: `A cloud board operation is at most 64 KB${suffix}` }
    const text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { return { ok: false, reason: `A cloud board operation must be a JSON object${suffix}` } }
    return isPlainObject(parsed) ? { ok: true, value: parsed } : { ok: false, reason: `A cloud board operation must be a JSON object${suffix}` }
  }
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > CLOUD_OP_MAX_BYTES) return { ok: false, reason: `A cloud board operation is at most 64 KB${suffix}` }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return { ok: false, reason: `A cloud board operation must be a JSON object${suffix}` } }
    return isPlainObject(parsed) ? { ok: true, value: parsed } : { ok: false, reason: `A cloud board operation must be a JSON object${suffix}` }
  }
  if (!isPlainObject(raw)) return { ok: false, reason: `A cloud board operation must be a JSON object${suffix}` }
  if (!measureWithin(raw, { left: CLOUD_OP_MAX_BYTES }, 0, new Set())) return { ok: false, reason: `A cloud board operation is at most 64 KB${suffix}` }
  return { ok: true, value: raw }
}

function defaultSchedule(fn: () => void, ms: number): () => void {
  const timer = startTimeout(fn, Math.max(0, ms))
  timer.unref?.()
  return () => { stopTimeout(timer) }
}

function readEventView(event: BoardEvent): CloudBoardEvent {
  const role: CloudBoardEvent['role'] = event.authorRole ?? (event.author.agentId === 'main' ? 'lead' : 'peer')
  const from = event.authorRole === 'owner' ? 'owner' : (event.authorName ?? event.author.agentId)
  return {
    eventId: event.eventId,
    kind: event.kind,
    from,
    role,
    thread: event.threadId,
    ...(event.replyTo === undefined ? {} : { replyTo: event.replyTo }),
    ...(event.about === undefined ? {} : { about: event.about }),
    text: event.text,
    at: event.createdAt,
  }
}

function seatFailed(ctx: StoreContext, agent: string): boolean {
  const row = ctx.db.prepare('SELECT outcome FROM wake_seats WHERE agent = ?').get(agent)
  return row?.outcome === 'failed'
}

export function openCloudDoor(store: BoardStore, options: CloudDoorOptions): CloudDoor {
  const ctx = storeContextOf(store)
  if (ctx === undefined) throw new Error('This board store cannot open a cloud door.')
  if (ctx.readOnly) throw new Error('This board reader cannot write.')
  if (ctx.isClosed()) throw new Error('The board is closed.')

  const agent = options.agent.trim()
  const rawName = stripCloudControls(options.name).trim()
  const lease = options.lease.trim()
  const cleanTarget = stripCloudControls(options.target).trim()
  const requestedTeam = options.team === undefined ? undefined : stripCloudControls(options.team).trim()

  if (!agent) throw new Error('A cloud seat needs an agent id.')
  if (!lease) throw new Error('A cloud seat needs a lease.')
  if (!cleanTarget) throw new Error('A cloud seat needs a target.')
  checkBoardSeatIdentity(agent, rawName)
  if (boardSeatKey(agent) === 'main') throw new Error('Main is reserved for the lead.')
  if (requestedTeam !== undefined && !validTeam(requestedTeam)) throw new Error('Use a team label of letters, numbers, dots, dashes or underscores; all and general are reserved.')

  const schedule = options.schedule ?? defaultSchedule
  let settledName = rawName
  let settledTeam = requestedTeam
  let pendingHeldDelay: number | undefined

  ctx.transaction(() => {
    const existingMember = ctx.db.prepare('SELECT agent, name, execution, enrolled FROM members WHERE agent = ?').get(agent)
    const existingCloud = ctx.db.prepare('SELECT agent, target, posts_run, next_wake_at FROM cloud_seats WHERE agent = ?').get(agent)
    if (existingMember != null && existingCloud == null) {
      throw new Error('A cloud seat cannot take a local seat’s id.')
    }
    if (existingCloud != null && existingMember != null) {
      const keptName = String(existingMember.name)
      if (boardSeatKey(keptName) !== boardSeatKey(rawName)) {
        throw new Error(`Resuming cloud seat ${agent} must keep its name ${keptName}.`)
      }
      settledName = keptName
      const existingTeam = ctx.teamOf(agent)
      if (requestedTeam !== undefined && existingTeam !== undefined && boardLabelKey(requestedTeam) !== boardLabelKey(existingTeam)) {
        throw new Error(`Resuming cloud seat ${agent} must keep its team ${existingTeam}.`)
      }
      settledTeam = existingTeam ?? (requestedTeam === undefined ? undefined : ctx.canonicalTeam(requestedTeam))
      ctx.db.prepare('UPDATE members SET execution = ?, enrolled = 1 WHERE agent = ?').run(lease, agent)
      ctx.db.prepare('UPDATE seat_state SET active = 1 WHERE agent = ?').run(agent)
      ctx.db.prepare('UPDATE cloud_seats SET target = ? WHERE agent = ?').run(cleanTarget, agent)
      ctx.wakes.enroll(agent, lease)
      if (settledTeam !== undefined && existingTeam === undefined) {
        ctx.db.prepare("INSERT INTO interests VALUES (?, 'membership', ?)").run(agent, settledTeam)
      }
      ctx.db.prepare('DELETE FROM enrollments WHERE agent = ?').run(agent)
      const held = ctx.db.prepare("SELECT 1 FROM deliveries d JOIN events e ON e.id = d.event WHERE e.author = ? AND d.mode = 'mention-held' AND d.state = 'pending' LIMIT 1").get(agent)
      if (held != null) pendingHeldDelay = Math.max(0, Number(existingCloud.next_wake_at) - ctx.now())
      return
    }

    const carries = (other: unknown): boolean => boardSeatKey(String(other)) === boardSeatKey(rawName)
    const heldByMember = ctx.roster().some(row => row.agent !== agent && carries(row.name))
    const heldByReservation = ctx.db.prepare('SELECT agent, name FROM enrollments').all().some(row => row.agent !== agent && carries(row.name))
    if (heldByMember || heldByReservation) {
      throw Object.assign(new Error(`A seat named ${rawName} already holds that name on this board; choose another name for this cloud seat.`), { code: SEAT_NAME_REFUSAL })
    }

    const reservation = ctx.db.prepare('SELECT name, team, captain FROM enrollments WHERE agent = ?').get(agent)
    if (reservation?.captain === 1) throw new Error('A cloud seat cannot be appointed captain.')
    const teamRaw = requestedTeam ?? (reservation && String(reservation.team) ? String(reservation.team) : undefined)
    const team = teamRaw === undefined ? undefined : ctx.canonicalTeam(teamRaw)
    if (reservation == null) ctx.checkEnrollment(agent, team, false)
    settledTeam = team

    ctx.db.prepare('INSERT INTO members (agent, name, execution, enrolled) VALUES (?, ?, ?, 1)').run(agent, rawName, lease)
    ctx.db.prepare('INSERT INTO seat_state (agent, joined, cursor, active) VALUES (?, ?, ?, 1)').run(agent, ctx.latest(), ctx.latest())
    ctx.wakes.enroll(agent, lease)
    if (team !== undefined) ctx.db.prepare("INSERT INTO interests VALUES (?, 'membership', ?)").run(agent, team)
    ctx.db.prepare('INSERT INTO cloud_seats (agent, target, posts_run, next_wake_at, muted_window_until, muted_run) VALUES (?, ?, 0, 0, 0, 0)').run(agent, cleanTarget)
    ctx.db.prepare('DELETE FROM enrollments WHERE agent = ?').run(agent)

    const noticeText = ctx.cloudJoinNoticeText(rawName, cleanTarget)
    const noticeId = `cloud-join:${agent}`
    for (const row of ctx.db.prepare('SELECT agent FROM members WHERE enrolled = 1 AND agent NOT IN (SELECT agent FROM cloud_seats)').all()) {
      ctx.db.prepare('INSERT OR IGNORE INTO cloud_join_notices (agent, recipient, id, text, presented) VALUES (?, ?, ?, ?, 0)').run(agent, String(row.agent), noticeId, noticeText)
    }

    const principal = { author: { sessionId: ctx.sessionId, agentId: agent, executionId: lease }, name: rawName, ...(team === undefined ? {} : { team }) }
    ctx.lifecycleEvent(principal, { kind: 'joined' }, `Joined · cloud · ${cleanTarget}`)
  })
  ctx.publish()

  let closed = false
  let cancelWakeTimer: (() => void) | undefined

  const stopTimer = (): void => {
    if (cancelWakeTimer === undefined) return
    const stop = cancelWakeTimer
    cancelWakeTimer = undefined
    stop()
  }

  const isLive = (): boolean => {
    if (closed || ctx.isClosed()) return false
    try {
      return options.live() === true
    } catch {
      return false
    }
  }

  const leaseMatches = (): boolean => {
    const row = ctx.db.prepare('SELECT enrolled, execution FROM members WHERE agent = ?').get(agent)
    return row != null && Number(row.enrolled) === 1 && String(row.execution) === lease
  }

  const flushHeldWakes = (): void => {
    cancelWakeTimer = undefined
    if (!isLive()) return
    let woke = false
    let rearmMs: number | undefined
    try {
      ctx.transaction(() => {
        if (!leaseMatches()) return
        const row = ctx.db.prepare('SELECT next_wake_at FROM cloud_seats WHERE agent = ?').get(agent)
        if (row == null) return
        const now = ctx.now()
        const nextWakeAt = Number(row.next_wake_at)
        if (now < nextWakeAt) {
          rearmMs = nextWakeAt - now
          return
        }
        const heldDeliveries = ctx.db.prepare("SELECT d.recipient, d.event, e.seq, e.record FROM deliveries d JOIN events e ON e.id = d.event WHERE e.author = ? AND d.mode = 'mention-held' AND d.state = 'pending' AND NOT EXISTS (SELECT 1 FROM seen_events s WHERE s.agent = d.recipient AND s.event = d.event) ORDER BY e.seq").all(agent)
        const heldWakes = ctx.db.prepare('SELECT agent, event, seq, version FROM cloud_held_wakes WHERE cloud_agent = ? ORDER BY seq').all(agent)
        if (heldDeliveries.length === 0 && heldWakes.length === 0) {
          ctx.db.prepare('DELETE FROM cloud_held_wakes WHERE cloud_agent = ?').run(agent)
          return
        }
        const allSeats = ctx.seats()
        const seatById = new Map(allSeats.map(seat => [seat.agent, seat]))
        for (const held of heldDeliveries) {
          const recipient = String(held.recipient)
          const eventId = String(held.event)
          ctx.db.prepare("UPDATE deliveries SET mode = 'mention-wake-body' WHERE recipient = ? AND event = ? AND mode = 'mention-held'").run(recipient, eventId)
          woke = true
          if (recipient !== 'main' && !seatFailed(ctx, recipient)) {
            const seat = seatById.get(recipient)
            if (seat !== undefined && seat.cloud === undefined && seat.state === 'parked') {
              const event = JSON.parse(String(held.record)) as BoardEvent
              const teamForCaptain = seat.captain === true && seat.team !== undefined && (event.addresses ?? []).some(address => boardLabelKey(address.replace(/^@/, '')) === boardLabelKey(seat.team!))
              if (boardNamesSeat(event, seat) || teamForCaptain) {
                ctx.db.prepare('INSERT OR IGNORE INTO wake_events VALUES (?, ?, ?, 0)').run(recipient, eventId, Number(held.seq))
              } else if (seat.wait !== undefined && matchesBoardWait(event, seat.wait, recipient)) {
                ctx.db.prepare('INSERT OR IGNORE INTO wake_events VALUES (?, ?, ?, ?)').run(recipient, eventId, Number(held.seq), seat.wait.version)
              }
            }
          }
        }
        for (const held of heldWakes) {
          const recipient = String(held.agent)
          const eventId = String(held.event)
          const seen = ctx.db.prepare('SELECT 1 FROM seen_events WHERE agent = ? AND event = ?').get(recipient, eventId)
          if (seen == null && !seatFailed(ctx, recipient)) {
            ctx.db.prepare('INSERT OR IGNORE INTO wake_events VALUES (?, ?, ?, ?)').run(recipient, eventId, Number(held.seq), Number(held.version))
            woke = true
          }
        }
        ctx.db.prepare('DELETE FROM cloud_held_wakes WHERE cloud_agent = ?').run(agent)
        if (woke) {
          ctx.db.prepare('UPDATE cloud_seats SET next_wake_at = ? WHERE agent = ?').run(now + CLOUD_WAKE_INTERVAL_MS, agent)
        }
      })
    } catch {
      return
    }
    if (rearmMs !== undefined) armWakeTimer(rearmMs)
    if (woke) ctx.publish()
  }

  const armWakeTimer = (delayMs: number): void => {
    if (closed || cancelWakeTimer !== undefined) return
    cancelWakeTimer = schedule(flushHeldWakes, Math.max(0, delayMs))
  }

  if (pendingHeldDelay !== undefined) armWakeTimer(pendingHeldDelay)

  const unregisterClose = ctx.onStoreClose(() => {
    closed = true
    stopTimer()
  })

  const close = (): void => {
    if (closed) return
    closed = true
    stopTimer()
    unregisterClose()
    if (ctx.isClosed()) return
    try {
      let settled = false
      ctx.transaction(() => {
        if (!leaseMatches()) return
        ctx.db.prepare('UPDATE seat_state SET active = 0 WHERE agent = ?').run(agent)
        ctx.wakes.settle(agent, lease, ctx.latest())
        ctx.db.prepare('DELETE FROM cloud_held_wakes WHERE cloud_agent = ?').run(agent)
        settled = true
      })
      if (settled) ctx.publish()
    } catch (error) {
      passedOver(error)
    }
  }

  const opTimes: number[] = []
  const withinOpRate = (): boolean => {
    const now = ctx.now()
    const cutoff = now - CLOUD_OPS_WINDOW_MS
    while (opTimes.length > 0 && opTimes[0]! <= cutoff) opTimes.shift()
    if (opTimes.length >= CLOUD_OPS_PER_SECOND) return false
    opTimes.push(now)
    return true
  }

  const post = (raw: unknown): CloudPostResult => {
    if (!isLive()) {
      stopTimer()
      return { ok: false, reason: CLOUD_DOOR_STOPPED }
    }
    if (!withinOpRate()) return { ok: false, reason: RATE_LIMIT_POST }
    const parsed = parseBoundedObject(raw, false, '; nothing was posted.')
    if (!parsed.ok) return parsed
    const obj = parsed.value

    const unknownKeys = Object.keys(obj).filter(k => !ALLOWED_POST_FIELDS.has(k))
    if (unknownKeys.length > 0) {
      return { ok: false, reason: `A cloud post does not accept ${unknownKeys.map(cleanFieldName).join(', ')}; nothing was posted.` }
    }

    const key = obj.key
    const kind = obj.kind
    const rawText = obj.text
    const rawMentions = obj.mentions
    const rawAbout = obj.about
    const replyTo = obj.replyTo
    const corrects = obj.corrects

    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
      return { ok: false, reason: 'A cloud post needs a key of 1 to 64 letters, digits, dashes or underscores; nothing was posted.' }
    }
    if (typeof kind !== 'string' || !ALLOWED_KINDS.has(kind as BoardPost['kind'])) {
      return { ok: false, reason: 'A cloud post kind must be ask, answer, blocker, result or correction; nothing was posted.' }
    }
    if (typeof rawText !== 'string') {
      return { ok: false, reason: 'A cloud post needs text; nothing was posted.' }
    }
    if (Buffer.byteLength(rawText, 'utf8') > CLOUD_TEXT_MAX_BYTES) {
      return { ok: false, reason: 'A cloud post text is at most 8 KB; nothing was posted.' }
    }
    const cleanText = withoutRecordHeads(stripCloudControls(rawText))
    if (!cleanText.trim()) {
      return { ok: false, reason: 'A cloud post needs text; nothing was posted.' }
    }

    let cleanAbout: string | undefined
    if (rawAbout !== undefined) {
      if (typeof rawAbout !== 'string') return { ok: false, reason: 'about must be a string; nothing was posted.' }
      const strippedAbout = withoutRecordHeads(stripCloudControls(rawAbout))
      if (Array.from(strippedAbout).length > CLOUD_ABOUT_MAX_CHARS) {
        return { ok: false, reason: `about must be at most ${CLOUD_ABOUT_MAX_CHARS} characters; nothing was posted.` }
      }
      if (strippedAbout.length > 0) cleanAbout = strippedAbout
    }

    let mentionsInput: string[] = []
    if (rawMentions !== undefined) {
      if (!Array.isArray(rawMentions) || rawMentions.length > CLOUD_MENTIONS_MAX || rawMentions.some(item => typeof item !== 'string')) {
        return { ok: false, reason: `A cloud post may carry at most ${CLOUD_MENTIONS_MAX} mentions; nothing was posted.` }
      }
      mentionsInput = rawMentions.map(item => stripCloudControls(item).trim().replace(/^@/, ''))
      if (mentionsInput.some(item => item === '')) {
        return { ok: false, reason: ADDRESS_REFUSAL }
      }
    }

    if (replyTo !== undefined && corrects !== undefined) {
      return { ok: false, reason: 'A cloud post cannot carry both replyTo and corrects; nothing was posted.' }
    }
    if (replyTo !== undefined && (typeof replyTo !== 'string' || replyTo.length === 0 || replyTo.length > MAX_ID_CHARS)) {
      return { ok: false, reason: REPLY_REFUSAL }
    }
    if (corrects !== undefined && (typeof corrects !== 'string' || corrects.length === 0 || corrects.length > MAX_ID_CHARS)) {
      return { ok: false, reason: CORRECTS_REFUSAL }
    }
    if (kind === 'correction' && corrects === undefined) {
      return { ok: false, reason: CORRECTS_REFUSAL }
    }
    if (kind === 'answer' && replyTo === undefined) {
      return { ok: false, reason: REPLY_REFUSAL }
    }

    const clientOpId = `cloud:${lease}:${key}`
    let shouldPublish = false
    let wakeDelay: number | undefined

    const outcome = ctx.transaction((): CloudPostResult => {
      if (!leaseMatches()) return { ok: false, reason: CLOUD_DOOR_STOPPED }

      const prior = ctx.db.prepare('SELECT id, thread FROM events WHERE author = ? AND op = ?').get(agent, clientOpId)
      if (prior != null) {
        return { ok: true, eventId: String(prior.id), thread: String(prior.thread), replay: true }
      }

      let targetEvent: BoardEvent | undefined
      if (corrects !== undefined) {
        const row = ctx.db.prepare('SELECT record FROM events WHERE id = ? AND author = ?').get(corrects, agent)
        if (row == null) return { ok: false, reason: CORRECTS_REFUSAL }
        if (kind !== 'correction') return { ok: false, reason: 'corrects is only for kind correction; nothing was posted.' }
        targetEvent = JSON.parse(String(row.record)) as BoardEvent
      } else if (replyTo !== undefined) {
        const delivered = ctx.db.prepare('SELECT e.record FROM deliveries d JOIN events e ON e.id = d.event WHERE d.recipient = ? AND d.event = ?').get(agent, replyTo)
        if (delivered == null) return { ok: false, reason: REPLY_REFUSAL }
        targetEvent = JSON.parse(String(delivered.record)) as BoardEvent
      }

      const allSeats = ctx.seats()
      const seatById = new Map(allSeats.map(seat => [seat.agent, seat]))
      const team = ctx.teamOf(agent)
      const captain = team === undefined ? undefined : ctx.captainId(team)
      const captainSeat = captain === undefined ? undefined : seatById.get(captain)
      const replyAuthorSeat = replyTo !== undefined && targetEvent !== undefined && targetEvent.authorRole !== 'owner' && targetEvent.author.agentId !== agent
        ? seatById.get(targetEvent.author.agentId)
        : undefined

      const resolved = new Set<string>()
      const addresses: string[] = []
      const seenAddress = new Set<string>()
      const addAddress = (label: string): void => {
        const lowered = label.toLowerCase()
        if (seenAddress.has(lowered)) return
        seenAddress.add(lowered)
        addresses.push(label)
      }

      for (const mention of mentionsInput) {
        const lowered = folded(mention)
        if (lowered === 'all' || lowered === 'owner') return { ok: false, reason: ADDRESS_REFUSAL }
        if (lowered === 'main') {
          resolved.add('main')
          addAddress('main')
          continue
        }
        if (team !== undefined && boardLabelKey(mention) === boardLabelKey(team)) {
          const teamMembers = allSeats.filter(seat => seat.agent !== agent && seat.team !== undefined && boardLabelKey(seat.team) === boardLabelKey(team))
          if (teamMembers.length === 0) return { ok: false, reason: ADDRESS_REFUSAL }
          for (const member of teamMembers) resolved.add(member.agent)
          addAddress(team)
          continue
        }
        if (captainSeat !== undefined && (folded(captainSeat.agent) === lowered || folded(captainSeat.name) === lowered)) {
          resolved.add(captainSeat.agent)
          addAddress(captainSeat.name)
          continue
        }
        if (replyAuthorSeat !== undefined && (folded(replyAuthorSeat.agent) === lowered || folded(replyAuthorSeat.name) === lowered)) {
          resolved.add(replyAuthorSeat.agent)
          addAddress(replyAuthorSeat.name)
          continue
        }
        return { ok: false, reason: ADDRESS_REFUSAL }
      }

      if (replyTo !== undefined && targetEvent !== undefined) {
        const replyTarget = targetEvent.authorRole === 'owner' ? 'main' : targetEvent.author.agentId
        if (replyTarget !== agent && seatById.has(replyTarget)) {
          resolved.add(replyTarget)
          addAddress(replyTarget === 'main' ? 'main' : seatById.get(replyTarget)!.name)
        }
      } else if (corrects !== undefined && targetEvent !== undefined && mentionsInput.length === 0) {
        let origReplyAuthor: string | undefined
        if (targetEvent.replyTo !== undefined) {
          const deliveredOrig = ctx.db.prepare('SELECT e.author FROM deliveries d JOIN events e ON e.id = d.event WHERE d.recipient = ? AND d.event = ?').get(agent, targetEvent.replyTo)
          if (deliveredOrig != null) origReplyAuthor = String(deliveredOrig.author)
        }
        for (const prev of targetEvent.mentions) {
          if (prev === agent || !seatById.has(prev)) continue
          const seat = seatById.get(prev)!
          const allowed = prev === 'main' || prev === captain || (team !== undefined && seat.team !== undefined && boardLabelKey(seat.team) === boardLabelKey(team)) || (origReplyAuthor !== undefined && prev === origReplyAuthor)
          if (allowed) {
            resolved.add(prev)
            addAddress(prev === 'main' ? 'main' : seat.name)
          }
        }
      }

      if (resolved.size === 0) return { ok: false, reason: ADDRESS_REFUSAL }

      const time = ctx.now()
      const cloudRow = ctx.db.prepare('SELECT target, posts_run, next_wake_at, muted_window_until, muted_run FROM cloud_seats WHERE agent = ?').get(agent)!
      const postsRun = Number(cloudRow.posts_run)
      if (postsRun >= CLOUD_RUN_POSTS) {
        if (Number(cloudRow.muted_run) === 0) {
          ctx.db.prepare('UPDATE cloud_seats SET muted_run = 1 WHERE agent = ?').run(agent)
          ctx.db.prepare('INSERT OR IGNORE INTO lead_notices (id, agent, subject, text) VALUES (?, ?, ?, ?)').run(
            `notice:${randomUUID()}`,
            agent,
            `cloud-mute-run:${agent}`,
            `${settledName} has used its 200 posts for this run; its later posts are refused. It is still running.`,
          )
          shouldPublish = true
        }
        return { ok: false, reason: RUN_LIMIT_REFUSAL }
      }

      ctx.db.prepare('DELETE FROM cloud_post_times WHERE agent = ? AND at <= ?').run(agent, time - CLOUD_WINDOW_MS)
      const recent = ctx.db.prepare('SELECT at FROM cloud_post_times WHERE agent = ? ORDER BY at ASC').all(agent)
      if (recent.length >= CLOUD_WINDOW_POSTS) {
        const oldest = Number(recent[0]!.at)
        const resumeAt = oldest + CLOUD_WINDOW_MS
        const waitMin = Math.max(1, Math.ceil((resumeAt - time) / 60_000))
        if (Number(cloudRow.muted_window_until) < resumeAt) {
          ctx.db.prepare('UPDATE cloud_seats SET muted_window_until = ? WHERE agent = ?').run(resumeAt, agent)
          ctx.db.prepare('INSERT OR IGNORE INTO lead_notices (id, agent, subject, text) VALUES (?, ?, ?, ?)').run(
            `notice:${randomUUID()}`,
            agent,
            `cloud-mute-window:${oldest}`,
            `${settledName} reached its post limit (20 in 10 minutes); its posts are refused for ${waitMin} min. It is still running.`,
          )
          shouldPublish = true
        }
        return { ok: false, reason: windowLimitRefusal(waitMin) }
      }

      const resolvedMentions = [...resolved].sort()
      const currentTarget = String(cloudRow.target)
      const threadId = targetEvent?.threadId ?? randomUUID()
      const eventId = randomUUID()
      const postPayload = {
        clientOpId,
        kind: kind as BoardPost['kind'],
        text: cleanText,
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(corrects === undefined ? {} : { corrects }),
        ...(cleanAbout === undefined ? {} : { about: cleanAbout }),
        mentions: addresses,
        relatedTasks: [] as string[],
        files: [] as string[],
        refs: [],
      }
      const event: BoardEvent = {
        ...postPayload,
        addresses,
        mentions: resolvedMentions,
        recipients: allSeats.filter(seat => resolved.has(seat.agent)),
        authorRole: 'cloud',
        target: currentTarget,
        ...(team === undefined ? {} : { team }),
        schema: 1,
        boardId: ctx.boardId,
        waveId: ctx.waveId,
        seq: 0,
        eventId,
        author: { sessionId: ctx.sessionId, agentId: agent, executionId: lease },
        authorName: settledName,
        createdAt: new Date(time).toISOString(),
        payloadDigest: digest(JSON.stringify(postPayload)),
        threadId,
        policyRevision: 1,
      }
      ctx.appendEvent(event)
      ctx.db.prepare('UPDATE cloud_seats SET posts_run = posts_run + 1 WHERE agent = ?').run(agent)
      ctx.db.prepare('INSERT INTO cloud_post_times (agent, at) VALUES (?, ?)').run(agent, time)

      const seatWaiters = new Map<string, number>()
      const addressedWakes = new Map<string, number>()
      const wakeTargets = new Set<string>()
      const deliverySet = new Set<string>(resolvedMentions)

      if (resolved.has('main')) wakeTargets.add('main')

      for (const seat of allSeats) {
        if (seat.agent === agent || seat.agent === 'main' || seat.cloud !== undefined) continue
        const wait = ctx.wakes.wait(seat.agent)
        const isSeatWait = wait !== undefined && wait.predicate.kind === 'seat' && wait.predicate.agent === agent && (!wait.standing || seat.state === 'parked') && matchesBoardWait(event, wait, seat.agent)
        if (isSeatWait) {
          deliverySet.add(seat.agent)
          if (!seatFailed(ctx, seat.agent)) {
            seatWaiters.set(seat.agent, wait.version)
            wakeTargets.add(seat.agent)
          }
          continue
        }
        if (!resolved.has(seat.agent)) continue
        const waitMatches = wait !== undefined && (!wait.standing || seat.state === 'parked') && matchesBoardWait(event, wait, seat.agent)
        const namedParked = seat.state === 'parked' && boardNamesSeat(event, seat)
        const isCaptainAddressed = captain === seat.agent
        if (!seatFailed(ctx, seat.agent) && (waitMatches || namedParked)) {
          addressedWakes.set(seat.agent, waitMatches ? wait.version : 0)
          wakeTargets.add(seat.agent)
        } else if (isCaptainAddressed) {
          wakeTargets.add(seat.agent)
        }
      }

      const nextWakeAt = Number(cloudRow.next_wake_at)
      const holdWake = wakeTargets.size > 0 && time < nextWakeAt
      if (wakeTargets.size > 0 && !holdWake) {
        ctx.db.prepare('UPDATE cloud_seats SET next_wake_at = ? WHERE agent = ?').run(time + CLOUD_WAKE_INTERVAL_MS, agent)
      } else if (holdWake) {
        wakeDelay = nextWakeAt - time
      }

      for (const recipient of deliverySet) {
        const isWake = wakeTargets.has(recipient)
        const mode = isWake ? (holdWake ? 'mention-held' : 'mention-wake-body') : resolved.has(recipient) ? 'mention-body' : 'thread-body'
        ctx.db.prepare('INSERT INTO deliveries (recipient, event, mode) VALUES (?, ?, ?)').run(recipient, eventId, mode)
        const wakeVersion = seatWaiters.get(recipient) ?? addressedWakes.get(recipient)
        if (wakeVersion !== undefined) {
          if (holdWake) {
            ctx.db.prepare('INSERT OR IGNORE INTO cloud_held_wakes (cloud_agent, agent, event, seq, version) VALUES (?, ?, ?, ?, ?)').run(agent, recipient, eventId, event.seq, wakeVersion)
          } else {
            ctx.db.prepare('INSERT OR IGNORE INTO wake_events VALUES (?, ?, ?, ?)').run(recipient, eventId, event.seq, wakeVersion)
          }
        }
      }

      shouldPublish = true
      return { ok: true, eventId, thread: threadId, replay: false }
    })

    if (wakeDelay !== undefined) armWakeTimer(wakeDelay)
    if (shouldPublish) ctx.publish()
    return outcome
  }

  const read = (raw?: unknown): CloudReadResult => {
    if (!isLive()) {
      stopTimer()
      return { ok: false, reason: CLOUD_DOOR_STOPPED }
    }
    if (!withinOpRate()) return { ok: false, reason: RATE_LIMIT_READ }
    const parsed = parseBoundedObject(raw, true, '.')
    if (!parsed.ok) return parsed
    const obj = parsed.value

    const unknownKeys = Object.keys(obj).filter(k => !ALLOWED_READ_FIELDS.has(k))
    if (unknownKeys.length > 0) {
      return { ok: false, reason: `A cloud read accepts acknowledge only, not ${unknownKeys.map(cleanFieldName).join(', ')}.` }
    }

    let ackIds: string[] = []
    if (obj.acknowledge !== undefined) {
      if (!Array.isArray(obj.acknowledge) || obj.acknowledge.length > CLOUD_ACK_MAX || obj.acknowledge.some(id => typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_CHARS)) {
        return { ok: false, reason: ACK_REFUSAL }
      }
      ackIds = [...new Set(obj.acknowledge as string[])]
    }

    if (!leaseMatches()) return { ok: false, reason: CLOUD_DOOR_STOPPED }

    const pendingToAck: string[] = []
    for (const id of ackIds) {
      const delivery = ctx.db.prepare('SELECT state FROM deliveries WHERE recipient = ? AND event = ?').get(agent, id)
      if (delivery == null) return { ok: false, reason: ACK_REFUSAL }
      if (String(delivery.state) !== 'acknowledged') pendingToAck.push(id)
    }

    let acknowledged = 0
    if (pendingToAck.length > 0) {
      let stoppedDuringAck = false
      ctx.transaction(() => {
        if (!leaseMatches()) { stoppedDuringAck = true; return }
        for (const id of pendingToAck) {
          const delivery = ctx.db.prepare('SELECT state FROM deliveries WHERE recipient = ? AND event = ?').get(agent, id)
          if (delivery != null && String(delivery.state) !== 'acknowledged') {
            ctx.db.prepare("UPDATE deliveries SET state = 'acknowledged' WHERE recipient = ? AND event = ?").run(agent, id)
            ctx.markSeen(agent, id)
            acknowledged += 1
          }
        }
      })
      if (stoppedDuringAck) return { ok: false, reason: CLOUD_DOOR_STOPPED }
      if (acknowledged > 0) ctx.publish()
    }

    const rows = ctx.db.prepare("SELECT e.record FROM deliveries d JOIN events e ON e.id = d.event WHERE d.recipient = ? AND d.state != 'acknowledged' AND NOT EXISTS (SELECT 1 FROM mirror_events m WHERE m.event = e.id) ORDER BY e.seq ASC").all(agent)
    const count = Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM deliveries WHERE recipient = ?').get(agent)!.n)
    const items = rows.map(row => readEventView(JSON.parse(String(row.record)) as BoardEvent))
    return { ok: true, count, events: items, ...(acknowledged > 0 ? { acknowledged } : {}) }
  }

  return {
    agent,
    name: settledName,
    ...(settledTeam === undefined ? {} : { team: settledTeam }),
    lease,
    target: cleanTarget,
    post,
    read,
    close,
  }
}
