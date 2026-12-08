#!/usr/bin/env bun
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const root = mkdtempSync(join(tmpdir(), 'short-take-'))
process.env.MERCURY_CONFIG_DIR = join(root, 'home')
process.env.MERCURY_BARE = '1'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
const model = fileURLToPath(new URL('../../vendor/whisper-models/ggml-base.en-q5_1.bin', import.meta.url))
process.env.MERCURY_WHISPER_MODEL = model

const { loadNativePack } = await import('../../src/platform/native/loader.ts')
const { openLocalStream, transcribeWav, unloadLocalModels } = await import('../../src/integrations/voice/transcribe.ts')
const { encodeWav } = await import('../../src/integrations/voice/wav.ts')

let failures = 0
let checks = 0
let skipped = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('a take too short for the speech engine to read never reaches it')
const load = loadNativePack('whisper')
if (!existsSync(model) || load.state !== 'ok') {
  skipped++
  console.log(`  [SKIP] the engine's road, skipped by name: ${!existsSync(model) ? 'the offline base.en-q5_1 model is absent' : load.state === 'unavailable' ? load.note : 'the engine did not load'}`)
} else {
  const engine = load.addon
  const real = engine.transcribe
  let reached = 0
  engine.transcribe = ((...args: Parameters<typeof real>) => {
    reached++
    return real.apply(engine, args)
  }) as typeof real
  const options = { choice: { kind: 'local', label: 'on-device transcriber', model: 'base.en-q5_1' } } as never
  try {
    const short = await transcribeWav(encodeWav(new Int16Array(200)), options)
    check('a take of 200 samples is answered with no words and no segments, under the model the session resolved', short.text === '' && Array.isArray(short.segments) && short.segments.length === 0 && short.kind === 'local' && short.model.length > 0, `${JSON.stringify(short)}; transcribeWav in src/integrations/voice/transcribe.ts must return the empty transcript before it hands the take to the engine`)
    check('…and the engine was never handed it', reached === 0, `the engine was called ${reached} time(s); the short-take return in transcribeWav (src/integrations/voice/transcribe.ts) must come before the engine call`)
    const before = reached
    const shortest = await transcribeWav(encodeWav(new Int16Array(201)), options)
    check('a take of 201 samples, the shortest the engine reads, reaches it', reached === before + 1 && typeof shortest.text === 'string', `the engine was called ${reached - before} time(s); transcribeWav (src/integrations/voice/transcribe.ts) must pass a take of SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES to the engine`)
    const realFinish = engine.finishStream
    let finished = 0
    engine.finishStream = ((...args: Parameters<typeof realFinish>) => {
      finished++
      return realFinish.apply(engine, args)
    }) as typeof realFinish
    try {
      const streamed = async (samples: number): Promise<string> => {
        const stream = openLocalStream(options)
        stream.feed(Buffer.from(new Int16Array(samples).buffer))
        return (await stream.finish(samples / 16)).text
      }
      const shortStream = await streamed(200)
      check('a streamed take of 200 samples is answered with no words, and the engine was never asked to finish it', shortStream === '' && finished === 0, `the engine finished ${finished} stream(s); the short-take return in openLocalStream (src/integrations/voice/transcribe.ts) must cancel the stream instead of finishing it`)
      const shortestStream = await streamed(201)
      check('a streamed take of 201 samples reaches it', finished === 1 && typeof shortestStream === 'string', `the engine finished ${finished} stream(s); openLocalStream (src/integrations/voice/transcribe.ts) must finish a take of 201 samples or more`)
    } finally {
      engine.finishStream = realFinish
    }
  } finally {
    engine.transcribe = real
    unloadLocalModels()
  }
}

rmSync(root, { recursive: true, force: true })
console.log(failures === 0 ? `\n✅ short take: ${checks} checks, 0 failures${skipped > 0 ? `, ${skipped} skipped by name` : ''}` : `\n❌ short take: ${failures} of ${checks} checks failed`)
process.exit(failures === 0 ? 0 : 1)
