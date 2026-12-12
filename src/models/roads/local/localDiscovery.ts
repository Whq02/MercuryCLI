import { isDeepStrictEqual } from 'node:util'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { bumpCatalogueEpoch } from '../catalogueEpoch.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { localFetch } from './localFetch.js'
import { getUserAgent } from '../requestHeaders.js'
import { ollamaTagRows, type LocalServerKind } from '../openaicompat/compatWire.js'
import { kvGeometryOf, type KvGeometry } from '../../local-server/localServerMemory.js'
import { resolveLocalApiKey } from './localApiKey.js'
import { rememberedServerTargets } from '../../local-setup/ggufServers.js'
import { ENGINE_OWNER, ENGINE_WORDS, llamaSeparatesToolTemplate } from '../../local-engine/server/identity.js'
import { enginePorts } from '../../local-engine/remembered.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'

export type { LocalServerKind }

export const DEFAULT_LOCAL_PROBE_TARGETS: readonly { kind: LocalServerKind; root: string }[] = [
  { kind: 'ollama', root: 'http://127.0.0.1:11434' },
  { kind: 'lmstudio', root: 'http://127.0.0.1:1234' },
  { kind: 'vllm', root: 'http://127.0.0.1:8000' },
  { kind: 'llamacpp', root: 'http://127.0.0.1:8080' },
]

export const LOCAL_PROBE_TIMEOUT_MS = 900
const LOCAL_LOAD_TIMEOUT_MS = 180_000
const OLLAMA_SHOW_BOUND = 32

export type LocalContextSource = 'served' | 'modelfile' | 'model-max'

export interface LocalModelRecord {
  id: string
  displayName?: string
  server: LocalServerKind
  baseUrl: string
  contextWindow?: { tokens: number; source: LocalContextSource }
  modelfileContext?: number
  modelMaxContext?: number
  toolsDeclared?: boolean
  thinkingDeclared?: boolean
  thinking?: { values: Array<boolean | string>; default: boolean | string }
  executionOrigin?: { kind: 'local' } | { kind: 'remote'; remoteModel?: string; remoteHost?: string }
  visionDeclared?: boolean
  loaded?: boolean
  instanceId?: string
  family?: string
  parameterSize?: string
  quantization?: string
  servedReadAtMs?: number
  servedBytes?: number
  enginePid?: number
  weightsBytes?: number
  geometry?: KvGeometry
  efforts?: readonly string[]
  preservesReasoning?: boolean
  separateToolTemplate?: true
  factsUnread?: true
}

export interface LocalServerRecord {
  kind: LocalServerKind
  root: string
  baseUrl: string
  label: string
  version?: string
  models: LocalModelRecord[]
}

export interface LocalDiscoverySnapshot {
  servers: LocalServerRecord[]
  probedAtMs: number
  targetCount: number
}

export interface LocalDiscoveryIo {
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  loadTimeoutMs?: number
  signal?: AbortSignal
}

const KINDS: readonly LocalServerKind[] = ['ollama', 'lmstudio', 'vllm', 'llamacpp', 'mercury', 'openai-compatible']
function isKind(v: string): v is LocalServerKind {
  return isOneOf(KINDS, v)
}

function helperPort(): number | undefined {
  const { readHelperPort } = require('./helperModel.js') as typeof import('./helperModel.js')
  return readHelperPort()
}

function rememberedEngineTargets(): { kind: 'mercury'; root: string }[] {
  const targets: { kind: 'mercury'; root: string }[] = []
  const add = (root: string): void => {
    if (!targets.some(target => target.root === root)) targets.push({ kind: 'mercury', root })
  }
  try {
    for (const port of enginePorts()) add(`http://127.0.0.1:${port}`)
  } catch (error) { passedOver(error) }
  try {
    const helper = helperPort()
    if (helper !== undefined) add(`http://127.0.0.1:${helper}`)
  } catch (error) { passedOver(error) }
  return targets
}

export function localProbeTargets(
  env: NodeJS.ProcessEnv = hostEnv(),
): { kind: LocalServerKind; root: string }[] {
  const pinned = flagEnv('MERCURY_LOCAL_PROBE_TARGETS', env)?.trim()
  let targets: { kind: LocalServerKind; root: string }[]
  if (pinned === undefined || pinned === '') {
    targets = [...DEFAULT_LOCAL_PROBE_TARGETS]
    for (const target of rememberedServerTargets()) if (!targets.some(known => known.root === target.root)) targets.push(target)
    for (const target of rememberedEngineTargets()) if (!targets.some(known => known.root === target.root)) targets.push(target)
  } else if (pinned.toLowerCase() === 'none') {
    targets = []
  } else {
    targets = []
    for (const entry of pinned.split(',')) {
      const [kindRaw, ...rest] = entry.split('=')
      const kind = (kindRaw ?? '').trim().toLowerCase()
      const root = rest.join('=').trim().replace(/\/+$/, '')
      if (isKind(kind) && root) targets.push({ kind, root })
    }
    for (const target of rememberedEngineTargets()) if (!targets.some(known => known.root === target.root)) targets.push(target)
  }
  const override = flagEnv('MERCURY_LOCAL_BASE_URL', env)?.trim()
  if (override) {
    const root = override.replace(/\/+$/, '').replace(/\/v1$/, '')
    if (!targets.some(t => t.root === root)) targets.push({ kind: 'openai-compatible', root })
  }
  return targets
}

