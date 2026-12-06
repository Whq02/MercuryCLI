import type { LlmHostList, LlmHostListGroup, LlmHostListRow } from '../llm-host/index.js'
import { HOST_REFRESH_CHORD, LLM_HOST_WORDS, hostPaidPodWords, hostVendorKeysWords } from '../../commands/llmhost/words.js'
import { fmtCtx } from '../../screen/model-picker/choice.js'
import { formatDuration } from '../../platform/text/format.js'
import { BOX_RECIPES, boxFitWords, fitsBox } from './boxRecipes.js'
import type { HostBox } from './boxes.js'
import { readBoxService } from './boxService.js'
import { bankFolder, bankFree, bankState, bootMinutes, bytesWords, shortFolder, sizeWords, unservedBankEntries } from './bank.js'
import { fastLoadRecipes } from './fastLoad.js'
import { matchesVolume, volumePrice, type KeptVolume } from './volumes.js'
import { vastBootMinutes } from './vastVolumes.js'
import { bankUploadEstimate } from './keepSafe.js'
import { weightsSourceDefault, weightsSourceWords } from './weightsSource.js'
import { hostShape } from './cluster.js'
import { hostPodBills, hostSpendSoFar } from './costs.js'
import { recipeFits, type HostRecipe } from './recipes.js'
import type { PrivateHostRecipes } from './recipesFile.js'
import type { HostOffer, HostPod } from './runpod.js'
import type { HostRecord } from './store.js'
import { hfRowLabel, HF_NOT_CHAT_WORDS, HF_OFFLINE_WORDS, type HfModel } from './hfRecipes.js'
import { PRIVATE_RECIPES_ROW } from './privateRecipes.js'
import { HOST_VENDORS, vendorKey, vendorLabel, type HostVendorId } from './vendors/client.js'
import { HOST_VENDOR_INFO, type HostKeptVolume, type HostSpend, type HostVendor } from './vendors/vendor.js'
import { VAST_GPU_NAMES } from './vendors/vast.js'

export const HOST_SCREEN_READ_MS = 45_000
const ROWS_SHOWN = 5
const ORDER: readonly string[] = ['runpod', 'vast', 'modal', 'lambda', 'hyperstack', 'verda', 'digitalocean', 'huggingface']

export type DoorBox = Pick<HostBox, 'name' | 'kind' | 'os' | 'memoryGb' | 'unifiedMemory' | 'gpus' | 'engines'> & { models?: readonly string[] }
export type DoorPod = HostPod & { vendor: HostVendorId; stateWords?: ReturnType<NonNullable<HostVendor['stateWords']>>; spent?: HostSpend }
type ReadState = 'reading' | 'answered' | 'failed' | 'silent'
export type DoorRead = { state: ReadState | 'setup'; offers: readonly HostOffer[]; shapes: readonly HostOffer[]; status?: number; refreshing?: true }
export type DoorMachines = { state: ReadState; pods: readonly DoorPod[]; volumes?: readonly HostKeptVolume[]; refreshing?: true }
export type DoorSearch = { query: string; state: 'fetching' | 'ready' | 'offline'; models: readonly HfModel[]; words?: string }
interface DoorListFacts {
  reads: ReadonlyMap<HostVendorId, DoorRead>
  machines: ReadonlyMap<HostVendorId, DoorMachines>
  watches: readonly HostRecord[]
  records: readonly HostRecord[]
  providers: ReadonlySet<string>
  recipes: readonly HostRecipe[]
  boxes: readonly DoorBox[]
  kept: readonly KeptVolume[]
  privateFile: PrivateHostRecipes
  search: DoorSearch | undefined
  readMs: number
  landing?: string
}

