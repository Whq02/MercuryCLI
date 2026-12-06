import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { bankModelPath, bytesWords } from '../hosting/bank.js'
import { fetchHuggingFaceRepo, ggufQuantGroups, type HfFile, type HfHubOptions } from '../hosting/hfRecipes.js'
import { hubFileUrl, parseGgufHeader, readGgufHeader } from '../hosting/ggufHeader.js'
import { HOST_RECIPES, type HostRecipe } from '../hosting/recipes.js'
import { hostRecipeSchema, hostWeightManifestSchema } from '../hosting/recipesFile.js'
import { fitLocalWindow, type LocalWindowFit } from '../local-server/localWindowFit.js'
import { cappedLocalWindowFit } from '../roads/local/localWindow.js'
import { gibWords, kvGeometryOf, tokensWords } from '../local-server/localServerMemory.js'
import { defaultMachineTruth } from '../local-server/localServerTruth.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { GGUF_DERIVED_ARCHITECTURES, GGUF_DRAFT_HEAD_TENSOR, GGUF_FIT_MARGIN_BYTES, GGUF_FIT_REACH_WORDS, ggufDerivedFit, ggufFitRowWords, ggufTodayStartNeed, type GgufFit, type GgufFitOption, type GgufHeader, type GgufMachine } from './ggufFit.js'

export interface GgufModel { recipe: HostRecipe; header?: GgufHeader; headers?: GgufHeader[]; projector?: GgufHeader; fit?: LocalWindowFit; derived?: GgufFit; todayNeedBytes?: number; folder?: string; words: string; error?: string }
interface GgufPlan { window: number; cache: string; fits: boolean; needBytes: number; takesBytes: number; words: string }
export interface GgufSizing { machineBytes: number; platform: NodeJS.Platform; machine?: GgufMachine }
export const GGUF_PROJECTOR = /(^|\/)mmproj[^/]*\.gguf$/i
export const ggufModelName = (recipe: HostRecipe): string => basename(recipe.weightFile!).replace(/-00001-of-\d{5}\.gguf$/i, '').replace(/\.gguf$/i, '')
export function ggufRowName(recipe: HostRecipe): string {
  const name = ggufModelName(recipe)
  const quant = recipe.label.split(' · ').at(-1)!
  return quant !== recipe.label && name.length > quant.length && name.toUpperCase().endsWith(quant.toUpperCase()) ? name.slice(0, -quant.length).replace(/[-_.]+$/, '') + ' · ' + quant : name
}

function ggufFit(recipe: HostRecipe, header: GgufHeader, machineBytes: number, platform: NodeJS.Platform): LocalWindowFit | undefined {
  const geometry = kvGeometryOf(header.kv)
  const nextn = Number(header.kv[header.architecture + '.nextn_predict_layers'] ?? 0)
  const perLayer = header.kv[header.architecture + '.attention.head_count_kv']
  if (geometry?.interval && geometry.interval > 1 && nextn > 0 && typeof perLayer === 'number') {
    geometry.attentionLayers = Math.floor((geometry.blockCount - nextn) / geometry.interval) + nextn
    geometry.kvHeads = geometry.attentionLayers * perLayer
  }
  const trainedMax = Number(header.kv[header.architecture + '.context_length'])
  if (!geometry || !Number.isSafeInteger(trainedMax) || trainedMax <= 0) return undefined
  return cappedLocalWindowFit(fitLocalWindow({ name: ggufModelName(recipe), weightsBytes: recipe.weightsGb * 1e9, geometry, trainedMax, machineBytes, usableBytes: defaultMachineTruth(platform, machineBytes).usableMemoryBytes, cacheType: 'f16', slots: 1 }))
}

const ggufReaches = (header: GgufHeader | undefined, sizing: GgufSizing): boolean => sizing.machine !== undefined && header?.architecture !== undefined && GGUF_DERIVED_ARCHITECTURES.includes(header.architecture)

export function ggufDraftHeadOnly(headers: readonly GgufHeader[]): boolean {
  const nextn = headers[0]?.kv[headers[0].architecture + '.nextn_predict_layers']
  return typeof nextn === 'number' && nextn > 0 && headers.every(header => !header.tensors.some(name => name.startsWith('blk.0.')))
}

export const ggufCarriesDraftHead = (model: GgufModel): boolean => model.header?.tensors.some(name => GGUF_DRAFT_HEAD_TENSOR.test(name)) === true

