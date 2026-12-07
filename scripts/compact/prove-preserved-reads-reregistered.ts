#!/usr/bin/env bun
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = join(process.env.TMPDIR ?? '/tmp', `preserved-reads-${process.pid}`)
delete process.env.NODE_ENV
const SRC = process.env.PROVE_SRC ?? join(import.meta.dir, '../../src')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const RESTORE_OWNER = 'restorePreservedReads in src/engine/compaction/fold/foldAttachments.ts, re-exported by src/engine/compaction/foldConversation.ts'

const compact = await import(join(SRC, 'engine/compaction/foldConversation.ts'))
const { createFileStateCacheWithSizeLimit } = await import(join(SRC, 'platform/files/fileStateCache.ts'))
const { createAssistantMessage, createUserMessage } = await import(join(SRC, 'engine/messages/messages.ts'))
const { FILE_UNCHANGED_STUB } = await import(join(SRC, 'tools/kit/names/read.ts'))

type Entry = { content: string; timestamp: number; offset: number | undefined; limit: number | undefined }
const restore = compact.restorePreservedReads as
  | ((context: unknown, ledger: Array<[string, Entry]>, preserved: unknown[]) => string[])
  | undefined
check('the restore owner is exported', typeof restore === 'function', 'export ' + RESTORE_OWNER)

const readUse = (id: string, file_path: string): unknown =>
  createAssistantMessage({ content: [{ type: 'tool_use', id, name: 'Read', input: { file_path } }] as never })
const readResult = (tool_use_id: string, text: string): unknown =>
  createUserMessage({ content: [{ type: 'tool_result', tool_use_id, content: text }] as never })

const A = '/rig/src/a.ts'
const B = '/rig/src/b.ts'
const C = '/rig/src/c.ts'
const D = '/rig/src/d.ts'
const ledger: Array<[string, Entry]> = [
  [A, { content: 'alpha', timestamp: 111, offset: 0, limit: undefined }],
  [B, { content: 'bravo', timestamp: 222, offset: 5, limit: 3 }],
  [C, { content: 'charlie', timestamp: 333, offset: 0, limit: undefined }],
  [D, { content: 'delta', timestamp: 444, offset: 0, limit: undefined }],
]
const preserved = [
  readUse('t-a', A),
  readResult('t-a', 'alpha'),
  readUse('t-b', B),
  readResult('t-b', 'bravo'),
  readUse('t-d', D),
  readResult('t-d', FILE_UNCHANGED_STUB as string),
]
const readFileState = createFileStateCacheWithSizeLimit(100) as Map<string, Entry>
const context = { readFileState } as unknown

console.log('L1 a preserved read comes back whole')
const restored = restore?.(context, ledger, preserved) ?? []
check('the full read is re-registered', readFileState.get(A)?.content === 'alpha' && readFileState.get(A)?.timestamp === 111, JSON.stringify(readFileState.get(A)) + ' | ' + RESTORE_OWNER + ' must put the ledger entry of a preserved Read back into readFileState')
check('…as a FULL read (offset 0, no limit)', readFileState.get(A)?.offset === 0 && readFileState.get(A)?.limit === undefined, JSON.stringify(readFileState.get(A)) + ' | ' + RESTORE_OWNER + ' must keep offset 0 and no limit for a full read')
check('the partial read is re-registered with its window intact', readFileState.get(B)?.offset === 5 && readFileState.get(B)?.limit === 3, JSON.stringify(readFileState.get(B)) + ' | ' + RESTORE_OWNER + ' must keep the offset and limit of a partial read')
check('the restore names what it restored', restored.length === 2 && restored.includes(A) && restored.includes(B), restored.join(',') + ' | ' + RESTORE_OWNER + ' must return the paths it re-registered, here the two preserved reads a.ts and b.ts')

console.log('L2 a read the tail does not preserve is left to the re-attachment road')
check('c.ts is not re-registered here', readFileState.get(C) === undefined, RESTORE_OWNER + ' must restore only files whose Read is in the preserved tail')

console.log('L3 an unchanged-file stub is not a preserved read')
check('d.ts (its content compacted away) is not re-registered here', readFileState.get(D) === undefined, RESTORE_OWNER + ' must skip a preserved Read whose result is the unchanged-file stub (FILE_UNCHANGED_STUB)')

const OWNER = 'prepareFoldContext().commit in src/engine/compaction/foldTransaction.ts'

