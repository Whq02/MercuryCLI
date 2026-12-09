import { join } from 'node:path'
import { bankedHostRecipes, bankFolder, bankState, bytesWords, shortFolder } from '../hosting/bank.js'
import { BOX_RECIPES } from '../hosting/boxRecipes.js'
import { fetchHuggingFaceRepo, huggingFaceTokenRead, huggingFaceTokenUnreadNote, huggingFaceTokenUnreadWords, searchHuggingFace } from '../hosting/hfRecipes.js'
import { HOST_RECIPES, type HostRecipe } from '../hosting/recipes.js'
import { gibWords } from '../local-server/localServerMemory.js'
import { defaultMachineTruth } from '../local-server/localServerTruth.js'
import { readStandInLocalMachine } from '../local-fit/machine.js'
import { LOCAL_MODEL_PREFIX, LOCAL_SERVER_NAMES } from '../roads/local/localCatalogue.js'
import { discoverLocalServers, localModelName, refreshLocalDiscovery, type LocalServerKind } from '../roads/local/localDiscovery.js'
import { flagPair } from '../../platform/substrate/flagRegistry.js'
import { hostOsFamily } from '../../platform/host-os/programs.js'
import { isCopyeditModel } from '../../tools/copyedit/engines/table.js'
import { ggufWindowWords, readGgufMachine, type GgufMachine } from './ggufFit.js'
import { foundGgufs, GGUF_FOUND_WORDS } from './ggufFound.js'
import { folderGgufModel, ggufChoices, ggufDraftHeadOnly, ggufFitWords, ggufHubOptions, ggufLocalRecipe, ggufModelName, ggufPlanOf, ggufRowName, ggufSizeWords, ggufTooLargeWords, hubGgufModel, listGgufModels, type GgufModel, type GgufSizing } from './ggufModels.js'
import type { GgufPick, GgufSetupIo } from './ggufRoad.js'
import { availableGgufMemory, GGUF_IDLE_SECONDS } from './ggufServer.js'
import { ggufServiceOf, rememberedServers, rememberServerAddress } from './ggufServers.js'
import { sizeGgufModel } from './ggufSizing.js'
import { pickLlamaRelease } from '../local-engine/server/llama.js'
import { llamaDevice, llamaEngineCandidates, llamaEngineFor, llamaEngineName, llamaPinLoads, llamaSizeLimit, type LlamaEngine } from './llamaEngine.js'
import { findOllamaInstall } from './setupInstall.js'
import { resolveSetupIo } from './setupIo.js'

export type SetupGroup = 'running' | 'bank' | 'hub' | 'ollama' | 'address'
export const SETUP_GROUPS: readonly SetupGroup[] = ['running', 'bank', 'hub', 'ollama', 'address']
export const SETUP_GROUP_NAMES: Readonly<Record<SetupGroup, string>> = { running: 'RUNNING HERE', bank: 'BANK', hub: 'HUGGING FACE', ollama: 'OLLAMA', address: 'A SERVER ALREADY RUNNING' }
export const SETUP_READING_WORDS = 'reading…'
const SETUP_FOLDER_WORDS = 'Another folder — ↵ chooses where the Bank lives'
const SETUP_SEARCH_WORDS = 'Search Hugging Face — type a repository id or a name above'
const SETUP_WHY_WORDS = 'says what it needs'
const SETUP_UNSIZED_WORDS = '↵ works out what fits'
const SETUP_NO_ENGINE_WORDS = '↵ fetches llama.cpp, then works out what fits'
export type SetupAct =
  | { kind: 'gguf'; pick: GgufPick }
  | { kind: 'ollama' }
  | { kind: 'folder' }
  | { kind: 'address' }
  | { kind: 'forget'; root: string }
  | { kind: 'repo'; repo: string }
  | { kind: 'search' }
  | { kind: 'none'; words: string }
export interface SetupRow { id: string; group: SetupGroup; name: string; size: string; state: string; ctx: string; enter: string; dim: boolean; tag: string; action?: true; act: SetupAct; selects?: readonly string[]; foundBy?: string }
interface SetupHeading { group: SetupGroup; status: string; act?: { value: string; words: string } }
export interface SetupGroupRead { heading: SetupHeading; rows: SetupRow[] }
export interface SetupMachine { line: string; machine: GgufMachine; engines: LlamaEngine[]; fetches: boolean; ollama: boolean }

