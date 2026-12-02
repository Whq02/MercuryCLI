#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { openFoldRig, shPath, type FoldRun } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: one turn at a time per repository, across processes, in arrival order — the queue in src/crew/fold/store.ts and takeTurn in src/crew/fold/queue.ts; a turn may take the lanes waiting behind it (fold.batchSize, 1 for one lane a turn), each merged onto what the earlier one left, and the merged tree is what verify runs on and what is published (src/crew/fold/ladder.ts, publish.ts)'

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
const until = async (what: string, test: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> => {
  for (let waited = 0; waited < ms; waited += 20) {
    if (await test()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`${what} did not happen within ${ms} ms`)
}
const rig = openFoldRig('fold-five-lanes')
const pair = openFoldRig('fold-two-on-one-file')
const single = openFoldRig('fold-one-a-turn')
try {
  check('src/crew/fold/door.ts exports foldLane and foldQueueRows', door !== null, 'the module is absent')

  console.log('\n── five lanes finish together: four green, one red ──')
  const base = rig.head()
  const NAMES = ['north', 'east', 'south', 'west', 'red']
  const lanes = NAMES.map(name => rig.lane(name, { [`lanes/${name}.txt`]: `committed by ${name}\n`, ...(name === 'red' ? { 'planted-red': 'fails verify\n' } : {}) }, { [`lanes/${name}-loose.txt`]: `left uncommitted by ${name}\n` }))
  writeFileSync(rig.hookPath, `while [ ! -f ${shPath(join(rig.scratch, 'release'))} ]; do sleep 0.02; done\n`)
  const waited = new Set<string>()
  const racing = rig.race(lanes.map(lane => ({ lane, options: { onWaiting: row => { if ((row.position ?? 0) >= 1) waited.add(lane.id) } } })))
  await racing.ready
  racing.go()
  await until('all five lanes joined the queue', async () => door !== null && (await door.foldQueueRows(rig.root)).length === lanes.length)
  await until('waiting lanes were notified', () => waited.size >= 3, 5_000).catch(() => {})
  writeFileSync(join(rig.scratch, 'release'), '')
  const runs: FoldRun[] = await racing.runs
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
  check('no two verify commands ran at the same time, and each ran to its end', rig.verifyRuns().length >= 2 && rig.verifyRuns().every(run => run.outcome !== 'open') && !rig.verifyOverlapped(), `${rig.verifyRuns().length} verify run(s), ${rig.verifyRuns().filter(run => run.outcome === 'open').length} left open; overlap: ${rig.verifyOverlapped()}`)
  check('a lane behind another is told it is waiting, with its place in the queue', runs.filter(run => run.waiting.some(row => (row.position ?? 0) >= 1)).length >= 3, runs.map(run => `${run.waiting.length} waiting row(s)`).join(', '))
  const rows: Array<{ seq: number; laneId: string; state: string; startedAt: number | null; settledAt: number | null }> = door === null ? [] : await door.foldQueueRows(rig.root)
  const ordered = [...rows].sort((a, b) => a.seq - b.seq)
  const landedInOrder = ordered.filter(row => verdictOf(row.laneId)?.status === 'landed').map(row => String(verdictOf(row.laneId)?.commitSha ?? ''))
  check('every lane\'s row is settled, and the landed lanes sit on the target\'s history in the order they arrived', ordered.length === 5 && ordered.every(row => row.state === 'settled') && landedInOrder.every((sha, at) => at === 0 || rig.gitOk(rig.root, 'merge-base', '--is-ancestor', landedInOrder[at - 1]!, sha)), JSON.stringify(ordered.map(row => ({ seq: row.seq, lane: row.laneId, state: row.state, landedAt: String(verdictOf(row.laneId)?.commitSha ?? '').slice(0, 8) }))))

  console.log('\n── with a batch size of one, each lane takes its own turn ──')
  const singles = ['uno', 'due', 'tre'].map(name => single.lane(name, { [`lanes/${name}.txt`]: `committed by ${name}\n` }))
  writeFileSync(single.hookPath, `while [ ! -f ${shPath(join(single.scratch, 'release'))} ]; do sleep 0.02; done\n`)
  const singleRacing = single.race(singles.map(lane => ({ lane, options: { batchSize: 1 } })))
  await singleRacing.ready
  singleRacing.go()
  await until('all three single-turn lanes joined the queue', async () => door !== null && (await door.foldQueueRows(single.root)).length === singles.length)
  writeFileSync(join(single.scratch, 'release'), '')
  const singleRuns = await singleRacing.runs
  const singleRows: Array<{ seq: number; state: string; startedAt: number | null; settledAt: number | null }> = door === null ? [] : [...(await door.foldQueueRows(single.root))].sort((a, b) => a.seq - b.seq)
  check('three lanes land on three verify runs, each turn starting after the one before it settled', singleRuns.every(run => run.verdict?.status === 'landed') && single.verifyRuns().length === 3 && !single.verifyOverlapped() && singleRows.length === 3 && singleRows.every((row, at) => row.startedAt !== null && (at === 0 || (singleRows[at - 1]!.settledAt ?? Infinity) <= row.startedAt)), `${singleRuns.map(run => run.verdict?.status).join(', ')}; ${single.verifyRuns().length} verify run(s); rows ${JSON.stringify(singleRows.map(row => ({ seq: row.seq, startedAt: row.startedAt, settledAt: row.settledAt })))}`)

  console.log('\n── two processes fold two lanes that changed the same line ──')
  const first = pair.lane('first', { 'app.txt': 'changed by first\n' })
  const second = pair.lane('second', { 'app.txt': 'changed by second\n' })
  const pairBase = pair.head()
  const pairRacing = pair.race([first, second])
  await pairRacing.ready
  pairRacing.go()
  const [one, two] = await pairRacing.runs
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
  removeScratch(single.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
