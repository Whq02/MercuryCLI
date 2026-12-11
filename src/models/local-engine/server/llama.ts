import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, copyFileSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { ENGINE_USER_AGENT, LLAMACPP_BUILD_FLOOR, LLAMACPP_RELEASE, LLAMACPP_RUNTIME_BIN, LLAMACPP_RUNTIME_BIN_WIN32, executable, llamaReleaseFiles, llamaReleasePick, llamaStanding, type GraphicsDrivers, type LlamaGlibcShort, type LlamaReleaseAsset, type LlamaReleaseFile, type LlamaReleasePick } from './identity.js'
import type { EngineGpu } from './models.js'
import { discreteGpuRoomBytes } from '../../local-fit/index.js'
import { sha256OfFile } from './pull.js'
import { readGlibcVersion, readGraphicsDrivers } from '../../local-server/acceleratorTruth.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { localAppDataFolders } from '../../../platform/host-os/paths.js'
import { envPathDirs, executableName } from '../../../platform/host-os/programs.js'
import { killChildOnAbort } from '../../../platform/processes/processGroup.js'

type LlamaIo = {
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  home?: string
  exists?: (path: string) => boolean
  drivers?: () => Promise<GraphicsDrivers>
  glibc?: () => Promise<string | undefined>
  signal?: AbortSignal
  onAsk?: (asked: string) => void
}

export type LlamaServerVersion = { version?: string; build?: string; commit?: string }

type LlamaServerFound = { binary: string } & LlamaServerVersion

export function llamaRuntimeBin(home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = hostEnv()): string {
  return llamaRuntimeBins(home, platform, env)[0]!
}

export function llamaRuntimeBins(home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = hostEnv()): string[] {
  return localAppDataFolders(home, LLAMACPP_RUNTIME_BIN, LLAMACPP_RUNTIME_BIN_WIN32, env, platform)
}

function llamaServerCandidates(io: LlamaIo = {}): string[] {
  const platform = io.platform ?? process.platform
  const env = io.env ?? hostEnv()
  const home = io.home ?? homedir()
  const name = executableName('llama-server', platform)
  const pathDirs = envPathDirs(env, platform)
  const dirs = [...llamaRuntimeBins(home, platform, env), ...pathDirs]
  return [...new Set(dirs.map(dir => join(dir, name)))]
}

export type LlamaRefusal = { binary: string; words: string; old: boolean }
type LlamaResolution = { found: true; binary: string; pinned: boolean; gpu?: EngineGpu } & LlamaServerVersion | { found: false; refused?: string; refusals?: readonly LlamaRefusal[] }

export function llamaRefusalWords(refusals: readonly LlamaRefusal[]): string {
  return `${refusals.map(row => row.words).join('; ')}${refusals.some(row => row.old) ? `; Mercury's engine needs llama.cpp b${LLAMACPP_BUILD_FLOOR} or newer` : ''}`
}
export type LlamaNeed = { flag: string; word?: string }

function llamaLacks(help: string, needs: readonly LlamaNeed[]): string[] {
  const lines = help.split(/\r?\n/)
  const names = (line: string, flag: string): boolean => new RegExp(`(^|[\\s,])${flag}([\\s,=]|$)`).test(line)
  return needs.flatMap(need => {
    const at = lines.findIndex(line => names(line, need.flag))
    if (at < 0) return [need.flag]
    if (need.word === undefined) return []
    const end = lines.findIndex((line, index) => index > at && /^\s*-/.test(line))
    return new RegExp(`\\b${need.word}\\b`).test(lines.slice(at, end < 0 ? undefined : end).join(' ')) ? [] : [`${need.flag} ${need.word}`]
  })
}

type LlamaStart = { code: number | null; failed?: string }

function runLlamaServer(binary: string, args: readonly string[], env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ said: string } & LlamaStart> {
  if (signal?.aborted) return Promise.resolve({ said: '', code: 1, failed: 'aborted' })
  return new Promise(resolve => {
    try {
      const child = execFile(binary, [...args], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1 << 22, windowsHide: true, env }, (error, stdout, stderr) => {
        const said = `${String(stdout)}\n${String(stderr)}`
        if (error === null) return resolve({ said, code: 0 })
        const line = String(stderr).trim().split('\n')[0]!
        const exit = (error as { code?: unknown }).code
        resolve({ said, code: typeof exit === 'number' ? exit : 1, ...(line !== '' ? { failed: line } : typeof exit === 'string' ? { failed: error.message } : {}) })
      })
      killChildOnAbort(child, signal)
    } catch (error) {
      resolve({ said: '', code: 1, failed: error instanceof Error ? error.message : String(error) })
    }
  })
}