const place = (platform: NodeJS.Platform): string => ({ darwin: 'THIS MAC', windows: 'THIS PC', linux: 'THIS MACHINE' })[hostOsFamily(platform)]
const hostOf = (root: string): string => root.replace(/^https?:\/\//, '')
const sessionIds = (tag: string, server: LocalServerKind): string[] => [LOCAL_MODEL_PREFIX + tag, `${LOCAL_MODEL_PREFIX}${server}/${tag}`]
const sum = (rows: readonly { recipe: HostRecipe }[]): number => rows.reduce((total, row) => total + row.recipe.weightsGb * 1e9, 0)

export async function readSetupMachine(seam: GgufSetupIo = {}): Promise<SetupMachine> {
  const io = resolveSetupIo(seam)
  const standIn = readStandInLocalMachine()
  const platform = standIn?.platform ?? io.platform
  const totalMemoryBytes = standIn?.ramBytes ?? io.totalMemoryBytes
  const available = await availableGgufMemory(seam)
  const machine = seam.machine ?? (await readGgufMachine(platform, totalMemoryBytes))
  const engines = await llamaEngineCandidates(seam)
  const ollama = await findOllamaInstall(seam)
  const first = engines.find(engine => engine.unstartable === undefined)
  const fetches = first === undefined && (seam.release ?? (await pickLlamaRelease({ platform }))).asset !== undefined
  const engineWords = first === undefined ? 'no llama.cpp' : llamaEngineName(first)
  const line = [place(platform), gibWords(totalMemoryBytes), `${gibWords((llamaDevice(machine, first) ?? machine).limitBytes)} for models`, `${gibWords(available)} free now`, engineWords, ollama.found === 'none' ? 'Ollama not installed' : 'Ollama installed'].join(' · ')
  return { line, machine, engines, fetches, ollama: ollama.found !== 'none' }
}

const sizing = (io: { totalMemoryBytes: number; platform: NodeJS.Platform }): GgufSizing => ({ machineBytes: io.totalMemoryBytes, platform: io.platform })

function ggufRow(id: string, group: SetupGroup, model: GgufModel, act: SetupAct, enter: string, setup: SetupMachine): SetupRow | undefined {
  if (ggufDraftHeadOnly(model.headers ?? [])) return undefined
  const name = ggufRowName(model.recipe)
  const sized = ggufFitWords(model)
  const limit = llamaSizeLimit(setup.machine, llamaEngineFor(setup.engines, model.headers ?? []).known?.engine, model.headers ?? [])
  const tooLarge = sized === undefined && limit !== undefined ? ggufTooLargeWords(model.recipe, limit) : undefined
  const state = model.error ?? sized ?? tooLarge ?? (setup.fetches && llamaPinLoads(model.headers ?? []) ? SETUP_NO_ENGINE_WORDS : SETUP_UNSIZED_WORDS)
  const fits = model.error === undefined && tooLarge === undefined && (sized === undefined || ggufChoices(model).length > 0)
  const window = sized !== undefined && fits ? ggufPlanOf(model)!.window : undefined
  return { id, group, name, size: ggufSizeWords(model.recipe), state, ctx: window !== undefined ? `${ggufWindowWords(window)} ctx` : '', enter: fits ? enter : SETUP_WHY_WORDS, dim: !fits, tag: `${name} · ${model.words}`, act: fits ? act : { kind: 'none', words: `${name}: ${state}` } }
}

const failedModel = (recipe: HostRecipe, error: unknown): GgufModel => {
  const words = error instanceof Error ? error.message : String(error)
  return { recipe, words, error: words }
}

export async function readSetupRunning(seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const io = resolveSetupIo(seam)
  const snapshot = await refreshLocalDiscovery({ force: true, env: io.env, fetchImpl: io.fetchImpl, ...(io.signal !== undefined ? { signal: io.signal } : {}) })
  const rows: SetupRow[] = []
  for (const server of snapshot.servers) {
    const mine = ggufServiceOf(server.root) !== undefined
    for (const model of server.models) {
      const window = model.contextWindow?.tokens
      const state = mine && server.kind === 'llamacpp' ? `serving · sleeps after ${GGUF_IDLE_SECONDS / 60} min idle` : `serving · ${server.label} on ${hostOf(server.root)}`
      rows.push({ selects: [model.id, localModelName(model)].flatMap(tag => sessionIds(tag, server.kind)), id: `running:${server.root}:${model.id}`, group: 'running', name: model.displayName ?? localModelName(model), size: model.weightsBytes !== undefined ? bytesWords(model.weightsBytes) : '', state, ctx: window !== undefined ? `${ggufWindowWords(window)} ctx` : '', enter: 'manage', dim: false, tag: `${model.id} · ${state}`, act: { kind: 'gguf', pick: { kind: 'server', root: server.root, server: server.kind, wireId: model.id, label: server.label, ...(window !== undefined ? { window } : {}) } } })
    }
  }
  const serving = snapshot.servers.filter(server => server.models.length > 0)
  const status = serving.length === 0 ? 'nothing is serving' : `${serving.length} server${serving.length === 1 ? '' : 's'} · ${serving.map(server => `${LOCAL_SERVER_NAMES[server.kind]} on ${hostOf(server.root)}`).join(', ')}`
  return { heading: { group: 'running', status }, rows }
}

export async function readSetupBank(setup: SetupMachine, seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const io = resolveSetupIo(seam)
  const folder = bankFolder()
  const folderRow: SetupRow = { id: 'bank:folder', group: 'bank', name: SETUP_FOLDER_WORDS, size: '', state: '', ctx: '', enter: 'choose', dim: false, tag: `${SETUP_FOLDER_WORDS}: the Bank /llmhost uses moves with it`, action: true, act: { kind: 'folder' } }
  if (folder === undefined) return { heading: { group: 'bank', status: `no Bank folder · ${join(io.home, 'mercury-model-bank')} is made on the first pull` }, rows: [folderRow] }
  const sized = async (recipe: HostRecipe, directory: string): Promise<GgufModel> => {
    try {
      const model = await folderGgufModel(recipe, directory, sizing(io), io.signal)
      const engine = llamaEngineFor(setup.engines, model.headers ?? []).known?.engine
      return engine === undefined ? model : await sizeGgufModel(model, folder, engine, llamaDevice(setup.machine, engine).limitBytes, seam, 'kept')
    } catch (error) {
      io.signal?.throwIfAborted()
      return failedModel(recipe, error)
    }
  }
  const rows: SetupRow[] = []
  const shown: { recipe: HostRecipe }[] = []
  const banked = bankedHostRecipes(folder).filter(row => row.engine === 'llamacpp' && row.weightFile !== undefined && !isCopyeditModel(row.model) && bankState(row, folder).banked)
  for (const recipe of banked) {
    const row = ggufRow(`bank:${recipe.id}`, 'bank', await sized(recipe, bankState(recipe, folder).path!), { kind: 'gguf', pick: { kind: 'bank', recipe } }, 'serve', setup)
    if (row === undefined) continue
    rows.push({ ...row, selects: sessionIds(ggufModelName(recipe), 'llamacpp') })
    shown.push({ recipe })
  }
  for (const one of foundGgufs(folder)) {
    const row = ggufRow(`found:${one.recipe.id}`, 'bank', await sized(one.recipe, one.directory), { kind: 'gguf', pick: { kind: 'found', found: one } }, 'serve', setup)
    if (row === undefined) continue
    rows.push({ ...row, tag: `${row.tag} · ${GGUF_FOUND_WORDS}`, selects: sessionIds(ggufModelName(one.recipe), 'llamacpp') })
    shown.push(one)
  }
  const bytes = sum(shown)
  return { heading: { group: 'bank', status: `${shortFolder(folder)} · ${rows.length} model${rows.length === 1 ? '' : 's'}${bytes > 0 ? ' · ' + bytesWords(bytes) : ''}` }, rows: [...rows, folderRow] }
}

async function pinnedSuggestions(setup: SetupMachine, seam: GgufSetupIo): Promise<{ models: GgufModel[]; said?: string }> {
  const io = resolveSetupIo(seam)
  const options = ggufHubOptions(seam.hubBase, io.signal)
  const models: GgufModel[] = []
  let said: string | undefined
  const sized = (repo: string, revision: string, recipe: HostRecipe): Promise<GgufModel> => hubGgufModel(repo, revision, recipe, { ...options, ...sizing(io) })
  for (const recipe of HOST_RECIPES.filter(row => row.engine === 'llamacpp' && row.weightFile !== undefined && row.weightManifest !== undefined && row.weightsGb * 1e9 < setup.machine.limitBytes)) models.push(await sized(recipe.model, recipe.weightManifest!.revision, recipe))
  for (const pin of BOX_RECIPES.filter(row => row.engine === 'llamacpp' && row.files !== undefined && row.downloadGb * 1e9 < setup.machine.limitBytes)) {
    const tree = await fetchHuggingFaceRepo(pin.model, options)
    if (!tree.ok || tree.revision === undefined) {
      said ??= tree.ok ? `Hugging Face gave no revision for ${pin.model}` : tree.words
      continue
    }
    const files = tree.files.filter(file => pin.files!.includes(file.path) && (pin.hashes?.[file.path] === undefined || pin.hashes[file.path] === file.sha256))
    if (files.length === pin.files!.length) models.push(await sized(pin.model, tree.revision, ggufLocalRecipe(pin.model, tree.revision, pin.label.split(' ').at(-1)!, files, io.totalMemoryBytes)))
  }
  for (const model of models) if (model.header === undefined && model.error !== undefined) said ??= model.error
  return { models, ...(said !== undefined ? { said } : {}) }
}

const hubFailed = (words: string): string => {
  const token = huggingFaceTokenRead()
  return token.state === 'unread' ? `${words} · ${huggingFaceTokenUnreadNote(token.error)}` : words
}

const HUB_CHAT_PIPELINES: ReadonlySet<string> = new Set(['text-generation', 'image-text-to-text', 'any-to-any'])
const searchRow: SetupRow = { id: 'hub:search', group: 'hub', name: SETUP_SEARCH_WORDS, size: '', state: '', ctx: '', enter: 'search', dim: false, tag: SETUP_SEARCH_WORDS, action: true, act: { kind: 'search' } }

export function setupHubReading(text: string): SetupGroupRead {
  return { heading: { group: 'hub', status: SETUP_READING_WORDS }, rows: [{ ...searchRow, foundBy: text }] }
}

export async function readSetupHub(setup: SetupMachine, seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const token = huggingFaceTokenRead()
  const signedIn = token.state === 'ok' ? 'signed in' : token.state === 'unread' ? huggingFaceTokenUnreadWords(token.error) : 'not signed in'
  const { models, said } = await pinnedSuggestions(setup, seam)
  const rows = models.filter(model => model.error === undefined).flatMap(model => ggufRow(`hub:${model.recipe.id}`, 'hub', model, { kind: 'gguf', pick: { kind: 'hub', repo: model.recipe.model, revision: model.recipe.weightManifest!.revision, model, projectors: [] } }, 'pull', setup) ?? []).filter(row => !row.dim)
  return { heading: { group: 'hub', status: said !== undefined && rows.length === 0 ? `${hubFailed(said)} · type a repository id to try again` : `pull a GGUF · ${signedIn}` }, rows: [...rows, searchRow] }
}

export async function searchSetupHub(query: string, setup: SetupMachine, seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const io = resolveSetupIo(seam)
  const options = ggufHubOptions(seam.hubBase, io.signal)
  const text = query.trim()
  const searched: SetupRow = { ...searchRow, foundBy: text }
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(text)) {
    try {
      const listing = await listGgufModels(text, { ...options, ...sizing(io) })
      const rows = listing.models.flatMap(model => ggufRow(`hub:${model.recipe.id}`, 'hub', model, { kind: 'gguf', pick: { kind: 'hub', repo: text, revision: listing.revision, model, projectors: listing.projectors } }, 'pull', setup) ?? []).map(row => ({ ...row, foundBy: text }))
      return { heading: { group: 'hub', status: `${text} · ${rows.length} GGUF file${rows.length === 1 ? '' : 's'}` }, rows }
    } catch (error) {
      io.signal?.throwIfAborted()
      return { heading: { group: 'hub', status: `${text}: ${hubFailed(error instanceof Error ? error.message : String(error))}` }, rows: [searched] }
    }
  }
  const found = await searchHuggingFace(text, { ...options, gguf: true })
  if (found.state === 'offline') return { heading: { group: 'hub', status: hubFailed(found.words) }, rows: [searched] }
  const rows = found.models.filter(model => (model.pipeline === undefined || HUB_CHAT_PIPELINES.has(model.pipeline)) && (model.files.some(file => /\.gguf$/i.test(file)) || /gguf/i.test(model.id))).map((model): SetupRow => ({ id: `repo:${model.id}`, group: 'hub', name: model.id, size: '', state: `${model.downloads.toLocaleString('en-US')} downloads`, ctx: '', enter: 'list', dim: false, tag: `${model.id} · ↵ lists its GGUF files`, act: { kind: 'repo', repo: model.id }, foundBy: text }))
  return { heading: { group: 'hub', status: `${rows.length} repositor${rows.length === 1 ? 'y' : 'ies'} for "${text}"` }, rows: rows.length > 0 ? rows : [searched] }
}