function ggufModelRow(recipe: HostRecipe, headers: readonly GgufHeader[], sizing: GgufSizing, error?: string, projector?: GgufHeader): GgufModel {
  const header = headers[0]
  const input = ggufReaches(header, sizing) ? { headers, ...(projector !== undefined ? { projector } : {}), machine: sizing.machine! } : undefined
  const derived = input !== undefined ? ggufDerivedFit(input) : undefined
  const fit = header ? ggufFit(recipe, header, sizing.machineBytes, sizing.platform) : undefined
  const todayNeedBytes = input !== undefined && derived !== undefined && fit?.fits === true ? ggufTodayStartNeed(input, fit.window) : undefined
  const size = bytesWords(recipe.weightsGb * 1e9)
  const memory = derived !== undefined ? ggufFitRowWords(derived) : fit ? gibWords(fit.totalBytes) + ' memory · ' + (fit.fits ? 'fits · ' + tokensWords(fit.window) : 'does not fit') + ' · ' + GGUF_FIT_REACH_WORDS : 'select to inspect memory'
  const fault = error ?? (derived === undefined && fit === undefined ? 'The GGUF header does not state the context and cache geometry needed to size this model.' : undefined)
  return { recipe, ...(header ? { header, headers: [...headers] } : {}), ...(projector ? { projector } : {}), ...(fit ? { fit } : {}), ...(derived ? { derived } : {}), ...(todayNeedBytes !== undefined ? { todayNeedBytes } : {}), words: size + ' · ' + memory, ...(fault !== undefined ? { error: fault } : {}) }
}

export type GgufChoice = { kind: 'derived'; option: GgufFitOption } | { kind: 'today' }

export function ggufDefaultChoice(model: GgufModel): GgufChoice | undefined {
  if (model.derived?.chosen !== undefined) return { kind: 'derived', option: model.derived.chosen }
  if (model.derived === undefined && model.fit !== undefined) return { kind: 'today' }
  return undefined
}

function ggufTodayOffered(model: GgufModel): boolean {
  if (model.fit?.fits !== true) return false
  return model.derived === undefined || (model.todayNeedBytes !== undefined && model.todayNeedBytes <= model.derived.limitBytes)
}

export function ggufChoices(model: GgufModel): GgufChoice[] {
  const [largest, ...smaller] = model.derived?.options ?? []
  const derived: GgufChoice[] = [...(largest !== undefined ? [largest] : []), ...(model.derived?.drafted ?? []), ...smaller].map(option => ({ kind: 'derived', option }))
  return ggufTodayOffered(model) ? [...derived, { kind: 'today' }] : derived
}

export function ggufPlanOf(model: GgufModel, choice: GgufChoice | undefined = ggufDefaultChoice(model)): GgufPlan | undefined {
  if (choice?.kind === 'derived') return { window: choice.option.window, cache: choice.option.cache, fits: choice.option.fits, needBytes: choice.option.needBytes, takesBytes: choice.option.needBytes - choice.option.parts.margin, words: ggufFitRowWords(model.derived!) }
  if (choice?.kind === 'today' && model.fit !== undefined) return { window: model.fit.window, cache: model.fit.cacheType, fits: model.fit.fits, needBytes: model.fit.totalBytes, takesBytes: model.todayNeedBytes !== undefined ? model.todayNeedBytes - GGUF_FIT_MARGIN_BYTES : model.fit.totalBytes, words: model.fit.words }
  if (model.derived !== undefined) return { window: model.derived.smallest.window, cache: model.derived.smallest.cache, fits: false, needBytes: model.derived.smallest.needBytes, takesBytes: model.derived.smallest.needBytes - model.derived.smallest.parts.margin, words: ggufFitRowWords(model.derived) }
  return undefined
}

async function localGgufHeader(path: string, signal?: AbortSignal): Promise<GgufHeader> {
  const file = await open(path, 'r')
  try {
    for (let size = 256 * 1024; size <= 64 * 1024 * 1024; size *= 4) {
      signal?.throwIfAborted()
      const bytes = Buffer.alloc(size)
      const read = await file.read(bytes, 0, size, 0)
      const result = parseGgufHeader(bytes.subarray(0, read.bytesRead))
      if (result.state === 'ok') return result.header
      if (result.state === 'bad') throw new Error(result.reason)
      if (read.bytesRead < size) break
    }
    throw new Error('The GGUF header is incomplete or larger than 64 MiB.')
  } finally { await file.close() }
}

const ggufShardPaths = (first: string): string[] => {
  const parts = /-00001-of-(\d{5})\.gguf$/i.exec(first)
  if (!parts) return [first]
  return Array.from({ length: Number(parts[1]) }, (_, index) => first.replace(/-00001-of-(\d{5})\.gguf$/i, (_match, total: string) => '-' + String(index + 1).padStart(5, '0') + '-of-' + total + '.gguf'))
}

const shardWords = (index: number, shards: readonly string[]): string => (shards.length === 1 ? basename(shards[0]!) : `part ${index + 1} of ${shards.length} (${basename(shards[index]!)})`)

export async function localGgufHeaders(directory: string, weightFile: string, signal?: AbortSignal): Promise<GgufHeader[]> {
  const shards = ggufShardPaths(weightFile)
  const headers: GgufHeader[] = []
  for (const [index, shard] of shards.entries()) {
    try {
      headers.push(await localGgufHeader(join(directory, shard), signal))
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(`${shardWords(index, shards)} was not read: ${isENOENT(error) ? `it is not in ${directory}` : errorMessage(error)} · pull the model again, or choose another file`)
    }
  }
  return headers
}

