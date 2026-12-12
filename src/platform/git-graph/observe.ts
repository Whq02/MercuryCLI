
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { projectScopePathspec } from '../files/projectBoundary.js'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join as joinPath } from 'node:path'
import { gitArgs, gitArgsAsync } from '../git/spawnArgs.js'
import {
  classifyAsyncFailure,
  notARepoNote,
  parseWorktreeList,
  tryGitAsync,
} from '../git/worktrees.js'
import { readConflictRegions } from './conflictRegionStore.js'
import type {
  GitCommitMeta,
  GitConflict,
  GitDiff,
  GitHunk,
  GitStatus,
  GitUnavailable,
  GitWorktreeInfo,
} from './contracts.js'

const MAX_BUFFER = 16 * 1024 * 1024
const MAX_HUNKS = 200
const MAX_HUNK_LINES = 120
const MAX_CONFLICT_LINES = 80
const GIT_TIMEOUT_MS = 30_000

export function git(root: string, args: string[]): string {
  return execFileSync('git', gitArgs(args, root), {
    windowsHide: true,
    cwd: root,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
    env: { ...subprocessEnv(), GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

let lastProbeFailure: string | null = null

function tryGit(root: string, args: string[]): string | null {
  try {
    const out = git(root, args)
    lastProbeFailure = null
    return out
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { status?: number | null; signal?: string | null }
    lastProbeFailure =
      typeof err.status === 'number' ? null : (err.code ?? err.signal ?? 'exec-failure')
    return null
  }
}

export function isGitRepo(root: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = tryGit(root, ['rev-parse', '--is-inside-work-tree'])
    if (out === null) return false
    const verdict = out.trim()
    if (verdict === 'true') return true
    if (verdict === 'false') return false
    lastProbeFailure = 'empty-stdout'
  }
  return false
}

const notARepo = (): GitUnavailable => notARepoNote(lastProbeFailure)

const STATUS_ARGS = (root: string): string[] =>
  ['-c', 'status.relativePaths=true', 'status', '--porcelain=v2', '--branch', '--untracked-files=all', ...projectScopePathspec(root)]

type ParsedStatus = Pick<GitStatus, 'branch' | 'upstream' | 'ahead' | 'behind' | 'files' | 'head'>

function unmergedEntry(line: string) {
  const parts = line.split(' ')
  return { path: parts.slice(10).join(' '), staged: parts[1]![0]!, unstaged: parts[1]![1]!, base: parts[7]!, ours: parts[8]!, theirs: parts[9]! }
}

function parseStatusV2(raw: string): ParsedStatus {
  let head = '(unborn)'
  let branch = '(detached)'
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const files: GitStatus['files'] = []
  for (const line of raw.split('\n')) {
    if (!line) continue
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length)
      if (oid !== '(initial)') head = oid
    } else if (line.startsWith('# branch.head ')) branch = line.slice('# branch.head '.length)
    else if (line.startsWith('# branch.upstream ')) upstream = line.slice('# branch.upstream '.length)
    else if (line.startsWith('# branch.ab ')) {
      const m = line.match(/\+(\d+) -(\d+)/)
      if (m) {
        ahead = Number(m[1])
        behind = Number(m[2])
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ')
      const xy = parts[1]!
      const tail = parts.slice(line.startsWith('2 ') ? 9 : 8).join(' ')
      const [path, origPath] = tail.split('\t')
      files.push({
        path: path!,
        staged: xy[0] === '.' ? '' : xy[0]!,
        unstaged: xy[1] === '.' ? '' : xy[1]!,
        kind: 'tracked',
        ...(origPath !== undefined && { origPath }),
      })
    } else if (line.startsWith('u ')) {
      const { path, staged, unstaged } = unmergedEntry(line)
      files.push({ path, staged, unstaged, kind: 'unmerged' })
    } else if (line.startsWith('? ')) {
      files.push({ path: line.slice(2), staged: '', unstaged: '?', kind: 'untracked' })
    }
  }
  return { branch, upstream, ahead, behind, files, head }
}

function configValue(root: string, key: string): string {
  try {
    return git(root, ['config', key]).trim()
  } catch (error) {
    if ((error as { status?: unknown }).status === 1) return ''
    throw error
  }
}

export function commitIdentityLine(root: string): string | undefined {
  const name = configValue(root, 'user.name')
  const email = configValue(root, 'user.email')
  if (name !== '' && email !== '') return undefined
  const missing = [name === '' ? 'user.name' : '', email === '' ? 'user.email' : ''].filter(Boolean).join(' and ')
  return `no commit identity here (${missing} unset): apply would commit as git's guessed identity — the operator sets one with git config if the author matters; do not invent one`
}

const CONTENT_DIGEST_FILES = 500

function digestOrder(files: GitStatus['files']): GitStatus['files'] {
  return [...files].sort((a, b) => a.path.localeCompare(b.path))
}

function statMark(stats: { size: number; mtimeMs: number }): string {
  return `${stats.size}:${stats.mtimeMs}`
}

function composeStatus(root: string, parsed: ParsedStatus, hasher: ReturnType<typeof createHash>): GitStatus {
  return {
    root,
    ...parsed,
    digest: hasher.digest('hex').slice(0, 16),
    clean: parsed.files.length === 0,
  }
}

export function gitStatus(root: string): GitStatus | GitUnavailable {
  const raw = tryGit(root, STATUS_ARGS(root))
  if (raw === null) return notARepo()
  const parsed = parseStatusV2(raw)
  const hasher = createHash('sha1').update(`${parsed.head}\n${raw}`)
  digestOrder(parsed.files).forEach((f, at) => {
    try {
      hasher.update(`\n${f.path}\0`)
      hasher.update(at < CONTENT_DIGEST_FILES ? readFileSync(joinPath(root, f.path)) : statMark(statSync(joinPath(root, f.path))))
    } catch {
      hasher.update(`\n${f.path}\0DELETED`)
    }
  })
  return composeStatus(root, parsed, hasher)
}

export async function gitStatusAsync(root: string): Promise<GitStatus | GitUnavailable> {
  const status = await tryGitAsync(root, STATUS_ARGS(root))
  if (status.out === null) return classifyAsyncFailure(root, status.failure, 'git status failed')
  const raw = status.out
  const parsed = parseStatusV2(raw)
  const hasher = createHash('sha1').update(`${parsed.head}\n${raw}`)
  for (const [at, f] of digestOrder(parsed.files).entries()) {
    try {
      hasher.update(`\n${f.path}\0`)
      hasher.update(at < CONTENT_DIGEST_FILES ? await readFile(joinPath(root, f.path)) : statMark(await stat(joinPath(root, f.path))))
    } catch {
      hasher.update(`\n${f.path}\0DELETED`)
    }
  }
  return composeStatus(root, parsed, hasher)
}


export function hunkId(file: string, header: string, body: string): string {
  return `gh-${createHash('sha1').update(`${file}\n${header}\n${body}`).digest('hex').slice(0, 12)}`
}

export function parseUnifiedDiff(raw: string): { files: GitDiff['files']; hunks: GitHunk[]; truncated: boolean } {
  const files: GitDiff['files'] = []
  const hunks: GitHunk[] = []
  let truncated = false
  let currentFile: string | null = null
  let currentHunk: { header: string; lines: string[] } | null = null

  const flush = (): void => {
    if (currentFile && currentHunk) {
      if (hunks.length >= MAX_HUNKS) {
        truncated = true
      } else {
        const body = currentHunk.lines.join('\n')
        const bounded = currentHunk.lines.slice(0, MAX_HUNK_LINES)
        if (bounded.length < currentHunk.lines.length) truncated = true
        hunks.push({
          id: hunkId(currentFile, currentHunk.header, body),
          file: currentFile,
          header: currentHunk.header,
          lines: bounded,
          additions: currentHunk.lines.filter(l => l.startsWith('+')).length,
          deletions: currentHunk.lines.filter(l => l.startsWith('-')).length,
        })
      }
    }
    currentHunk = null
  }

  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      flush()
      const m = line.match(/ b\/(.+)$/)
      currentFile = m ? m[1]! : null
      if (currentFile) files.push({ path: currentFile, additions: 0, deletions: 0, binary: false })
    } else if (line.startsWith('Binary files')) {
      const f = files[files.length - 1]
      if (f) f.binary = true
    } else if (line.startsWith('@@')) {
      flush()
      currentHunk = { header: line, lines: [] }
    } else if (currentHunk && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line === '\\ No newline at end of file')) {
      currentHunk.lines.push(line)
      const f = files[files.length - 1]
      if (f) {
        if (line.startsWith('+')) f.additions++
        else if (line.startsWith('-')) f.deletions++
      }
    }
  }
  flush()
  return { files, hunks, truncated }
}

