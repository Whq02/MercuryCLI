import { registerSyncExit } from '../../platform/processes/syncExit.js'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { isVoiceWavShape, pcmDurationMs, readWav } from './wav.js'
import type { whisper } from '../../platform/native/bindings.js'
import { cpuFloorRefusal, cpuFloorRoadWords } from '../../platform/native/cpuFloor.js'
import { loadNativePack, NATIVE_PACK_DIR_FLAG, nativeCpuFloor, nativePackAbsentPrefix, resolveNativePack, type NativeAddon } from '../../platform/native/loader.js'
import { nativeBuildCommandFor, nativeCheckoutRoot, nativePlatform } from '../../platform/native/pack.js'
import { checkWhisperModel, downloadWhisperModel, resolveWhisperModelPin, whisperDownloadDeadlineMs, whisperModelsDir, type WhisperModelLanguage, type WhisperModelRow } from './whisperModels.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { loadEngineModel, type EngineModel, type PhraseStream } from './transcriberEngine.js'

export function localTranscribeDeadlineMs(audioMs: number): number {
  return 120_000 + Math.max(0, Math.round(audioMs))
}

type LocalAbsentReason = 'pack' | 'pin' | 'cpu' | 'model' | 'load'
type LocalTranscriberRead =
  | {
      state: 'ok'
      label: string
      model: string
      language: WhisperModelLanguage
      files: { addon: string; model: string }
      pack: { version: string; platform: string; engine: string; gpu: string; where: string; floor: string }
    }
  | { state: 'absent'; reason: LocalAbsentReason; note: string; short: string; download?: WhisperModelRow }

interface TranscriberChoice {
  kind: 'local'
  label: string
  model: string
}

export type TranscriberResolution =
  | { state: 'ok'; choice: TranscriberChoice; local: Extract<LocalTranscriberRead, { state: 'ok' }> }
  | { state: 'none'; note: string; local: Extract<LocalTranscriberRead, { state: 'absent' }> }

function noTranscriberReceipt(local: LocalTranscriberRead): string {
  return local.state === 'absent' ? `on-device transcriber: ${local.note}` : local.label
}

function pickTranscriber(local: LocalTranscriberRead): TranscriberResolution {
  return local.state === 'ok'
    ? { state: 'ok', choice: { kind: 'local', label: local.label, model: local.model }, local }
    : { state: 'none', note: noTranscriberReceipt(local), local }
}

function whisperPackAbsentNote(checkoutRoot: string | null = nativeCheckoutRoot()): string {
  let remedy = checkoutRoot !== null
    ? `${nativeBuildCommandFor('whisper')} builds it (cargo and cmake)`
    : 'install the complete Mercury archive for this platform'
  if (checkoutRoot === null) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'manifest.json'), 'utf8')) as { onDeviceTranscriber?: { remedy?: string } }
      if (typeof manifest.onDeviceTranscriber?.remedy === 'string') remedy = manifest.onDeviceTranscriber.remedy
    } catch (error) { passedOver(error) }
  }
  return `this build carries no on-device transcriber for ${nativePlatform()} — ${remedy}`
}

function localTranscriberRead(): LocalTranscriberRead {
  const pack = resolveNativePack('whisper')
  if (pack.state === 'unavailable') {
    if (pack.note.startsWith(NATIVE_PACK_DIR_FLAG)) return { state: 'absent', reason: 'pin', note: pack.note, short: 'on-device pack pin broken' }
    const checkout = nativeCheckoutRoot() !== null
    return { state: 'absent', reason: 'pack', note: pack.note.startsWith(nativePackAbsentPrefix('whisper')) ? whisperPackAbsentNote() : pack.note, short: checkout ? 'no on-device pack (bun run setup)' : 'no on-device pack in this build' }
  }
  const floor = nativeCpuFloor('whisper')
  if (floor.state !== 'met') {
    return { state: 'absent', reason: 'cpu', note: cpuFloorRefusal(floor), short: floor.state === 'unmet' ? 'CPU below the on-device floor' : 'on-device CPU check inconclusive' }
  }
  const load = loadNativePack('whisper')
  if (load.state === 'unavailable') return { state: 'absent', reason: 'load', note: load.note, short: 'on-device pack cannot load' }
  const model = checkWhisperModel()
  if (model.state === 'broken') return { state: 'absent', reason: 'pin', note: model.note, short: 'on-device model pin broken' }
  if (model.state === 'absent') return { state: 'absent', reason: 'model', note: model.note, short: 'on-device model: /voice on', download: model.row }
  if (model.state === 'mismatch') return { state: 'absent', reason: 'model', note: `pack present, model damaged: ${model.note}`, short: 'damaged model: /voice on' }
  const where = pack.source === 'workspace' ? 'the checkout' : pack.source === 'override' ? NATIVE_PACK_DIR_FLAG : 'beside the bundle'
  return {
    state: 'ok', label: `on-device transcriber (${model.name})`, model: model.name, language: model.language, files: { addon: pack.file, model: model.path },
    pack: { version: pack.record.version, platform: pack.manifest.platform, engine: pack.record.engine ? `${pack.record.engine.name} ${pack.record.engine.version}` : 'whisper.cpp', gpu: pack.record.gpu ?? 'none', where, floor: cpuFloorRoadWords(floor) },
  }
}

