import { readFileSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import { executableName, hostOsFamily } from '../../platform/host-os/programs.js'
import { compareGgufWithEngine } from '../hosting/ggufHeader.js'
import { bytesWords } from '../hosting/bank.js'
import { LLAMACPP_BUILD_FLOOR, LLAMACPP_RELEASE, llamaBuildStated, llamaCppWords, llamaReleaseFiles, llamaStanding, type LlamaReleaseAsset } from '../local-engine/server/identity.js'
import { fetchLlamaRelease, keptLlamaServer, llamaGpuOf, LlamaInstallError, llamaRuntimeBin, llamaRuntimeBins, llamaServerStartsOutcome } from '../local-engine/server/llama.js'
import type { EngineGpu } from '../local-engine/server/models.js'
import type { GgufHeader, GgufMachine } from './ggufFit.js'
import { ggufLazyOnCpu } from './ggufModels.js'
import { resolveSetupIo, type ResolvedSetupIo } from './setupIo.js'
import type { SetupIo } from './setupTypes.js'

export interface LlamaEngine { path: string; where: 'named' | 'mercury' | 'path' | 'homebrew'; build?: number; commit?: string; flags: ReadonlySet<string>; card?: EngineGpu; unstartable?: string }
type LlamaVerdict = ReturnType<typeof compareGgufWithEngine>
interface LlamaJudged { engine: LlamaEngine; verdict: LlamaVerdict }
interface LlamaChoice { known?: LlamaJudged; unchecked: LlamaJudged[]; refused: LlamaJudged[] }
export interface LlamaFetched { engine: LlamaEngine; kept?: string }
const LLAMA_ENGINE_WHERE_WORDS: Readonly<Record<LlamaEngine['where'], string>> = { named: 'the llama-server you named', mercury: "Mercury's own folder", path: 'PATH', homebrew: 'Homebrew' }
export const LLAMA_SLEEP_FLAG = '--sleep-idle-seconds'
const LLAMA_DEVICES_FLAG = '--list-devices'

const named = (): string => join(getMercuryHome(), 'local-setup', 'llama-server.json')

export function namedLlamaServer(): string | undefined {
  let raw: string
  try {
    raw = readFileSync(named(), 'utf8')
  } catch (error) {
    if (!isENOENT(error)) logError(new Error(`the named llama-server ${named()} could not be read: ${errorMessage(error)}`))
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    const path = typeof parsed === 'object' && parsed !== null ? (parsed as { path?: unknown }).path : undefined
    return typeof path === 'string' && path.trim() !== '' ? path : undefined
  } catch (error) {
    logError(new Error(`the named llama-server ${named()} could not be read: ${errorMessage(error)}`))
    return undefined
  }
}

function llamaBuildOf(text: string): { build?: number; commit?: string } {
  const build = /\bbuild (\d+)/.exec(text)?.[1] ?? /\bversion:\s*(\d+)\s*\(/.exec(text)?.[1]
  const commit = /\bcommit ([0-9a-f]{7,40})\b/.exec(text)?.[1] ?? /\bversion:\s*\d+\s*\(([0-9a-f]{7,40})\)/.exec(text)?.[1]
  return { ...(build !== undefined ? { build: Number(build) } : {}), ...(commit !== undefined ? { commit } : {}) }
}

function llamaFlagsOf(help: string): Set<string> {
  return new Set([...help.matchAll(/(?:^|[\s,])(--[a-z0-9][a-z0-9-]*)/gm)].map(match => match[1]!))
}

const read = new Map<string, LlamaEngine>()

async function readLlamaEngine(path: string, where: LlamaEngine['where'], seam: SetupIo & { serverArgs?: string[] } = {}, retry = 'look again'): Promise<LlamaEngine | undefined> {
  const io = resolveSetupIo(seam)
  let stamp = ''
  try {
    stamp = String(statSync(path).mtimeMs)
  } catch (error) {
    if (!isENOENT(error)) throw error
    if (!seam.serverArgs) return undefined
  }
  const key = path + '\0' + stamp + '\0' + (seam.serverArgs ?? []).join('\0')
  const known = read.get(key)
  if (known !== undefined) return { ...known, where }
  const version = await io.exec(path, [...(seam.serverArgs ?? []), '--version'], { timeoutMs: 15_000 })
  const said = llamaBuildOf(version.stdout + '\n' + version.stderr)
  if (said.build === undefined && said.commit === undefined) {
    const loader = version.stderr.trim().split('\n')[0]!
    const unstartable = llamaServerStartsOutcome({ code: version.rc, ...(loader !== '' ? { failed: loader } : {}) }, io.platform, retry)
    return unstartable === undefined ? undefined : { path, where, flags: new Set(), unstartable }
  }
  const help = await io.exec(path, [...(seam.serverArgs ?? []), '--help'], { timeoutMs: 15_000 })
  const flags = llamaFlagsOf(help.stdout + '\n' + help.stderr)
  const devices = hostOsFamily(io.platform) !== 'darwin' && flags.has(LLAMA_DEVICES_FLAG) ? await io.exec(path, [...(seam.serverArgs ?? []), LLAMA_DEVICES_FLAG], { timeoutMs: 15_000 }) : undefined
  const card = devices !== undefined ? llamaGpuOf(devices.stdout + '\n' + devices.stderr) : undefined
  const engine: LlamaEngine = { path, where, ...said, flags, ...(card !== undefined ? { card } : {}) }
  read.set(key, engine)
  return engine
}

export async function nameLlamaServer(path: string, seam: SetupIo = {}): Promise<LlamaEngine> {
  const io = resolveSetupIo(seam)
  const file = path.trim()
  if (file === '' || !io.exists(file)) throw new Error(`No file at ${file || 'that path'}: type the full path of a llama-server, such as /opt/llama.cpp/build/bin/llama-server.`)
  const engine = await readLlamaEngine(file, 'named', seam, 'name it again')
  if (engine?.unstartable !== undefined) throw new Error(`${file}: ${engine.unstartable}`)
  if (engine === undefined) throw new Error(`${file} did not answer --version as llama.cpp's llama-server does: name the llama-server of a llama.cpp build.`)
  publishAtomicSync(named(), JSON.stringify({ path: file }) + '\n', { mode: 0o600 })
  return engine
}

export function forgetLlamaServer(): void {
  rmSync(named(), { force: true })
}

export async function llamaServerPaths(seam: SetupIo & { serverCommand?: string } = {}): Promise<{ path: string; where: LlamaEngine['where'] }[]> {
  if (seam.serverCommand) return [{ path: seam.serverCommand, where: 'named' }]
  const io = resolveSetupIo(seam)
  const found: { path: string; where: LlamaEngine['where'] }[] = []
  const add = (path: string | undefined, where: LlamaEngine['where']): void => { if (path !== undefined && !found.some(row => row.path === path)) found.push({ path, where }) }
  const remembered = namedLlamaServer()
  if (remembered !== undefined && io.exists(remembered)) add(remembered, 'named')
  for (const bin of llamaRuntimeBins(io.home, io.platform, io.env)) {
    const built = join(bin, executableName('llama-server', io.platform))
    if (io.exists(built)) add(built, 'mercury')
  }
  add(await io.which('llama-server'), 'path')
  if (io.platform === 'darwin') for (const path of ['/opt/homebrew/bin/llama-server', '/usr/local/bin/llama-server']) if (io.exists(path)) add(path, 'homebrew')
  return found
}

export async function llamaEngineCandidates(seam: SetupIo & { serverCommand?: string; serverArgs?: string[] } = {}): Promise<LlamaEngine[]> {
  const found: LlamaEngine[] = []
  for (const { path, where } of await llamaServerPaths(seam)) {
    const engine = await readLlamaEngine(path, where, seam)
    if (engine !== undefined) found.push(engine)
  }
  return found
}

const LLAMA_PIN_BUILD = Number(LLAMACPP_RELEASE.build.slice(1))

export function llamaPinLoads(headers: readonly GgufHeader[]): boolean {
  return compareGgufWithEngine(headers, LLAMA_PIN_BUILD).state === 'known'
}

const llamaVersionOf = (engine: LlamaEngine): { build?: string; commit?: string } => ({ ...(engine.build !== undefined ? { build: String(engine.build) } : {}), ...(engine.commit !== undefined ? { commit: engine.commit } : {}) })

function llamaJudgedBuild(engine: LlamaEngine): number | undefined {
  const standing = llamaStanding(llamaVersionOf(engine))
  if (standing === 'pin') return LLAMA_PIN_BUILD
  if (engine.build !== undefined && llamaBuildStated(engine.build)) return engine.build
  return standing === 'floor' ? LLAMACPP_BUILD_FLOOR : engine.build
}

export function llamaEngineFor(engines: readonly LlamaEngine[], headers: readonly GgufHeader[]): LlamaChoice {
  const judgedAt = (engine: LlamaEngine): LlamaVerdict => {
    const build = llamaJudgedBuild(engine)
    return build === undefined ? { state: 'unchecked', words: `not checked: this llama-server says its commit (${engine.commit}) but not its build` } : compareGgufWithEngine(headers, build)
  }
  const judged: LlamaJudged[] = engines.map(engine => ({ engine, verdict: engine.unstartable !== undefined ? { state: 'unknown', words: engine.unstartable } : judgedAt(engine) }))
  const known = judged.find(row => row.verdict.state === 'known')
  return { ...(known !== undefined ? { known } : {}), unchecked: judged.filter(row => row.verdict.state === 'unchecked'), refused: judged.filter(row => row.verdict.state === 'unknown') }
}

export function llamaDevice(machine: GgufMachine, engine: LlamaEngine): GgufMachine
export function llamaDevice(machine: GgufMachine, engine: LlamaEngine | undefined): GgufMachine | undefined
export function llamaDevice(machine: GgufMachine, engine: LlamaEngine | undefined): GgufMachine | undefined {
  if (machine.system !== true) return machine
  if (engine === undefined) return undefined
  return engine.card === undefined ? machine : { limitBytes: engine.card.usableBytes, source: `${engine.card.name}'s memory` }
}

export function llamaSizeLimit(machine: GgufMachine, engine: LlamaEngine | undefined, headers: readonly GgufHeader[]): number | undefined {
  const onCard = machine.system === true && engine?.card !== undefined
  return onCard && ggufLazyOnCpu(headers, engine.flags) ? undefined : llamaDevice(machine, engine)?.limitBytes
}

export function llamaEngineName(engine: LlamaEngine): string {
  return `${llamaCppWords(llamaVersionOf(engine))} (${LLAMA_ENGINE_WHERE_WORDS[engine.where]})`
}

export function llamaEngineWords(engine: LlamaEngine): string {
  return `${llamaEngineName(engine)}${engine.flags.has(LLAMA_SLEEP_FLAG) ? '' : ' · does not sleep when idle'}`
}

const llamaFetchSource = (asset: LlamaReleaseAsset, bin: string): string => `from github.com/ggml-org/llama.cpp · sha256 ${llamaReleaseFiles(asset).map(file => `${file.sha256.slice(0, 12)}…`).join(' and ')} · into ${bin}`
const llamaFetchBytes = (asset: LlamaReleaseAsset): number => llamaReleaseFiles(asset).reduce((sum, file) => sum + file.bytes, 0)
const llamaFetchNames = (asset: LlamaReleaseAsset): string => llamaReleaseFiles(asset).map(file => file.name).join(' and ')

export function llamaFetchWords(asset: LlamaReleaseAsset, io: Pick<ResolvedSetupIo, 'home' | 'platform' | 'env'>): string {
  return `fetches ${llamaFetchNames(asset)} (${bytesWords(llamaFetchBytes(asset))}) ${llamaFetchSource(asset, llamaRuntimeBin(io.home, io.platform, io.env))}`
}

export async function llamaFetchChoice(asset: LlamaReleaseAsset, seam: SetupIo): Promise<{ words: string; note: string }> {
  const io = resolveSetupIo(seam)
  const keep = await keptLlamaServer({ platform: io.platform, home: io.home, env: io.env })
  return { words: `fetch llama.cpp ${LLAMACPP_RELEASE.build} (${bytesWords(llamaFetchBytes(asset))}) to Mercury's own folder`, note: `${llamaFetchNames(asset)} ${llamaFetchSource(asset, llamaRuntimeBin(io.home, io.platform, io.env))}${keep !== undefined ? ` · the llama-server there is kept as ${basename(keep.kept)}` : ''}` }
}

export async function fetchLlamaEngine(asset: LlamaReleaseAsset, seam: SetupIo & { onLine?: (line: string) => void } = {}): Promise<LlamaFetched> {
  const io = resolveSetupIo(seam)
  const say = seam.onLine ?? (() => {})
  const bin = llamaRuntimeBin(io.home, io.platform, io.env)
  let fetched: Awaited<ReturnType<typeof fetchLlamaRelease>>
  try {
    fetched = await fetchLlamaRelease(asset, {
      platform: io.platform,
      home: io.home,
      env: io.env,
      fetchImpl: io.fetchImpl,
      ...(io.signal !== undefined ? { signal: io.signal } : {}),
      onStep: step => {
        if (step.step === 'bytes') say(`downloading ${bytesWords(step.got)} of ${bytesWords(step.of)}`)
        else if (step.step === 'verified') say(`sha256 verified · ${step.file.sha256.slice(0, 12)}…`)
      },
    })
  } catch (error) {
    if (error instanceof LlamaInstallError) throw new Error(`${error.message}: nothing was installed; ↵ tries again, or name a llama-server`)
    throw error
  }
  const engine = await readLlamaEngine(fetched.binary, 'mercury', seam)
  if (engine?.unstartable !== undefined) throw new Error(engine.unstartable)
  if (engine === undefined) throw new Error(`${asset.name} was unpacked into ${bin}, but its llama-server did not answer --version: name a llama-server instead`)
  say(`unpacked into ${bin} · ${llamaEngineWords(engine)}`)
  return { engine, ...(fetched.kept !== undefined ? { kept: fetched.kept } : {}) }
}
