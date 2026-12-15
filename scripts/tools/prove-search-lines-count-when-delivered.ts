#!/usr/bin/env bun
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { agentLane, MAIN_LANE, makeOwnerKey, type OwnerKey } from '../../src/engine/run-owner/ownerKey.ts'
import { fileGeneration, holdShownRows, openShownRows, recordSeenLines, seenLinesOf, settleHandedRows, type ShownRows } from '../../src/tools/engines/change-transaction/seenLines.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'holdShownRows, openShownRows and settleHandedRows in src/tools/engines/change-transaction/seenLines.ts hold what a search showed until runToolUse in src/engine/tool-dispatch/toolExecution.ts says what reached its reader'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'search-lines-'))
const LINES = 24
const IDS = 4
const paths = ['a.ts', 'b.ts'].map(name => join(scratch, name))
const owners = [MAIN_LANE, agentLane('mate')].map(lane => makeOwnerKey({ workspace: scratch, sessionId: 'model', lane }))
const generations = new Map<string, string>()
let writes = 0
function write(path: string): void {
  writes++
  writeFileSync(path, `${Array.from({ length: LINES }, (_, i) => `line ${i + 1} of write ${writes}`).join('\n')}\n`)
  generations.set(path, fileGeneration(path)!)
}

function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

type Held = { shown: ShownRows; at: string; counts: boolean }
type Use = { owner: OwnerKey; handle: ReturnType<typeof openShownRows>; held: Held[]; settled: boolean }
type Handed = { request: object; carried: string; earlier: string | null; rows: Array<{ shown: ShownRows; at: string; reach: number }> }

function ledgerLines(owner: OwnerKey, path: string): number[] {
  const generation = generations.get(path)!
  const seen = seenLinesOf(owner, path, generation)
  if (seen === undefined || seen.generation !== generation) return []
  return seen.ranges.flatMap(range => Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i))
}

function rowsShownBy(text: string, rows: readonly string[]): number {
  const sent = text.split('\n')
  let seen = 0
  for (let start = sent.indexOf(rows[0]!); start !== -1; start = sent.indexOf(rows[0]!, start + 1)) {
    let count = 1
    while (count < rows.length && sent[start + count] === rows[count]) count++
    seen = Math.max(seen, count)
  }
  return seen
}

