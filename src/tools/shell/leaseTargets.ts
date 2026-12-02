import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { LeaseRefusedError, freshLeasePaths, leaseFenceRefusalFor, leaseLaneWorktree, leasePathsNamedIn, leaseRefusalFor, leaseRefusalForNamed, leasesMayBind, shellCommandsShown, type LeaseRefusal } from '../../crew/leases/door.js'
import { UNREAD_PART, layersOf, pinnedCommandAnalysis, printedBy, programOf, wordKnown, type CommandReading, type Layer, type ReadCommand } from '../../permissions/rules/decision/commandAnalysis.js'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
import { foldersAfter } from '../../permissions/rules/shell-protected-paths/folders.js'
import { readForFloors } from '../../permissions/rules/shell-protected-paths/homes.js'
import { inlineScriptOf, inlineScriptWrites } from '../../permissions/rules/shell-protected-paths/inlineScripts.js'
import { sharesEarlierStage } from '../../permissions/rules/shell-protected-paths/listings.js'
import { plainOperands } from '../../permissions/rules/shell-protected-paths/selfProtection.js'
import { OTHER_WRITERS, WRITERS, writeOperands } from '../../permissions/rules/shell-protected-paths/words.js'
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
  written: Set<string>
  named: Array<{ path: string; stage: ReadCommand; argv: readonly string[]; reach: 'named' | 'written' }>
  checkouts: Set<string>
  scripts: Array<{ text: string; here: string; typed: boolean }>
}

