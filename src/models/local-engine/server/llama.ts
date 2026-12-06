import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { ENGINE_USER_AGENT, LLAMACPP_RELEASE, LLAMACPP_RUNTIME_BIN, executable, llamaReleaseAsset, type LlamaReleaseAsset } from './identity.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { envPathDirs, executableName } from '../../../platform/host-os/programs.js'

type LlamaIo = {
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  home?: string
  exists?: (path: string) => boolean
}

export type LlamaServerVersion = { version?: string; build?: string; commit?: string }

type LlamaServerFound = { binary: string } & LlamaServerVersion

export function llamaRuntimeBin(home: string = homedir()): string {
  return join(home, ...LLAMACPP_RUNTIME_BIN)
}

function llamaServerCandidates(io: LlamaIo = {}): string[] {
  const platform = io.platform ?? process.platform
  const env = io.env ?? hostEnv()
  const home = io.home ?? homedir()
  const name = executableName('llama-server', platform)
  const pathDirs = envPathDirs(env, platform)
  const dirs = [llamaRuntimeBin(home), ...pathDirs]
  return [...new Set(dirs.map(dir => join(dir, name)))]
}

const LLAMACPP_BUILD_FLOOR = 11829
const LLAMACPP_FLOOR_COMMIT = '184f6536024668e8908ab8c86033d56708e62b40'

type LlamaResolution = { found: true; binary: string; pinned: boolean } & LlamaServerVersion | { found: false; refused?: string }

export async function resolveLlamaServer(io: LlamaIo = {}): Promise<LlamaResolution> {
  const exists = io.exists ?? executable
  const env = io.env ?? hostEnv()
  const runtime = llamaRuntimeBin(io.home ?? homedir())
  const refusals: string[] = []
  for (const binary of llamaServerCandidates(io).filter(exists)) {
    const version = await readLlamaServerVersion(binary, env)
    const build = Number(version.build)
    const atPin = version.commit !== undefined && LLAMACPP_RELEASE.commit.startsWith(version.commit)
    const atFloor = (Number.isInteger(build) && build >= LLAMACPP_BUILD_FLOOR) || (version.commit !== undefined && LLAMACPP_FLOOR_COMMIT.startsWith(version.commit))
    if (atPin || atFloor) return { found: true, binary, pinned: binary.startsWith(runtime) && atPin, ...version }
    refusals.push(`${binary} is ${version.build !== undefined && version.build !== '1' ? `build ${version.build}` : version.commit !== undefined ? `commit ${version.commit}` : 'an unknown build'}`)
  }
  return { found: false, ...(refusals.length > 0 ? { refused: `${refusals.join('; ')}; Mercury's engine needs llama.cpp b${LLAMACPP_BUILD_FLOOR} or newer` } : {}) }
}

function parseLlamaServerVersion(text: string | undefined): LlamaServerVersion {
  const line = (text ?? '').split('\n').find(row => /version:/i.test(row)) ?? ''
  const version = /version:\s*([^\s(]+)/i.exec(line)?.[1]
  const build = /build\s+(\d+)/i.exec(line)?.[1]
  const commit = /commit\s+([0-9a-f]{7,40})/i.exec(line)?.[1]
  return { ...(version !== undefined ? { version } : {}), ...(build !== undefined ? { build } : {}), ...(commit !== undefined ? { commit } : {}) }
}

export function readLlamaServerVersion(binary: string, env: NodeJS.ProcessEnv = hostEnv()): Promise<LlamaServerVersion> {
  return new Promise(resolve => {
    try {
      execFile(binary, ['--version'], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1 << 20, windowsHide: true, env }, (_error, stdout, stderr) => resolve(parseLlamaServerVersion(`${String(stdout)}\n${String(stderr)}`)))
    } catch {
      resolve({})
    }
  })
}

