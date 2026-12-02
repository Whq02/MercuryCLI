#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { diedByKill } from './foldKill.ts'
import { openFoldRig, type FoldRig, type FoldRun, type LaneSpec } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: the fold journals each step before it acts and the next process finishes or undoes it — step() and settleInterrupted in src/crew/fold/queue.ts, undoPublish and releasePublish in src/crew/fold/publish.ts, restoreLane for the lane\'s own worktree'
const POOL = 10

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  if (!ok) console.log(`  [FAIL] ${label} — ${detail.slice(0, 900)} — ${WHERE}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold kill proof ran past 420s: a fold or a recovery never returned. ${WHERE}`)
  process.exit(1)
}, 420_000)
watchdog.unref?.()

const door = await import('../../src/crew/fold/door.ts').catch(() => null)
if (door === null) {
  console.log(`  [FAIL] src/crew/fold/door.ts exports FOLD_STEPS, foldLane and foldRecover — the module is absent — ${WHERE}`)
  process.exit(1)
}
const STEPS: readonly string[] = door.FOLD_STEPS
type Road = 'fast-forward' | 'merge' | 'red' | 'recovery'
const ROADS: Road[] = ['fast-forward', 'merge', 'red', 'recovery']
const killedOn = new Map<string, Road[]>(STEPS.map(step => [step, []]))
const rigs: FoldRig[] = []

type Scene = { rig: FoldRig; lane: LaneSpec; before: string; beforeFiles: Map<string, string> }
function scene(road: Road, step: string): Scene {
  const rig = openFoldRig(`fold-kill-${road}-${step}`)
  rigs.push(rig)
  const lane = rig.lane('victim', { 'lanes/victim.txt': 'committed by the lane\n', ...(road === 'red' ? { 'planted-red': 'fails verify\n' } : {}) }, { 'lanes/victim-loose.txt': 'left uncommitted by the lane\n' })
  if (road === 'merge') {
    rig.put(rig.root, 'elsewhere.txt', 'landed on the target after the lane was cut\n')
    rig.git(rig.root, 'add', 'elsewhere.txt')
    rig.git(rig.root, 'commit', '--quiet', '-m', 'the target moves on')
  }
  return { rig, lane, before: rig.head(), beforeFiles: rig.files() }
}
const sameFiles = (a: Map<string, string>, b: Map<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name))

function unlost(tag: string, { rig, lane, before }: Scene): void {
  const head = rig.head()
  const verified = new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))
  check(`${tag}: the target points at the tree it had or at a tree the verify command passed`, head === before || verified.has(rig.treeOf(head)), `target ${head} has tree ${rig.treeOf(head)}; before the fold it was ${before}; verified trees: ${[...verified].join(' ') || 'none'}`)
  for (const commit of lane.commits) check(`${tag}: lane commit ${commit.slice(0, 10)} is reachable from a branch`, rig.git(rig.root, 'branch', '--all', '--contains', commit) !== '', `no branch contains ${commit}`)
  const looseOnDisk = lane.loose.every(file => existsSync(join(lane.path, file)))
  const looseOnBranch = lane.loose.every(file => rig.gitOk(rig.root, 'cat-file', '-e', `mercury/lane/${lane.id}:${file}`))
  const looseLanded = lane.loose.every(file => rig.gitOk(rig.root, 'cat-file', '-e', `${head}:${file}`))
  check(`${tag}: the lane's uncommitted file is still in its worktree, on its lane branch or landed`, looseOnDisk || looseOnBranch || looseLanded, `${lane.loose.join(', ')}: in the worktree ${looseOnDisk}, on mercury/lane/${lane.id} ${looseOnBranch}, on the target ${looseLanded}`)
}

function settledState(tag: string, road: Road, { rig, lane, before, beforeFiles }: Scene, landed: boolean): void {
  unlost(tag, { rig, lane, before, beforeFiles })
  check(`${tag}: no index.lock is left in the target checkout`, !existsSync(join(rig.root, '.git', 'index.lock')), 'a stale .git/index.lock remains')
  check(`${tag}: the target checkout matches its ref`, rig.status() === '', `git status in the target checkout: ${JSON.stringify(rig.status())}`)
  if (landed) {
    check(`${tag}: a landed fold holds the lane's work on the target and in its checkout`, lane.commits.every(commit => rig.gitOk(rig.root, 'merge-base', '--is-ancestor', commit, rig.head())) && existsSync(join(rig.root, 'lanes/victim.txt')) && existsSync(join(rig.root, 'lanes/victim-loose.txt')), `target ${rig.head()}; files in the checkout: ${[...rig.files().keys()].join(' ')}`)
    return
  }
  check(`${tag}: a fold that did not land leaves the target ref and every file of its checkout as they were`, rig.head() === before && sameFiles(beforeFiles, rig.files()).length === 0, `target ${before} -> ${rig.head()}; files that differ: ${sameFiles(beforeFiles, rig.files()).join(', ') || 'none'}`)
  check(`${tag}: the lane's worktree is back on its branch with its commits and its uncommitted file`, rig.gitOk(lane.path, 'rev-parse', 'HEAD') && rig.git(lane.path, 'rev-parse', 'HEAD') === lane.commits.at(-1) && rig.git(lane.path, 'symbolic-ref', '--short', 'HEAD') === lane.branch && lane.loose.every(file => existsSync(join(lane.path, file))) && (road === 'red' || !existsSync(join(lane.path, 'planted-red'))), `HEAD ${rig.gitOk(lane.path, 'rev-parse', 'HEAD') ? rig.git(lane.path, 'rev-parse', 'HEAD') : 'unreadable'}, wanted ${lane.commits.at(-1)} on ${lane.branch}; status: ${JSON.stringify(rig.gitOk(lane.path, 'status', '--porcelain') ? rig.git(lane.path, 'status', '--porcelain') : 'unreadable')}`)
}

