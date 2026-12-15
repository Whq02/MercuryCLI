import { registerSyncExit } from '../../processes/syncExit.js'
import { spawn } from 'node:child_process'
import { appendFile, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import memoize from 'lodash-es/memoize.js'
import { onExit } from 'signal-exit'
import { scrubSessionEnvStamps } from '../../substrate/envStamps.js'
import { registerCleanup } from '../../processes/cleanupRegistry.js'
import { getCwd } from '../../files/cwd.js'
import { logForDebugging } from '../../logs/debugLog.js'
import { getMercuryHome } from '../../environment/envUtils.js'
import { errorMessage } from '../../errors/errors.js'
import { pathExists } from '../../files/file.js'
import { getFsImplementation } from '../../files/fsOperations.js'
import { logError } from '../../logs/errorLog.js'
import {
  BASH_LOGIN_FILES,
  argv0EnvAssignmentBody,
  carriesBashLoginExports,
  isHostPosixBash,
  loginGroupMarkLine,
  loginRunGetsOwnProcessGroup,
  loginRunScriptFilePath,
  loginRunUsesProcessTreeCleanup,
  remembersFailedLoginRun,
  snapshotAliasPipelineFilter,
  snapshotPathNeedsShellProbe,
} from '../../host-os/loginShell.js'
import { birthAfter, birthMark, endMsysGroupBeside, endProcessBornAfter, endProcessBornAt, endProcessTree, strikeProcessGroupNow, type BirthMark } from '../../processes/processGroup.js'
import { ripgrepCommand } from '../ripgrep.js'
import { withDeadline } from '../../async/deadline.js'
import { loginExportsCarried, pathWithLoginEntries, subprocessEnv } from '../../processes/subprocessEnv.js'
import { SNAPSHOT_KEEPS_ALIASES, SNAPSHOT_OPTIONS, SNAPSHOT_READS_BACK, SNAPSHOT_READS_BACK_ALIASES, SNAPSHOT_READS_FUNCTIONS, argv0FunctionBody, noteLoginExports, noteLoginFiles, snapshotProfileOf, zshNamedBeforeBash, type LoginFilesAbsence, type ShellRecord } from '../shellRecord.js'
import { windowsShellRoadActive, withOwnPrograms, withRoadPrograms, withShippedPrograms } from '../windowsShellRoad.js'
import { msysSourceLine } from '../msysArgv.js'
import { windowsPathToPosixPath } from '../../files/windowsPaths.js'
import { quote } from './shellQuote.js'
import { passedOver } from '../../errors/passedOver.js'
import { hostEnv } from '../../environment/hostEnv.js'
import { startTimeout, stopTimeout } from '../../async/timers.js'

type VersionedPathParts = {
  versionsRoot: string
  version: string
  suffix: string
}

function deriveVersionedPathParts(path: string): VersionedPathParts | null {
  const match = /^(.*[/\\]|)(versions)[/\\]([^/\\]+)([/\\].+)$/.exec(path)
  if (!match) return null
  return {
    versionsRoot: `${match[1]}${match[2]}`,
    version: match[3] as string,
    suffix: match[4] as string,
  }
}

const POSIX_SHELL_BASENAMES: ReadonlySet<string> = new Set(['bash', 'zsh', 'sh', 'dash'])

function isPosixSnapshotShell(shellPath: string): boolean {
  const segments = shellPath.split(/[/\\]/)
  const basename = (segments[segments.length - 1] ?? '').toLowerCase().replace(/\.exe$/, '')
  return POSIX_SHELL_BASENAMES.has(basename)
}

type SnapshotPathExecutor = (
  file: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ exitCode?: number; stdout?: string }>

const SNAPSHOT_PATH_PROBE_TIMEOUT_MS = 10_000
const SNAPSHOT_PATH_PROBE_SETTLE_GRACE_MS = 250
const SNAPSHOT_CAPTURE_BOUND_MS = 10_000

const SNAPSHOT_OUTPUT_LIMIT = 1024 * 1024

type BoundedRun = { exitCode?: number; signal?: string; stdout: string; stderr: string; killed: boolean; overflowed: boolean; unstarted?: string; exported?: NodeJS.ProcessEnv | null; aliases?: string[]; began?: BirthMark | null }

const LOGIN_EXPORTS_MARK = '__MERCURY_LOGIN_EXPORTS__'
const LOGIN_ALIASES_MARK = '__MERCURY_LOGIN_ALIASES__'
const PRINTS_EXPORTS = `printf '\\0%s\\0' ${LOGIN_EXPORTS_MARK}; env -0; printf '%s\\0' ${LOGIN_EXPORTS_MARK}`
const ZSH_PRINTS_EXPORTS = `'builtin' 'printf' '\\0%s\\0' '${LOGIN_EXPORTS_MARK}'; '/usr/bin/env' '-0'; 'builtin' 'printf' '%s\\0' '${LOGIN_EXPORTS_MARK}'; 'builtin' 'unsetopt' 'rcs'`
const ZSH_PRINTS_ALIASES = `'builtin' 'printf' '\\0%s\\0' '${LOGIN_ALIASES_MARK}'; 'builtin' 'alias' '-rL'; 'builtin' 'printf' '\\0%s\\0' '${LOGIN_ALIASES_MARK}'`
const SNAPSHOT_ALIAS_LIMIT = 1000

function exportedBy(said: string, started: NodeJS.ProcessEnv): NodeJS.ProcessEnv | null {
  const parts = said.split('\0')
  const from = parts.indexOf(LOGIN_EXPORTS_MARK)
  const to = parts.indexOf(LOGIN_EXPORTS_MARK, from + 1)
  if (from === -1 || to === -1) return null
  const exported: NodeJS.ProcessEnv = {}
  for (const entry of parts.slice(from + 1, to)) {
    const at = entry.indexOf('=')
    if (at > 0 && started[entry.slice(0, at)] !== entry.slice(at + 1)) exported[entry.slice(0, at)] = entry.slice(at + 1)
  }
  return exported
}

function aliasesSaidBy(said: string): string[] {
  const parts = said.split('\0')
  const from = parts.indexOf(LOGIN_ALIASES_MARK)
  if (from === -1 || parts[from + 2] !== LOGIN_ALIASES_MARK) return []
  const lines: string[] = []
  for (const line of (parts[from + 1] ?? '').split('\n')) {
    if (line === 'alias run-help=man' || line === 'alias which-command=whence') continue
    const shown = /^alias (?:-- )?([^\s\/$`=|&;()<>'"\\]+)=(.+)$/.exec(line)
    if (shown !== null) lines.push(`type -- '${shown[1]}' >/dev/null 2>&1 || alias -- ${shown[1]}=${shown[2]}`)
  }
  return lines.slice(0, SNAPSHOT_ALIAS_LIMIT)
}

const agentsOfTheSession = new Set<number>()

const LOGIN_GROUP_MARK = '__MERCURY_LOGIN_GROUP__'
const LOGIN_GROUP_LINE = new RegExp(`${LOGIN_GROUP_MARK}=(\\d+)\\n`)

async function endGroupOfTheLoginRunOnWindows(shellPath: string, said: string): Promise<void> {
  const group = Number(LOGIN_GROUP_LINE.exec(said)?.[1])
  if (!Number.isSafeInteger(group) || group <= 1) return
  try {
    const ended = await endMsysGroupBeside(shellPath, group)
    if (ended.length > 0) logForDebugging(`the login run ended ${ended.length} process(es) its files left in its group: ${ended.join(', ')}`)
  } catch (error) {
    logForDebugging(`the processes the login files left were not ended: ${errorMessage(error)}`)
  }
}

async function settleAgentOfTheLoginFiles(exported: string | undefined, began: BirthMark | null, reached: boolean): Promise<void> {
  const pid = Number(exported)
  if (exported === undefined || agentsOfTheSession.has(pid)) return
  try {
    if (!reached) {
      if (await endProcessBornAfter(pid, began)) logForDebugging(`the login run ended the ssh-agent its files started (pid ${exported})`)
      return
    }
    const born = await birthAfter(pid, began)
    if (born === null) return
    agentsOfTheSession.add(pid)
    onExit(() => {
      try {
        endProcessBornAt(pid, born)
      } catch (error) {
        logForDebugging(`the ssh-agent the login files started was not ended at exit: ${errorMessage(error)}`)
      }
    })
    logForDebugging(`the ssh-agent the login files started (pid ${exported}) lives for this session and ends with it`)
  } catch (error) {
    logForDebugging(`the ssh-agent the login files started was not ended: ${errorMessage(error)}`)
  }
}

async function carriedBy(run: BoundedRun, supplies: boolean): Promise<NodeJS.ProcessEnv | undefined> {
  const exported = supplies && !run.killed && run.exitCode === 0 ? (run.exported ?? null) : null
  const reached = exported !== null && exported.SSH_AUTH_SOCK !== undefined && subprocessEnv().SSH_AUTH_SOCK === undefined
  await settleAgentOfTheLoginFiles(run.exported?.SSH_AGENT_PID, run.began ?? null, reached)
  if (exported === null) return undefined
  const carried = scrubSessionEnvStamps(loginExportsCarried(exported)).env
  if (!reached) delete carried.SSH_AGENT_PID
  return carried
}

function runBounded(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  login: boolean,
): Promise<BoundedRun> {
  const ownGroup = loginRunGetsOwnProcessGroup(login)
  const treeCleanup = loginRunUsesProcessTreeCleanup(login)
  return new Promise(resolve => {
    const askedAtMs = Date.now()
    const child = spawn(file, args, {
      env,
      windowsHide: true,
      detached: ownGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const began = ownGroup ? birthMark(child.pid, askedAtMs) : null
    let stdout = ''
    let stderr = ''
    let settled = false
    let closed = false
    let treeEnding: Promise<unknown> | null = null
    const closeWaiters: Array<() => void> = []

    const endChild = (): void => {
      if (ownGroup) {
        try {
          strikeProcessGroupNow(child)
        } catch (error) {
          passedOver(error)
        }
        return
      }
      if (treeCleanup) {
        if (treeEnding === null && child.pid !== undefined) {
          treeEnding = endProcessTree(child, 'SIGKILL').catch(error => {
            logForDebugging(`the login run's tree was not ended: ${errorMessage(error)}`)
          })
        }
        return
      }
      try {
        if (login) child.kill('SIGKILL')
        else child.kill()
      } catch (error) {
        passedOver(error)
      }
    }

    const onProcessExit = (): void => {
      try {
        strikeProcessGroupNow(child)
      } catch (error) {
        passedOver(error)
      }
    }

    const onProcessSigquit = (): void => {
      try {
        strikeProcessGroupNow(child)
      } catch (error) {
        passedOver(error)
      }
      try {
        process.kill(process.pid, 'SIGQUIT')
      } catch (error) {
        passedOver(error)
      }
    }

    const unregisterExit = ownGroup ? registerSyncExit(onProcessExit) : undefined
    if (ownGroup) process.once('SIGQUIT', onProcessSigquit)

    const settle = (result: BoundedRun, waitForWindowsCleanup: boolean): void => {
      if (settled) return
      settled = true
      stopTimeout(guard)
      if (ownGroup) {
        unregisterExit?.()
        process.removeListener('SIGQUIT', onProcessSigquit)
        try {
          strikeProcessGroupNow(child)
        } catch (error) {
          passedOver(error)
        }
      }
      if (!login) {
        resolve(result)
        return
      }
      const nulAt = result.stdout.indexOf('\0')
      const cleanStdout = nulAt === -1 ? result.stdout : result.stdout.slice(0, nulAt)
      const outcome: BoundedRun = {
        ...result,
        stdout: cleanStdout,
        exported: exportedBy(stdout, env),
        aliases: aliasesSaidBy(stdout),
        began,
      }
      if (treeCleanup && waitForWindowsCleanup) {
        void Promise.all([
          treeEnding ?? Promise.resolve(),
          endGroupOfTheLoginRunOnWindows(file, stdout),
        ]).then(() => resolve(outcome))
        return
      }
      if (treeCleanup) {
        void endGroupOfTheLoginRunOnWindows(file, stdout)
      }
      resolve(outcome)
    }

    const guard = startTimeout(() => {
      endChild()
      settle({ stdout: '', stderr: '', killed: true, overflowed: false }, false)
    }, timeoutMs + SNAPSHOT_PATH_PROBE_SETTLE_GRACE_MS)

    const onData = (target: 'stdout' | 'stderr', chunk: string): void => {
      if (settled) return
      if (target === 'stdout') stdout += chunk
      else stderr += chunk
      if (stdout.length + stderr.length > SNAPSHOT_OUTPUT_LIMIT) {
        endChild()
        settle({ stdout, stderr, killed: false, overflowed: true }, false)
      }
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => onData('stdout', chunk))
    child.stderr.on('data', (chunk: string) => onData('stderr', chunk))

    child.once('error', error => {
      settle({ stdout, stderr, killed: false, overflowed: false, unstarted: errorMessage(error) }, false)
    })

    child.once('close', (code, signal) => {
      closed = true
      for (const wake of closeWaiters.splice(0)) wake()
      settle(
        {
          ...(code !== null ? { exitCode: code } : {}),
          ...(signal !== null ? { signal } : {}),
          stdout,
          stderr,
          killed: false,
          overflowed: false,
        },
        true,
      )
    })

    if (login) {
      child.once('exit', (code, signal) => {
        endChild()
        const waitForClose = closed
          ? Promise.resolve()
          : new Promise<void>(done => {
              closeWaiters.push(done)
            })
        void withDeadline(waitForClose, SNAPSHOT_PATH_PROBE_SETTLE_GRACE_MS, () => undefined).then(() => {
          settle(
            {
              ...(code !== null ? { exitCode: code } : {}),
              ...(signal !== null ? { signal } : {}),
              stdout,
              stderr,
              killed: false,
              overflowed: false,
            },
            true,
          )
        })
      })
    }
  })
}

