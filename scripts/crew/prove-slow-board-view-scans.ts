#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'

type Principal = { author: { sessionId: string; agentId: string; executionId: string }; name: string; team?: string }
type Seat = { agent: string; name: string; team?: string; state?: 'running' | 'parked' }
type View = { events: { eventId: string; seq: number; authorName?: string }[]; seats?: Seat[]; teams?: string[]; names?: string[]; duplicateMinutes?: string[]; snapshot: number; omitted: number; chat?: { on: boolean }; peerTurns: number }
type Receipt = { ok: true; eventId: string; seq: number } | { ok: false; reason: string }
type Chat = { on: boolean; filter: { kind: 'all' | 'main' } | { kind: 'team'; team: string } }
type Store = {
  enroll(p: Principal): void
  post(p: Principal, input: Record<string, unknown>, delivery?: 'mirror'): Receipt
  assignTeam(p: Principal, seat: string, team: string): { ok: boolean }
  assignCaptain(p: Principal, team: string, seat: string): { ok: boolean }
  complete(p: Principal, outcome: 'completed' | 'failed' | 'stopped'): { kind: string } | undefined
  boundary(p: Principal, seen: ReadonlySet<string>): unknown
  setChat(next: Chat): void
  view(before?: number, thread?: string, team?: string): View
  close(): void
}
type Board = {
  open(path: string, sessionId: string, now?: () => number): Store
  tail(record: { path: string; sessionId: string }): Pick<Store, 'view' | 'close'>
  page(record: { path: string; sessionId: string }, before?: number, thread?: string, team?: string): View
}
type Sql = {
  exec(sql: string): unknown
  prepare(sql: string): { get(...values: (string | number)[]): Record<string, unknown> | null | undefined; run(...values: (string | number)[]): unknown }
  close(throwOnError?: boolean): void
}
type Asked = [before?: number, thread?: string, team?: string]

const file = fileURLToPath(import.meta.url)
const moduleUrl = process.versions.bun
  ? pathToFileURL(join(dirname((await import('../lib/builtProduct.ts')).builtDist()), 'crew-board.mjs')).href
  : process.argv[2]!
const board = (await import(moduleUrl)) as Board
const sqlite = process.versions.bun ? await import('bun:sqlite') : await import('node:sqlite')
const Connection = ('Database' in sqlite ? sqlite.Database : sqlite.DatabaseSync) as unknown as { new (path: string): Sql; prototype: Sql }
const runtime = process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`

const prepared: { db: Sql; sql: string }[] = []
const prepare = Connection.prototype.prepare
let whenPrepared: ((db: Sql, sql: string) => void) | undefined
Connection.prototype.prepare = function (this: Sql, sql: string) {
  prepared.push({ db: this, sql })
  whenPrepared?.(this, sql)
  return prepare.call(this, sql)
}
const wholeRead = (sql: string): boolean => /\bFROM events\b/.test(sql) && !/LIMIT \d+|MAX\(seq\)/.test(sql)
const scansOf = (db: Sql, run: () => unknown): number => {
  const from = prepared.length
  run()
  return prepared.slice(from).filter(row => row.db === db && wholeRead(row.sql)).length
}
const connectionOf = <T,>(make: () => T): { made: T; db: Sql } => {
  const from = prepared.length
  const made = make()
  return { made, db: prepared[from]!.db }
}

let failures = 0
const check = (label: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${runtime}: ${label}${ok ? '' : ` — ${(JSON.stringify(detail) ?? String(detail)).slice(0, 1200)}`}`)
}

