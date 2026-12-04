import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { memoize } from 'lodash-es'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { gitExe } from '../../platform/git/gitExe.js'
import { parseWorktreeList } from '../../platform/git/worktrees.js'
import { execFileNoThrowWithCwd } from '../../platform/processes/execFileNoThrow.js'
import { FOLD_STORE_FOLDER } from './contracts.js'

const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024
const RUN_LIMIT_MS = 10 * 60 * 1000
const FALLBACK_NAME = 'Mercury'
const FALLBACK_EMAIL = 'mercury@localhost'
export const GITLINK_MODE = '160000'
const SYMLINK_MODE = '120000'
const PATHS_PER_CALL = 400
const ABSENT_MODE = '000000'
const USAGE_EXIT = 129
export const MERGE_ATTRIBUTES_FROM: readonly [number, number] = [2, 43]
export const FOLD_GIT_FLOOR: readonly [number, number] = [2, 30]
const PLAIN_MODES = new Set(['100644', '100755'])

type GitAnswer = { code: number; stdout: string; stderr: string }
type GitCall = { index?: string; input?: string; env?: NodeJS.ProcessEnv }

class GitRefusal extends Error {
  constructor(
    words: string,
    readonly answer: GitAnswer,
  ) {
    super(words)
  }
}

const firstLine = (text: string): string => text.trim().split('\n')[0] ?? ''
const records = (text: string): string[] => text.split('\0').filter(record => record !== '')

async function git(cwd: string, args: string[], call: GitCall = {}): Promise<GitAnswer> {
  const result = await execFileNoThrowWithCwd(gitExe(), args, {
    cwd,
    maxBuffer: OUTPUT_LIMIT_BYTES,
    timeout: RUN_LIMIT_MS,
    ...(call.input !== undefined ? { input: call.input } : { stdin: 'ignore' as const }),
    env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(call.index !== undefined ? { GIT_INDEX_FILE: call.index } : {}), ...call.env },
  })
  return { code: result.code, stdout: result.stdout, stderr: result.stderr }
}

async function gitSaid(cwd: string, args: string[], call: GitCall = {}): Promise<string> {
  const answer = await git(cwd, args, call)
  if (answer.code !== 0) throw new GitRefusal(`git ${args.find(word => !word.startsWith('-') && !word.includes('=')) ?? args[0]} exited ${answer.code}: ${firstLine(answer.stderr) || firstLine(answer.stdout) || 'it said nothing'}`, answer)
  return answer.stdout
}

export type WorktreeFacts = { root: string; gitDir: string; commonDir: string; indexPath: string; head: string; branch: string | null }

export async function worktreeFacts(path: string): Promise<WorktreeFacts | null> {
  const layout = await git(path, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'index'])
  const [root, gitDir, commonDir, indexPath] = layout.stdout.split('\n')
  if (layout.code !== 0 || !root || !gitDir || !commonDir || !indexPath) return null
  const head = await commitOf(path, 'HEAD')
  if (head === null) return null
  const branch = await git(path, ['symbolic-ref', '--quiet', 'HEAD'])
  const named = branch.code === 0 ? branch.stdout.trim() : ''
  return {
    root,
    gitDir,
    commonDir: isAbsolute(commonDir) ? commonDir : resolve(path, commonDir),
    indexPath: isAbsolute(indexPath) ? indexPath : resolve(path, indexPath),
    head,
    branch: named.startsWith('refs/heads/') ? named.slice('refs/heads/'.length) : null,
  }
}

export async function commitOf(cwd: string, spelling: string): Promise<string | null> {
  const answer = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${spelling}^{commit}`])
  const sha = answer.stdout.trim()
  return answer.code === 0 && sha !== '' ? sha : null
}

export function branchHead(cwd: string, branch: string): Promise<string | null> {
  return commitOf(cwd, `refs/heads/${branch}`)
}

export async function treeOf(cwd: string, commit: string): Promise<string> {
  return (await gitSaid(cwd, ['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`])).trim()
}

export async function parentsOf(cwd: string, commit: string): Promise<string[]> {
  return (await gitSaid(cwd, ['rev-list', '--parents', '-n', '1', commit])).trim().split(' ').slice(1)
}

export async function mergeBaseOf(cwd: string, one: string, other: string): Promise<string | null> {
  const answer = await git(cwd, ['merge-base', one, other])
  const sha = answer.stdout.trim()
  return answer.code === 0 && sha !== '' ? sha : null
}

