import { statSync } from 'node:fs'
import { refreshProviderDiscovery } from '../../models/roads/providerDiscovery.js'
import { declaredRouteOf } from '../../models/roads/routeLaw.js'
import { flagEnabled, flagEnv } from '../../platform/substrate/flagRegistry.js'
import { isEnvTruthy } from '../../platform/environment/envUtils.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { concourseWorkersPath, type ConcourseWorkerRecordV1 } from '../concourse-workers/concourseWorkers.js'
import {
  describeWhen,
  dropSaturnSelfWakes,
  holdSaturnFire,
  isSaturnSelfWake,
  markSaturnFired,
  refreshSaturnScheduleAccount,
  rowSaturnTickReceipt,
  saturnHeldRowUsable,
  saturnNextFireMs,
  saturnScheduleRowUsable,
  takeSaturnHeldFires,
  type HeldFireV1,
  type SaturnBirthSpecV1,
  type SaturnFireEnvelopeV1,
  type SaturnScheduleV1,
  type ScheduleAccountV1,
} from './saturn.js'
import { scheduleAccountVerdict, type LiveAccountFactsV1 } from './saturnAccount.js'
import {
  freshLoopFireChainState,
  resolveLoopFireForWorkspace,
  type LoopFireChainStateV1,
} from './loopFire.js'
import {
  holdBoxFire,
  markBoxScheduleFired,
  readBoxSchedules,
  refreshBoxScheduleAccount,
  saturnBoxSchedulesPath,
  spendBoxOneShot,
  takeBoxHeldFires,
} from './saturnBoxSchedules.js'
import { wakeDelayOfSpelling, type SaturnOrigin } from '../../engine/message-shapes/noticeRows.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'


const DEFAULT_SATURN_CATCHUP_WINDOW_MS = 6 * 60 * 60 * 1000

export function saturnCatchupWindowMs(): number {
  if (!flagEnabled('MERCURY_DAEMON_CATCHUP')) return 0
  const raw = flagEnv('MERCURY_DAEMON_CATCHUP_MINUTES')
  const n = parseInt(raw ?? '', 10)
  if (Number.isFinite(n) && n > 0) return n * 60 * 1000
  return DEFAULT_SATURN_CATCHUP_WINDOW_MS
}

export function isSaturnDisabled(): boolean {
  return isEnvTruthy(flagEnv('MERCURY_SATURN_DISABLE'))
}


interface SaturnDeliveryV1 {
  sessionId: string
  workspaceId: string
  prompt: string
  by: string
  clientMessageId: string
  parked: boolean
  origin?: SaturnOrigin
}

interface SaturnFireFactsV1 {
  schedule?: SaturnScheduleV1
  heldAt?: number
  heldReason?: HeldFireV1['reason']
}

function saturnFireOrigin(envelope: SaturnFireEnvelopeV1, nowMs: number, facts: SaturnFireFactsV1): SaturnOrigin {
  const when = facts.schedule?.when
  const spelling = when === undefined ? undefined : (when.spelling ?? describeWhen(when))
  const heldWhy = facts.heldReason === 'parked-queued' ? ('parked' as const) : facts.heldReason === 'rate-limited' ? ('window' as const) : undefined
  return {
    kind: 'saturn',
    fire: wakeDelayOfSpelling(spelling) !== null ? 'wake' : 'cron',
    firedAt: new Date(nowMs).toISOString(),
    scheduleId: envelope.scheduleId,
    ...(facts.schedule?.title !== undefined ? { title: facts.schedule.title } : {}),
    ...(spelling !== undefined ? { spelling } : {}),
    ...(facts.schedule?.note !== undefined ? { reason: facts.schedule.note } : {}),
    ...(facts.heldAt !== undefined ? { heldSince: new Date(facts.heldAt).toISOString() } : {}),
    ...(heldWhy !== undefined ? { heldWhy } : {}),
  }
}

export interface SaturnTickerPortsV1 {
  now(): number
  records(): ConcourseWorkerRecordV1[]
  liveFacts(account: ScheduleAccountV1, sessionId?: string): LiveAccountFactsV1
  deriveAccount(modelKey: string): { ok: true; account: ScheduleAccountV1 } | { ok: false; reason: string; code?: 'unreachable' }
  deliver(d: SaturnDeliveryV1): Promise<{ ok: boolean; detail?: string }>
  birth(spec: SaturnBirthSpecV1, opts: { scheduleId: string; dueAt: number; by: string; owner: string }): Promise<{ ok: boolean; sessionId?: string; detail?: string }>
  screenOpen(): boolean
  rosterChanged?(sessionId: string): void
  dir?: string
}


function saturnDueAtOf(schedule: SaturnScheduleV1): number | null {
  if (schedule.paused === true) return null
  if (schedule.when.kind === 'at') {
    return schedule.lastFiredAt === undefined ? schedule.when.atMs : null
  }
  const anchor = Math.max(schedule.createdAt, schedule.lastFiredAt ?? 0)
  return saturnNextFireMs(schedule.when, anchor)
}

