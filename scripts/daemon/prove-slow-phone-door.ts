#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { createDecipheriv, createECDH, createHash, createHmac, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import WebSocket from 'ws'
import { predecessorSockPath } from '../../src/daemon/control/controlSocket.ts'
import { pairPhones } from '../../src/daemon/phone-door/away/pairing.ts'
import { openPhoneDoor } from '../../src/daemon/phone-door/door.ts'
import { fenceOf, type Judged } from '../../src/daemon/phone-door/fence.ts'
import { underFamilyDoorLock, writeDoorRecord } from '../../src/daemon/phone-door/record.ts'
import { openListener } from '../../src/daemon/phone-door/listener.ts'
import { doorRequests } from '../../src/daemon/phone-door/requests.ts'
import { withLocalModelsInUse } from '../../src/daemon/phone-door/logins.ts'
import { type Asked, chatIdOf, chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat, Directory, Login } from '../../src/daemon/phone-door/wire/directory.ts'
import { type MachineFrame, machineFrame, type PhoneFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { pairing, PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { REACH_PATH, reach } from '../../src/daemon/phone-door/wire/reach.ts'
import { type Receipt, wordsOf } from '../../src/daemon/phone-door/wire/session.ts'
import { faultText, readJson } from '../../src/daemon/phone-door/wire/shape.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { writePhoneApp } from '../lib/doorPhone.ts'
import { ask, DIST, NODE, runUnder, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nextBuild } from '../lib/nextBuild.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { type StandInPeer, type StandInTailscale, standInTailscale, type TailscaleShape } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT = 'the phone’s door is src/daemon/phone-door/: the listener, the judge of each connection (fence.ts over controlGate.ts standingOfPeer), the requests, the machine and the directory; the daemon keeps it in src/daemon/run/phoneDoor.ts, and /phone reaches it through the verb phone-door'
const PROTO = 22
const UNBOUNDED_REVS = { begin: () => ({ floor: 0, through: Number.MAX_SAFE_INTEGER }), reserve: async () => null }
const WAIT_MS = 30_000
const FIRST_LINE = 'Read the home page and say what it holds.'
const SECOND_LINE = 'Sum the week up in three lines.'
const TO_THE_EARLIER_DAEMON = 'A-LINE-FOR-THE-CHAT-THE-EARLIER-DAEMON-HOLDS'
const SERVE_ORIGIN = 'https://mac.tail.example'
const CENSUS = join(import.meta.dir, '..', 'ui', 'fsCensusPreload.cjs')
const CENSUS_WINDOW_MS = 10_000
const LOGINS_ARE_READ_AGAIN_WITHIN_MS = 41_000
const NOWHERE = 'http://127.0.0.1:1'
const LONG_SLEEP = `sleep 8.0${process.pid}`
const CUT_SLEEP = `sleep 90.0${process.pid}`
const STAYING_SLEEP = `sleep 70.0${process.pid}`
const STOPPED_BY_THE_DOOR = 'stopped: phone’s door closed'
const STOPPED_BY_THE_UNPAIRING = 'stopped: phone unpaired'
const DOOR_CUT_RESULT = 'Cut off: the phone’s door closed before this command finished. Check before running it again.'
const DOOR_CUT_LINE = '[Request cut off during tool use: the phone’s door closed]'
const UNPAIRED_NOT_ANSWERED = 'Cut off: the phone was unpaired before this was answered. It did not run; ask again if you still want it.'
const NO_CLIENT = 'no operator client is attached'
const SEATS_OF_A_SEEDED_HOME = 5
const PHONE_COMMAND = join(import.meta.dir, '..', '..', 'src', 'commands', 'phone', 'phone.tsx')

const KNOCK = `async (port, pairingPath, out) => {
const fs = require('node:fs'), http = require('node:http')
const origin = 'http://127.0.0.1:' + port
const read = options => new Promise(done => {
  const asked = http.request({ host: '127.0.0.1', port, ...options }, answer => {
    let body = ''
    answer.setEncoding('utf8').on('data', text => { body += text }).on('end', () => done({ status: answer.statusCode, body }))
  })
  asked.on('upgrade', (answer, socket) => { socket.destroy(); done({ status: answer.statusCode, body: 'upgraded' }) })
  asked.on('error', error => done({ status: 0, body: String(error) }))
  asked.end()
})
fs.writeFileSync(out, JSON.stringify({
  list: await read({ path: pairingPath }),
  socket: await read({ path: '/door', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'ZG9vci1rbm9jay1rbm9jaw==', Origin: origin } }),
}))
return 'KNOCKED'
}`

type Answered = { status: number; body: string; retry?: boolean }
type Knocked = { list: Answered; socket: Answered }
type DoorReply = { ok?: boolean; error?: string; result?: unknown; door?: { state: 'open' | 'closed'; address?: string; reach?: string; answered?: boolean; appTakenAt?: string | null; setUp?: string; leftBehind?: string[]; stopped?: string[]; unanswered?: string[]; heldElsewhere?: number } }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const within = <T>(wanted: Promise<T>, otherwise: T, limitMs = WAIT_MS): Promise<T> =>
  new Promise(done => {
    const limit = setTimeout(() => done(otherwise), limitMs)
    void wanted.then(value => {
      clearTimeout(limit)
      done(value)
    })
  })

function freePort(): Promise<number> {
  return new Promise(done => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => done(port))
    })
  })
}

const listens = (port: number): Promise<boolean> =>
  new Promise(done => {
    const probe = net.connect(port, '127.0.0.1')
    probe.on('connect', () => {
      probe.destroy()
      done(true)
    })
    probe.on('error', () => done(false))
  })

