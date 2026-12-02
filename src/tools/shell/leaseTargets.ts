import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { LeaseRefusedError, leaseFenceRefusalFor, leaseRefusalFor, leasesMayBind, type LeaseRefusal } from '../../crew/leases/door.js'
import { layersOf, wordKnown, type CommandReading, type Layer, type ReadCommand } from '../../permissions/rules/decision/commandAnalysis.js'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
import { foldersAfter } from '../../permissions/rules/shell-protected-paths/folders.js'
import { readForFloors } from '../../permissions/rules/shell-protected-paths/homes.js'
import { inlineScriptOf, inlineScriptWrites } from '../../permissions/rules/shell-protected-paths/inlineScripts.js'
import { writeOperands } from '../../permissions/rules/shell-protected-paths/words.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { gitExe } from '../../platform/git/gitExe.js'
import { gitArgs, gitSubcommandIndex } from '../../platform/git/spawnArgs.js'
import { rememberedPlatform } from '../../platform/host-os/host.js'
import { msysDrivePathToNative, resolveLexicalOperandPath } from '../../platform/host-os/paths.js'

type GitEnv = ReadonlyArray<{ name: string; value: string }>

const GIT_QUERY_MS = 5000
const GIT_CHECKOUT_WRITERS = new Set(['add', 'commit', 'checkout', 'restore', 'reset', 'clean', 'stash', 'merge', 'rebase', 'pull', 'apply', 'am', 'cherry-pick', 'revert', 'rm', 'mv', 'switch', 'read-tree', 'checkout-index', 'update-index', 'bisect', 'submodule', 'sparse-checkout'])
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env'])
const GIT_PLACES = ['GIT_DIR', 'GIT_WORK_TREE']
const STASH_SAVERS = new Set(['push', 'save'])
const WHOLE_REPOSITORY = [':/']
const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>'])
const MAKERS = new Set(['touch', 'mkdir'])
const MOVERS = new Set(['mv', 'move', 'move-item', 'mi'])
const PLACERS = new Set([...MOVERS, 'cp', 'copy', 'copy-item', 'ci', 'cpi'])
const UNSHOWN_TARGETS = new Set(['find', 'xargs', 'sqlite3'])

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