interface DiffOptions {
  scope: 'worktree' | 'staged' | 'commit' | 'range'
  ref?: string
  paths?: string[]
}

function readsAsOption(revision: string): boolean {
  return revision.trimStart().startsWith('-')
}

let gitVersion: [number, number] | undefined

function endOfOptions(root: string, command: 'walk' | 'parse'): string[] {
  if (gitVersion === undefined) {
    const found = /(\d+)\.(\d+)/.exec(tryGit(root, ['--version']) ?? '')
    if (found) gitVersion = [Number(found[1]), Number(found[2])]
  }
  if (gitVersion === undefined) return []
  const [major, minor] = gitVersion
  return major > 2 || (major === 2 && minor >= (command === 'parse' ? 30 : 24)) ? ['--end-of-options'] : []
}

export function gitDiff(root: string, opts: DiffOptions): GitDiff | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const args = ['diff', '--no-color', '--unified=3']
  if (opts.scope === 'staged') args.push('--cached')
  else if (opts.scope === 'commit') {
    if (!opts.ref || readsAsOption(opts.ref)) return { state: 'unavailable', note: "scope 'commit' needs ref (a sha)" }
    args.splice(0, args.length, 'show', '--no-color', '--unified=3', '--format=', ...endOfOptions(root, 'walk'), opts.ref)
  } else if (opts.scope === 'range') {
    if (!opts.ref?.includes('..') || readsAsOption(opts.ref)) return { state: 'unavailable', note: "scope 'range' needs ref 'A..B'" }
    args.push(...endOfOptions(root, 'walk'), opts.ref)
  }
  if (opts.paths?.length && opts.scope !== 'commit') args.push('--', ...opts.paths)
  const raw = tryGit(root, args)
  if (raw === null) return { state: 'unavailable', note: `git ${args[0]} failed for ${opts.ref ?? opts.scope}` }
  const parsed = parseUnifiedDiff(raw)
  return { scope: opts.scope, ...(opts.ref !== undefined && { ref: opts.ref }), ...parsed }
}


