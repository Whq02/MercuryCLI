#!/usr/bin/env bun
import { normalize } from 'node:path'
import { cloneFileStateCache, createFileStateCacheWithSizeLimit, type FileState, type FileStateCache } from '../../src/platform/files/fileStateCache.ts'

const WHERE = 'set, shown and shownEntries in src/platform/files/fileStateCache.ts: the model view records what the model was shown, and a read through forProgram stands in front of it only for the same version of the file'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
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

type Read = Pick<FileState, 'content' | 'timestamp' | 'offset' | 'limit'>
type Window = { offset: number; limit: number } | null

const PATHS = ['/w/a.ts', '/w/b.ts', '/w/c.ts'].map(file => normalize(file))
const firstFile = PATHS[0]!
const secondFile = PATHS[1]!
const WINDOWS: Window[] = [null, null, { offset: 1, limit: 2 }, { offset: 3, limit: 4 }]
const LINES = 8
const spell = (read: Read | undefined): string => (read === undefined ? 'none' : JSON.stringify([read.content, read.timestamp, read.offset ?? null, read.limit ?? null]))
const textOf = (path: string, version: number): string[] => Array.from({ length: LINES }, (_, i) => `${path} line ${i + 1} of version ${version}`)
function readOf(path: string, version: number, window: Window): Read {
  const lines = textOf(path, version)
  return window === null
    ? { content: `${lines.join('\n')}\n`, timestamp: version * 1000, offset: 0, limit: undefined }
    : { content: lines.slice(window.offset - 1, window.offset - 1 + window.limit).join('\n'), timestamp: version * 1000, offset: window.offset, limit: window.limit }
}
const written = (path: string, version: number): Read => ({ content: `${textOf(path, version).join('\n')}\n`, timestamp: version * 1000, offset: undefined, limit: undefined })
const sameRead = (a: Read | undefined, b: Read): boolean => a !== undefined && spell(a) === spell(b)

const ORDERS = 400
const EVENTS = 120
let behind = 0
let cellOnly = 0
let restores = 0
let clones = 0
let firstFault = ''
for (let order = 0; order < ORDERS && firstFault === ''; order++) {
  const next = random(order + 1)
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  let model: FileStateCache = createFileStateCacheWithSizeLimit(16)
  let program = model.forProgram()
  const version = new Map(PATHS.map(path => [path, 1]))
  const latest = new Map<string, Read>()
  const shown = new Map<string, Read>()
  const shownByModel = new Map(PATHS.map(path => [path, new Set<string>()]))
  const byModel = (path: string, read: Read): void => {
    model.set(path, { ...read })
    latest.set(path, read)
    shown.set(path, read)
    shownByModel.get(path)!.add(spell(read))
  }
  const byProgram = (path: string, read: Read): void => {
    program.set(path, { ...read })
    latest.set(path, read)
    const held = shown.get(path)
    if (sameRead(held, read)) return
    if (held === undefined || held.timestamp !== read.timestamp) shown.delete(path)
  }
  for (let event = 0; event < EVENTS && firstFault === ''; event++) {
    const path = pick(PATHS)
    const kind = Math.floor(next() * 12)
    let did = ''
    if (kind < 3) {
      byModel(path, readOf(path, version.get(path)!, pick(WINDOWS)))
      did = 'the model reads'
    } else if (kind < 6) {
      byProgram(path, readOf(path, version.get(path)!, pick(WINDOWS)))
      did = 'a cell reads'
    } else if (kind === 6) {
      version.set(path, version.get(path)! + 1)
      did = 'the file changes outside'
    } else if (kind === 7) {
      version.set(path, version.get(path)! + 1)
      byModel(path, written(path, version.get(path)!))
      did = 'the model writes'
    } else if (kind === 8) {
      version.set(path, version.get(path)! + 1)
      byProgram(path, written(path, version.get(path)!))
      did = 'a cell writes'
    } else if (kind === 9) {
      model.delete(path)
      latest.delete(path)
      shown.delete(path)
      did = 'the entry is dropped'
    } else if (kind === 10) {
      const rows = [...model.entries()]
      model.clear()
      for (const [key, state] of rows) model.set(key, state)
      restores++
      did = 'every entry is taken out and put back'
    } else {
      model = cloneFileStateCache(model)
      program = model.forProgram()
      clones++
      did = 'the cache is copied'
    }
    const listed = new Map(model.shownEntries())
    for (const each of PATHS) {
      const faults: string[] = []
      for (const [name, view] of [['model view', model], ['cell view', program]] as const) {
        if (spell(view.get(each)) !== spell(latest.get(each))) faults.push(`${name}: the entry is ${spell(view.get(each))}, the last read or write was ${spell(latest.get(each))}`)
        if (spell(view.shown(each)) !== spell(shown.get(each))) faults.push(`${name}: shown is ${spell(view.shown(each))}, the model was last shown ${spell(shown.get(each))}`)
      }
      if (spell(listed.get(each)) !== spell(shown.get(each))) faults.push(`shownEntries lists ${spell(listed.get(each))}, the model was last shown ${spell(shown.get(each))}`)
      const told = model.shown(each)
      if (told !== undefined && !shownByModel.get(each)!.has(spell(told))) faults.push(`shown answers ${spell(told)}, which no read or write of the model ever gave`)
      if (faults.length > 0) firstFault = `order ${order + 1}, event ${event + 1} (${did} ${path}), at ${each}: ${faults.join('; ')}`
      const entry = model.get(each)
      if (entry !== undefined && told === undefined) cellOnly++
      if (entry !== undefined && told !== undefined && spell(entry) !== spell(told)) behind++
    }
  }
}
check(`${ORDERS} orders of ${EVENTS} events on three files (the model and a cell read whole files and windows, the files change outside, both write, entries are dropped, taken out and put back, the cache is copied): after every event each view answers the last read or write, and shown answers what the model was last shown and nothing a cell alone read`, firstFault === '', firstFault)
check('the orders reach the cases that matter: an entry only a cell read, and a cell\'s read standing in front of what the model was shown', cellOnly > 1000 && behind > 1000 && restores > 100 && clones > 100, `cell-only ${cellOnly}, in front ${behind}, put back ${restores}, copied ${clones}`)