const { prepareFoldContext, oldestFirstReads } = await import(join(SRC, 'engine/compaction/foldTransaction.ts'))
const { snapshotAndClearReadState } = await import(join(SRC, 'engine/compaction/fold/foldAttachments.ts'))
const { APIUserAbortError } = await import(join(SRC, 'engine/request-parts/sdkErrors.ts'))

type State = { content: string; timestamp: number; offset: number | undefined; limit: number | undefined }
type Cache = ReturnType<typeof createFileStateCacheWithSizeLimit>
const state = (content: string, timestamp = 1): State => ({ content, timestamp, offset: 0, limit: undefined })
const order = (cache: Cache): string => oldestFirstReads(cache).map(([path]) => path).join(' ')
const contextOf = (readFileState: Cache, sets: Partial<Record<'loadedNestedMemoryPaths' | 'nestedMemoryAttachmentTriggers' | 'dynamicSkillDirTriggers' | 'discoveredSkillNames', Set<string>>> = {}) =>
  ({ readFileState, abortController: new AbortController(), ...sets }) as never

console.log('L4 a fold that changes nothing keeps the eviction order')
{
  const reads = createFileStateCacheWithSizeLimit(2)
  reads.set('/w/a', state('a'))
  reads.set('/w/b', state('b'))
  const tx = prepareFoldContext(contextOf(reads))
  tx.commit()
  check('the oldest read is still the oldest', order(reads) === '/w/a /w/b', `${order(reads)} | ${OWNER} must leave entries the fold did not touch where they stand`)
  reads.set('/w/c', state('c'))
  check('the next read evicts the oldest file, not the newest', order(reads) === '/w/b /w/c', `${order(reads)} | ${OWNER} inverted recency: the most recent file was evicted first`)
}

console.log('L5 a read that lands while the fold runs survives the commit')
{
  const reads = createFileStateCacheWithSizeLimit(20)
  reads.set('/w/a', state('a'))
  const tx = prepareFoldContext(contextOf(reads))
  tx.context.readFileState.clear()
  const late = state('late')
  reads.set('/w/late', late)
  const reread = state('a again', 2)
  reads.set('/w/a', reread)
  tx.commit()
  check('a file first read during the fold is kept', reads.get('/w/late') === late, `${order(reads)} | ${OWNER} must not clear reads the fold never saw`)
  check('a file re-read during the fold keeps the newer read', reads.get('/w/a') === reread, `${OWNER} must drop only the entry the fold saw, never a newer one`)
}

console.log('L6 with no concurrent read the context holds exactly the staged order')
{
  const reads = createFileStateCacheWithSizeLimit(20)
  for (const name of ['a', 'b', 'c', 'd', 'e']) reads.set(`/w/${name}`, state(name))
  const tx = prepareFoldContext(contextOf(reads))
  const staged = tx.context.readFileState
  const ledger = oldestFirstReads(staged)
  staged.clear()
  staged.set('/w/fresh', state('fresh', 9))
  staged.set(ledger[3]![0], ledger[3]![1])
  staged.set(ledger[1]![0], ledger[1]![1])
  const before = reads
  tx.commit()
  check('the same cache object is still the context cache', before === reads && order(reads) === order(staged), `${order(reads)} vs ${order(staged)} | ${OWNER} must publish the staged recency order`)
  check('every staged state is the published state', oldestFirstReads(staged).every(([path, held]) => reads.get(path) === held), OWNER + ' must publish the staged entries by identity')
}

console.log('L7 the fold keeps preserved reads in their recency order')
{
  const reads = createFileStateCacheWithSizeLimit(3)
  for (const name of ['a', 'b', 'c']) reads.set(`/w/${name}`, state(name))
  const tx = prepareFoldContext(contextOf(reads, { loadedNestedMemoryPaths: new Set<string>() }))
  const ledger = oldestFirstReads(tx.context.readFileState)
  snapshotAndClearReadState(tx.context)
  const preserved = ['a', 'b', 'c'].flatMap(name => [readUse(`t-${name}`, `/w/${name}`), readResult(`t-${name}`, name)])
  restore?.(tx.context, ledger, preserved)
  tx.commit()
  check('preserved reads stand oldest-first as before the fold', order(reads) === '/w/a /w/b /w/c', `${order(reads)} | restorePreservedReads must be fed oldestFirstReads() so re-registering keeps recency`)
  reads.set('/w/d', state('d'))
  check('the next read evicts the oldest preserved file', order(reads) === '/w/b /w/c /w/d', order(reads))
}