function envelopeOf(schedule: SaturnScheduleV1, dueAt: number): SaturnFireEnvelopeV1 {
  if (schedule.action.kind === 'fire') {
    return {
      scheduleId: schedule.id,
      kind: 'fire',
      dueAt,
      prompt: schedule.action.prompt,
      ...(schedule.action.onParked !== undefined ? { onParked: schedule.action.onParked } : {}),
    }
  }
  return { scheduleId: schedule.id, kind: 'birth', dueAt, birth: schedule.action.birth }
}

function heldReasonOf(state: 'expired' | 'signed-out' | 'unreachable' | 'rate-limited'): HeldFireV1['reason'] {
  return state === 'expired' ? 'sign-in-expired' : state
}

type FireTimeAccountV1 =
  | { kind: 'account'; account: ScheduleAccountV1; movedFromFamily?: string; identityMismatch?: true; fireModelKey: string }
  | { kind: 'no-credential'; reason: string; code?: 'unreachable'; fireModelKey: string }

function identityLabelOf(a: ScheduleAccountV1): string | undefined {
  return a.source === 'oauth' ? (a.identity ?? a.scopeDir) : undefined
}

function identityMismatchOf(captured: ScheduleAccountV1, current: ScheduleAccountV1): boolean {
  if (captured.family !== current.family) return false
  if (captured.source !== current.source) return true
  if (captured.source === 'oauth') {
    if (captured.identity !== undefined && current.identity !== undefined) return captured.identity !== current.identity
    if (captured.scopeDir !== undefined && current.scopeDir !== undefined) return captured.scopeDir !== current.scopeDir
  }
  return false
}

function resolveFireTimeAccount(
  ports: SaturnTickerPortsV1,
  schedule: SaturnScheduleV1,
  sessionModelKey: string | undefined,
): FireTimeAccountV1 {
  const fireModelKey =
    schedule.action.kind === 'birth' || sessionModelKey === undefined ? schedule.modelKey : sessionModelKey
  const derived = ports.deriveAccount(fireModelKey)
  if (!derived.ok) {
    return { kind: 'no-credential', reason: derived.reason, ...(derived.code !== undefined ? { code: derived.code } : {}), fireModelKey }
  }
  return {
    kind: 'account',
    account: derived.account,
    ...(derived.account.family !== schedule.account.family ? { movedFromFamily: schedule.account.family } : {}),
    ...(identityMismatchOf(schedule.account, derived.account) ? { identityMismatch: true as const } : {}),
    fireModelKey,
  }
}

function isParkedRecord(rec: ConcourseWorkerRecordV1): boolean {
  return rec.parkedAt !== undefined || rec.stoppedAt !== undefined
}

const heldLine = (reason: HeldFireV1['reason'], n: number, family?: string): string =>
  reason === 'account-mismatch'
    ? `held: account-mismatch — this schedule was made under a different ${family ?? 'provider'} account; /logins or run-now releases on the current one`
    : reason === 'sign-in-expired'
    ? `held: sign-in expired — /logins releases ${n} held fire${n === 1 ? '' : 's'}`
    : reason === 'signed-out'
      ? `held: signed out — /logins releases ${n} held fire${n === 1 ? '' : 's'}`
      : reason === 'unreachable'
        ? `held: no local server answering — start it (or set MERCURY_LOCAL_BASE_URL); ${n} held fire${n === 1 ? '' : 's'} release when it returns`
        : reason === 'rate-limited'
        ? `held: rate-limited — the window's end releases ${n} held fire${n === 1 ? '' : 's'}`
        : reason === 'parked-queued'
          ? "held for the session's next wake (the schedule's queue arm)"
          : reason === 'admission-refused'
            ? 'held: the admission door refused — retried each tick'
            : 'held'

const reasonClause = (schedule: SaturnScheduleV1 | undefined): string =>
  schedule?.note !== undefined && schedule.note.trim() !== '' ? ` · reason: ${schedule.note.replace(/[\r\n]+/g, ' ').trim()}` : ''


interface SaturnTickReportV1 {
  fired: number
  held: number
  missed: number
  replayed: number
  dropped: number
  pending: number
}

