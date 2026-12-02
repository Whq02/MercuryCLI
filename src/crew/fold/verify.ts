import { mkdir, open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { startCommandHook } from '../../integrations/event-hooks/commandRunner.js'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { windowsPathToPosixPath } from '../../platform/files/windowsPaths.js'
import { getPlatform } from '../../platform/environment/platform.js'
import type { FoldVerification } from './contracts.js'

const OUTPUT_TAIL_BYTES = 4000

async function tailOf(path: string): Promise<string> {
  try {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      const length = Math.min(size, OUTPUT_TAIL_BYTES)
      const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length)
      return buffer.toString('utf8').trimEnd()
    } finally {
      await file.close()
    }
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT') throw error
    return ''
  }
}

function intoLog(command: string, logPath: string): string {
  const spelled = getPlatform() === 'windows' ? windowsPathToPosixPath(logPath) : logPath
  return `{\n${command}\n} > '${spelled.replaceAll("'", `'\\''`)}' 2>&1`
}

async function commandVerdict(worktreePath: string, command: string, limitMs: number, logPath: string, signal: AbortSignal | undefined): Promise<FoldVerification> {
  await mkdir(dirname(logPath), { recursive: true })
  await rm(logPath, { force: true })
  const run = await startCommandHook({
    command: intoLog(command, logPath),
    shell: 'bash',
    name: 'fold.verifyCmd',
    event: 'fold.verifyCmd',
    index: 0,
    payloadJson: '',
    timeoutMs: limitMs,
    source: { kind: 'settings' },
    cwd: worktreePath,
    ownGroup: true,
    ...(signal !== undefined ? { signal } : {}),
  })
  const end = await run.result
  if (end.kind === 'ended' && end.ending.class === 'cancelled') throw new Error('the session stopped the fold while its verify command ran')
  const said = [await tailOf(logPath), end.stderr.trimEnd()].filter(part => part !== '').join('\n')
  const told = { command, durationMs: end.durationMs }
  if (end.kind === 'ended') {
    const how = `the command ${end.ending.class.replace('_', ' ')}${end.ending.detail ? `: ${end.ending.detail}` : ''}`
    return end.ending.class === 'timed_out'
      ? { state: 'timed_out', ...told, exitCode: null, outputTail: [said, how].filter(Boolean).join('\n') }
      : { state: 'failed', ...told, exitCode: end.ending.exit_code, outputTail: [said, how].filter(Boolean).join('\n') }
  }
  return { state: end.code === 0 ? 'verified' : 'failed', ...told, exitCode: end.code, ...(said !== '' ? { outputTail: said } : {}) }
}

type Diagnosed = { errors: number; checked: number; unchecked: number }

export async function verifyTree(worktreePath: string, check: { command: string | undefined; limitMs: number; logPath: string; diagnosed: Diagnosed | undefined; signal: AbortSignal | undefined }): Promise<FoldVerification> {
  const { diagnosed } = check
  const counted = diagnosed === undefined ? {} : { diagnostics: diagnosed.errors, checked: diagnosed.checked, unchecked: diagnosed.unchecked }
  if (check.command === undefined || check.command.trim() === '') {
    if (diagnosed === undefined) return { state: 'unverified' }
    return { state: diagnosed.errors > 0 ? 'failed' : 'diagnostics_clean', ...counted }
  }
  return { ...(await commandVerdict(worktreePath, check.command, check.limitMs, check.logPath, check.signal)), ...counted }
}