export async function readSetupOllama(setup: SetupMachine, seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const io = resolveSetupIo(seam)
  const truth = defaultMachineTruth(io.platform, io.totalMemoryBytes)
  const measured = `fits measured against ${gibWords(truth.usableMemoryBytes)}, ${truth.usableSource}`
  if (!setup.ollama) return { heading: { group: 'ollama', status: 'not installed — ↵ installs it', act: { value: 'ollama', words: 'installs it' } }, rows: [] }
  const server = (await refreshLocalDiscovery({ env: io.env, fetchImpl: io.fetchImpl })).servers.find(row => row.kind === 'ollama')
  const rows = (server?.models ?? []).map((model): SetupRow => ({ selects: sessionIds(model.id, 'ollama'), id: `ollama:${model.id}`, group: 'ollama', name: model.id, size: model.weightsBytes !== undefined ? bytesWords(model.weightsBytes) : '', state: 'on the server', ctx: model.contextWindow !== undefined ? `${ggufWindowWords(model.contextWindow.tokens)} ctx` : '', enter: 'set up', dim: false, tag: `${model.id} · on the server · ${measured}`, act: { kind: 'ollama' } }))
  const status = server === undefined ? `installed, not serving — ↵ starts it · ${measured}` : `${server.version ?? ''} on ${hostOf(server.root)} · ${rows.length} model${rows.length === 1 ? '' : 's'} · ${measured}`.trim()
  return { heading: { group: 'ollama', status, act: { value: 'ollama', words: server === undefined ? 'starts it' : 'sets one up' } }, rows }
}