async function askJson(
  url: string,
  io: LocalDiscoveryIo,
  init?: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number },
): Promise<{ ok: boolean; body: unknown } | undefined> {
  const fetchImpl = io.fetchImpl ?? localFetch
  const timeoutMs = init?.timeoutMs ?? io.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS
  const key = resolveLocalApiKey(io.env ?? hostEnv())
  try {
    const response = await fetchWithProviderDeadline(fetchImpl, 'local', timeoutMs, url, {
      method: init?.method ?? 'GET',
      headers: {
        accept: 'application/json',
        'user-agent': getUserAgent(),
        ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { authorization: `Bearer ${key.key}` } : {}),
      },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(io.signal !== undefined ? { signal: io.signal } : {}),
    } as RequestInit)
    return { ok: response.ok, body: (await response.json().catch(passedOverAs(undefined))) as unknown }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

async function probeJson(
  url: string,
  io: LocalDiscoveryIo,
  init?: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number },
): Promise<unknown | undefined> {
  const answer = await askJson(url, io, init)
  return answer?.ok === true ? answer.body : undefined
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined
}
function strList(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every(x => typeof x === 'string') ? (v as string[]) : undefined
}
function parameterSizeWords(params: number): string {
  return params >= 1e9 ? `${(params / 1e9).toFixed(1)}B` : `${Math.round(params / 1e6)}M`
}


interface OllamaServed {
  tokens: number
  bytes?: number
  instanceId?: string
}

function ollamaServedMap(psBody: unknown): Map<string, OllamaServed> {
  const served = new Map<string, OllamaServed>()
  for (const loaded of (Array.isArray(rec(psBody)?.models) ? (rec(psBody)!.models as unknown[]) : [])) {
    const l = rec(loaded)
    const name = str(l?.model) ?? str(l?.name)
    const ctx = num(l?.context_length)
    const bytes = num(l?.size) ?? num(l?.size_vram)
    if (name && ctx) served.set(name, { tokens: ctx, ...(bytes !== undefined ? { bytes } : {}) })
  }
  return served
}

const factsWanted = new Set<string>()

function factsKey(record: Pick<LocalModelRecord, 'id' | 'baseUrl'>): string {
  return `${record.baseUrl} ${record.id}`
}

async function probeOllama(root: string, io: LocalDiscoveryIo, prefetched?: { tags: unknown }): Promise<LocalServerRecord | undefined> {
  const listed = ollamaTagRows(prefetched ? prefetched.tags : await probeJson(`${root}/api/tags`, io))
  if (!listed) return undefined
  const [versionBody, psBody] = await Promise.all([
    probeJson(`${root}/api/version`, io),
    probeJson(`${root}/api/ps`, io),
  ])
  const version = str(rec(versionBody)?.version)
  const served = ollamaServedMap(psBody)
  const baseUrl = `${root}/v1`
  const ids = listed.map(m => str(m.model) ?? str(m.name)).filter((id): id is string => id !== undefined)
  const shown = new Set([...new Set([...ids.filter(id => factsWanted.has(factsKey({ id, baseUrl }))), ...ids.filter(id => served.has(id)), ...ids])].slice(0, OLLAMA_SHOW_BOUND))
  const models = await Promise.all(
    listed.map(async (m): Promise<LocalModelRecord | undefined> => {
      const id = str(m.model) ?? str(m.name)
      if (!id) return undefined
      const details = rec(m.details)
      const show = shown.has(id) ? rec(await probeJson(`${root}/api/show`, io, { method: 'POST', body: { model: id } })) : undefined
      const capabilities = strList(show?.capabilities) ?? strList(m.capabilities)
      const thinkingBody = rec(show?.thinking)
      const thinking = Array.isArray(thinkingBody?.values) && thinkingBody.values.length > 0
        && thinkingBody.values.every(value => typeof value === 'boolean' || typeof value === 'string' && value.length > 0)
        && (typeof thinkingBody.default === 'boolean' || typeof thinkingBody.default === 'string')
        ? { values: [...thinkingBody.values] as Array<boolean | string>, default: thinkingBody.default }
        : undefined
      const info = rec(show?.model_info)
      const arch = str(info?.['general.architecture'])
      const modelMax = arch ? num(info?.[`${arch}.context_length`]) : undefined
      const params = str(show?.parameters)
      const numCtx = params ? num(Number(/(?:^|\n)\s*num_ctx\s+(\d+)/.exec(params)?.[1])) : undefined
      const servedCtx = served.get(id)
      const contextWindow: LocalModelRecord['contextWindow'] = servedCtx
        ? { tokens: servedCtx.tokens, source: 'served' }
        : numCtx
          ? { tokens: numCtx, source: 'modelfile' }
          : undefined
      const weightsBytes = num(m.size)
      const geometry = info ? kvGeometryOf(info) : undefined
      return {
        id,
        server: 'ollama',
        baseUrl,
        executionOrigin: str(m.remote_model) || str(m.remote_host)
          ? { kind: 'remote', ...(str(m.remote_model) ? { remoteModel: str(m.remote_model)! } : {}), ...(str(m.remote_host) ? { remoteHost: str(m.remote_host)! } : {}) }
          : { kind: 'local' },
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(numCtx !== undefined ? { modelfileContext: numCtx } : {}),
        ...(servedCtx?.bytes !== undefined ? { servedBytes: servedCtx.bytes } : {}),
        ...(modelMax !== undefined ? { modelMaxContext: modelMax } : {}),
        ...(weightsBytes !== undefined ? { weightsBytes } : {}),
        ...(geometry !== undefined ? { geometry } : {}),
        ...(capabilities
          ? {
              toolsDeclared: capabilities.includes('tools'),
              thinkingDeclared: capabilities.includes('thinking'),
              visionDeclared: capabilities.includes('vision'),
            }
          : {}),
        ...(thinking !== undefined ? { thinking, thinkingDeclared: thinking.values.some(value => value !== false) } : {}),
        loaded: served.has(id),
        ...(str(details?.family) ? { family: str(details?.family)! } : {}),
        ...(str(details?.parameter_size) ? { parameterSize: str(details?.parameter_size)! } : {}),
        ...(str(details?.quantization_level) ? { quantization: str(details?.quantization_level)! } : {}),
        ...(show === undefined ? { factsUnread: true as const } : {}),
      }
    }),
  )
  return {
    kind: 'ollama',
    root,
    baseUrl,
    label: version ? `Ollama ${version}` : 'Ollama',
    ...(version ? { version } : {}),
    models: models.filter((m): m is LocalModelRecord => m !== undefined),
  }
}