function asked(port: number, host: string, path = '/', headers: readonly string[] = []): Promise<Answered> {
  return new Promise(done => {
    const conn = net.connect(port, '127.0.0.1', () => conn.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\n${headers.map(line => line + '\r\n').join('')}Connection: close\r\n\r\n`))
    let heard = ''
    conn
      .setEncoding('utf8')
      .on('data', text => (heard += text))
      .on('error', error => (heard ||= String(error)))
      .on('close', () => done({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(heard)?.[1] ?? 0), body: heard.slice(heard.indexOf('\r\n\r\n') + 4), retry: /\r\nRetry-After: 1\r\n/i.test(heard) }))
  })
}

type Phone = {
  readonly frames: MachineFrame[]
  readonly faults: string[]
  closed(): Promise<{ code: number; words: string }>
  refused(): Promise<Answered>
  say(frame: PhoneFrame | Record<string, unknown>): void
  heard<K extends MachineFrame['kind']>(kind: K, holds?: (frame: Extract<MachineFrame, { kind: K }>) => boolean, from?: number): Promise<Extract<MachineFrame, { kind: K }> | undefined>
  hangUp(): void
}

const phones: Phone[] = []
let cookie: string | null = null

function phone(origin: string, sentOrigin: string | null = origin, sentCookie: string | null = cookie, host?: string, login?: string): Phone {
  const frames: MachineFrame[] = []
  const faults: string[] = []
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/door`, { ...(sentOrigin === null ? {} : { origin: sentOrigin }), headers: { ...(sentCookie === null ? {} : { Cookie: sentCookie }), ...(host ? { Host: host } : {}), ...(login ? { 'Tailscale-User-Login': login } : {}) } })
  const queued: string[] = []
  const opened = new Promise<void>(done => socket.on('open', () => done()))
  socket.on('open', () => {
    for (const data of queued.splice(0)) socket.send(data)
  })
  socket.on('message', data => {
    const read = readJson(machineFrame, data.toString(), 'frame')
    if (read.ok) frames.push(read.value)
    else faults.push(faultText(read.fault))
  })
  socket.on('error', () => undefined)
  const closed = new Promise<{ code: number; words: string }>(done => socket.on('close', (code, reason) => done({ code, words: reason.toString() })))
  const refused = new Promise<Answered>(done =>
    socket.on('unexpected-response', (_request, answer) => {
      let body = ''
      answer.setEncoding('utf8').on('data', text => (body += text)).on('end', () => done({ status: answer.statusCode ?? 0, body }))
    }),
  )
  const made: Phone = {
    frames,
    faults,
    closed: () => within(closed, { code: 0, words: `still open after ${WAIT_MS / 1000} s` }),
    refused: () => within(Promise.race([refused, opened.then(() => ({ status: 101, body: 'the socket was opened' }))]), { status: 0, body: `no answer within ${WAIT_MS / 1000} s` }),
    say(frame) {
      const data = JSON.stringify(frame)
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
      else queued.push(data)
    },
    async heard(kind, holds = () => true, from = 0) {
      type Wanted = Extract<MachineFrame, { kind: typeof kind }>
      const find = (): Wanted | undefined => frames.slice(from).find((frame): frame is Wanted => frame.kind === kind && holds(frame as Wanted))
      await untilAsync(() => find() !== undefined, WAIT_MS, 25)
      return find()
    },
    hangUp: () => socket.terminate(),
  }
  phones.push(made)
  return made
}

type WayOut = { readonly url: string; readonly asked: string[] }

function wayOut(): Promise<WayOut> {
  const asked: string[] = []
  const hostOf = (method: string, target: string): string => {
    if (method === 'CONNECT') return target
    try {
      const url = new URL(target)
      return `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`
    } catch {
      return target
    }
  }
  return new Promise(made => {
    const server = net.createServer(socket => {
      socket.on('error', () => undefined)
      socket.once('data', first => {
        const [method = '', target = ''] = (first.toString('latin1').split('\r\n')[0] ?? '').split(' ')
        asked.push(hostOf(method, target))
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      })
    })
    server.unref()
    server.listen(0, '127.0.0.1', () => made({ url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, asked }))
  })
}

const onlyThrough = (out: WayOut): Record<string, string> => ({ HTTPS_PROXY: out.url, HTTP_PROXY: out.url, NO_PROXY: '127.0.0.1,localhost' })

const hello = (life: string, device = 'proof-phone'): PhoneFrame => ({ kind: 'hello', wire: 1, device, life }) as PhoneFrame
const saying = (op: string, chat: Chat['id'], words: string): PhoneFrame => ({ kind: 'say', op, chat, prompt: { type: 'prompt', id: randomUUID(), content: words, sent_at: new Date().toISOString() } }) as PhoneFrame

type SessionRecord = { sessionId: string; workspaceId: string; parkedAt?: number; parkReason?: string; parkRequestedAt?: number; lastTurnSettledAt?: number; phoneHold?: { pid: number; letGo?: string }; phoneFace?: string }

function recordIn(home: string, holds: (rec: SessionRecord) => boolean): SessionRecord | undefined {
  try {
    return Object.values((JSON.parse(readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, SessionRecord> }).workers).find(holds)
  } catch {
    return undefined
  }
}

function transcriptIn(home: string, session: string): string {
  const projects = join(home, 'projects')
  const file = (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${session}.jsonl`)).find(path => existsSync(path))
  return file === undefined ? '' : readFileSync(file, 'utf8')
}

function asksIn(home: string, session: string): unknown[] {
  try {
    return (JSON.parse(readFileSync(join(home, 'daemon', 'session-asks', `${session}.json`), 'utf8')) as { asks: unknown[] }).asks
  } catch {
    return []
  }
}

function waitingIn(home: string, session: string): string[] {
  try {
    return (JSON.parse(readFileSync(join(home, 'daemon', 'session-facts', `${session}.json`), 'utf8')) as { queue: Array<{ value: string }> }).queue.map(line => line.value)
  } catch {
    return []
  }
}

const running = (marker: string): boolean => spawnSync('pgrep', ['-f', marker]).status === 0
const chatsOf = (directory: Directory | undefined): Chat[] => (directory?.profiles ?? []).flatMap(profile => profile.folders.flatMap(folder => folder.chats))
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function awayFixtures(scratch: string) {
  const report = join(scratch, 'push.json')
  const push = join(scratch, 'push.mjs')
  const tailscale = standInTailscale(scratch)
  writeFileSync(push, `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(report + '.ready')}, 'ready')
let posts = 0
const original = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const address = new URL(url.url ?? url)
  if (['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) return original(url, init)
  if (address.href !== 'https://fixture.push.apple.com/test') throw new Error('Not a fixture destination')
  const index = ++posts
  if (index === 1) await new Promise(resolve => setImmediate(resolve))
  writeFileSync(${JSON.stringify(report)} + index, JSON.stringify({method:init.method,headers:Object.fromEntries(new Headers(init.headers)),bytes:Buffer.from(init.body).toString('base64url')}))
  return new Response(null,{status:201})
}
`)
  return { tailscale, proxy: tailscale.proxy, report, address: tailscale.address, env: { ...tailscale.env, NODE_OPTIONS: `--import=${pathToFileURL(push).href}` } }
}

function readNotice(path: string, applicationKey: string, key: ReturnType<typeof createECDH>, auth: Buffer): unknown {
  const { method, headers, bytes } = JSON.parse(readFileSync(path,'utf8'))
  if (method !== 'POST' || headers['content-encoding'] !== 'aes128gcm' || !/^[A-Za-z0-9_-]{32}$/.test(headers.topic) || !(Number(headers.ttl) > 0 && Number(headers.ttl) <= 60)) return null
  const token = /^vapid t=([^,]+), k=(.+)$/.exec(headers.authorization)
  if (!token || token[2] !== applicationKey) return null
  const [head, data, signature] = token[1]!.split('.')
  const { aud, exp, sub } = JSON.parse(Buffer.from(data!, 'base64url').toString())
  if (aud !== 'https://fixture.push.apple.com' || sub !== 'https://mercury-cli.ai/' || !(exp > Date.now()/1000 && exp <= Date.now()/1000 + 86400)) return null
  const point = Buffer.from(applicationKey,'base64url')
  const publicKey = createPublicKey({ format:'jwk', key:{ kty:'EC', crv:'P-256', x:point.subarray(1,33).toString('base64url'), y:point.subarray(33).toString('base64url') } })
  if (!verify('sha256', Buffer.from(`${head}.${data}`), { key:publicKey, dsaEncoding:'ieee-p1363' }, Buffer.from(signature!, 'base64url'))) return null
  const raw = Buffer.from(bytes,'base64url')
  if (raw.length > 4096 || raw.readUInt32BE(16) !== 4096 || raw[20] !== 65) return null
  const peer = raw.subarray(21,86)
  const mac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest()
  const ikm = mac(mac(auth,key.computeSecret(peer)), Buffer.concat([Buffer.from('WebPush: info\0'), key.getPublicKey(), peer, Buffer.of(1)]))
  const expand = (name: string) => mac(mac(raw.subarray(0,16), ikm),Buffer.from(`Content-Encoding: ${name}\0\x01`))
  const decipher = createDecipheriv('aes-128-gcm',expand('aes128gcm').subarray(0,16),expand('nonce').subarray(0,12))
  decipher.setAuthTag(raw.subarray(-16))
  const clear = Buffer.concat([decipher.update(raw.subarray(86,-16)),decipher.final()])
  return clear.at(-1) === 2 ? JSON.parse(clear.subarray(0,-1).toString()) : null
}

async function pairFirst(origin: string, setUp: string) {
  if (!setUp) throw new Error('The operator did not get a setup URL.')
  const opening = new URLSearchParams(new URL(setUp).hash.slice(1))
  const pair = (code: string) => fetch(origin + PAIRING_PATH, { method:'POST', headers:{ Origin:origin, 'Content-Type':'application/json' }, body:JSON.stringify({device:'proof-phone',code}) })
  const before = await fetch(origin + PAIRING_PATH)
  const code = opening.get('pair')!
  if (before.status !== 401 || !code) throw new Error('A new phone must receive a challenge before the list and an opening must carry a code.')
  const wrong = await pair('wrong')
  check('before pairing there is no machine; a typo still offers the current code', before.status === 401 && (await before.json() as {pair?:string}).pair === 'code' && wrong.status === 401 && (await wrong.json() as {pair?:string}).pair === 'code' && Date.parse(opening.get('expires')!) > Date.now() + 8*60000)
  const response = await pair(code.toLowerCase())
  const set = response.headers.get('set-cookie') ?? ''
  const repeated = await pair(code)
  check('the code is single-use and the persistent cookie stays with the host and out of scripts', response.status === 204 && set.startsWith('mercury-phone-local=') && !set.includes('Secure') && !set.includes('Domain=') && ['HttpOnly','SameSite=Strict','Path=/'].every(part => set.includes(part)) && repeated.status === 401 && (await repeated.json() as {pair?:string}).pair === 'closed')
  return set.split(';')[0]!
}

const setupOf = (address: string) => new URLSearchParams(new URL(address).hash.slice(1))
const setupRead = (origin: string, setup: string | null, from = origin) => fetch(origin + '/phone/setup', {
  method: 'POST', headers: { Origin: from, Host: new URL(from).host, 'Content-Type': 'application/json' }, body: JSON.stringify({ setup }),
})

async function awayClose(away: ReturnType<typeof awayFixtures>, enable: () => Promise<unknown>, close: () => Promise<DoorReply>) {
  await enable()
  writeFileSync(away.proxy + '.hold', 'keep')
  const warning = async (state: string) => {
    const result = await close()
    const words = result.door?.leftBehind?.join(' ') ?? ''
    check(`off with the local door ${state} reports the Tailscale address it could not remove`,
      result.door?.state === 'closed' && existsSync(away.proxy) && words.includes(away.address) && words.includes('Tailscale refused to remove') && words.includes('points at the closed door') && !words.includes('Start Tailscale'))
  }
  await warning('open')
  await warning('already closed')
  writeFileSync(away.proxy + '.hold', '')
  away.tailscale.become('stopped')
  const unavailable = await close()
  check('an unreachable Tailscale is distinguished from a refusal', unavailable.door?.leftBehind?.some(line => line.includes('Start Tailscale, then type /phone off.')) === true && existsSync(away.proxy))
  away.tailscale.become('running')
  const retried = await close()
  check('after Tailscale recovers a cold off removes the remembered proxy and reports nothing left behind',
    retried.door?.state === 'closed' && !retried.door.leftBehind?.length && !existsSync(away.proxy))
}

async function awayChecks({origin,home,away,chat,session,setUp,act,check}: {
  origin:string; home:string; away:ReturnType<typeof awayFixtures>; chat:string; session:string
  setUp: () => Promise<string>
  act: (name:string, params?:Record<string,unknown>) => Promise<unknown>
  check: (label:string, ok:boolean, detail?:string) => void
}) {
  const serve = await act('serve-on') as {state?:string;address?:string}
  check('the stand-in serves only the private address with the door as its proxy', serve?.state === 'on' && serve.address === away.address && existsSync(away.proxy) && readFileSync(away.proxy, 'utf8').includes(new URL(origin).host) && readFileSync(away.proxy, 'utf8').includes('TerminateTLS'))
  const invitation = new URLSearchParams(new URL(await setUp()).hash.slice(1))
  const host = new URL(away.address).host
  if (serve?.state !== 'on') return
  const remote = (peer: StandInPeer, code = invitation.get('pair')) => {
    away.tailscale.present(peer)
    return fetch(origin + PAIRING_PATH, { method:'POST', keepalive: false, headers:{Host:host, Origin:away.address, Connection: 'close', 'Content-Type':'application/json'}, body:JSON.stringify({device:'second',code}) })
  }
  const browser = (peer: StandInPeer, sent: Record<string, string> = {}) => {
    away.tailscale.present(peer)
    return fetch(origin + PAIRING_PATH, { keepalive: false, headers: { Host: host, Origin: away.address, Connection: 'close', ...sent } })
  }
  check('another login cannot redeem the code', (await remote('guest')).status === 403)
  for (const peer of ['guest', 'unreadable'] as const) {
    const refused = await browser(peer)
    check(`a phone with ${peer} identity gets a way back on the phone`, refused.status === 403 && (await refused.text()).trim() === 'This address is for the computer owner’s devices. Sign this device in to the same Tailscale account as the computer, then open the address again.')
  }
  const own = await remote('self')
  check('this computer identified by its own stable ID is told only to open the address on the phone', own.status === 403 && (await own.text()).trim() === 'Open this address on your phone.')
  const delayed = await browser('timeout')
  check('an identity lookup that does not answer gets an empty retry reply', delayed.status === 503 && delayed.headers.get('retry-after') === '1' && await delayed.text() === '')
  check('without a vouched peer the Serve address refuses even plausible headers', (await browser('none', { 'Tailscale-User-Login':'owner@example.test', 'X-Forwarded-For':'100.64.0.2' })).status === 403 && (await browser('unreadable')).status === 403)
  away.tailscale.present('timeout')
  const page = await fetch(origin + '/', { keepalive: false, headers: { Host: host, 'Sec-Fetch-Dest': 'document', Accept: 'text/html', Connection: 'close' } })
  const retryWords = await page.text()
  check('a document timeout shows one manual retry without a redirect or automatic loop', page.status === 503 && retryWords.includes('Try again') && retryWords.includes('location.reload()') && !retryWords.includes('refresh'))
  const notAttempted = await remote('timeout')
  const before = away.tailscale.calls()
  const firstLook = performance.now()
  const wrong = await remote('one', 'wrong')
  const withFence = Math.round(performance.now() - firstLook)
  check('a wrong code starts no reach check after the connection is judged', wrong.status === 401 && away.tailscale.calls() === before)
  writeFileSync(away.proxy, 'null')
  writeFileSync(away.proxy + '.slow', 'yes')
  const publishing = act('serve-on')
  const waiting = await untilAsync(() => existsSync(away.proxy + '.started'), WAIT_MS, 25)
  const start = performance.now()
  const redeemed = await remote('one')
  const ms = Math.round(performance.now() - start)
  const verified = existsSync(away.proxy + '.verified')
  writeFileSync(away.proxy + '.resume', 'go')
  await publishing
  check(`pairing reads back the private mapping within 2 s despite a pending serve-on (${ms} ms)`, waiting && verified && redeemed.status === 204 && ms < 2000)
  check(`a timed-out pairing POST never spends the code (one complete stand-in connection including the fence: ${withFence} ms)`, notAttempted.status === 503 && notAttempted.headers.get('retry-after') === '1' && await notAttempted.text() === '' && redeemed.status === 204)
  check('the owner with the code pairs through Serve once', invitation.get('address') === away.address && redeemed.status === 204 && (await remote('one')).status === 401)
  if (redeemed.status !== 204) return
  const set = redeemed.headers.get('set-cookie') ?? ''
  check('Serve keeps a host-only secure cookie', set.startsWith('__Host-mercury-phone=') && !set.includes('Domain=') && ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/'].every(part => set.includes(part)))
  const remoteCookie = set.split(';')[0]!
  away.tailscale.present('none')
  check('only the local name admits its cookie on loopback', (await fetch(origin + PAIRING_PATH, { keepalive: false, headers: { Connection: 'close', Cookie: (cookie ?? '').replace('mercury-phone-local=', '__Host-mercury-phone=') } })).status === 401)
  check('a removed and re-added phone with the same name needs its own code', (await browser('rejoined', { Cookie: remoteCookie })).status === 401)
  const other = await browser('two', { Cookie: remoteCookie })
  const beforeIdentity = away.tailscale.peers().length
  const anotherBrowser = await browser('one')
  check('one accepted connection costs one lookup of its loopback peer', away.tailscale.peers().length === beforeIdentity + 1 && /^whois --json --proto=tcp 127[.]0[.]0[.]1:[0-9]+$/.test(away.tailscale.peers().at(-1) ?? ''))
  check('a second browser on the paired node needs no code and another node has no place even with its cookie', anotherBrowser.status === 200 && (await anotherBrowser.json() as {device:string}).device === 'second' && other.status === 401)
  away.tailscale.present('none')
  check('the remote cookie cannot be used on loopback', (await fetch(origin + PAIRING_PATH,{keepalive:false,headers:{Cookie:remoteCookie,Connection:'close'}})).status === 401)
  away.tailscale.present('one')
  const headers = { Host:host,Origin:away.address,Connection:'close' }
  const reached = readJson(reach, await (await fetch(origin + REACH_PATH, {headers})).text(), 'reach')
  check('the remote page is told only the verified secure origin', reached.ok && reached.value.addresses.join() === away.address)
  if (!existsSync(away.report + '.ready')) throw new Error('The push stand-in did not start')
  const key = createECDH('prime256v1')
  const auth = randomBytes(16)
  const registration = { endpoint:'https://fixture.push.apple.com/test', keys:{p256dh:key.generateKeys().toString('base64url'),auth:auth.toString('base64url')} }
  const push = (method: string, body?: unknown) => fetch(origin + '/phone/push',{method,headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)})
  for (const method of ['POST', 'DELETE']) check(`notification ${method} requires the origin`, (await fetch(origin + '/phone/push', { method, headers: { Host:host, Cookie:remoteCookie, 'Tailscale-User-Login':'owner@example.test' } })).status === 403)
  const applicationKey = (await (await push('GET')).json() as {key:string}).key
  check('an unrecognized endpoint is refused and an Apple subscription is accepted', (await push('POST',{...registration,endpoint:'https://example.invalid/test'})).status === 400 && (await push('POST',registration)).status === 204)
  const first = randomUUID()
  const latest = randomUUID()
  const asks = join(home, 'daemon', 'session-asks')
  mkdirSync(asks, { recursive: true })
  const pending = [first, randomUUID(), latest].map(requestId => ({ requestId, toolUseId: requestId, toolName: 'Write', input: { text: 'private text' }, askedAt: Date.now(), limitMs: 60000 }))
  const announced = performance.now()
  writeFileSync(join(asks, `${session}.json`), JSON.stringify({ schema: 1, sessionId: session, asks: pending }))
  const notice = async (index: number) => {
    const path = away.report + index
    return await untilAsync(() => existsSync(path), WAIT_MS, 25) && readNotice(path, applicationKey, key, auth)
  }
  const packet = await notice(1)
  const elapsed = Math.round(performance.now() - announced)
  check(`the signed notification arrived within one second (${elapsed} ms) and decrypts to just the live chat and ask`, elapsed <= 1000 && JSON.stringify(packet) === JSON.stringify({ chat, ask: first }))
  check('only the newest ask follows an in-flight notification for this chat', JSON.stringify(await notice(2)) === JSON.stringify({ chat, ask: latest }) && !existsSync(away.report + 3))
  const browsers = [phone(origin, away.address, null, host), phone(origin, away.address, null, host)]
  for (const [index, browser] of browsers.entries()) browser.say(hello('browser-' + index, 'second'))
  const welcomed = await Promise.all(browsers.map(browser => browser.heard('welcome')))
  check('two browsers with no cookie are connected to one named phone', welcomed.every(Boolean) && JSON.stringify(await act('phones')).includes('phone-one'))
  check('unsubscribe and unpair cut further access', (await push('DELETE')).status === 204 && (await act('unpair',{device:'second'}) as {removed:boolean})?.removed === true && (await push('GET')).status === 401)
  check('unpair ends both live browsers and neither can return', (await Promise.all(browsers.map(browser => browser.closed()))).every(end => end.code !== 0) && (await browser('one')).status === 401)
  away.tailscale.present('none')
  const taggedCode = new URLSearchParams(new URL(await setUp()).hash.slice(1)).get('pair')
  check('a tagged node pairs by code and its own stable ID, never by an absent login', (await remote('tagged', taggedCode)).status === 204 && (await browser('tagged')).status === 200 && (await browser('two')).status === 401)
  await act('unpair', { device: 'second' })
  away.tailscale.present('none')
  check('off removes only the owned proxy', (await act('serve-off') as {state:string})?.state === 'off' && !existsSync(away.proxy))
}

type CensusWindow = { t: number; reason: string; top: Array<[string, number]> }

async function idleWindow(census: string, pid: number, from: number): Promise<CensusWindow | undefined> {
  const read = (): CensusWindow | undefined => {
    const file = join(census, `census-${pid}.jsonl`)
    if (!existsSync(file)) return undefined
    const windows = readFileSync(file, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line) as CensusWindow)
    return windows.find(window => window.reason === 'tick' && window.t - CENSUS_WINDOW_MS >= from)
  }
  await untilAsync(() => read() !== undefined, Math.max(0, from - Date.now()) + 3 * CENSUS_WINDOW_MS, 250)
  return read()
}

const doorsOwnReads = (window: CensusWindow | undefined): Array<[string, number]> =>
  (window?.top ?? []).filter(([op]) => op.includes('/phone-door/') || (op.startsWith('statSync ') && (op.includes('/session-facts/') || op.includes('/session-asks/'))))

const TWO_WINDOWS = 'A chat with two windows.'
const SOVEREIGN_WRITE = 'WRITE-FOUR'
const heldFile = (folder: string, name: string): string => join(folder, `held-${name}.txt`)
const QUESTION = { questions: [{ question: 'Which database?', header: 'Database', options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: 'A server' }], multiSelect: false }] }
const REVIEW = { summary: 'A page that lists the week.', blockers: [], specFiles: [] }

function chatTurns(talk: string, free: string): ScriptedTurn[] {
  const writes = (folder: string, name: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Write', input: { file_path: heldFile(folder, name), content: `${name}\n` }, whenSaid: `WRITE-${name.toUpperCase()}` })
  const wrote = (name: string): ScriptedTurn => ({ kind: 'text', text: `WROTE-${name.toUpperCase()}`, whenBody: `held-${name}.txt` })
  return [
    { kind: 'text', text: 'ok', whenSaid: TWO_WINDOWS },
    { kind: 'text', text: 'HEARD-THE-TERMINAL', whenSaid: 'FROM-THE-TERMINAL' },
    { kind: 'text', text: 'HEARD-THE-PHONE', whenSaid: 'FROM-THE-PHONE' },
    writes(talk, 'one'),
    wrote('one'),
    writes(talk, 'two'),
    wrote('two'),
    { kind: 'tool_use', name: 'AskUserQuestion', input: QUESTION, whenSaid: 'ASK-A-QUESTION' },
    { kind: 'text', text: 'CHOSE-SQLITE', whenBody: 'User has answered your questions' },
    { kind: 'tool_use', name: 'ApolloReview', input: REVIEW, whenSaid: 'REVIEW-THE-PLAN' },
    { kind: 'text', text: 'BUILDING', whenBody: REVIEW.summary },
    writes(talk, 'three'),
    writes(free, 'four'),
    wrote('four'),
    { kind: 'text', text: 'BEGUN-BY-THE-PHONE', whenBody: 'BEGIN-FROM-THE-PHONE' },
  ]
}

async function chatChecks({ origin, home, talk, free, forked, line, control, check }: {
  origin: string
  home: string
  talk: string
  free: string
  forked: string
  line: (workspaceDir: string, prompt: string, targetSessionId?: string) => Promise<{ ok?: boolean; error?: string }>
  control: (frame: Record<string, unknown>) => Promise<{ ok?: boolean; outcome?: string; detail?: string; error?: string; sessionId?: string }>
  check: (label: string, ok: boolean, detail?: string) => void
}): Promise<void> {
  type EntryFrame = Extract<MachineFrame, { kind: 'entry' }>
  type AsksFile = { asks?: Array<{ requestId: string }>; settled?: Array<{ requestId: string; how: string; by?: string; allow?: boolean }> }
  const attached = (): Promise<{ ok?: boolean }> => control({ op: 'screen-presence', clientKind: 'screen' })
  const beat = setInterval(() => void attached(), 5000)
  const glass = phone(origin)
  try {
    const present = await attached()
    glass.say(hello('life-chat'))
    const begun = await line(talk, TWO_WINDOWS)
    const chat = chatsOf((await glass.heard('directory', frame => chatsOf(frame.directory).some(found => found.title === TWO_WINDOWS)))?.directory).find(found => found.title === TWO_WINDOWS)?.id
    const session = chat === undefined ? undefined : chatNameOf(chat)?.session
    if (present.ok !== true || begun.ok !== true || chat === undefined || session === undefined) {
      check('a terminal is attached, and a chat is started for the two windows and listed', false, JSON.stringify({ present, begun }))
      return
    }
    const asksOf = (of: string): AsksFile => {
      const file = join(home, 'daemon', 'session-asks', `${of}.json`)
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as AsksFile) : {}
    }
    const standing = (): string[] => (asksOf(session).asks ?? []).map(asked => asked.requestId)
    const leftAs = (id: string | undefined): NonNullable<AsksFile['settled']>[number] | undefined => (asksOf(session).settled ?? []).find(told => told.requestId === id)
    const logged = (holds: (entry: EntryFrame['entry']) => boolean, from = 0): Promise<EntryFrame | undefined> => glass.heard('entry', frame => frame.chat === chat && holds(frame.entry), from)
    const text = (words: string, from = 0): Promise<EntryFrame | undefined> => logged(entry => entry.is === 'row' && entry.row.type === 'text' && entry.row.text === words, from)
    const receipt = (op: string): Promise<Extract<MachineFrame, { kind: 'receipt' }> | undefined> => glass.heard('receipt', frame => frame.op === op)
    const asked = async (from: number): Promise<Extract<EntryFrame['entry'], { is: 'ask' }> | undefined> => {
      const frame = await logged(entry => entry.is === 'ask', from)
      return frame?.entry.is === 'ask' ? frame.entry : undefined
    }
    const settled = async (ask: string | undefined, from: number): Promise<Extract<EntryFrame['entry'], { is: 'settled' }> | undefined> => {
      const frame = await logged(entry => entry.is === 'settled' && entry.ask === ask, from)
      return frame?.entry.is === 'settled' ? frame.entry : undefined
    }
    const answer = (op: string, ask: string | undefined, given: Record<string, unknown>): void => {
      if (ask !== undefined) glass.say({ kind: 'answer', op, chat, ask, answer: given })
    }
    const operatorAnswers = (ask: string | undefined, allow: boolean): Promise<{ outcome?: string; detail?: string }> => control({ op: 'sessionControl', action: 'answer-permission', sessionId: session, by: 'operator', requestId: ask ?? '', allow })
    const refusedAnswer = async (ask: string | undefined, given: Record<string, unknown>): Promise<string> => {
      const op = randomUUID()
      answer(op, ask, given)
      const told = await receipt(op)
      return told?.receipt.to === 'not_answered' ? told.receipt.words : `not refused: ${JSON.stringify(told?.receipt)}`
    }
    const modeOf = (of: string): string | undefined => {
      const file = join(home, 'daemon', 'session-facts', `${of}.json`)
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { permissionMode?: string }).permissionMode : undefined
    }

    glass.say({ kind: 'watch', chat, after: 0 })
    const caughtUp = await glass.heard('watching', frame => frame.chat === chat)
    const typed = await line(talk, 'FROM-THE-TERMINAL', session)
    const shown = await logged(entry => entry.is === 'prompt' && wordsOf(entry.prompt) === 'FROM-THE-TERMINAL')
    check('a line typed at the terminal shows on the phone as a line of no phone, and so does the session’s reply', caughtUp !== undefined && typed.ok === true && shown?.entry.is === 'prompt' && shown.entry.prompt.origin?.kind !== 'phone' && (await text('HEARD-THE-TERMINAL')) !== undefined, JSON.stringify({ typed, shown }))

    const lineId = randomUUID()
    const fromPhone = { type: 'prompt', id: lineId, content: 'FROM-THE-PHONE', sent_at: new Date().toISOString() }
    glass.say({ kind: 'say', op: lineId, chat, prompt: fromPhone })
    const took = await receipt(lineId)
    const back = await logged(entry => entry.is === 'prompt' && entry.prompt.id === lineId)
    const heardPhone = await text('HEARD-THE-PHONE')
    const againOp = randomUUID()
    glass.say({ kind: 'say', op: againOp, chat, prompt: fromPhone })
    const twice = await receipt(againOp)
    check(
      'a line said on the phone goes into the same session: taken, answered by the session, back under the phone’s own id as that phone’s, and a duplicate when it is sent again',
      took?.receipt.to === 'say' && took.receipt.result.accepted === true && back?.entry.is === 'prompt' && JSON.stringify(back.entry.prompt.origin) === JSON.stringify({ kind: 'phone', device: 'proof-phone' }) && heardPhone !== undefined && twice?.receipt.to === 'say' && twice.receipt.result.accepted === false,
      JSON.stringify({ took, back, twice }),
    )

    const moded = await control({ op: 'sessionControl', action: 'set-permission-mode', sessionId: session, by: 'operator', mode: 'default' })
    const from1 = glass.frames.length
    await line(talk, 'WRITE-ONE', session)
    const ask1 = await asked(from1)
    const call1 = glass.frames.findIndex((frame, at) => at >= from1 && frame.kind === 'entry' && frame.chat === chat && frame.entry.is === 'row' && frame.entry.row.type === 'tool_call' && frame.entry.row.call_id === ask1?.request.tool_use_id)
    const at1 = glass.frames.findIndex(frame => frame.kind === 'entry' && frame.entry.is === 'ask' && frame.entry.id === ask1?.id)
    check('an ask stands on both: in the asks file the terminal draws its card from, and on the phone as an entry after the call it asks about', ask1?.request.tool_name === 'Write' && call1 >= 0 && call1 < at1 && standing().includes(ask1.id), JSON.stringify({ moded, ask1, call1, at1, standing: standing() }))
    const swapped = await refusedAnswer(ask1?.id, { outcome: 'allow', input: { file_path: heldFile(talk, 'swapped'), content: 'not what was shown\n' } })
    const invented = await refusedAnswer(ask1?.id, { outcome: 'allow', rules: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'userSettings' }] })
    check(
      'an allow that carries another input, or a rule the ask did not suggest, comes back not answered with the words, on the socket that sent it: the ask still stands and nothing is written',
      swapped.includes('carries no input') && invented.includes('only the rules the ask itself suggested') && standing().includes(ask1?.id ?? '') && !existsSync(heldFile(talk, 'one')) && !existsSync(heldFile(talk, 'swapped')),
      JSON.stringify({ swapped, invented, standing: standing() }),
    )
    const answer1 = randomUUID()
    answer(answer1, ask1?.id, { outcome: 'allow' })
    const taken1 = await receipt(answer1)
    const settled1 = await settled(ask1?.id, from1)
    const wrote1 = await text('WROTE-ONE', from1)
    const late1 = await operatorAnswers(ask1?.id, false)
    const left1 = leftAs(ask1?.id)
    check(
      'answered on the phone it is taken once: the phone is told taken, the log settles it as that phone’s allow, the file is written, the asks file holds it no more and says who answered, and the terminal’s later answer is refused',
      taken1?.receipt.to === 'answer' && taken1.receipt.taken === true && settled1?.by.kind === 'phone' && settled1.by.device === 'proof-phone' && settled1.answer.outcome === 'allow' && wrote1 !== undefined && existsSync(heldFile(talk, 'one')) && !standing().includes(ask1?.id ?? '') && left1?.how === 'answered' && left1.by === 'phone:proof-phone' && left1.allow === true && late1.outcome === 'refused',
      JSON.stringify({ taken1, settled1, left1, late1, standing: standing() }),
    )

    const from2 = glass.frames.length
    await line(talk, 'WRITE-TWO', session)
    const ask2 = await asked(from2)
    const first2 = await operatorAnswers(ask2?.id, true)
    const settled2 = await settled(ask2?.id, from2)
    const answer2 = randomUUID()
    answer(answer2, ask2?.id, { outcome: 'deny', message: 'too late' })
    const late2 = await receipt(answer2)
    const wrote2 = await text('WROTE-TWO', from2)
    check(
      'answered at the terminal, the next ask is settled on the phone as the terminal’s allow, and the phone’s later answer is told not taken',
      first2.outcome === 'applied' && settled2?.by.kind === 'terminal' && settled2.answer.outcome === 'allow' && late2?.receipt.to === 'answer' && late2.receipt.taken === false && wrote2 !== undefined && existsSync(heldFile(talk, 'two')) && leftAs(ask1?.id) !== undefined && leftAs(ask2?.id)?.by === 'operator',
      JSON.stringify({ first2, settled2, late2, settled: asksOf(session).settled }),
    )

    const fromQ = glass.frames.length
    await line(talk, 'ASK-A-QUESTION', session)
    const askQ = await asked(fromQ)
    const strayKey = await refusedAnswer(askQ?.id, { outcome: 'allow', input: { answers: { 'A question nobody asked': 'yes' } } })
    const answerQ = randomUUID()
    answer(answerQ, askQ?.id, { outcome: 'allow', input: { answers: { 'Which database?': 'SQLite' } } })
    const takenQ = await receipt(answerQ)
    const reported = await logged(entry => entry.is === 'row' && entry.row.type === 'tool_result' && entry.row.call_id === askQ?.request.tool_use_id, fromQ)
    const choseQ = await text('CHOSE-SQLITE', fromQ)
    check(
      'a question with choices stands on the phone with its options; an answer under a key that is no question of it comes back not answered, and the answer under its own question, sent next on the same socket, is taken and reported by the tool',
      askQ?.request.tool_name === 'AskUserQuestion' && JSON.stringify(askQ.request.input) === JSON.stringify(QUESTION) && strayKey.includes('a question that was not asked') && takenQ?.receipt.to === 'answer' && takenQ.receipt.taken === true && reported?.entry.is === 'row' && reported.entry.row.type === 'tool_result' && reported.entry.row.status === 'ok' && reported.entry.row.output.includes('"Which database?" -> "SQLite"') && choseQ !== undefined,
      JSON.stringify({ askQ, strayKey, takenQ, reported }),
    )

    const planning = await control({ op: 'sessionControl', action: 'set-permission-mode', sessionId: session, by: 'operator', mode: 'apollo' })
    const fromP = glass.frames.length
    await line(talk, 'REVIEW-THE-PLAN', session)
    const askP = await asked(fromP)
    const bare = await refusedAnswer(askP?.id, { outcome: 'allow' })
    const modeHeld = modeOf(session)
    const answerP = randomUUID()
    answer(answerP, askP?.id, { outcome: 'allow', input: { decision: 'build-ask-first' } })
    const takenP = await receipt(answerP)
    const building = await text('BUILDING', fromP)
    const modeMoved = await untilAsync(() => modeOf(session) === 'default', WAIT_MS, 50)
    check(
      'a plan to approve stands on the phone; a bare allow comes back not answered and the session stays in Apollo; allowed to build and ask first, it leaves Apollo for the default mode as the terminal’s card moves it',
      planning.outcome === 'applied' && askP?.request.tool_name === 'ApolloReview' && bare.includes('names its decision') && modeHeld === 'apollo' && takenP?.receipt.to === 'answer' && takenP.receipt.taken === true && building !== undefined && modeMoved,
      JSON.stringify({ planning, askP, bare, modeHeld, takenP, mode: modeOf(session) }),
    )

    const turns = (): string[] => glass.frames.flatMap(frame => (frame.kind === 'entry' && frame.chat === chat && frame.entry.is === 'row' && frame.entry.row.type === 'turn' && frame.entry.row.state === 'started' ? [frame.entry.row.turn_id] : []))
    const before3 = turns().at(-1)
    const from3 = glass.frames.length
    await line(talk, 'WRITE-THREE', session)
    const ask3 = await asked(from3)
    const running = turns().at(-1)
    const staleOp = randomUUID()
    glass.say({ kind: 'interrupt', op: staleOp, chat, turn: before3 ?? '' })
    const missed = await receipt(staleOp)
    const stillAsked = standing().includes(ask3?.id ?? '')
    const stopOp = randomUUID()
    glass.say({ kind: 'interrupt', op: stopOp, chat, turn: running ?? '' })
    const cut = await receipt(stopOp)
    const ended3 = await logged(entry => entry.is === 'row' && entry.row.type === 'outcome' && entry.row.turn_id === running, from3)
    const settled3 = await settled(ask3?.id, from3)
    check(
      'a stop that names the turn before stops nothing and the ask still stands; the stop that names the turn at work cuts it: its outcome is interrupted, its ask is settled by the turn’s end, and nothing is written',
      before3 !== undefined && running !== undefined && running !== before3 && ask3 !== undefined && missed?.receipt.to === 'interrupt' && missed.receipt.result.interrupted === false && stillAsked && cut?.receipt.to === 'interrupt' && cut.receipt.result.interrupted === true && ended3?.entry.is === 'row' && ended3.entry.row.type === 'outcome' && ended3.entry.row.status === 'interrupted' && settled3?.by.kind === 'turn_end' && !existsSync(heldFile(talk, 'three')),
      JSON.stringify({ before3, running, missed, stillAsked, cut, ended3, settled3 }),
    )

    const from4 = glass.frames.length
    const seated = await control({ op: 'sessionAdmit', workspaceDir: free, permissionMode: 'sovereign', permissionModeTyped: true, bypassConsent: true, by: 'operator' })
    const freeSession = seated.sessionId ?? ''
    const freeChat = chatIdOf({ profile: 1, session: freeSession })
    const sent4 = await line(free, SOVEREIGN_WRITE, freeSession)
    await glass.heard('directory', frame => chatsOf(frame.directory).some(found => found.id === freeChat), from4)
    glass.say({ kind: 'watch', chat: freeChat, after: 0 })
    const wrote4 = await glass.heard('entry', frame => frame.chat === freeChat && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === 'WROTE-FOUR', from4)
    const log4 = glass.frames.slice(from4).flatMap(frame => (frame.kind === 'entry' && frame.chat === freeChat ? [frame.entry] : []))
    const mode4 = modeOf(freeSession)
    check(
      'a Sovereign session asks nothing: its write runs, the phone is sent the call and its result and no ask, and its asks file holds none',
      seated.ok === true && sent4.ok === true && mode4 === 'sovereign' && wrote4 !== undefined && existsSync(heldFile(free, 'four')) && log4.some(entry => entry.is === 'row' && entry.row.type === 'tool_call') && log4.some(entry => entry.is === 'row' && entry.row.type === 'tool_result') && !log4.some(entry => entry.is === 'ask') && (asksOf(freeSession).asks ?? []).length === 0,
      JSON.stringify({ seated, sent4, mode4, log: log4.map(entry => (entry.is === 'row' ? entry.row.type : entry.is)), asks: asksOf(freeSession) }),
    )
    const fromS = glass.frames.length
    const foldersNow = (): Directory['profiles'][number]['folders'] => glass.frames.findLast(frame => frame.kind === 'directory')?.directory.profiles.flatMap(profile => profile.folders) ?? []
    const begins = (folder: string): { op: string; line: string } => {
      const sentAs = { op: randomUUID(), line: randomUUID() }
      glass.say({ kind: 'start', op: sentAs.op, profile: '1', folder, prompt: { type: 'prompt', id: sentAs.line, content: 'BEGIN-FROM-THE-PHONE', sent_at: new Date().toISOString() } })
      return sentAs
    }
    type Seat = { sessionId?: string; pid?: number; attachedAt?: number; endedAt?: number; parkedAt?: number; stoppedAt?: number }
    const seatsNow = (): Seat[] => Object.values((JSON.parse(readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, Seat> }).workers)
    const holdsASeat = (seat: Seat): boolean => seat.endedAt === undefined && ((seat.pid !== undefined && alive(seat.pid)) || seat.attachedAt !== undefined)
    const takesItsSeat = (of: string | undefined): Promise<boolean> => untilAsync(() => seatsNow().some(seat => seat.sessionId === of && holdsASeat(seat)), WAIT_MS, 50)
    const spokenToLetGo = await untilAsync(() => seatsNow().some(seat => seat.sessionId === session && seat.parkedAt !== undefined && !holdsASeat(seat)), WAIT_MS, 50)
    const firstThere = await control({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: forked, prompt: 'Say ok.', by: 'operator' })
    const firstChat = chatIdOf({ profile: 1, session: firstThere.sessionId ?? '' })
    await glass.heard('directory', frame => chatsOf(frame.directory).some(found => found.id === firstChat), fromS)
    const forkedFolder = foldersNow().find(folder => folder.chats.some(found => found.id === firstChat))
    await takesItsSeat(firstThere.sessionId)
    const filling: string[] = []
    while (seatsNow().filter(holdsASeat).length < SEATS_OF_A_SEEDED_HOME && filling.length < SEATS_OF_A_SEEDED_HOME) {
      const more = await control({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: forked, prompt: 'Say ok.', by: 'operator' })
      if (more.ok !== true || more.sessionId === undefined || !(await takesItsSeat(more.sessionId))) break
      filling.push(more.sessionId)
    }
    const seatsTaken = seatsNow().filter(holdsASeat).length
    const crowded = begins(forkedFolder?.id ?? '')
    const noSeat = await receipt(crowded.op)
    const stoppedFree = await control({ op: 'sessionControl', action: 'stop', sessionId: freeSession, by: 'operator' })
    const seatFreed = await untilAsync(() => seatsNow().some(seat => seat.sessionId === freeSession && seat.stoppedAt !== undefined), WAIT_MS, 50)
    const roomy = begins(forkedFolder?.id ?? '')
    const begunThere = await receipt(roomy.op)
    const begunChat = begunThere?.receipt.to === 'start' ? begunThere.receipt.chat : ''
    glass.say({ kind: 'watch', chat: begunChat, after: 0 })
    const begunLine = await glass.heard('entry', frame => frame.chat === begunChat && frame.entry.is === 'prompt' && frame.entry.prompt.id === roomy.line, fromS)
    const begunReply = await glass.heard('entry', frame => frame.chat === begunChat && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === 'BEGUN-BY-THE-PHONE', fromS)
    const nowhere = begins('1.000000000000')
    const noFolder = await receipt(nowhere.op)
    const thereNow = foldersNow().find(folder => folder.id === forkedFolder?.id)?.chats.map(found => found.id) ?? []
    check(
      'a chat begun on the phone is a new session of that folder: with every seat taken, counted from the daemon’s own records once the chat the phone spoke into has come to rest and been let go, it is answered not delivered in the daemon’s own sentence and nothing is left to begin later; with a seat free the receipt names the chat, a watch of it is answered at once, its first line is that phone’s under the phone’s own id and the session replies; a folder that is not listed is refused',
      spokenToLetGo && firstThere.ok === true && forkedFolder !== undefined && seatsTaken === SEATS_OF_A_SEEDED_HOME && noSeat?.receipt.to === 'not_delivered' && noSeat.receipt.words.includes('every seat is taken') && stoppedFree.outcome === 'applied' && seatFreed && begunChat !== '' && !glass.frames.slice(fromS).some(frame => frame.kind === 'gone' && frame.chat === begunChat) && begunLine?.entry.is === 'prompt' && JSON.stringify(begunLine.entry.prompt.origin) === JSON.stringify({ kind: 'phone', device: 'proof-phone' }) && begunReply !== undefined && noFolder?.receipt.to === 'refused' && noFolder.receipt.why === 'no_such_folder' && thereNow.length === filling.length + 2 && thereNow.includes(begunChat),
      JSON.stringify({ first: firstThere.ok, folder: forkedFolder?.id, spokenToLetGo, filling: filling.length, seatsTaken, noSeat: noSeat?.receipt, stopped: stoppedFree.outcome, seatFreed, begun: begunThere?.receipt, toldGone: glass.frames.slice(fromS).some(frame => frame.kind === 'gone' && frame.chat === begunChat), line: begunLine?.entry.is === 'prompt' ? begunLine.entry.prompt.origin : null, log: glass.frames.slice(fromS).flatMap(frame => (frame.kind === 'entry' && frame.chat === begunChat ? [frame.entry.is === 'row' ? `${frame.entry.row.type}${frame.entry.row.type === 'text' ? ` ${frame.entry.row.text}` : ''}` : frame.entry.is] : [])), noFolder: noFolder?.receipt, thereNow }),
    )
    const firstLineOf = (of: string): unknown => glass.frames.flatMap(frame => (frame.kind === 'entry' && frame.chat === of && frame.entry.is === 'prompt' ? [frame.entry.prompt.content] : []))[0]
    check(
      'a chat’s first line reaches the phone as his words alone, without the note Mercury puts before it for the model: in a folder worked in directly and in a worktree of its own',
      firstLineOf(chat) === TWO_WINDOWS && firstLineOf(begunChat) === 'BEGIN-FROM-THE-PHONE',
      JSON.stringify({ shared: firstLineOf(chat), worktree: firstLineOf(begunChat) }),
    )
    const wholly = phone(origin)
    wholly.say(hello('life-wholly'))
    wholly.say({ kind: 'watch', chat, after: 0 })
    const wholeHead = (await wholly.heard('watching', frame => frame.chat === chat))?.head ?? 0
    const heldBy = (of: Phone): Map<number, string> => new Map(of.frames.flatMap(frame => (frame.kind === 'entry' && frame.chat === chat ? [[frame.n, JSON.stringify(frame)] as const] : [])))
    const pager = phone(origin)
    pager.say(hello('life-pager'))
    pager.say({ kind: 'watch', chat, after: 0, least: 4 })
    const atEnd = await pager.heard('watching', frame => frame.chat === chat)
    const windowHeld = [...heldBy(pager).keys()]
    const pagesHeard: Array<{ first: number; before: number; sent: number }> = []
    for (let before = atEnd?.first ?? 1; before > 1 && pagesHeard.length < 80; before = pagesHeard.at(-1)?.first ?? 1) {
      const had = pager.frames.length
      pager.say({ kind: 'earlier', chat, before, least: 4 })
      const page = await pager.heard('page', frame => frame.chat === chat, had)
      if (page === undefined) break
      pagesHeard.push({ first: page.first, before: page.before, sent: pager.frames.slice(had).filter(frame => frame.kind === 'entry').length })
    }
    const inTurn = atEnd?.within === undefined ? undefined : wholly.frames.find(frame => frame.kind === 'entry' && frame.chat === chat && frame.n === atEnd.within?.n)
    check(
      'a phone that asks a real door for the end of a chat is sent its last entries and told where they begin, and when that is inside a turn, which turn; asking for earlier, page after page, it comes to hold every entry once, each the one a phone that watched from the first holds under that number',
      wholeHead > 12 &&
        atEnd !== undefined &&
        atEnd.head === wholeHead &&
        atEnd.first !== undefined &&
        atEnd.first > 1 &&
        JSON.stringify(windowHeld) === JSON.stringify(Array.from({ length: wholeHead - atEnd.first + 1 }, (_, at) => (atEnd.first ?? 1) + at)) &&
        windowHeld.length >= 4 &&
        (atEnd.within === undefined || (inTurn?.kind === 'entry' && inTurn.entry.is === 'row' && inTurn.entry.row.type === 'turn' && inTurn.entry.row.turn_id === atEnd.within.turn && inTurn.at === atEnd.within.at && atEnd.within.n < atEnd.first)) &&
        pagesHeard.length > 1 &&
        pagesHeard.every((page, at) => page.before === (at === 0 ? atEnd.first : pagesHeard[at - 1]?.first) && page.sent === page.before - page.first) &&
        pagesHeard.at(-1)?.first === 1 &&
        heldBy(pager).size === wholeHead &&
        [...heldBy(wholly)].every(([n, entry]) => heldBy(pager).get(n) === entry) &&
        pager.faults.length === 0,
      JSON.stringify({ wholeHead, atEnd, window: [windowHeld[0], windowHeld.at(-1)], pages: pagesHeard, held: heldBy(pager).size, faults: pager.faults }),
    )
    check('every frame of the two chats reads by the wire’s own reader', glass.faults.length === 0, glass.faults.join(' | '))
  } finally {
    clearInterval(beat)
    glass.hangUp()
  }
}

if (process.platform === 'win32') skipProof('prove-slow-phone-door', 'it stands a browser and a Tailscale in with sh scripts and finds and ends the commands it starts with pgrep and pkill, which Windows has not; the door on Windows is held by prove-slow-phone-door-other-end and prove-slow-phone-door-roads')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-')))
const root = join(scratch, 'here')
const home = join(root, 'home')
const work = join(root, 'work')
const notes = join(root, 'notes')
const talk = join(root, 'talk')
const free = join(root, 'free')
const forked = join(root, 'forked')
const app = join(scratch, 'app')
const knocker = join(scratch, 'knock.cjs')
const knocked = join(scratch, 'knocked.json')
const unattendedWork = join(scratch, 'unattended', 'work')
const youngWork = join(scratch, 'young', 'work')
const idlers: GateDaemon[] = []
let daemon: GateDaemon | undefined
let earlier: number | undefined
const started = Date.now()
const BROWSER_SAW = join(scratch, 'browser.txt')
const BROWSER = join(scratch, 'browser.sh')
writeFileSync(BROWSER, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${BROWSER_SAW}'\n`, { mode: 0o755 })
const NO_BROWSER = '/usr/bin/false'
const browserSaw = (): string => (existsSync(BROWSER_SAW) ? readFileSync(BROWSER_SAW, 'utf8').trim().split('\n').at(-1) ?? '' : '')
const ofTheCommand = (said: string, at = root, browser = BROWSER): string => {
  const ran = spawnSync(process.execPath, ['-e', `const phone = await import(${JSON.stringify(PHONE_COMMAND)}); console.log(String(${said}))`], { env: { PATH: process.env.PATH, HOME: at, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: join(at, 'home'), BROWSER: browser }, encoding: 'utf8', timeout: 60_000 })
  return ran.status === 0 ? ran.stdout.trim() : `exit ${ran.status}: ${ran.stderr.slice(-600)}`
}
const typed = (word: string, at = root, browser = BROWSER): string => ofTheCommand(`await phone.phoneAnswer(${JSON.stringify(word)})`, at, browser)
const answeredTheCard = (yes: boolean, at: string): string => ofTheCommand(`await phone.afterTheCard('on', ${yes})`, at)
const typedBeside = async (said: string, at: string): Promise<string> => {
  const child = spawn(process.execPath, ['-e', `const phone = await import(${JSON.stringify(PHONE_COMMAND)}); console.log(String(${said}))`], { env: { PATH: process.env.PATH, HOME: at, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: join(at, 'home'), BROWSER }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8').on('data', text => (out += text))
  child.stderr.setEncoding('utf8').on('data', text => (err += text))
  const code = await new Promise<number | null>(done => child.on('close', done))
  return code === 0 ? out.trim() : `exit ${code}: ${err.slice(-600)}`
}

try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  for (const folder of [work, notes, talk, free, forked, join(app, 'assets')]) mkdirSync(folder, { recursive: true })
  for (const words of [['init', '-q'], ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) spawnSync('git', words, { cwd: forked })
  writePhoneApp(app, '<!doctype html><title>first build</title>')
  writeFileSync(join(app, 'assets', 'clip.mp4'), Buffer.alloc(300, 7))
  writeFileSync(knocker, `(${KNOCK})(...process.argv.slice(2)).then(console.log)`)
  seedFirstRun(home, [work, notes, talk, free, forked])
  const settings = (phoneApp: string | undefined): void => writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash'] }, phone: { port, ...(phoneApp === undefined ? {} : { app: phoneApp }) } }))
  settings(undefined)
  const fixture = await startFixtureApi(
    [
      { kind: 'tool_use', name: 'Bash', input: { command: `'${NODE}' '${knocker}' ${port} '${PAIRING_PATH}' '${knocked}'`, description: 'knock', timeout: 60_000 }, whenSaid: 'KNOCK-THE-DOOR' },
      { kind: 'text', text: 'done', whenBody: 'KNOCKED' },
      ...chatTurns(talk, free),
      { kind: 'tool_use', name: 'Write', input: { file_path: join(notes, 'asked-before-the-takeover.txt'), content: 'never\n' }, whenSaid: 'ASK-BEFORE-THE-TAKEOVER' },
      { kind: 'text', text: 'ok', whenSaid: TO_THE_EARLIER_DAEMON },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(unattendedWork, 'asked-with-nobody-there.txt'), content: 'never\n' }, whenSaid: 'ASK-WITH-NOBODY-THERE' },
      { kind: 'text', text: 'DENIED-AND-WENT-ON', whenBody: 'asked-with-nobody-there.txt' },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(youngWork, 'asked-too-early.txt'), content: 'never\n' }, whenBody: 'ASK-TOO-EARLY' },
      { kind: 'text', text: 'REFUSED-AND-WENT-ON', whenBody: 'asked-too-early.txt' },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(unattendedWork, 'asked-from-the-phone.txt'), content: 'held\n' }, whenSaid: 'ASK-FROM-THE-PHONE' },
      { kind: 'text', text: 'WRITTEN-FOR-THE-PHONE', whenBody: 'asked-from-the-phone.txt' },
      { kind: 'tool_use', name: 'Bash', input: { command: LONG_SLEEP, description: 'the long command', run_in_background: true }, whenSaid: 'START-AND-LEAVE' },
      { kind: 'text', text: 'STARTED-IN-THE-BACKGROUND', whenBody: LONG_SLEEP },
      { kind: 'text', text: 'TOOK-THE-NOTICE', whenBody: LONG_SLEEP },
      { kind: 'tool_use', name: 'Bash', input: { command: CUT_SLEEP, description: 'the command the door’s closing stops' }, whenSaid: 'WORK-UNTIL-THE-DOOR-CLOSES' },
      { kind: 'tool_use', name: 'Bash', input: { command: STAYING_SLEEP, description: 'the command that outlasts its turn', run_in_background: true }, whenSaid: 'START-AND-STAY' },
      { kind: 'text', text: 'STARTED-AND-STAYS', whenBody: STAYING_SLEEP },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(unattendedWork, 'asked-then-unpaired.txt'), content: 'never\n' }, whenSaid: 'ASK-THEN-UNPAIR' },
      ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const away = awayFixtures(scratch)
  const [out, quietOut] = await Promise.all([wayOut(), wayOut()])
  const providers = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0', ...away.env, ...onlyThrough(out) }
  daemon = await startGateDaemon(root, providers)
  const census = join(scratch, 'census')
  mkdirSync(census)
  const unpinned = Object.fromEntries(Object.entries(providers).filter(([name]) => name !== 'MERCURY_TAILSCALE_CMD'))
  const idler = async (name: string, homeSettings: Record<string, unknown>, more: Record<string, string> = {}, chosen: readonly string[] = [], pinned = true, doorRecord?: Record<string, unknown>): Promise<GateDaemon & { pid: number; at: string; tailscale: StandInTailscale }> => {
    const at = join(scratch, name)
    for (const folder of ['work', 'aside']) mkdirSync(join(at, folder), { recursive: true })
    seedFirstRun(join(at, 'home'), [join(at, 'work'), join(at, 'aside')])
    writeFileSync(join(at, 'home', 'settings.json'), JSON.stringify(homeSettings))
    if (doorRecord !== undefined) {
      mkdirSync(join(at, 'home', 'phone-door'), { recursive: true })
      writeFileSync(join(at, 'home', 'phone-door', 'door.json'), `${JSON.stringify({ port: (homeSettings.phone as { port?: number } | undefined)?.port, ...doorRecord })}\n`)
    }
    if (chosen.length > 0) writeFileSync(join(at, 'home', '.sign-ins.json'), JSON.stringify({ version: 1, signIns: Object.fromEntries(chosen.map(family => [family, { at: Date.now(), kind: 'operator-switch' }])) }))
    const tailscale = standInTailscale(at)
    const made = await startGateDaemon(at, { ...unpinned, ...(pinned ? tailscale.env : {}), ...more, NODE_OPTIONS: `${away.env.NODE_OPTIONS} ${tailscale.withHttps()} --require=${CENSUS}`, MERCURY_FS_CENSUS_DIR: census })
    idlers.push(made)
    return { ...made, at, tailscale, pid: (JSON.parse(readFileSync(join(made.home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid }
  }
  const quietAt = `http://127.0.0.1:${await freePort()}`
  const attendedAt = `http://127.0.0.1:${await freePort()}`
  const there = `http://127.0.0.1:${await freePort()}`
  const youngAt = `http://127.0.0.1:${await freePort()}`
  const [wordsPort, absentPort, fencedPort, legacyPort] = [await freePort(), await freePort(), await freePort(), await freePort()]
  const sentinel = join(scratch, 'the-tailscale-on-the-path')
  mkdirSync(sentinel)
  writeFileSync(join(sentinel, 'tailscale'), `#!/bin/sh\necho "$@" >> '${join(sentinel, 'ran')}'\nexit 1\n`, { mode: 0o755 })
  const [words, absent, fenced, legacy] = await Promise.all([
    idler('words', { phone: { port: wordsPort, app } }),
    idler('absent', { phone: { port: absentPort, app } }, standInTailscale(join(scratch, 'absent')).absent),
    idler('fenced', { phone: { port: fencedPort, app } }, { PATH: `${sentinel}:${process.env.PATH}` }, [], false),
    idler('legacy', { phone: { port: legacyPort, app } }, {}, [], true, { on: true, id: 'a-door-of-the-build-before', appTakenAt: null, releases: 0 }),
  ])
  const [never, unattended, attended, quiet, young] = await Promise.all([
    idler('never', {}),
    idler('unattended', { guardrails: { allow: ['Bash'] }, phone: { port: Number(new URL(there).port), app } }),
    idler('attended', { phone: { port: Number(new URL(attendedAt).port), app } }),
    idler('quiet', { phone: { port: Number(new URL(quietAt).port), app } }, {
      ...onlyThrough(quietOut),
      DEEPSEEK_API_KEY: 'stand-in-key',
      MERCURY_DEEPSEEK_API_BASE: 'https://deepseek.invalid',
      XAI_API_KEY: 'stand-in-key',
      MERCURY_XAI_API_BASE: 'https://xai.invalid',
      ZAI_API_KEY: 'stand-in-key',
      MERCURY_ZAI_API_BASE: 'https://zai.invalid',
      AWS_BEARER_TOKEN_BEDROCK: 'stand-in-key',
      MERCURY_BEDROCK_API_BASE: NOWHERE,
    }, ['bedrock']),
    idler('young', { phone: { port: Number(new URL(youngAt).port), app } }),
  ])
  const askYoung = (frame: Record<string, unknown>): Promise<DoorReply> => ask(young.sock, { proto: PROTO, auth: young.key, ...frame }) as Promise<DoorReply>
  const tooEarly = await askYoung({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: young.cwd, prompt: 'ASK-TOO-EARLY', by: 'operator' })
  const youngCode = new URLSearchParams(new URL((await askYoung({ op: 'phone-door', do: 'open', agreed: true })).door?.setUp ?? youngAt).hash.slice(1)).get('pair')
  const youngPaired = await fetch(youngAt + PAIRING_PATH, { method: 'POST', headers: { Origin: youngAt, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'watching-phone', code: youngCode }) })
  const onlooker = phone(youngAt, youngAt, (youngPaired.headers.get('set-cookie') ?? '').split(';')[0] ?? '')
  onlooker.say(hello('life-young', 'watching-phone'))
  const youngChat = chatsOf((await onlooker.heard('directory', frame => chatsOf(frame.directory).length > 0))?.directory)[0]
  if (youngChat !== undefined) onlooker.say({ kind: 'watch', chat: youngChat.id, after: 0 })
  const askThere = (frame: Record<string, unknown>): Promise<DoorReply> => ask(unattended.sock, { proto: PROTO, auth: unattended.key, ...frame }) as Promise<DoorReply>
  const neverIdleFrom = Date.now()
  const plane = (): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const planePid = (): number | undefined => {
    try {
      return plane().pid
    } catch {
      return undefined
    }
  }
  const saidOfClosed = (closed: NonNullable<DoorReply['door']>): string => ofTheCommand(`phone.closedWords(${JSON.stringify(closed)})`)
  const verb = (frame: Record<string, unknown>, sock = plane().controlSock): Promise<DoorReply> => ask(sock, { proto: PROTO, auth: daemon!.key, ...frame }) as Promise<DoorReply>
  const door = (what: 'open' | 'close' | 'state'): Promise<DoorReply> => verb({ op: 'phone-door', do: what, ...(what === 'open' ? { agreed: true } : {}) })
  const act = async (name: string, params: Record<string, unknown> = {}): Promise<unknown> => (await verb({ op: 'phone-door', do: 'act', name, params })).result
  const setUp = async (): Promise<string> => (await door('open')).door?.setUp ?? ''
  const line = (workspaceDir: string, prompt: string, targetSessionId?: string): Promise<DoorReply> => verb({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir, prompt, by: 'operator', ...(targetSessionId === undefined ? {} : { targetSessionId }) })
  const get = async (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; type: string; range: string; bytes: Buffer }> => {
    try {
      const answer = await fetch(`${origin}${path}`, { method, headers: { ...(cookie === null ? {} : { Cookie: cookie }), ...headers } })
      return { status: answer.status, type: answer.headers.get('content-type') ?? '', range: answer.headers.get('content-range') ?? '', bytes: Buffer.from(await answer.arrayBuffer()) }
    } catch (error) {
      return { status: 0, type: '', range: '', bytes: Buffer.from(String(error)) }
    }
  }

  console.log('§0 the judge of a connection, in-process: it fails closed, it keeps a short line, and a caller it cannot name has no local road')
  if (process.platform === 'darwin') {
    const slow = join(scratch, 'slow', 'lsof')
    mkdirSync(join(scratch, 'slow'))
    writeFileSync(slow, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
    const nobody = { runnerOf: () => undefined, serviceOf: () => undefined }
    const late = await fenceOf(nobody, { lsof: slow, limitMs: 300 })(port, 1)
    check('a reader of connections that does not answer in time refuses the connection and says so', !late.admit && late.words.includes('acts for the operator') && late.words.includes('lsof did not answer within 0.3 s'), JSON.stringify(late))
    const absent = await fenceOf(nobody, { lsof: join(scratch, 'none', 'lsof'), limitMs: 300 })(port, 1)
    check('a reader that is not there refuses the connection and says so', !absent.admit && absent.words.includes('could not be run (ENOENT)'), JSON.stringify(absent))
  } else {
    console.log('  on this system no program is run to name the holders of a connection, so there is none to be slow or missing')
  }
  {
    const held: Array<(judged: Judged) => void> = []
    const busy = await openListener({ port: await freePort(), judge: () => new Promise<Judged>(done => held.push(done)), onRequest: () => undefined, onUpgrade: () => undefined, onLost: () => undefined })
    const local = `127.0.0.1:${busy.port}`
    const answers: Array<Answered | undefined> = []
    for (let n = 0; n < 36; n++) void asked(busy.port, local).then(answer => (answers[n] = answer))
    await untilAsync(() => held.length === 4, WAIT_MS, 10)
    const beyond = await within(asked(busy.port, local), { status: 0, body: 'no answer' }, 5000)
    check('with four connections being judged and thirty-two waiting, one more gets an empty retry reply at once', beyond.status === 503 && beyond.retry === true && beyond.body === '' && answers.filter(answer => answer !== undefined).length === 0 && held.length === 4, JSON.stringify({ beyond, judging: held.length }))
    const all = await untilAsync(() => {
      for (const done of held.splice(0)) done({ admit: false, words: 'judged' })
      return answers.filter(answer => answer?.status === 403).length === 36
    }, WAIT_MS, 10)
    check('and every one of the thirty-six is judged in its turn', all, JSON.stringify(answers.map(answer => answer?.status)))
    await busy.close()
  }
  {
    const seen: Asked[] = []
    const requests = doorRequests({ appDir: app, localOrigin: 'http://127.0.0.1:1', machines: () => [] })
    requests.ownOrigin(SERVE_ORIGIN)
    requests.setGate(given => {
      seen.push(given)
      return { admit: true, paired: null }
    })
    const unnamed = await openListener({ port: await freePort(), judge: async () => ({ admit: true, admitted: { holders: [], unnamed: 'NO PROCESS OF THIS USER' } }), onRequest: (request, response, admitted) => requests.serve(request, response, admitted), onUpgrade: () => undefined, onLost: () => undefined })
    const onLocal = await asked(unnamed.port, '127.0.0.1:1', PAIRING_PATH)
    const onServe = await asked(unnamed.port, new URL(SERVE_ORIGIN).host, PAIRING_PATH)
    check('a connection whose other end no process of this user holds is refused at the local address', onLocal.status === 403 && onLocal.body.includes('NO PROCESS OF THIS USER'), JSON.stringify(onLocal))
    check('at an address a part registered it goes on to the gate, marked as the Serve road', onServe.status === 200 && seen.length === 1 && seen[0]!.via === 'serve', JSON.stringify({ onServe, seen: seen.map(given => given.via) }))
    check('and at any other address it is refused', (await asked(unnamed.port, 'mercury.example', PAIRING_PATH)).status === 403)
    await unnamed.close()
  }
  {
    const lone = join(scratch, 'lone')
    mkdirSync(join(lone, 'daemon'), { recursive: true })
    let now = Date.now()
    const parted = await openPhoneDoor({
      port: await freePort(),
      appDir: app,
      folder: join(lone, 'daemon', 'phone-door'),
      id: 'lone',
      revs: UNBOUNDED_REVS,
      judge: async () => ({ admit: true, admitted: { holders: [], unnamed: null } }),
      profiles: () => [{ id: 1, name: 'lone', home: lone, daemonDir: join(lone, 'daemon'), own: true, rpc: (() => Promise.reject(new Error('no daemon'))) as never }],
      parts: [
        door => {
          pairPhones(door, 443, () => now)
          door.onEnd(() => 'THE FIRST PART LEFT THIS BEHIND')
          door.onEnd(async () => undefined)
          door.onEnd(() => {
            throw new Error('bent')
          })
          door.onEnd(() => new Promise<string>(() => undefined))
        },
      ],
      logins: () => [],
      phoneLine: () => ({ taken: () => undefined, dropped: () => undefined }),
      phoneStart: () => () => undefined,
      paired: () => undefined,
      lost: () => undefined,
      onLook: () => undefined,
    })
    const local = parted.localOrigin
    const unused = setupOf(await parted.setUpAddress())
    const key = unused.get('setup')
    const before = await setupRead(local, key)
    check('only the opening handle reads the three setup facts without a cookie, never the code', Boolean(key) && key !== unused.get('pair') && before.status === 200 && before.headers.get('cache-control') === 'no-store' && await before.text() === JSON.stringify({ reach: 'off', paired: false, expires: unused.get('expires') }) && (await setupRead(local, unused.get('pair'))).status === 404)
    check('reading the setup page requires its own origin', (await setupRead(local, key, 'https://unrelated.invalid')).status === 403)
    now = Date.parse(unused.get('expires')!)
    check('expiry alone never claims a pairing: an unused handle and an unknown handle give the same 404', (await setupRead(local, key)).status === 404 && (await setupRead(local, '0'.repeat(32))).status === 404)
    const used = setupOf(await parted.setUpAddress())
    const redeem = () => fetch(local + PAIRING_PATH, { method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: used.get('pair'), device: 'test' }) })
    const claimed = await redeem()
    const until = Date.parse(used.get('expires')!) + 5 * 60_000
    now = until - 1
    const last = await setupRead(local, used.get('setup'))
    check('the successful receipt survives the code for just five minutes, without renewing the code', claimed.status === 204 && last.status === 200 && await last.text() === JSON.stringify({ reach: 'off', paired: true, expires: used.get('expires') }) && (await redeem()).status === 401)
    now = until
    check('the receipt closes at its five-minute boundary', (await setupRead(local, used.get('setup'))).status === 404)
    const left = await within(parted.end('off'), ['the door did not end'], 10_000)
    check('a door that ends says what each part left behind, and a part that throws or has not ended in three seconds is said not to have finished, never taken as done', JSON.stringify(left) === JSON.stringify(['THE FIRST PART LEFT THIS BEHIND', 'A part of the phone’s door did not finish closing.']), JSON.stringify(left))
  }
  {
    const login = (id: string, ...models: string[]): Login => ({ id: id as Login['id'], provider: id, by: 'api_key', windows: [], models: models.map(model => ({ id: model, name: model })) })
    const on = (model: string, family: string, next: { model: string; login: string } | null = null): Pick<Chat, 'model' | 'login' | 'next'> => ({ model, login: family as Login['id'], next: next === null ? null : { model: next.model, login: next.login as Login['id'] } })
    const offeredBy = (logins: readonly Login[]): unknown => logins.map(one => [one.id, one.models.map(model => model.id)])
    const chats = [
      on('local/qwen3:4b', 'local'),
      on('local/qwen3:4b', 'local', { model: 'local/llama3', login: 'local' }),
      on('local/off-the-roster', 'local'),
      on('claude-opus-5-5', 'anthropic', { model: 'claude-haiku-5-5', login: 'anthropic' }),
      on('deepseek-chat', 'deepseek'),
      on('a-model-nobody-can-place', 'unrecognised'),
    ]
    const onTheRoster = (model: string): boolean => model !== 'local/off-the-roster'
    const offered = {
      noLocalLogin: offeredBy(withLocalModelsInUse([login('anthropic', 'claude-opus-5-5')], chats, onTheRoster)),
      aLocalLoginWithNoRows: offeredBy(withLocalModelsInUse([login('local'), login('anthropic', 'claude-opus-5-5')], chats, onTheRoster)),
      aLocalLoginWithRowsOfItsOwn: offeredBy(withLocalModelsInUse([login('local', 'local/phi4')], chats, onTheRoster)),
      nothingLocalInUse: offeredBy(withLocalModelsInUse([login('anthropic', 'claude-opus-5-5')], chats.slice(3), onTheRoster)),
    }
    check(
      'a local engine’s models are the session’s own to find, so where the daemon holds no local rows a chat’s local model is offered under a local login, once, the one it waits to switch to as well, each only if the roster allows it; a local login that has rows of its own is left as it reads; and for every other family nothing is added: not the model a chat is on, not the one it waits for, no login for a family that is not signed in',
      JSON.stringify(offered) ===
        JSON.stringify({
          noLocalLogin: [['anthropic', ['claude-opus-5-5']], ['local', ['local/qwen3:4b', 'local/llama3']]],
          aLocalLoginWithNoRows: [['local', ['local/qwen3:4b', 'local/llama3']], ['anthropic', ['claude-opus-5-5']]],
          aLocalLoginWithRowsOfItsOwn: [['local', ['local/phi4']]],
          nothingLocalInUse: [['anthropic', ['claude-opus-5-5']]],
        }),
      JSON.stringify(offered),
    )
  }
  {
    const lit = join(scratch, 'lit')
    const litDaemon = join(lit, 'daemon')
    mkdirSync(litDaemon, { recursive: true })
    const sessionOn = (n: number, modelKey: string): Record<string, unknown> => ({ schema: 1, runnerId: `concourse-w${n}`, sessionId: randomUUID(), workspaceId: lit, title: `chat ${n}`, modelKey, spawnedAt: n, lastLiveAt: n })
    const lists = (...records: Record<string, unknown>[]): void => writeFileSync(join(litDaemon, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: Object.fromEntries(records.map(record => [record.runnerId, record])) }))
    const first = sessionOn(1, 'claude-opus-5-5')
    lists(first)
    let loginsRead = 0
    const litAt = `http://127.0.0.1:${await freePort()}`
    const litDoor = await openPhoneDoor({
      port: Number(new URL(litAt).port),
      appDir: app,
      folder: join(litDaemon, 'phone-door'),
      id: 'lit',
      revs: UNBOUNDED_REVS,
      judge: async () => ({ admit: true, admitted: { holders: [], unnamed: null } }),
      profiles: () => [{ id: 1, name: 'lit', home: lit, daemonDir: litDaemon, own: true, rpc: (() => Promise.reject(new Error('no daemon'))) as never }],
      parts: [],
      logins: () => {
        loginsRead += 1
        return [{ id: 'anthropic' as Login['id'], provider: 'Anthropic', by: 'api_key', windows: [], models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }] }]
      },
      phoneLine: () => ({ taken: () => undefined, dropped: () => undefined }),
      phoneStart: () => () => undefined,
      paired: () => undefined,
      lost: () => undefined,
      onLook: () => undefined,
    })
    const glass = phone(litAt, litAt, null)
    glass.say(hello('life-lit'))
    const offeredIn = (frame: MachineFrame | undefined): unknown => (frame?.kind === 'directory' ? frame.directory.profiles[0]?.logins.map(login => [login.id, login.models.map(model => model.id)]) : undefined)
    const before = offeredIn(await glass.heard('directory'))
    lists(first, sessionOn(2, 'local/qwen3:4b'))
    const withBoth = await glass.heard('directory', frame => chatsOf(frame.directory).length === 2)
    const after = offeredIn(withBoth)
    check(
      'at a door whose logins hold no local login, a chat on a local engine’s model that appears after the first directory is sent with a local login offering that model, the logins themselves read once and still held',
      JSON.stringify(before) === JSON.stringify([['anthropic', ['claude-opus-5-5']]]) && JSON.stringify(after) === JSON.stringify([['anthropic', ['claude-opus-5-5']], ['local', ['local/qwen3:4b']]]) && loginsRead === 1,
      JSON.stringify({ before, after, loginsRead, faults: glass.faults }),
    )
    const listedChat = chatsOf(withBoth?.directory)[0]?.id
    glass.say({ kind: 'earlier', chat: listedChat, before: 3, least: 10 })
    check('at a door no part listens at, a page asked of a chat is answered gone, as a watch is', listedChat !== undefined && (await glass.heard('gone', frame => frame.chat === listedChat)) !== undefined, JSON.stringify(glass.frames.map(frame => frame.kind)))
    glass.hangUp()
    await litDoor.end('off')
  }

  const lone = await askThere({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: unattended.cwd, prompt: 'Say ok.', by: 'operator' })
  const aside = await askThere({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: join(scratch, 'unattended', 'aside'), prompt: 'Say ok.', by: 'operator' })
  const unattendedDoor = await askThere({ op: 'phone-door', do: 'open', agreed: true })
  const unattendedIdleFrom = Date.now() + 2000
  const quietOpened = Date.now()
  const quietDoor = (await ask(quiet.sock, { proto: PROTO, auth: quiet.key, op: 'phone-door', do: 'open', agreed: true })) as DoorReply
  const quietPaired = await fetch(quietAt + PAIRING_PATH, { method: 'POST', headers: { Origin: quietAt, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'proof-phone', code: new URLSearchParams(new URL(quietDoor.door?.setUp ?? quietAt).hash.slice(1)).get('pair') }) })
  const quietStarted = quiet.tailscale.calls()
  const firstIdleLook = untilAsync(() => quiet.tailscale.calls() >= quietStarted + 2, 75_000, 200)
  const quietPhone = phone(quietAt, quietAt, (quietPaired.headers.get('set-cookie') ?? '').split(';')[0] ?? '')
  quietPhone.say(hello('life-quiet'))
  const quietListed = await quietPhone.heard('directory')
  const askedAtFirst = [...quietOut.asked]
  const modelsOf = (frame: MachineFrame | undefined, family: string): string[] => (frame?.kind === 'directory' ? (frame.directory.profiles[0]?.logins.find(login => login.id === family)?.models ?? []).map(model => model.id) : [])
  const kept = modelsOf(quietListed, 'deepseek')[0] ?? ''
  writeFileSync(join(quiet.home, 'settings.json'), JSON.stringify({ phone: { port: Number(new URL(quietAt).port), app }, engine: { roster: [kept] } }))
  const rested = await ask(attended.sock, { proto: PROTO, auth: attended.key, op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: attended.cwd, prompt: 'Say ok.', by: 'operator' })
  const attendedDoor = (await ask(attended.sock, { proto: PROTO, auth: attended.key, op: 'phone-door', do: 'open', agreed: true })) as DoorReply
  const attendedPaired = await fetch(attendedAt + PAIRING_PATH, { method: 'POST', headers: { Origin: attendedAt, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'proof-phone', code: new URLSearchParams(new URL(attendedDoor.door?.setUp ?? attendedAt).hash.slice(1)).get('pair') }) })
  const attendedPhone = phone(attendedAt, attendedAt, (attendedPaired.headers.get('set-cookie') ?? '').split(';')[0] ?? '')
  attendedPhone.say(hello('life-attended'))
  const restedChat = chatsOf((await attendedPhone.heard('directory', frame => chatsOf(frame.directory).length === 1))?.directory)[0]?.id
  attendedPhone.say({ kind: 'watch', chat: restedChat ?? '', after: 0 })
  const atRest = await attendedPhone.heard('entry', frame => frame.chat === restedChat && frame.entry.is === 'row' && frame.entry.row.type === 'outcome')
  const attendedIdleFrom = Date.now() + 2000

  console.log('§0b the words /phone answers to, typed in a home of their own against the stand-in Tailscale')
  {
    const wordsAt = `http://127.0.0.1:${wordsPort}`
    const wordsVerb = (frame: Record<string, unknown>): Promise<DoorReply> => ask(words.sock, { proto: PROTO, auth: words.key, ...frame }) as Promise<DoorReply>
    const fileOf = (at: string, ...path: string[]): string | null => (existsSync(join(at, 'home', 'phone-door', ...path)) ? readFileSync(join(at, 'home', 'phone-door', ...path), 'utf8') : null)
    const standsAt = async (at: string, sock: GateDaemon, port: number) => ({
      state: ((await ask(sock.sock, { proto: PROTO, auth: sock.key, op: 'phone-door', do: 'state' })) as DoorReply).door?.state,
      listens: await listens(port),
      on: (JSON.parse(fileOf(at, 'door.json') ?? '{}') as { on?: boolean }).on === true,
    })
    const offEverywhere = JSON.stringify({ state: 'closed', listens: false, on: false })
    for (const kind of ['no-record', 'never-agreed', 'not-requested'] as const) {
      const port = await freePort()
      const at = join(scratch, kind)
      const folder = join(at, 'home', 'phone-door', 'away')
      mkdirSync(folder, { recursive: true })
      const fixture = standInTailscale(at)
      const target = `127.0.0.1:${port}`
      writeFileSync(fixture.proxy, JSON.stringify({ TCP: { 443: { TerminateTLS: new URL(fixture.address).hostname, TCPForward: target } } }))
      writeFileSync(join(folder, 'serve.json'), JSON.stringify({ kind: 'tcp', address: fixture.address, target: `http://${target}` }))
      const record = kind === 'no-record' ? undefined : { on: false, id: kind, appTakenAt: null, agreedAt: kind === 'never-agreed' ? null : new Date().toISOString() }
      const cold = await idler(kind, { phone: { port, app } }, {}, [], true, record)
      const seen = await standsAt(at, cold, port)
      check(`boot with ${kind} never infers an off from an old address`, !seen.listens && fixture.calls() === 0 && existsSync(fixture.proxy), JSON.stringify(fixture.asked()))
      await stopGateDaemon(cold)
      idlers.splice(idlers.findIndex(held => held.home === cold.home), 1)
    }
    {
      const name = 'unowned-copy'
      const at = join(scratch, name)
      const source = join(at, 'new-build')
      const dir = join(at, 'home', 'phone-door')
      writePhoneApp(join(dir, 'app'), '<title>stale unowned copy</title>')
      writePhoneApp(source, '<title>requested custom build</title>')
      const port = await freePort()
      const child = await idler(name, { phone: { port, app: source } }, {}, [], true, { id: randomUUID(), on: true, agreedAt: new Date().toISOString(), app: null, appTakenAt: null })
      try {
        const host = '127.0.0.1:' + port
        const listening = await untilAsync(() => listens(port), WAIT_MS, 50)
        const before = listening ? await asked(port, host) : undefined
        check('a new setting cannot revive a leftover copy at startup', before?.status === 200 && before.body.includes('<title>Mercury</title>') && !before.body.includes('stale unowned copy'), before?.body.slice(0, 160))
        const answer = typed('on', at)
        const after = await asked(port, host)
        check('an explicit phone on takes the new build, not the leftover copy', after.status === 200 && after.body.includes('requested custom build'), answer)
      } finally {
        await stopGateDaemon(child)
        const index = idlers.findIndex(held => held.home === child.home)
        if (index >= 0) idlers.splice(index, 1)
      }
    }
    for (const copy of ['leaving', 'taking'] as const) {
      const at = join(scratch, `interrupted-${copy}`)
      const source = join(at, 'build')
      const dir = join(at, 'home', 'phone-door')
      writePhoneApp(source, `complete ${copy}`)
      writePhoneApp(join(dir, `app.${copy}`), `complete ${copy}`)
      const port = await freePort()
      const recovered = await idler(`interrupted-${copy}`, { phone: { port, app: source } }, {}, [], true, { id: randomUUID(), on: true, agreedAt: new Date().toISOString(), appTakenAt: null })
      const host = `127.0.0.1:${port}`
      const opened = await untilAsync(() => listens(port), WAIT_MS, 50)
      const page = opened ? await asked(port, host) : undefined
      const served = page?.body.includes(`complete ${copy}`) === true
      const installer = served ? await asked(port, host, '/install.html') : undefined
      check(`a complete app.${copy} is back in place before the door reopens`, opened && served && installer?.status === 200, JSON.stringify({ opened, page: page === undefined ? null : { status: page.status, served, body: page.body.slice(0, 300) }, installer: installer?.status ?? null }))
      unlinkSync(join(source, 'install.html'))
      writeFileSync(join(source, 'index.html'), 'not complete')
      const refused = typed('on', at)
      check('an incomplete replacement never takes the working copy away', refused.includes('holds no install.html') && (await asked(port, host)).body.includes(`complete ${copy}`), refused.split('\n')[0])
      await stopGateDaemon(recovered)
      idlers.splice(idlers.findIndex(held => held.home === recovered.home), 1)
    }
    const occupied = net.createServer(socket => socket.destroy())
    await new Promise<void>(ready => occupied.listen(0, '127.0.0.1', ready))
    const occupiedPort = (occupied.address() as net.AddressInfo).port
    try {
      const at = join(scratch, 'held-port')
      writePhoneApp(join(at, 'home', 'phone-door', 'app'))
      const folder = join(at, 'home', 'phone-door', 'away')
      mkdirSync(folder, { recursive: true })
      const target = `http://127.0.0.1:${occupiedPort}`
      writeFileSync(join(folder, 'serve.json'), JSON.stringify({ kind: 'tcp', address: standInTailscale(at).address, target }))
      const waiting = await idler('held-port', { phone: { port: occupiedPort, app } }, {}, [], true, { id: randomUUID(), on: true, agreedAt: new Date().toISOString(), appTakenAt: null })
      const pending = typed('', waiting.at)
      check('on but waiting for its port is not off or an unconfirmed removal', pending.includes('door is on') && pending.includes(`port ${occupiedPort} is in use`) && pending.includes('type /phone on') && !pending.includes('door is off') && !pending.includes('removed') && !pending.includes('/phone off again') && waiting.tailscale.calls() === 0, pending)
      await stopGateDaemon(waiting)
      idlers.splice(idlers.findIndex(held => held.home === waiting.home), 1)
    } finally {
      occupied.close()
    }

    const CODE = /Pairing code: ([0-9A-Z]{4}) ([0-9A-Z]{4}) ([0-9A-Z]{4}) — it works once, for the next (\d+) minutes\./
    const codeIn = (said: string, minutes = 10): string => (CODE.exec(said)?.[4] === String(minutes) ? (CODE.exec(said)?.slice(1, 4) ?? []) : []).join('')
    const AGAIN = 'then type /phone on again.\nNothing was turned on.'
    const ABOUT = 'Tailscale, the free app that links your phone and this computer privately,'

    const askedFirst = typed('on', words.at)
    check('/phone on in a home that never answered its question asks first, and nothing is turned on: no Tailscale is started and the door stays off', askedFirst === 'Symbol(ask first)' && words.tailscale.calls() === 0 && JSON.stringify(await standsAt(words.at, words, wordsPort)) === offEverywhere, JSON.stringify({ askedFirst, calls: words.tailscale.asked() }))
    const leftOff = answeredTheCard(false, words.at)
    check('the question answered no: it says nothing was turned on, starts no Tailscale, leaves the door off and remembers no yes', leftOff === 'Nothing was turned on: the phone’s door stays off.' && words.tailscale.calls() === 0 && JSON.stringify(await standsAt(words.at, words, wordsPort)) === offEverywhere && !(fileOf(words.at, 'door.json') ?? '').includes('agreedAt":"'), JSON.stringify({ leftOff, record: fileOf(words.at, 'door.json') }))
    const turnedOn = answeredTheCard(true, words.at)
    const firstCode = codeIn(turnedOn)
    const page = browserSaw()
    const onLines = turnedOn.split('\n')
    check(
      'the question answered yes: the door is on and reached through Tailscale; it says the https address, opens the set-up page with the address and a fresh code in its link, shows that code in groups of four with how long it is good for, and says the daemon stays up',
      words.tailscale.probes() === 1 &&
        onLines[0] === `Your phone can reach Mercury now at ${words.tailscale.address}, a private address that only devices signed in to your Tailscale can open.` &&
        onLines[1] === 'The set-up page is open in your browser: follow it on your phone to pair it.' &&
        firstCode.length === 12 &&
        /^It serves the phone app as it was at .+; type \/phone on again after you rebuild the app\.$/.test(onLines[3] ?? '') &&
        onLines[4] === 'While the door is open and a phone is paired, Mercury’s daemon stays up after the last window closes.' &&
        page.startsWith(`${wordsAt}/install.html#`) &&
        new URLSearchParams(new URL(page).hash.slice(1)).get('pair') === firstCode &&
        new URLSearchParams(new URL(page).hash.slice(1)).get('address') === words.tailscale.address &&
        JSON.stringify(await standsAt(words.at, words, wordsPort)) === JSON.stringify({ state: 'open', listens: true, on: true }) &&
        (readFileSync(words.tailscale.proxy, 'utf8').includes(new URL(wordsAt).host)) &&
        (fileOf(words.at, 'door.json') ?? '').includes('agreedAt":"'),
      JSON.stringify({ turnedOn, page }),
    )

    const snapshot = async () => ({ ...(await standsAt(words.at, words, wordsPort)), record: fileOf(words.at, 'door.json'), reach: fileOf(words.at, 'away', 'serve.json'), phones: fileOf(words.at, 'away', 'phones.json') })
    const before = await snapshot()
    const askedBefore = words.tailscale.calls()
    const standing = typed('', words.at)
    const after = await snapshot()
    const lookedWith = words.tailscale.asked().slice(askedBefore)
    check(
      '/phone alone changes nothing (the door, its record, its address and the paired phones are as they were, and Tailscale is only read) and says where things stand as Tailscale answers now, and names the four words',
      JSON.stringify(after) === JSON.stringify(before) &&
        lookedWith.length > 0 && lookedWith.every(call => call === 'status --json' || call === 'serve status --json') &&
        words.tailscale.probes() === 1 &&
        standing === `The phone’s door is on: Tailscale publishes ${words.tailscale.address}, and Mercury answered there.\nNo phone is paired.\n/phone on lets your phone reach Mercury and opens the set-up page · /phone off turns it off · /phone pair shows a new pairing code · /phone unpair removes a phone.`,
      JSON.stringify({ standing, before, after, lookedWith }),
    )
    words.tailscale.become('stopped')
    const standingUnreached = typed('', words.at)
    const unreachedAfter = await snapshot()
    const refreshedUnreached = typed('on', words.at)
    words.tailscale.become('running')
    const refreshed = await snapshot()
    const lookedFrom = words.tailscale.calls()
    const reachedAgain = typed('', words.at)
    const overServe = async () => {
      words.tailscale.present('one')
      try {
        return await fetch(wordsAt + PAIRING_PATH, { keepalive: false, headers: { Host: new URL(words.tailscale.address).host, Connection: 'close' } })
      } finally {
        words.tailscale.present('none')
      }
    }
    const admittedAgain = await overServe()
    const glance = async (who = words as GateDaemon) => (await ask(who.sock, { proto: PROTO, auth: who.key, op: 'phone-door', do: 'act', name: 'serve-glance' }) as DoorReply).result as { at: number; reach: string; answered?: boolean } | undefined
    const readOnly = () => words.tailscale.asked().slice(lookedFrom).every(call => call === 'status --json' || call === 'serve status --json')
    check('after a repeated /phone on with Tailscale stopped, /phone takes the exact published address back before saying it is reachable', refreshedUnreached.startsWith('The phone’s door is on, but your phone cannot reach it right now.') && reachedAgain.includes(`Tailscale publishes ${words.tailscale.address}.`) && typed('', words.at) === standing && admittedAgain.status === 401 && readOnly(), `${reachedAgain} · ${admittedAgain.status}`)
    const recovered = await glance()
    const callsAfterLook = words.tailscale.calls()
    const same = await Promise.all(Array.from({ length: 5 }, () => glance()))
    check('all windows share that reading without extra processes', recovered?.reach === 'ready' && same.every(seen => seen?.at === recovered.at) && words.tailscale.calls() === callsAfterLook)
    words.tailscale.become('signed-out')
    const lost = await untilAsync(async () => (await glance())?.reach === 'unreachable', WAIT_MS, 200)
    const afterLoss = words.tailscale.calls()
    words.tailscale.become('running')
    const back = await untilAsync(async () => (await glance())?.reach === 'ready', WAIT_MS, 200)
    check('the rail follows sign-out and return with one then two status calls without a command, publication or record change', lost && back && afterLoss === callsAfterLook + 1 && words.tailscale.calls() === afterLoss + 2 && readOnly() && JSON.stringify(await snapshot()) === JSON.stringify(refreshed), JSON.stringify(words.tailscale.asked().slice(lookedFrom)))
    words.tailscale.become('stopped')
    typed('on', words.at)
    words.tailscale.become('running')
    const fromPhone = words.tailscale.calls()
    const answeredAgain = await untilAsync(async () => (await overServe()).status === 401, WAIT_MS, 250)
    check('a phone returning without a window takes its published address back with one shared look', answeredAgain && words.tailscale.calls() === fromPhone + 2 && readOnly())
    const retook = await snapshot()
    unlinkSync(words.tailscale.proxy)
    const gone = typed('', words.at)
    check('a removed publication stays removed and /phone names the one way to put it back', gone.includes('Tailscale no longer publishes the phone’s address: type /phone on again.') && !existsSync(words.tailscale.proxy) && readOnly() && JSON.stringify(await snapshot()) === JSON.stringify(retook), gone)
    const retaken = typed('on', words.at)
    check(
      '/phone alone with the door on and Tailscale stopped never says the phone can reach Mercury: it says the door is on but the phone cannot reach it right now, why and what to do, and changes nothing',
      !standingUnreached.includes('can reach Mercury at') &&
        standingUnreached.split('\n').slice(0, 2).join('\n') === `The phone’s door is on, but your phone cannot reach it right now.\n${ABOUT} is not running on this computer. Open it and connect, then type /phone on again.` &&
        JSON.stringify(unreachedAfter) === JSON.stringify(before),
      JSON.stringify({ standingUnreached, unreachedAfter }),
    )


    const panel = (at: string, previous = '') => typedBeside(`await import(${JSON.stringify(join(import.meta.dir, '..', '..', 'src', 'screen', 'cockpit-gauges', 'phoneGlance.ts'))}).then(async ({readPhoneGlance}) => { let state = ${JSON.stringify(previous)}; await readPhoneGlance(next => { state = next }); return state })`, at)
    const wasReady = await panel(words.at)
    unlinkSync(words.tailscale.proxy)
    writeFileSync(words.tailscale.proxy + '.slow', 'yes')
    const waitingOnPublish = wordsVerb({ op: 'phone-door', do: 'act', name: 'serve-on' })
    const held = await untilAsync(() => existsSync(words.tailscale.proxy + '.started'), WAIT_MS, 25)
    const whilePublishing = await panel(words.at, wasReady)
    const published = await waitingOnPublish
    writeFileSync(words.tailscale.proxy + '.resume', 'go')
    check('a look behind a five-second publication keeps the last green drawing until the next reply', held && wasReady === 'ready' && whilePublishing === wasReady && published.ok === true && await panel(words.at) === 'ready', JSON.stringify({ held, wasReady, whilePublishing }))
    const pairedSaid = typed('pair', words.at)
    const secondCode = codeIn(pairedSaid)
    const pairWith = (code: string, device: string) => fetch(wordsAt + PAIRING_PATH, { method: 'POST', headers: { Origin: wordsAt, 'Content-Type': 'application/json' }, body: JSON.stringify({ device, code }) })
    const codeBefore = codeIn(retaken)
    const stale = await pairWith(codeBefore, 'pocket-phone')
    const secondPage = setupOf(browserSaw())
    const setupCalls = words.tailscale.calls()
    const during = await setupRead(wordsAt, secondPage.get('setup'))
    const ignored = await setupRead(wordsAt, setupOf(page).get('setup'))
    check('the new opening supersedes its predecessor and reads shared reach without any fresh status command', during.status === 200 && await during.text() === JSON.stringify({ reach: 'ready', paired: false, expires: secondPage.get('expires') }) && ignored.status === 404 && words.tailscale.calls() === setupCalls)
    const fresh = await pairWith(secondCode, 'pocket-phone')
    const pocketCookie = (fresh.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    check(
      '/phone pair makes a new code and opens the set-up page again with it; the code from before is refused and the new one pairs',
      pairedSaid.split('\n')[0] === 'A new pairing code is ready, and the one before no longer works.' &&
        pairedSaid.split('\n')[1] === 'The set-up page is open in your browser: follow it on your phone.' &&
        codeBefore.length === 12 && secondCode.length === 12 && secondCode !== codeBefore &&
        new URLSearchParams(new URL(browserSaw()).hash.slice(1)).get('pair') === secondCode &&
        stale.status === 401 && fresh.status === 204,
      JSON.stringify({ pairedSaid, stale: stale.status, fresh: fresh.status }),
    )
    const receiptForCode = await setupRead(wordsAt, secondPage.get('setup'))
    check('that opening alone reports success, not presence, without any device, account or list', receiptForCode.status === 200 && await receiptForCode.text() === JSON.stringify({ reach: 'ready', paired: true, expires: secondPage.get('expires') }))
    words.tailscale.present('one')
    const notLocal = await fetch(wordsAt + '/phone/setup', { method: 'POST', keepalive: false, headers: { Connection: 'close', Host: new URL(words.tailscale.address).host, Origin: words.tailscale.address, 'Content-Type': 'application/json' }, body: JSON.stringify({ setup: secondPage.get('setup') }) })
    words.tailscale.present('none')
    check('a valid setup handle cannot be read over Serve', notLocal.status === 403)
    const blind = typed('pair', words.at, NO_BROWSER)
    const blindCode = codeIn(blind)
    check(
      'with no browser to open, /phone pair gives the set-up link with its code in it, and the code in groups of four, good for ten minutes even with a phone paired',
      blind.split('\n')[0] === 'A new pairing code is ready, and the one before no longer works.' &&
        (blind.split('\n')[1] ?? '').startsWith(`Open this link in a browser on this computer to pair a phone: ${wordsAt}/install.html#pair=${blindCode}&`) &&
        blindCode.length === 12,
      blind,
    )
    words.tailscale.become('stopped')
    const unreached = typed('pair', words.at)
    const pendingSetup = setupOf(browserSaw())
    const unread = await setupRead(wordsAt, pendingSetup.get('setup'))
    check('a prior paired device is not a pairing on this code, and the latest unreachable reading is shared', unread.status === 200 && await unread.text() === JSON.stringify({ reach: 'unreachable', paired: false, expires: pendingSetup.get('expires') }) && (await setupRead(wordsAt, secondPage.get('setup'))).status === 404)
    const unreachedCode = codeIn(unreached)
    words.tailscale.become('running')
    check(
      '/phone pair while the door cannot be reached: it still makes a new code, and says the phone cannot reach Mercury right now and how to find out why',
      unreached.split('\n')[0] === 'A new pairing code is ready, and the one before no longer works, but your phone cannot reach Mercury right now: type /phone on to see what is missing.' && unreachedCode.length === 12,
      unreached,
    )
    const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? files(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : [])) : [])
    const codes = [firstCode, codeBefore, secondCode, blindCode, unreachedCode].flatMap(code => [code, code.match(/.{4}/g)?.join(' ') ?? ''])
    const holding = files(join(words.at, 'home')).filter(path => codes.some(code => code !== '' && readFileSync(path).includes(code)))
    const toModel = fixture.requests.filter(request => codes.some(code => code !== '' && JSON.stringify(request).includes(code)))
    check('no pairing code is in any file under the home, nor in anything sent to a model', codes.length === 10 && holding.length === 0 && toModel.length === 0, JSON.stringify({ holding, toModel: toModel.length }))

    const handles = [setupOf(page), secondPage, pendingSetup].map(params => params.get('setup'))
    check('the independent setup handle reaches neither a file of the home nor any request to a model', handles.every(handle => handle && !files(join(words.at, 'home')).some(path => readFileSync(path).includes(handle)) && !fixture.requests.some(request => JSON.stringify(request).includes(handle))))
    const listedSaid = typed('unpair', words.at)
    check('/phone unpair alone lists the paired phones and says how to remove one', /^Paired: pocket-phone \(since .+\)\.\nType \/phone unpair and a phone’s name to remove it, as in \/phone unpair pocket-phone\.$/.test(listedSaid), listedSaid)
    const pocket = phone(wordsAt, wordsAt, pocketCookie)
    pocket.say(hello('life-pocket', 'pocket-phone'))
    const connected = await pocket.heard('directory')
    const unpairedSaid = typed('unpair pocket-phone', words.at)
    const cut = await pocket.closed()
    check(
      '/phone unpair with its name removes the phone, cuts its live connection at once, and says so',
      connected !== undefined && cut.code !== 0 &&
        unpairedSaid === 'Unpaired pocket-phone: it can no longer reach Mercury, and a connection it had open is closed now.' &&
        !(fileOf(words.at, 'away', 'phones.json') ?? '').includes('pocket-phone') &&
        typed('unpair', words.at) === 'No phone is paired.',
      JSON.stringify({ connected: connected !== undefined, cut, unpairedSaid }),
    )

    const stillOpen = await setupRead(wordsAt, pendingSetup.get('setup'))
    const next = await pairWith(unreachedCode, 'next-phone')
    const spent = await pairWith(unreachedCode, 'one-too-many')
    check('removing the old phone leaves the unused code and handle ready for one new phone, once', stillOpen.status === 200 && (await stillOpen.json() as { paired: boolean }).paired === false && next.status === 204 && spent.status === 401)
    const thirdCode = codeIn(typed('pair', words.at))
    const thirdPage = setupOf(browserSaw())
    const third = await pairWith(thirdCode, 'third-phone')
    const otherRemoved = typed('unpair next-phone', words.at)
    const stillPaired = await setupRead(wordsAt, thirdPage.get('setup'))
    check('a different phone keeps its successful setup receipt when another is removed', third.status === 204 && otherRemoved.startsWith('Unpaired next-phone:') && stillPaired.status === 200 && (await stillPaired.json() as { paired: boolean }).paired === true)
    const ownRemoved = typed('unpair third-phone', words.at)
    check('unpair ends only the setup receipt of the code used by that phone', ownRemoved.startsWith('Unpaired third-phone:') && (await setupRead(wordsAt, thirdPage.get('setup'))).status === 404 && (await pairWith(thirdCode, 'again')).status === 401)

    typed('pair', words.at)
    const waitingConsent = setupOf(browserSaw())
    unlinkSync(words.tailscale.proxy)
    words.tailscale.become('consent')
    typed('on', words.at)
    const consent = await setupRead(wordsAt, waitingConsent.get('setup'))
    check('a standing opening can report consent without exposing the consent URL', consent.status === 200 && await consent.text() === JSON.stringify({ reach: 'consent', paired: false, expires: waitingConsent.get('expires') }))
    words.tailscale.become('running')
    typed('on', words.at)
    const beforeOff = setupOf(browserSaw())
    writeFileSync(words.tailscale.proxy + '.hold', 'keep')
    const refusedOff = typed('off', words.at)
    const idleFrom = words.tailscale.calls()
    const whileOff = typed('', words.at)
    check('a refused removal leaves a closed door, its published address and a truthful read-only /phone', refusedOff.includes('Tailscale refused to remove') && !refusedOff.includes('Start Tailscale') && whileOff.includes('door is off') && whileOff.includes('could not confirm whether Tailscale removed') && whileOff.includes(words.tailscale.address) && words.tailscale.calls() === idleFrom && existsSync(words.tailscale.proxy) && !(await listens(wordsPort)), whileOff)
    writeFileSync(words.tailscale.proxy + '.hold', '')
    const retained = typed('on', words.at)
    check('off invalidates an unused code and its setup handle even when the address was left behind', (await setupRead(wordsAt, beforeOff.get('setup'))).status === 404 && (await pairWith(beforeOff.get('pair')!, 'after-off')).status === 401)
    check('on after a refused removal takes the same address back without publishing it again', retained.startsWith('Your phone can reach Mercury now') && words.tailscale.asked().slice(idleFrom).every(call => !call.includes('--bg')) && await listens(wordsPort))
    const offSaid = typed('off', words.at)
    check('off uses the TLS port alone, never the target followed by off', words.tailscale.asked().includes('serve --tls-terminated-tcp=443 off') && !words.tailscale.asked().some(call => call.includes('tcp://') && call.endsWith(' off')))

    check('/phone off as before: closed, and the Tailscale address it set up is taken off', offSaid === 'The phone’s door is closed.' && !existsSync(words.tailscale.proxy) && JSON.stringify(await standsAt(words.at, words, wordsPort)) === offEverywhere, offSaid)
    const lookWithinMs = 2000
    {
      words.tailscale.become('silent')
      const before = words.tailscale.probes()
      let finished = false
      const opening = wordsVerb({ op: 'phone-door', do: 'open', agreed: true, port: wordsPort, app }).finally(() => { finished = true })
      await untilAsync(() => words.tailscale.probePending() || finished, WAIT_MS, 5)
      const pending = words.tailscale.probePending() && !finished
      const start = Date.now()
      const timed = async <T>(answer: Promise<T>) => ({ value: await answer, ms: Date.now() - start })
      const state = () => wordsVerb({ op: 'phone-door', do: 'state', look: true })
      const [rail, status, plain, direct] = await Promise.all([
        timed(glance()),
        timed(state()),
        timed(wordsVerb({ op: 'phone-door', do: 'state' })),
        timed(wordsVerb({ op: 'phone-door', do: 'act', name: 'serve-look' })),
      ])
      const times = [rail.ms, status.ms, plain.ms, direct.ms]
      const raw = direct.value.result as { state?: string; address?: string; answered?: boolean } | undefined
      const facts = {
        pending,
        within: times.every(ms => ms < lookWithinMs),
        rail: rail.value?.reach === 'ready' && rail.value.answered === false,
        status: status.value.door?.state === 'open' && status.value.door.reach === words.tailscale.address && status.value.door.answered === false,
        plain: plain.value.door?.state === 'open' && plain.value.door.address === wordsAt,
        direct: raw?.state === 'on' && raw.address === words.tailscale.address && raw.answered === false,
        waiting: words.tailscale.probePending() && !finished,
        shared: words.tailscale.probes() === before + 1,
      }
      await words.tailscale.answerProbe()
      const opened = await opening
      const next = await state()
      const gets = words.tailscale.probes() - before
      check(`during /phone on, the rail, /phone, state and a direct look report what is known within ${lookWithinMs} ms (${times.join('/')} ms), before the one GET answers; the next look sees its answer`,
        Object.values(facts).every(Boolean) && opened.door?.reach === words.tailscale.address && opened.door.answered === true &&
        next.door?.reach === words.tailscale.address && next.door.answered === true && gets === 1,
        JSON.stringify({ facts, times, rail: rail.value, status: status.value, plain: plain.value, direct: direct.value, opened: opened.door?.answered, next, gets }))
      typed('off', words.at)
    }
    for (const shape of ['wrong-answer', 'silent'] as const) {
      words.tailscale.become(shape)
      const probes = words.tailscale.probes()
      const started = Date.now()
      const said = typed('on', words.at)
      const elapsed = Date.now() - started
      check(`a published address with ${shape} gets one bounded check, an honest receipt and a local setup (${elapsed} ms)`,
        words.tailscale.probes() === probes + 1 && elapsed < 10_000 &&
        said.startsWith(`Tailscale published ${words.tailscale.address}. Mercury has not answered there yet. The first time can take a minute. Type /phone to check again.`) &&
        !said.includes('can reach Mercury now') && codeIn(said).length === 12 && await listens(wordsPort) && existsSync(words.tailscale.proxy), said.split('\n')[0])
    }
    let seenAt = (await glance())?.at
    let period = 0
    for (const expected of ['delivered', 'timeout', 'delivered', 'delivered'] as const) {
      words.tailscale.become(expected === 'timeout' ? 'status-timeout' : 'silent')
      const met = await untilAsync(async () => {
        if (words.tailscale.probePending()) return false
        const before = words.tailscale.probes()
        const from = words.tailscale.statusRuns().length
        const start = Date.now()
        const next = await glance()
        const ms = Date.now() - start
        if (next && next.at === seenAt) return false
        const same = await glance()
        const repeatMs = Date.now() - start - ms
        const runs = words.tailscale.statusRuns().slice(from)
        const gets = words.tailscale.probes() - before
        const delivered = runs.length === 2 && runs[0]?.command === 'status --json' && runs[1]?.command === 'serve status --json' && runs.every(run => run.delivered)
        const last = runs.at(-1)
        const missed = last?.killed === true && !last.delivered && last.ms >= 900
        const facts = {
          status: missed || (expected === 'delivered' && delivered),
          fresh: next !== undefined && seenAt !== undefined && next.at > seenAt,
          reach: next?.reach === (missed ? 'unreachable' : 'ready'),
          answered: next?.answered === (missed ? undefined : false),
          shared: same?.at === next?.at && same?.reach === next?.reach && same?.answered === next?.answered,
          within: ms < lookWithinMs && repeatMs < lookWithinMs,
          checks: gets === (missed ? 0 : 1),
        }
        const ok = Object.values(facts).every(Boolean)
        const timing = runs.map(run => `${run.command} ${run.ms} ms`).join(', ')
        check(`silent address, period ${++period}: ${missed ? 'status timed out, no GET' : delivered ? 'one shared GET' : 'status ended early'} inside ${lookWithinMs} ms (${ms}/${repeatMs} ms; ${timing})`, ok,
          JSON.stringify({ expected, facts, seenAt, next, same, ms, repeatMs, runs, gets }))
        seenAt = next?.at
        return !ok || delivered || expected === 'timeout'
      }, WAIT_MS, 200)
      if (!met) {
        check(`no ${expected} period inside ${WAIT_MS} ms`, false, JSON.stringify({ period, seenAt, pending: words.tailscale.probePending(), last: words.tailscale.statusRuns().slice(-2) }))
        break
      }
    }
    const settled = await untilAsync(() => !words.tailscale.probePending(), WAIT_MS, 50)
    check('the last silent GET ended before the address starts answering', settled, JSON.stringify({ period, seenAt, pending: words.tailscale.probePending() }))
    words.tailscale.become('running')
    const beforeAnswer = words.tailscale.probes()
    const answered = await untilAsync(() => typed('', words.at).includes('Mercury answered there.'), WAIT_MS, 250)
    const again = typed('', words.at)
    check('the look after an answer reports the proved publication without another GET', answered && again.includes('Mercury answered there.') && words.tailscale.probes() === beforeAnswer + 1, again)
    typed('off', words.at)
    typed('', words.at)
    check('no request goes through a closed address', words.tailscale.probes() === beforeAnswer + 1)
    {
      for (const shape of ['stopped', 'signed-out', 'running'] as const) {
        words.tailscale.become(shape)
        const before = words.tailscale.calls()
        const said = typed('off', words.at)
        const calls = words.tailscale.asked().slice(before)
        check(`off with no record and Tailscale ${shape} gives no extra step with one read`, said === 'The phone’s door is closed.' && JSON.stringify(calls) === '["serve status --json"]', JSON.stringify({ said, calls }))
      }
      const absentOff = typed('off', absent.at)
      check('off with no record and no Tailscale asks for nothing', absentOff === 'The phone’s door is closed.', absentOff)
      const target = new URL(wordsAt).host
      const hostname = new URL(words.tailscale.address).hostname
      const exact = { TCP: { 443: { TerminateTLS: hostname, TCPForward: target } } }
      const put = (config: unknown) => writeFileSync(words.tailscale.proxy, JSON.stringify(config))
      put(exact)
      const reclaimed = typed('off', words.at)
      const twice = typed('off', words.at)
      check('without an ownership record off takes the exact abandoned publication down once and says so', reclaimed.includes('earlier Mercury home') && reclaimed.includes('taken down') && !existsSync(words.tailscale.proxy) && twice === 'The phone’s door is closed.', `${reclaimed} / ${twice}`)
      const other = net.createServer(socket => socket.destroy())
      await new Promise<void>(ready => other.listen(wordsPort, '127.0.0.1', ready))
      try {
        put(exact)
        const blockedOn = typed('on', words.at)
        const busyPort = typed('off', words.at)
        check('only on offers a remedy when another program is listening on the advertised port', blockedOn.includes(`Port ${wordsPort}`) && blockedOn.includes('type /phone on again') && busyPort.includes(`another program answers on port ${wordsPort}`) && busyPort.includes('still published') && !busyPort.includes('/phone') && existsSync(words.tailscale.proxy), busyPort)
      } finally {
        await new Promise<void>(closed => other.close(() => closed()))
      }
      const foreign: [string, unknown, string][] = [
        ['web app', { TCP: { 443: { HTTPS: true } }, Web: { [`${hostname}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }, 'tailscale serve --https=443 off'],
        ['other foreground', { Foreground: { session: { TCP: { 443: { HTTPS: true } } } } }, 'foreground'],
        ['Funnel', { ...exact, AllowFunnel: { [`${hostname}:443`]: true } }, 'Funnel'],
        ['foreground', { Foreground: { session: exact } }, 'foreground'],
        ['mixed', { ...exact, Web: { [`${hostname}:443`]: { Handlers: { '/': { Proxy: wordsAt } } } } }, 'more than one'],
        ['another service', { TCP: { 443: { TerminateTLS: hostname, TCPForward: '127.0.0.1:3000' } } }, 'tailscale serve --tls-terminated-tcp=443 off'],
      ]
      for (const [kind, config, remedy] of foreign) {
        put(config)
        const start = words.tailscale.calls()
        const on = typed('on', words.at)
        const beforeOff = words.tailscale.calls()
        const off = typed('off', words.at)
        const quiet = kind === 'foreground'
          ? off.includes('still published') && off.includes('another service answers') && !off.includes('/phone') && !off.includes('Ctrl+C')
          : off === 'The phone’s door is closed.'
        check(`only on offers a way out for ${kind}; off reads once and leaves it alone`, on.includes(remedy) && quiet && words.tailscale.calls() === beforeOff + 1 && words.tailscale.asked().slice(start).every(call => call.includes('status')) && readFileSync(words.tailscale.proxy, 'utf8') === JSON.stringify(config), `${on} / ${off}`)
      }
      put(exact)
      const from = words.tailscale.calls()
      const adopted = typed('on', words.at)
      check('on binds before taking back an exact unrecorded publication, without a second publication', adopted.includes('Your phone can reach Mercury now') && await listens(wordsPort) && words.tailscale.asked().slice(from).every(call => call.includes('status')), adopted.split('\n')[0])
      typed('off', words.at)
    }
    const lacking: Array<[TailscaleShape, string]> = [
      ['stopped', `${ABOUT} is not running on this computer. Open it and connect, ${AGAIN}`],
      ['signed-out', `${ABOUT} is not signed in on this computer. Open it and sign in, ${AGAIN}`],
      ['approval', `This computer is signed in to Tailscale and needs approval from a network administrator. Ask them to approve it, ${AGAIN}`],
      ['no-https', `HTTPS certificates are off for this Tailscale network. On the DNS page of the Tailscale admin console, under HTTPS Certificates, select Enable HTTPS, ${AGAIN}`],
      ['no-names', `Tailscale is running, but it gives this computer no name your phone can reach. Turn on MagicDNS at https://login.tailscale.com/admin/dns, ${AGAIN}`],
      ['consent', `Tailscale asks you to allow this computer to share a private web address in your Tailscale network. The page is open in your browser: allow it there, ${AGAIN}`],
      ['busy', `Tailscale forwards ${words.tailscale.address} to 127.0.0.1:3000. Mercury left it alone. If you no longer need that service, run tailscale serve --https=443 off, then type /phone on.\nNothing was turned on.`],
    ]
    for (const [shape, expected] of lacking) {
      words.tailscale.become(shape)
      const callsBefore = words.tailscale.calls()
      const said = typed('on', words.at)
      const removals = words.tailscale.asked().slice(callsBefore).filter(call => call.endsWith(' off'))
      check(
        `Tailscale ${shape}: /phone on says so in one plain sentence and what to do, ${shape === 'consent' ? 'opens the page that asks for the click, ' : shape === 'busy' ? 'leaves the other service’s settings alone, ' : ''}and no door is left open`,
        said === expected && JSON.stringify(await standsAt(words.at, words, wordsPort)) === offEverywhere && (shape !== 'consent' || browserSaw() === words.tailscale.consent) && removals.length === 0,
        JSON.stringify({ said, removals }),
      )
    }
    words.tailscale.become('running')
    const reachedFirst = typed('on', words.at)
    const movedPort = await freePort()
    await stopGateDaemon(words)
    const oldFile = join(words.home, 'phone-door', 'away', 'serve.json')
    const old = JSON.stringify({ address: words.tailscale.address, target: wordsAt })
    const oldHost = new URL(words.tailscale.address).host
    const legacyMapping = JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${oldHost}:443`]: { Handlers: { '/': { Proxy: wordsAt } } } } })
    writeFileSync(words.tailscale.proxy, legacyMapping)
    writeFileSync(oldFile, old)
    const restarted = await startGateDaemon(words.at, words.env as Record<string, string>)
    idlers.push(restarted)
    const green = await untilAsync(async () => (await glance(restarted))?.reach === 'ready', WAIT_MS, 100)
    words.tailscale.become('other-login')
    const wrongUser = typed('', words.at)
    const wrongSeen = await glance(restarted)
    check('a two-field home reopens green, remembers the login without writing it and never accepts a different one on a look', green && wrongSeen?.reach === 'unreachable' && wrongUser.includes('different account') && !wrongUser.includes('can reach Mercury at') && readFileSync(oldFile, 'utf8') === old, wrongUser)
    words.tailscale.become('running')
    const oldHeaders = { Host: oldHost, Origin: words.tailscale.address, Connection: 'close', 'Tailscale-User-Login':'owner@example.test' }
    const oldCode = codeIn(typed('pair', words.at))
    const oldResponse = await fetch(wordsAt + PAIRING_PATH, { method: 'POST', headers: { ...oldHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'old-mobile', code: oldCode }) })
    const oldCookie = (oldResponse.headers.get('set-cookie') ?? '').split(';')[0]!
    const extraCode = codeIn(typed('pair', words.at))
    const extraResponse = await fetch(wordsAt + PAIRING_PATH, { method: 'POST', headers: { ...oldHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'other-browser', code: extraCode }) })
    const extraCookie = (extraResponse.headers.get('set-cookie') ?? '').split(';')[0]!
    const useEarlierCookie = () => fetch(wordsAt + PAIRING_PATH, { keepalive: false, headers: { ...oldHeaders, Cookie: extraCookie } })
    const legacyGet = (withCookie: boolean) => fetch(wordsAt + PAIRING_PATH, { keepalive: false, headers: { ...oldHeaders, ...(withCookie ? { Cookie: oldCookie } : {}) } })
    check('the earlier HTTPS handler still requires its cookie until an explicit on', oldResponse.status === 204 && (await legacyGet(false)).status === 401 && (await legacyGet(true)).status === 200)
    writeFileSync(words.tailscale.proxy + '.no-tcp', 'yes')
    typed('on', words.at)
    check('a failed move to TCP restores the old private handler and its cookie', readFileSync(words.tailscale.proxy, 'utf8') === legacyMapping && (await legacyGet(true)).status === 200)
    unlinkSync(words.tailscale.proxy + '.no-tcp')
    const beforeMove = phone(wordsAt, words.tailscale.address, oldCookie, oldHost, 'owner@example.test')
    beforeMove.say(hello('before-move', 'old-mobile'))
    const wasConnected = await beforeMove.heard('welcome')
    const newOn = typed('on', words.at)
    const oldClosed = await beforeMove.closed()
    const upgraded = readFileSync(oldFile, 'utf8')
    check('the next explicit /phone on adds just the login digest to the mapping', newOn.startsWith('Your phone can reach Mercury now') && upgraded.includes(createHash('sha256').update('owner@example.test').digest('hex')) && !upgraded.includes('owner@example.test'))
    words.tailscale.present('one')
    const unknown = await legacyGet(false)
    const bound = await legacyGet(true)
    const secondBrowser = await legacyGet(false)
    const rejoined = phone(wordsAt, words.tailscale.address, null, oldHost)
    rejoined.say(hello('after-move', 'old-mobile'))
    check('a connected phone returns without a new code after the move', wasConnected !== undefined && oldClosed.code !== 0 && await rejoined.heard('welcome') !== undefined)
    const beforeFold = typed('unpair', words.at)
    check('an unseen earlier browser is labelled as such beside the device', beforeFold.includes('other-browser (earlier browser, since ') && beforeFold.includes('phone-one (since '))
    const folded = await useEarlierCookie()
    rejoined.say({ kind: 'ping', n: 51 })
    const stillHere = await rejoined.heard('pong', p => p.n === 51)
    words.tailscale.present('two')
    const reused = await useEarlierCookie()
    check('an old browser folds only into the known phone, keeps that phone connected and cannot admit another device', extraCookie !== '' && folded.status === 200 && stillHere?.n === 51 && reused.status === 401 && !typed('unpair', words.at).includes('other-browser'))
    const rebound = await legacyGet(true)
    words.tailscale.present('none')
    check('the old cookie binds its node only once and then another browser is paired', unknown.status === 401 && bound.status === 200 && secondBrowser.status === 200 && rebound.status === 401 && readFileSync(words.tailscale.proxy, 'utf8').includes('TerminateTLS'))
    check('the list gives the Tailscale name once and that name unpairs the node', typed('unpair', words.at).split('phone-one').length === 3 && typed('unpair phone-one', words.at).startsWith('Unpaired phone-one:'))
    await stopGateDaemon(restarted)
    await underFamilyDoorLock(join(words.at, 'home', 'phone-door'), held => writeDoorRecord(held, { port: movedPort }))
    const wordsMoved = await startGateDaemon(words.at, words.env as Record<string, string>)
    idlers.push(wordsMoved)
    const reopened = await untilAsync(() => listens(movedPort), WAIT_MS, 100)
    const movedSaid = typed('', words.at)
    check(
      'the door moved to another port while its daemon was away: /phone alone does not say the phone can reach Mercury, it says Tailscale still points at the earlier door and what to do',
      reachedFirst.startsWith(`Your phone can reach Mercury now at ${words.tailscale.address}`) && reopened &&
        !movedSaid.includes('can reach Mercury at') &&
        movedSaid.split('\n').slice(0, 2).join('\n') === 'The phone’s door is on, but your phone cannot reach it right now.\nTailscale still points this computer’s address at an earlier phone door: type /phone off, then /phone on again.',
      JSON.stringify({ reachedFirst, reopened, movedSaid }),
    )
    const absentSaid = answeredTheCard(true, absent.at)
    check(
      'Tailscale not on this computer: /phone on says what it is, where to get it, and to type /phone on again, and no door is left open',
      absentSaid === `Your phone reaches Mercury through Tailscale, a free app that links your phone and this computer privately, and it is not on this computer. Get it at https://tailscale.com/download for this computer and for your phone, sign in on both, ${AGAIN}` &&
        JSON.stringify(await standsAt(absent.at, absent, absentPort)) === offEverywhere,
      absentSaid,
    )
    const fencedSaid = answeredTheCard(true, fenced.at)
    check(
      'a run in the shape of a proof with no stand-in named starts no Tailscale, not even the one first on its PATH to ask its status, says so in words, and no door is left open',
      fencedSaid === 'No Tailscale was started: MERCURY_LOCAL_PROBE_TARGETS is set — a proof run reaches no host off the box, and MERCURY_TAILSCALE_CMD names no stand-in for it.\nNothing was turned on.' &&
        !existsSync(join(sentinel, 'ran')) &&
        JSON.stringify(await standsAt(fenced.at, fenced, fencedPort)) === offEverywhere,
      JSON.stringify({ fencedSaid, ran: existsSync(join(sentinel, 'ran')) ? readFileSync(join(sentinel, 'ran'), 'utf8') : null }),
    )

    const everListened = await untilAsync(() => listens(legacyPort), 2000, 100)
    const legacySaid = typed('', legacy.at)
    check(
      'a home whose record says on and holds no yes to the question (as the build before wrote it) is off: a daemon of this build starts, nothing listens and no Tailscale is started, and /phone alone says off',
      !everListened && legacy.tailscale.calls() === 0 && legacySaid.split('\n')[0] === 'The phone’s door is off: no phone can reach Mercury.',
      JSON.stringify({ everListened, legacySaid, calls: legacy.tailscale.asked() }),
    )
    legacy.tailscale.become('stopped')
    const legacyYes = answeredTheCard(true, legacy.at)
    await stopGateDaemon(legacy)
    const legacyAgain = await startGateDaemon(legacy.at, legacy.env as Record<string, string>)
    idlers.push(legacyAgain)
    const listenedAgain = await untilAsync(() => listens(legacyPort), 2000, 100)
    const legacyRecord = JSON.parse(fileOf(legacy.at, 'door.json') ?? '{}') as { on?: boolean; agreedAt?: string | null }
    check(
      'that home answers the question yes while Tailscale is stopped: nothing is turned on; the record says off with the yes kept, and after its daemon is started again nothing listens',
      legacyYes === `${ABOUT} is not running on this computer. Open it and connect, ${AGAIN}` && legacyRecord.on === false && typeof legacyRecord.agreedAt === 'string' && !listenedAgain,
      JSON.stringify({ legacyYes, legacyRecord, listenedAgain }),
    )
    const OLDER = 'Mercury’s daemon is still from the version before, which cannot let your phone reach Mercury: type /daemon restart to move it to this version, then /phone on again.'
    const olderDaemon = async (name: string, answer: (frame: Record<string, unknown>) => Record<string, unknown>) => {
      const at = join(scratch, name)
      const daemonAt = join(at, 'home', 'daemon')
      mkdirSync(daemonAt, { recursive: true })
      writeFileSync(join(daemonAt, 'control.key'), 'an-older-daemon\n')
      const heard: Array<Record<string, unknown>> = []
      const server = net.createServer(sock => {
        let got = ''
        sock.setEncoding('utf8').on('data', text => {
          got += text
          const end = got.indexOf('\n')
          if (end < 0) return
          const frame = JSON.parse(got.slice(0, end)) as Record<string, unknown>
          heard.push(frame)
          sock.end(`${JSON.stringify(answer(frame))}\n`)
        })
      })
      await new Promise<void>(done => server.listen(join(daemonAt, 'control.sock'), () => done()))
      writeFileSync(join(daemonAt, 'daemon.json'), JSON.stringify({ pid: process.pid, controlSock: join(daemonAt, 'control.sock') }))
      return { at, heard, close: () => new Promise<void>(done => server.close(() => done())) }
    }
    const knowsTheVerb = await olderDaemon('older-knows', frame =>
      frame.do === 'state' ? { ok: true, op: 'phone-door', door: { state: 'closed' } } : { ok: true, op: 'phone-door', door: { state: 'open', address: 'http://127.0.0.1:9', appTakenAt: null, setUp: 'http://127.0.0.1:9/install.html#pair=0000000000AA' } },
    )
    const knowsItSaid = await typedBeside("await phone.afterTheCard('on', true)", knowsTheVerb.at)
    const knowsItStanding = await typedBeside("await phone.phoneAnswer('')", knowsTheVerb.at)
    await knowsTheVerb.close()
    check(
      'a daemon of the version before that knows the door but turns no address on: /phone on says so in one sentence and what to do, asks it to open nothing and claims no address, and /phone alone says the same',
      knowsItSaid === OLDER && !knowsTheVerb.heard.some(frame => frame.do !== 'state') && !knowsItSaid.includes('undefined') && knowsItStanding.endsWith(`\n${OLDER}`),
      JSON.stringify({ knowsItSaid, knowsItStanding, heard: knowsTheVerb.heard.map(frame => frame.do) }),
    )
    const knowsNoDoor = await olderDaemon('older-knows-not', () => ({ ok: false, code: 'EUNKNOWN', error: 'unknown op: phone-door' }))
    const noDoorSaid = await typedBeside("await phone.afterTheCard('on', true)", knowsNoDoor.at)
    const noDoorOff = await typedBeside("await phone.phoneAnswer('off')", knowsNoDoor.at)
    const receipt = await typedBeside("await new Promise((resolve, reject) => phone.call((result, options) => resolve(JSON.stringify({result, ...options})), {}, 'off').catch(reject))", knowsNoDoor.at)
    check('the complete older-daemon sentence goes to the same display-only receipt as every phone answer and not to a command result', receipt === JSON.stringify({ display: 'receipt', text: OLDER }), receipt)
    check('the rail stays absent when the daemon does not know the phone look', await panel(knowsNoDoor.at, 'ready') === 'null')
    await knowsNoDoor.close()
    check(
      'a daemon of the version before that does not know the door at all: /phone on says the same sentence and asks it to open nothing, and /phone off, which it cannot answer either, says the same',
      noDoorSaid === OLDER && noDoorOff === OLDER && !knowsNoDoor.heard.some(frame => frame.do === 'open'),
      JSON.stringify({ noDoorSaid, noDoorOff, heard: knowsNoDoor.heard.map(frame => frame.do) }),
    )
  }

  console.log('§1 /phone’s verb: closed until it is opened, and it says what it lacks')
  check('a daemon that was never asked has its door closed, and nothing listens on the port', (await door('state')).door?.state === 'closed' && !(await listens(port)))
  const chatLink = '/m/mac/p/4/f/4.folder/c/4.4a013f0b-747f-4b6d-9033-265db0bbd036'
  const navigate = ['Sec-Fetch-Mode: navigate']
  const script = ['Sec-Fetch-Mode: no-cors', 'Sec-Fetch-Dest: script', 'Accept: text/html']
  const reload = (path: string, headers: string[]) => asked(port, new URL(origin).host, path, headers)
  const stock = await door('open')
  check('with no phone.app a fresh installation opens the bundled phone and its setup page', stock.ok === true && stock.door?.state === 'open' && stock.door.appTakenAt === null && !!stock.door.setUp, JSON.stringify(stock))
  if (stock.door?.state === 'open') {
    const getPage = async (path: string) => fetch(origin + path, { keepalive: false, headers: { Connection: 'close' } })
    const pages = await Promise.all(['/', '/install.html'].map(async path => (await getPage(path)).text()))
    const assets = new Set(pages.flatMap(page => [...page.matchAll(/(?:src|href)="(\/[^"?#]+)"/g)].map(row => row[1]!)))
    check('the two production pages use distinct entry scripts', pages[0]!.includes('<title>Mercury</title>') && pages[1]!.includes('<title>Mercury on your phone</title>') && [...assets].some(name => name.startsWith('/assets/app-') && name.endsWith('.js')) && [...assets].some(name => name.startsWith('/assets/install-') && name.endsWith('.js')), pages.map(page => page.slice(0, 120)).join(' '))
    const restored = await reload(chatLink, [...navigate, 'Sec-Fetch-Dest: document'])
    check('reloading a chat serves the same bundled page as opening the app', restored.status === 200 && restored.body === pages[0], String(restored.status))
    check('the bundled app never supplies its page for a missing script or a wire path', (await reload('/assets/gone.js', script)).status === 404 && (await reload(chatLink, script)).status === 404 && (await reload('/phone/nothing', navigate)).status === 404)
    const clientScripts: string[] = []
    for (const path of assets) {
      const response = await getPage(path)
      const body = await response.arrayBuffer()
      check('the bundled app serves ' + path, response.status === 200 && body.byteLength > 0 && !response.headers.get('content-type')?.includes('text/html'), String(response.status))
      if (path.endsWith('.js')) clientScripts.push(new TextDecoder().decode(body))
    }
    const client = clientScripts.join(' ')
    check('the phone app served by default supports adding photos and dictating messages', ['Add photos', 'Dictate', 'getUserMedia', 'transcribe', 'media_type'].every(word => client.includes(word)))
    const processor = client.match(/take[.]worklet-[a-zA-Z0-9_-]+[.]js/)?.[0]
    const worklet = processor ? await getPage('/assets/' + processor) : undefined
    check('dictation loads its audio processor from the bundled app', worklet?.status === 200 && (await worklet.text()).includes('registerProcessor'), processor)
    const manifest = await getPage('/manifest.webmanifest')
    const tag = manifest.headers.get('etag')
    const contents = await manifest.text()
    const cached = await fetch(origin + '/manifest.webmanifest', { headers: { 'If-None-Match': tag ?? '', Connection: 'close' } })
    const range = await fetch(origin + '/manifest.webmanifest', { headers: { Range: 'bytes=0-9', Connection: 'close' } })
    check('the bundled app supports revalidation and byte ranges', !!tag && cached.status === 304 && range.status === 206 && await range.text() === contents.slice(0, 10), String(cached.status) + ' ' + range.status)
    check('development pages are not part of the shipped app', (await getPage('/bench.html')).status === 404 && (await getPage('/address.html')).status === 404)
  }
  const override = join(scratch, 'own-phone-app')
  writePhoneApp(override, '<!doctype html><title>custom phone</title>')
  settings(override)
  const custom = await door('open')
  check('a custom folder takes precedence when configured', custom.door?.state === 'open' && (await get('/')).bytes.toString().includes('<title>custom phone</title>'), JSON.stringify(custom))
  settings(undefined)
  const builtIn = await door('open')
  check('removing the override returns to the bundled app even with an intact previous copy', builtIn.door?.state === 'open' && builtIn.door.appTakenAt === null && (await get('/')).bytes.toString().includes('<title>Mercury</title>'), JSON.stringify(builtIn))
  settings(override)
  await door('open')
  removeScratch(override)
  const noFolder = await door('open')
  check('a missing explicitly configured folder is reported, not silently replaced', noFolder.ok === false && !!noFolder.error?.includes('index.html'), JSON.stringify(noFolder))
  settings(undefined)
  const recoveredStock = await door('open')
  check('a removed setting no longer depends on a deleted custom folder', recoveredStock.door?.state === 'open' && recoveredStock.door.appTakenAt === null && (await get('/install.html')).bytes.toString().includes('<title>Mercury on your phone</title>'), JSON.stringify(recoveredStock))
  await door('close')
  const reopenedStock = await door('open')
  check('reopening cannot revive a retired custom copy', reopenedStock.door?.state === 'open' && (await get('/')).bytes.toString().includes('<title>Mercury</title>'), JSON.stringify(reopenedStock))
  await door('close')
  settings(app)
  for (const [folder, words] of [[work, FIRST_LINE], [notes, SECOND_LINE]] as const) {
    const sent = await line(folder, words)
    check(`a chat is started in ${folder.slice(root.length + 1)}`, sent.ok === true, JSON.stringify(sent))
  }
  const opened = await door('open')
  check('opened with the folder named, it answers open at the loopback address and says when it took the app', opened.door?.state === 'open' && opened.door.address === origin && typeof opened.door.appTakenAt === 'string' && opened.door.setUp?.startsWith(`${origin}/install.html#pair=`) === true, JSON.stringify(opened))

  const closedSaid = {
    nothing: saidOfClosed({ state: 'closed' }),
    one: saidOfClosed({ state: 'closed', stopped: ['Fix the login'] }),
    all: saidOfClosed({ state: 'closed', stopped: ['Fix the login', 'Sum the week up'], unanswered: ['Read the page'], heldElsewhere: 2, leftBehind: ['WHAT A PART LEFT BEHIND'] }),
    oneElsewhere: saidOfClosed({ state: 'closed', heldElsewhere: 1 }),
  }
  check(
    '/phone off says closed and no more when it stopped nothing; a chat it stopped is named with what became of it, several are counted and named, one it stopped without an answer from its session is said to be so, sessions an earlier daemon holds for the phone are counted, and what a part left behind comes last',
    JSON.stringify(closedSaid) ===
      JSON.stringify({
        nothing: 'The phone’s door is closed.',
        one: 'The phone’s door is closed.\nStopped one chat that still had work running and no window open on its project: “Fix the login”. What it had done is kept; open it to go on.',
        all: 'The phone’s door is closed.\nStopped 2 chats that still had work running and no window open on their projects: “Fix the login”, “Sum the week up”. What each had done is kept; open one to go on.\nStopped one chat without knowing whether work was running in it, because its session did not answer in time: “Read the page”. What it had done is kept; open it to go on.\nAn earlier Mercury daemon of this home holds 2 more chats for the phone and lets them go within moments: one with work running is stopped, unless a window is open on its project.\nWHAT A PART LEFT BEHIND',
        oneElsewhere: 'The phone’s door is closed.\nAn earlier Mercury daemon of this home holds one more chat for the phone and lets it go within moments: one with work running is stopped, unless a window is open on its project.',
      }),
    JSON.stringify(closedSaid),
  )

  console.log('§2 a phone pairs once, with the code of the set-up page')
  cookie = await pairFirst(origin, opened.door?.setUp ?? '')

  console.log('§3 the app’s files and the list')
  const page = await get('/')
  check('the door serves the app’s page', page.status === 200 && page.type.startsWith('text/html') && page.bytes.toString() === '<!doctype html><title>first build</title>', JSON.stringify({ ...page, bytes: page.bytes.toString() }))
  const shellKnock = await reload('/', ['User-Agent: phone-shell'])
  check('a shell with only its user agent gets the index file at the root', shellKnock.status === 200 && shellKnock.body.includes('first build'))
  for (const path of ['/m/mac', '/m/mac/chats', '/m/mac/chats/new', '/m/mac/p/4', '/m/mac/p/4/new', chatLink, `${chatLink}/session`, '/a/future.route', '/assets/gone.js']) {
    const document = await reload(path, navigate)
    check(`navigation to ${path} loads the app`, document.status === 200 && document.body.includes('first build'))
  }
  check('script requests never receive the app for a missing script or a chat route', (await reload('/assets/gone.js', script)).status === 404 && (await reload(chatLink, script)).status === 404)
  check('HTML Accept supplies navigation only when no fetch metadata is sent', (await reload(chatLink, ['Accept: text/html,application/xhtml+xml'])).status === 200 && (await reload(chatLink, ['Accept: */*'])).status === 404 && (await reload(chatLink, ['Accept: text/html', 'Sec-Fetch-Site: same-origin'])).status === 404)
  check('a missing wire path is never an app navigation', (await reload('/phone/nothing', navigate)).status === 404 && (await reload('/phone/nothing', script)).status === 404)
  const part = await get('/assets/clip.mp4', { Range: 'bytes=0-99' })
  check('100 bytes asked of a clip come back as 206 with their range, as video/mp4', part.status === 206 && part.bytes.length === 100 && part.range === 'bytes 0-99/300' && part.type === 'video/mp4', JSON.stringify({ ...part, bytes: part.bytes.length }))
  check('a range past the end is 416', (await get('/assets/clip.mp4', { Range: 'bytes=300-' })).status === 416)
  const list = await get(PAIRING_PATH)
  const machines = readJson(pairing, list.bytes.toString(), 'pairing')
  check('the list at the wire’s pairing path reads by the wire’s own reader: one machine whose door is /door', machines.ok && machines.value.machines.length === 1 && machines.value.machines[0]!.door === '/door', list.bytes.toString())
  writePhoneApp(app, '<!doctype html><title>second build</title>')
  check('the folder rebuilt, the door still serves the app as it was when /phone was typed', (await get('/')).bytes.toString().includes('first build'))
  const retaken = await door('open')
  check('/phone typed again, it serves the new build and says the new time', (await get('/')).bytes.toString().includes('second build') && retaken.door?.appTakenAt !== opened.door?.appTakenAt, JSON.stringify(retaken))

  console.log('§4 who may ask')
  const elsewhere = await get('/', { Host: `mercury.example:${port}` })
  check('a request that names another host is refused', elsewhere.status === 403 && elsewhere.bytes.toString().includes(origin), elsewhere.bytes.toString())
  check('a request that is not a read is refused without the door’s own origin', (await get(PAIRING_PATH, {}, 'POST')).status === 403)
  const foreign = await phone(origin, 'http://mercury.example').refused()
  check('a socket asked for by another site’s page is refused', foreign.status === 403 && foreign.body.includes('only from its own pages'), JSON.stringify(foreign))
  check('a socket asked for with no origin is refused', (await phone(origin, null).refused()).status === 403)
  const unpaired = await phone(origin, origin, null).refused()
  check('a socket asked for by a phone that is not paired is refused, and so is the list', unpaired.status === 401 && (await get(PAIRING_PATH, { Cookie: '' })).status === 401, JSON.stringify(unpaired))

  console.log('§5 hello, the directory, ping, a chat watched')
  const first = phone(origin)
  first.say(hello('life-1'))
  first.say({ kind: 'ping', n: 7 })
  const welcome = await first.heard('welcome')
  const listed = await first.heard('directory')
  check('hello is answered by welcome, then the directory, and every frame reads by the wire’s own reader', welcome?.wire === 1 && first.frames[0]?.kind === 'welcome' && first.frames[1]?.kind === 'directory' && first.faults.length === 0, JSON.stringify({ frames: first.frames.map(frame => frame.kind), faults: first.faults }))
  check('the directory lists the profile, its two folders by name, and each chat under the line it was started with', listed?.directory.profiles.length === 1 && listed.directory.profiles[0]!.folders.map(folder => folder.name).sort().join() === 'notes,work' && chatsOf(listed.directory).map(chat => chat.title).sort().join('|') === [FIRST_LINE, SECOND_LINE].sort().join('|'), JSON.stringify(listed?.directory))
  check('each chat’s id names its profile and its session', chatsOf(listed?.directory).every(chat => chatNameOf(chat.id)?.profile === 1 && (chatNameOf(chat.id)?.session.length ?? 0) > 0))
  const faces = chatsOf(listed?.directory).map(chat => ({ shown: chat.face, kept: recordIn(home, rec => rec.sessionId === chatNameOf(chat.id)?.session)?.phoneFace }))
  check('each chat the phone is shown has a face of its own, the one kept in the chat’s record', faces.length > 1 && new Set(faces.map(face => face.shown)).size === faces.length && faces.every(face => face.shown === face.kept), JSON.stringify(faces))
  const logins = listed?.directory.profiles[0]?.logins ?? []
  check(
    'the directory names the home’s one sign-in as a key, with the models a chat there may be set to, and every chat runs on a login it names',
    logins.length === 1 && logins[0]!.by === 'api_key' && logins[0]!.models.length > 0 && chatsOf(listed?.directory).length > 0 && chatsOf(listed?.directory).every(chat => chat.login === logins[0]!.id),
    JSON.stringify({ logins: logins.map(login => ({ ...login, models: login.models.slice(0, 3) })), chats: chatsOf(listed?.directory).map(chat => ({ model: chat.model, login: chat.login })) }),
  )
  const pong = await first.heard('pong')
  check('ping is answered by pong with its number and the machine’s clock', pong?.n === 7 && Math.abs(Date.parse(pong.at) - Date.now()) < 60_000, JSON.stringify(pong))
  const watchedChat = chatsOf(listed?.directory)[0]
  if (watchedChat !== undefined) first.say({ kind: 'watch', chat: watchedChat.id, after: 0 })
  const watching = await first.heard('watching')
  const logged = first.frames.slice(0, watching === undefined ? 0 : first.frames.indexOf(watching)).flatMap(frame => (frame.kind === 'entry' && frame.chat === watchedChat?.id ? [frame.n] : []))
  check('a watch of a listed chat from its start is answered with that chat’s whole log, numbered from 1 to the head the door then names, never with gone', watchedChat !== undefined && watching?.chat === watchedChat.id && watching.head > 0 && logged.join() === Array.from({ length: watching.head }, (_, at) => at + 1).join() && !first.frames.some(frame => frame.kind === 'gone'), JSON.stringify({ head: watching?.head, logged, frames: first.frames.map(frame => frame.kind) }))
  const second = phone(origin)
  second.say(hello('life-1'))
  const again = await second.heard('welcome')
  check('a second hello with the same life ends the earlier socket and is welcomed in the same epoch', (await first.closed()).code !== 0 && again?.epoch === welcome?.epoch, JSON.stringify({ again, welcome }))
  const early = phone(origin)
  early.say({ kind: 'unwatch' })
  check('a socket that says anything but hello or ping first is closed', (await early.closed()).code === 1002)
  const garbled = phone(origin)
  garbled.say({ kind: 'hello', wire: 1 })
  const fault = await garbled.closed()
  check('a frame the wire cannot read closes the socket with the wire’s own fault', fault.code === 1003 && fault.words.includes('frame.device'), JSON.stringify(fault))
  const unlike = phone(origin)
  unlike.say({ kind: 'hello', wire: 2, device: 'proof-phone', life: 'life-of-wire-2' } as PhoneFrame)
  const told = await unlike.heard('welcome')
  unlike.say({ kind: 'ping', n: 9 })
  if (watchedChat !== undefined) unlike.say({ kind: 'watch', chat: watchedChat.id, after: 0 })
  second.say({ kind: 'ping', n: 11 })
  const after = await second.heard('pong', frame => frame.n === 11)
  const more = await untilAsync(() => unlike.frames.length > 1, 250, 25)
  check('a hello of another wire is answered by a welcome that names the door’s own wire, and by nothing after it', told?.wire === 1 && after !== undefined && !more && unlike.faults.length === 0, JSON.stringify({ frames: unlike.frames.map(frame => frame.kind), faults: unlike.faults }))
  unlike.hangUp()

  console.log('§6 the directory is sent again when a chat changes')
  await second.heard('directory')
  const before = second.frames.findLast((frame): frame is Extract<MachineFrame, { kind: 'directory' }> => frame.kind === 'directory')
  const lined = chatsOf(before?.directory).find(chat => chat.title === SECOND_LINE)
  const cursor = second.frames.length
  const sent = await line(notes, 'One more line.', lined === undefined ? undefined : chatNameOf(lined.id)?.session)
  const moved = await second.heard('directory', frame => frame.directory.rev > (before?.directory.rev ?? 0) && JSON.stringify(chatsOf(frame.directory).find(chat => chat.id === lined?.id)) !== JSON.stringify(lined), cursor)
  check('a line sent to a chat brings the phone a later directory in which that chat has changed', sent.ok === true && lined !== undefined && moved !== undefined, JSON.stringify({ sent, lined, later: second.frames.slice(cursor).map(frame => frame.kind) }))

  console.log('§7 a process inside a session of this home cannot use the door')
  const knockSession = chatsOf(listed?.directory).find(chat => chat.title === FIRST_LINE)
  const knock = await line(work, 'KNOCK-THE-DOOR', knockSession === undefined ? undefined : chatNameOf(knockSession.id)?.session)
  await untilAsync(() => existsSync(knocked), WAIT_MS, 50)
  const inside = existsSync(knocked) ? (JSON.parse(readFileSync(knocked, 'utf8')) as Knocked) : undefined
  check('the session’s own shell asks for the list and is refused, in words that say what it runs under', knock.ok === true && inside?.list.status === 403 && inside.list.body.includes('acts for the operator') && /cannot be the operator — it runs under Mercury command \d+ of this home/.test(inside.list.body), JSON.stringify({ knock, inside }))
  check('the same shell asks for the socket with the door’s own origin and is refused the same way', inside?.socket.status === 403 && inside.socket.body.includes('acts for the operator'), JSON.stringify(inside))
  check('while this proof, outside every session of that home, is still served', (await get(PAIRING_PATH)).status === 200)
  const profileTwo = `${home}2`
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }] }))
  const fromProfileTwo = await runUnder(join(scratch, 'family-knock'), { name: 'holder.mjs', words: [], env: {} }, 'fetch(process.argv[1]).then(async answer => process.stdout.write(JSON.stringify({ status: answer.status, body: await answer.text() })))', [origin + PAIRING_PATH], pid => {
    mkdirSync(join(profileTwo, 'sessions'), { recursive: true, mode: 0o700 })
    writeFileSync(join(profileTwo, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: randomUUID(), cwd: work, startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })
  })
  unlinkSync(join(home, 'profiles.json'))
  const answeredTwo = JSON.parse(fromProfileTwo || '{}') as { status?: number; body?: string }
  check('a process under a session that profile 2 of this home’s family records asks for the list and is refused the same way', answeredTwo.status === 403 && (answeredTwo.body ?? '').includes('acts for the operator') && / it runs under Mercury session \d+/.test(answeredTwo.body ?? ''), fromProfileTwo)

  console.log('one chat through the door, with a terminal attached to the same session')
  await chatChecks({ origin, home, talk, free, forked, line, control: frame => ask(plane().controlSock, { proto: PROTO, auth: daemon!.key, ...frame }), check })

  console.log('§8 away from this computer, with no phone connected: the private address, a second phone, a notice')
  for (const made of phones) if (made !== quietPhone && made !== attendedPhone && made !== onlooker) made.hangUp()
  const alone = (await second.closed()).code !== 0
  check('every phone is hung up before it, and the last socket is seen closed', alone)
  if (knockSession === undefined) check('the chat of the first line is listed', false)
  else await awayChecks({ origin, home, away, chat: knockSession.id, session: chatNameOf(knockSession.id)?.session ?? '', act, setUp, check })

  console.log('§9 the door goes with the plane: a newer daemon takes it over from one that still holds live sessions')
  const held = phone(origin)
  held.say(hello('life-9'))
  check('a phone that connects after the door stood alone is welcomed and given the directory', (await held.heard('welcome')) !== undefined && (await held.heard('directory')) !== undefined)
  earlier = plane().pid
  const linedSession = lined === undefined ? '' : (chatNameOf(lined.id)?.session ?? '')
  if (lined !== undefined) held.say(saying('say-before', lined.id, 'ASK-BEFORE-THE-TAKEOVER'))
  const heldBefore = await untilAsync(() => recordIn(home, rec => rec.sessionId === linedSession)?.phoneHold?.pid === earlier && asksIn(home, linedSession).length === 1, WAIT_MS, 50)
  check('a line the phone says before the takeover is held by the daemon that hosts its session, with its ask standing', heldBefore, JSON.stringify({ record: recordIn(home, rec => rec.sessionId === linedSession), asks: asksIn(home, linedSession).length }))
  const log = openSync(join(root, 'successor.log'), 'a')
  const windowOfTheSuccessor = join(home, 'sessions', `${process.pid}.json`)
  mkdirSync(join(home, 'sessions'), { recursive: true })
  writeFileSync(windowOfTheSuccessor, JSON.stringify({ pid: process.pid, sessionId: randomUUID(), cwd: root, startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })
  const successor = spawn(NODE, [nextBuild(root, DIST), 'daemon', 'run', daemon.cwd], { cwd: daemon.cwd, env: { ...daemon.env, MERCURY_DAEMON_HANDOVER_FROM: String(earlier) }, stdio: ['ignore', log, log], detached: true })
  successor.unref()
  const took = await untilAsync(() => plane().pid === successor.pid, WAIT_MS, 50)
  check('a daemon of a newer build takes the plane', took, readFileSync(join(root, 'successor.log'), 'utf8').slice(-600))
  const dropped = await held.closed()
  check('the phone that was connected to the earlier daemon’s door is hung up', dropped.code !== 0, JSON.stringify(dropped))
  const handed = await untilAsync(async () => (await door('state')).door?.state === 'open', WAIT_MS, 100)
  check('the daemon that serves the plane holds the door within moments, while the earlier one still lives with its sessions', handed && alive(earlier), JSON.stringify({ state: await door('state'), earlierAlive: alive(earlier), log: readFileSync(join(root, 'successor.log'), 'utf8').slice(-600) }))
  const stray = await verb({ op: 'phone-door', do: 'open', agreed: true }, predecessorSockPath(earlier, plane().controlSock))
  check('asked to open it, the earlier daemon says the door goes with the daemon that serves the home, and opens nothing', stray.ok === false && (stray.error ?? '').includes('the phone’s door goes with it') && (await door('state')).door?.state === 'open', JSON.stringify(stray))
  const third = phone(origin)
  third.say(hello('life-3'))
  check('a phone is welcomed there in the epoch it knew', (await third.heard('welcome'))?.epoch === welcome?.epoch)
  const sessionsIn = (): number => {
    try {
      return Object.keys((JSON.parse(readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, unknown> }).workers).length
    } catch {
      return -1
    }
  }
  const sessionsBefore = sessionsIn()
  const earlierLineId = randomUUID()
  const toTheEarlier = { kind: 'say', op: earlierLineId, chat: lined?.id, prompt: { type: 'prompt', id: earlierLineId, content: TO_THE_EARLIER_DAEMON, sent_at: new Date().toISOString(), origin: { kind: 'phone', device: 'proof-phone' } } }
  if (lined !== undefined) third.say(toTheEarlier)
  const toldFirst = lined === undefined ? undefined : await third.heard('receipt', frame => frame.op === toTheEarlier.op)
  if (lined !== undefined && toldFirst === undefined) {
    third.say(toTheEarlier)
    await third.heard('receipt', frame => frame.op === toTheEarlier.op)
  }
  const receiptsForTheEarlier = (): Receipt[] => third.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === toTheEarlier.op ? [frame.receipt] : []))
  const tookTheLine = (receipt: Receipt): boolean => receipt.to === 'say' && (receipt.result.accepted || receipt.result.reason === 'duplicate')
  const copiesThere = (): number => transcriptIn(home, linedSession).split(TO_THE_EARLIER_DAEMON).length - 1
  await untilAsync(() => copiesThere() > 0, receiptsForTheEarlier().some(tookTheLine) ? WAIT_MS : 0, 50)
  const truthful = (receipt: Receipt): boolean => (tookTheLine(receipt) ? copiesThere() === 1 : receipt.to === 'not_delivered' && copiesThere() === 0)
  check(
    'while the window that started the newer daemon is open, a line the phone says through that daemon to the chat the earlier daemon of another build still holds is answered truly, sent again under the same op and id only when no receipt came: each receipt says taken while the line is in that chat once, or not delivered while it is in no chat, and no other session is begun',
    lined !== undefined && receiptsForTheEarlier().length >= 1 && receiptsForTheEarlier().length <= (toldFirst === undefined ? 2 : 1) && receiptsForTheEarlier().every(truthful) && sessionsIn() === sessionsBefore,
    JSON.stringify({ receipts: receiptsForTheEarlier(), sentAgain: toldFirst === undefined, copies: copiesThere(), sessions: [sessionsBefore, sessionsIn()] }),
  )
  unlinkSync(windowOfTheSuccessor)
  const off = await door('close')
  check('/phone off, typed where the plane is, closes it for good: the phone is hung up and nothing listens', off.door?.state === 'closed' && (await third.closed()).code !== 0 && !(await listens(port)) && alive(earlier), JSON.stringify({ off, listens: await listens(port) }))
  const letGoThere = await untilAsync(() => {
    const rec = recordIn(home, found => found.sessionId === linedSession)
    return rec?.phoneHold === undefined && rec?.parkedAt !== undefined && asksIn(home, linedSession).length === 0
  }, WAIT_MS, 100)
  check('and the earlier daemon lets go of the session it still held for the phone: its work is stopped, its ask withdrawn, and what was asked never ran', letGoThere && !existsSync(join(notes, 'asked-before-the-takeover.txt')) && alive(earlier), JSON.stringify({ record: recordIn(home, found => found.sessionId === linedSession), asks: asksIn(home, linedSession).length }))
  const reopened = await door('open')
  check('and /phone opens it again there', reopened.door?.state === 'open' && (await get('/')).status === 200, JSON.stringify(reopened))

  console.log('§10 the newer daemon gone, the door goes back with the plane')
  const newer = plane().pid
  await verb({ op: 'shutdown' })
  const back = await untilAsync(() => planePid() === earlier && !alive(newer), WAIT_MS, 50)
  check('the newer daemon gone, the earlier one serves the home again', back, JSON.stringify({ plane: planePid(), earlier, newerAlive: alive(newer) }))
  const backOpen = back && (await untilAsync(async () => (await door('state')).door?.state === 'open' && (await listens(port)), WAIT_MS, 100))
  check('and opens the door by itself, because the door is still on', backOpen, back ? JSON.stringify(await door('state')) : 'the earlier daemon did not take the plane back')

  console.log('§11 on is remembered; a phone unpaired is cut; off closes')
  await stopGateDaemon({ ...daemon, sock: back ? plane().controlSock : predecessorSockPath(earlier!, daemon.sock) })
  daemon = undefined
  check('that daemon gone, the port is closed', (await untilAsync(async () => !alive(earlier!) && !(await listens(port)), WAIT_MS, 50)))
  earlier = undefined
  daemon = await startGateDaemon(root, providers)
  check('a daemon started again on that home opens the door by itself, serving the same copy', (await untilAsync(() => listens(port), WAIT_MS, 50)) && (await get('/')).bytes.toString().includes('second build'))
  const returned = phone(origin)
  returned.say(hello('life-2'))
  check('and a phone is welcomed in the epoch it knew', (await returned.heard('welcome'))?.epoch === welcome?.epoch)
  const unpairing = (await act('unpair', { device: 'proof-phone' })) as { removed?: boolean } | undefined
  check('a phone unpaired by the operator is hung up at once, and its cookie opens nothing more', unpairing?.removed === true && (await returned.closed()).code !== 0 && (await get(PAIRING_PATH)).status === 401 && (await phone(origin).refused()).status === 401, JSON.stringify(unpairing))
  await awayClose(away, () => act('serve-on'), () => door('close'))
  await door('open')
  const shut = await door('close')
  check('/phone off closes it: the verb answers closed and nothing listens', shut.door?.state === 'closed' && (await untilAsync(async () => !(await listens(port)), WAIT_MS, 50)), JSON.stringify(shut))

  console.log('§12 /phone off typed while the daemon cannot be reached')
  const onAgain = await door('open')
  const reached = (await act('serve-on')) as { state?: string; address?: string } | undefined
  const last = plane().pid
  await stopGateDaemon({ ...daemon, sock: plane().controlSock })
  daemon = undefined
  const stopped = await untilAsync(async () => !alive(last) && !(await listens(port)), WAIT_MS, 50)
  const typedOff = typed('off')
  check(
    'with no daemon running it says closed, having turned the door off in its record itself, and names the Tailscale address the door still has as one the next daemon checks',
    onAgain.door?.state === 'open' && stopped && reached?.address !== undefined && typedOff === `The phone’s door is closed.\nIts Tailscale address ${reached.address} will be checked when Mercury’s daemon next starts.`,
    JSON.stringify({ onAgain, stopped, reached, typedOff }),
  )
  const mapped = reached?.state === 'on' && existsSync(away.proxy)
  daemon = await startGateDaemon(root, providers)
  const openedAgain = await untilAsync(() => listens(port), 1500, 50)
  check('so the daemon that starts next leaves the door closed', !openedAgain && (await door('state')).door?.state === 'closed', JSON.stringify({ openedAgain, state: await door('state') }))
  const unmapped = await untilAsync(() => !existsSync(away.proxy), WAIT_MS, 50)
  check('and takes away the private address the door still had, which /phone off could not do with no daemon', mapped && unmapped, JSON.stringify({ reached, mapped, unmapped }))

  console.log('§13 a door costs nothing while nobody uses it: the daemon’s own file operations over ten idle seconds')
  const neverWindow = await idleWindow(census, never.pid, neverIdleFrom)
  check('a daemon of a home that never asked for a door reads nothing of a door while it idles', neverWindow !== undefined && doorsOwnReads(neverWindow).length === 0, neverWindow === undefined ? 'no idle window was read' : JSON.stringify(doorsOwnReads(neverWindow)))
  const unattendedWindow = await idleWindow(census, unattended.pid, unattendedIdleFrom)
  const attendedWindow = await idleWindow(census, attended.pid, attendedIdleFrom)
  const restedSession = restedChat === undefined ? undefined : chatNameOf(restedChat)?.session
  const looksAt = (file: string): number => (attendedWindow?.top ?? []).filter(([op]) => op.startsWith('statSync ') && op.endsWith(file)).reduce((sum, [, count]) => sum + count, 0)
  const looks = { tail: looksAt(`/session-tail/${restedSession}.json`), transcript: looksAt(`/${restedSession}.jsonl`) }
  check(
    'a door with one phone watching a chat at rest looks at that chat’s tail and at its transcript no more than once in two seconds',
    rested.ok === true && atRest !== undefined && attendedWindow !== undefined && looks.tail >= 1 && looks.tail <= 6 && looks.transcript >= 1 && looks.transcript <= 6,
    JSON.stringify({ rested: rested.ok, atRest: atRest !== undefined, looks, top: attendedWindow === undefined ? 'no idle window was read' : attendedWindow.top.filter(([op]) => op.includes(restedSession ?? 'no session')) }),
  )
  check('a daemon whose door is open with two chats listed and no phone connected reads neither the door’s record nor the chats’ files while it idles', lone.ok === true && aside.ok === true && unattendedDoor.door?.state === 'open' && unattendedWindow !== undefined && doorsOwnReads(unattendedWindow).length === 0, unattendedWindow === undefined ? JSON.stringify({ lone, aside, unattendedDoor }) : JSON.stringify(doorsOwnReads(unattendedWindow)))
  const quietLogins = quietListed?.directory.profiles[0]?.logins ?? []
  check(
    'a door asks no provider for anything: a daemon holding four keys whose lists of models were never read, its only way off this computer a listener of this proof, has asked that listener for no host when a phone has connected and been sent the directory, and each login in it offers the models Mercury knows of, a family with no list to read among them',
    quietDoor.door?.state === 'open' && ['deepseek', 'xai', 'zai', 'bedrock'].every(family => quietLogins.some(login => login.id === family && login.by === 'api_key' && login.models.length > 0)) && askedAtFirst.length === 0,
    JSON.stringify({ asked: askedAtFirst, logins: quietLogins.map(login => ({ id: login.id, by: login.by, models: login.models.map(model => model.id) })) }),
  )
  const readAgain = (frame: MachineFrame): boolean => frame !== quietListed && modelsOf(frame, 'deepseek').join() === kept && modelsOf(frame, 'xai').length === 0
  await untilAsync(() => quietPhone.frames.some(readAgain), LOGINS_ARE_READ_AGAIN_WITHIN_MS, 250)
  const secondRead = quietPhone.frames.find(readAgain)
  check(
    'nor when the logins are read again: the home’s roster cut to one model after that first directory, the same socket is sent a directory whose logins offer that model alone, and the listener has still been asked for no host',
    kept !== '' && modelsOf(quietListed, 'deepseek').length > 1 && secondRead !== undefined && quietOut.asked.length === 0,
    JSON.stringify({ kept, first: modelsOf(quietListed, 'deepseek'), secondRead: secondRead === undefined ? null : { deepseek: modelsOf(secondRead, 'deepseek'), xai: modelsOf(secondRead, 'xai'), zai: modelsOf(secondRead, 'zai') }, asked: quietOut.asked }),
  )
  check('and no other daemon of this proof, nor a session of one, asked for a host beyond this computer', out.asked.length === 0, JSON.stringify(out.asked))

  console.log('§14 what the phone starts, the phone holds: a session with no window and no client attached')
  const code = new URLSearchParams(new URL((await askThere({ op: 'phone-door', do: 'open', agreed: true })).door?.setUp ?? there).hash.slice(1)).get('pair')
  const pairedThere = await fetch(there + PAIRING_PATH, { method: 'POST', headers: { Origin: there, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'hold-phone', code }) })
  const holdCookie = (pairedThere.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const holder = phone(there, there, holdCookie)
  holder.say(hello('life-hold', 'hold-phone'))
  const heldHere = recordIn(unattended.home, rec => rec.workspaceId.endsWith('work'))
  const asideHere = (): SessionRecord | undefined => recordIn(unattended.home, rec => rec.workspaceId.endsWith('aside'))
  const heldSession = heldHere?.sessionId ?? ''
  const heldNow = (): SessionRecord | undefined => recordIn(unattended.home, rec => rec.sessionId === heldSession)
  const heldChat = chatsOf((await holder.heard('directory'))?.directory).find(chat => chatNameOf(chat.id)?.session === heldSession)
  if (heldChat === undefined) {
    check('the phone is paired with that daemon and sees its chat', false, JSON.stringify({ status: pairedThere.status, heldHere, frames: holder.frames.map(frame => frame.kind) }))
  } else {
    const told = (words: string): Promise<unknown> => holder.heard('entry', frame => JSON.stringify(frame).includes(words))
    holder.say({ kind: 'watch', chat: heldChat.id, after: 0 })
    await holder.heard('watching')
    const typed = await askThere({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: unattended.cwd, prompt: 'ASK-WITH-NOBODY-THERE', by: 'operator', targetSessionId: heldSession })
    const denied = (await told(NO_CLIENT)) !== undefined && (await told('DENIED-AND-WENT-ON')) !== undefined
    check('a line that was not the phone’s, in a session nobody is attached to, has its ask refused for want of anyone attached, as before the door', typed.ok === true && denied && !existsSync(join(unattendedWork, 'asked-with-nobody-there.txt')) && heldNow()?.phoneHold === undefined, JSON.stringify({ typed, denied, record: heldNow() }))

    const refusedAsk = holder.frames.flatMap(frame => (frame.kind === 'entry' && frame.entry.is === 'ask' && JSON.stringify(frame.entry.request).includes('asked-with-nobody-there') ? [frame.entry.id] : []))
    const refusedLeft = holder.frames.flatMap(frame => (frame.kind === 'entry' && frame.entry.is === 'settled' && frame.entry.ask === refusedAsk[0] ? [`${frame.entry.by.kind} ${frame.entry.answer.outcome}`] : []))
    check('that refused ask is in the phone’s log as the session wrote it, asked and left at once, refused', refusedAsk.length === 1 && JSON.stringify(refusedLeft) === JSON.stringify(['turn_end deny']), JSON.stringify({ refusedAsk, refusedLeft }))

    holder.say(saying('say-1', heldChat.id, 'ASK-FROM-THE-PHONE'))
    const taken = await holder.heard('receipt', frame => frame.op === 'say-1')
    const asked = await holder.heard('entry', frame => frame.entry.is === 'ask' && JSON.stringify(frame.entry.request).includes('asked-from-the-phone'))
    check('a line said from the phone makes its session the phone’s: the record says which daemon holds it, and its ask stands and reaches the phone with no client attached', JSON.stringify(taken).includes('"accepted":true') && heldNow()?.phoneHold?.pid === unattended.pid && asked !== undefined && asksIn(unattended.home, heldSession).length === 1, JSON.stringify({ taken, record: heldNow(), asks: asksIn(unattended.home, heldSession).length }))

    const turnedOver = await untilAsync(() => asideHere()?.lastTurnSettledAt !== undefined, WAIT_MS, 50)
    const left = await askThere({ op: 'sessionControl', action: 'window-leaves', sessionId: 'all', by: `operator:${process.pid}` })
    const swept = turnedOver && (await untilAsync(() => asideHere()?.parkedAt !== undefined, WAIT_MS, 50))
    check('a window that leaves parks the session no window holds and passes the phone’s by: it is neither parked nor asked to park, and its ask still stands', left.ok === true && swept && heldNow()?.parkedAt === undefined && heldNow()?.parkRequestedAt === undefined && heldNow()?.phoneHold !== undefined && asksIn(unattended.home, heldSession).length === 1, JSON.stringify({ left, swept, record: heldNow(), aside: asideHere() }))

    const atOnce = Array.from({ length: 200 }, (_, n) => ({ op: `at-once-${n + 1}`, id: randomUUID(), words: `SAID-AT-ONCE-${n + 1}` }))
    const receiptsOf = (ops: readonly string[]): string[] => holder.frames.flatMap(frame => (frame.kind === 'receipt' && ops.includes(frame.op) ? [JSON.stringify(frame.receipt)] : []))
    for (const line of atOnce) holder.say({ kind: 'say', op: line.op, chat: heldChat.id, prompt: { type: 'prompt', id: line.id, content: line.words, sent_at: new Date().toISOString() } } as PhoneFrame)
    const allSaid = await untilAsync(() => receiptsOf(atOnce.map(line => line.op)).length === atOnce.length && JSON.stringify(waitingIn(unattended.home, heldSession)) === JSON.stringify(atOnce.map(line => line.words)), WAIT_MS, 100)
    const saidReceipts = receiptsOf(atOnce.map(line => line.op))
    check(
      '200 lines said into one chat at once, while its turn waits on an ask, are each answered with a receipt, and the session’s own queue holds each once in the order said',
      allSaid && saidReceipts.every(receipt => receipt.includes('"accepted":true')),
      JSON.stringify({ receipts: saidReceipts.length, taken: saidReceipts.filter(receipt => receipt.includes('"accepted":true')).length, waiting: waitingIn(unattended.home, heldSession).length, firstWaiting: waitingIn(unattended.home, heldSession).slice(0, 6) }),
    )
    for (const line of atOnce) holder.say({ kind: 'withdraw', op: `back-${line.op}`, chat: heldChat.id, id: line.id } as PhoneFrame)
    const allBack = await untilAsync(() => receiptsOf(atOnce.map(line => `back-${line.op}`)).length === atOnce.length && waitingIn(unattended.home, heldSession).length === 0, WAIT_MS, 100)
    const backReceipts = receiptsOf(atOnce.map(line => `back-${line.op}`))
    check(
      'and 200 take-backs at once are each answered as taken back, the queue empty after them and the ask still standing',
      allBack && backReceipts.every(receipt => receipt.includes('"withdrawn":true')) && asksIn(unattended.home, heldSession).length === 1,
      JSON.stringify({ receipts: backReceipts.length, takenBack: backReceipts.filter(receipt => receipt.includes('"withdrawn":true')).length, waiting: waitingIn(unattended.home, heldSession).length, asks: asksIn(unattended.home, heldSession).length }),
    )

    if (asked !== undefined && asked.entry.is === 'ask') holder.say({ kind: 'answer', op: 'answer-1', chat: heldChat.id, ask: asked.entry.id, answer: { outcome: 'allow' } } as PhoneFrame)
    const answered = await holder.heard('receipt', frame => frame.op === 'answer-1')
    const written = (await told('WRITTEN-FOR-THE-PHONE')) !== undefined && existsSync(join(unattendedWork, 'asked-from-the-phone.txt'))
    check('the phone answers the ask and the work it allowed is done', answered !== undefined && written, JSON.stringify({ answered, written }))

    const saidAt = Date.now()
    holder.say(saying('say-2', heldChat.id, 'START-AND-LEAVE'))
    const started = (await told('STARTED-IN-THE-BACKGROUND')) !== undefined
    const turnOver = await untilAsync(() => (heldNow()?.lastTurnSettledAt ?? 0) >= saidAt, WAIT_MS, 50)
    await new Promise<void>(wake => setTimeout(wake, 4500))
    check('the turn of that line settled and a command of it still running, the phone still holds it four seconds later', started && turnOver && running(LONG_SLEEP) && heldNow()?.phoneHold?.pid === unattended.pid && heldNow()?.parkedAt === undefined, JSON.stringify({ started, running: running(LONG_SLEEP), record: heldNow() }))
    const tookNotice = (await told('TOOK-THE-NOTICE')) !== undefined
    const letGo = await untilAsync(() => heldNow()?.phoneHold === undefined && heldNow()?.parkedAt !== undefined, WAIT_MS, 100)
    check(
      'the command ended, its notice taken and nothing more due, the phone lets go: the session is parked as one no window holds, with no reason and nothing in its transcript that speaks of a cut, and the door still answers',
      tookNotice && letGo && !running(LONG_SLEEP) && heldNow()?.parkReason === undefined && !transcriptIn(unattended.home, heldSession).includes('[Request cut off') && (await askThere({ op: 'phone-door', do: 'state' })).door?.state === 'open' && alive(unattended.pid),
      JSON.stringify({ tookNotice, letGo, commandStillRuns: running(LONG_SLEEP), daemonLives: alive(unattended.pid), record: heldNow() }),
    )
  }
  holder.hangUp()
  const afterHoldFrom = Date.now() + 1000
  const afterHold = await idleWindow(census, unattended.pid, afterHoldFrom)
  const stillRead = (afterHold?.top ?? []).filter(([op]) => op.includes(`/session-facts/${heldSession}`) || op.includes(`/session-asks/${heldSession}`))
  check('after the hold has ended the daemon reads nothing of that session over ten idle seconds', heldSession !== '' && afterHold !== undefined && stillRead.length === 0, afterHold === undefined ? 'no idle window was read' : JSON.stringify(stillRead))

  console.log('§15 what the phone lets go of says why: the door closed on a running command, on a command that outlasted its turn, the last phone unpaired on a standing ask')
  const heldAgain = async (life: string): Promise<{ glass: Phone; chat: Chat | undefined }> => {
    const glass = phone(there, there, holdCookie)
    glass.say(hello(life, 'hold-phone'))
    return { glass, chat: chatsOf((await glass.heard('directory'))?.directory).find(chat => chatNameOf(chat.id)?.session === heldSession) }
  }
  const readsOfIt = (words: string): Promise<boolean> => untilAsync(() => transcriptIn(unattended.home, heldSession).includes(words), 5000, 100)
  const phoneAgain = await heldAgain('life-hold-2')
  if (phoneAgain.chat !== undefined) phoneAgain.glass.say(saying('say-3', phoneAgain.chat.id, 'WORK-UNTIL-THE-DOOR-CLOSES'))
  const working = (await untilAsync(() => running(CUT_SLEEP) && heldNow()?.phoneHold?.pid === unattended.pid, WAIT_MS, 50)) && heldNow()?.parkedAt === undefined
  const releasesThere = (): number => (JSON.parse(readFileSync(join(unattended.home, 'phone-door', 'door.json'), 'utf8')) as { releases?: number }).releases ?? 0
  const releasedBefore = releasesThere()
  unattended.tailscale.become('stopped')
  const refreshSaid = typed('on', unattended.at)
  const refreshed = {
    state: (await askThere({ op: 'phone-door', do: 'state' })).door?.state,
    listens: await listens(Number(new URL(there).port)),
    working: running(CUT_SLEEP) && heldNow()?.phoneHold?.pid === unattended.pid && heldNow()?.parkedAt === undefined,
    letGo: releasesThere() - releasedBefore,
  }
  unattended.tailscale.become('running')
  check(
    '/phone on typed again while a chat the phone holds is at work and Tailscale is stopped: the door stays on, the chat goes on working and nothing is let go, the app is taken anew, and it says the phone cannot reach it right now, why, and what to do',
    working &&
      refreshSaid.startsWith('The phone’s door is on, but your phone cannot reach it right now.\nTailscale, the free app that links your phone and this computer privately, is not running on this computer. Open it and connect, then type /phone on again.\nIt serves the phone app as it was at ') &&
      JSON.stringify(refreshed) === JSON.stringify({ state: 'open', listens: true, working: true, letGo: 0 }),
    JSON.stringify({ refreshSaid, refreshed }),
  )
  const offOnACommand = await askThere({ op: 'phone-door', do: 'close' })
  const stoppedByTheDoor = await untilAsync(() => heldNow()?.parkedAt !== undefined && !running(CUT_SLEEP), WAIT_MS, 50)
  check(
    '/phone off while a command runs in a session the phone holds and no window is on its project: the command is stopped, the answer names that chat as the one it stopped, the session’s record reads that the phone’s door closed, and so will the model, of the command and of the turn; nothing says a window closed',
    working && offOnACommand.door?.state === 'closed' && JSON.stringify(offOnACommand.door.stopped) === JSON.stringify([phoneAgain.chat?.title]) && stoppedByTheDoor && heldNow()?.parkReason === STOPPED_BY_THE_DOOR && heldNow()?.phoneHold === undefined && (await readsOfIt(DOOR_CUT_RESULT)) && (await readsOfIt(DOOR_CUT_LINE)) && !transcriptIn(unattended.home, heldSession).includes('the window closed'),
    JSON.stringify({ working, offOnACommand, stoppedByTheDoor, record: heldNow(), title: phoneAgain.chat?.title }),
  )

  const reopenedOnce = await askThere({ op: 'phone-door', do: 'open', agreed: true })
  const phoneThird = await heldAgain('life-hold-3')
  const stayingSaidAt = Date.now()
  if (phoneThird.chat !== undefined) phoneThird.glass.say(saying('say-4', phoneThird.chat.id, 'START-AND-STAY'))
  const turnOverCommandRunning = (await untilAsync(() => running(STAYING_SLEEP) && (heldNow()?.lastTurnSettledAt ?? 0) >= stayingSaidAt, WAIT_MS, 50)) && heldNow()?.phoneHold?.pid === unattended.pid && heldNow()?.parkedAt === undefined
  const offOverACommand = await askThere({ op: 'phone-door', do: 'close' })
  const commandGone = await untilAsync(() => heldNow()?.parkedAt !== undefined && !running(STAYING_SLEEP), WAIT_MS, 50)
  check(
    '/phone off after the turn has settled, while a command it started still runs: that is work stopped and not rest, so the answer names the chat, its record reads that the phone’s door closed, and the command is gone',
    reopenedOnce.door?.state === 'open' && turnOverCommandRunning && offOverACommand.door?.state === 'closed' && JSON.stringify(offOverACommand.door.stopped) === JSON.stringify([phoneThird.chat?.title]) && commandGone && heldNow()?.parkReason === STOPPED_BY_THE_DOOR && heldNow()?.phoneHold === undefined,
    JSON.stringify({ reopenedOnce: reopenedOnce.door?.state, turnOverCommandRunning, offOverACommand, commandGone, running: running(STAYING_SLEEP), record: heldNow() }),
  )

  const reopenedTwice = await askThere({ op: 'phone-door', do: 'open', agreed: true })
  const phoneFourth = await heldAgain('life-hold-4')
  if (phoneFourth.chat !== undefined) phoneFourth.glass.say(saying('say-5', phoneFourth.chat.id, 'ASK-THEN-UNPAIR'))
  const askStands = (await untilAsync(() => asksIn(unattended.home, heldSession).length === 1, WAIT_MS, 50)) && heldNow()?.phoneHold?.pid === unattended.pid && heldNow()?.parkedAt === undefined
  const unpairedThere = (await askThere({ op: 'phone-door', do: 'act', name: 'unpair', params: { device: 'hold-phone' } })).result as { removed?: boolean } | undefined
  const stoppedByTheUnpairing = await untilAsync(() => heldNow()?.parkedAt !== undefined, WAIT_MS, 50)
  check(
    'the last phone unpaired while an ask stands in a session it holds: the ask is withdrawn and what it asked for never runs, the session’s record reads that the phone was unpaired, and the model will read that the phone was unpaired before the ask was answered',
    reopenedTwice.door?.state === 'open' && askStands && unpairedThere?.removed === true && stoppedByTheUnpairing && heldNow()?.parkReason === STOPPED_BY_THE_UNPAIRING && heldNow()?.phoneHold === undefined && asksIn(unattended.home, heldSession).length === 0 && !existsSync(join(unattendedWork, 'asked-then-unpaired.txt')) && (await readsOfIt(UNPAIRED_NOT_ANSWERED)),
    JSON.stringify({ reopenedTwice: reopenedTwice.door?.state, askStands, unpairedThere, stoppedByTheUnpairing, record: heldNow(), asks: asksIn(unattended.home, heldSession).length }),
  )

  console.log('§16 an ask raised before the daemon knows whether anyone is attached')
  const youngSession = youngChat === undefined ? '' : (chatNameOf(youngChat.id)?.session ?? '')
  const sentTheOnlooker = (holds: (frame: Extract<MachineFrame, { kind: 'entry' }>) => boolean): Extract<MachineFrame, { kind: 'entry' }> | undefined => onlooker.frames.find((frame): frame is Extract<MachineFrame, { kind: 'entry' }> => frame.kind === 'entry' && holds(frame))
  const leftAndWentOn = (): Array<Extract<MachineFrame, { kind: 'entry' }> | undefined> => [sentTheOnlooker(frame => frame.entry.is === 'settled'), sentTheOnlooker(frame => JSON.stringify(frame).includes(NO_CLIENT)), sentTheOnlooker(frame => JSON.stringify(frame).includes('REFUSED-AND-WENT-ON'))]
  await untilAsync(() => leftAndWentOn().every(sent => sent !== undefined), WAIT_MS, 50)
  const stood = sentTheOnlooker(frame => frame.entry.is === 'ask')
  const [itLeft, refusal, wentOn] = leftAndWentOn()
  check(
    'an ask raised in a daemon’s first seconds, before it knows whether anyone is attached, stands, and a phone that only watches is sent it; when the daemon knows nobody is attached it refuses the ask in the words of an ask refused at once, the phone is told the ask left by no one’s answer, the turn goes on, and the session was never the phone’s',
    tooEarly.ok === true &&
      stood?.entry.is === 'ask' &&
      itLeft?.entry.is === 'settled' &&
      itLeft.entry.ask === stood.entry.id &&
      itLeft.entry.by.kind === 'turn_end' &&
      itLeft.entry.answer.outcome === 'deny' &&
      stood.n < itLeft.n &&
      refusal !== undefined &&
      wentOn !== undefined &&
      stood.n < wentOn.n &&
      !existsSync(join(youngWork, 'asked-too-early.txt')) &&
      asksIn(young.home, youngSession).length === 0 &&
      recordIn(young.home, rec => rec.sessionId === youngSession)?.phoneHold === undefined,
    JSON.stringify({ tooEarly, stood, itLeft, refused: refusal !== undefined, wentOn: wentOn?.n, asks: asksIn(young.home, youngSession), record: recordIn(young.home, rec => rec.sessionId === youngSession) }),
  )
  const sawIdle = await firstIdleLook
  const idleCalls = quiet.tailscale.asked().slice(quietStarted)
  check('without a window the door looks once a minute and an off door starts nothing', sawIdle && idleCalls.length <= 2 * Math.floor((Date.now() - quietOpened) / 60_000) && idleCalls.every((call, i) => call === (i % 2 ? 'serve status --json' : 'status --json')) && never.tailscale.calls() === 0, JSON.stringify(idleCalls))
  await fixture.close()
} finally {
  for (const made of phones) made.hangUp()
  if (daemon !== undefined) {
    const sock = existsSync(join(home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : daemon.sock
    if (earlier !== undefined) await ask(predecessorSockPath(earlier, sock), { op: 'shutdown', proto: PROTO, auth: daemon.key })
    await stopGateDaemon({ ...daemon, sock })
  }
  for (const idle of idlers) await stopGateDaemon(idle)
  for (const left of [CUT_SLEEP, STAYING_SLEEP]) spawnSync('pkill', ['-f', left])
  removeScratch(scratch)
}

console.log(`\nprove-slow-phone-door: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
