import { compatKeyEnvName, configuredCompatEndpoints } from '../../roads/openaicompat/compatAccounts.js'
import { cachedCompatCatalogue, compatEndpointModelIds, compatEndpointPodTerminated, refreshCompatCatalogues } from '../../roads/openaicompat/compatCatalogue.js'
import { storeCompatApiKeyLogin } from '../../roads/openaicompat/compatLogin.js'
import { CompatProbeError, compatServerBase, inspectCompatServer } from '../../roads/openaicompat/compatProbe.js'
import { keyHostById, keyHosts, type KeyHost } from '../../hosts/keyHost.js'
import { removeLlmHostProvider, userCompatEndpointSettings, writeEndpoint } from '../../llm-host/index.js'
import { COMPAT_ENDPOINT_NAME } from '../../../platform/settings/compatProvider.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { ADD_ENDPOINT_TITLE, hostRowLabel } from './loginFamilyRows.js'

const ADD_ENDPOINT_ADDRESS_LINE = "The server's address, the part before /chat/completions — for example http://localhost:8000/v1"
const ADD_ENDPOINT_KEY_PROMPT = 'Key (leave empty for a server without one): '
const ADD_ENDPOINT_MODEL_PROMPT = 'The server listed no models. Model id: '
const UNNAMED_BECOMES_DEFAULT = 'Your unnamed endpoint becomes "default": its models are then compat/default/<model>.'
export const UNNAMED_CONFIRM_ROWS = [
  { label: 'Add', value: 'add' },
  { label: 'Keep it as it is', value: 'keep' },
] as const

function addressHostPort(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

function takenEndpointNames(): Set<string> {
  return new Set([...configuredCompatEndpoints().map(endpoint => endpoint.name), ...keyHosts().map(host => host.id), 'default'])
}

function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 32 - String(n).length - 1)}-${n}`
    if (!taken.has(candidate)) return candidate
  }
}

function offeredEndpointName(baseUrl: string): string {
  let hostname = ''
  try {
    hostname = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '')
  } catch {
    hostname = ''
  }
  const labels = hostname.split('.').filter(Boolean)
  const dotted = /^\d+(?:\.\d+){3}$/.test(hostname)
  const kept = !dotted && labels.length > 1 && ['api', 'www', 'inference'].includes(labels[0]!) ? labels.slice(1) : labels
  const raw = dotted ? hostname : kept[0] ?? ''
  const base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'endpoint'
  return freeName(base, takenEndpointNames())
}

function endpointNameRefusal(name: string): string | null {
  if (!COMPAT_ENDPOINT_NAME.test(name)) return 'A name is 1 to 32 lowercase letters, digits or hyphens.'
  const taken = takenEndpointNames()
  const host = keyHostById(name)
  if (host !== undefined) return `${name} is Mercury's own ${host.label}; its key goes in /logins compat/${name}. Type another name, such as ${freeName(`${name}-2`, taken)}.`
  if (taken.has(name)) return `${name} is already an endpoint; type another name.`
  return null
}

function endpointAddressOf(raw: string): { baseUrl: string } | { refusal: string } {
  try {
    return { baseUrl: compatServerBase(raw) }
  } catch (error) {
    return { refusal: errorMessage(error) }
  }
}

type EndpointReading = { kind: 'listed'; models: string[] } | { kind: 'needs-key'; status: number } | { kind: 'failed'; words: string }

async function readEndpointModels(baseUrl: string, key: string, opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}): Promise<EndpointReading> {
  try {
    const reading = await inspectCompatServer({ baseUrl }, { ...(key ? { key } : {}), ...opts })
    return { kind: 'listed', models: reading.models }
  } catch (error) {
    if (error instanceof CompatProbeError && (error.status === 401 || error.status === 403)) return { kind: 'needs-key', status: error.status }
    return { kind: 'failed', words: errorMessage(error) }
  }
}

function readingLine(baseUrl: string): string {
  return `Reading the model list from ${addressHostPort(baseUrl)}…`
}

function countWords(n: number): string {
  return `${n} model${n === 1 ? '' : 's'}`
}

