import { readdirSync, realpathSync, statSync, type Dirent } from 'node:fs'
import { join, posix as posixPath, resolve as resolvePath } from 'node:path'
import type { ToolPermissionContext } from '../kit/tool.js'
import type {
  PermissionResult,
  PermissionDecisionReason,
} from '../../permissions/rules/permissionResult.js'
import type { PermissionRule, PermissionUpdate } from '../../permissions/rules/permissions.js'
import {
  preparedSecurityParse,
  type Redirect,
  type SimpleCommand,
} from '../../permissions/rules/decision/commandAnalysis.js'
import {
  validatePath,
  expandTilde,
  isDangerousRemovalPath,
  formatDirectoryList,
  type FileOperationType,
} from '../../permissions/rules/pathValidation.js'
import { pathOperands } from '../../permissions/rules/ownGround.js'
import { allWorkingDirectories, envFileReadAsk, envFileTargetsInGlob, isProjectEnvFileName, matchingRulesForInput, pathInAllowedWorkingPath, ruleMatcherFor } from '../../permissions/rules/filesystem.js'
import { createEditRuleSuggestion, createReadRuleSuggestion } from '../../permissions/rules/permissionUpdate.js'
import { refusalWithReason, ruleSentence, withRuleReason } from '../../permissions/rules/ruleReason.js'
import { getShellCwd, resolveShellCwd } from '../../platform/shell/shellExec.js'
import { getPlatform } from '../../platform/environment/platform.js'
import { rememberedPlatform } from '../../platform/host-os/host.js'
import { msysDrivePathToNative, resolveLexicalOperandPath } from '../../platform/host-os/paths.js'
import { getDirectoryForPath } from '../../platform/files/path.js'
import { sedCommandIsAllowedByAllowlist } from '../../permissions/rules/shell-commands/sedValidation.js'
import { scanCeiling } from '../../platform/verification/scanCeiling.js'
import { gitSubcommandIndex } from '../../platform/git/spawnArgs.js'
import { errorMessage, getErrnoCode, isFsInaccessible } from '../../platform/errors/errors.js'
import { stripSafeWrappers } from '../../permissions/rules/safeWrappers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { gitAimedWrites, shellLeaseDenial, type AimedWrites } from './leaseTargets.js'


export type PathCommand =
  | 'cd' | 'ls' | 'find' | 'mkdir' | 'touch' | 'rm' | 'rmdir' | 'mv' | 'cp'
  | 'cat' | 'head' | 'tail' | 'sort' | 'uniq' | 'wc' | 'cut' | 'paste' | 'column'
  | 'tr' | 'file' | 'stat' | 'diff' | 'awk' | 'strings' | 'hexdump' | 'od'
  | 'base64' | 'nl' | 'grep' | 'rg' | 'sed' | 'git' | 'jq' | 'sha256sum'
  | 'sha1sum' | 'md5sum' | 'tee' | 'dd'
  | 'xargs' | 'tree' | 'fd' | 'fdfind' | 'du' | 'realpath' | 'readlink' | 'comm' | 'cmp'
  | 'tac' | 'rev' | 'fold' | 'fmt' | 'pr' | 'expand' | 'unexpand' | 'tsort' | 'info' | 'man'
  | 'date' | 'pyright' | 'test'

export const COMMAND_OPERATION_TYPE: Record<PathCommand, FileOperationType> = {
  cd: 'read', ls: 'read', find: 'read', cat: 'read', head: 'read', tail: 'read',
  sort: 'read', uniq: 'read', wc: 'read', cut: 'read', paste: 'read', column: 'read',
  tr: 'read', file: 'read', stat: 'read', diff: 'read', awk: 'read', strings: 'read',
  hexdump: 'read', od: 'read', base64: 'read', nl: 'read', grep: 'read', rg: 'read',
  git: 'read', jq: 'read', sha256sum: 'read', sha1sum: 'read', md5sum: 'read',
  xargs: 'read', tree: 'read', fd: 'read', fdfind: 'read', du: 'read', realpath: 'read', readlink: 'read',
  comm: 'read', cmp: 'read', tac: 'read', rev: 'read', fold: 'read', fmt: 'read', pr: 'read',
  expand: 'read', unexpand: 'read', tsort: 'read', info: 'read', man: 'read', date: 'read', pyright: 'read', test: 'read',
  mkdir: 'create', touch: 'create', tee: 'create', dd: 'create',
  rm: 'write', rmdir: 'write', mv: 'write', cp: 'write', sed: 'write',
}


const HOME = (): string => hostEnv().HOME || hostEnv().USERPROFILE || ''

const FIND_PATH_PREDICATES = new Set([
  '-newer', '-anewer', '-cnewer', '-mnewer', '-samefile', '-path', '-wholename',
  '-ilname', '-lname', '-ipath', '-iwholename',
])
const FIND_GLOBAL_OPTIONS = new Set(['-H', '-L', '-P'])

type OptionGrammar = { readonly letters: string; readonly longs: ReadonlySet<string>; readonly pairs?: ReadonlySet<string> }

const GREP_GRAMMAR: OptionGrammar = {
  letters: 'efmABCdD',
  longs: new Set(['--regexp', '--file', '--exclude', '--include', '--exclude-dir', '--include-dir', '--exclude-from', '--max-count', '--after-context', '--before-context', '--context', '--label', '--devices', '--directories', '--binary-files', '--group-separator']),
}
const RG_GRAMMAR: OptionGrammar = {
  letters: 'efgtTmrABCEMjd',
  longs: new Set([
    '--regexp', '--file', '--type', '--type-not', '--glob', '--iglob', '--max-count', '--max-depth', '--maxdepth', '--replace', '--after-context', '--before-context', '--context',
    '--encoding', '--max-columns', '--threads', '--color', '--colors', '--type-add', '--type-clear', '--pre', '--pre-glob', '--sort', '--sortr', '--max-filesize', '--dfa-size-limit',
    '--regex-size-limit', '--path-separator', '--field-context-separator', '--field-match-separator', '--context-separator', '--ignore-file', '--engine', '--hyperlink-format', '--generate',
  ]),
}
const JQ_GRAMMAR: OptionGrammar = {
  letters: 'fL',
  longs: new Set(['--from-file', '--library-path', '--indent']),
  pairs: new Set(['--arg', '--argjson', '--slurpfile', '--rawfile']),
}
const XARGS_GRAMMAR: OptionGrammar = { letters: 'adEIJLnPs', longs: new Set(['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--process-slot-var']) }
const TREE_GRAMMAR: OptionGrammar = { letters: 'LPIHTo', longs: new Set(['--filelimit', '--charset', '--sort', '--timefmt', '--infofile', '--gitfile', '--hintro', '--houtro']) }
const FD_GRAMMAR: OptionGrammar = {
  letters: 'tedcExXjSo',
  longs: new Set([
    '--type', '--extension', '--max-depth', '--maxdepth', '--min-depth', '--exact-depth', '--color', '--exclude', '--exec', '--exec-batch', '--threads', '--size', '--changed-within',
    '--changed-before', '--owner', '--max-results', '--path-separator', '--max-buffer-time', '--batch-size', '--search-path', '--base-directory', '--ignore-file', '--format', '--and',
  ]),
}
const DU_GRAMMAR: OptionGrammar = { letters: 'dBtX', longs: new Set(['--max-depth', '--block-size', '--threshold', '--time-style', '--exclude', '--exclude-from', '--files0-from']) }
const DIFF_GRAMMAR: OptionGrammar = {
  letters: 'CUWxXSIFDL',
  longs: new Set([
    '--context', '--unified', '--width', '--exclude', '--exclude-from', '--starting-file', '--ignore-matching-lines', '--show-function-line', '--ifdef', '--label', '--from-file', '--to-file',
    '--tabsize', '--horizon-lines', '--line-format', '--old-line-format', '--new-line-format', '--unchanged-line-format', '--old-group-format', '--new-group-format', '--changed-group-format', '--unchanged-group-format', '--palette', '--color',
  ]),
}
const INFO_GRAMMAR: OptionGrammar = { letters: 'fndok', longs: new Set(['--file', '--node', '--directory', '--output', '--apropos', '--init-file', '--index-search', '--restore', '--dribble', '--variable']) }
const MAN_GRAMMAR: OptionGrammar = { letters: 'lMCSsLPpeRET', longs: new Set(['--local-file', '--manpath', '--config-file', '--sections', '--locale', '--pager', '--preprocessor', '--extension', '--recode', '--encoding', '--troff-device', '--systems', '--html']) }
const DATE_GRAMMAR: OptionGrammar = { letters: 'rdsf', longs: new Set(['--reference', '--date', '--set', '--file', '--rfc-3339', '--resolution']) }
const PYRIGHT_GRAMMAR: OptionGrammar = { letters: 'pt', longs: new Set(['--project', '--typeshedpath', '--typeshed-path', '--venvpath', '--venv-path', '--pythonpath', '--pythonversion', '--pythonplatform', '--level', '--threads', '--verifytypes']) }