const GIT_QUERY_MS = 5000
const LIST_QUERY_MS = 3000
const LIST_BYTES = 4_194_304
const LIST_CAP = 2000
const BRACE_CAP = 64
const SCRIPT_BYTES = 262_144
const SCRIPT_DEPTH = 2
const GIT_MERGE_VALUED = ['-s', '--strategy', '-X', '--strategy-option', '-m', '-F', '--file', '--into-name', '--cleanup']
const GIT_PATCH_VALUED = ['--directory', '--exclude', '--include', '--whitespace', '--patch-format']
const GIT_VALUED: Record<string, ReadonlySet<string>> = {
  restore: new Set(['-s', '--source', '--pathspec-from-file', '-U', '--unified', '--inter-hunk-context', '--conflict']),
  checkout: new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file', '-U', '--unified', '--inter-hunk-context']),
  switch: new Set(['-c', '-C', '--orphan', '--conflict']),
  reset: new Set(['--pathspec-from-file', '-U', '--unified', '--inter-hunk-context']),
  merge: new Set(GIT_MERGE_VALUED),
  pull: new Set([...GIT_MERGE_VALUED, '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '-o', '--server-option', '--upload-pack', '--refmap', '--negotiation-tip']),
  rebase: new Set(['-s', '--strategy', '-X', '--strategy-option', '--onto', '-x', '--exec', '--empty', '--whitespace']),
  'cherry-pick': new Set(['--strategy', '-X', '--strategy-option', '-m', '--mainline', '--cleanup']),
  revert: new Set(['--strategy', '-X', '--strategy-option', '-m', '--mainline', '--cleanup']),
  stash: new Set(['-m', '--message', '--pathspec-from-file']),
  clean: new Set(['-e', '--exclude']),
  apply: new Set(GIT_PATCH_VALUED),
  am: new Set(GIT_PATCH_VALUED),
  'merge-file': new Set(['-L', '--marker-size', '--diff-algorithm']),
  archive: new Set(['-o', '--format', '--prefix', '--remote', '--exec', '--add-file', '--add-virtual-file', '--mtime']),
  clone: new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '--separate-git-dir', '-j', '--jobs', '--template', '-u', '--upload-pack', '--filter', '--shallow-since', '--shallow-exclude', '--server-option', '--bundle-uri']),
  worktree: new Set(['-b', '-B', '--reason', '--expire']),
}
const GIT_STANDS_STILL: Record<string, RegExp> = { bisect: /^(?:log|view|visualize|terms|help)$/, 'sparse-checkout': /^(?:list|check-rules)$/ }
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir'])
const FIND_PRINTS = new Map([['-print', 0], ['-print0', 0], ['-ls', 0], ['-printf', 1], ['-fprint', 1], ['-fprint0', 1], ['-fls', 1], ['-fprintf', 2]])
const FIND_FILES = new Set(['-fprint', '-fprint0', '-fls', '-fprintf'])
const TAR_VALUED = new Set(['-f', '--file', '-C', '--directory', '-T', '--files-from', '-X', '--exclude-from', '--exclude', '-b', '--blocking-factor', '-I', '--use-compress-program', '-N', '--newer', '-V', '--label', '-K', '--starting-file', '-g', '--listed-incremental', '-H', '--format', '-L', '--tape-length', '-F', '--info-script'])
const XARGS_VALUED = new Set(['-n', '-L', '-P', '-s', '-E', '-R', '-S', '--max-args', '--max-lines', '--max-procs', '--max-chars'])
const FEEDERS = /^(?:grep|egrep|fgrep|rg|ag|find|fd|fdfind|ls|cat|git)$/
const GIT_FEEDS = new Set(['ls-files', 'grep', 'diff', 'diff-tree', 'diff-index', 'show', 'log', 'status', 'stash', 'ls-tree', 'rev-list'])
const GIT_PATCHERS = new Set(['apply', 'am'])
const TAR_RENAMES = /^(?:--strip-components|--strip|--transform|--xform|-s|--show-transformed-names)(?:=|$)/
const GIT_CHECKOUT_WRITERS = new Set(['add', 'commit', 'checkout', 'restore', 'reset', 'clean', 'stash', 'merge', 'rebase', 'pull', 'apply', 'am', 'cherry-pick', 'revert', 'rm', 'mv', 'switch', 'read-tree', 'checkout-index', 'update-index', 'bisect', 'submodule', 'sparse-checkout'])
const GIT_ASKED_EXACTLY = new Set(['log', 'diff', 'show', 'blame', 'annotate', 'status', 'ls-files', 'ls-tree', 'ls-remote', 'grep', 'rev-parse', 'rev-list', 'cat-file', 'branch', 'tag', 'describe', 'shortlog', 'reflog', 'remote', 'fetch', 'push', 'for-each-ref', 'merge-base', 'name-rev', 'show-ref', 'symbolic-ref', 'var', 'version', 'help', 'count-objects', 'fsck', 'diff-tree', 'diff-index', 'diff-files', 'whatchanged', 'check-ignore', 'check-attr', 'hash-object', 'update-ref', 'notes', 'gc', 'prune', 'repack', 'pack-refs', 'verify-commit', 'verify-tag', 'show-branch', 'cherry', 'range-diff', 'commit-tree', 'write-tree', 'merge-tree', 'init', 'worktree', 'clone', 'archive', 'bundle', 'merge-file'])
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
const MAKER_VALUED = new Set(['--mode', '--date', '--reference', '--time', '--context'])
const MOVERS = new Set(['mv', 'move', 'move-item', 'mi'])
const PLACERS = new Set([...MOVERS, 'cp', 'copy', 'copy-item', 'ci', 'cpi'])
const NAMED_ONLY = new Set(['sqlite3'])
const PRINTERS = new Set(['printf', 'echo', 'true', 'false', 'test', '[', 'less', 'more'])
const AWK_ACTS = /[>|]|\bsystem\s*\(|^inplace$/
const SHELLS = /^(?:sh|bash|zsh|dash|ksh)$/
const SCRIPTED = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|perl|php|lua|awk|gawk|mawk|sed|gsed)$/
const SED_WRITES = /(?:^|[;{}\s/])w\s+([^\s;}'"]+)/g
const AWK_WRITES = />>?\s*"([^"]+)"/g
const PATCH_PATHS = /^(?:(?:\+\+\+|---) [^/\s"]+\/|rename (?:from|to) |copy to )([^\t\r\n"]+)/gm
const PATCH_HEADS = /^diff --git [^/\s"]+\/(.+?) [^/\s"]+\/([^\r\n"]+)$/gm
const PATCH_QUOTED = /^(?:\+\+\+|---|diff --git|rename (?:from|to)|copy to) "/m
const GLOB_CAP = 512
const CARRY_CAP = 2000
const PULL_PROBE = 'refs/mercury/lease-probe'
const INCOMING = new Set(['merge', 'rebase', 'pull', 'cherry-pick', 'checkout', 'switch', 'bisect', 'sparse-checkout'])
const TEST_REWRITES = /^(?:-u|--update|--updateSnapshot|--update-snapshots|--snapshot-update)$/
const ZIP_VALUED = new Set(['-b', '--temp-path', '-n', '--suffixes', '-t', '--from-date', '-tt', '--before-date', '-P', '--password', '-s', '--split-size', '-Z', '--compression-method', '-TT', '--unzip-command', '-ds', '--dot-size', '-UN', '--unicode'])
const ZIP_LISTS = new Set(['-x', '--exclude', '-i', '--include'])
const ZIP_PLACED = new Set(['-O', '--out', '--output-file'])
const ZIP_LOGGED = new Set(['-lf', '--logfile-path'])
const ZIP_PLAIN = /^-(?:[0-9rRqvjufydDXoAJcekglTFhLwz@$!]+|ll|la|li|FS|FF|DF|MM|nw|ws|sp|sf|so|sc|sd|su|sU|dc|dd|dg|du|dv|-(?:recurse-paths|quiet|verbose|junk-paths|update|freshen|filesync|delete|test|symlinks|encrypt|grow))$/
const UNZIP_VALUED = 'dPOI'
const UNZIP_READS = /[ltZpcz]/
const UNZIP_ODD = /[^ltZpczvqjnCoaufBDKXM]/
const PATCH_FLAGS: Record<string, 'strip' | 'folder' | 'input' | 'output' | 'rejects' | 'valued'> = {
  p: 'strip', '--strip': 'strip', d: 'folder', '--directory': 'folder', i: 'input', '--input': 'input', o: 'output', '--output': 'output',
  r: 'rejects', '--reject-file': 'rejects', B: 'valued', z: 'valued', V: 'valued', D: 'valued', F: 'valued', g: 'valued', Y: 'valued', y: 'valued',
  '--prefix': 'valued', '--suffix': 'valued', '--version-control': 'valued', '--ifdef': 'valued', '--fuzz': 'valued', '--get': 'valued', '--basename-prefix': 'valued', '--quoting-style': 'valued', '--read-only': 'valued', '--reject-format': 'valued',
}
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

function firstPlainAt(argv: readonly string[]): number {
  const at = argv.findIndex((word, index) => index > 0 && (word === '--' || !word.startsWith('-')))
  return at === -1 ? argv.length : at
}

function firstPlain(argv: readonly string[]): string | undefined {
  return argv.slice(1).find(word => !word.startsWith('-'))
}

interface TarWords {
  modes: string
  archive: string | undefined
  directory: string | undefined
  plain: string[]
  odd: boolean
}

function tarWords(argv: readonly string[]): TarWords {
  const words: TarWords = { modes: '', archive: undefined, directory: undefined, plain: [], odd: false }
  const note = (letter: string, value: string | undefined): void => {
    if (letter === 'f') words.archive = value
    if (letter !== 'C') return
    if (words.directory !== undefined) words.odd = true
    words.directory = value
  }
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    if (at === 1 && /^[A-Za-z]+$/.test(word)) {
      words.modes += word
      for (const letter of word) if (TAR_VALUED.has(`-${letter}`)) note(letter, argv[++at])
    } else if (/^-[A-Za-z]/.test(word)) {
      for (let i = 1; i < word.length; i++) {
        words.modes += word[i]!
        if (!TAR_VALUED.has(`-${word[i]!}`)) continue
        note(word[i]!, i + 1 < word.length ? word.slice(i + 1) : argv[++at])
        break
      }
    } else if (word.startsWith('--file=')) note('f', word.slice('--file='.length))
    else if (word.startsWith('--directory=')) note('C', word.slice('--directory='.length))
    else if (word === '--file') note('f', argv[++at])
    else if (word === '--directory') note('C', argv[++at])
    else if (TAR_VALUED.has(word)) at++
    else if (!word.startsWith('-')) words.plain.push(word)
  }
  if (argv.some(word => TAR_RENAMES.test(word)) || words.modes.includes('s')) words.odd = true
  return words
}

function tarForm(argv: readonly string[]): ReadForm | null {
  const { modes, archive, directory } = tarWords(argv)
  const extracts = flagged(argv, '--extract', '--get') || modes.includes('x')
  const makes = flagged(argv, '--create', '--append', '--update') || /[cru]/.test(modes)
  if (flagged(argv, '--remove-files') || (!extracts && !makes && !flagged(argv, '--list') && !modes.includes('t'))) return null
  if (extracts) return flagged(argv, '--to-stdout') || modes.includes('O') ? READS_ALL : { writes: [], inside: [directory ?? '.'] }
  if (!makes) return READS_ALL
  return { writes: archive === undefined || archive === '-' ? [] : [archive], inside: [] }
}

function ran(program: string, args: readonly string[], here: string, anyStatus: boolean): string | null {
  const result = spawnSync(program, [...args], { cwd: here, encoding: 'utf8', timeout: LIST_QUERY_MS, maxBuffer: LIST_BYTES, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  return result.error !== undefined || result.signal !== null || (!anyStatus && result.status !== 0) ? null : result.stdout
}

function listed(program: string, args: readonly string[], here: string): string[] | null {
  const out = rememberedPlatform() === 'win32' || ![program, ...args].every(wordKnown) ? null : ran(program, args, here, false)
  const rows = out?.split(/\0|\r?\n/).filter(row => row !== '')
  return rows === undefined || rows.length > LIST_CAP ? null : rows
}

function archiveMembers(layer: Layer, here: string): string[] | null {
  const argv = layer.argv.map(unquoted)
  const files = (members: string[] | null): string[] | null => members?.filter(member => !/[\\/]$/.test(member)).map(member => member.replace(/^[\\/]+/, '')) ?? null
  const chosen = (asked: readonly string[]): boolean => asked.length > 0 && !asked.some(word => /[*?[]/.test(word))
  if (layer.program === 'unzip') {
    const { archive, asked, folder, letters } = unzipWords(argv)
    if (archive === undefined || UNZIP_ODD.test(letters)) return null
    const members = chosen(asked) && !letters.includes('C') ? asked : files(listed('unzip', ['-Z1', archive], here))
    const placed = letters.includes('j') ? members?.map(member => path.posix.basename(member)) : members
    return (letters.includes('n') ? placed?.filter(member => !existsSync(path.resolve(here, folder ?? '.', member))) : placed) ?? null
  }
  const { archive, plain, odd } = tarWords(argv)
  if (odd || archive === undefined || archive === '-') return null
  return chosen(plain) ? plain : files(listed(layer.program, ['-tf', archive], here))
}

interface FindRead {
  program: string
  head: string[]
  roots: string[]
  parts: string[]
  acts: Array<{ from: number; to: number }>
  quiet: Array<{ from: number; to: number }>
  files: string[]
  deletes: boolean
}

function findRead(argv: readonly string[]): FindRead {
  const roots: string[] = []
  let at = 1
  for (; at < argv.length && /^-(?:[EHLPXdsx]+|D|f|O\d?)$/.test(argv[at]!); at++) {
    if (argv[at] === '-f' && argv[at + 1] !== undefined) roots.push(argv[at + 1]!)
    if (argv[at] === '-D' || argv[at] === '-f') at++
  }
  for (; at < argv.length && !/^(?:-|[(!),]$)/.test(argv[at]!); at++) roots.push(argv[at]!)
  const parts = argv.slice(at)
  const read: FindRead = { program: argv[0]!, head: argv.slice(1, at), roots, parts, acts: [], quiet: [], files: [], deletes: false }
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i]!
    const prints = FIND_PRINTS.get(word)
    if (FIND_RUNS.has(word)) {
      let end = i + 1
      while (end < parts.length && parts[end] !== ';' && parts[end] !== '+') end++
      read.acts.push({ from: i, to: end })
      i = end
    } else if (word === '-delete') {
      read.acts.push({ from: i, to: i })
      read.deletes = true
    } else if (prints !== undefined) {
      if (FIND_FILES.has(word) && parts[i + 1] !== undefined) read.files.push(parts[i + 1]!)
      read.quiet.push({ from: i, to: i + prints })
      i += prints
    }
  }
  return read
}

function foundBy(read: FindRead, here: string): string[] | null {
  const [act] = read.acts
  if (act === undefined || read.acts.length !== 1) return null
  const parts: string[] = read.deletes ? ['-depth'] : []
  for (let i = 0; i < read.parts.length; i++) {
    const quiet = read.quiet.find(span => span.from === i)
    if (i === act.from) {
      parts.push('-print0')
      i = act.to
    } else if (quiet !== undefined) {
      parts.push('-true')
      i = quiet.to
    } else parts.push(read.parts[i]!)
  }
  return listed(read.program, [...read.head, ...parts], here)?.map(entry => path.resolve(here, entry)) ?? null
}

function removable(entry: string): boolean {
  try {
    return !statSync(entry).isDirectory() || readdirSync(entry).length === 0
  } catch (error) {
    passedOver(error)
    return true
  }
}

function testForm(argv: readonly string[]): ReadForm | null {
  return argv.some(word => TEST_REWRITES.test(word)) ? null : READS_ALL
}

function zipForm(argv: readonly string[]): ReadForm | null {
  const plain: string[] = []
  const logs: string[] = []
  let placed: string | undefined
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    if (!word.startsWith('-') || word === '-') {
      plain.push(word)
      continue
    }
    const joined = word.indexOf('=')
    const name = joined === -1 ? word : word.slice(0, joined)
    const value = (): string | undefined => (joined === -1 ? argv[++at] : word.slice(joined + 1))
    if (ZIP_LISTS.has(name)) while (at + 1 < argv.length && !argv[at + 1]!.startsWith('-') && argv[at] !== '@') at++
    else if (ZIP_PLACED.has(name)) placed = value()
    else if (ZIP_LOGGED.has(name)) logs.push(value() ?? '')
    else if (ZIP_VALUED.has(name)) value()
    else if (!ZIP_PLAIN.test(word)) return null
  }
  const archive = placed ?? plain[0]
  if (archive === undefined || archive === '-') return { writes: logs, inside: [] }
  return { writes: [archive, ...(path.posix.basename(archive.replace(/\\/g, path.posix.sep)).includes('.') ? [] : [`${archive}.zip`]), ...logs], inside: [] }
}

interface UnzipWords {
  archive: string | undefined
  asked: string[]
  folder: string | undefined
  letters: string
}

function unzipWords(argv: readonly string[]): UnzipWords {
  const words: UnzipWords = { archive: undefined, asked: [], folder: undefined, letters: '' }
  let excluding = false
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    if (!word.startsWith('-') || word === '-') {
      if (words.archive === undefined) words.archive = word
      else if (!excluding) words.asked.push(word)
      continue
    }
    for (let i = 1; i < word.length; i++) {
      const letter = word[i]!
      if (UNZIP_VALUED.includes(letter)) {
        const value = i + 1 < word.length ? word.slice(i + 1) : argv[++at]
        if (letter === 'd') words.folder = value
        excluding &&= letter !== 'd'
        break
      }
      if (letter === 'x') excluding = true
      else words.letters += letter
    }
  }
  return words
}