export const doorTitle = (recipe: HostRecipe): string => recipe.label.split(' · ')[0]!
const doorListed = (recipe: HostRecipe): boolean => !(recipe.verified.by === 'unverified' && recipe.id.startsWith('hf-'))
const hourly = (price: number): string => '$' + price.toFixed(2) + '/hr'
const needs = (recipe: HostRecipe): string => hostShape(recipe) + ' · ' + sizeWords(recipe.vramGb * recipe.count * (recipe.nodes ?? 1))
const window = (recipe: HostRecipe): number | undefined => recipe.contextPerSlot ?? recipe.context
const ctx = (tokens: number | undefined): string => tokens ? fmtCtx(tokens) + ' ctx' : ''
const tokens = (count: number | undefined): string[] => count ? [count.toLocaleString('en-US') + ' tokens'] : []
const seconds = (ms: number): string => Math.round(ms / 1000) + ' s'
const elapsed = (ms: number): string => ms < 60_000 ? formatDuration(ms) : formatDuration(Math.floor(ms / 60_000) * 60_000, { hideTrailingZeros: true })
const plural = (count: number, one: string, many = one + 's'): string => count + ' ' + (count === 1 ? one : many)
const rank = (id: string): number => { const at = ORDER.indexOf(id); return at < 0 ? ORDER.length : at }
const groupOf = (vendor: HostVendorId): string => 'host:' + vendor
const row = (value: string, name: string, line: string, enter: string, cells: Partial<Pick<LlmHostListRow, 'needs' | 'weights' | 'ctx' | 'price'>> = {}): LlmHostListRow => ({ value, name, needs: cells.needs ?? '', weights: cells.weights ?? '', ctx: cells.ctx ?? '', price: cells.price ?? '', line, enter })
const shown = (rows: readonly LlmHostListRow[]): LlmHostListRow[] => rows.length > ROWS_SHOWN + 1 ? rows.map((entry, at) => at < ROWS_SHOWN ? entry : { ...entry, rest: true }) : [...rows]
const action = (value: string, name: string, line: string, enter: string): LlmHostListRow => ({ ...row(value, name, line, enter), action: true })
const retry = HOST_REFRESH_CHORD + ' tries again'

const doorVendorOrder = (): HostVendorId[] => [...HOST_VENDORS].sort((a, b) => rank(a) - rank(b))
export const doorVendorGroup = groupOf
export const doorReading = (read: { state: string; refreshing?: true }): boolean => read.state === 'reading' || read.refreshing === true

function keptFor(vendor: HostVendorId, offer: HostOffer, kept: readonly KeptVolume[]): KeptVolume | undefined {
  const own = kept.filter(volume => volume.state === 'kept' && matchesVolume(volume, offer.recipe))
  if (vendor === 'runpod') return own.find(volume => volume.kind !== 'vast' && (volume.kind === 'global' || !offer.dataCenter || volume.dataCenter === offer.dataCenter))
  if (vendor === 'vast') return own.find(volume => volume.kind === 'vast' && volume.machineId === offer.machineId)
  return undefined
}

function weights(vendor: HostVendorId, offer: HostOffer, kept: readonly KeptVolume[]): { cell: string; words: string } {
  const recipe = offer.recipe
  const managed = vendor === 'huggingface'
  const volume = keptFor(vendor, offer, kept)
  const source = weightsSourceDefault({ recipe, vendor, managed, volume })
  if (source.kind === 'volume' && volume) return { cell: 'kept volume · ~' + (volume.kind === 'vast' ? vastBootMinutes(recipe, volume) : bootMinutes(recipe, volume)) + ' min', words: weightsSourceWords(source, recipe, volume) }
  if (source.kind === 'bank') return { cell: 'banked · upload ' + bankUploadEstimate(recipe).split(' at ')[0], words: weightsSourceWords(source, recipe) }
  if (managed) return { cell: 'Hugging Face', words: 'Hugging Face · ' + sizeWords(recipe.weightsGb) }
  return { cell: 'Hugging Face · ~' + bootMinutes(recipe) + ' min', words: weightsSourceWords(source, recipe) }
}

const vastCarries = (recipe: HostRecipe): boolean => (recipe.nodes ?? 1) === 1 && Object.values(VAST_GPU_NAMES).some(name => recipeFits(recipe, name, recipe.vramGb, recipe.count))

