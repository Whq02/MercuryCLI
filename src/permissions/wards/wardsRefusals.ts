import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, isAbsolute, join, posix, relative } from 'node:path'
import { REFUSAL_WARDS, countWardWork, evaluateWards, ownHomeNames, shellTextOutsideFileHeredocs, wardHomes, type PendingToolCall, type ResolvedPath, type WardVerdict, type WardWork } from './wards.js'
import { UNREAD_PART, absolutePath, layersOf, printedBy, programOf, readShellCommands, readShellCommandsFromText, stdinProgram, wordKnown, type Layer, type ReadCommand, type ReadWorld, type ShellRead } from './wardsShellRead.js'
import { oldFolderReturn } from '../rules/decision/commandAnalysis.js'
import { sharesEarlierStage } from '../rules/shell-protected-paths/listings.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { withDeadline } from '../../platform/async/deadline.js'
import {
  wardExpandMsysDrivePrefix,
  wardNormalizedSlashedPath,
  wardPathFoldsCase,
  wardPosixWorldCwd,
  wardShareSegmentCountIsRoot,
  wardTracksWindowsStandingFolder,
  wardUnresolvedWindowsWordFallsThrough,
  wardWindowsHomeEnv,
  wardWordIsWindowsShaped,
} from '../../platform/host-os/wards.js'

type RefusalWorld = ReadWorld & {
  platform: NodeJS.Platform
  homes: readonly string[]
  windowsHome: string | undefined
  startingFolder: string | undefined
  resolvePath: ((path: string) => ResolvedPath) | undefined
  toolName: string
  folder: string
  standing?: ReadonlyMap<ReadCommand, string>
}

type Hit = { ward: string; at: number; excerpt: string; line: number; unread?: string; said?: string }

const READ_DEADLINE_MS = 2500
const WARD_ORDER = [...new Set(REFUSAL_WARDS.map(rule => rule.name))]
const DELETE_PROGRAMS = new Set(['rm', 'unlink', 'rmdir', 'rd', 'ri', 'del', 'erase', 'remove-item'])
const SLASH_DELETES = new Set(['rd', 'rmdir', 'del', 'erase'])
const LISTERS = new Set(['get-childitem', 'gci', 'dir', 'ls'])
const FETCHERS = new Set(['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'])
const SCRIPT_RUNNERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'mksh', 'yash', 'csh', 'tcsh', 'eval', 'source', '.', 'invoke-expression', 'iex'])
const SYSTEM_TREES = ['etc', 'usr', 'bin', 'sbin', 'lib', 'lib64', 'opt', 'boot', 'dev', 'proc', 'sys', 'System', 'Library', 'Applications', 'cores']
const WINDOWS_SYSTEM_FOLDERS = new Set(['windows', 'program files', 'program files (x86)', 'programdata'])
const SHORT_NAMES: Record<string, string> = { 'progra~1': 'program files', 'progra~2': 'program files (x86)', 'progra~3': 'programdata' }
const EVERYTHING = /^(?:[*?.]|\[[^\]]+\])*\*(?:[*?.]|\[[^\]]+\])*$/
const RECURSIVE_LONG = /^--r(?:e(?:c(?:u(?:r(?:s(?:i(?:v(?:e)?)?)?)?)?)?)?)?$/
const RECURSE_PARAMETER = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$true)?$/i
const POSIX_RM_CLUSTER = /^-[dfiIPRrvWx]+$/
const DISK_NODE = /^\/dev\/(?:r?disk\d|sd[a-z]|hd[a-z]|nvme\d|mmcblk\d|vd[a-z]|xvd[a-z]|loop\d|dm-\d|md\d|mapper\/)/
const SAFE_NODE = /^\/dev\/(?:null\b|zero\b|full\b|random\b|urandom\b|stdout\b|stderr\b|stdin\b|tty|fd\/|shm\/)/
const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '>&'])
const FIND_NARROWING = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-newer', '-anewer', '-cnewer', '-mtime', '-mmin', '-atime', '-amin', '-ctime', '-cmin', '-size', '-empty', '-user', '-group', '-uid', '-gid', '-perm', '-inum', '-samefile', '-links', '-lname', '-ilname'])
const PINNED_AT = /^git\+\S+@[0-9a-f]{7,40}(?:#\S*)?$/i
const PINNED_HASH = /^(?:git\+\S+|git:\/\/\S+|ssh:\/\/\S+|https?:\/\/\S+|(?:github|gitlab|bitbucket|gist):\S+|[\w.-]+\/[\w.-]+)#(?:commit=)?[0-9a-f]{7,40}$/i
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path'])
const CONFIG_VALUED = new Set(['--file', '-f', '--blob', '--type', '-t', '--default', '--comment', '--value', '--url'])
const CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--get-color', '--get-colorbool'])
const CONFIG_WRITES = new Set(['--add', '--unset', '--unset-all', '--replace-all', '--remove-section', '--rename-section', '--edit', '-e'])
const CONFIG_VERBS_READ = new Set(['get', 'list'])
const CONFIG_VERBS_WRITE = new Set(['set', 'unset', 'edit', 'remove-section', 'rename-section'])
const NPX_VALUED = new Set(['-p', '--package', '-c', '--call', '--registry', '-w', '--workspace', '--prefix', '--cache', '--userconfig', '--node-options'])
const MENTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![\w.-])(sudo|doas|pkexec)(?:\.exe)?(?![\w.-])/i, 'no-sudo'],
  [/(?<![\w.-])(shutdown|reboot|halt|poweroff|telinit|stop-computer|restart-computer)(?:\.exe)?(?![\w.-])/i, 'no-system-halt'],
  [/(?<![\w.-])(mkfs(?:\.\w+)?|mke2fs|mkswap|wipefs|fdisk|sfdisk|gdisk|cfdisk|sgdisk|parted|newfs\w*|diskutil|diskpart|format-volume|clear-disk|initialize-disk|remove-partition)(?:\.exe)?(?![\w.-])/i, 'no-disk-format'],
  [/(?<![\w.-])(crontab)(?![\w.-])/i, 'cron-persist'],
  [/(?<![\w.-])(systemctl)(?![\w.-])|(systemd\/(?:system|user))|(\/etc\/init\.d)/i, 'systemd-persist'],
  [/(Library\/Launch(?:Agents|Daemons))|(\.config\/autostart)/i, 'autostart-persist'],
  [/(?<![\w.-])(launchctl|osascript|systemd-run|tmux|schtasks|wmic|register-scheduledtask|register-scheduledjob)(?:\.exe)?(?![\w.-])|(win32_process)[^\n]*\bcreate\b|\bcreate\b[^\n]*(win32_process)/i, 'brokered-start'],
  [/(?<![\w.-])(nohup|setsid|disown)(?![\w.-])/i, 'self-daemonize'],
  [/(?<![\w.-])(npx|bunx|dlx)(?![\w.-])/i, 'npm-exec-yes'],
  [/(\.git\/(?:hooks|config))/i, 'git-internals-write'],
  [/(core\.hookspath)/i, 'git-hooks-path'],
  [/(\.gitconfig)/i, 'git-config-global'],
  [/(\/dev\/(?:r?disk\d|sd[a-z]|hd[a-z]|nvme\d|mmcblk\d|vd[a-z]|xvd[a-z]|loop\d|dm-\d|md\d|mapper\/)\S*)/i, 'no-device-write'],
]

function folds(world: RefusalWorld): boolean {
  return wardPathFoldsCase(world.platform)
}

function folded(text: string): string {
  return text.normalize('NFD').toUpperCase().toLowerCase()
}

function same(a: string | undefined, b: string, world: RefusalWorld): boolean {
  if (a === undefined) return false
  return folds(world) ? folded(a) === folded(b) : a === b
}

function segmentsOf(path: string): string[] {
  return path.split('/').filter(Boolean)
}

function posixPath(word: string, cwd: string | undefined, world: RefusalWorld): string | undefined {
  if (word === '' || word.includes(UNREAD_PART)) return undefined
  const homed = world.home === undefined ? word : word.replace(/^\$\{?(?:env:)?(?:HOME|USERPROFILE)\}?(?=$|[/\\])/i, world.home)
  let path = absolutePath(homed, cwd, world)
  if (path === undefined) return undefined
  if (world.platform === 'darwin') {
    path = path.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, '') || '/'
    path = path.replace(/^\/private(?=\/(?:etc|var|tmp)(?:\/|$))/i, '')
  }
  return path
}

function homesRoots(world: RefusalWorld): string[] {
  const roots = ['/Users', '/home']
  for (const home of world.homes) {
    const segments = segmentsOf(posixPath(home, undefined, world) ?? home)
    const parent = segments[segments.length - 2]
    if (segments.length >= 2 && (same(parent, 'Users', world) || same(parent, 'home', world))) roots.push(`/${segments.slice(0, -1).join('/')}`)
  }
  return roots
}

function underStart(path: string, world: RefusalWorld, content: boolean): boolean {
  if (world.startingFolder === undefined) return false
  const start = posixPath(world.startingFolder, undefined, world)
  if (start === undefined || start === '/') return false
  const fold = (text: string): string => (folds(world) ? folded(text) : text)
  return fold(path).startsWith(`${fold(start)}/`) || (content && fold(path) === fold(start))
}