function readingResultLine(baseUrl: string, reading: EndpointReading): string {
  if (reading.kind === 'listed') return `${addressHostPort(baseUrl)} listed ${countWords(reading.models.length)}.`
  if (reading.kind === 'needs-key') return `The server asks for a key (HTTP ${reading.status}). Paste one, or esc back.`
  return `${addressHostPort(baseUrl)} did not answer (${reading.words}). Check the address, or esc back.`
}

function writeNamesUnnamedEndpoint(): boolean {
  return configuredCompatEndpoints().some(endpoint => !endpoint.named)
}

async function addCompatEndpoint(input: { baseUrl: string; name: string; key: string; model?: string }): Promise<{ ok: boolean; receipt: string }> {
  try {
    writeEndpoint(input.name, { baseUrl: input.baseUrl, ...(input.model ? { models: [input.model] } : {}) })
  } catch (error) {
    return { ok: false, receipt: errorMessage(error) }
  }
  if (input.key) {
    const stored = await storeCompatApiKeyLogin(input.name, input.key)
    if (!stored.stored) return { ok: true, receipt: `${input.name} added at ${input.baseUrl}; its key was not stored (${stored.receipt}) — /logins compat/${input.name} takes it.` }
  } else {
    await refreshCompatCatalogues({ force: true, name: input.name })
  }
  const endpoint = configuredCompatEndpoints().find(entry => entry.name === input.name)
  const count = endpoint === undefined ? 0 : compatEndpointModelIds(endpoint).length
  return {
    ok: true,
    receipt: `${input.name} added at ${input.baseUrl} · ${countWords(count)} · /model shows them under ${input.name}${input.key ? ' · key stored (auth-scoped, mode 600)' : ''}`,
  }
}

type AddEndpointStep = 'address' | 'name' | 'key' | 'reading' | 'model' | 'confirm' | 'writing'

export interface AddEndpointState {
  step: AddEndpointStep
  baseUrl: string
  name: string
  key: string
  model?: string
  note: string | null
  found: string | null
}

export interface AddEndpointMove {
  state: AddEndpointState
  draft: string
  next?: 'read' | 'write'
  done?: { ok: boolean; receipt: string }
}

export const ADD_ENDPOINT_START: AddEndpointState = { step: 'address', baseUrl: '', name: '', key: '', note: null, found: null }

export function addEndpointPrompt(step: AddEndpointStep): string | null {
  if (step === 'address') return 'Address: '
  if (step === 'name') return 'Name: '
  if (step === 'key') return ADD_ENDPOINT_KEY_PROMPT
  if (step === 'model') return ADD_ENDPOINT_MODEL_PROMPT
  return null
}

export function addEndpointHeading(state: AddEndpointState): string {
  return state.baseUrl && state.step !== 'address' ? `${ADD_ENDPOINT_TITLE} · ${addressHostPort(state.baseUrl)}` : ADD_ENDPOINT_TITLE
}

export function addEndpointInfoLines(state: AddEndpointState, draft: string): string[] {
  return [
    ...(state.step === 'address' ? [ADD_ENDPOINT_ADDRESS_LINE] : []),
    ...(state.step === 'name' ? [`Its models will be compat/${draft.trim() || '<name>'}/<model>.`] : []),
    ...(state.step === 'reading' ? [readingLine(state.baseUrl)] : []),
    ...(state.found !== null && state.step !== 'address' && state.step !== 'reading' ? [state.found] : []),
    ...(state.step === 'confirm' ? [UNNAMED_BECOMES_DEFAULT] : []),
    ...(state.step === 'writing' ? [`Writing ${state.name} to your settings…`] : []),
  ]
}

function afterModels(state: AddEndpointState): AddEndpointMove {
  return writeNamesUnnamedEndpoint() ? { state: { ...state, step: 'confirm' }, draft: '' } : { state: { ...state, step: 'writing' }, draft: '', next: 'write' }
}