const GREP_FILES = new Set(['-f', '--file', '--exclude-from'])
const RG_FILES = new Set(['-f', '--file', '--ignore-file'])
const PATTERN_FLAGS = new Set(['-e', '--regexp', '-f', '--file'])
const FILE_NAME_FILTERS = new Set(['-g', '--glob', '--iglob', '--include'])
const XARGS_FILES = new Set(['-a', '--arg-file'])
const TREE_FILES = new Set(['--infofile', '--gitfile', '--hintro', '--houtro'])
const FD_FILES = new Set(['--search-path', '--base-directory', '--ignore-file'])
const DU_FILES = new Set(['-X', '--exclude-from', '--files0-from'])
const DIFF_FILES = new Set(['-X', '--exclude-from', '--from-file', '--to-file'])
const INFO_FILES = new Set(['-f', '--file', '-d', '--directory', '--init-file'])
const MAN_FILES = new Set(['-l', '--local-file', '-M', '--manpath', '-C', '--config-file'])
const DATE_FILES = new Set(['-r', '--reference', '-f', '--file'])
const PYRIGHT_FILES = new Set(['-p', '--project', '--typeshedpath', '--typeshed-path', '--venvpath', '--venv-path', '--pythonpath'])
const JQ_FILES = new Set(['-f', '--from-file', '-L', '--library-path', '--slurpfile', '--rawfile'])
const TEST_FILE_UNARIES = /^-[bcdefgGhkLNOprsSuwx]$/
const TEST_FILE_BINARIES = new Set(['-nt', '-ot', '-ef'])
const ENV_METADATA_COMMANDS: ReadonlySet<PathCommand> = new Set(['cd', 'ls', 'find', 'file', 'stat', 'wc', 'sha256sum', 'sha1sum', 'md5sum', 'tree', 'fd', 'fdfind', 'du', 'realpath', 'readlink', 'date', 'test'])

function walkOptions(args: readonly string[], grammar: OptionGrammar, onFlag: (name: string, values: string[], at: number) => void, onOperand: (value: string, at: number) => void): void {
  let optionsEnded = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (!optionsEnded && arg === '--') {
      optionsEnded = true
      continue
    }
    if (optionsEnded || !arg.startsWith('-') || arg === '-') {
      onOperand(arg, i)
      continue
    }
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=')
      const name = equals === -1 ? arg : arg.slice(0, equals)
      if (equals !== -1) {
        onFlag(name, [arg.slice(equals + 1)], -1)
      } else if (grammar.pairs?.has(name)) {
        const values = args.slice(i + 1, i + 3)
        i += values.length
        onFlag(name, values, -1)
      } else if (grammar.longs.has(name) && args[i + 1] !== undefined) {
        onFlag(name, [args[++i] as string], i)
      } else {
        onFlag(name, [], -1)
      }
      continue
    }
    for (let k = 1; k < arg.length; k++) {
      const letter = arg[k] as string
      if (!grammar.letters.includes(letter)) {
        onFlag(`-${letter}`, [], -1)
        continue
      }
      const attached = arg.slice(k + 1)
      if (attached.length > 0) onFlag(`-${letter}`, [attached], -1)
      else if (args[i + 1] !== undefined) onFlag(`-${letter}`, [args[++i] as string], i)
      else onFlag(`-${letter}`, [], -1)
      break
    }
  }
}

function flaggedFile(name: string, values: string[], files: ReadonlySet<string>, operands: string[]): void {
  if (!files.has(name)) return
  const value = values[values.length - 1]
  if (value !== undefined && value !== '-') operands.push(value)
}

function extractFlagged(grammar: OptionGrammar, files: ReadonlySet<string>, positionals: 'all' | 'slash' | 'none' = 'all', fallback: string[] = []): (args: string[]) => string[] {
  return args => {
    const operands: string[] = []
    let seen = 0
    walkOptions(args, grammar, (name, values) => flaggedFile(name, values, files, operands), value => {
      seen++
      if (positionals === 'all' || (positionals === 'slash' && value.includes('/'))) operands.push(value)
    })
    return seen === 0 && positionals === 'all' ? [...operands, ...fallback] : operands
  }
}

function extractFdOperands(args: string[]): string[] {
  const operands: string[] = []
  const paths: string[] = []
  let searchPaths = 0
  let patternSeen = false
  walkOptions(args, FD_GRAMMAR, (name, values) => {
    if (FD_FILES.has(name)) searchPaths++
    flaggedFile(name, values, FD_FILES, operands)
  }, value => {
    if (!patternSeen) patternSeen = true
    else paths.push(value)
  })
  return paths.length === 0 && searchPaths === 0 ? [...operands, '.'] : [...operands, ...paths]
}

function extractTestOperands(args: string[]): string[] {
  const operands: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (TEST_FILE_UNARIES.test(arg)) {
      const next = args[i + 1]
      if (next !== undefined) {
        operands.push(next)
        i++
      }
      continue
    }
    if (TEST_FILE_BINARIES.has(arg)) {
      const prev = args[i - 1]
      const next = args[i + 1]
      if (prev !== undefined) operands.push(prev)
      if (next !== undefined) {
        operands.push(next)
        i++
      }
    }
  }
  return operands
}

