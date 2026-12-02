#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { openFoldRig, shPath, type FoldRig, type FoldRun, type LaneSpec } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: the lane whose turn it is takes the lanes waiting behind it (fold.batchSize), merges them in arrival order and verifies the tip once; on red it publishes the longest prefix it verified green, sets the first failing lane aside with that prefix\'s own verify result and leaves the lanes after it queued; nothing is published that the verify command did not pass, whatever moves the target meanwhile (takeTurn and the batch in src/crew/fold/queue.ts, src/crew/fold/publish.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1000)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold batch proof ran past 300s: a fold never returned; the last scene printed above names it. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const door = await import('../../src/crew/fold/door.ts').catch(() => null)
type Row = { seq: number; laneId: string; state: string; startedAt: number | null; settledAt: number | null }
const until = async (what: string, test: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> => {
  for (let waited = 0; waited < ms; waited += 20) {
    if (await test()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`${what} did not happen within ${ms} ms`)
}

interface Scene {
  rig: FoldRig
  lanes: LaneSpec[]
  runs: FoldRun[]
  release(from: number, to?: number): void
  rows(): Promise<Row[]>
  verdictOf(id: string): FoldRun['verdict']
}
const rigs: FoldRig[] = []
async function scene(label: string, names: string[], reds: string[], whileBatchVerifies?: (rig: FoldRig) => void): Promise<Scene> {
  const rig = openFoldRig(`fold-batch-${label}`)
  rigs.push(rig)
  writeFileSync(rig.hookPath, `n=$(grep -c '^start' "$1")\nwhile [ ! -f ${shPath(join(rig.scratch, 'release-'))}"$n" ]; do sleep 0.05; done\n`)
  const release = (from: number, to = from): void => {
    for (let run = from; run <= to; run++) writeFileSync(join(rig.scratch, `release-${run}`), '')
  }
  const rows = async (): Promise<Row[]> => (door === null ? [] : [...((await door.foldQueueRows(rig.root)) as Row[])].sort((a, b) => a.seq - b.seq))
  const head = rig.lane('head', { 'lanes/head.txt': 'committed by head\n' })
  const lanes = names.map(name => rig.lane(name, { [`lanes/${name}.txt`]: `committed by ${name}\n`, ...(reds.includes(name) ? { [`planted-red`]: `planted by ${name}\n` } : {}) }, { [`lanes/${name}-loose.txt`]: `left uncommitted by ${name}\n` }))
  const folding: Array<Promise<FoldRun>> = [rig.fold(head)]
  await until('the head lane\'s verify started', () => rig.verifyRuns().length === 1)
  const waited = new Set<string>()
  for (const [at, lane] of lanes.entries()) {
    folding.push(rig.fold(lane, { onWaiting: () => { waited.add(lane.id) } }))
    await until(`${lane.id} joined the queue`, async () => (await rows()).length === at + 2)
  }
  await until('every lane behind the head is waiting', () => waited.size === lanes.length)
  release(1)
  await until('the turn after the head started its verify', () => rig.verifyRuns().length >= 2)
  whileBatchVerifies?.(rig)
  release(2, 60)
  const runs = await Promise.all(folding)
  return { rig, lanes, runs: runs.slice(1), release, rows, verdictOf: id => runs[['head', ...names].indexOf(id)]!.verdict }
}
const verifiedGreen = (rig: FoldRig): Set<string> => new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))
const onTarget = (rig: FoldRig, file: string): boolean => rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:${file}`)
const statuses = (made: Scene, names: string[]): string => names.map(name => `${name}: ${String(made.verdictOf(name)?.status)} ${String(made.verdictOf(name)?.reason ?? '')}`.trim()).join(', ')

try {
  check('src/crew/fold/door.ts exports foldLane and foldQueueRows', door !== null, 'the module is absent')
  await Promise.all([
    (async () => {
      console.log('\n── five green lanes waiting behind one turn ──')
      const names = ['one', 'two', 'three', 'four', 'five']
      const made = await scene('green', names, [])
      const { rig } = made
      check('all five land', names.every(name => made.verdictOf(name)?.status === 'landed'), statuses(made, names))
      check('they were verified together: two verify runs for six lanes, none overlapping', rig.verifyRuns().length === 2 && rig.verifyRuns().every(run => run.outcome === 'green') && !rig.verifyOverlapped(), `${rig.verifyRuns().length} verify run(s): ${rig.verifyRuns().map(run => run.outcome).join(' ')}`)
      check('the target is on the tree that was verified, holds every lane\'s commits and uncommitted file, and its checkout matches it', verifiedGreen(rig).has(rig.treeOf(rig.head())) && names.every(name => onTarget(rig, `lanes/${name}.txt`) && onTarget(rig, `lanes/${name}-loose.txt`)) && rig.status() === '', `head tree ${rig.treeOf(rig.head())}; verified ${[...verifiedGreen(rig)].join(' ')}; status ${JSON.stringify(rig.status())}`)
      const shas = names.map(name => String(made.verdictOf(name)?.commitSha ?? ''))
      check('each lane\'s verdict names a commit on the target\'s history, in arrival order, the last of them its head', shas.every((sha, at) => sha !== '' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', sha, rig.head()) && (at === 0 || rig.gitOk(rig.root, 'merge-base', '--is-ancestor', shas[at - 1]!, sha))) && shas.at(-1) === rig.head(), `verdict commits ${shas.map(sha => sha.slice(0, 8)).join(' ')}; head ${rig.head().slice(0, 8)}`)
      check('no lane branch is left behind', rig.laneBranches().length === 0, rig.laneBranches().join(', '))
    })(),
    (async () => {
      console.log('\n── a red lane planted third in a batch of five ──')
      const names = ['a1', 'a2', 'a3', 'a4', 'a5']
      const made = await scene('one-red', names, ['a3'])
      const { rig } = made
      const red = made.verdictOf('a3')
      check('the four green lanes land and the red one is set aside for its failed verify', ['a1', 'a2', 'a4', 'a5'].every(name => made.verdictOf(name)?.status === 'landed') && red?.status === 'set_aside' && red.reason === 'verify_failed', statuses(made, names))
      check('the red lane\'s verdict carries its own failure: exit 43 and the planted file\'s name', red?.verification?.exitCode === 43 && String(red?.verification?.outputTail ?? '').includes('planted-red'), JSON.stringify(red?.verification))
      check('nothing of the red lane is on the target, and every green lane is', !onTarget(rig, 'planted-red') && !onTarget(rig, 'lanes/a3.txt') && ['a1', 'a2', 'a4', 'a5'].every(name => onTarget(rig, `lanes/${name}.txt`) && onTarget(rig, `lanes/${name}-loose.txt`)), rig.git(rig.root, 'ls-tree', '-r', '--name-only', rig.head()).replaceAll('\n', ' '))
      const landed = ['a1', 'a2', 'a4', 'a5'].map(name => String(made.verdictOf(name)?.commitSha ?? ''))
      check('every commit the target was moved to is a tree the verify command passed, and no two verify runs overlapped', landed.every(sha => sha !== '' && verifiedGreen(rig).has(rig.treeOf(sha))) && verifiedGreen(rig).has(rig.treeOf(rig.head())) && !rig.verifyOverlapped(), `landed trees ${landed.map(sha => (sha === '' ? '(none)' : rig.treeOf(sha).slice(0, 8))).join(' ')}; verified ${[...verifiedGreen(rig)].map(tree => tree.slice(0, 8)).join(' ')}`)
      check('the red lane\'s work is kept on its own branch and the target checkout matches its ref', rig.laneBranches().join(' ') === 'mercury/lane/a3' && rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/a3:lanes/a3-loose.txt') && rig.status() === '', `branches ${rig.laneBranches().join(', ')}; status ${JSON.stringify(rig.status())}`)
      check('every row of the queue is settled', (await made.rows()).every(row => row.state === 'settled'), JSON.stringify((await made.rows()).map(row => ({ lane: row.laneId, state: row.state }))))
    })(),
    (async () => {
      console.log('\n── two red lanes in the same batch ──')
      const names = ['g1', 'r1', 'g2', 'r2', 'g3']
      const made = await scene('two-red', names, ['r1', 'r2'])
      const { rig } = made
      check('the three green lanes land and each red lane is set aside with exit 43', ['g1', 'g2', 'g3'].every(name => made.verdictOf(name)?.status === 'landed') && ['r1', 'r2'].every(name => made.verdictOf(name)?.status === 'set_aside' && made.verdictOf(name)?.verification?.exitCode === 43), statuses(made, names))
      check('the target is on a verified tree with the three green lanes and neither red one', verifiedGreen(rig).has(rig.treeOf(rig.head())) && ['g1', 'g2', 'g3'].every(name => onTarget(rig, `lanes/${name}.txt`)) && !onTarget(rig, 'planted-red') && !onTarget(rig, 'lanes/r1.txt') && !onTarget(rig, 'lanes/r2.txt'), rig.git(rig.root, 'ls-tree', '-r', '--name-only', rig.head()).replaceAll('\n', ' '))
      check('both red lanes keep their work on their own branches, and no verify runs overlapped', rig.laneBranches().sort().join(' ') === 'mercury/lane/r1 mercury/lane/r2' && !rig.verifyOverlapped() && rig.status() === '', `branches ${rig.laneBranches().join(', ')}; status ${JSON.stringify(rig.status())}`)
    })(),
    (async () => {
      console.log('\n── the target moves while a batch is being verified ──')
      const names = ['m1', 'm2', 'm3']
      let moved = ''
      const made = await scene('moved', names, [], rig => {
        rig.put(rig.root, 'user.txt', 'committed by the user while the batch verified\n')
        rig.git(rig.root, 'add', 'user.txt')
        rig.git(rig.root, 'commit', '--quiet', '-m', 'the user commits on the target')
        moved = rig.head()
      })
      const { rig } = made
      check('the user\'s commit landed on the target while the batch\'s verify was open', moved !== '' && existsSync(join(rig.root, 'user.txt')), 'the commit was not made')
      check('all three lanes still land, on top of the user\'s commit', names.every(name => made.verdictOf(name)?.status === 'landed') && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', moved, rig.head()) && onTarget(rig, 'user.txt') && names.every(name => onTarget(rig, `lanes/${name}.txt`)), `${statuses(made, names)}; the user's commit ${rig.gitOk(rig.root, 'merge-base', '--is-ancestor', moved, rig.head()) ? 'is' : 'is not'} on the target's history`)
      check('the tree the target ends on was verified after the move, never the tree verified before it', verifiedGreen(rig).has(rig.treeOf(rig.head())) && rig.verifyRuns().length >= 3 && !rig.verifyOverlapped(), `${rig.verifyRuns().length} verify run(s); head tree ${rig.treeOf(rig.head()).slice(0, 8)}; verified ${[...verifiedGreen(rig)].map(tree => tree.slice(0, 8)).join(' ')}`)
      check('the target checkout matches its ref and holds the user\'s file', rig.status() === '' && existsSync(join(rig.root, 'user.txt')), `status ${JSON.stringify(rig.status())}`)
    })(),
  ])
} catch (error) {
  check('every scene ran to its end', false, String(error))
} finally {
  for (const rig of rigs) removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
