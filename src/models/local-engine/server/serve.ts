import { registerSyncExit } from '../../../platform/processes/syncExit.js'
import { formatSecondsShort } from '../../../platform/text/format.js'
import { execFile, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { totalmem } from 'node:os'
import { dirname } from 'node:path'
import { ggufPaths, hfCacheRoot, type GgufSource } from '../hfCache.js'
import { ggufLaunchFile } from './pull.js'
import { getProcessStartTokenAsync } from '../../../daemon/control/ownerWatch.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'
import { ENGINE_CHILD_PREFIX, ENGINE_FLAG, ENGINE_OWNER, ENGINE_PROMPT_CACHE_GIB, ENGINE_SERVED_BY, ENGINE_SPEAKER, ENGINE_VERSION, cpuModelWords, engineChildPidFile, llamaCppWords, llamaSeparatesToolTemplate } from './identity.js'
import { llamaNoFetchWords, namedLlamaServer, pickLlamaRelease, resolveLlamaServer, type LlamaNeed, type LlamaServerVersion } from './llama.js'
import { ENGINE_ADMISSION_SHARE, ENGINE_BACKEND_WORDS, ENGINE_CHECKPOINTS, GIB, engineCheckpointOf, engineDrafterOf, engineStartNeed, placeEngine, type EngineBackend, type EngineCheckpoint, type EngineDraft, type EngineGpu, type EngineKv, type EnginePlacement, type EngineSeat } from './models.js'
import { askLlamaProjection, keepLlamaProjection, llamaProjectionKey, llamaProjectionNeeds, llamaProjectionRefuses, llamaProjectionsFile, readLlamaProjections, type LlamaProjection } from './projection.js'
import { admitLocalEngineStart, readAvailableRamBytes, readStandInLocalMachine, spawnLocalEngineProcess, type LocalPlacement } from '../../local-fit/index.js'
import { pollUntil } from '../../../platform/async/deadline.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getMercuryHome } from '../../../platform/environment/envUtils.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { processQueryTool } from '../../../platform/host-os/processes.js'

type ServeArgs = { repo: string; name?: string; window: number; port: number; host: string; promptCacheGib: number; promptCacheExplicit?: boolean; apiKeyFile?: string; drainSeconds: number; backend: 'auto' | 'cpu'; kv?: EngineKv; drafter?: string }

type ServeIo = {
  env?: NodeJS.ProcessEnv
  home?: string
  platform?: NodeJS.Platform
  llamaServer?: string
  stderr?: (line: string) => void
  readyPollMs?: number
  ramBytes?: number
  glibc?: () => Promise<string | undefined>
}

const ENGINE_EFFORTS = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none'] as const
const DEFAULT_DRAIN_SECONDS = 20

export class ServeRefusal extends Error {
  constructor(message: string, public readonly code = 1) {
    super(message)
  }
}

export function parseServeArgs(argv: readonly string[]): ServeArgs {
  const repo = argv[0]
  if (repo === undefined || repo.startsWith('--')) throw new ServeRefusal('serve needs a model', 2)
  const out: ServeArgs = { repo, window: 32_768, port: 8080, host: '127.0.0.1', promptCacheGib: ENGINE_PROMPT_CACHE_GIB, drainSeconds: DEFAULT_DRAIN_SECONDS, backend: 'auto' }
  for (let at = 1; at < argv.length; at += 2) {
    const flag = argv[at]!
    const value = argv[at + 1]
    if (value === undefined) throw new ServeRefusal(`${flag} needs a value`, 2)
    switch (flag) {
      case '--name':
        out.name = value
        break
      case '--context':
        out.window = Number(value)
        break
      case '--port':
        out.port = Number(value)
        break
      case '--host':
        if (value !== '127.0.0.1') throw new ServeRefusal(`--host ${value}: Mercury's engine serves this machine only`, 2)
        out.host = value
        break
      case '--prompt-cache-gib':
        out.promptCacheGib = Number(value)
        out.promptCacheExplicit = true
        break
      case '--api-key-file':
        out.apiKeyFile = value
        break
      case '--drain-seconds':
        out.drainSeconds = Number(value)
        break
      case '--backend':
        if (value !== 'auto' && value !== 'cpu') throw new ServeRefusal('--backend is auto or cpu', 2)
        out.backend = value
        break
      case '--kv-cache':
        if (value !== 'f16' && value !== 'q8_0') throw new ServeRefusal('--kv-cache is f16 or q8_0', 2)
        out.kv = value
        break
      case '--drafter':
        out.drafter = value
        break
      default:
        throw new ServeRefusal(`unknown flag ${flag}`, 2)
    }
  }
  if (!Number.isInteger(out.window) || out.window <= 0) throw new ServeRefusal('--context needs a whole number of tokens', 2)
  if (!Number.isInteger(out.port) || out.port <= 0 || out.port > 65535) throw new ServeRefusal('--port needs a port from 1 to 65535', 2)
  if (!Number.isFinite(out.promptCacheGib) || out.promptCacheGib < 0) throw new ServeRefusal('--prompt-cache-gib needs a number of GiB', 2)
  if (!Number.isFinite(out.drainSeconds) || out.drainSeconds < 0) throw new ServeRefusal('--drain-seconds needs a number of seconds', 2)
  return out
}

const gib2 = (bytes: number): string => (bytes / GIB).toFixed(2)
const projectedWords = (window: number, seat: { needBytes: number; limitBytes: number }): string => `llama.cpp projects that one stream at a ${window}-token window needs ${gib2(seat.needBytes)} GiB of the ${gib2(seat.limitBytes)} GiB the GPU has`

function admission(
  point: EngineCheckpoint,
  window: number,
  promptCacheGib: number,
  ramBytes: number,
  gpu?: EngineGpu,
  llamaBuild?: number,
  projected?: (seat: EngineSeat) => LlamaProjection | undefined,
  availableRamBytes?: number,
  promptCacheExplicit?: boolean,
): Omit<EnginePlacement, 'fits'> & { line?: string } {
  const { fits, ...placed } = placeEngine({ ...point, promptCacheGib }, window, {
    cpuBytes: Math.round(ramBytes * ENGINE_ADMISSION_SHARE),
    ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
    ...(promptCacheExplicit === true ? { promptCacheExplicit: true } : {}),
    ...(gpu !== undefined ? { gpu } : {}),
    ...(llamaBuild !== undefined ? { llamaBuild } : {}),
    ...(projected !== undefined ? { projected } : {}),
  })
  if (fits) return placed
  if (placed.refused) return { ...placed, line: `${point.family}: ${projectedWords(window, placed)}; lower --context` }
  const left = Math.max(0, placed.limitBytes - (placed.needBytes - placed.parts.cache))
  return { ...placed, line: `${point.family}: one stream at a ${window}-token window takes ${gib2(placed.parts.cache)} GiB, more than the ${gib2(left)} GiB left under the load limit; lower --context` }
}

function readKeyFile(path: string): string[] {
  const keys = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => (line.includes(':') ? line.slice(line.indexOf(':') + 1).trim() : line))
    .filter(key => key !== '')
  if (keys.length === 0) throw new ServeRefusal(`${path} holds no key`, 2)
  return keys
}

