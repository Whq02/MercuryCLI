#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { openFoldRig, type FoldRun } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: one fold at a time per repository, across processes, in arrival order — the queue in src/crew/fold/store.ts and takeTurn in src/crew/fold/queue.ts; each later lane is merged onto the target the earlier one left, and its merged tree is what verify runs on and what is published (src/crew/fold/ladder.ts, publish.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the five-lane fold proof ran past 300s: a fold never returned. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const door = await import('../../src/crew/fold/door.ts').catch(() => null)
const rig = openFoldRig('fold-five-lanes')
const pair = openFoldRig('fold-two-on-one-file')
try {
  check('src/crew/fold/door.ts exports foldLane and foldQueueRows', door !== null, 'the module is absent')

  console.log('\n── five lanes finish together: four green, one red ──')
  const base = rig.head()
  const NAMES = ['north', 'east', 'south', 'west', 'red']
  const lanes = NAMES.map(name => rig.lane(name, { [`lanes/${name}.txt`]: `committed by ${name}\n`, ...(name === 'red' ? { 'planted-red': 'fails verify\n' } : {}) }, { [`lanes/${name}-loose.txt`]: `left uncommitted by ${name}\n` }))
  writeFileSync(rig.hookPath, 'sleep 0.25\n')
  const go = join(rig.scratch, 'go')
  const racing = lanes.map(lane => rig.fold(lane, { startFile: go }))
  writeFileSync(go, '')
  const runs: FoldRun[] = await Promise.all(racing)
  const green = lanes.filter(lane => lane.id !== 'red')
  const verdictOf = (id: string): FoldRun['verdict'] => runs[NAMES.indexOf(id)]!.verdict
  check('every process answers with a verdict', runs.every(run => run.code === 0 && run.verdict !== null), runs.map(run => `code ${run.code} signal ${run.signal} ${run.stderr.slice(-160)}`).join(' | '))
  check('the four green lanes land', green.every(lane => verdictOf(lane.id)?.status === 'landed'), NAMES.map(id => `${id}: ${verdictOf(id)?.status} ${verdictOf(id)?.reason ?? ''}`).join(', '))
  check('the red lane is set aside for its failed verify', verdictOf('red')?.status === 'set_aside' && verdictOf('red')?.reason === 'verify_failed', JSON.stringify(verdictOf('red')))
  const head = rig.head()
  const landedShas = green.map(lane => String(verdictOf(lane.id)?.commitSha ?? ''))
  check('the target descends from where it stood and holds every green lane\'s commits and uncommitted file', rig.gitOk(rig.root, 'merge-base', '--is-ancestor', base, head) && green.every(lane => lane.commits.every(commit => rig.gitOk(rig.root, 'merge-base', '--is-ancestor', commit, head)) && rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/${lane.id}-loose.txt`)), `target ${head}: ${rig.git(rig.root, 'ls-tree', '-r', '--name-only', head).replaceAll('\n', ' ')}`)
  check('each landed commit is on the target\'s history, and the last of them is its head', landedShas.every(sha => sha !== '' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', sha, head)) && landedShas.includes(head), `landed: ${landedShas.join(' ')}; head ${head}`)
  const verified = new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))
  check('every commit the target was moved to is a tree the verify command passed', landedShas.every(sha => sha !== '' && verified.has(rig.treeOf(sha))), `landed trees: ${landedShas.map(sha => (sha === '' ? '(none)' : rig.treeOf(sha))).join(' ')}; verified: ${[...verified].join(' ')}`)
  check('nothing of the red lane reached the target', !rig.gitOk(rig.root, 'cat-file', '-e', `${head}:planted-red`) && !rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/red.txt`), rig.git(rig.root, 'ls-tree', '-r', '--name-only', head).replaceAll('\n', ' '))
  check('the target checkout matches its ref and holds the four lanes\' files', rig.status() === '' && green.every(lane => existsSync(join(rig.root, `lanes/${lane.id}.txt`)) && existsSync(join(rig.root, `lanes/${lane.id}-loose.txt`))) && !existsSync(join(rig.root, 'planted-red')), `status ${JSON.stringify(rig.status())}; files ${[...rig.files().keys()].join(' ')}`)
  check('the only lane branch left is the red lane\'s rescue branch, holding its commits and its uncommitted file', rig.laneBranches().length === 1 && rig.laneBranches()[0] === 'mercury/lane/red' && lanes[4]!.commits.every(commit => rig.gitOk(rig.root, 'merge-base', '--is-ancestor', commit, 'mercury/lane/red')) && rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/red:lanes/red-loose.txt'), rig.laneBranches().join(', '))
  check('no two verify commands ran at the same time', rig.verifyRuns().length >= 5 && !rig.verifyOverlapped(), `${rig.verifyRuns().length} verify run(s); overlap: ${rig.verifyOverlapped()}`)
  check('a lane behind another is told it is waiting, with its place in the queue', runs.filter(run => run.waiting.some(row => (row.position ?? 0) >= 1)).length >= 3, runs.map(run => `${run.waiting.length} waiting row(s)`).join(', '))
  const rows: Array<{ seq: number; laneId: string; state: string; startedAt: number | null; settledAt: number | null }> = door === null ? [] : await door.foldQueueRows(rig.root)
  const ordered = [...rows].sort((a, b) => a.seq - b.seq)
  check('the queue served the lanes one at a time in arrival order', ordered.length === 5 && ordered.every(row => row.state === 'settled') && ordered.every((row, at) => at === 0 || (ordered[at - 1]!.settledAt ?? Infinity) <= (row.startedAt ?? -Infinity)), JSON.stringify(ordered.map(row => ({ seq: row.seq, lane: row.laneId, state: row.state, startedAt: row.startedAt, settledAt: row.settledAt }))))

  console.log('\n── two processes fold two lanes that changed the same line ──')
  const first = pair.lane('first', { 'app.txt': 'changed by first\n' })
  const second = pair.lane('second', { 'app.txt': 'changed by second\n' })
  const pairBase = pair.head()
  const pairGo = join(pair.scratch, 'go')
  const pairRacing = [pair.fold(first, { startFile: pairGo }), pair.fold(second, { startFile: pairGo })]
  writeFileSync(pairGo, '')
  const [one, two] = await Promise.all(pairRacing)
  const winners = [one, two].filter(run => run!.verdict?.status === 'landed')
  const blocked = [one, two].filter(run => run!.verdict?.status === 'merge_blocked')
  check('exactly one lands and the other is blocked on the conflict, naming app.txt', winners.length === 1 && blocked.length === 1 && Array.isArray(blocked[0]!.verdict?.paths) && (blocked[0]!.verdict!.paths as string[]).includes('app.txt'), `${JSON.stringify(one!.verdict)} | ${JSON.stringify(two!.verdict)}`)
  const winner = one!.verdict?.status === 'landed' ? first : second
  const loser = winner === first ? second : first
  check('the target holds the winner\'s line and descends from where it stood', pair.git(pair.root, 'show', `${pair.head()}:app.txt`) === `changed by ${winner.id}` && pair.gitOk(pair.root, 'merge-base', '--is-ancestor', pairBase, pair.head()) && pair.status() === '', `app.txt on the target: ${pair.git(pair.root, 'show', `${pair.head()}:app.txt`)}; status ${JSON.stringify(pair.status())}`)
  check('the blocked lane keeps its commit on its lane branch', pair.laneBranches().includes(`mercury/lane/${loser.id}`) && pair.gitOk(pair.root, 'merge-base', '--is-ancestor', loser.commits[0]!, `mercury/lane/${loser.id}`), pair.laneBranches().join(', '))
} finally {
  removeScratch(rig.scratch)
  removeScratch(pair.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