export function gitCommitMeta(root: string, sha: string): GitCommitMeta | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const raw = readsAsOption(sha) ? null : tryGit(root, ['show', '-s', '--format=%H%x00%an%x00%ae%x00%aI%x00%P%x00%s%x00%b', ...endOfOptions(root, 'walk'), sha])
  if (raw === null) return { state: 'unavailable', note: `no commit '${sha}' here` }
  const [full, author, email, date, parents, subject, body] = raw.split('\0')
  const nameStatus = tryGit(root, ['show', '--name-status', '--format=', ...endOfOptions(root, 'walk'), full!.trim()]) ?? ''
  const files = nameStatus
    .split('\n')
    .filter(Boolean)
    .slice(0, 200)
    .map(line => {
      const [status, ...rest] = line.split('\t')
      return { path: rest[rest.length - 1] ?? '', status: status ?? '' }
    })
  return {
    sha: full!.trim(),
    author: author ?? '',
    authorEmail: email ?? '',
    date: date ?? '',
    subject: subject ?? '',
    body: (body ?? '').trim().slice(0, 2000),
    files,
    parents: (parents ?? '').trim().split(' ').filter(Boolean),
  }
}

export function gitMergeBase(root: string, a: string, b: string): string | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const raw = readsAsOption(a) || readsAsOption(b) ? null : tryGit(root, ['merge-base', ...endOfOptions(root, 'walk'), a, b])
  if (raw === null) return { state: 'unavailable', note: `no merge base between '${a}' and '${b}'` }
  return raw.trim()
}


export function gitWorktrees(root: string): GitWorktreeInfo[] | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const raw = tryGit(root, ['worktree', 'list', '--porcelain'])
  if (raw === null) return { state: 'unavailable', note: 'git worktree list failed' }
  return parseWorktreeList(raw)
}


export function conflictId(path: string): string {
  return `gc-${createHash('sha1').update(path).digest('hex').slice(0, 10)}`
}