type LlamaDraft = Pick<Extract<EngineDraft, { type: 'draft-mtp' }>, 'type' | 'depth'> | (Pick<Extract<EngineDraft, { type: 'draft-dflash2' }>, 'type' | 'depth'> & { file: string })
type LlamaServe = { model: string; name: string; window: number; port: number; promptCacheGib: number; backend: EngineBackend; placement?: LocalPlacement; fitTargetMib?: number; kv: EngineKv; draft?: LlamaDraft }

function llamaServerArgs(serve: LlamaServe): string[] {
  const placement: LocalPlacement = serve.placement ?? (serve.backend === 'cpu' ? 'cpu' : 'gpu')
  const draft =
    serve.draft === undefined || placement !== 'gpu'
      ? []
      : serve.draft.type === 'draft-mtp'
        ? ['--spec-type', serve.draft.type, '--spec-draft-n-max', String(serve.draft.depth), '--spec-draft-type-k', serve.kv, '--spec-draft-type-v', serve.kv]
        : ['-md', serve.draft.file, '--spec-type', serve.draft.type, '--spec-draft-n-max', String(serve.draft.depth)]
  const offload =
    placement === 'cpu'
      ? ['--device', 'none']
      : placement === 'gpu-cpu'
        ? ['--fit', 'on', '--fit-target', String(serve.fitTargetMib ?? 1024), '--fit-ctx', String(serve.window)]
        : ['--n-gpu-layers', 'all']
  return [
    '--model',
    serve.model,
    '--alias',
    serve.name,
    '--host',
    '127.0.0.1',
    '--port',
    String(serve.port),
    '--ctx-size',
    String(serve.window),
    '--parallel',
    '1',
    '--jinja',
    '--flash-attn',
    'on',
    '--cache-type-k',
    serve.kv,
    '--cache-type-v',
    serve.kv,
    ...draft,
    ...offload,
    '--cache-ram',
    String(Math.round(serve.promptCacheGib * 1024)),
    '--no-webui',
  ]
}

