import type { LlmHostQuestion, LlmHostResult, LlmHostRoad } from '../llm-host/index.js'
import { keptVolumes } from './volumes.js'
import { hostShape } from './cluster.js'
import { heavyWeights, hostShortStorageWords } from './costs.js'
import { HOST_VENDORS, vendorKey, vendorLabel, vendorSetup, vendorStorage, vendorKeyNotice, type HostVendorId } from './vendors/client.js'
import { vendorKeyRows } from '../../commands/cloud/vendorKeys.js'
import { HOST_VENDOR_INFO } from './vendors/vendor.js'
import { bankRowWords, bankState, bytesWords, forgetBankEntry, shortFolder, unservedBankEntries, weightsLine } from './bank.js'
import { BANK_KEYS, type BankActionKind } from './fastLoad.js'
import { LLM_HOST_SEARCH_MIN_CHARS, LLM_HOST_WORDS } from '../../commands/llmhost/words.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { configuredCompatEndpoints, resolveCompatApiKey, isCompatEndpointCredentialed } from '../roads/openaicompat/compatAccounts.js'
import { inspectCompatServer } from '../roads/openaicompat/compatProbe.js'
import { cachedCompatCatalogue, refreshCompatCatalogues, rememberCompatCatalogue } from '../roads/openaicompat/compatCatalogue.js'
import { currentHostRecipes, currentPrivateHostRecipes } from './recipesFile.js'
import { choosePrivateRecipesFile, privateRecipesRow, PRIVATE_RECIPES_ROW } from './privateRecipes.js'
import { HF_OFFLINE_WORDS, huggingFaceHubBase, huggingFaceTokenRead, huggingFaceTokenUnreadNote, pickHuggingFaceModel, searchHuggingFace, type DerivedHfRecipe, type HfModel, type HfSearchOutcome } from './hfRecipes.js'
import type { HostRecipe } from './recipes.js'
import type { HostOffer, RunpodClient } from './runpod.js'
import { hostRecords, type HostRecord } from './store.js'
import { hostLinkObservations, hostMachineTrouble } from './reliability.js'
import { activeHostWatches } from './jobs.js'
import { BOX_RECIPES } from './boxRecipes.js'
import { HOST_SCREEN_READ_MS, doorList, doorReading, doorTitle, doorVendorGroup, searchNote, type DoorBox, type DoorMachines, type DoorPod, type DoorRead, type DoorSearch } from './doorList.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

