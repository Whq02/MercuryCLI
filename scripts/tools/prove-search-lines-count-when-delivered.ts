#!/usr/bin/env bun
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentLane, MAIN_LANE, makeOwnerKey, type OwnerKey } from '../../src/engine/run-owner/ownerKey.ts'
import { fileGeneration, holdShownRows, openShownRows, recordSeenLines, seenLinesOf, type ShownRows } from '../../src/tools/engines/change-transaction/seenLines.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'holdShownRows and openShownRows in src/tools/engines/change-transaction/seenLines.ts hold what a search showed until runToolUse in src/engine/tool-dispatch/toolExecution.ts says what was delivered'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'search-lines-'))
const LINES = 24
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

function ledgerLines(owner: OwnerKey, path: string): number[] {
  const generation = generations.get(path)!
  const seen = seenLinesOf(owner, path, generation)
  if (seen === undefined || seen.generation !== generation) return []
  return seen.ranges.flatMap(range => Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i))
}

function schedule(seed: number, events: number): string | null {
  const next = random(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  for (const path of paths) write(path)
  const model = new Map<string, Set<number>>(owners.flatMap(owner => paths.map(path => [`${owner} ${path}`, new Set<number>()])))
  const uses = new Map<string, Use>()
  const credit = (owner: OwnerKey, path: string, line: number): void => void model.get(`${owner} ${path}`)!.add(line)
  const rowsOf = (use: string, path: string, line: number, tall: boolean): ShownRows => {
    const generation = generations.get(path)!
    return tall
      ? { path, generation, rows: [`${use} ${path}:${line}:1-${line + 1}:9 [node]`, `  line ${line} of write ${writes}`, `  line ${line + 1} of write ${writes}`], lines: [{ row: 1, line }, { row: 2, line: line + 1 }] }
      : { path, generation, rows: [`${use} ${path}:${line}:line ${line} of write ${writes}`], lines: [{ row: 0, line }] }
  }
  let step = 0
  for (; step < events; step++) {
    const id = `use-${Math.floor(next() * 4)}`
    const owner = pick(owners)
    const path = pick(paths)
    const line = 1 + Math.floor(next() * (LINES - 1))
    const kind = next()
    const use = uses.get(`${owner} ${id}`)
    if (kind < 0.16) {
      uses.set(`${owner} ${id}`, { owner, handle: openShownRows(owner, id), held: [], settled: false })
    } else if (kind < 0.52) {
      const shown = rowsOf(id, path, line, next() < 0.3)
      holdShownRows({ toolUseId: id }, owner, shown)
      use?.held.push({ shown, at: shown.generation, counts: !use.settled })
    } else if (kind < 0.58) {
      const shown = rowsOf(id, path, line, false)
      holdShownRows(next() < 0.5 ? { toolUseId: id, calledByProgram: true } : {}, owner, shown)
      credit(owner, path, line)
    } else if (kind < 0.74) {
      if (use === undefined) continue
      const text: string[] = ['<persisted-output>']
      for (const { shown, at, counts } of use.held) {
        const reach = next() < 0.5 ? Math.floor(next() * (shown.rows.length + 1)) : shown.rows.length
        const body = next() < 0.15 ? shown.rows.slice(1) : shown.rows.slice(0, reach)
        text.push(...body, 'between the rows')
        if (use.settled || !counts || body[0] !== shown.rows[0] || at !== generations.get(shown.path)) continue
        for (const { row, line: seen } of shown.lines) if (row < body.length) credit(use.owner, shown.path, seen)
      }
      use.handle.delivered(text.join('\n'))
      use.settled = true
    } else if (kind < 0.84) {
      if (use === undefined) continue
      use.handle.close()
      use.settled = true
    } else if (kind < 0.94) {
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
        if (want !== got) return `seed ${seed}, event ${step}: the ledger holds lines [${got}] where what was read or delivered is [${want}]`
      }
    }
  }
  for (const use of uses.values()) use.handle.close()
  return null
}

try {
  const SCHEDULES = 400
  const EVENTS = 80
  let broken: string | null = null
  for (let seed = 1; seed <= SCHEDULES && broken === null; seed++) broken = schedule(seed, EVENTS)
  check(`in ${SCHEDULES} orders of ${EVENTS} events (calls of two owners that open, hold rows early, late and after their end, are delivered whole, in part, without their heading row or not at all, and end; reads; files that change) a line counts as read exactly when it was read, or a delivered text showed its row while the file was still the one searched`, broken === null, broken ?? '')

  const [owner] = owners
  const [path] = paths
  write(path!)
  const generation = generations.get(path!)!
  const row = (use: string, line: number): ShownRows => ({ path: path!, generation, rows: [`${use}:${line}`], lines: [{ row: 0, line }] })
  const many = openShownRows(owner!, 'many')
  for (let line = 1; line <= 5000; line++) holdShownRows({ toolUseId: 'many' }, owner!, row('many', line))
  many.delivered(Array.from({ length: 5000 }, (_, i) => `many:${i + 1}`).join('\n'))
  many.close()
  const counted = seenLinesOf(owner!, path!, generation)?.ranges ?? []
  check('a call holds 4,096 rows at most: of 5,000 delivered the first 4,096 count', counted.length === 1 && counted[0]!.start === 1 && counted[0]!.end === 4096, JSON.stringify(counted))

  write(path!)
  const fresh = generations.get(path!)!
  const first = openShownRows(owner!, 'first')
  const others = Array.from({ length: 1024 }, (_, i) => openShownRows(owner!, `other-${i}`))
  holdShownRows({ toolUseId: 'first' }, owner!, { path: path!, generation: fresh, rows: ['first:3'], lines: [{ row: 0, line: 3 }] })
  holdShownRows({ toolUseId: 'other-1023' }, owner!, { path: path!, generation: fresh, rows: ['last:5'], lines: [{ row: 0, line: 5 }] })
  first.delivered('first:3')
  others[1023]!.delivered('last:5')
  first.close()
  for (const other of others) other.close()
  check('1,024 calls at most hold rows at once: the oldest of 1,025 holds none, the newest still counts', ledgerLines(owner!, path!).join(',') === '5', ledgerLines(owner!, path!).join(','))
} finally {
  removeScratch(scratch)
}
console.log(`search lines count when delivered: ${failures} failed`)
process.exit(failures ? 1 : 0)