const ENGINE_LINE_WORDS: Readonly<Record<string, string>> = { '--flash-attn': 'on', '--n-gpu-layers': 'all', '--device': 'none' }
export const ENGINE_LINE_NEEDS: readonly LlamaNeed[] = [...new Set((['cpu', 'metal'] as const).flatMap(backend => llamaServerArgs({ model: '', name: '', window: 0, port: 0, promptCacheGib: 0, backend, kv: 'f16' }).filter(arg => arg.startsWith('--'))))].map(flag => ({ flag, ...(ENGINE_LINE_WORDS[flag] !== undefined ? { word: ENGINE_LINE_WORDS[flag]! } : {}) }))

type EngineLine = { name: string; window: number; promptCacheGib: number }
type EngineVerdictIo = { root: string; configHome: string; llama: { binary: string; build?: string; commit?: string }; deviceBytes: number }

export function engineVerdicts(io: EngineVerdictIo) {
  const file = llamaProjectionsFile(io.configHome)
  const kept = readLlamaProjections(file)
  const argsOf = (point: EngineCheckpoint, line: EngineLine, seat: EngineSeat, port = 0): string[] =>
    llamaServerArgs({
      model: ggufPaths(io.root, point.gguf).snapshotFile,
      ...line,
      port,
      backend: seat.backend,
      ...(seat.placement !== undefined ? { placement: seat.placement } : {}),
      ...(seat.fitTargetMib !== undefined ? { fitTargetMib: seat.fitTargetMib } : {}),
      kv: seat.kv,
      ...(seat.draft !== undefined ? { draft: seat.draft.type === 'draft-mtp' ? seat.draft : { ...seat.draft, file: ggufPaths(io.root, seat.draft.gguf).snapshotFile } } : {}),
    })
  const keyOf = (point: EngineCheckpoint, line: EngineLine, seat: EngineSeat): string | undefined =>
    llamaProjectionKey({ path: io.llama.binary, ...(io.llama.build !== undefined ? { build: io.llama.build } : {}), ...(io.llama.commit !== undefined ? { commit: io.llama.commit } : {}) }, io.deviceBytes, [ggufPaths(io.root, point.gguf).snapshotFile, ...(seat.draft?.type === 'draft-dflash2' ? [ggufPaths(io.root, seat.draft.gguf).snapshotFile] : [])], argsOf(point, line, seat))
  return {
    argsOf,
    said(point: EngineCheckpoint, line: EngineLine, seat: EngineSeat): LlamaProjection | undefined {
      const key = keyOf(point, line, seat)
      return key === undefined ? undefined : kept[key]
    },
    keep(point: EngineCheckpoint, line: EngineLine, seat: EngineSeat, projection: LlamaProjection): void {
      const key = keyOf(point, line, seat)
      if (key === undefined) return
      kept[key] = projection
      keepLlamaProjection(file, key, projection)
    },
  }
}

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function translateRequest(body: Rec): Rec {
  const effort = typeof body.reasoning_effort === 'string' ? body.reasoning_effort : undefined
  const out: Rec = { ...body }
  delete out.thinking_budget
  if (effort === undefined) return out
  const thinking = effort !== 'none'
  out.chat_template_kwargs = { ...(rec(body.chat_template_kwargs) ?? {}), enable_thinking: thinking }
  if (!thinking) delete out.reasoning_effort
  if (thinking && num(body.thinking_budget) !== undefined) out.thinking_budget_tokens = Math.max(1, Math.round(num(body.thinking_budget)!))
  return out
}

function translateReply(chunk: Rec): Rec {
  const usage = rec(chunk.usage)
  if (usage === undefined) return chunk
  const cached = num(rec(usage.prompt_tokens_details)?.cached_tokens) ?? num(rec(chunk.timings)?.cache_n)
  return { ...chunk, usage: { ...usage, prompt_tokens_details: { ...(rec(usage.prompt_tokens_details) ?? {}), cached_tokens: cached ?? 0 } } }
}

const USAGE_KEY = '"usage"'

function translateSseLine(line: string): string {
  if (!line.startsWith('data: ') || !line.includes(USAGE_KEY)) return `${line}\n`
  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice('data: '.length))
  } catch {
    return `${line}\n`
  }
  const chunk = rec(parsed)
  if (chunk === undefined) return `${line}\n`
  return `data: ${JSON.stringify(translateReply(chunk))}\n`
}

class SseTransformer {
  private rest = ''

  push(text: string): string {
    const whole = this.rest + text
    const end = whole.lastIndexOf('\n') + 1
    this.rest = whole.slice(end)
    const lines = whole.slice(0, end)
    return lines.includes(USAGE_KEY) ? lines.slice(0, -1).split('\n').map(translateSseLine).join('') : lines
  }

  flush(): string {
    const tail = this.rest
    this.rest = ''
    return tail === '' ? '' : translateSseLine(tail)
  }
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)), ...headers })
  response.end(text)
}

const REQUEST_BODY_MAX_BYTES = 64 * 1024 ** 2

