import { execFile } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { conventionsForProfile } from '../../../sessions/instructions/compositionOrder.js'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { checked, remote } from '../../hosting/compute/transport.js'
import type { SshTarget } from '../../hosting/ssh.js'
const runGit = promisify(execFile)

type PullBackSource = { readonly target: SshTarget; readonly worktree: string; readonly base: string }

export type PulledCommit = { readonly id: string; readonly subject: string }
export type PulledLink = { readonly path: string; readonly target: string; readonly kind: 'symlink' | 'gitlink' }
export type PulledAdvisories = {
  readonly steers?: readonly string[]
  readonly links?: readonly PulledLink[]
  readonly collides?: readonly (readonly [string, string])[]
  readonly controlChars?: readonly string[]
  readonly uninspected?: string
}
export type PulledBack = PulledAdvisories & {
  readonly ref: string
  readonly head: string
  readonly commits: number
  readonly log: readonly PulledCommit[]
}

const STEERING_DIRS = new Set(['.mercury', '.devcontainer', '.vscode', '.husky', '.githooks'])
const STEERING_FILES = new Set(['.mcp.json', '.envrc', '.gitattributes', '.gitmodules', '.lfsconfig', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yml', '.pre-commit-config.yaml'])
const CONTROL_CHAR_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/
const CONTROL_CHAR_PATH = /[\p{Cc}\p{Cf}]/u
const MAX_INSPECT_BYTES = 64 * 1024 * 1024

export const stripControlChars = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()

function instructionTargets(): readonly string[] {
  const targets = new Set<string>()
  const add = (raw: string | null | undefined): void => {
    if (!raw) return
    const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()
    if (norm) targets.add(norm)
  }
  for (const convention of conventionsForProfile('auto')) {
    for (const file of convention.projectDirFiles('.')) add(file)
    for (const file of convention.localDirFiles ? convention.localDirFiles('.') : [convention.localDirFile('.')]) add(file)
    for (const dir of convention.projectRulesDirs('.')) add(dir)
    for (const name of convention.instructionFileNames) add(name)
  }
  return [...targets]
}

const INSTRUCTION_TARGETS = instructionTargets()

function isSteeringPath(path: string, referenced: ReadonlySet<string>, hooksDir: string | null): boolean {
  const lower = path.toLowerCase()
  if (referenced.has(lower)) return true
  if (hooksDir !== null && (lower === hooksDir || lower.startsWith(`${hooksDir}/`))) return true
  const parts = lower.split('/')
  const base = parts.at(-1) ?? ''
  if (STEERING_FILES.has(base)) return true
  if (parts.some(part => STEERING_DIRS.has(part))) return true
  for (const target of INSTRUCTION_TARGETS) {
    if (lower === target || lower.endsWith(`/${target}`) || lower.startsWith(`${target}/`) || lower.includes(`/${target}/`)) return true
  }
  return false
}

async function gitRaw(repo: string, args: string[], signal: AbortSignal, maxBuffer = MAX_INSPECT_BYTES): Promise<Buffer> {
  const { stdout } = await runGit('git', args, {
    cwd: repo,
    signal,
    encoding: 'buffer',
    maxBuffer,
    env: { PATH: hostEnv().PATH, HOME: hostEnv().HOME, USERPROFILE: hostEnv().USERPROFILE, SystemRoot: hostEnv().SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  })
  return stdout
}

async function repoHooksDir(repo: string, signal: AbortSignal): Promise<string | null> {
  try {
    const raw = (await gitRaw(repo, ['config', '--get', 'core.hooksPath'], signal)).toString('utf8').trim()
    if (!raw) return null
    const rel = raw.startsWith('/') ? relative(repo, raw) : raw
    if (!rel || rel.startsWith('..')) return null
    return rel.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()
  } catch {
    return null
  }
}

type TreeEntry = { mode: string; type: string; oid: string; path: string }

function parseLsTree(buf: Buffer): TreeEntry[] {
  const out: TreeEntry[] = []
  let start = 0
  while (start < buf.length) {
    const end = buf.indexOf(0, start)
    if (end < 0) break
    const line = buf.subarray(start, end).toString('utf8')
    start = end + 1
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, oid] = line.slice(0, tab).split(' ')
    if (mode && type && oid) out.push({ mode, type, oid, path: line.slice(tab + 1) })
  }
  return out
}

function parseNulPaths(buf: Buffer): string[] {
  return buf.toString('utf8').split('\0').filter(Boolean)
}

function referencedCommandPaths(entries: readonly TreeEntry[], contents: readonly string[]): Set<string> {
  const ref = new Set<string>()
  const known = new Set(entries.map(e => e.path.toLowerCase()))
  for (const text of contents) {
    const tokens = text.match(/(?:\.\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g) ?? []
    for (const token of tokens) {
      const norm = token.replace(/^\.\//, '').toLowerCase()
      if (known.has(norm)) ref.add(norm)
    }
  }
  return ref
}

async function inspectPulled(repo: string, base: string, ref: string, signal: AbortSignal, since: string, maxBuffer: number): Promise<{ log: PulledCommit[] } & PulledAdvisories> {
  const [logBuf, diffBuf, refTreeBuf, baseTreeBuf, hooksDir] = await Promise.all([
    gitRaw(repo, ['log', '-z', '--format=%H%x1f%s', `${since}..${ref}`], signal, maxBuffer),
    gitRaw(repo, ['diff', '--name-only', '-z', '--no-renames', base, ref], signal, maxBuffer),
    gitRaw(repo, ['ls-tree', '-r', '-z', ref], signal, maxBuffer),
    gitRaw(repo, ['ls-tree', '-r', '-z', base], signal, maxBuffer),
    repoHooksDir(repo, signal),
  ])
  const log: PulledCommit[] = []
  for (const row of logBuf.toString('utf8').split('\0')) {
    if (!row) continue
    const sep = row.indexOf('\x1f')
    if (sep < 0) continue
    log.push({ id: row.slice(0, sep), subject: stripControlChars(row.slice(sep + 1)) })
  }
  const changed = parseNulPaths(diffBuf)
  const changedSet = new Set(changed)
  const refEntries = parseLsTree(refTreeBuf)
  const baseEntries = parseLsTree(baseTreeBuf)
  const baseSettings = baseEntries.filter(e => e.type === 'blob' && /^\.mercury\/(?:settings(?:\.local)?|mcp)\.json$/i.test(e.path))
  const baseSettingsText = await Promise.all(baseSettings.map(async e => (await gitRaw(repo, ['cat-file', 'blob', e.oid], signal, maxBuffer)).toString('utf8')))
  const referenced = referencedCommandPaths(refEntries, baseSettingsText)

  const steers: string[] = []
  const controlChars = new Set<string>()
  const refByPath = new Map(refEntries.map(e => [e.path, e]))
  for (const path of changed) {
    if (!isSteeringPath(path, referenced, hooksDir)) continue
    steers.push(path)
    if (CONTROL_CHAR_PATH.test(path)) controlChars.add(path)
    const entry = refByPath.get(path)
    if (entry && entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755')) {
      const content = (await gitRaw(repo, ['cat-file', 'blob', entry.oid], signal, maxBuffer)).toString('utf8')
      if (CONTROL_CHAR_TEXT.test(content)) controlChars.add(path)
    }
  }

  const links: PulledLink[] = []
  for (const entry of refEntries) {
    if (!changedSet.has(entry.path)) continue
    if (entry.mode === '120000') {
      const rawTarget = (await gitRaw(repo, ['cat-file', 'blob', entry.oid], signal, maxBuffer)).toString('utf8')
      if (CONTROL_CHAR_PATH.test(entry.path) || CONTROL_CHAR_PATH.test(rawTarget)) controlChars.add(entry.path)
      links.push({ path: entry.path, target: stripControlChars(rawTarget), kind: 'symlink' })
    } else if (entry.mode === '160000') {
      links.push({ path: entry.path, target: entry.oid, kind: 'gitlink' })
    }
  }

  const byLower = new Map<string, Set<string>>()
  for (const entry of [...refEntries, ...baseEntries]) {
    const lower = entry.path.toLowerCase()
    let set = byLower.get(lower)
    if (!set) { set = new Set(); byLower.set(lower, set) }
    set.add(entry.path)
  }
  const collidePairs = new Map<string, readonly [string, string]>()
  for (const path of changed) {
    const group = byLower.get(path.toLowerCase())
    if (!group || group.size < 2) continue
    for (const other of group) {
      if (other === path) continue
      const pair: readonly [string, string] = path < other ? [path, other] : [other, path]
      collidePairs.set(`${pair[0]}\0${pair[1]}`, pair)
    }
  }
  const collides = [...collidePairs.values()]
  return {
    log,
    ...(steers.length ? { steers } : {}),
    ...(links.length ? { links } : {}),
    ...(collides.length ? { collides } : {}),
    ...(controlChars.size ? { controlChars: [...controlChars] } : {}),
  }
}

export const pullBackRef = (lease: string): string => `refs/mercury/cloud/${lease}/head`

const BUNDLE_HEADERS = ['# v2 git bundle\n', '# v3 git bundle\n'] as const

function assertBundleHeader(bundle: string): void {
  const fd = openSync(bundle, 'r')
  const head = Buffer.alloc(16)
  let n = 0
  try {
    n = readSync(fd, head, 0, head.length, 0)
  } finally {
    closeSync(fd)
  }
  const text = head.subarray(0, n).toString('utf8')
  if (!BUNDLE_HEADERS.includes(text as (typeof BUNDLE_HEADERS)[number])) {
    throw new Error('The runner returned a file that is not a Git bundle; nothing was fetched.')
  }
}

export async function fetchRunnerBundle(repo: string, bundle: string, lease: string, base: string, signal: AbortSignal, options: { readonly since?: string; readonly maxInspectBytes?: number } = {}): Promise<PulledBack> {
  assertBundleHeader(bundle)
  const ref = pullBackRef(lease)
  await checked('git', ['-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--end-of-options', bundle, `+HEAD:${ref}`], { cwd: repo, signal })
  const head = await checked('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { cwd: repo, signal })
  const commits = Number(await checked('git', ['rev-list', '--count', '--end-of-options', `${base}..${ref}`], { cwd: repo, signal }))
  try {
    const inspected = await inspectPulled(repo, base, ref, signal, options.since ?? base, options.maxInspectBytes ?? MAX_INSPECT_BYTES)
    return { ref, head, commits, ...inspected }
  } catch (error) {
    if (signal.aborted) throw error
    const raw = error instanceof Error ? error.message : String(error)
    const cause = /maxBuffer|MAXBUFFER/i.test(raw) ? 'it is too large' : stripControlChars(raw).slice(0, 120) || 'git failed'
    return { ref, head, commits, log: [], uninspected: `what came back could not be inspected (${cause}); nothing in it has been checked, so read every file before you merge` }
  }
}

export async function pullBack(source: PullBackSource, repo: string, lease: string, held: string, signal: AbortSignal): Promise<PulledBack | null> {
  const scratch = mkdtempSync(join(tmpdir(), 'runner-pullback-'))
  try {
    const bundle = join(scratch, 'head.bundle')
    await remote(source.target, `set -eu; cd ${q(source.worktree)}; head=$(git rev-parse --verify HEAD); [ "$head" = ${q(held)} ] || [ "$head" = ${q(source.base)} ] || git bundle create --quiet - HEAD ${q('^' + source.base)}`, { signal, outputFile: bundle })
    if (statSync(bundle).size === 0) return null
    return await fetchRunnerBundle(repo, bundle, lease, source.base, signal, { since: held })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
