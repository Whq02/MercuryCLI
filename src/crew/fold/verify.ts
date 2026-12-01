import { startCommandHook } from '../../integrations/event-hooks/commandRunner.js'
import type { FoldPorts, FoldVerification } from './contracts.js'

const OUTPUT_TAIL_CHARS = 2000

function tailOf(stdout: string, stderr: string): string {
  const joined = [stdout.trimEnd(), stderr.trimEnd()].filter(part => part !== '').join('\n')
  return joined.length <= OUTPUT_TAIL_CHARS ? joined : joined.slice(joined.length - OUTPUT_TAIL_CHARS)
}

async function commandVerdict(worktreePath: string, command: string, limitMs: number): Promise<FoldVerification> {
  const run = await startCommandHook({
    command,
    shell: 'bash',
    name: 'fold.verifyCmd',
    event: 'fold.verifyCmd',
    index: 0,
    payloadJson: '',
    timeoutMs: limitMs,
    source: { kind: 'settings' },
    cwd: worktreePath,
  })
  const end = await run.result
  const outputTail = tailOf(end.stdout, end.stderr)
  const told = { command, durationMs: end.durationMs, ...(outputTail !== '' ? { outputTail } : {}) }
  if (end.kind === 'ended') {
    return end.ending.class === 'timed_out'
      ? { state: 'timed_out', ...told, exitCode: null }
      : { state: 'failed', ...told, exitCode: end.ending.exit_code, outputTail: [outputTail, `the command ${end.ending.class.replace('_', ' ')}${end.ending.detail ? `: ${end.ending.detail}` : ''}`].filter(Boolean).join('\n') }
  }
  return { state: end.code === 0 ? 'verified' : 'failed', ...told, exitCode: end.code }
}

export async function verifyTree(worktreePath: string, paths: string[], check: { command: string | undefined; limitMs: number }, ports: FoldPorts): Promise<FoldVerification> {
  const diagnostics = ports.diagnostics === undefined ? null : await ports.diagnostics({ worktreePath, paths })
  const counted = diagnostics === null ? {} : { diagnostics }
  if (diagnostics !== null && diagnostics > 0) return { state: 'failed', ...counted }
  if (check.command === undefined || check.command.trim() === '') return { state: diagnostics === null ? 'unverified' : 'verified', ...counted }
  return { ...(await commandVerdict(worktreePath, check.command, check.limitMs)), ...counted }
}
