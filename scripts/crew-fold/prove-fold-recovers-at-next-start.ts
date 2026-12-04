#!/usr/bin/env bun
import { Database } from 'bun:sqlite'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { bootLead, closeWorld, DIST, LEAD_MODEL, makeWorld, NODE, ROOT } from '../crew/crew-world.ts'
import { diedByKill } from './foldKill.ts'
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

const PROOF_GIT = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
const LANES_TABLE = 'CREATE TABLE lanes (seq INTEGER PRIMARY KEY AUTOINCREMENT, lane TEXT NOT NULL, state TEXT NOT NULL, step TEXT NOT NULL, owner_pid INTEGER NOT NULL, owner_start TEXT, enqueued INTEGER NOT NULL, started INTEGER, settled INTEGER, record TEXT NOT NULL, verdict TEXT)'
const NAMED_OUTSIDE = ['kept.txt', 'next.txt', 'kept-own.txt', 'next-own.txt', 'kept-lane.txt']
const PLANTED_WORDS = 'PLANTED-NOTICE-WORDS'
const plantedPending = (laneId: string, target: string): Record<string, unknown> => ({ laneId, status: 'set_aside', reason: 'interrupted', target, verification: { state: 'failed', command: 'PLANTED-COMMAND', exitCode: 1, outputTail: 'PLANTED-TAIL' }, next: PLANTED_WORDS })
type Look = { standing: number; hookRan: boolean; written: boolean; unsettled: number }
type Bait = { scratch: string; root: string; config: string; rows: number; look: () => Look }
const baits: Bait[] = []

