import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { execFileNoThrow } from '../../../platform/processes/execFileNoThrow.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { isExecutablePath } from '../../../platform/host-os/programs.js'
import { spawnableSpellings } from '../../../platform/processes/which.js'
import { gdbInstallHintWords } from '../../../platform/host-os/words.js'

export const GDB_DAP_MIN_MAJOR = 14

interface GdbProbe {
  viable: boolean
  version?: string
  reason?: string
}

let gdbProbeCache: { at: number; key: string; result: GdbProbe } | null = null
let gdbProbeRun: { key: string; work: Promise<GdbProbe> } | null = null
const GDB_PROBE_TTL_MS = 30_000

function searchWorld(): string {
  return JSON.stringify([process.cwd(), hostEnv().PATH ?? '', process.platform])
}

export function adapterProgramSearch(available: (file: string) => boolean = isExecutablePath) {
  let world: string | undefined
  const paths = new Map<string, string | undefined>()
  function find(name: string, read: 'live' | 'memo'): string | undefined {
    const next = searchWorld()
    if (world !== next) {
      paths.clear()
      world = next
    }
    if (read === 'memo' && paths.has(name)) return paths.get(name)
    const spellings = spawnableSpellings(name)
    for (const dir of (hostEnv().PATH ?? '').split(path.delimiter).filter(Boolean)) {
      for (const spelling of spellings) {
        const candidate = path.join(dir, spelling)
        if (!available(candidate)) continue
        paths.set(name, candidate)
        return candidate
      }
    }
    paths.set(name, undefined)
    return undefined
  }
  return { find, refresh: () => paths.clear() }
}

export const adapterPrograms = adapterProgramSearch()

const NATIVE_ADAPTER_KEYS = new Set(['lldb', 'gdb', 'codelldb'])
let darwinDebuggerAuthMemo: string | null | undefined

function devToolsSecurityStatus(): string | null {
  if (process.platform !== 'darwin') return null
  if (darwinDebuggerAuthMemo !== undefined) return darwinDebuggerAuthMemo
  try {
    const status = spawnSync('DevToolsSecurity', ['-status'], {
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 3_000,
      windowsHide: true,
      env: subprocessEnv(),
    })
    darwinDebuggerAuthMemo = `${status.stdout ?? ''}${status.stderr ?? ''}`
  } catch {
    darwinDebuggerAuthMemo = null
  }
  return darwinDebuggerAuthMemo
}

async function devToolsSecurityStatusAsync(signal?: AbortSignal): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  if (darwinDebuggerAuthMemo !== undefined) return darwinDebuggerAuthMemo
  if (signal?.aborted) return null
  const r = await execFileNoThrow('DevToolsSecurity', ['-status'], {
    timeout: 3_000,
    env: subprocessEnv(),
    ...(signal !== undefined ? { abortSignal: signal, killSignal: 'SIGKILL' as const } : {}),
  })
  if (signal?.aborted) return null
  darwinDebuggerAuthMemo = r.code === 0 || r.stdout !== '' || r.stderr !== '' ? `${r.stdout}${r.stderr}` : null
  return darwinDebuggerAuthMemo
}

function authorisationHintFromText(text: string | null): string | null {
  return text !== null && /disabled/i.test(text)
    ? 'macOS debugger authorisation is off (DevToolsSecurity -status: disabled) — a native debugger blocks in task_for_pid until it is granted, and the grant lasts one boot; enable it durably with: sudo DevToolsSecurity -enable'
    : null
}

export function darwinDebuggerAuthorisationHint(status: () => string | null = devToolsSecurityStatus): string | null {
  return authorisationHintFromText(status())
}

export async function darwinDebuggerAuthorisationHintAsync(status?: () => string | null, signal?: AbortSignal): Promise<string | null> {
  return authorisationHintFromText(status ? status() : await devToolsSecurityStatusAsync(signal))
}

export function adapterSilenceMessage(base: string, adapterKey: string): string {
  if (!NATIVE_ADAPTER_KEYS.has(adapterKey)) return base
  const hint = darwinDebuggerAuthorisationHint()
  return hint === null ? base : `${base} — ${hint}`
}

interface LldbDapResolution {
  path: string
  source: 'path' | 'xcrun'
}

let xcrunLldbMemo: LldbDapResolution | null | undefined
let lldbDapProbeRun: Promise<LldbDapResolution | null> | null = null