interface LmStudioInstance {
  id?: string
  tokens?: number
}

const lmStudioOwn = new Map<string, { instanceId: string; tokens: number; asked: number | undefined; refused?: { numCtx: number | undefined } }>()

function lmStudioKey(root: string, id: string): string {
  return `${root} ${id}`
}

function lmStudioInstancesOf(model: Record<string, unknown>): LmStudioInstance[] {
  return (Array.isArray(model.loaded_instances) ? (model.loaded_instances as unknown[]) : []).map(raw => {
    const instance = rec(raw)
    const id = str(instance?.id)
    const tokens = num(rec(instance?.config)?.context_length)
    return { ...(id !== undefined ? { id } : {}), ...(tokens !== undefined ? { tokens } : {}) }
  })
}

function lmStudioOwnInstance(root: string, id: string, instances: readonly LmStudioInstance[]): LmStudioInstance | undefined {
  const own = lmStudioOwn.get(lmStudioKey(root, id))
  return own === undefined ? undefined : instances.find(instance => instance.id === own.instanceId && instance.tokens === own.tokens)
}

function lmStudioInstanceInUse(root: string, id: string, instances: readonly LmStudioInstance[]): LmStudioInstance | undefined {
  return lmStudioOwnInstance(root, id, instances) ?? instances.find(instance => instance.id === id && instance.tokens !== undefined) ?? instances.find(instance => instance.tokens !== undefined)
}

async function probeLmStudio(root: string, io: LocalDiscoveryIo): Promise<LocalServerRecord | undefined> {
  const baseUrl = `${root}/v1`
  const v1 = rec(await probeJson(`${root}/api/v1/models`, io))
  if (v1 && Array.isArray(v1.models)) {
    const models: LocalModelRecord[] = []
    for (const raw of v1.models as unknown[]) {
      const m = rec(raw)
      const id = str(m?.key)
      if (!m || !id) continue
      if (str(m.type) === 'embedding') continue
      const instances = lmStudioInstancesOf(m)
      const using = lmStudioInstanceInUse(root, id, instances)
      const servedCtx = using?.tokens
      const modelMax = num(m.max_context_length)
      const caps = rec(m.capabilities)
      const quant = rec(m.quantization)
      models.push({
        id,
        ...(str(m.display_name) ? { displayName: str(m.display_name)! } : {}),
        server: 'lmstudio',
        baseUrl,
        ...(servedCtx
          ? { contextWindow: { tokens: servedCtx, source: 'served' } }
          : modelMax
            ? { contextWindow: { tokens: modelMax, source: 'model-max' } }
            : {}),
        ...(modelMax !== undefined ? { modelMaxContext: modelMax } : {}),
        ...(num(m.size_bytes) !== undefined ? { weightsBytes: num(m.size_bytes)! } : {}),
        ...(typeof caps?.trained_for_tool_use === 'boolean' ? { toolsDeclared: caps.trained_for_tool_use } : {}),
        ...(typeof caps?.vision === 'boolean' ? { visionDeclared: caps.vision } : {}),
        ...(rec(m.reasoning) ?? rec(caps?.reasoning) ? { thinkingDeclared: true } : {}),
        loaded: instances.length > 0,
        ...(using?.id !== undefined ? { instanceId: using.id } : {}),
        ...(str(m.architecture) ? { family: str(m.architecture)! } : {}),
        ...(str(m.params_string) ? { parameterSize: str(m.params_string)! } : {}),
        ...(str(quant?.name) ? { quantization: str(quant?.name)! } : {}),
      })
    }
    return { kind: 'lmstudio', root, baseUrl, label: 'LM Studio', models }
  }
  const v0 = rec(await probeJson(`${root}/api/v0/models`, io))
  if (v0 && Array.isArray(v0.data)) {
    const models: LocalModelRecord[] = []
    for (const raw of v0.data as unknown[]) {
      const m = rec(raw)
      const id = str(m?.id)
      if (!m || !id) continue
      if (str(m.type) === 'embeddings') continue
      const modelMax = num(m.max_context_length)
      models.push({
        id,
        server: 'lmstudio',
        baseUrl,
        ...(modelMax ? { contextWindow: { tokens: modelMax, source: 'model-max' }, modelMaxContext: modelMax } : {}),
        ...(str(m.state) ? { loaded: str(m.state) === 'loaded' } : {}),
        ...(str(m.arch) ? { family: str(m.arch)! } : {}),
        ...(str(m.quantization) ? { quantization: str(m.quantization)! } : {}),
      })
    }
    return { kind: 'lmstudio', root, baseUrl, label: 'LM Studio', models }
  }
  return undefined
}