console.log('L8 a concurrent delete or rewrite beats a kept entry, a fresh fold read beats both')
{
  const reads = createFileStateCacheWithSizeLimit(20)
  for (const name of ['a', 'b', 'c']) reads.set(`/w/${name}`, state(name))
  const tx = prepareFoldContext(contextOf(reads))
  const staged = tx.context.readFileState
  const ledger = oldestFirstReads(staged)
  staged.clear()
  for (const [path, held] of ledger) staged.set(path, held)
  const fresh = state('c from the fold', 5)
  staged.set('/w/c', fresh)
  reads.delete('/w/a')
  const newer = state('b rewritten', 3)
  reads.set('/w/b', newer)
  tx.commit()
  check('an entry deleted during the fold stays deleted', !reads.has('/w/a'), `${order(reads)} | ${OWNER} must not resurrect an invalidated read from the fold ledger`)
  check('an entry rewritten during the fold keeps the rewrite', reads.get('/w/b') === newer, OWNER + ' must not put a stale ledger state over a newer read')
  check('a file the fold read afresh carries the fold state', reads.get('/w/c') === fresh, OWNER + ' must publish what the fold re-read')
}

console.log('L9 the staged sets merge by difference')
{
  const reads = createFileStateCacheWithSizeLimit(20)
  const nested = new Set(['kept', 'dropped'])
  const skills = new Set(['old'])
  const tx = prepareFoldContext(contextOf(reads, { loadedNestedMemoryPaths: nested, discoveredSkillNames: skills }))
  tx.context.loadedNestedMemoryPaths!.delete('dropped')
  tx.context.loadedNestedMemoryPaths!.add('staged')
  nested.add('concurrent')
  skills.add('found during fold')
  tx.commit()
  check('a path added during the fold is kept', nested.has('concurrent') && skills.has('found during fold'), [...nested].join(',') + ' | ' + OWNER + ' must not clear a set and refill it from the staged copy')
  check('the fold removal and addition both land', !nested.has('dropped') && nested.has('staged') && nested.has('kept'), [...nested].join(','))
}

console.log('L10 a cancelled fold publishes nothing')
{
  const reads = createFileStateCacheWithSizeLimit(20)
  reads.set('/w/a', state('a'))
  const context = contextOf(reads) as { abortController: AbortController }
  const tx = prepareFoldContext(context as never)
  tx.context.readFileState.clear()
  tx.context.readFileState.set('/w/z', state('z'))
  context.abortController.abort()
  let threw: unknown
  try {
    tx.commit()
  } catch (error) {
    threw = error
  }
  check('the commit refuses and the cache is as it was', threw instanceof APIUserAbortError && order(reads) === '/w/a', order(reads))
}