const sessionId = 'view-scans'
const principal = (agentId: string, name: string, executionId = `exec-${agentId}`, team?: string): Principal => ({ author: { sessionId, agentId, executionId }, name, ...(team === undefined ? {} : { team }) })
const main = principal('main', 'main')
const dice = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function world(seed: number) {
  const work = mkdtempSync(join(tmpdir(), 'board-view-scans-'))
  const record = { path: join(work, 'board.sqlite'), sessionId }
  const roll = dice(seed)
  let clock = 1_700_000_000_000
  let inside: (() => void) | undefined
  const now = (): number => {
    clock += Math.floor(roll() * 50_000)
    inside?.()
    return clock
  }
  const lead = connectionOf(() => board.open(record.path, sessionId, now))
  const other = board.open(record.path, sessionId, now)
  const reader = connectionOf(() => board.tail(record))
  const raw = new Connection(record.path)
  raw.exec('PRAGMA busy_timeout = 5000')
  lead.made.enroll(main)
  const fresh = (...asked: Asked): View => board.page(record, ...asked)
  const differing = (asked: Asked): string[] => {
    const wanted = fresh(...asked)
    return [['kept writer', lead.made.view(...asked)] as const, ['kept reader', reader.made.view(...asked)] as const].flatMap(([who, view]) =>
      JSON.stringify(view) === JSON.stringify(wanted) ? [] : [`${who} ${JSON.stringify(asked)}: ${Object.keys(wanted).filter(key => JSON.stringify(view[key as keyof View]) !== JSON.stringify(wanted[key as keyof View])).join(', ')}`])
  }
  const within = (run: () => void): void => { inside = () => { inside = undefined; run() } }
  const close = (): void => {
    for (const each of [lead.made, other, reader.made]) each.close()
    if (process.versions.bun) raw.close(true)
    else raw.close()
    removeScratch(work)
  }
  return { record, roll, lead, other, reader, raw, fresh, differing, within, close }
}

