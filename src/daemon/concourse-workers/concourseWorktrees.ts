import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { gitExe } from '../../platform/git/git.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { PROJECT_CONFIG_DIR_NAMES } from '../../platform/settings/projectConfig.js'
import { gitInitRefusal, projectScopePathspec } from '../../platform/files/projectBoundary.js'
import { daemonDir } from '../control/controlSocket.js'
import { ensureDirInDaemonHome } from '../control/daemonHome.js'
import { gitArgs, gitArgsAsync } from '../../platform/git/spawnArgs.js'
import { discardSetAside, releaseWorktreeLinks, removeWorktreeFolder, removeWorktreeFolderSync, setWorktreeAside, sweepSetAside, worktreeHoldsClones } from '../../platform/git/worktree/worktreeClone.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

const WORKTREE_RUNTIME_HOMES: readonly string[] = PROJECT_CONFIG_DIR_NAMES

function workerWorktreeRoot(dir: string = daemonDir()): string {
  return join(dir, 'worktrees')
}

function workerWorktreePath(runnerId: string, dir?: string): string {
  return join(workerWorktreeRoot(dir), runnerId)
}

export function inspectWorkspaceKind(
  workspaceId: string,
): { kind: 'git' } | { kind: 'plain-folder'; gitCheckError?: string } {
  try {
    statSync(join(workspaceId, '.git'))
    return { kind: 'git' }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'plain-folder' }
    }
    passedOver(error)
    return { kind: 'plain-folder', gitCheckError: errorMessage(error) }
  }
}

export function workspaceGitCheckNote(workspaceId: string, error: string): string {
  return `${workspaceId} could not be checked for git (${error}), so this session works in the folder itself, not in a worktree`
}

export function workspaceKindOf(workspaceId: string): 'git' | 'plain-folder' {
  return inspectWorkspaceKind(workspaceId).kind
}

function git(
  cwd: string,
  ...args: string[]
): { ok: boolean; stdout: string; stderr: string; unavailable?: boolean } {
  const res = spawnSync(gitExe(), gitArgs(['-C', cwd, ...args], cwd), {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...subprocessEnv(), GIT_OPTIONAL_LOCKS: '0' },
  })
  if (res.error) {
    return {
      ok: false,
      stdout: '',
      stderr: `git unavailable: ${String((res.error as Error).message ?? res.error)}`.slice(0, 400),
      unavailable: true,
    }
  }
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? '',
    stderr: (res.stderr ?? '').slice(0, 400),
  }
}

async function gitAsync(
  cwd: string,
  ...args: string[]
): Promise<{ ok: boolean; stdout: string; stderr: string; unavailable?: boolean }> {
  const argv = await gitArgsAsync(['-C', cwd, ...args], cwd)
  return await new Promise(resolveDone => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(gitExe(), argv, {
        windowsHide: true,
        env: { ...subprocessEnv(), GIT_OPTIONAL_LOCKS: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolveDone({
        ok: false,
        stdout: '',
        stderr: `git unavailable: ${String((err as Error)?.message ?? err)}`.slice(0, 400),
        unavailable: true,
      })
      return
    }
    let out = ''
    let errText = ''
    let settled = false
    const finish = (r: { ok: boolean; stdout: string; stderr: string; unavailable?: boolean }): void => {
      if (settled) return
      settled = true
      stopTimeout(timer)
      resolveDone(r)
    }
    const timer = startTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch (error) {
        passedOver(error)
      }
      finish({ ok: false, stdout: out, stderr: 'git timed out after 30s' })
    }, 30_000)
    timer.unref?.()
    child.stdout?.on('data', d => {
      out += String(d)
    })
    child.stderr?.on('data', d => {
      errText += String(d)
    })
    child.on('error', err => {
      finish({
        ok: false,
        stdout: '',
        stderr: `git unavailable: ${String((err as Error)?.message ?? err)}`.slice(0, 400),
        unavailable: true,
      })
    })
    child.on('close', code => {
      finish({ ok: code === 0, stdout: out, stderr: errText.slice(0, 400) })
    })
  })
}

