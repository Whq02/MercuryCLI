import { appendFileSync, existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { resolveExecutionProfile } from './executionProfile.ts'
import { configHomeIsReal } from './loginDriverGuard.ts'
import { resolveProofHome } from './proofHome.ts'

if (configHomeIsReal()) {
  delete process.env.MERCURY_CONFIG_DIR
  resolveProofHome([join(import.meta.dir, '..', '..')])
}

type CaptureDriver =
  | { kind: 'posix-pty'; python: string; tempRoot: string; engine: 'scripts/ui/vshot.py' }
  | { kind: 'windows-conpty'; python: string; tempRoot: string; engine: 'scripts/winreg' }
  | { kind: 'unavailable'; reason: string; remedy: string }

export type AvailableCaptureDriver = Exclude<CaptureDriver, { kind: 'unavailable' }>

const CAPTURE_ENGINE_ENTRY = {
  'posix-pty': 'scripts/ui/vshot.py',
  'windows-conpty': 'scripts/winreg/vshot-win.py',
} as const

export function captureEngineEntry(driver: AvailableCaptureDriver, repoRoot: string): string {
  return join(repoRoot, ...CAPTURE_ENGINE_ENTRY[driver.kind].split('/'))
}

export function resolveCaptureArgv0(
  name: string,
  driver: AvailableCaptureDriver,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (driver.kind !== 'windows-conpty') return name
  return findOnPath(name, env, 'win32') ?? name
}

export function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean)
  const exts =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext.toLowerCase())
      if (existsSync(candidate)) return candidate
      if (ext !== ext.toLowerCase()) {
        const upper = join(dir, name + ext)
        if (existsSync(upper)) return upper
      }
    }
  }
  return null
}

export function vshotBudgetScale(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.MERCURY_VSHOT_BUDGET_SCALE ?? '1')
  return Number.isFinite(n) && n > 0 ? n : 1
}

export function vshotBudgetMs(baseMs: number, env: NodeJS.ProcessEnv = process.env): number {
  return Math.round(baseMs * vshotBudgetScale(env))
}

export const WINDOWS_CAPTURE_PACKAGES = ['pywinpty', 'pyte'] as const

export function resolveCaptureDriver(
  opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): CaptureDriver {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const pin = (env.MERCURY_PYTHON ?? '').trim()
  if (platform === 'win32') {
    const python =
      (pin !== '' ? pin : null) ?? findOnPath('python', env, platform) ?? findOnPath('python3', env, platform)
    if (python === null) {
      return {
        kind: 'unavailable',
        reason: 'no Windows python found on PATH (PATHEXT probe: python/python3)',
        remedy:
          `install Python 3 or pin one (MERCURY_PYTHON=<path>); local capture then uses the ConPTY engine (scripts/winreg, requiring ${WINDOWS_CAPTURE_PACKAGES.join(' and ')}) — or use the hosted windows-ui workflow`,
      }
    }
    return { kind: 'windows-conpty', python, tempRoot: env.RUNNER_TEMP ?? env.TEMP ?? env.TMP ?? '.', engine: 'scripts/winreg' }
  }
  const python = pin !== '' ? pin : (existsSync('/usr/bin/python3') ? '/usr/bin/python3' : (findOnPath('python3', env, platform) ?? '/usr/bin/python3'))
  if (!existsSync(python)) {
    return {
      kind: 'unavailable',
      reason: `interpreter ${python} not found`,
      remedy: 'install Python 3 or pin one (MERCURY_PYTHON=<path>)',
    }
  }
  return { kind: 'posix-pty', python, tempRoot: '/tmp', engine: 'scripts/ui/vshot.py' }
}

export function captureDriverOrExit(driver: CaptureDriver = resolveCaptureDriver()): AvailableCaptureDriver {
  if (driver.kind !== 'unavailable') return driver
  console.error(`${driver.reason}: ${driver.remedy}`)
  process.exit(1)
}

type PosixPtyDriver = Extract<CaptureDriver, { kind: 'posix-pty' }>

function noPosixPtyWords(driver: CaptureDriver): string {
  return driver.kind === 'unavailable' ? driver.reason : `the ${driver.kind} driver serves vshot captures, not the pty drive`
}

function noPosixCaptureWords(driver: CaptureDriver): string {
  return driver.kind === 'unavailable' ? `${driver.reason} (${driver.remedy})` : `host uses ${driver.kind}, not POSIX scripts/ui/vshot.py`
}

export function ptyDriverPython(what: string, driver: CaptureDriver = resolveCaptureDriver()): string {
  if (driver.kind === 'posix-pty') return driver.python
  throw new Error(`${what} drives a POSIX pty through scripts/streaming/ptydrive.py and this host has no posix-pty capture driver (${noPosixPtyWords(driver)}); a proof that only drives the pty skips before setup through posixPtyDriverOrSkip`)
}

function sayProofSkip(left: 'whole' | 'part', proof: string, reason: string, opts?: { hostedFail?: boolean }): void {
  const line = `${proof} (${process.platform}): ${reason.replace(/\s*\n\s*/g, ' ')}`
  if (opts?.hostedFail && process.platform !== 'win32' && resolveExecutionProfile(join(import.meta.dir, '..', '..')).kind === 'hosted-gate') {
    console.error(`  [FAIL] the hosted gate cannot skip — ${line}`)
    process.exit(1)
  }
  console.log(`__SUITE_SKIPPED ${line}`)
  const note = process.env.MERCURY_SUITE_SKIP_NOTE
  if (note) appendFileSync(note, `${left}\t${line}\n`)
}

export function noteProofSkip(proof: string, reason: string, opts?: { hostedFail?: boolean }): void {
  sayProofSkip('part', proof, reason, opts)
}

export function skipProof(proof: string, reason: string, opts?: { hostedFail?: boolean }): never {
  sayProofSkip('whole', proof, reason, opts)
  process.exit(0)
}

export function posixPtyDriverOrSkip(proof: string, driver: CaptureDriver = resolveCaptureDriver()): PosixPtyDriver {
  if (driver.kind === 'posix-pty') return driver
  const why = `no posix-pty capture driver on this host (${noPosixPtyWords(driver)}) — the proof drives a POSIX pty through scripts/streaming/ptydrive.py`
  skipProof(proof, why, { hostedFail: true })
}

export function posixCaptureDriverOrSkip(proof: string, driver: CaptureDriver = resolveCaptureDriver()): PosixPtyDriver {
  if (driver.kind === 'posix-pty') return driver
  const why = `no posix-pty capture driver on this host (${noPosixCaptureWords(driver)}) — the proof drives scripts/ui/vshot.py`
  skipProof(proof, why, { hostedFail: true })
}

export function posixCaptureOrNoteSkip(proof: string, driver: CaptureDriver = resolveCaptureDriver()): PosixPtyDriver | null {
  if (driver.kind === 'posix-pty') return driver
  const why = `no posix-pty capture driver on this host (${noPosixCaptureWords(driver)}) — the interactive leg drives scripts/ui/vshot.py`
  noteProofSkip(proof, why, { hostedFail: true })
  return null
}