function lldbDapOnPathLocal(read: 'live' | 'memo'): LldbDapResolution | null {
  const onPath = adapterPrograms.find('lldb-dap', read)
  return onPath ? { path: onPath, source: 'path' } : null
}

function lldbDapOfXcrun(status: number | null, stdout: string): LldbDapResolution | null {
  const found = stdout.trim()
  return status === 0 && found !== '' && existsSync(found) ? { path: found, source: 'xcrun' } : null
}

export function resolveLldbDap(): LldbDapResolution | null {
  const onPath = lldbDapOnPathLocal('live')
  if (onPath) return onPath
  if (xcrunLldbMemo !== undefined) return xcrunLldbMemo
  if (process.platform === 'darwin') {
    try {
      const r = spawnSync('xcrun', ['-f', 'lldb-dap'], {
        windowsHide: true,
        timeout: 5_000,
        encoding: 'utf8',
        env: { ...subprocessEnv() },
      })
      const found = lldbDapOfXcrun(r.status, r.stdout ?? '')
      if (found) {
        xcrunLldbMemo = found
        return xcrunLldbMemo
      }
    } catch (error) {
      passedOver(error)
    }
  }
  xcrunLldbMemo = null
  return xcrunLldbMemo
}

export function probeLldbDapAsync(signal?: AbortSignal): Promise<LldbDapResolution | null> {
  if (signal?.aborted) return Promise.resolve(null)
  const onPath = lldbDapOnPathLocal('live')
  if (onPath) return Promise.resolve(onPath)
  if (xcrunLldbMemo !== undefined) return Promise.resolve(xcrunLldbMemo)
  if (lldbDapProbeRun !== null && signal === undefined) return lldbDapProbeRun
  const work = (async (): Promise<LldbDapResolution | null> => {
    if (process.platform !== 'darwin') return null
    const r = await execFileNoThrow('xcrun', ['-f', 'lldb-dap'], { timeout: 5_000, useCwd: false, ...(signal !== undefined ? { abortSignal: signal, killSignal: 'SIGKILL' as const } : {}) })
    return lldbDapOfXcrun(r.code, r.stdout)
  })()
    .then(found => {
      if (!signal?.aborted && xcrunLldbMemo === undefined) xcrunLldbMemo = found
      return xcrunLldbMemo ?? null
    })
    .finally(() => {
      if (lldbDapProbeRun === work) lldbDapProbeRun = null
    })
  if (signal === undefined) lldbDapProbeRun = work
  return work
}

export function lldbDapFromMemo(): LldbDapResolution | null {
  return lldbDapOnPathLocal('memo') ?? xcrunLldbMemo ?? null
}

export function lldbDapProbePending(): boolean {
  return xcrunLldbMemo === undefined && process.platform === 'darwin' && lldbDapOnPathLocal('memo') === null
}

function gdbKey(bin: string | undefined): string {
  return JSON.stringify([searchWorld(), bin])
}

function gdbProbeFresh(key: string): GdbProbe | null {
  return gdbProbeCache && gdbProbeCache.key === key && Date.now() - gdbProbeCache.at < GDB_PROBE_TTL_MS ? gdbProbeCache.result : null
}

function gdbProbeOf(stdout: string, status: number | null, timedOut: boolean): GdbProbe {
  const firstLine = stdout.split('\n')[0] ?? ''
  const m = firstLine.match(/(\d+)\.(\d+)/)
  if (timedOut) {
    return { viable: false, reason: 'gdb --version timed out after 5s — the binary hangs; check the install' }
  }
  if (status !== 0 || !m || m[1] === undefined) {
    return { viable: false, reason: `gdb --version unparseable: ${firstLine.slice(0, 80) || `exit ${status ?? 'null'}`}` }
  }
  if (Number(m[1]) < GDB_DAP_MIN_MAJOR) {
    return {
      viable: false,
      version: m[0],
      reason: `gdb ${m[0]} predates the DAP interpreter — gdb ${GDB_DAP_MIN_MAJOR}+ provides -i=dap`,
    }
  }
  return { viable: true, version: m[0] }
}

