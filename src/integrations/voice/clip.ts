import { spawn } from 'node:child_process'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { nativeChildOpen } from '../../platform/native/loader.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { localTranscribeDeadlineMs, resolveTranscriber, SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES, stripNonSpeechMarkers } from './transcribe.js'
import { isVoiceWavShape, pcmDurationMs, pcmIsSilent, readWav, RIFF_HEADER_BYTES, VOICE_SAMPLE_RATE } from './wav.js'

export const VOICE_CLIP_TYPE = 'audio/wav'
export const VOICE_CLIP_SECONDS = 120
export const VOICE_CLIP_BYTES = RIFF_HEADER_BYTES + VOICE_CLIP_SECONDS * VOICE_SAMPLE_RATE * 2

export type VoiceClipRefusal = 'too_large' | 'unsupported' | 'no_voice' | 'busy' | 'cancelled' | 'failed'
export type VoiceClipAnswer = { text: string } | { refused: VoiceClipRefusal; words: string }

const WORKER_ANSWER_BYTES = 65_536
const WORKER = [
  `const whisper = ${nativeChildOpen('whisper')}`,
  'const pcm = Buffer.allocUnsafe(Number(process.argv[4]))',
  'let held = 0',
  'let answered = false',
  'const answer = (line, code) => { answered = true; process.stdout.write(JSON.stringify(line), () => process.exit(code)) }',
  'const decode = async () => { const model = await whisper.loadModel(process.argv[2]); const heard = await whisper.transcribe(model, pcm, { language: process.argv[3] }); whisper.unloadModel(model); return heard.text }',
  'process.stdin.on("data", part => { if (held === pcm.length) return; held += part.copy(pcm, held); if (held === pcm.length) decode().then(text => answer({ text }, 0), error => answer({ error: String(error && error.message || error).split("\\n")[0] }, 2)) })',
  'process.stdin.on("end", () => { if (!answered) process.kill(process.pid, "SIGKILL") })',
].join('; ')

const FORMAT_WORDS = 'This computer transcribes WAV recordings only: 16 kHz, mono, 16-bit.'
const CANCELLED: VoiceClipAnswer = { refused: 'cancelled', words: 'Transcription cancelled.' }

let working = false

function failed(reason: string): VoiceClipAnswer {
  return { refused: 'failed', words: `This computer could not transcribe the recording: ${reason}.` }
}

function wordsHeard(text: string): string {
  return stripNonSpeechMarkers(text.replace(/[\u0000-\u001f\u007f\ufffd]+/g, ' '))
}

function workerAnswer(code: number | null, ended: NodeJS.Signals | null, said: Buffer): VoiceClipAnswer {
  let line: unknown
  try { line = JSON.parse(said.toString('utf8')) } catch (error) { passedOver(error) }
  const heard = typeof line === 'object' && line !== null ? line as { text?: unknown; error?: unknown } : {}
  if (code === 0 && typeof heard.text === 'string') return { text: wordsHeard(heard.text) }
  if (typeof heard.error === 'string') return failed(heard.error.slice(0, 200))
  return failed(`its transcriber stopped (${ended ?? `exit ${String(code)}`})`)
}

function decodeInWorker(files: { addon: string; model: string }, language: string, pcm: Buffer, signal: AbortSignal): Promise<VoiceClipAnswer> {
  const limitMs = localTranscribeDeadlineMs(pcmDurationMs(pcm))
  let worker: ReturnType<typeof start>
  try { worker = start(files, language, pcm.byteLength) } catch (error) {
    return Promise.resolve(failed(`its transcriber could not start (${error instanceof Error ? error.message : String(error)})`))
  }
  working = true
  return new Promise<VoiceClipAnswer>(resolve => {
    const said: Buffer[] = []
    let saidBytes = 0
    let unstarted: string | null = null
    const stop = (answer: VoiceClipAnswer): void => {
      resolve(answer)
      worker.kill('SIGKILL')
    }
    const aborted = (): void => stop(CANCELLED)
    const limit = startTimeout(() => stop(failed(`its transcriber did not answer within ${Math.round(limitMs / 1000)}s`)), limitMs)
    limit.unref()
    signal.addEventListener('abort', aborted, { once: true })
    worker.once('error', error => { unstarted = error.message })
    worker.once('close', (code, ended) => {
      working = false
      stopTimeout(limit)
      signal.removeEventListener('abort', aborted)
      resolve(unstarted === null ? workerAnswer(code, ended, Buffer.concat(said)) : failed(`its transcriber could not start (${unstarted})`))
    })
    if (worker.pid === undefined) return
    worker.stdout.on('data', (part: Buffer) => {
      saidBytes += part.byteLength
      if (saidBytes > WORKER_ANSWER_BYTES) stop(failed('its transcriber answered with more than a transcript'))
      else said.push(part)
    })
    worker.stdin.on('error', passedOver)
    worker.stdin.write(pcm)
  })
}

function start(files: { addon: string; model: string }, language: string, pcmBytes: number) {
  return spawn(process.execPath, ['-e', WORKER, files.addon, files.model, language, String(pcmBytes)], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: subprocessEnv({ stripProviderCredentials: true }) })
}

export function voiceClipFeature(): { bytes: number; types: readonly [typeof VOICE_CLIP_TYPE] } | null {
  return resolveTranscriber().state === 'ok' ? { bytes: VOICE_CLIP_BYTES, types: [VOICE_CLIP_TYPE] } : null
}

export async function transcribeClip(clip: { mediaType: string; bytes: Uint8Array }, signal: AbortSignal): Promise<VoiceClipAnswer> {
  if (signal.aborted) return CANCELLED
  if (clip.mediaType !== VOICE_CLIP_TYPE) return { refused: 'unsupported', words: FORMAT_WORDS }
  if (clip.bytes.byteLength > VOICE_CLIP_BYTES) return { refused: 'too_large', words: `This recording is over ${VOICE_CLIP_SECONDS / 60} minutes. Record a shorter one.` }
  const transcriber = resolveTranscriber()
  if (transcriber.state !== 'ok') {
    return { refused: 'no_voice', words: transcriber.local.reason === 'model' ? 'This computer has no speech model ready. Type /voice on in Mercury there, then record again.' : `This computer cannot transcribe speech: ${transcriber.local.note}.` }
  }
  const wav = readWav(Buffer.from(clip.bytes.buffer, clip.bytes.byteOffset, clip.bytes.byteLength))
  if (!wav.ok || !isVoiceWavShape(wav.header) || wav.pcm.byteLength % 2 !== 0) return { refused: 'unsupported', words: FORMAT_WORDS }
  if (wav.pcm.byteLength < SHORTEST_TAKE_THE_ENGINE_READS_SAMPLES * 2 || pcmIsSilent(wav.pcm)) return { text: '' }
  if (working) return { refused: 'busy', words: 'This computer is transcribing another recording. Try again in a moment.' }
  return decodeInWorker(transcriber.local.files, transcriber.local.language === 'en' ? 'en' : 'auto', wav.pcm, signal)
}
