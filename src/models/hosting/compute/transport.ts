import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { spawn } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { sshArguments, type SshTarget } from '../ssh.js'

export const stripTerminalControls = (text: string): string =>
  text
    .replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g, '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()

export const runnerSshArgs = (target: SshTarget): string[] => ['-T', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', ...(target.key ? ['-o', 'IdentitiesOnly=yes'] : []), '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'GSSAPIDelegateCredentials=no', '-o', 'ClearAllForwardings=yes', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', ...sshArguments(target)]
type RunInput = { cwd?: string; signal: AbortSignal; inputFile?: string; outputFile?: string; log?: (stream: 'stdout' | 'stderr', text: string) => void }
export async function execute(bin: string, args: string[], options: RunInput): Promise<{ code: number; stdout: string; stderr: string }> {
  options.signal.throwIfAborted()
  const fds: number[] = []
  const file = (path: string, flags: string) => { const fd = openSync(path, flags, 0o600); fds.push(fd); return fd }
  try {
    const env = hostEnv()
    const child = spawn(bin, args, { cwd: options.cwd, env: { PATH: env.PATH, HOME: env.HOME, USERPROFILE: env.USERPROFILE, SystemRoot: env.SystemRoot, ...(env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK } : {}), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, windowsHide: true, stdio: [options.inputFile ? file(options.inputFile, 'r') : 'ignore', options.outputFile ? file(options.outputFile, 'wx') : 'pipe', 'pipe'], signal: options.signal, killSignal: 'SIGKILL' })
    let stdout = '', stderr = '', deliveryError: { error: unknown } | undefined
    const deliver = (stream: 'stdout' | 'stderr', text: string) => { if (!deliveryError) try { options.log?.(stream, text) } catch (error) { deliveryError = { error }; child.kill('SIGKILL') } }
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (text: string) => { stdout = (stdout + text).slice(-8192); deliver('stdout', text) })
    child.stderr?.on('data', (text: string) => { stderr = (stderr + text).slice(-8192); deliver('stderr', text) })
    return await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => deliveryError ? reject(deliveryError.error) : code === null ? reject(new Error(bin + ' ended by ' + signal)) : resolve({ code, stdout, stderr })) })
  } finally { for (const fd of fds) closeSync(fd) }
}
export async function checked(bin: string, args: string[], options: RunInput): Promise<string> {
  const result = await execute(bin, args, options)
  if (result.code !== 0) throw new Error(`${bin} exited ${result.code}: ${stripTerminalControls(result.stderr || result.stdout)}`)
  return result.stdout.trim()
}
export const remote = (target: SshTarget, script: string, options: RunInput) => checked('ssh', [...runnerSshArgs(target), script], options)
