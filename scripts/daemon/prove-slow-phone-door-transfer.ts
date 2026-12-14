#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { Chat } from '../../src/daemon/phone-door/wire/directory.ts'
import type { MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { alive, chatsOf, doorPhone, type DoorPhone, freePort, hangUpEveryPhone, listens, pairedCookie, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a picture from the phone is admitted by src/platform/images/phoneImages.ts, written once by the door into the image-cache of the chat’s profile and named to that profile’s daemon by its digest (src/platform/images/stagedImages.ts, src/daemon/phone-door/chat/acts.ts); what a phone asks of a chat takes its turn when it is heard, before its first wait, and a chat holds a bounded number of acts, a bounded weight of words and a bounded weight of pictures (src/daemon/phone-door/turns.ts, src/daemon/phone-door/chat/index.ts); that daemon reads the picture or refuses the line, and removes it after its last attempt unless a held start still names it (src/daemon/concourse-workers/concourseDispatch.ts); a waiting line is listed from its enqueue row and taken back with its words alone (src/engine/command-queue/commandQueue.ts, src/daemon/phone-door/chat/entries.ts, src/daemon/phone-door/chat/log.ts); a recording is transcribed by the door’s keeper, one at a time (src/daemon/phone-door/voice.ts)'
const PROOF = 'scripts/daemon/prove-slow-phone-door-transfer.ts'
const PROTO = 24
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const SAY_OK = 'Say ok.'
const HOLD = 'HOLD-THE-TURN-OPEN'
const DEVICE = 'proof-phone'
const OTHER_DEVICE = 'second-phone'
const OLD_REQUEST_CAP = 1 << 20
const STAGED = 'mercury-staged-image'
const SPEECH = join(import.meta.dir, '..', '..', 'native', 'whisper', 'tests', 'speech.wav')
const SPEECH_MODEL = join(import.meta.dir, '..', '..', 'vendor', 'whisper-models', 'ggml-tiny.en-q5_1.bin')

type Receipt = Extract<MachineFrame, { kind: 'receipt' }>['receipt']
type Welcome = Extract<MachineFrame, { kind: 'welcome' }>
type Reply = { ok?: boolean; code?: string; error?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }
type Block = { type: 'text'; text: string } | { type: 'image'; media_type: string; data: string }
type Clip = { media_type: string; data: string }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1800)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes: Buffer): number => {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, body: Buffer): Buffer => {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(named))
  return Buffer.concat([size, named, sum])
}
const png = (side: number): Buffer => {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = 1 + side * 3
  const rows = randomBytes(side * row)
  for (let at = 0; at < side; at++) rows[at * row] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))])
}
const pictureOf = (bytes: Buffer, type = 'image/png'): Block => ({ type: 'image', media_type: type, data: bytes.toString('base64') })
const promptOf = (content: string | Block[], id: string = randomUUID()) => ({ type: 'prompt', id, content, sent_at: new Date().toISOString() })

const wavOf = (pcm: Buffer): Buffer => {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVEfmt ', 8, 'latin1')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(16_000, 24)
  head.writeUInt32LE(32_000, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36, 'latin1')
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}
const pcmOf = (wav: Buffer): Buffer => {
  for (let at = 12; at + 8 <= wav.length; at += 8 + wav.readUInt32LE(at + 4)) {
    if (wav.toString('latin1', at, at + 4) === 'data') return wav.subarray(at + 8, at + 8 + wav.readUInt32LE(at + 4))
  }
  return Buffer.alloc(0)
}
const clipOf = (wav: Buffer, type = 'audio/wav'): Clip => ({ media_type: type, data: wav.toString('base64') })

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-transfer-')))
const first = join(scratch, 'm')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
const rootOf = (id: number): string => join(scratch, `root-${id}`)
const workOf = (id: number): string => join(rootOf(id), 'work')
const forked = join(rootOf(1), 'forked')
const app = join(scratch, 'app')
const tailscale = standInTailscale(scratch)
const daemons = new Map<number, GateDaemon>()
const fixtures = new Map<number, FixtureApi>()
const started = Date.now()
let port = 0
let cookie = ''
let lives = 0

const origin = (): string => `http://127.0.0.1:${port}`
const readOr = <T>(path: string, absent: T): T => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return absent
  }
}
const plane = (id: number): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
const verb = (id: number, frame: Record<string, unknown>, proto = PROTO): Promise<Reply> => ask(plane(id).controlSock, { proto, auth: daemons.get(id)!.key, ...frame }) as Promise<Reply>
const filesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : [])) : [])
const holds = (file: string, needle: string): boolean => {
  try {
    return readFileSync(file).includes(needle)
  } catch {
    return false
  }
}
const keptIn = (dirs: string[], needle: string): string[] => dirs.flatMap(filesUnder).filter(file => holds(file, needle))
const stagedFolder = (id: number, line: string): string => join(homeOf(id), 'image-cache', createHash('sha256').update(line).digest('hex'))
const stagedFor = (id: number, line: string): boolean => existsSync(stagedFolder(id, line))
const stagedAnywhere = (): string[] => [1, 2].flatMap(id => filesUnder(join(homeOf(id), 'image-cache')))
const sessionsOf = (id: number): number => Object.keys(readOr<{ workers?: Record<string, unknown> }>(join(homeOf(id), 'daemon', 'concourse-workers.json'), {}).workers ?? {}).length
const dispatchOf = (id: number, line: string): unknown => readOr<{ dispatches?: Record<string, unknown> }>(join(homeOf(id), 'daemon', 'concourse-dispatches.json'), {}).dispatches?.[line]

