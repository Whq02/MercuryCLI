import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { leaseFenceRefusalFor, leasesMayBind } from '../../crew/leases/door.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { gitExe } from '../../platform/git/gitExe.js'
import { gitArgs, gitSubcommandIndex } from '../../platform/git/spawnArgs.js'
import { rememberedPlatform } from '../../platform/host-os/host.js'
import { msysDrivePathToNative, resolveLexicalOperandPath } from '../../platform/host-os/paths.js'

export interface AimedWrites {
  operands: string[]
  paths: string[]
  checkouts: string[]
}

const GIT_QUERY_MS = 5000
const GIT_CHECKOUT_WRITERS = new Set(['add', 'commit', 'checkout', 'restore', 'reset', 'clean', 'stash', 'merge', 'rebase', 'pull', 'apply', 'am', 'cherry-pick', 'revert', 'rm', 'mv', 'switch', 'read-tree', 'checkout-index', 'update-index', 'bisect', 'submodule', 'sparse-checkout'])
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env'])
const STASH_SAVERS = new Set(['push', 'save'])
const WHOLE_REPOSITORY = [':/']

function unquoted(word: string): string {
  const first = word[0]
  return word.length >= 2 && (first === '"' || first === "'") && word.endsWith(first) ? word.slice(1, -1) : word
}

function homeExpanded(word: string): string {
  if (word === '~') return homedir()
  return word.startsWith('~/') ? path.join(homedir(), word.slice(2)) : word
}

function globMatches(directory: string, pattern: string): string[] | null {
  if (/[{}]|\*\*/.test(pattern)) return null
  const source = pattern.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
  let matcher: RegExp
  try {
    matcher = new RegExp(`^${source}$`)
  } catch (error) {
    passedOver(error)
    return null
  }
  try {
    return readdirSync(directory).filter(name => (pattern.startsWith('.') || !name.startsWith('.')) && matcher.test(name)).map(name => path.join(directory, name))
  } catch (error) {
    passedOver(error)
    return []
  }
}

