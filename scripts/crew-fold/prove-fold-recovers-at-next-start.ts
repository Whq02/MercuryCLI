#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, ROOT } from '../crew/crew-world.ts'
import { openFoldRig, shPath } from './foldRig.ts'

const WHERE = 'fix: a session that starts in a repository whose fold queue holds a lane left by a dead process runs foldRecover before its first turn (src/crew/fold/door.ts foldRecover; the queue is <git common dir>/mercury-fold/queue.sqlite, so a repository with no such file costs one stat)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold next-start proof ran past 240s. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

type World = Awaited<ReturnType<typeof makeWorld>>
const worlds: World[] = []
const rigs: Array<ReturnType<typeof openFoldRig>> = []
async function scene(label: string): Promise<{ world: World; rig: ReturnType<typeof openFoldRig> }> {
  const world = await makeWorld(`crew-fold-next-start-${label}`, [
    { kind: 'text', text: 'HELLO-BACK', model: LEAD_MODEL },
    ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
  ])
  const rig = openFoldRig(`fold-next-start-${label}`, 'working', world.project)
  worlds.push(world)
  rigs.push(rig)
  return { world, rig }
}
async function startSession(world: World): Promise<string> {
  const lead = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Read'])
  lead.submit('hello')
  await lead.waitFor('the next session answered its first turn', () => lead.frames.some(row => row.type === 'outcome'))
  await lead.end()
  return `${JSON.stringify(lead.frames)}\n${world.fixture.messageRequests().map(request => request.raw).join('\n')}`
}
const verifiedTrees = (rig: ReturnType<typeof openFoldRig>): Set<string> => new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))

try {
  await Promise.all([
    (async () => {
      console.log('\n── a fold killed between syncing the checkout and moving its ref ──')
      const { world, rig } = await scene('mid-publish')
      const lane = rig.lane('crashed', { 'lanes/crashed.txt': 'committed by the lane\n' }, { 'lanes/crashed-loose.txt': 'left uncommitted by the lane\n' })
      const before = rig.head()
      const dead = await rig.fold(lane, { fault: 'fold-cas@crashed:kill' })
      const lock = join(rig.root, '.git', 'index.lock')
      check('the fold is killed with the target checkout synced and its ref not yet moved', dead.signal === 'SIGKILL' && rig.head() === before, `signal ${dead.signal}, code ${dead.code}; ${dead.missing ?? dead.stderr.slice(-300)}`)
      check('the crash is visible in the user\'s checkout: an index.lock, or files ahead of the ref', existsSync(lock) || !rig.gitOk(rig.root, 'status', '--porcelain') || rig.status() !== '', `index.lock present: ${existsSync(lock)}`)
      const said = await startSession(world)
      const head = rig.head()
      check('after the next session\'s first turn no index.lock is left', !existsSync(lock), 'the dead fold\'s index.lock is still in the target checkout: every git command the user runs there fails')
      check('the target checkout matches its ref again', rig.gitOk(rig.root, 'status', '--porcelain') && rig.status() === '', `status: ${JSON.stringify(rig.gitOk(rig.root, 'status', '--porcelain') ? rig.status() : 'git status fails')}`)
      check('the target is where it was or on the verified tree, never between', head === before || (verifiedTrees(rig).has(rig.treeOf(head)) && rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/crashed.txt`)), `target ${before} -> ${head}; verified trees ${[...verifiedTrees(rig)].join(' ')}`)
      check('the lane\'s commit and its uncommitted file are still to be found', rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!) !== '' && (existsSync(join(lane.path, 'lanes/crashed-loose.txt')) || rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/crashed:lanes/crashed-loose.txt') || rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/crashed-loose.txt`)), `branches holding the commit: ${rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!)}`)
      check('the session says what it settled: the lane is named in its rows or to its model', said.includes('crashed'), 'no row of the session and no request to its model names the lane the start settled')
      check('the user can commit in the checkout', rig.gitOk(rig.root, 'commit', '--quiet', '--allow-empty', '-m', 'the user carries on'), 'git commit fails in the target checkout')
    })(),
    (async () => {
      console.log('\n── a fold killed before its verify command ran ──')
      const { world, rig } = await scene('unverified')
      const lane = rig.lane('halfway', { 'lanes/halfway.txt': 'committed by the lane\n' }, { 'lanes/halfway-loose.txt': 'left uncommitted by the lane\n' })
      const before = rig.head()
      const dead = await rig.fold(lane, { fault: 'fold-verify@halfway:kill' })
      check('the fold is killed with its merged tree staged and unverified', dead.signal === 'SIGKILL' && rig.verifyRuns().length === 0, `signal ${dead.signal}; verify runs so far: ${rig.verifyRuns().length}`)
      await startSession(world)
      check('the start never runs the verify command', rig.verifyRuns().length === 0, `the verify log holds ${rig.verifyRuns().length} run(s) after the session started`)
      check('the target did not move and its checkout is clean and unlocked', rig.head() === before && rig.status() === '' && !existsSync(join(rig.root, '.git', 'index.lock')), `target ${before} -> ${rig.head()}; status ${JSON.stringify(rig.status())}`)
      check('the lane keeps its commit and its uncommitted file, and can be folded again', rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!) !== '' && (existsSync(join(lane.path, 'lanes/halfway-loose.txt')) || rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/halfway:lanes/halfway-loose.txt')), `branches holding the commit: ${rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!)}`)
      const again = await rig.fold(lane)
      check('folding it again verifies it and lands it', again.verdict?.status === 'landed' && rig.verifyRuns().length === 1 && rig.status() === '', `${JSON.stringify(again.verdict)}; verify runs ${rig.verifyRuns().length}`)
    })(),
    (async () => {
      console.log('\n── a start beside a fold that a live process is running ──')
      const { world, rig } = await scene('live')
      const lane = rig.lane('running', { 'lanes/running.txt': 'committed by the lane\n' })
      writeFileSync(rig.hookPath, `while [ ! -f ${shPath(join(rig.scratch, 'let-verify-end'))} ]; do sleep 0.05; done\n`)
      const folding = rig.fold(lane)
      for (let waited = 0; rig.verifyRuns().length === 0 && waited < 20_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20))
      const midway = { head: rig.head(), files: rig.files(), laneFiles: rig.files(lane.path) }
      await startSession(world)
      const differs = (a: Map<string, string>, b: Map<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name))
      check('the start touches nothing of a fold whose process is alive', rig.head() === midway.head && differs(midway.files, rig.files()).length === 0 && differs(midway.laneFiles, rig.files(lane.path)).length === 0 && rig.verifyRuns().length === 1, `target ${midway.head} -> ${rig.head()}; files that differ in the checkout: ${differs(midway.files, rig.files()).join(', ') || 'none'}; in the lane: ${differs(midway.laneFiles, rig.files(lane.path)).join(', ') || 'none'}; verify runs ${rig.verifyRuns().length}`)
      writeFileSync(join(rig.scratch, 'let-verify-end'), '')
      const run = await folding
      check('and that fold goes on to land as if no session had started', run.verdict?.status === 'landed' && rig.verifyRuns().length === 1 && rig.status() === '', `${JSON.stringify(run.verdict)}; verify runs ${rig.verifyRuns().length}; stderr ${run.stderr.slice(-200)}`)
    })(),
  ])
} catch (error) {
  check('the journey ran to its end', false, String(error))
} finally {
  for (const world of worlds) await closeWorld(world)
  for (const rig of rigs) removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
