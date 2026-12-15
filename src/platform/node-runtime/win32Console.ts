import { registerSyncExit } from '../processes/syncExit.js'
import { spawnSync } from 'node:child_process'
import { flagEnv } from '../substrate/flagRegistry.js'
import { flagReadsOff } from '../substrate/flagOff.js'
import { join } from 'node:path'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'
import { consoleNeedsUtf8Codepage } from '../host-os/terminal.js'

const UTF8_CODEPAGE = 65001

type Win32Utf8Decision =
  | { engage: false; reason: 'not-win32' | 'no-tty' | 'opted-out' | 'launcher-preset' }
  | { engage: true }

function decideWin32ConsoleUtf8(): Win32Utf8Decision {
  if (!consoleNeedsUtf8Codepage()) return { engage: false, reason: 'not-win32' }
  if (!process.stdout.isTTY) return { engage: false, reason: 'no-tty' }
  if (flagReadsOff(flagEnv('MERCURY_WIN32_UTF8'))) return { engage: false, reason: 'opted-out' }
  if (flagEnv('MERCURY_WIN32_UTF8_PRESET') === '1') return { engage: false, reason: 'launcher-preset' }
  return { engage: true }
}

function parseChcpCodepage(output: string | null): number | null {
  if (output === null) return null
  const m = /(\d+)\D*$/.exec(output.trim())
  if (!m) return null
  const cp = Number(m[1])
  return Number.isFinite(cp) && cp > 0 ? cp : null
}

function chcpSpawnShape(): {
  exe: string
  options: { encoding: 'utf8'; timeout: number; windowsHide: false; env: NodeJS.ProcessEnv }
} {
  const env = hostEnv()
  const SystemRoot = env.SystemRoot || 'C:\\Windows'
  return {
    exe: join(SystemRoot, 'System32', 'chcp.com'),
    options: { encoding: 'utf8', timeout: 5_000, windowsHide: false, env: { SystemRoot } },
  }
}

function chcp(arg?: string): string | null {
  try {
    const { exe, options } = chcpSpawnShape()
    const r = spawnSync(exe, arg === undefined ? [] : [arg], options)
    if (r.error || r.status !== 0) return null
    return r.stdout ?? ''
  } catch (error) {
    passedOver(error)
    return null
  }
}

interface Win32Utf8Outcome {
  engaged: boolean
  previous: number | null
  changed: boolean
  restoreArmed: boolean
}

let outcome: Win32Utf8Outcome | null = null
let restored = false

export function ensureWin32ConsoleUtf8(): Win32Utf8Outcome {
  if (outcome) return outcome
  const decision = decideWin32ConsoleUtf8()
  if (!decision.engage) {
    outcome = { engaged: false, previous: null, changed: false, restoreArmed: false }
    return outcome
  }
  const previous = parseChcpCodepage(chcp())
  if (previous === UTF8_CODEPAGE) {
    chcp(String(UTF8_CODEPAGE))
    outcome = { engaged: true, previous, changed: false, restoreArmed: false }
    return outcome
  }
  const set = chcp(String(UTF8_CODEPAGE))
  const changed = parseChcpCodepage(set) === UTF8_CODEPAGE
  const restoreArmed = changed && previous !== null
  if (restoreArmed) {
    registerSyncExit(() => restoreWin32ConsoleNow())
  }
  outcome = { engaged: true, previous, changed, restoreArmed }
  return outcome
}

export function consolePageFound(): number | null {
  const handed = parseChcpCodepage(flagEnv('MERCURY_WIN32_CONSOLE_PAGE') ?? null)
  if (handed !== null) return handed
  if (flagEnv('MERCURY_WIN32_UTF8_PRESET') === '1') return null
  if (outcome?.engaged) return outcome.previous
  return parseChcpCodepage(chcp())
}

function restoreWin32ConsoleNow(): void {
  if (restored) return
  if (!outcome || !outcome.restoreArmed || outcome.previous === null) return
  restored = true
  chcp(String(outcome.previous))
}