const STAMP: Readonly<Record<string, number>> = { measured: 0, documented: 1, community: 2, unverified: 3 }
const stampOf = (facts: DoorListFacts, name: string): number => Math.min(...facts.recipes.filter(recipe => doorTitle(recipe) === name).map(recipe => STAMP[recipe.verified.by] ?? 3))
const byTier = (facts: DoorListFacts) => (a: { name: string }, b: { name: string }): number => stampOf(facts, a.name) - stampOf(facts, b.name) || a.name.localeCompare(b.name)
const ownRecipe = (facts: DoorListFacts, recipe: HostRecipe): string[] => facts.privateFile.recipes.some(row => row.id === recipe.id) ? ['private'] : []

function vendorRows(vendor: HostVendorId, read: DoorRead, facts: DoorListFacts): { rows: LlmHostListRow[]; stock: number } {
  const label = vendorLabel(vendor)
  const titles = [...new Set(facts.recipes.filter(doorListed).map(doorTitle))]
  const inStock: { offer: HostOffer; entry: LlmHostListRow }[] = []
  const outOfStock: LlmHostListRow[] = []
  for (const name of titles) {
    const offer = read.offers.filter(item => doorTitle(item.recipe) === name).sort((a, b) => a.price - b.price)[0]
    if (offer) {
      const recipe = offer.recipe
      const remote = facts.machines.get(vendor)?.volumes?.find(volume => volume.model === recipe.model && volume.bytes > 0)
      const arrival = remote ? { cell: 'kept volume · ' + bytesWords(remote.bytes), words: 'kept on ' + vendorLabel(vendor) + ' volume ' + remote.name + ' · ' + bytesWords(remote.bytes) } : weights(vendor, offer, facts.kept)
      const place = offer.dataCenter ?? (offer.machineId ? 'machine ' + offer.machineId : undefined)
      inStock.push({ offer, entry: row('open:' + vendor + ':' + recipe.id, name, [name + ' on ' + label, ...ownRecipe(facts, recipe), ...(place ? [place] : []), ...tokens(window(recipe)), arrival.words, needs(recipe), hourly(offer.price)].join(' · '), 'open the model', { needs: needs(recipe), weights: arrival.cell, ctx: ctx(window(recipe)), price: hourly(offer.price) }) })
      continue
    }
    const known = read.shapes.filter(item => doorTitle(item.recipe) === name).sort((a, b) => a.price - b.price)[0]?.recipe ?? (vendor === 'vast' ? facts.recipes.find(recipe => doorTitle(recipe) === name && vastCarries(recipe)) : vendor === 'runpod' ? facts.recipes.find(recipe => doorTitle(recipe) === name && doorListed(recipe)) : undefined)
    if (!known) continue
    outOfStock.push({ ...row('watch:' + vendor + ':' + known.id, name, [name + ' on ' + label, ...ownRecipe(facts, known), ...tokens(window(known)), 'out of stock now', 'its screen offers a watch that rents it at your price ceiling', needs(known)].join(' · '), 'open the model', { needs: needs(known), weights: 'out of stock', ctx: ctx(window(known)) }), dim: true })
  }
  inStock.sort((a, b) => a.offer.price - b.offer.price || byTier(facts)(a.entry, b.entry))
  return { rows: shown([...inStock.map(item => item.entry), ...outOfStock.sort(byTier(facts))]), stock: inStock.length }
}