export const PATH_EXTRACTORS: Record<PathCommand, (args: string[]) => string[]> = {
  cd: args => {
    const operands = args.filter(a => a !== '--')
    if (operands.length === 0) return [HOME()]
    return [operands.join(' ')]
  },
  ls: args => {
    const operands = pathOperands(args)
    return operands.length === 0 ? ['.'] : operands
  },
  find: extractFindOperands,
  tr: args => {
    const operands = pathOperands(args)
    const deleteStyle = args.some(a => a === '-d' || a === '--delete' || (a.startsWith('-') && a.includes('d')))
    return operands.slice(deleteStyle ? 1 : 2)
  },
  grep: args => readGrepArguments(args).operands,
  rg: args => readRgArguments(args).operands,
  sed: args => readSedArguments(args).operands,
  jq: extractJqOperands,
  git: extractGitOperands,
  tee: args => pathOperands(args).filter(a => a !== '/dev/null'),
  dd: args => args.filter(a => a.startsWith('of=') && !/^of=\/dev\/(?:null|stdout|stderr|fd\/[12])$/.test(a)).map(a => a.slice(3)),
  awk: args => readAwkArguments(args).operands,
  xargs: extractFlagged(XARGS_GRAMMAR, XARGS_FILES, 'none'),
  tree: extractFlagged(TREE_GRAMMAR, TREE_FILES, 'all', ['.']),
  fd: extractFdOperands,
  fdfind: extractFdOperands,
  du: extractFlagged(DU_GRAMMAR, DU_FILES, 'all', ['.']),
  diff: extractFlagged(DIFF_GRAMMAR, DIFF_FILES),
  info: extractFlagged(INFO_GRAMMAR, INFO_FILES, 'slash'),
  man: extractFlagged(MAN_GRAMMAR, MAN_FILES, 'slash'),
  date: extractFlagged(DATE_GRAMMAR, DATE_FILES, 'none'),
  pyright: extractFlagged(PYRIGHT_GRAMMAR, PYRIGHT_FILES),
  test: extractTestOperands,
  mkdir: pathOperands, touch: pathOperands, rm: pathOperands, rmdir: pathOperands,
  mv: pathOperands, cp: pathOperands, cat: pathOperands, head: pathOperands,
  tail: pathOperands, sort: pathOperands, uniq: pathOperands, wc: pathOperands,
  cut: pathOperands, paste: pathOperands, column: pathOperands, file: pathOperands,
  stat: pathOperands, strings: pathOperands,
  hexdump: pathOperands, od: pathOperands, base64: pathOperands, nl: pathOperands,
  sha256sum: pathOperands, sha1sum: pathOperands, md5sum: pathOperands,
  realpath: pathOperands, readlink: pathOperands, comm: pathOperands, cmp: pathOperands,
  tac: pathOperands, rev: pathOperands, fold: pathOperands, fmt: pathOperands, pr: pathOperands,
  expand: pathOperands, unexpand: pathOperands, tsort: pathOperands,
}

const AWK_READ_OPTIONS = new Set(['-f', '--file', '-E', '--exec', '-i', '--include', '-l', '--load'])
const AWK_PROGRAM_OPTIONS = new Set(['-f', '--file', '-E', '--exec', '-e', '--source'])
const AWK_OPTIONS_END = new Set(['-E', '--exec'])
const AWK_SKIPPED_VALUE_OPTIONS = new Set(['-v', '--assign', '-F', '--field-separator', '-e', '--source'])

function readAwkArguments(args: string[]): { operands: string[]; scripts: number[] } {
  const operands: string[] = []
  const scripts: number[] = []
  let programGiven = false
  let i = 0
  for (; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--') {
      i++
      break
    }
    if (!arg.startsWith('-') || arg === '-') break
    const fused = arg.match(/^-([fEilvF])(.+)$/)
    const long = arg.match(/^--(file|exec|include|load|assign|field-separator|source)=(.*)$/s)
    const option = fused ? `-${fused[1]}` : long ? `--${long[1]}` : arg
    const value = fused ? (fused[2] as string) : long ? (long[2] as string) : undefined
    if (AWK_PROGRAM_OPTIONS.has(option)) programGiven = true
    if (AWK_READ_OPTIONS.has(option)) {
      const read = value ?? args[i + 1]
      if (value === undefined && args[i + 1] !== undefined) i++
      if (read !== undefined) operands.push(read)
    } else if (AWK_SKIPPED_VALUE_OPTIONS.has(option)) {
      if (value === undefined && args[i + 1] !== undefined) {
        i++
        if (option === '-e' || option === '--source') scripts.push(i)
      }
    }
    if (AWK_OPTIONS_END.has(option)) {
      i++
      break
    }
  }
  if (!programGiven && i < args.length) scripts.push(i++)
  for (; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '-') continue
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) continue
    operands.push(arg)
  }
  return { operands, scripts }
}

function extractFindOperands(args: string[]): string[] {
  const operands: string[] = []
  let i = 0
  while (i < args.length) {
    const arg = args[i] as string
    if (arg === '--') break
    if (arg.startsWith('-')) {
      if (!FIND_GLOBAL_OPTIONS.has(arg)) break
      i++
      continue
    }
    operands.push(arg)
    i++
  }
  for (; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') {
      for (i++; i < args.length; i++) operands.push(args[i] as string)
      break
    }
    if (FIND_PATH_PREDICATES.has(arg) || /^-newer[acmtB][acmtB]$/.test(arg)) {
      const next = args[i + 1]
      if (next !== undefined) {
        operands.push(next)
        i++
      }
    }
  }
  return operands.length === 0 ? ['.'] : operands
}

function envFileNameFilter(value: string | undefined, operands: string[]): void {
  if (value !== undefined) operands.push(...envFileTargetsInGlob(value))
}

function readPatternCommand(args: string[], grammar: OptionGrammar, files: ReadonlySet<string>, recursiveFlags: string[] | undefined): { operands: string[]; scripts: number[] } {
  const operands: string[] = []
  const paths: string[] = []
  const scripts: number[] = []
  let patternSeen = false
  let recursive = recursiveFlags === undefined
  walkOptions(args, grammar, (name, values, at) => {
    if (PATTERN_FLAGS.has(name) || name === '--files') patternSeen = true
    if ((name === '-e' || name === '--regexp') && at !== -1) scripts.push(at)
    if (recursiveFlags?.includes(name)) recursive = true
    if (FILE_NAME_FILTERS.has(name)) envFileNameFilter(values[0], operands)
    flaggedFile(name, values, files, operands)
  }, (value, at) => {
    if (!patternSeen) {
      patternSeen = true
      scripts.push(at)
    } else paths.push(value)
  })
  if (paths.length === 0 && recursive) paths.push('.')
  return { operands: [...operands, ...paths], scripts }
}

function readGrepArguments(args: string[]): { operands: string[]; scripts: number[] } {
  return readPatternCommand(args, GREP_GRAMMAR, GREP_FILES, ['-r', '-R', '--recursive', '--dereference-recursive'])
}

function readRgArguments(args: string[]): { operands: string[]; scripts: number[] } {
  return readPatternCommand(args, RG_GRAMMAR, RG_FILES, undefined)
}

export function scriptArgumentIndexes(name: string, args: string[]): number[] {
  switch (name) {
    case 'sed':
      return readSedArguments(args).scripts
    case 'grep':
      return readGrepArguments(args).scripts
    case 'rg':
      return readRgArguments(args).scripts
    case 'awk':
      return readAwkArguments(args).scripts
    default:
      return []
  }
}

function extractJqOperands(args: string[]): string[] {
  const operands: string[] = []
  let filterSeen = false
  let argsMode = false
  walkOptions(args, JQ_GRAMMAR, (name, values) => {
    if (name === '-f' || name === '--from-file') filterSeen = true
    if (name === '--args' || name === '--jsonargs') argsMode = true
    flaggedFile(name, values, JQ_FILES, operands)
  }, value => {
    if (!filterSeen) filterSeen = true
    else if (!argsMode) operands.push(value)
  })
  return operands
}

const SED_LONG_OPTIONS_BEFORE_THE_SCRIPT: ReadonlySet<string> = new Set([
  '--in-place',
  '--quiet',
  '--silent',
  '--regexp-extended',
  '--debug',
  '--follow-symlinks',
  '--separate',
  '--unbuffered',
  '--zero-terminated',
])