class RequestTooLarge extends Error {}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    if (Number(request.headers['content-length']) > REQUEST_BODY_MAX_BYTES) {
      reject(new RequestTooLarge())
      return
    }
    let parts: Buffer[] | undefined = []
    let held = 0
    request.on('data', (chunk: Buffer) => {
      if (parts === undefined) return
      held += chunk.length
      if (held <= REQUEST_BODY_MAX_BYTES) {
        parts.push(chunk)
        return
      }
      parts = undefined
      reject(new RequestTooLarge())
    })
    request.on('end', () => {
      if (parts !== undefined) resolve(Buffer.concat(parts).toString('utf8'))
    })
    request.on('error', reject)
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => (port > 0 ? resolve(port) : reject(new Error('no free port'))))
    })
  })
}

function tasklistMemoryBytes(stdout: string): number | undefined {
  const line = stdout.split(/\r?\n/).map(row => row.trim()).filter(row => row !== '').pop() ?? ''
  const cell = /"([^"]*)"\s*$/.exec(line)?.[1] ?? line.split(',').pop() ?? ''
  const digits = cell.replace(/[^0-9]/g, '')
  return digits === '' ? undefined : Number(digits) * 1024
}

function rssBytes(pid: number, platform: NodeJS.Platform): Promise<number | undefined> {
  return new Promise(resolve => {
    const tool = processQueryTool(platform)
    const done = (stdout: string): void => {
      if (tool === 'tasklist') {
        resolve(tasklistMemoryBytes(stdout))
        return
      }
      const kib = Number(stdout.trim())
      resolve(Number.isFinite(kib) && kib > 0 ? kib * 1024 : undefined)
    }
    try {
      if (tool === 'tasklist') execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { env: subprocessEnv(), encoding: 'utf8', timeout: 3_000, windowsHide: true }, (error, stdout) => (error ? resolve(undefined) : done(String(stdout))))
      else execFile('ps', ['-o', 'rss=', '-p', String(pid)], { env: subprocessEnv(), encoding: 'utf8', timeout: 3_000, windowsHide: true }, (error, stdout) => (error ? resolve(undefined) : done(String(stdout))))
    } catch {
      resolve(undefined)
    }
  })
}

async function innerHealthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_500) })
    return response.status === 200
  } catch (error) {
    passedOver(error)
    return false
  }
}

async function innerProps(port: number): Promise<Rec | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(3_000) })
    return rec(await response.json())
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) if (!key.startsWith('LLAMA_ARG_') && key !== 'LLAMA_API_KEY') out[key] = value
  out.LLAMA_LOG_COLORS = '0'
  return out
}

function isLlamaServer(pid: number, platform: NodeJS.Platform): Promise<boolean> {
  return new Promise(resolve => {
    try {
      if (processQueryTool(platform) === 'tasklist') execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { env: subprocessEnv(), encoding: 'utf8', timeout: 3_000, windowsHide: true }, (error, stdout) => resolve(!error && /llama-server/i.test(String(stdout))))
      else execFile('ps', ['-o', 'command=', '-p', String(pid)], { env: subprocessEnv(), encoding: 'utf8', timeout: 3_000, windowsHide: true }, (error, stdout) => resolve(!error && /llama-server/.test(String(stdout))))
    } catch {
      resolve(false)
    }
  })
}

type ChildRecord = { pid: number; token: string }

function readChildRecords(port: number): ChildRecord[] {
  let lines: string[]
  try {
    lines = readFileSync(engineChildPidFile(port), 'utf8').split('\n')
  } catch (error) {
    if (isENOENT(error)) return []
    throw error
  }
  const records: ChildRecord[] = []
  for (let at = 0; at < lines.length; at += 2) {
    const pid = Number(lines[at]!.trim())
    if (Number.isInteger(pid) && pid > 0) records.push({ pid, token: (lines[at + 1] ?? '').trim() })
  }
  return records
}

function writeChildRecords(port: number, records: readonly ChildRecord[]): void {
  const file = engineChildPidFile(port)
  if (records.length === 0) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, records.map(record => `${record.pid}\n${record.token}\n`).join(''), { mode: 0o600 })
}

function forgetChildren(port: number, gone: (record: ChildRecord) => boolean): void {
  writeChildRecords(port, readChildRecords(port).filter(record => !gone(record)))
}

type StaleChildIo = { startToken?: (pid: number, like?: string | null) => Promise<string | null>; isLlamaServer?: (pid: number) => Promise<boolean> }

async function settleStaleChild(stale: ChildRecord, platform: NodeJS.Platform, io: StaleChildIo): Promise<'gone' | 'stopped' | 'unread'> {
  if (stale.pid === process.pid || stale.token === '') return 'gone'
  const live = await (io.startToken ?? getProcessStartTokenAsync)(stale.pid, stale.token)
  if (live === null) return 'unread'
  if (live !== stale.token) return 'gone'
  if (!(await (io.isLlamaServer ?? (pid => isLlamaServer(pid, platform)))(stale.pid))) return 'unread'
  try {
    process.kill(stale.pid)
  } catch (error) {
    passedOver(error)
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'gone' : 'unread'
  }
  return 'stopped'
}

