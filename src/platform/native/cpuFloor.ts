import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { passedOver } from '../errors/passedOver.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { nativeOpenScript } from './open.js'
import type { NativePack } from './pack.js'

const CPU_FLOOR_X64 = ['avx2', 'fma', 'f16c'] as const

export function cpuFloorWords(arch: string = process.arch): string {
  if (arch === 'x64') return 'x86-64 with AVX2, FMA and F16C'
  if (arch === 'arm64') return 'arm64 (NEON)'
  return `${arch} baseline`
}

type CpuFloorRoad = 'architecture' | 'flags' | 'helper' | 'library'

export type CpuFloorProbe =
  | { state: 'met'; via: CpuFloorRoad }
  | { state: 'unmet'; via: CpuFloorRoad; missing: string[]; faulted?: boolean }
  | { state: 'unknown'; via: CpuFloorRoad; note: string }

export function cpuFloorRefusal(probe: Exclude<CpuFloorProbe, { state: 'met' }>, arch: string = process.arch): string {
  const floor = cpuFloorWords(arch)
  if (probe.state === 'unknown') return `the on-device transcriber is held back: ${probe.note} — it needs ${floor}, and whether this CPU has that could not be read`
  if (probe.faulted) return `this CPU cannot run the on-device transcriber: loading it in a helper process faulted — it needs ${floor}`
  return `this CPU lacks ${probe.missing.map(f => f.toUpperCase()).join(', ')} — the on-device transcriber needs ${floor}`
}

export function cpuFloorRoadWords(probe: CpuFloorProbe, arch: string = process.arch): string {
  const floor = cpuFloorWords(arch)
  if (probe.state !== 'met') return cpuFloorRefusal(probe, arch)
  if (probe.via === 'architecture') return `${floor} — met by the architecture`
  if (probe.via === 'flags') return `${floor} — met, from the operating system's flag list`
  if (probe.via === 'library') return `${floor} — met, read from the CPU by the native library`
  return `${floor} — met, checked by loading the pack once in a helper process at the first read`
}

function reportedCpuFlags(platform: string): Set<string> | null {
  try {
    if (platform === 'linux') {
      const info = readFileSync('/proc/cpuinfo', 'utf8')
      const line = info.split('\n').find(l => /^flags\s*:/.test(l))
      if (line === undefined) return null
      return new Set(line.replace(/^flags\s*:/, '').trim().toLowerCase().split(/\s+/))
    }
    if (platform === 'darwin') {
      const res = spawnSync('sysctl', ['-n', 'machdep.cpu.features', 'machdep.cpu.leaf7_features'], { encoding: 'utf8', timeout: 5_000, windowsHide: true, env: subprocessEnv() })
      if (res.status !== 0) return null
      return new Set(res.stdout.toLowerCase().split(/\s+/).filter(f => f !== ''))
    }
  } catch (error) {
    passedOver(error)
  }
  return null
}

const FLOOR_MARK = 'MERCURY_NATIVE_FLOOR '
const FLOOR_ERROR_MARK = 'MERCURY_NATIVE_FLOOR_ERROR '
const ILLEGAL_INSTRUCTION_STATUS = 0xc000001d
export const CPU_FLOOR_HELPER_TIMEOUT_MS = 10_000

interface CpuFloorHelperOptions {
  exe?: string
  timeoutMs?: number
}

interface HelperEnd {
  status: number | null
  signal: string | null
  stderr: string
}

export function helperFaulted(end: HelperEnd, parent: { platform: string; bun: boolean } = { platform: process.platform, bun: process.versions.bun !== undefined }): boolean {
  if (end.signal === 'SIGILL') return true
  if (end.status === ILLEGAL_INSTRUCTION_STATUS || end.status === ILLEGAL_INSTRUCTION_STATUS - 2 ** 32) return true
  if (parent.bun && parent.platform === 'win32' && end.status === ILLEGAL_INSTRUCTION_STATUS % 256) return true
  return end.signal !== null && /illegal instruction/i.test(end.stderr)
}