export async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant])).code === 0
}

export type TreeChange = { path: string; status: string; oldMode: string; newMode: string; oldBlob: string; newBlob: string }

function rawChanges(output: string): TreeChange[] {
  const fields = records(output)
  const changes: TreeChange[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [oldMode, newMode, oldBlob, newBlob, status] = fields[at]!.replace(/^:/, '').split(' ')
    if (oldMode === undefined || newMode === undefined || oldBlob === undefined || newBlob === undefined || status === undefined) continue
    changes.push({ path: fields[at + 1]!, status: status[0] ?? 'M', oldMode, newMode, oldBlob, newBlob })
  }
  return changes
}

export async function changesBetween(cwd: string, from: string, to: string): Promise<TreeChange[]> {
  return rawChanges(await gitSaid(cwd, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to]))
}

type Logged = { source: string; at: number; change: TreeChange }

function loggedChanges(output: string): Logged[] {
  const tokens = output.split('\0')
  const logged: Logged[] = []
  let source = ''
  let at = 0
  for (let index = 0; index < tokens.length; index++) {
    for (const line of tokens[index]!.split('\n')) {
      if (line.startsWith('\u0001')) {
        const [name, stamp] = line.slice(1).split('\u0002')
        source = name ?? ''
        at = Number(stamp ?? 0)
        continue
      }
      if (!line.startsWith(':')) continue
      const [oldMode, newMode, oldBlob, newBlob, status] = line.slice(1).split(' ')
      const path = tokens[index + 1]
      index += 1
      if (oldMode !== undefined && newMode !== undefined && oldBlob !== undefined && newBlob !== undefined && status !== undefined && path !== undefined) {
        logged.push({ source, at, change: { path, status: status[0] ?? 'M', oldMode, newMode, oldBlob, newBlob } })
      }
      break
    }
  }
  return logged
}

function literalChunks(paths: readonly string[]): string[][] {
  const chunks: string[][] = []
  for (let at = 0; at < paths.length; at += PATHS_PER_CALL) chunks.push(paths.slice(at, at + PATHS_PER_CALL).map(path => `:(literal)${path}`))
  return chunks
}

const LOGGED = ['log', '-m', '--raw', '--no-abbrev', '--no-renames', '-z']

export async function versionsBetween(cwd: string, from: string, to: string, paths?: readonly string[]): Promise<Map<string, Set<string>>> {
  const versions = new Map<string, Set<string>>()
  for (const literal of paths === undefined ? [[]] : literalChunks(paths)) {
    for (const { change } of loggedChanges(await gitSaid(cwd, [...LOGGED, '--format=', `${from}..${to}`, '--', ...literal]))) {
      const seen = versions.get(change.path) ?? new Set<string>()
      seen.add(`${change.newMode} ${change.newBlob}`)
      versions.set(change.path, seen)
    }
  }
  return versions
}

export async function otherRefs(cwd: string, own: (ref: string) => boolean): Promise<string[]> {
  const listed = await gitSaid(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])
  return listed.split('\n').filter(ref => ref !== '' && !own(ref))
}

export async function refsHolding(cwd: string, refs: readonly string[], landed: string, wanted: ReadonlyMap<string, string>): Promise<Map<string, string[]>> {
  const found = new Map<string, Map<string, number>>()
  if (refs.length === 0) return new Map()
  for (const literal of literalChunks([...wanted.keys()])) {
    const walked = await git(cwd, [...LOGGED, '--source', '--format=%x01%S%x02%ct', '--stdin', '--', ...literal], { input: `${refs.join('\n')}\n^${landed}\n` })
    if (walked.code !== 0) continue
    for (const { source, at, change } of loggedChanges(walked.stdout)) {
      if (wanted.get(change.path) !== `${change.newMode} ${change.newBlob}`) continue
      const holders = found.get(change.path) ?? new Map<string, number>()
      holders.set(source, Math.min(holders.get(source) ?? at, at))
      found.set(change.path, holders)
    }
  }
  return new Map([...found].map(([path, holders]) => [path, [...holders].sort((one, other) => one[1] - other[1]).map(([ref]) => ref)]))
}