async function tickSaturnOnce(ports: SaturnTickerPortsV1): Promise<SaturnTickReportV1> {
  const report: SaturnTickReportV1 = { fired: 0, held: 0, missed: 0, replayed: 0, dropped: 0, pending: 0 }
  if (isSaturnDisabled()) return report
  const now = ports.now()
  const windowMs = saturnCatchupWindowMs()
  const records = ports.records()
  const box = readBoxSchedules(ports.dir)
  const local = (key: string | undefined): boolean => key !== undefined && declaredRouteOf(key) === 'local'
  if (box.schedules.some(schedule => local(schedule.modelKey)) || records.some(rec =>
    Array.isArray(rec.schedules) && rec.schedules.filter(saturnScheduleRowUsable).some(schedule =>
      local(schedule.action.kind === 'birth' ? schedule.modelKey : rec.modelKey ?? schedule.modelKey)))) {
    await refreshProviderDiscovery('local', { force: true })
  }

  for (const rec of records) {
    const sessionId = rec.sessionId
    const parked = isParkedRecord(rec)
    const movesBefore = report.fired + report.held + report.missed + report.replayed + report.dropped

    const { heldList, scheduleList } = sessionScheduleListsOf(rec, sessionId, report, ports)

    if (heldList.length > 0) {
      const { releasable, refreshOnRelease } = releasableSessionHoldsOf(heldList, scheduleList, rec, sessionId, parked, now, ports)
      if (releasable.length > 0) {
        const taken = takeSaturnHeldFires(sessionId, releasable, ports.dir)
        for (const h of taken) {
          const by = `saturn:${h.scheduleId}`
          let delivered = false
          try {
            if (h.envelope.kind === 'fire' && parked && h.envelope.onParked === 'queue') {
              const banked = holdSaturnFire(sessionId, { scheduleId: h.scheduleId, dueAt: h.dueAt, reason: 'parked-queued', envelope: h.envelope, heldAt: h.heldAt }, ports.dir)
              if (banked === 'held') {
                report.held++
                rowSaturnTickReceipt(rec, by, 'schedule-held', heldLine('parked-queued', 1), {
                  reason: 'parked-queued',
                  scheduleId: h.scheduleId,
                  dueAt: h.dueAt,
                  releasedFrom: h.reason,
                })
              }
              continue
            }
            const rearm = refreshOnRelease.get(`${h.scheduleId}@${h.dueAt}`)
            if (rearm !== undefined) {
              refreshSaturnScheduleAccount(sessionId, h.scheduleId, rearm.account, rearm.modelKey, ports.dir)
            }
            const heldSchedule = scheduleList.find(s => s.id === h.scheduleId)
            const outcome = await replayEnvelope(ports, rec, h.envelope, parked, by, now, {
              schedule: heldSchedule,
              heldAt: h.heldAt,
              heldReason: h.reason,
            })
            if (outcome.ok) {
              delivered = true
              report.replayed++
              markSaturnFired(sessionId, h.scheduleId, now, ports.dir)
              rowSaturnTickReceipt(rec, by, 'schedule-fire', `fired late — held since ${new Date(h.heldAt).toISOString()} (${h.reason})${reasonClause(heldSchedule)}`, {
                outcome: 'fired-late',
                scheduleId: h.scheduleId,
                dueAt: h.dueAt,
                firedAt: now,
                heldMs: now - h.heldAt,
                releasedFrom: h.reason,
                ...(heldSchedule?.note !== undefined ? { note: heldSchedule.note } : {}),
              })
            } else {
              holdSaturnFire(sessionId, { ...h, heldAt: h.heldAt }, ports.dir)
              report.held++
            }
          } catch (error) {
            logForDebugging(`[saturn] session ${sessionId}: held fire ${h.scheduleId} replay threw (${error instanceof Error ? error.message : String(error)}) — ${delivered ? 'delivered; its fired stamp did not land' : 'banked again'}`)
            if (!delivered) {
              try {
                holdSaturnFire(sessionId, { ...h, heldAt: h.heldAt }, ports.dir)
                report.held++
              } catch (bankError) {
                heldFireLost(rec, by, h, bankError)
              }
            }
          }
        }
      }
    }

    const heldAtTickStart = new Set(heldList.map(h => h.scheduleId))
    let heldNowCount = heldList.length
    for (const schedule of scheduleList) {
      if (heldAtTickStart.has(schedule.id)) continue
      const dueAt = saturnDueAtOf(schedule)
      if (dueAt === null || dueAt > now) continue
      const by = `saturn:${schedule.id}`
      const lateMs = now - dueAt

      if (schedule.action.kind === 'birth' && schedule.action.birth.presence === 'screen-present' && !ports.screenOpen()) {
        continue
      }

      if (lateMs > windowMs) {
        const marked = markSaturnFired(sessionId, schedule.id, now, ports.dir)
        report.missed++
        rowSaturnTickReceipt(rec, by, 'schedule-fire', `missed — ~${Math.round(lateMs / 60000)}m late, beyond the ${Math.round(windowMs / 60000)}m catch-up window; not fired${marked === 'spent' ? ' (one-shot spent)' : ' (re-armed forward)'}`, {
          outcome: 'missed-expired',
          scheduleId: schedule.id,
          dueAt,
          lateMs,
          windowMs,
        })
        continue
      }

      const resolved = resolveFireTimeAccount(ports, schedule, rec.modelKey)
      if (resolved.kind === 'no-credential') {
        const missReason = resolved.code === 'unreachable' ? ('unreachable' as const) : ('signed-out' as const)
        const held = holdSaturnFire(sessionId, { scheduleId: schedule.id, dueAt, reason: missReason, envelope: envelopeOf(schedule, dueAt), heldAt: now }, ports.dir)
        if (held === 'held') {
          report.held++
          heldNowCount++
          rowSaturnTickReceipt(rec, by, 'schedule-held', `${heldLine(missReason, heldNowCount)} — ${resolved.reason}`, {
            reason: missReason,
            scheduleId: schedule.id,
            dueAt,
            family: schedule.account.family,
            source: schedule.account.source,
            derivationRefusal: resolved.reason,
          })
        }
        continue
      }
      const fireAccount = resolved.account
      if (resolved.identityMismatch === true) {
        const held = holdSaturnFire(
          sessionId,
          {
            scheduleId: schedule.id,
            dueAt,
            reason: 'account-mismatch',
            envelope: envelopeOf(schedule, dueAt),
            heldAt: now,
            ...(identityLabelOf(fireAccount) !== undefined ? { mismatchIdentity: identityLabelOf(fireAccount) } : {}),
          },
          ports.dir,
        )
        if (held === 'held') {
          report.held++
          heldNowCount++
          rowSaturnTickReceipt(rec, by, 'schedule-held', heldLine('account-mismatch', heldNowCount, fireAccount.family), {
            reason: 'account-mismatch',
            scheduleId: schedule.id,
            dueAt,
            family: fireAccount.family,
            ...(identityLabelOf(schedule.account) !== undefined ? { capturedIdentity: identityLabelOf(schedule.account) } : {}),
            ...(identityLabelOf(fireAccount) !== undefined ? { liveIdentity: identityLabelOf(fireAccount) } : {}),
          })
        }
        continue
      }
      const verdict = scheduleAccountVerdict({ account: fireAccount, nextFireMs: dueAt, nowMs: now, live: ports.liveFacts(fireAccount, sessionId) })
      const holdState =
        verdict.state === 'signed-out' || verdict.state === 'unreachable' || verdict.state === 'expired' || verdict.state === 'rate-limited'
          ? verdict.state
          : verdict.state === 'expiring' && verdict.expiresAt <= now
            ? ('expired' as const)
            : null
      if (holdState !== null) {
        const reason = heldReasonOf(holdState)
        const held = holdSaturnFire(sessionId, { scheduleId: schedule.id, dueAt, reason, envelope: envelopeOf(schedule, dueAt), heldAt: now }, ports.dir)
        if (held === 'held') {
          report.held++
          heldNowCount++
          const n = heldNowCount
          rowSaturnTickReceipt(rec, by, 'schedule-held', heldLine(reason, n), {
            reason,
            scheduleId: schedule.id,
            dueAt,
            family: fireAccount.family,
            source: fireAccount.source,
            ...(verdict.state === 'rate-limited' && verdict.retryAt !== undefined ? { retryAt: verdict.retryAt } : {}),
          })
        } else if (held === 'cap') {
          rowSaturnTickReceipt(rec, by, 'schedule-held', `held-fire cap reached — the due fire of '${schedule.id}' could not be banked (release held fires first)`, {
            reason,
            scheduleId: schedule.id,
            dueAt,
            cap: true,
          })
        }
        continue
      }

      if (schedule.action.kind === 'fire' && parked && (schedule.action.onParked ?? 'wake') === 'queue') {
        const held = holdSaturnFire(sessionId, { scheduleId: schedule.id, dueAt, reason: 'parked-queued', envelope: envelopeOf(schedule, dueAt), heldAt: now }, ports.dir)
        if (held === 'held') {
          report.held++
          heldNowCount++
          rowSaturnTickReceipt(rec, by, 'schedule-held', heldLine('parked-queued', 1), {
            reason: 'parked-queued',
            scheduleId: schedule.id,
            dueAt,
          })
        }
        continue
      }

      const marked = markSaturnFired(sessionId, schedule.id, now, ports.dir)
      if (marked === 'missing') continue
      const effect = await replayEnvelope(ports, rec, envelopeOf(schedule, dueAt), parked, by, now, { schedule })
      settleSessionFire({ report, rec, ports, sessionId, schedule, by, dueAt, now, lateMs, resolved, fireAccount, marked, effect })
    }
    if (report.fired + report.held + report.missed + report.replayed + report.dropped !== movesBefore) ports.rosterChanged?.(sessionId)
  }

  {
    report.pending += box.schedules.length + box.heldFires.length
    if (box.heldFires.length > 0) {
      const { releasable, boxRefreshOnRelease } = releasableBoxHoldsOf(box, now, ports)
      for (const h of takeBoxHeldFires(releasable, ports.dir)) {
        const boxRearm = boxRefreshOnRelease.get(`${h.scheduleId}@${h.dueAt}`)
        if (boxRearm !== undefined) refreshBoxScheduleAccount(h.scheduleId, boxRearm, ports.dir)
        if (h.envelope.kind !== 'birth' || h.envelope.birth === undefined) {
          logForDebugging(`[saturn] box held fire ${h.scheduleId} dropped — its envelope is not a replayable birth`)
          continue
        }
        const by = `saturn:box:${h.scheduleId}`
        markBoxScheduleFired(h.scheduleId, now, ports.dir)
        let landed: { ok: boolean; sessionId?: string; detail?: string }
        try {
          landed = await ports.birth(h.envelope.birth, { scheduleId: h.scheduleId, dueAt: h.dueAt, by, owner: 'box' })
        } catch (error) {
          logForDebugging(`[saturn] box held fire ${h.scheduleId} replay threw (${error instanceof Error ? error.message : String(error)}) — banked again`)
          landed = { ok: false }
        }
        settleBoxHeldReplay(h, landed, box, report, ports)
      }
    }
    const boxHeldAtStart = new Set(box.heldFires.map(h => h.scheduleId))
    for (const schedule of box.schedules) {
      if (boxHeldAtStart.has(schedule.id)) continue
      if (schedule.when.kind === 'at' && schedule.lastFiredAt !== undefined) {
        spendBoxOneShot(schedule.id, ports.dir)
        continue
      }
      const dueAt = saturnDueAtOf(schedule)
      if (dueAt === null || dueAt > now) continue
      const by = `saturn:box:${schedule.id}`
      const lateMs = now - dueAt

      if (schedule.action.kind === 'birth' && schedule.action.birth.presence === 'screen-present' && !ports.screenOpen()) {
        continue
      }
      if (lateMs > windowMs) {
        markBoxScheduleFired(schedule.id, now, ports.dir)
        const spent = spendBoxOneShot(schedule.id, ports.dir)
        report.missed++
        logForDebugging(`[saturn] box schedule ${schedule.id} missed — ~${Math.round(lateMs / 60000)}m late, beyond the ${Math.round(windowMs / 60000)}m window; not fired${spent === 'spent' ? ' (one-shot spent)' : ' (re-armed forward)'}`)
        continue
      }
      const resolvedBox = resolveFireTimeAccount(ports, schedule, undefined)
      if (resolvedBox.kind === 'no-credential') {
        const missReason = resolvedBox.code === 'unreachable' ? ('unreachable' as const) : ('signed-out' as const)
        const held = holdBoxFire({ scheduleId: schedule.id, dueAt, reason: missReason, envelope: envelopeOf(schedule, dueAt), heldAt: now }, ports.dir)
        if (held === 'held') {
          report.held++
          logForDebugging(`[saturn] box schedule ${schedule.id} held (${missReason}) — ${resolvedBox.reason}`)
        }
        continue
      }
      const boxAccount = resolvedBox.account
      if (resolvedBox.identityMismatch === true) {
        holdBoxMismatch(schedule, dueAt, now, boxAccount, report, ports)
        continue
      }
      const verdict = scheduleAccountVerdict({ account: boxAccount, nextFireMs: dueAt, nowMs: now, live: ports.liveFacts(boxAccount) })
      const holdState =
        verdict.state === 'signed-out' || verdict.state === 'unreachable' || verdict.state === 'expired' || verdict.state === 'rate-limited'
          ? verdict.state
          : verdict.state === 'expiring' && verdict.expiresAt <= now
            ? ('expired' as const)
            : null
      if (holdState !== null) {
        const held = holdBoxFire({ scheduleId: schedule.id, dueAt, reason: heldReasonOf(holdState), envelope: envelopeOf(schedule, dueAt), heldAt: now }, ports.dir)
        if (held === 'held') {
          report.held++
          logForDebugging(`[saturn] box schedule ${schedule.id} held (${heldReasonOf(holdState)}) — the release (sign-in, limit end, or the server's return) replays it`)
        }
        continue
      }
      if (schedule.action.kind !== 'birth') continue
      const marked = markBoxScheduleFired(schedule.id, now, ports.dir)
      if (marked === 'missing') continue
      const landed = await ports.birth(schedule.action.birth, { scheduleId: schedule.id, dueAt, by, owner: 'box' })
      settleBoxFire({ report, ports, schedule, dueAt, now, resolvedBox, boxAccount, marked, landed })
    }
  }
  return report
}