function vendorGroup(vendor: HostVendorId, facts: DoorListFacts): LlmHostListGroup {
  const id = groupOf(vendor)
  const info = HOST_VENDOR_INFO[vendor]
  const name = info.group ?? vendorLabel(vendor).toUpperCase()
  const signIn = info.signIn
  const credential = info.keyWord.endsWith('key') ? 'key' : info.keyWord
  const read = facts.reads.get(vendor)
  if (read === undefined) {
    const status = signIn ? signIn.missing : 'no ' + credential + ' — ↵ attaches one'
    return { id, name, status, act: { value: 'connect:' + vendor, words: signIn ? signIn.act : 'attach a ' + credential }, folded: true, rows: [] }
  }
  const connected = signIn ? signIn.connected : credential + ' connected'
  const reading = connected + ' · reading stock and prices…'
  const refresh = { value: 'refresh', words: LLM_HOST_WORDS.listRefresh }
  if (read.state === 'setup') return { id, name, status: connected + ' · ' + vendorLabel(vendor) + '’s tool is not installed — ↵ installs it', act: { value: 'connect:' + vendor, words: 'install its tool' }, rows: [] }
  if (read.state === 'reading') return { id, name, status: reading, act: refresh, rows: [] }
  if (read.state === 'silent') return { id, name, status: 'did not answer in ' + seconds(facts.readMs) + ' — ' + retry + ' · ↵ shows why', act: { value: 'why:' + vendor, words: 'show why' }, rows: [] }
  if (read.state === 'failed') {
    const refused = read.status === 401 || read.status === 403
    if (refused && !signIn) return { id, name, status: credential + ' refused (HTTP ' + read.status + ') — ↵ replaces it', act: { value: 'key:' + vendor, words: 'replace the ' + credential }, rows: [] }
    const what = refused && signIn ? (read.status === 401 ? signIn.refused : 'permission refused (HTTP ' + read.status + ')') : 'could not be read' + (read.status ? ' (HTTP ' + read.status + ') — ' + retry : ' — ' + retry)
    return { id, name, status: what + ' · ↵ shows why', act: { value: 'why:' + vendor, words: 'show why' }, rows: [] }
  }
  const { rows, stock } = vendorRows(vendor, read, facts)
  const volumes = (facts.machines.get(vendor)?.volumes?.filter(volume => volume.bytes > 0).length ?? 0) + facts.kept.filter(volume => volume.state === 'kept' && (vendor === 'vast' ? volume.kind === 'vast' : vendor === 'runpod' && volume.kind !== 'vast')).length
  const kept = volumes ? [plural(volumes, 'kept volume')] : []
  const count = rows.length ? stock + ' of ' + plural(rows.length, 'model') + ' in stock' : 'none of Mercury’s models fits what it offers now'
  return { id, name, status: read.refreshing ? reading : (info.heading ? [connected, ...kept] : [connected, count, ...kept]).join(' · '), ...(info.heading && !read.refreshing ? { trailing: info.heading } : {}), ...(rows.length ? {} : { act: refresh }), rows }
}

function machineRow(pod: DoorPod, facts: DoorListFacts, now: number): LlmHostListRow {
  const record = facts.records.find(entry => entry.id === pod.id)
  const recipe = record ? facts.recipes.find(entry => entry.id === record.recipe) ?? record.recipeRow : undefined
  const started = Date.parse(record?.startedAt ?? pod.startedAt ?? pod.createdAt)
  const age = Number.isFinite(started) ? ' ' + elapsed(Math.max(0, now - started)) : ''
  const setup = record && ['queued', 'starting', 'running'].includes(record.jobState ?? '') ? 'setting up' + (record.step ? ' · ' + record.step : '') : undefined
  const told = pod.stateWords
  const state = setup ?? (told ? told.state + (hostPodBills(pod) ? age : '') : pod.status === 'RUNNING' ? 'running' + age : pod.status === 'EXITED' ? 'stopped · disk bills' : pod.status.toLowerCase() + age)
  const live = recipe !== undefined && record?.provider !== undefined && facts.providers.has(record.provider) && pod.status === 'RUNNING'
  const value = live ? 'live:' + pod.vendor + ':' + pod.id : 'pod:' + (pod.vendor === 'runpod' ? pod.id : pod.vendor + ':' + pod.id)
  return row(value, recipe ? doorTitle(recipe) : pod.name, hostPaidPodWords(pod, record, now), live ? 'open the model' : 'open its controls', { needs: vendorLabel(pod.vendor) + (recipe ? ' · ' + hostShape(recipe) : ''), weights: state, ctx: ctx(recipe ? window(recipe) : undefined), price: hostPodBills(pod) ? hourly(pod.cost) : '$0 now' })
}