const defaultSnapshotPathExecutor: SnapshotPathExecutor = (file, args, timeoutMs) =>
  runBounded(file, args, { ...withOwnPrograms(withShippedPrograms(subprocessEnv(), file), file) }, timeoutMs, false)

async function resolveSnapshotPathValue(
  shellPath: string,
  options?: { platform?: string; exec?: SnapshotPathExecutor; probeTimeoutMs?: number },
): Promise<string> {
  const fallback = hostEnv().PATH ?? ''
  if (!snapshotPathNeedsShellProbe(options?.platform) || !isPosixSnapshotShell(shellPath)) {
    return fallback
  }
  const exec = options?.exec ?? defaultSnapshotPathExecutor
  const timeoutMs = options?.probeTimeoutMs ?? SNAPSHOT_PATH_PROBE_TIMEOUT_MS
  try {
    const result = await exec(shellPath, ['-c', 'echo $PATH'], timeoutMs)
    const trimmed = result.stdout?.trim() ?? ''
    if (result.exitCode === 0 && trimmed.length > 0 && trimmed !== '$PATH' && trimmed.includes('/')) {
      return trimmed
    }
  } catch (error) {
    passedOver(error)
  }
  return fallback
}


function buildArgv0Function(
  functionName: string,
  argv0Name: string,
  binaryPath: string,
  prependArgs: string[],
): string {
  const quotedBinary = quote([binaryPath])
  const prepend = prependArgs.length > 0 ? `${prependArgs.join(' ')} ` : ''
  const body = argv0EnvAssignmentBody(argv0Name, quotedBinary, prepend) ?? argv0FunctionBody(argv0Name, quotedBinary, prepend)
  return `${functionName}() {
${body}
}`
}