function sessionScheduleListsOf(rec: ConcourseWorkerRecordV1, sessionId: string, report: SaturnTickReportV1, ports: SaturnTickerPortsV1) {
  let heldList = Array.isArray(rec.heldFires) ? rec.heldFires.filter(saturnHeldRowUsable) : []
  let scheduleList = Array.isArray(rec.schedules) ? rec.schedules.filter(saturnScheduleRowUsable) : []
  const mangledCount =
    (Array.isArray(rec.heldFires) ? rec.heldFires.length - heldList.length : rec.heldFires !== undefined ? 1 : 0) +
    (Array.isArray(rec.schedules) ? rec.schedules.length - scheduleList.length : rec.schedules !== undefined ? 1 : 0)
  if (mangledCount > 0) {
    logForDebugging(`[saturn] session ${sessionId}: ${mangledCount} mangled schedule/hold entr${mangledCount === 1 ? 'y' : 'ies'} skipped (record surgery?) — healthy rows proceed`)
  }

  if (rec.stoppedAt !== undefined && scheduleList.some(isSaturnSelfWake)) {
    const gone = dropSaturnSelfWakes(sessionId, id => `saturn:${id}`, 'stopped', ports.dir)
    if (gone.dropped.length > 0) {
      report.dropped += gone.dropped.length
      const ids = new Set(gone.dropped)
      scheduleList = scheduleList.filter(s => !ids.has(s.id))
      heldList = heldList.filter(h => !ids.has(h.scheduleId))
      logForDebugging(`[saturn] session ${sessionId}: ${gone.dropped.length} self-paced wake${gone.dropped.length === 1 ? '' : 's'} dropped (${gone.droppedHolds} held) — the session is stopped`)
    }
  }
  report.pending += heldList.length + scheduleList.length
  return { heldList, scheduleList }
}