export async function readSetupAddresses(seam: GgufSetupIo = {}): Promise<SetupGroupRead> {
  const io = resolveSetupIo(seam)
  const typed = rememberedServers().filter(row => row.typed === true)
  const snapshot = await refreshLocalDiscovery({ env: io.env, fetchImpl: io.fetchImpl })
  const rows = typed.map((row): SetupRow => {
    const server = snapshot.servers.find(known => known.root === row.root)
    const answers = server !== undefined
    const state = answers ? `${LOCAL_SERVER_NAMES[row.kind]} · ${server.models.length} model${server.models.length === 1 ? '' : 's'}` : `not answering — ↵ forgets it`
    return { id: `address:${row.root}`, group: 'address', name: hostOf(row.root), size: '', state, ctx: '', enter: answers ? '' : 'forget', dim: !answers, tag: `${row.root} · ${state}`, act: answers ? { kind: 'none', words: `${row.root} is listed under RUNNING HERE` } : { kind: 'forget', root: row.root } }
  })
  return { heading: { group: 'address', status: '↵ connects one by its address', act: { value: 'address', words: 'connects one by its address' } }, rows }
}

const ADDRESS_KINDS: readonly LocalServerKind[] = ['ollama', 'llamacpp', 'lmstudio', 'vllm', 'openai-compatible']

