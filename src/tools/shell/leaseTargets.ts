import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { LeaseRefusedError, leaseFenceRefusalFor, leaseLaneWorktree, leaseRefusalFor, leaseRefusalForNamed, leasesMayBind, shellCommandsShown, type LeaseRefusal } from '../../crew/leases/door.js'
import { UNREAD_PART, layersOf, pinnedCommandAnalysis, printedBy, programOf, wordKnown, type CommandReading, type Layer, type ReadCommand } from '../../permissions/rules/decision/commandAnalysis.js'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
import { foldersAfter } from '../../permissions/rules/shell-protected-paths/folders.js'
import { readForFloors } from '../../permissions/rules/shell-protected-paths/homes.js'
import { inlineScriptOf, inlineScriptWrites } from '../../permissions/rules/shell-protected-paths/inlineScripts.js'
import { sharesEarlierStage } from '../../permissions/rules/shell-protected-paths/listings.js'
import { WRITERS, pipedPrinterOperands, writeOperands } from '../../permissions/rules/shell-protected-paths/words.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { gitExe } from '../../platform/git/gitExe.js'
import { quote } from '../../platform/shell/bash/shellQuote.js'
import { gitArgs, gitSubcommandIndex } from '../../platform/git/spawnArgs.js'
import { rememberedPlatform } from '../../platform/host-os/host.js'
import { msysDrivePathToNative, resolveLexicalOperandPath } from '../../platform/host-os/paths.js'
import { isReadOnlyCommand } from '../powershell/readOnlyValidation.js'
import { describeBashNotReadOnly } from './readOnlyValidation.js'

type GitEnv = ReadonlyArray<{ name: string; value: string }>

interface ShownWrites {
  written: string[]
  named: Array<{ path: string; stage: ReadCommand; argv: readonly string[] }>
  checkouts: string[]
  scripts: Array<{ text: string; here: string }>
}