export async function reapStaleChild(port: number, platform: NodeJS.Platform, say: (line: string) => void, io: StaleChildIo = {}): Promise<boolean> {
  const left = readChildRecords(port)
  if (left.length === 0) rmSync(engineChildPidFile(port), { force: true })
  let stopped = false
  for (const stale of left) {
    const settled = await settleStaleChild(stale, platform, io)
    if (settled === 'unread') continue
    forgetChildren(port, record => record.pid === stale.pid && record.token === stale.token)
    if (settled !== 'stopped') continue
    say(`[${ENGINE_SPEAKER}] stopped a llama-server left behind by an earlier serve on port ${port} (pid ${stale.pid})`)
    stopped = true
  }
  return stopped
}

async function rememberChild(port: number, pid: number, startToken: (pid: number) => Promise<string | null> = getProcessStartTokenAsync): Promise<void> {
  const token = (await startToken(pid)) ?? ''
  writeChildRecords(port, [{ pid, token }, ...readChildRecords(port).filter(record => record.pid !== pid)])
}

type FrontState = 'loading' | 'ready' | 'draining'

async function noLlamaHint(platform: NodeJS.Platform, io: ServeIo): Promise<string> {
  const pick = await pickLlamaRelease({ platform, ...(io.glibc !== undefined ? { glibc: io.glibc } : {}) })
  return pick.asset !== undefined ? '/model installs it' : llamaNoFetchWords(pick, platform, process.arch)
}