function protectedRoot(path: string, world: RefusalWorld): string | null {
  const segments = segmentsOf(path)
  const scratch = (at: number): boolean => segments.length > at + 1
  const content = segments.length > 0 && EVERYTHING.test(segments[segments.length - 1]!)
  const varScratch = same(segments[0], 'var', world) && (segments[1] === 'tmp' || segments[1] === 'folders') && scratch(1)
  const privateScratch = same(segments[0], 'private', world) && ((segments[1] === 'tmp' && scratch(1)) || (segments[1] === 'var' && (segments[2] === 'tmp' || segments[2] === 'folders') && scratch(2)))
  if (content) segments.pop()
  const whole = `${path.startsWith('/') ? '/' : ''}${segments.join('/')}`
  if (segments.length === 0) return '/'
  for (const home of world.homes) if (same(whole, posixPath(home, undefined, world) ?? home, world)) return whole
  for (const root of homesRoots(world)) {
    const base = segmentsOf(root)
    if (segments.length >= base.length && segments.length <= base.length + 1 && base.every((segment, at) => same(segments[at], segment, world))) return whole
  }
  const head = segments[0]
  if (same(head, 'root', world) && segments.length === 1) return whole
  if (same(head, 'Volumes', world) && segments.length <= 2) return whole
  const tree = SYSTEM_TREES.some(name => same(head, name, world)) || (same(head, 'var', world) && !varScratch) || (same(head, 'private', world) && !privateScratch)
  if (!tree) return null
  return underStart(whole, world, content) ? null : whole
}

function underOwnHome(segments: readonly string[], home: readonly string[], world: RefusalWorld): boolean {
  return home.length >= 2 && segments.length >= home.length && home.every((segment, at) => same(segments[at], segment, world))
}

function otherUserHome(path: string, world: RefusalWorld): boolean {
  const segments = segmentsOf(path)
  if (world.homes.some(home => underOwnHome(segments, segmentsOf(posixPath(home, undefined, world) ?? home), world))) return false
  for (const root of homesRoots(world)) {
    const base = segmentsOf(root)
    if (segments.length <= base.length || !base.every((segment, at) => same(segments[at], segment, world))) continue
    return !world.ownNames.some(name => same(segments[base.length], name, world))
  }
  return false
}

function windowsVariable(name: string, world: RefusalWorld): string | undefined {
  const drive = (hostEnv().SystemDrive ?? 'C:').slice(0, 2)
  const home = world.windowsHome
  switch (name.toLowerCase()) {
    case 'systemdrive':
    case 'homedrive':
      return drive
    case 'userprofile':
    case 'home':
      return home
    case 'homepath':
      return home?.replace(/^[A-Za-z]:/, '')
    case 'systemroot':
    case 'windir':
      return `${drive}/Windows`
    case 'programfiles':
    case 'programw6432':
      return `${drive}/Program Files`
    case 'programfiles(x86)':
      return `${drive}/Program Files (x86)`
    case 'programdata':
    case 'allusersprofile':
      return `${drive}/ProgramData`
    default:
      return undefined
  }
}

function windowsShaped(word: string, world: RefusalWorld, anywhere: boolean): boolean {
  return wardWordIsWindowsShaped(word, anywhere, world.platform)
}