function releasableSessionHoldsOf(heldList: HeldFireV1[], scheduleList: SaturnScheduleV1[], rec: ConcourseWorkerRecordV1, sessionId: string, parked: boolean, now: number, ports: SaturnTickerPortsV1) {
  const releasable: Array<{ scheduleId: string; dueAt: number }> = []
  const refreshOnRelease = new Map<string, { account: ScheduleAccountV1; modelKey?: string }>()
  for (const h of heldList) {
    if (h.dueAt > now) continue
    const schedule = scheduleList.find(s => s.id === h.scheduleId)
    if (schedule?.paused === true) continue
    if (h.reason === 'parked-queued') {
      if (!parked) releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
      continue
    }
    if (h.reason === 'admission-refused') {
      releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
      continue
    }
    if (schedule === undefined) continue
    const resolvedHold = resolveFireTimeAccount(ports, schedule, rec.modelKey)
    if (resolvedHold.kind === 'no-credential') continue
    const verdict = scheduleAccountVerdict({ account: resolvedHold.account, nextFireMs: now, nowMs: now, live: ports.liveFacts(resolvedHold.account, sessionId) })
    if (verdict.state !== 'ready') continue
    if (h.reason === 'account-mismatch') {
      if (resolvedHold.identityMismatch !== true) {
        releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
      } else if (identityLabelOf(resolvedHold.account) !== h.mismatchIdentity) {
        releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
        refreshOnRelease.set(`${h.scheduleId}@${h.dueAt}`, {
          account: resolvedHold.account,
          ...(schedule.action.kind === 'fire' ? { modelKey: resolvedHold.fireModelKey } : {}),
        })
      }
      continue
    }
    if (resolvedHold.identityMismatch === true) continue
    releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
  }
  return { releasable, refreshOnRelease }
}

