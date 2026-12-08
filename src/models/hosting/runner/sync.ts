import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shQuote } from '../boxExecution.js'
import type { HostRunner } from '../ssh.js'
import type { RunnerLease } from './lease.js'
import { checked, remote } from './transport.js'

export async function syncCommit(lease: RunnerLease, spec: { repo: string; commit: string; trackedPatch?: boolean }, _runner: HostRunner, signal: AbortSignal): Promise<{ worktree: string; commit: string }> {
  const worktree = lease.workdir + '/repo'
  const scratch = mkdtempSync(join(tmpdir(), 'runner-sync-'))
  const run = { cwd: spec.repo, signal: AbortSignal.any([lease.signal, signal]) }
  try {
    const commit = await checked('git', ['rev-parse', '--verify', '--end-of-options', spec.commit + '^{commit}'], run)
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('Git did not return a commit id for the runner.')
    const root = await checked('git', ['rev-parse', '--show-toplevel'], run)
    const shallow = join(scratch, 'shallow'), pack = join(scratch, 'pack'), patch = join(scratch, 'patch')
    writeFileSync(shallow, commit + '\n')
    await checked('git', ['--shallow-file', shallow, 'pack-objects', '--revs', '--stdout'], { ...run, inputFile: shallow, outputFile: pack })
    if (spec.trackedPatch) await checked('git', ['diff', '--no-textconv', '--no-ext-diff', '--no-renames', '--binary', '--full-index', commit, '--'], { cwd: root, signal: run.signal, outputFile: patch })
    lease.touch()
    const cd = 'cd ' + shQuote(worktree) + ' && '
    await remote(lease.target, `set -eu; umask 077; mkdir ${shQuote(worktree)}; ${cd}git init -q${commit.length === 64 ? ' --object-format=sha256' : ''}; printf '%s\\n' ${commit} > .git/shallow; git index-pack --stdin >/dev/null; git checkout -q --detach ${commit}`, { ...run, inputFile: pack })
    if (spec.trackedPatch && statSync(patch).size) await remote(lease.target, cd + 'git apply --binary --whitespace=nowarn -', { ...run, inputFile: patch })
    lease.touch()
    return { worktree, commit }
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}