const STATUS_DLL_NOT_FOUND = 3221225781

function notStartingWords(server: string, start: LlamaStart, asked: string, platform: NodeJS.Platform, retry = '/model again'): string {
  if (platform === 'win32' && (start.code === STATUS_DLL_NOT_FOUND || start.code === STATUS_DLL_NOT_FOUND - 2 ** 32)) return `${server} needs the Microsoft Visual C++ 2015-2022 x64 runtime (vc_redist.x64.exe from microsoft.com); install it, then ${retry}`
  return `${server} does not start on this machine (${start.failed ?? `${asked} exited ${start.code ?? 'without a code'}`})`
}

export async function resolveLlamaServer(io: LlamaIo & { needs: readonly LlamaNeed[]; backend?: 'auto' | 'cpu'; help?: (binary: string, env: NodeJS.ProcessEnv) => Promise<{ said: string } & LlamaStart> }): Promise<LlamaResolution> {
  const exists = io.exists ?? executable
  const env = io.env ?? hostEnv()
  const platform = io.platform ?? process.platform
  const signal = io.signal
  const askHelp = io.help ?? ((binary, childEnv) => runLlamaServer(binary, ['--help'], childEnv, signal))
  const runtimes = llamaRuntimeBins(io.home ?? homedir(), platform, env)
  const refusals: LlamaRefusal[] = []
  for (const binary of llamaServerCandidates(io).filter(exists)) {
    if (signal?.aborted) break
    io.onAsk?.(`${binary} --version`)
    const version = await readLlamaServerVersion(binary, env, signal)
    const standing = llamaStanding(version)
    if (standing === 'not-stated') io.onAsk?.(`${binary} --help`)
    const help = standing === 'not-stated' ? await askHelp(binary, env) : undefined
    const lacks = help === undefined ? [] : llamaLacks(help.said, io.needs)
    if (standing !== 'old' && lacks.length === 0) {
      if (io.backend !== 'cpu') io.onAsk?.(`${binary} --list-devices`)
      const gpu = io.backend === 'cpu' ? undefined : await readLlamaGpu(binary, env, signal)
      return { found: true, binary, pinned: runtimes.some(runtime => binary.startsWith(runtime)) && standing === 'pin', ...version, ...(gpu !== undefined ? { gpu } : {}) }
    }
    refusals.push({ binary, old: standing === 'old', words: standing === 'old' ? `${binary} is build ${version.build}` : help!.code !== 0 && lacks.length === io.needs.length ? notStartingWords(binary, help!, '--help', platform) : `${binary} does not take ${lacks.join(', ')}, which Mercury's engine passes` })
  }
  return { found: false, ...(refusals.length > 0 ? { refused: llamaRefusalWords(refusals), refusals } : {}) }
}

export function llamaGlibcWords(short: LlamaGlibcShort, release: string = `llama.cpp ${LLAMACPP_RELEASE.build}`): string {
  return `${release} needs glibc ${short.needs} on ${short.platform} ${short.arch} and this machine has ${short.has !== undefined ? `glibc ${short.has}` : 'none that getconf GNU_LIBC_VERSION names'}`
}

export function llamaNoFetchWords(pick: LlamaReleasePick, platform: NodeJS.Platform, arch: string): string {
  if (pick.short !== undefined) return `${llamaGlibcWords(pick.short)}; build llama-server from the tag ${LLAMACPP_RELEASE.build} and put it on PATH`
  return `llama.cpp publishes no build that Mercury installs on ${platform} ${arch}; put a llama-server on PATH (build ${LLAMACPP_BUILD_FLOOR} or newer)`
}

export async function namedLlamaServer(binary: string, env: NodeJS.ProcessEnv = hostEnv(), signal?: AbortSignal, backend: 'auto' | 'cpu' = 'auto'): Promise<Extract<LlamaResolution, { found: true }>> {
  const gpu = backend === 'cpu' ? undefined : await readLlamaGpu(binary, env, signal)
  return { found: true, binary, pinned: true, ...(await readLlamaServerVersion(binary, env, signal)), ...(gpu !== undefined ? { gpu } : {}) }
}