const picturesIn = (body: unknown): string[] =>
  ((body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []).flatMap(message =>
    (Array.isArray(message.content) ? (message.content as Array<{ type?: string; source?: { type?: string; data?: string } }>) : []).flatMap(block =>
      block.type === 'image' && block.source?.type === 'base64' && typeof block.source.data === 'string' ? [sha(Buffer.from(block.source.data, 'base64'))] : [],
    ),
  )
const requestsOf = (id: number): string[][] => fixtures.get(id)!.requests.filter(request => request.path.includes('/v1/messages')).map(request => picturesIn(request.body))
const askedWith = (id: number, digest: string): boolean => requestsOf(id).some(pictures => pictures.includes(digest))
const timesInOneRequest = (id: number, digest: string): number => Math.max(0, ...requestsOf(id).map(pictures => pictures.filter(held => held === digest).length))
const saidTo = (id: number, words: string): boolean => fixtures.get(id)!.requests.some(request => request.raw.includes(words))
const firstAskedWith = (id: number, words: string): string[] => picturesIn(fixtures.get(id)!.requests.find(request => request.raw.includes(words))?.body)

const receiptsOf = (glass: DoorPhone, op: string): Receipt[] => glass.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
const receiptAt = (glass: DoorPhone, op: string): number => glass.frames.findIndex(frame => frame.kind === 'receipt' && frame.op === op)
const accepted = (receipt: Receipt | undefined): boolean => receipt?.to === 'say' && receipt.result.accepted === true
const notDeliveredAgain = (receipt: Receipt | undefined): boolean => (receipt?.to === 'say' && receipt.result.accepted === false) || (receipt?.to === 'not_delivered' && receipt.words.includes('different content'))
const receiptOf = async (glass: DoorPhone, op: string, after = 0): Promise<Receipt | undefined> => {
  await untilAsync(() => receiptsOf(glass, op).length > after, WAIT_MS, 10)
  return receiptsOf(glass, op)[after]
}
const phone = async (device = DEVICE, held = cookie): Promise<{ glass: DoorPhone; welcome: Welcome | undefined }> => {
  const glass = doorPhone(origin(), held)
  glass.say({ kind: 'hello', wire: 1, device, life: `life-${++lives}` })
  const welcomed = (): Welcome | undefined => glass.frames.find((frame): frame is Welcome => frame.kind === 'welcome')
  await untilAsync(() => welcomed() !== undefined, WAIT_MS, 10)
  return { glass, welcome: welcomed() }
}
const folderOf = (glass: DoorPhone, chat: Chat | undefined): string | undefined =>
  glass.frames
    .flatMap(frame => (frame.kind === 'directory' ? frame.directory.profiles : []))
    .flatMap(profile => profile.folders)
    .findLast(folder => folder.chats.some(listed => listed.id === chat?.id))?.id
const chatOf = async (glass: DoorPhone, profile: number, session: string): Promise<Chat | undefined> => {
  const found = (): Chat | undefined => glass.frames.flatMap(frame => (frame.kind === 'directory' ? chatsOf(frame.directory) : [])).find(chat => chat.id === `${profile}.${session}`)
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const watch = async (glass: DoorPhone, chat: Chat | undefined): Promise<boolean> => {
  const before = glass.frames.filter(frame => frame.kind === 'watching').length
  if (chat !== undefined) glass.say({ kind: 'watch', chat: chat.id, after: 0 })
  return untilAsync(() => glass.frames.filter(frame => frame.kind === 'watching').length > before, WAIT_MS, 25)
}
const sayFrame = (chat: Chat | undefined, content: string | Block[], id: string = randomUUID()) => ({ kind: 'say', op: `say-${id}`, chat: chat?.id, prompt: promptOf(content, id) })
const said = async (glass: DoorPhone, frame: { op: string } & Record<string, unknown>): Promise<Receipt | undefined> => {
  const before = receiptsOf(glass, frame.op).length
  glass.say(frame)
  return receiptOf(glass, frame.op, before)
}
const transcribed = async (glass: DoorPhone, op: string, audio: Clip): Promise<Receipt | undefined> => {
  for (let tries = 0; tries < 400; tries++) {
    const answer = await said(glass, { kind: 'transcribe', op, audio })
    if (answer?.to !== 'not_transcribed' || answer.why !== 'busy') return answer
    await Bun.sleep(25)
  }
  return undefined
}

try {
  port = await freePort()
  writePhoneApp(app)
  let release = (): void => undefined
  const gate = new Promise<void>(done => {
    release = done
  })
  mkdirSync(forked, { recursive: true })
  for (const words of [['init', '-q'], ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) spawnSync('git', words, { cwd: forked })
  const speech = existsSync(SPEECH) ? pcmOf(readFileSync(SPEECH)) : Buffer.alloc(0)
  const modelThere = existsSync(SPEECH_MODEL) && speech.length > 0
  const voiced: Record<string, string> = modelThere ? { MERCURY_WHISPER_MODEL: SPEECH_MODEL } : {}
  for (const id of [1, 2]) {
    mkdirSync(workOf(id), { recursive: true })
    seedFirstRun(homeOf(id), id === 1 ? [workOf(id), forked] : [workOf(id)])
    writeFileSync(join(homeOf(id), 'settings.json'), j({ phone: { port, app } }))
    fixtures.set(
      id,
      await startFixtureApi(
        [{ kind: 'text', text: 'ok', whenSaid: SAY_OK }, { kind: 'paced', deltas: ['held'], gapMs: 10, gate, whenSaid: HOLD }, ...Array.from({ length: 200 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' }))],
        { jsonForNonStream: true },
      ),
    )
  }
  writeFileSync(join(first, 'profiles.json'), j({ profiles: [{ id: 2 }] }))
  const start = async (id: number, extra: Record<string, string> = {}): Promise<void> =>
    void daemons.set(
      id,
      await startGateDaemon(rootOf(id), { ...tailscale.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixtures.get(id)!.url, HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', MERCURY_BOOT_PREFLIGHT: '0', ...extra }, homeOf(id)),
    )
  const line = (id: number, extra: Record<string, unknown>, proto = PROTO): Promise<Reply> => verb(id, { op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: workOf(id), by: 'operator', ...extra }, proto)

  console.log('§1 two profiles of one computer, the door kept by the first, a phone paired with it')
  await start(1)
  await start(2, voiced)
  const sessionOne = (await line(1, { prompt: SAY_OK })).sessionId ?? ''
  const sessionTwo = (await line(2, { prompt: SAY_OK })).sessionId ?? ''
  const opened = await verb(1, { op: 'phone-door', do: 'open', agreed: true })
  cookie = await pairedCookie(origin(), opened.door?.setUp ?? '', DEVICE)
  const { glass, welcome } = await phone()
  const own = await chatOf(glass, 1, sessionOne)
  const sibling = await chatOf(glass, 2, sessionTwo)
  const bounds = welcome?.features?.images
  check(
    'the welcome names the pictures this computer takes (count, bytes of one, side, types) and, with no speech model in the keeper’s home, offers no voice',
    sessionOne !== '' && sessionTwo !== '' && opened.door?.state === 'open' && own !== undefined && sibling !== undefined && bounds !== undefined && bounds.count >= 1 && bounds.bytes >= 1 && bounds.side >= 1 && bounds.types.includes('image/png') && welcome?.features?.voice === undefined,
    j({ sessionOne, sessionTwo, opened, own: own?.id, sibling: sibling?.id, features: welcome?.features }),
  )
  if (bounds === undefined || own === undefined || sibling === undefined) throw new Error('the door offers no pictures or lists no chat: nothing further can be driven')
  const watchingOwn = await watch(glass, own)
  const side = Math.floor(Math.sqrt((bounds.bytes * 0.855) / 3))
  const large = (): Buffer => png(side)
  const medium = (): Buffer => png(180)

  console.log('§2 a picture larger than one daemon request could carry, said into the keeper’s own profile')
  const ownPicture = large()
  const ownFrame = sayFrame(own, [pictureOf(ownPicture), { type: 'text', text: 'What is in this picture?' }])
  const ownLine = ownFrame.prompt.id
  const ownReceipt = await said(glass, ownFrame)
  const stagedAtReceipt = stagedAnywhere().length > 0
  const ownAsked = await untilAsync(() => askedWith(1, sha(ownPicture)), WAIT_MS, 25)
  const ownEcho = await glass.sent(frame => frame.entry.is === 'prompt' && frame.entry.prompt.id === ownLine)
  const echoed = ownEcho?.entry.is === 'prompt' && Array.isArray(ownEcho.entry.prompt.content) ? ownEcho.entry.prompt.content : []
  const base64Head = pictureOf(ownPicture).type === 'image' ? ownPicture.toString('base64').slice(0, 96) : ''
  const leftOnDisk = keptIn([join(first, 'phone-door'), join(first, 'daemon')], base64Head)
  console.log(`  bytes: picture ${ownPicture.length}, its base64 ${Math.ceil(ownPicture.length / 3) * 4} (one daemon request held ${OLD_REQUEST_CAP}), frame ${j(ownFrame).length}, dispatch record ${j(dispatchOf(1, ownLine) ?? null).length}, echo frame ${j(ownEcho ?? null).length}`)
  check(
    'the line is accepted and the model is asked with the phone’s exact bytes as an image block, though their base64 alone is over what one daemon request carries',
    Math.ceil(ownPicture.length / 3) * 4 > OLD_REQUEST_CAP && ownPicture.length <= bounds.bytes && ownReceipt?.to === 'say' && ownReceipt.result.accepted === true && ownAsked && timesInOneRequest(1, sha(ownPicture)) === 1,
    j({ bytes: ownPicture.length, ownReceipt, ownAsked, times: timesInOneRequest(1, sha(ownPicture)) }),
  )
  check(
    'when the receipt arrives the picture’s folder in the image-cache is gone, the dispatch record names one picture and holds no base64, and nothing under the door’s folder or the daemon’s holds it',
    !stagedAtReceipt && stagedAnywhere().length === 0 && (dispatchOf(1, ownLine) as { contentImageBlocks?: number } | undefined)?.contentImageBlocks === 1 && j(dispatchOf(1, ownLine)).length < 2000 && leftOnDisk.length === 0,
    j({ stagedAtReceipt, staged: stagedAnywhere(), record: dispatchOf(1, ownLine), leftOnDisk }),
  )
  check(
    'the log gives the line back once with the words and an image slot that carries no bytes',
    watchingOwn && echoed.length === 2 && echoed.some(block => block.type === 'image' && block.media_type === 'image/png' && block.data === '') && echoed.some(block => block.type === 'text' && block.text.includes('What is in this picture?')) && j(ownEcho).length < 2000 && glass.entries().filter(frame => frame.entry.is === 'prompt' && frame.entry.prompt.id === ownLine).length === 1,
    j({ watchingOwn, echoed, echoBytes: j(ownEcho ?? null).length }),
  )

  console.log('§3 the same, into a chat of the other profile, whose daemon is not the keeper')
  const siblingPicture = large()
  const siblingFrame = sayFrame(sibling, [pictureOf(siblingPicture), { type: 'text', text: 'And in this one?' }])
  const siblingReceipt = await said(glass, siblingFrame)
  const siblingAsked = await untilAsync(() => askedWith(2, sha(siblingPicture)), WAIT_MS, 25)
  check(
    'the other profile’s model is asked with the exact bytes, the keeper’s model with none of them, and neither home keeps the staged file',
    siblingReceipt?.to === 'say' && siblingReceipt.result.accepted === true && siblingAsked && !askedWith(1, sha(siblingPicture)) && !askedWith(2, sha(ownPicture)) && stagedAnywhere().length === 0 && (dispatchOf(2, siblingFrame.prompt.id) as { contentImageBlocks?: number } | undefined)?.contentImageBlocks === 1,
    j({ siblingReceipt, siblingAsked, inKeeper: askedWith(1, sha(siblingPicture)), record: dispatchOf(2, siblingFrame.prompt.id) }),
  )

  console.log('§4 what the computer does not take is refused with a reason before anything is kept')
  const small = (): Buffer => png(8)
  const refusals: Array<{ name: string; why: string; blocks: Block[] }> = [
    { name: 'one picture more than the welcome’s count', why: 'too_many', blocks: Array.from({ length: bounds.count + 1 }, () => pictureOf(small())) },
    { name: 'a picture of more bytes than the welcome’s bytes', why: 'too_large', blocks: [pictureOf(small()), pictureOf(png(Math.ceil(Math.sqrt((bounds.bytes * 1.05) / 3))))] },
    { name: 'a picture that is neither a JPEG nor a PNG', why: 'unsupported', blocks: [pictureOf(Buffer.concat([Buffer.from('GIF89a', 'latin1'), randomBytes(64)]), 'image/gif')] },
    { name: 'a picture whose base64 is not whole', why: 'unreadable', blocks: [{ type: 'image', media_type: 'image/png', data: `${small().toString('base64').slice(0, -3)}!` }] },
  ]
  const requestsBefore = requestsOf(1).length
  for (const refusal of refusals) {
    const frame = sayFrame(own, [...refusal.blocks, { type: 'text', text: 'A line that is refused.' }])
    const answer = await said(glass, frame)
    check(
      `${refusal.name} is answered not_delivered with why ${refusal.why}, the picture’s place and words, and no file is written`,
      answer?.to === 'not_delivered' && answer.why === refusal.why && typeof answer.image === 'number' && answer.words !== '' && stagedAnywhere().length === 0 && dispatchOf(1, frame.prompt.id) === undefined,
      j({ answer, staged: stagedAnywhere() }),
    )
  }
  const afterRefusals = await said(glass, sayFrame(own, 'A plain line after the refusals.'))
  check('the model was asked nothing for the refused lines and the chat still takes a line', requestsOf(1).length >= requestsBefore && !saidTo(1, 'A line that is refused.') && afterRefusals?.to === 'say' && afterRefusals.result.accepted === true, j({ afterRefusals }))

  console.log('§5 one line sent more than once: again, overlapping, and with other bytes')
  const again = await phone()
  const againChat = await chatOf(again.glass, 1, sessionOne)
  const resent = await said(again.glass, { ...ownFrame, chat: againChat?.id })
  check('the identical frame on a new connection is answered duplicate, the model holds the picture once, and nothing is kept', resent?.to === 'say' && resent.result.accepted === false && timesInOneRequest(1, sha(ownPicture)) === 1 && stagedAnywhere().length === 0, j({ resent, times: timesInOneRequest(1, sha(ownPicture)), staged: stagedAnywhere() }))
  const overlapPicture = large()
  const overlap = sayFrame(own, [pictureOf(overlapPicture), { type: 'text', text: 'Three sendings of one line.' }])
  glass.say(overlap)
  glass.say(overlap)
  again.glass.say({ ...overlap, chat: againChat?.id })
  await untilAsync(() => receiptsOf(glass, overlap.op).length === 2 && receiptsOf(again.glass, overlap.op).length === 1, WAIT_MS, 10)
  const overlapReceipts = [...receiptsOf(glass, overlap.op), ...receiptsOf(again.glass, overlap.op)]
  const overlapAsked = await untilAsync(() => askedWith(1, sha(overlapPicture)), WAIT_MS, 25)
  check(
    'three overlapping sendings of one line on two connections are one accepted line and two duplicates, one picture in the model’s request, and nothing kept',
    overlapReceipts.length === 3 && overlapReceipts.filter(accepted).length === 1 && overlapReceipts.filter(receipt => receipt.to === 'say' && !receipt.result.accepted).length === 2 && overlapAsked && timesInOneRequest(1, sha(overlapPicture)) === 1 && stagedAnywhere().length === 0,
    j({ overlapReceipts, overlapAsked, times: timesInOneRequest(1, sha(overlapPicture)), staged: stagedAnywhere() }),
  )
  const otherBytes = large()
  const changed = await said(glass, { ...ownFrame, op: `changed-${ownLine}`, prompt: { ...ownFrame.prompt, content: [pictureOf(otherBytes), { type: 'text', text: 'What is in this picture?' }] } })
  check(
    'other bytes under an id already delivered are not delivered: the answer is duplicate or a refusal as a changed message, the model is never asked with them, and no file is left',
    notDeliveredAgain(changed) && !askedWith(1, sha(otherBytes)) && stagedAnywhere().length === 0,
    j({ changed, asked: askedWith(1, sha(otherBytes)), staged: stagedAnywhere() }),
  )
  const racedFirst = [medium(), medium()]
  const racedSecond = small()
  const raced = sayFrame(own, [...racedFirst.map(picture => pictureOf(picture)), { type: 'text', text: 'The first sending under a raced id.' }])
  const racedOther = { ...raced, op: `other-${raced.prompt.id}`, prompt: { ...raced.prompt, content: [pictureOf(racedSecond), { type: 'text', text: 'The second sending under a raced id.' }] } }
  glass.say(raced)
  glass.say(racedOther)
  const racedReceipts = [await receiptOf(glass, raced.op), await receiptOf(glass, racedOther.op)]
  const racedAsked = await untilAsync(() => racedFirst.every(picture => askedWith(1, sha(picture))), WAIT_MS, 25)
  await Bun.sleep(300)
  check(
    'one id sent twice back to back with different pictures, the heavier first: the first is accepted and reaches the model whole, the second is not delivered and never reaches it, and nothing is kept',
    accepted(racedReceipts[0]) && notDeliveredAgain(racedReceipts[1]) && racedAsked && !askedWith(1, sha(racedSecond)) && !saidTo(1, 'The second sending under a raced id.') && stagedAnywhere().length === 0,
    j({ racedReceipts, racedAsked, second: askedWith(1, sha(racedSecond)), staged: stagedAnywhere() }),
  )

  console.log('§6 the lines of a chat are delivered in the order sent, and a refused line gives its turn to the next')
  const beside = await phone()
  const watchingSibling = await watch(beside.glass, await chatOf(beside.glass, 2, sessionTwo))
  for (const [id, chat, via] of [
    [1, own, glass],
    [2, sibling, beside.glass],
  ] as const) {
    const out: string[] = []
    for (let round = 1; round <= 3; round++) {
      const pictures = [medium(), medium()]
      const words = `This one: round ${round}, profile ${id}.`
      const shown = sayFrame(chat, [...pictures.map(picture => pictureOf(picture)), { type: 'text', text: `Two pictures: round ${round}, profile ${id}.` }])
      const pointed = sayFrame(chat, words)
      via.say(shown)
      via.say(pointed)
      const receipts = [await receiptOf(via, shown.op), await receiptOf(via, pointed.op)]
      const asked = await untilAsync(() => saidTo(id, words), WAIT_MS, 25)
      const held = firstAskedWith(id, words)
      const placeOf = (line: string): number => via.entries().findIndex(sent => (sent.entry.is === 'prompt' || sent.entry.is === 'queued') && sent.entry.prompt.id === line)
      await untilAsync(() => placeOf(shown.prompt.id) >= 0 && placeOf(pointed.prompt.id) >= 0, WAIT_MS, 25)
      const listed = [placeOf(shown.prompt.id), placeOf(pointed.prompt.id)]
      if (!(receipts.every(accepted) && receiptAt(via, shown.op) < receiptAt(via, pointed.op) && asked && pictures.every(picture => held.includes(sha(picture))) && listed[0]! >= 0 && listed[0]! < listed[1]!)) {
        out.push(j({ round, receipts, at: [receiptAt(via, shown.op), receiptAt(via, pointed.op)], asked, held: pictures.map(picture => held.includes(sha(picture))), listed }))
      }
    }
    check(
      `in a chat of profile ${id}, three times: two pictures and, right behind them on the same connection, a line of words; both are accepted, the pictures are answered and listed first, and the first request that holds the words holds both pictures`,
      watchingSibling && out.length === 0,
      out.join(' | '),
    )
  }
  const refusedAhead = sayFrame(own, [...Array.from({ length: bounds.count + 1 }, () => pictureOf(small())), { type: 'text', text: 'A refused line ahead of another.' }])
  const behindRefused = sayFrame(own, 'A line behind a refused one.')
  glass.say(refusedAhead)
  glass.say(behindRefused)
  const refusedAheadReceipt = await receiptOf(glass, refusedAhead.op)
  const behindRefusedReceipt = await receiptOf(glass, behindRefused.op)
  const behindRefusedAsked = await untilAsync(() => saidTo(1, 'A line behind a refused one.'), WAIT_MS, 25)
  check(
    'a line that is refused gives the chat’s turn to the line right behind it, which is delivered',
    refusedAheadReceipt?.to === 'not_delivered' && refusedAheadReceipt.why === 'too_many' && accepted(behindRefusedReceipt) && behindRefusedAsked && !saidTo(1, 'A refused line ahead of another.'),
    j({ refusedAheadReceipt, behindRefusedReceipt, behindRefusedAsked }),
  )

  console.log('§7 a chat whose daemon does not answer: its lines wait in order, its pictures up to a bound, and nothing else waits for it')
  if (process.platform === 'win32') {
    noteProofSkip(PROOF, 'the rows of a chat whose daemon does not answer hold that daemon still with SIGSTOP and let it go on with SIGCONT, which Windows has not: they did not run')
  } else {
    const stalledPicture = medium()
    const stalledFirst = sayFrame(sibling, [pictureOf(stalledPicture), { type: 'text', text: 'Sent while this profile’s daemon does not answer.' }])
    const stalledNext = sayFrame(sibling, 'The line behind the stalled one.')
    const flood = Array.from({ length: 24 }, (_, n) => sayFrame(sibling, `Flood line ${n + 1} of 24.`))
    const heavies: Array<ReturnType<typeof sayFrame>> = []
    const takeBack = { kind: 'withdraw', op: `back-${randomUUID()}`, chat: sibling.id, id: flood.at(-1)!.prompt.id }
    const stop = { kind: 'interrupt', op: `stop-${randomUUID()}`, chat: sibling.id, turn: randomUUID() }
    const wordsBehind = sayFrame(sibling, 'A line of words behind the pictures.')
    const pictureChars = (frame: ReturnType<typeof sayFrame>): number => (typeof frame.prompt.content === 'string' ? 0 : frame.prompt.content.reduce((chars, block) => chars + (block.type === 'image' ? block.data.length : 0), 0))
    const pinged = async (n: number): Promise<boolean> => {
      glass.say({ kind: 'ping', n })
      return untilAsync(() => glass.frames.some(frame => frame.kind === 'pong' && frame.n === n), WAIT_MS, 10)
    }
    const heldAtMost = 2 * bounds.count * Math.ceil(bounds.bytes / 3) * 4
    const stalledDaemon = plane(2).pid
    const stalledAt = Date.now()
    let refusedAtOnce: typeof heavies = []
    let meanwhile: { elsewhere: Receipt | undefined; pong: boolean; cancel: Receipt | undefined; answered: number; withinMs: number } | undefined
    process.kill(stalledDaemon, 'SIGSTOP')
    try {
      glass.say(stalledFirst)
      glass.say(stalledNext)
      for (const frame of flood) glass.say(frame)
      while (heavies.length < 6 && !heavies.some(frame => receiptsOf(glass, frame.op).length > 0)) {
        const frame = sayFrame(sibling, [...Array.from({ length: bounds.count + 1 }, () => pictureOf(large())), { type: 'text', text: 'More pictures than a message takes.' }])
        heavies.push(frame)
        glass.say(frame)
        await pinged(7000 + heavies.length)
      }
      refusedAtOnce = heavies.filter(frame => receiptsOf(glass, frame.op).length > 0)
      glass.say(takeBack)
      glass.say(stop)
      glass.say(wordsBehind)
      const elsewhere = await said(glass, sayFrame(own, 'A line for another chat meanwhile.'))
      const pong = await pinged(4147)
      const cancel = await said(glass, { kind: 'cancel', op: `clip-${randomUUID()}` })
      await Bun.sleep(200)
      meanwhile = { elsewhere, pong, cancel, answered: [stalledFirst, stalledNext, ...flood, takeBack, stop, wordsBehind].filter(frame => receiptsOf(glass, frame.op).length > 0).length, withinMs: Date.now() - stalledAt }
    } finally {
      process.kill(stalledDaemon, 'SIGCONT')
    }
    const waitingHeavies = heavies.filter(frame => !refusedAtOnce.includes(frame))
    const fitting = heavies[0] === undefined ? -1 : Math.floor((heldAtMost - pictureChars(stalledFirst)) / pictureChars(heavies[0]))
    const lines = [stalledFirst, stalledNext, ...flood, wordsBehind]
    const waited = [stalledFirst, stalledNext, ...flood, ...waitingHeavies, takeBack, stop, wordsBehind]
    await untilAsync(() => waited.every(frame => receiptsOf(glass, frame.op).length === 1), WAIT_MS, 25)
    await untilAsync(() => saidTo(2, 'A line of words behind the pictures.'), WAIT_MS, 25)
    const answeredAt = waited.map(frame => receiptAt(glass, frame.op))
    const againAfter = refusedAtOnce[0] === undefined ? undefined : await said(glass, refusedAtOnce[0])
    console.log(`  the stall: ${meanwhile?.withinMs ?? -1} ms; the chat holds ${heldAtMost} characters of pictures at most; behind a line with a picture of ${pictureChars(stalledFirst)} and 25 lines of words, ${waitingHeavies.length} lines of ${bounds.count + 1} pictures (${heavies[0] === undefined ? -1 : pictureChars(heavies[0])} characters each line) waited and ${refusedAtOnce.length} was refused at once`)
    check(
      'while that daemon does not answer, a line for a chat of another profile is accepted, a ping is answered and a cancel is answered; of the stalled chat’s own 27 lines, its take-back and its stop, none is answered and none is refused',
      accepted(meanwhile?.elsewhere) && meanwhile?.pong === true && meanwhile.cancel?.to === 'not_transcribed' && meanwhile.cancel.why === 'cancelled' && meanwhile.answered === 0,
      j(meanwhile ?? null),
    )
    check(
      'the stalled chat holds pictures up to a bound of their own, those of two of the largest messages: a line of more pictures than a message takes waits while its pictures fit under that, and the first that would pass it is refused before the next thing the phone says is answered, as not delivered, in a few words with no reason of its own and no picture in them',
      fitting >= 1 &&
        waitingHeavies.length === fitting &&
        refusedAtOnce.length === 1 &&
        refusedAtOnce.every(frame => {
          const told = receiptsOf(glass, frame.op)[0]
          return told?.to === 'not_delivered' && told.why === undefined && told.image === undefined && told.words !== '' && told.words.length < 400
        }),
      j({ heldAtMost, fitting, waiting: waitingHeavies.length, refusedAtOnce: refusedAtOnce.map(frame => receiptsOf(glass, frame.op)) }),
    )
    check(
      'when the daemon answers again everything that waited is answered once and in the order sent: the line with a picture and the 26 lines of words accepted, each line of too many pictures that waited refused then for that reason, the take-back and the stop answered as what they are; the line refused at once, sent again, is taken now and refused for its own reason; the model was asked with the one picture and with none of the others, and nothing is kept',
      waited.every(frame => receiptsOf(glass, frame.op).length === 1) &&
        answeredAt.every((at, n) => at >= 0 && (n === 0 || answeredAt[n - 1]! < at)) &&
        lines.every(frame => accepted(receiptsOf(glass, frame.op)[0])) &&
        waitingHeavies.every(frame => receiptsOf(glass, frame.op).every(told => told.to === 'not_delivered' && told.why === 'too_many')) &&
        receiptsOf(glass, takeBack.op)[0]?.to === 'withdraw' &&
        receiptsOf(glass, stop.op)[0]?.to === 'interrupt' &&
        againAfter?.to === 'not_delivered' &&
        againAfter.why === 'too_many' &&
        askedWith(2, sha(stalledPicture)) &&
        firstAskedWith(2, 'The line behind the stalled one.').includes(sha(stalledPicture)) &&
        !saidTo(2, 'More pictures than a message takes.') &&
        stagedAnywhere().length === 0,
      j({ answers: waited.map(frame => receiptsOf(glass, frame.op).map(told => (told.to === 'say' ? told.result.accepted : told.to === 'not_delivered' ? (told.why ?? told.words) : told.to))), answeredAt, againAfter, staged: stagedAnywhere() }),
    )
  }

  console.log('§8 a chat begun with a picture, its start sent more than once; and a picture the computer cannot keep')
  const there = await line(1, { prompt: SAY_OK, workspaceDir: forked })
  const chatThere = await chatOf(glass, 1, there.sessionId ?? '')
  const folder = folderOf(glass, chatThere)
  const begunPicture = large()
  const begin = { kind: 'start', op: `start-${randomUUID()}`, profile: '1', folder, prompt: promptOf([pictureOf(begunPicture), { type: 'text', text: 'A chat begun with a picture.' }]) }
  const sessionsBefore = sessionsOf(1)
  glass.say(begin)
  glass.say(begin)
  await untilAsync(() => receiptsOf(glass, begin.op).length === 2, WAIT_MS, 25)
  const begunTwice = receiptsOf(glass, begin.op)
  const begunAsked = await untilAsync(() => askedWith(1, sha(begunPicture)), WAIT_MS, 25)
  again.glass.hangUp()
  const returned = await phone()
  const begunAgain = await said(returned.glass, begin)
  const begunChats = [...begunTwice, begunAgain].map(receipt => (receipt?.to === 'start' ? receipt.chat : undefined))
  check(
    'in a folder that holds a chat already, a start with a picture sent twice at once and once more after the phone reconnects is one chat: every answer names it, its model is asked once with the exact bytes, one session is added and nothing is kept',
    there.ok === true && folder !== undefined && begunChats.length === 3 && begunChats[0] !== undefined && begunChats[0] !== chatThere?.id && begunChats.every(chat => chat === begunChats[0]) && begunAsked && timesInOneRequest(1, sha(begunPicture)) === 1 && sessionsOf(1) === sessionsBefore + 1 && stagedAnywhere().length === 0,
    j({ there: there.ok, folder: folder ?? null, begunTwice, begunAgain, begunAsked, sessions: [sessionsBefore, sessionsOf(1)], staged: stagedAnywhere() }),
  )
  const cache = join(homeOf(2), 'image-cache')
  rmSync(cache, { recursive: true, force: true })
  writeFileSync(cache, 'not a folder')
  const unkeptPicture = medium()
  const unkept = sayFrame(sibling, [pictureOf(unkeptPicture), { type: 'text', text: 'A picture the computer cannot keep at first.' }])
  const unkeptAnswer = await said(glass, unkept)
  const afterUnkept = await said(glass, sayFrame(sibling, 'A line after the picture that was not kept.'))
  rmSync(cache, { force: true })
  const keptAnswer = await said(glass, unkept)
  const keptAsked = await untilAsync(() => askedWith(2, sha(unkeptPicture)), WAIT_MS, 25)
  check(
    'where the profile’s image-cache cannot be written, a line with a picture is answered not delivered with words and the chat takes the next line; the same line sent again once it can be written is delivered whole, and nothing is kept',
    unkeptAnswer?.to === 'not_delivered' && unkeptAnswer.words !== '' && unkeptAnswer.why === undefined && accepted(afterUnkept) && accepted(keptAnswer) && keptAsked && timesInOneRequest(2, sha(unkeptPicture)) === 1 && stagedAnywhere().length === 0,
    j({ unkeptAnswer, afterUnkept, keptAnswer, keptAsked, staged: stagedAnywhere() }),
  )

  console.log('§9 a picture line that waits behind a turn is listed as waiting and can be taken back')
  const holding = await said(glass, sayFrame(own, HOLD))
  const turnOpen = await untilAsync(() => saidTo(1, HOLD), WAIT_MS, 25)
  const waitingPicture = small()
  const waiting = sayFrame(own, [pictureOf(waitingPicture), { type: 'text', text: 'A picture that waits.' }])
  const waitingReceipt = await said(glass, waiting)
  const listed = await glass.sent(frame => frame.entry.is === 'queued' && frame.entry.prompt.id === waiting.prompt.id)
  const listedBlocks = listed?.entry.is === 'queued' && Array.isArray(listed.entry.prompt.content) ? listed.entry.prompt.content : []
  const takenBack = await said(glass, { kind: 'withdraw', op: `withdraw-${waiting.prompt.id}`, chat: own.id, id: waiting.prompt.id })
  const withdrawn = await glass.sent(frame => frame.entry.is === 'withdrawn' && frame.entry.id === waiting.prompt.id)
  const takenBackAgain = await said(glass, { kind: 'withdraw', op: `withdraw-${waiting.prompt.id}`, chat: own.id, id: waiting.prompt.id })
  const sentAgain = await said(glass, waiting)
  release()
  const heldTurnEnded = await glass.sent(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes('held'))
  check(
    'the waiting line is accepted and listed as queued with its words and an image slot without bytes',
    holding?.to === 'say' && turnOpen && waitingReceipt?.to === 'say' && waitingReceipt.result.accepted === true && listedBlocks.some(block => block.type === 'image' && block.media_type === 'image/png' && block.data === '') && listedBlocks.some(block => block.type === 'text' && block.text === 'A picture that waits.'),
    j({ holding, turnOpen, waitingReceipt, listed: listed?.entry }),
  )
  check(
    'taking it back is answered withdrawn and logged, the same line sent again is refused as said before, and the model is never asked with that picture',
    takenBack?.to === 'withdraw' && takenBack.result.withdrawn === true && withdrawn !== undefined && sentAgain?.to === 'say' && sentAgain.result.accepted === false && heldTurnEnded !== undefined && !askedWith(1, sha(waitingPicture)) && stagedAnywhere().length === 0,
    j({ takenBack, withdrawn: withdrawn?.entry, sentAgain, asked: askedWith(1, sha(waitingPicture)) }),
  )
  const takeBacksLogged = glass.entries().filter(frame => frame.entry.is === 'withdrawn' && frame.entry.id === waiting.prompt.id).length
  check(
    'taking it back a second time, as a phone does whose receipt was lost, is answered withdrawn with the words of the first answer, the words alone with no mark of the picture, and the log holds the take-back once',
    takenBack?.to === 'withdraw' && takenBack.result.withdrawn === true && takenBackAgain?.to === 'withdraw' && takenBackAgain.result.withdrawn === true && takenBackAgain.result.text === takenBack.result.text && takenBackAgain.result.text === 'A picture that waits.' && takeBacksLogged === 1,
    j({ takenBack, takenBackAgain, takeBacksLogged }),
  )

  console.log('§10 the daemon’s side alone: a staged picture is read from its own home or the line is refused')
  const stage = (line: string, named: Buffer, bytes: Buffer): void => {
    mkdirSync(stagedFolder(1, line), { recursive: true })
    writeFileSync(join(stagedFolder(1, line), sha(named)), bytes)
  }
  const stagedBlock = (bytes: Buffer) => ({ type: 'image', source: { type: STAGED, media_type: 'image/png', sha256: sha(bytes) } })
  const absent = small()
  const missing = await line(1, { workspaceDir: '', targetSessionId: sessionOne, prompt: 'A picture that is not kept.', content: [{ type: 'text', text: 'A picture that is not kept.' }, stagedBlock(absent)] })
  const altered = small()
  const alteredLine = randomUUID()
  stage(alteredLine, altered, small())
  const changedOnDisk = await line(1, { clientMessageId: alteredLine, workspaceDir: '', targetSessionId: sessionOne, prompt: 'A picture that was altered.', content: [{ type: 'text', text: 'A picture that was altered.' }, stagedBlock(altered)] })
  const beforeNewChat = sessionsOf(1)
  const newChat = await line(1, { prompt: 'A new chat with a picture that is not kept.', content: [{ type: 'text', text: 'A new chat with a picture that is not kept.' }, stagedBlock(absent)] })
  await Bun.sleep(500)
  check(
    'a staged picture that is absent or altered refuses the line with a reason, into a chat and for a new chat alike: the model is asked nothing and no chat is begun',
    [missing, changedOnDisk, newChat].every(reply => reply.ok === false && reply.code === 'EREFUSED' && reply.error?.includes('no longer kept') === true) && !saidTo(1, 'A picture that is not kept.') && !saidTo(1, 'A picture that was altered.') && !saidTo(1, 'A new chat with a picture') && sessionsOf(1) === beforeNewChat,
    j({ missing, changedOnDisk, newChat, sessions: [beforeNewChat, sessionsOf(1)] }),
  )
  const keptPicture = small()
  const keptLine = randomUUID()
  stage(keptLine, keptPicture, keptPicture)
  const taken = await line(1, { clientMessageId: keptLine, workspaceDir: '', targetSessionId: sessionOne, prompt: 'A picture that is kept.', content: [stagedBlock(keptPicture), { type: 'text', text: 'A picture that is kept.' }] })
  const takenAsked = await untilAsync(() => askedWith(1, sha(keptPicture)), WAIT_MS, 25)
  const inlinePicture = small()
  const inline = await line(1, { workspaceDir: '', targetSessionId: sessionOne, prompt: 'A picture sent inline.', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: inlinePicture.toString('base64') } }, { type: 'text', text: 'A picture sent inline.' }] }, PROTO - 1)
  const inlineAsked = await untilAsync(() => askedWith(1, sha(inlinePicture)), WAIT_MS, 25)
  check(
    'a staged picture that is there is read, reaches the model whole and is removed; a picture sent inline in the earlier dialect, as an earlier keeper sends it, is still taken',
    taken.ok === true && takenAsked && !stagedFor(1, keptLine) && inline.ok === true && inlineAsked,
    j({ taken, takenAsked, staged: stagedFor(1, keptLine), inline, inlineAsked }),
  )

  console.log('§11 a recording on a computer with no speech model')
  const short = clipOf(wavOf(speech.length > 0 ? speech : Buffer.alloc(32_000)))
  const noVoice = await said(glass, { kind: 'transcribe', op: `clip-${randomUUID()}`, audio: short })
  check('with no speech model in the keeper’s home a recording is refused no_voice with words', noVoice?.to === 'not_transcribed' && noVoice.why === 'no_voice' && noVoice.words !== '', j({ noVoice }))

  console.log('§12 the keeper’s daemon ends and starts again: what was sent before is known, and a new picture goes through')
  const earlier = plane(1).pid
  hangUpEveryPhone()
  await verb(1, { op: 'shutdown' })
  const gone = await untilAsync(() => !alive(earlier), WAIT_MS, 50)
  await Bun.sleep(1500)
  const keptOn = await listens(port)
  await start(1, voiced)
  const back = await untilAsync(() => listens(port), WAIT_MS, 50)
  const next = await phone()
  const nextChat = await chatOf(next.glass, 1, sessionOne)
  const known = await said(next.glass, { ...ownFrame, chat: nextChat?.id })
  const freshPicture = large()
  const fresh = sayFrame(nextChat, [pictureOf(freshPicture), { type: 'text', text: 'A picture after the keeper started again.' }])
  const freshReceipt = await said(next.glass, fresh)
  const freshAsked = await untilAsync(() => askedWith(1, sha(freshPicture)), WAIT_MS, 25)
  console.log(`  the door while the first keeper was away: ${keptOn ? 'kept on by the other profile’s daemon' : 'closed until the keeper came back'}`)
  check(
    'the line sent through the earlier keeper is answered duplicate through the door as it stands now and stays one picture in the model’s request; a new picture is delivered whole and nothing is kept',
    gone && back && plane(1).pid !== earlier && known?.to === 'say' && known.result.accepted === false && timesInOneRequest(1, sha(ownPicture)) === 1 && accepted(freshReceipt) && freshAsked && stagedAnywhere().length === 0,
    j({ gone, keptOn, back, known, freshReceipt, freshAsked, staged: stagedAnywhere() }),
  )

  console.log('§13 a recording on a computer that has a speech model')
  if (!modelThere || next.welcome?.features?.voice === undefined) {
    noteProofSkip(PROOF, `no speech model to transcribe with here (${modelThere ? 'the built host offers no voice with the vendored model' : `${SPEECH_MODEL} or ${SPEECH} is absent`}): the rows of a real transcription did not run`)
  } else {
    const cap = next.welcome.features.voice
    const long = (): Clip => clipOf(wavOf(Buffer.concat([randomBytes(2).fill(0), ...Array.from({ length: Math.floor((cap.bytes * 0.75) / speech.length) }, () => speech)])))
    const requestsBeforeVoice = [requestsOf(1).length, requestsOf(2).length]
    const heard = await transcribed(next.glass, `clip-${randomUUID()}`, short)
    check(
      'the welcome offers voice with its byte cap and type, and the public fixture comes back as its words',
      cap.bytes >= 1 && cap.types.includes('audio/wav') && heard?.to === 'transcribed' && /seven ships/i.test(heard.text),
      j({ cap, heard }),
    )
    const one = `clip-${randomUUID()}`
    const two = `clip-${randomUUID()}`
    const running = long()
    next.glass.say({ kind: 'transcribe', op: one, audio: running })
    next.glass.say({ kind: 'transcribe', op: one, audio: running })
    next.glass.say({ kind: 'transcribe', op: one, audio: short })
    const busy = await said(next.glass, { kind: 'transcribe', op: two, audio: short })
    const pairingAt = async (id: number): Promise<string> => (await verb(id, { op: 'phone-door', do: 'pair' })).door?.setUp ?? ''
    const otherCode = (await pairingAt(1)) || (await pairingAt(2))
    const second = await phone(OTHER_DEVICE, await pairedCookie(origin(), otherCode, OTHER_DEVICE))
    const fromAnother = await said(second.glass, { kind: 'transcribe', op: one, audio: running })
    await untilAsync(() => receiptsOf(next.glass, one).some(receipt => receipt.to === 'transcribed'), WAIT_MS, 10)
    await Bun.sleep(300)
    const ofOne = receiptsOf(next.glass, one)
    check(
      'while one recording is transcribed a second one is refused busy at once; the same recording sent again by the same phone joins it and is answered once, and the same op from another clip or another phone is busy too',
      otherCode !== '' && second.welcome !== undefined && busy?.to === 'not_transcribed' && busy.why === 'busy' && fromAnother?.to === 'not_transcribed' && fromAnother.why === 'busy' && ofOne.filter(receipt => receipt.to === 'transcribed').length === 1 && ofOne.filter(receipt => receipt.to === 'not_transcribed' && receipt.why === 'busy').length === 1 && ofOne.length === 2,
      j({ paired: otherCode !== '', welcomed: second.welcome !== undefined, busy, fromAnother: fromAnother ?? null, ofOne: ofOne.map(receipt => (receipt.to === 'transcribed' ? { to: receipt.to, chars: receipt.text.length } : receipt)) }),
    )
    const stopped = `clip-${randomUUID()}`
    next.glass.say({ kind: 'transcribe', op: stopped, audio: long() })
    next.glass.say({ kind: 'cancel', op: stopped })
    const cancelled = await receiptOf(next.glass, stopped)
    const afterCancel = await said(next.glass, { kind: 'transcribe', op: stopped, audio: short })
    const freshClip = await transcribed(next.glass, `clip-${randomUUID()}`, short)
    await Bun.sleep(300)
    check(
      'a cancel ends the running recording with one answer, cancelled, and no words after it; that op stays cancelled when it is sent again; a new recording is then transcribed',
      cancelled?.to === 'not_transcribed' && cancelled.why === 'cancelled' && afterCancel?.to === 'not_transcribed' && afterCancel.why === 'cancelled' && receiptsOf(next.glass, stopped).every(receipt => receipt.to === 'not_transcribed' && receipt.why === 'cancelled') && receiptsOf(next.glass, stopped).length === 2 && freshClip?.to === 'transcribed' && /seven ships/i.test(freshClip.text),
      j({ cancelled, afterCancel, all: receiptsOf(next.glass, stopped), freshClip }),
    )
    const elsewhere = `clip-${randomUUID()}`
    const beginner = await phone()
    const canceller = await phone()
    beginner.glass.say({ kind: 'transcribe', op: elsewhere, audio: long() })
    await Bun.sleep(150)
    const cancelledElsewhere = await said(canceller.glass, { kind: 'cancel', op: elsewhere })
    await Bun.sleep(300)
    check(
      'a cancel sent on another connection of the same phone than the one that began the recording is answered on the connection that asked, once, cancelled; the one that began it hears nothing',
      cancelledElsewhere?.to === 'not_transcribed' && cancelledElsewhere.why === 'cancelled' && receiptsOf(canceller.glass, elsewhere).length === 1 && receiptsOf(beginner.glass, elsewhere).length === 0,
      j({ cancelledElsewhere, canceller: receiptsOf(canceller.glass, elsewhere), beginner: receiptsOf(beginner.glass, elsewhere) }),
    )
    const dropped = `clip-${randomUUID()}`
    const interrupted = long()
    const leaving = await phone()
    leaving.glass.say({ kind: 'transcribe', op: dropped, audio: interrupted })
    await Bun.sleep(150)
    leaving.glass.hangUp()
    const returned = await phone()
    const afterReconnect = await transcribed(returned.glass, dropped, interrupted)
    check('a phone that hangs up frees the computer, and the same op sent again after it reconnects is started anew and transcribed', afterReconnect?.to === 'transcribed' && afterReconnect.text !== '', j({ afterReconnect: afterReconnect?.to === 'transcribed' ? { to: afterReconnect.to, chars: afterReconnect.text.length } : afterReconnect }))
    const tooLong = await said(returned.glass, { kind: 'transcribe', op: `clip-${randomUUID()}`, audio: { media_type: 'audio/wav', data: 'A'.repeat((Math.ceil(cap.bytes / 3) + 1) * 4) } })
    const otherType = await said(returned.glass, { kind: 'transcribe', op: `clip-${randomUUID()}`, audio: clipOf(wavOf(speech), 'audio/webm') })
    check('a recording over the welcome’s byte cap is refused too_large and one of another type unsupported', tooLong?.to === 'not_transcribed' && tooLong.why === 'too_large' && otherType?.to === 'not_transcribed' && otherType.why === 'unsupported', j({ tooLong, otherType }))
    const recordings = [homeOf(1), homeOf(2)].flatMap(filesUnder).filter(file => statSync(file).size >= 44 && readFileSync(file).subarray(0, 4).toString('latin1') === 'RIFF')
    check(
      'no recording became a line or a file: the models were asked nothing, no chat’s log holds the words, and no home holds a WAV',
      requestsOf(1).length === requestsBeforeVoice[0] && requestsOf(2).length === requestsBeforeVoice[1] && recordings.length === 0 && !next.glass.entries().some(frame => /seven ships/i.test(j(frame.entry))),
      j({ requests: [requestsOf(1).length, requestsOf(2).length], requestsBeforeVoice, recordings }),
    )
  }
  check('when all of it is done no profile’s image-cache holds a file', stagedAnywhere().length === 0, j(stagedAnywhere()))
} finally {
  hangUpEveryPhone()
  for (const [id, daemon] of daemons) await stopGateDaemon({ ...daemon, sock: readOr<{ controlSock?: string }>(join(homeOf(id), 'daemon', 'daemon.json'), {}).controlSock ?? daemon.sock })
  for (const fixture of fixtures.values()) await fixture.close()
  removeScratch(scratch)
}

console.log(`\nprove-slow-phone-door-transfer: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