function createResilientRgFunction(rgCommand: { rgPath: string; rgArgs: string[] }): string {
  const quotedPath = quote([rgCommand.rgPath])
  const defaults = rgCommand.rgArgs.map(arg => quote([arg])).join(' ')
  const prepend = defaults.length > 0 ? `${defaults} ` : ''
  const managed = deriveVersionedPathParts(rgCommand.rgPath)
  const unavailableMessage =
    'Mercury vendored ripgrep unavailable (its version directory may have been pruned by an update) and no system rg is on PATH'

  if (managed === null) {
    return `rg() {
  if [ -x ${quotedPath} ]; then
    ${quotedPath} ${prepend}"$@"
  else
    if command -v rg >/dev/null 2>&1; then command rg ${prepend}"$@"
    else
      echo "${unavailableMessage}" >&2
      return 127
    fi
  fi
}`
  }

  const quotedVersionsRoot = quote([managed.versionsRoot])
  const quotedPointer = quote([`${managed.versionsRoot}/current.txt`])
  const quotedSuffix = quote([managed.suffix])
  const currentCandidate = `${quotedVersionsRoot}/"$__mercury_rg_cur"${quotedSuffix}`
  return `rg() {
  if [ -x ${quotedPath} ]; then
    ${quotedPath} ${prepend}"$@"
  else
    __mercury_rg_cur=$(cat ${quotedPointer} 2>/dev/null)
    if [ -n "$__mercury_rg_cur" ] && [ -x ${currentCandidate} ]; then
      ${currentCandidate} ${prepend}"$@"
    elif command -v rg >/dev/null 2>&1; then command rg ${prepend}"$@"
    else
      echo "${unavailableMessage}" >&2
      return 127
    fi
  fi
}`
}


