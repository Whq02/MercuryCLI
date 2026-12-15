#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { daemonGone, doorComputer, type DoorComputer, type DoorProfile } from '../lib/doorComputer.ts'
import { type Clip, filesHolding, gifStub, jpegWithExif, jpegWithoutScan, jpegWithSegment, largestNoisePng, noisePng, type Picture, pictureBlock, type PictureBlock, pictureOf, picturesAsked, type PictureSeen, pngWithChunk, pngWithEndBody, pngWithoutPicture, rawPhone, seeded, smallestNoisePngOver, tinyJpeg, toneClip, withBytesAfter } from '../lib/doorMedia.ts'
import { chatsOf, type DoorPhone, hangUpEveryPhone } from '../lib/doorPhone.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a picture a phone sends is an image block of an ordinary prompt (src/daemon/phone-door/wire/session.ts sentPrompt) and a voice clip is a transcribe frame (wire/frames.ts); the welcome of the one computer the phone is connected to says what it takes (src/daemon/phone-door/machine.ts); that computer’s door admits or refuses the pictures before it keeps anything and hands them to the chat’s own daemon in src/daemon/phone-door/chat/acts.ts, whose record of lines (src/daemon/concourse-workers/concourseDispatch.ts) answers a second sending of the same prompt id as said before; the chat’s log gives the line back to a phone that reads it without the picture’s bytes (src/daemon/phone-door/chat/entries.ts); a clip is transcribed in the daemon that keeps the door and is never a prompt'
const PROOF = 'prove-slow-phone-door-media'
const WAIT_MS = 30_000
const QUIET_MS = 1_500
const REFUSED_WITHIN_MS = 2_000
const RESEND_AFTER_MS = 5_000
const DEVICE = 'pocket-phone'
const WALK_LINES = 10
const BURST_LINES = 24
const LOAD_PICTURES = 40
const LOAD_WORDS = 50
const SPEECH_MODEL = join(import.meta.dir, '..', '..', 'vendor', 'whisper-models', 'ggml-tiny.en-q5_1.bin')
const SPEECH = join(import.meta.dir, '..', '..', 'native', 'whisper', 'tests', 'speech.wav')

const FIRST_OF = (chat: string): string => `The first line of chat ${chat}.`
const ANSWER_TO = (words: string): string => `ANSWERED<${words}>`
const ONE_PICTURE = 'A line said with one picture.'
const A_JPEG = 'A line said with a JPEG.'
const LARGE_ACROSS = 'A line with the largest picture, for a chat of the other profile.'
const EVERY_PLACE = 'A line with as many pictures as one line holds.'
const AHEAD = (n: number): string => `Pictures said ahead, round ${n + 1}.`
const BEHIND = (n: number): string => `Words said right behind, round ${n + 1}.`
const IN_A_BURST = (n: number): string => `Line ${n + 1} of a burst.`
const AFTER_REFUSALS = 'A line of words after the refused pictures.'
const LOST_RECEIPT = 'A line with a picture whose receipt the phone never heard.'
const AT_ONCE = 'A line with a picture sent on two connections at once.'
const RACED = 'A line whose id is sent again at once with another picture.'
const SHARES_ONE = 'The first of two lines that share one picture.'
const SHARES_TWO = 'The second of two lines that share one picture.'
const BEGUN_ACROSS = 'A chat begun from the phone with a picture, in the other profile.'
const CUT_THEN_WHOLE = 'A line with a picture that was cut on its way and then sent whole.'
const SLOWLY = 'A line with a picture that takes seconds to arrive.'
const BUSY = 'A line that keeps the chat at work.'
const TAKEN_BACK = 'A line with a picture the phone takes back before it runs.'
const HOLDS_THE_LOAD = 'A line that keeps the loaded chat at work.'
const LOADED = (n: number): string => `Line ${n + 1} of the load, with the largest picture.`
const BEHIND_THE_LOAD = (n: number): string => `Words ${n + 1} said behind the load.`
const WHILE_DOWN = 'A line with a picture said while the chat’s daemon is not running.'
const AFTER_THE_MOVE = 'A line with a picture said once the door has moved.'
const OF_ANOTHER_WIRE = 'A line with a picture from a phone of another wire.'
const WALKED = (n: number): string => `Line ${n + 1} of the walk, with its picture.`
const SCRIPTED = [ONE_PICTURE, A_JPEG, LARGE_ACROSS, EVERY_PLACE, AFTER_REFUSALS, LOST_RECEIPT, AT_ONCE, RACED, SHARES_ONE, SHARES_TWO, BEGUN_ACROSS, CUT_THEN_WHOLE, SLOWLY, TAKEN_BACK, WHILE_DOWN, AFTER_THE_MOVE, OF_ANOTHER_WIRE, ...Array.from({ length: WALK_LINES }, (_, n) => WALKED(n))]