function shellOperandPaths(raw: string, cwd: string): string[] {
  const operand = homeExpanded(unquoted(raw))
  if (operand === '' || !wordKnown(operand)) return []
  const native = msysDrivePathToNative(operand, true, rememberedPlatform())
  const wild = native.search(/[*?[{]/)
  if (wild === -1) return [resolveLexicalOperandPath(cwd, native)]
  const cut = native.lastIndexOf(path.posix.sep, wild) + 1
  const directory = resolveLexicalOperandPath(cwd, cut === 0 ? '.' : native.slice(0, cut))
  const rest = native.slice(cut)
  const matched = rest.includes(path.posix.sep) ? null : globMatches(directory, rest)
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
  try {
    const linked = readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trim()
    if (path.basename(linked) === '.git') return path.dirname(linked)
  } catch (error) {
    passedOver(error)
  }
  return path.basename(gitDir) === '.git' ? path.dirname(gitDir) : gitDir
}

interface GitCall {
  workTree: string
  named: string[]
  subcommand: string
  rest: string[]
}

function gitCallOf(argv: readonly string[], env: GitEnv, cwd: string): GitCall {
  const args = argv.slice(1)
  let workTree = cwd
  let override: string | undefined
  const named: string[] = []
  const valueOf = (name: string): string | undefined => env.find(entry => entry.name === name && wordKnown(entry.value))?.value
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
  if (envGitDir !== undefined) named.push(checkoutOfGitDir(path.resolve(workTree, unquoted(envGitDir))))
  const chosen = override ?? (envWorkTree === undefined ? undefined : unquoted(envWorkTree))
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

function plainOperands(argv: readonly string[]): string[] {
  return argv.slice(1).filter(word => !word.startsWith('-'))
}

function standsAsDirectory(operand: string, here: string): boolean {
  if (/[\\/]$/.test(operand)) return true
  const [resolved] = shellOperandPaths(operand, here)
  return resolved !== undefined && statSync(resolved, { throwIfNoEntry: false })?.isDirectory() === true
}

function shownTargets(layer: Layer, powershell: boolean, here: string): string[] {
  if (MAKERS.has(layer.program)) return plainOperands(layer.argv)
  const named = writeOperands(layer.argv, powershell)
  if (!PLACERS.has(layer.program)) return named
  const plain = plainOperands(layer.argv)
  const destination = plain.at(-1)
  if (destination === undefined || plain.length < 2 || named.at(-1) !== destination || !standsAsDirectory(destination, here)) return named
  const sources = plain.slice(0, -1)
  const placed = sources.map(source => path.posix.join(destination.replace(/\\/g, path.posix.sep), path.posix.basename(source.replace(/\\/g, path.posix.sep).replace(/\/+$/, ''))))
  return MOVERS.has(layer.program) ? [...sources, ...placed] : placed
}

function gitEnvOf(read: CommandReading, simple: ReadCommand, layer: Layer): GitEnv {
  const exported = GIT_PLACES.flatMap(name => (read.exported.get(name) ?? []).map(value => ({ name, value })))
  return [...layer.env, ...simple.env, ...exported]
}

function writesShownBy(read: CommandReading, cwd: string): { paths: string[]; checkouts: string[] } {
  const paths = new Set<string>()
  const checkouts = new Set<string>()
  read.commands.forEach((simple, at) => {
    const powershell = simple.dialect === 'powershell'
    for (const here of foldersAfter(read, at, cwd).folders) {
      for (const redirect of simple.redirects) {
        if (WRITE_REDIRECTS.has(redirect.op)) for (const target of shellOperandPaths(redirect.target, here)) paths.add(target)
      }
      for (const layer of layersOf(simple.argv)) {
        if (UNSHOWN_TARGETS.has(layer.program) || layer.wrappers.some(wrapper => UNSHOWN_TARGETS.has(wrapper))) continue
        if (layer.program === 'git') {
          const call = gitCallOf(layer.argv, gitEnvOf(read, simple, layer), here)
          if (!GIT_CHECKOUT_WRITERS.has(call.subcommand)) continue
          for (const directory of call.named) checkouts.add(`${directory}${path.sep}`)
          if (leasesMayBind(call.workTree)) for (const target of gitWorkTreeWrites(call)) paths.add(target)
          continue
        }
        for (const operand of shownTargets(layer, powershell, here)) for (const target of shellOperandPaths(operand, here)) paths.add(target)
        const script = inlineScriptOf(layer)
        if (script !== null) for (const written of inlineScriptWrites(script)) for (const target of shellOperandPaths(written, here)) paths.add(target)
      }
    }
  })
  return { paths: [...paths], checkouts: [...checkouts] }
}

async function shellLeaseRefusal(command: string, powershell: boolean, cwd: string): Promise<LeaseRefusal | null> {
  const read = await readForFloors(command, powershell, cwd)
  if (read === null) return null
  const shown = writesShownBy(read, cwd)
  const leased = shown.paths.length === 0 ? null : leaseRefusalFor(cwd, shown.paths)
  if (leased !== null) return leased
  return shown.checkouts.length === 0 ? null : leaseFenceRefusalFor(shown.checkouts)
}

export async function shellLeaseDenial(command: string, powershell: boolean, cwd: string): Promise<PermissionResult | null> {
  const refusal = await shellLeaseRefusal(command, powershell, cwd)
  return refusal === null ? null : { behavior: 'deny', message: refusal.message, decisionReason: { type: 'lease', reason: refusal.message, refusal } }
}

export async function assertShellLeases(command: string, powershell: boolean, cwd: string): Promise<void> {
  const refusal = await shellLeaseRefusal(command, powershell, cwd)
  if (refusal !== null) throw new LeaseRefusedError(refusal)
}
