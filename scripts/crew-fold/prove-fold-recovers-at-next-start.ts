#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, ROOT } from '../crew/crew-world.ts'
import { openFoldRig } from './foldRig.ts'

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

const world = await makeWorld('crew-fold-next-start', [
  { kind: 'text', text: 'HELLO-BACK', model: LEAD_MODEL },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const rig = openFoldRig('fold-next-start', 'working', world.project)
try {
  const lane = rig.lane('crashed', { 'lanes/crashed.txt': 'committed by the lane\n' }, { 'lanes/crashed-loose.txt': 'left uncommitted by the lane\n' })
  const before = rig.head()
  const dead = await rig.fold(lane, { fault: 'fold-cas@crashed:kill' })
  const lock = join(rig.root, '.git', 'index.lock')
  check('a fold is killed between syncing the target checkout and moving its ref', dead.signal === 'SIGKILL' && rig.head() === before, `signal ${dead.signal}, code ${dead.code}; ${dead.missing ?? dead.stderr.slice(-300)}`)
  check('the crash is visible in the user\'s checkout: an index.lock, and files ahead of the ref', existsSync(lock) && rig.gitOk(rig.root, 'status', '--porcelain') === false ? true : existsSync(lock) || rig.status() !== '', `index.lock present: ${existsSync(lock)}; status: ${JSON.stringify(rig.gitOk(rig.root, 'status', '--porcelain') ? rig.status() : 'git status fails')}`)

  const lead = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Read'])
  lead.submit('hello')
  await lead.waitFor('the next session answered its first turn', () => lead.frames.some(row => row.type === 'outcome'))
  await lead.end()

  const verified = new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))
  const head = rig.head()
  check('after the next session\'s first turn no index.lock is left', !existsSync(lock), 'the dead fold\'s index.lock is still in the target checkout: every git command the user runs there fails')
  check('the target checkout matches its ref again', rig.gitOk(rig.root, 'status', '--porcelain') && rig.status() === '', `status: ${JSON.stringify(rig.gitOk(rig.root, 'status', '--porcelain') ? rig.status() : 'git status fails')}`)
  check('the target is where it was or on the verified tree, never between', head === before || (verified.has(rig.treeOf(head)) && rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/crashed.txt`)), `target ${before} -> ${head}; verified trees ${[...verified].join(' ')}`)
  check('the lane\'s commit and its uncommitted file are still to be found', rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!) !== '' && (existsSync(join(lane.path, 'lanes/crashed-loose.txt')) || rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/crashed:lanes/crashed-loose.txt') || rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/crashed-loose.txt`)), `branches holding the commit: ${rig.git(rig.root, 'branch', '--all', '--contains', lane.commits[0]!)}`)
  check('the user can commit in the checkout', rig.gitOk(rig.root, 'commit', '--quiet', '--allow-empty', '-m', 'the user carries on'), 'git commit fails in the target checkout')
} catch (error) {
  check('the journey ran to its end', false, String(error))
} finally {
  await closeWorld(world)
  removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
