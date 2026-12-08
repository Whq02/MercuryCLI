import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { enableConfigs } from '../../src/platform/settings/config.js'
import { loadNativePack } from '../../src/platform/native/loader.js'
import { openLocalStream, resolveTranscriber, transcribeWav } from '../../src/integrations/voice/transcribe.js'
import { setVoiceInputEnabled, startVoiceCapture, stopVoiceCapture, subscribeVoice, voiceSnapshot } from '../../src/integrations/voice/voiceSession.js'
import { encodeWav, pcmDurationMs, readWav } from '../../src/integrations/voice/wav.js'
import * as pending from '../../src/screen/composer/input-core/pending-input.js'

export interface TakePlan {
  mode: 'takes'
  out: string
  clip: string
  reference: string
  warm: number
}

export interface CorpusPlan {
  mode: 'corpus'
  out: string
  dir: string
  road: 'batch' | 'stream'
}

interface CallTimes {
  calls: number
  wallMs: number
  syncMs: number
}

export interface TakeRecord {
  kind: 'cold' | 'warm'
  startedAt: string
  loadAverage: number
  audioMs: number
  startMs: number
  stallMs: number
  stallAtMs: number
  stallPhase: 'recording' | 'transcribing'
  loopDelayMaxMs: number
  loadModel: CallTimes
  decodeMs: number
  decodeCalls: number
  phrasesBeforeRelease: number | null
  tailReady: boolean | null
  answerSamples: number | null
  totalSamples: number
  nativeText: string | null
  nativeSegments: number | null
  releaseToTextMs: number
  text: string
  receipt: string
  wer: number
  rssMb: number
}

export interface TakesReport {
  runtime: string
  engine: string
  systemInfo: string
  rssFloorMb: number
  maxRssMb: number
  takes: TakeRecord[]
}

interface CorpusRow {
  file: string
  audioMs: number
  wallMs: number
  words: number
  errors: number
  text: string
  decodedSamples: number | null
  sameSamplesText: string | null
  wholeTakeText: string | null
}

export interface CorpusReport {
  runtime: string
  engine: string
  startedAt: string
  loadAverage: number
  loadMs: number
  maxRssMb: number
  rows: CorpusRow[]
}

const TICK_MS = 1

function fail(message: string): never {
  console.error(`bench-voice-take: ${message}`)
  process.exit(1)
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(word => word !== '')
}

function wordErrors(reference: string, heard: string): { errors: number; words: number } {
  const want = words(reference)
  const got = words(heard)
  let previous = Array.from({ length: got.length + 1 }, (_, i) => i)
  for (let i = 1; i <= want.length; i++) {
    const row = [i]
    for (let j = 1; j <= got.length; j++) {
      row.push(Math.min((previous[j] as number) + 1, (row[j - 1] as number) + 1, (previous[j - 1] as number) + (want[i - 1] === got[j - 1] ? 0 : 1)))
    }
    previous = row
  }
  return { errors: previous[got.length] as number, words: want.length }
}

const megabytes = (bytes: number): number => Math.round(bytes / 1_048_576)
const round1 = (value: number): number => Math.round(value * 10) / 10
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const runtimeWords = (): string => process.versions.bun === undefined ? `node ${process.versions.node}` : `bun ${process.versions.bun}`

function loopSampler(): { reset(): void; worst(): { ms: number; at: number }; stop(): void } {
  let last = performance.now()
  let worstMs = 0
  let worstAt = last
  const timer = setInterval(() => {
    const now = performance.now()
    const blocked = now - last - TICK_MS
    if (blocked > worstMs) {
      worstMs = blocked
      worstAt = last
    }
    last = now
  }, TICK_MS)
  return {
    reset: () => {
      last = performance.now()
      worstMs = 0
      worstAt = last
    },
    worst: () => ({ ms: worstMs, at: worstAt }),
    stop: () => clearInterval(timer),
  }
}