function readSedArguments(args: string[]): { operands: string[]; scripts: number[] } {
  const operands: string[] = []
  const scripts: number[] = []
  let scriptSeen = false
  let optionsEnded = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!optionsEnded && arg === '--') {
      optionsEnded = true
      continue
    }
    if (!optionsEnded && arg.startsWith('-') && arg !== '-') {
      if (arg === '-f' || arg === '--file') {
        scriptSeen = true
        const next = args[i + 1]
        if (next !== undefined) {
          operands.push(next)
          i++
        }
        continue
      }
      if (arg === '-e' || arg === '--expression') {
        scriptSeen = true
        if (args[i + 1] !== undefined) scripts.push(++i)
        continue
      }
      if (SED_LONG_OPTIONS_BEFORE_THE_SCRIPT.has(arg) || arg.startsWith('--in-place=')) continue
      if (/[ef]/.test(arg)) scriptSeen = true
      continue
    }
    if (!scriptSeen) {
      scriptSeen = true
      scripts.push(i)
      continue
    }
    if (arg !== '-') operands.push(arg)
  }
  return { operands, scripts }
}

const GIT_PATCH_FLAGS: ReadonlySet<string> = new Set(['-p', '-u', '--patch', '--patch-with-stat', '--patch-with-raw', '--cc', '-c', '-m'])
const GIT_DIFF_COMMANDS: ReadonlySet<string> = new Set(['diff', 'diff-tree', 'diff-index', 'diff-files'])
const GIT_LOG_COMMANDS: ReadonlySet<string> = new Set(['log', 'whatchanged'])
const GIT_GREP_VALUE_FLAGS: ReadonlySet<string> = new Set(['-A', '-B', '-C', '-m', '--max-count', '--max-depth', '--threads', '--open-files-in-pager', '-O', '--and', '--or', '--not'])
const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(['-L', '-S', '-G', '-n', '--since', '--until', '--after', '--before', '--author', '--committer', '--grep', '--format', '--pretty', '--date', '--diff-filter', '--skip', '--max-count', '-O', '--contents', '--ignore-rev', '--ignore-revs-file'])

function gitObjectPath(operand: string): string[] {
  const colon = operand.indexOf(':')
  if (colon === -1 || operand.startsWith(':/') || operand.startsWith(':(')) return []
  const path = operand.slice(colon + 1).replace(/^[0-3]:/, '')
  return path === '' ? [] : [path]
}

const GIT_EXCLUDING_PATHSPEC = /^:(?:[!^]|\((?:[^)]*,)?exclude(?:,[^)]*)?\))/

function gitPrintedPaths(args: string[]): { paths: string[]; whole: boolean; recursive: boolean; excludes?: boolean } | null {
  const at = gitSubcommandIndex(args)
  const subcommand = args[at]
  if (subcommand === undefined) return null
  const rest = args.slice(at + 1)
  const separator = rest.indexOf('--')
  const before = separator === -1 ? rest : rest.slice(0, separator)
  const after = separator === -1 ? [] : rest.slice(separator + 1)
  const namedAfter = after.filter(word => !GIT_EXCLUDING_PATHSPEC.test(word))
  const excludes = namedAfter.length !== after.length
  const operands = (valued: ReadonlySet<string>): string[] => before.filter((word, index) => !word.startsWith('-') && !valued.has(before[index - 1] ?? ''))
  const named = (words: string[]): string[] => words.flatMap(word => {
    const inObject = gitObjectPath(word)
    return inObject.length > 0 ? inObject : [word]
  })
  const narrowed = (words: string[]): boolean => after.length > 0 || words.some(word => {
    try {
      statSync(resolvePath(getShellCwd(), expandTilde(word)))
      return true
    } catch (error) {
      passedOver(error)
      return false
    }
  })
  if (subcommand === 'show' || subcommand === 'cat-file') return { paths: [...operands(GIT_VALUE_FLAGS).flatMap(gitObjectPath), ...namedAfter], whole: false, recursive: false }
  if (subcommand === 'blame' || subcommand === 'annotate') return { paths: [...named(operands(GIT_VALUE_FLAGS)), ...after], whole: false, recursive: false }
  if (GIT_DIFF_COMMANDS.has(subcommand)) {
    if (rest.includes('--no-index')) return { paths: pathOperands(rest.filter(word => word !== '--no-index')).slice(0, 2), whole: false, recursive: false }
    return { paths: [...named(operands(GIT_VALUE_FLAGS)), ...namedAfter], whole: false, recursive: true, excludes }
  }
  if (GIT_LOG_COMMANDS.has(subcommand)) {
    if (!before.some(word => GIT_PATCH_FLAGS.has(word))) return null
    const words = operands(GIT_VALUE_FLAGS)
    return { paths: [...named(words), ...after], whole: !narrowed(words), recursive: true }
  }
  if (subcommand === 'grep') {
    const patterned = before.some(word => word === '-e' || word === '-f' || word.startsWith('--regexp') || word.startsWith('--file'))
    const all = before.filter((word, index) => !word.startsWith('-') && !GIT_GREP_VALUE_FLAGS.has(before[index - 1] ?? '') && before[index - 1] !== '-e' && before[index - 1] !== '-f')
    const words = patterned ? all : all.slice(1)
    return { paths: [...named(words), ...after], whole: !narrowed(words), recursive: true }
  }
  return null
}

function extractGitOperands(args: string[]): string[] {
  const printed = gitPrintedPaths(args)
  if (printed === null) return []
  return printed.whole ? [...printed.paths, '.'] : printed.paths
}


const ARGV_WRAPPERS = new Set(['time', 'nohup', 'timeout', 'nice', 'stdbuf', 'env'])
const TIMEOUT_VALUE = /^[A-Za-z0-9_.+-]+$/
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/

function stripWrappersFromArgv(argv: string[]): string[] {
  let current = argv
  while (current.length > 0 && ARGV_WRAPPERS.has(current[0] as string)) {
    const stripped = stripOneWrapper(current)
    if (stripped === null) break
    current = stripped
  }
  return current
}

function stripOneWrapper(argv: string[]): string[] | null {
  const wrapper = argv[0] as string
  let rest = argv.slice(1)
  if (wrapper === 'time' || wrapper === 'nohup') {
    if (rest[0] === '--') rest = rest.slice(1)
    return rest
  }
  if (wrapper === 'timeout') return stripTimeout(rest)
  if (wrapper === 'nice') return stripNice(rest)
  if (wrapper === 'stdbuf') return stripStdbuf(rest)
  if (wrapper === 'env') return stripEnv(rest)
  return null
}

function stripTimeout(rest: string[]): string[] | null {
  let i = 0
  while (i < rest.length) {
    const token = rest[i] as string
    if (token === '--') {
      i++
      break
    }
    if (token === '--foreground' || token === '--preserve-status' || token === '--verbose' || token === '-v') {
      i++
      continue
    }
    const valuedLong = token.match(/^(--kill-after|--signal)=(.*)$/)
    if (valuedLong) {
      if (!TIMEOUT_VALUE.test(valuedLong[2] as string)) return null
      i++
      continue
    }
    if (token === '--kill-after' || token === '--signal') {
      const value = rest[i + 1]
      if (value === undefined || !TIMEOUT_VALUE.test(value)) return null
      i += 2
      continue
    }
    const fusedShort = token.match(/^-([ks])(.+)$/)
    if (fusedShort) {
      if (!TIMEOUT_VALUE.test(fusedShort[2] as string)) return null
      i++
      continue
    }
    if (token === '-k' || token === '-s') {
      const value = rest[i + 1]
      if (value === undefined || !TIMEOUT_VALUE.test(value)) return null
      i += 2
      continue
    }
    if (token.startsWith('-')) return null
    break
  }
  const duration = rest[i]
  if (duration === undefined || !DURATION.test(duration)) return null
  return rest.slice(i + 1)
}

