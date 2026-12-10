import { mkdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bankModelPath } from '../hosting/bank.js'
import { hubFileUrl, readGgufHeader } from '../hosting/ggufHeader.js'
import type { HfHubOptions } from '../hosting/hfRecipes.js'
import { askLlamaProjection, keepLlamaProjection, llamaProjectionKey, llamaProjectionsFile, readLlamaProjections, type LlamaProjection } from '../local-engine/server/projection.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostOsFamily } from '../../platform/host-os/programs.js'
import { GGUF_ROOM, ggufOptionOf, ggufProjectedFit, ggufStartsNow, type GgufLine } from './ggufFit.js'
import { ggufCarriesDraftHead, ggufShardPaths, ggufSized, type GgufModel } from './ggufModels.js'
import { ggufServerArgs, type GgufServerIo } from './ggufServer.js'
import type { LlamaEngine } from './llamaEngine.js'
import { resolveSetupIo } from './setupIo.js'

const GGUF_ASKS_AT_ONCE = 4
const HOLE_PROBE_BYTES = 64 * 1024 ** 2
const HOLE_SLACK_BYTES = 1024 ** 2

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

export async function sizeGgufModel(model: GgufModel, folder: string, engine: LlamaEngine, deviceBytes: number, seam: GgufServerIo, from: 'server' | 'kept' = 'server', freeBytes?: number): Promise<GgufModel> {
  const header = model.header
  const trained = Number(header?.kv[header.architecture + '.context_length'])
  if (header === undefined || model.error !== undefined || !Number.isSafeInteger(trained) || trained <= 0) return model
  const directory = model.folder ?? bankModelPath(folder, model.recipe)
  const files = [...ggufShardPaths(model.recipe.weightFile!), ...(model.recipe.mmproj ? [model.recipe.mmproj] : [])].map(name => join(directory, name))
  const file = llamaProjectionsFile(resolveSetupIo(seam).configHome)
  const kept = readLlamaProjections(file)
  const one = gate(GGUF_ASKS_AT_ONCE)
  const ask = async (line: GgufLine | 'today'): Promise<LlamaProjection | undefined> => {
    const args = ggufServerArgs(model, directory, 0, engine.flags, line, seam.serverArgs)
    const key = llamaProjectionKey(engine, deviceBytes, files, args)
    if (key === undefined || kept[key] !== undefined || from === 'kept') return key === undefined ? undefined : kept[key]
    const projection = await one(() => askLlamaProjection(engine.path, args, { ...(seam.signal !== undefined ? { signal: seam.signal } : {}), ...(seam.projectionWaitMs !== undefined ? { waitMs: seam.projectionWaitMs } : {}) }))
    if (projection !== undefined) {
      kept[key] = projection
      keepLlamaProjection(file, key, projection)
    }
    return projection
  }
  const head = ggufCarriesDraftHead(model)
  if ((await ask({ window: trained, cache: 'q4_0', draft: false })) === undefined) return model
  const room = (GGUF_ROOM.projector === undefined || (model.recipe.mmproj !== undefined && engine.flags.has('--no-mmproj-offload'))) && engine.flags.has('--ubatch-size') ? GGUF_ROOM : undefined
  const [derived, today] = await Promise.all([ggufProjectedFit(trained, head, ask, room, freeBytes), model.fit?.fits === true ? ask('today') : undefined])
  if (derived === undefined) return model
  const todayOption = today !== undefined ? ggufOptionOf({ window: model.fit!.window, cache: 'f16', draft: head }, today) : undefined
  return ggufSized(model, derived, todayOption !== undefined && ggufStartsNow(todayOption, freeBytes) ? todayOption : undefined)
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
    if (hostOsFamily(io.platform) === 'windows' && (await io.exec('fsutil', ['sparse', 'setflag', path], { timeoutMs: 5000 })).rc !== 0) return false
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