function timed(target: Record<string, unknown>, name: string, times: CallTimes, onAnswer?: (answer: unknown) => void): void {
  const original = target[name]
  if (typeof original !== 'function') return
  const shim = (...args: unknown[]): unknown => {
    const began = performance.now()
    const out = (original as (...a: unknown[]) => unknown).apply(target, args)
    const syncMs = performance.now() - began
    times.calls += 1
    times.syncMs += syncMs
    if (out instanceof Promise) {
      return out.then(answer => {
        times.wallMs += performance.now() - began
        onAnswer?.(answer)
        return answer
      })
    }
    times.wallMs += syncMs
    onAnswer?.(out)
    return out
  }
  Object.defineProperty(target, name, { value: shim, configurable: true, writable: true, enumerable: true })
  if (target[name] !== shim) fail(`the addon's ${name} could not be wrapped for timing`)
}

function transcriberAddon(): Record<string, unknown> {
  const load = loadNativePack('whisper')
  if (load.state !== 'ok') fail(`the on-device transcriber pack does not load: ${load.note}`)
  return load.addon as unknown as Record<string, unknown>
}

async function runTakes(plan: TakePlan): Promise<TakesReport> {
  enableConfigs()
  const addon = transcriberAddon()
  const read = readWav(readFileSync(plan.clip))
  if (!read.ok) fail(`${plan.clip} is not a PCM WAV: ${read.reason}`)
  const audioMs = pcmDurationMs(read.pcm)

  const loadModel: CallTimes = { calls: 0, wallMs: 0, syncMs: 0 }
  const decode: CallTimes = { calls: 0, wallMs: 0, syncMs: 0 }
  let engineMs = 0
  let phrases: number | null = null
  let tailReady: boolean | null = null
  let answerSamples: number | null = null
  let nativeText: string | null = null
  let nativeSegments: number | null = null
  const answered = (answer: unknown): void => {
    const got = answer as { ms?: number; phrases?: number; tailReady?: boolean; samples?: number; text?: string; segments?: number }
    engineMs += got.ms ?? 0
    if (typeof got.phrases === 'number') phrases = got.phrases
    if (typeof got.tailReady === 'boolean') tailReady = got.tailReady
    if (typeof got.samples === 'number') answerSamples = got.samples
    if (typeof got.text === 'string') nativeText = got.text
    if (typeof got.segments === 'number') nativeSegments = got.segments
  }
  timed(addon, 'loadModel', loadModel)
  timed(addon, 'transcribe', decode, answered)
  timed(addon, 'finishStream', decode, answered)

  setVoiceInputEnabled(true)
  pending.initOnce({ text: '', mode: 'prompt', pastedContents: {} })
  const idle = (): Promise<void> => new Promise(done => {
    const settle = (): void => {
      if (voiceSnapshot().phase !== 'idle') return
      unsubscribe()
      done()
    }
    const unsubscribe = subscribeVoice(settle)
    settle()
  })
  const sampler = loopSampler()
  const histogram = monitorEventLoopDelay({ resolution: TICK_MS })
  histogram.enable()
  await sleep(200)
  const rssFloorMb = megabytes(process.memoryUsage().rss)

  const takes: TakeRecord[] = []
  for (let n = 0; n <= plan.warm; n++) {
    pending.edit('')
    loadModel.calls = loadModel.wallMs = loadModel.syncMs = 0
    decode.calls = decode.wallMs = decode.syncMs = 0
    engineMs = 0
    phrases = null
    tailReady = null
    answerSamples = null
    nativeText = null
    nativeSegments = null
    const startedAt = new Date().toISOString()
    const loadAverage = round1(loadavg()[0] as number)
    histogram.reset()
    sampler.reset()
    const began = performance.now()
    const started = await startVoiceCapture({ road: 'command' })
    if (started.kind !== 'started') fail(`the take did not start: ${started.text}`)
    const startMs = performance.now() - began
    await sleep(audioMs)
    const released = performance.now()
    if (!stopVoiceCapture()) fail('the take was not recording at release')
    await idle()
    const landed = performance.now()
    const worst = sampler.worst()
    const text = pending.text()
    const scored = wordErrors(plan.reference, text)
    takes.push({
      kind: n === 0 ? 'cold' : 'warm',
      startedAt,
      loadAverage,
      audioMs,
      startMs: round1(startMs),
      stallMs: round1(worst.ms),
      stallAtMs: round1(worst.at - began),
      stallPhase: worst.at < released ? 'recording' : 'transcribing',
      loopDelayMaxMs: round1(histogram.max / 1e6),
      loadModel: { calls: loadModel.calls, wallMs: round1(loadModel.wallMs), syncMs: round1(loadModel.syncMs) },
      decodeMs: engineMs,
      decodeCalls: decode.calls,
      phrasesBeforeRelease: phrases,
      tailReady,
      answerSamples,
      totalSamples: read.pcm.byteLength / 2,
      nativeText,
      nativeSegments,
      releaseToTextMs: round1(landed - released),
      text,
      receipt: voiceSnapshot().receipt?.text ?? '',
      wer: scored.words === 0 ? 0 : round1((scored.errors / scored.words) * 100),
      rssMb: megabytes(process.memoryUsage().rss),
    })
    await sleep(300)
  }
  sampler.stop()
  histogram.disable()
  return {
    runtime: runtimeWords(),
    engine: String((addon.engineVersion as () => string)()),
    systemInfo: String((addon.systemInfo as () => string)()),
    rssFloorMb,
    maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    takes,
  }
}