type LlamaInstallIo = LlamaIo & {
  fetchImpl?: typeof fetch
  asset?: LlamaReleaseAsset
  untar?: (archive: string, into: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>
  onLine?: (line: string) => void
  signal?: AbortSignal
  startCheck?: (binary: string, env: NodeJS.ProcessEnv) => Promise<number | null>
}

export class LlamaInstallError extends Error {}

export const VC_REDIST_WORDS = 'llama-server.exe needs the Microsoft Visual C++ 2015-2022 x64 runtime (vc_redist.x64.exe from microsoft.com); install it, then /model again'
const STATUS_DLL_NOT_FOUND = 3221225781

export function llamaServerStartsOutcome(code: number | null, platform: NodeJS.Platform): string | undefined {
  if (code === 0) return undefined
  if (platform === 'win32' && (code === STATUS_DLL_NOT_FOUND || code === STATUS_DLL_NOT_FOUND - 2 ** 32)) return VC_REDIST_WORDS
  return `llama-server --version exited ${code ?? 'without a code'}`
}

function llamaServerExitCode(binary: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise(resolve => {
    try {
      execFile(binary, ['--version'], { encoding: 'utf8', timeout: 10_000, maxBuffer: 1 << 20, windowsHide: true, env }, error => resolve(error === null ? 0 : typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1))
    } catch {
      resolve(1)
    }
  })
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

export async function installLlamaServer(io: LlamaInstallIo = {}): Promise<LlamaServerFound> {
  const platform = io.platform ?? process.platform
  const arch = io.arch ?? process.arch
  const asset = io.asset ?? llamaReleaseAsset(platform, arch)
  if (asset === undefined) throw new LlamaInstallError(`Mercury installs llama.cpp on Windows x64 and Apple silicon; on ${platform} ${arch} put a llama-server on PATH (build ${LLAMACPP_BUILD_FLOOR} or newer)`)
  const fetchImpl = io.fetchImpl ?? fetch
  const say = io.onLine ?? (() => undefined)
  const env = io.env ?? hostEnv()
  say(`downloading ${asset.name} (${(asset.bytes / 1e6).toFixed(1)} MB) from ${asset.url}`)
  let response: Response
  try {
    response = await fetchImpl(asset.url, { headers: { 'user-agent': ENGINE_USER_AGENT }, ...(io.signal !== undefined ? { signal: io.signal } : {}) })
  } catch (error) {
    throw new LlamaInstallError(`the download did not answer: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new LlamaInstallError(`the download answered ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length !== asset.bytes) throw new LlamaInstallError(`${asset.name} is ${bytes.length} bytes, not the ${asset.bytes} Mercury measured; nothing was installed`)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== asset.sha256) throw new LlamaInstallError(`${asset.name} does not match the sha256 Mercury measured (${digest.slice(0, 12)}… instead of ${asset.sha256.slice(0, 12)}…); nothing was installed`)
  say(`sha256 verified · ${asset.sha256.slice(0, 12)}…`)
  const bin = llamaRuntimeBin(io.home ?? homedir())
  mkdirSync(bin, { recursive: true })
  const server = executableName('llama-server', platform)
  let placed: number | undefined
  if (asset.name.endsWith('.zip')) {
    const { unzipFile } = await import('../../../platform/archive/zip.js')
    placed = 0
    for (const [name, data] of Object.entries(await unzipFile(bytes))) {
      if (name.endsWith('/') || basename(name) === '') continue
      writeFileSync(join(bin, basename(name)), data)
      placed += 1
    }
  } else {
    const archive = join(bin, asset.name)
    writeFileSync(archive, bytes)
    try {
      const failed = await (io.untar ?? untarInto)(archive, bin, env)
      if (failed !== undefined) throw new LlamaInstallError(`tar could not unpack ${asset.name} (${failed}); nothing was installed`)
    } finally {
      rmSync(archive, { force: true })
    }
  }
  const binary = join(bin, server)
  const unpacked = placed === undefined ? 'unpacked' : `unpacked ${placed} files`
  if (!(io.exists ?? executable)(binary)) throw new LlamaInstallError(`${asset.name} held no ${server}; ${unpacked} into ${bin}`)
  say(`${unpacked} into ${bin}`)
  const outcome = llamaServerStartsOutcome(await (io.startCheck ?? llamaServerExitCode)(binary, env), platform)
  if (outcome !== undefined) throw new LlamaInstallError(outcome)
  return { binary, ...(await readLlamaServerVersion(binary, env)) }
}