const MERCURY_CONTENT_DELIMITER = '__MERCURY_SNAPSHOT_CONTENT__'
const PATH_LEFT_WITHOUT_PROGRAMS = 96


const LOGIN_FILES = 'the files bash reads at login (~/.bash_profile, ~/.bash_login or ~/.profile, and ~/.bashrc)'
const INTERACTIVE_ONLY = 'only in an interactive shell (inside `case $- in *i*) … ;; esac`)'
const THEN_RESTART = 'then restart Mercury'

type LoginFilesRead = { files: string; only: string; asked: string; other: string }

const BASH_READS: LoginFilesRead = { files: LOGIN_FILES, only: INTERACTIVE_ONLY, asked: '`bash -l -c true`', other: '`exec zsh -l`' }

function zshReads(): LoginFilesRead {
  const dotDir: string | undefined = subprocessEnv().ZDOTDIR
  const home = homedir()
  const at = dotDir === undefined || dotDir === '' ? '~' : (dotDir === home || dotDir.startsWith(`${home}/`) ? `~${dotDir.slice(home.length)}` : dotDir).replace(/\/+$/, '')
  return {
    files: `the files zsh reads at login (${at}/.zshenv, ${at}/.zprofile, ${at}/.zshrc and ${at}/.zlogin)`,
    only: 'only where a terminal is attached (inside `if [[ -t 0 ]]; then … fi`)',
    asked: '`zsh -l -i -c true`',
    other: '`exec fish -l`',
  }
}