export function addEndpointSubmit(state: AddEndpointState, raw: string): AddEndpointMove {
  const text = raw.trim()
  const clear = { ...state, note: null }
  if (state.step === 'address') {
    const address = endpointAddressOf(text)
    if ('refusal' in address) return { state: { ...clear, note: address.refusal }, draft: raw }
    return { state: { ...clear, step: 'name', baseUrl: address.baseUrl, found: null }, draft: offeredEndpointName(address.baseUrl) }
  }
  if (state.step === 'name') {
    const refusal = endpointNameRefusal(text)
    if (refusal !== null) return { state: { ...clear, note: refusal }, draft: raw }
    return { state: { ...clear, step: 'key', name: text }, draft: '' }
  }
  if (state.step === 'key') return { state: { ...clear, step: 'reading', key: text }, draft: '', next: 'read' }
  if (state.step === 'model' && text) return afterModels({ ...clear, model: text })
  return { state, draft: raw }
}

export function addEndpointConfirm(state: AddEndpointState, choice: string): AddEndpointMove | null {
  return choice === 'add' ? { state: { ...state, step: 'writing' }, draft: '', next: 'write' } : null
}

export function addEndpointBack(state: AddEndpointState): AddEndpointMove | null {
  const clear = { ...state, note: null }
  if (state.step === 'address') return null
  if (state.step === 'name') return { state: { ...clear, step: 'address' }, draft: state.baseUrl }
  if (state.step === 'key') return { state: { ...clear, step: 'name' }, draft: state.name }
  if (state.step === 'model' || state.step === 'confirm') return { state: { ...clear, step: 'key' }, draft: '' }
  return { state, draft: '' }
}

export async function addEndpointRun(state: AddEndpointState, next: 'read' | 'write', opts: { fetchImpl?: typeof fetch } = {}): Promise<AddEndpointMove> {
  if (next === 'write') {
    const outcome = await addCompatEndpoint({ baseUrl: state.baseUrl, name: state.name, key: state.key, ...(state.model ? { model: state.model } : {}) })
    return outcome.ok ? { state, draft: '', done: outcome } : { state: { ...state, step: 'address', note: outcome.receipt }, draft: state.baseUrl }
  }
  const reading = await readEndpointModels(state.baseUrl, state.key, opts)
  if (reading.kind === 'failed') return { state: { ...state, step: 'address', found: null, note: readingResultLine(state.baseUrl, reading) }, draft: state.baseUrl }
  const found = readingResultLine(state.baseUrl, reading)
  if (reading.kind === 'needs-key') return { state: { ...state, step: 'key', found }, draft: '' }
  if (reading.models.length === 0) return { state: { ...state, step: 'model', found }, draft: '' }
  return afterModels({ ...state, found })
}

function hostLimitLine(host: KeyHost): string | null {
  return !host.addressIsYours && writeNamesUnnamedEndpoint()
    ? `Beside your unnamed custom endpoint, ${host.label} is not offered. Name that endpoint in settings (compatProvider.<name>) to offer it.`
    : null
}

function hostKeyEnvWords(host: KeyHost): string {
  return [compatKeyEnvName(host.id), ...host.keyEnv].join(' or ')
}

function hostPrefixLine(host: KeyHost, key: string): string | null {
  return host.keyPrefix !== undefined && !key.startsWith(host.keyPrefix)
    ? `This key does not start with ${host.keyPrefix}, as ${host.label} keys do; it was stored anyway.`
    : null
}

function hostListLine(host: KeyHost): string {
  const endpoint = configuredCompatEndpoints().find(entry => entry.name === host.id)
  if (endpoint === undefined) return hostLimitLine(host) ?? `${host.label} is not offered yet.`
  const where = addressHostPort(endpoint.baseUrl)
  const shownUnder = endpoint.builtIn ? host.label : endpoint.name
  if (!host.liveList && endpoint.builtIn) return `Mercury lists ${countWords(host.models.length)} for ${host.label} · /model shows them under ${host.label}`
  const snapshot = cachedCompatCatalogue(endpoint)
  if (snapshot?.error) {
    const status = /HTTP \d+/.exec(snapshot.error)?.[0] ?? snapshot.error
    const next = /HTTP 40[13]/.test(snapshot.error) ? ' — check the key' : ' — /model retries it'
    return `${where} did not list its models (${status})${next}${endpoint.builtIn && host.models.length > 0 ? ` · the ${countWords(host.models.length)} Mercury knows stay in /model` : ''}`
  }
  const models = compatEndpointModelIds(endpoint)
  if (models.length === 0) return `${where} listed no models yet${host.note !== undefined ? ` · ${host.label} — ${host.note}` : ''}`
  return `${where} listed ${countWords(models.length)} · /model shows them under ${shownUnder}`
}