console.log('L11 4000 seeded interleavings')
{
  let seed = 0x9e3779b9
  const random = (below: number): number => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) % below
  }
  const names = Array.from({ length: 9 }, (_, index) => `/w/f${index}`)
  let lost = 0
  let stale = 0
  let misplaced = 0
  let unequal = 0
  let serial = 0
  for (let round = 0; round < 4000; round++) {
    const reads = createFileStateCacheWithSizeLimit(64)
    for (const name of names) if (random(3) > 0) reads.set(name, state(name))
    const base = new Map(oldestFirstReads(reads))
    const tx = prepareFoldContext(contextOf(reads))
    const staged = tx.context.readFileState
    const foldTouched = new Set<string>()
    const foldWrote = new Map<string, State>()
    const foldSteps = round % 4 === 0 ? 0 : random(7)
    const liveSteps = round % 4 === 1 ? 0 : random(7)
    for (let step = 0; step < foldSteps; step++) {
      const path = names[random(names.length)]!
      const kind = random(5)
      if (kind === 0) {
        for (const key of staged.keys()) foldTouched.add(key)
        foldWrote.clear()
        staged.clear()
      } else if (kind === 1) {
        foldTouched.add(path)
        foldWrote.delete(path)
        staged.delete(path)
      } else if (kind === 2 && base.has(path)) {
        foldTouched.add(path)
        foldWrote.delete(path)
        staged.set(path, base.get(path)!)
      } else if (kind === 3) {
        if (staged.get(path) !== undefined) foldTouched.add(path)
      } else {
        const fresh = state(`${path} fold ${round}.${step}`, 2)
        foldTouched.add(path)
        foldWrote.set(path, fresh)
        staged.set(path, fresh)
      }
    }
    const liveWrote = new Map<string, State>()
    for (let step = 0; step < liveSteps; step++) {
      const path = names[random(names.length)]!
      const kind = random(4)
      if (kind === 0) {
        liveWrote.delete(path)
        reads.delete(path)
      } else if (kind === 1) reads.get(path)
      else {
        const fresh = state(`${path} live ${round}.${step}`, 3)
        liveWrote.set(path, fresh)
        reads.set(path, fresh)
      }
    }
    const liveBefore = oldestFirstReads(reads)
    tx.commit()
    const after = oldestFirstReads(reads)
    const held = new Map(after)
    for (const [path, wrote] of liveWrote) if (!foldWrote.has(path) && held.get(path) !== wrote) lost++
    for (const [path, wrote] of foldWrote) if (held.get(path) !== wrote) stale++
    const untouched = (rows: Array<[string, unknown]>): string => rows.filter(([path]) => !foldTouched.has(path)).map(([path]) => path).join(' ')
    if (untouched(after) !== untouched(liveBefore)) misplaced++
    const lastUntouched = after.findLastIndex(([path]) => !foldTouched.has(path))
    const firstWritten = after.findIndex(([path]) => foldWrote.has(path))
    if (firstWritten !== -1 && firstWritten < lastUntouched) misplaced++
    if (liveSteps === 0) {
      serial++
      const want = oldestFirstReads(staged)
      if (after.length !== want.length || after.some(([path, value], index) => want[index]![0] !== path || want[index]![1] !== value)) unequal++
    }
    if (foldSteps === 0 && (after.length !== liveBefore.length || after.some(([path, value], index) => liveBefore[index]![0] !== path || liveBefore[index]![1] !== value))) unequal++
  }
  check('no read written during a fold is lost', lost === 0, `${lost} lost | ${OWNER} must rebase the fold onto the live cache`)
  check('every fresh fold read is published', stale === 0, `${stale} missing`)
  check('entries the fold never touched keep their order, below what the fold wrote', misplaced === 0, `${misplaced} misplaced`)
  check(`a fold alone publishes its staged order exactly (${serial} rounds), an idle fold changes nothing`, unequal === 0 && serial >= 1000, `${unequal} unequal`)
}

console.log('L12 a fold alone publishes every read it kept when the cache is at its byte bound')
{
  const BOUND = 25
  const sized = (bytes: number, timestamp = 1): State => state('x'.repeat(bytes), timestamp)
  const alone = (kept: number, was: readonly [number, number], now: readonly [number, number]): { live: string; published: boolean } => {
    const reads = createFileStateCacheWithSizeLimit(20, BOUND)
    const held = sized(kept)
    reads.set('/w/p', held)
    reads.set('/w/a', sized(was[0]))
    reads.set('/w/b', sized(was[1]))
    const tx = prepareFoldContext(contextOf(reads))
    const staged = tx.context.readFileState
    staged.clear()
    staged.set('/w/p', held)
    staged.set('/w/b', sized(now[1], 2))
    staged.set('/w/a', sized(now[0], 2))
    tx.commit()
    const want = oldestFirstReads(staged)
    const after = oldestFirstReads(reads)
    return { live: order(reads), published: after.length === want.length && after.every(([path, value], index) => want[index]![0] === path && want[index]![1] === value) }
  }
  const witness = alone(5, [10, 9], [1, 18])
  check('a 5-byte read the fold kept stays while an 18-byte re-read lands over a 9-byte one under a 25-byte bound', witness.published && witness.live === '/w/p /w/b /w/a', `${witness.live} | ${OWNER} must drop the state a fold replaced before it writes the replacements`)
  let rounds = 0
  let crossing = 0
  let unpublished = 0
  for (let kept = 1; kept <= 6; kept++) for (let a = 1; a <= 12; a += 3) for (let b = 1; b <= 12; b += 3) for (let reA = 1; reA <= 19; reA += 3) for (let reB = 1; reB <= 19; reB += 3) {
    if (kept + a + b > BOUND || kept + reA + reB > BOUND) continue
    rounds++
    if (kept + a + reB > BOUND) crossing++
    if (!alone(kept, [a, b], [reA, reB]).published) unpublished++
  }
  check(`${rounds} sizes that fit before and after the fold, ${crossing} of them over the bound while a replaced state still stands: each publishes the staged reads exactly`, unpublished === 0 && crossing > 0, `${unpublished} unpublished | ${OWNER} must drop the state a fold replaced before it writes the replacements`)
}

console.log(failures === 0 ? '\nprove-preserved-reads-reregistered: ALL PASS' : `\nprove-preserved-reads-reregistered: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