function loginRunLeftNothing(outcome: BoundedRun, read: LoginFilesRead = BASH_READS): LoginFilesAbsence {
  if (outcome.killed) {
    return {
      why: `the login run did not end within ${SNAPSHOT_CAPTURE_BOUND_MS / 1000} s and was killed: a login file waits or runs long`,
      change: `Find what waits in ${read.files} (a question, a read from the terminal, a command that needs the network) and run it ${read.only}, ${THEN_RESTART}.`,
    }
  }
  if (outcome.overflowed) {
    return {
      why: `the login run printed more than ${SNAPSHOT_OUTPUT_LIMIT / (1024 * 1024)} MiB and was ended: a login file prints at length`,
      change: `Find what prints in ${read.files} and print it ${read.only}, ${THEN_RESTART}.`,
    }
  }
  if (outcome.unstarted !== undefined) {
    return { why: `the login run could not be started: ${outcome.unstarted}`, change: `Restart Mercury; if this comes back, the message names what keeps the shell from starting.` }
  }
  if (outcome.exitCode === undefined) {
    return { why: `the login run was ended by ${outcome.signal ?? 'a signal'}`, change: `Restart Mercury; if this comes back, run ${read.asked} in a terminal to see which of ${read.files} ends the shell.` }
  }
  if (outcome.exitCode === PATH_LEFT_WITHOUT_PROGRAMS && read === BASH_READS) {
    return {
      why: 'the login files leave PATH without awk, sed, head or cat, which the login run needs to carry anything',
      change: `Keep /usr/bin and /bin on PATH in ${LOGIN_FILES}, ${THEN_RESTART}.`,
    }
  }
  return {
    why: `the login run ended with exit ${String(outcome.exitCode)}`,
    change: `Find the line in ${read.files} that ends the shell (an \`exit\`, or a command that fails under \`set -e\`) and run it ${read.only}, ${THEN_RESTART}.`,
  }
}

function loginRunHandedOver(read: LoginFilesRead): LoginFilesAbsence {
  return {
    why: 'the login run ended before it carried anything: a login file ended the shell or handed it to another program',
    change: `Find the line in ${read.files} that ends the shell or starts another one (${read.other}) and run it ${read.only}, so that the rest of the file is carried, ${THEN_RESTART}.`,
  }
}

const LOGIN_RUN_HANDED_OVER = loginRunHandedOver(BASH_READS)

function zshOfTheUser(): string | null {
  return windowsShellRoadActive() ? null : zshNamedBeforeBash([subprocessEnv().SHELL, accountShell()])
}

function accountShell(): string | undefined {
  try {
    return userInfo().shell ?? undefined
  } catch (error) {
    logForDebugging(`the account's shell was not read: ${errorMessage(error)}`)
    return undefined
  }
}

let carriedFromZsh: NodeJS.ProcessEnv | undefined
const carriedFromBash = new Map<string, NodeJS.ProcessEnv>()
const loginRunsThatFailed = new Set<string>()

export function loginRunFailed(shellPath: string): boolean {
  return loginRunsThatFailed.has(shellPath)
}

export function loginExports(shellPath: string): NodeJS.ProcessEnv | undefined {
  return carriedFromZsh ?? carriedFromBash.get(shellPath)
}

