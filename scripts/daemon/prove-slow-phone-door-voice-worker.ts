#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skipProof } from '../lib/captureDriver.ts'
import { doorComputer } from '../lib/doorComputer.ts'
import { alive, type DoorPhone, hangUpEveryPhone } from '../lib/doorPhone.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a clip a phone sends is transcribed by the daemon that keeps the door (src/daemon/phone-door/voice.ts) in a process it starts for that one clip (src/integrations/voice/clip.ts): the speech model is loaded there and never in the daemon, and that process ends when the clip is answered, when the phone cancels it or hangs up, and when the daemon itself is gone, because it ends itself once the pipe the daemon wrote the clip on closes'
const PROOF = 'prove-slow-phone-door-voice-worker'
const SPEECH_MODEL = join(import.meta.dir, '..', '..', 'vendor', 'whisper-models', 'ggml-tiny.en-q5_1.bin')
const SPEECH = join(import.meta.dir, '..', '..', 'native', 'whisper', 'tests', 'speech.wav')
const WAIT_MS = 30_000
const GONE_WITHIN_MS = 1_000
const KEPT_WITHIN_MB = 64
const MORE_CLIPS = 10
const WAV_HEADER_BYTES = 44
const DEVICE = 'pocket-phone'

if (process.platform === 'win32') skipProof(PROOF, 'it counts a daemon’s child processes with pgrep and ps and ends a daemon with SIGKILL, which Windows has not')
if (!existsSync(SPEECH_MODEL)) skipProof(PROOF, `${SPEECH_MODEL} is absent (bun run scripts/vendor/fetch-whisper-models.ts fetches it), so the computer of this run cannot transcribe`)

type Frame = DoorPhone['frames'][number]
type Receipt = Extract<Frame, { kind: 'receipt' }>['receipt']
type Welcome = Extract<Frame, { kind: 'welcome' }>

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1200)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const started = Date.now()
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-voice-')))
const sample = readFileSync(SPEECH)
const dataAt = sample.indexOf('data')
const speech = sample.subarray(dataAt + 8, dataAt + 8 + sample.readUInt32LE(dataAt + 4))

function clipOf(pcm: Buffer): string {
  const header = Buffer.alloc(WAV_HEADER_BYTES)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8, 'latin1')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16_000, 24)
  header.writeUInt32LE(32_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'latin1')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm]).toString('base64')
}

const receiptsOf = (glass: DoorPhone, op: string): Receipt[] => glass.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
const receiptOf = async (glass: DoorPhone, op: string): Promise<Receipt | undefined> => {
  await untilAsync(() => receiptsOf(glass, op).length > 0, WAIT_MS, 10)
  return receiptsOf(glass, op)[0]
}
const transcribe = (glass: DoorPhone, data: string): string => {
  const op = `clip-${randomUUID()}`
  glass.say({ kind: 'transcribe', op, audio: { media_type: 'audio/wav', data } })
  return op
}
const told = (command: string, words: string[]): string => {
  try {
    return execFileSync(command, words, { encoding: 'utf8' })
  } catch {
    return ''
  }
}
const workersOf = (pid: number): number[] =>
  told('pgrep', ['-P', String(pid)])
    .split('\n')
    .filter(line => line !== '')
    .map(Number)
    .filter(child => told('ps', ['-o', 'command=', '-p', String(child)]).includes('whisper.loadModel'))
const residentMbOf = (pid: number): number => Math.round(Number(told('ps', ['-o', 'rss=', '-p', String(pid)]).trim()) / 1024)

