import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const PYTHON3 = process.platform === 'win32' ? 'python' : 'python3'
export const SYSTEM_PYTHON3 = process.platform === 'win32' ? 'python' : '/usr/bin/python3'

export function reachesPython3Floor(interpreter: string, floor: string): boolean {
  if (!existsSync(interpreter)) return false
  const [major, minor] = floor.split('.').map(Number)
  const r = spawnSync(interpreter, ['-c', `import sys; raise SystemExit(0 if sys.version_info >= (${major}, ${minor}) else 1)`], {
    timeout: 20_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  })
  return r.status === 0
}

export function python3Candidates(root: string): string[] {
  const pack = join(root, 'dist', 'vendor', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  const onPath = (name: string): string | null => Bun.which(name)
  const candidates = process.platform === 'win32' ? [pack, onPath('python'), onPath('py')] : [pack, SYSTEM_PYTHON3, onPath(PYTHON3)]
  return [...new Set(candidates.filter((candidate): candidate is string => candidate !== null && existsSync(candidate)))]
}

export function python3AtFloor(root: string, floor: string): string | null {
  return python3Candidates(root).find(candidate => reachesPython3Floor(candidate, floor)) ?? null
}