const zshLoginFilesRead = memoize(async (zsh: string, session: boolean): Promise<string[]> => {
  try {
    const run = await runBounded(zsh, ['-l', '-i', '-c', `${ZSH_PRINTS_ALIASES}; ${ZSH_PRINTS_EXPORTS}`], { ...subprocessEnv(), GIT_EDITOR: 'true', MERCURY: '1', SHELL_SESSIONS_DISABLE: '1' }, SNAPSHOT_CAPTURE_BOUND_MS, true)
    const carried = await carriedBy(run, session)
    if (session) carriedFromZsh = carried
    const absence = run.killed || run.exitCode !== 0 ? loginRunLeftNothing(run, zshReads()) : (run.exported ?? null) === null ? loginRunHandedOver(zshReads()) : null
    noteLoginExports(absence)
    if (absence === null) return run.aliases ?? []
    logForDebugging(`the zsh login files carry nothing: ${absence.why} (${zsh})${run.stderr.length > 0 ? `\n  stderr (${run.stderr.length} chars):\n${run.stderr}` : ''}`)
    logError(`the zsh login files were not read: ${absence.why} (${zsh})`)
  } catch (error) {
    noteLoginExports(loginRunLeftNothing({ stdout: '', stderr: '', killed: false, overflowed: false, unstarted: errorMessage(error) }, zshReads()))
    logError(`the zsh login files were not read: ${errorMessage(error)} (${zsh})`)
  }
  return []
}, (zsh: string, session: boolean) => `${session ? 'session' : 'asked'} ${zsh}`)

function randomSnapshotSuffix(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'
  let suffix = ''
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return suffix
}

function buildMercuryToolsContent(pathValue: string): string {
  const rgCommand = ripgrepCommand()
  let rgFallback: string
  if (rgCommand.argv0) {
    rgFallback = buildArgv0Function('rg', rgCommand.argv0, rgCommand.rgPath, [])
  } else if (!rgCommand.rgPath.includes('/') && !rgCommand.rgPath.includes('\\')) {
    const quotedArgv = quote([rgCommand.rgPath, ...rgCommand.rgArgs])
    rgFallback = `alias rg=${quote([quotedArgv])}`
  } else {
    rgFallback = createResilientRgFunction(rgCommand)
  }
  return [
    '# Mercury search tools',
    'if ! (unalias rg 2>/dev/null; command -v rg >/dev/null 2>&1); then',
    rgFallback,
    'fi',
    '# Mercury PATH',
    `export PATH=${quote([pathValue])}`,
  ].join('\n')
}

function buildCaptureScript(params: {
  snapshotFilePath: string
  configFile: string | null
  collectDefinitions: boolean
  readBack: boolean
  checkPrograms: boolean
  pathValue: string
}): string {
  const { snapshotFilePath, configFile, collectDefinitions, readBack, checkPrograms, pathValue } = params
  const lines: string[] = [`SNAPSHOT_FILE=${quote([snapshotFilePath])}`]
  const groupMark = loginGroupMarkLine(LOGIN_GROUP_MARK)
  if (groupMark !== undefined) lines.push(groupMark)
  if (configFile !== null) {
    lines.push(`source ${quote([configFile])} < /dev/null`)
  } else {
    lines.push('# no user config file to source')
  }
  if (readBack) {
    lines.push('trap - DEBUG 2>/dev/null || :')
  }
  lines.push(PRINTS_EXPORTS)
  if (checkPrograms) {
    lines.push(
      `for __mercury_program in awk sed head cat; do command -v "$__mercury_program" >/dev/null 2>&1 || exit ${PATH_LEFT_WITHOUT_PROGRAMS}; done`,
    )
  }
  lines.push('echo "# Mercury shell environment snapshot" >| "$SNAPSHOT_FILE"')
  lines.push('echo "unalias -a 2>/dev/null || true" >> "$SNAPSHOT_FILE"')
  if (collectDefinitions) {
    lines.push('echo "# Functions" >> "$SNAPSHOT_FILE"')
    lines.push(SNAPSHOT_READS_FUNCTIONS)
    lines.push(`for __mercury_fn in $(declare -F | awk '{print $NF}'); do`)
    if (readBack) {
      lines.push(`  ${SNAPSHOT_READS_BACK}`)
    }
    lines.push(`  printf 'eval %q\\n' "$(declare -f -- "$__mercury_fn")" >> "$SNAPSHOT_FILE"`)
    lines.push('done')
    lines.push('echo "} >/dev/null 2>&1" >> "$SNAPSHOT_FILE"')
    lines.push('echo "# Shell Options" >> "$SNAPSHOT_FILE"')
    lines.push(...SNAPSHOT_OPTIONS)
    lines.push('echo "# Aliases" >> "$SNAPSHOT_FILE"')
    const aliasFilter = snapshotAliasPipelineFilter()
    if (readBack) {
      lines.push(`${SNAPSHOT_READS_BACK_ALIASES}${aliasFilter} | head -n 1000 >> "$SNAPSHOT_FILE"`)
    } else {
      lines.push(`( set +o posix 2>/dev/null; alias )${aliasFilter} | sed 's/^alias /alias -- /' | head -n 1000 >> "$SNAPSHOT_FILE"`)
    }
  } else {
    lines.push(SNAPSHOT_KEEPS_ALIASES)
  }
  const mercuryContent = buildMercuryToolsContent(pathValue)
  lines.push(`cat >> "$SNAPSHOT_FILE" <<'${MERCURY_CONTENT_DELIMITER}'`)
  lines.push(mercuryContent)
  lines.push(MERCURY_CONTENT_DELIMITER)
  lines.push('if [ ! -f "$SNAPSHOT_FILE" ]; then')
  lines.push('  echo "snapshot file was not created" >&2')
  lines.push('  exit 1')
  lines.push('fi')
  return lines.join('\n')
}