const STREAM_FEED_BYTES = 1024

async function runCorpus(plan: CorpusPlan): Promise<CorpusReport> {
  enableConfigs()
  const addon = transcriberAddon()
  const loadModel: CallTimes = { calls: 0, wallMs: 0, syncMs: 0 }
  timed(addon, 'loadModel', loadModel)
  const transcriber = resolveTranscriber()
  if (transcriber.state !== 'ok') fail(transcriber.note)
  const choice = transcriber.choice
  const startedAt = new Date().toISOString()
  const loadAverage = round1(loadavg()[0] as number)
  let decodedSamples: number | null = null
  timed(addon, 'finishStream', { calls: 0, wallMs: 0, syncMs: 0 }, answer => {
    const samples = (answer as { samples?: number }).samples
    decodedSamples = typeof samples === 'number' ? samples : null
  })
  const batch = async (bytes: Buffer): Promise<string> => (await transcribeWav(bytes, { choice })).text
  const rows: CorpusRow[] = []
  for (const name of readdirSync(plan.dir).filter(entry => entry.endsWith('.wav')).sort()) {
    const reference = readFileSync(join(plan.dir, name.replace(/\.wav$/, '.txt')), 'utf8')
    const bytes = readFileSync(join(plan.dir, name))
    const read = readWav(bytes)
    if (!read.ok) fail(`${name} is not a PCM WAV: ${read.reason}`)
    const pcm = read.pcm
    const began = performance.now()
    let text: string
    let sameSamplesText: string | null = null
    let wholeTakeText: string | null = null
    if (plan.road === 'batch') {
      text = await batch(bytes)
    } else {
      decodedSamples = null
      const stream = openLocalStream({ choice })
      for (let at = 0; at < pcm.byteLength; at += STREAM_FEED_BYTES) stream.feed(pcm.subarray(at, Math.min(pcm.byteLength, at + STREAM_FEED_BYTES)))
      text = (await stream.finish(pcmDurationMs(pcm))).text
    }
    const wallMs = round1(performance.now() - began)
    if (plan.road === 'stream') {
      wholeTakeText = await batch(bytes)
      if (decodedSamples !== null) sameSamplesText = await batch(encodeWav(pcm.subarray(0, decodedSamples * 2)))
    }
    const scored = wordErrors(reference, text)
    rows.push({ file: name, audioMs: pcmDurationMs(pcm), wallMs, words: scored.words, errors: scored.errors, text, decodedSamples: plan.road === 'stream' ? decodedSamples : null, sameSamplesText, wholeTakeText })
  }
  return {
    runtime: runtimeWords(),
    engine: String((addon.engineVersion as () => string)()),
    startedAt,
    loadAverage,
    loadMs: round1(loadModel.wallMs),
    maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    rows,
  }
}

const plan = JSON.parse(process.argv[2] ?? 'null') as TakePlan | CorpusPlan | null
if (plan === null) fail('this is the child of scripts/voice/bench-voice.ts, which hands it a plan — run that instead')
writeFileSync(plan.out, JSON.stringify(plan.mode === 'takes' ? await runTakes(plan) : await runCorpus(plan)))
process.exit(0)