function stripNice(rest: string[]): string[] | null {
  const consumeMarker = (args: string[]): string[] => (args[0] === '--' ? args.slice(1) : args)
  if (rest[0] === '-n' && rest[1] !== undefined && /^-?\d+$/.test(rest[1] as string)) {
    return consumeMarker(rest.slice(2))
  }
  if (rest[0] !== undefined && /^-\d+$/.test(rest[0] as string)) {
    return consumeMarker(rest.slice(1))
  }
  return consumeMarker(rest)
}

function stripStdbuf(rest: string[]): string[] | null {
  let i = 0
  let consumed = 0
  while (i < rest.length) {
    const token = rest[i] as string
    if (token === '-i' || token === '-o' || token === '-e') {
      if (rest[i + 1] === undefined) return null
      i += 2
      consumed++
      continue
    }
    if (/^-[ioe].+$/.test(token) || /^--(?:input|output|error)=/.test(token)) {
      i++
      consumed++
      continue
    }
    if (token.startsWith('-')) return null
    break
  }
  if (consumed === 0 || i >= rest.length) return null
  return rest.slice(i)
}

function stripEnv(rest: string[]): string[] | null {
  let i = 0
  while (i < rest.length) {
    const token = rest[i] as string
    if (!token.startsWith('-') && token.includes('=')) {
      i++
      continue
    }
    if (token === '-i' || token === '-0' || token === '-v') {
      i++
      continue
    }
    if (token === '-u') {
      if (rest[i + 1] === undefined) return null
      i += 2
      continue
    }
    if (token.startsWith('-')) return null
    break
  }
  if (i >= rest.length) return null
  return rest.slice(i)
}


const COMMAND_ACTION: Record<PathCommand, string> = {
  cd: 'enter the directory', ls: 'list', find: 'search', mkdir: 'create the directory',
  touch: 'create', rm: 'remove', rmdir: 'remove the directory', mv: 'move', cp: 'copy',
  cat: 'read', head: 'read the start of', tail: 'read the end of', sort: 'read',
  uniq: 'read', wc: 'count', cut: 'read fields of', paste: 'merge', column: 'format',
  tr: 'read', file: 'inspect', stat: 'inspect', diff: 'compare', awk: 'process',
  strings: 'read strings from', hexdump: 'dump', od: 'dump', base64: 'encode',
  nl: 'number lines of', grep: 'search', rg: 'search', sed: 'edit', git: 'run git on',
  jq: 'query', sha256sum: 'hash', sha1sum: 'hash', md5sum: 'hash', tee: 'write', dd: 'write',
  xargs: 'read', tree: 'list', fd: 'search', fdfind: 'search', du: 'inspect', realpath: 'inspect', readlink: 'inspect',
  comm: 'compare', cmp: 'compare', tac: 'read', rev: 'read', fold: 'read', fmt: 'read', pr: 'read',
  expand: 'read', unexpand: 'read', tsort: 'read', info: 'read', man: 'read', date: 'inspect', pyright: 'read', test: 'inspect',
}

export function createPathChecker(command: PathCommand, operationTypeOverride?: FileOperationType) {
  return (
    args: string[],
    cwd: string,
    context: ToolPermissionContext,
    compoundCommandHasCd = false,
  ): PermissionResult => {
    const result = runPathChecker(command, operationTypeOverride, args, cwd, context, compoundCommandHasCd)
    if (result.behavior === 'deny') return result
    if (command === 'rm' || command === 'rmdir') {
      const dangerous = checkDangerousRemoval(command, args, cwd)
      if (dangerous.behavior !== 'passthrough') return dangerous
    }
    if (result.behavior === 'passthrough') return result
    return attachSuggestions(result, operationTypeOverride ?? COMMAND_OPERATION_TYPE[command])
  }
}

const FOLLOWS_LINKS: Partial<Record<PathCommand, (args: string[]) => boolean>> = {
  grep: args => {
    const flags = flagNames(args, GREP_GRAMMAR)
    return flags.has('-R') || flags.has('--dereference-recursive')
  },
  rg: args => {
    const flags = flagNames(args, RG_GRAMMAR)
    return flags.has('-L') || flags.has('--follow')
  },
  find: args => args.includes('-L') || args.includes('-follow'),
  ls: args => {
    const flags = flagNames(args, LS_GRAMMAR)
    return (flags.has('-L') || flags.has('--dereference')) && (flags.has('-R') || flags.has('--recursive'))
  },
  du: args => {
    const flags = flagNames(args, DU_GRAMMAR)
    return flags.has('-L') || flags.has('--dereference')
  },
  tree: args => flagNames(args, TREE_GRAMMAR).has('-l'),
  fd: args => {
    const flags = flagNames(args, FD_GRAMMAR)
    return flags.has('-L') || flags.has('--follow')
  },
  fdfind: args => {
    const flags = flagNames(args, FD_GRAMMAR)
    return flags.has('-L') || flags.has('--follow')
  },
  diff: args => {
    const flags = flagNames(args, DIFF_GRAMMAR)
    return (flags.has('-r') || flags.has('--recursive')) && !flags.has('--no-dereference')
  },
}

function isAbsolutePosixMkdirP(command: PathCommand, args: string[]): boolean {
  if (command !== 'mkdir' || getPlatform() === 'windows') return false
  const flags = args.filter(arg => arg.startsWith('-'))
  const operands = pathOperands(args)
  return (
    flags.length > 0 &&
    flags.every(flag => flag === '-p' || flag === '--parents') &&
    operands.length > 0 &&
    operands.every(operand => posixPath.isAbsolute(operand))
  )
}

