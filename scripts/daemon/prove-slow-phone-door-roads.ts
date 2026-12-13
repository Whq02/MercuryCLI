#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat, Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import type { MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { wordsOf } from '../../src/daemon/phone-door/wire/session.ts'
import { ask, NODE, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { alive, chatsOf, doorPhone, type DoorPhone, freePort, hangUpEveryPhone, listens, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'the phone’s door on every system Mercury runs on: the daemon keeps it in src/daemon/run/phoneDoor.ts; each connection is judged by src/daemon/phone-door/fence.ts over the process otherEnd.ts names (lsof on macOS, /proc on Linux, tcpPeer of the native pack on Windows); pairing and the Tailscale road are src/daemon/phone-door/away; a chat’s acts and receipts are src/daemon/phone-door/chat/acts.ts; the family’s one door passes between daemons through the record in <first home>/phone-door'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const SAY_OK = 'Say ok.'
const KNOCK = 'KNOCK-THE-DOOR'
const LINE_ONE = 'A line said into the first profile.'
const ANSWER_ONE = 'ANSWER-FOR-THE-FIRST-PROFILE'
const LINE_TWO = 'A line said into the second profile.'
const ANSWER_TWO = 'ANSWER-FOR-THE-SECOND-PROFILE'
const BEGUN = 'A chat begun from the phone.'
const ANSWER_BEGUN = 'ANSWER-FOR-THE-CHAT-BEGUN'
const AFTER = 'A line said after the door moved.'
const ANSWER_AFTER = 'ANSWER-AFTER-THE-DOOR-MOVED'
const PHONE_COMMAND = pathToFileURL(join(import.meta.dir, '..', '..', 'src', 'commands', 'phone', 'phone.tsx')).href

type Kept = { on?: boolean; port?: number | null; host?: { home: string; pid: number } | null }
type Reply = { ok?: boolean; code?: string; error?: string; sessionId?: string; result?: unknown; door?: { state: 'open' | 'closed'; address?: string; reach?: string; setUp?: string; leftBehind?: string[] } }
type Answered = { status: number; body: string }
type Receipt = Extract<MachineFrame, { kind: 'receipt' }>['receipt']

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1800)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-roads-')))
const first = join(scratch, 'm')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
const rootOf = (id: number): string => join(scratch, `root-${id}`)
const workOf = (id: number): string => join(rootOf(id), 'work')
const forked = join(rootOf(1), 'forked')
const recordPath = join(first, 'phone-door', 'door.json')
const app = join(scratch, 'app')
const knocker = join(scratch, 'knock.cjs')
const knocked = join(scratch, 'knocked.json')
const tailscale = standInTailscale(scratch)
const serveHost = new URL(tailscale.address).host
const daemons = new Map<number, GateDaemon>()
const strangers: net.Server[] = []
const started = Date.now()

const slashed = (path: string): string => path.replaceAll('\\', '/')
const kept = (): Kept | null => (existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, 'utf8')) as Kept) : null)
const pidOf = (id: number): number => (JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid
const keeperOf = (): number | undefined => [...daemons.keys()].find(id => kept()?.host?.pid === pidOf(id))
const verb = (id: number, frame: Record<string, unknown>): Promise<Reply> => {
  const daemon = daemons.get(id)!
  return ask(daemon.sock, { proto: PROTO, auth: daemon.key, ...frame }) as Promise<Reply>
}
const door = (id: number, what: 'open' | 'close' | 'state' | 'pair'): Promise<Reply> => verb(id, { op: 'phone-door', do: what, ...(what === 'open' ? { agreed: true } : {}) })
const line = (id: number, prompt: string, targetSessionId?: string, workspaceDir = workOf(id)): Promise<Reply> => verb(id, { op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir, prompt, by: 'operator', ...(targetSessionId === undefined ? {} : { targetSessionId }) })
const typed = (id: number, word: string): string => {
  const ran = spawnSync(process.execPath, ['-e', `const phone = await import(${j(PHONE_COMMAND)}); console.log(String(await phone.phoneAnswer(${j(word)})))`], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MERCURY_'))), HOME: rootOf(id), MERCURY_CONFIG_DIR: homeOf(id), ...tailscale.env },
    encoding: 'utf8',
    timeout: 60_000,
  })
  return ran.status === 0 ? ran.stdout.trim() : `exit ${ran.status}: ${ran.stderr.slice(-600)}`
}