function openaiModelList(body: unknown): Record<string, unknown>[] | undefined {
  const o = rec(body)
  if (!o || !Array.isArray(o.data)) return undefined
  return (o.data as unknown[]).map(rec).filter((m): m is Record<string, unknown> => m !== undefined)
}

function engineModelList(body: unknown): Record<string, unknown>[] | undefined {
  const list = openaiModelList(body)
  return list !== undefined && list.length > 0 && list.every(m => str(m.owned_by) === ENGINE_OWNER) ? list : undefined
}

async function probeMercuryEngine(root: string, io: LocalDiscoveryIo, prefetched?: { models?: unknown }): Promise<LocalServerRecord | undefined> {
  const list = engineModelList(prefetched?.models !== undefined ? prefetched.models : await probeJson(`${root}/v1/models`, io))
  if (!list) return undefined
  const baseUrl = `${root}/v1`
  const health = rec(await probeJson(`${root}/health`, io))
  const servedBytes = num(rec(health?.memory)?.active)
  const version = str(health?.version)
  const enginePid = num(health?.pid)
  const models: LocalModelRecord[] = []
  for (const m of list) {
    const id = str(m.id)
    if (!id) continue
    const window = num(m.context_length)
    const reasoning = rec(m.reasoning)
    models.push({
      id,
      server: 'mercury',
      baseUrl,
      ...(window ? { contextWindow: { tokens: window, source: 'served' } } : {}),
      thinkingDeclared: reasoning !== undefined,
      ...(m.separate_tool_template === true ? { separateToolTemplate: true } : {}),
      ...(reasoning !== undefined ? { efforts: strList(reasoning.supported_efforts) ?? [] } : {}),
      loaded: true,
      ...(servedBytes !== undefined ? { servedBytes } : {}),
      ...(enginePid !== undefined ? { enginePid } : {}),
    })
  }
  return { kind: 'mercury', root, baseUrl, label: version ? `${ENGINE_WORDS} ${version}` : ENGINE_WORDS, ...(version ? { version } : {}), models }
}

async function probeVllm(root: string, io: LocalDiscoveryIo): Promise<LocalServerRecord | undefined> {
  const body = await probeJson(`${root}/v1/models`, io)
  if (engineModelList(body)) return probeMercuryEngine(root, io, { models: body })
  const list = openaiModelList(body)
  if (!list) return undefined
  const baseUrl = `${root}/v1`
  const models: LocalModelRecord[] = []
  for (const m of list) {
    const id = str(m.id)
    if (!id) continue
    const served = num(m.max_model_len)
    models.push({
      id,
      server: 'vllm',
      baseUrl,
      ...(served ? { contextWindow: { tokens: served, source: 'served' } } : {}),
    })
  }
  return { kind: 'vllm', root, baseUrl, label: 'vLLM', models }
}


export async function probeLlamaCpp(root: string, io: LocalDiscoveryIo): Promise<LocalServerRecord | undefined> {
  const [v1Body, propsBody, routerBody] = await Promise.all([
    probeJson(`${root}/v1/models`, io),
    probeJson(`${root}/props`, io),
    probeJson(`${root}/models`, io),
  ])
  if (engineModelList(v1Body)) return probeMercuryEngine(root, io, { models: v1Body })
  const list = openaiModelList(v1Body)
  const props = rec(propsBody)
  if (!list && !props) return undefined
  const baseUrl = `${root}/v1`
  const servedCtx = num(rec(props?.default_generation_settings)?.n_ctx)
  const vision = typeof rec(props?.modalities)?.vision === 'boolean' ? (rec(props?.modalities)!.vision as boolean) : undefined
  const build = str(props?.build_info)
  const stated = (strList(rec(props?.chat_template_caps)?.reasoning_effort_levels) ?? []).map(level => level.trim().toLowerCase()).filter(level => level !== '')
  const preservesReasoning = rec(props?.chat_template_caps)?.supports_preserve_reasoning === true
  const models: LocalModelRecord[] = []
  const routerRows = (openaiModelList(routerBody) ?? []).filter(m => rec(m.status) !== undefined)
  if (routerRows.length > 0) {
    for (const m of routerRows) {
      const id = str(m.id)
      if (!id) continue
      const status = str(rec(m.status)?.value)
      const loaded = status === 'loaded'
      models.push({
        id,
        server: 'llamacpp',
        baseUrl,
        ...(loaded && servedCtx ? { contextWindow: { tokens: servedCtx, source: 'served' } } : {}),
        ...(status ? { loaded } : {}),
        ...(vision !== undefined ? { visionDeclared: vision } : {}),
      })
    }
  } else if (list) {
    for (const m of list) {
      const id = str(m.id)
      if (!id) continue
      const meta = rec(m.meta)
      const served = servedCtx ?? num(meta?.n_ctx)
      const trained = num(meta?.n_ctx_train)
      const weightsBytes = num(meta?.size)
      const params = num(meta?.n_params)
      models.push({
        id,
        server: 'llamacpp',
        baseUrl,
        ...(served
          ? { contextWindow: { tokens: served, source: 'served' } }
          : trained
            ? { contextWindow: { tokens: trained, source: 'model-max' } }
            : {}),
        ...(trained !== undefined ? { modelMaxContext: trained } : {}),
        ...(weightsBytes !== undefined ? { weightsBytes } : {}),
        ...(params !== undefined ? { parameterSize: parameterSizeWords(params) } : {}),
        loaded: meta !== undefined,
        ...(vision !== undefined ? { visionDeclared: vision } : {}),
        ...(stated.length > 0 ? { efforts: stated } : {}),
        ...(preservesReasoning ? { preservesReasoning } : {}),
        ...(llamaSeparatesToolTemplate(props) ? { separateToolTemplate: true } : {}),
      })
    }
  }
  return {
    kind: 'llamacpp',
    root,
    baseUrl,
    label: build ? `llama.cpp ${build}` : 'llama.cpp',
    ...(build ? { version: build } : {}),
    models,
  }
}