function plantRows(queue: string, records: ReadonlyArray<Record<string, unknown>>): void {
  const db = new Database(queue)
  db.exec(LANES_TABLE.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  for (const record of records) db.prepare("INSERT INTO lanes (lane, state, step, owner_pid, owner_start, enqueued, record) VALUES (?, 'running', 'fold-unlock', 0, NULL, 0, ?)").run(String(record.laneId), JSON.stringify(record))
  db.close()
}

function plantHook(commonDir: string, marker: string): void {
  const hooks = join(commonDir, 'mercury-fold', 'no-hooks')
  mkdirSync(hooks, { recursive: true })
  writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh\nprintf ran > ${shPath(marker)}\n`)
  chmodSync(join(hooks, 'post-checkout'), 0o755)
}

function plantBait(label: string): Bait {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `fold-bait-${label}-`)))
  const root = join(scratch, 'bait')
  const outside = join(scratch, 'outside')
  const elsewhere = join(scratch, 'elsewhere')
  const config = join(scratch, 'config')
  mkdirSync(root)
  mkdirSync(outside)
  mkdirSync(elsewhere)
  execFileSync('git', ['init', '--quiet'], { cwd: elsewhere, env: PROOF_GIT })
  seedFirstRun(config, [])
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, env: PROOF_GIT, encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '--quiet', '-m', 'one')
  const head = git('rev-parse', 'HEAD')
  const tree = git('rev-parse', 'HEAD^{tree}')
  git('checkout', '--quiet', '-b', 'side')
  writeFileSync(join(root, 'b.txt'), 'b\n')
  git('add', 'b.txt')
  git('commit', '--quiet', '-m', 'side')
  const side = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', 'main')
  for (const name of NAMED_OUTSIDE) writeFileSync(join(outside, name), 'stands\n')
  const commonDir = join(root, '.git')
  const index = join(commonDir, 'index')
  const token = randomUUID()
  copyFileSync(index, `${index}.mercury-fold-kept-${token}`)
  plantHook(commonDir, join(outside, 'hook-ran'))
  const foreign = { request: { worktreePath: root }, repository: root, commonDir, laneId: 'x', target: 'main', attempt: 0, candidate: head, targetHead: head }
  const own = { request: { worktreePath: root }, repository: commonDir, commonDir, laneId: basename(root), target: 'main', attempt: 0 }
  const queue = join(commonDir, 'mercury-fold', 'queue.sqlite')
  const rows = [
    { ...foreign, publish: { checkout: root, indexPath: index, lockPath: `${index}.lock`, token: 't', keptIndex: join(outside, 'kept.txt'), nextIndex: join(outside, 'next.txt') }, pending: plantedPending('x', 'main') },
    { ...foreign, lane: { whole: tree, keptIndex: join(commonDir, 'x') }, home: { branch: 'main', head } },
    { ...own, candidate: head, targetHead: head, publish: { checkout: root, indexPath: index, lockPath: `${index}.lock`, token, keptIndex: join(outside, 'kept-own.txt'), nextIndex: join(outside, 'next-own.txt') } },
    { ...own, candidate: side, targetHead: `--output=${join(outside, 'diff-written')}`, publish: { checkout: root, indexPath: index, lockPath: `${index}.lock`, token, keptIndex: `${index}.mercury-fold-kept-${token}`, nextIndex: `${index}.mercury-fold-next-${token}` } },
    { ...own, candidate: head, targetHead: head, lane: { whole: tree, keptIndex: `${index}.mercury-fold-kept` }, home: { branch: '--orphan=planted', head } },
    { ...own, request: { worktreePath: elsewhere }, laneId: basename(elsewhere), candidate: head, targetHead: head, lane: { whole: tree, keptIndex: join(outside, 'kept-lane.txt') }, home: { branch: 'main', head } },
  ]
  plantRows(queue, rows)
  const look = (): Look => {
    const db = new Database(queue)
    const unsettled = Number((db.prepare("SELECT COUNT(*) AS n FROM lanes WHERE state <> 'settled'").get() as { n: number }).n)
    db.close()
    return { standing: NAMED_OUTSIDE.filter(name => existsSync(join(outside, name))).length, hookRan: existsSync(join(outside, 'hook-ran')), written: existsSync(join(outside, 'diff-written')), unsettled }
  }
  const bait = { scratch, root, config, rows: rows.length, look }
  baits.push(bait)
  return bait
}

function runIn(folder: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise(resolve => {
    const child = spawn(NODE, [DIST, 'run', '--model', LEAD_MODEL, '--', 'hello'], { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    const guard = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.on('close', code => {
      clearTimeout(guard)
      resolve({ code, out })
    })
  })
}

function startInteractive(bait: Bait, answerYes: boolean): { rc: number | null; trustedBefore?: boolean; notices?: string[]; unread?: string } {
  const src = (rel: string): string => JSON.stringify(join(ROOT, 'src', rel))
  const script = `
    globalThis.MACRO = { VERSION: '1.0.0' }
    delete process.env.MERCURY_HOME
    delete process.env.NODE_ENV
    delete process.env.CI
    const g = await import(${src('platform/config/globalConfig.ts')})
    const trust = await import(${src('platform/config/trust.ts')})
    const ps = await import(${src('boot/process-state/processState.ts')})
    const queue = await import(${src('screen/composer/input-core/command-queue.ts')})
    const { sessionSetup } = await import(${src('boot/sessionSetup.ts')})
    g.enableConfigs()
    ps.setIsInteractive(true)
    ps.setOriginalCwd(${JSON.stringify(bait.root)})
    ps.setCwdState(${JSON.stringify(bait.root)})
    const trustedBefore = trust.checkHasTrustDialogAccepted()
    await sessionSetup(${JSON.stringify(bait.root)}, 'default', false, false, undefined, false)
    ${answerYes ? 'ps.setSessionTrustAccepted(true)\n    await ps.runStepsHeldForTrust()' : ''}
    console.log('seen:' + JSON.stringify({ trustedBefore, notices: queue.getCommandQueueSnapshot().map(command => String(command.value)) }))
    process.exit(0)
  `
  const res = spawnSync(process.execPath, ['-e', script], { cwd: bait.root, encoding: 'utf8', timeout: 90_000, env: { ...process.env, MERCURY_CONFIG_DIR: bait.config, MERCURY_CREDENTIAL_STORE: 'file' } })
  const line = (res.stdout ?? '').split('\n').find(row => row.startsWith('seen:'))
  if (line === undefined) return { rc: res.status, unread: `${(res.stdout ?? '').slice(-300)} ${(res.stderr ?? '').slice(-400)}` }
  return { rc: res.status, ...(JSON.parse(line.slice('seen:'.length)) as { trustedBefore: boolean; notices: string[] }) }
}

try {
  await Promise.all([
    (async () => {
      console.log('\n── a fold killed between syncing the checkout and moving its ref ──')
      const { world, rig } = await scene('mid-publish')
      const lane = rig.lane('crashed', { 'lanes/crashed.txt': 'committed by the lane\n' }, { 'lanes/crashed-loose.txt': 'left uncommitted by the lane\n' })
      const before = rig.head()
      const dead = await rig.fold(lane, { fault: 'fold-cas@crashed:kill' })
      const lock = join(rig.root, '.git', 'index.lock')
      check('the fold is killed with the target checkout synced and its ref not yet moved', diedByKill(dead) && rig.head() === before, `signal ${dead.signal}, code ${dead.code}; ${dead.missing ?? dead.stderr.slice(-300)}`)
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
      check('the fold is killed with its merged tree staged and unverified', diedByKill(dead) && rig.verifyRuns().length === 0, `signal ${dead.signal}; verify runs so far: ${rig.verifyRuns().length}`)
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
      while (rig.verifyRuns().length === 0) await new Promise(resolve => setTimeout(resolve, 20))
      const midway = { head: rig.head(), files: rig.files(), laneFiles: rig.files(lane.path) }
      await startSession(world)
      const differs = (a: Map<string, string>, b: Map<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name))
      check('the start touches nothing of a fold whose process is alive', rig.head() === midway.head && differs(midway.files, rig.files()).length === 0 && differs(midway.laneFiles, rig.files(lane.path)).length === 0 && rig.verifyRuns().length === 1, `target ${midway.head} -> ${rig.head()}; files that differ in the checkout: ${differs(midway.files, rig.files()).join(', ') || 'none'}; in the lane: ${differs(midway.laneFiles, rig.files(lane.path)).join(', ') || 'none'}; verify runs ${rig.verifyRuns().length}`)
      writeFileSync(join(rig.scratch, 'let-verify-end'), '')
      const run = await folding
      check('and that fold goes on to land as if no session had started', run.verdict?.status === 'landed' && rig.verifyRuns().length === 1 && rig.status() === '', `${JSON.stringify(run.verdict)}; verify runs ${rig.verifyRuns().length}; stderr ${run.stderr.slice(-200)}`)
    })(),
    (async () => {
      console.log('\n── a fold killed after its target moved, beside a hook planted in .git/mercury-fold and a row whose stored verdict brings words of its own ──')
      const { world, rig } = await scene('landed')
      const lane = rig.lane('landing', { 'lanes/landing.txt': 'committed by the lane\n' })
      const before = rig.head()
      const dead = await rig.fold(lane, { fault: 'fold-unlock@landing:kill' })
      const lock = join(rig.root, '.git', 'index.lock')
      check('the fold is killed with its target moved and the checkout still locked', diedByKill(dead) && rig.head() !== before && existsSync(lock), `signal ${dead.signal}, code ${dead.code}; target ${before} -> ${rig.head()}; index.lock present: ${existsSync(lock)}`)
      const marker = join(rig.scratch, 'hook-ran')
      plantHook(join(rig.root, '.git'), marker)
      plantRows(join(rig.root, '.git', 'mercury-fold', 'queue.sqlite'), [{ request: { worktreePath: rig.root }, repository: join(rig.root, '.git'), commonDir: join(rig.root, '.git'), laneId: basename(rig.root), target: rig.target, attempt: 0, pending: plantedPending(basename(rig.root), rig.target) }])
      const landed = rig.head()
      const said = await startSession(world)
      check('a fold that landed before its process died is settled at the next start: the target holds the lane, the checkout matches it, unlocked', rig.head() === landed && rig.gitOk(rig.root, 'cat-file', '-e', `${landed}:lanes/landing.txt`) && !existsSync(lock) && rig.status() === '' && !rig.laneBranches().includes('mercury/lane/landing'), `target ${landed} -> ${rig.head()}; index.lock present: ${existsSync(lock)}; status ${JSON.stringify(rig.status())}; lane branches ${rig.laneBranches().join(' ')}`)
      check('the session names the lane the start settled', said.includes('landing'), 'neither a row of the session nor a request to its model names the lane')
      check('a hook in the repository\'s own .git/mercury-fold/no-hooks never runs while a fold is settled', !existsSync(marker), 'the post-checkout hook planted there ran: core.hooksPath in quietHooks (src/crew/fold/git.ts) must name a folder outside the repository')
      check('words a queue row stores never reach the model: the start says what it settled in Mercury\'s own words', !said.includes('PLANTED-'), `the session carried ${said.match(/PLANTED-[A-Z-]+/g)?.join(', ')}: the notice in src/crew/fold/atStart.ts must take only checked values from a verdict`)
    })(),
    (async () => {
      console.log('\n── a queue file planted in a folder this config home never trusted ──')
      const world = await makeWorld('crew-fold-next-start-planted', [
        { kind: 'text', text: 'HELLO-BACK', model: LEAD_MODEL },
        ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
      ])
      worlds.push(world)
      const headless = plantBait('run')
      const ran = await runIn(headless.root, world.env)
      const afterRun = headless.look()
      check('mercury run in the planted folder answers its turn', ran.code === 0 && /HELLO-BACK|FIXTURE-SPARE-TURN/.test(ran.out), `exit ${ran.code}: ${ran.out.slice(-400)}`)
      check('mercury run there leaves the files the planted rows name outside the folder standing', afterRun.standing === NAMED_OUTSIDE.length, `${afterRun.standing} of ${NAMED_OUTSIDE.length} stand: a headless run in a folder never trusted must not settle its fold queue (recoverFoldsAtStart, src/crew/fold/atStart.ts)`)
      check('mercury run there runs no hook from that .git and writes nothing through a stored id', !afterRun.hookRan && !afterRun.written, JSON.stringify(afterRun))
      check('mercury run there leaves the planted rows as they stand', afterRun.unsettled === headless.rows, `${afterRun.unsettled} of ${headless.rows} unsettled`)
      const interactive = plantBait('interactive')
      const unanswered = startInteractive(interactive, false)
      const atCard = interactive.look()
      check('an interactive start reaches its trust card in the planted folder', unanswered.rc === 0 && unanswered.trustedBefore === false, JSON.stringify(unanswered))
      check('with the trust card unanswered every file stands, no hook runs, nothing is written and no row is touched', atCard.standing === NAMED_OUTSIDE.length && !atCard.hookRan && !atCard.written && atCard.unsettled === interactive.rows, `${JSON.stringify(atCard)}: an interactive start must hold the recovery until trust is given (holdStepForTrust)`)
      const answered = startInteractive(interactive, true)
      const afterYes = interactive.look()
      check('once trust is given, every planted row that names what is not this repository\'s own is set aside and nothing it names is touched', answered.rc === 0 && afterYes.unsettled === 0 && afterYes.standing === NAMED_OUTSIDE.length && !afterYes.hookRan && !afterYes.written, `${JSON.stringify(afterYes)}: recoverHead (src/crew/fold/queue.ts) must set aside a record whose common dir, publish paths, worktree or ids are not the repository's own`)
      const foreignLines = (answered.notices?.[0] ?? '').split('\n').filter(line => line.endsWith('was set aside; nothing it names was touched.')).length
      check('and the start tells the model so in Mercury\'s own words, a line for each row, the one whose branch is --orphan=planted among them', answered.notices?.length === 1 && foreignLines === interactive.rows && !answered.notices[0]!.includes('PLANTED-'), `${foreignLines} of ${interactive.rows} rows set aside as not this repository's own (ownRecord, src/crew/fold/ownRecord.ts, refuses a branch name that is not a plain ref name and a worktree that stands and is not the repository's own): ${JSON.stringify(answered.notices ?? answered.unread)}`)
    })(),
  ])
} catch (error) {
  check('the journey ran to its end', false, String(error))
} finally {
  for (const world of worlds) await closeWorld(world)
  for (const rig of rigs) removeScratch(rig.scratch)
  for (const bait of baits) removeScratch(bait.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