async function killAt(road: Road, step: string): Promise<void> {
  const tag = `${road} road, killed at ${step}`
  const made = scene(road, step)
  const { rig, lane } = made
  let first: FoldRun
  if (road === 'recovery') {
    const dead = await rig.fold(lane, { fault: `fold-cas@${lane.id}:kill` })
    check(`${tag}: the first process died at fold-cas`, diedByKill(dead), `signal ${dead.signal}, code ${dead.code}: ${dead.stderr.slice(-300)}`)
    first = await (async () => {
      const again = await rig.fold(lane, { fault: `${step}@${lane.id}:kill` })
      return again
    })()
  } else {
    first = await rig.fold(lane, { fault: `${step}@${lane.id}:kill` })
  }
  if (!diedByKill(first)) {
    const wanted = road === 'red' ? 'set_aside' : 'landed'
    check(`${tag}: the step is not on this road, and the fold ends as the road should (${wanted})`, first.code === 0 && first.verdict?.status === wanted, `signal ${first.signal}, code ${first.code}, verdict ${JSON.stringify(first.verdict)}; stderr: ${first.stderr.slice(-300)}`)
    return
  }
  killedOn.get(step)!.push(road)
  unlost(`${tag}, before any recovery`, made)
  const verdicts = (await door!.foldRecover(rig.root)) as Array<{ status?: unknown; reason?: unknown; commitSha?: unknown }>
  check(`${tag}: foldRecover runs to its end and answers for the dead fold`, verdicts.length >= 1, `verdicts ${JSON.stringify(verdicts)}`)
  const landed = verdicts.some(verdict => verdict.status === 'landed')
  check(`${tag}: a red lane is never landed by recovery`, !(road === 'red' && landed), JSON.stringify(verdicts))
  settledState(`${tag}, after recovery`, road, made, landed)
  const retry = (await door!.foldLane({ worktreePath: lane.path, target: rig.target, verifyCmd: rig.verifyCmd })) as { status?: unknown; reason?: unknown; commitSha?: unknown }
  if (road === 'red') {
    check(`${tag}: folding again sets the red lane aside on its rescue branch`, retry.status === 'set_aside' && retry.reason === 'verify_failed' && rig.laneBranches().includes(`mercury/lane/${lane.id}`), JSON.stringify(retry))
    settledState(`${tag}, after the second fold`, road, made, false)
  } else {
    check(`${tag}: folding again lands the lane`, retry.status === 'landed' && retry.commitSha === rig.head(), JSON.stringify(retry))
    settledState(`${tag}, after the second fold`, road, made, true)
    check(`${tag}: the lane branch is gone once the lane has landed`, rig.laneBranches().length === 0, rig.laneBranches().join(', '))
  }
}

async function failAt(road: 'fast-forward' | 'red', step: string, fault: 'throw' | 'ENOSPC'): Promise<void> {
  const tag = `${road} road, ${fault} at ${step}`
  const made = scene(road, `${step}-${fault}`)
  const { rig, lane } = made
  const first = await rig.fold(lane, { fault: `${step}@${lane.id}:${fault}#1` })
  check(`${tag}: the process survives the fault and answers with a verdict`, first.code === 0 && first.verdict !== null, `code ${first.code}, signal ${first.signal}; stderr: ${first.stderr.slice(-300)}`)
  const landed = first.verdict?.status === 'landed'
  check(`${tag}: a red lane is never landed`, !(road === 'red' && landed), JSON.stringify(first.verdict))
  check(`${tag}: a verdict that says landed names the target's head`, !landed || first.verdict?.commitSha === rig.head(), `${JSON.stringify(first.verdict)}; target ${rig.head()}`)
  settledState(`${tag}, once the fold has answered`, road, made, landed)
  const retry = (await door!.foldLane({ worktreePath: lane.path, target: rig.target, verifyCmd: rig.verifyCmd })) as { status?: unknown; reason?: unknown; commitSha?: unknown }
  check(`${tag}: folding again ends as the road should`, road === 'red' ? retry.status === 'set_aside' && retry.reason === 'verify_failed' : retry.status === 'landed' && retry.commitSha === rig.head(), JSON.stringify(retry))
  settledState(`${tag}, after the second fold`, road, made, road !== 'red')
}

try {
  const jobs: Array<() => Promise<void>> = [
    ...ROADS.flatMap(road => STEPS.map(step => () => killAt(road, step))),
    ...(['fast-forward', 'red'] as const).flatMap(road => STEPS.flatMap(step => (['throw', 'ENOSPC'] as const).map(fault => () => failAt(road, step, fault)))),
  ]
  let next = 0
  await Promise.all(Array.from({ length: POOL }, async () => {
    while (next < jobs.length) await jobs[next++]!()
  }))
  for (const step of STEPS) {
    const roads = killedOn.get(step)!
    console.log(`  [${roads.length > 0 ? 'PASS' : 'FAIL'}] ${step}: the process was killed there on ${roads.length > 0 ? roads.join(', ') : 'no road'}`)
    checks++
    if (roads.length === 0) {
      failures++
      console.log(`    no road of this proof reaches ${step}: add a road that does to ROADS in scripts/crew-fold/prove-fold-killed-at-every-step.ts, so the step is killed at least once`)
    }
  }
  const proofOfLife = readFileSync(join(rigs[0]!.scratch, 'verify.log'), 'utf8')
  check('the verify command ran in these folds', proofOfLife.includes('start '), 'the first scene\'s verify log is empty')
} finally {
  for (const rig of rigs) removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
