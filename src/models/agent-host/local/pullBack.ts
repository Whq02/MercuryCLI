import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { checked, remote } from '../../hosting/compute/transport.js'
import type { SshTarget } from '../../hosting/ssh.js'

export type PullBackSource = { readonly target: SshTarget; readonly worktree: string; readonly base: string }

export type PulledBack = { readonly ref: string; readonly head: string; readonly commits: number }

export const pullBackRef = (lease: string): string => `refs/mercury/cloud/${lease}/head`

export async function fetchRunnerBundle(repo: string, bundle: string, lease: string, base: string, signal: AbortSignal): Promise<PulledBack> {
  const ref = pullBackRef(lease)
  await checked('git', ['-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--end-of-options', bundle, `+HEAD:${ref}`], { cwd: repo, signal })
  const head = await checked('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { cwd: repo, signal })
  const commits = Number(await checked('git', ['rev-list', '--count', '--end-of-options', `${base}..${ref}`], { cwd: repo, signal }))
  return { ref, head, commits }
}

export async function pullBack(source: PullBackSource, repo: string, lease: string, held: string, signal: AbortSignal): Promise<PulledBack | null> {
  const scratch = mkdtempSync(join(tmpdir(), 'runner-pullback-'))
  try {
    const bundle = join(scratch, 'head.bundle')
    await remote(source.target, `set -eu; cd ${q(source.worktree)}; head=$(git rev-parse --verify HEAD); [ "$head" = ${q(held)} ] || [ "$head" = ${q(source.base)} ] || git bundle create --quiet - HEAD ${q('^' + source.base)}`, { signal, outputFile: bundle })
    if (statSync(bundle).size === 0) return null
    return await fetchRunnerBundle(repo, bundle, lease, source.base, signal)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