type WorktreeEnsureResult =
  | { ok: true; path: string; created: boolean; branchName?: string; base?: string }
  | {
      ok: false
      code: 'no-repository' | 'git-unavailable' | 'unborn-head' | 'worktree-create-failed'
      error: string
    }

function forkBaseRef(workspaceId: string): string {
  for (const ref of ['refs/heads/main', 'refs/heads/master']) {
    if (git(workspaceId, 'rev-parse', '--verify', '--quiet', ref).ok) return ref
  }
  return 'HEAD'
}

export async function ensureWorkerWorktree(
  workspaceId: string,
  runnerId: string,
  dir?: string,
  opts?: { branchName?: string },
): Promise<WorktreeEnsureResult> {
  const prepared = async (result: Extract<WorktreeEnsureResult, { ok: true }>): Promise<WorktreeEnsureResult> => {
    try {
      const { prepareWorktreeFiles } = await import('../../platform/git/worktree/worktree.js')
      await prepareWorktreeFiles(workspaceId, result.path, workspaceId, true, undefined, result.created)
      return result
    } catch (error) {
      return { ok: false, code: 'worktree-create-failed', error: 'The worktree files could not be prepared: ' + String(error) }
    }
  }
  if (workspaceKindOf(workspaceId) === 'plain-folder') {
    const refusal = gitInitRefusal(workspaceId)
    if (refusal !== null) {
      return {
        ok: false,
        code: 'worktree-create-failed',
        error: `forking needs a git repository, and Mercury will not start one in ${workspaceId} — ${refusal.words}; launch it without a worktree`,
      }
    }
    return {
      ok: false,
      code: 'no-repository',
      error: `forking needs a git repository — ${workspaceId} has none yet`,
    }
  }
  let path: string | null = null
  const candidates = [runnerId, ...[2, 3, 4, 5, 6].map(n => `${runnerId}-${n}`)].map(id =>
    workerWorktreePath(id, dir),
  )
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      path = candidate
      break
    }
    if (existsSync(join(candidate, '.git'))) {
      const common = git(candidate, 'rev-parse', '--git-common-dir')
      let belongsHere = false
      if (common.ok) {
        try {
          const commonDir = resolve(candidate, common.stdout.trim())
          belongsHere = realpathSync(dirname(commonDir)) === realpathSync(workspaceId)
        } catch {
          belongsHere = false
        }
      }
      const head = git(candidate, 'rev-parse', '--abbrev-ref', 'HEAD')
      const onBranch = head.ok && head.stdout.trim() !== 'HEAD' ? head.stdout.trim() : undefined
      const branchMatches = opts?.branchName === undefined || onBranch === opts.branchName
      if (belongsHere && branchMatches) {
        return prepared({
          ok: true,
          path: candidate,
          created: false,
          ...(onBranch !== undefined ? { branchName: onBranch } : {}),
        })
      }
      continue
    }
    try {
      await removeWorktreeFolder(candidate)
    } catch (err) {
      return { ok: false, code: 'worktree-create-failed', error: `partial worktree unremovable: ${err}` }
    }
    path = candidate
    break
  }
  if (path === null) {
    return {
      ok: false,
      code: 'worktree-create-failed',
      error: 'every candidate worktree slot holds a retained fork — merge or clear one first',
    }
  }
  const headProbe = git(workspaceId, 'rev-parse', '--verify', '--quiet', 'HEAD')
  if (headProbe.unavailable === true) {
    return {
      ok: false,
      code: 'git-unavailable',
      error: 'git is not installed (or not on PATH) — forking needs git',
    }
  }
  if (!headProbe.ok) {
    const refusal = gitInitRefusal(workspaceId)
    if (refusal !== null) {
      return {
        ok: false,
        code: 'worktree-create-failed',
        error: `forking needs a commit, and Mercury will not make one in ${workspaceId} — ${refusal.words}; launch it without a worktree`,
      }
    }
    return {
      ok: false,
      code: 'unborn-head',
      error: `no commits yet in ${workspaceId} — one base commit unlocks forking`,
    }
  }
  if (!ensureDirInDaemonHome('the worktree root', workerWorktreeRoot(dir), dir)) {
    return {
      ok: false,
      code: 'worktree-create-failed',
      error: `the daemon directory ${dirname(workerWorktreeRoot(dir))} is gone — no worktree is carved under it`,
    }
  }
  if (opts?.branchName !== undefined) {
    const base = forkBaseRef(workspaceId)
    const ladder = [opts.branchName, ...[2, 3, 4, 5, 6].map(n => `${opts.branchName}-${n}`)]
    const branchTaken = (name: string): boolean =>
      git(workspaceId, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`).ok
    const name = ladder.find(candidate => !branchTaken(candidate)) ?? `${opts.branchName}-${Date.now().toString(36)}`
    const add = await gitAsync(workspaceId, 'worktree', 'add', '-b', name, path, base)
    if (add.ok) return prepared({ ok: true, path, created: true, branchName: name, base })
    await gitAsync(workspaceId, 'worktree', 'prune')
    const retryName = /already exists/i.test(add.stderr) ? `${opts.branchName}-${Date.now().toString(36)}` : name
    const retry = await gitAsync(workspaceId, 'worktree', 'add', '-b', retryName, path, base)
    if (retry.ok) return prepared({ ok: true, path, created: true, branchName: retryName, base })
    return {
      ok: false,
      code: 'worktree-create-failed',
      error: `git worktree add failed: ${retry.stderr || add.stderr}`,
    }
  }
  const add = await gitAsync(workspaceId, 'worktree', 'add', '--detach', path)
  if (!add.ok) {
    await gitAsync(workspaceId, 'worktree', 'prune')
    const retry = await gitAsync(workspaceId, 'worktree', 'add', '--detach', path)
    if (!retry.ok) {
      return { ok: false, code: 'worktree-create-failed', error: `git worktree add failed: ${retry.stderr || add.stderr}` }
    }
  }
  return prepared({ ok: true, path, created: true })
}

export const FORK_BASE_COMMIT_SUBJECT = 'mercury: base commit — forking unlocked'

export function initGitRepository(folder: string): { ok: boolean; error?: string } {
  const refusal = gitInitRefusal(folder)
  if (refusal !== null) {
    return { ok: false, error: `Mercury will not start a repository in ${folder} — ${refusal.words}` }
  }
  if (workspaceKindOf(folder) === 'plain-folder') {
    const init = git(folder, 'init')
    if (!init.ok) {
      return {
        ok: false,
        error: init.unavailable === true ? 'git is not installed (or not on PATH)' : init.stderr || 'git init failed',
      }
    }
  }
  const head = git(folder, 'rev-parse', '--verify', '--quiet', 'HEAD')
  if (head.ok) return { ok: true }
  const commit = git(folder, 'commit', '--allow-empty', '-m', FORK_BASE_COMMIT_SUBJECT)
  if (!commit.ok) {
    return { ok: false, error: commit.stderr || 'the base commit failed (git user.name/email may be unset)' }
  }
  return { ok: true }
}

type WorktreeDirt =
  | { kind: 'clean' }
  | { kind: 'runtime-only'; files: string[] }
  | { kind: 'authored'; files: string[] }

function dirtProbe(path: string): string[] {
  return ['status', '--porcelain', '--untracked-files=normal', ...projectScopePathspec(path)]
}

function classifyWorktreeDirt(path: string): WorktreeDirt {
  return classifyStatusRows(git(path, ...dirtProbe(path)))
}

function classifyStatusRows(status: { ok: boolean; stdout: string; stderr: string }): WorktreeDirt {
  if (!status.ok) {
    return { kind: 'authored', files: [`<unreadable: git status failed — ${status.stderr.slice(0, 120)}>`] }
  }
  const rows = status.stdout.split('\n').filter(Boolean)
  if (rows.length === 0) return { kind: 'clean' }
  const authored: string[] = []
  const runtime: string[] = []
  for (const row of rows) {
    const flags = row.slice(0, 2)
    const file = row.slice(3).replace(/^"|"$/g, '')
    const topSegment = file.split(/[\\/]/)[0] ?? file
    if (flags === '??' && WORKTREE_RUNTIME_HOMES.includes(topSegment)) runtime.push(file)
    else authored.push(file)
  }
  if (authored.length > 0) return { kind: 'authored', files: authored }
  return { kind: 'runtime-only', files: runtime }
}

interface ForkCommitState {
  committedAhead: number | null
  dirt: WorktreeDirt | null
}

function forkCommitState(
  workspaceId: string,
  branchName: string,
  worktreePath?: string,
): ForkCommitState {
  const base = forkBaseRef(workspaceId)
  const ahead = git(workspaceId, 'rev-list', '--count', `${base}..refs/heads/${branchName}`)
  const parsed = ahead.ok ? Number.parseInt(ahead.stdout.trim(), 10) : Number.NaN
  const committedAhead = Number.isFinite(parsed) ? parsed : null
  const dirt = worktreePath !== undefined && existsSync(worktreePath) ? classifyWorktreeDirt(worktreePath) : null
  return { committedAhead, dirt }
}

type WorktreeReapOutcome =
  | { outcome: 'reaped' }
  | { outcome: 'noop' }
  | { outcome: 'retained'; files: string[]; committedAhead?: number }
  | { outcome: 'held'; reason: string }

export function reapWorkerWorktree(
  workspaceId: string,
  runnerId: string,
  dir?: string,
  opts?: { branchName?: string; path?: string },
): WorktreeReapOutcome {
  const path = opts?.path ?? workerWorktreePath(runnerId, dir)
  if (!existsSync(path)) {
    git(workspaceId, 'worktree', 'prune')
    return { outcome: 'noop' }
  }
  let dirt: WorktreeDirt | undefined
  if (opts?.branchName !== undefined) {
    const state = forkCommitState(workspaceId, opts.branchName, path)
    dirt = state.dirt ?? undefined
    if (state.committedAhead !== null && state.committedAhead > 0) {
      return {
        outcome: 'retained',
        files: state.dirt?.kind === 'authored' ? state.dirt.files : [],
        committedAhead: state.committedAhead,
      }
    }
  }
  dirt ??= classifyWorktreeDirt(path)
  if (dirt.kind === 'authored') {
    logForDebugging(`[concourse/worktrees] RETAINED ${runnerId}: authored work present (${dirt.files.slice(0, 5).join(', ')}${dirt.files.length > 5 ? ', …' : ''})`)
    return { outcome: 'retained', files: dirt.files }
  }
  try {
    releaseWorktreeLinks(path)
  } catch (error) {
    logForDebugging(`[concourse/worktrees] reap of ${runnerId} keeps its worktree: ${errorMessage(error)}`, { level: 'warn' })
    return { outcome: 'held', reason: errorMessage(error) }
  }
  const aside = worktreeHoldsClones(path) ? setWorktreeAside(path) : null
  const remove = git(workspaceId, 'worktree', 'remove', '--force', path)
  if (aside !== null) discardSetAside(aside)
  else if (!remove.ok || (process.platform === 'win32' && existsSync(path))) {
    try {
      removeWorktreeFolderSync(path)
    } catch (err) {
      logForDebugging(`[concourse/worktrees] reap of ${runnerId} could not remove dir: ${err}`)
    }
  }
  git(workspaceId, 'worktree', 'prune')
  sweepSetAside(dirname(path))
  return { outcome: 'reaped' }
}