interface SessionFireFactsV1 {
  report: SaturnTickReportV1
  rec: ConcourseWorkerRecordV1
  ports: SaturnTickerPortsV1
  sessionId: string
  schedule: SaturnScheduleV1
  by: string
  dueAt: number
  now: number
  lateMs: number
  resolved: Extract<FireTimeAccountV1, { kind: 'account' }>
  fireAccount: ScheduleAccountV1
  marked: ReturnType<typeof markSaturnFired>
  effect: { ok: boolean; sessionId?: string; detail?: string }
}

function settleSessionFire({ report, rec, ports, sessionId, schedule, by, dueAt, now, lateMs, resolved, fireAccount, marked, effect }: SessionFireFactsV1): void {
  if (effect.ok) {
    report.fired++
    const movedClause =
      resolved.movedFromFamily !== undefined
        ? ` — fired on ${fireAccount.family}: the session's model moved after scheduling (was ${resolved.movedFromFamily})`
        : ''
    if (resolved.movedFromFamily !== undefined && marked === 'marked') {
      refreshSaturnScheduleAccount(
        sessionId,
        schedule.id,
        fireAccount,
        schedule.action.kind === 'fire' ? resolved.fireModelKey : undefined,
        ports.dir,
      )
    }
    rowSaturnTickReceipt(rec, by, 'schedule-fire', (lateMs > 60_000 ? `fired ~${Math.round(lateMs / 60000)}m late (${describeWhen(schedule.when)})` : `fired (${describeWhen(schedule.when)})`) + reasonClause(schedule) + movedClause, {
      outcome: lateMs > 60_000 ? 'fired-late' : 'fired',
      scheduleId: schedule.id,
      dueAt,
      firedAt: now,
      lateMs,
      kind: schedule.action.kind,
      ...(schedule.note !== undefined ? { note: schedule.note } : {}),
      ...(resolved.movedFromFamily !== undefined ? { firedOnFamily: fireAccount.family, movedFromFamily: resolved.movedFromFamily } : {}),
      ...(effect.sessionId !== undefined ? { bornSessionId: effect.sessionId } : {}),
    })
  } else if (schedule.action.kind === 'birth') {
    const held = holdSaturnFire(sessionId, { scheduleId: schedule.id, dueAt, reason: 'admission-refused', envelope: envelopeOf(schedule, dueAt), heldAt: now, ...(effect.detail !== undefined ? { detail: effect.detail } : {}) }, ports.dir)
    if (held === 'held') {
      report.held++
      rowSaturnTickReceipt(rec, by, 'schedule-held', `held: the admission refused — ${effect.detail ?? 'no detail'}`, {
        reason: 'admission-refused',
        scheduleId: schedule.id,
        dueAt,
        detail: effect.detail ?? null,
      })
    }
  } else {
    rowSaturnTickReceipt(rec, by, 'schedule-fire', `fire failed — ${effect.detail ?? 'no detail'}`, {
      outcome: 'failed',
      scheduleId: schedule.id,
      dueAt,
      detail: effect.detail ?? null,
    })
  }
}

