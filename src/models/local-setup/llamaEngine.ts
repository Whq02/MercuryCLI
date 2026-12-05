import { createHash } from 'node:crypto'
import { constants, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import { executableName } from '../../platform/host-os/programs.js'
import { compareGgufWithEngine } from '../hosting/ggufHeader.js'
import { bytesWords } from '../hosting/bank.js'
import { LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS, LLAMACPP_RUNTIME_BIN } from '../tensorfold/adapter/identity.js'
import type { GgufHeader } from './ggufFit.js'
import { resolveSetupIo } from './setupIo.js'
import type { SetupIo } from './setupTypes.js'

export interface LlamaEngine { path: string; where: 'named' | 'mercury' | 'path' | 'homebrew'; build?: number; commit?: string; flags: ReadonlySet<string> }
type LlamaVerdict = ReturnType<typeof compareGgufWithEngine>
interface LlamaJudged { engine: LlamaEngine; verdict: LlamaVerdict }
interface LlamaChoice { known?: LlamaJudged; unchecked: LlamaJudged[]; refused: LlamaJudged[] }
export interface LlamaReleaseAsset { name: string; url: string; bytes: number; sha256: string }
export interface LlamaFetched { engine: LlamaEngine; kept?: string }
export const LLAMA_ENGINE_WHERE_WORDS: Readonly<Record<LlamaEngine['where'], string>> = { named: 'the llama-server you named', mercury: "Mercury's own folder", path: 'PATH', homebrew: 'Homebrew' }
export const LLAMA_SLEEP_FLAG = '--sleep-idle-seconds'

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

async function readLlamaEngine(path: string, where: LlamaEngine['where'], seam: SetupIo & { serverArgs?: string[] } = {}): Promise<LlamaEngine | undefined> {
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
  if (said.build === undefined && said.commit === undefined) return undefined
  const help = await io.exec(path, [...(seam.serverArgs ?? []), '--help'], { timeoutMs: 15_000 })
  const engine: LlamaEngine = { path, where, ...said, flags: llamaFlagsOf(help.stdout + '\n' + help.stderr) }
  read.set(key, engine)
  return engine
}

export async function nameLlamaServer(path: string, seam: SetupIo = {}): Promise<LlamaEngine> {
  const io = resolveSetupIo(seam)
  const file = path.trim()
  if (file === '' || !io.exists(file)) throw new Error(`No file at ${file || 'that path'}: type the full path of a llama-server, such as /opt/llama.cpp/build/bin/llama-server.`)
  const engine = await readLlamaEngine(file, 'named', seam)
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
  const built = join(io.home, ...LLAMACPP_RUNTIME_BIN, executableName('llama-server', io.platform))
  if (io.exists(built)) add(built, 'mercury')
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

export function llamaPinLoads(headers: readonly GgufHeader[]): boolean {
  return compareGgufWithEngine(headers, Number(LLAMACPP_RELEASE.build.slice(1))).state === 'known'
}

export function llamaEngineFor(engines: readonly LlamaEngine[], headers: readonly GgufHeader[]): LlamaChoice {
  const judged: LlamaJudged[] = engines.map(engine => ({ engine, verdict: engine.build === undefined ? { state: 'unchecked', words: `not checked: this llama-server says its commit (${engine.commit}) but not its build` } : compareGgufWithEngine(headers, engine.build) }))
  const known = judged.find(row => row.verdict.state === 'known')
  return { ...(known !== undefined ? { known } : {}), unchecked: judged.filter(row => row.verdict.state === 'unchecked'), refused: judged.filter(row => row.verdict.state === 'unknown') }
}

export function llamaEngineWords(engine: LlamaEngine): string {
  return `llama.cpp ${engine.build !== undefined ? 'b' + engine.build : engine.commit !== undefined ? engine.commit.slice(0, 7) : 'of unknown build'} (${LLAMA_ENGINE_WHERE_WORDS[engine.where]})${engine.flags.has(LLAMA_SLEEP_FLAG) ? '' : ' · does not sleep when idle'}`
}

export function llamaReleaseAsset(platform: NodeJS.Platform, arch: string): LlamaReleaseAsset | undefined {
  const key = `${platform}-${arch}`
  return Object.hasOwn(LLAMACPP_RELEASE_ASSETS, key) ? LLAMACPP_RELEASE_ASSETS[key as keyof typeof LLAMACPP_RELEASE_ASSETS] : undefined
}

const llamaFetchSource = (asset: LlamaReleaseAsset, home: string): string => `from github.com/ggml-org/llama.cpp · sha256 ${asset.sha256.slice(0, 12)}… · into ${join(home, ...LLAMACPP_RUNTIME_BIN)}`

export function llamaFetchWords(asset: LlamaReleaseAsset, home: string): string {
  return `fetches ${asset.name} (${bytesWords(asset.bytes)}) ${llamaFetchSource(asset, home)}`
}

const keptDay = (ms: number): string => {
  const at = new Date(ms)
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

async function keptLlamaServer(seam: SetupIo): Promise<{ server: string; kept: string; already: boolean } | undefined> {
  const io = resolveSetupIo(seam)
  const bin = join(io.home, ...LLAMACPP_RUNTIME_BIN)
  const server = join(bin, executableName('llama-server', io.platform))
  const stat = statSync(server, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile()) return undefined
  const said = await readLlamaEngine(server, 'mercury', { ...seam, serverArgs: [] })
  const tag = said === undefined ? keptDay(stat.mtimeMs) : [said.build !== undefined ? `b${said.build}` : '', said.commit?.slice(0, 7) ?? ''].filter(Boolean).join('-')
  const bytes = readFileSync(server)
  for (let copy = 1; ; copy++) {
    const kept = join(bin, executableName(`llama-server.${tag}${copy > 1 ? `-${copy}` : ''}`, io.platform))
    if (statSync(kept, { throwIfNoEntry: false }) === undefined) return { server, kept, already: false }
    if (readFileSync(kept).equals(bytes)) return { server, kept, already: true }
  }
}

export async function llamaFetchChoice(asset: LlamaReleaseAsset, seam: SetupIo): Promise<{ words: string; note: string }> {
  const keep = await keptLlamaServer(seam)
  return { words: `fetch llama.cpp ${LLAMACPP_RELEASE.build} (${bytesWords(asset.bytes)}) to Mercury's own folder`, note: `${asset.name} ${llamaFetchSource(asset, resolveSetupIo(seam).home)}${keep !== undefined ? ` · the llama-server there is kept as ${basename(keep.kept)}` : ''}` }
}

export async function fetchLlamaRelease(asset: LlamaReleaseAsset, seam: SetupIo & { onLine?: (line: string) => void } = {}): Promise<LlamaFetched> {
  const io = resolveSetupIo(seam)
  const say = seam.onLine ?? (() => {})
  const bin = join(io.home, ...LLAMACPP_RUNTIME_BIN)
  const nothing = 'nothing was installed; ↵ tries again, or name a llama-server'
  let response: Response
  try {
    response = await io.fetchImpl(asset.url, { ...(io.signal !== undefined ? { signal: io.signal } : {}) })
  } catch (error) {
    io.signal?.throwIfAborted()
    throw new Error(`${asset.name} did not download (${errorMessage(error)}): ${nothing}`)
  }
  if (!response.ok || response.body === null) throw new Error(`${asset.url} answered ${response.status}: ${nothing}`)
  const parts: Uint8Array[] = []
  const reader = response.body.getReader()
  let got = 0
  let said = 0
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    parts.push(read.value)
    got += read.value.length
    if (got - said >= 1_000_000 || got === asset.bytes) {
      said = got
      say(`downloading ${bytesWords(got)} of ${bytesWords(asset.bytes)}`)
    }
  }
  const bytes = Buffer.concat(parts)
  if (bytes.length !== asset.bytes) throw new Error(`${asset.name} is ${bytes.length} bytes, not the ${asset.bytes} its release publishes: ${nothing}`)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== asset.sha256) throw new Error(`${asset.name} does not match its published sha256 (${digest.slice(0, 12)}… for ${asset.sha256.slice(0, 12)}…): ${nothing}`)
  say(`sha256 verified · ${asset.sha256.slice(0, 12)}…`)
  const keep = await keptLlamaServer(seam)
  if (keep !== undefined && !keep.already) {
    try {
      copyFileSync(keep.server, keep.kept, constants.COPYFILE_EXCL)
    } catch (error) {
      throw new Error(`The llama-server in ${bin} could not be kept as ${basename(keep.kept)} (${errorMessage(error)}): ${nothing}`)
    }
  }
  mkdirSync(bin, { recursive: true })
  if (asset.name.endsWith('.zip')) {
    const { unzipFile } = await import('../../platform/archive/zip.js')
    for (const [name, data] of Object.entries(await unzipFile(bytes))) if (!name.endsWith('/') && basename(name) !== '') writeFileSync(join(bin, basename(name)), data)
  } else {
    const archive = join(bin, asset.name)
    writeFileSync(archive, bytes)
    try {
      const unpacked = await io.exec('tar', ['-xzf', archive, '-C', bin, '--strip-components=1'], { timeoutMs: 120_000 })
      if (unpacked.rc !== 0) throw new Error(`tar could not unpack ${asset.name} (${unpacked.lastLine}): ${nothing}`)
    } finally { rmSync(archive, { force: true }) }
  }
  const engine = await readLlamaEngine(join(bin, executableName('llama-server', io.platform)), 'mercury', seam)
  if (engine === undefined) throw new Error(`${asset.name} was unpacked into ${bin}, but its llama-server did not answer --version: name a llama-server instead`)
  say(`unpacked into ${bin} · ${llamaEngineWords(engine)}`)
  return { engine, ...(keep !== undefined ? { kept: basename(keep.kept) } : {}) }
}