function runPathChecker(
  command: PathCommand,
  operationTypeOverride: FileOperationType | undefined,
  args: string[],
  cwd: string,
  context: ToolPermissionContext,
  compoundCommandHasCd: boolean,
): PermissionResult {
  if ((command === 'mv' || command === 'cp') && args.some(arg => arg.startsWith('-'))) {
    return {
      behavior: 'ask',
      message: `This ${command} command uses flags Mercury cannot validate automatically, so it needs manual approval.`,
      decisionReason: { type: 'other', reason: `${command} with flags requires manual approval` },
    }
  }

  const operationType = operationTypeOverride ?? COMMAND_OPERATION_TYPE[command]
  if (operationType !== 'read' && compoundCommandHasCd && !isAbsolutePosixMkdirP(command, args)) {
    return {
      behavior: 'ask',
      message:
        'Bash needs approval for a write combined with cd because relative paths can land in a different folder. Set cwd on a separate Bash call and use literal output paths.',
      decisionReason: { type: 'other', reason: 'A directory change combined with a write cannot be validated' },
    }
  }

  const operands = PATH_EXTRACTORS[command](args)
  if ((command === 'cp' || command === 'mv') && operands.length >= 2) {
    for (const source of operands.slice(0, -1)) {
      const sourceCheck = validatePath(source, cwd, context, 'read')
      if (!sourceCheck.allowed && sourceCheck.decisionReason?.type === 'rule') {
        return operandRefusal(command, sourceCheck, context, 'read')
      }
    }
  }

  const allowedPaths: string[] = []
  let heldAsk: PermissionResult | null = null
  const holdAsk = (candidate: PermissionResult): void => {
    if (heldAsk === null || (operatorSafetyAsk(candidate) && !operatorSafetyAsk(heldAsk))) {
      heldAsk = candidate
    }
  }
  const readsContent = (operationType === 'read' && !ENV_METADATA_COMMANDS.has(command)) || command === 'cp' || command === 'mv'

  for (const operand of operands) {
    const check = validatePath(operand, cwd, context, operationType)
    if (!check.allowed) {
      if (check.decisionReason?.type === 'rule') {
        return operandRefusal(command, check, context, operationType)
      }
      if (context.mode === 'flow' && operationType === 'read' && command !== 'cd' && check.decisionReason === undefined) {
        continue
      }
      holdAsk(operandRefusal(command, check, context, operationType))
      continue
    }
    allowedPaths.push(check.resolvedPath)
    if (readsContent) {
      const envAsk = envFileReadAsk(check.resolvedPath, context)
      if (envAsk) {
        holdAsk({ behavior: 'ask', message: envAsk.message, decisionReason: envAsk.decisionReason })
      }
    }
  }

  if (heldAsk !== null) return heldAsk

  if (operationType === 'read') {
    const checkLinks = FOLLOWS_LINKS[command]?.(args) === true && context.mode !== 'flow'
    const recursive = RECURSIVE_READERS[command]?.(args) === true
    const denied = recursive || checkLinks ? ruleMatcherFor(context, 'read', 'deny') : null
    if (checkLinks || denied !== null) {
      const refusal = treeRefusal(command, allowedPaths, cwd, context, operationType, checkLinks, denied)
      if (refusal !== null) return refusal
    }
    if (HIDDEN_FILE_READERS[command]?.(args) === true) {
      const envAsk = envFileBeneath(command, args, allowedPaths, context)
      if (envAsk !== null) return envAsk
    }
  }

  return { behavior: 'passthrough', message: `All ${command} operands are within the allowed directories.` }
}

function operatorSafetyAsk(result: PermissionResult): boolean {
  return result.behavior === 'ask' && result.decisionReason?.type === 'safetyCheck' && result.decisionReason.operatorOnly
}

function operandRefusal(command: PathCommand, check: ReturnType<typeof validatePath>, context: ToolPermissionContext, operationType: FileOperationType, spelled = check.resolvedPath): PermissionResult {
  if (check.decisionReason?.type === 'rule') {
    return ruleDeny(denySubject(command, spelled), spelled, operationType === 'read' ? 'read' : 'edit', context, check.decisionReason.rule)
  }
  return {
    behavior: 'ask',
    message: composedMessage(command, check.resolvedPath, context, check.decisionReason),
    blockedPath: check.resolvedPath,
    decisionReason: check.decisionReason,
  }
}

function flagNames(args: string[], grammar: OptionGrammar): Set<string> {
  const names = new Set<string>()
  walkOptions(args, grammar, name => { names.add(name) }, () => {})
  return names
}

const LS_GRAMMAR: OptionGrammar = { letters: 'ITw', longs: new Set(['--block-size', '--format', '--hide', '--ignore', '--indicator-style', '--quoting-style', '--sort', '--time', '--time-style', '--width', '--tabsize']) }

const RECURSIVE_READERS: Partial<Record<PathCommand, (args: string[]) => boolean>> = {
  grep: args => {
    const flags = flagNames(args, GREP_GRAMMAR)
    return ['-r', '-R', '--recursive', '--dereference-recursive'].some(flag => flags.has(flag))
  },
  rg: () => true,
  diff: args => {
    const flags = flagNames(args, DIFF_GRAMMAR)
    return flags.has('-r') || flags.has('--recursive')
  },
  git: args => {
    const printed = gitPrintedPaths(args)
    return printed?.recursive === true && printed.excludes !== true
  },
}

const HIDDEN_FILE_READERS: Partial<Record<PathCommand, (args: string[]) => boolean>> = {
  grep: args => RECURSIVE_READERS.grep?.(args) === true,
  rg: args => args.some(arg => arg === '--hidden' || arg === '-.' || /^-[a-zA-Z]*u[a-zA-Z]*u/.test(arg) || arg === '--no-ignore-dot'),
  git: args => gitPrintedPaths(args)?.recursive === true,
}
const ENV_WALK_SKIPPED: ReadonlySet<string> = new Set(['.git', 'node_modules'])

function namedBy(glob: string, name: string, unread: boolean): boolean {
  try {
    return new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(name)
  } catch (error) {
    passedOver(new Error(`the grep name filter ${glob} could not be read (${error instanceof Error ? error.message : String(error)}), so the ask before an env file stays`, { cause: error }))
    return unread
  }
}

function grepNameFilters(args: string[]): { includes: string[]; excludes: string[] } {
  const includes: string[] = []
  const excludes: string[] = []
  walkOptions(args, GREP_GRAMMAR, (name, values) => {
    const value = values[0]
    if (value === undefined) return
    if (name === '--include') includes.push(value)
    if (name === '--exclude') excludes.push(value)
  }, () => {})
  return { includes, excludes }
}

function unreadCode(failure: unknown): string {
  return getErrnoCode(failure) ?? errorMessage(failure)
}

function unreadFolderPassedOver(what: string, folder: string, failure: unknown): void {
  passedOver(new Error(`${what}: the folder ${folder} could not be read (${unreadCode(failure)}), so it is left out`, { cause: failure }))
}

function unreadTreeAsk(command: PathCommand, follows: boolean, root: string, folder: string, failure: unknown): PermissionResult {
  const message = `${command} ${follows ? 'follows links' : 'reads'} under ${root}, where the folder ${folder} could not be read (${unreadCode(failure)}); narrow the search, or approve`
  return { behavior: 'ask', message, decisionReason: { type: 'other', reason: message } }
}

function envFileBeneath(command: PathCommand, args: string[], roots: string[], context: ToolPermissionContext): PermissionResult | null {
  const { includes, excludes } = command === 'grep' ? grepNameFilters(args) : { includes: [], excludes: [] }
  const budget = scanCeiling()
  const queue: string[] = []
  for (const root of roots) {
    const reading = folderReading(root)
    if (typeof reading === 'object') unreadFolderPassedOver(`${command} env file search`, root, reading.unread)
    else if (reading) queue.push(root)
  }
  const seen = new Set<string>()
  let visited = 0
  while (queue.length > 0) {
    const dir = queue.pop() as string
    if (seen.has(dir)) continue
    seen.add(dir)
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (failure) {
      if (!isFsInaccessible(failure)) unreadFolderPassedOver(`${command} env file search`, dir, failure)
      continue
    }
    for (const entry of entries) {
      if (++visited > budget) return null
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!ENV_WALK_SKIPPED.has(entry.name)) queue.push(full)
        continue
      }
      if (!isProjectEnvFileName(entry.name)) continue
      if ((includes.length > 0 && !includes.some(glob => namedBy(glob, entry.name, true))) || excludes.some(glob => namedBy(glob, entry.name, false))) continue
      const ask = envFileReadAsk(full, context)
      if (ask) return { behavior: 'ask', message: ask.message, decisionReason: ask.decisionReason }
    }
  }
  return null
}

function folderReading(path: string): boolean | { unread: unknown } {
  try {
    return statSync(path).isDirectory()
  } catch (failure) {
    return isFsInaccessible(failure) ? false : { unread: failure }
  }
}

