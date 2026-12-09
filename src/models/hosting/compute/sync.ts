import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shQuote } from '../boxExecution.js'
import type { RunnerLease } from './lease.js'
import { checked, remote } from './transport.js'

type Selection = { repo: string; commit: string; trackedPatch?: boolean }
type Snapshot = { commit: string; pack: string; patch?: string }
async function withCommitSnapshot<T>(spec: Selection, signal: AbortSignal, use: (snapshot: Snapshot) => Promise<T>): Promise<T> {
  const scratch = mkdtempSync(join(tmpdir(), 'runner-sync-'))
  const run = { cwd: spec.repo, signal }
  try {
    const commit = await checked('git', ['rev-parse', '--verify', '--end-of-options', spec.commit + '^{commit}'], run)
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('Git did not return a commit id for the runner.')
    const root = await checked('git', ['rev-parse', '--show-toplevel'], run)
    const shallow = join(scratch, 'shallow'), pack = join(scratch, 'pack'), patch = join(scratch, 'patch')
    writeFileSync(shallow, commit + '\n')
    await checked('git', ['--shallow-file', shallow, 'pack-objects', '--revs', '--stdout'], { ...run, inputFile: shallow, outputFile: pack })
    if (spec.trackedPatch) await checked('git', ['diff', '--no-textconv', '--no-ext-diff', '--no-renames', '--submodule=short', '--binary', '--full-index', commit, '--'], { cwd: root, signal, outputFile: patch })
    return await use({ commit, pack, patch: spec.trackedPatch && statSync(patch).size ? patch : undefined })
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}
export async function syncCommit(lease: RunnerLease, spec: Selection, signal: AbortSignal): Promise<{ worktree: string; commit: string }> {
  const worktree = lease.workdir + '/repo'
  const run = { signal: AbortSignal.any([lease.signal, signal]) }
  return withCommitSnapshot(spec, run.signal, async ({ commit, pack, patch }) => {
    const cd = 'cd ' + shQuote(worktree) + ' && '
    await remote(lease.target, `set -eu; umask 077; mkdir ${shQuote(worktree)}; ${cd}git init -q${commit.length === 64 ? ' --object-format=sha256' : ''}; printf '%s\\n' ${commit} > .git/shallow; git index-pack --stdin >/dev/null; git checkout -q --detach ${commit}`, { ...run, inputFile: pack })
    if (patch) await remote(lease.target, cd + 'git apply --binary --whitespace=nowarn -', { ...run, inputFile: patch })
    return { worktree, commit }
  })
}
