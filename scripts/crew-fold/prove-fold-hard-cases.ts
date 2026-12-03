#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { heldFileRetriesApply } from '../../src/platform/host-os/files.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { diedByKill } from './foldKill.ts'
import { openFoldRig, shPath, type FoldRig, type LaneSpec } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: a waiting fold finishes or undoes a dead head before its own turn (recoverHead in src/crew/fold/queue.ts); a lane id met again keeps the earlier capture under its own ref (keepLaneRef in src/crew/fold/capture.ts); what verify leaves behind never reaches the published commit, and the lane\'s worktree is put back as it was (restoreLane in src/crew/fold/queue.ts); an index another program holds open is put in place through renameWithWin32Retry (enterCaptured and settleLaneWorktree in src/crew/fold/queue.ts, syncCheckout and undoPublish in src/crew/fold/publish.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold hard-cases proof ran past 300s: a fold never returned; the last section printed above names the case. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const door = await import('../../src/crew/fold/door.ts')
const { openFoldStore } = await import('../../src/crew/fold/store.ts')
const rigs: FoldRig[] = []
const holders: ChildProcess[] = []
function rigFor(label: string): FoldRig {
  const rig = openFoldRig(`fold-hard-${label}`)
  rigs.push(rig)
  return rig
}
const verifiedTrees = (rig: FoldRig): Set<string> => new Set(rig.verifyRuns().filter(run => run.outcome === 'green').map(run => run.tree))
const gitAs = (rig: FoldRig, args: string): string => `git -C ${shPath(rig.root)} -c user.name=proof -c user.email=proof@example.invalid ${args}`
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const INDEXES = [["a lane's index", 'fold-stage'], ["the target checkout's index", 'fold-index']] as const
const indexFolder = (rig: FoldRig, lane: LaneSpec, step: string): string => (step === 'fold-stage' ? rig.git(lane.path, 'rev-parse', '--absolute-git-dir') : join(rig.root, '.git'))
const leftBeside = (folder: string): string[] => readdirSync(folder).filter(name => name.startsWith('index.')).sort()
async function holdOpen(path: string): Promise<{ held: boolean; letGo: () => Promise<void> }> {
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$held = [System.IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'Read', 'ReadWrite'); [Console]::Out.WriteLine('HELD'); [Console]::Out.Flush(); [System.Threading.Thread]::Sleep(120000)`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  holders.push(child)
  const gone = new Promise<void>(resolve => {
    child.once('exit', () => resolve())
    child.once('error', () => resolve())
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const held = await Promise.race([
    new Promise<boolean>(resolve => child.stdout?.on('data', (chunk: Buffer) => { if (chunk.toString('utf8').includes('HELD')) resolve(true) })),
    gone.then(() => false),
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 30_000) }),
  ])
  clearTimeout(timer)
  return {
    held,
    letGo: async () => {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) process.kill(child.pid)
      await gone
    },
  }
}

try {
  await Promise.all([
    (async () => {
      console.log('\n── the fold at the head of the queue dies while others wait ──')
      const rig = rigFor('dead-head')
      const lanes = ['doomed', 'second', 'third'].map(name => rig.lane(name, { [`lanes/${name}.txt`]: `committed by ${name}\n` }))
      writeFileSync(rig.hookPath, `while [ ! -f ${shPath(join(rig.scratch, 'release'))} ]; do sleep 0.02; done\n`)
      const head = rig.fold(lanes[0]!, { fault: 'fold-cas@doomed:kill' })
      for (let waited = 0; rig.verifyRuns().length === 0 && waited < 20_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20))
      const notified = new Set<string>()
      const behind = [
        rig.fold(lanes[1]!, { onWaiting: () => { notified.add('second') } }),
        rig.fold(lanes[2]!, { onWaiting: () => { notified.add('third') } }),
      ]
      for (let waited = 0; (await door.foldQueueRows(rig.root)).length < 3 && waited < 30_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20))
      for (let waited = 0; notified.size < 2 && waited < 5_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20))
      writeFileSync(join(rig.scratch, 'release'), '')
      const [doomed, second, third] = await Promise.all([head, ...behind])
      check('the two lanes queued behind the doomed one while it verified', second!.waiting.length > 0 && third!.waiting.length > 0, `waiting rows: ${second!.waiting.length} and ${third!.waiting.length}`)
      check('the doomed process is killed mid-publish and the two behind it still land', diedByKill(doomed!) && second!.verdict?.status === 'landed' && third!.verdict?.status === 'landed', `doomed: signal ${doomed!.signal}; second: ${JSON.stringify(second!.verdict)} ${second!.stderr.slice(-200)}; third: ${JSON.stringify(third!.verdict)} ${third!.stderr.slice(-200)}`)
      const landedAt = rig.head()
      check('the target is a verified tree, its checkout is clean and unlocked, and both survivors are on it', verifiedTrees(rig).has(rig.treeOf(landedAt)) && rig.status() === '' && !existsSync(join(rig.root, '.git', 'index.lock')) && ['second', 'third'].every(name => rig.gitOk(rig.root, 'cat-file', '-e', `${landedAt}:lanes/${name}.txt`)), `tree ${rig.treeOf(landedAt)}; verified ${[...verifiedTrees(rig)].join(' ')}; status ${JSON.stringify(rig.status())}; lock ${existsSync(join(rig.root, '.git', 'index.lock'))}`)
      const again = await rig.fold(lanes[0]!)
      check('the dead lane lost nothing: folding it again lands it on top', again.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/doomed.txt`) && rig.status() === '' && rig.laneBranches().length === 0, `${JSON.stringify(again.verdict)}; lane branches ${rig.laneBranches().join(', ')}`)
    })(),
    (async () => {
      console.log('\n── one lane folded by two processes at once ──')
      const rig = rigFor('twice')
      const lane = rig.lane('twin', { 'lanes/twin.txt': 'committed\n' }, { 'lanes/twin-loose.txt': 'uncommitted\n' })
      const base = rig.head()
      const racing = rig.race([lane, lane])
      await racing.ready
      racing.go()
      const [one, two] = await racing.runs
      const head = rig.head()
      check('both answer, the lane is on the target once, and nothing is left half-done', one!.verdict !== null && two!.verdict !== null && [one, two].some(run => run!.verdict?.status === 'landed') && rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/twin-loose.txt`) && Number(rig.git(rig.root, 'rev-list', '--count', `${base}..${head}`)) <= 2 && rig.status() === '' && !existsSync(join(rig.root, '.git', 'index.lock')) && rig.laneBranches().length === 0, `${JSON.stringify(one!.verdict)} | ${JSON.stringify(two!.verdict)}; commits added: ${rig.git(rig.root, 'rev-list', '--count', `${base}..${head}`)}; status ${JSON.stringify(rig.status())}; lane branches ${rig.laneBranches().join(', ')}`)
    })(),
    (async () => {
      console.log('\n── a lane id met a second time ──')
      const rig = rigFor('reused-id')
      const first = rig.lane('dup', { 'lanes/first-dup.txt': 'the first lane named dup\n', 'planted-red': 'fails verify\n' })
      const aside = await rig.fold(first)
      check('the first lane named dup is set aside on mercury/lane/dup', aside.verdict?.status === 'set_aside' && rig.laneBranches().includes('mercury/lane/dup'), JSON.stringify(aside.verdict))
      rig.git(rig.root, 'worktree', 'remove', '--force', first.path)
      rig.git(rig.root, 'update-ref', '-d', 'refs/heads/lane-dup')
      const second = rig.lane('dup', { 'lanes/second-dup.txt': 'another lane, same name\n' })
      const landed = await rig.fold(second)
      check('a new lane with the same name lands', landed.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/second-dup.txt`) && !rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:planted-red`), JSON.stringify(landed.verdict))
      check('and every commit of the first lane is still reachable from a branch', first.commits.every(commit => rig.git(rig.root, 'branch', '--all', '--contains', commit) !== ''), `branches: ${rig.git(rig.root, 'branch', '--all', '--format=%(refname:short)').replaceAll('\n', ' ')}`)
    })(),
    (async () => {
      console.log('\n── what the verify command leaves behind ──')
      const rig = rigFor('debris-green')
      const lane = rig.lane('builder', { 'lanes/builder.txt': 'committed\n' })
      writeFileSync(rig.hookPath, "mkdir -p build && printf 'built\\n' > build/out.txt && printf 'verify scribbled here\\n' >> app.txt\n")
      const run = await rig.fold(lane)
      const head = rig.head()
      check('a green lane lands as it was captured: nothing verify wrote is in the published commit or the target checkout', run.verdict?.status === 'landed' && !rig.gitOk(rig.root, 'cat-file', '-e', `${head}:build/out.txt`) && rig.git(rig.root, 'show', `${head}:app.txt`) === 'base' && readFileSync(join(rig.root, 'app.txt'), 'utf8') === 'base\n' && !existsSync(join(rig.root, 'build/out.txt')) && rig.status() === '', `${JSON.stringify(run.verdict)}; app.txt on the target: ${JSON.stringify(rig.git(rig.root, 'show', `${head}:app.txt`))}; status ${JSON.stringify(rig.status())}`)
    })(),
    (async () => {
      const rig = rigFor('debris-red')
      const lane = rig.lane('breaker', { 'lanes/breaker.txt': 'committed\n', 'planted-red': 'fails verify\n' }, { 'lanes/breaker-loose.txt': 'uncommitted\n' })
      writeFileSync(rig.hookPath, "printf 'verify scribbled here\\n' >> app.txt\n")
      const run = await rig.fold(lane)
      check('a red lane\'s worktree gets its tracked files back as the lane left them, and the rescue branch holds none of verify\'s edits', run.verdict?.status === 'set_aside' && readFileSync(join(lane.path, 'app.txt'), 'utf8') === 'base\n' && existsSync(join(lane.path, 'lanes/breaker-loose.txt')) && rig.git(rig.root, 'show', 'mercury/lane/breaker:app.txt') === 'base', `${JSON.stringify(run.verdict)}; app.txt in the lane: ${JSON.stringify(readFileSync(join(lane.path, 'app.txt'), 'utf8'))}`)
    })(),
    (async () => {
      console.log('\n── a verify command that floods its output ──')
      const rig = rigFor('flood')
      const lane = rig.lane('noisy', { 'lanes/noisy.txt': 'committed\n', 'planted-red': 'fails verify\n' })
      writeFileSync(rig.hookPath, 'yes "a line of verify output that repeats" | head -c 20000000\n')
      const run = await rig.fold(lane)
      const tail = String(run.verdict?.verification?.outputTail ?? '')
      check('twenty megabytes of output end in a verdict with a short tail, in seconds', run.verdict?.status === 'set_aside' && run.verdict.reason === 'verify_failed' && tail.length > 0 && tail.length <= 4096 && tail.includes('planted-red') && run.ms < 60_000, `${Math.round(run.ms)} ms; tail of ${tail.length} characters: ${JSON.stringify(tail.slice(-160))}; verdict status ${run.verdict?.status} ${run.verdict?.reason}`)
    })(),
    (async () => {
      console.log('\n── the user commits to the target while verify runs ──')
      const rig = rigFor('user-conflict')
      const lane = rig.lane('late', { 'app.txt': 'changed by the lane\n' })
      const onceFlag = shPath(join(rig.scratch, 'once'))
      writeFileSync(rig.hookPath, `if [ ! -f ${onceFlag} ]; then touch ${onceFlag}; printf 'changed by the user\\n' > ${shPath(join(rig.root, 'app.txt'))}; ${gitAs(rig, 'commit -q -am "the user edits app.txt"')}; fi\n`)
      const run = await rig.fold(lane)
      check('a commit that conflicts with the lane blocks the fold on its second attempt and stays the target\'s head', run.verdict?.status === 'merge_blocked' && run.verdict.reason === 'conflicts' && rig.git(rig.root, 'show', `${rig.head()}:app.txt`) === 'changed by the user' && rig.status() === '' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', lane.commits[0]!, 'mercury/lane/late'), `${JSON.stringify(run.verdict)}; app.txt on the target: ${rig.git(rig.root, 'show', `${rig.head()}:app.txt`)}; status ${JSON.stringify(rig.status())}`)
    })(),
    (async () => {
      const rig = rigFor('user-edit')
      const lane = rig.lane('racer', { 'app.txt': 'changed by the lane\n' })
      writeFileSync(rig.hookPath, `printf 'the user is typing\\n' > ${shPath(join(rig.root, 'app.txt'))}\n`)
      const before = rig.head()
      const run = await rig.fold(lane)
      check('an uncommitted edit the user makes while verify runs refuses the publish and survives it', run.verdict?.reason === 'target_overlap' && rig.head() === before && readFileSync(join(rig.root, 'app.txt'), 'utf8') === 'the user is typing\n' && rig.laneBranches().includes('mercury/lane/racer'), `${JSON.stringify(run.verdict)}; app.txt in the checkout: ${JSON.stringify(readFileSync(join(rig.root, 'app.txt'), 'utf8'))}`)
    })(),
    (async () => {
      console.log('\n── a lane with no branch, a lane that is gone, a target that is gone ──')
      const rig = rigFor('odd-lanes')
      const detachedPath = join(rig.scratch, 'lanes', 'detached')
      rig.git(rig.root, 'worktree', 'add', '--quiet', '--detach', detachedPath, rig.target)
      rig.put(detachedPath, 'lanes/detached.txt', 'committed on a detached HEAD\n')
      rig.git(detachedPath, 'add', '--all')
      rig.git(detachedPath, 'commit', '--quiet', '-m', 'detached work')
      const detached = { id: 'detached', path: detachedPath, branch: '', commits: [rig.git(detachedPath, 'rev-parse', 'HEAD')], loose: [] }
      const run = await rig.fold(detached)
      check('a lane on a detached HEAD lands', run.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/detached.txt`) && rig.status() === '', JSON.stringify(run.verdict))
      const gone = rig.lane('gone', { 'lanes/gone.txt': 'committed\n' })
      removeScratch(gone.path)
      const missing = await rig.fold(gone)
      check('a lane whose worktree is gone is answered lane_unreadable and its branch keeps its commit', missing.verdict?.reason === 'lane_unreadable' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', gone.commits[0]!, 'lane-gone'), JSON.stringify(missing.verdict))
      const orphan = rig.lane('orphan', { 'lanes/orphan.txt': 'committed\n' })
      const nowhere = await rig.fold(orphan, { target: 'no-such-branch' })
      check('a target that does not exist is answered no_target and the lane keeps its commit on its lane branch', nowhere.verdict?.reason === 'no_target' && nowhere.verdict.status !== 'landed' && rig.git(rig.root, 'branch', '--all', '--contains', orphan.commits[0]!) !== '', JSON.stringify(nowhere.verdict))
    })(),
    (async () => {
      console.log('\n── a fold killed mid-publish whose lane is removed before the recovery ──')
      const rig = rigFor('lane-removed')
      const lane = rig.lane('removed', { 'lanes/removed.txt': 'committed\n' }, { 'lanes/removed-loose.txt': 'uncommitted\n' })
      const before = { head: rig.head(), files: rig.files() }
      const lock = join(rig.root, '.git', 'index.lock')
      const dead = await rig.fold(lane, { fault: 'fold-cas@removed:kill' })
      check("the fold is killed holding the target checkout's index.lock, its ref not moved", diedByKill(dead) && existsSync(lock) && rig.head() === before.head, `signal ${dead.signal}, code ${dead.code}; index.lock present: ${existsSync(lock)}; target ${before.head} -> ${rig.head()}`)
      removeScratch(lane.path)
      const recovered = await rig.recover()
      const verdict = recovered.verdicts[0]
      const status = rig.gitOk(rig.root, 'status', '--porcelain') ? rig.status() : 'git status fails'
      const after = rig.files()
      const changed = [...new Set([...before.files.keys(), ...after.keys()])].filter(name => before.files.get(name) !== after.get(name))
      check("with its lane removed, the recovery releases the lock, puts the checkout's index and files back and says the fold was interrupted", recovered.verdicts.length === 1 && verdict?.status === 'set_aside' && verdict.reason === 'interrupted' && !existsSync(lock) && status === '' && changed.length === 0 && rig.head() === before.head, `${JSON.stringify(recovered.verdicts)}; index.lock present: ${existsSync(lock)}; status ${JSON.stringify(status)}; files that differ: ${changed.join(', ') || 'none'}; a record whose lane worktree no longer exists is the repository's own with its lane part dropped (ownRecord in src/crew/fold/ownRecord.ts)`)
      check("and the lane's commit and uncommitted file are on the branch the verdict names", verdict?.laneBranch === 'mercury/lane/removed' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', lane.commits[0]!, 'mercury/lane/removed') && rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/removed:lanes/removed-loose.txt'), JSON.stringify(verdict))
      const later = await rig.fold(rig.lane('later', { 'lanes/later.txt': 'committed\n' }))
      check('a later fold onto that target lands and is not answered target_busy', later.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/later.txt`) && rig.status() === '' && !existsSync(lock), `${JSON.stringify(later.verdict)}; stderr ${later.stderr.slice(-200)}`)
    })(),
  ])

  console.log('\n── an index another program holds open without delete sharing ──')
  if (!heldFileRetriesApply()) console.log("  [SKIP] a lane's index and the target checkout's index held open by another program — an open file never stands in the way of a rename here (heldFileRetriesApply)")
  else {
    for (const [what, step] of INDEXES) {
      const rig = rigFor(`held-${step}`)
      const lane = rig.lane(`brief-${step}`, { [`lanes/${step}.txt`]: 'committed\n' }, { [`lanes/${step}-loose.txt`]: 'uncommitted\n' })
      const folder = indexFolder(rig, lane, step)
      const store = await openFoldStore(join(rig.root, '.git'))
      const holder = await holdOpen(join(folder, 'index'))
      let answered = false
      const folding = rig.fold(lane).finally(() => { answered = true })
      let reached = false
      for (let waited = 0; !reached && !answered && waited < 120_000; waited += 5) {
        reached = store.rows().some(row => row.laneId === lane.id && row.step === step)
        if (!reached) await pause(5)
      }
      await pause(200)
      await holder.letGo()
      const run = await folding
      store.close()
      check(`${what} another program holds open without delete sharing until about 200 ms after the fold goes to put it in place: the fold lands and nothing of it is left beside that index`, holder.held && reached && run.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/${step}-loose.txt`) && rig.status() === '' && rig.status(lane.path) === '' && leftBeside(folder).length === 0, `holder ${holder.held ? 'held' : 'never held'} the index; ${step} ${reached ? 'reached' : 'never reached'}; ${JSON.stringify(run.verdict)}; status ${JSON.stringify(rig.status())}; left beside the index: ${leftBeside(folder).join(', ') || 'nothing'}`)
    }
    for (const [what, step] of INDEXES) {
      const rig = rigFor(`kept-${step}`)
      const lane = rig.lane(`kept-${step}`, { [`lanes/${step}.txt`]: 'committed\n' }, { [`lanes/${step}-loose.txt`]: 'uncommitted\n' })
      const folder = indexFolder(rig, lane, step)
      const index = join(folder, 'index')
      const watched = step === 'fold-stage' ? lane.path : rig.root
      const before = { head: rig.head(), laneHead: rig.git(lane.path, 'rev-parse', 'HEAD'), index: readFileSync(index), files: rig.files(watched) }
      const holder = await holdOpen(index)
      const run = await rig.fold(lane)
      const after = { head: rig.head(), laneHead: rig.git(lane.path, 'rev-parse', 'HEAD'), index: readFileSync(index), files: rig.files(watched), left: leftBeside(folder) }
      await holder.letGo()
      const changed = [...new Set([...before.files.keys(), ...after.files.keys()])].filter(name => before.files.get(name) !== after.files.get(name))
      check(`${what} held open for good: the fold is set aside, the target does not move, and that index, its files and the lane's commits are as they were`, holder.held && run.verdict?.status === 'set_aside' && run.verdict.reason === 'interrupted' && after.head === before.head && after.laneHead === before.laneHead && after.index.equals(before.index) && changed.length === 0 && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', lane.commits[0]!, `mercury/lane/${lane.id}`) && rig.gitOk(rig.root, 'cat-file', '-e', `mercury/lane/${lane.id}:lanes/${step}-loose.txt`), `holder ${holder.held ? 'held' : 'never held'} the index; ${JSON.stringify(run.verdict)}; target ${before.head} -> ${after.head}; lane HEAD ${before.laneHead} -> ${after.laneHead}; index same ${after.index.equals(before.index)}; files that differ: ${changed.join(', ') || 'none'}`)
      check(`${what} held open for good: nothing of the fold is left beside that index, no capture of it, no copy kept of it and no lock`, after.left.length === 0, `left beside the index: ${after.left.join(', ')}`)
      const again = await rig.fold(lane)
      check(`${what}: once the other program lets go, the same lane lands`, again.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/${step}-loose.txt`) && rig.status() === '' && leftBeside(folder).length === 0, `${JSON.stringify(again.verdict)}; status ${JSON.stringify(rig.status())}; left beside the index: ${leftBeside(folder).join(', ') || 'nothing'}`)
    }
  }

  console.log('\n── twenty lanes at once ──')
  {
    const rig = rigFor('twenty')
    const lanes = Array.from({ length: 20 }, (_, at) => rig.lane(`lane${at}`, { [`lanes/lane${at}.txt`]: `committed by lane${at}\n` }))
    const racing = rig.race(lanes)
    await racing.ready
    const started = performance.now()
    racing.go()
    const runs = await racing.runs
    const seconds = (performance.now() - started) / 1000
    const head = rig.head()
    check(`all twenty land (${seconds.toFixed(1)} s), each on a verified tree, with a clean checkout and no lane branch left`, runs.every(run => run.verdict?.status === 'landed') && lanes.every(lane => rig.gitOk(rig.root, 'cat-file', '-e', `${head}:lanes/${lane.id}.txt`)) && runs.every(run => verifiedTrees(rig).has(rig.treeOf(String(run.verdict?.commitSha)))) && rig.status() === '' && rig.laneBranches().length === 0 && !rig.verifyOverlapped(), `${runs.filter(run => run.verdict?.status !== 'landed').map(run => `${JSON.stringify(run.verdict)} ${run.stderr.slice(-200)}`).join(' | ') || 'all landed'}; status ${JSON.stringify(rig.status())}; lane branches ${rig.laneBranches().length}; overlap ${rig.verifyOverlapped()}`)
  }
} finally {
  for (const child of holders) if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) process.kill(child.pid)
  for (const rig of rigs) removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