let port = 0
const local = (): string => `http://127.0.0.1:${port}`
const answered = async (asked: Promise<Response>): Promise<Answered> => {
  try {
    const answer = await asked
    return { status: answer.status, body: await answer.text() }
  } catch (error) {
    return { status: 0, body: String(error) }
  }
}
const onLocal = (init: RequestInit = {}): Promise<Answered> => answered(fetch(local() + PAIRING_PATH, { ...init, keepalive: false, headers: { Connection: 'close', ...(init.headers ?? {}) } }))
const onServe = (init: RequestInit = {}): Promise<Answered> =>
  answered(fetch(local() + PAIRING_PATH, { ...init, keepalive: false, headers: { Host: serveHost, Origin: tailscale.address, Connection: 'close', 'Content-Type': 'application/json', ...(init.headers ?? {}) } }))

const pocket = (life: string): DoorPhone => {
  const glass = doorPhone(local(), '', tailscale.address)
  glass.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life })
  return glass
}
const directoryOf = (glass: DoorPhone): Directory | undefined => glass.frames.findLast((frame): frame is Extract<MachineFrame, { kind: 'directory' }> => frame.kind === 'directory')?.directory
const chatIn = async (glass: DoorPhone, profile: number, session: string): Promise<Chat | undefined> => {
  const found = (): Chat | undefined => chatsOf(directoryOf(glass)).find(chat => chatNameOf(chat.id)?.profile === profile && chatNameOf(chat.id)?.session === session)
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const receiptOf = async (glass: DoorPhone, op: string): Promise<Receipt | undefined> => {
  const found = (): Receipt | undefined => glass.frames.find((frame): frame is Extract<MachineFrame, { kind: 'receipt' }> => frame.kind === 'receipt' && frame.op === op)?.receipt
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const says = (glass: DoorPhone, chat: Chat | undefined, words: string, id: string = randomUUID(), op = `say-${id}`): string => {
  glass.say({ kind: 'say', op, chat: chat?.id, prompt: { type: 'prompt', id, content: words, sent_at: new Date().toISOString() } })
  return op
}
const told = (glass: DoorPhone, text: string): Promise<unknown> => glass.sent(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes(text))
const promptsOf = (glass: DoorPhone, words: string): number => glass.entries().filter(frame => frame.entry.is === 'prompt' && wordsOf(frame.entry.prompt).endsWith(words)).length

try {
  port = await freePort()
  writePhoneApp(app)
  writeFileSync(
    knocker,
    `const fs = require('node:fs'), http = require('node:http')
const read = options => new Promise(done => {
  const asked = http.request({ host: '127.0.0.1', port: ${port}, ...options }, answer => {
    let body = ''
    answer.setEncoding('utf8').on('data', text => { body += text }).on('end', () => done({ status: answer.statusCode, body }))
  })
  asked.on('upgrade', (answer, socket) => { socket.destroy(); done({ status: answer.statusCode, body: 'upgraded' }) })
  asked.on('error', error => done({ status: 0, body: String(error) }))
  asked.end()
})
;(async () => {
  const list = await read({ path: ${j(PAIRING_PATH)} })
  const socket = await read({ path: '/door', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'ZG9vci1rbm9jay1rbm9jaw==', Origin: 'http://127.0.0.1:${port}' } })
  fs.writeFileSync(${j(knocked)}, JSON.stringify({ list, socket }))
  console.log('KNOCKED')
})()
`,
  )
  mkdirSync(forked, { recursive: true })
  for (const words of [['init', '-q'], ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) spawnSync('git', words, { cwd: forked })
  for (const id of [1, 2]) {
    mkdirSync(workOf(id), { recursive: true })
    seedFirstRun(homeOf(id), id === 1 ? [workOf(id), forked] : [workOf(id)])
    writeFileSync(join(homeOf(id), 'settings.json'), j({ guardrails: { allow: ['Bash'] }, phone: { port, app } }))
  }
  writeFileSync(join(first, 'profiles.json'), j({ profiles: [{ id: 2 }] }))
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: 'ok', whenSaid: SAY_OK },
      { kind: 'tool_use', name: 'Bash', input: { command: `'${slashed(NODE)}' '${slashed(knocker)}'`, description: 'knock', timeout: 60_000 }, whenSaid: KNOCK },
      { kind: 'text', text: 'done', whenBody: 'KNOCKED' },
      { kind: 'text', text: ANSWER_ONE, whenSaid: LINE_ONE },
      { kind: 'text', text: ANSWER_TWO, whenSaid: LINE_TWO },
      { kind: 'text', text: ANSWER_BEGUN, whenBody: BEGUN },
      { kind: 'text', text: ANSWER_AFTER, whenSaid: AFTER },
      ...Array.from({ length: 24 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const env = { ...tailscale.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', MERCURY_BOOT_PREFLIGHT: '0' }
  const start = async (id: number): Promise<void> => void daemons.set(id, await startGateDaemon(rootOf(id), env, homeOf(id)))
  const stop = async (id: number): Promise<void> => {
    const made = daemons.get(id)
    daemons.delete(id)
    if (made !== undefined) await stopGateDaemon(made)
  }

  console.log('§1 the door is turned on in profile 1, with a stand-in for Tailscale')
  await start(1)
  const begun = await line(1, SAY_OK)
  const sessionOne = begun.sessionId ?? ''
  const opened = await door(1, 'open')
  const published = existsSync(tailscale.proxy) ? (JSON.parse(readFileSync(tailscale.proxy, 'utf8')) as { TCP?: Record<string, { TCPForward?: string; TerminateTLS?: string }> }).TCP?.['443'] : undefined
  check(
    'the daemon opens the door on its port of this computer, asks Tailscale to forward its private address there with TLS ended by Tailscale, and names itself in the family’s record as the door’s keeper',
    begun.ok === true && opened.door?.state === 'open' && opened.door.address === local() && opened.door.reach === tailscale.address && (await listens(port)) && published?.TCPForward === `127.0.0.1:${port}` && published.TerminateTLS === serveHost && kept()?.on === true && kept()?.host?.pid === pidOf(1),
    j({ begun, opened, published, kept: kept(), asked: tailscale.asked() }),
  )

  console.log('§2 who is on the other end of a connection')
  const outside = await onLocal()
  check('this proof, a process outside every Mercury session, is taken at the local address and asked to pair', outside.status === 401 && outside.body.includes('"pair"'), j(outside))
  const knock = await line(1, KNOCK, sessionOne)
  await untilAsync(() => existsSync(knocked), WAIT_MS, 50)
  const inside = existsSync(knocked) ? (JSON.parse(readFileSync(knocked, 'utf8')) as { list: Answered; socket: Answered }) : undefined
  console.log(`  the door answered the session’s own shell: ${inside?.list.body.trim() ?? 'nothing'}`)
  check(
    'a command the session itself runs asks for the list and is refused as a process that cannot be the operator, with what to do instead',
    knock.ok === true && inside?.list.status === 403 && inside.list.body.includes('acts for the operator') && inside.list.body.includes('Open the door’s address in a browser of your own or on your phone'),
    j({ knock, inside }),
  )
  check('the same command asks for the socket with the door’s own origin and is refused the same way', inside?.socket.status === 403 && inside.socket.body.includes('acts for the operator'), j(inside))

  console.log('§3 pairing')
  tailscale.present('one')
  const code = new URLSearchParams(new URL(opened.door?.setUp ?? local()).hash.slice(1)).get('pair') ?? ''
  const unknown = await onServe()
  const wrong = await onServe({ method: 'POST', body: j({ device: 'pocket-phone', code: 'WRONGCODE000' }) })
  const paired = await onServe({ method: 'POST', body: j({ device: 'pocket-phone', code }) })
  const again = await onServe()
  check(
    'a device Tailscale names on the private address is asked for the code, a wrong code pairs nothing, the code pairs it once, and from then on it is let in with no code and no cookie',
    code !== '' && unknown.status === 401 && wrong.status === 401 && paired.status === 204 && again.status === 200 && again.body.includes('pocket-phone'),
    j({ code: code !== '', unknown, wrong, paired, again, whois: tailscale.peers() }),
  )
  const spent = await onServe({ method: 'POST', body: j({ device: 'another-phone', code }) })
  tailscale.present('guest')
  const guest = await onServe()
  tailscale.present('one')
  check('the code is spent, and a device of another Tailscale account is told the address is for the owner’s devices', spent.status !== 204 && guest.status === 403 && guest.body.includes('same Tailscale account'), j({ spent, guest }))
  const listedPhones = ((await verb(1, { op: 'phone-door', do: 'act', name: 'phones', params: {} })).result as { phones?: Array<{ name: string; by: string }> } | undefined)?.phones ?? []
  check('the operator’s list holds the one phone, by its Tailscale name', listedPhones.length === 1 && listedPhones[0]!.name === 'phone-one' && listedPhones[0]!.by === 'tailscale', j(listedPhones))

  console.log('§4 what the door serves at a path')
  const phonesFile = join(first, 'phone-door', 'away', 'phones.json')
  const at = (path: string): Promise<Answered> => answered(fetch(local() + path, { keepalive: false, headers: { Connection: 'close' } }))
  tailscale.present('none')
  const page = await at('/install.html')
  const climbs = ['/..%2Faway%2Fphones.json', '/..%5Caway%5Cphones.json', `/${encodeURIComponent(phonesFile)}`, '/NUL', '/CON.html']
  const climbed: Answered[] = []
  for (const path of climbs) climbed.push(await at(path))
  tailscale.present('one')
  check(
    'the set-up page is served at the local address, and no path leaves the app’s folder for the file that holds the paired phones: not with .., not with the other slash, not as a whole path, nor is a device’s name a file of the app',
    existsSync(phonesFile) && page.status === 200 && page.body.includes('setup') && climbed.every(answer => answer.status === 404 && !answer.body.includes('pocket-phone')),
    j({ kept: existsSync(phonesFile), page, climbed: climbed.map((answer, index) => ({ path: climbs[index], ...answer, body: answer.body.slice(0, 160) })) }),
  )

  console.log('§5 a chat through the door, and what each act is answered')
  const glass = pocket('life-1')
  const chatOne = await chatIn(glass, 1, sessionOne)
  if (chatOne !== undefined) glass.say({ kind: 'watch', chat: chatOne.id, after: 0 })
  const lineId = randomUUID()
  const firstSay = await receiptOf(glass, says(glass, chatOne, LINE_ONE, lineId))
  const heardOne = (await told(glass, ANSWER_ONE)) !== undefined
  check(
    'the phone is welcomed and sent the list, a line it says into a chat is answered as accepted, and the chat’s log brings the line and the reply',
    glass.frames.some(frame => frame.kind === 'welcome') && chatOne !== undefined && firstSay?.to === 'say' && firstSay.result.accepted === true && heardOne && promptsOf(glass, LINE_ONE) === 1,
    j({ kinds: glass.frames.map(frame => frame.kind), firstSay, heardOne }),
  )
  const secondSay = await receiptOf(glass, says(glass, chatOne, LINE_ONE, lineId, 'say-again'))
  check('the same line sent again is answered as a duplicate and is not said twice', secondSay?.to === 'say' && secondSay.result.accepted === false && promptsOf(glass, LINE_ONE) === 1, j({ secondSay, prompts: promptsOf(glass, LINE_ONE) }))
  const firstThere = await line(1, SAY_OK, undefined, forked)
  const chatThere = await chatIn(glass, 1, firstThere.sessionId ?? '')
  const folder = directoryOf(glass)?.profiles.find(profile => profile.id === '1')?.folders.find(listed => listed.chats.some(chat => chat.id === chatThere?.id))
  glass.say({ kind: 'start', op: 'start-1', profile: '1', folder: folder?.id, prompt: { type: 'prompt', id: randomUUID(), content: BEGUN, sent_at: new Date().toISOString() } })
  const startReceipt = await receiptOf(glass, 'start-1')
  const begunChat = startReceipt?.to === 'start' ? startReceipt.chat : undefined
  const begunListed = await untilAsync(() => chatsOf(directoryOf(glass)).some(chat => chat.id === begunChat), WAIT_MS, 25)
  if (begunChat !== undefined) glass.say({ kind: 'watch', chat: begunChat, after: 0 })
  const heardBegun = (await told(glass, ANSWER_BEGUN)) !== undefined
  check('a chat begun from the phone in a folder that holds one already is answered with the chat it became, the list holds it, and its reply is read', firstThere.ok === true && folder !== undefined && begunChat !== undefined && begunChat !== chatThere?.id && begunListed && heardBegun, j({ firstThere: firstThere.ok, folder: folder?.id, startReceipt, begunListed, heardBegun, log: glass.entries().filter(frame => frame.chat === begunChat).map(frame => (frame.entry.is === 'row' ? `${frame.n} row ${frame.entry.row.type}${frame.entry.row.type === 'text' ? ` ${frame.entry.row.text}` : ''}` : `${frame.n} ${frame.entry.is}`)) }))

  console.log('§6 a second profile behind the same door')
  await start(2)
  const begunTwo = await line(2, SAY_OK)
  const sessionTwo = begunTwo.sessionId ?? ''
  const chatTwo = await chatIn(glass, 2, sessionTwo)
  const stoodBy = await door(2, 'state')
  check(
    'profile 2’s daemon starts beside the keeper and leaves it the door, and the phone’s list holds both profiles with their chats',
    begunTwo.ok === true && chatTwo !== undefined && keeperOf() === 1 && stoodBy.ok === false && (stoodBy.error ?? '').includes('kept by profile 1’s Mercury daemon') && (directoryOf(glass)?.profiles.map(profile => profile.id).join() ?? '') === '1,2',
    j({ begunTwo, stoodBy, kept: kept(), profiles: directoryOf(glass)?.profiles.map(profile => profile.id) }),
  )
  if (chatTwo !== undefined) glass.say({ kind: 'watch', chat: chatTwo.id, after: 0 })
  const sayTwo = await receiptOf(glass, says(glass, chatTwo, LINE_TWO))
  const heardTwo = (await told(glass, ANSWER_TWO)) !== undefined
  check('a line said into a chat of profile 2 is accepted through profile 1’s door and answered by profile 2’s session', sayTwo?.to === 'say' && sayTwo.result.accepted === true && heardTwo, j({ sayTwo, heardTwo }))
  const typedInTwo = typed(2, '')
  check('/phone typed in a window of profile 2 says where the one door stands', typedInTwo.startsWith(`The phone’s door is on: Tailscale publishes ${tailscale.address}`) && typedInTwo.includes('Paired: phone-one'), typedInTwo)

  console.log('§7 the daemon that keeps the door ends, and the phone comes back')
  const headBefore = glass.entries().filter(frame => frame.chat === chatTwo?.id).reduce((most, frame) => Math.max(most, frame.n), 0)
  const publishedBefore = tailscale.asked().filter(call => call.startsWith('serve --bg')).length
  const before = pidOf(1)
  await stop(1)
  const moved = await untilAsync(async () => !alive(before) && keeperOf() === 2 && (await listens(port)), WAIT_MS, 25)
  check('the daemon of profile 2 takes the door by itself, on the same port, and names itself in the record', moved, j({ kept: kept(), listens: await listens(port) }))
  const back = await onServe()
  check(
    'the phone is let in again with no code, and Tailscale is asked to publish nothing more',
    back.status === 200 && back.body.includes('pocket-phone') && tailscale.asked().filter(call => call.startsWith('serve --bg')).length === publishedBefore,
    j({ back, asked: tailscale.asked() }),
  )
  const returned = pocket('life-2')
  const chatTwoAgain = await chatIn(returned, 2, sessionTwo)
  const chatOneAgain = await chatIn(returned, 1, sessionOne)
  if (chatTwoAgain !== undefined) returned.say({ kind: 'watch', chat: chatTwoAgain.id, after: headBefore })
  const sayAfter = await receiptOf(returned, says(returned, chatTwoAgain, AFTER))
  const heardAfter = (await told(returned, ANSWER_AFTER)) !== undefined
  const reread = returned.entries().filter(frame => frame.chat === chatTwoAgain?.id && frame.n <= headBefore).length
  check(
    'on a new connection the list still holds both profiles’ chats under the names they had, and the chat it watched goes on after the last line it had been sent, with none sent twice',
    chatTwoAgain?.id === chatTwo?.id && chatOneAgain?.id === chatOne?.id && sayAfter?.to === 'say' && sayAfter.result.accepted === true && heardAfter && headBefore > 0 && reread === 0,
    j({ ids: [chatTwo?.id, chatTwoAgain?.id, chatOne?.id, chatOneAgain?.id], sayAfter, heardAfter, headBefore, reread }),
  )
  const sayToTheStopped = await receiptOf(returned, says(returned, chatOneAgain, 'A line for a profile whose daemon is not running.'))
  check(
    'a line for a chat of profile 1, whose daemon no longer runs, is answered as not delivered, in words that name the profile',
    sayToTheStopped?.to === 'not_delivered' && sayToTheStopped.words.includes('Profile 1'),
    j(sayToTheStopped),
  )

  console.log('§8 the door is turned off')
  const closed = await door(2, 'close')
  check(
    'the keeper closes the door, takes its private address down, and the record says off: nothing listens, and the phone’s connection is ended',
    closed.door?.state === 'closed' && !(await listens(port)) && !existsSync(tailscale.proxy) && kept()?.on === false && tailscale.asked().includes('serve --tls-terminated-tcp=443 off'),
    j({ closed, kept: kept(), asked: tailscale.asked() }),
  )

  console.log('§9 another program on the door’s port')
  const stranger = net.createServer(socket => socket.destroy())
  strangers.push(stranger)
  await new Promise<void>(listening => stranger.listen(port, '127.0.0.1', () => listening()))
  const refusedOn = await door(2, 'open')
  check('with another program on its port the door is not opened, and the daemon says the port is taken', refusedOn.ok === false && (refusedOn.error ?? '').includes(`Port ${port} on this computer is taken by another program`), j(refusedOn))
  const stoodOn = `${recordPath}.staged`
  writeFileSync(stoodOn, j({ ...(JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>), on: true, host: null }))
  renameSync(stoodOn, recordPath)
  const besideAStranger = await door(2, 'close')
  check(
    '/phone off beside that program turns the door off in its record and names what still listens there as a program that is not Mercury’s',
    besideAStranger.ok === false && besideAStranger.error === `The phone’s door is turned off, and a program that is not Mercury’s listens on port ${port}.` && kept()?.on === false,
    j({ besideAStranger, kept: kept() }),
  )
} finally {
  hangUpEveryPhone()
  for (const stranger of strangers) stranger.close()
  for (const made of daemons.values()) await stopGateDaemon(made).catch(() => undefined)
  removeScratch(scratch)
}

console.log(`\nprove-slow-phone-door-roads: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