async function probeOpenaiCompatible(root: string, io: LocalDiscoveryIo): Promise<LocalServerRecord | undefined> {
  const v1Body = await probeJson(`${root}/v1/models`, io)
  if (engineModelList(v1Body)) return probeMercuryEngine(root, io, { models: v1Body })
  const ollama = await probeOllama(root, io)
  if (ollama) return ollama
  const lmstudio = await probeLmStudio(root, io)
  if (lmstudio) return lmstudio
  const llamacpp = rec(await probeJson(`${root}/props`, io)) ? await probeLlamaCpp(root, io) : undefined
  if (llamacpp) return llamacpp
  const list = openaiModelList(v1Body)
  if (!list) return undefined
  if (list.some(m => str(m.owned_by) === 'vllm' || num(m.max_model_len) !== undefined)) return probeVllm(root, io)
  if (list.some(m => str(m.owned_by) === 'llamacpp')) return probeLlamaCpp(root, io)
  const baseUrl = `${root}/v1`
  const models: LocalModelRecord[] = []
  for (const m of list) {
    const id = str(m.id)
    if (id) models.push({ id, server: 'openai-compatible', baseUrl })
  }
  return { kind: 'openai-compatible', root, baseUrl, label: 'OpenAI-compatible server', models }
}

async function probeTarget(target: { kind: LocalServerKind; root: string }, io: LocalDiscoveryIo): Promise<LocalServerRecord | undefined> {
  switch (target.kind) {
    case 'ollama': {
      const tags = await probeJson(`${target.root}/api/tags`, io)
      if (tags === undefined) return undefined
      return ollamaTagRows(tags) ? probeOllama(target.root, io, { tags }) : probeOpenaiCompatible(target.root, io)
    }
    case 'lmstudio':
      return probeLmStudio(target.root, io)
    case 'vllm':
      return probeVllm(target.root, io)
    case 'llamacpp':
      return probeLlamaCpp(target.root, io)
    case 'mercury':
      return probeMercuryEngine(target.root, io)
    case 'openai-compatible':
      return probeOpenaiCompatible(target.root, io)
  }
}

export async function discoverLocalServers(io: LocalDiscoveryIo = {}): Promise<LocalDiscoverySnapshot> {
  const env = io.env ?? hostEnv()
  const targets = localProbeTargets(env)
  let targetCount = targets.length
  const results = await Promise.all(targets.map(async target => {
    if (target.kind !== 'llamacpp' || target.root !== 'http://127.0.0.1:8080' || flagEnv('MERCURY_LOCAL_PROBE_TARGETS', env)?.trim()) return probeTarget(target, io).catch(passedOverAs(undefined))
    let answered = false
    const fetchImpl = io.fetchImpl ?? localFetch
    const first = await probeLlamaCpp(target.root, { ...io, fetchImpl: (async (...args: Parameters<typeof fetch>) => {
      const response = await fetchImpl(...args)
      answered = true
      return response
    }) as typeof fetch })
    if (first || answered || io.signal?.aborted) return first
    targetCount++
    return probeLlamaCpp('http://127.0.0.1:9931', io)
  }).map(probe => probe.catch(passedOverAs(undefined))))
  const servers = results.filter((s): s is LocalServerRecord => s !== undefined)
  return { servers, probedAtMs: io.now?.() ?? Date.now(), targetCount }
}


const LOCAL_DISCOVERY_TTL_MS = 60_000

let cached: LocalDiscoverySnapshot | null = null
let inFlight: Promise<LocalDiscoverySnapshot> | null = null

export function getCachedLocalDiscovery(): LocalDiscoverySnapshot | null {
  return cached
}