async function readStages(root: string, ids: string[]): Promise<Map<string, string[]>> {
  const stages = new Map<string, string[]>()
  if (!ids.length) return stages
  const argv = await gitArgsAsync(['cat-file', '--batch'], root)
  const child = spawn('git', argv, {
    windowsHide: true,
    cwd: root,
    timeout: GIT_TIMEOUT_MS,
    env: { ...subprocessEnv(), GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  async function receive(): Promise<void> {
    let header = ''
    let remaining: number | undefined
    let keep = false
    let parts: Buffer[] = []
    let at = 0
    for await (const chunk of child.stdout) {
      let bytes = chunk as Buffer
      while (bytes.length) {
        const id = ids[at]
        if (id === undefined) throw new Error('git cat-file returned an extra object')
        if (remaining === undefined) {
          const lf = bytes.indexOf(10)
          header += bytes.toString('ascii', 0, lf === -1 ? bytes.length : lf)
          if (lf === -1) break
          bytes = bytes.subarray(lf + 1)
          const [name, type, size] = header.split(' ')
          header = ''
          if (name !== id) throw new Error('git cat-file returned a different object')
          if (type === 'missing') { at++; continue }
          remaining = Number(size)
          if (!Number.isSafeInteger(remaining) || remaining < 0) throw new Error('git cat-file returned an invalid object size')
          keep = type === 'blob' && remaining <= MAX_BUFFER
          if (type === 'commit') stages.set(id, (tryGit(root, ['show', id]) ?? '').split('\n', MAX_CONFLICT_LINES))
        }
        const take = Math.min(remaining, bytes.length)
        if (keep && take) parts.push(bytes.subarray(0, take))
        remaining -= take
        bytes = bytes.subarray(take)
        if (!bytes.length) break
        if (bytes[0] !== 10) throw new Error('git cat-file returned an invalid object boundary')
        if (keep) stages.set(id, Buffer.concat(parts).toString('utf8').split('\n', MAX_CONFLICT_LINES))
        bytes = bytes.subarray(1)
        parts = []
        remaining = undefined
        at++
      }
    }
    if (at !== ids.length) throw new Error('git cat-file ended before all conflict stages arrived')
  }
  try {
    const [[code]] = await Promise.all([once(child, 'close'), pipeline([ids.join('\n') + '\n'], child.stdin), receive()])
    if (code !== 0) throw new Error(`git cat-file failed reading conflict stages (${code ?? child.signalCode})`)
    return stages
  } catch (error) {
    child.kill()
    throw error
  }
}

export async function gitConflicts(root: string, owner?: import('../../engine/run-owner/ownerKey.js').OwnerKey): Promise<GitConflict[] | GitUnavailable> {
  const status = await tryGitAsync(root, ['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=no', ...projectScopePathspec(root)])
  if (status.out === null) return classifyAsyncFailure(root, status.failure, 'git status failed')
  const unmerged = status.out.split('\0').filter(line => line.startsWith('u ')).map(unmergedEntry)
  const ids = new Set(unmerged.flatMap(file => [file.base, file.ours, file.theirs]).filter(id => !/^0+$/.test(id)))
  try {
    const stages = await readStages(root, [...ids])
    return unmerged.map(file => ({
      id: conflictId(file.path),
      path: file.path,
      base: stages.get(file.base)?.slice() ?? [''],
      ours: stages.get(file.ours)?.slice() ?? [''],
      theirs: stages.get(file.theirs)?.slice() ?? [''],
      ...(owner ? { regions: readConflictRegions(owner, root, file.path) } : {}),
    }))
  } catch (error) {
    return { state: 'unavailable', note: error instanceof Error ? error.message : String(error) }
  }
}


const MAX_FILE_AT_REF_BYTES = 400_000
const MAX_TREE_ENTRIES = 500
const MAX_COMPARE_COMMITS = 20
const MAX_COMPARE_FILES = 60

interface GitFileAtRef {
  ref: string
  path: string
  text: string
  bytes: number
  truncated: boolean
  binary: boolean
}

export function splitRefPath(
  root: string,
  rest: string,
  opts: { allowEmptyPath?: boolean } = {},
): { ref: string; path: string } | null {
  const segments = rest.split('/')
  const max = Math.min(segments.length - (opts.allowEmptyPath ? 0 : 1), 8)
  for (let i = 1; i <= max; i++) {
    const ref = segments.slice(0, i).join('/')
    if (readsAsOption(ref)) return null
    if (tryGit(root, ['rev-parse', '--verify', '--quiet', ...endOfOptions(root, 'parse'), `${ref}^{commit}`]) !== null) {
      return { ref, path: segments.slice(i).join('/') }
    }
  }
  return null
}

export function gitFileAtRef(root: string, ref: string, filePath: string): GitFileAtRef | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const raw: string | null = readsAsOption(ref) ? null : tryGit(root, ['show', ...endOfOptions(root, 'walk'), `${ref}:${filePath}`])
  if (raw === null) {
    const refOk = readsAsOption(ref) ? null : tryGit(root, ['rev-parse', '--verify', '--quiet', ...endOfOptions(root, 'parse'), `${ref}^{commit}`])
    return {
      state: 'unavailable',
      note:
        refOk === null
          ? `ref '${ref}' does not resolve to a commit here`
          : `'${filePath}' does not exist at ${ref} (check the path as of that ref)`,
    }
  }
  const bytes = Buffer.byteLength(raw, 'utf8')
  const truncated = raw.length > MAX_FILE_AT_REF_BYTES
  return {
    ref,
    path: filePath,
    text: truncated ? raw.slice(0, MAX_FILE_AT_REF_BYTES) : raw,
    bytes,
    truncated,
    binary: raw.includes('\u0000'),
  }
}

interface GitTreeEntry {
  mode: string
  type: 'blob' | 'tree' | 'commit' | 'other'
  name: string
  size: number | null
}

interface GitTreeAtRef {
  ref: string
  path: string
  entries: GitTreeEntry[]
  truncated: boolean
}

export function gitTreeAtRef(root: string, ref: string, subPath?: string): GitTreeAtRef | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const spec = subPath ? `${ref}:${subPath}` : ref
  const raw = readsAsOption(ref) ? null : tryGit(root, ['-c', 'core.quotepath=off', 'ls-tree', '-l', ...endOfOptions(root, 'walk'), spec])
  if (raw === null) {
    return {
      state: 'unavailable',
      note: `'${spec}' does not resolve to a tree (bad ref, or the path is a file/absent at that ref)`,
    }
  }
  const lines = raw.split('\n').filter(l => l.length > 0)
  const entries: GitTreeEntry[] = lines.slice(0, MAX_TREE_ENTRIES).map(line => {
    const tab = line.indexOf('\t')
    const [mode = '', type = '', , sizeRaw = ''] = line.slice(0, tab).split(/\s+/)
    const name = line.slice(tab + 1)
    return {
      mode,
      type: type === 'blob' || type === 'tree' || type === 'commit' ? type : 'other',
      name,
      size: sizeRaw === '-' || sizeRaw === '' ? null : Number(sizeRaw),
    }
  })
  return { ref, path: subPath ?? '', entries, truncated: lines.length > MAX_TREE_ENTRIES }
}

interface GitCompare {
  base: string
  head: string
  mergeBase: string
  ahead: number
  behind: number
  commitsAhead: { sha: string; subject: string }[]
  commitsBehind: { sha: string; subject: string }[]
  files: { path: string; additions: number; deletions: number }[]
  filesTruncated: boolean
}

export function gitCompare(root: string, base: string, head: string): GitCompare | GitUnavailable {
  if (!isGitRepo(root)) return notARepo()
  const counts = readsAsOption(base) || readsAsOption(head) ? null : tryGit(root, ['rev-list', '--left-right', '--count', ...endOfOptions(root, 'walk'), `${base}...${head}`])
  if (counts === null) {
    return { state: 'unavailable', note: `cannot compare '${base}...${head}' — check both refs resolve here` }
  }
  const [behindRaw = '0', aheadRaw = '0'] = counts.trim().split(/\s+/)
  const mergeBase = tryGit(root, ['merge-base', ...endOfOptions(root, 'walk'), base, head])?.trim() ?? ''
  const list = (range: string): { sha: string; subject: string }[] =>
    (tryGit(root, ['log', '--format=%H%x09%s', `-${MAX_COMPARE_COMMITS}`, ...endOfOptions(root, 'walk'), range]) ?? '')
      .split('\n')
      .filter(l => l.includes('\t'))
      .map(l => {
        const tab = l.indexOf('\t')
        return { sha: l.slice(0, tab), subject: l.slice(tab + 1) }
      })
  const numstat = tryGit(root, ['-c', 'core.quotepath=off', 'diff', '--numstat', ...endOfOptions(root, 'walk'), `${base}...${head}`]) ?? ''
  const fileLines = numstat.split('\n').filter(l => l.includes('\t'))
  const files = fileLines.slice(0, MAX_COMPARE_FILES).map(l => {
    const [a = '-', d = '-', ...rest] = l.split('\t')
    return { path: rest.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d) }
  })
  return {
    base,
    head,
    mergeBase,
    ahead: Number(aheadRaw),
    behind: Number(behindRaw),
    commitsAhead: list(`${base}..${head}`),
    commitsBehind: list(`${head}..${base}`),
    files,
    filesTruncated: fileLines.length > MAX_COMPARE_FILES,
  }
}
