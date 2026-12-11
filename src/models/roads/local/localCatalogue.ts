import { hash } from 'node:crypto'
import type { ModelOption } from '../../catalogue/modelOptions.js'
import { ENGINE_WORDS } from '../../local-engine/server/identity.js'
import { engineCheckpointOf } from '../../local-engine/server/models.js'
import {
  cachedLocalModels,
  getCachedLocalDiscovery,
  localModelName,
  localModelRecord,
  localModelsNamed,
  refreshLocalDiscovery,
  type LocalContextSource,
  type LocalModelRecord,
} from './localDiscovery.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export const LOCAL_MODEL_PREFIX = 'local/'
export const LOCAL_MODEL_GROUP = 'Mercury — local models'
const LOCAL_DISCOVERED_SHOWN = 8

export function isLocalModelId(model: string): boolean {
  return model.trim().toLowerCase().startsWith(LOCAL_MODEL_PREFIX)
}

function helperRouteName(record: Pick<LocalModelRecord, 'id' | 'baseUrl' | 'server'>): string {
  return `helper@${hash('sha256', `${record.server}:${record.baseUrl}`)}/${record.id}`
}

function isHelperRoute(name: string): boolean {
  return /^helper@[a-f0-9]{64}\//i.test(name)
}

function endpointHost(record: Pick<LocalModelRecord, 'baseUrl'>): string {
  return URL.canParse(record.baseUrl) ? new URL(record.baseUrl).host.toLowerCase() : record.baseUrl.toLowerCase()
}

function endpointRoute(name: string): { server: string; host: string; id: string } | undefined {
  const at = name.indexOf('@')
  const slash = name.indexOf('/')
  const server = name.slice(0, Math.max(0, at)).toLowerCase()
  return at > 0 && slash > at + 1 && Object.hasOwn(LOCAL_SERVER_NAMES, server) ? { server, host: name.slice(at + 1, slash).toLowerCase(), id: name.slice(slash + 1) } : undefined
}

function endpointRouteName(record: Pick<LocalModelRecord, 'id' | 'baseUrl' | 'server'>, all: readonly LocalModelRecord[]): string {
  const host = endpointHost(record)
  const lower = record.id.toLowerCase()
  const sharesHost = all.some(other => other.server === record.server && other.baseUrl !== record.baseUrl && other.id.toLowerCase() === lower && endpointHost(other) === host)
  return sharesHost ? helperRouteName(record) : `${record.server}@${host}/${record.id}`
}

export function localWireId(model: string): string {
  const trimmed = model.trim()
  const rest = trimmed.toLowerCase().startsWith(LOCAL_MODEL_PREFIX) ? trimmed.slice(LOCAL_MODEL_PREFIX.length) : trimmed
  const slash = rest.indexOf('/')
  if (slash > 0 && (isHelperRoute(rest) || endpointRoute(rest) !== undefined || Object.hasOwn(LOCAL_SERVER_NAMES, rest.slice(0, slash).toLowerCase()))) {
    return rest.slice(slash + 1)
  }
  return rest
}

export function enginesOwnLocalModel(model: string): boolean {
  const wire = localWireId(model).toLowerCase()
  return engineCheckpointOf(wire)?.shortName === wire
}

export function localRecordFor(model: string): LocalModelRecord | undefined {
  if (!isLocalModelId(model)) return undefined
  const name = model.trim().slice(LOCAL_MODEL_PREFIX.length)
  if (isHelperRoute(name)) {
    const lower = name.toLowerCase()
    return cachedLocalModels().find(record => helperRouteName(record).toLowerCase() === lower)
  }
  const endpoint = endpointRoute(name)
  if (endpoint !== undefined) {
    const id = endpoint.id.toLowerCase()
    return cachedLocalModels().find(record => record.server === endpoint.server && endpointHost(record) === endpoint.host && record.id.toLowerCase() === id)
  }
  return localModelRecord(name)
}

export function localModelIdOf(record: Pick<LocalModelRecord, 'id' | 'baseUrl' | 'server'>, all: readonly LocalModelRecord[] = cachedLocalModels()): string {
  const lower = record.id.toLowerCase()
  const twins = all.filter(m => m.id.toLowerCase() === lower)
  if (twins.some(m => m.server === record.server && m.baseUrl !== record.baseUrl)) return `${LOCAL_MODEL_PREFIX}${endpointRouteName(record, all)}`
  return twins.length > 1 ? `${LOCAL_MODEL_PREFIX}${record.server}/${record.id}` : `${LOCAL_MODEL_PREFIX}${localModelName(record, all)}`
}

export function dedicatedHelperModelId(record: LocalModelRecord): string {
  const all = cachedLocalModels()
  return all.some(other => other.server === record.server && other.id.toLowerCase() === record.id.toLowerCase() && other.baseUrl !== record.baseUrl)
    ? `${LOCAL_MODEL_PREFIX}${helperRouteName(record)}`
    : localModelIdOf(record, all)
}

function localIdsWords(records: readonly LocalModelRecord[], all: readonly LocalModelRecord[]): string {
  const ids = records.map(record => localModelIdOf(record, all))
  const rest = ids.length - LOCAL_DISCOVERED_SHOWN
  return `${ids.slice(0, LOCAL_DISCOVERED_SHOWN).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`
}

export function localDiscoveredWords(all: readonly LocalModelRecord[] = cachedLocalModels()): string | undefined {
  return all.length === 0 ? undefined : `discovered: ${localIdsWords(all, all)}`
}