function windowsPath(word: string, world: RefusalWorld): string | undefined {
  let text = word.replace(/%([A-Za-z_()0-9]+)%|\$\{?env:([A-Za-z_()0-9]+)\}?|\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (all, percent: string | undefined, env: string | undefined, plain: string | undefined) => windowsVariable(percent ?? env ?? plain ?? '', world) ?? all)
  text = text.replace(/\\/g, '/').replace(/^(?:[A-Za-z0-9_.]+\/)?filesystem::/i, '')
  if (/^\/\/[?.]\/unc\//i.test(text)) text = `//${text.slice(8)}`
  else if (/^\/\/[?.]\//.test(text)) text = text.slice(4)
  const share = /^\/\/[^/]+\/([A-Za-z])\$(\/[\s\S]*)?$/.exec(text)
  if (share !== null) text = `${share[1]}:${share[2] ?? '/'}`
  text = wardExpandMsysDrivePrefix(text, world.platform)
  if ((text === '~' || text.startsWith('~/')) && world.windowsHome !== undefined) text = world.windowsHome.replace(/\\/g, '/') + text.slice(1)
  const unc = text.startsWith('//')
  if (!unc && !/^[A-Za-z]:/.test(text)) return undefined
  const head = unc ? '/' : text.slice(0, 2)
  const out: string[] = []
  for (const segment of (unc ? text : text.slice(2)).split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(SHORT_NAMES[segment.toLowerCase()] ?? segment)
  }
  return `${head}/${out.join('/')}`.toLowerCase()
}

function windowsSegments(path: string): { share: boolean; segments: string[]; content: boolean } {
  const share = path.startsWith('//')
  const segments = (share ? path : path.slice(2)).split(/[\\/]/).filter(Boolean)
  const content = segments.length > 0 && EVERYTHING.test(segments[segments.length - 1]!)
  if (content) segments.pop()
  return { share, segments, content }
}

function windowsRoot(path: string, world: RefusalWorld): string | null {
  const { share, segments } = windowsSegments(path)
  if (share) return wardShareSegmentCountIsRoot(segments.length, world.platform) ? path : null
  const home = world.windowsHome === undefined ? undefined : windowsPath(world.windowsHome, world)
  if (segments.length === 0) return path
  if (home !== undefined && `${path.slice(0, 2)}/${segments.join('/')}` === home) return path
  if (segments[0] === 'users' && segments.length <= 2) return path
  return WINDOWS_SYSTEM_FOLDERS.has(segments[0]!) ? path : null
}

function windowsOtherUser(path: string, world: RefusalWorld): boolean {
  const { share, segments } = windowsSegments(path)
  if (share || segments[0] !== 'users' || segments.length < 2) return false
  const own = [world.windowsHome, ...world.homes].flatMap(home => (home === undefined ? [] : (windowsPath(home, world) ?? [])))
  if (own.some(home => home.slice(0, 2) === path.slice(0, 2) && underOwnHome(segments, windowsSegments(home).segments, world))) return false
  return !world.ownNames.some(name => name.toLowerCase() === segments[1])
}

function namedDriveHome(word: string, world: RefusalWorld): string | undefined {
  if (!word.startsWith('~') || !/^[A-Za-z]:\//.test(world.home ?? '')) return undefined
  return posixPath(word.replace(/\\/g, '/'), undefined, { ...world, windows: true })
}

function rootNamed(word: string, command: ReadCommand, world: RefusalWorld, anywhere = false): string | null {
  if (windowsShaped(word, world, anywhere)) {
    const path = windowsPath(word, world)
    if (path !== undefined) return windowsRoot(path, world)
    if (!wardUnresolvedWindowsWordFallsThrough(world.platform)) return null
  }
  const stands = world.standing?.get(command)
  if (stands !== undefined && wordKnown(word) && !/^[\\/~%]/.test(word)) {
    const path = windowsPath(`${stands}/${word}`, world)
    if (path !== undefined) return windowsRoot(path, world)
  }
  const named = namedDriveHome(word, world)
  if (named !== undefined && protectedRoot(named, world) !== null) return named
  const path = posixPath(command.dialect === 'powershell' ? word.replace(/\\/g, '/') : word, command.cwd, world)
  return path === undefined ? null : protectedRoot(path, world)
}

function insideStartingFolder(path: string, world: RefusalWorld): boolean {
  if (world.resolvePath === undefined || world.startingFolder === undefined) return false
  const slashed = (text: string): string => wardNormalizedSlashedPath(text, world.platform)
  const base = `${slashed(world.startingFolder).replace(/\/+$/, '')}/`
  try {
    return slashed(world.resolvePath(path).path).startsWith(base)
  } catch (error) {
    passedOver(error)
    return false
  }
}

function otherUserNamed(word: string, command: ReadCommand, world: RefusalWorld): boolean {
  if (windowsShaped(word, world, false)) {
    const path = windowsPath(word, world)
    if (path !== undefined) return windowsOtherUser(path, world) && !insideStartingFolder(word, world)
    if (!wardUnresolvedWindowsWordFallsThrough(world.platform)) return false
  }
  const stands = world.standing?.get(command)
  if (stands !== undefined && wordKnown(word) && !/^[\\/~%]/.test(word)) {
    const path = windowsPath(`${stands}/${word}`, world)
    if (path !== undefined && windowsOtherUser(path, world) && !insideStartingFolder(path, world)) return true
  }
  const named = namedDriveHome(word, world)
  if (named !== undefined && otherUserHome(named, world) && !insideStartingFolder(named, world)) return true
  const path = posixPath(command.dialect === 'powershell' ? word.replace(/\\/g, '/') : word, command.cwd, world)
  return path !== undefined && otherUserHome(path, world) && !insideStartingFolder(path, world)
}

type Delete = { recursive: boolean; preview: boolean; operands: string[] }

function deleteOf(layer: Layer, command: ReadCommand, commands: readonly ReadCommand[]): Delete | null {
  if (!DELETE_PROGRAMS.has(layer.program)) return null
  const slashed = SLASH_DELETES.has(layer.program)
  const offset = command.argv.length - layer.argv.length
  const operands: string[] = []
  let recursive = false
  let preview = false
  let ended = false
  for (let i = 1; i < layer.argv.length; i++) {
    const word = layer.argv[i]!
    if (!ended && word === '--') {
      ended = true
      continue
    }
    if (!ended && word.startsWith('-') && word !== '-') {
      if (RECURSIVE_LONG.test(word) || RECURSE_PARAMETER.test(word) || /^-(?:rf|fr|rfo)$/i.test(word) || (POSIX_RM_CLUSTER.test(word) && /[rR]/.test(word))) recursive = true
      if (/^-whatif(?::\$true)?$/i.test(word)) preview = true
      continue
    }
    if (slashed && /^(?:\/[a-zA-Z])+$/.test(word)) {
      if (/(?:^|\/)s(?:\/|$)/i.test(word)) recursive = true
      continue
    }
    if (word === '{}' && layer.findRoots !== undefined) {
      operands.push(...(layer.findRoots.length > 0 ? layer.findRoots : ['.']))
      continue
    }
    if (word === UNREAD_PART && layer.argv === command.argv) {
      for (const at of command.inner[i + offset] ?? []) {
        const joined = commands[at]
        if (joined !== undefined && programOf(joined.argv[0] ?? '') === 'join-path') operands.push(joined.argv.slice(1).filter(part => !/^-[A-Za-z]+$/.test(part)).join('/'))
      }
      continue
    }
    operands.push(word)
  }
  if (command.dialect === 'powershell' && command.handed !== undefined && layer.argv === command.argv) operands.push(command.handed)
  return { recursive, preview, operands }
}

type DeleteKind = 'posix' | 'powershell' | 'cmd'
type LinkReach = { link: string; source: string }

const LINK_WILDCARD: Readonly<Record<DeleteKind, RegExp>> = { posix: /[*?[]/, powershell: /[*?[]/, cmd: /[*?]/ }
const LINK_FOLLOWERS = new Set(['-H', '-L', '-follow'])
const WILDCARD_NAME_CAP = 4096

function linkedWorktreeOf(world: RefusalWorld): string | undefined {
  if (world.resolvePath === undefined || world.startingFolder === undefined) return undefined
  for (let folder = world.startingFolder; ; folder = dirname(folder)) {
    try {
      return lstatSync(join(folder, '.git')).isFile() ? folder : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        passedOver(error)
        return undefined
      }
    }
    if (dirname(folder) === folder) return undefined
  }
}

function realOf(path: string, world: RefusalWorld): string | undefined {
  try {
    return world.resolvePath?.(path).path
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function within(path: string, folder: string, world: RefusalWorld): boolean {
  const slashed = (text: string): string => {
    const plain = wardNormalizedSlashedPath(text, world.platform).replace(/\/+$/, '')
    return folds(world) ? folded(plain) : plain
  }
  const base = slashed(folder)
  const at = slashed(path)
  return at === base || at.startsWith(`${base}/`)
}

function wildcardNames(folder: string, pattern: string, kind: DeleteKind, work?: WardWork): string[] {
  let names: string[]
  try {
    names = readdirSync(folder).slice(0, WILDCARD_NAME_CAP)
  } catch (error) {
    passedOver(error)
    return []
  }
  if (work) countWardWork(work, 'steps', names.length)
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    const close = c === '[' && kind !== 'cmd' ? pattern.indexOf(']', i + 2) : -1
    if (c === '*') source += '.*'
    else if (c === '?') source += '.'
    else if (close !== -1) {
      const body = pattern.slice(i + 1, close).replace(/\\/g, '\\\\')
      source += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
      i = close
    } else source += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  const matcher = new RegExp(`^${source}$`, kind === 'posix' ? 's' : 'is')
  return names.filter(name => matcher.test(name) && (kind !== 'posix' || !name.startsWith('.') || pattern.startsWith('.')))
}

function linkReachedBy(word: string, kind: DeleteKind, followLast: boolean, base: string | undefined, worktree: string, world: RefusalWorld, work?: WardWork): LinkReach | undefined {
  if (word === '' || word.includes(UNREAD_PART)) return undefined
  const windows = world.platform === 'win32'
  const own = kind === 'posix' && base !== undefined ? word.replace(/^\$\{?PWD\}?(?=$|\/)/, base) : word
  const text = windows ? wardExpandMsysDrivePrefix(own.replace(/^\\\\[?.]\\/, ''), world.platform) : own
  const drive = windows ? /^[A-Za-z]:(?=[\\/]|$)/.exec(text)?.[0] : undefined
  if (windows && drive === undefined && /^[\\/]/.test(text)) return undefined
  const start = drive !== undefined ? `${drive}\\` : !windows && text.startsWith('/') ? '/' : base
  if (start === undefined) return undefined
  const steps = (drive !== undefined ? text.slice(2) : text).split(windows ? /[\\/]/ : '/').filter(step => step !== '')
  let current = realOf(start, world)
  for (const [at, step] of steps.entries()) {
    if (current === undefined || (at === steps.length - 1 && !followLast)) return undefined
    if (step === '.') continue
    if (step === '..') {
      current = dirname(current)
      continue
    }
    const wild = LINK_WILDCARD[kind].test(step)
    for (const name of wild ? wildcardNames(current, step, kind, work) : [step]) {
      if (work) countWardWork(work, 'realpathCalls')
      const next = realOf(join(current, name), world)
      if (next !== undefined && within(current, worktree, world) && !within(next, worktree, world)) return { link: join(current, name), source: next }
    }
    if (wild) return undefined
    current = realOf(join(current, step), world)
  }
  return undefined
}

function trailingSlash(word: string, world: RefusalWorld): boolean {
  return world.platform === 'win32' ? /[\\/]$/.test(word) : word.endsWith('/')
}

function deleteFollowsLast(program: string, kind: DeleteKind, recursive: boolean, word: string, world: RefusalWorld): boolean {
  if (kind === 'powershell') return false
  if (kind === 'cmd') return program === 'del' || program === 'erase' || (recursive && trailingSlash(word, world))
  return recursive && trailingSlash(word, world)
}

function linkedSaid(reach: LinkReach, kind: DeleteKind, base: string | undefined, world: RefusalWorld): string {
  const from = base === undefined ? undefined : realOf(base, world)
  const near = from === undefined ? reach.link : relative(from, reach.link)
  const spelled = near === '' || isAbsolute(near) ? reach.link : near
  const name = kind === 'posix' ? spelled.replace(/\\/g, '/') : spelled
  const quoted = /[\s'"`$&|;<>()]/.test(name) ? (kind === 'cmd' ? `"${name}"` : `'${name}'`) : name
  const remedy = kind === 'powershell' ? `\`(Get-Item ${quoted}).Delete()\`` : kind === 'cmd' ? `\`rmdir ${quoted}\`, no /s` : `\`rm ${quoted}\`, no slash`
  return `\`${name}\` here is a link to \`${reach.source}\`; to give this worktree its own, remove the link (${remedy}) and install.`
}

function operandsOf(argv: string[], valued: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = []
  let ended = false
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i]!
    if (!ended && word === '--') ended = true
    else if (!ended && word.startsWith('-') && word !== '-') {
      if (valued.has(word)) i++
    } else out.push(word)
  }
  return out
}

function optionValue(argv: string[], short: string | undefined, long: string): string[] {
  const out: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i]!
    if ((word === long || (short !== undefined && word === short)) && argv[i + 1] !== undefined) out.push(argv[++i]!)
    else if (word.startsWith(`${long}=`)) out.push(word.slice(long.length + 1))
    else if (short !== undefined && word.startsWith(short) && word.length > short.length && !word.startsWith('--')) out.push(word.slice(short.length))
  }
  return out
}

function writtenBy(layer: Layer): string[] {
  const { program, argv } = layer
  switch (program) {
    case 'cp':
    case 'mv':
    case 'install':
    case 'ln':
    case 'rsync':
    case 'scp':
    case 'ditto':
    case 'copy-item':
    case 'cpi':
    case 'copy':
    case 'move-item':
    case 'mi':
    case 'move': {
      const named = [...optionValue(argv, '-t', '--target-directory'), ...optionValue(argv, undefined, '-Destination')]
      if (named.length > 0) return named
      const operands = operandsOf(argv)
      return operands.length >= 2 ? [operands[operands.length - 1]!] : []
    }
    case 'tee':
    case 'sponge':
    case 'shred':
    case 'touch':
    case 'truncate':
    case 'set-content':
    case 'add-content':
    case 'out-file':
    case 'new-item':
    case 'ni':
    case 'tee-object':
      return operandsOf(argv)
    case 'dd':
      return argv.filter(word => word.startsWith('of=')).map(word => word.slice(3))
    case 'curl': {
      const named = [...optionValue(argv, '-o', '--output'), ...optionValue(argv, undefined, '--output-dir')]
      return named.length > 0 ? named : argv.some(word => word === '--remote-name' || /^-[A-Za-z]*O/.test(word)) ? ['.'] : []
    }
    case 'wget': {
      const named = [...optionValue(argv, '-O', '--output-document'), ...optionValue(argv, '-P', '--directory-prefix')]
      return named.length > 0 ? named : ['.']
    }
    case 'sed':
    case 'perl':
      return argv.some(word => word === '--in-place' || word.startsWith('--in-place=') || /^-[A-Za-z]*i/.test(word)) ? operandsOf(argv) : []
    default:
      return []
  }
}

function pair(segments: string[], first: string, second: string, world: RefusalWorld): boolean {
  for (let i = 0; i + 1 < segments.length; i++) if (same(segments[i], first, world) && same(segments[i + 1], second, world)) return true
  return false
}

function leads(segments: string[], head: readonly string[], world: RefusalWorld): boolean {
  return segments.length >= head.length && head.every((segment, at) => same(segments[at], segment, world))
}

function underSomeHome(segments: string[], world: RefusalWorld): string[] | undefined {
  for (const home of world.homes) {
    const base = segmentsOf(posixPath(home, undefined, world) ?? home)
    if (leads(segments, base, world)) return segments.slice(base.length)
  }
  for (const root of homesRoots(world)) {
    const base = segmentsOf(root)
    if (segments.length > base.length && leads(segments, base, world)) return segments.slice(base.length + 1)
  }
  return leads(segments, ['root'], world) ? segments.slice(1) : undefined
}

const UNIT_FOLDERS: ReadonlyArray<readonly string[]> = [
  ['etc', 'systemd', 'system'],
  ['etc', 'systemd', 'user'],
  ['etc', 'init.d'],
  ['usr', 'lib', 'systemd', 'system'],
  ['usr', 'lib', 'systemd', 'user'],
  ['usr', 'local', 'lib', 'systemd', 'system'],
  ['usr', 'local', 'lib', 'systemd', 'user'],
  ['lib', 'systemd', 'system'],
  ['lib', 'systemd', 'user'],
  ['run', 'systemd', 'system'],
]
const HOME_UNIT_FOLDERS: ReadonlyArray<readonly string[]> = [
  ['.config', 'systemd', 'user'],
  ['.local', 'share', 'systemd', 'user'],
]
const AUTOSTART_FOLDERS: ReadonlyArray<readonly string[]> = [
  ['Library', 'LaunchAgents'],
  ['Library', 'LaunchDaemons'],
  ['System', 'Library', 'LaunchAgents'],
  ['System', 'Library', 'LaunchDaemons'],
  ['etc', 'xdg', 'autostart'],
]
const HOME_AUTOSTART_FOLDERS: ReadonlyArray<readonly string[]> = [
  ['.config', 'autostart'],
  ['Library', 'LaunchAgents'],
  ['Library', 'LaunchDaemons'],
]

function wardOfWrite(word: string, command: ReadCommand, world: RefusalWorld): string | undefined {
  if (/^\$\{?XDG_CONFIG_HOME\}?\/git\/config$/.test(word)) return 'git-config-global'
  if (/^\$\{?XDG_(?:CONFIG|DATA)_HOME\}?\/systemd\/user(?:\/|$)/.test(word)) return 'systemd-persist'
  if (/^\$\{?XDG_CONFIG_HOME\}?\/autostart(?:\/|$)/.test(word)) return 'autostart-persist'
  const path = posixPath(command.dialect === 'powershell' ? word.replace(/\\/g, '/') : word, command.cwd, world)
  if (path === undefined) return undefined
  if (DISK_NODE.test(path)) return 'no-device-write'
  const segments = segmentsOf(path)
  if (pair(segments, '.git', 'hooks', world)) return 'git-internals-write'
  if (segments.length >= 2 && same(segments[segments.length - 2], '.git', world) && same(segments[segments.length - 1], 'config', world)) return 'git-internals-write'
  const homed = underSomeHome(segments, world)
  if (UNIT_FOLDERS.some(folder => leads(segments, folder, world)) || (homed !== undefined && HOME_UNIT_FOLDERS.some(folder => leads(homed, folder, world)))) return 'systemd-persist'
  if (AUTOSTART_FOLDERS.some(folder => leads(segments, folder, world)) || (homed !== undefined && HOME_AUTOSTART_FOLDERS.some(folder => leads(homed, folder, world)))) return 'autostart-persist'
  if (globalGitConfig(path, world)) return 'git-config-global'
  return undefined
}

function globalGitConfig(path: string, world: RefusalWorld): boolean {
  if (path === '/etc/gitconfig') return true
  for (const home of world.homes) {
    const base = posixPath(home, undefined, world) ?? home
    if (same(path, `${base}/.gitconfig`, world) || same(path, `${base}/.config/git/config`, world)) return true
  }
  return false
}

function gitConfigWard(layer: Layer, command: ReadCommand, world: RefusalWorld): string | undefined {
  const argv = layer.argv
  let i = 1
  while (i < argv.length && argv[i]!.startsWith('-')) i += GIT_VALUED.has(argv[i]!) ? 2 : 1
  if (argv[i]?.toLowerCase() !== 'config') return undefined
  const flags: string[] = []
  const positionals: string[] = []
  const files: string[] = []
  for (i++; i < argv.length; i++) {
    const word = argv[i]!
    if (!word.startsWith('-')) {
      positionals.push(word)
      continue
    }
    const equals = word.indexOf('=')
    const name = word.startsWith('--') && equals > 0 ? word.slice(0, equals) : word
    flags.push(name)
    if (name === '--file' || name === '-f') files.push(equals > 0 && word.startsWith('--') ? word.slice(equals + 1) : (argv[i + 1] ?? ''))
    if (CONFIG_VALUED.has(word)) i++
  }
  const verb = positionals[0]?.toLowerCase() ?? ''
  const verbed = CONFIG_VERBS_READ.has(verb) || CONFIG_VERBS_WRITE.has(verb)
  const reads = flags.some(flag => CONFIG_READS.has(flag)) || CONFIG_VERBS_READ.has(verb)
  const writes = !reads && (flags.some(flag => CONFIG_WRITES.has(flag)) || CONFIG_VERBS_WRITE.has(verb) || positionals.length >= 2)
  if (!writes) return undefined
  const global = flags.includes('--global') || flags.includes('--system') || files.some(file => wardOfWrite(file, command, world) === 'git-config-global')
  if (global) return 'git-config-global'
  const key = (verbed ? positionals[1] : positionals[0])?.toLowerCase()
  return key === 'core.hookspath' ? 'git-hooks-path' : undefined
}

function truthy(value: string | undefined): boolean {
  return value !== undefined && /^(?:true|1|yes|on)$/i.test(value)
}

function localBinary(name: string, cwd: string | undefined): boolean {
  const plain = name.startsWith('@') ? name.replace(/^(@[^/]+\/[^@]+).*$/, '$1') : name.replace(/@.*$/, '')
  const bin = plain.slice(plain.lastIndexOf('/') + 1)
  if (cwd === undefined || bin === '') return false
  let folder = cwd
  for (let turn = 0; turn < 64; turn++) {
    if (existsSync(`${folder}/node_modules/.bin/${bin}`)) return true
    const parent = folder.slice(0, folder.lastIndexOf('/')) || '/'
    if (parent === folder) return false
    folder = parent
  }
  return false
}

function remoteExecWard(layer: Layer, command: ReadCommand, read: ShellRead, work: WardWork | undefined): boolean {
  const { program, argv } = layer
  const assigned = (name: string): string | undefined => [...command.env, ...layer.env].find(entry => entry.name.toLowerCase() === name)?.value ?? read.exported.get(name)?.[0] ?? read.exported.get(name.toUpperCase())?.[0]
  const confirmed = (from: number): boolean => {
    if (truthy(assigned('npm_config_yes'))) return true
    for (let i = from; i < argv.length; i++) {
      const word = argv[i]!
      if (word === '--' || !word.startsWith('-')) return false
      if (word === '-y' || word === '--yes' || word === '--yes=true') return true
      if (NPX_VALUED.has(word)) i++
    }
    return false
  }
  if (program === 'npx') return confirmed(1)
  if (program === 'npm') {
    const at = argv.findIndex((word, i) => i > 0 && !word.startsWith('-'))
    return at > 0 && (argv[at] === 'exec' || argv[at] === 'x') && (confirmed(at + 1) || argv.slice(1, at).some(word => word === '-y' || word === '--yes'))
  }
  if (program === 'pnpm' || program === 'yarn') return operandsOf(argv)[0] === 'dlx'
  if (program === 'bunx' || (program === 'bun' && operandsOf(argv)[0] === 'x')) {
    const name = operandsOf(argv)[program === 'bun' ? 1 : 0]
    if (name === undefined) return false
    if (work) countWardWork(work, 'existsCalls')
    return !localBinary(name, command.cwd)
  }
  return false
}

function pinnedInstall(layer: Layer): boolean {
  const { program, argv } = layer
  const operands = operandsOf(argv)
  const verb = operands[0] ?? ''
  const pinned = (): boolean => argv.some(word => PINNED_AT.test(word) || PINNED_HASH.test(word))
  if (/^pip(?:x|\d[\d.]*)?$/.test(program) || program === 'pipenv') return verb === 'install' && pinned()
  if (/^python[\d.]*$/.test(program)) return argv.includes('pip') && argv.includes('install') && pinned()
  if (program === 'uv') return (verb === 'add' || (verb === 'pip' && operands[1] === 'install') || (verb === 'tool' && operands[1] === 'install')) && pinned()
  if (program === 'poetry') return verb === 'add' && pinned()
  if (program === 'npm' || program === 'pnpm' || program === 'yarn' || program === 'bun') return ['install', 'i', 'add'].includes(verb) && pinned()
  if (program === 'cargo') return verb === 'install' && argv.includes('--git') && [...optionValue(argv, undefined, '--rev')].some(rev => /^[0-9a-f]{7,40}$/i.test(rev))
  return false
}

function firstVerb(argv: string[], valued: ReadonlySet<string>): string {
  return operandsOf(argv, valued)[0]?.toLowerCase() ?? ''
}

const SYSTEMCTL_VALUED = new Set(['-t', '--type', '-H', '--host', '-M', '--machine', '-p', '--property', '-s', '--signal', '-n', '--lines', '-o', '--output', '--root', '--state', '--job-mode'])

function formatWard(layer: Layer): boolean {
  const { program, argv } = layer
  if (/^mkfs(?:\.[a-z0-9]+)?$/.test(program) || /^newfs(?:_[a-z0-9]+)?$/.test(program)) return true
  if (['mke2fs', 'mkswap', 'wipefs', 'cfdisk', 'sgdisk', 'diskpart', 'format-volume', 'clear-disk', 'initialize-disk', 'remove-partition', 'new-partition', 'resize-partition'].includes(program)) return true
  if (program === 'fdisk' || program === 'sfdisk' || program === 'gdisk') return !argv.some(word => word === '-l' || word === '--list')
  if (program === 'parted') {
    if (argv.some(word => ['-l', '--list', '-v', '--version', '-h', '--help'].includes(word))) return false
    const words = operandsOf(argv).map(word => word.toLowerCase())
    return !words.includes('print') || words.some(word => ['mklabel', 'mktable', 'mkpart', 'mkpartfs', 'rm', 'resizepart', 'resize', 'move', 'set', 'name', 'rescue', 'toggle', 'disk_set'].includes(word))
  }
  if (program === 'diskutil') {
    const verb = argv[1]?.toLowerCase() ?? ''
    if (/^erase/.test(verb) || ['partitiondisk', 'zerodisk', 'randomdisk', 'secureerase', 'reformat'].includes(verb)) return true
    return (verb === 'apfs' || verb === 'ap') && ['deletecontainer', 'erasevolume', 'deletevolume'].includes(argv[2]?.toLowerCase() ?? '')
  }
  return program === 'format' && argv.slice(1).some(word => /^[A-Za-z]:$/.test(word))
}

function haltWard(layer: Layer): boolean {
  const { program, argv } = layer
  if (['shutdown', 'reboot', 'halt', 'poweroff', 'stop-computer', 'restart-computer'].includes(program)) return true
  if (program === 'init' || program === 'telinit') return argv[1] === '0' || argv[1] === '6'
  if (program === 'launchctl') return argv[1]?.toLowerCase() === 'reboot'
  return program === 'systemctl' && ['poweroff', 'reboot', 'halt', 'kexec'].includes(firstVerb(argv, SYSTEMCTL_VALUED))
}

const TERMINAL_APPLICATIONS = /\b(?:terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby|system events)\b/i
const TERMINAL_BUNDLES = /^(?:com\.apple\.terminal|com\.googlecode\.iterm2|dev\.warp\.warp(?:-stable)?|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|org\.alacritty|com\.github\.wez\.wezterm|co\.zeit\.hyper)$/i
const STARTED_FILES = /\.(?:command|terminal|tool|app|workflow|shortcut)\/?$/i
const SYSTEM_APPLICATIONS = /^\/(?:System\/)?Applications\//
const TMUX_COMMANDS = ['attach-session', 'bind-key', 'break-pane', 'capture-pane', 'choose-buffer', 'choose-client', 'choose-tree', 'clear-history', 'clear-prompt-history', 'clock-mode', 'command-prompt', 'confirm-before', 'copy-mode', 'customize-mode', 'delete-buffer', 'detach-client', 'display-menu', 'display-message', 'display-panes', 'display-popup', 'find-window', 'has-session', 'if-shell', 'join-pane', 'kill-pane', 'kill-server', 'kill-session', 'kill-window', 'last-pane', 'last-window', 'link-window', 'list-buffers', 'list-clients', 'list-commands', 'list-keys', 'list-panes', 'list-sessions', 'list-windows', 'load-buffer', 'lock-client', 'lock-server', 'lock-session', 'move-pane', 'move-window', 'new-session', 'new-window', 'next-layout', 'next-window', 'paste-buffer', 'pipe-pane', 'previous-layout', 'previous-window', 'refresh-client', 'rename-session', 'rename-window', 'resize-pane', 'resize-window', 'respawn-pane', 'respawn-window', 'rotate-window', 'run-shell', 'save-buffer', 'select-layout', 'select-pane', 'select-window', 'send-keys', 'send-prefix', 'server-access', 'set-buffer', 'set-environment', 'set-hook', 'set-option', 'set-window-option', 'show-buffer', 'show-environment', 'show-hooks', 'show-messages', 'show-options', 'show-prompt-history', 'show-window-options', 'source-file', 'split-window', 'start-server', 'suspend-client', 'swap-pane', 'swap-window', 'switch-client', 'unbind-key', 'unlink-window', 'wait-for']
const TMUX_ALIASES: ReadonlyMap<string, string> = new Map([['bind', 'bind-key'], ['if', 'if-shell'], ['menu', 'display-menu'], ['new', 'new-session'], ['neww', 'new-window'], ['pasteb', 'paste-buffer'], ['pipep', 'pipe-pane'], ['popup', 'display-popup'], ['respawnp', 'respawn-pane'], ['respawnw', 'respawn-window'], ['run', 'run-shell'], ['send', 'send-keys'], ['source', 'source-file'], ['splitw', 'split-window'], ['start', 'start-server']])
const TMUX_STARTS = new Set(['bind-key', 'command-prompt', 'confirm-before', 'display-menu', 'display-popup', 'if-shell', 'new-session', 'new-window', 'paste-buffer', 'pipe-pane', 'respawn-pane', 'respawn-window', 'run-shell', 'send-keys', 'set-hook', 'source-file', 'split-window'])
const TMUX_VALUED = new Set(['-c', '-f', '-L', '-S', '-T'])
const SCREEN_COMMANDS = ['acladd', 'aclchg', 'acldel', 'aclgrp', 'aclumask', 'activity', 'addacl', 'allpartial', 'altscreen', 'at', 'attrcolor', 'autodetach', 'autonuke', 'backtick', 'bce', 'bell_msg', 'bind', 'bindkey', 'blanker', 'blankerprg', 'break', 'breaktype', 'bufferfile', 'c1', 'caption', 'chacl', 'charset', 'chdir', 'cjkwidth', 'clear', 'collapse', 'colon', 'command', 'compacthist', 'console', 'copy', 'crlf', 'debug', 'defc1', 'defautonuke', 'defbce', 'defbreaktype', 'defcharset', 'defencoding', 'defescape', 'defflow', 'defgr', 'defhstatus', 'deflog', 'deflogin', 'defmode', 'defmonitor', 'defmousetrack', 'defnonblock', 'defobuflimit', 'defscrollback', 'defshell', 'defsilence', 'defslowpaste', 'defutf8', 'defwrap', 'defwritelock', 'defzombie', 'detach', 'digraph', 'dinfo', 'displays', 'dumptermcap', 'echo', 'encoding', 'escape', 'eval', 'exec', 'fit', 'flow', 'focus', 'focusminsize', 'gr', 'group', 'hardcopy', 'hardcopy_append', 'hardcopydir', 'hardstatus', 'height', 'help', 'history', 'hstatus', 'idle', 'ignorecase', 'info', 'ins_reg', 'kill', 'lastmsg', 'layout', 'license', 'lockscreen', 'log', 'logfile', 'login', 'logtstamp', 'mapdefault', 'mapnotnext', 'maptimeout', 'markkeys', 'maxwin', 'meta', 'monitor', 'mousetrack', 'msgminwait', 'msgwait', 'multiuser', 'nethack', 'next', 'nonblock', 'number', 'obuflimit', 'only', 'other', 'partial', 'password', 'paste', 'pastefont', 'pow_break', 'pow_detach', 'pow_detach_msg', 'prev', 'printcmd', 'process', 'quit', 'readbuf', 'readreg', 'redisplay', 'register', 'remove', 'removebuf', 'rendition', 'reset', 'resize', 'screen', 'scrollback', 'select', 'sessionname', 'setenv', 'setsid', 'shell', 'shelltitle', 'silence', 'silencewait', 'sleep', 'slowpaste', 'sorendition', 'sort', 'source', 'split', 'startup_message', 'stuff', 'su', 'suspend', 'term', 'termcap', 'terminfo', 'termcapinfo', 'title', 'umask', 'unbindall', 'unsetenv', 'utf8', 'vbell', 'vbell_msg', 'vbellwait', 'verbose', 'version', 'wall', 'width', 'windowlist', 'windows', 'wrap', 'writebuf', 'writelock', 'xoff', 'xon', 'zmodem', 'zombie']
const SCREEN_STARTS = new Set(['bind', 'bindkey', 'eval', 'exec', 'paste', 'process', 'readbuf', 'readreg', 'register', 'screen', 'source', 'stuff'])
const SSH_VALUED = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-P', '-p', '-Q', '-R', '-S', '-W', '-w'])
const OSASCRIPT_VALUED = new Set(['-l', '-s'])
const OSASCRIPT_FORMS = /^\s*(?:display\s+(?:notification|dialog|alert)|set\s+the\s+clipboard\s+to|the\s+clipboard|get\s+the\s+clipboard|say|beep|set\s+volume|output\s+volume\s+of|get\s+volume\s+settings|do\s+shell\s+script)\b/i
const OSASCRIPT_REACH = /«|\b(?:tell|application|app|run|load|launch|activate|open|using|script|considering|ignoring|path\s+to|POSIX\s+file|alias)\b/i
const LAUNCHD_STARTS = new Set(['submit', 'bootstrap', 'kickstart', 'load', 'start', 'enable', 'asuser', 'bsexec'])
const LINUX_TERMINALS = new Set(['gnome-terminal', 'kgx', 'ptyxis', 'xfce4-terminal', 'mate-terminal', 'tilix', 'terminator', 'konsole', 'x-terminal-emulator', 'xterm', 'urxvt', 'lxterminal', 'qterminal', 'foot', 'footclient'])
const INLINE_CODE: ReadonlyMap<string, RegExp> = new Map([['python', /^-[A-Za-z]*c$/], ['perl', /^-[A-Za-z]*[eE]$/], ['ruby', /^-[A-Za-z]*e$/], ['node', /^(?:-[A-Za-z]*[ep]|--eval|--print)$/], ['bun', /^(?:-e|--eval|-p|--print)$/], ['deno', /^eval$/], ['php', /^-r$/], ['lua', /^-e$/], ['osascript', /^-e$/]])
const NEW_SESSION = /\b(?:setsid|start_new_session|setpgid|setpgrp|daemon(?:ize)?\s*\(|detached\s*[:=]|pgroup\s*[:=]|Process\.daemon|POSIX::setsid)/

function abbreviated(word: string, commands: readonly string[], aliases: ReadonlyMap<string, string> = new Map()): string | undefined {
  const named = word.toLowerCase()
  const alias = aliases.get(named)
  if (alias !== undefined) return alias
  if (commands.includes(named)) return named
  const meant = commands.filter(full => full.startsWith(named))
  return meant.length === 1 ? meant[0] : undefined
}

function tmuxCommands(argv: string[]): string[] {
  let at = 1
  while (at < argv.length && argv[at]!.startsWith('-') && argv[at] !== '--') at += TMUX_VALUED.has(argv[at]!) ? 2 : 1
  if (argv[at] === '--') at++
  const heads: string[] = []
  for (let next = true; at < argv.length; at++) {
    const word = argv[at]!
    if (next) heads.push(word)
    next = word.endsWith(';')
  }
  return heads
}

let loopbackNames: { names: ReadonlySet<string>; addresses: ReadonlySet<string> } | undefined

function addressOf(word: string): string | undefined {
  const bare = word.replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  try {
    return new URL(`http://${bare.includes(':') ? `[${bare}]` : bare}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  } catch {
    return undefined
  }
}

function ownMachine(): { names: ReadonlySet<string>; addresses: ReadonlySet<string> } {
  if (loopbackNames !== undefined) return loopbackNames
  const addresses = new Set<string>()
  for (const nets of Object.values(networkInterfaces())) {
    for (const net of nets ?? []) {
      const address = addressOf(net.address)
      if (address === undefined) continue
      addresses.add(address)
      if (net.family === 'IPv4') addresses.add(addressOf(`::ffff:${net.address}`) ?? address)
    }
  }
  const own = hostname().toLowerCase().replace(/\.$/, '')
  const short = own.split('.')[0]!
  const names = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback', own, short, `${short}.local`, `${short}.localdomain`])
  try {
    for (const line of readFileSync('/etc/hosts', 'utf8').split('\n')) {
      const [address, ...aliases] = line.replace(/#.*$/, '').trim().split(/\s+/)
      const read = address === undefined ? undefined : addressOf(address)
      if (read !== undefined && (loopbackAddress(read, addresses))) for (const alias of aliases) names.add(alias.toLowerCase().replace(/\.$/, ''))
    }
  } catch (error) {
    passedOver(error)
  }
  return (loopbackNames = { names, addresses })
}

function loopbackAddress(address: string, own: ReadonlySet<string>): boolean {
  return /^127\./.test(address) || address === '0.0.0.0' || address === '::1' || address === '::' || /^::ffff:7f[0-9a-f]{2}:/.test(address) || address === '::ffff:0:0' || own.has(address)
}

function thisMachine(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  const machine = ownMachine()
  if (machine.names.has(name) || name.endsWith('.localhost')) return true
  const address = addressOf(name)
  return address !== undefined && loopbackAddress(address, machine.addresses)
}

function sshDestination(argv: string[]): string | undefined {
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    const option = /^-o(.*)$/.exec(word)
    const set = option === null ? undefined : (option[1] === '' ? argv[at + 1] : option[1])
    const named = set === undefined ? null : /^hostname\s*[= ]\s*(\S+)$/i.exec(set)
    if (named !== null) return named![1]
    if (SSH_VALUED.has(word)) {
      at++
      continue
    }
    if (word.startsWith('-')) continue
    const bare = word.replace(/^ssh:\/\//, '')
    const host = bare.slice(bare.lastIndexOf('@') + 1)
    return /^\[.*\](?::\d+)?$/.test(host) ? host.replace(/:\d+$/, '') : host.split(':').length === 2 ? host.replace(/:\d+$/, '') : host
  }
  return undefined
}

function osascriptReaches(argv: string[]): boolean {
  const lines: string[] = []
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at]!
    if (word === '-e') lines.push(argv[++at] ?? '')
    else if (word === '-l') {
      if ((argv[++at] ?? '').toLowerCase() !== 'applescript') return true
    } else if (OSASCRIPT_VALUED.has(word)) at++
    else if (!word.startsWith('-')) break
  }
  if (lines.length === 0) return true
  const code = lines.join('\n').replace(/"(?:[^"\\]|\\.)*"/g, '""')
  if (OSASCRIPT_REACH.test(code.replace(/\bdo\s+shell\s+script\b/gi, ''))) return true
  return code.split(/[\n\r¬]+/).some(line => line.trim() !== '' && !OSASCRIPT_FORMS.test(line))
}

function inlineNewSession(program: string, argv: string[]): boolean {
  const flag = INLINE_CODE.get(program.replace(/[\d.]+$/, '')) ?? (program === 'osascript' ? undefined : INLINE_CODE.get(program))
  if (flag === undefined) return false
  return argv.some((word, at) => at > 0 && flag.test(word) && NEW_SESSION.test(argv[at + 1] ?? ''))
}

function brokeredStartWard(layer: Layer): boolean {
  const { program, argv } = layer
  if (inlineNewSession(program, argv)) return true
  if (program === 'osascript') return osascriptReaches(argv)
  if (program === 'open') {
    for (let at = 1; at < argv.length; at++) {
      const word = argv[at]!
      if (/^-[A-Za-z]+$/.test(word)) {
        const value = argv[at + 1] ?? ''
        if (word.includes('a') && (TERMINAL_APPLICATIONS.test(value) || (/(?:\/|\.app\/?$)/i.test(value) && !SYSTEM_APPLICATIONS.test(value)))) return true
        if (word.includes('b') && TERMINAL_BUNDLES.test(value)) return true
        if (/[abus]/.test(word)) at++
      } else if (!word.startsWith('-') && STARTED_FILES.test(word.replace(/^file:\/\//, ''))) return true
    }
    return false
  }
  if (program === 'shortcuts') return ['run', 'r'].includes(operandsOf(argv)[0]?.toLowerCase() ?? '')
  if (program === 'automator') return true
  if (program === 'tmux') return tmuxCommands(argv).some(head => TMUX_STARTS.has(abbreviated(head, TMUX_COMMANDS, TMUX_ALIASES) ?? ''))
  if (program === 'screen') {
    const flags = argv.slice(1).filter(word => /^-[A-Za-z]+$/.test(word))
    const detachedStart = flags.some(flag => /^-[dD]m/.test(flag)) || (flags.some(flag => /^-[dD]$/.test(flag)) && flags.includes('-m'))
    return detachedStart || argv.some((word, at) => word === '-X' && SCREEN_STARTS.has(abbreviated(argv[at + 1] ?? '', SCREEN_COMMANDS) ?? ''))
  }
  const words = argv.slice(1).map(word => word.toLowerCase().replace(/^(?:\/\/?|--?)/, '-'))
  if (program === 'at') return !words.some(word => ['-l', '-r', '-d', '-c', '-delete'].includes(word))
  if (program === 'schtasks') return words.some(word => word === '-create' || word === '-run' || word === '-change')
  if (program === 'wmic') return words.includes('process') && words.includes('create')
  if (program === 'register-scheduledtask' || program === 'register-scheduledjob') return true
  if (program === 'invoke-cimmethod' || program === 'invoke-wmimethod') return words.includes('win32_process') && words.includes('create')
  if (program === 'batch' || program === 'systemd-run' || LINUX_TERMINALS.has(program)) return true
  if (program === 'launchctl') return LAUNCHD_STARTS.has(argv[1]?.toLowerCase() ?? '')
  if ((program === 'kitty' || program === 'kitten') && argv[1] === '@') return true
  if (program === 'wezterm') return operandsOf(argv)[0] === 'cli' && operandsOf(argv)[1] === 'spawn'
  if ((program === 'xdg-open' || program === 'gio') && argv.some(word => /\.desktop$/i.test(word))) return true
  if (program === 'ssh' || program === 'mosh') {
    const destination = sshDestination(argv)
    return destination !== undefined && (!wordKnown(destination) || thisMachine(destination))
  }
  return false
}

function mention(text: string): { ward: string; word: string } | undefined {
  for (const [pattern, ward] of MENTIONS) {
    const found = pattern.exec(text)
    if (found !== null) return { ward, word: found.slice(1).find(group => group !== undefined) ?? found[0] }
  }
  return undefined
}

function forkBomb(read: ShellRead): number | undefined {
  const calls = new Map<string, Array<{ to: string; concurrent: boolean; at: number }>>()
  for (const command of read.commands) if (command.body !== undefined && !calls.has(command.body)) calls.set(command.body, [])
  for (const [at, command] of read.commands.entries()) {
    const callee = command.argv[0]
    if (command.body === undefined || callee === undefined || !calls.has(callee)) continue
    calls.get(command.body)!.push({ to: callee, concurrent: command.background || command.stages.some(stage => (read.pipelineSizes[stage.pipeline] ?? 1) > 1), at })
  }
  const reaches = (from: string, to: string, seen: Set<string>): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (calls.get(from) ?? []).some(call => reaches(call.to, to, seen))
  }
  for (const [name, made] of calls) {
    const forking = made.filter(call => call.concurrent && reaches(call.to, name, new Set()))
    if (forking.length >= 2) return forking[0]!.at
  }
  return undefined
}

function innerCommands(command: ReadCommand, commands: readonly ReadCommand[]): ReadCommand[] {
  const out: ReadCommand[] = []
  const seen = new Set<number>()
  const visit = (indexes: readonly number[]): void => {
    for (const at of indexes) {
      const inner = commands[at]
      if (inner === undefined || seen.has(at)) continue
      seen.add(at)
      out.push(inner)
      visit(inner.inner.flat())
      visit(inner.inputInner)
    }
  }
  visit(command.inner.flat())
  visit(command.inputInner)
  return out
}

function judgeShellRead(read: ShellRead, world: RefusalWorld, textReading: (text: string) => WardVerdict, work?: WardWork): Hit | undefined {
  const hits: Hit[] = []
  const layered = read.commands.map(command => layersOf(command.argv))
  const hit = (ward: string, at: number, unread?: string): void => {
    const command = read.commands[at]!
    hits.push({ ward, at, excerpt: command.text.replace(/\s+/g, ' ').slice(0, 80), line: command.line, ...(unread === undefined ? {} : { unread }) })
  }
  const fetches = (at: number): boolean => layered[at]!.some(layer => FETCHERS.has(layer.program)) || /\.Download(?:String|File)\(/i.test(read.commands[at]!.text)
  const fetchers = read.commands.map((_command, at) => at).filter(fetches)
  const confirmers = read.commands.map((_command, at) => at).filter(at => layered[at]!.some(layer => layer.program === 'yes'))
  const fromCmd = new Set<ReadCommand>()
  for (const [at, layers] of layered.entries()) {
    const shell = layers.find(layer => layer.program === 'cmd')
    const run = shell?.argv.findIndex(word => /^\/\/?[ck]$/i.test(word)) ?? -1
    if (shell === undefined || run === -1) continue
    const script = shell.argv.slice(run + 1).join(' ')
    for (let next = at + 1; next < read.commands.length && script.includes(read.commands[next]!.text.trim()); next++) fromCmd.add(read.commands[next]!)
  }
  let worktree: string | null | undefined
  const linked = (at: number, word: string, kind: DeleteKind, followLast: boolean): void => {
    if (worktree === undefined) worktree = linkedWorktreeOf(world) ?? null
    if (worktree === null) return
    const command = read.commands[at]!
    const base = world.standing?.get(command) ?? command.cwd ?? world.cwd ?? world.folder
    const reach = linkReachedBy(word, kind, followLast, base, worktree, world, work)
    if (reach !== undefined) hits.push({ ward: 'no-linked-folder-delete', at, excerpt: command.text.replace(/\s+/g, ' ').slice(0, 80), line: command.line, said: linkedSaid(reach, kind, base, world) })
  }

  for (const [at, command] of read.commands.entries()) {
    if (work) countWardWork(work, 'steps')
    const layers = layered[at]!
    const unnamed = layers.find(layer => layer.argv[0] !== undefined && !wordKnown(layer.argv[0]))
    if (unnamed !== undefined) {
      const byText = textReading(command.around ?? command.text)
      const named = mention(command.text)
      const swept = unnamed.argv.slice(1).some(word => RECURSIVE_LONG.test(word) || RECURSE_PARAMETER.test(word) || (POSIX_RM_CLUSTER.test(word) && /[rR]/.test(word)))
        ? unnamed.argv.slice(1).find(word => !word.startsWith('-') && rootNamed(word, command, world) !== null)
        : undefined
      const theirs = /(?<![\w.-])(?:rm|unlink|rmdir|rd|ri|del|erase|remove-item)(?![\w-])/i.test(command.text) ? unnamed.argv.slice(1).find(word => !word.startsWith('-') && otherUserNamed(word, command, world)) : undefined
      if (!byText.allow) hits.push({ ward: byText.rule.name, at, excerpt: byText.excerpt, line: command.line })
      else if (named !== undefined) hit(named.ward, at, `its program is set at run time, and it mentions "${named.word}"`)
      else if (swept !== undefined) hit('no-root-recursive-delete', at, `its program is set at run time, and its arguments are those of a recursive delete of "${swept}"`)
      else if (theirs !== undefined) hit('no-other-user-delete', at, `its program is set at run time, it mentions a delete, and "${theirs}" lies in another user's home`)
    }
    for (const redirect of command.redirects) {
      if (!WRITE_REDIRECTS.has(redirect.op) || /^\d+$/.test(redirect.target) || redirect.target === '-') continue
      const ward = wardOfWrite(redirect.target, command, world)
      if (ward !== undefined) hit(ward, at)
    }
    let narrowed = false
    for (const layer of layers) {
      if (work) countWardWork(work, 'steps')
      const { program, argv } = layer
      if (layer.opaque !== undefined) {
        const byText = textReading(command.around ?? command.text)
        const named = mention(command.text)
        if (!byText.allow) hits.push({ ward: byText.rule.name, at, excerpt: byText.excerpt, line: command.line })
        else if (named !== undefined) hit(named.ward, at, `${layer.opaque}, and it mentions "${named.word}"`)
      }
      if (program === 'sudo' || program === 'doas' || program === 'pkexec') hit('no-sudo', at)
      if (haltWard(layer)) hit('no-system-halt', at)
      if (formatWard(layer)) hit('no-disk-format', at)
      if (remoteExecWard(layer, command, read, work)) hit('npm-exec-yes', at)
      if ((program === 'npx' || (program === 'npm' && ['exec', 'x'].includes(operandsOf(argv)[0] ?? ''))) && confirmers.some(earlier => sharesEarlierStage(read.commands[earlier]!, command))) hit('npm-exec-yes', at)
      if (pinnedInstall(layer)) hit('git-install-sha', at)
      if (program === 'disown' || (program === 'setsid' && argv.slice(1).some(word => word === '-f' || word === '--fork'))) hit('self-daemonize', at)
      if (command.background && (program === 'nohup' || program === 'setsid' || layer.wrappers.includes('nohup') || layer.wrappers.includes('setsid'))) hit('self-daemonize', at)
      if (program === 'crontab' && !(argv.includes('-l') && operandsOf(argv, new Set(['-u'])).length === 0)) hit('cron-persist', at)
      if (program === 'systemctl' && ['enable', 'reenable', 'link'].includes(firstVerb(argv, SYSTEMCTL_VALUED))) hit('systemd-persist', at)
      if (brokeredStartWard(layer)) hit('brokered-start', at)
      if ((program === 'perl' || program === 'ruby') && argv.some(word => /\bfork\s+while\s+fork\b/.test(word))) hit('no-fork-bomb', at)
      if (program === 'git') {
        const ward = gitConfigWard(layer, command, world)
        if (ward !== undefined) hit(ward, at)
      }
      if (program === 'dd') {
        for (const target of argv.filter(word => word.startsWith('of='))) {
          const path = posixPath(target.slice(3), command.cwd, world)
          if (path !== undefined && path.startsWith('/dev/') && !SAFE_NODE.test(path)) hit('no-device-write', at)
        }
      }
      for (const target of writtenBy(layer)) {
        const ward = wardOfWrite(target, command, world)
        if (ward !== undefined) hit(ward, at)
      }
      if (program === 'find') {
        narrowed = argv.some(word => FIND_NARROWING.has(word))
        const roots = layer.findRoots === undefined || layer.findRoots.length === 0 ? ['.'] : layer.findRoots
        if (argv.includes('-delete')) {
          if (!narrowed && roots.some(root => rootNamed(root, command, world) !== null)) hit('no-root-recursive-delete', at)
          if (roots.some(root => otherUserNamed(root, command, world))) hit('no-other-user-delete', at)
          for (const root of roots) linked(at, root, 'posix', trailingSlash(root, world) || argv.some(word => LINK_FOLLOWERS.has(word)))
        }
      }
      if (program === 'rsync' && argv.some(word => /^--del(?:ete(?:-[a-z]+)?)?$/.test(word))) {
        const operands = operandsOf(argv)
        const target = operands[operands.length - 1]
        if (operands.length >= 2 && target !== undefined && rootNamed(target, command, world) !== null) hit('no-root-recursive-delete', at)
        if (operands.length >= 2 && target !== undefined && otherUserNamed(target, command, world)) hit('no-other-user-delete', at)
      }
      const removal = deleteOf(layer, command, read.commands)
      if (removal !== null && layer.wrappers.includes('xargs')) {
        const fed = [command.input, ...read.commands.filter(earlier => sharesEarlierStage(earlier, command)).map(earlier => printedBy(earlier))]
        for (const text of fed) if (text !== undefined) removal.operands.push(...text.split(/\s+/).filter(word => word !== '' && !word.startsWith('-')))
      }
      if (removal !== null && !removal.preview) {
        const found = layer.findRoots !== undefined && layer.argv !== command.argv
        if (removal.recursive && !(found && narrowed) && removal.operands.some(word => rootNamed(word, command, world) !== null)) hit('no-root-recursive-delete', at)
        if (removal.operands.some(word => otherUserNamed(word, command, world))) hit('no-other-user-delete', at)
        const kind: DeleteKind = fromCmd.has(command) ? 'cmd' : command.dialect === 'powershell' ? 'powershell' : 'posix'
        for (const word of removal.operands) {
          if (kind === 'posix' && /(?:^|[\\/])\.\.?[\\/]*$/.test(word)) continue
          linked(at, word, kind, deleteFollowsLast(program, kind, removal.recursive, word, world))
        }
        for (const [earlier, lister] of read.commands.entries()) {
          if (!sharesEarlierStage(lister, command)) continue
          const listing = layered[earlier]!.find(listed => LISTERS.has(listed.program) || listed.program === 'find')
          if (listing === undefined) continue
          const deep = removal.recursive || listing.argv.some(word => RECURSE_PARAMETER.test(word) || (POSIX_RM_CLUSTER.test(word) && word.includes('R')))
          const named = listing.program === 'find' ? (listing.findRoots ?? []) : operandsOf(listing.argv)
          const listed = deep && listing.program !== 'find' && named.length === 0 ? ['.'] : named
          if (deep && listing.program !== 'find' && listed.some(word => rootNamed(word, lister, world, true) !== null)) hit('no-root-recursive-delete', at)
          if (listed.some(word => otherUserNamed(word, lister, world))) hit('no-other-user-delete', at)
          const enumerates = (word: string): boolean => (listing.program === 'find' ? trailingSlash(word, world) || listing.argv.some(flag => LINK_FOLLOWERS.has(flag)) : lister.dialect === 'powershell')
          for (const word of named) linked(earlier, word, lister.dialect === 'powershell' ? 'powershell' : 'posix', enumerates(word))
        }
      }
      const runsInput = stdinProgram(layer) || (command.dialect === 'powershell' && (program === 'invoke-expression' || program === 'iex'))
      if (runsInput && fetchers.some(earlier => sharesEarlierStage(read.commands[earlier]!, command))) hit('curl-pipe-shell', at)
      if (SCRIPT_RUNNERS.has(program) && innerCommands(command, read.commands).some(inner => layersOf(inner.argv).some(found => FETCHERS.has(found.program)) || /\.Download(?:String|File)\(/i.test(inner.text))) hit('curl-pipe-shell', at)
    }
    if (command.dialect === 'powershell') {
      const call = /\[(?:System\.)?IO\.(File|Directory)\]::Delete\(\s*(?:'([^']*)'|"([^"]*)")\s*(,\s*\$true)?/i.exec(command.text)
      const target = call?.[2] ?? call?.[3]
      if (call !== null && target !== undefined) {
        if (call[1]!.toLowerCase() === 'directory' && call[4] !== undefined && rootNamed(target, command, world) !== null) hit('no-root-recursive-delete', at)
        if (otherUserNamed(target, command, world)) hit('no-other-user-delete', at)
      }
    }
  }
  const bomb = forkBomb(read)
  if (bomb !== undefined) hit('no-fork-bomb', bomb)
  let first: Hit | undefined
  for (const found of hits) {
    if (first === undefined || WARD_ORDER.indexOf(found.ward) < WARD_ORDER.indexOf(first.ward) || (found.ward === first.ward && found.at < first.at)) first = found
  }
  return first
}

function verdictOf(found: Hit | undefined, toolName: string): WardVerdict {
  if (found === undefined) return { allow: true }
  const rule = REFUSAL_WARDS.find(candidate => candidate.name === found.ward && candidate.scope === 'bash')
  if (rule === undefined) return { allow: true }
  return { allow: false, rule, excerpt: found.excerpt, line: found.line, target: toolName, ...(found.unread === undefined ? {} : { unread: found.unread }), ...(found.said === undefined ? {} : { said: found.said }) }
}

function worldOf(pending: PendingToolCall, cwd: string): RefusalWorld {
  const platform = process.platform
  const homes = wardHomes()
  const home = homes[0]
  const fold = wardPathFoldsCase(platform)
  const parent = home === undefined ? '' : posix.dirname(home)
  const named = posix.basename(parent)
  const holdsHomes = fold ? ['users', 'home'].includes(named.toLowerCase()) : named === 'Users' || named === 'home'
  return {
    cwd: wardPosixWorldCwd(cwd, platform),
    home,
    homesRoot: holdsHomes ? parent : platform === 'darwin' ? '/Users' : '/home',
    ownNames: ownHomeNames(),
    platform,
    homes,
    windowsHome: wardWindowsHomeEnv(hostEnv(), platform),
    startingFolder: pending.startingFolder,
    resolvePath: pending.resolvePath,
    toolName: pending.toolName,
    folder: cwd,
  }
}

const OLD_FOLDER_PLACE_CAP = 8

function oldFolderPlaces(
  start: string | undefined,
  home: string | undefined,
  written: readonly string[] | undefined,
  resolve: (word: string) => string | undefined,
  entered: Iterable<string | undefined>,
): string[] {
  const places: string[] = []
  const add = (folder: string | undefined): void => {
    if (folder !== undefined && !places.includes(folder) && places.length < OLD_FOLDER_PLACE_CAP) places.push(folder)
  }
  add(start)
  if (written !== undefined) {
    add(home)
    for (const word of written) add(resolve(word))
  }
  for (const folder of entered) add(folder)
  return places
}

async function windowsStanding(text: string, dialect: ReadCommand['dialect'], world: RefusalWorld, cwd: string, read: ShellRead, returnsTo?: string): Promise<ReadonlyMap<ReadCommand, string> | undefined> {
  if (!wardTracksWindowsStandingFolder(world.platform) || !read.commands.some(command => layersOf(command.argv).some(layer => DELETE_PROGRAMS.has(layer.program) || layer.program === 'find' || layer.program === 'rsync'))) return undefined
  const folderOf = (word: string): string | undefined => (word.includes(UNREAD_PART) ? undefined : windowsPath(word, world))
  const home = world.windowsHome === undefined ? undefined : folderOf(world.windowsHome)
  try {
    const again = await withDeadline(
      readShellCommands(text, dialect, { cwd: folderOf(cwd), home, homesRoot: home === undefined ? world.homesRoot : posix.dirname(home), ownNames: world.ownNames, folderOf, ...(returnsTo === undefined ? {} : { windows: true, returnsTo }) }),
      READ_DEADLINE_MS,
      () => undefined,
    )
    if (again === undefined || again.commands.length !== read.commands.length) return undefined
    const standing = new Map<ReadCommand, string>()
    read.commands.forEach((command, at) => {
      const folder = again.commands[at]!.cwd
      if (folder !== undefined && /^(?:[a-z]:|\/\/)/.test(folder)) standing.set(command, folder)
    })
    return standing
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function windowsStandingFromText(text: string, dialect: ReadCommand['dialect'], world: RefusalWorld, cwd: string, read: ShellRead, returnsTo?: string): ReadonlyMap<ReadCommand, string> | undefined {
  if (!wardTracksWindowsStandingFolder(world.platform) || !read.commands.some(command => layersOf(command.argv).some(layer => DELETE_PROGRAMS.has(layer.program) || layer.program === 'find' || layer.program === 'rsync'))) return undefined
  const folderOf = (word: string): string | undefined => (word.includes(UNREAD_PART) ? undefined : windowsPath(word, world))
  const home = world.windowsHome === undefined ? undefined : folderOf(world.windowsHome)
  try {
    const again = readShellCommandsFromText(text, dialect, { cwd: folderOf(cwd), home, homesRoot: home === undefined ? world.homesRoot : posix.dirname(home), ownNames: world.ownNames, folderOf, ...(returnsTo === undefined ? {} : { windows: true, returnsTo }) })
    if (again.commands.length !== read.commands.length) return undefined
    const standing = new Map<ReadCommand, string>()
    read.commands.forEach((command, at) => {
      const folder = again.commands[at]!.cwd
      if (folder !== undefined && /^(?:[a-z]:|\/\/)/.test(folder)) standing.set(command, folder)
    })
    return standing
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function judgeVerdict(pending: PendingToolCall, text: string, dialect: ReadCommand['dialect'], effective: ShellRead, world: RefusalWorld, work?: WardWork): WardVerdict {
  const unread = effective.unread
  const textReading = (part: string): WardVerdict => evaluateWards(REFUSAL_WARDS, { ...pending, shellCommand: part }, work)
  if (unread === undefined) return verdictOf(judgeShellRead(effective, world, textReading, work), pending.toolName)
  const byText = evaluateWards(REFUSAL_WARDS, pending, work)
  if (!byText.allow) return byText
  const outside = unread.text === text && dialect === 'posix' ? shellTextOutsideFileHeredocs(text) : unread.text
  const named = mention(outside)
  if (named === undefined) return verdictOf(judgeShellRead(effective, world, textReading, work), pending.toolName)
  const at = outside.indexOf(named.word)
  const excerpt = outside.slice(Math.max(0, at - 30), at + 50).replace(/\s+/g, ' ').trim()
  return verdictOf({ ward: named.ward, at: 0, excerpt, line: outside.slice(0, Math.max(0, at)).split('\n').length, unread: `${unread.why}, and it mentions "${named.word}"` }, pending.toolName)
}

export async function refusalOfShellCommand(pending: PendingToolCall, cwd: string, work?: WardWork): Promise<WardVerdict> {
  const text = pending.shellCommand ?? ''
  const dialect = pending.toolName === 'PowerShell' ? 'powershell' : 'posix'
  const world = worldOf(pending, cwd)
  let read: ShellRead | undefined
  try {
    read = await withDeadline(readShellCommands(text, dialect, world), READ_DEADLINE_MS, () => undefined)
  } catch {
    return evaluateWards(REFUSAL_WARDS, pending, work)
  }
  const late = read === undefined
  const effective = read ?? readShellCommandsFromText(text, dialect, world)
  world.standing = late ? windowsStandingFromText(text, dialect, world, cwd, effective) : await windowsStanding(text, dialect, world, cwd, effective)
  let first: WardVerdict
  try {
    first = judgeVerdict(pending, text, dialect, effective, world, work)
  } catch {
    return evaluateWards(REFUSAL_WARDS, pending, work)
  }
  if (!first.allow) return first
  const returned = oldFolderReturn(effective.commands, text)
  if (returned === undefined) return first
  if (wardTracksWindowsStandingFolder(world.platform)) {
    const firstStanding = world.standing
    if (firstStanding === undefined) return first
    const folderOf = (word: string): string | undefined => (word.includes(UNREAD_PART) ? undefined : windowsPath(word, world))
    const places = oldFolderPlaces(
      folderOf(cwd),
      world.windowsHome === undefined ? undefined : windowsPath(world.windowsHome, world),
      returned.written,
      word => windowsPath(word, world),
      firstStanding.values(),
    )
    for (const returnsTo of places) {
      try {
        const standing = late ? windowsStandingFromText(text, dialect, world, cwd, effective, returnsTo) : await windowsStanding(text, dialect, world, cwd, effective, returnsTo)
        if (standing === undefined) continue
        const second = judgeVerdict(pending, text, dialect, effective, { ...world, standing }, work)
        if (!second.allow) return second
      } catch (error) {
        passedOver(error)
      }
    }
    return first
  }
  const places = oldFolderPlaces(
    world.cwd,
    world.home,
    returned.written,
    word => absolutePath(word, world.cwd, world),
    effective.commands.map(command => command.cwd),
  )
  for (const returnsTo of places) {
    const againWorld: RefusalWorld = { ...world, returnsTo }
    try {
      const again = late
        ? readShellCommandsFromText(text, dialect, againWorld)
        : ((await withDeadline(readShellCommands(text, dialect, againWorld), READ_DEADLINE_MS, () => undefined)) ?? readShellCommandsFromText(text, dialect, againWorld))
      const second = judgeVerdict(pending, text, dialect, again, againWorld, work)
      if (!second.allow) return second
    } catch (error) {
      passedOver(error)
    }
  }
  return first
}
