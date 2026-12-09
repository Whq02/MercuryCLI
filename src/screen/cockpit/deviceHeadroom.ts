import { execFile } from 'node:child_process'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { readFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { parseDarwinVmStat, parseLinuxMemAvailable } from '../../models/local-fit/index.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type Headroom = {
  availableB: number
  source: 'vm_stat' | 'meminfo' | 'node:os'
}

let cached: { at: number; value: Headroom } | null = null
const CACHE_MS = 15_000

export async function deviceHeadroom(): Promise<Headroom> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  let value: Headroom = { availableB: freemem(), source: 'node:os' }
  try {
    if (process.platform === 'darwin') {
      const text = await new Promise<string>((resolve, reject) => {
        execFile('vm_stat', [], { windowsHide: true, timeout: 2000, env: { ...subprocessEnv() } }, (err, stdout) =>
          err ? reject(err) : resolve(stdout),
        )
      })
      const available = parseDarwinVmStat(text)
      if (available !== undefined && available > 0) value = { availableB: available, source: 'vm_stat' }
    } else if (process.platform === 'linux') {
      const available = parseLinuxMemAvailable(readFileSync('/proc/meminfo', 'utf8'))
      if (available !== undefined) value = { availableB: available, source: 'meminfo' }
    }
  } catch (error) {
    passedOver(error)
  }
  cached = { at: Date.now(), value }
  return value
}