function treeRefusal(
  command: PathCommand,
  roots: string[],
  cwd: string,
  context: ToolPermissionContext,
  operationType: FileOperationType,
  follows: boolean,
  denied: ((path: string) => PermissionRule[]) | null,
): PermissionResult | null {
  const budget = scanCeiling()
  const seen = new Set<string>()
  const queue: { dir: string; root: string }[] = []
  const unread = (root: string, folder: string, failure: unknown): PermissionResult | null => {
    if (denied !== null) return unreadTreeAsk(command, follows, root, folder, failure)
    unreadFolderPassedOver(`${command} link walk under ${root}`, folder, failure)
    return null
  }
  for (const root of roots) {
    const reading = folderReading(root)
    if (typeof reading === 'object') {
      const ask = unread(root, root, reading.unread)
      if (ask !== null) return ask
    } else if (reading) queue.push({ dir: root, root })
  }
  let visited = 0
  while (queue.length > 0) {
    const { dir, root } = queue.pop() as { dir: string; root: string }
    let real: string
    try {
      real = realpathSync(dir)
    } catch (failure) {
      const ask = isFsInaccessible(failure) ? null : unread(root, dir, failure)
      if (ask !== null) return ask
      continue
    }
    if (seen.has(real)) continue
    seen.add(real)
    let entries: Dirent[]
    try {
      entries = readdirSync(real, { withFileTypes: true })
    } catch (failure) {
      const ask = isFsInaccessible(failure) ? null : unread(root, real, failure)
      if (ask !== null) return ask
      continue
    }
    for (const entry of entries) {
      if (++visited > budget) {
        const message = `${command} ${follows ? 'follows links' : 'reads'} under ${root}, a tree of more than ${budget.toLocaleString('en-US')} entries; narrow the search, or approve`
        return { behavior: 'ask', message, decisionReason: { type: 'other', reason: message } }
      }
      const full = join(real, entry.name)
      if (entry.isSymbolicLink()) {
        if (!follows) continue
        const rule = denied?.(full)[0]
        if (rule !== undefined) return ruleDeny(denySubject(command, full), full, 'read', context, rule)
        const check = validatePath(full, cwd, context, operationType)
        if (!check.allowed) return operandRefusal(command, check, context, operationType, full)
        const target = folderReading(check.resolvedPath)
        if (typeof target === 'object') {
          const ask = unread(root, check.resolvedPath, target.unread)
          if (ask !== null) return ask
        } else if (target) queue.push({ dir: check.resolvedPath, root })
        continue
      }
      const rule = denied?.(full)[0]
      if (rule !== undefined) return ruleDeny(denySubject(command, full), full, 'read', context, rule)
      if (entry.isDirectory()) queue.push({ dir: full, root })
    }
  }
  return null
}

function denySubject(command: PathCommand, path: string): string {
  return `The ${command} of ${path}`
}

function ruleDeny(subject: string, path: string, toolType: 'edit' | 'read', context: ToolPermissionContext, rule: PermissionRule): PermissionResult {
  const said = withRuleReason(context, rule, () => matchingRulesForInput(path, context, toolType, 'deny'))
  return { behavior: 'deny', message: refusalWithReason(ruleSentence(subject, 'deny', said), said.ruleValue.reason), decisionReason: { type: 'rule', rule: said } }
}

function composedMessage(
  command: PathCommand,
  resolvedPath: string,
  context: ToolPermissionContext,
  reason: PermissionDecisionReason | undefined,
): string {
  if (reason && (reason.type === 'other' || reason.type === 'safetyCheck')) {
    return reason.reason
  }
  const operation = COMMAND_OPERATION_TYPE[command]
  if (operation === 'write' || operation === 'create') {
    return `For security: ${composeWriteRefusal(context, resolvedPath, COMMAND_ACTION[command])}`
  }
  return `Mercury needs permission to ${COMMAND_ACTION[command]} ${resolvedPath}, outside the starting folder (${formatDirectoryList([...allWorkingDirectories(context)])}).`
}