async function identityEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  const [name, email] = await Promise.all([git(cwd, ['config', 'user.name']), git(cwd, ['config', 'user.email'])])
  const ambient = hostEnv()
  const env: NodeJS.ProcessEnv = {}
  if (name.code !== 0 || name.stdout.trim() === '') {
    if (!ambient.GIT_AUTHOR_NAME) env.GIT_AUTHOR_NAME = FALLBACK_NAME
    if (!ambient.GIT_COMMITTER_NAME) env.GIT_COMMITTER_NAME = FALLBACK_NAME
  }
  if (email.code !== 0 || email.stdout.trim() === '') {
    if (!ambient.GIT_AUTHOR_EMAIL) env.GIT_AUTHOR_EMAIL = FALLBACK_EMAIL
    if (!ambient.GIT_COMMITTER_EMAIL) env.GIT_COMMITTER_EMAIL = FALLBACK_EMAIL
  }
  return env
}

export async function commitTree(cwd: string, tree: string, parents: readonly string[], message: string): Promise<string> {
  const args = ['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-F', '-']
  return (await gitSaid(cwd, args, { input: `${message}\n`, env: await identityEnv(cwd) })).trim()
}

export async function moveRef(cwd: string, ref: string, to: string, from: string | null, why: string): Promise<boolean> {
  return (await git(cwd, ['update-ref', '-m', why, ref, to, from ?? ''])).code === 0
}

export async function keepRef(cwd: string, ref: string, to: string, why: string): Promise<void> {
  await gitSaid(cwd, ['update-ref', '-m', why, ref, to])
}

export async function dropRef(cwd: string, ref: string, from: string): Promise<boolean> {
  return (await git(cwd, ['update-ref', '-d', ref, from])).code === 0
}

export async function worktreeRoots(cwd: string): Promise<string[]> {
  return parseWorktreeList(await gitSaid(cwd, ['worktree', 'list', '--porcelain'])).map(worktree => worktree.path)
}

export async function checkoutOfBranch(cwd: string, branch: string): Promise<string | null> {
  const listed = await gitSaid(cwd, ['worktree', 'list', '--porcelain'])
  return parseWorktreeList(listed).find(worktree => worktree.branch === branch)?.path ?? null
}

export async function unmergedPaths(cwd: string, index?: string): Promise<string[]> {
  const listed = await gitSaid(cwd, ['ls-files', '--unmerged', '-z'], index !== undefined ? { index } : {})
  return [...new Set(records(listed).map(record => record.slice(record.indexOf('\t') + 1)))]
}

type Snapshot = { tree: string; whole: string; nested: string[]; dropped: string[] }

type IndexEntry = { mode: string; blob: string }

async function entriesAt(cwd: string, paths: readonly string[], source: { index: string } | { tree: string }): Promise<Map<string, IndexEntry>> {
  const found = new Map<string, IndexEntry>()
  for (let at = 0; at < paths.length; at += PATHS_PER_CALL) {
    const literal = paths.slice(at, at + PATHS_PER_CALL).map(path => `:(literal)${path}`)
    const listed =
      'index' in source
        ? await gitSaid(cwd, ['ls-files', '--stage', '-z', '--', ...literal], { index: source.index })
        : await gitSaid(cwd, ['ls-tree', '-r', '-z', source.tree, '--', ...literal])
    for (const record of records(listed)) {
      const [meta, path] = [record.slice(0, record.indexOf('\t')), record.slice(record.indexOf('\t') + 1)]
      const words = meta.split(' ')
      const blob = 'index' in source ? words[1] : words[2]
      if (words[0] !== undefined && blob !== undefined) found.set(path, { mode: words[0], blob })
    }
  }
  return found
}

export async function blobsAt(cwd: string, tree: string, paths: readonly string[]): Promise<Map<string, string>> {
  return new Map([...(await entriesAt(cwd, paths, { tree }))].map(([path, entry]) => [path, entry.blob]))
}

export async function leaveOutOfIndex(cwd: string, index: string, paths: readonly string[], head: string): Promise<void> {
  if (paths.length === 0) return
  const kept = await entriesAt(cwd, paths, { tree: head })
  const lines = paths.map(path => {
    const entry = kept.get(path)
    return entry === undefined ? `0 ${'0'.repeat(40)}\t${path}` : `${entry.mode} ${entry.blob}\t${path}`
  })
  await gitSaid(cwd, ['update-index', '-z', '--index-info'], { index, input: `${lines.join('\0')}\0` })
}