function watchRow(record: HostRecord, facts: DoorListFacts): LlmHostListRow {
  const recipe = facts.recipes.find(entry => entry.id === record.recipe) ?? record.recipeRow
  const vendors = (record.watchVendors ?? []).map(vendorLabel).join(', ')
  const ceiling = hourly(record.maxPrice ?? record.price)
  return row('watching:' + record.id, recipe ? doorTitle(recipe) : record.name, [record.name, record.id, 'watching for stock at ' + ceiling + ' or less', ...(vendors ? [vendors] : [])].join(' · '), 'open the watch', { needs: vendors, weights: 'watching ≤ ' + ceiling, price: '$0 now' })
}

function runningGroup(facts: DoorListFacts): LlmHostListGroup | undefined {
  const reads = [...facts.machines]
  const pods = reads.flatMap(([, read]) => read.state === 'answered' ? read.pods : [])
  const unread = reads.filter(([, read]) => read.state === 'failed' || read.state === 'silent').map(([vendor]) => vendorLabel(vendor))
  const reading = reads.filter(([, read]) => doorReading(read)).map(([vendor]) => vendorLabel(vendor))
  if (!pods.length && !facts.watches.length && !unread.length) return undefined
  const now = Date.now()
  const billing = pods.filter(hostPodBills)
  const status = [
    pods.length ? plural(pods.length, 'model') : 'nothing running',
    ...unread.map(label => label + ' unread'),
    ...(billing.length ? [hourly(billing.reduce((sum, pod) => sum + pod.cost, 0)) + ' now', '~$' + billing.reduce((sum, pod) => sum + (pod.spent?.usd ?? hostSpendSoFar([pod], now)), 0).toFixed(2) + ' so far + storage'] : []),
    ...(facts.watches.length ? [plural(facts.watches.length, 'watch', 'watches')] : []),
    ...(reading.length ? ['reading ' + reading.join(', ') + '…'] : []),
  ]
  const rows = [...pods.map(pod => machineRow(pod, facts, now)), ...facts.watches.map(record => watchRow(record, facts)), action('pods', LLM_HOST_WORDS.paid + ' →', 'Every machine, endpoint, cluster, weights disk and stock watch in your connected accounts', 'open the list')]
  return { id: 'host:running', name: 'RUNNING', status: status.join(' · '), rows }
}

function computersGroup(facts: DoorListFacts): LlmHostListGroup {
  const id = 'host:computers'
  if (!facts.boxes.length) return { id, name: 'MY COMPUTERS', status: 'none read yet — ↵ reads this computer or adds one over SSH', act: { value: 'boxes', words: 'read this computer' }, folded: true, rows: [] }
  const boxName = (box: DoorBox): string => box.kind === 'this-computer' ? 'this computer' : box.name
  const entries = facts.boxes.flatMap(box => BOX_RECIPES.map(recipe => {
    const fits = fitsBox(recipe, box as HostBox)
    const service = readBoxService(box.name)
    const serving = service?.recipe === recipe.id && service.state === 'running' ? 'serving · port ' + (service.localPort ?? service.port) : undefined
    const fit = boxFitWords(recipe, box as HostBox)
    const entry = row('box:' + box.name + ':' + recipe.id, recipe.label, [recipe.label + ' on ' + boxName(box), ...tokens(recipe.contextPerSlot), fit, 'download ~' + recipe.downloadGb + ' GB'].join(' · '), 'start it', { needs: boxName(box) + ' · ' + Math.round(box.memoryGb) + ' GB', weights: serving ?? (fits ? 'fits · pulls ' + recipe.downloadGb + ' GB' : fit), ctx: ctx(recipe.contextPerSlot), price: '$0.00/hr' })
    return { fits, entry: fits ? entry : { ...entry, dim: true } }
  })).sort((a, b) => Number(b.fits) - Number(a.fits))
  const first = facts.boxes[0]!
  const status = facts.boxes.length === 1 ? boxName(first) + ' · ' + Math.round(first.memoryGb) + ' GB · no key needed' : facts.boxes.length + ' computers · no key needed'
  return { id, name: 'MY COMPUTERS', status, rows: [...shown(entries.map(item => item.entry)), action('boxes', 'This computer or another over SSH →', 'Read this computer again, or add a computer you reach over SSH', 'read or add a computer')] }
}