function schedule(seed: number, events: number): string | null {
  const next = random(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  for (const path of paths) write(path)
  const model = new Map<string, Set<number>>(owners.flatMap(owner => paths.map(path => [`${owner} ${path}`, new Set<number>()])))
  const uses = new Map<string, Use>()
  const handed = new Map<string, Handed>()
  const kept = new Map<OwnerKey, Map<string, string>>(owners.map(owner => [owner, new Map()]))
  const requests = new Map<OwnerKey, object>(owners.map(owner => [owner, {}]))
  const views = new Map<OwnerKey, Map<string, string>>(owners.map(owner => [owner, new Map()]))
  const credit = (owner: OwnerKey, path: string, line: number): void => void model.get(`${owner} ${path}`)!.add(line)
  const rowsOf = (use: string, path: string, line: number, tall: boolean): ShownRows => {
    const generation = generations.get(path)!
    return tall
      ? { path, generation, rows: [`${use} ${path}:${line}:1-${line + 1}:9 [node]`, `  line ${line} of write ${writes}`, `  line ${line + 1} of write ${writes}`], lines: [{ row: 1, line }, { row: 2, line: line + 1 }] }
      : { path, generation, rows: [`${use} ${path}:${line}:line ${line} of write ${writes}`], lines: [{ row: 0, line }] }
  }
  const part = (rows: readonly string[]): string[] => {
    const reach = next() < 0.5 ? Math.floor(next() * (rows.length + 1)) : rows.length
    return next() < 0.15 ? rows.slice(1) : rows.slice(0, reach)
  }
  const creditShown = (owner: OwnerKey, shown: ShownRows, at: string, reach: number): void => {
    if (at !== generations.get(shown.path)) return
    for (const { row, line } of shown.lines) if (row < reach) credit(owner, shown.path, line)
  }
  for (let step = 0; step < events; step++) {
    const number = Math.floor(next() * IDS)
    const id = `use-${number}`
    const owner = pick(owners)
    const path = pick(paths)
    const line = 1 + Math.floor(next() * (LINES - 1))
    const kind = next()
    const use = uses.get(`${owner} ${id}`)
    if (kind < 0.14) {
      uses.set(`${owner} ${id}`, { owner, handle: openShownRows(owner, id), held: [], settled: false })
      handed.delete(`${owner} ${id}`)
    } else if (kind < 0.44) {
      const shown = rowsOf(id, path, line, next() < 0.3)
      holdShownRows({ toolUseId: id }, owner, shown)
      use?.held.push({ shown, at: shown.generation, counts: !use.settled })
    } else if (kind < 0.49) {
      const shown = rowsOf(id, path, line, false)
      holdShownRows(next() < 0.5 ? { toolUseId: id, calledByProgram: true } : {}, owner, shown)
      credit(owner, path, line)
    } else if (kind < 0.67) {
      if (use === undefined) continue
      const outside = next() < 0.4
      const text: string[] = ['<persisted-output>']
      const rows: Handed['rows'] = []
      for (const { shown, at, counts } of use.held) {
        const body = part(shown.rows)
        text.push(...body, 'between the rows')
        if (use.settled || !counts || body[0] !== shown.rows[0]) continue
        if (outside) creditShown(use.owner, shown, at, body.length)
        else rows.push({ shown, at, reach: body.length })
      }
      const words = text.join('\n')
      if (outside) use.handle.delivered(() => words)
      else {
        const repeat = next() < 0.3 ? { words: `Identical result: ${id} at step ${step}`, earlier: `use-${(number + 1 + Math.floor(next() * (IDS - 1))) % IDS}` } : null
        if (repeat !== null && next() < 0.6) kept.get(owner)!.set(repeat.earlier, words)
        use.handle.handedOn(() => words, repeat, requests.get(owner)!)
        kept.get(owner)!.set(id, repeat?.words ?? words)
        if (rows.length > 0) handed.set(`${owner} ${id}`, { request: requests.get(owner)!, carried: repeat?.words ?? words, earlier: repeat?.earlier ?? null, rows })
      }
      use.settled = true
    } else if (kind < 0.74) {
      if (use === undefined) continue
      use.handle.close()
      use.settled = true
    } else if (kind < 0.82) {
      const view = new Map<string, string>()
      for (const [each, words] of kept.get(owner)!) {
        const way = next()
        const lines = words.split('\n')
        if (way < 0.35) view.set(each, words)
        else if (way < 0.45) view.set(each, `${words}\n\nwords the request added`)
        else if (way < 0.62) view.set(each, ['<persisted-output>', ...lines.slice(0, Math.floor(next() * (lines.length + 1)))].join('\n'))
        else if (way < 0.75) view.set(each, lines.filter(() => next() >= 0.2).join('\n'))
        else if (way < 0.88) view.set(each, 'The turn was cut before this call answered.')
      }
      requests.set(owner, {})
      views.set(owner, view)
    } else if (kind < 0.9) {
      const request = requests.get(owner)!
      const view = views.get(owner)!
      settleHandedRows(owner, request, ids => new Map([...ids].flatMap(each => (view.has(each) ? [[each, view.get(each)!] as const] : []))))
      for (const [key, waiting] of handed) {
        if (!key.startsWith(`${owner} `) || waiting.request === request) continue
        handed.delete(key)
        const carried = view.get(key.slice(owner.length + 1))
        if (carried === undefined) continue
        if (waiting.earlier !== null && !carried.startsWith(waiting.carried)) continue
        const showing = waiting.earlier === null ? carried : view.get(waiting.earlier) ?? ''
        for (const { shown, at, reach } of waiting.rows) {
          creditShown(owner, shown, at, showing === waiting.carried ? reach : rowsShownBy(showing, shown.rows.slice(0, reach)))
        }
      }
    } else if (kind < 0.96) {
      recordSeenLines(owner, path, generations.get(path)!, line, 1)
      credit(owner, path, line)
    } else {
      write(path)
      for (const each of owners) model.get(`${each} ${path}`)!.clear()
    }
    for (const each of owners) {
      for (const file of paths) {
        const want = [...model.get(`${each} ${file}`)!].sort((a, b) => a - b).join(',')
        const got = ledgerLines(each, file).join(',')
        if (want !== got) return `seed ${seed}, event ${step}: the ledger holds lines [${got}] where what was read or reached its reader is [${want}]`
      }
    }
  }
  for (const use of uses.values()) use.handle.close()
  for (const owner of owners) settleHandedRows(owner, {}, () => new Map())
  return null
}

try {
  const SCHEDULES = 600
  const EVENTS = 120
  const lanes = 4
  if (!isMainThread) {
    const lane = Number(workerData)
    if (!Number.isInteger(lane) || lane < 0 || lane >= lanes) throw new Error('Invalid search schedule partition')
    for (let seed = lane + 1; seed <= SCHEDULES; seed += lanes) {
      const problem = schedule(seed, EVENTS)
      if (problem !== null) throw new Error(problem)
    }
    parentPort!.postMessage(true)
  } else {
    const outcomes = await Promise.all(Array.from({ length: lanes }, (_, lane) => new Promise<string | null>(resolve => {
      const worker = new Worker(import.meta.path, { workerData: lane })
      let finished = false
      worker.once('message', ok => { finished = ok === true })
      worker.once('error', error => resolve(String(error)))
      worker.once('exit', code => resolve(code === 0 && finished ? null : 'partition ' + lane + ' exited ' + code + ' without completing'))
    })))
    const broken = outcomes.find(value => value !== null) ?? null
    check(`in ${SCHEDULES} orders of ${EVENTS} events (calls of two owners that open, reuse an id, hold rows early, late and after their end, are delivered at once or handed on to the turn, whole, in part, without their heading row, as a pointer to an earlier result or not at all, and end; requests that carry each result as it was, with words added after it, cut to its first lines, with lines missing, replaced or not at all, and are answered or replaced before any answer; reads; files that change) a line counts as read exactly when it was read, or a text that reached its reader showed its row while the file was still the one searched`, broken === null, broken ?? '')

    const [owner] = owners
    const [path] = paths
    write(path!)
    const generation = generations.get(path!)!
    const row = (use: string, line: number): ShownRows => ({ path: path!, generation, rows: [`${use}:${line}`], lines: [{ row: 0, line }] })
    const many = openShownRows(owner!, 'many')
    for (let line = 1; line <= 5000; line++) holdShownRows({ toolUseId: 'many' }, owner!, row('many', line))
    many.delivered(() => Array.from({ length: 5000 }, (_, i) => `many:${i + 1}`).join('\n'))
    many.close()
    const counted = seenLinesOf(owner!, path!, generation)?.ranges ?? []
    check('a call holds 4,096 rows at most: of 5,000 delivered the first 4,096 count', counted.length === 1 && counted[0]!.start === 1 && counted[0]!.end === 4096, JSON.stringify(counted))

    write(path!)
    const fresh = generations.get(path!)!
    const first = openShownRows(owner!, 'first')
    const others = Array.from({ length: 1024 }, (_, i) => openShownRows(owner!, `other-${i}`))
    holdShownRows({ toolUseId: 'first' }, owner!, { path: path!, generation: fresh, rows: ['first:3'], lines: [{ row: 0, line: 3 }] })
    holdShownRows({ toolUseId: 'other-1023' }, owner!, { path: path!, generation: fresh, rows: ['last:5'], lines: [{ row: 0, line: 5 }] })
    first.delivered(() => 'first:3')
    others[1023]!.delivered(() => 'last:5')
    first.close()
    for (const other of others) other.close()
    check('1,024 calls at most hold rows at once: the oldest of 1,025 holds none, the newest still counts', ledgerLines(owner!, path!).join(',') === '5', ledgerLines(owner!, path!).join(','))

    write(path!)
    const again = generations.get(path!)!
    const asked = {}
    const dropped = openShownRows(owner!, 'reused')
    holdShownRows({ toolUseId: 'reused' }, owner!, { path: path!, generation: again, rows: ['reused:7'], lines: [{ row: 0, line: 7 }] })
    dropped.handedOn(() => 'reused:7', null, asked)
    dropped.close()
    let worded = 0
    const second = openShownRows(owner!, 'reused')
    second.handedOn(() => {
      worded++
      return 'a call that showed nothing'
    }, null, asked)
    second.close()
    let lookedUp = 0
    settleHandedRows(owner!, {}, ids => {
      lookedUp += ids.size
      return new Map([['reused', 'reused:7']])
    })
    check('an id used again starts with nothing: what an abandoned call of that id showed does not count; and where no row waits, no result is put into words and none is looked up', ledgerLines(owner!, path!).join(',') === '' && worded === 0 && lookedUp === 0, `${ledgerLines(owner!, path!).join(',')} ${worded} ${lookedUp}`)

    write(path!)
    const twice = generations.get(path!)!
    const found = [3, 9].map(line => ({ path: path!, generation: twice, rows: [`a.ts:${line}:line ${line}`], lines: [{ row: 0, line }] }))
    const whole = found.map(each => each.rows[0]!).join('\n')
    const pointer = 'Identical result: the same characters as call earlier'
    const sent = {}
    const earlier = openShownRows(owner!, 'earlier')
    const repeated = openShownRows(owner!, 'repeated')
    for (const each of found) {
      holdShownRows({ toolUseId: 'earlier' }, owner!, each)
      holdShownRows({ toolUseId: 'repeated' }, owner!, each)
    }
    earlier.handedOn(() => whole, null, sent)
    repeated.handedOn(() => whole, { words: pointer, earlier: 'earlier' }, sent)
    earlier.close()
    repeated.close()
    settleHandedRows(owner!, {}, () => new Map([['earlier', `<persisted-output>\n${found[0]!.rows[0]!}`], ['repeated', `${pointer}\n\nwords the request added`]]))
    check('a result answered with a pointer to an earlier one counts by what the request shows of the earlier one: of two identical searches in one message whose first result the request cut to a preview, the line the preview leaves out does not count', ledgerLines(owner!, path!).join(',') === '3', ledgerLines(owner!, path!).join(','))
  }
} finally {
  removeScratch(scratch)
}
if (isMainThread) {
  console.log(`search lines count when delivered: ${failures} failed`)
  process.exit(failures ? 1 : 0)
}