export async function snapshotWorktree(facts: WorktreeFacts, options: { spawnTree: string | null; baseTree: string | null; leaveOut: (path: string) => boolean; keepIndexAt?: string }): Promise<Snapshot> {
  const index = `${facts.indexPath}.mercury-fold-${randomUUID()}`
  try {
    await copyFile(facts.indexPath, index).catch(async error => {
      if (getErrnoCode(error) !== 'ENOENT') throw error
      await gitSaid(facts.root, ['read-tree', 'HEAD'], { index })
    })
    await gitSaid(facts.root, ['add', '--all'], { index })
    const delta = rawChanges(await gitSaid(facts.root, ['diff-index', '--cached', '-z', '--raw', '--no-renames', '--no-abbrev', 'HEAD'], { index }))
    const nested = delta.filter(change => change.newMode === GITLINK_MODE && change.oldMode === ABSENT_MODE).map(change => change.path)
    const dropped = new Set(delta.filter(change => options.leaveOut(change.path)).map(change => change.path))
    if (options.spawnTree !== null && options.baseTree !== null && options.spawnTree !== options.baseTree) {
      const placed = await changesBetween(facts.root, options.baseTree, options.spawnTree)
      const now = await entriesAt(facts.root, placed.map(change => change.path), { index })
      for (const change of placed) {
        const entry = now.get(change.path)
        const untouched = entry === undefined ? change.newMode === ABSENT_MODE : entry.mode === change.newMode && entry.blob === change.newBlob
        if (untouched) dropped.add(change.path)
      }
    }
    const whole = (await gitSaid(facts.root, ['write-tree'], { index })).trim()
    const left = [...dropped, ...nested]
    if (options.keepIndexAt !== undefined) {
      await rename(index, options.keepIndexAt)
      if (left.length > 0) await copyFile(options.keepIndexAt, index)
    }
    if (left.length === 0) return { tree: whole, whole, nested, dropped: [] }
    await leaveOutOfIndex(facts.root, index, left, 'HEAD')
    return { tree: (await gitSaid(facts.root, ['write-tree'], { index })).trim(), whole, nested, dropped: left }
  } finally {
    await rm(index, { force: true }).catch(passedOver)
  }
}

type Standing = { head: string | null; branch: string | null; touched: string[]; staged: string[] }

const afterFields = (record: string, fields: number): string => record.split(' ').slice(fields).join(' ')

