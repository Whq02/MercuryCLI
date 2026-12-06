import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { bankModelPath, bytesWords } from '../hosting/bank.js'
import { fetchHuggingFaceRepo, ggufQuantGroups, huggingFaceHubBase, huggingFaceTokenRead, type HfFile, type HfHubOptions } from '../hosting/hfRecipes.js'
import { hubFileUrl, parseGgufHeader, readGgufHeader } from '../hosting/ggufHeader.js'
import { HOST_RECIPES, type HostRecipe } from '../hosting/recipes.js'
import { hostRecipeSchema, hostWeightManifestSchema } from '../hosting/recipesFile.js'
import { fitLocalWindow, type LocalWindowFit } from '../local-server/localWindowFit.js'
import { cappedLocalWindowFit } from '../roads/local/localWindow.js'
import { gibWords, kvGeometryOf, tokensWords } from '../local-server/localServerMemory.js'
import { defaultMachineTruth } from '../local-server/localServerTruth.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { mapWithConcurrency } from '../../platform/async/concurrency.js'
import { GGUF_CACHE_WORDS, GGUF_DRAFT_HEAD_TENSOR, GGUF_LARGEST_FIRST, GGUF_LAZY_TENSOR, ggufFitRowWords, type GgufFit, type GgufFitOption, type GgufHeader } from './ggufFit.js'

export interface GgufModel { recipe: HostRecipe; header?: GgufHeader; headers?: GgufHeader[]; fit?: LocalWindowFit; derived?: GgufFit; today?: GgufFitOption; folder?: string; words: string; error?: string }
interface GgufPlan { window: number; cache: string; fits: boolean; needBytes: number; takesBytes: number }
export interface GgufSizing { machineBytes: number; platform: NodeJS.Platform }
export const GGUF_PROJECTOR = /(^|\/)mmproj[^/]*\.gguf$/i
const HUB_HEADER_READS = 6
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

export function ggufDraftHeadOnly(headers: readonly GgufHeader[]): boolean {
  const nextn = headers[0]?.kv[headers[0].architecture + '.nextn_predict_layers']
  return typeof nextn === 'number' && nextn > 0 && headers.every(header => !header.tensors.some(name => name.startsWith('blk.0.')))
}

export const ggufLazyOnCpu = (headers: readonly GgufHeader[], flags: ReadonlySet<string>): boolean => flags.has('--override-tensor') && headers.some(header => header.tensors.some(name => name.startsWith(GGUF_LAZY_TENSOR + '.')))
export const ggufCarriesDraftHead = (model: GgufModel): boolean => model.header?.tensors.some(name => GGUF_DRAFT_HEAD_TENSOR.test(name)) === true
export const ggufLargestFirst = (model: GgufModel): boolean => model.header?.architecture !== undefined && GGUF_LARGEST_FIRST.includes(model.header.architecture)
export const ggufSizeWords = (recipe: HostRecipe): string => bytesWords(recipe.weightsGb * 1e9)
export const ggufTooLargeWords = (recipe: HostRecipe, limitBytes: number): string | undefined => (recipe.weightsGb * 1e9 > limitBytes ? `does not fit · needs ${gibWords(recipe.weightsGb * 1e9)} of ${gibWords(limitBytes)}` : undefined)

export function ggufHubOptions(hubBase: string | undefined, signal: AbortSignal | undefined): HfHubOptions {
  const base = hubBase ?? huggingFaceHubBase()
  const token = huggingFaceTokenRead()
  return { ...(base !== undefined ? { base } : {}), ...(signal !== undefined ? { signal } : {}), ...(token.state === 'ok' ? { token: token.token } : {}) }
}

function ggufModelRow(recipe: HostRecipe, headers: readonly GgufHeader[], sizing: GgufSizing, error?: string): GgufModel {
  const header = headers[0]
  const fit = header ? ggufFit(recipe, header, sizing.machineBytes, sizing.platform) : undefined
  const fault = error ?? (fit === undefined ? 'The GGUF header does not state the context and cache geometry needed to size this model.' : undefined)
  return { recipe, ...(header ? { header, headers: [...headers] } : {}), ...(fit ? { fit } : {}), words: ggufSizeWords(recipe), ...(fault !== undefined ? { error: fault } : {}) }
}

export function ggufSized(model: GgufModel, derived: GgufFit, today: GgufFitOption | undefined): GgufModel {
  const sized: GgufModel = { ...model, derived, ...(today !== undefined ? { today } : {}) }
  return { ...sized, words: `${ggufSizeWords(model.recipe)} · ${ggufFitWords(sized)}` }
}

