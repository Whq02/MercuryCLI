import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function childChecks(file: string): boolean {
  const home = mkdtempSync(join(tmpdir(), 'host-checks-'))
  try {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, file)], {
      env: { ...process.env, MERCURY_CONFIG_DIR: home, MERCURY_FEATURE_TRACE_PROOF: process.env.MERCURY_FEATURE_TRACE_PROOF ?? process.argv[1] },
      stdio: 'inherit',
    })
    if (result.error) console.error(result.error.message)
    return result.status === 0
  } finally { rmSync(home, { recursive: true, force: true }) }
}