export function refreshLocalDiscovery(opts?: LocalDiscoveryIo & { force?: boolean; facts?: Pick<LocalModelRecord, 'id' | 'baseUrl'> }): Promise<LocalDiscoverySnapshot> {
  const now = opts?.now ?? Date.now
  const wanted = opts?.facts !== undefined && !factsWanted.has(factsKey(opts.facts)) ? opts.facts : undefined
  if (wanted !== undefined) factsWanted.add(factsKey(wanted))
  if (!opts?.force && cached && now() - cached.probedAtMs < LOCAL_DISCOVERY_TTL_MS) return Promise.resolve(cached)
  if (inFlight) return wanted !== undefined ? inFlight.then(() => refreshLocalDiscovery(opts), () => refreshLocalDiscovery(opts)) : inFlight
  const { force: _force, facts: _facts, ...io } = opts ?? {}
  inFlight = (async (): Promise<LocalDiscoverySnapshot> => {
    try {
      const before = cached
      const snapshot = await discoverLocalServers(io)
      cached = snapshot
      if (before === null || before.targetCount !== snapshot.targetCount || !isDeepStrictEqual(before.servers, snapshot.servers)) {
        bumpCatalogueEpoch()
      }
      return snapshot
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

export function cachedLocalModels(): LocalModelRecord[] {
  return cached ? cached.servers.flatMap(s => s.models) : []
}

function ggufFileName(id: string): string | undefined {
  const name = /\.gguf$/i.test(id) ? id.slice(0, -'.gguf'.length).split(/[\\/]/).at(-1) : undefined
  return name === '' ? undefined : name
}

export function localModelName(record: Pick<LocalModelRecord, 'id' | 'baseUrl'>, all: readonly LocalModelRecord[] = cachedLocalModels()): string {
  const name = ggufFileName(record.id)
  if (name === undefined) return record.id
  const lower = name.toLowerCase()
  const shared = all.some(m => (m.id !== record.id || m.baseUrl !== record.baseUrl) && (m.id.toLowerCase() === lower || ggufFileName(m.id)?.toLowerCase() === lower))
  return shared ? record.id : name
}

export function localModelsNamed(name: string, all: readonly LocalModelRecord[] = cachedLocalModels()): LocalModelRecord[] {
  const lower = name.toLowerCase()
  return all.filter(m => ggufFileName(m.id)?.toLowerCase() === lower)
}

export function localModelRecord(wireId: string): LocalModelRecord | undefined {
  const lower = wireId.trim().toLowerCase()
  const all = cachedLocalModels()
  const known = (models: readonly LocalModelRecord[], text: string): LocalModelRecord | undefined =>
    models.find(m => m.id.toLowerCase() === text) ?? models.find(m => localModelName(m, all).toLowerCase() === text)
  const slash = lower.indexOf('/')
  if (slash > 0) {
    const kind = lower.slice(0, slash)
    if (isOneOf(KINDS, kind)) {
      const qualified = known(all.filter(m => m.server === kind), lower.slice(slash + 1))
      if (qualified) return qualified
    }
  }
  return known(all, lower)
}

export interface ServedWindowLoad {
  numCtx?: number
  numBatch?: number
  probeOnly?: boolean
}

function servedFrom(server: LocalServerRecord | undefined, id: string): OllamaServed | undefined {
  const model = server?.models.find(m => m.id === id)
  return model?.contextWindow?.source === 'served' ? { tokens: model.contextWindow.tokens, ...(model.servedBytes !== undefined ? { bytes: model.servedBytes } : {}) } : undefined
}

function ollamaLoadBody(id: string, load?: Pick<ServedWindowLoad, 'numCtx' | 'numBatch'>): Record<string, unknown> {
  const options: Record<string, number> = {
    ...(load?.numCtx !== undefined ? { num_ctx: load.numCtx } : {}),
    ...(load?.numBatch !== undefined ? { num_batch: load.numBatch } : {}),
  }
  return { model: id, ...(Object.keys(options).length > 0 ? { options } : {}) }
}

async function loadOllama(root: string, id: string, io: LocalDiscoveryIo, load?: ServedWindowLoad): Promise<OllamaServed | undefined> {
  const resident = ollamaServedMap(await probeJson(`${root}/api/ps`, io)).get(id)
  if (resident !== undefined || load?.probeOnly === true) return resident
  await probeJson(`${root}/api/generate`, io, { method: 'POST', timeoutMs: io.loadTimeoutMs ?? LOCAL_LOAD_TIMEOUT_MS, body: ollamaLoadBody(id, load) })
  return ollamaServedMap(await probeJson(`${root}/api/ps`, io)).get(id)
}

async function readLmStudioInstances(root: string, id: string, io: LocalDiscoveryIo): Promise<LmStudioInstance[] | undefined> {
  const v1 = rec(await probeJson(`${root}/api/v1/models`, io))
  const entry = (Array.isArray(v1?.models) ? (v1!.models as unknown[]).map(rec) : []).find(m => str(m?.key) === id)
  return entry === undefined ? undefined : lmStudioInstancesOf(entry)
}

function lmStudioServed(root: string, id: string, instances: readonly LmStudioInstance[]): OllamaServed | null | undefined {
  if (instances.length === 0) return null
  const using = lmStudioInstanceInUse(root, id, instances)
  return using?.tokens === undefined ? undefined : { tokens: using.tokens, ...(using.id !== undefined ? { instanceId: using.id } : {}) }
}

export const LMSTUDIO_HELD_WINDOW_WORDS = 'the window LM Studio serves it at'

export function lmStudioInstanceIsAnothers(record: Pick<LocalModelRecord, 'server' | 'id' | 'baseUrl' | 'loaded' | 'instanceId'>): boolean {
  if (record.server !== 'lmstudio' || record.loaded !== true) return false
  const own = lmStudioOwn.get(lmStudioKey(record.baseUrl.replace(/\/v1$/, ''), record.id))
  return own === undefined || own.instanceId !== record.instanceId
}

type LmStudioAnswer = { ok: boolean; body: unknown } | undefined

function lmStudioLoadWhy(answer: LmStudioAnswer): string {
  const error = rec(answer?.body)?.error
  return answer === undefined ? 'the load did not answer' : str(rec(error)?.message) ?? str(error) ?? str(rec(answer.body)?.message) ?? 'the load was refused without a reason'
}

const lmStudioWindowWords = (numCtx: number | undefined): string => (numCtx !== undefined ? `a ${numCtx}-token window` : "LM Studio's own window")

function lmStudioLoadRefusal(id: string, numCtx: number | undefined, answer: LmStudioAnswer): string {
  return `LM Studio did not load ${id} at ${lmStudioWindowWords(numCtx)}: ${lmStudioLoadWhy(answer)}. Nothing of it is loaded, so the request was not sent. ${numCtx !== undefined ? 'Choose a smaller window in /config → Local model window, or load the model in LM Studio.' : 'Load the model in LM Studio, then send again.'}`
}

type LmStudioLoad = { answer: LmStudioAnswer; after: LmStudioInstance[] | undefined; fresh?: { instanceId: string; tokens: number } }

async function loadLmStudioInstance(root: string, id: string, numCtx: number | undefined, io: LocalDiscoveryIo, known: readonly LmStudioInstance[]): Promise<LmStudioLoad> {
  const answer = await askJson(`${root}/api/v1/models/load`, io, { method: 'POST', timeoutMs: io.loadTimeoutMs ?? LOCAL_LOAD_TIMEOUT_MS, body: { model: id, ...(numCtx !== undefined ? { context_length: numCtx } : {}) } })
  const after = await readLmStudioInstances(root, id, io)
  const instanceId = answer?.ok === true ? str(rec(answer.body)?.instance_id) : undefined
  const tokens = instanceId === undefined || known.some(instance => instance.id === instanceId) ? undefined : after?.find(instance => instance.id === instanceId)?.tokens
  if (instanceId === undefined || tokens === undefined) return { answer, after }
  lmStudioOwn.set(lmStudioKey(root, id), { instanceId, tokens, asked: numCtx })
  return { answer, after, fresh: { instanceId, tokens } }
}

type LmStudioSettled = { served: OllamaServed | null | undefined; refused?: string; note?: string }

async function settleLmStudio(root: string, id: string, numCtx: number | undefined, io: LocalDiscoveryIo): Promise<LmStudioSettled> {
  const before = await readLmStudioInstances(root, id, io)
  if (before === undefined) return { served: undefined }
  const key = lmStudioKey(root, id)
  const mine = lmStudioOwnInstance(root, id, before)
  const own = mine === undefined ? undefined : lmStudioOwn.get(key)
  if (own === undefined) lmStudioOwn.delete(key)
  const replaced = mine === undefined ? [] : [mine]
  if (before.length > replaced.length || (own !== undefined && (own.asked === numCtx || (own.refused !== undefined && own.refused.numCtx === numCtx)))) return { served: lmStudioServed(root, id, before) }
  const beside = await loadLmStudioInstance(root, id, numCtx, io, before)
  if (beside.fresh !== undefined) {
    for (const old of replaced) await probeJson(`${root}/api/v1/models/unload`, io, { method: 'POST', body: { instance_id: old.id } })
    return { served: beside.fresh }
  }
  if (beside.after === undefined) return { served: undefined }
  if (beside.after.length === 0) return io.signal?.aborted === true ? { served: null } : { served: null, refused: lmStudioLoadRefusal(id, numCtx, beside.answer) }
  const kept = { served: lmStudioServed(root, id, beside.after) }
  if (own === undefined || mine === undefined) return kept
  own.refused = { numCtx }
  if (beside.after.length > 1 || lmStudioOwnInstance(root, id, beside.after) === undefined || io.signal?.aborted === true) return kept
  if ((await probeJson(`${root}/api/v1/models/unload`, io, { method: 'POST', body: { instance_id: mine.id } })) === undefined) return kept
  lmStudioOwn.delete(key)
  const unheld = { ...io, signal: undefined }
  const alone = await loadLmStudioInstance(root, id, numCtx, io, [])
  if (alone.fresh !== undefined) return { served: alone.fresh }
  const left = alone.after ?? (await readLmStudioInstances(root, id, unheld))
  if (left === undefined) return { served: undefined }
  if (left.length > 0) return { served: lmStudioServed(root, id, left) }
  const back = await loadLmStudioInstance(root, id, own.asked, unheld, [])
  if (back.fresh !== undefined) {
    lmStudioOwn.set(key, { ...back.fresh, asked: own.asked, refused: { numCtx } })
    return { served: back.fresh, note: `LM Studio did not load ${id} at ${lmStudioWindowWords(numCtx)}: ${lmStudioLoadWhy(alone.answer)}. It is loaded again at ${back.fresh.tokens} tokens, the window it had, and this turn runs on that.` }
  }
  if (back.after === undefined) return { served: undefined }
  if (back.after.length > 0) return { served: lmStudioServed(root, id, back.after) }
  return { served: null, refused: `LM Studio did not load ${id} at ${lmStudioWindowWords(numCtx)}: ${lmStudioLoadWhy(alone.answer)}. Loading it back at ${lmStudioWindowWords(own.asked)} failed too: ${lmStudioLoadWhy(back.answer)}. Nothing of it is loaded, so the request was not sent. Load the model in LM Studio, or choose a smaller window in /config → Local model window.` }
}

const lmStudioSettling = new Map<string, Promise<unknown>>()

export async function ensureLmStudioWindow(record: LocalModelRecord, io: LocalDiscoveryIo, numCtx: number | undefined): Promise<{ refused?: string; note?: string }> {
  const root = record.baseUrl.replace(/\/v1$/, '')
  const key = lmStudioKey(root, record.id)
  const settling = (lmStudioSettling.get(key) ?? Promise.resolve()).then(() => settleLmStudio(root, record.id, numCtx, io))
  const queued = settling.catch(passedOverAs(undefined))
  lmStudioSettling.set(key, queued)
  const settled = await settling.finally(() => {
    if (lmStudioSettling.get(key) === queued) lmStudioSettling.delete(key)
  })
  if (settled.served === null) noteNotServed(record)
  else if (settled.served !== undefined) noteServedWindow(record, settled.served, io.now?.() ?? Date.now())
  return { ...(settled.refused !== undefined ? { refused: settled.refused } : {}), ...(settled.note !== undefined ? { note: settled.note } : {}) }
}

async function readServed(record: LocalModelRecord, io: LocalDiscoveryIo = {}, load?: ServedWindowLoad): Promise<OllamaServed | null | undefined> {
  const root = record.baseUrl.replace(/\/v1$/, '')
  try {
    switch (record.server) {
      case 'ollama':
        return await loadOllama(root, record.id, io, load)
      case 'lmstudio': {
        const instances = await readLmStudioInstances(root, record.id, io)
        return instances === undefined ? undefined : lmStudioServed(root, record.id, instances)
      }
      case 'vllm':
        return servedFrom(await probeVllm(root, io), record.id)
      case 'llamacpp':
        return servedFrom(await probeLlamaCpp(root, io), record.id)
      case 'mercury':
        return servedFrom(await probeMercuryEngine(root, io), record.id)
      case 'openai-compatible':
        return undefined
    }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function servedWindowIsCurrent(record: LocalModelRecord, now: number = Date.now()): boolean {
  if (record.contextWindow?.source !== 'served') return false
  const readAt = Math.max(cached?.probedAtMs ?? 0, record.servedReadAtMs ?? 0)
  return now - readAt < LOCAL_DISCOVERY_TTL_MS
}

function noteServedWindow(record: LocalModelRecord, served: OllamaServed, now: number): void {
  const before = record.contextWindow
  record.contextWindow = { tokens: served.tokens, source: 'served' }
  if (served.bytes !== undefined) record.servedBytes = served.bytes
  else delete record.servedBytes
  if (served.instanceId !== undefined) record.instanceId = served.instanceId
  else delete record.instanceId
  record.loaded = true
  record.servedReadAtMs = now
  if (before?.source !== 'served' || before.tokens !== served.tokens) bumpCatalogueEpoch()
}

function noteNotServed(record: LocalModelRecord): void {
  const was = record.loaded
  record.loaded = false
  delete record.instanceId
  delete record.servedBytes
  if (record.contextWindow?.source === 'served') {
    if (record.modelMaxContext !== undefined) record.contextWindow = { tokens: record.modelMaxContext, source: 'model-max' }
    else delete record.contextWindow
  }
  if (was !== false) bumpCatalogueEpoch()
}

export async function ensureServedWindow(record: LocalModelRecord, io: LocalDiscoveryIo = {}, load?: ServedWindowLoad): Promise<LocalModelRecord> {
  const now = io.now?.() ?? Date.now()
  const current = servedWindowIsCurrent(record, now)
  if (current && (load?.numCtx === undefined || record.contextWindow?.tokens === load.numCtx)) return record
  const served = await readServed(record, io, load)
  if (served === null) noteNotServed(record)
  else if (served !== undefined) noteServedWindow(record, served, now)
  else if (record.server === 'ollama' && load?.probeOnly === true) record.loaded = false
  return record
}

export async function confirmServedWindow(record: LocalModelRecord, io: LocalDiscoveryIo = {}): Promise<number | undefined> {
  const now = io.now?.() ?? Date.now()
  const served = await readServed(record, io, { probeOnly: true })
  if (served === null) noteNotServed(record)
  else if (served !== undefined) noteServedWindow(record, served, now)
  else if (record.server === 'ollama') record.loaded = false
  return served?.tokens
}

export function residentServedWindow(record: Pick<LocalModelRecord, 'loaded' | 'contextWindow'>): number | undefined {
  return record.loaded === true && record.contextWindow?.source === 'served' ? record.contextWindow.tokens : undefined
}