export async function folderGgufModel(recipe: HostRecipe, directory: string, sizing: GgufSizing, signal?: AbortSignal): Promise<GgufModel> {
  const headers = await localGgufHeaders(directory, recipe.weightFile!, signal)
  const projector = ggufReaches(headers[0], sizing) && recipe.mmproj ? await localGgufHeader(join(directory, recipe.mmproj), signal) : undefined
  return { ...ggufModelRow(recipe, headers, sizing, undefined, projector), folder: directory }
}

export async function bankGgufModel(recipe: HostRecipe, folder: string, machineBytes: number, platform: NodeJS.Platform, more: { signal?: AbortSignal; machine?: GgufMachine } = {}): Promise<GgufModel> {
  return folderGgufModel(recipe, bankModelPath(folder, recipe), { machineBytes, platform, ...(more.machine !== undefined ? { machine: more.machine } : {}) }, more.signal)
}

export function withProjector(recipe: HostRecipe, file: HfFile): HostRecipe {
  const manifest = recipe.weightManifest!
  const files = [...manifest.files, file]
  return hostRecipeSchema.parse({ ...recipe, mmproj: file.path, weightsGb: files.reduce((sum, row) => sum + row.size, 0) / 1e9, weightManifest: hostWeightManifestSchema.parse({ ...manifest, files }) })
}

export function ggufLocalRecipe(repo: string, revision: string | undefined, quant: string, files: readonly HfFile[], machineBytes: number): HostRecipe {
  const template = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))
  const first = sorted[0]!.path
  const source = 'https://huggingface.co/' + repo
  const bytes = sorted.reduce((sum, file) => sum + file.size, 0)
  const manifestInput = { model: repo, revision, include: first, files: sorted }
  const manifest = hostWeightManifestSchema.parse(manifestInput)
  return hostRecipeSchema.parse({ image: template.image, cuda: template.cuda, install: template.install, engine: 'llamacpp', gpu: 'local', count: 1, vramGb: machineBytes / 1e9, diskGb: Math.max(1, bytes / 1e9), id: 'local-' + createHash('sha256').update(repo + '/' + first).digest('hex').slice(0, 20), label: repo + ' · ' + quant, model: repo, weightFile: first, mmproj: undefined, include: first, weightsGb: bytes / 1e9, weightManifest: manifest, source, verification: 'Hugging Face file manifest', verified: { by: 'unverified', source }, flags: [] })
}

export async function hubGgufModel(repo: string, revision: string, recipe: HostRecipe, options: HfHubOptions & GgufSizing): Promise<GgufModel> {
  const base = options.base ?? 'https://huggingface.co'
  const read = await readGgufHeader(hubFileUrl(base, repo, revision, recipe.weightFile!), options)
  if (!read.ok) return ggufModelRow(recipe, [], options, read.words)
  const headers = [read.header]
  const shards = ggufShardPaths(recipe.weightFile!)
  for (const [index, shard] of shards.entries()) {
    if (index === 0) continue
    const next = await readGgufHeader(hubFileUrl(base, repo, revision, shard), options)
    if (!next.ok) return ggufModelRow(recipe, headers, { machineBytes: options.machineBytes, platform: options.platform }, `${shardWords(index, shards)} was not read: ${next.words}`)
    headers.push(next.header)
  }
  let projector: GgufHeader | undefined
  if (ggufReaches(read.header, options) && recipe.mmproj) {
    const next = await readGgufHeader(hubFileUrl(base, repo, revision, recipe.mmproj), options)
    if (!next.ok) return ggufModelRow(recipe, headers, { machineBytes: options.machineBytes, platform: options.platform }, next.words)
    projector = next.header
  }
  return ggufModelRow(recipe, headers, options, undefined, projector)
}

export async function listGgufModels(repo: string, options: HfHubOptions & GgufSizing): Promise<{ models: GgufModel[]; projectors: HfFile[]; revision: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) throw new Error('Enter a Hugging Face repository id: author/model.')
  const tree = await fetchHuggingFaceRepo(repo, options)
  if (!tree.ok) throw new Error(tree.words)
  const projectors = tree.files.filter(file => GGUF_PROJECTOR.test(file.path))
  const groups = ggufQuantGroups(tree.files, true)
  if (!groups.length) throw new Error('This repository has no complete GGUF model. Choose a GGUF repository.')
  if (tree.revision === undefined) throw new Error(`Hugging Face did not say which revision of ${repo} it lists. Search for it again.`)
  const models: GgufModel[] = []
  for (const group of groups.sort((a, b) => b.bytes - a.bytes)) {
    options.signal?.throwIfAborted()
    const recipe = ggufLocalRecipe(repo, tree.revision, group.quant, group.files, options.machineBytes)
    models.push(await hubGgufModel(repo, tree.revision, projectors.length === 1 ? withProjector(recipe, projectors[0]!) : recipe, options))
  }
  return { models, projectors, revision: tree.revision }
}