export async function createAndSaveSnapshot(
  shell: Pick<ShellRecord, 'path' | 'origin'>,
  options?: { keptNowhere?: boolean },
): Promise<string | undefined> {
  const scratch = options?.keptNowhere === true
  const session = !scratch
  const hostBash = isHostPosixBash(shell.origin)
  const isEngine = shell.origin === 'engine'
  let scratchDir: string | null = null
  let stagingFilePath: string | null = null
  let published = false
  let zshWork: Promise<string[]> | null = null

  try {
    const mercuryHome = getMercuryHome()
    let snapshotDir: string
    if (scratch) {
      snapshotDir = await mkdtemp(join(tmpdir(), 'mercury-login-run-'))
      scratchDir = snapshotDir
    } else {
      snapshotDir = join(mercuryHome, 'shell-snapshots')
      try {
        await getFsImplementation().mkdir(snapshotDir)
      } catch (error) {
        const why = `the folder ${snapshotDir} could not be made (${errorMessage(error)}), so no login run was tried`
        logForDebugging(`shell snapshot capture skipped: ${why}`)
        logError(`shell snapshot creation failed: ${why}`)
        if (hostBash) {
          noteLoginFiles({
            why,
            change: `Make ${mercuryHome} a folder Mercury can write in, or name another in MERCURY_CONFIG_DIR, ${THEN_RESTART}.`,
          })
        }
        return undefined
      }
    }

    const profile = snapshotProfileOf(shell.origin)
    const userHome = homedir()
    const configFile = join(userHome, profile.file)
    const hasConfigFile = await pathExists(configFile)
    const hasLoginFile = async (): Promise<boolean> => (await Promise.all(BASH_LOGIN_FILES.map(name => pathExists(join(userHome, name))))).includes(true)
    const snapshotFilePath = join(
      snapshotDir,
      `snapshot-${profile.kind}-${Date.now()}-${randomSnapshotSuffix()}.sh`,
    )
    stagingFilePath = scratch ? snapshotFilePath : `${snapshotFilePath}.tmp`

    const baseEnv = withRoadPrograms(subprocessEnv(), shell.origin, shell.path)
    const enginePath = isEngine
      ? Object.entries(baseEnv).find(([key, value]) => key.toLowerCase() === 'path' && value !== undefined)?.[1]
      : undefined
    const pathValue = enginePath !== undefined ? enginePath : await resolveSnapshotPathValue(shell.path)

    const captureScript = buildCaptureScript({
      snapshotFilePath: stagingFilePath,
      configFile: hasConfigFile ? configFile : null,
      collectDefinitions: hostBash || hasConfigFile || (!isEngine && (await hasLoginFile())),
      readBack: isEngine,
      checkPrograms: hostBash,
      pathValue,
    })

    const captureEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      ...(!hostBash ? { SHELL: shell.path } : {}),
      GIT_EDITOR: 'true',
      MERCURY: '1',
    }

    const userZsh = zshOfTheUser()
    zshWork = userZsh !== null ? zshLoginFilesRead(userZsh, session) : Promise.resolve([])

    const scriptFilePath = loginRunScriptFilePath(snapshotFilePath, shell.origin)
    let commandText = captureScript
    if (scriptFilePath !== undefined) {
      await writeFile(scriptFilePath, captureScript, 'utf8')
      commandText = msysSourceLine(windowsPathToPosixPath(scriptFilePath))
    }

    const args = isEngine ? ['-l', '-c', commandText] : ['-c', '-l', commandText]
    let run: BoundedRun
    try {
      run = await runBounded(shell.path, args, captureEnv, SNAPSHOT_CAPTURE_BOUND_MS, true)
    } finally {
      if (scriptFilePath !== undefined) {
        await rm(scriptFilePath, { force: true }).catch(error => {
          logForDebugging(`the login run's script file was not removed (${scriptFilePath}): ${errorMessage(error)}`)
        })
      }
    }

    const zshAliases = await zshWork
    const carried = await carriedBy(run, carriesBashLoginExports(session, userZsh !== null, shell.origin))
    if (carried !== undefined) {
      carriedFromBash.set(shell.path, carried)
    }

    if (run.killed || run.exitCode !== 0) {
      const absence = loginRunLeftNothing(run)
      const stdoutLines = run.stdout.length > 0 ? `  stdout (${run.stdout.length} chars):\n${run.stdout}` : '  stdout: none captured'
      const stderrLines = run.stderr.length > 0 ? `  stderr (${run.stderr.length} chars):\n${run.stderr}` : '  stderr: none captured'
      logForDebugging(
        `shell snapshot capture failed\n  ${absence.why} (${shell.path})\n  config file: ${configFile} (exists: ${hasConfigFile})\n  cwd: ${getCwd()}\n  mercury home: ${mercuryHome}\n  script:\n${captureScript}\n${stdoutLines}\n${stderrLines}`,
      )
      logError(`shell snapshot creation failed: ${absence.why} (${shell.path})`)
      if (remembersFailedLoginRun(session)) loginRunsThatFailed.add(shell.path)
      if (hostBash) noteLoginFiles(absence)
      return undefined
    }

    let snapshotSize: number | undefined
    try {
      snapshotSize = (await stat(stagingFilePath)).size
    } catch (error) {
      passedOver(error)
    }

    if (snapshotSize === undefined) {
      logForDebugging(`shell snapshot file missing after capture: ${snapshotFilePath} (${LOGIN_RUN_HANDED_OVER.why}; ${shell.path})`)
      try {
        const entries = await getFsImplementation().readdir(snapshotDir)
        logForDebugging(`snapshots directory ${snapshotDir} holds ${entries.length} entries`)
      } catch (error) {
        passedOver(error)
        logForDebugging(`snapshots directory ${snapshotDir} no longer exists`)
      }
      logError(`shell snapshot creation failed: ${LOGIN_RUN_HANDED_OVER.why} (${shell.path})`)
      if (remembersFailedLoginRun(session)) loginRunsThatFailed.add(shell.path)
      if (hostBash) noteLoginFiles(LOGIN_RUN_HANDED_OVER)
      return undefined
    }
    logForDebugging(`shell snapshot created at ${snapshotFilePath} (${snapshotSize} bytes)`)

    if (hostBash) noteLoginFiles(null)

    if (scratch) return undefined

    const mergedPath = pathWithLoginEntries(pathValue, loginExports(shell.path))
    if (mergedPath !== pathValue) {
      await appendFile(stagingFilePath, `export PATH=${quote([mergedPath])}\n`, 'utf8')
    }
    if (zshAliases.length > 0) {
      await appendFile(stagingFilePath, `${zshAliases.join('\n')}\n`, 'utf8')
    }

    registerCleanup(async () => {
      try {
        await getFsImplementation().unlink(snapshotFilePath)
        logForDebugging(`removed shell snapshot ${snapshotFilePath}`)
      } catch (error) {
        logForDebugging(`failed to remove shell snapshot ${snapshotFilePath}: ${errorMessage(error)}`)
      }
    })
    await rename(stagingFilePath, snapshotFilePath)
    published = true

    return snapshotFilePath
  } catch (error) {
    const why = errorMessage(error)
    const stack = error instanceof Error && error.stack ? `\n${error.stack}` : ''
    logForDebugging(`shell snapshot capture threw unexpectedly: ${why}${stack}`)
    logError(`shell snapshot creation failed: ${why}`)
    if (hostBash) {
      noteLoginFiles(
        loginRunLeftNothing({ stdout: '', stderr: '', killed: false, overflowed: false, unstarted: why }),
      )
    }
    return undefined
  } finally {
    if (zshWork !== null) await zshWork
    if (!scratch && stagingFilePath !== null && !published) {
      await rm(stagingFilePath, { force: true }).catch(passedOver)
    }
    if (scratchDir !== null) {
      await rm(scratchDir, { recursive: true, force: true }).catch(error => {
        logForDebugging(`the login run's folder ${scratchDir} was not removed: ${errorMessage(error)}`)
      })
    }
  }
}