export function probeCpuFloorByLoad(file: string, pack: NativePack, opts: CpuFloorHelperOptions = {}): CpuFloorProbe {
  const exe = opts.exe ?? process.execPath
  const timeout = opts.timeoutMs ?? CPU_FLOOR_HELPER_TIMEOUT_MS
  const say = (mark: string, expr: string): string => `process.stdout.write(${JSON.stringify(mark)} + ${expr} + "\\n")`
  const firstLine = 'String(e && e.message || e).split("\\n")[0]'
  const script = [
    'let a',
    `try { a = ${nativeOpenScript(JSON.stringify(file))}[${JSON.stringify(pack)}] } catch (e) { ${say(FLOOR_ERROR_MARK, firstLine)}; process.exit(2) }`,
    `if (!a || typeof a.cpuFloor !== "function") { ${say(FLOOR_ERROR_MARK, '"the addon exports no cpuFloor()"')}; process.exit(2) }`,
    `try { ${say(FLOOR_MARK, 'JSON.stringify(a.cpuFloor())')} } catch (e) { ${say(FLOOR_ERROR_MARK, firstLine)}; process.exit(2) }`,
  ].join('; ')
  let res: ReturnType<typeof spawnSync>
  try {
    res = spawnSync(exe, ['-e', script], { encoding: 'utf8', timeout, windowsHide: true, env: subprocessEnv() })
  } catch (error) {
    return { state: 'unknown', via: 'helper', note: `the helper process could not start: ${error instanceof Error ? error.message : String(error)}` }
  }
  const out = String(res.stdout ?? '').split('\n').reverse()
  const line = out.find(l => l.startsWith(FLOOR_MARK))
  if (line !== undefined) {
    try {
      const answer = JSON.parse(line.slice(FLOOR_MARK.length)) as { met?: unknown; missing?: unknown }
      if (typeof answer.met === 'boolean' && Array.isArray(answer.missing)) {
        return answer.met ? { state: 'met', via: 'helper' } : { state: 'unmet', via: 'helper', missing: answer.missing.map(String) }
      }
    } catch (error) {
      passedOver(error)
    }
  }
  const said = out.find(l => l.startsWith(FLOOR_ERROR_MARK))
  if (said !== undefined) return { state: 'unknown', via: 'helper', note: `the helper process could not load the addon: ${said.slice(FLOOR_ERROR_MARK.length).slice(0, 200)}` }
  const stderr = String(res.stderr ?? '')
  if (helperFaulted({ status: res.status, signal: res.signal, stderr })) return { state: 'unmet', via: 'helper', missing: [], faulted: true }
  const code = (res.error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ETIMEDOUT') return { state: 'unknown', via: 'helper', note: `the helper process gave no answer within ${Math.round(timeout / 1000)}s` }
  if (res.error) return { state: 'unknown', via: 'helper', note: `the helper process could not start: ${res.error.message}` }
  const why = res.signal ? `signal ${res.signal}` : `exit ${String(res.status)}`
  const lines = stderr.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^Node\.js v\d/.test(l))
  const lastErr = lines.find(l => /\berror\b/i.test(l)) ?? lines.slice(-1)[0] ?? ''
  return { state: 'unknown', via: 'helper', note: `the helper process ended with ${why} before answering${lastErr ? ` (${lastErr.slice(0, 160)})` : ''}` }
}

export interface CpuFloorAnswer {
  met: boolean
  missing: string[]
}

function askLibrary(ask: () => CpuFloorAnswer): CpuFloorProbe {
  try {
    const answer = ask()
    return answer.met ? { state: 'met', via: 'library' } : { state: 'unmet', via: 'library', missing: answer.missing.map(String) }
  } catch (error) {
    return { state: 'unknown', via: 'library', note: `the native library could not answer: ${error instanceof Error ? error.message : String(error)}` }
  }
}

interface CpuFloorQuestion {
  file?: string | null
  pack?: NativePack
  ask?: () => CpuFloorAnswer
  arch?: string
  platform?: string
  helper?: CpuFloorHelperOptions
}

const probes = new Map<string, CpuFloorProbe>()
let seededProbe: CpuFloorProbe | null = null

export function probeCpuFloor(opts: CpuFloorQuestion = {}): CpuFloorProbe {
  if (seededProbe !== null) return seededProbe
  const arch = opts.arch ?? process.arch
  const platform = opts.platform ?? process.platform
  const file = opts.file ?? null
  const live = arch === process.arch && platform === process.platform && opts.helper === undefined
  const key = `${opts.ask === undefined ? 'helper' : 'library'} ${file ?? ''}`
  const known = live ? probes.get(key) : undefined
  if (known !== undefined) return known
  let probe: CpuFloorProbe
  if (arch !== 'x64') probe = { state: 'met', via: 'architecture' }
  else {
    const flags = reportedCpuFlags(platform)
    if (flags !== null) {
      const missing = CPU_FLOOR_X64.filter(f => !flags.has(f))
      probe = missing.length === 0 ? { state: 'met', via: 'flags' } : { state: 'unmet', via: 'flags', missing: [...missing] }
    } else if (opts.ask !== undefined) {
      probe = askLibrary(opts.ask)
    } else if (file !== null && opts.pack !== undefined) {
      probe = probeCpuFloorByLoad(file, opts.pack, opts.helper ?? {})
    } else {
      probe = { state: 'unknown', via: 'flags', note: platform === 'win32' ? 'Windows keeps no instruction-set list and no pack was given to load' : `${platform} reported no instruction-set flags and no pack was given to load` }
    }
  }
  if (live) probes.set(key, probe)
  return probe
}

export function seedCpuFloorProbeForTest(probe: CpuFloorProbe | null): void {
  seededProbe = probe
}

export function resetCpuFloorForTest(): void {
  probes.clear()
  seededProbe = null
}
