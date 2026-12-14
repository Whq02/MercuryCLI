import { createHash } from 'node:crypto'
import { transcribeClip, VOICE_CLIP_BYTES, VOICE_CLIP_SECONDS, type VoiceClipAnswer, voiceClipFeature } from '../../integrations/voice/clip.js'
import { errorMessage } from '../../platform/errors/errors.js'
import type { Connection, DoorPart } from './seam.ts'
import type { DeviceId } from './wire/pairing.ts'

const CANCELLED_KEPT = 64
const CLIP_BASE64_CHARS = Math.ceil(VOICE_CLIP_BYTES / 3) * 4
const BUSY = 'This computer is transcribing another recording. Try again in a moment.'
const TOO_LONG = `This recording is over ${VOICE_CLIP_SECONDS / 60} minutes. Record a shorter one.`
const CANCELLED: VoiceClipAnswer = { refused: 'cancelled', words: 'Transcription cancelled.' }

type Running = { readonly device: DeviceId; readonly op: string; readonly clip: string; readonly stop: AbortController; from: Connection }

export const voicePart: DoorPart = door => {
  let running: Running | null = null
  const cancelled = new Set<string>()
  const named = (device: DeviceId, op: string): string => `${device}\n${op}`
  const digestOf = (audio: { readonly media_type: string; readonly data: string }): string => createHash('sha256').update(audio.media_type).update('\n').update(audio.data).digest('hex')

  const answer = (to: Connection, op: string, heard: VoiceClipAnswer): void =>
    to.tell({ kind: 'receipt', op, receipt: 'text' in heard ? { to: 'transcribed', text: heard.text } : { to: 'not_transcribed', why: heard.refused, words: heard.words } })

  const released = (clip: Running, by: Connection): void => {
    if (running !== clip || clip.from !== by) return
    running = null
    clip.stop.abort()
  }

  const heard = (clip: Running, said: VoiceClipAnswer): void => {
    if (running === clip) running = null
    answer(clip.from, clip.op, clip.stop.signal.aborted ? CANCELLED : said)
  }

  door.offer(() => {
    const voice = voiceClipFeature()
    return voice === null ? {} : { voice }
  })

  door.hear('transcribe', (from, frame) => {
    if (cancelled.has(named(from.device, frame.op))) return answer(from, frame.op, CANCELLED)
    if (running !== null) {
      if (running.device !== from.device || running.op !== frame.op || running.clip !== digestOf(frame.audio)) return answer(from, frame.op, { refused: 'busy', words: BUSY })
      const joined = running
      joined.from = from
      from.onClose(() => released(joined, from))
      return
    }
    if (frame.audio.data.length > CLIP_BASE64_CHARS) return answer(from, frame.op, { refused: 'too_large', words: TOO_LONG })
    const clip: Running = { device: from.device, op: frame.op, clip: digestOf(frame.audio), stop: new AbortController(), from }
    running = clip
    from.onClose(() => released(clip, from))
    void transcribeClip({ mediaType: frame.audio.media_type, bytes: Buffer.from(frame.audio.data, 'base64') }, clip.stop.signal).then(
      said => heard(clip, said),
      (error: unknown) => heard(clip, { refused: 'failed', words: `This computer could not transcribe the recording: ${errorMessage(error)}.` }),
    )
  })

  door.hear('cancel', (from, frame) => {
    cancelled.add(named(from.device, frame.op))
    if (cancelled.size > CANCELLED_KEPT) cancelled.delete(cancelled.values().next().value!)
    if (running === null || running.device !== from.device || running.op !== frame.op) return answer(from, frame.op, CANCELLED)
    running.from = from
    running.stop.abort()
  })

  door.onEnd(() => running?.stop.abort())
}