type Ask = Parameters<LlmHostRoad>[0]
type Emit = Parameters<LlmHostRoad>[1]
interface DoorVendor extends Pick<RunpodClient, 'offers' | 'watchOffer' | 'create' | 'pods' | 'get' | 'stop' | 'terminate' | 'logs' | 'rateLimitPolicy' | 'shapes'> {
  vendor: string
  label: string
}
interface ModelDoorDeps {
  stock: (vendor: HostVendorId, signal: AbortSignal) => Promise<{ offers: readonly HostOffer[]; shapes: readonly HostOffer[] }>
  machines?: (vendor: HostVendorId, signal: AbortSignal) => Promise<{ pods: readonly Omit<DoorPod, 'vendor'>[]; complete: boolean; volumes?: DoorMachines['volumes'] }>
  forgetEnded?: (pods: readonly DoorPod[]) => Promise<readonly string[]>
  readMs?: number
  records: () => readonly HostRecord[]
  road: LlmHostRoad
  connect?: () => Promise<boolean>
  connectVendor?: (vendor: HostVendorId) => Promise<boolean>
  manageKey?: (vendor: HostVendorId) => Promise<boolean>
  boxes?: () => readonly DoorBox[] | Promise<readonly DoorBox[]>
  vendors?: readonly DoorVendor[]
  rentVendor?: (vendor: DoorVendor, offer: HostOffer, ask: Ask, emit: Emit, signal: AbortSignal) => Promise<LlmHostResult>
  startBox?: (box: DoorBox, boxRecipe: string, ask: Ask, emit: Emit, signal: AbortSignal) => Promise<LlmHostResult>
  budgetLines?: typeof budgetLines
  qualityWords?: (recipe: HostRecipe) => string
  thinkingWords?: (recipe: HostRecipe) => string
  confirmRental?: Ask
  initialModel?: string
  hfSearch?: (query: string, signal: AbortSignal) => Promise<HfSearchOutcome>
  hfPick?: (model: HfModel, signal: AbortSignal) => Promise<{ ok: true; row: DerivedHfRecipe } | { ok: false; words: string }>
  watch?: (recipe: HostRecipe) => Promise<LlmHostResult | undefined>
  bank?: (action: 'open' | BankActionKind, recipe: HostRecipe) => Promise<LlmHostResult | undefined>
}
type RoadDeps = Pick<ModelDoorDeps, 'road' | 'confirmRental' | 'thinkingWords'>
type RecipeFacts = HostRecipe & { weightsGb?: number; setup?: { engineMinutes?: number; weightsMinutes?: number; loadMinutes?: number } }
const legacyAsks = new WeakSet<Ask>()
const initialModels = new WeakMap<Ask, string>()
export const isHostDoorReentry = (ask: Ask): boolean => legacyAsks.has(ask)
export const initialDoorModel = (ask: Ask): string | undefined => initialModels.get(ask)
export const modelTitle = doorTitle
export const sameModelTitle = (a: string, b: string): boolean => a.replace(/[^a-z0-9]/gi, '').toLowerCase() === b.replace(/[^a-z0-9]/gi, '').toLowerCase()
const hourly = (price: number): string => '$' + price.toFixed(2) + '/hr'
const shape = hostShape
const flag = (recipe: HostRecipe, name: string): string | undefined => {
  const at = recipe.flags.indexOf(name)
  return at < 0 ? undefined : recipe.flags[at + 1]
}
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
const context = (recipe: HostRecipe): number | undefined => recipe.contextPerSlot ?? recipe.context
const tokens = (value?: number): string => value === undefined ? 'engine default' : value.toLocaleString('en-US') + ' tokens'
const conversationWords = (recipe: HostRecipe): string => {
  const count = positive(Number(flag(recipe, '--parallel')))
  return count ? count + ' × ' + tokens(context(recipe)) : tokens(context(recipe))
}
function budgetLines(_recipe: HostRecipe, _gpuMemoryGb: number): readonly string[] {
  return []
}
function qualityWords(recipe: HostRecipe): string {
  const variant = recipe.label.split(' · ').slice(1).join(' · ').replace(/^found on Hugging Face · not booted by Mercury · /, '').replace(/^(?:GGUF|safetensors) /, '')
  const bits = /(?:^|[-_])Q(\d+)/.exec(variant)?.[1]
  if (bits) return 'Balanced · ' + bits + '-bit'
  if (variant === 'FP8') return 'Best quality · ' + variant.slice(2) + '-bit FP8'
  if (variant === 'NVFP4') return 'Fast crew · NVFP4'
  return variant || 'Original quality'
}
function thinkingWords(recipe: HostRecipe): string {
  const raw = flag(recipe, '--chat-template-kwargs')
  if (raw) try {
    const value = JSON.parse(raw) as { reasoning_effort?: unknown }
    if (typeof value.reasoning_effort === 'string') return value.reasoning_effort
  } catch (error) { passedOver(error) }
  return 'engine default'
}
const requiredMemory = (recipe: HostRecipe): number => positive((recipe as RecipeFacts).weightsGb) ?? recipe.vramGb * recipe.count
const fits = (box: DoorBox, recipe: HostRecipe): boolean => (box.models === undefined || box.models.includes(modelTitle(recipe))) && box.memoryGb >= requiredMemory(recipe)
const boxName = (box: DoorBox): string => box.kind === 'this-computer' ? 'this computer' : box.name
type HfLookup = HfSearchOutcome | { state: 'fetching'; settled: Promise<void> }
function hfSearchMemory(deps: ModelDoorDeps, signal: AbortSignal): { lookup: (query: string) => HfLookup | undefined; pick: (model: HfModel) => Promise<{ ok: true; row: DerivedHfRecipe } | { ok: false; words: string }> } {
  const results = new Map<string, HfSearchOutcome>()
  const inflight = new Map<string, Promise<void>>()
  const search = deps.hfSearch ?? (async (query: string, abort: AbortSignal) => {
    const tokenRead = huggingFaceTokenRead()
    const outcome = await searchHuggingFace(query, { signal: abort, base: huggingFaceHubBase(), token: tokenRead.state === 'ok' ? tokenRead.token : undefined })
    if (outcome.state === 'offline' && tokenRead.state === 'unread') return { state: 'offline', words: outcome.words + ' · ' + huggingFaceTokenUnreadNote(tokenRead.error) }
    return outcome
  })
  const pick = deps.hfPick ?? (async (model: HfModel, abort: AbortSignal) => {
    const tokenRead = huggingFaceTokenRead()
    const outcome = await pickHuggingFaceModel(model, { signal: abort, base: huggingFaceHubBase(), token: tokenRead.state === 'ok' ? tokenRead.token : undefined })
    if (!outcome.ok && tokenRead.state === 'unread') return { ok: false, words: outcome.words + ' · ' + huggingFaceTokenUnreadNote(tokenRead.error) }
    return outcome
  })
  return {
    lookup: query => {
      if (query.length < LLM_HOST_SEARCH_MIN_CHARS) return undefined
      const ready = results.get(query)
      if (ready) return ready
      let settled = inflight.get(query)
      if (!settled) {
        settled = search(query, signal).then(outcome => { results.set(query, outcome) }, () => { results.set(query, { state: 'offline', words: HF_OFFLINE_WORDS }) }).finally(() => inflight.delete(query))
        inflight.set(query, settled)
      }
      return { state: 'fetching', settled }
    },
    pick: model => pick(model, signal),
  }
}
function rentalSentence(offer: HostOffer, thinking = thinkingWords(offer.recipe)): string {
  return modelTitle(offer.recipe) + ' · ' + shape(offer.recipe) + ' · ' + hourly(offer.price) + (offer.dataCenter ? ' · ' + offer.dataCenter : '') + '\n' + qualityWords(offer.recipe) + ' · ' + conversationWords(offer.recipe) + ' · thinking ' + thinking + '\n' + offer.recipe.diskGb + ' GB disk extra · Runpod bills it per GB-month (runpod.io/pricing). Billing starts now and continues after closing.'
}
export function modelDoorRoad(road: LlmHostRoad, title: string): LlmHostRoad {
  return async (ask, emit, signal) => {
    const linked: Ask = plan => ask(plan)
    initialModels.set(linked, title)
    try { return await road(linked, emit, signal) } finally { initialModels.delete(linked) }
  }
}

export function hostRunModelRows(boxes: readonly DoorBox[] = []): { id: string; name: string; tag: string; ctx: string; group: string; action: true; searchableAction: true }[] {
  const records = hostRecords()
  const endpoints = configuredCompatEndpoints()
  const recipes = currentHostRecipes()
  return [...new Set(recipes.map(modelTitle))].filter(title => !records.some(record => record.status === 'RUNNING' && record.provider && endpoints.some(endpoint => endpoint.name === record.provider) && recipes.some(recipe => recipe.id === record.recipe && modelTitle(recipe) === title))).map(title => ({ id: 'host-run:' + title, name: title, tag: 'run it → /llmhost' + (boxes.some(box => box.kind === 'this-computer' && /darwin|mac/i.test(box.os) && recipes.some(recipe => modelTitle(recipe) === title && fits(box, recipe))) ? ' · run it on this Mac →' : ''), ctx: '', group: 'Run a model', action: true, searchableAction: true }))
}