export async function runServe(args: ServeArgs, io: ServeIo = {}): Promise<number> {
  const env = io.env ?? hostEnv()
  const platform = io.platform ?? process.platform
  const say = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`))
  const refusal = (line: string): ServeRefusal => new ServeRefusal(`${ENGINE_SPEAKER}: ${line}`)
  const point = engineCheckpointOf(args.repo)
  if (point === undefined) throw refusal(`no backend for ${args.repo} on Mercury's engine; it serves ${ENGINE_CHECKPOINTS.map(row => row.repo).join(', ')}`)
  const root = hfCacheRoot(env, io.home)
  const placed = (repo: string, gguf: GgufSource): void => {
    let file: string | undefined
    try {
      file = ggufLaunchFile(root, gguf)
    } catch (error) {
      throw refusal(`${repo} is whole in the Hugging Face cache, but the path llama.cpp opens could not be made (${ggufPaths(root, gguf).snapshotFile}): ${error instanceof Error ? error.message : String(error)}`)
    }
    if (file === undefined) throw refusal(`${repo} is not in the Hugging Face cache; the engine does not download: run mercury ${ENGINE_FLAG} pull ${repo} first`)
  }
  placed(point.repo, point.gguf)
  const drafter = args.drafter === undefined ? undefined : engineDrafterOf(point, args.drafter)
  if (args.drafter !== undefined && drafter === undefined) throw refusal(`${args.drafter} is no drafter of ${point.repo} on Mercury's engine${point.drafters !== undefined ? `; it drafts with ${point.drafters.map(row => row.repo).join(', ')}` : ''}`)
  if (drafter !== undefined) placed(drafter.repo, drafter.gguf)
  if (args.kv !== undefined && !point.kvCache.includes(args.kv)) throw refusal(`--kv-cache ${args.kv}: ${point.repo} is served with ${point.kvCache.join(' or ')}`)
  const name = args.name ?? point.shortName
  const keys = args.apiKeyFile !== undefined ? readKeyFile(args.apiKeyFile) : undefined
  const cannotListen = (error: NodeJS.ErrnoException): ServeRefusal => new ServeRefusal(`${ENGINE_SPEAKER}: cannot listen on ${args.host}:${args.port} (${error.code === 'EADDRINUSE' ? 'AddressInUse' : (error.code ?? 'BindFailed')})`)
  let state: FrontState = 'loading'
  let inFlight = 0
  let child: ChildProcess | undefined
  let exitCode: number | undefined
  let holdsPort = false
  let stopping = false
  const asking = new AbortController()
  const stop = (signal: string): void => {
    if (stopping) return
    stopping = true
    state = 'draining'
    asking.abort()
    say(`shutting down (${signal}): draining: new requests get 503; ${inFlight} request(s) in progress may finish within ${args.drainSeconds} s`)
    const deadline = Date.now() + args.drainSeconds * 1000
    const finish = (): void => {
      const running = child
      if (running === undefined || running.exitCode !== null || running.signalCode !== null) {
        say('shutting down: drained')
        process.exit(exitCode ?? 0)
      }
      running.kill()
      const hard = startTimeout(() => running.kill('SIGKILL'), 3_000)
      running.once('exit', () => {
        stopTimeout(hard)
        say('shutting down: drained')
        process.exit(exitCode ?? 0)
      })
    }
    const tick = (): void => {
      if (inFlight <= 0 || Date.now() >= deadline) finish()
      else startTimeout(tick, 100)
    }
    tick()
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
  const started = new Set<number>()
  let recorded: Promise<void> = Promise.resolve()
  registerSyncExit(() => {
    const running = child !== undefined && child.exitCode === null && child.signalCode === null ? child : undefined
    running?.kill()
    if (holdsPort) forgetChildren(args.port, record => started.has(record.pid) && record.pid !== running?.pid)
  })
  const remember = (pid: number): Promise<void> => {
    started.add(pid)
    recorded = recorded
      .then(() => rememberChild(args.port, pid))
      .catch(error => {
        logForDebugging(`${ENGINE_SPEAKER}: could not record llama-server pid on port ${args.port}: ${error instanceof Error ? error.message : String(error)}`, { level: 'warn' })
      })
    return recorded
  }
  const forget = (pid: number): void => {
    recorded = recorded.then(() => {
      started.delete(pid)
      forgetChildren(args.port, record => record.pid === pid)
    })
  }
  const listening: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${args.host}:${args.port}`)
    const path = url.pathname
    response.setHeader('server', `Mercury-engine/${ENGINE_VERSION}`)
    if (request.method === 'GET' && (path === '/health' || path === '/')) {
      if (state === 'loading') return json(response, 503, { status: 'loading', ...(keys === undefined ? { model: name } : {}), served_by: ENGINE_SERVED_BY })
      if (state === 'draining') return json(response, 503, { status: 'draining', requests_in_progress: inFlight, served_by: ENGINE_SERVED_BY })
      if (keys !== undefined) return json(response, 200, { status: 'ok', served_by: ENGINE_SERVED_BY })
      if (child?.pid !== undefined && Date.now() - lastRss.at > 2_000) lastRss = { at: Date.now(), bytes: await rssBytes(child.pid, platform) }
      return json(response, 200, {
        status: 'ok',
        model: name,
        memory: { active: lastRss.bytes ?? 0 },
        version: ENGINE_VERSION,
        backend: fit.backend,
        placement: fit.placement,
        ...(offloadedLayers !== undefined ? { gpu_layers: offloadedLayers } : {}),
        ...(device !== undefined ? { device } : {}),
        served_by: ENGINE_SERVED_BY,
        pid: process.pid,
        engine: { name: 'llama.cpp', words: llamaCppWords(llama), ...llama, binary: llamaBinary },
      })
    }
    if (keys !== undefined && !keys.some(key => request.headers.authorization === `Bearer ${key}`)) {
      return json(response, 401, { error: { message: 'unauthorized: this server asks for a key', type: 'invalid_request_error', param: null, code: 'unauthorized' } })
    }
    if (state === 'loading') return json(response, 503, { error: { message: `${name} is still loading`, type: 'server_error', param: null, code: 'loading' } })
    if (request.method === 'GET' && path.endsWith('/models')) {
      return json(response, 200, { object: 'list', data: [{ id: name, object: 'model', created: Math.round(begun / 1000), owned_by: ENGINE_OWNER, served_by: ENGINE_SERVED_BY, context_length: served, ...(separateToolTemplate ? { separate_tool_template: true } : {}), reasoning: { default_enabled: true, supported_efforts: [...ENGINE_EFFORTS] } }] })
    }
    if (request.method === 'POST' && path.endsWith('/chat/completions')) {
      if (state === 'draining') return json(response, 503, { error: { message: 'the server is shutting down', type: 'server_error', param: null, code: 'draining' } })
      let body: Rec | undefined
      try {
        body = rec(JSON.parse(await readBody(request)))
      } catch (error) {
        if (error instanceof RequestTooLarge) {
          return json(response, 413, { error: { message: `the request body is larger than ${REQUEST_BODY_MAX_BYTES / 1024 ** 2} MiB`, type: 'invalid_request_error', param: null, code: 'request_too_large' } }, { connection: 'close' })
        }
        body = undefined
      }
      if (body === undefined) return json(response, 400, { error: { message: 'the request body is not a JSON object', type: 'invalid_request_error', param: null, code: 'invalid_json' } })
      const payload = JSON.stringify(translateRequest(body))
      inFlight += 1
      let settled = false
      const settle = (): void => {
        if (settled) return
        settled = true
        inFlight -= 1
      }
      const upstream = httpRequest({ host: '127.0.0.1', port: innerPort, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), accept: String(request.headers.accept ?? '*/*') } }, reply => {
        const streaming = String(reply.headers['content-type'] ?? '').includes('text/event-stream')
        if (streaming) {
          response.writeHead(reply.statusCode ?? 200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' })
          const transformer = new SseTransformer()
          reply.setEncoding('utf8')
          reply.on('data', (text: string) => {
            if (response.write(transformer.push(text))) return
            reply.pause()
            response.once('drain', () => reply.resume())
          })
          reply.on('end', () => {
            response.write(transformer.flush())
            response.end()
            settle()
          })
          reply.on('error', () => {
            response.end()
            settle()
          })
          return
        }
        const parts: Buffer[] = []
        reply.on('data', chunk => parts.push(chunk as Buffer))
        reply.on('end', () => {
          settle()
          const text = Buffer.concat(parts).toString('utf8')
          let parsed: Rec | undefined
          try {
            parsed = rec(JSON.parse(text))
          } catch {
            parsed = undefined
          }
          if (parsed === undefined) {
            response.writeHead(reply.statusCode ?? 502, { 'content-type': String(reply.headers['content-type'] ?? 'application/json') })
            response.end(text)
            return
          }
          json(response, reply.statusCode ?? 200, translateReply(parsed))
        })
        reply.on('error', () => {
          settle()
          response.end()
        })
      })
      upstream.on('close', settle)
      upstream.on('error', error => {
        settle()
        if (!response.headersSent) json(response, 502, { error: { message: `llama.cpp did not answer: ${error.message}`, type: 'server_error', param: null, code: 'upstream' } })
        else response.end()
      })
      let cut = false
      const dropped = (): void => {
        if (response.writableEnded || cut) return
        cut = true
        upstream.destroy()
        say(`[${ENGINE_SPEAKER}] the client dropped the reply; the request to llama.cpp was cut`)
      }
      response.on('close', dropped)
      request.socket.on('close', dropped)
      response.on('finish', () => request.socket.removeListener('close', dropped))
      upstream.end(payload)
      return
    }
    json(response, 404, { error: { message: `unknown path ${path}`, type: 'invalid_request_error', param: null, code: 'not_found' } })
  })

  await new Promise<void>((resolve, reject) => {
    listening.once('error', (error: NodeJS.ErrnoException) => reject(cannotListen(error)))
    listening.listen(args.port, '127.0.0.1', () => resolve())
  })
  holdsPort = true
  const unlisten = (error: unknown): never => {
    listening.close()
    holdsPort = false
    throw error
  }
  await reapStaleChild(args.port, platform, say)
  const resolved = await (async () => {
    const said = io.llamaServer !== undefined ? await namedLlamaServer(io.llamaServer, env, undefined, args.backend) : await resolveLlamaServer({ env, platform, needs: ENGINE_LINE_NEEDS, backend: args.backend, ...(io.home !== undefined ? { home: io.home } : {}) })
    if (!said.found) throw refusal(said.refused ?? `llama.cpp is not installed on this machine; ${await noLlamaHint(platform, io)}`)
    return said
  })().catch(unlisten)
  const llamaBinary = resolved.binary
  const gpu = resolved.gpu
  const build = Number(resolved.build)
  const line: EngineLine = { name, window: args.window, promptCacheGib: args.promptCacheGib }
  const verdicts = engineVerdicts({ root, configHome: getMercuryHome(), llama: { binary: llamaBinary, ...(resolved.build !== undefined ? { build: resolved.build } : {}), ...(resolved.commit !== undefined ? { commit: resolved.commit } : {}) }, deviceBytes: gpu?.usableBytes ?? 0 })
  let refusedOnGpu: LlamaProjection | undefined
  const projected = (seat: EngineSeat): LlamaProjection | undefined => {
    const said = verdicts.said(point, line, seat)
    if (said !== undefined && llamaProjectionRefuses(said)) refusedOnGpu = said
    return said
  }
  const availableRamBytes = await readAvailableRamBytes({ platform })
  const admit = (): ReturnType<typeof admission> =>
    admission(
      { ...point, ...(drafter !== undefined ? { draft: drafter } : {}), ...(args.kv !== undefined ? { kvCache: [args.kv] } : {}) },
      args.window,
      args.promptCacheGib,
      io.ramBytes ?? readStandInLocalMachine()?.ramBytes ?? totalmem(),
      gpu,
      Number.isInteger(build) ? build : undefined,
      projected,
      availableRamBytes,
      args.promptCacheExplicit,
    )
  const seated = async (): Promise<ReturnType<typeof admit>> => {
    let seat = admit()
    while (seat.line === undefined && seat.backend !== 'cpu' && projected(seat) === undefined) {
      const asked: number[] = []
      const projection = await askLlamaProjection(llamaBinary, verdicts.argsOf(point, line, seat), {
        env: childEnv(env),
        signal: asking.signal,
        onChild: pid => {
          asked.push(pid)
          void remember(pid)
        },
      })
      asked.forEach(forget)
      if (projection === undefined) break
      verdicts.keep(point, line, seat, projection)
      if (projected(seat) === undefined) break
      seat = admit()
    }
    if (seat.line !== undefined) throw refusal(seat.line)
    if (refusedOnGpu !== undefined && seat.backend === 'cpu') say(`[${ENGINE_SPEAKER}] ${projectedWords(args.window, llamaProjectionNeeds(refusedOnGpu))}: serving on the CPU`)
    if (drafter !== undefined && seat.draft === undefined) throw refusal(`--drafter drafts on a GPU with llama.cpp b${drafter.sinceBuild} or newer; this start is ${llamaCppWords(resolved)} on ${seat.backend === 'cpu' ? 'the CPU' : ENGINE_BACKEND_WORDS[seat.backend]}`)
    return seat
  }
  const fit = await seated().catch(unlisten)
  const gate = await (async () => {
    const verdict = await admitLocalEngineStart({ ...engineStartNeed({ ...fit, fits: true }), availableRamBytes })
    if (!verdict.ok) throw refusal(verdict.sentence)
    return verdict.pass
  })().catch(unlisten)
  const launchLine: EngineLine = { ...line, promptCacheGib: fit.promptCacheGib }
  const llama: LlamaServerVersion = { ...(resolved.version !== undefined ? { version: resolved.version } : {}), ...(resolved.build !== undefined ? { build: resolved.build } : {}), ...(resolved.commit !== undefined ? { commit: resolved.commit } : {}) }
  const device = fit.backend === 'cpu' ? cpuModelWords() : gpu?.name
  const innerPort = await freePort()
  const begun = Date.now()
  let lastRss: { at: number; bytes: number | undefined } = { at: 0, bytes: undefined }
  let lastChildLine = ''
  let offloadedLayers: { offloaded: number; total: number } | undefined
  let served = args.window
  let separateToolTemplate = false

  child = spawnLocalEngineProcess(gate, llamaBinary, verdicts.argsOf(point, launchLine, fit, innerPort), { env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const remembered = child.pid !== undefined ? remember(child.pid) : recorded
  const take = (chunk: Buffer | string): void => {
    for (const line of String(chunk).split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      lastChildLine = trimmed
      const layers = /offloaded (\d+)\/(\d+) layers to GPU/i.exec(trimmed)
      if (layers !== null) offloadedLayers = { offloaded: Number(layers[1]), total: Number(layers[2]) }
      say(`${ENGINE_CHILD_PREFIX}${trimmed}`)
    }
  }
  child.stdout?.on('data', take)
  child.stderr?.on('data', take)
  process.on('uncaughtException', error => {
    say(`${ENGINE_SPEAKER}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exit(1)
  })
  child.once('exit', (code, signal) => {
    if (stopping) return
    exitCode = code ?? 1
    say(`${ENGINE_SPEAKER}: llama.cpp exited${signal !== null ? ` on ${signal}` : ` ${code ?? ''}`}${lastChildLine !== '' ? ` · ${lastChildLine}` : ''}`)
    listening.close()
    process.exit(exitCode)
  })
  child.once('error', error => {
    if (stopping) return
    exitCode = 1
    say(`${ENGINE_SPEAKER}: llama.cpp could not start: ${error.message}`)
    listening.close()
    process.exit(1)
  })
  const poll = io.readyPollMs ?? 250
  const exited = await pollUntil<number | null, number>(
    async () => {
      if (child.exitCode !== null || child.signalCode !== null) return exitCode ?? 1
      if (await innerHealthy(innerPort)) return null
      return undefined
    },
    poll,
    Infinity,
    () => exitCode ?? 1,
  )
  if (exited !== null) return exited
  const props = await innerProps(innerPort)
  served = num(rec(props?.default_generation_settings)?.n_ctx) ?? args.window
  separateToolTemplate = llamaSeparatesToolTemplate(props)
  await remembered
  state = 'ready'
  const placedWords =
    fit.placement === 'cpu'
      ? 'the CPU'
      : fit.placement === 'gpu-cpu'
        ? `${ENGINE_BACKEND_WORDS[fit.backend]} + CPU${offloadedLayers !== undefined ? ` (${offloadedLayers.offloaded}/${offloadedLayers.total} layers on GPU)` : ''}`
        : ENGINE_BACKEND_WORDS[fit.backend]
  say(`serving ${name} at http://${args.host}:${args.port}/v1 (Mercury's engine: ${llamaCppWords(llama)} on ${placedWords}; context: ${served}; prompt cache: ${launchLine.promptCacheGib} GiB; loaded in ${formatSecondsShort(Date.now() - begun)})`)
  return new Promise<number>(() => undefined)
}
