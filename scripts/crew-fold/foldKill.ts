import { isOwnKillExitCode } from '../../src/platform/host-os/processes.ts'

type KillableRun = {
  signal: string | null
  code?: number | null
  status?: number | null
  verdict?: unknown
  missing?: string | null
  stdout?: string
  stderr?: string
}

export function diedByKill(run: KillableRun): boolean {
  if (run.signal === 'SIGKILL') return true
  const code = run.code ?? run.status ?? null
  if (run.signal !== null || code === null || !isOwnKillExitCode(true, code)) return false
  if (run.verdict !== undefined && run.verdict !== null) return false
  if (run.missing !== undefined && run.missing !== null) return false
  if (run.stdout !== undefined && run.stdout.includes('VERDICT ')) return false
  if (run.stderr !== undefined && run.stderr.trim() !== '') return false
  return true
}