export function shellOperandPaths(raw: string, cwd: string): string[] {
  const operand = homeExpanded(unquoted(raw))
  if (operand === '' || /[$`]/.test(operand)) return []
  const native = msysDrivePathToNative(operand, true, rememberedPlatform())
  const wild = native.search(/[*?[{]/)
  if (wild === -1) return [resolveLexicalOperandPath(cwd, native)]
  const cut = native.lastIndexOf('/', wild) + 1
  const directory = resolveLexicalOperandPath(cwd, cut === 0 ? '.' : native.slice(0, cut))
  const rest = native.slice(cut)
  const matched = rest.includes('/') ? null : globMatches(directory, rest)
  return matched ?? [`${directory}${path.sep}`]
}

function gitLines(workTree: string, args: string[]): string[] | null {
  try {
    const out = execFileSync(gitExe(), gitArgs(['-C', workTree, ...args], workTree), { encoding: 'utf8', timeout: GIT_QUERY_MS, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    return out.split('\0').filter(line => line !== '')
  } catch (error) {
    passedOver(error)
    return null
  }
}

function topOf(workTree: string): string | null {
  return gitLines(workTree, ['rev-parse', '--show-toplevel'])?.[0]?.trim() ?? null
}

function changedUnder(workTree: string, against: readonly string[], pathspecs: readonly string[]): string[] {
  const top = topOf(workTree)
  const named = top === null ? null : gitLines(workTree, ['diff', '--name-only', '-z', ...against, '--', ...pathspecs])
  return top === null || named === null ? [`${workTree}${path.sep}`] : named.map(file => path.join(top, file))
}

function untrackedUnder(workTree: string, pathspecs: readonly string[]): string[] {
  const top = topOf(workTree)
  const named = top === null ? null : gitLines(workTree, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ...pathspecs])
  return top === null || named === null ? [`${workTree}${path.sep}`] : named.map(file => path.join(top, file))
}

function checkoutOfGitDir(gitDir: string): string {
  const parts = gitDir.split(path.sep)
  const at = parts.indexOf('.git')
  return at === -1 ? gitDir : parts.slice(0, at).join(path.sep) || path.sep
}

interface GitCall {
  workTree: string
  named: string[]
  subcommand: string
  rest: string[]
}

function gitCallOf(argv: readonly string[], env: ReadonlyArray<{ name: string; value: string }>, cwd: string): GitCall {
  const args = argv.slice(1)
  let workTree = cwd
  let override: string | undefined
  const named: string[] = []
  const valueOf = (name: string): string | undefined => env.find(entry => entry.name === name)?.value
  const envGitDir = valueOf('GIT_DIR')
  const envWorkTree = valueOf('GIT_WORK_TREE')
  let at = 0
  while (at < args.length && args[at]!.startsWith('-')) {
    const word = args[at]!
    const joined = word.includes('=') ? word.slice(word.indexOf('=') + 1) : undefined
    const value = joined ?? args[at + 1] ?? ''
    if (word === '-C') {
      workTree = path.resolve(workTree, unquoted(value))
      named.push(workTree)
    } else if (word === '--work-tree' || word.startsWith('--work-tree=')) override = unquoted(value)
    else if (word === '--git-dir' || word.startsWith('--git-dir=')) named.push(checkoutOfGitDir(path.resolve(workTree, unquoted(value))))
    at += joined === undefined && GIT_VALUE_OPTIONS.has(word) ? 2 : 1
  }
  if (envGitDir !== undefined) named.push(checkoutOfGitDir(path.resolve(workTree, envGitDir)))
  const chosen = override ?? envWorkTree
  if (chosen !== undefined) {
    workTree = path.resolve(workTree, chosen)
    named.push(workTree)
  }
  const sub = gitSubcommandIndex([...args])
  return { workTree, named, subcommand: args[sub] ?? '', rest: args.slice(sub + 1) }
}

function operandsOf(rest: readonly string[]): { paths: string[]; afterDashes: boolean; flags: Set<string> } {
  const dashes = rest.indexOf('--')
  const head = dashes === -1 ? rest : rest.slice(0, dashes)
  const flags = new Set(head.filter(word => word.startsWith('-')))
  if (dashes !== -1) return { paths: rest.slice(dashes + 1), afterDashes: true, flags }
  return { paths: head.filter(word => !word.startsWith('-')), afterDashes: false, flags }
}

function gitWorkTreeWrites(call: GitCall): string[] {
  const { workTree, subcommand, rest } = call
  const { paths, afterDashes, flags } = operandsOf(rest)
  const has = (...names: string[]): boolean => names.some(name => flags.has(name))
  const absolute = (specs: readonly string[]): string[] => specs.flatMap(spec => shellOperandPaths(spec, workTree))
  const standing = (specs: readonly string[]): string[] => specs.filter(spec => existsSync(path.resolve(workTree, spec)))
  switch (subcommand) {
    case 'mv':
      return absolute(paths)
    case 'rm':
      return has('--cached') ? [] : absolute(paths)
    case 'restore': {
      if (has('--staged', '-S') && !has('--worktree', '-W')) return []
      const source = [...flags].find(flag => flag.startsWith('--source='))?.slice('--source='.length)
      return changedUnder(workTree, source === undefined ? [] : [source], paths.length > 0 ? paths : WHOLE_REPOSITORY)
    }
    case 'checkout': {
      if (afterDashes) return changedUnder(workTree, rest.slice(0, rest.indexOf('--')).filter(word => !word.startsWith('-')).slice(0, 1), paths)
      const named = standing(paths)
      if (named.length > 0) return changedUnder(workTree, [], named)
      return has('-f', '--force') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []
    }
    case 'switch':
      return has('-f', '--force', '--discard-changes') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []
    case 'reset':
      return has('--hard', '--merge', '--keep') ? changedUnder(workTree, [paths[0] ?? 'HEAD'], WHOLE_REPOSITORY) : []
    case 'stash': {
      const verb = rest.find(word => !word.startsWith('-'))
      if (verb !== undefined && !STASH_SAVERS.has(verb)) return []
      const specs = afterDashes && paths.length > 0 ? paths : WHOLE_REPOSITORY
      const untracked = has('-u', '--include-untracked', '-a', '--all') ? untrackedUnder(workTree, specs) : []
      return [...changedUnder(workTree, ['HEAD'], specs), ...untracked]
    }
    case 'clean':
      return has('-n', '--dry-run') || ![...flags].some(flag => /^-[a-zA-Z]*f/.test(flag) || flag === '--force') ? [] : untrackedUnder(workTree, paths.length > 0 ? paths : ['.'])
    default:
      return []
  }
}

export function gitAimedWrites(argv: readonly string[], env: ReadonlyArray<{ name: string; value: string }>, cwd: string): AimedWrites {
  const call = gitCallOf(argv, env, cwd)
  if (!GIT_CHECKOUT_WRITERS.has(call.subcommand)) return { operands: [], paths: [], checkouts: [] }
  const checkouts = call.named.map(directory => `${directory}${path.sep}`)
  return { operands: [], paths: leasesMayBind(call.workTree) ? gitWorkTreeWrites(call) : [], checkouts }
}

export function shellLeaseDenial(aimed: AimedWrites, cwd: string): PermissionResult | null {
  const writes = [...aimed.paths, ...aimed.operands.flatMap(operand => shellOperandPaths(operand, cwd))]
  if (writes.length > 0) {
    const denied = leaseDenialForWrite(writes)
    if (denied !== null) return denied
  }
  if (aimed.checkouts.length === 0) return null
  const escaped = leaseFenceRefusalFor(aimed.checkouts)
  return escaped === null ? null : { behavior: 'deny', message: escaped.message, decisionReason: { type: 'lease', reason: escaped.message, refusal: escaped } }
}