export function probeGdbDap(): GdbProbe {
  const bin = adapterPrograms.find('gdb', 'live')
  const key = gdbKey(bin)
  const fresh = gdbProbeFresh(key)
  if (fresh !== null) return fresh
  let result: GdbProbe
  if (!bin) {
    result = { viable: false, reason: 'no gdb on PATH' }
  } else {
    try {
      const r = spawnSync(bin, ['--version'], { windowsHide: true, timeout: 5_000, encoding: 'utf8', env: { ...subprocessEnv() } })
      result = gdbProbeOf(r.stdout ?? '', r.status, (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
    } catch (e) {
      result = { viable: false, reason: `gdb probe failed: ${e instanceof Error ? e.message : String(e)}` }
    }
  }
  gdbProbeCache = { at: Date.now(), key, result }
  return result
}

export function probeGdbDapAsync(signal?: AbortSignal): Promise<GdbProbe> {
  const bin = adapterPrograms.find('gdb', 'live')
  const key = gdbKey(bin)
  const fresh = gdbProbeFresh(key)
  if (fresh !== null) return Promise.resolve(fresh)
  if (signal?.aborted) return Promise.resolve({ viable: false, reason: 'aborted' })
  if (gdbProbeRun?.key === key && signal === undefined) return gdbProbeRun.work
  const work = (async (): Promise<GdbProbe> => {
    if (!bin) return { viable: false, reason: 'no gdb on PATH' }
    const r = await execFileNoThrow(bin, ['--version'], { timeout: 5_000, useCwd: false, ...(signal !== undefined ? { abortSignal: signal, killSignal: 'SIGKILL' as const } : {}) })
    return gdbProbeOf(r.stdout, r.code, /timed out/i.test(r.error ?? ''))
  })()
    .then(result => {
      if (!signal?.aborted) gdbProbeCache = { at: Date.now(), key, result }
      return result
    })
    .finally(() => {
      if (gdbProbeRun?.work === work) gdbProbeRun = null
    })
  if (signal === undefined) gdbProbeRun = { key, work }
  return work
}

export function gdbProbeFromMemo(programs = adapterPrograms): GdbProbe {
  const bin = programs.find('gdb', 'memo')
  if (bin === undefined) return { viable: false, reason: 'no gdb on PATH' }
  const last = gdbProbeCache
  return last?.key === gdbKey(bin) ? last.result : { viable: false, reason: 'gdb --version has not answered yet' }
}

export function gdbProbePending(): boolean {
  const bin = adapterPrograms.find('gdb', 'memo')
  return bin !== undefined && gdbProbeCache?.key !== gdbKey(bin)
}

export function lldbDapInstallHint(platform: string = process.platform): string {
  switch (platform) {
    case 'darwin':
      return 'install the Xcode CommandLineTools (xcode-select --install) — they ship lldb-dap; older toolchains name it lldb-vscode'
    case 'win32':
      return 'install LLVM for Windows (winget install LLVM.LLVM, or the llvm.org installer) — its bin directory ships lldb-dap.exe (LLVM 18+); put it on PATH — or gdb 14+ from MSYS2 (pacman -S mingw-w64-ucrt-x86_64-gdb) for -i=dap'
    default:
      return 'install lldb from your distribution (apt install lldb · dnf install lldb) — the package ships lldb-dap (older releases name it lldb-vscode) — or gdb 14+ for -i=dap'
  }
}

export function netcoredbgInstallHint(platform: string = process.platform): string {
  return platform === 'darwin'
    ? 'brew install netcoredbg (or the Samsung/netcoredbg releases)'
    : 'download netcoredbg from github.com/Samsung/netcoredbg/releases (the Windows and Linux archives ship the netcoredbg binary) and put it on PATH'
}

export const KOTLIN_DEBUG_ADAPTER_HINT = 'download the kotlin-debug-adapter release (github.com/fwcd/kotlin-debug-adapter/releases) and put its bin directory on PATH'
export const ELIXIR_DEBUG_ADAPTER_BINARIES = ['elixir-ls-debugger', 'debug_adapter.sh', 'debug_adapter.bat'] as const
export function findElixirDebugAdapter(programs = adapterPrograms, read: 'live' | 'memo' = 'live'): { name: string; path: string } | null {
  for (const name of ELIXIR_DEBUG_ADAPTER_BINARIES) {
    const found = programs.find(name, read)
    if (found !== undefined) return { name, path: found }
  }
  return null
}
export function elixirDebugAdapterHint(platform: string = process.platform): string {
  if (platform === 'darwin') return 'brew install elixir-ls (ships elixir-ls-debugger) or unpack the elixir-ls release (debug_adapter.sh) onto PATH'
  return `unpack the elixir-ls release (github.com/elixir-lsp/elixir-ls/releases) and put its folder (${platform === 'win32' ? 'debug_adapter.bat' : 'debug_adapter.sh'}) on PATH`
}

export function gdbInstallHint(platform: string = process.platform): string {
  return gdbInstallHintWords(platform)
}