function scenes(): void {
  const { lead, other, reader, raw, fresh, differing, within, close } = world(1)
  const alpha = principal('a-alpha', 'alpha', 'exec-alpha', 'parser')
  try {
    check('the writer and the read-only reader keep temporary storage in memory', [lead.db, reader.db].every(db => Object.values(prepare.call(db, 'PRAGMA temp_store').get() ?? {})[0] === 2))
    lead.made.enroll(alpha)
    for (let n = 0; n < 36; n++) lead.made.post(n % 2 ? alpha : main, { clientOpId: `fill-${n}`, kind: 'result', text: `fill ${n}` })
    const changed = scansOf(lead.db, () => lead.made.view())
    const unchanged = scansOf(lead.db, () => lead.made.view())
    const quiet = scansOf(lead.db, () => { lead.made.boundary(main, new Set()); lead.made.view() })
    check(`a view of a changed board scans its events (${changed} whole reads), the next view of the same board scans none, and a transaction that changes no row keeps them`, changed > 0 && unchanged === 0 && quiet === 0, { changed, unchanged, quiet })
    const paged = scansOf(lead.db, () => { lead.made.view(20); lead.made.view() })
    check('a page of the same board counts its own events and the whole view counts again after it, nothing else is scanned', paged === 2 && differing([20]).length === 0 && differing([]).length === 0, { paged, differing: [...differing([20]), ...differing([])] })

    const own = lead.made.post(principal('a-guest', 'guest'), { clientOpId: 'own', kind: 'notice', text: 'a note on this connection' }, 'mirror')
    const afterOwn = scansOf(lead.db, () => lead.made.view())
    const ownNames = lead.made.view().names
    const outside = other.post(principal('a-visitor', 'visitor'), { clientOpId: 'outside', kind: 'notice', text: 'a note through another connection' }, 'mirror')
    const afterOutside = scansOf(lead.db, () => lead.made.view())
    const readerAfter = scansOf(reader.db, () => reader.made.view())
    check('a row written on this connection and a row written through another connection each bring a whole new scan, to the writer and to the reader', own.ok && outside.ok && afterOwn === changed && afterOutside === changed && readerAfter === changed && ownNames?.includes('guest') === true && ownNames.includes('visitor') === false && lead.made.view().names?.includes('visitor') === true && differing([]).length === 0, { changed, afterOwn, afterOutside, readerAfter, ownNames, differing: differing([]) })

    const before = lead.made.view()
    const seq = before.events[3]!.seq
    raw.prepare("UPDATE events SET record = json_set(record, '$.team', 'rewritten', '$.authorName', 'renamed', '$.createdAt', '2001-01-01T00:00:00.000Z') WHERE seq = ?").run(seq)
    raw.prepare("UPDATE events SET record = json_set(record, '$.createdAt', '2001-01-01T00:00:30.000Z', '$.lifecycle', json('{\"kind\":\"joined\"}')) WHERE seq = ?").run(seq + 1)
    const rewritten = lead.made.view()
    check('records rewritten in place from outside, with no new row and the same last seq, reach teams, names, duplicateMinutes and the count', rewritten.snapshot === before.snapshot && rewritten.teams?.includes('rewritten') === true && before.teams?.includes('rewritten') === false && rewritten.names?.includes('renamed') === true && rewritten.duplicateMinutes?.includes('2001-01-01T00:00') === true && rewritten.omitted === before.omitted - 1 && differing([]).length === 0, { before: [before.snapshot, before.omitted, before.teams], rewritten: [rewritten.snapshot, rewritten.omitted, rewritten.teams], differing: differing([]) })

    const late: string[] = []
    for (let nth = 1; nth <= changed; nth++) {
      let reads = 0
      raw.exec('UPDATE chat_state SET cursor = cursor + 1 WHERE id = 1')
      whenPrepared = (db, sql) => {
        if (db !== lead.db || !wholeRead(sql) || ++reads !== nth) return
        whenPrepared = undefined
        raw.prepare("UPDATE events SET record = json_set(record, '$.team', ?, '$.authorName', ?, '$.createdAt', ?) WHERE seq = ?").run(`late-${nth}`, `late-${nth}`, `2002-01-0${nth}T00:00:00.000Z`, seq)
        raw.prepare("UPDATE events SET record = json_set(record, '$.createdAt', ?, '$.lifecycle.kind', ?) WHERE seq = ?").run(`2002-01-0${nth}T00:00:30.000Z`, nth % 2 ? 'done' : 'joined', seq + 1)
      }
      lead.made.view()
      if (whenPrepared !== undefined) late.push(`no scan number ${nth} was read`)
      whenPrepared = undefined
      late.push(...differing([]).map(line => `landing at scan ${nth}: ${line}`))
    }
    check(`a change that lands while a view is reading its scans is in the next view, at each of the ${changed} places it can land`, late.length === 0 && lead.made.view().teams?.includes(`late-${changed}`) === true, late)

    const unnamed: string[] = []
    const first = prepared.length
    lead.made.view()
    const reads = prepared.slice(first).filter(row => row.db === lead.db).length
    let shown = 0
    for (let nth = 1; nth <= reads; nth++) {
      let at = 0
      const author = `landed-${nth}`
      whenPrepared = db => {
        if (db !== lead.db || ++at !== nth) return
        whenPrepared = undefined
        other.post(principal(`a-landed-${nth}`, author), { clientOpId: `landed-${nth}`, kind: 'notice', text: 'lands between two reads' }, 'mirror')
      }
      const view = lead.made.view()
      if (whenPrepared !== undefined) unnamed.push(`no read number ${nth}`)
      whenPrepared = undefined
      if (view.events.some(event => event.authorName === author)) { shown++; if (view.names?.includes(author) !== true) unnamed.push(`landing at read ${nth} of ${reads}: shown without its author`) }
      unnamed.push(...differing([]).map(line => `landing at read ${nth}: ${line}`))
    }
    check(`a post from a new author landing at any of the ${reads} reads of a kept view is never shown without its author’s name, and is whole in the next view`, unnamed.length === 0 && shown > 0, { shown, unnamed: unnamed.slice(0, 6) })

    const still = lead.made.view()
    raw.prepare('INSERT INTO wake_dispatches VALUES (?, ?, ?)').run('dispatch-outside', 'a-alpha', 'none')
    raw.exec("UPDATE wake_seats SET state = 'parked' WHERE agent = 'a-alpha'")
    raw.exec('UPDATE chat_state SET switched = 0 WHERE id = 1')
    const moved = lead.made.view()
    lead.made.setChat({ on: true, filter: { kind: 'team', team: 'parser' } })
    check('the parts that are not read from events follow at once: peer turns, a seat parked and the chat switched from outside, and the chat set on this connection', moved.peerTurns === still.peerTurns + 1 && moved.seats?.find(seat => seat.agent === 'a-alpha')?.state === 'parked' && still.chat?.on === true && moved.chat?.on === false && lead.made.view().chat?.on === true && differing([]).length === 0, { still: [still.peerTurns, still.chat], moved: [moved.peerTurns, moved.chat], differing: differing([]) })

    let seen: View | undefined
    within(() => { seen = lead.made.view(); throw new Error('the clock stopped') })
    const refused = lead.made.post(principal('a-doomed', 'doomed'), { clientOpId: 'doomed', kind: 'notice', text: 'never lands' }, 'mirror')
    const after = lead.made.view()
    const settled = scansOf(lead.db, () => lead.made.view())
    check('a view read inside a transaction sees its unsettled rows; once that transaction is rolled back no view carries them, and the scans are kept again', !refused.ok && seen?.names?.includes('doomed') === true && after.names?.includes('doomed') === false && fresh().names?.includes('doomed') === false && settled === 0 && differing([]).length === 0, { refused, inside: seen?.names, after: after.names, settled })

    const handed = lead.made.view()
    handed.teams?.push('scribbled')
    handed.names?.splice(0)
    handed.duplicateMinutes?.push('scribbled')
    check('the lists a view hands out are its caller’s: changing them changes no later view', differing([]).length === 0, differing([]))
  } finally {
    close()
  }
}