function heldFireLost(rec: { workspaceId: string; sessionId: string }, by: string, h: HeldFireV1, error: unknown): void {
  const words = error instanceof Error ? error.message : String(error)
  logForDebugging(`[saturn] session ${rec.sessionId}: held fire ${h.scheduleId} could not be banked again: ${words}`)
  rowSaturnTickReceipt(rec, by, 'schedule-fire', `fire failed — held since ${new Date(h.heldAt).toISOString()}, it could not be held again (${words}); not fired`, {
    outcome: 'failed',
    scheduleId: h.scheduleId,
    dueAt: h.dueAt,
    detail: words,
  })
}

function releasableBoxHoldsOf(box: ReturnType<typeof readBoxSchedules>, now: number, ports: SaturnTickerPortsV1) {
  const releasable: Array<{ scheduleId: string; dueAt: number }> = []
  const boxRefreshOnRelease = new Map<string, ScheduleAccountV1>()
  for (const h of box.heldFires) {
    if (h.dueAt > now) continue
    const schedule = box.schedules.find(s => s.id === h.scheduleId)
    if (schedule?.paused === true) continue
    if (h.envelope.birth?.presence === 'screen-present' && !ports.screenOpen()) continue
    if (h.reason === 'admission-refused') {
      releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
      continue
    }
    if (schedule === undefined) continue
    const resolvedHold = resolveFireTimeAccount(ports, schedule, undefined)
    if (resolvedHold.kind === 'no-credential') continue
    const verdict = scheduleAccountVerdict({ account: resolvedHold.account, nextFireMs: now, nowMs: now, live: ports.liveFacts(resolvedHold.account) })
    if (verdict.state !== 'ready') continue
    if (h.reason === 'account-mismatch') {
      if (resolvedHold.identityMismatch !== true) {
        releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
      } else if (identityLabelOf(resolvedHold.account) !== h.mismatchIdentity) {
        releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
        boxRefreshOnRelease.set(`${h.scheduleId}@${h.dueAt}`, resolvedHold.account)
      }
      continue
    }
    if (resolvedHold.identityMismatch === true) continue
    releasable.push({ scheduleId: h.scheduleId, dueAt: h.dueAt })
  }
  return { releasable, boxRefreshOnRelease }
}

function settleBoxHeldReplay(h: HeldFireV1, landed: { ok: boolean; sessionId?: string; detail?: string }, box: ReturnType<typeof readBoxSchedules>, report: SaturnTickReportV1, ports: SaturnTickerPortsV1): void {
  if (landed.ok) {
    report.replayed++
    spendBoxOneShot(h.scheduleId, ports.dir)
    logForDebugging(`[saturn] box birth ${h.scheduleId} landed late (held since ${new Date(h.heldAt).toISOString()}) as ${landed.sessionId ?? '?'}`)
  } else {
    const held = holdBoxFire({ ...h, reason: 'admission-refused', ...(landed.detail !== undefined ? { detail: landed.detail } : {}) }, ports.dir, box.schedules.some(s => s.id === h.scheduleId))
    if (held === 'held') report.held++
  }
}

function holdBoxMismatch(schedule: SaturnScheduleV1, dueAt: number, now: number, boxAccount: ScheduleAccountV1, report: SaturnTickReportV1, ports: SaturnTickerPortsV1): void {
  const held = holdBoxFire(
    {
      scheduleId: schedule.id,
      dueAt,
      reason: 'account-mismatch',
      envelope: envelopeOf(schedule, dueAt),
      heldAt: now,
      ...(identityLabelOf(boxAccount) !== undefined ? { mismatchIdentity: identityLabelOf(boxAccount) } : {}),
    },
    ports.dir,
  )
  if (held === 'held') {
    report.held++
    logForDebugging(`[saturn] box schedule ${schedule.id} held (account-mismatch) — made under a different ${boxAccount.family} account; /logins or run-now releases on the current one`)
  }
}