export function resolveTranscriber(): TranscriberResolution {
  return pickTranscriber(localTranscriberRead())
}

type PreparedTranscriber = {
  local: Extract<LocalTranscriberRead, { state: 'ok' }>
  downloaded?: { file: string; bytes: number }
}

const preparations = new Map<string, Promise<PreparedTranscriber>>()

export async function prepareLocalTranscriber(): Promise<PreparedTranscriber> {
  const pin = resolveWhisperModelPin()
  const key = JSON.stringify([pin, whisperModelsDir()])
  const pending = preparations.get(key)
  if (pending) return pending
  const preparation = (async (): Promise<PreparedTranscriber> => {
    const local = localTranscriberRead()
    if (local.state === 'absent' && local.reason !== 'model') throw new Error(local.note)
    if (pin.kind === 'broken') throw new Error(pin.note)
    let downloaded: PreparedTranscriber['downloaded']
    if (pin.kind === 'catalogue') {
      try {
        const got = await downloadWhisperModel(pin.row, whisperModelsDir(), { deadlineMs: whisperDownloadDeadlineMs(pin.row) })
        if (!got.reused) downloaded = { file: pin.row.file, bytes: got.bytes }
      } catch (error) {
        throw new Error(`download failed — ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const model = checkWhisperModel(pin)
    if (model.state !== 'present') throw new Error(model.note)
    const ready = localTranscriberRead()
    if (ready.state !== 'ok') throw new Error(ready.note)
    return { local: ready, ...(downloaded ? { downloaded } : {}) }
  })()
  preparations.set(key, preparation)
  try { return await preparation } finally { preparations.delete(key) }
}

interface TranscribeOptions {
  choice: TranscriberChoice
  deadlineMs?: number
  signal?: AbortSignal
  useGpu?: boolean
}

interface Transcript {
  text: string
  kind: 'local'
  family: null
  model: string
  engine: whisper.ModelInfo['engine'] | null
  ms: number
  segments?: whisper.TranscriptSegment[]
}

class TranscribeError extends Error {
  readonly kind = 'local'
  readonly family = null
  constructor(_source: 'local', message: string) {
    super(message)
    this.name = 'TranscribeError'
  }
}

interface ModelSlot {
  loading: Promise<EngineModel>
  loaded: EngineModel | null
}

const loadedModels = new Map<string, ModelSlot>()
let decodeTail: Promise<unknown> = Promise.resolve()
let decodesHeld = 0

export function localDecodesInFlight(): number {
  return decodesHeld
}

function loadedModel(addon: NativeAddon<'whisper'>, path: string, useGpu = true): Promise<EngineModel> {
  const file = statSync(path)
  const key = JSON.stringify([path, file.size, file.mtimeMs, file.ctimeMs, useGpu])
  const cached = loadedModels.get(key)
  if (cached !== undefined) return cached.loading
  const slot: ModelSlot = { loading: loadEngineModel(addon, path, useGpu), loaded: null }
  loadedModels.set(key, slot)
  slot.loading.then(
    model => { slot.loaded = model },
    () => { if (loadedModels.get(key) === slot) loadedModels.delete(key) },
  )
  return slot.loading
}

export function stripNonSpeechMarkers(text: string): string {
  return text
    .replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|_[A-Z_]+_)\]/g, ' ')
    .replace(/\((?:silence|music|noise|inaudible)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES = 201

export async function transcribeWav(wav: Buffer, opts: TranscribeOptions): Promise<Transcript> {
  opts.signal?.throwIfAborted()
  const read = readWav(wav)
  if (!read.ok) throw new TranscribeError('local', `the take is not a PCM WAV: ${read.reason}`)
  if (!isVoiceWavShape(read.header)) {
    throw new TranscribeError('local', `the take is ${read.header.sampleRate} Hz · ${read.header.channels} ch · ${read.header.bitsPerSample}-bit; the on-device transcriber decodes 16000 Hz · 1 ch · 16-bit`)
  }
  const load = loadNativePack('whisper')
  if (load.state === 'unavailable') throw new TranscribeError('local', load.note)
  const model = checkWhisperModel()
  if (model.state !== 'present') throw new TranscribeError('local', model.note)
  if (read.pcm.byteLength < SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES * 2) return { text: '', kind: 'local', family: null, model: model.name, engine: null, ms: 0, segments: [] }
  const deadlineMs = opts.deadlineMs ?? localTranscribeDeadlineMs(pcmDurationMs(read.pcm))
  const queued = decodesHeld > 0
  const pcm = Buffer.from(read.pcm)
  decodesHeld += 1
  const decode = decodeTail
    .then(async () => {
      opts.signal?.throwIfAborted()
      const loaded = await loadedModel(load.addon, model.path, opts.useGpu)
      return { engine: loaded.info.engine, answer: await loaded.transcribe(pcm, { language: model.language === 'en' ? 'en' : 'auto' }) }
    })
    .finally(() => { decodesHeld -= 1 })
  decodeTail = decode.catch(passedOver)
  try {
    const { engine, answer } = await withDeadline(
      decode,
      deadlineMs,
      () => {
        throw new TranscribeError('local', queued
          ? `the on-device transcriber is still decoding the previous take — this one waited ${Math.round(deadlineMs / 1000)}s for it (${model.name})`
          : `the on-device transcriber did not answer within ${Math.round(deadlineMs / 1000)}s (${model.name})`)
      },
      {
        signal: opts.signal,
        onAbort: () => {
          throw new TranscribeError('local', 'Transcription cancelled.')
        },
        unref: true,
      },
    )
    return { text: stripNonSpeechMarkers(answer.text), kind: 'local', family: null, model: model.name, engine, ms: answer.ms,
      ...(answer.timedSegments ? { segments: answer.timedSegments.map(segment => ({ ...segment, text: stripNonSpeechMarkers(segment.text) })) } : {}) }
  } catch (error) {
    if (error instanceof TranscribeError) throw error
    throw new TranscribeError('local', error instanceof Error ? error.message : String(error))
  }
}

export interface LocalStream {
  feed(pcm: Buffer): void
  finish(audioMs: number): Promise<Transcript>
  cancel(): void
}

export function openLocalStream(opts: { choice: TranscriberChoice; useGpu?: boolean }): LocalStream {
  const early: Buffer[] = []
  let live: PhraseStream | null = null
  let state = 'open' as 'open' | 'finishing' | 'cancelled'
  let refused: unknown = null
  let fedBytes = 0
  let engine: whisper.ModelInfo['engine'] | null = null
  const opening = (async (): Promise<PhraseStream> => {
    const load = loadNativePack('whisper')
    if (load.state === 'unavailable') throw new TranscribeError('local', load.note)
    const model = checkWhisperModel()
    if (model.state !== 'present') throw new TranscribeError('local', model.note)
    const loaded = await loadedModel(load.addon, model.path, opts.useGpu)
    engine = loaded.info.engine
    const stream = await loaded.openStream({ language: model.language === 'en' ? 'en' : 'auto' })
    if (state === 'cancelled') {
      stream.cancel()
      throw new TranscribeError('local', 'Transcription cancelled.')
    }
    try {
      for (const pcm of early.splice(0)) stream.feed(pcm)
    } catch (error) {
      refused = error
    }
    live = stream
    return stream
  })()
  opening.catch(passedOver)
  return {
    feed: pcm => {
      if (state !== 'open' || refused !== null) return
      fedBytes += pcm.byteLength
      if (live === null) {
        early.push(pcm)
        return
      }
      try { live.feed(pcm) } catch (error) { refused = error }
    },
    finish: async audioMs => {
      if (state !== 'open') throw new TranscribeError('local', state === 'cancelled' ? 'Transcription cancelled.' : 'the take was already handed to the on-device transcriber')
      state = 'finishing'
      const deadlineMs = localTranscribeDeadlineMs(audioMs)
      decodesHeld += 1
      const decode = opening
        .then(stream => {
          if (refused !== null) {
            stream.cancel()
            throw refused
          }
          if (fedBytes < SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES * 2) {
            stream.cancel()
            return null
          }
          return stream.finish()
        })
        .finally(() => { decodesHeld -= 1 })
      try {
        const answer = await withDeadline(decode, deadlineMs, () => {
          throw new TranscribeError('local', `the on-device transcriber did not answer within ${Math.round(deadlineMs / 1000)}s (${opts.choice.model})`)
        }, { unref: true })
        if (answer === null) return { text: '', kind: 'local', family: null, model: opts.choice.model, engine, ms: 0, segments: [] }
        return { text: stripNonSpeechMarkers(answer.text), kind: 'local', family: null, model: opts.choice.model, engine, ms: answer.ms,
          segments: answer.timedSegments.map(segment => ({ ...segment, text: stripNonSpeechMarkers(segment.text) })) }
      } catch (error) {
        if (error instanceof TranscribeError) throw error
        throw new TranscribeError('local', error instanceof Error ? error.message : String(error))
      }
    },
    cancel: () => {
      if (state !== 'open') return
      state = 'cancelled'
      early.length = 0
      live?.cancel()
    },
  }
}

function unloadLocalModels(): void {
  const slots = [...loadedModels.values()]
  loadedModels.clear()
  for (const slot of slots) {
    if (slot.loaded !== null) {
      try { slot.loaded.unload() } catch (error) { passedOver(error) }
    } else {
      slot.loading.then(model => model.unload()).catch(passedOver)
    }
  }
}

registerCleanup(async () => {
  unloadLocalModels()
})
registerSyncExit(() => {
  unloadLocalModels()
})