export function hostEndpointChoice<T extends { id: string; name: string; tag: string; action?: boolean }>(row: T): T[] {
  if (!row.id.startsWith('__mercury_connect__:compat/')) return [row]
  const name = row.id.slice('__mercury_connect__:compat/'.length)
  const endpoint = configuredCompatEndpoints().find(item => item.name === name)
  if (!endpoint || !isCompatEndpointCredentialed(endpoint)) return [row]
  const snapshot = cachedCompatCatalogue(endpoint)
  const retry = { ...row, id: 'host-retry:' + name, searchableAction: true, name: endpoint.label + ' · Retry this server →', tag: snapshot?.error ? 'server is not answering' : 'no models listed', action: true }
  return snapshot?.error
    ? [retry, { ...row, id: 'host-remove:' + name, searchableAction: true, name: endpoint.label + ' · Remove this endpoint →', tag: 'Delete only this endpoint and its stored key; the server is untouched.', action: true }]
    : [retry]
}
export async function removeHostEndpoint(name: string): Promise<string> {
  const endpoint = configuredCompatEndpoints().find(item => item.name === name)
  if (!endpoint) return 'This endpoint is no longer registered.'
  if (!cachedCompatCatalogue(endpoint)?.error) return 'This server is answering or has not been checked. Remove it in /llmhost → A server that’s already running → Remove.'
  try {
    const { removeLlmHostProvider } = await import('../llm-host/index.js')
    removeLlmHostProvider(name)
    return 'Removed custom endpoint ' + name + ' · nothing else changed'
  } catch (error) {
    return 'Could not remove custom endpoint ' + name + ' · ' + String(error)
  }
}
export async function retryHostEndpoint(name: string): Promise<string> {
  const endpoint = configuredCompatEndpoints().find(item => item.name === name)
  if (!endpoint) return 'This endpoint is no longer registered.'
  await refreshCompatCatalogues({ name, force: true })
  const snapshot = cachedCompatCatalogue(endpoint)
  return snapshot?.models.length && !snapshot.error ? endpoint.label + ' · ' + snapshot.models.length + ' models ready' : endpoint.label + ' · server is not answering or lists no models · retry when it is ready; the endpoint is still registered'
}

async function switchRunning(record: HostRecord, recipe: HostRecipe, ask: Ask, signal: AbortSignal): Promise<LlmHostResult | undefined> {
  for (;;) {
    const endpoint = configuredCompatEndpoints().find(row => row.name === record.provider)
    if (!endpoint) return { ok: false, words: 'This machine’s endpoint is no longer registered. Open Machines I’m paying for to resume setup.' }
    try {
      const reading = await inspectCompatServer(endpoint, { key: resolveCompatApiKey(hostEnv(), endpoint.name)?.key, signal })
      const model = reading.models.find(name => name === recipe.model || name === modelTitle(recipe)) ?? (reading.models.length === 1 ? reading.models[0] : undefined)
      if (!model) throw new Error('The registered server is not listing this model.')
      signal.throwIfAborted()
      rememberCompatCatalogue(endpoint, reading)
      const id = 'compat/' + (endpoint.named ? endpoint.name + '/' : '') + model
      const result = await getFocusedSessionConnector().setModel(id)
      return result.state === 'refused'
        ? { ok: false, words: 'Model switch refused: ' + result.detail }
        : { ok: true, model: id, registered: true, words: (result.state === 'queued' ? 'Next turn will use: ' : 'This session’s model: ') + modelTitle(recipe) + ' · machine ' + record.id + ' · no new rental' }
    } catch {
      if (signal.aborted) return
      const choice = await ask({ step: 'door-retry', title: 'Server is not answering', found: 'The registered endpoint for machine ' + record.id + ' could not serve this model. It is still registered; no new rental was made.', willRun: 'Escape closes without changing the model.', rows: [{ value: 'retry', label: 'Retry this server' }, { value: 'back', label: 'Back to the model' }] })
      if (choice !== 'retry') return
    }
  }
}

