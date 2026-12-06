import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bankModelPath } from '../hosting/bank.js'
import { hubFileUrl, readGgufHeader } from '../hosting/ggufHeader.js'
import type { HfHubOptions } from '../hosting/hfRecipes.js'
import { askLlamaProjection, type LlamaProjection } from '../local-engine/server/projection.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { ggufOptionOf, ggufProjectedFit, type GgufLine } from './ggufFit.js'
import { ggufCarriesDraftHead, ggufShardPaths, ggufSized, type GgufModel } from './ggufModels.js'
import { ggufServerArgs, type GgufServerIo } from './ggufServer.js'
import type { LlamaEngine } from './llamaEngine.js'
import { resolveSetupIo } from './setupIo.js'

const GGUF_ASKS_AT_ONCE = 4
const GGUF_PROJECTIONS_KEPT = 512
const HOLE_PROBE_BYTES = 64 * 1024 ** 2
const HOLE_SLACK_BYTES = 1024 ** 2
const PROJECTION_FIELDS: readonly (keyof LlamaProjection)[] = ['totalBytes', 'freeBytes', 'projectedBytes', 'targetBytes']

type Kept = Record<string, LlamaProjection>

function readKept(file: string): Kept {
  try {
    const rows: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof rows !== 'object' || rows === null || Array.isArray(rows)) return {}
    return Object.fromEntries(Object.entries(rows as Kept).filter(([, row]) => typeof row === 'object' && row !== null && typeof row.device === 'string' && typeof row.meetsTarget === 'boolean' && PROJECTION_FIELDS.every(field => Number.isFinite(row[field]))))
  } catch (error) {
    if (!isENOENT(error) && !(error instanceof SyntaxError)) passedOver(error)
    return {}
  }
}

function keep(file: string, key: string, projection: LlamaProjection): void {
  const rows = Object.entries({ ...readKept(file), [key]: projection }).slice(-GGUF_PROJECTIONS_KEPT)
  publishAtomicSync(file, JSON.stringify(Object.fromEntries(rows)) + '\n', { mode: 0o600 })
}

function filesOf(directory: string, model: GgufModel): (string | number)[][] | undefined {
  try {
    return [...ggufShardPaths(model.recipe.weightFile!), ...(model.recipe.mmproj ? [model.recipe.mmproj] : [])].map(name => {
      const stat = statSync(join(directory, name))
      return [name, stat.size, stat.mtimeMs]
    })
  } catch (error) {
    if (isENOENT(error)) return undefined
    throw error
  }
}

function gate(limit: number): <T>(run: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async run => {
    if (running >= limit) await new Promise<void>(resolve => waiting.push(resolve))
    running++
    try {
      return await run()
    } finally {
      running--
      waiting.shift()?.()
    }
  }
}

export async function sizeGgufModel(model: GgufModel, folder: string, engine: LlamaEngine, deviceBytes: number, seam: GgufServerIo, from: 'server' | 'kept' = 'server'): Promise<GgufModel> {
  const header = model.header
  const trained = Number(header?.kv[header.architecture + '.context_length'])
  const directory = model.folder ?? bankModelPath(folder, model.recipe)
  const files = header === undefined || model.error !== undefined || !Number.isSafeInteger(trained) || trained <= 0 ? undefined : filesOf(directory, model)
  if (files === undefined) return model
  const file = join(resolveSetupIo(seam).configHome, 'local-setup', 'fit-projections.json')
  const kept = readKept(file)
  const one = gate(GGUF_ASKS_AT_ONCE)
  const ask = async (line: GgufLine | 'today'): Promise<LlamaProjection | undefined> => {
    const args = ggufServerArgs(model, directory, 0, engine.flags, line, seam.serverArgs)
    const key = createHash('sha256').update(JSON.stringify([engine.path, engine.build, engine.commit, deviceBytes, files, args])).digest('hex')
    if (kept[key] !== undefined || from === 'kept') return kept[key]
    const projection = await one(() => askLlamaProjection(engine.path, args, { ...(seam.signal !== undefined ? { signal: seam.signal } : {}), ...(seam.projectionWaitMs !== undefined ? { waitMs: seam.projectionWaitMs } : {}) }))
    if (projection !== undefined) {
      kept[key] = projection
      keep(file, key, projection)
    }
    return projection
  }
  const head = ggufCarriesDraftHead(model)
  if ((await ask({ window: trained, cache: 'q4_0', draft: false })) === undefined) return model
  const [derived, today] = await Promise.all([ggufProjectedFit(trained, head, ask), model.fit?.fits === true ? ask('today') : undefined])
  if (derived === undefined) return model
  return ggufSized(model, derived, today !== undefined ? ggufOptionOf({ window: model.fit!.window, cache: 'f16', draft: head }, today) : undefined)
}

export async function stubGgufModel(model: GgufModel, repo: string, revision: string, options: HfHubOptions, seam: GgufServerIo): Promise<{ model: GgufModel; clear: () => void } | undefined> {
  const io = resolveSetupIo(seam)
  const folder = join(io.configHome, 'local-setup', 'stubs', model.recipe.id)
  const clear = (): void => rmSync(folder, { recursive: true, force: true })
  const none = (): undefined => {
    clear()
    return undefined
  }
  const holed = async (path: string, head: Uint8Array, bytes: number): Promise<boolean> => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, head)
    if (io.platform === 'win32' && (await io.exec('fsutil', ['sparse', 'setflag', path], { timeoutMs: 5000 })).rc !== 0) return false
    truncateSync(path, Math.max(bytes, head.length))
    return statSync(path).blocks * 512 <= head.length + HOLE_SLACK_BYTES
  }
  try {
    if (!(await holed(join(folder, 'hole'), new Uint8Array(1), HOLE_PROBE_BYTES))) return none()
    for (const name of [...ggufShardPaths(model.recipe.weightFile!), ...(model.recipe.mmproj ? [model.recipe.mmproj] : [])]) {
      const read = await readGgufHeader(hubFileUrl(options.base ?? 'https://huggingface.co', repo, revision, name), options)
      const bytes = model.recipe.weightManifest?.files.find(row => row.path === name)?.size
      if (!read.ok || bytes === undefined || !(await holed(join(folder, name), read.raw, bytes))) return none()
    }
    return { model: { ...model, folder }, clear }
  } catch (error) {
    seam.signal?.throwIfAborted()
    passedOver(error)
    return none()
  }
}