export async function standingUnder(root: string, index: string): Promise<Standing> {
  const standing: Standing = { head: null, branch: null, touched: [], staged: [] }
  const [oid, name] = ['# branch.oid ', '# branch.head ']
  for (const record of records(await gitSaid(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--no-renames'], { index }))) {
    if (record.startsWith(oid)) standing.head = record.slice(oid.length)
    else if (record.startsWith(name)) standing.branch = record.slice(name.length) === '(detached)' ? null : record.slice(name.length)
    else if (record.startsWith('? ')) standing.touched.push(record.slice(2))
    else if (record.startsWith('u ')) standing.touched.push(afterFields(record, 10))
    else if (record.startsWith('1 ')) {
      if (record[3] !== '.') standing.touched.push(afterFields(record, 8))
      if (record[2] !== '.') standing.staged.push(afterFields(record, 8))
    }
  }
  return standing
}

export async function mergeHeads(facts: WorktreeFacts): Promise<string[]> {
  try {
    return (await readFile(join(facts.gitDir, 'MERGE_HEAD'), 'utf8')).split('\n').map(line => line.trim()).filter(line => /^[0-9a-f]{40,64}$/.test(line))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

const MERGE_FILES: readonly string[] = ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'AUTO_MERGE']

export async function forgetMerge(facts: WorktreeFacts): Promise<void> {
  for (const name of MERGE_FILES) await rm(join(facts.gitDir, name), { force: true })
}

export async function mergeUnderWay(facts: WorktreeFacts): Promise<Record<string, string> | null> {
  const kept: Record<string, string> = {}
  for (const name of MERGE_FILES) {
    try {
      kept[name] = await readFile(join(facts.gitDir, name), 'utf8')
    } catch (error) {
      if (getErrnoCode(error) !== 'ENOENT') throw error
    }
  }
  return kept.MERGE_HEAD === undefined ? null : kept
}

export async function resumeMerge(facts: WorktreeFacts, kept: Readonly<Record<string, string>>): Promise<void> {
  for (const name of MERGE_FILES) {
    const text = kept[name]
    if (text !== undefined) await writeFile(join(facts.gitDir, name), text)
  }
}

export type Conflict = { path: string; base: string | null; ours: string | null; theirs: string | null; mode: string }
export type Unmergeable = { why: 'renamed' | 'folder' | 'attribute' | 'other'; path: string; git: string }
type MergedTree = { tree: string; textual: boolean } | { conflicts: Conflict[]; tree: string | null } | { unmergeable: Unmergeable }
type Side = { mode: string; blob: string }
type Sides = { path: string; base: Side | null; ours: Side | null; theirs: Side | null }
type GitVersion = { words: string; at: readonly [number, number] | null }

const gitVersion = memoize(async (): Promise<GitVersion> => {
  const said = await git(tmpdir(), ['--version'])
  const found = /(\d+)\.(\d+)(?:\.\d+)?/.exec(said.stdout)
  return found === null ? { words: firstLine(said.stdout), at: null } : { words: found[0], at: [Number(found[1]), Number(found[2])] }
})

const atLeast = ({ at }: GitVersion, [major, minor]: readonly [number, number]): boolean => at === null || at[0] > major || (at[0] === major && at[1] >= minor)

export async function gitOlderThan(floor: readonly [number, number]): Promise<string | null> {
  const version = await gitVersion()
  return atLeast(version, floor) ? null : version.words
}

function sidesOf(staged: readonly string[]): Sides[] {
  const byPath = new Map<string, Sides>()
  for (const record of staged) {
    const [meta, path] = [record.slice(0, record.indexOf('\t')), record.slice(record.indexOf('\t') + 1)]
    const [mode, blob, stage] = meta.split(' ')
    if (mode === undefined || blob === undefined || stage === undefined || stage === '0') continue
    const sides = byPath.get(path) ?? { path, base: null, ours: null, theirs: null }
    if (stage === '1') sides.base = { mode, blob }
    if (stage === '2') sides.ours = { mode, blob }
    if (stage === '3') sides.theirs = { mode, blob }
    byPath.set(path, sides)
  }
  return [...byPath.values()]
}

function conflictOf(sides: Sides): Conflict {
  return { path: sides.path, base: sides.base?.blob ?? null, ours: sides.ours?.blob ?? null, theirs: sides.theirs?.blob ?? null, mode: (sides.theirs ?? sides.ours ?? sides.base)!.mode }
}

function conflictsOf(staged: readonly string[]): Conflict[] {
  return sidesOf(staged).map(conflictOf)
}

async function mergeOneFile(commonDir: string, sides: Sides, scratch: string, labels: readonly string[]): Promise<{ clean: boolean; blob: string } | null> {
  const inRepository = ['--git-dir', commonDir]
  const names: string[] = []
  for (const side of [sides.ours, sides.base, sides.theirs]) {
    if (side === null) {
      const empty = join(scratch, `empty-${randomUUID()}`)
      await writeFile(empty, '')
      names.push(empty)
      continue
    }
    const unpacked = await git(scratch, [...inRepository, 'unpack-file', side.blob])
    if (unpacked.code !== 0) return null
    names.push(join(scratch, unpacked.stdout.trim()))
  }
  const merged = await git(scratch, ['merge-file', '--quiet', ...labels.flatMap(label => ['-L', label]), '--', ...names])
  if (merged.code < 0 || merged.code > 127) return null
  return { clean: merged.code === 0, blob: (await gitSaid(scratch, [...inRepository, 'hash-object', '-w', '--', names[0]!])).trim() }
}

const plain = (side: Side | null): boolean => side === null || PLAIN_MODES.has(side.mode)
const modeOf = (sides: Sides): string => (sides.ours!.mode === sides.base?.mode ? sides.theirs!.mode : sides.ours!.mode)

async function mergeByFile(cwd: string, commonDir: string, index: string, staged: readonly Sides[], labels: readonly string[]): Promise<MergedTree | { path: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'mercury-fold-'))
  try {
    const left: Conflict[] = []
    for (const sides of staged) {
      if (![sides.base, sides.ours, sides.theirs].every(plain)) return { path: sides.path }
      if (sides.ours !== null && sides.theirs !== null) {
        const merged = await mergeOneFile(commonDir, sides, scratch, labels)
        if (merged !== null && merged.clean && sides.base !== null) {
          await resolveConflict(cwd, index, { path: sides.path, mode: modeOf(sides) }, merged.blob)
          continue
        }
        if (merged !== null && merged.clean) return { path: sides.path }
        await resolveConflict(cwd, index, { path: sides.path, mode: merged === null ? sides.ours.mode : modeOf(sides) }, merged === null ? sides.ours.blob : merged.blob)
      } else {
        const kept = sides.ours ?? sides.theirs
        if (kept === null || sides.base === null) return { path: sides.path }
        await resolveConflict(cwd, index, { path: sides.path, mode: kept.mode }, kept.blob)
      }
      left.push(conflictOf(sides))
    }
    const tree = (await gitSaid(cwd, ['write-tree'], { index })).trim()
    return left.length > 0 ? { conflicts: left, tree } : { tree, textual: true }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(passedOver)
  }
}

async function resolveConflict(cwd: string, index: string, entry: { path: string; mode: string }, blob: string): Promise<void> {
  const lines = [`0 ${'0'.repeat(40)}\t${entry.path}`, `${entry.mode} ${blob}\t${entry.path}`]
  await gitSaid(cwd, ['update-index', '-z', '--index-info'], { index, input: `${lines.join('\0')}\0` })
}

async function renamedBetween(cwd: string, from: string, to: string): Promise<Array<{ from: string; to: string }>> {
  const said = records(await gitSaid(cwd, ['diff-tree', '-r', '-z', '-M', '--name-status', from, to]))
  const moved: Array<{ from: string; to: string }> = []
  for (let at = 0; at < said.length; at += said[at]!.startsWith('R') ? 3 : 2) if (said[at]!.startsWith('R')) moved.push({ from: said[at + 1]!, to: said[at + 2]! })
  return moved
}

async function holdsUnder(cwd: string, tip: string, folder: string): Promise<boolean> {
  return records(await gitSaid(cwd, ['ls-tree', '-r', '-z', '--name-only', tip, '--', folder])).length > 0
}

async function unprovable(cwd: string, base: string, ours: string, theirs: string): Promise<{ why: 'renamed' | 'folder'; path: string } | null> {
  const sideOf = async (tip: string): Promise<{ tip: string; changed: TreeChange[]; moved: Array<{ from: string; to: string }> }> => ({ tip, changed: await changesBetween(cwd, base, tip), moved: await renamedBetween(cwd, base, tip) })
  const [left, right] = await Promise.all([sideOf(ours), sideOf(theirs)])
  for (const [one, other] of [[left, right], [right, left]] as const) {
    const touched = new Set(other.changed.map(change => change.path))
    const added = other.changed.filter(change => change.oldMode === ABSENT_MODE).map(change => change.path)
    for (const { from, to } of one.moved) {
      if (touched.has(from) || touched.has(to)) return { why: 'renamed', path: from }
      const folder = dirname(from)
      if (folder === '.' || folder === dirname(to)) continue
      const into = added.find(path => path.startsWith(`${folder}/`))
      if (into !== undefined && !(await holdsUnder(cwd, one.tip, folder))) return { why: 'folder', path: into }
    }
  }
  return null
}

async function attributed(cwd: string, commonDir: string, ours: string, paths: readonly string[]): Promise<string | null> {
  if (paths.length === 0) return null
  const index = join(commonDir, `index.mercury-fold-${randomUUID()}`)
  const empty = await mkdtemp(join(tmpdir(), 'mercury-fold-'))
  try {
    await gitSaid(cwd, ['read-tree', ours], { index })
    for (let at = 0; at < paths.length; at += PATHS_PER_CALL) {
      const said = records(await gitSaid(empty, ['check-attr', '--cached', '-z', 'merge', '--', ...paths.slice(at, at + PATHS_PER_CALL)], { index, env: { GIT_DIR: commonDir, GIT_WORK_TREE: empty } }))
      for (let found = 0; found + 2 < said.length; found += 3) if (said[found + 2] !== 'unspecified') return said[found]!
    }
    return null
  } finally {
    await rm(index, { force: true }).catch(passedOver)
    await rm(empty, { recursive: true, force: true }).catch(passedOver)
  }
}

async function mergeTreeOf(cwd: string, base: string, ours: string, theirs: string, sourced: boolean): Promise<GitAnswer | null> {
  const asked = ['merge-tree', '--write-tree', '-z', '--no-messages']
  const attributes = sourced ? { env: { GIT_ATTR_SOURCE: ours } } : {}
  const merged = await git(cwd, [...asked, `--merge-base=${base}`, ours, theirs], attributes)
  if (merged.code !== USAGE_EXIT) return merged
  const root = await commitTree(cwd, await treeOf(cwd, base), [], 'base')
  const left = await commitTree(cwd, await treeOf(cwd, ours), [root], 'ours')
  const right = await commitTree(cwd, await treeOf(cwd, theirs), [root], 'theirs')
  const again = await git(cwd, [...asked, left, right], attributes)
  return again.code === USAGE_EXIT ? null : again
}

export async function mergeTrees(cwd: string, commonDir: string, base: string, ours: string, theirs: string): Promise<MergedTree> {
  const index = join(commonDir, `index.mercury-fold-${randomUUID()}`)
  try {
    const read = await git(cwd, ['read-tree', '-i', '-m', '--aggressive', base, ours, theirs], { index })
    const staged = read.code === 0 ? sidesOf(records(await gitSaid(cwd, ['ls-files', '--unmerged', '-z'], { index }))) : null
    const written = staged !== null && staged.length === 0 ? await git(cwd, ['write-tree'], { index }) : null
    const settled = written !== null && written.code === 0 ? written.stdout.trim() : null
    const version = await gitVersion()
    const unmergeable = (why: Unmergeable['why'], path: string): MergedTree => ({ unmergeable: { why, path, git: version.words } })
    const sourced = atLeast(version, MERGE_ATTRIBUTES_FROM)
    const attribute = sourced ? null : await attributed(cwd, commonDir, ours, staged?.map(sides => sides.path) ?? [])
    if (attribute !== null) return unmergeable('attribute', attribute)
    const merged = await mergeTreeOf(cwd, base, ours, theirs, sourced)
    if (merged === null) {
      if (staged === null) return unmergeable('other', '')
      const unproven = await unprovable(cwd, base, ours, theirs)
      if (unproven !== null) return unmergeable(unproven.why, unproven.path)
      if (settled !== null) return { tree: settled, textual: false }
      const byFile = await mergeByFile(cwd, commonDir, index, staged, [ours, base, theirs])
      return 'path' in byFile ? unmergeable('other', byFile.path) : byFile
    }
    const [tree, ...conflicted] = records(merged.stdout)
    if (merged.code === 0 && tree !== undefined) return { tree, textual: tree !== settled }
    if (merged.code !== 1 || tree === undefined) throw new GitRefusal(`git merge-tree exited ${merged.code}: ${firstLine(merged.stderr) || 'it said nothing'}`, merged)
    return { conflicts: conflictsOf(conflicted), tree }
  } finally {
    await rm(index, { force: true }).catch(passedOver)
  }
}

export async function treeWith(cwd: string, commonDir: string, onto: string, from: string, paths: readonly string[]): Promise<string | null> {
  const index = join(commonDir, `index.mercury-fold-${randomUUID()}`)
  try {
    await gitSaid(cwd, ['read-tree', onto], { index })
    await leaveOutOfIndex(cwd, index, paths, from)
    const tree = (await gitSaid(cwd, ['write-tree'], { index })).trim()
    const asked = new Set(paths)
    return (await changesBetween(cwd, onto, tree)).every(change => asked.has(change.path)) ? tree : null
  } finally {
    await rm(index, { force: true }).catch(passedOver)
  }
}

export async function treeWithResolutions(cwd: string, commonDir: string, tree: string, resolutions: ReadonlyArray<{ conflict: Conflict; blob: string }>): Promise<string> {
  const index = join(commonDir, `index.mercury-fold-${randomUUID()}`)
  try {
    await gitSaid(cwd, ['read-tree', tree], { index })
    for (const { conflict, blob } of resolutions) await resolveConflict(cwd, index, conflict, blob)
    return (await gitSaid(cwd, ['write-tree'], { index })).trim()
  } finally {
    await rm(index, { force: true }).catch(passedOver)
  }
}

const quietHooks = (): string[] => ['-c', `core.hooksPath=${join(getMercuryHome(), FOLD_STORE_FOLDER, 'no-hooks')}`]

export async function placeAt(facts: WorktreeFacts, commit: string): Promise<void> {
  await gitSaid(facts.root, [...quietHooks(), 'checkout', '--quiet', '--force', '--detach', commit])
}

export async function placeOnBranch(facts: WorktreeFacts, branch: string, commit: string): Promise<void> {
  await gitSaid(facts.root, [...quietHooks(), 'checkout', '--quiet', '--force', '-B', branch, commit])
}

export async function putBack(facts: WorktreeFacts, whole: string, head: { branch: string } | { commit: string }): Promise<void> {
  await gitSaid(facts.root, [...quietHooks(), 'read-tree', '--reset', '-u', whole])
  if ('branch' in head) await gitSaid(facts.root, ['symbolic-ref', 'HEAD', `refs/heads/${head.branch}`])
  else await gitSaid(facts.root, ['update-ref', '--no-deref', 'HEAD', head.commit])
}

export async function mergeInto(facts: WorktreeFacts, commit: string): Promise<string[]> {
  await git(facts.root, [...quietHooks(), 'merge', '--no-commit', '--no-ff', '--no-verify', commit], { env: await identityEnv(facts.root) })
  return unmergedPaths(facts.root)
}

export async function settleFrom(facts: WorktreeFacts, commit: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return
  const there = await entriesAt(facts.root, paths, { tree: commit })
  for (const literal of literalChunks(paths.filter(path => there.has(path)))) await gitSaid(facts.root, [...quietHooks(), 'checkout', '--quiet', commit, '--', ...literal])
  for (const literal of literalChunks(paths.filter(path => !there.has(path)))) await gitSaid(facts.root, ['rm', '--force', '--quiet', '--ignore-unmatch', '--', ...literal])
}

export async function checkoutSyncs(checkout: string, index: string, from: string, to: string, dryRun: boolean): Promise<GitAnswer> {
  return git(checkout, [...quietHooks(), 'read-tree', ...(dryRun ? ['--dry-run'] : []), '-m', '-u', from, to], { index })
}

export async function differingFrom(checkout: string, index: string): Promise<Set<string>> {
  await git(checkout, ['update-index', '-q', '--refresh'], { index })
  return new Set(records(await gitSaid(checkout, ['diff-files', '--name-only', '-z'], { index })))
}

export async function indexOfCommit(checkout: string, index: string, commit: string): Promise<void> {
  await gitSaid(checkout, ['read-tree', commit], { index })
}

export async function restoreFromIndex(checkout: string, index: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return
  await gitSaid(checkout, ['checkout-index', '--force', '-z', '--stdin'], { index, input: `${paths.join('\0')}\0` })
}

type DirtyPath = { path: string; untracked: boolean }

export async function dirtyPaths(checkout: string): Promise<DirtyPath[]> {
  const listed = records(await gitSaid(checkout, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']))
  return listed.filter(record => record.length > 3).map(record => ({ path: record.slice(3), untracked: record.startsWith('??') }))
}

export async function removeEntry(root: string, path: string, asFolder = false): Promise<void> {
  const inside = relative(root, resolve(root, path))
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`${path} is not inside ${root}, so the fold did not remove it`)
  if (asFolder) await rmdir(join(root, inside)).catch(passedOver)
  else await rm(join(root, inside), { force: true })
  for (let folder = dirname(inside); folder !== '.' && folder !== '/' && folder !== ''; folder = dirname(folder)) {
    try {
      await rmdir(join(root, folder))
    } catch (error) {
      passedOver(error)
      return
    }
  }
}

export async function commitsBeyond(cwd: string, held: string, tip: string): Promise<number> {
  return Number((await gitSaid(cwd, ['rev-list', '--count', `${held}..${tip}`])).trim())
}

export async function headUnborn(path: string): Promise<boolean> {
  const inside = await git(path, ['rev-parse', '--is-inside-work-tree'])
  return inside.code === 0 && inside.stdout.trim() === 'true' && (await commitOf(path, 'HEAD')) === null
}

export async function blobText(cwd: string, blob: string): Promise<string | null> {
  const answer = await git(cwd, ['cat-file', 'blob', blob])
  return answer.code === 0 && !answer.stdout.includes('\0') ? answer.stdout : null
}
