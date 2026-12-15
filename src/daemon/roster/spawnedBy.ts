import { existsSync } from 'node:fs'

export const SPAWNED_BY_ENV = 'MERCURY_SPAWNED_BY'

export function spawnedByStamp(kind: string, id: string): string {
  return `${kind}:${id}#${process.pid}`
}

export function assertSpawnCwd(cwd: string | undefined): { ok: true } | { ok: false; reason: string } {
  if (!cwd) return { ok: true }
  if (existsSync(cwd)) return { ok: true }
  return { ok: false, reason: `spawn cwd does not exist: ${cwd}` }
}
