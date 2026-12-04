import '../lib/hermetic.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

if (process.env.FOLD_ROWS_HOME !== undefined && process.env.FOLD_ROWS_HOME !== '') process.env.MERCURY_CONFIG_DIR = process.env.FOLD_ROWS_HOME
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

export const TREE = process.env.FOLD_ROWS_TREE ?? realpathSync(join(import.meta.dir, '..', '..'))
export const SELF = process.argv[1]!
export const childEnv = (more: Record<string, string> = {}): Record<string, string | undefined> => ({ ...process.env, FOLD_ROWS_HOME: process.env.MERCURY_CONFIG_DIR ?? '', ...more })
export const shPath = (path: string): string => `'${path.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`
export const gateCmd = (file: string): string => `while [ ! -f ${shPath(file)} ]; do sleep 0.02; done`
export async function pool<T>(items: readonly T[], limit: number, fn: (item: T, at: number) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const at = next++
      await fn(items[at]!, at)
    }
  }))
}
export function spawnAsync(args: string[], options: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number } = {}): Promise<{ status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) child.kill('SIGKILL')
    }, options.timeoutMs ?? 120_000)
    timer.unref?.()
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('close', (status, signal) => {
      settled = true
      clearTimeout(timer)
      resolve({ status, signal, stdout, stderr })
    })
  })
}
const scratches: string[] = []

const GIT_ENV = { GIT_AUTHOR_NAME: 'p', GIT_AUTHOR_EMAIL: 'p@e.invalid', GIT_COMMITTER_NAME: 'p', GIT_COMMITTER_EMAIL: 'p@e.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }
export const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
export const gitOk = (cwd: string, ...args: string[]): boolean => {
  try {
    git(cwd, ...args)
    return true
  } catch {
    return false
  }
}
export const put = (base: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(base, rel)), { recursive: true })
  writeFileSync(join(base, rel), text)
}
function walk(root: string, dir: string, out: Map<string, string>): void {
  for (const name of readdirSync(join(root, dir)).sort()) {
    const rel = dir ? `${dir}/${name}` : name
    if (rel === '.git' || rel === '.mercury') continue
    const stat = lstatSync(join(root, rel))
    if (stat.isDirectory()) walk(root, rel, out)
    else out.set(rel, createHash('sha256').update(readFileSync(join(root, rel))).digest('hex'))
  }
}
export const state = (root: string, branch: string) => {
  const files = new Map<string, string>()
  walk(root, '', files)
  return { head: git(root, 'rev-parse', `refs/heads/${branch}`), index: readFileSync(join(git(root, 'rev-parse', '--absolute-git-dir'), 'index')), files: JSON.stringify([...files]) }
}

type RowScope = { pointer: string; lines: string[]; checks: number; failures: number }
const rowScope = new AsyncLocalStorage<RowScope>()
let checks = 0
let failures = 0
let pointer = ''
export const check = (label: string, ok: boolean, detail = ''): void => {
  const scope = rowScope.getStore()
  if (scope !== undefined) {
    scope.checks++
    if (!ok) scope.failures++
    scope.lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — fix: ${scope.pointer}`}`)
    return
  }
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — fix: ${pointer}`}`)
}

export type World = { scratch: string; root: string; lane: (name: string) => string }
export function world(label: string, files: Record<string, string>): World {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `fold-rows-${label}-`)))
  scratches.push(scratch)
  const root = join(scratch, 'repo')
  mkdirSync(root)
  git(root, 'init', '--quiet', '--initial-branch=working')
  git(root, 'config', 'core.autocrlf', 'false')
  for (const [rel, text] of Object.entries(files)) put(root, rel, text)
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', 'base')
  return {
    scratch,
    root,
    lane: name => {
      const path = join(root, '.mercury', 'worktrees', name)
      mkdirSync(dirname(path), { recursive: true })
      git(root, 'worktree', 'add', '--quiet', '-b', `worktree-${name}`, path, 'HEAD')
      return path
    },
  }
}

const VERIFY = `#!/bin/sh\nif [ -f planted-red ]; then echo "verify: planted-red"; exit 43; fi\nif [ -f hang ]; then sleep 600; fi\nif [ -f slow ]; then sleep 3; fi\nexit 0\n`
export const BASE = { 'app.txt': 'a\nb\nc\nd\ne\nf\ng\nh\n', 'verify.sh': VERIFY, 'other.txt': 'other\n', '.gitignore': '*.log\n.mercury/\n' }