type Frame = DoorPhone['frames'][number]
type Receipt = Extract<Frame, { kind: 'receipt' }>['receipt']
type Welcome = Extract<Frame, { kind: 'welcome' }>
type Chat = ReturnType<typeof chatsOf>[number]
type Block = { type: 'text'; text: string } | PictureBlock
type Prompt = { readonly type: 'prompt'; readonly id: string; readonly content: string | Block[]; readonly sent_at: string }
type Reader = { readonly glass: DoorPhone; readonly chat: string }
type Line = { readonly prompt: Prompt; readonly pictures: readonly Picture[] }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1800)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const started = Date.now()
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-media-')))
const computers: DoorComputer[] = []
let release = (): void => undefined
const held = new Promise<void>(opened => {
  release = opened
})
let releaseLoad = (): void => undefined
const heldUnderLoad = new Promise<void>(opened => {
  releaseLoad = opened
})
const turns = (): ScriptedTurn[] => [
  { kind: 'paced', deltas: ['at work'], gapMs: 5, gate: held, whenBody: BUSY },
  { kind: 'paced', deltas: ['at work under the load'], gapMs: 5, gate: heldUnderLoad, whenBody: HOLDS_THE_LOAD },
  ...SCRIPTED.map((words): ScriptedTurn => ({ kind: 'text', text: ANSWER_TO(words), whenBody: words })),
  ...Array.from({ length: 160 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
]

const welcomeOf = (glass: DoorPhone): Welcome | undefined => glass.frames.find((frame): frame is Welcome => frame.kind === 'welcome')
const directoryOf = (glass: DoorPhone) => glass.frames.findLast((frame): frame is Extract<Frame, { kind: 'directory' }> => frame.kind === 'directory')?.directory
const listed = async (glass: DoorPhone, session: string | undefined): Promise<Chat | undefined> => {
  const found = (): Chat | undefined => chatsOf(directoryOf(glass)).find(chat => session !== undefined && chat.id.endsWith(`.${session}`))
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const reads = async (computer: DoorComputer, session: string | undefined, life: string): Promise<Reader> => {
  const glass = computer.phone(life)
  const chat = await listed(glass, session)
  if (chat === undefined) throw new Error(`the list of a phone never held the chat of session ${session}`)
  glass.say({ kind: 'watch', chat: chat.id, after: 0 })
  return { glass, chat: chat.id }
}
const joins = async (computer: DoorComputer, life: string): Promise<DoorPhone> => {
  const glass = computer.phone(life)
  if (!(await untilAsync(() => welcomeOf(glass) !== undefined, WAIT_MS, 25))) throw new Error(`the door never welcomed the connection ${life}, so nothing said on it could be heard`)
  return glass
}
const receiptsOf = (glass: DoorPhone, op: string): Receipt[] => glass.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
const receiptOf = async (glass: DoorPhone, op: string, within = WAIT_MS): Promise<Receipt | undefined> => {
  await untilAsync(() => receiptsOf(glass, op).length > 0, within, 25)
  return receiptsOf(glass, op)[0]
}
const everyPicture: Picture[] = []
const ofThisRun = (picture: Picture): Picture => {
  everyPicture.push(picture)
  return picture
}
const lineOf = (words: string, ...pictures: Picture[]): Line => ({ prompt: { type: 'prompt', id: randomUUID(), content: [...pictures.map(ofThisRun).map(pictureBlock), ...(words === '' ? [] : [{ type: 'text' as const, text: words }])], sent_at: new Date().toISOString() }, pictures })
const send = (glass: DoorPhone, chat: string, prompt: Prompt): string => {
  const op = `say-${randomUUID()}`
  glass.say({ kind: 'say', op, chat, prompt })
  return op
}
const said = (glass: DoorPhone, chat: string, line: Line, within = WAIT_MS): Promise<Receipt | undefined> => receiptOf(glass, send(glass, chat, line.prompt), within)
const saidUntilTold = async (glass: DoorPhone, chat: string, line: Line): Promise<Receipt | undefined> => {
  const attempts = new Set<string>()
  let at = glass.frames.length
  let received: Receipt | undefined
  const answered = (): boolean => {
    while (at < glass.frames.length) {
      const frame = glass.frames[at++]!
      if (frame.kind === 'receipt' && attempts.has(frame.op)) {
        received = frame.receipt
        return true
      }
    }
    return false
  }
  for (let sending = 0; sending < 4; sending++) {
    attempts.add(send(glass, chat, line.prompt))
    if ((await untilAsync(answered, RESEND_AFTER_MS, 25)) || answered()) return received
  }
  return undefined
}
const accepted = (receipt: Receipt | undefined): boolean => receipt?.to === 'say' && receipt.result.accepted === true
const saidBefore = (receipt: Receipt | undefined): boolean => receipt?.to === 'say' && receipt.result.accepted === false
const whyOf = (receipt: Receipt | undefined): string | undefined => (receipt?.to === 'not_delivered' ? receipt.why : undefined)
const entriesOf = (reader: Reader) => reader.glass.entries().filter(frame => frame.chat === reader.chat)
const takenOf = (reader: Reader, id: string) => [...new Map(entriesOf(reader).flatMap(frame => (frame.entry.is === 'prompt' && frame.entry.prompt.id === id ? [[frame.n, frame] as const] : []))).values()]
const heardOf = (reader: Reader, id: string) => entriesOf(reader).filter(frame => (frame.entry.is === 'prompt' || frame.entry.is === 'queued') && frame.entry.prompt.id === id)
const answered = (reader: Reader, words: string): Promise<boolean> => untilAsync(() => entriesOf(reader).some(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes(ANSWER_TO(words))), WAIT_MS, 25)
const asked = (profile: DoorProfile, picture: Picture): PictureSeen[] => picturesAsked(profile.fixture.messageRequests()).filter(seen => seen.sha === picture.sha)
const askedAtMost = (profile: DoorProfile, picture: Picture): number => Math.max(0, ...profile.fixture.messageRequests().map((_, n) => asked(profile, picture).filter(seen => seen.request === n).length))
const askedIn = (profile: DoorProfile, picture: Picture, marker: string): boolean => asked(profile, picture).length > 0 && asked(profile, picture).every(seen => profile.fixture.messageRequests()[seen.request]!.raw.includes(marker))
const reachedOnce = async (reader: Reader, profile: DoorProfile, line: Line, marker: string): Promise<boolean> => {
  await untilAsync(() => takenOf(reader, line.prompt.id).length > 0 && line.pictures.every(picture => asked(profile, picture).length > 0), WAIT_MS, 25)
  return takenOf(reader, line.prompt.id).length === 1 && line.pictures.every(picture => askedAtMost(profile, picture) === 1 && askedIn(profile, picture, marker))
}
const seenOf = (reader: Reader, profile: DoorProfile, line: Line) => ({ taken: takenOf(reader, line.prompt.id).length, asked: line.pictures.map(picture => asked(profile, picture)) })
const nowhere = (profiles: readonly DoorProfile[], picture: Picture): boolean => profiles.every(profile => asked(profile, picture).length === 0)
const SNAPSHOT = '.resume-snapshot.json'
const keptIn = (profiles: readonly DoorProfile[], payload: { readonly data: string }): string[] => profiles.flatMap(profile => filesHolding(profile.home, [payload]).map(path => `${profile.id}:${path}`))
const keptOutside = (profile: DoorProfile, payloads: ReadonlyArray<{ readonly data: string }>, ...chats: Array<Reader | undefined>): string[] =>
  filesHolding(profile.home, payloads).filter(path => {
    const transcript = path.endsWith(SNAPSHOT) ? path.slice(0, -SNAPSHOT.length) : path
    const session = /^projects\/[^/]+\/([^/]+)\.jsonl$/.exec(transcript)?.[1]
    return session === undefined || !chats.some(reader => reader?.chat.endsWith(`.${session}`)) || !existsSync(join(profile.home, transcript))
  })

try {
  const voiced = existsSync(SPEECH_MODEL)
  if (!voiced) noteProofSkip(PROOF, `the rows that transcribe a clip: ${SPEECH_MODEL} is absent (bun run scripts/vendor/fetch-whisper-models.ts fetches it), so no computer of this run can transcribe and only the refusal of a clip is held`)

  console.log('§1 two computers, each with its own door, one phone paired with both, and what each says it takes')
  const chosen = await doorComputer(join(scratch, 'chosen'), DEVICE, [{ turns: turns(), env: voiced ? { MERCURY_WHISPER_MODEL: SPEECH_MODEL } : {} }, { turns: turns() }])
  computers.push(chosen)
  const other = await doorComputer(join(scratch, 'other'), DEVICE, [{ turns: turns() }])
  computers.push(other)
  const [keeper, sibling] = chosen.profiles as [DoorProfile, DoorProfile]
  const [elsewhere] = other.profiles as [DoorProfile]
  const everyProfile = [keeper, sibling, elsewhere]
  const begunA = await keeper.line(FIRST_OF('A'), keeper.folders[0]!)
  const begunB = await keeper.line(FIRST_OF('B'), keeper.folders[1]!)
  const begunC = await sibling.line(FIRST_OF('C'), sibling.folders[0]!)
  const begunD = await elsewhere.line(FIRST_OF('D'), elsewhere.folders[0]!)
  const inA = await reads(chosen, begunA.sessionId, 'reads-a')
  const inB = await reads(chosen, begunB.sessionId, 'reads-b')
  const inC = await reads(chosen, begunC.sessionId, 'reads-c')
  const inD = await reads(other, begunD.sessionId, 'reads-d')
  const glass = await joins(chosen, 'says')
  const bounds = welcomeOf(inA.glass)?.features?.images
  check(
    'the chosen computer’s welcome says what pictures it takes: how many in one line, how many bytes each, how long a side, and which types, PNG and JPEG among them',
    bounds !== undefined && bounds.count >= 1 && bounds.bytes >= 1 && bounds.side >= 1 && bounds.types.includes('image/png') && bounds.types.includes('image/jpeg'),
    j(welcomeOf(inA.glass)),
  )
  if (bounds === undefined) throw new Error('the welcome names no bounds for pictures, so no row that reads them can be held')
  const underBound = Math.floor((1 << 20) / 4) * 3
  check(
    'one picture of the size it names is larger than the whole request a daemon takes on its control socket, and a line of as many as it names fits one frame of the socket with room for the words',
    bounds.bytes > underBound && Math.ceil(bounds.bytes / 3) * 4 * bounds.count < 15 * (1 << 20),
    j(bounds),
  )

  console.log('§2 one picture, said into a chat of the profile that keeps the door')
  const small = lineOf(ONE_PICTURE, noisePng(96, 96, 1))
  const smallSaid = await said(glass, inA.chat, small)
  const smallOnce = await reachedOnce(inA, keeper, small, FIRST_OF('A'))
  check(
    'the line is accepted and the model of that chat is asked once with one image block that holds the bytes the phone sent, beside the line’s words, and the chat answers',
    accepted(smallSaid) && smallOnce && asked(keeper, small.pictures[0]!).every(seen => seen.media === 'image/png' && seen.bytes === small.pictures[0]!.bytes) && askedIn(keeper, small.pictures[0]!, ONE_PICTURE) && (await answered(inA, ONE_PICTURE)),
    j({ smallSaid, ...seenOf(inA, keeper, small), sent: { bytes: small.pictures[0]!.bytes, sha: small.pictures[0]!.sha } }),
  )
  const echoes = heardOf(inA, small.prompt.id)
  check(
    'the chat’s log gives the phone its line back with the picture named and none of its bytes',
    echoes.length > 0 && echoes.every(frame => (frame.entry.is === 'prompt' || frame.entry.is === 'queued') && Array.isArray(frame.entry.prompt.content) && frame.entry.prompt.content.filter(block => block.type === 'image').length === 1 && frame.entry.prompt.content.every(block => block.type !== 'image' || block.data === '') && j(frame).length < 1024),
    j(echoes.map(frame => ({ is: frame.entry.is, bytes: j(frame).length }))),
  )
  check(
    'the picture went to that one chat of that one computer: the model of the chosen computer’s other profile and of the other computer were asked for nothing that holds it, no other chat’s log holds a line of the phone, and no file of the other profile or the other computer holds it',
    nowhere([sibling, elsewhere], small.pictures[0]!) && [inB, inC, inD].every(reader => takenOf(reader, small.prompt.id).length === 0) && !asked(keeper, small.pictures[0]!).some(seen => keeper.fixture.messageRequests()[seen.request]!.raw.includes(FIRST_OF('B'))) && keptIn([sibling, elsewhere], small.pictures[0]!).length === 0,
    j({ asked: [sibling, elsewhere].map(profile => asked(profile, small.pictures[0]!)), kept: keptIn([sibling, elsewhere], small.pictures[0]!) }),
  )
  check(
    'on the chosen computer the picture is kept by that chat’s own transcript, and by the snapshot Mercury may keep beside it to resume the chat, and by nothing else: not the door’s folder, not a daemon’s record of lines, not a log, not another chat',
    keptOutside(keeper, [small.pictures[0]!], inA).length === 0,
    j(keptIn([keeper], small.pictures[0]!)),
  )

  const jpeg = lineOf(A_JPEG, tinyJpeg())
  const jpegSaid = await said(glass, inA.chat, jpeg)
  check(
    'a JPEG is taken the same way: accepted, and the model is asked once with the bytes the phone sent, as image/jpeg',
    accepted(jpegSaid) && (await reachedOnce(inA, keeper, jpeg, FIRST_OF('A'))) && asked(keeper, jpeg.pictures[0]!).every(seen => seen.media === 'image/jpeg' && seen.bytes === jpeg.pictures[0]!.bytes) && (await answered(inA, A_JPEG)),
    j({ jpegSaid, ...seenOf(inA, keeper, jpeg) }),
  )

  console.log('§3 the largest picture, said into a chat of the other profile through the keeper’s door')
  const large = lineOf(LARGE_ACROSS, largestNoisePng(bounds.bytes, bounds.side, 2))
  const largeAt = performance.now()
  const largeSaid = await said(glass, inC.chat, large)
  const largeMs = Math.round(performance.now() - largeAt)
  const largeOnce = await reachedOnce(inC, sibling, large, FIRST_OF('C'))
  check(
    `a picture of ${large.pictures[0]!.bytes} bytes, within the ${bounds.bytes} the welcome names, is accepted ${largeMs} ms after it was sent and the other profile’s model is asked once with exactly those bytes; the keeper’s own model and the other computer’s are asked for nothing that holds it`,
    large.pictures[0]!.bytes > underBound && accepted(largeSaid) && largeOnce && asked(sibling, large.pictures[0]!).every(seen => seen.bytes === large.pictures[0]!.bytes) && nowhere([keeper, elsewhere], large.pictures[0]!) && (await answered(inC, LARGE_ACROSS)),
    j({ largeSaid, ...seenOf(inC, sibling, large), sent: large.pictures[0]!.bytes }),
  )
  check(
    'the keeper’s home holds nothing of it once the line is taken, and the other profile’s home holds it in that chat’s own transcript, and the snapshot Mercury may keep beside it, alone',
    keptIn([keeper], large.pictures[0]!).length === 0 && keptOutside(sibling, [large.pictures[0]!], inC).length === 0,
    j(keptIn([keeper, sibling], large.pictures[0]!)),
  )

  console.log('§4 as many pictures as one line holds, each the largest')
  const full = lineOf(EVERY_PLACE, ...Array.from({ length: bounds.count }, (_, n) => largestNoisePng(bounds.bytes, bounds.side, 10 + n)))
  const fullAt = performance.now()
  const fullSaid = await said(glass, inC.chat, full)
  const fullMs = Math.round(performance.now() - fullAt)
  const fullOnce = await reachedOnce(inC, sibling, full, FIRST_OF('C'))
  const fullFrame = j({ kind: 'say', op: '', chat: inC.chat, prompt: full.prompt }).length
  check(
    `${bounds.count} pictures in one line, a frame of ${fullFrame} bytes, are accepted ${fullMs} ms after they were sent and the model is asked with all ${bounds.count}, each once and whole, in one request`,
    accepted(fullSaid) && fullOnce && new Set(full.pictures.flatMap(picture => asked(sibling, picture).map(seen => seen.request)).slice(0, bounds.count)).size === 1 && (await answered(inC, EVERY_PLACE)),
    j({ fullSaid, ...seenOf(inC, sibling, full) }),
  )

  const inOrder: boolean[] = []
  for (const [round, reader] of [inA, inC, inA, inC].entries()) {
    const ahead = lineOf(AHEAD(round), ...(reader === inA ? [noisePng(64, 64, 20 + round)] : [largestNoisePng(bounds.bytes, bounds.side, 20 + round), largestNoisePng(bounds.bytes, bounds.side, 24 + round)]))
    const behind = lineOf(BEHIND(round))
    const aheadOp = send(glass, reader.chat, ahead.prompt)
    const behindOp = send(glass, reader.chat, behind.prompt)
    await untilAsync(() => takenOf(reader, ahead.prompt.id).length === 1 && takenOf(reader, behind.prompt.id).length === 1, WAIT_MS, 25)
    inOrder.push(accepted(await receiptOf(glass, aheadOp)) && accepted(await receiptOf(glass, behindOp)) && (takenOf(reader, ahead.prompt.id)[0]?.n ?? Number.POSITIVE_INFINITY) < (takenOf(reader, behind.prompt.id)[0]?.n ?? 0))
  }
  check(
    'a line with pictures and a line of words sent right behind it reach the chat in the order they were said, with one small picture in the keeper’s profile and with two of the largest in the other, twice each',
    inOrder.every(kept => kept),
    j(inOrder),
  )
  const burst = Array.from({ length: BURST_LINES }, (_, n) => lineOf(IN_A_BURST(n), ...(n % 4 === 0 ? [noisePng(48, 48, 300 + n)] : [])))
  const burstOps = burst.map(line => send(glass, inB.chat, line.prompt))
  const burstTold = await Promise.all(burstOps.map(op => receiptOf(glass, op)))
  const tookAtOnce = burst.filter((_, n) => accepted(burstTold[n]))
  const turnedAway = burst.filter((_, n) => burstTold[n]?.to === 'not_delivered')
  await untilAsync(() => tookAtOnce.every(line => takenOf(inB, line.prompt.id).length === 1), WAIT_MS, 25)
  await Bun.sleep(QUIET_MS)
  const placesAtOnce = tookAtOnce.map(line => takenOf(inB, line.prompt.id)[0]?.n ?? Number.NaN)
  const awayReachedNothing = turnedAway.every(line => heardOf(inB, line.prompt.id).length === 0 && line.pictures.every(picture => nowhere(everyProfile, picture)))
  const awayWords = burstTold.flatMap(receipt => (receipt?.to === 'not_delivered' ? [receipt.words] : []))
  const againTold: Array<Receipt | undefined> = []
  for (const line of turnedAway) againTold.push(await said(glass, inB.chat, line))
  await untilAsync(() => burst.every(line => takenOf(inB, line.prompt.id).length === 1 && line.pictures.every(picture => asked(keeper, picture).length > 0)), WAIT_MS, 25)
  check(
    `${BURST_LINES} lines sent into one chat without a pause, every fourth with a picture, are each answered once: ${tookAtOnce.length} are accepted and reach the chat in the order they were sent, ${turnedAway.length} are answered as not delivered in words for the person, reach nothing, and are accepted when sent again; in the end every line is in the log once and each picture once in a request of the model`,
    burstOps.every(op => receiptsOf(glass, op).length === 1) &&
      tookAtOnce.length + turnedAway.length === BURST_LINES &&
      tookAtOnce.length > 0 &&
      placesAtOnce.every((place, n) => n === 0 || place > placesAtOnce[n - 1]!) &&
      awayReachedNothing &&
      awayWords.every(words => words !== '' && words.length < 400) &&
      againTold.every(accepted) &&
      burst.every(line => takenOf(inB, line.prompt.id).length === 1 && line.pictures.every(picture => askedAtMost(keeper, picture) === 1 && nowhere([sibling, elsewhere], picture))),
    j({ told: burstTold.map(receipt => (accepted(receipt) ? 'accepted' : (receipt?.to ?? 'nothing'))), placesAtOnce, awayReachedNothing, awayWords: awayWords.slice(0, 1), again: againTold.map(accepted), taken: burst.map(line => takenOf(inB, line.prompt.id).length) }),
  )

  console.log('§5 what the door refuses, and that it keeps nothing of it')
  const tooMany = lineOf('', ...Array.from({ length: bounds.count + 1 }, (_, n) => noisePng(32, 32, 30 + n)))
  const overBytes = lineOf('', smallestNoisePngOver(bounds.bytes, 40))
  const overSide = lineOf('', noisePng(bounds.side + 1, 1, 41))
  const gif = lineOf('', gifStub())
  const mislabelled = lineOf('', { ...noisePng(32, 32, 42), media_type: 'image/jpeg' })
  const cutShort = noisePng(32, 32, 43)
  const truncated = lineOf('', pictureOf(Buffer.from(cutShort.data, 'base64').subarray(0, cutShort.bytes - 12), 'image/png'))
  const notBase64 = lineOf('', { ...noisePng(32, 32, 44), data: `${'!'.repeat(64)}${noisePng(32, 32, 44).data.slice(64)}` })
  const secondBad = lineOf('', noisePng(32, 32, 45), gifStub())
  const refusals: ReadonlyArray<readonly [string, Line, readonly string[], number?]> = [
    ['one picture more than a line holds', tooMany, ['too_many']],
    ['a picture one step over the bytes', overBytes, ['too_large'], 0],
    ['a picture one pixel over the side', overSide, ['too_large'], 0],
    ['a GIF', gif, ['unsupported'], 0],
    ['a PNG beside a GIF, which names the second picture', secondBad, ['unsupported'], 1],
    ['a PNG that calls itself a JPEG', mislabelled, ['unsupported'], 0],
    ['a PNG cut before its end', truncated, ['unreadable'], 0],
    ['a JPEG that still carries its camera’s details', lineOf('', jpegWithExif(tinyJpeg())), ['unsupported'], 0],
    ['a PNG that carries a line of text beside the picture', lineOf('', pngWithChunk(noisePng(32, 32, 46), 'tEXt', 'Comment\0made by a camera')), ['unsupported'], 0],
    ['a PNG with bytes after its end', lineOf('', withBytesAfter(noisePng(32, 32, 47), 'more than the picture')), ['unsupported'], 0],
    ['a PNG whose last part carries bytes of its own', lineOf('', pngWithEndBody(noisePng(32, 32, 48), 'more than the picture')), ['unsupported'], 0],
    ['a JPEG with a first block that is not the JFIF header', lineOf('', jpegWithSegment(tinyJpeg(), 0xe0, Buffer.from('JFXX\0more than the picture', 'latin1'))), ['unsupported'], 0],
    ['a JPEG with an Adobe block that is not Adobe’s', lineOf('', jpegWithSegment(tinyJpeg(), 0xee, Buffer.from('more than the picture', 'latin1'))), ['unsupported'], 0],
    ['a PNG with every part but the picture', lineOf('', pngWithoutPicture(noisePng(32, 32, 49))), ['unreadable'], 0],
    ['a JPEG with every part but the picture', lineOf('', jpegWithoutScan(tinyJpeg())), ['unreadable'], 0],
    ['a picture that is not base64', notBase64, ['unreadable'], 0],
  ]
  for (const [what, line, whys, at] of refusals) {
    const from = performance.now()
    const receipt = await said(glass, inA.chat, line, REFUSED_WITHIN_MS * 5)
    const ms = Math.round(performance.now() - from)
    const words = receipt?.to === 'not_delivered' ? receipt.words : ''
    check(
      `${what} is answered as not delivered within ${REFUSED_WITHIN_MS} ms (${ms}), with why ${whys.join(' or ')} and words for the person that hold none of the picture`,
      receipt?.to === 'not_delivered' && whys.includes(whyOf(receipt) ?? '') && (at === undefined || receipt.image === at) && ms < REFUSED_WITHIN_MS && words !== '' && words.length < 400 && line.pictures.every(picture => !words.includes(picture.data.slice(0, 32))),
      j({ receipt, ms }),
    )
  }
  await Bun.sleep(QUIET_MS)
  const refusedPictures = refusals.flatMap(([, line]) => line.pictures)
  check(
    'none of the refused lines reached a chat: no log holds one, no model was asked with one of their pictures, and no file of any home holds a byte of them',
    refusals.every(([, line]) => heardOf(inA, line.prompt.id).length === 0) && refusedPictures.every(picture => nowhere(everyProfile, picture) && keptIn(everyProfile, picture).length === 0),
    j({ heard: refusals.map(([what, line]) => [what, heardOf(inA, line.prompt.id).length]), asked: refusedPictures.map(picture => everyProfile.map(profile => asked(profile, picture).length)), kept: refusedPictures.flatMap(picture => keptIn(everyProfile, picture)) }),
  )
  const wordsAfter = lineOf(AFTER_REFUSALS)
  check('the chat takes a line of words right after them', accepted(await said(glass, inA.chat, wordsAfter)) && (await answered(inA, AFTER_REFUSALS)), j(receiptsOf(glass, 'none')))

  console.log('§6 the same line again, and the same id with another picture')
  const lost = lineOf(LOST_RECEIPT, noisePng(96, 96, 50))
  const hangsUp = await joins(chosen, 'hangs-up')
  await listed(hangsUp, begunA.sessionId)
  send(hangsUp, inA.chat, lost.prompt)
  hangsUp.hangUp()
  const comesBack = await joins(chosen, 'comes-back')
  const lostAgain = await said(comesBack, inA.chat, lost)
  const lostOnce = await reachedOnce(inA, keeper, lost, FIRST_OF('A'))
  const lostThird = await said(comesBack, inA.chat, lost)
  check(
    'a phone that hung up before the receipt and sends the identical line again on a new connection has said it once: one line in the log, one picture in each request of the model, and a later sending is answered as said before',
    (accepted(lostAgain) || saidBefore(lostAgain)) && lostOnce && (await answered(inA, LOST_RECEIPT)) && saidBefore(lostThird) && takenOf(inA, lost.prompt.id).length === 1 && askedAtMost(keeper, lost.pictures[0]!) === 1,
    j({ lostAgain, lostThird, ...seenOf(inA, keeper, lost) }),
  )
  const swapped = ofThisRun(noisePng(96, 96, 51))
  const changed = await said(comesBack, inA.chat, { prompt: { ...lost.prompt, content: [pictureBlock(swapped), { type: 'text', text: LOST_RECEIPT }] }, pictures: [swapped] })
  await Bun.sleep(QUIET_MS)
  check(
    'the same id sent with another picture in its place delivers nothing more: it is answered as said before or as not delivered, no model is ever asked with the other picture, no file holds it, and the line stays in the log once with the first picture in the model’s requests',
    (saidBefore(changed) || changed?.to === 'not_delivered') && nowhere(everyProfile, swapped) && keptIn(everyProfile, swapped).length === 0 && takenOf(inA, lost.prompt.id).length === 1 && askedAtMost(keeper, lost.pictures[0]!) === 1,
    j({ changed, asked: everyProfile.map(profile => asked(profile, swapped).length), kept: keptIn(everyProfile, swapped) }),
  )
  const beside = await joins(chosen, 'says-beside')
  await listed(beside, begunA.sessionId)
  const twice = lineOf(AT_ONCE, noisePng(96, 96, 53))
  const bothTold = await Promise.all([saidUntilTold(glass, inA.chat, twice), saidUntilTold(beside, inA.chat, twice)])
  const twiceOnce = await reachedOnce(inA, keeper, twice, FIRST_OF('A'))
  check(
    'the identical line sent on two connections at the same moment is said once: both sendings are answered, as accepted or as said before, the log holds the line once and each request of the model holds its picture once',
    bothTold.every(receipt => accepted(receipt) || saidBefore(receipt)) && twiceOnce && (await answered(inA, AT_ONCE)),
    j({ bothTold, ...seenOf(inA, keeper, twice) }),
  )
  const raced = lineOf(RACED, noisePng(96, 96, 54))
  const usurper = ofThisRun(noisePng(96, 96, 55))
  const racedOp = send(glass, inA.chat, raced.prompt)
  const usurperOp = send(glass, inA.chat, { ...raced.prompt, content: [pictureBlock(usurper), { type: 'text', text: RACED }] })
  const racedTold = await receiptOf(glass, racedOp)
  const usurperTold = await receiptOf(glass, usurperOp, RESEND_AFTER_MS)
  const racedOnce = await reachedOnce(inA, keeper, raced, FIRST_OF('A'))
  await Bun.sleep(QUIET_MS)
  check(
    'the same id sent again at once with another picture cannot take the first one’s place: the first sending is accepted and reaches the model with its own picture, the other picture reaches no model and no file, and the second sending is not accepted',
    accepted(racedTold) && racedOnce && !accepted(usurperTold) && nowhere(everyProfile, usurper) && keptIn(everyProfile, usurper).length === 0 && (await answered(inA, RACED)),
    j({ racedTold, usurperTold, ...seenOf(inA, keeper, raced), usurper: { asked: everyProfile.map(profile => asked(profile, usurper).length), kept: keptIn(everyProfile, usurper) } }),
  )
  const shared = noisePng(96, 96, 56)
  const sharers = [lineOf(SHARES_ONE, shared), lineOf(SHARES_TWO, shared)] as const
  const sharersTold = await Promise.all([saidUntilTold(glass, inA.chat, sharers[0]), saidUntilTold(beside, inA.chat, sharers[1])])
  const bothAnswered = (await answered(inA, SHARES_ONE)) && (await answered(inA, SHARES_TWO))
  check(
    'two lines that hold the same picture, sent at the same moment, are both accepted and both reach the chat, each once and each with the picture: neither sending takes the other’s picture away',
    sharersTold.every(accepted) && bothAnswered && sharers.every(line => takenOf(inA, line.prompt.id).length === 1) && askedAtMost(keeper, shared) === 2 && askedIn(keeper, shared, FIRST_OF('A')),
    j({ sharersTold, bothAnswered, taken: sharers.map(line => takenOf(inA, line.prompt.id).length), most: askedAtMost(keeper, shared) }),
  )
  const folderOfC = directoryOf(glass)?.profiles.flatMap(profile => profile.folders.map(folder => ({ profile: profile.id, folder }))).find(place => place.folder.chats.some(chat => chat.id === inC.chat))
  const opening = lineOf(BEGUN_ACROSS, largestNoisePng(bounds.bytes, bounds.side, 52))
  const begin = { kind: 'start', op: `start-${randomUUID()}`, profile: folderOfC?.profile, folder: folderOfC?.folder.id, prompt: opening.prompt }
  glass.say(begin)
  const begunReceipt = await receiptOf(glass, begin.op)
  const begunChat = begunReceipt?.to === 'start' ? begunReceipt.chat : undefined
  const inBegun = begunChat === undefined ? undefined : await reads(chosen, begunChat.slice(begunChat.indexOf('.') + 1), 'reads-begun')
  const begunOnce = inBegun !== undefined && (await reachedOnce(inBegun, sibling, opening, BEGUN_ACROSS))
  comesBack.say(begin)
  const begunAgain = await receiptOf(comesBack, begin.op)
  check(
    'a chat begun from the phone in the other profile with the largest picture is answered with the chat it became and its model is asked once with those bytes; the identical start sent again on another connection names the same chat and begins no other',
    begunChat !== undefined && begunOnce && begunAgain?.to === 'start' && begunAgain.chat === begunChat && askedAtMost(sibling, opening.pictures[0]!) === 1 && nowhere([keeper, elsewhere], opening.pictures[0]!),
    j({ begunReceipt, begunAgain, asked: asked(sibling, opening.pictures[0]!) }),
  )

  console.log('§7 a line that is cut on its way, one that arrives slowly, and one that is taken back')
  const cut = lineOf(CUT_THEN_WHOLE, largestNoisePng(bounds.bytes, bounds.side, 60))
  const hello = { kind: 'hello', wire: 1, device: DEVICE, life: 'cut-short' }
  const cutting = await rawPhone(chosen.origin, chosen.published, hello)
  const wrote = await cutting?.sayPart({ kind: 'say', op: `say-${randomUUID()}`, chat: inC.chat, prompt: cut.prompt }, 0.6)
  await Bun.sleep(QUIET_MS)
  check(
    'a line whose socket closes with six tenths of its frame sent reaches nothing: no log holds it, no model is asked with its picture, and no file of any home holds a byte of it',
    wrote !== undefined && wrote.written > 0 && wrote.written < wrote.whole && heardOf(inC, cut.prompt.id).length === 0 && nowhere(everyProfile, cut.pictures[0]!) && keptIn(everyProfile, cut.pictures[0]!).length === 0,
    j({ wrote, heard: heardOf(inC, cut.prompt.id).length, kept: keptIn(everyProfile, cut.pictures[0]!) }),
  )
  const cutWhole = await said(glass, inC.chat, cut)
  check('the same line then sent whole is accepted and reaches the chat once', accepted(cutWhole) && (await reachedOnce(inC, sibling, cut, FIRST_OF('C'))) && (await answered(inC, CUT_THEN_WHOLE)), j({ cutWhole, ...seenOf(inC, sibling, cut) }))
  const slow = lineOf(SLOWLY, largestNoisePng(bounds.bytes, bounds.side, 61))
  const trickling = await rawPhone(chosen.origin, chosen.published, { ...hello, life: 'arrives-slowly' })
  const slowOp = `say-${randomUUID()}`
  const slowMs = await trickling?.saySlowly({ kind: 'say', op: slowOp, chat: inC.chat, prompt: slow.prompt }, 5, 900)
  await untilAsync(() => trickling?.heard.some(frame => frame.kind === 'receipt' && frame.op === slowOp) ?? false, WAIT_MS, 25)
  const slowTold = trickling?.heard.find(frame => frame.kind === 'receipt' && frame.op === slowOp)?.receipt as { to?: string; result?: { accepted?: boolean } } | undefined
  const slowOnce = await reachedOnce(inC, sibling, slow, FIRST_OF('C'))
  check(
    `a frame that takes ${slowMs} ms to arrive is heard whole: the door keeps the connection, answers it as accepted, and the chat has the line once`,
    (slowMs ?? 0) > 3000 && trickling?.ended() === null && slowTold?.to === 'say' && slowTold.result?.accepted === true && slowOnce,
    j({ slowMs, opened: trickling !== null, ended: trickling?.ended(), slowTold, ...seenOf(inC, sibling, slow) }),
  )
  trickling?.hangUp()
  const busy = lineOf(BUSY)
  const busySaid = await said(glass, inB.chat, busy)
  await untilAsync(() => takenOf(inB, busy.prompt.id).length === 1, WAIT_MS, 25)
  const waiting = lineOf(TAKEN_BACK, largestNoisePng(bounds.bytes, bounds.side, 62))
  const waitingSaid = await said(glass, inB.chat, waiting)
  const queued = await untilAsync(() => heardOf(inB, waiting.prompt.id).some(frame => frame.entry.is === 'queued'), 5_000, 25)
  const takeBack = `withdraw-${randomUUID()}`
  glass.say({ kind: 'withdraw', op: takeBack, chat: inB.chat, id: waiting.prompt.id })
  const tookBack = await receiptOf(glass, takeBack)
  const loggedBack = await untilAsync(() => entriesOf(inB).some(frame => frame.entry.is === 'withdrawn' && frame.entry.id === waiting.prompt.id && frame.entry.why === 'taken_back'), 5_000, 25)
  release()
  await untilAsync(() => entriesOf(inB).some(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes('at work')), WAIT_MS, 25)
  const afterTakeBack = await said(glass, inB.chat, waiting)
  await Bun.sleep(QUIET_MS)
  check(
    'a line with the largest picture said while a turn is at work is accepted and listed as waiting, with its picture named and none of its bytes, and when the phone takes it back the log says so',
    accepted(busySaid) && accepted(waitingSaid) && queued && heardOf(inB, waiting.prompt.id).every(frame => j(frame).length < 1024) && loggedBack,
    j({ busySaid, waitingSaid, queued, loggedBack, heard: heardOf(inB, waiting.prompt.id).map(frame => ({ is: frame.entry.is, bytes: j(frame).length })) }),
  )
  check(
    'the receipt of the take-back says withdrawn, the line is never taken, no model is ever asked with its picture, no file of any home holds it, and the identical line sent again is answered as said before and still not delivered',
    tookBack?.to === 'withdraw' && tookBack.result.withdrawn === true && takenOf(inB, waiting.prompt.id).length === 0 && nowhere(everyProfile, waiting.pictures[0]!) && saidBefore(afterTakeBack) && keptIn(everyProfile, waiting.pictures[0]!).length === 0,
    j({ tookBack, afterTakeBack, taken: takenOf(inB, waiting.prompt.id).length, kept: keptIn(everyProfile, waiting.pictures[0]!) }),
  )

  console.log('§8 the chat’s daemon is not running, and comes back')
  const down = lineOf(WHILE_DOWN, largestNoisePng(bounds.bytes, bounds.side, 70))
  const siblingPid = sibling.pid()
  await sibling.stop()
  await daemonGone(siblingPid)
  const downSaid = await said(glass, inC.chat, down)
  check(
    'a line with a picture for a chat whose profile’s daemon does not run is answered as not delivered, in words that name the profile, and nothing of the picture is kept for later',
    downSaid?.to === 'not_delivered' && downSaid.words.includes('Profile 2') && keptIn(everyProfile, down.pictures[0]!).length === 0,
    j({ downSaid, kept: keptIn(everyProfile, down.pictures[0]!) }),
  )
  await sibling.start()
  await Bun.sleep(QUIET_MS)
  const nothingByItself = takenOf(inC, down.prompt.id).length === 0 && nowhere(everyProfile, down.pictures[0]!)
  const downAgain = await said(glass, inC.chat, down)
  check(
    'once that daemon is back nothing is delivered by itself; the identical line sent again is accepted and reaches the chat once, with the bytes the phone sent',
    nothingByItself && accepted(downAgain) && (await reachedOnce(inC, sibling, down, FIRST_OF('C'))) && (await answered(inC, WHILE_DOWN)),
    j({ nothingByItself, downAgain, ...seenOf(inC, sibling, down) }),
  )

  console.log('§9 ten lines with pictures for two chats, sent in a drawn order: sent again, hung up on and sent on new connections')
  const draw = seeded(147)
  const walk = Array.from({ length: WALK_LINES }, (_, n) => ({ line: lineOf(WALKED(n), noisePng(48, 48, 100 + n)), reader: n % 2 === 0 ? inA : inB, marker: FIRST_OF(n % 2 === 0 ? 'A' : 'B'), told: false }))
  let walker = chosen.phone('walk-0')
  let sendings = 0
  let hangUps = 0
  for (let step = 0; walk.some(walked => !walked.told) && step < WALK_LINES * 12; step++) {
    const untold = walk.filter(walked => !walked.told)
    const walked = draw(4) === 0 ? walk[draw(walk.length)]! : untold[draw(untold.length)]!
    const op = send(walker, walked.reader.chat, walked.line.prompt)
    sendings++
    if (draw(3) === 0) {
      if (draw(2) === 0) await Bun.sleep(draw(40))
      walker.hangUp()
      hangUps++
      walker = chosen.phone(`walk-${step + 1}`)
      await listed(walker, begunA.sessionId)
      continue
    }
    const receipt = await receiptOf(walker, op, RESEND_AFTER_MS)
    if (accepted(receipt) || saidBefore(receipt)) walked.told = true
  }
  const walkedOnce: boolean[] = []
  for (const walked of walk) walkedOnce.push(await reachedOnce(walked.reader, keeper, walked.line, walked.marker))
  check(
    `after ${sendings} sendings of ${WALK_LINES} lines over ${hangUps + 1} connections every line was answered, each is in its own chat’s log exactly once and in the other chat’s not at all, and each picture is in the model’s requests of its own chat only, once in each`,
    walk.every(walked => walked.told) && walkedOnce.every(once => once) && walk.every(walked => takenOf(walked.reader === inA ? inB : inA, walked.line.prompt.id).length === 0 && nowhere([sibling, elsewhere], walked.line.pictures[0]!)),
    j(walk.map((walked, n) => ({ n, told: walked.told, taken: takenOf(walked.reader, walked.line.prompt.id).length, across: takenOf(walked.reader === inA ? inB : inA, walked.line.prompt.id).length, most: askedAtMost(keeper, walked.line.pictures[0]!) }))),
  )

  console.log('§10 a voice clip')
  const speaks = await joins(chosen, 'speaks')
  await listed(speaks, begunA.sessionId)
  const transcribe = (phone: DoorPhone, clip: { readonly media_type: string; readonly data: string }, op = `clip-${randomUUID()}`): string => {
    phone.say({ kind: 'transcribe', op, audio: { media_type: clip.media_type, data: clip.data } })
    return op
  }
  const tone = toneClip(2)
  const standing = (): string => j([[inA, inB, inC, inD].map(reader => entriesOf(reader).length), everyProfile.map(profile => profile.fixture.messageRequests().length)])
  let stoodBefore = ''
  await untilAsync(async () => {
    stoodBefore = standing()
    await Bun.sleep(QUIET_MS)
    return standing() === stoodBefore
  }, WAIT_MS, 25)
  const voice = welcomeOf(speaks)?.features?.voice
  const deaf = await joins(other, 'speaks-there')
  await listed(deaf, begunD.sessionId)
  const deafTold = await receiptOf(deaf, transcribe(deaf, tone), REFUSED_WITHIN_MS * 5)
  check(
    'a computer with no speech model names no voice in its welcome, and a clip sent to it all the same is answered as not transcribed, for want of a voice there, with words for the person',
    welcomeOf(deaf)?.features?.voice === undefined && deafTold?.to === 'not_transcribed' && deafTold.why === 'no_voice' && deafTold.words !== '',
    j({ welcome: welcomeOf(deaf), deafTold }),
  )
  const clips: Clip[] = [tone]
  if (voiced) {
    const spoken: Clip = { media_type: 'audio/wav', data: readFileSync(SPEECH).toString('base64'), bytes: readFileSync(SPEECH).length }
    clips.push(spoken)
    check('the chosen computer, whose keeper holds a speech model, names voice in its welcome: how many bytes a clip may be, and audio/wav', voice !== undefined && voice.bytes >= spoken.bytes && voice.types.includes('audio/wav'), j(welcomeOf(speaks)))
    const firstAt = performance.now()
    const firstOp = transcribe(speaks, spoken)
    const heardFirst = await receiptOf(speaks, firstOp)
    const firstMs = Math.round(performance.now() - firstAt)
    check(`a clip of speech is answered ${firstMs} ms after it was sent with the words heard in it: ${heardFirst?.to === 'transcribed' ? j(heardFirst.text) : 'none'}`, heardFirst?.to === 'transcribed' && /[a-z]{3,}/i.test(heardFirst.text), j(heardFirst))
    const runs = transcribe(speaks, spoken)
    const besideAt = performance.now()
    const beside = await receiptOf(speaks, transcribe(speaks, { ...tone, data: toneClip(3).data }), REFUSED_WITHIN_MS * 5)
    const besideMs = Math.round(performance.now() - besideAt)
    speaks.say({ kind: 'transcribe', op: runs, audio: { media_type: spoken.media_type, data: spoken.data } })
    const ranTo = await receiptOf(speaks, runs)
    await Bun.sleep(QUIET_MS)
    check(
      `while one clip is at work another clip is refused as busy within ${REFUSED_WITHIN_MS} ms (${besideMs}), the identical clip sent again under its op joins the one at work, and that one is answered with its words all the same`,
      beside?.to === 'not_transcribed' && beside.why === 'busy' && besideMs < REFUSED_WITHIN_MS && ranTo?.to === 'transcribed' && receiptsOf(speaks, runs).every(receipt => j(receipt) === j(ranTo)),
      j({ beside, besideMs, ran: receiptsOf(speaks, runs) }),
    )
    const desk = await (await chosen.secondPhone('second-phone'))('speaks-too')
    await listed(desk, begunA.sessionId)
    const mine = transcribe(speaks, spoken)
    transcribe(desk, spoken, mine)
    transcribe(speaks, { ...tone, data: toneClip(4).data }, mine)
    const deskTold = await receiptOf(desk, mine, REFUSED_WITHIN_MS * 5)
    await untilAsync(() => receiptsOf(speaks, mine).some(receipt => receipt.to === 'transcribed'), WAIT_MS, 25)
    await Bun.sleep(QUIET_MS)
    check(
      'an op belongs to the device and the clip that sent it: while a clip is at work, the same op from another paired device is refused as busy and never answered with words, another clip under the same op from the same device is refused as busy too, and the first clip is answered with its own words once',
      deskTold?.to === 'not_transcribed' && deskTold.why === 'busy' && receiptsOf(desk, mine).every(receipt => receipt.to === 'not_transcribed') && receiptsOf(speaks, mine).filter(receipt => receipt.to === 'transcribed').length === 1 && receiptsOf(speaks, mine).some(receipt => receipt.to === 'not_transcribed' && receipt.why === 'busy'),
      j({ desk: receiptsOf(desk, mine), speaks: receiptsOf(speaks, mine) }),
    )
    const stopped = transcribe(speaks, spoken)
    const stopAt = performance.now()
    speaks.say({ kind: 'cancel', op: stopped })
    const stoppedTold = await receiptOf(speaks, stopped, REFUSED_WITHIN_MS * 5)
    const stopMs = Math.round(performance.now() - stopAt)
    await Bun.sleep(QUIET_MS * 2)
    const lateOp = transcribe(speaks, spoken, stopped)
    await untilAsync(() => receiptsOf(speaks, lateOp).length > 1, REFUSED_WITHIN_MS, 25)
    check(
      `a clip the phone cancels is answered as cancelled within ${REFUSED_WITHIN_MS} ms (${stopMs}) and never with words, also when its op is sent again`,
      stoppedTold?.to === 'not_transcribed' && stoppedTold.why === 'cancelled' && stopMs < REFUSED_WITHIN_MS && receiptsOf(speaks, stopped).every(receipt => receipt.to === 'not_transcribed' && receipt.why === 'cancelled'),
      j({ stopMs, receipts: receiptsOf(speaks, stopped) }),
    )
    const leaves = await joins(chosen, 'leaves')
    await listed(leaves, begunA.sessionId)
    transcribe(leaves, spoken)
    await Bun.sleep(50)
    leaves.hangUp()
    const afterLeft = performance.now()
    let freed: Receipt | undefined
    await untilAsync(async () => (freed = await receiptOf(speaks, transcribe(speaks, spoken)))?.to === 'transcribed', WAIT_MS, 100)
    check(`a phone that hangs up while its clip is at work frees that work: a clip from another connection is transcribed ${Math.round(performance.now() - afterLeft)} ms later`, freed?.to === 'transcribed', j(freed))
    const oversize = { media_type: 'audio/wav', data: Buffer.alloc((voice?.bytes ?? 0) + 3).toString('base64') }
    const tooLong = await receiptOf(speaks, transcribe(speaks, oversize), REFUSED_WITHIN_MS * 5)
    const wrongKind = await receiptOf(speaks, transcribe(speaks, { ...spoken, media_type: 'audio/webm' }), REFUSED_WITHIN_MS * 5)
    check(
      'a clip over the bytes the welcome names is answered as too large and a clip that is not audio/wav as unsupported',
      tooLong?.to === 'not_transcribed' && tooLong.why === 'too_large' && wrongKind?.to === 'not_transcribed' && wrongKind.why === 'unsupported',
      j({ tooLong, wrongKind }),
    )
  }
  await Bun.sleep(QUIET_MS)
  check(
    'no clip became a line: every chat’s log is as long as before, no model was asked again, and no file of any home holds a byte of a clip',
    standing() === stoodBefore && clips.every(clip => keptIn(everyProfile, clip).length === 0),
    j({ before: stoodBefore, after: standing(), kept: clips.map(clip => keptIn(everyProfile, clip)) }),
  )

  console.log('§11 a phone of another wire')
  const foreign = chosen.phone('of-another-wire', 2)
  await untilAsync(() => welcomeOf(foreign) !== undefined, WAIT_MS, 25)
  const fromAfar = lineOf(OF_ANOTHER_WIRE, noisePng(64, 64, 80))
  const afarOp = send(foreign, inA.chat, fromAfar.prompt)
  await Bun.sleep(QUIET_MS)
  check(
    'a phone that says another wire is told this door’s wire and no more, and a line with a picture it sends all the same is neither answered nor delivered',
    welcomeOf(foreign)?.wire === 1 && welcomeOf(foreign)?.features === undefined && directoryOf(foreign) === undefined && receiptsOf(foreign, afarOp).length === 0 && heardOf(inA, fromAfar.prompt.id).length === 0 && nowhere(everyProfile, fromAfar.pictures[0]!),
    j({ welcome: welcomeOf(foreign), receipts: receiptsOf(foreign, afarOp), heard: heardOf(inA, fromAfar.prompt.id).length }),
  )

  console.log('§12 a chat at work under a load of pictures')
  const begunF = await sibling.line(FIRST_OF('F'), sibling.folders[1]!)
  const inF = await reads(chosen, begunF.sessionId, 'reads-f')
  const holdsLoad = lineOf(HOLDS_THE_LOAD)
  const holdsSaid = await said(glass, inF.chat, holdsLoad)
  const turnsInF = (): string[] => entriesOf(inF).flatMap(frame => (frame.entry.is === 'row' && frame.entry.row.type === 'turn' && frame.entry.row.state === 'started' && frame.n > (takenOf(inF, holdsLoad.prompt.id)[0]?.n ?? Number.POSITIVE_INFINITY) ? [frame.entry.row.turn_id] : []))
  const loadedAtWork = await untilAsync(() => turnsInF().length === 1, WAIT_MS, 25)
  const loaded = Array.from({ length: LOAD_PICTURES }, (_, n) => lineOf(LOADED(n), largestNoisePng(bounds.bytes, bounds.side, 400 + n)))
  const behindLoad = Array.from({ length: LOAD_WORDS }, (_, n) => lineOf(BEHIND_THE_LOAD(n)))
  const load = [...loaded, ...behindLoad]
  const loadOps = load.map(line => send(glass, inF.chat, line.prompt))
  const loadTold = await Promise.all(loadOps.map(op => receiptOf(glass, op)))
  const tookLoad = load.filter((_, n) => accepted(loadTold[n]))
  const tookPictures = loaded.filter((_, n) => accepted(loadTold[n]))
  const tookWords = behindLoad.filter((_, n) => accepted(loadTold[LOAD_PICTURES + n]))
  const turnedLoad = loaded.filter((_, n) => loadTold[n]?.to === 'not_delivered')
  const turnedWords = loadTold.flatMap(receipt => (receipt?.to === 'not_delivered' ? [receipt.words] : []))
  await untilAsync(() => tookLoad.every(line => heardOf(inF, line.prompt.id).some(frame => frame.entry.is === 'queued')), WAIT_MS, 25)
  const waitsAt = tookLoad.map(line => heardOf(inF, line.prompt.id).find(frame => frame.entry.is === 'queued')?.n ?? Number.NaN)
  check(
    `${LOAD_PICTURES} lines with the largest picture and, right behind them, ${LOAD_WORDS} lines of words, sent without a pause into a chat whose turn is at work, are each answered once: every line of words is accepted (${tookWords.length}); the door holds only so many pictures for one chat at a time, so ${tookPictures.length} of the lines with a picture are accepted and ${turnedLoad.length} are turned away at once, as not delivered, in words for the person that hold none of the picture; and every accepted line is listed as waiting in the order it was sent`,
    accepted(holdsSaid) &&
      loadedAtWork &&
      loadOps.every(op => receiptsOf(glass, op).length === 1) &&
      tookWords.length === LOAD_WORDS &&
      tookPictures.length > 0 &&
      turnedLoad.length > 0 &&
      tookPictures.length + turnedLoad.length === LOAD_PICTURES &&
      turnedWords.every(words => words !== '' && words.length < 400) &&
      turnedLoad.every(line => turnedWords.every(words => !words.includes(line.pictures[0]!.data.slice(0, 32)))) &&
      waitsAt.every((place, n) => n === 0 || place > waitsAt[n - 1]!),
    j({ holdsSaid, loadedAtWork, told: loadTold.map(receipt => (accepted(receipt) ? 'accepted' : (receipt?.to ?? 'nothing'))), turnedWords: turnedWords.slice(0, 1), waitsAt }),
  )
  const backOps = tookLoad.map(line => {
    const op = `withdraw-${randomUUID()}`
    glass.say({ kind: 'withdraw', op, chat: inF.chat, id: line.prompt.id })
    return op
  })
  const stopOp = `interrupt-${randomUUID()}`
  glass.say({ kind: 'interrupt', op: stopOp, chat: inF.chat, turn: turnsInF()[0] ?? '' })
  const backTold = await Promise.all(backOps.map(op => receiptOf(glass, op)))
  const stopTold = await receiptOf(glass, stopOp)
  releaseLoad()
  await Bun.sleep(QUIET_MS)
  const keptOfLoad = everyProfile.flatMap(profile => filesHolding(profile.home, loaded.map(line => line.pictures[0]!)))
  check(
    `those ${tookLoad.length} waiting lines are taken back, all at once, and the turn at work is stopped right behind them: every take-back is answered as withdrawn and the stop as interrupted, none of the ${load.length} lines is ever taken, no model is asked with one of the pictures or the words, and no file of any home holds a byte of the pictures`,
    backTold.every(receipt => receipt?.to === 'withdraw' && receipt.result.withdrawn === true) &&
      stopTold?.to === 'interrupt' &&
      stopTold.result.interrupted === true &&
      load.every(line => takenOf(inF, line.prompt.id).length === 0) &&
      loaded.every(line => nowhere(everyProfile, line.pictures[0]!)) &&
      !sibling.fixture.messageRequests().some(request => request.raw.includes('of the load, with the largest picture.') || request.raw.includes('said behind the load.')) &&
      keptOfLoad.length === 0,
    j({ back: backTold.map(receipt => (receipt?.to === 'withdraw' ? receipt.result.withdrawn : (receipt ?? null))), stopTold, taken: load.filter(line => takenOf(inF, line.prompt.id).length > 0).length, asked: loaded.filter(line => !nowhere(everyProfile, line.pictures[0]!)).length, keptOfLoad }),
  )
  const turnedOnce = turnedLoad[0]
  const turnedAgain = turnedOnce === undefined ? undefined : await said(glass, inF.chat, turnedOnce)
  check(
    'one of the lines the door turned away, sent again identical once the chat is free, is accepted and reaches the chat once with the bytes the phone sent',
    turnedOnce !== undefined && accepted(turnedAgain) && (await reachedOnce(inF, sibling, turnedOnce, FIRST_OF('F'))) && asked(sibling, turnedOnce.pictures[0]!).every(seen => seen.bytes === turnedOnce.pictures[0]!.bytes),
    j({ turnedAgain: turnedAgain ?? null, seen: turnedOnce === undefined ? null : seenOf(inF, sibling, turnedOnce) }),
  )

  console.log('§13 the door moves to the other profile’s daemon')
  const keeperPid = keeper.pid()
  await keeper.stop()
  const moved = (await daemonGone(keeperPid)) && (await chosen.keptBy(sibling.id))
  const inCAgain = moved ? await reads(chosen, begunC.sessionId, 'reads-c-again') : undefined
  const returned = await joins(chosen, 'says-again')
  const largeAgain = inCAgain === undefined ? undefined : await said(returned, inCAgain.chat, large)
  await Bun.sleep(QUIET_MS)
  check(
    'the other profile’s daemon takes the door, and the line with the largest picture that was delivered through the first keeper, sent again identical through the new one, is answered as said before: the log holds it once and the model’s requests hold its picture once each',
    moved && saidBefore(largeAgain) && inCAgain !== undefined && takenOf(inCAgain, large.prompt.id).length === 1 && askedAtMost(sibling, large.pictures[0]!) === 1,
    j({ moved, keeper: chosen.keeper(), largeAgain, taken: inCAgain === undefined ? null : takenOf(inCAgain, large.prompt.id).length }),
  )
  const afterMove = lineOf(AFTER_THE_MOVE, largestNoisePng(bounds.bytes, bounds.side, 90))
  const afterMoveSaid = inCAgain === undefined ? undefined : await said(returned, inCAgain.chat, afterMove)
  check(
    'a new line with the largest picture said through the new keeper is accepted and reaches the chat once with the bytes the phone sent, and the welcome there names the same bounds',
    accepted(afterMoveSaid) && inCAgain !== undefined && (await reachedOnce(inCAgain, sibling, afterMove, FIRST_OF('C'))) && (await answered(inCAgain, AFTER_THE_MOVE)) && j(welcomeOf(returned)?.features?.images) === j(bounds),
    j({ afterMoveSaid, welcome: welcomeOf(returned), asked: asked(sibling, afterMove.pictures[0]!) }),
  )

  console.log('§14 what is left when all of it is done')
  await Bun.sleep(QUIET_MS)
  const reached = everyPicture.filter(picture => !nowhere(everyProfile, picture))
  const unreached = everyPicture.filter(picture => nowhere(everyProfile, picture))
  const strayed = [
    ...keptOutside(keeper, reached, inA, inB).map(path => `the keeper’s home: ${path}`),
    ...keptOutside(sibling, reached, inC, inBegun, inF).map(path => `the other profile’s home: ${path}`),
    ...filesHolding(elsewhere.home, reached).map(path => `the other computer’s home: ${path}`),
  ]
  check(
    `the ${reached.length} pictures that reached a chat are held, in each home of the chosen computer, only by the transcript of a chat of that home this run said pictures into and by the snapshot Mercury keeps beside that very transcript to resume it, and by no file of the other computer’s home: no door’s folder, no daemon’s record, no log, no cache and no other chat holds a byte of them`,
    reached.length > 0 && strayed.length === 0,
    j(strayed),
  )
  const lingering = [keeper, sibling, elsewhere].flatMap((profile, n) => filesHolding(profile.home, [...unreached, ...clips]).map(path => `home ${n + 1} of 3: ${path}`))
  check(
    `the ${unreached.length} pictures that reached no chat, refused, sent under an id already used or taken back, and the ${clips.length} clips are in no file of any home at all, a chat’s transcript and its snapshot among them`,
    unreached.length > 0 && lingering.length === 0,
    j(lingering),
  )
} catch (error) {
  check('the proof ran to its end', false, error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error))
} finally {
  release()
  releaseLoad()
  hangUpEveryPhone()
  for (const computer of computers) await computer.close()
  removeScratch(scratch)
}

console.log(`\n${PROOF}: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