const BANK_UNSERVED_WORDS = 'no recipe serves it'

function bankGroup(facts: DoorListFacts): LlmHostListGroup {
  const id = 'host:bank'
  const folder = bankFolder()
  if (!folder) return { id, name: 'BANK', status: 'no folder yet — ↵ chooses where it lives', act: { value: 'bank', words: 'choose a folder' }, folded: true, rows: [] }
  const recipes = fastLoadRecipes()
  const titled = (recipe: HostRecipe): string => recipes.some(other => other !== recipe && doorTitle(other) === doorTitle(recipe)) ? recipe.label : doorTitle(recipe)
  let bytes = 0
  const rows = recipes.flatMap(recipe => {
    const state = bankState(recipe, folder)
    const volume = facts.kept.find(entry => entry.state !== 'gone' && matchesVolume(entry, recipe))
    const remote = [...facts.machines].find(([, read]) => read.volumes?.some(kept => kept.model === recipe.model && kept.bytes > 0))?.[0]
    const partial = !state.banked && state.files > 0 && state.missing < state.files
    if (!state.banked && !partial && !volume && !remote) return []
    if (state.banked) bytes += state.bytes
    const held = state.banked ? bytesWords(state.bytes) + ' · ' + (state.error ? 'check failed' : state.verifiedAt ? 'checked ' + new Date(state.verifiedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'not checked') : partial ? (state.files - state.missing) + ' of ' + state.files + ' files' : sizeWords(recipe.weightsGb) + ' · not on this drive'
    const where = volume ? (volume.state === 'kept' ? 'kept on ' : volume.state + ' on ') + (volume.kind === 'vast' ? 'Vast.ai machine ' + volume.machineId : 'Runpod ' + volume.dataCenter) : remote ? 'kept on ' + vendorLabel(remote) : 'on this drive only'
    return [row('banked:' + recipe.id, titled(recipe), [titled(recipe), held, where, ...(volume ? [volumePrice(volume)] : [])].join(' · '), 'open the Bank', { needs: held, weights: where, price: volume ? volumePrice(volume).split(' + ')[0]!.replace('/month', '/mo') : '' })]
  })
  for (const entry of unservedBankEntries(folder)) {
    bytes += entry.bytes
    const held = bytesWords(entry.bytes)
    rows.push(row('unserved:' + entry.name, entry.name, [entry.name, held, 'on this drive only', BANK_UNSERVED_WORDS].join(' · '), 'open it', { needs: held, weights: BANK_UNSERVED_WORDS }))
  }
  const free = bankFree(folder)
  return { id, name: 'BANK', status: [shortFolder(folder), plural(rows.length, 'model'), ...(bytes ? [bytesWords(bytes)] : []), ...(free === undefined ? [] : [bytesWords(free) + ' free'])].join(' · '), act: { value: 'bank', words: 'open the Bank' }, rows: shown(rows) }
}

function privateGroup(facts: DoorListFacts): LlmHostListGroup {
  const path = facts.privateFile.recipes.length ? facts.privateFile.path : undefined
  return { id: 'host:private', name: 'PRIVATE RECIPES', status: path ? shortFolder(path) + ' · ' + plural(facts.privateFile.recipes.length, 'recipe') + ' — ↵ changes the file' : 'none — ↵ chooses a file', act: { value: PRIVATE_RECIPES_ROW, words: path ? 'change the file' : 'choose a file' }, folded: true, rows: [] }
}

function moreGroup(facts: DoorListFacts): LlmHostListGroup {
  const fault = (vendor: HostVendorId): 'key' | 'read' | undefined => { const read = facts.reads.get(vendor); return read?.state === 'failed' && (read.status === 401 || read.status === 403) ? 'key' : read?.state === 'failed' || read?.state === 'silent' ? 'read' : undefined }
  const keys = hostVendorKeysWords(HOST_VENDORS.filter(id => !HOST_VENDOR_INFO[id].signIn).map(id => ({ label: vendorLabel(id), connected: Boolean(vendorKey(id)), fault: fault(id) })))
  return { id: 'host:more', name: 'MORE', status: 'vendor keys · rent with a budget · a GPU box over SSH · a server already running', folded: true, rows: [
    action('keys', 'Vendor keys →', keys, 'replace, remove or attach a key'),
    action('other', 'More options →', 'Rent a GPU with a budget · a box I can reach by SSH · a server that’s already running · one of my computers · the Bank · private recipes · machines I’m paying for', 'open more options'),
  ] }
}

function modelsGroup(facts: DoorListFacts): LlmHostListGroup {
  const rankOf = (recipe: HostRecipe): number => ['measured', 'documented', 'community', 'unverified'].indexOf(recipe.verified.by)
  const titles = [...new Set(facts.recipes.filter(doorListed).map(doorTitle))]
  const rows = titles.map(name => {
    const recipe = facts.recipes.filter(entry => doorListed(entry) && doorTitle(entry) === name).sort((a, b) => rankOf(a) - rankOf(b))[0]!
    return row(name, name, [name, ...ownRecipe(facts, recipe), ...tokens(window(recipe)), needs(recipe), facts.reads.size ? 'no vendor answered with its stock and price' : 'attach a vendor key to see where it is in stock and its price'].join(' · '), 'open the model', { needs: needs(recipe), ctx: ctx(window(recipe)) })
  }).sort(byTier(facts))
  return { id: 'host:models', name: 'MODELS', status: facts.reads.size ? 'no vendor answered with stock and prices' : 'attach a key to see stock and prices', rows: shown(rows) }
}

function searchGroup(search: DoorSearch): LlmHostListGroup | undefined {
  if (search.state !== 'ready' || !search.models.length) return undefined
  const rows = search.models.map(model => {
    const words = hfRowLabel(model).split(' · ')
    const downloads = words.findIndex(word => word.startsWith('↓ '))
    const entry = row('hf:' + model.id, model.id, words.join(' · '), 'read its files and open the model', { needs: words.slice(1, downloads < 0 ? undefined : downloads).join(' · '), weights: downloads < 0 ? '' : words.slice(downloads).join(' · ') })
    return words.some(word => word.startsWith(HF_NOT_CHAT_WORDS)) ? { ...entry, dim: true } : entry
  })
  return { id: 'host:hf', name: 'HUGGING FACE', status: plural(rows.length, 'result'), rows }
}

export function searchNote(search: DoorSearch | undefined): string | undefined {
  if (search === undefined) return undefined
  if (search.state === 'fetching') return 'Hugging Face · searching for “' + search.query + '”…'
  if (search.state === 'offline') return search.words ?? HF_OFFLINE_WORDS
  return search.models.length ? undefined : 'Hugging Face · no results for “' + search.query + '”'
}

export function doorList(facts: DoorListFacts): LlmHostList {
  const running = runningGroup(facts)
  const found = facts.search ? searchGroup(facts.search) : undefined
  const groups = [
    ...(running ? [running] : []),
    ...([...facts.reads.values()].some(read => read.state === 'answered' || read.state === 'reading') ? [] : [modelsGroup(facts)]),
    ...doorVendorOrder().map(vendor => vendorGroup(vendor, facts)),
    computersGroup(facts),
    bankGroup(facts),
    privateGroup(facts),
    moreGroup(facts),
    ...(found ? [found] : []),
  ]
  return { groups, ...(facts.landing ? { landing: facts.landing } : {}) }
}