const computer = await doorComputer(join(scratch, 'chosen'), DEVICE, [{ turns: [], env: { MERCURY_WHISPER_MODEL: SPEECH_MODEL } }])
try {
  const keeper = computer.profiles[0]!.pid()
  const glass = computer.phone('speaks')
  await untilAsync(() => glass.frames.some(frame => frame.kind === 'welcome'), WAIT_MS, 10)
  const voice = glass.frames.find((frame): frame is Welcome => frame.kind === 'welcome')?.features?.voice
  check(
    'the keeper, whose home holds a speech model, names voice in its welcome, and before any clip it has no process that holds the model',
    voice !== undefined && voice.bytes >= WAV_HEADER_BYTES + speech.length && voice.types.includes('audio/wav') && workersOf(keeper).length === 0,
    j({ voice: voice ?? null, workers: workersOf(keeper) }),
  )
  if (voice === undefined) throw new Error('the welcome names no voice, so no clip can be sent')
  const short = clipOf(speech)
  const long = clipOf(Buffer.concat(Array.from({ length: Math.floor((voice.bytes - WAV_HEADER_BYTES) / speech.length) }, () => speech)))
  const before = residentMbOf(keeper)

  let from = performance.now()
  const first = await receiptOf(glass, transcribe(glass, short))
  const firstMs = Math.round(performance.now() - from)
  const noneAfterFirst = await untilAsync(() => workersOf(keeper).length === 0, GONE_WITHIN_MS, 10)
  check(
    `a clip of speech is answered ${firstMs} ms after it was sent with the words heard in it, ${first?.to === 'transcribed' ? j(first.text) : 'none'}, and within ${GONE_WITHIN_MS} ms of the answer the keeper has no process that holds the model`,
    first?.to === 'transcribed' && /lighthouse keeper counted seven ships before breakfast/i.test(first.text) && noneAfterFirst,
    j({ first, workers: workersOf(keeper) }),
  )

  const took: number[] = []
  const unheard: Array<Receipt | undefined> = []
  for (let n = 0; n < MORE_CLIPS; n++) {
    from = performance.now()
    const receipt = await receiptOf(glass, transcribe(glass, short))
    took.push(Math.round(performance.now() - from))
    if (receipt?.to !== 'transcribed') unheard.push(receipt)
  }
  const after = residentMbOf(keeper)
  check(
    `${MORE_CLIPS} more clips, one after another, are each transcribed (${took.join(', ')} ms), and the keeper’s resident memory is ${after} MB after them where it was ${before} MB before the first, within ${KEPT_WITHIN_MB} MB: the daemon never holds the speech model`,
    unheard.length === 0 && after - before < KEPT_WITHIN_MB,
    j({ unheard, before, after }),
  )

  const running = transcribe(glass, long)
  const atWork = await untilAsync(() => workersOf(keeper).length === 1, WAIT_MS, 5)
  const worker = workersOf(keeper)[0]
  check('while a clip is at work the keeper has exactly one process that holds the model', atWork && worker !== undefined, j(workersOf(keeper)))
  from = performance.now()
  glass.say({ kind: 'cancel', op: running })
  const stopped = await receiptOf(glass, running)
  const stopMs = Math.round(performance.now() - from)
  const goneAfterCancel = await untilAsync(() => worker !== undefined && !alive(worker) && workersOf(keeper).length === 0, GONE_WITHIN_MS, 5)
  check(
    `a clip the phone cancels is answered as cancelled ${stopMs} ms after the cancel, and its process is gone ${Math.round(performance.now() - from)} ms after it, within ${GONE_WITHIN_MS}`,
    stopped?.to === 'not_transcribed' && stopped.why === 'cancelled' && goneAfterCancel,
    j({ stopped, workers: workersOf(keeper) }),
  )
  let next: Receipt | undefined
  await untilAsync(async () => (next = await receiptOf(glass, transcribe(glass, short)))?.to === 'transcribed', WAIT_MS, 50)
  check('the clip sent after a cancelled one is transcribed', next?.to === 'transcribed', j(next))

  const leaves = computer.phone('leaves')
  await untilAsync(() => leaves.frames.some(frame => frame.kind === 'welcome'), WAIT_MS, 10)
  transcribe(leaves, long)
  const atWorkAgain = await untilAsync(() => workersOf(keeper).length === 1, WAIT_MS, 5)
  const left = workersOf(keeper)[0]
  from = performance.now()
  leaves.hangUp()
  const goneAfterHangUp = await untilAsync(() => left !== undefined && !alive(left) && workersOf(keeper).length === 0, GONE_WITHIN_MS, 5)
  check(`a phone that hangs up while its clip is at work: the process that held it is gone ${Math.round(performance.now() - from)} ms later, within ${GONE_WITHIN_MS}`, atWorkAgain && goneAfterHangUp, j(workersOf(keeper)))

  transcribe(glass, long)
  const atWorkLast = await untilAsync(() => workersOf(keeper).length === 1, WAIT_MS, 5)
  const orphan = workersOf(keeper)[0]
  from = performance.now()
  process.kill(keeper, 'SIGKILL')
  const orphanGone = await untilAsync(() => orphan !== undefined && !alive(orphan), GONE_WITHIN_MS, 5)
  check(
    `a keeper that is killed outright while a clip is at work leaves no process behind: the one that held the clip is gone ${Math.round(performance.now() - from)} ms after the kill, within ${GONE_WITHIN_MS}`,
    atWorkLast && orphanGone,
    j({ orphan: orphan ?? null, alive: orphan === undefined ? null : alive(orphan) }),
  )
} catch (error) {
  check('the proof ran to its end', false, error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error))
} finally {
  hangUpEveryPhone()
  await computer.close()
  removeScratch(scratch)
}

console.log(`\n${PROOF}: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