function parseLlamaServerVersion(text: string | undefined): LlamaServerVersion {
  const line = (text ?? '').split('\n').find(row => /version:/i.test(row)) ?? ''
  const version = /version:\s*([^\s(]+)/i.exec(line)?.[1]
  const build = /build\s+(\d+)/i.exec(line)?.[1] ?? /version:\s*(\d+)\s*\(/i.exec(line)?.[1]
  const commit = /commit\s+([0-9a-f]{7,40})/i.exec(line)?.[1] ?? /version:\s*\d+\s*\(([0-9a-f]{7,40})\)/i.exec(line)?.[1]
  return { ...(version !== undefined ? { version } : {}), ...(build !== undefined ? { build } : {}), ...(commit !== undefined ? { commit } : {}) }
}

function readLlamaServerVersion(binary: string, env: NodeJS.ProcessEnv = hostEnv(), signal?: AbortSignal): Promise<LlamaServerVersion> {
  if (signal?.aborted) return Promise.resolve({})
  return new Promise(resolve => {
    try {
      const child = execFile(binary, ['--version'], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1 << 20, windowsHide: true, env }, (_error, stdout, stderr) => resolve(parseLlamaServerVersion(`${String(stdout)}\n${String(stderr)}`)))
      killChildOnAbort(child, signal)
    } catch {
      resolve({})
    }
  })
}

const LLAMA_GPU_DEVICES: ReadonlyArray<readonly [RegExp, EngineGpu['backend']]> = [[/^MTL\d*$/, 'metal'], [/^CUDA\d*$/, 'cuda'], [/^Vulkan\d*$/, 'vulkan']]
const MIB = 1024 ** 2

export function llamaGpuOf(listing: string): EngineGpu | undefined {
  const devices = [...listing.matchAll(/^\s*(\w+):\s*(.+?)\s*\((\d+) MiB, (\d+) MiB free\)\s*$/gm)].map(([, id, name, total, free]) => ({ backend: LLAMA_GPU_DEVICES.find(([shape]) => shape.test(id!))?.[1], name: name!, totalBytes: Number(total) * MIB, freeBytes: Number(free) * MIB }))
  const backend = devices.find(device => device.backend !== undefined && device.totalBytes > 0)?.backend
  if (backend === undefined) return undefined
  const mine = devices.filter(device => device.backend === backend)
  const sum = (of: (device: (typeof mine)[number]) => number): number => mine.reduce((total, device) => total + of(device), 0)
  const usable = (device: (typeof mine)[number]): number => (backend === 'metal' ? device.totalBytes : discreteGpuRoomBytes(device.totalBytes, device.freeBytes))
  return { backend, name: mine[0]!.name, totalBytes: sum(device => device.totalBytes), usableBytes: sum(usable), freeBytes: sum(device => device.freeBytes) }
}

function readLlamaGpu(binary: string, env: NodeJS.ProcessEnv = hostEnv(), signal?: AbortSignal): Promise<EngineGpu | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  return new Promise(resolve => {
    try {
      const child = execFile(binary, ['--list-devices'], { encoding: 'utf8', timeout: 60_000, maxBuffer: 1 << 20, windowsHide: true, env }, (_error, stdout, stderr) => resolve(llamaGpuOf(`${String(stdout)}\n${String(stderr)}`)))
      killChildOnAbort(child, signal)
    } catch {
      resolve(undefined)
    }
  })
}

type LlamaFetchStep = { step: 'file'; file: LlamaReleaseFile } | { step: 'bytes'; got: number; of: number } | { step: 'verified'; file: LlamaReleaseFile }