function checkDangerousRemoval(command: PathCommand, args: string[], cwd: string): PermissionResult {
  const operands = PATH_EXTRACTORS[command](args)
  for (const raw of operands) {
    let operand = raw
    if (/^['"]/.test(operand)) operand = operand.slice(1)
    if (/['"]$/.test(operand)) operand = operand.slice(0, -1)
    operand = expandTilde(operand)
    operand = msysDrivePathToNative(operand, true, rememberedPlatform())
    const resolved = resolveLexicalOperandPath(cwd, operand)
    if (isDangerousRemovalPath(resolved)) {
      return {
        behavior: 'ask',
        message: `The ${command} of ${resolved} would remove a critical system directory. This needs explicit approval and cannot be auto-allowed by permission rules.`,
        decisionReason: { type: 'other', reason: `${command} of a critical path: ${resolved}` },
        suggestions: [],
      }
    }
  }
  return { behavior: 'passthrough', message: 'No dangerous removal.' }
}

function attachSuggestions(result: PermissionResult, operationType: FileOperationType): PermissionResult {
  if (result.behavior !== 'ask' || !result.blockedPath || result.suggestions !== undefined) return result
  const dir = getDirectoryForPath(result.blockedPath)
  const suggestion =
    operationType === 'read'
      ? createReadRuleSuggestion(dir)
      : createEditRuleSuggestion(dir, 'localSettings')
  const suggestions = [suggestion].filter((rule): rule is PermissionUpdate => rule !== undefined)
  return { ...result, suggestions }
}

export function checkShellCwd(input: { cwd?: string }, context: ToolPermissionContext): PermissionResult | null {
  if (input.cwd === undefined) return null
  const result = createPathChecker('cd')([`"${resolveShellCwd(input.cwd)}"`], getShellCwd(), context)
  return result.behavior === 'passthrough' ? null : result
}


export function checkPathConstraints(
  input: { command: string },
  cwd: string,
  context: ToolPermissionContext,
  compoundCommandHasCd = false,
  astRedirects?: Redirect[],
  astCommands?: SimpleCommand[],
): PermissionResult {
  let commands = astCommands
  if (commands === undefined) {
    const parsed = preparedSecurityParse(input.command)
    if (parsed.kind !== 'simple') {
      const message =
        parsed.kind === 'too-complex'
          ? (/approve|approval/i.test(parsed.reason) ? parsed.reason : `${parsed.reason}; spell out the paths, or approve`)
          : 'the shell parser has not produced paths to check; retry the command, or approve'
      return {
        behavior: 'ask',
        message,
        decisionReason: { type: 'safetyCheck', reason: message, operatorOnly: false },
      }
    }
    commands = parsed.commands
  }

  const redirects = astRedirects ?? commands.flatMap(command => command.redirects)

  const leased = shellLeaseDenial(writesAimedBy(commands, redirects, cwd), cwd)
  if (leased !== null) return leased

  const outputResult = validateRedirections(convertAstRedirects(redirects), cwd, context, compoundCommandHasCd)
  if (outputResult.behavior !== 'passthrough') return outputResult

  const inputResult = validateInputRedirections(convertAstInputRedirects(redirects), cwd, context, compoundCommandHasCd)
  if (inputResult.behavior !== 'passthrough') return inputResult

  for (const simple of commands) {
    const result = validateAstSimpleCommand(simple, cwd, context, compoundCommandHasCd)
    if (result.behavior !== 'passthrough') return result
  }

  return { behavior: 'passthrough', message: 'Path validation found no concern.' }
}

function writesAimedBy(commands: SimpleCommand[], redirects: Redirect[], cwd: string): AimedWrites {
  const aimed: AimedWrites = { operands: convertAstRedirects(redirects).filter(target => target !== '/dev/null'), paths: [], checkouts: [] }
  for (const simple of commands) {
    const argv = stripWrappersFromArgv(simple.argv)
    const base = argv[0]
    if (base === undefined) continue
    if (base === 'git') {
      const git = gitAimedWrites(argv, simple.envVars, cwd)
      aimed.paths.push(...git.paths)
      aimed.checkouts.push(...git.checkouts)
      continue
    }
    if (!(base in COMMAND_OPERATION_TYPE)) continue
    const command = base as PathCommand
    if ((sedReadOverride(command, simple.text) ?? COMMAND_OPERATION_TYPE[command]) === 'read') continue
    const operands = PATH_EXTRACTORS[command](argv.slice(1))
    aimed.operands.push(...(command === 'cp' ? operands.slice(-1) : operands))
  }
  return aimed
}

function convertAstRedirects(redirects: Redirect[]): string[] {
  const targets: string[] = []
  for (const redirect of redirects) {
    const op = redirect.op
    if (op === '>' || op === '>|' || op === '&>' || op === '>>' || op === '&>>') {
      targets.push(redirect.target)
    } else if (op === '>&') {
      if (!/^\d+$/.test(redirect.target)) targets.push(redirect.target)
    }
  }
  return targets
}

function convertAstInputRedirects(redirects: Redirect[]): string[] {
  const targets: string[] = []
  for (const redirect of redirects) {
    if (redirect.op === '<') targets.push(redirect.target)
  }
  return targets
}

function validateInputRedirections(
  targets: string[],
  cwd: string,
  context: ToolPermissionContext,
  compoundCommandHasCd: boolean,
): PermissionResult {
  if (targets.length === 0) return { behavior: 'passthrough', message: 'No input redirections.' }
  if (compoundCommandHasCd) {
    return {
      behavior: 'ask',
      message: 'This command changes directory and also reads through an input redirect, so the file it reads cannot be determined safely. It needs explicit approval.',
      decisionReason: { type: 'other', reason: 'A directory change makes an input redirect target unresolvable' },
    }
  }
  for (const target of targets) {
    if (target === '/dev/null') continue
    const check = validatePath(target, cwd, context, 'read')
    if (!check.allowed) {
      if (check.decisionReason?.type === 'rule') {
        return ruleDeny(`The input redirect from ${check.resolvedPath}`, check.resolvedPath, 'read', context, check.decisionReason.rule)
      }
      const message =
        check.decisionReason && (check.decisionReason.type === 'other' || check.decisionReason.type === 'safetyCheck')
          ? check.decisionReason.reason
          : `Mercury needs permission to read ${check.resolvedPath}, outside the starting folder (${formatDirectoryList([...allWorkingDirectories(context)])}).`
      return {
        behavior: 'ask',
        message,
        blockedPath: check.resolvedPath,
        decisionReason: check.decisionReason,
        suggestions: [createReadRuleSuggestion(getDirectoryForPath(check.resolvedPath))].filter((rule): rule is PermissionUpdate => rule !== undefined),
      }
    }
    const envAsk = envFileReadAsk(check.resolvedPath, context)
    if (envAsk) return { behavior: 'ask', message: envAsk.message, decisionReason: envAsk.decisionReason }
  }
  return { behavior: 'passthrough', message: 'All input redirect targets are readable.' }
}

function sourcedEnvFile(argv: string[], cwd: string, context: ToolPermissionContext): PermissionResult | null {
  const [base, file] = argv
  if ((base !== 'source' && base !== '.') || file === undefined || !isProjectEnvFileName(file)) return null
  const check = validatePath(file, cwd, context, 'read')
  if (check.allowed) return envFileReadAsk(check.resolvedPath, context)
  if (check.decisionReason?.type === 'rule') {
    return ruleDeny(`The ${base} of ${check.resolvedPath}`, check.resolvedPath, 'read', context, check.decisionReason.rule)
  }
  const reason = check.decisionReason
  const message = reason && (reason.type === 'other' || reason.type === 'safetyCheck')
    ? reason.reason
    : `Mercury needs permission to read ${check.resolvedPath}, outside the starting folder (${formatDirectoryList([...allWorkingDirectories(context)])}).`
  return { behavior: 'ask', message, decisionReason: reason }
}

function composeWriteRefusal(context: ToolPermissionContext, resolvedPath: string, action: string): string {
  if (pathInAllowedWorkingPath(resolvedPath, context)) {
    return (
      `Mercury needs approval to ${action} ${resolvedPath}: this permission mode does not ${action} files on its own ` +
      `and no allow rule covers it. Approve it on its permission card, add an allow rule, or start in a mode that allows writes.`
    )
  }
  return `Mercury needs approval to ${action} ${resolvedPath}, outside the starting folder (${formatDirectoryList([...allWorkingDirectories(context)])}). Approve it on its permission card or add an allow rule.`
}

function validateRedirections(
  targets: string[],
  cwd: string,
  context: ToolPermissionContext,
  compoundCommandHasCd: boolean,
): PermissionResult {
  if (targets.length === 0) return { behavior: 'passthrough', message: 'No redirections.' }
  if (compoundCommandHasCd) {
    return {
      behavior: 'ask',
      message: 'This command changes directory and redirects output, so the target directory cannot be determined safely. It needs explicit approval.',
      decisionReason: { type: 'other', reason: 'A directory change makes a redirection target unresolvable' },
    }
  }
  for (const target of targets) {
    if (target === '/dev/null') continue
    const check = validatePath(target, cwd, context, 'create')
    if (!check.allowed) {
      if (check.decisionReason?.type === 'rule') {
        return ruleDeny(`The redirection to ${check.resolvedPath}`, check.resolvedPath, 'edit', context, check.decisionReason.rule)
      }
      const message =
        check.decisionReason && (check.decisionReason.type === 'other' || check.decisionReason.type === 'safetyCheck')
          ? check.decisionReason.reason
          : composeWriteRefusal(context, check.resolvedPath, 'write')
      return {
        behavior: 'ask',
        message,
        blockedPath: check.resolvedPath,
        decisionReason: check.decisionReason,
        suggestions: [createEditRuleSuggestion(getDirectoryForPath(check.resolvedPath), 'localSettings')].filter((rule): rule is PermissionUpdate => rule !== undefined),
      }
    }
  }
  return { behavior: 'passthrough', message: 'All redirection targets are allowed.' }
}

function validateAstSimpleCommand(
  simple: SimpleCommand,
  cwd: string,
  context: ToolPermissionContext,
  compoundCommandHasCd: boolean,
): PermissionResult {
  const argv = stripWrappersFromArgv(simple.argv)
  if (argv.length === 0) return { behavior: 'passthrough', message: 'Empty command.' }
  const base = argv[0] as string
  const sourced = sourcedEnvFile(argv, cwd, context)
  if (sourced) return sourced
  if (!(base in COMMAND_OPERATION_TYPE)) return { behavior: 'passthrough', message: 'Not a path command.' }
  const command = base as PathCommand
  const override = sedReadOverride(command, simple.text)
  return createPathChecker(command, override)(argv.slice(1), cwd, context, compoundCommandHasCd)
}

function sedReadOverride(command: PathCommand, sourceText: string): FileOperationType | undefined {
  if (command !== 'sed') return undefined
  const stripped = stripSafeWrappers(sourceText)
  return sedCommandIsAllowedByAllowlist(stripped) ? 'read' : undefined
}