export type GgufChoice = { kind: 'derived'; option: GgufFitOption } | { kind: 'today' }

function ggufTodayOffered(model: GgufModel): boolean {
  return model.fit?.fits === true && (model.derived === undefined || model.today?.fits === true)
}

export function ggufChoices(model: GgufModel): GgufChoice[] {
  const today: GgufChoice[] = ggufTodayOffered(model) ? [{ kind: 'today' }] : []
  const [largest, ...smaller] = model.derived?.options ?? []
  const ladder: GgufChoice[] = [...(largest !== undefined ? [largest] : []), ...(model.derived?.drafted ?? []), ...smaller].map(option => ({ kind: 'derived', option }))
  if (ggufLargestFirst(model) || today.length === 0) return [...ladder, ...today]
  return [...today, ...ladder.filter(row => row.kind === 'derived' && row.option.window > model.fit!.window)]
}

export function ggufDefaultChoice(model: GgufModel): GgufChoice | undefined {
  return ggufChoices(model)[0]
}

export function ggufFitWords(model: GgufModel): string | undefined {
  if (model.derived === undefined) return undefined
  return ggufDefaultChoice(model)?.kind === 'today' ? `fits · ${tokensWords(model.fit!.window)} ctx ${GGUF_CACHE_WORDS.f16}` : ggufFitRowWords(model.derived)
}

export function ggufPlanOf(model: GgufModel, choice: GgufChoice | undefined = ggufDefaultChoice(model)): GgufPlan | undefined {
  if (choice?.kind === 'derived') return { window: choice.option.window, cache: choice.option.cache, fits: choice.option.fits, needBytes: choice.option.needBytes, takesBytes: choice.option.takesBytes }
  if (choice?.kind === 'today' && model.fit !== undefined) return { window: model.fit.window, cache: model.fit.cacheType, fits: model.fit.fits, needBytes: model.today?.needBytes ?? model.fit.totalBytes, takesBytes: model.today?.takesBytes ?? model.fit.totalBytes }
  if (model.derived?.smallest !== undefined) return { window: model.derived.smallest.window, cache: model.derived.smallest.cache, fits: false, needBytes: model.derived.smallest.needBytes, takesBytes: model.derived.smallest.takesBytes }
  if (model.fit !== undefined) return { window: model.fit.window, cache: model.fit.cacheType, fits: false, needBytes: model.fit.totalBytes, takesBytes: model.fit.totalBytes }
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

export const ggufShardPaths = (first: string): string[] => {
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
  return { ...ggufModelRow(recipe, await localGgufHeaders(directory, recipe.weightFile!, signal), sizing), folder: directory }
}

export async function bankGgufModel(recipe: HostRecipe, folder: string, machineBytes: number, platform: NodeJS.Platform, signal?: AbortSignal): Promise<GgufModel> {
  return folderGgufModel(recipe, bankModelPath(folder, recipe), { machineBytes, platform }, signal)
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
    if (!next.ok) return ggufModelRow(recipe, headers, options, `${shardWords(index, shards)} was not read: ${next.words}`)
    headers.push(next.header)
  }
  return ggufModelRow(recipe, headers, options)
}

export async function listGgufModels(repo: string, options: HfHubOptions & GgufSizing): Promise<{ models: GgufModel[]; projectors: HfFile[]; revision: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) throw new Error('Enter a Hugging Face repository id: author/model.')
  const tree = await fetchHuggingFaceRepo(repo, options)
  if (!tree.ok) throw new Error(tree.words)
  const projectors = tree.files.filter(file => GGUF_PROJECTOR.test(file.path))
  const groups = ggufQuantGroups(tree.files, true)
  if (!groups.length) throw new Error('This repository has no complete GGUF model. Choose a GGUF repository.')
  if (tree.revision === undefined) throw new Error(`Hugging Face did not say which revision of ${repo} it lists. Search for it again.`)
  const revision = tree.revision
  const models = await mapWithConcurrency(groups.sort((a, b) => b.bytes - a.bytes), HUB_HEADER_READS, group => {
    options.signal?.throwIfAborted()
    const recipe = ggufLocalRecipe(repo, revision, group.quant, group.files, options.machineBytes)
    return hubGgufModel(repo, revision, projectors.length === 1 ? withProjector(recipe, projectors[0]!) : recipe, options)
  })
  return { models, projectors, revision }
}