{
  const cache = createFileStateCacheWithSizeLimit(4)
  const cellView = cache.forProgram()
  const whole = readOf(firstFile, 1, null)
  cache.set(firstFile, { ...whole })
  cellView.set(firstFile, { ...readOf(firstFile, 1, { offset: 1, limit: 2 }) })
  check('the model reads a file and a cell then reads two lines of the same version: the model is still shown the whole file, and the entry is the cell\'s two lines', spell(cache.shown(firstFile)) === spell(whole) && cache.get(firstFile)?.limit === 2, `${spell(cache.shown(firstFile))} | ${spell(cache.get(firstFile))}`)
  cellView.set(firstFile, { ...readOf(firstFile, 2, null) })
  check('the file changes and the cell reads the new version: nothing stands as shown to the model, so no change of it is told for the cell\'s sake', cache.shown(firstFile) === undefined && cache.shownEntries().length === 0 && cache.get(firstFile)?.timestamp === 2000, `${spell(cache.shown(firstFile))} | ${spell(cache.get(firstFile))}`)
  cellView.set(secondFile, { ...readOf(secondFile, 1, null) })
  cache.set(secondFile, { ...readOf(secondFile, 1, null) })
  cellView.set(secondFile, { ...readOf(secondFile, 1, null) })
  check('a cell reads a file, the model reads it, and the cell reads the same version again: the model is still shown it', spell(cache.shown(secondFile)) === spell(readOf(secondFile, 1, null)), spell(cache.shown(secondFile)))
  const big = 'x'.repeat(1024)
  const small = createFileStateCacheWithSizeLimit(8, 4096)
  small.set(firstFile, { content: big, timestamp: 1000, offset: 0, limit: undefined })
  small.forProgram().set(firstFile, { content: big.slice(1), timestamp: 1000, offset: 2, limit: 1 })
  check('what the model was shown counts toward the cache\'s size while a cell\'s read stands in front of it', small.calculatedSize === 2047, `${small.calculatedSize} bytes held`)
  small.set(secondFile, { content: big, timestamp: 1000, offset: 0, limit: undefined })
  small.forProgram().set(secondFile, { content: big, timestamp: 1000, offset: 0, limit: undefined })
  check('…and a cell\'s read equal to what the model was shown is held once', small.calculatedSize === 2047 + 1024, `${small.calculatedSize} bytes held`)
}

console.log(`the read cache keeps what the model was shown apart from what a cell read: ${failures} failed`)
process.exit(failures ? 1 : 0)