async function enterRoad(deps: RoadDeps, ask: Ask, emit: Emit, signal: AbortSignal, route?: string, recipe?: HostRecipe, offer?: HostOffer, vendor?: DoorVendor): Promise<LlmHostResult> {
  let selecting = Boolean(recipe)
  let chosenOffer = offer
  const bridge: Ask = async plan => {
    if (plan.step === 'where' && route) return route
    if (selecting && plan.step === 'rental-vendor') return vendor?.vendor ?? 'runpod'
    if (selecting && plan.step === 'budget') return ''
    if (selecting && plan.step === 'models') return modelTitle(recipe!)
    if (selecting && chosenOffer && plan.step === 'offers') {
      const selected = plan.rows?.find(row => row.label.startsWith(chosenOffer!.recipe.label + ' · ' + shape(chosenOffer!.recipe) + ' · ' + hourly(chosenOffer!.price) + (heavyWeights(chosenOffer!.recipe) ? ' · ' + hostShortStorageWords(chosenOffer!.recipe) : '') + ' · ' + (vendor?.label ?? 'Secure Cloud') + (chosenOffer!.dataCenter ? ' · ' + chosenOffer!.dataCenter : '') + (chosenOffer!.hostingType ? ' · ' + chosenOffer!.hostingType : '')))
      if (!selected) throw new Error('That offer changed. Open the model again for fresh stock and prices; no machine was created.')
      return selected.value
    }
    if (plan.step === 'rent-confirm' && chosenOffer && selecting) {
      if (deps.confirmRental) {
        selecting = false
        chosenOffer = undefined
        return deps.confirmRental(plan)
      }
      const expected = chosenOffer.recipe.label + ' · ' + shape(chosenOffer.recipe) + ' · ' + hourly(chosenOffer.price) + (chosenOffer.dataCenter ? ' · ' + chosenOffer.dataCenter : '') + (chosenOffer.hostingType ? ' · ' + chosenOffer.hostingType : '')
      if (plan.found !== expected) throw new Error('That offer changed. Open the model again for fresh stock and prices; no machine was created.')
      const picked = chosenOffer
      selecting = false
      chosenOffer = undefined
      const disclosure = vendor ? vendor.label + ' · ' + modelTitle(picked.recipe) + ' · ' + shape(picked.recipe) + ' · ' + hourly(picked.price) + (picked.dataCenter ? ' · ' + picked.dataCenter : '') + (picked.hostingType ? ' · ' + picked.hostingType : '') + '\n' + qualityWords(picked.recipe) + ' · ' + conversationWords(picked.recipe) + ' · thinking ' + (deps.thinkingWords ?? thinkingWords)(picked.recipe) + '\n' + vendorStorage(vendor.vendor as HostVendorId) + '\n' + vendorKeyNotice(vendor.vendor as HostVendorId) + '\nBilling starts now and continues after closing. Setup failures pause; Resume or Terminate.' : rentalSentence(picked, (deps.thinkingWords ?? thinkingWords)(picked.recipe))
      return ask({ step: 'door-confirm', title: 'Confirm the rental', found: disclosure, willRun: '', rows: [{ value: 'rent', label: 'Confirm ' + hourly(picked.price) + (vendor ? '' : ' + storage') }, { value: 'cancel', label: 'Cancel' }] })
    }
    if (selecting && plan.step === 'rent-confirm') selecting = false
    return ask(plan)
  }
  legacyAsks.add(bridge)
  try { return await deps.road(bridge, emit, signal) } finally { legacyAsks.delete(bridge) }
}

export function rentDoorVendor(road: LlmHostRoad, vendor: DoorVendor, offer: HostOffer, ask: Ask, emit: Emit, signal: AbortSignal): Promise<LlmHostResult> {
  return enterRoad({ road, confirmRental: ask }, ask, emit, signal, 'rent', offer.recipe, offer, vendor)
}

type Outcome<T> = { state: 'answered'; value: T } | { state: 'failed'; error: unknown } | { state: 'silent' }
type ScreenRead = DoorRead & { detail?: string }
const seconds = (ms: number): string => Math.round(ms / 1000) + ' s'
function statusOf(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') return error.status
  const found = /HTTP\s+(\d{3})/.exec(errorMessage(error))
  return found ? Number(found[1]) : undefined
}
function scrubbed(vendor: HostVendorId, error: unknown): string {
  const key = vendorKey(vendor)
  const text = errorMessage(error)
  return key ? text.split(key).join('[redacted]') : text
}

function doorReads(deps: ModelDoorDeps, signal: AbortSignal, emit: Emit) {
  const readMs = deps.readMs ?? HOST_SCREEN_READ_MS
  const reads = new Map<HostVendorId, ScreenRead>()
  const machines = new Map<HostVendorId, DoorMachines>()
  const keys = new Map<HostVendorId, string>()
  let notices: readonly string[] = []
  let wake = (): void => {}
  let changed = new Promise<void>(resolve => { wake = resolve })
  let pending: Promise<unknown> = Promise.resolve()
  let run: AbortController | undefined
  const rereading = <T extends { state: string; refreshing?: true }>(read: T | undefined): T | undefined => read?.state === 'answered' ? { ...read, refreshing: true } : undefined
  const bump = (): void => {
    const done = wake
    changed = new Promise<void>(resolve => { wake = resolve })
    done()
  }
  const timed = <T,>(label: string, read: (abort: AbortSignal) => Promise<T>, abort: AbortSignal): Promise<Outcome<T>> => {
    const deadline = new AbortController()
    const timer = startTimeout(() => deadline.abort(new Error(label + ' did not answer in ' + seconds(readMs))), readMs)
    return read(AbortSignal.any([abort, deadline.signal])).then(
      (value): Outcome<T> => ({ state: 'answered', value }),
      (error: unknown): Outcome<T> => deadline.signal.aborted ? { state: 'silent' } : { state: 'failed', error },
    ).finally(() => stopTimeout(timer))
  }
  const start = (): void => {
    run?.abort()
    const current = new AbortController()
    run = current
    const abort = AbortSignal.any([signal, current.signal])
    for (const id of HOST_VENDORS) {
      const key = vendorKey(id)
      if (keys.get(id) === key) continue
      reads.delete(id)
      machines.delete(id)
      if (key) keys.set(id, key)
      else keys.delete(id)
    }
    notices = []
    const found: DoorPod[] = []
    let complete = true
    const stock = (id: HostVendorId): Promise<void> => timed(vendorLabel(id) + ' stock', read => deps.stock(id, read), abort).then(outcome => {
      if (current.signal.aborted) return
      reads.set(id, outcome.state === 'answered'
        ? { state: 'answered', ...outcome.value }
        : outcome.state === 'silent'
          ? { state: 'silent', offers: [], shapes: [], detail: vendorLabel(id) + ' did not answer its stock read in ' + seconds(readMs) + '. The other vendors are shown; nothing was rented.' }
          : { state: 'failed', offers: [], shapes: [], status: statusOf(outcome.error), detail: scrubbed(id, outcome.error) })
      bump()
    })
    const listed = (id: HostVendorId): Promise<void> => deps.machines === undefined ? Promise.resolve() : timed(vendorLabel(id) + ' machines', read => deps.machines!(id, read), abort).then(outcome => {
      if (current.signal.aborted) return
      if (outcome.state === 'answered') {
        const pods = outcome.value.pods.map(pod => ({ ...pod, vendor: id }))
        found.push(...pods)
        complete &&= outcome.value.complete
        machines.set(id, { state: 'answered', pods, volumes: outcome.value.volumes })
      } else {
        complete = false
        machines.set(id, { state: outcome.state, pods: [] })
      }
      bump()
    })
    const vendors = HOST_VENDORS.filter(id => vendorKey(id)).map(async id => {
      reads.set(id, rereading(reads.get(id)) ?? { state: 'reading', offers: [], shapes: [] })
      if (deps.machines) machines.set(id, rereading(machines.get(id)) ?? { state: 'reading', pods: [] })
      const missing = await vendorSetup(id, abort).then(Boolean, passedOverAs(true))
      if (current.signal.aborted) return
      if (missing) {
        complete = false
        reads.set(id, { state: 'setup', offers: [], shapes: [] })
        if (deps.machines) machines.set(id, { state: 'failed', pods: [] })
        bump()
        return
      }
      await Promise.all([stock(id), listed(id)])
    })
    pending = Promise.all(vendors).then(async () => {
      if (current.signal.aborted || !complete || deps.forgetEnded === undefined) return
      const lines = await deps.forgetEnded(found)
      if (!lines.length || current.signal.aborted) return
      for (const line of lines) emit({ title: LLM_HOST_WORDS.paid, words: line })
      notices = lines
      bump()
    }).catch(passedOver)
  }
  return { start, stop: (): void => run?.abort(), reads, machines, notices: () => notices, changed: () => changed, settled: () => pending }
}