export async function connectSetupAddress(text: string, seam: GgufSetupIo = {}): Promise<string> {
  const io = resolveSetupIo(seam)
  const root = text.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
  const snapshot = await discoverLocalServers({ env: { ...io.env, ...flagPair('MERCURY_LOCAL_PROBE_TARGETS', ADDRESS_KINDS.map(kind => `${kind}=${root}`).join(',')) }, fetchImpl: io.fetchImpl, ...(io.signal !== undefined ? { signal: io.signal } : {}) })
  const answered = snapshot.servers.filter(row => row.root === root)
  const server = answered.find(row => row.models.length > 0) ?? answered[0]
  if (server === undefined) throw new Error(`Nothing answered at ${root}: check the address and that its server is up, then type it again.`)
  rememberServerAddress(root, server.kind)
  return `${LOCAL_SERVER_NAMES[server.kind]} at ${root} · ${server.models.length} model${server.models.length === 1 ? '' : 's'} · remembered`
}

export function bankMoveWords(folder: string | undefined): string {
  if (folder === undefined) return 'Type the folder that holds your GGUF models; it becomes the Bank /llmhost uses too.'
  const banked = bankedHostRecipes(folder).length
  return `The Bank /llmhost uses moves with it: ${banked} model${banked === 1 ? '' : 's'} banked in ${shortFolder(folder)} leave both lists until you choose that folder again.`
}