const READ_FORMS: Record<string, (argv: readonly string[]) => ReadForm | null> = {
  tar: tarForm,
  bsdtar: tarForm,
  gtar: tarForm,
  zip: zipForm,
  unzip: argv => {
    const { folder, letters } = unzipWords(argv)
    return UNZIP_READS.test(letters) || /^[vq]*v[vq]*$/.test(letters) ? READS_ALL : { writes: [], inside: [folder ?? '.'] }
  },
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
  node: argv => (flagged(argv.slice(0, firstPlainAt(argv)), '--test', '--check', '-c') ? READS_ALL : null),
  npm: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
  pnpm: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
  yarn: argv => (firstPlain(argv) === 'test' ? READS_ALL : null),
}

function readFormOf(layer: Layer): ReadForm | null {
  const dashes = layer.argv.indexOf('--')
  const argv = dashes === -1 ? layer.argv : layer.argv.slice(0, dashes)
  const python = /^python[\d.]*$/.test(layer.program)
  const code = argv.findIndex((word, at) => at > 0 && (python ? /^-[A-Za-z]*c$/.test(word) : /^--(?:eval|print)=/.test(word) || RUNNERS.some(runner => runner.names.test(layer.program) && runner.inline.test(word))))
  if (python) {
    const module = argv.indexOf('-m')
    return module !== -1 && (code === -1 || module < code) && /^(?:pytest|unittest)$/.test(argv[module + 1] ?? '') ? testForm(argv) : null
  }
  if (code !== -1) return null
  return Object.hasOwn(READ_FORMS, layer.program) ? READ_FORMS[layer.program]!(argv) : null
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

function gitText(workTree: string, args: string[]): string | null {
  try {
    return execFileSync(gitExe(), gitArgs(['-C', workTree, ...args], workTree), { encoding: 'utf8', timeout: GIT_QUERY_MS, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  } catch (error) {
    passedOver(error)
    return null
  }
}

function gitLines(workTree: string, args: string[]): string[] | null {
  return gitText(workTree, args)?.split('\0').filter(line => line !== '') ?? null
}

function namesTree(workTree: string, word: string): boolean {
  return wordKnown(word) && gitLines(workTree, ['rev-parse', '--verify', '--quiet', `${word}^{tree}`]) !== null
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

function patchNames(text: string | null): string[] | null {
  if (text === null || PATCH_QUOTED.test(text)) return null
  return [...[...text.matchAll(PATCH_PATHS)].map(found => found[1]!), ...[...text.matchAll(PATCH_HEADS)].flatMap(found => [found[1]!, found[2]!])].map(file => file.trim())
}

function patchedPaths(workTree: string, cwd: string, text: string | null): string[] | null {
  const named = patchNames(text)
  if (named === null) return null
  const top = topOf(workTree) ?? workTree
  return named.flatMap(file => [path.join(top, file), path.resolve(cwd, file)])
}

interface PatchWords {
  strip: string | undefined
  folder: string | undefined
  input: string | undefined
  output: string | undefined
  rejects: string | undefined
  plain: string[]
  dry: boolean
}

function patchWords(argv: readonly string[]): PatchWords {
  const words: PatchWords = { strip: undefined, folder: undefined, input: undefined, output: undefined, rejects: undefined, plain: [], dry: false }
  const note = (role: 'strip' | 'folder' | 'input' | 'output' | 'rejects' | 'valued' | undefined, value: string | undefined): void => {
    if (role !== undefined && role !== 'valued') words[role] = value
  }
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    if (!word.startsWith('-') || word === '-') words.plain.push(word)
    else if (word.startsWith('--')) {
      const joined = word.indexOf('=')
      const name = joined === -1 ? word : word.slice(0, joined)
      if (name === '--dry-run' || name === '--check') words.dry = true
      else if (Object.hasOwn(PATCH_FLAGS, name)) note(PATCH_FLAGS[name], joined === -1 ? argv[++at] : word.slice(joined + 1))
    } else {
      for (let i = 1; i < word.length; i++) {
        const letter = word[i]!
        if (letter === 'C') words.dry = true
        if (!Object.hasOwn(PATCH_FLAGS, letter)) continue
        note(PATCH_FLAGS[letter], i + 1 < word.length ? word.slice(i + 1) : argv[++at])
        break
      }
    }
  }
  return words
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
  fed: string | null
}

interface GitWords {
  before: string[]
  paths: string[]
  afterDashes: boolean
  flags: Set<string>
  values: Map<string, string>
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
  const ranIn = workTree
  const chosen = override ?? (envWorkTree === undefined ? undefined : unquoted(envWorkTree))
  if (chosen !== undefined) {
    workTree = path.resolve(workTree, chosen)
    named.push(workTree)
  }
  const sub = gitSubcommandIndex([...args])
  return { workTree, carrying: false, cwd: ranIn, named, subcommand: args[sub] ?? '', rest: args.slice(sub + 1), fed: null }
}

function gitWordsOf(subcommand: string, rest: readonly string[]): GitWords {
  const valued = GIT_VALUED[subcommand]
  const dashes = rest.indexOf('--')
  const head = dashes === -1 ? rest : rest.slice(0, dashes)
  const flags = new Set<string>()
  const values = new Map<string, string>()
  const before: string[] = []
  for (let at = 0; at < head.length; at++) {
    const word = head[at]!
    if (!word.startsWith('-') || word === '-') {
      before.push(word)
      continue
    }
    flags.add(word)
    const joined = word.startsWith('--') ? word.indexOf('=') : -1
    if (joined !== -1) values.set(word.slice(0, joined), word.slice(joined + 1))
    else if ((valued?.has(word) === true || word === '--output') && at + 1 < head.length) values.set(word, head[++at]!)
    else if (valued?.has(word.slice(0, 2)) === true && word.length > 2 && !word.startsWith('--')) values.set(word.slice(0, 2), word.slice(2))
  }
  return { before, paths: dashes === -1 ? before : rest.slice(dashes + 1), afterDashes: dashes !== -1, flags, values }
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

function broughtIn(call: GitCall, moves: ReadonlyArray<{ base?: string; theirs: string }>, fetched = false): string[] {
  const { workTree } = call
  if (call.carrying) {
    const mixed = blendedInto(workTree, moves.map(move => {
      const base = move.base ?? gitLines(workTree, ['merge-base', 'HEAD', move.theirs])?.[0]?.trim()
      return base === undefined ? null : incomingBetween(workTree, base, move.theirs)
    }))
    if (mixed !== null) return mixed
  }
  const top = topOf(workTree)
  const changed: string[] = []
  for (const move of moves) {
    const named = top === null ? null : gitLines(workTree, ['diff', '--name-only', '-z', ...(move.base === undefined ? [`HEAD...${move.theirs}`] : [move.base, move.theirs]), '--'])
    if (top === null || named === null) return fetched ? [`${workTree}${path.sep}`] : changed
    changed.push(...named.map(file => path.join(top, file)))
  }
  return changed
}

function pulledFrom(workTree: string, known: readonly string[], probe: string): string | null {
  const [source, branch] = known
  if (source === undefined) return '@{upstream}'
  if (source === '.') return branch ?? 'HEAD'
  if (!/^\.|[\\/]/.test(source) || !existsSync(path.resolve(workTree, source))) return branch === undefined ? '@{upstream}' : `${source}/${branch}`
  return gitLines(workTree, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', path.resolve(workTree, source), `+${branch ?? 'HEAD'}:${probe}`]) === null ? null : probe
}

function submoduleWrites(call: GitCall, [verb, ...asked]: readonly string[]): string[] {
  const { workTree } = call
  const everything = [`${workTree}${path.sep}`]
  if (verb === 'add') return [path.join(topOf(workTree) ?? workTree, '.gitmodules'), ...(asked[1] ?? path.posix.basename((asked[0] ?? '').replace(/\.git$/, ''))).split('\0').filter(dir => dir !== '').map(dir => `${path.resolve(workTree, dir)}${path.sep}`)]
  if (verb === 'foreach' || verb === 'absorbgitdirs') return everything
  if (verb !== 'update' && verb !== 'deinit') return []
  const status = gitText(workTree, ['submodule', 'status'])
  if (status === null) return everything
  const wanted = asked.length === 0 ? null : new Set(asked.map(dir => path.resolve(workTree, dir)))
  return status.split('\n').flatMap(row => {
    const found = /^([ +\-U])[0-9a-f]+ (.+?)(?: \(.*\))?$/.exec(row)
    const dir = found === null ? null : path.resolve(workTree, found[2]!)
    return dir !== null && (verb === 'deinit' || found![1] !== ' ') && (wanted === null || wanted.has(dir)) ? [`${dir}${path.sep}`] : []
  })
}

function gitNamedWrites(call: GitCall): string[] {
  const { before, flags, values } = gitWordsOf(call.subcommand, call.rest)
  const placed = (spec: string | undefined, folder = false): string[] => (spec === undefined || spec === '' || !wordKnown(spec) ? [] : [`${path.resolve(call.cwd, homeExpanded(unquoted(spec)))}${folder ? path.sep : ''}`])
  const output = placed(values.get('--output') ?? (call.subcommand === 'archive' ? values.get('-o') : undefined))
  switch (call.subcommand) {
    case 'merge-file':
      return flags.has('-p') || flags.has('--stdout') ? output : [...output, ...placed(before[0])]
    case 'bundle':
      return before[0] === 'create' ? placed(before[1]) : output
    case 'clone':
      return placed(before[1] ?? path.posix.basename((before[0] ?? '').replace(/[\\/]+$/, '').replace(/\.git$/, '')), true)
    case 'worktree':
      return before[0] === 'add' ? placed(before[1], true) : output
    default:
      return output
  }
}

function gitTypedText(argv: readonly string[], env: GitEnv): string[] {
  const globals = argv.slice(1, gitSubcommandIndex(argv.slice(1)) + 1)
  return [...env.map(entry => entry.value), ...globals.flatMap((word, at) => (word === '-c' || word === '--exec-path' ? [globals[at + 1] ?? ''] : word.startsWith('--exec-path=') ? [word.slice('--exec-path='.length)] : []))]
}

function gitRuns(call: GitCall): string[] {
  const { before, values } = gitWordsOf(call.subcommand, call.rest)
  if (call.subcommand === 'rebase') return [values.get('-x'), values.get('--exec')].filter(text => text !== undefined)
  const runs = (call.subcommand === 'bisect' && before[0] === 'run') || (call.subcommand === 'submodule' && before[0] === 'foreach')
  return runs && before.length > 1 ? [before.slice(1).join(' ')] : []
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
  const { before, paths, afterDashes, flags, values } = gitWordsOf(subcommand, rest)
  const has = (...names: string[]): boolean => names.some(name => flags.has(name))
  const absolute = (specs: readonly string[]): string[] => specs.flatMap(spec => shellOperandPaths(spec, workTree))
  const standing = (specs: readonly string[]): string[] => specs.filter(spec => existsSync(path.resolve(workTree, spec)))
  const known = paths.filter(wordKnown)
  const everything = [`${workTree}${path.sep}`]
  switch (subcommand) {
    case 'mv':
      return absolute(paths)
    case 'rm':
      return has('--cached') ? [] : absolute(paths)
    case 'restore': {
      if (has('--staged', '-S') && !has('--worktree', '-W')) return []
      const source = values.get('-s') ?? values.get('--source')
      return changedUnder(workTree, source === undefined ? [] : [source], paths.length > 0 ? paths : WHOLE_REPOSITORY)
    }
    case 'checkout': {
      if (afterDashes) return changedUnder(workTree, before.slice(0, 1), paths)
      if (paths.length > 1 && namesTree(workTree, paths[0]!)) return changedUnder(workTree, [paths[0]!], paths.slice(1))
      const named = standing(paths)
      const fromIndex = named.length === 0 ? [] : changedUnder(workTree, [], named)
      if (named.length > 0 && !(paths.length === 1 && namesTree(workTree, paths[0]!))) return fromIndex
      return [...fromIndex, ...(has('-f', '--force') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []), ...(call.carrying ? [] : movedTo(workTree, rest, paths))]
    }
    case 'switch':
      return [...(has('-f', '--force', '--discard-changes') ? changedUnder(workTree, [], WHOLE_REPOSITORY) : []), ...(call.carrying ? [] : movedTo(workTree, rest, paths))]
    case 'reset':
      return has('--hard', '--merge', '--keep') ? changedUnder(workTree, [paths[0] ?? 'HEAD'], WHOLE_REPOSITORY) : []
    case 'merge':
      return has(...GIT_RESUMERS) ? [] : broughtIn(call, known.map(theirs => ({ theirs })))
    case 'rebase': {
      if (has(...GIT_RESUMERS)) return []
      const onto = broughtIn(call, [{ theirs: values.get('--onto') ?? known[0] ?? '@{upstream}' }])
      return known[1] === undefined || call.carrying ? onto : [...onto, ...movedTo(workTree, [], [known[1]])]
    }
    case 'pull': {
      const probe = `${PULL_PROBE}/${process.pid}-${randomBytes(4).toString('hex')}`
      const pulled = pulledFrom(workTree, known, probe)
      try {
        return pulled === null ? everything : broughtIn(call, [{ theirs: pulled }], true)
      } finally {
        if (pulled === probe) gitLines(workTree, ['update-ref', '-d', probe])
      }
    }
    case 'cherry-pick':
    case 'revert': {
      if (has(...GIT_RESUMERS) || known.length === 0) return []
      const mainline = values.get('-m') ?? values.get('--mainline')
      if (mainline !== undefined && !/^[1-9]\d*$/.test(mainline)) return everything
      const single = !known.some(commit => commit.includes('..'))
      if (subcommand === 'cherry-pick' && single) return broughtIn(call, known.map(theirs => ({ base: `${theirs}^${mainline ?? ''}`, theirs })))
      if (mainline !== undefined && single) return known.flatMap(theirs => namedBy(workTree, ['diff', '--name-only', '-z', `${theirs}^${mainline}`, theirs, '--']))
      return namedBy(workTree, ['show', '--name-only', '--format=', '-z', ...(mainline === undefined ? [] : ['-m']), ...known, '--'])
    }
    case 'apply':
    case 'am': {
      if (has(...GIT_PATCH_READERS, ...GIT_RESUMERS) || (has('--cached') && !has('--index'))) return []
      if ([...flags].some(flag => /^-p(?!1$)/.test(flag) || flag.startsWith('--directory'))) return everything
      const patches = paths.length === 0 ? [call.fed] : paths.map(file => (wordKnown(file) ? fileText(path.resolve(call.cwd, file)) : null))
      const patched: string[] = []
      for (const text of patches) {
        const named = patchedPaths(workTree, call.cwd, text)
        if (named === null) return everything
        patched.push(...named)
      }
      return patched
    }
    case 'stash': {
      const verb = before[0]
      if (verb !== undefined && (STASH_RESTORERS.has(verb) || verb === 'branch')) return namedBy(workTree, ['stash', 'show', '--name-only', '--include-untracked', '-z', ...before.filter(wordKnown).slice(verb === 'branch' ? 2 : 1)])
      if (verb !== undefined && !STASH_SAVERS.has(verb)) return []
      const specs = afterDashes && paths.length > 0 ? paths : WHOLE_REPOSITORY
      const untracked = has('-u', '--include-untracked', '-a', '--all') ? untrackedUnder(workTree, specs) : []
      return [...changedUnder(workTree, ['HEAD'], specs), ...untracked]
    }
    case 'clean': {
      const letters = [...flags].filter(flag => /^-[a-zA-Z]+$/.test(flag)).join('')
      const forced = has('--force') || letters.includes('f') || gitText(workTree, ['config', '--type=bool', '--get', 'clean.requireForce'])?.trim() === 'false'
      if (has('--dry-run') || letters.includes('n') || !forced) return []
      const asked = rest.flatMap(word => (/^--(?:interactive|quiet)$/.test(word) ? [] : /^-[a-zA-Z]+$/.test(word) ? [word.replace(/[iq]/g, '')].filter(kept => kept !== '-') : [word]))
      const dry = gitText(workTree, ['-c', 'core.quotePath=false', 'clean', '-n', ...asked])
      return dry === null ? everything : dry.split('\n').flatMap(row => (row.startsWith('Would remove ') ? [path.resolve(workTree, row.slice('Would remove '.length))] : []))
    }
    case 'checkout-index': {
      const prefix = values.get('--prefix')
      if (prefix !== undefined) return [path.resolve(call.cwd, prefix), path.join(topOf(workTree) ?? workTree, prefix)].map(folder => `${folder}${path.sep}`)
      if (has('--stdin')) return everything
      const every = has('--all') || [...flags].some(flag => /^-[a-zA-Z]*a/.test(flag))
      const differing = every || paths.length > 0 ? changedUnder(workTree, [], every ? WHOLE_REPOSITORY : paths) : []
      return has('--force') || [...flags].some(flag => /^-[a-zA-Z]*f/.test(flag)) ? differing : differing.filter(file => !existsSync(file))
    }
    case 'read-tree':
      return has('-u') ? changedUnder(workTree, [known.at(-1) ?? 'HEAD'], WHOLE_REPOSITORY) : []
    case 'bisect':
    case 'sparse-checkout':
      return call.carrying || GIT_STANDS_STILL[subcommand]!.test(before[0] ?? 'help') ? [] : everything
    case 'submodule':
      return submoduleWrites(call, before)
    default:
      return []
  }
}

function madeOperands(layer: Layer): string[] {
  const valued = layer.program === 'mkdir' ? 'm' : 'drtA'
  const args = layer.argv.slice(1)
  const operands: string[] = []
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!
    if (word === '--') return [...operands, ...args.slice(at + 1)]
    if (!word.startsWith('-') || word === '-') operands.push(word)
    else if (MAKER_VALUED.has(word) || (!word.startsWith('--') && [...word].findIndex(letter => valued.includes(letter)) === word.length - 1)) at++
  }
  return operands
}

function standsAsDirectory(operand: string, here: string): boolean {
  if (/[\\/]$/.test(operand)) return true
  const [resolved] = shellOperandPaths(operand, here)
  return resolved !== undefined && statSync(resolved, { throwIfNoEntry: false })?.isDirectory() === true
}

function sedFiles(argv: readonly string[]): string[] | null {
  const args = argv.slice(1)
  if (!args.some(word => /^-(?:[a-zA-Z]*i|-in-place)/.test(word))) return null
  let scripted = false
  const files: string[] = []
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!
    if (/^(?:-e|-f|--expression|--file)$/.test(word)) {
      scripted = true
      at++
    } else if (/^-[ef].|^--(?:expression|file)=/.test(word)) scripted = true
    else if (!word.startsWith('-')) files.push(word)
  }
  return scripted ? files : files.slice(1)
}

function shownTargets(layer: Layer, powershell: boolean, here: string): string[] {
  if (MAKERS.has(layer.program)) return madeOperands(layer).filter(operand => layer.program !== 'mkdir' || !shellOperandPaths(operand, here).every(made => statSync(made, { throwIfNoEntry: false })?.isDirectory() === true))
  const edited = /^g?sed$/.test(layer.program) ? sedFiles(layer.argv) : null
  if (edited !== null) return edited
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
      if (scripted) named.push(...leasePathsNamedIn(value, here))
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

function spelledExactly(read: CommandReading, argv: readonly string[]): boolean {
  if (read.exact.kind !== 'simple' || argv.some(word => !wordKnown(word) || word.startsWith('~'))) return false
  const same = read.exact.commands.filter(command => command.argv.length === argv.length && command.argv.every((word, at) => word === argv[at]))
  return same.length > 0 && same.every(command => command.globOperand !== true)
}

function feederPaths(feeders: readonly ReadCommand[], here: string): string[] {
  return feeders.flatMap(feeder => layersOf(feeder.argv)).flatMap(layer => layer.argv.slice(1)).filter(word => !word.startsWith('-') && wordKnown(word)).flatMap(word => shellOperandPaths(word, here)).filter(found => existsSync(found))
}

interface XargsRead {
  token: string | undefined
  whole: boolean
  lists: string[]
}

function xargsRead(own: readonly string[]): XargsRead {
  const read: XargsRead = { token: undefined, whole: false, lists: [] }
  for (let at = 1; at < own.length; at++) {
    const word = own[at]!
    if (word === '-I' || word === '-J') read.token = own[++at]
    else if (/^-[IJ]./.test(word)) read.token = word.slice(2)
    else if (word === '-i' || word === '--replace') read.token = '{}'
    else if (/^-i./.test(word)) read.token = word.slice(2)
    else if (word.startsWith('--replace=')) read.token = word.slice('--replace='.length)
    else if (word === '-a' || word === '--arg-file') read.lists.push(own[++at] ?? '')
    else if (word.startsWith('--arg-file=')) read.lists.push(word.slice('--arg-file='.length))
    else if (word === '-d' || word === '--delimiter') {
      read.whole = true
      at++
    } else if (word === '--null' || word.startsWith('--delimiter=') || /^-d./.test(word)) read.whole = true
    else if (XARGS_VALUED.has(word)) at++
    else if (/^-[^-nLPsERS]*0/.test(word)) read.whole = true
  }
  if (read.token !== undefined) read.whole = true
  return read
}

interface Finder {
  shape: FindRead
  roots: string[]
  exact: boolean
  found?: string[] | null
}

interface Stage {
  read: CommandReading
  simple: ReadCommand
  here: string
  feeders: ReadCommand[]
  lane: string | null
  shown: ShownWrites
  bound: boolean | undefined
  feed: Promise<string | null> | undefined
}

function binds(stage: Stage): boolean {
  return stage.bound ??= stage.lane !== null || leasesMayBind(stage.here)
}

function write(stage: Stage, operands: readonly string[]): void {
  for (const operand of operands) for (const target of shellOperandPaths(operand, stage.here)) stage.shown.written.add(target)
}

function unless(stage: Stage, paths: readonly string[], argv: readonly string[], reach: 'named' | 'written'): void {
  for (const target of paths) stage.shown.named.push({ path: target, stage: stage.simple, argv, reach })
}

async function readsOnly(stage: ReadCommand, argv: readonly string[]): Promise<boolean> {
  if (stage.dialect === 'powershell') return isReadOnlyCommand(stage.text, await pinnedCommandAnalysis.parsePowerShellCommand(stage.text))
  return (await describeBashNotReadOnly(quote([...argv]))) === null
}

function filesText(files: readonly string[], here: string): string | null {
  const texts: string[] = []
  for (const file of files) {
    const text = wordKnown(file) ? fileText(path.resolve(here, unquoted(file))) : null
    if (text === null) return null
    texts.push(text)
  }
  return texts.join('\n')
}

async function feedOf(stage: Stage): Promise<string | null> {
  const { simple, feeders, here } = stage
  if (feeders.length === 0) {
    const files = simple.redirects.filter(redirect => redirect.op === '<').map(redirect => redirect.target)
    const read = files.length === 0 && simple.input === undefined ? null : filesText(files, here)
    return read === null ? null : `${simple.input ?? ''}\n${read}`
  }
  const [feeder] = feeders
  const layers = feeder === undefined || feeders.length !== 1 ? [] : layersOf(feeder.argv)
  const [layer] = layers
  if (feeder === undefined || layer === undefined || layers.length !== 1 || !layer.argv.every(wordKnown)) return null
  const printed = printedBy(feeder)
  if (printed !== undefined) return printed
  if (layer.program === 'cat' && feeder.input !== undefined && layer.argv.length === 1) return feeder.input
  if (!FEEDERS.test(layer.program) || feeder.env.length > 0 || feeder.input !== undefined || feeder.redirects.some(redirect => redirect.target !== '/dev/null')) return null
  const git = layer.program === 'git'
  if (git && !GIT_FEEDS.has(layer.argv[gitSubcommandIndex(layer.argv.slice(1)) + 1] ?? '')) return null
  if ((!git && rememberedPlatform() === 'win32') || !spelledExactly(stage.read, feeder.argv) || !(await readsOnly(feeder, layer.argv))) return null
  return git ? ran(gitExe(), gitArgs(['-C', here, ...layer.argv.slice(1)], here), here, true) : ran(layer.argv[0]!, layer.argv.slice(1), here, true)
}

function fedBy(stage: Stage): Promise<string | null> {
  return stage.feed ??= feedOf(stage)
}

async function fedItems(stage: Stage, xargs: XargsRead | undefined): Promise<string[] | null> {
  const lists = xargs?.lists ?? []
  const text = lists.length === 0 ? await fedBy(stage) : filesText(lists, stage.here)
  if (text === null) return null
  const rows = text.split(/\0|\r?\n/).filter(row => row !== '')
  const items = xargs?.whole === true ? rows : rows.flatMap(row => (/\s/.test(row) ? [row, ...row.split(/\s+/).filter(piece => piece !== '')] : [row]))
  return items.length > LIST_CAP ? null : items
}

function matchesOf(stage: Stage, finder: Finder): string[] | null {
  if (finder.found === undefined) finder.found = finder.exact ? foundBy(finder.shape, stage.here) : null
  return finder.found
}

function findShown(stage: Stage, layer: Layer): Finder {
  const shape = findRead(layer.argv)
  const roots = shape.roots.length > 0 ? shape.roots.flatMap(root => shellOperandPaths(root, stage.here)) : [stage.here]
  const finder: Finder = { shape, roots, exact: spelledExactly(stage.read, stage.simple.argv) }
  write(stage, shape.files)
  if (shape.deletes && (binds(stage) || roots.some(leasesMayBind))) for (const target of matchesOf(stage, finder)?.filter(removable) ?? roots) stage.shown.written.add(target)
  return finder
}

async function patchShown(stage: Stage, layer: Layer): Promise<void> {
  const { here, shown } = stage
  const words = patchWords(layer.argv.map(unquoted))
  if (words.dry) return
  const base = words.folder === undefined ? here : path.resolve(here, homeExpanded(words.folder))
  if (words.rejects !== undefined && words.rejects !== '-') for (const target of shellOperandPaths(words.rejects, base)) shown.written.add(target)
  if (words.output === '-') return
  const named = words.output ?? words.plain[0]
  if (named !== undefined) {
    for (const target of shellOperandPaths(named, base)) shown.written.add(target)
    return
  }
  const exact = words.strip === '1' && words.folder === undefined && binds(stage)
  const files = exact ? patchNames(words.input === undefined ? await fedBy(stage) : fileText(path.resolve(here, words.input))) : null
  if (files === null) shown.written.add(`${base}${path.sep}`)
  else for (const file of files) shown.written.add(path.resolve(here, file))
}

function gitEnvOf(read: CommandReading, simple: ReadCommand, layer: Layer): GitEnv {
  const exported = GIT_PLACES.flatMap(name => (read.exported.get(name) ?? []).map(value => ({ name, value })))
  return [...layer.env, ...simple.env, ...exported]
}

async function layerShown(stage: Stage, layer: Layer): Promise<void> {
  const { read, simple, here, shown } = stage
  if (layer.program === 'git') {
    const call = gitCallOf(layer.argv, gitEnvOf(read, simple, layer), here)
    if (GIT_CHECKOUT_WRITERS.has(call.subcommand)) {
      for (const directory of call.named) shown.checkouts.add(`${directory}${path.sep}`)
      if (!leasesMayBind(call.workTree)) return
      call.carrying = stage.lane !== null && INCOMING.has(call.subcommand) && sameDirectory(topOf(call.workTree), stage.lane)
      if (GIT_PATCHERS.has(call.subcommand)) call.fed = await fedBy(stage)
      for (const target of gitWorkTreeWrites(call)) shown.written.add(target)
      for (const text of gitRuns(call)) shown.scripts.push({ text, here: call.workTree, typed: true })
      return
    }
    if (GIT_ASKED_EXACTLY.has(call.subcommand)) {
      for (const target of gitNamedWrites(call)) shown.written.add(target)
      unless(stage, gitTypedText(layer.argv, [...layer.env, ...simple.env]).flatMap(text => leasePathsNamedIn(text, here)), layer.argv, 'named')
      return
    }
  }
  if (layer.program === 'patch' || layer.program === 'gpatch') {
    await patchShown(stage, layer)
    return
  }
  if ((WRITERS.has(layer.program) || MAKERS.has(layer.program)) && !NAMED_ONLY.has(layer.program)) {
    write(stage, shownTargets(layer, simple.dialect === 'powershell', here))
    if (layer.program === 'ln') unless(stage, linkTargets(layer, here), layer.argv, 'named')
    unless(stage, scriptWrites(layer, here), layer.argv, 'named')
    return
  }
  const powershell = simple.dialect === 'powershell'
  if (layer.program === 'curl' || (powershell && OTHER_WRITERS.has(layer.program))) write(stage, writeOperands(layer.argv, powershell))
  const tool = launched(layer)
  const form = readFormOf(tool)
  if (form !== null) {
    write(stage, form.writes)
    for (const folder of form.inside) {
      const members = binds(stage) || leasesMayBind(path.resolve(here, unquoted(folder))) ? archiveMembers(tool, here) : null
      write(stage, members === null ? [folder] : members.map(member => path.posix.join(folder.replace(/\\/g, path.posix.sep), member)))
    }
    return
  }
  unless(stage, pathsNamedBy(tool, here), layer.argv, 'named')
  const script = inlineScriptOf(layer)
  if (script !== null) write(stage, inlineScriptWrites(script))
  const shell = SHELLS.test(layer.program)
  const ranFile = shell ? layer.argv[ranOperand(layer)] : /[\\/]/.test(layer.argv[0] ?? '') && /\.(?:sh|bash)$/.test(layer.argv[0]!) ? layer.argv[0] : undefined
  if (shell && simple.input !== undefined) shown.scripts.push({ text: simple.input, here, typed: true })
  else if (ranFile !== undefined) {
    const text = binds(stage) ? fileText(path.resolve(here, ranFile)) : null
    if (text !== null) shown.scripts.push({ text, here, typed: false })
  } else if (!shell && SCRIPTED.test(layer.program) && simple.input !== undefined) {
    write(stage, inlineScriptWrites(simple.input))
    unless(stage, leasePathsNamedIn(simple.input, here), layer.argv, 'named')
  }
}

async function stageShown(stage: Stage): Promise<void> {
  const layers = layersOf(wordsAsPrinted(stage.read, stage.simple))
  let finder: Finder | undefined
  let xargs: XargsRead | undefined
  for (const [at, found] of layers.entries()) {
    const inFind = found.wrappers.includes('find')
    const inXargs = found.wrappers.includes('xargs')
    const feeds = found.program === 'xargs' && !inXargs
    const own = feeds ? found.argv.slice(0, found.argv.length - (layers[at + 1]?.argv.length ?? 0)) : found.argv
    if (feeds) xargs = xargsRead(own)
    if (found.program === 'find' && !inFind && !inXargs) {
      finder = findShown(stage, found)
      continue
    }
    if (!inFind && !inXargs) {
      await layerShown(stage, feeds ? { ...found, argv: own } : found)
      continue
    }
    const token = inFind ? '{}' : xargs?.token
    const unfed = token === undefined ? { ...found, argv: [...found.argv, UNREAD_PART] } : { ...found, argv: found.argv.map(word => word.split(token).join(UNREAD_PART)) }
    const reached = [...(inFind ? finder?.roots ?? [] : []), ...(inXargs ? feederPaths(stage.feeders, stage.here) : [])]
    if (!binds(stage) && !reached.some(leasesMayBind)) {
      await layerShown(stage, unfed)
      continue
    }
    const items = inFind && inXargs ? null : inFind ? (finder === undefined ? null : matchesOf(stage, finder)) : await fedItems(stage, xargs)
    if (items === null) {
      unless(stage, reached, found.argv, 'written')
      await layerShown(stage, unfed)
      continue
    }
    if (SHELLS.test(found.program)) unless(stage, items.map(item => path.resolve(stage.here, item)), found.argv, 'written')
    const fed = token === undefined ? [{ ...found, argv: [...found.argv, ...items] }] : items.map(item => ({ ...found, argv: found.argv.map(word => word.split(token).join(item)) }))
    for (const layer of fed) await layerShown(stage, layer)
  }
}

async function writesShownBy(read: CommandReading, cwd: string): Promise<ShownWrites> {
  const shown: ShownWrites = { written: new Set(), checkouts: new Set(), named: [], scripts: [] }
  const lane = leaseLaneWorktree()
  for (const [at, simple] of read.commands.entries()) {
    for (const here of foldersAfter(read, at, cwd).folders) {
      const stage: Stage = { read, simple, here, feeders: printedTo(read, simple), lane, shown, bound: undefined, feed: undefined }
      write(stage, simple.redirects.filter(redirect => WRITE_REDIRECTS.has(redirect.op)).map(redirect => redirectAsPrinted(read, at, redirect.target)))
      await stageShown(stage)
    }
  }
  return shown
}

async function shellLeaseRefusal(command: string, powershell: boolean, cwd: string, depth = 0, mentions = true): Promise<LeaseRefusal | null> {
  try {
    return await refusalShownBy(command, powershell, cwd, depth, mentions)
  } catch (error) {
    logForDebugging(`lease floor: this command could not be read for the paths it writes, so no lease was tested for it: ${error instanceof Error ? error.stack ?? error.message : String(error)}`, { level: 'error' })
    return null
  }
}

async function refusalShownBy(command: string, powershell: boolean, cwd: string, depth: number, mentions: boolean): Promise<LeaseRefusal | null> {
  const read = await readForFloors(command, powershell, cwd)
  if (read === null) return null
  const shown = await writesShownBy(read, cwd)
  const leased = shown.written.size === 0 ? null : leaseRefusalFor(cwd, [...shown.written])
  if (leased !== null) return leased
  const escaped = shown.checkouts.size === 0 ? null : leaseFenceRefusalFor([...shown.checkouts])
  if (escaped !== null) return escaped
  const proven = new Map<readonly string[], boolean>()
  for (const { path: namedPath, stage, argv, reach } of shown.named) {
    if (reach === 'named' && !mentions) continue
    const refusal = reach === 'written' ? leaseRefusalFor(cwd, [namedPath]) : leaseRefusalForNamed(cwd, [namedPath])
    if (refusal === null) continue
    if (!proven.has(argv)) proven.set(argv, await readsOnly(stage, argv))
    if (proven.get(argv) !== true) return refusal
  }
  if (depth >= SCRIPT_DEPTH) return null
  for (const script of shown.scripts) {
    const inner = await shellLeaseRefusal(script.text, false, script.here, depth + 1, mentions && script.typed)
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
  freshLeasePaths()
  const refusal = await shellLeaseRefusal(command, powershell, cwd)
  if (refusal !== null) throw new LeaseRefusedError(refusal)
}

export async function assertShownShellLeases(): Promise<void> {
  for (const shown of [...(shellCommandsShown()?.values() ?? [])]) await assertShellLeases(shown.command, shown.powershell, shown.cwd)
}