const GIT_QUERY_MS = 5000
const GIT_CHECKOUT_WRITERS = new Set(['add', 'commit', 'checkout', 'restore', 'reset', 'clean', 'stash', 'merge', 'rebase', 'pull', 'apply', 'am', 'cherry-pick', 'revert', 'rm', 'mv', 'switch', 'read-tree', 'checkout-index', 'update-index', 'bisect', 'submodule', 'sparse-checkout'])
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env'])
const GIT_PLACES = ['GIT_DIR', 'GIT_WORK_TREE']
const GIT_NEW_BRANCH = new Set(['-b', '-B', '-c', '-C', '--orphan'])
const GIT_RESUMERS = ['--continue', '--abort', '--skip', '--quit']
const GIT_PATCH_READERS = ['--check', '--stat', '--numstat', '--summary']
const STASH_SAVERS = new Set(['push', 'save'])
const STASH_RESTORERS = new Set(['pop', 'apply'])
const WHOLE_REPOSITORY = [':/']
const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>'])
const MAKERS = new Set(['touch', 'mkdir'])
const MOVERS = new Set(['mv', 'move', 'move-item', 'mi'])
const PLACERS = new Set([...MOVERS, 'cp', 'copy', 'copy-item', 'ci', 'cpi'])
const NAMED_ONLY = new Set(['find', 'sqlite3'])
const PRINTERS = new Set(['printf', 'echo', 'true', 'false', 'test', '[', 'less', 'more'])
const AWK_ACTS = /[>|]|\bsystem\s*\(|^inplace$/
const SHELLS = /^(?:sh|bash|zsh|dash|ksh)$/
const SCRIPTED = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|perl|php|lua|awk|gawk|mawk|sed|gsed)$/
const PATH_IN_TEXT = /(?:[\w.@~+-]+|\.{1,2})?(?:\/[\w.@~+-]+)+\/?/g
const SED_WRITES = /(?:^|[;{}\s/])w\s+([^\s;}'"]+)/g
const AWK_WRITES = />>?\s*"([^"]+)"/g
const PATCH_PATHS = /^(?:\+\+\+ b|--- a)\/(.+)$/gm
const GLOB_CAP = 512
const CARRY_CAP = 2000
const PULL_PROBE = 'refs/mercury/lease-probe'
const INCOMING = new Set(['merge', 'rebase', 'pull', 'cherry-pick', 'checkout', 'switch'])
const TEST_REWRITES = /^(?:-u|--update|--updateSnapshot|--update-snapshots|--snapshot-update)$/
const RUNNERS: ReadonlyArray<{ names: RegExp; inline: RegExp; valued: ReadonlySet<string> }> = [
  { names: /^(?:node|nodejs|bun|deno|tsx|ts-node)$/, inline: /^(?:-e|--eval|-p|--print)$/, valued: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--env-file', '--cwd']) },
  { names: /^python[\d.]*$/, inline: /^-[A-Za-z]*[cm]$/, valued: new Set(['-W', '-X']) },
  { names: /^(?:perl|ruby)$/, inline: /^-[A-Za-z0-9]*[eE]$/, valued: new Set(['-I', '-r']) },
  { names: /^(?:php|lua)$/, inline: /^-[er]$/, valued: new Set(['-d', '-l']) },
  { names: SHELLS, inline: /^-[A-Za-z]*c$/, valued: new Set(['-o', '-O']) },
]

interface ReadForm {
  writes: string[]
  inside: string[]
}

const READS_ALL: ReadForm = { writes: [], inside: [] }

function flagged(argv: readonly string[], ...flags: string[]): boolean {
  return argv.some(word => flags.includes(word))
}

function valueAfter(argv: readonly string[], ...names: string[]): string | undefined {
  for (const [at, word] of argv.entries()) {
    if (names.includes(word)) return argv[at + 1]
    const joined = names.find(name => name.startsWith('--') && word.startsWith(`${name}=`))
    if (joined !== undefined) return word.slice(joined.length + 1)
  }
  return undefined
}

function firstPlain(argv: readonly string[]): string | undefined {
  return argv.slice(1).find(word => !word.startsWith('-'))
}

function tarForm(argv: readonly string[]): ReadForm | null {
  const bundle = argv[1] !== undefined && !argv[1].startsWith('--') ? argv[1].replace(/^-/, '') : ''
  const extracts = flagged(argv, '--extract', '--get') || bundle.includes('x')
  const makes = flagged(argv, '--create', '--append', '--update') || /[cru]/.test(bundle)
  if (flagged(argv, '--remove-files') || (!extracts && !makes && !flagged(argv, '--list') && !bundle.includes('t'))) return null
  if (extracts) return { writes: [], inside: [valueAfter(argv, '-C', '--directory') ?? '.'] }
  if (!makes) return READS_ALL
  const archive = bundle.includes('f') ? argv[2] : valueAfter(argv, '-f', '--file')
  return { writes: archive === undefined || archive === '-' ? [] : [archive], inside: [] }
}

function testForm(argv: readonly string[]): ReadForm | null {
  return argv.some(word => TEST_REWRITES.test(word)) ? null : READS_ALL
}

const READ_FORMS: Record<string, (argv: readonly string[]) => ReadForm | null> = {
  tar: tarForm,
  bsdtar: tarForm,
  gtar: tarForm,
  zip: argv => (flagged(argv, '-m', '--move') ? null : { writes: argv.slice(1).filter(word => !word.startsWith('-')).slice(0, 1), inside: [] }),
  unzip: argv => (flagged(argv, '-l', '-t', '-Z', '-p') ? READS_ALL : { writes: [], inside: [valueAfter(argv, '-d') ?? '.'] }),
  tsc: argv => (flagged(argv, '--noEmit') ? READS_ALL : null),
  eslint: argv => (argv.some(word => /^--fix|^-o$|^--output-file/.test(word)) ? null : READS_ALL),
  prettier: argv => (flagged(argv, '--check', '-c', '--list-different', '-l') && !flagged(argv, '--write', '-w') ? READS_ALL : null),
  ruff: argv => ((argv[1] === 'check' && !argv.some(word => word.startsWith('--fix') || word === '--unsafe-fixes')) || (argv[1] === 'format' && flagged(argv, '--check', '--diff')) ? READS_ALL : null),
  biome: argv => (/^(?:check|lint|format|ci)$/.test(argv[1] ?? '') && !argv.some(word => /^--(?:write|apply|fix)/.test(word)) ? READS_ALL : null),
  mypy: () => READS_ALL,
  shellcheck: () => READS_ALL,
  flake8: () => READS_ALL,
  pylint: () => READS_ALL,
  rustfmt: argv => (flagged(argv, '--check') ? READS_ALL : null),
  gofmt: argv => (flagged(argv, '-w') ? null : READS_ALL),
  go: argv => (/^(?:test|vet)$/.test(argv[1] ?? '') ? READS_ALL : null),
  cargo: argv => (/^(?:test|check|clippy)$/.test(argv[1] ?? '') && !flagged(argv, '--fix') ? READS_ALL : null),
  pytest: testForm,
  jest: testForm,
  vitest: testForm,
  mocha: testForm,
  ava: testForm,
  bun: argv => (firstPlain(argv) === 'test' ? testForm(argv) : null),
  deno: argv => (/^(?:test|check|lint)$/.test(firstPlain(argv) ?? '') ? READS_ALL : null),
  node: argv => (flagged(argv, '--test', '--check', '-c') ? READS_ALL : null),
  npm: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
  pnpm: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
  yarn: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
}

function readFormOf(layer: Layer): ReadForm | null {
  if (/^python[\d.]*$/.test(layer.program)) return /^(?:pytest|unittest)$/.test(valueAfter(layer.argv, '-m') ?? '') ? testForm(layer.argv) : null
  return Object.hasOwn(READ_FORMS, layer.program) ? READ_FORMS[layer.program]!(layer.argv) : null
}

function launched(layer: Layer): Layer {
  const skip = /^(?:bunx|npx)$/.test(layer.program) ? 1 : /^(?:bun|pnpm|yarn|npm)$/.test(layer.program) && /^(?:x|exec|dlx)$/.test(layer.argv[1] ?? '') ? 2 : 0
  const rest = layer.argv.slice(skip)
  while (skip > 0 && rest[0]?.startsWith('-')) rest.shift()
  return skip === 0 || rest.length === 0 ? layer : { ...layer, argv: rest, program: programOf(rest[0]!) }
}

function ranOperand(layer: Layer): number {
  const runner = RUNNERS.find(found => found.names.test(layer.program))
  if (runner === undefined || layer.argv.slice(1).some(word => runner.inline.test(word))) return -1
  let afterRun = false
  for (let at = 1; at < layer.argv.length; at++) {
    const word = layer.argv[at]!
    if (runner.valued.has(word)) at++
    else if (!afterRun && word === 'run' && /^(?:bun|deno)$/.test(layer.program)) afterRun = true
    else if (!word.startsWith('-')) return at
  }
  return -1
}
const BRACE_CAP = 64
const SCRIPT_BYTES = 262_144
const SCRIPT_DEPTH = 2

function unquoted(word: string): string {
  const first = word[0]
  return word.length >= 2 && (first === '"' || first === "'") && word.endsWith(first) ? word.slice(1, -1) : word
}

function homeExpanded(word: string): string {
  if (word === '~') return homedir()
  return word.startsWith('~/') ? path.join(homedir(), word.slice(2)) : word
}

function braceForms(word: string): string[] {
  const open = word.indexOf('{')
  const close = open === -1 ? -1 : word.indexOf('}', open)
  const body = close === -1 ? '' : word.slice(open + 1, close)
  if (!body.includes(',')) return [word]
  const forms = body.split(',').flatMap(part => braceForms(word.slice(0, open) + part + word.slice(close + 1)))
  return forms.length > BRACE_CAP ? forms.slice(0, BRACE_CAP) : forms
}

function segmentMatcher(segment: string): RegExp | null {
  const source = segment.replace(/[.+^$(){}|\\]/g, '\\$&').replace(/\*+/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\[!/g, '[^')
  try {
    return new RegExp(`^${source}$`)
  } catch (error) {
    passedOver(error)
    return null
  }
}

function globbed(resolved: string): string[] {
  const parts = resolved.split(/[\\/]/)
  let found = [parts[0] === '' ? path.sep : `${parts[0]}${path.sep}`]
  for (const [at, part] of parts.slice(1).entries()) {
    if (part === '') {
      if (at === parts.length - 2) found = found.map(entry => `${entry}${path.sep}`)
      continue
    }
    const matcher = /[*?[]/.test(part) ? segmentMatcher(part) : null
    if (matcher === null) {
      found = found.map(entry => path.join(entry, part))
      continue
    }
    const next: string[] = []
    for (const directory of found) {
      try {
        for (const name of readdirSync(directory)) if ((part.startsWith('.') || !name.startsWith('.')) && matcher.test(name)) next.push(path.join(directory, name))
      } catch (error) {
        passedOver(error)
      }
      if (next.length > GLOB_CAP) break
    }
    if (next.length === 0) return [resolved]
    found = next.slice(0, GLOB_CAP)
  }
  return found
}

function shellOperandPaths(raw: string, cwd: string): string[] {
  const operand = homeExpanded(unquoted(raw))
  if (operand === '' || !wordKnown(operand)) return []
  return braceForms(msysDrivePathToNative(operand, true, rememberedPlatform())).flatMap(form => {
    const resolved = resolveLexicalOperandPath(cwd, form)
    return /[*?[]/.test(form) ? globbed(resolved) : [resolved]
  })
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

function namedBy(workTree: string, query: string[]): string[] {
  const top = topOf(workTree)
  const named = top === null ? null : gitLines(workTree, query)
  return top === null || named === null ? [] : named.map(file => path.join(top, file.trim())).filter(file => file !== top)
}

function patchedPaths(workTree: string, cwd: string, text: string): string[] {
  const top = topOf(workTree) ?? workTree
  return [...text.matchAll(PATCH_PATHS)].flatMap(found => [path.join(top, found[1]!.trim()), path.resolve(cwd, found[1]!.trim())])
}

function fileText(file: string): string | null {
  try {
    return statSync(file).size > SCRIPT_BYTES ? null : readFileSync(file, 'utf8')
  } catch (error) {
    passedOver(error)
    return null
  }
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
  carrying: boolean
  cwd: string
  named: string[]
  subcommand: string
  rest: string[]
  fed: string
}

function gitCallOf(argv: readonly string[], env: GitEnv, cwd: string, fed: string): GitCall {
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
  return { workTree, carrying: false, cwd, named, subcommand: args[sub] ?? '', rest: args.slice(sub + 1), fed }
}

function operandsOf(rest: readonly string[]): { paths: string[]; afterDashes: boolean; flags: Set<string> } {
  const dashes = rest.indexOf('--')
  const head = dashes === -1 ? rest : rest.slice(0, dashes)
  const flags = new Set(head.filter(word => word.startsWith('-')))
  if (dashes !== -1) return { paths: rest.slice(dashes + 1), afterDashes: true, flags }
  return { paths: head.filter(word => !word.startsWith('-')), afterDashes: false, flags }
}

function movedTo(workTree: string, rest: readonly string[], paths: readonly string[]): string[] {
  const made = rest.findIndex(word => GIT_NEW_BRANCH.has(word))
  const asked = made === -1 ? paths[0] : rest.slice(made + 2).find(word => !word.startsWith('-'))
  const target = asked === '-' ? '@{-1}' : asked
  return target === undefined || !wordKnown(target) ? [] : namedBy(workTree, ['diff', '--name-only', '-z', 'HEAD', target, '--'])
}

interface Incoming {
  path: string
  from: string
  to: string
}

function blobOf(sha: string | undefined): string {
  return sha === undefined || /^0+$/.test(sha) ? '' : sha
}

function incomingBetween(workTree: string, base: string, theirs: string): Incoming[] | null {
  const raw = gitLines(workTree, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-commit-id', base, theirs])
  if (raw === null) return null
  const changes: Incoming[] = []
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const meta = raw[at]!.split(' ')
    changes.push({ path: raw[at + 1]!, from: blobOf(meta[2]), to: blobOf(meta[3]) })
  }
  return changes
}

function blendedInto(workTree: string, steps: ReadonlyArray<Incoming[] | null>): string[] | null {
  const changes: Incoming[] = []
  for (const step of steps) {
    if (step === null) return null
    changes.push(...step)
  }
  const paths = [...new Set(changes.map(change => change.path))]
  if (paths.length === 0) return []
  const top = topOf(workTree)
  const listed = paths.length > CARRY_CAP || top === null ? null : gitLines(workTree, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD', '--', ...paths])
  if (listed === null || top === null) return null
  const held = new Map(listed.map(entry => [entry.slice(entry.indexOf('\t') + 1), blobOf(entry.slice(0, entry.indexOf('\t')).split(' ')[2])]))
  const mixed = new Set<string>()
  for (const change of changes) {
    const have = held.get(change.path) ?? ''
    if (have === change.from || have === change.to) held.set(change.path, change.to)
    else mixed.add(change.path)
  }
  return [...mixed].map(file => path.join(top, file))
}

function broughtIn(call: GitCall, moves: ReadonlyArray<{ base?: string; theirs: string }>): string[] {
  const { workTree } = call
  if (call.carrying) {
    const mixed = blendedInto(workTree, moves.map(move => {
      const base = move.base ?? gitLines(workTree, ['merge-base', 'HEAD', move.theirs])?.[0]?.trim()
      return base === undefined ? null : incomingBetween(workTree, base, move.theirs)
    }))
    if (mixed !== null) return mixed
  }
  return moves.flatMap(move => namedBy(workTree, ['diff', '--name-only', '-z', ...(move.base === undefined ? [`HEAD...${move.theirs}`] : [move.base, move.theirs]), '--']))
}

function pulledFrom(workTree: string, known: readonly string[]): string | null {
  const [source, branch] = known
  if (source === undefined || branch === undefined) return '@{upstream}'
  if (source === '.') return branch
  if (!/^\.|[\\/]/.test(source) || !existsSync(path.resolve(workTree, source))) return `${source}/${branch}`
  return gitLines(workTree, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', path.resolve(workTree, source), `+${branch}:${PULL_PROBE}`]) === null ? null : PULL_PROBE
}

function sameDirectory(one: string | null, other: string): boolean {
  if (one === null) return false
  try {
    return realpathSync(one) === realpathSync(other)
  } catch (error) {
    passedOver(error)
    return false
  }
}

function gitWorkTreeWrites(call: GitCall): string[] {
  const { workTree, subcommand, rest } = call
  const { paths, afterDashes, flags } = operandsOf(rest)
  const has = (...names: string[]): boolean => names.some(name => flags.has(name))
  const absolute = (specs: readonly string[]): string[] => specs.flatMap(spec => shellOperandPaths(spec, workTree))
  const standing = (specs: readonly string[]): string[] => specs.filter(spec => existsSync(path.resolve(workTree, spec)))
  const known = paths.filter(wordKnown)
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
      return [...(has('-f', '--force') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []), ...(call.carrying ? [] : movedTo(workTree, rest, paths))]
    }
    case 'switch':
      return [...(has('-f', '--force', '--discard-changes') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []), ...(call.carrying ? [] : movedTo(workTree, rest, paths))]
    case 'reset':
      return has('--hard', '--merge', '--keep') ? changedUnder(workTree, [paths[0] ?? 'HEAD'], WHOLE_REPOSITORY) : []
    case 'merge':
      return has(...GIT_RESUMERS) ? [] : broughtIn(call, known.map(theirs => ({ theirs })))
    case 'rebase':
      return has(...GIT_RESUMERS) ? [] : broughtIn(call, [{ theirs: known[0] ?? '@{upstream}' }])
    case 'pull': {
      const pulled = pulledFrom(workTree, known)
      const changed = pulled === null ? [] : broughtIn(call, [{ theirs: pulled }])
      if (pulled === PULL_PROBE) gitLines(workTree, ['update-ref', '-d', PULL_PROBE])
      return changed
    }
    case 'cherry-pick':
      if (has(...GIT_RESUMERS) || known.length === 0) return []
      if (!known.some(commit => commit.includes('..'))) return broughtIn(call, known.map(theirs => ({ base: `${theirs}^`, theirs })))
      return namedBy(workTree, ['show', '--name-only', '--format=', '-z', ...known, '--'])
    case 'revert':
      return known.length === 0 ? [] : namedBy(workTree, ['show', '--name-only', '--format=', '-z', ...known, '--'])
    case 'apply':
    case 'am':
      return has(...GIT_PATCH_READERS, ...GIT_RESUMERS) ? [] : [call.fed, ...known.map(file => fileText(path.resolve(call.cwd, file)) ?? '')].flatMap(text => patchedPaths(workTree, call.cwd, text))
    case 'stash': {
      const verb = rest.find(word => !word.startsWith('-'))
      if (verb !== undefined && STASH_RESTORERS.has(verb)) return namedBy(workTree, ['stash', 'show', '--name-only', '--include-untracked', '-z', ...known.slice(1)])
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
  if (layer.program === 'rsync' && layer.argv.includes('--remove-source-files')) return [...named, ...plainOperands(layer.argv).slice(0, -1)]
  if (!PLACERS.has(layer.program)) return named
  const plain = plainOperands(layer.argv)
  const destination = plain.at(-1)
  if (destination === undefined || plain.length < 2 || named.at(-1) !== destination || !standsAsDirectory(destination, here)) return named
  const sources = plain.slice(0, -1)
  const placed = sources.map(source => path.posix.join(destination.replace(/\\/g, path.posix.sep), path.posix.basename(source.replace(/\\/g, path.posix.sep).replace(/\/+$/, ''))))
  return MOVERS.has(layer.program) ? [...sources, ...placed] : placed
}

function standsOrMayBeMade(candidate: string): boolean {
  return existsSync(candidate) || existsSync(path.dirname(candidate))
}

function pathsInText(text: string, here: string): string[] {
  return [...text.matchAll(PATH_IN_TEXT)].flatMap(found => shellOperandPaths(found[0], here)).filter(standsOrMayBeMade)
}

function scriptWrites(layer: Layer, here: string): string[] {
  const pattern = layer.program.endsWith('sed') ? SED_WRITES : layer.program.endsWith('awk') ? AWK_WRITES : null
  return pattern === null ? [] : layer.argv.slice(1).flatMap(word => [...word.matchAll(pattern)]).flatMap(found => shellOperandPaths(found[1]!, here))
}

function pathsNamedBy(layer: Layer, here: string): string[] {
  if (PRINTERS.has(layer.program) || (layer.program.endsWith('awk') && !layer.argv.slice(1).some(word => AWK_ACTS.test(word)))) return []
  const named: string[] = scriptWrites(layer, here)
  const scripted = SCRIPTED.test(layer.program)
  const ran = ranOperand(layer)
  for (const [at, word] of layer.argv.entries()) {
    const value = /^--?[\w-]+=/.test(word) ? word.slice(word.indexOf('=') + 1) : word
    if (at === 0 || at === ran || value === '' || value.startsWith('-') || !wordKnown(value) || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) continue
    if (/\s/.test(value)) {
      if (scripted) named.push(...pathsInText(value, here))
      continue
    }
    for (const candidate of shellOperandPaths(value, here)) {
      if (existsSync(candidate) || (/[\\/]/.test(value) && existsSync(path.dirname(candidate)))) named.push(candidate)
    }
  }
  return named
}

function linkTargets(layer: Layer, here: string): string[] {
  const plain = plainOperands(layer.argv)
  const link = plain.at(-1)
  if (link === undefined || plain.length < 2) return []
  const beside = path.posix.dirname(link.replace(/\\/g, path.posix.sep))
  return plain.slice(0, -1).flatMap(source => [...shellOperandPaths(source, here), ...shellOperandPaths(path.posix.join(beside, source), here)])
}

function printedTo(read: CommandReading, simple: ReadCommand): ReadCommand[] {
  return read.commands.filter(earlier => earlier !== simple && sharesEarlierStage(earlier, simple))
}

function printedText(feeders: readonly ReadCommand[]): string {
  return feeders.flatMap(feeder => layersOf(feeder.argv)).filter(layer => layer.program === 'printf' || layer.program === 'echo').map(layer => layer.argv.slice(1).join(' ').replace(/\\n/g, '\n')).join('\n')
}

function wordsAsPrinted(read: CommandReading, simple: ReadCommand): string[] {
  return simple.argv.map((word, at) => {
    const inner = simple.inner[at] ?? []
    const printed = inner.length === 1 && word.split(UNREAD_PART).length === 2 ? printedBy(read.commands[inner[0]!])?.trim() : undefined
    return printed === undefined || printed === '' || /\s/.test(printed) ? word : word.replace(UNREAD_PART, printed)
  })
}

function redirectAsPrinted(read: CommandReading, at: number, target: string): string {
  const inner = read.commands[at - 1]
  if (target.split(UNREAD_PART).length !== 2 || inner?.substituted !== true || read.commands[at]!.inner.flat().includes(at - 1)) return target
  const printed = printedBy(inner)?.trim()
  return printed === undefined || printed === '' || /\s/.test(printed) ? target : target.replace(UNREAD_PART, printed)
}

function gitEnvOf(read: CommandReading, simple: ReadCommand, layer: Layer): GitEnv {
  const exported = GIT_PLACES.flatMap(name => (read.exported.get(name) ?? []).map(value => ({ name, value })))
  return [...layer.env, ...simple.env, ...exported]
}

function writesShownBy(read: CommandReading, cwd: string): ShownWrites {
  const written = new Set<string>()
  const checkouts = new Set<string>()
  const named: ShownWrites['named'] = []
  const scripts: ShownWrites['scripts'] = []
  const write = (operands: readonly string[], here: string): void => {
    for (const operand of operands) for (const target of shellOperandPaths(operand, here)) written.add(target)
  }
  const lane = leaseLaneWorktree()
  read.commands.forEach((simple, at) => {
    const powershell = simple.dialect === 'powershell'
    for (const here of foldersAfter(read, at, cwd).folders) {
      for (const redirect of simple.redirects) if (WRITE_REDIRECTS.has(redirect.op)) write([redirectAsPrinted(read, at, redirect.target)], here)
      for (const found of layersOf(wordsAsPrinted(read, simple))) {
        if (found.wrappers.includes('find')) continue
        const fed = found.wrappers.includes('xargs') ? pipedPrinterOperands(printedTo(read, simple)).flatMap(word => word.split(/\\n|\s+/)).filter(word => word !== '') : []
        if (found.wrappers.includes('xargs') && fed.length === 0) continue
        const layer = fed.length === 0 ? found : { ...found, argv: [...found.argv, ...fed] }
        if (layer.program === 'git') {
          const call = gitCallOf(layer.argv, gitEnvOf(read, simple, layer), here, `${simple.input ?? ''}\n${printedText(printedTo(read, simple))}`)
          if (!GIT_CHECKOUT_WRITERS.has(call.subcommand)) continue
          for (const directory of call.named) checkouts.add(`${directory}${path.sep}`)
          if (!leasesMayBind(call.workTree)) continue
          call.carrying = lane !== null && INCOMING.has(call.subcommand) && sameDirectory(topOf(call.workTree), lane)
          for (const target of gitWorkTreeWrites(call)) written.add(target)
          continue
        }
        if ((WRITERS.has(layer.program) || MAKERS.has(layer.program)) && !NAMED_ONLY.has(layer.program)) {
          write(shownTargets(layer, powershell, here), here)
          if (layer.program === 'ln') for (const target of linkTargets(layer, here)) named.push({ path: target, stage: simple, argv: layer.argv })
          for (const target of scriptWrites(layer, here)) named.push({ path: target, stage: simple, argv: layer.argv })
          continue
        }
        const tool = launched(layer)
        const form = readFormOf(tool)
        if (form !== null) {
          write(form.writes, here)
          for (const folder of form.inside) for (const target of shellOperandPaths(folder, here)) named.push({ path: target, stage: simple, argv: layer.argv })
          continue
        }
        for (const target of pathsNamedBy(tool, here)) named.push({ path: target, stage: simple, argv: layer.argv })
        const script = inlineScriptOf(layer)
        if (script !== null) write(inlineScriptWrites(script), here)
        const ranFile = SHELLS.test(layer.program) ? layer.argv[ranOperand(layer)] : /[\\/]/.test(layer.argv[0] ?? '') && /\.(?:sh|bash)$/.test(layer.argv[0]!) ? layer.argv[0] : undefined
        if (SHELLS.test(layer.program) || ranFile !== undefined) {
          const text = (SHELLS.test(layer.program) ? simple.input : undefined) ?? (ranFile === undefined || !leasesMayBind(here) ? null : fileText(path.resolve(here, ranFile)))
          if (text !== null) scripts.push({ text, here })
        } else if (SCRIPTED.test(layer.program) && simple.input !== undefined) {
          write(inlineScriptWrites(simple.input), here)
          for (const target of pathsInText(simple.input, here)) named.push({ path: target, stage: simple, argv: layer.argv })
        }
      }
    }
  })
  return { written: [...written], named, checkouts: [...checkouts], scripts }
}

async function readsOnly(stage: ReadCommand, argv: readonly string[]): Promise<boolean> {
  if (stage.dialect === 'powershell') return isReadOnlyCommand(stage.text, await pinnedCommandAnalysis.parsePowerShellCommand(stage.text))
  return (await describeBashNotReadOnly(quote([...argv]))) === null
}

async function shellLeaseRefusal(command: string, powershell: boolean, cwd: string, depth = 0): Promise<LeaseRefusal | null> {
  try {
    return await refusalShownBy(command, powershell, cwd, depth)
  } catch (error) {
    logForDebugging(`lease floor: this command could not be read for the paths it writes, so no lease was tested for it: ${error instanceof Error ? error.stack ?? error.message : String(error)}`, { level: 'error' })
    return null
  }
}

async function refusalShownBy(command: string, powershell: boolean, cwd: string, depth: number): Promise<LeaseRefusal | null> {
  const read = await readForFloors(command, powershell, cwd)
  if (read === null) return null
  const shown = writesShownBy(read, cwd)
  const leased = shown.written.length === 0 ? null : leaseRefusalFor(cwd, shown.written)
  if (leased !== null) return leased
  const escaped = shown.checkouts.length === 0 ? null : leaseFenceRefusalFor(shown.checkouts)
  if (escaped !== null) return escaped
  const proven = new Map<readonly string[], boolean>()
  for (const { path: namedPath, stage, argv } of shown.named) {
    const refusal = leaseRefusalForNamed(cwd, [namedPath])
    if (refusal === null) continue
    if (!proven.has(argv)) proven.set(argv, await readsOnly(stage, argv))
    if (proven.get(argv) !== true) return refusal
  }
  if (depth >= SCRIPT_DEPTH) return null
  for (const script of shown.scripts) {
    const inner = await shellLeaseRefusal(script.text, false, script.here, depth + 1)
    if (inner !== null) return inner
  }
  return null
}

export async function shellLeaseDenial(command: string, powershell: boolean, cwd: string): Promise<PermissionResult | null> {
  shellCommandsShown()?.set(JSON.stringify([command, powershell, cwd]), { command, powershell, cwd })
  const refusal = await shellLeaseRefusal(command, powershell, cwd)
  return refusal === null ? null : { behavior: 'deny', message: refusal.message, decisionReason: { type: 'lease', reason: refusal.message, refusal } }
}

export async function assertShellLeases(command: string, powershell: boolean, cwd: string): Promise<void> {
  const refusal = await shellLeaseRefusal(command, powershell, cwd)
  if (refusal !== null) throw new LeaseRefusedError(refusal)
}

export async function assertShownShellLeases(): Promise<void> {
  for (const shown of [...(shellCommandsShown()?.values() ?? [])]) await assertShellLeases(shown.command, shown.powershell, shown.cwd)
}