function orders(seed: number, steps: number): void {
  const { roll, lead, other, raw, differing, within, close } = world(seed)
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(roll() * from.length)]!
  const labels = ['parser', 'transport', 'Docs', 'PARSER', 'ui']
  const seated: Principal[] = []
  const threads: string[] = []
  const asks: string[] = []
  const wrong: string[] = []
  const moved = { teams: new Set<string>(), names: new Set<string>(), duplicateMinutes: new Set<string>(), omitted: new Set<string>(), seats: new Set<string>(), chat: new Set<string>(), peerTurns: new Set<string>() }
  let made = 0
  let checks = 0
  for (let n = 0; n < 34; n++) lead.made.post(main, { clientOpId: `fill-${n}`, kind: 'result', text: `fill ${n}`, threadId: 'fill' })
  threads.push('fill')
  const post = (store: Store): void => {
    const by = pick([main, ...seated])
    const thread = roll() < 0.4 && threads.length ? pick(threads) : `thread-${++made}`
    const answering = roll() < 0.25 && asks.length ? pick(asks) : undefined
    const kind = answering ? 'answer' : pick(['ask', 'result', 'blocker'] as const)
    const receipt = store.post(by, { clientOpId: `post-${++made}`, kind, text: `${roll() < 0.3 && seated.length ? `@${pick(seated).name} ` : ''}post ${made}`, ...(answering ? { replyTo: answering } : { threadId: thread }) })
    if (!receipt.ok) return
    if (!answering) threads.push(thread)
    if (kind === 'ask') asks.push(receipt.eventId)
  }
  const acts: [weight: number, act: () => void][] = [
    [6, () => post(lead.made)],
    [3, () => post(other)],
    [2, () => { const id = `a${++made}`; const seat = principal(id, `seat-${id}`, `exec-${id}`, roll() < 0.7 ? pick(labels) : undefined); try { lead.made.enroll(seat); seated.push(seat) } catch (error) { wrong.push(...(String(error).includes('captain') ? [] : [`enroll: ${String(error)}`])) } }],
    [2, () => { lead.made.post(principal(`g${++made}`, `guest-${made}`), { clientOpId: `note-${made}`, kind: 'notice', text: `note ${made}`, ...(roll() < 0.5 ? { lifecycle: { kind: 'parked', event: 'a reply', result: 'held back' } } : {}) }, 'mirror') }],
    [1, () => { if (seated.length) lead.made.assignTeam(main, pick(seated).name, pick(labels)) }],
    [1, () => { const led = (lead.made.view().seats ?? []).filter(seat => seat.agent !== 'main' && seat.team !== undefined); if (led.length) { const seat = pick(led); lead.made.assignCaptain(main, seat.team!, seat.name) } }],
    [1, () => { if (seated.length) lead.made.complete(pick(seated), pick(['completed', 'failed', 'stopped'] as const)) }],
    [1, () => { if (seated.length) { const at = Math.floor(roll() * seated.length); const next = { ...seated[at]!, author: { ...seated[at]!.author, executionId: `exec-${++made}` } }; try { lead.made.enroll(next); seated[at] = next } catch (error) { wrong.push(`return: ${String(error)}`) } } }],
    [1, () => lead.made.setChat({ on: roll() < 0.5, filter: pick([{ kind: 'all' }, { kind: 'main' }, { kind: 'team', team: pick(labels) }] as const) })],
    [3, () => { const seq = 1 + Math.floor(roll() * lead.made.view().snapshot); const [path, value] = pick([['$.team', pick([...labels, `label-${made}`])], ['$.authorName', `author-${Math.floor(roll() * 6)}`], ['$.createdAt', new Date(1_700_000_000_000 + Math.floor(roll() * 40) * 60_000).toISOString()], ['$.lifecycle.kind', pick(['joined', 'launched', 'done'])]] as const); raw.prepare(`UPDATE events SET record = json_set(record, '${path}', ?) WHERE seq = ?`).run(value, seq) }],
    [2, () => raw.prepare('INSERT INTO wake_dispatches VALUES (?, ?, ?)').run(`dispatch-${++made}`, 'main', 'none')],
    [1, () => { if (seated.length) raw.prepare('UPDATE members SET name = ? WHERE agent = ?').run(`renamed-${++made}`, pick(seated).author.agentId) }],
    [1, () => raw.prepare('DELETE FROM events WHERE seq = ?').run(1 + Math.floor(roll() * lead.made.view().snapshot))],
    [1, () => { within(() => { lead.made.view(); throw new Error('the clock stopped') }); lead.made.post(principal(`d${++made}`, `doomed-${made}`), { clientOpId: `doomed-${made}`, kind: 'notice', text: 'never lands' }, 'mirror') }],
  ]
  const total = acts.reduce((sum, [weight]) => sum + weight, 0)
  try {
    for (let step = 0; step < steps; step++) {
      let at = roll() * total
      acts.find(([weight]) => (at -= weight) < 0)![1]()
      const view = lead.made.view()
      for (const part of Object.keys(moved) as (keyof typeof moved)[]) moved[part].add(JSON.stringify(view[part]))
      const asked: Asked[] = [[], [Math.max(1, view.snapshot - Math.floor(roll() * 40))], ...(threads.length ? [[undefined, pick(threads)] satisfies Asked] : []), ...(view.teams?.length ? [[undefined, undefined, pick(view.teams)] satisfies Asked] : [])]
      for (const each of asked) { checks++; wrong.push(...differing(each).map(line => `step ${step}: ${line}`)) }
    }
    const sizes = Object.fromEntries(Object.entries(moved).map(([part, values]) => [part, values.size]))
    check(`order ${seed}: after each of ${steps} writes, rewrites and rollbacks in a drawn order, ${checks} views of the kept writer and the kept reader equal a fresh reader’s`, wrong.length === 0, wrong.slice(0, 4))
    check(`order ${seed}: the run moved every part of the view (${Object.entries(sizes).map(([part, size]) => `${part} ${size}`).join(', ')})`, Object.values(sizes).every(size => size > 1), sizes)
  } finally {
    close()
  }
}

scenes()
for (const seed of [11, 23, 47]) orders(seed, 70)

if (process.versions.bun) {
  const { nodeBinPath } = await import('../lib/nodeBin.ts')
  const node = spawnSync(nodeBinPath(), [file, moduleUrl], { encoding: 'utf8', windowsHide: true })
  process.stdout.write(node.stdout)
  if (node.status !== 0) { failures++; process.stderr.write(node.stderr || `the Node run exited ${node.status}\n`) }
}
if (failures > 0) {
  console.error(`FAIL prove-slow-board-view-scans (${runtime}): ${failures} failure(s)`)
  process.exit(1)
}
console.log(`PASS prove-slow-board-view-scans (${runtime}): a board's view scans its events once per change and is the fresh view after every change`)
