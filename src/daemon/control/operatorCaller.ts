import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { execFileNoThrow } from '../../platform/processes/execFileNoThrow.js'
import { getAncestorPidsAsync } from '../../platform/processes/processLiveness.js'
import { toolShellStamped } from '../../platform/settings/projectConsent.js'
import { helperPidsOfHome } from './status.js'

const ANCESTOR_DEPTH = 32
const READ_TIMEOUT_MS = 3000

function sessionPids(): number[] {
  try {
    return readdirSync(join(getMercuryHome(), 'sessions')).flatMap(name => {
      const pid = /^(\d+)\.json$/.exec(name)?.[1]
      return pid === undefined ? [] : [Number(pid)]
    })
  } catch (error) {
    passedOver(error)
    return []
  }
}

async function commandLinesOf(pids: readonly number[]): Promise<string[]> {
  const read = process.platform === 'win32'
    ? await execFileNoThrow('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "${pids.map(pid => `ProcessId=${pid}`).join(' or ')}" | ForEach-Object { $_.CommandLine }`], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false })
    : await execFileNoThrow('ps', ['-o', 'command=', '-p', pids.join(',')], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false })
  return read.code === 0 ? read.stdout.split(/\r?\n/) : []
}

export async function callerInsideMercury(): Promise<boolean> {
  if (toolShellStamped()) return true
  const ancestors = await getAncestorPidsAsync(process.pid, ANCESTOR_DEPTH)
  if (ancestors.length === 0) return false
  const sessions = new Set([...sessionPids(), ...(await helperPidsOfHome())])
  if (ancestors.some(pid => sessions.has(pid))) return true
  const entry = process.argv[1] === undefined ? null : resolve(process.argv[1])
  return entry !== null && (await commandLinesOf(ancestors)).some(line => line.includes(entry))
}