export function hostAddressRows(host: KeyHost): Array<{ label: string; value: string }> {
  return [{ label: `${host.baseUrl} · Mercury's default`, value: host.baseUrl }, ...(host.otherAddresses ?? []).map(address => ({ label: address, value: address }))]
}

function hostAddressWrite(host: KeyHost, address: string, key: string): 'write' | 'remove' | null {
  const settings = userCompatEndpointSettings(host.id)
  const bare = settings !== undefined && Object.keys(settings).every(field => field === 'baseUrl')
  if (address === host.baseUrl && (key || !host.addressIsYours)) return bare ? 'remove' : settings === undefined || settings.baseUrl === address ? null : 'write'
  return settings?.baseUrl === address ? null : 'write'
}

type HostCardStep = 'address' | 'key' | 'confirm' | 'storing'

export interface HostCardState {
  step: HostCardStep
  id: string
  address: string
  key: string
  note: string | null
  page?: 'asked' | 'opened'
}

export interface HostCardMove {
  state: HostCardState
  draft: string
  next?: 'store'
  done?: { ok: boolean; receipt: string }
}

function hostOf(state: HostCardState): KeyHost {
  const host = keyHostById(state.id)
  if (host === undefined) throw new Error(`compat/${state.id} is not a host Mercury knows`)
  return host
}

function hostAsksAddress(host: KeyHost): boolean {
  return host.addressIsYours === true || (host.otherAddresses?.length ?? 0) > 0
}

export function hostCardStart(host: KeyHost): HostCardMove {
  const address = userCompatEndpointSettings(host.id)?.baseUrl ?? host.baseUrl
  return { state: { step: hostAsksAddress(host) ? 'address' : 'key', id: host.id, address, key: '', note: null }, draft: host.addressIsYours ? address : '' }
}

export function hostCardKeyPage(state: HostCardState): string | null {
  return state.step === 'key' && state.page === undefined ? hostOf(state).keyPage : null
}

export function hostCardPicksAddress(state: HostCardState): boolean {
  return state.step === 'address' && !hostOf(state).addressIsYours
}

export function hostCardPrompt(state: HostCardState): string | null {
  if (state.step === 'address') return hostOf(state).addressIsYours ? 'Address: ' : null
  if (state.step === 'key') return hostOf(state).addressIsYours ? ADD_ENDPOINT_KEY_PROMPT : 'Key: '
  return null
}

export function hostCardLines(state: HostCardState): string[] {
  const host = hostOf(state)
  const title = hostRowLabel(host)
  if (state.step === 'address') return [host.addressIsYours ? title : `${host.label} — which address?`, ...(host.addressIsYours ? [`${host.label} runs on your machine or network; ↵ keeps the address shown.`] : [])]
  if (state.step === 'confirm') return [title, UNNAMED_BECOMES_DEFAULT]
  if (state.step === 'storing') return [title, 'Storing the key and reading the model list…']
  const limit = hostLimitLine(host)
  return [
    title,
    ...(host.note === undefined ? [] : [`${host.label} — ${host.note}`]),
    state.page === 'opened' ? `${host.keyPage} is open in your browser: make a key there, then paste the key here.` : `Make a key at ${host.keyPage}, then paste it here.`,
    ...(limit === null ? [] : [limit]),
    `The key is stored for compat/${host.id} (auth-scoped, mode 600); ${hostKeyEnvWords(host)}, when set, wins over it.`,
  ]
}

export function hostCardChoose(state: HostCardState, address: string): HostCardMove {
  return { state: { ...state, step: 'key', address, note: null }, draft: '' }
}