type LlamaFetchIo = LlamaIo & {
  fetchImpl?: typeof fetch
  untar?: (archive: string, into: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>
  onStep?: (step: LlamaFetchStep) => void
  signal?: AbortSignal
}

type LlamaInstallIo = LlamaFetchIo & {
  asset?: LlamaReleaseAsset
  onLine?: (line: string) => void
  startCheck?: (binary: string, env: NodeJS.ProcessEnv) => Promise<LlamaStart>
}

export class LlamaInstallError extends Error {}

export function llamaServerStartsOutcome(start: LlamaStart, platform: NodeJS.Platform, retry?: string): string | undefined {
  return start.code === 0 ? undefined : notStartingWords(executableName('llama-server', platform), start, '--version', platform, retry)
}

function untarInto(archive: string, into: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise(resolve => {
    try {
      execFile('tar', ['-xzf', archive, '-C', into, '--strip-components=1'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 20, windowsHide: true, env }, (error, _stdout, stderr) => resolve(error === null ? undefined : String(stderr).trim().split('\n').pop() || error.message))
    } catch (error) {
      resolve(error instanceof Error ? error.message : String(error))
    }
  })
}

let machineDrivers: Promise<GraphicsDrivers> | undefined
let machineGlibc: Promise<string | undefined> | undefined

export async function pickLlamaRelease(io: LlamaIo = {}): Promise<LlamaReleasePick> {
  const platform = io.platform ?? process.platform
  const drivers = platform === 'darwin' ? {} : await (io.drivers?.() ?? (machineDrivers ??= readGraphicsDrivers()))
  const glibc = platform === 'linux' ? await (io.glibc?.() ?? (machineGlibc ??= readGlibcVersion())) : undefined
  return llamaReleasePick(platform, io.arch ?? process.arch, { drivers, ...(glibc !== undefined ? { glibc } : {}) })
}

const keptDay = (ms: number): string => {
  const at = new Date(ms)
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

export async function keptLlamaServer(io: LlamaIo = {}): Promise<{ server: string; kept: string; already: boolean } | undefined> {
  const platform = io.platform ?? process.platform
  const bin = llamaRuntimeBin(io.home ?? homedir(), platform, io.env ?? hostEnv())
  const server = join(bin, executableName('llama-server', platform))
  const stat = statSync(server, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile()) return undefined
  const said = await readLlamaServerVersion(server, io.env ?? hostEnv())
  const tag = [said.build !== undefined ? `b${said.build}` : '', said.commit?.slice(0, 7) ?? ''].filter(Boolean).join('-') || keptDay(stat.mtimeMs)
  const bytes = readFileSync(server)
  for (let copy = 1; ; copy++) {
    const kept = join(bin, executableName(`llama-server.${tag}${copy > 1 ? `-${copy}` : ''}`, platform))
    if (statSync(kept, { throwIfNoEntry: false }) === undefined) return { server, kept, already: false }
    if (readFileSync(kept).equals(bytes)) return { server, kept, already: true }
  }
}

export async function fetchLlamaRelease(asset: LlamaReleaseAsset, io: LlamaFetchIo = {}): Promise<{ binary: string; kept?: string; placed?: number }> {
  const platform = io.platform ?? process.platform
  const env = io.env ?? hostEnv()
  const fetchImpl = io.fetchImpl ?? fetch
  const step = io.onStep ?? (() => undefined)
  const bin = llamaRuntimeBin(io.home ?? homedir(), platform, env)
  const stage = `${join(bin, '..', '..')}.fetch-${process.pid}`
  const files = llamaReleaseFiles(asset)
  const of = files.reduce((sum, file) => sum + file.bytes, 0)
  let got = 0
  let said = 0
  try {
    for (const file of files) {
      step({ step: 'file', file })
      let response: Response
      try {
        response = await fetchImpl(file.url, { headers: { 'user-agent': ENGINE_USER_AGENT }, ...(io.signal !== undefined ? { signal: io.signal } : {}) })
      } catch (error) {
        io.signal?.throwIfAborted()
        throw new LlamaInstallError(`${file.name} did not download (${error instanceof Error ? error.message : String(error)})`)
      }
      if (!response.ok || response.body === null) throw new LlamaInstallError(`${file.url} answered ${response.status}`)
      mkdirSync(stage, { recursive: true })
      const hash = createHash('sha256')
      const part = openSync(join(stage, file.name), 'w')
      let size = 0
      try {
        const reader = response.body.getReader()
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
          writeSync(part, read.value)
          hash.update(read.value)
          size += read.value.length
          got += read.value.length
          if (got - said >= 1_000_000 || got === of) {
            said = got
            step({ step: 'bytes', got, of })
          }
        }
      } catch (error) {
        io.signal?.throwIfAborted()
        throw new LlamaInstallError(`${file.name} did not download (${error instanceof Error ? error.message : String(error)})`)
      } finally {
        closeSync(part)
      }
      if (size !== file.bytes) throw new LlamaInstallError(`${file.name} is ${size} bytes, not the ${file.bytes} its release publishes`)
      const digest = hash.digest('hex')
      if (digest !== file.sha256) throw new LlamaInstallError(`${file.name} does not match its published sha256 (${digest.slice(0, 12)}… for ${file.sha256.slice(0, 12)}…)`)
      step({ step: 'verified', file })
    }
    const keep = await keptLlamaServer(io)
    if (keep !== undefined && !keep.already) {
      try {
        copyFileSync(keep.server, keep.kept, constants.COPYFILE_EXCL)
      } catch (error) {
        throw new LlamaInstallError(`The llama-server in ${bin} could not be kept as ${basename(keep.kept)} (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    mkdirSync(bin, { recursive: true })
    let placed: number | undefined
    for (const file of files) {
      const archive = join(stage, file.name)
      const zipped = file.name.endsWith('.zip') ? readFileSync(archive) : undefined
      const reread = zipped !== undefined ? createHash('sha256').update(zipped).digest('hex') : await sha256OfFile(archive)
      if (reread !== file.sha256) throw new LlamaInstallError(`${file.name} changed on disk after its sha256 was verified (${reread.slice(0, 12)}… for ${file.sha256.slice(0, 12)}…)`)
      if (zipped !== undefined) {
        const { unzipFile } = await import('../../../platform/archive/zip.js')
        placed ??= 0
        const members = Object.entries(await unzipFile(zipped, { maxEntryBytes: 2048 * MIB, maxTotalBytes: 4096 * MIB })).filter(([name]) => !name.endsWith('/') && basename(name) !== '')
        const owners = new Map<string, string>()
        for (const [name] of members) {
          const landing = platform === 'linux' ? basename(name) : basename(name).toLowerCase()
          const earlier = owners.get(landing)
          if (earlier !== undefined) throw new LlamaInstallError(`${file.name} holds ${earlier} and ${name}, which would both land as ${basename(name)} in ${bin}; nothing from it was unpacked`)
          owners.set(landing, name)
        }
        for (const [name, data] of members) {
          writeFileSync(join(bin, basename(name)), data)
          placed += 1
        }
      } else {
        const failed = await (io.untar ?? untarInto)(archive, bin, env)
        if (failed !== undefined) throw new LlamaInstallError(`tar could not unpack ${file.name} (${failed})`)
      }
    }
    return { binary: join(bin, executableName('llama-server', platform)), ...(keep !== undefined ? { kept: basename(keep.kept) } : {}), ...(placed !== undefined ? { placed } : {}) }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

export async function installLlamaServer(io: LlamaInstallIo = {}): Promise<LlamaServerFound> {
  const platform = io.platform ?? process.platform
  const pick: LlamaReleasePick = io.asset !== undefined ? { asset: io.asset } : await pickLlamaRelease(io)
  if (pick.asset === undefined) throw new LlamaInstallError(llamaNoFetchWords(pick, platform, io.arch ?? process.arch))
  const asset = pick.asset
  const say = io.onLine ?? (() => undefined)
  const env = io.env ?? hostEnv()
  const megabytes = (bytes: number): string => (bytes / 1e6).toFixed(1)
  const onStep = (step: LlamaFetchStep): void => {
    if (step.step === 'file') say(`downloading ${step.file.name} (${megabytes(step.file.bytes)} MB) from ${step.file.url}`)
    else if (step.step === 'bytes') say(`downloading ${megabytes(step.got)} of ${megabytes(step.of)} MB`)
    else say(`sha256 verified · ${step.file.sha256.slice(0, 12)}…`)
  }
  const bin = llamaRuntimeBin(io.home ?? homedir(), platform, env)
  let fetched: Awaited<ReturnType<typeof fetchLlamaRelease>>
  try {
    fetched = await fetchLlamaRelease(asset, { ...io, onStep })
  } catch (error) {
    if (error instanceof LlamaInstallError) throw new LlamaInstallError(`${error.message}; nothing was installed`)
    throw error
  }
  const unpacked = fetched.placed === undefined ? 'unpacked' : `unpacked ${fetched.placed} files`
  if (!(io.exists ?? executable)(fetched.binary)) throw new LlamaInstallError(`${asset.name} held no ${basename(fetched.binary)}; ${unpacked} into ${bin}`)
  say(`${unpacked} into ${bin}`)
  const outcome = llamaServerStartsOutcome(await (io.startCheck ?? ((binary, childEnv) => runLlamaServer(binary, ['--version'], childEnv)))(fetched.binary, env), platform)
  if (outcome !== undefined) throw new LlamaInstallError(outcome)
  return { binary: fetched.binary, ...(await readLlamaServerVersion(fetched.binary, env)) }
}