type LaneSaid = { path: string; placed: string[]; verdict: { status: string; reason?: string; next?: string; laneBranch?: string } | null; line: string | null; words: string }
export async function laneRun(w: World, settings: Record<string, unknown>, ask: { mode: string; slug: string; mergeBack?: boolean; completed?: boolean; files?: Record<string, string> }): Promise<{ said: LaneSaid | null; out: string }> {
  const home = join(w.scratch, `home-${ask.slug}`)
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify(settings))
  const run = await spawnAsync([SELF, '--lane', JSON.stringify(ask)], { cwd: w.root, env: childEnv({ FOLD_ROWS_HOME: home }) })
  const at = run.stdout.indexOf('LANE ')
  return { said: at === -1 ? null : (JSON.parse(run.stdout.slice(at + 5)) as LaneSaid), out: `${run.stdout.slice(-300)} ${run.stderr.slice(-600)}` }
}

export async function childFold(worktreePath: string, env: Record<string, string>, request: Record<string, unknown> = {}) {
  return spawnAsync([SELF, '--child', JSON.stringify({ worktreePath, verifyCmd: 'sh verify.sh', target: 'working', ...request })], { env: childEnv(env) })
}

if (process.argv[2] === '--lane') {
  const ask = JSON.parse(process.argv[3]!) as { mode: 'crew' | 'session'; slug: string; mergeBack?: boolean; completed?: boolean; files?: Record<string, string> }
  const worktree = await import(join(TREE, 'src/platform/git/worktree/worktree.ts'))
  const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
  const processState = await import(join(TREE, 'src/boot/process-state/processState.ts'))
  let path = ''
  if (ask.mode === 'crew') {
    const created = await worktree.createCrewmateWorktree(ask.slug, { foldersBehindLaunch: true })
    await created.ready
    path = created.worktreePath
  } else {
    const { enableConfigs } = await import(join(TREE, 'src/platform/config/globalConfig.ts'))
    enableConfigs()
    processState.setIsInteractive(true)
    const session = await worktree.createWorktreeForSession(processState.getSessionId(), ask.slug)
    await processState.runStepsHeldForTrust()
    path = session.worktreePath
  }
  const tree = await baseline.readWorktreeSpawnTree(path)
  const placed = tree === null ? [] : execFileSync('git', ['diff-tree', '-r', '--name-only', 'HEAD', tree], { cwd: path, encoding: 'utf8' }).trim().split('\n').filter(name => name !== '')
  put(path, 'made.txt', 'made by the lane\n')
  for (const [rel, text] of Object.entries(ask.files ?? {})) put(path, rel, text)
  const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
  const { crewWorktreeResultLine, crewWorktreeLeftWords } = await import(join(TREE, 'src/crew/crewmates/crewWorktreeReminder.ts'))
  const verdict = ask.mode === 'crew' ? await foldFinishedLane({ agentId: ask.slug.replace(/^agent-/, ''), worktreePath: path, completed: ask.completed ?? true, ...(ask.mergeBack !== undefined ? { mergeBack: ask.mergeBack } : {}) }) : null
  console.log(`LANE ${JSON.stringify({ path, placed, verdict, line: crewWorktreeResultLine({ worktreePath: path }, Date.now()), words: crewWorktreeLeftWords(path) })}`)
  process.exit(0)
}
if (process.argv[2] === '--door') {
  const ask = JSON.parse(process.argv[3]!) as { head: string; leader: string; follower: string; release: string }
  const { foldLane, foldFinishedLane, foldQueueRows } = await import(join(TREE, 'src/crew/fold/door.ts'))
  const reminder = await import(join(TREE, 'src/crew/crewmates/crewWorktreeReminder.ts'))
  const told = { leader: false, follower: false }
  let queued: string | null = null
  const heardFrom = async (which: 'leader' | 'follower'): Promise<boolean> => {
    for (let waited = 0; waited < 400 && !told[which]; waited++) await new Promise(resolve => setTimeout(resolve, 25))
    return told[which]
  }
  const head = foldLane({ worktreePath: ask.head, target: 'working', verifyCmd: gateCmd(ask.release) })
  for (let waited = 0; waited < 400; waited++) {
    const rows = (await foldQueueRows(process.cwd())) as Array<{ laneId: string; step: string; state: string }>
    if (rows.some(row => row.laneId === 'head' && row.step === 'fold-verify' && row.state !== 'settled')) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const one = foldFinishedLane({ agentId: 'aaaa1111', worktreePath: ask.leader, completed: true, mergeBack: true }, { onWaiting: () => { told.leader = true } })
  const leaderWaits = await heardFrom('leader')
  const two = foldFinishedLane({ agentId: 'bbbb2222', worktreePath: ask.follower, completed: true, mergeBack: true }, { onWaiting: () => { told.follower = true; queued ??= reminder.crewWorktreeResultLine({ worktreePath: ask.follower }, Date.now()) } })
  const followerWaits = await heardFrom('follower')
  put(ask.follower, 'extra.txt', 'made after the capture\n')
  writeFileSync(ask.release, '')
  const [, v1, v2] = await Promise.all([head, one, two])
  const said = (path: string, verdict: unknown) => ({ verdict, line: reminder.crewWorktreeResultLine({ worktreePath: path }, Date.now()), words: reminder.crewWorktreeLeftWords(path) })
  console.log(`DOOR ${JSON.stringify({ waited: leaderWaits && followerWaits, queued, leader: said(ask.leader, v1), follower: said(ask.follower, v2) })}`)
  process.exit(0)
}
if (process.argv[2] === '--child') {
  const { foldLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
  const dies = async (request: { worktreePath: string }): Promise<void> => {
    put(request.worktreePath, 'other.txt', 'other\nhalf\n')
    put(request.worktreePath, 'rogue2.txt', 'rogue\n')
    process.kill(process.pid, 'SIGKILL')
    await new Promise(resolve => setTimeout(resolve, 60_000))
  }
  const exitNow = (): void => {
    void import(join(TREE, 'src/platform/processes/cleanupRegistry.ts')).then(async registry => {
      await registry.runCleanupFunctions().catch(() => {})
      process.exit(0)
    })
  }
  const stop = new AbortController()
  let stoppedAt = 0
  if (process.env.FOLD_ROWS_EXIT_ON_FILE !== undefined) {
    const marker = process.env.FOLD_ROWS_EXIT_ON_FILE
    const poll = setInterval(() => {
      if (existsSync(marker)) {
        clearInterval(poll)
        exitNow()
      }
    }, 20)
    poll.unref?.()
  } else if (process.env.FOLD_ROWS_ABORT_ON_FILE !== undefined) {
    const marker = process.env.FOLD_ROWS_ABORT_ON_FILE
    const poll = setInterval(() => {
      if (existsSync(marker)) {
        clearInterval(poll)
        stoppedAt = Date.now()
        stop.abort()
      }
    }, 20)
    poll.unref?.()
  } else if (process.env.FOLD_ROWS_EXIT_AFTER_MS !== undefined) {
    setTimeout(exitNow, Number(process.env.FOLD_ROWS_EXIT_AFTER_MS))
  }
  const puts = process.env.FOLD_ROWS_RECONCILE_PUTS
  const resolves = async (request: { worktreePath: string }): Promise<void> => {
    for (const [rel, text] of Object.entries(JSON.parse(puts!) as Record<string, string>)) put(request.worktreePath, rel, text)
  }
  const verdict = await foldLane(JSON.parse(process.argv[3]!), { ...(process.env.FOLD_ROWS_RECONCILE_DIES === '1' ? { reconcile: dies } : puts !== undefined ? { reconcile: resolves } : {}), ...(process.env.FOLD_ROWS_ABORT_ON_FILE !== undefined ? { signal: stop.signal } : {}) })
  if (stoppedAt > 0) console.log(`STOPPED ${Date.now() - stoppedAt}`)
  console.log(`VERDICT ${JSON.stringify(verdict)}`)
  process.exit(0)
}


const WATCHDOG_MS = 1_500_000

export async function runRows(scenarios: Record<string, () => Promise<void>>, where: Record<string, string>, concurrency = 4): Promise<never> {
  const only = process.argv[2]
  const watchdog = setTimeout(() => {
    console.log(`\nTIMEOUT — these fold rows ran past ${WATCHDOG_MS / 1000}s: a fold or its verify command never returned; the last section printed above names the row. fix: ${pointer}`)
    process.exit(1)
  }, WATCHDOG_MS)
  watchdog.unref?.()
  const selected = Object.entries(scenarios).filter(([name]) => only === undefined || only === name)
  const results = new Array<{ name: string; scope: RowScope }>(selected.length)
  const limit = only !== undefined ? 1 : Math.max(1, concurrency)
  await pool(selected, limit, async ([name, run], at) => {
    const scope: RowScope = { pointer: where[name] ?? `add a line for ${name} to WHERE in ${SELF}`, lines: [], checks: 0, failures: 0 }
    await rowScope.run(scope, async () => {
      if (where[name] === undefined) check(`${name} says where to mend what it proves`, false)
      try {
        await run()
      } catch (error) {
        check(`${name} threw`, false, String((error as Error).stack ?? error))
      }
    })
    results[at] = { name, scope }
  })
  for (const { name, scope } of results) {
    console.log(`\n── ${name} ──`)
    for (const line of scope.lines) console.log(line)
    checks += scope.checks
    failures += scope.failures
  }
  for (const scratch of scratches) if (existsSync(scratch)) removeScratch(scratch)
  console.log(`\n${checks} checks, ${failures} failures`)
  process.exit(failures ? 1 : 0)
}