export function hostCardSubmit(state: HostCardState, raw: string): HostCardMove {
  const host = hostOf(state)
  const text = raw.trim()
  if (state.step === 'address') {
    if (!host.addressIsYours) return { state, draft: raw }
    const address = endpointAddressOf(text || host.baseUrl)
    if ('refusal' in address) return { state: { ...state, note: address.refusal }, draft: raw }
    return hostCardChoose(state, address.baseUrl)
  }
  if (state.step !== 'key' || (!text && !host.addressIsYours)) return { state, draft: raw }
  const next = { ...state, key: text, note: null }
  if (hostAddressWrite(host, state.address, text) !== null && writeNamesUnnamedEndpoint()) return { state: { ...next, step: 'confirm' }, draft: '' }
  return { state: { ...next, step: 'storing' }, draft: '', next: 'store' }
}

export function hostCardConfirm(state: HostCardState, choice: string): HostCardMove | null {
  return choice === 'add' ? { state: { ...state, step: 'storing' }, draft: '', next: 'store' } : null
}

export function hostCardBack(state: HostCardState): HostCardMove | null {
  const host = hostOf(state)
  if (state.step === 'confirm') return { state: { ...state, step: 'key', note: null }, draft: '' }
  if (state.step === 'key' && hostAsksAddress(host)) return { state: { ...state, step: 'address', note: null }, draft: host.addressIsYours ? state.address : '' }
  if (state.step === 'storing') return { state, draft: '' }
  return null
}

export async function hostCardRun(state: HostCardState): Promise<HostCardMove> {
  const host = hostOf(state)
  try {
    const write = hostAddressWrite(host, state.address, state.key)
    const existing = configuredCompatEndpoints().find(endpoint => endpoint.name === host.id)
    if (write === 'write') writeEndpoint(host.id, { ...userCompatEndpointSettings(host.id), baseUrl: state.address }, existing)
    if (write === 'remove') writeEndpoint(host.id, undefined, existing)
  } catch (error) {
    return { state: { ...state, step: 'key', note: errorMessage(error) }, draft: '' }
  }
  if (!state.key) {
    await refreshCompatCatalogues({ force: true, name: host.id })
    return { state, draft: '', done: { ok: true, receipt: hostListLine(host) } }
  }
  const outcome = await storeCompatApiKeyLogin(host.id, state.key)
  if (!outcome.stored) return { state: { ...state, step: 'key', note: outcome.receipt }, draft: '' }
  const prefix = hostPrefixLine(host, state.key)
  const receipt = [`${host.label} API key stored for compat/${host.id} (auth-scoped, mode 600); ${hostKeyEnvWords(host)}, when set, wins over it.`, hostListLine(host), ...(prefix === null ? [] : [prefix])]
  return { state, draft: '', done: { ok: outcome.ok, receipt: receipt.join('\n') } }
}

export function compatCardHostOf(name: string): KeyHost | undefined {
  const host = keyHostById(name)
  if (host === undefined || host.addressIsYours) return host
  const endpoint = configuredCompatEndpoints().find(entry => entry.name === name)
  return endpoint === undefined || endpoint.builtIn === true ? host : undefined
}

export const ENDPOINT_ACTION_ROWS = [
  { label: 'Change the key', value: 'key' },
  { label: 'Remove this endpoint', value: 'remove' },
] as const

export const ENDPOINT_REMOVE_ROWS = [
  { label: 'Remove', value: 'remove' },
  { label: 'Keep it', value: 'keep' },
] as const

export function endpointRemoveLine(name: string): string {
  const endpoint = configuredCompatEndpoints().find(entry => entry.name === name)
  const rented = endpoint?.hostPodId !== undefined && !compatEndpointPodTerminated(endpoint)
  return `Remove ${name}: its settings block and its stored key. Environment keys and the server are untouched.${rented ? ' Its server was started in /llmhost and is not ended by this: end it there.' : ''}`
}

export async function removeEndpoint(name: string): Promise<{ ok: boolean; receipt: string }> {
  try {
    const outcome = await removeLlmHostProvider(name)
    return { ok: true, receipt: outcome.tensorFoldUnregisterError === undefined ? `${name} removed: its settings block and its stored key.` : `${name} removed; ${outcome.tensorFoldUnregisterError}` }
  } catch (error) {
    return { ok: false, receipt: errorMessage(error) }
  }
}