export async function runModelDoor(ask: Ask, emit: Emit, signal: AbortSignal, deps: ModelDoorDeps): Promise<LlmHostResult> {
  const screen = doorReads(deps, signal, emit)
  try { return await modelDoor(ask, emit, signal, deps, screen) } finally { screen.stop() }
}

async function modelDoor(ask: Ask, emit: Emit, signal: AbortSignal, deps: ModelDoorDeps, screen: ReturnType<typeof doorReads>): Promise<LlmHostResult> {
  const stopped = (): LlmHostResult => ({ ok: false, words: 'Kept things as they are.' })
  let title = deps.initialModel
  let focus: { vendor: HostVendorId; recipe: HostRecipe; watch?: boolean } | undefined
  let landing: string | undefined
  let returnTo: string | undefined
  let awaiting: HostVendorId | undefined
  const search = hfSearchMemory(deps, signal)
  let query = ''
  let notice = ''
  let reread = true
  const asked = (question: LlmHostQuestion, ...wakes: Promise<unknown>[]): Promise<string | null | undefined> => Promise.race([ask(question), ...wakes.map(wake => wake.then(() => undefined))])
  door: while (!signal.aborted) {
    if (reread) { screen.start(); reread = false }
    const recipes = currentHostRecipes()
    const privateFile = currentPrivateHostRecipes()
    const privateIds = new Set(privateFile.recipes.map(row => row.id))
    if (privateFile.errors.length) notice = [notice, ...privateFile.errors].filter(Boolean).join('\n')
    const boxes = await Promise.resolve(deps.boxes?.() ?? [])
    if (!title) {
      for (;;) {
        const changed = screen.changed()
        const live = search.lookup(query)
        const found: DoorSearch | undefined = live === undefined ? undefined : live.state === 'fetching' ? { query, state: 'fetching', models: [] } : live.state === 'ready' ? { query, state: 'ready', models: live.models } : { query, state: 'offline', models: [], words: live.words }
        const list = doorList({ reads: screen.reads, machines: screen.machines, watches: activeHostWatches(), records: deps.records(), providers: new Set(configuredCompatEndpoints().map(endpoint => endpoint.name)), recipes, boxes, kept: keptVolumes(), privateFile, search: found, readMs: deps.readMs ?? HOST_SCREEN_READ_MS, ...(landing ? { landing } : {}) })
        const note = [notice, ...screen.notices(), searchNote(found)].filter(Boolean).join(' · ')
        const question: LlmHostQuestion = { step: 'door-models', title: 'Which model?', found: '', willRun: '', search: { placeholder: LLM_HOST_WORDS.listSearch, query, ...(note ? { note } : {}) }, list }
        const choice = await asked(question, changed, ...(live?.state === 'fetching' ? [live.settled] : []))
        if (choice === undefined) continue
        if (choice === null) return stopped()
        if (choice.startsWith('search:')) { query = choice.slice(7).trim(); continue }
        notice = ''
        if (choice === 'refresh') { reread = true; continue door }
        if (choice === 'other') return enterRoad(deps, ask, emit, signal)
        if (choice === 'pods') return enterRoad(deps, ask, emit, signal, 'pods')
        if (choice === 'boxes') return enterRoad(deps, ask, emit, signal, 'boxes')
        if (choice === 'bank') return enterRoad(deps, ask, emit, signal, 'fast-load')
        if (choice.startsWith('pod:')) return enterRoad(deps, ask, emit, signal, choice)
        if (choice.startsWith('live:')) {
          const lead = choice.indexOf(':', 5)
          const record = deps.records().find(row => row.id === choice.slice(lead + 1))
          const recipe = record ? recipes.find(row => row.id === record.recipe) ?? record.recipeRow : undefined
          landing = choice
          if (!recipe) continue
          focus = { vendor: choice.slice(5, lead) as HostVendorId, recipe }
          title = modelTitle(recipe)
          break
        }
        if (choice.startsWith('watching:')) return enterRoad(deps, ask, emit, signal, 'watch:' + choice.slice(9))
        if (choice === PRIVATE_RECIPES_ROW) {
          landing = 'heading:host:private'
          const loaded = await choosePrivateRecipesFile(ask, signal)
          if (signal.aborted) return stopped()
          if (loaded) { notice = loaded; reread = true }
          continue door
        }
        if (choice === 'keys' && deps.manageKey) {
          landing = 'heading:host:more'
          const picked = await ask({ step: 'door-keys', title: 'Vendor keys', found: '', willRun: '', rows: [
            ...vendorKeyRows(),
            ...HOST_VENDORS.filter(id => !HOST_VENDOR_INFO[id].signIn && !vendorKey(id) && (id === 'runpod' ? deps.connect : deps.connectVendor)).map(id => ({ value: 'connect:' + id, label: 'Connect ' + vendorLabel(id) + ' →' })),
            { value: 'back', label: 'Back to models' },
          ] })
          if (!picked || signal.aborted) return stopped()
          if (picked.startsWith('key:')) { if (await deps.manageKey(picked.slice(4) as HostVendorId)) reread = true; continue door }
          if (picked.startsWith('connect:')) { const id = picked.slice(8) as HostVendorId; if (await (id === 'runpod' ? deps.connect?.() : deps.connectVendor?.(id))) reread = true; continue door }
          continue
        }
        if (choice.startsWith('connect:')) {
          const id = choice.slice(8) as HostVendorId
          landing = 'heading:' + doorVendorGroup(id)
          if (await (id === 'runpod' ? deps.connect?.() : deps.connectVendor?.(id))) reread = true
          if (signal.aborted) return stopped()
          continue door
        }
        if (choice.startsWith('key:') && deps.manageKey) {
          const id = choice.slice(4) as HostVendorId
          landing = 'heading:' + doorVendorGroup(id)
          if (await deps.manageKey(id)) reread = true
          if (signal.aborted) return stopped()
          continue door
        }
        if (choice.startsWith('why:')) {
          const id = choice.slice(4) as HostVendorId
          landing = 'heading:' + doorVendorGroup(id)
          const read = screen.reads.get(id)
          const parked = read?.status === 401 || read?.status === 403
          const next = await ask({ step: 'door-vendor-error', title: vendorLabel(id), found: read?.detail ?? '', willRun: '', rows: [...(parked ? [] : [{ value: 'retry', label: 'Retry' }]), { value: 'back', label: 'Back' }] })
          if (next === null) return stopped()
          if (next === 'retry') reread = true
          continue door
        }
        const offered = (vendor: HostVendorId, id: string): HostRecipe | undefined => {
          const read = screen.reads.get(vendor)
          return [...(read?.offers ?? []), ...(read?.shapes ?? [])].find(offer => offer.recipe.id === id)?.recipe ?? currentHostRecipes().find(row => row.id === id)
        }
        if (choice.startsWith('open:') || choice.startsWith('watch:')) {
          const lead = choice.indexOf(':') + 1
          const vendor = choice.slice(lead, choice.indexOf(':', lead)) as HostVendorId
          const recipe = offered(vendor, choice.slice(choice.indexOf(':', lead) + 1))
          landing = choice
          if (!recipe) continue
          focus = { vendor, recipe, ...(choice.startsWith('watch:') ? { watch: true } : {}) }
          title = modelTitle(recipe)
          break
        }
        if (choice.startsWith('unserved:')) {
          const entry = unservedBankEntries().find(row => row.name === choice.slice(9))
          landing = choice
          if (!entry) continue
          const held = shortFolder(entry.path) + ' · ' + bytesWords(entry.bytes)
          const answer = await ask({ step: 'door-bank-unserved', title: entry.name, found: held, willRun: 'No recipe of this release serves these weights. Forgetting takes them off the Bank’s list; the folder stays on the drive.', rows: [{ value: 'forget', label: 'Forget · the folder stays on the drive' }, { value: 'cancel', label: 'Keep it listed' }] })
          if (answer === 'forget') {
            forgetBankEntry(entry.key)
            landing = 'heading:host:bank'
            notice = entry.name + ' is off the Bank’s list · ' + held + ' stays on the drive'
          }
          continue
        }
        if (choice.startsWith('banked:')) {
          const recipe = currentHostRecipes().find(row => row.id === choice.slice(7))
          landing = choice
          if (!recipe) continue
          if (!deps.bank) { emit({ title: 'Bank', words: 'The bank is not available here. Nothing was changed.' }); continue }
          const result = await deps.bank('open', recipe)
          if (result) return result
          continue
        }
        if (choice.startsWith('box:')) {
          const at = choice.lastIndexOf(':')
          const box = boxes.find(row => row.name === choice.slice(4, at))
          landing = choice
          if (!box || !deps.startBox) continue
          return deps.startBox(box, choice.slice(at + 1), ask, emit, signal)
        }
        if (choice.startsWith('hf:')) {
          const model = live?.state === 'ready' ? live.models.find(row => row.id === choice.slice(3)) : undefined
          if (!model) continue
          const picked = await search.pick(model)
          if (signal.aborted) return stopped()
          if (!picked.ok) { notice = picked.words; continue }
          title = modelTitle(picked.row.recipe)
          reread = true
          continue door
        }
        if (!recipes.some(recipe => modelTitle(recipe) === choice)) return stopped()
        landing = choice
        title = choice
        break
      }
    }
    if (signal.aborted) break
    const model = title!
    const variantsOf = recipes.filter(recipe => modelTitle(recipe) === model)
    if (!variantsOf.length) return { ok: false, words: 'That model no longer has a recipe. Open /llmhost for the current models.' }
    const qualityKey = (row: HostRecipe): string => row.label.split(' · ').slice(1).join(' · ')
    const vendors = deps.vendors ?? []
    const readOf = (vendor: DoorVendor): ScreenRead | undefined => screen.reads.get(vendor.vendor as HostVendorId)
    const focused = focus
    let recipe: HostRecipe | undefined
    for (;;) {
      const changed = screen.changed()
      const records = deps.records()
      const endpoints = configuredCompatEndpoints()
      const runpod = screen.reads.get('runpod')
      const offers = runpod?.state === 'answered' ? runpod.offers : undefined
      const offerError = runpod !== undefined && runpod.state !== 'answered'
      const vendorOffers = vendors.flatMap(vendor => { const read = readOf(vendor); return read?.state === 'answered' ? read.offers.map(offer => ({ vendor, offer })) : [] })
      const vendorErrors = new Set(vendors.flatMap(vendor => { const read = readOf(vendor); return read && read.state !== 'answered' ? [vendor.vendor] : [] }))
      const allOffers = [...(offers ?? []), ...vendorOffers.map(row => row.offer)]
      const listedRunning = (record: HostRecord): boolean => { const read = screen.machines.get(record.vendor ?? 'runpod'); return read?.state !== 'answered' || read.pods.some(pod => pod.id === record.id && pod.status === 'RUNNING') }
      const running = records.filter(record => record.status === 'RUNNING' && record.provider && endpoints.some(endpoint => endpoint.name === record.provider) && listedRunning(record))
      const runningFor = (name: string) => running.filter(record => recipes.some(recipe => recipe.id === record.recipe && modelTitle(recipe) === name))
      const variants = [...new Set(variantsOf.map(qualityKey))].map(key => {
        const candidates = variantsOf.filter(row => qualityKey(row) === key)
        return allOffers.filter(offer => candidates.some(row => row.id === offer.recipe.id)).sort((a, b) => a.price - b.price)[0]?.recipe ?? candidates[0]!
      }).sort((a, b) => Number(b.verified.by === 'measured') - Number(a.verified.by === 'measured'))
      recipe ??= (focused && variants.find(row => qualityKey(row) === qualityKey(focused.recipe))) ?? variants.find(row => row.id === runningFor(model)[0]?.recipe) ?? variants.find(row => allOffers.some(offer => offer.recipe.id === row.id)) ?? variants[0]!
      const picked = recipe
      const modelOffers = offers?.filter(offer => modelTitle(offer.recipe) === model && qualityKey(offer.recipe) === qualityKey(picked)).sort((a, b) => a.price - b.price) ?? []
      const observations = hostLinkObservations()
      const sorted = [...modelOffers.map(offer => ({ vendor: undefined as DoorVendor | undefined, offer })), ...vendorOffers.filter(row => modelTitle(row.offer.recipe) === model && qualityKey(row.offer.recipe) === qualityKey(picked)).map(row => ({ vendor: row.vendor as DoorVendor | undefined, offer: row.offer }))]
        .map(row => ({ ...row, trouble: hostMachineTrouble((row.vendor?.vendor ?? 'runpod') as HostVendorId, row.offer, observations) }))
        .sort((a, b) => a.trouble.rank - b.trouble.rank || a.offer.price - b.offer.price)
      const rentals = sorted.map((row, i) => { const id = row.vendor?.vendor ?? 'runpod'; return { ...row, value: 'rent:' + id + ':' + sorted.slice(0, i).filter(other => (other.vendor?.vendor ?? 'runpod') === id).length } })
      const live = runningFor(model)
      const quality = deps.qualityWords ?? qualityWords
      const bank = bankState(picked)
      const reading = [...screen.reads].filter(([, read]) => doorReading(read)).map(([id]) => vendorLabel(id))
      const connecting = awaiting !== undefined && returnTo?.startsWith('connect') === true && screen.reads.get(awaiting)?.state === 'reading' ? awaiting : undefined
      const facts = ['QUALITY · ' + quality(picked) + ' · ' + shape(picked), 'CONVERSATIONS × CONTEXT · ' + conversationWords(picked), 'THINKING · ' + (deps.thinkingWords ?? thinkingWords)(picked) + ' · /effort', 'WEIGHTS · ' + weightsLine(picked, bank), ...(reading.length ? ['reading ' + reading.join(', ') + '…'] : [])].join('\n')
      const connected = offers !== undefined || vendors.length > 0
      const rows = [
        ...live.map((record, i) => ({ value: 'running:' + i, label: 'Already running · ' + record.id + ' · switch' })),
        ...rentals.map(row => ({ value: row.value, label: 'Rent · ' + (row.vendor?.label ?? 'Runpod') + ' ' + shape(row.offer.recipe) + ' · ' + hourly(row.offer.price) + (row.offer.dataCenter ? ' · ' + row.offer.dataCenter : '') + (row.offer.hostingType ? ' · ' + row.offer.hostingType : '') + (row.offer.machineId ? ' · machine ' + row.offer.machineId : '') })),
        ...boxes.map((box, i) => ({ value: 'box:' + i, label: boxName(box) + (box.models && !box.models.includes(modelTitle(picked)) ? ' · no local recipe for this model' : fits(box, picked) ? ' · fits (' + box.memoryGb + ' GB) — start here →' : ' · too small: ' + box.memoryGb + ' GB, needs ' + requiredMemory(picked).toLocaleString('en-US', { maximumFractionDigits: 1 })) })),
        { value: 'bank', label: bankRowWords(picked, bank) },
        ...(connected ? [{ value: 'watch', label: rentals.length ? 'Watch stock' : 'No stock · watch' }] : []),
        ...(offers === undefined ? offerError && connecting !== 'runpod' ? [] : [{ value: 'connect', label: 'Connect Runpod →' }] : modelOffers.length ? [] : [{ value: 'retry:runpod', label: 'Runpod · no stock for this quality · Refresh →' }]),
        ...(deps.connectVendor ? HOST_VENDORS.filter(id => id !== 'runpod' && (id === connecting || !vendors.some(row => row.vendor === id))).map(id => ({ value: 'connect:' + id, label: 'Connect ' + vendorLabel(id) + ' →' })) : []),
        ...vendors.filter(row => !vendorErrors.has(row.vendor) && !vendorOffers.some(item => item.vendor === row && modelTitle(item.offer.recipe) === model && qualityKey(item.offer.recipe) === qualityKey(picked))).map(row => ({ value: 'retry:' + row.vendor, label: row.label + ' · no stock for this quality · Refresh →' })),
        ...(deps.manageKey ? vendorKeyRows().filter(row => row.value !== 'key:' + connecting) : []),
        ...(variants.length > 1 ? [{ value: 'quality', label: 'Choose quality →' }] : []),
        ...(privateIds.has(picked.id) ? [privateRecipesRow(privateFile)] : []),
        { value: 'back', label: 'Back to models' },
      ]
      const standing = (value: string | undefined): string | undefined => rows.some(row => row.value === value) ? value : undefined
      const answered = awaiting === undefined ? undefined : [...rentals.filter(row => (row.vendor?.vendor ?? 'runpod') === awaiting).map(row => row.value), 'retry:' + awaiting, 'key:' + awaiting].find(standing)
      const fromVendor = focused ? rentals.find(row => (row.vendor?.vendor ?? 'runpod') === focused.vendor) : undefined
      const initial = standing(returnTo) ?? answered ?? (focused?.watch && connected ? 'watch' : live.length ? 'running:0' : (fromVendor ?? rentals[0])?.value ?? (reading.length ? undefined : rows[0]?.value))
      const choice = await asked({ step: 'door-model', title: model, found: facts, willRun: '', ...(initial ? { initial } : {}), keys: BANK_KEYS.map(row => row.key === 'b' && bank.banked ? { ...row, label: 'bank again' } : row), rows }, changed)
      if (choice === undefined) continue
      if (!choice || signal.aborted) return stopped()
      returnTo = undefined
      awaiting = undefined
      const readAgain = (vendor: HostVendorId): void => { awaiting = vendor; focus = { vendor, recipe: picked }; reread = true }
      if (choice === PRIVATE_RECIPES_ROW) {
        const loaded = await choosePrivateRecipesFile(ask, signal)
        if (!loaded) return stopped()
        notice = loaded; title = undefined; focus = undefined; reread = true
        continue door
      }
      if (choice === 'back') { title = undefined; focus = undefined; break }
      if (choice.startsWith('key:') && deps.manageKey) { const id = choice.slice(4) as HostVendorId; returnTo = choice; if (await deps.manageKey(id)) { readAgain(id); break } continue }
      if (choice === 'connect') { returnTo = choice; if (offerError || await deps.connect?.()) { readAgain('runpod'); break } continue }
      if (choice.startsWith('connect:') && deps.connectVendor) { const id = choice.slice(8) as HostVendorId; returnTo = choice; if (await deps.connectVendor(id)) { readAgain(id); break } continue }
      if (choice.startsWith('retry:')) { returnTo = choice; readAgain(choice.slice(6) as HostVendorId); break }
      if (choice === 'quality') {
        const selected = await ask({ step: 'door-quality', title: 'Choose quality · ' + model, found: '', willRun: '', initial: picked.id, rows: variants.map(row => ({ value: row.id, label: quality(row) + ' · ' + shape(row) + ' · ' + tokens(context(row)) })) })
        if (!selected) return stopped()
        recipe = variants.find(row => row.id === selected) ?? picked
        continue
      }
      if (choice.startsWith('running:')) {
        const record = live[Number(choice.slice(8))]
        if (!record) continue
        const result = await switchRunning(record, recipes.find(row => row.id === record.recipe)!, ask, signal)
        if (result) return result
        continue
      }
      if (choice.startsWith('rent:')) {
        const row = rentals.find(item => item.value === choice)
        if (!row) continue
        if (!row.vendor) return enterRoad(deps, ask, emit, signal, 'rent', row.offer.recipe, row.offer)
        if (deps.rentVendor) return deps.rentVendor(row.vendor, row.offer, ask, emit, signal)
        emit({ title: 'Rental unavailable', words: 'This vendor has no connected rental service. Nothing was rented.' })
        continue
      }
      if (choice === 'watch') {
        if (!deps.watch) return enterRoad(deps, ask, emit, signal, 'rent', picked)
        const result = await deps.watch(picked)
        if (result) return result
        continue
      }
      if (choice === 'bank' || BANK_KEYS.some(row => choice.startsWith(row.value + ':'))) {
        const action = choice === 'bank' ? 'open' : choice.slice(0, choice.indexOf(':')) as BankActionKind
        if (!deps.bank) { emit({ title: 'Bank', words: 'The bank is not available here. Nothing was changed.' }); continue }
        const result = await deps.bank(action, picked)
        if (result) return result
        continue
      }
      if (choice.startsWith('box:')) {
        const box = boxes[Number(choice.slice(4))]
        if (!box || !fits(box, picked)) continue
        if (deps.startBox) {
          const boxRecipe = BOX_RECIPES.find(row => sameModelTitle(row.label.split(' · ')[0]!, modelTitle(picked)))
          if (!boxRecipe) return { ok: false, words: modelTitle(picked) + ' has no local recipe. Nothing was started.' }
          return deps.startBox(box, boxRecipe.id, ask, emit, signal)
        }
        if (box.kind === 'ssh') return enterRoad(deps, ask, emit, signal, 'ssh')
        emit({ title: 'This computer', words: 'Local startup is not available for this recipe yet. Nothing was started.' })
      }
    }
  }
  return stopped()
}