interface BoxFireFactsV1 {
  report: SaturnTickReportV1
  ports: SaturnTickerPortsV1
  schedule: SaturnScheduleV1
  dueAt: number
  now: number
  resolvedBox: Extract<FireTimeAccountV1, { kind: 'account' }>
  boxAccount: ScheduleAccountV1
  marked: ReturnType<typeof markBoxScheduleFired>
  landed: { ok: boolean; sessionId?: string; detail?: string }
}

function settleBoxFire({ report, ports, schedule, dueAt, now, resolvedBox, boxAccount, marked, landed }: BoxFireFactsV1): void {
  if (landed.ok) {
    report.fired++
    const spent = spendBoxOneShot(schedule.id, ports.dir)
    if (resolvedBox.movedFromFamily !== undefined && marked === 'marked' && spent === 'kept') {
      refreshBoxScheduleAccount(schedule.id, boxAccount, ports.dir)
      logForDebugging(`[saturn] box birth ${schedule.id} fired on ${boxAccount.family} — the model's route moved after scheduling (was ${resolvedBox.movedFromFamily})`)
    }
    logForDebugging(`[saturn] box birth ${schedule.id} fired as ${landed.sessionId ?? '?'}`)
  } else {
    const held = holdBoxFire({ scheduleId: schedule.id, dueAt, reason: 'admission-refused', envelope: envelopeOf(schedule, dueAt), heldAt: now, ...(landed.detail !== undefined ? { detail: landed.detail } : {}) }, ports.dir, true)
    if (held === 'held') {
      report.held++
      logForDebugging(`[saturn] box birth ${schedule.id} refused by the admission (${landed.detail ?? 'no detail'}) — banked, retried each tick`)
    }
  }
}

async function replayEnvelope(
  ports: SaturnTickerPortsV1,
  rec: ConcourseWorkerRecordV1,
  envelope: SaturnFireEnvelopeV1,
  parked: boolean,
  by: string,
  firedAtMs: number,
  facts: SaturnFireFactsV1,
): Promise<{ ok: boolean; sessionId?: string; detail?: string }> {
  if (envelope.kind === 'birth') {
    if (envelope.birth === undefined) return { ok: false, detail: 'malformed envelope: birth without a spec' }
    return ports.birth(envelope.birth, { scheduleId: envelope.scheduleId, dueAt: envelope.dueAt, by, owner: rec.sessionId })
  }
  const prompt = envelope.prompt ?? ''
  if (prompt.length === 0) return { ok: false, detail: 'malformed envelope: fire without a prompt' }
  return ports.deliver({
    sessionId: rec.sessionId,
    workspaceId: rec.workspaceId,
    prompt: resolveLoopFireForWorkspace(prompt, rec.workspaceId, loopChainOf(rec.sessionId)),
    by,
    clientMessageId: `saturn-${rec.sessionId}-${envelope.scheduleId}-${envelope.dueAt}`,
    parked,
    origin: saturnFireOrigin(envelope, firedAtMs, facts),
  })
}

const loopChains = new Map<string, LoopFireChainStateV1>()
function loopChainOf(sessionId: string): LoopFireChainStateV1 {
  let chain = loopChains.get(sessionId)
  if (chain === undefined) {
    chain = freshLoopFireChainState()
    loopChains.set(sessionId, chain)
  }
  return chain
}


const SATURN_TICK_MS = 30_000

export function fileMoveStamp(path: string): string {
  try {
    const st = statSync(path)
    return `${st.ino}:${st.mtimeMs}:${st.size}`
  } catch (error) {
    passedOver(error)
    return 'absent'
  }
}

function saturnStoreStamp(dir?: string): string {
  return `${fileMoveStamp(concourseWorkersPath(dir))}|${fileMoveStamp(saturnBoxSchedulesPath(dir))}`
}

export function startSaturnTicker(ports: SaturnTickerPortsV1, onReport?: (r: SaturnTickReportV1) => void): () => void {
  let running = false
  let stopped = false
  let storeStamp: string | undefined
  let pending = -1
  const timer = startInterval(() => {
    if (running || stopped) return
    const stamp = saturnStoreStamp(ports.dir)
    if (pending === 0 && stamp === storeStamp) return
    storeStamp = stamp
    running = true
    void tickSaturnOnce(ports)
      .then(r => {
        pending = r.pending
        if (onReport && r.fired + r.held + r.missed + r.replayed + r.dropped > 0) onReport(r)
      })
      .catch((error: unknown) => {
        storeStamp = undefined
        logForDebugging(`[saturn] tick failed: ${error instanceof Error ? error.message : String(error)}`, { level: 'error' })
      })
      .finally(() => {
        running = false
      })
  }, SATURN_TICK_MS)
  timer.unref?.()
  return () => {
    stopped = true
    stopInterval(timer)
  }
}