export function localSharedNameWords(name: string, all: readonly LocalModelRecord[] = cachedLocalModels()): string | undefined {
  const sharing = localModelsNamed(name, all)
  return sharing.length > 1 ? `${sharing.length} local models carry this name — the full path selects one (${localIdsWords(sharing, all)})` : undefined
}

export const LOCAL_SERVER_NAMES: Readonly<Record<LocalModelRecord['server'], string>> = {
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  vllm: 'vLLM',
  llamacpp: 'llama.cpp',
  mercury: ENGINE_WORDS,
  'openai-compatible': 'OpenAI-compatible server',
}

export function localServerName(record: { server: LocalModelRecord['server'] }): string {
  return LOCAL_SERVER_NAMES[record.server]
}

export function localContextSourceWords(source: LocalContextSource): string {
  switch (source) {
    case 'served':
      return 'served'
    case 'modelfile':
      return 'num_ctx'
    case 'model-max':
      return 'model max; the server sets the loaded size'
  }
}

const LOCAL_WINDOW_SETTING_ROAD = '/config → Local model window, or /model → the model\'s row → context window'
export const LOCAL_WINDOW_REMEDY = `Raise the served window (${LOCAL_WINDOW_SETTING_ROAD}; at the server OLLAMA_CONTEXT_LENGTH or num_ctx)`

const fmtTokens = (n: number): string =>
  n > 0 && n % 1_048_576 === 0 ? `${n / 1_048_576}M` : n >= 1000 ? `${Math.round(n / (n % 1024 === 0 ? 1024 : 1000))}k` : String(n)

export function localUnloadedWindowWords(record: LocalModelRecord): string {
  const chooser =
    record.server === 'ollama'
      ? 'Ollama serves OLLAMA_CONTEXT_LENGTH, else 4k/32k/256k by memory'
      : record.server === 'lmstudio'
        ? 'LM Studio sets the window at load'
        : 'the server sets the window at start'
  const trained = record.modelMaxContext !== undefined ? ` · trained maximum ${fmtTokens(record.modelMaxContext)}` : ''
  return `${record.loaded === false ? 'not loaded' : 'window not stated'}${trained} · ${chooser} · read at first send`
}

function localWindowWords(record: LocalModelRecord): string {
  if (record.contextWindow === undefined) return localUnloadedWindowWords(record)
  return `${fmtTokens(record.contextWindow.tokens)} ctx · ${localContextSourceWords(record.contextWindow.source)}`
}

export function localPickerWindowNotice(model: string): string {
  const record = localRecordFor(model)
  if (!record) return 'context window unknown · no local server lists this model · not a toggle'
  return `${localWindowWords(record)} · not a toggle`
}

export interface LocalFitRefusalFacts {
  id: string
  estTokens: number
  toolCount: number
  window: number
  sourceWords: string
}

export function localFitRefusalSentence(facts: LocalFitRefusalFacts & { remedy?: string }): string {
  return `the composed request (≈${Math.round(facts.estTokens / 1000)}k tokens, ${facts.toolCount} tool schemas included) cannot fit '${facts.id}'s served context window (${facts.window} tokens — ${facts.sourceWords}) and the server would silently truncate it. ${facts.remedy ?? `${LOCAL_WINDOW_REMEDY}, restrict the tool catalog (--block-tools / --only-mcp), or pick a larger-window local model.`}`
}

const FIT_REFUSAL_RE = /the composed request \(≈(\d+)k tokens, (\d+) tool schemas included\) cannot fit '(.+?)'s served context window \((\d+) tokens — (.+?)\) and the server would silently truncate it/

export function localFitRefusalFacts(text: string): LocalFitRefusalFacts | null {
  const m = FIT_REFUSAL_RE.exec(text)
  if (!m) return null
  return { estTokens: Number(m[1]) * 1000, toolCount: Number(m[2]), id: m[3]!, window: Number(m[4]), sourceWords: m[5]! }
}

export function getLocalModelOptions(): Array<ModelOption & { executionOrigin?: LocalModelRecord['executionOrigin'] }> {
  void refreshLocalDiscovery().catch(passedOver)
  const snapshot = getCachedLocalDiscovery()
  if (!snapshot) return []
  const rows: Array<ModelOption & { executionOrigin?: LocalModelRecord['executionOrigin'] }> = []
  const all = cachedLocalModels()
  for (const record of all) {
    const persisted = localModelIdOf(record, all)
    const name = localModelName(record, all)
    rows.push({
      value: persisted,
      label: record.displayName ?? name,
      description: '',
      descriptionForModel: record.executionOrigin?.kind === 'remote'
        ? `${name} — ${record.executionOrigin.remoteModel ?? record.id} runs on ${record.executionOrigin.remoteHost ?? 'an upstream host'} through ${localServerName(record)} at ${record.baseUrl}; pricing unknown; persisted as ${persisted}.`
        : `${name} — served locally by ${localServerName(record)} at ${record.baseUrl} (keyless, no metering); persisted as ${persisted}.${record.toolsDeclared === false ? ' The server declares no tool support — its tools ride in the prompt.' : ''}`,
      ...(record.executionOrigin !== undefined ? { executionOrigin: record.executionOrigin } : {}),
      group: LOCAL_MODEL_GROUP,
      ...(record.contextWindow !== undefined ? { statedContextWindow: record.contextWindow.tokens } : {}),
    })
  }
  return rows
}

export function localDiscoverySummary(): { servers: number; models: number; labels: string[] } {
  const snapshot = getCachedLocalDiscovery()
  if (!snapshot) return { servers: 0, models: 0, labels: [] }
  return {
    servers: snapshot.servers.length,
    models: snapshot.servers.reduce((n, s) => n + s.models.length, 0),
    labels: snapshot.servers.map(s => s.label),
  }
}
