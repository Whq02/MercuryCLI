import { execFile } from 'node:child_process'
import { killChildOnAbort } from '../../platform/processes/processGroup.js'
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

export async function deviceHeadroom(signal?: AbortSignal): Promise<Headroom> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  let value: Headroom = { availableB: freemem(), source: 'node:os' }
  try {
    if (process.platform === 'darwin' && !signal?.aborted) {
      const text = await new Promise<string>((resolve, reject) => {
        const child = execFile('vm_stat', [], { windowsHide: true, timeout: 2000, env: { ...subprocessEnv() }, ...(signal !== undefined ? { signal, killSignal: 'SIGKILL' } : {}) }, (err, stdout) =>
          err ? reject(err) : resolve(stdout),
        )
        killChildOnAbort(child, signal)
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
  if (!signal?.aborted) cached = { at: Date.now(), value }
  return value
}
