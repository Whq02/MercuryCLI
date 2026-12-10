import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { spawn } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { sleep } from '../../../platform/async/sleep.js'
import { SSH_SAID_NOTHING, sshArguments, sshProgram, sshSaidNothing, type SshTarget } from '../ssh.js'

export const stripTerminalControls = (text: string): string =>
  text
    .replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g, '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()

export const runnerSshArgs = (target: SshTarget): string[] => ['-T', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', ...(target.key ? ['-o', 'IdentitiesOnly=yes'] : []), '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'GSSAPIDelegateCredentials=no', '-o', 'ClearAllForwardings=yes', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', ...sshArguments(target)]
const WINDOWS_PROCESS_ENV = ['SystemRoot', 'SystemDrive', 'windir', 'ProgramData', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'ComSpec', 'PATHEXT'] as const
export function cloudChildEnv(): NodeJS.ProcessEnv {
  const env = hostEnv()
  const child: NodeJS.ProcessEnv = { PATH: env.PATH, HOME: env.HOME, USERPROFILE: env.USERPROFILE, ...(env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK } : {}) }
  if (process.platform === 'win32') for (const name of WINDOWS_PROCESS_ENV) if (env[name] !== undefined) child[name] = env[name]
  return child
}
type RunInput = { cwd?: string; signal: AbortSignal; inputFile?: string; outputFile?: string; log?: (stream: 'stdout' | 'stderr', text: string) => void; onStdout?: (chunk: Buffer) => void }
const HELD_BY_A_PIPE = 'exec 4<&0; "$@" <&4 3<&- 4<&- & child=$!; exec 4<&-; (cat <&3; kill -9 "$child") >/dev/null 2>&1 & watch=$!; wait "$child"; code=$?; kill "$watch" 2>/dev/null; exit "$code"'
type Ran = { code: number; stdout: string; stderr: string }
export async function execute(bin: string, args: string[], options: RunInput): Promise<Ran> {
  options.signal.throwIfAborted()
  const fds: number[] = []
  const file = (path: string, flags: string) => { const fd = openSync(path, flags, 0o600); fds.push(fd); return fd }
  try {
    const held = process.platform !== 'win32'
    const child = spawn(held ? 'sh' : sshProgram(bin), held ? ['-c', HELD_BY_A_PIPE, 'sh', bin, ...args] : args, { cwd: options.cwd, env: { ...cloudChildEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, windowsHide: true, stdio: [options.inputFile ? file(options.inputFile, 'r') : 'ignore', options.outputFile ? file(options.outputFile, 'wx') : 'pipe', 'pipe', ...(held ? ['pipe' as const] : [])], signal: options.signal, killSignal: 'SIGKILL' })
    const letGo = (): void => { child.stdio[3]?.destroy() }
    options.signal.addEventListener('abort', letGo, { once: true })
    child.once('exit', () => { options.signal.removeEventListener('abort', letGo); letGo() })
    let stdout = '', stderr = '', deliveryError: { error: unknown } | undefined
    const deliver = (stream: 'stdout' | 'stderr', text: string) => { if (!deliveryError) try { options.log?.(stream, text) } catch (error) { deliveryError = { error }; letGo(); child.kill('SIGKILL') } }
    child.stderr?.setEncoding('utf8')
    if (options.onStdout !== undefined) {
      const onStdout = options.onStdout
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(-8192)
        if (!deliveryError) try { onStdout(chunk) } catch (error) { deliveryError = { error }; letGo(); child.kill('SIGKILL') }
      })
    } else {
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (text: string) => { stdout = (stdout + text).slice(-8192); deliver('stdout', text) })
    }
    child.stderr?.on('data', (text: string) => { stderr = (stderr + text).slice(-8192); deliver('stderr', text) })
    return await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => deliveryError ? reject(deliveryError.error) : code === null ? reject(new Error(bin + ' ended by ' + signal)) : resolve({ code, stdout, stderr })) })
  } finally { for (const fd of fds) closeSync(fd) }
}
function answerOf(bin: string, ran: Ran): string {
  if (ran.code !== 0) throw new Error(`${bin} exited ${ran.code}: ${sshSaidNothing(bin, ran.code, ran.stderr + ran.stdout) ? SSH_SAID_NOTHING : stripTerminalControls(ran.stderr || ran.stdout)}`)
  return ran.stdout.trim()
}
export async function checked(bin: string, args: string[], options: RunInput): Promise<string> {
  return answerOf(bin, await execute(bin, args, options))
}
export const remote = (target: SshTarget, script: string, options: RunInput) => checked('ssh', [...runnerSshArgs(target), script], options)

const NEVER_CONNECTED = /^(?:ssh: connect to host \S+ port \d+: |kex_exchange_identification: |Connection (?:closed|reset) by \S+ port \d+|Connection timed out during banner exchange)/m
const CONNECT_AGAIN_FOR_MS = 20_000
const CONNECT_AGAIN_EVERY_MS = 2_000

export async function reach(target: SshTarget, script: string, signal: AbortSignal): Promise<Ran> {
  const giveUpAt = Date.now() + CONNECT_AGAIN_FOR_MS
  for (;;) {
    const ran = await execute('ssh', [...runnerSshArgs(target), script], { signal })
    if (ran.code !== 255 || ran.stdout !== '' || !(ran.stderr.trim() === '' || NEVER_CONNECTED.test(ran.stderr)) || Date.now() >= giveUpAt) return ran
    await sleep(CONNECT_AGAIN_EVERY_MS, signal)
  }
}
export const remoteOnceReached = async (target: SshTarget, script: string, signal: AbortSignal): Promise<string> => answerOf('ssh', await reach(target, script, signal))
