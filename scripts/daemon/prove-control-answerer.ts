#!/usr/bin/env bun
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { NATIVE_EXPORTS } from '../../src/platform/native/exports.ts'
import { nativePlatform, readNativeManifest } from '../../src/platform/native/pack.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { builtNativePackDir, NATIVE_PACK_DIR_FLAG, nativeStandInPack, writeNativeManifest } from '../lib/nativePackFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import type { ControlAsk } from './controlAsker.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const NODE = nodeBinPath()
const WINDOWS = process.platform === 'win32'
const PATIENCE_MS = 10_000
const START_SLACK_MS = 2000
const HINT = 'the knock is peerKnock in src/platform/processes/peerDoor.ts, the verdict is rpcOnce in src/daemon/control/controlSocket.ts, the kernel reads are peer_process in native/crates/napi/src/peer.rs and pipe_connect in native/crates/napi/src/pipe.rs; after a native change rebuild the pack with bun run scripts/vendor/build-native.ts'

type Named = { pid: number; startedAtMs: number }
type Reply = { ok?: boolean; code?: string; error?: string; heard?: number; frameWritten?: boolean; answeredBy?: Named }
type Asker = { ask: (ask: ControlAsk) => Promise<Reply>; ends: Duplex[]; close: () => Promise<void> }
type Answer = { peer?: { fd?: number; pid?: number; createdMs?: number; reason?: string }; afterMs?: number; unopened?: string }
type DaemonEnd = { heard: string[]; ended: Promise<void> }

const SERVER = `
const net = require('node:net')
let heard = 0
net.createServer(conn => {
  let text = ''
  conn.setEncoding('utf8').on('data', chunk => {
    text += chunk
    if (!text.includes('\\n')) return
    heard += 1
    conn.end(JSON.stringify({ ok: true, op: 'ping', version: 'proof', proto: Number(process.argv[2]), heard }) + '\\n')
  }).on('error', () => conn.destroy())
}).listen(process.argv[1], () => process.stdout.write('ready'))
`
const STAND_IN = `
const { appendFileSync, readFileSync } = require('node:fs')
for (const name of ${JSON.stringify(NATIVE_EXPORTS.win32.tty)}) exports[name] = () => { throw new Error('the stand-in native pack has no ' + name) }
exports.pipeConnect = (name, waitMs, onPeer) => {
  appendFileSync(process.env.STAND_IN_ASKED, JSON.stringify({ name, waitMs }) + '\\n')
  const next = JSON.parse(readFileSync(process.env.STAND_IN_NEXT, 'utf8'))
  if (next.unopened !== undefined) return next.unopened
  setTimeout(() => onPeer(next.peer), next.afterMs ?? 0)
  return null
}
`

let failures = 0
const check = (label: string, ok: boolean, detail: unknown = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1500)} — ${HINT}`}`)
}

const within = (wanted: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise(done => {
    const wall = setTimeout(() => done(false), ms)
    void wanted.then(() => {
      clearTimeout(wall)
      done(true)
    })
  })

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'answerer-')))
mkdirSync(join(ROOT, 'node_modules', '.cache'), { recursive: true })
const bundle = mkdtempSync(join(ROOT, 'node_modules', '.cache', 'control-asker-'))
const home = join(scratch, 'home')
mkdirSync(join(home, 'daemon'), { recursive: true })
const askers: Asker[] = []
const daemons: ChildProcess[] = []

function startAsker(words: string[], env: Record<string, string>, ends = 0): Asker {
  const child = spawn(NODE, [join(bundle, 'controlAsker.mjs'), ...words], {
    cwd: scratch,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, HOME: scratch, USERPROFILE: scratch, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', ...env },
    stdio: ['pipe', 'pipe', 'inherit', ...Array.from({ length: ends }, () => 'pipe' as const)],
  })
  const lines: string[] = []
  const waiting: Array<(line: string) => void> = []
  let text = ''
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    text += chunk
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      const line = text.slice(0, end)
      text = text.slice(end + 1)
      const next = waiting.shift()
      if (next === undefined) lines.push(line)
      else next(line)
    }
  })
  const closed = once(child, 'close')
  const asker: Asker = {
    ends: Array.from({ length: ends }, (_, at) => child.stdio[3 + at] as Duplex),
    ask: async ask => {
      child.stdin!.write(`${JSON.stringify(ask)}\n`)
      const said = lines.shift() ?? (await Promise.race([new Promise<string>(next => waiting.push(next)), closed.then(() => '{"ok":false,"code":"EASKER","error":"the asker ended before it answered"}')]))
      return JSON.parse(said) as Reply
    },
    close: async () => {
      child.stdin!.end()
      await closed
    },
  }
  askers.push(asker)
  return asker
}

async function serve(door: string): Promise<ChildProcess> {
  const child = spawn(NODE, ['-e', SERVER, door, String(MERCURY_DAEMON_PROTO)], { stdio: ['ignore', 'pipe', 'inherit'] })
  daemons.push(child)
  const ready = await Promise.race([once(child.stdout!, 'data').then(() => true), once(child, 'close').then(() => false)])
  if (!ready) throw new Error(`the stand-in daemon at ${door} did not start`)
  return child
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, 'close')
  child.kill()
  await closed
}

function daemonEnd(stream: Duplex): DaemonEnd {
  const heard: string[] = []
  let text = ''
  stream.setEncoding('utf8').on('data', (chunk: string) => {
    text += chunk
    if (heard.length > 0 || !text.includes('\n')) return
    heard.push(text.slice(0, text.indexOf('\n')))
    stream.write(`${JSON.stringify({ ok: true, op: 'ping', version: 'proof', proto: MERCURY_DAEMON_PROTO })}\n`)
  })
  return { heard, ended: new Promise(done => stream.once('end', () => done())) }
}

try {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'controlAsker.ts')], target: 'node', format: 'esm', packages: 'external', outdir: bundle, naming: 'controlAsker.mjs' })
  if (!built.success) throw new Error(`the asker did not build: ${built.logs.map(log => log.message).join('; ')}`)

  const door = WINDOWS ? `\\\\.\\pipe\\mercury-proof-answerer-${process.pid}-${Date.now().toString(36)}` : join(scratch, 'door.sock')
  const reader = startAsker([], { [NATIVE_PACK_DIR_FLAG]: builtNativePackDir() })
  const reading: ControlAsk = { path: door, timeoutMs: PATIENCE_MS, knowHost: true }
  const born = Date.now()
  let daemon = await serve(door)

  const first = await reader.ask(reading)
  const told = first.answeredBy
  check(
    'the daemon that answers is named by the system on the asker’s own connection: its process number, and a start time inside the moments it was started in',
    first.ok === true && first.heard === 1 && told !== undefined && told.pid === daemon.pid && told.startedAtMs >= born - START_SLACK_MS && told.startedAtMs <= Date.now() + START_SLACK_MS,
    { first, daemon: daemon.pid, born },
  )
  const pinned: Named = told ?? { pid: daemon.pid!, startedAtMs: born }

  const again = await reader.ask({ path: door, timeoutMs: PATIENCE_MS, host: pinned })
  check('asked as the pinned daemon, the same daemon is believed and answers', again.ok === true && again.heard === 2 && again.answeredBy?.pid === pinned.pid, again)

  const stale = await reader.ask({ path: door, timeoutMs: PATIENCE_MS, host: { pid: pinned.pid, startedAtMs: pinned.startedAtMs - 60_000 } })
  const afterStale = await reader.ask(reading)
  check('a pin whose process number is right and whose start time is another process’s is refused, and not a word reaches the daemon', stale.ok === false && stale.code === 'EHOST' && afterStale.heard === 3, { stale, afterStale })

  const repeated: Reply[] = []
  for (let i = 0; i < 12; i++) repeated.push(await reader.ask(reading))
  check(
    'twelve fresh connections to one process give exactly one start time, so an idle peer keeps its identity',
    repeated.every((reply, i) => reply.ok === true && reply.heard === i + 4 && reply.answeredBy?.pid === pinned.pid && reply.answeredBy.startedAtMs === pinned.startedAtMs),
    { pinned, repeated },
  )
  await end(daemon)
  if (!WINDOWS) rmSync(door, { force: true })
  const gone = await reader.ask({ path: door, timeoutMs: PATIENCE_MS, host: pinned })
  const nobody = await reader.ask(reading)
  check('with the daemon ended and nothing at its door, a pinned ask and a reading both say the daemon cannot be reached, and nothing was sent', gone.ok === false && gone.code === 'ENOCONN' && gone.frameWritten === false && nobody.ok === false && nobody.code === 'ENOCONN' && nobody.answeredBy === undefined, { gone, nobody })

  daemon = await serve(door)
  const replaced = await reader.ask({ path: door, timeoutMs: PATIENCE_MS, host: pinned })
  const fresh = await reader.ask(reading)
  check(
    'a daemon started again at the same door is not the pinned one: the pinned ask is refused before a word is sent, and a new reading names the new process',
    replaced.ok === false && replaced.code === 'EHOST' && fresh.ok === true && fresh.heard === 1 && fresh.answeredBy !== undefined && fresh.answeredBy.pid === daemon.pid && fresh.answeredBy.pid !== pinned.pid,
    { replaced, fresh, daemon: daemon.pid, pinned },
  )
  const current: Named = fresh.answeredBy ?? { pid: daemon.pid!, startedAtMs: Date.now() }

  const blind = startAsker([], { [NATIVE_PACK_DIR_FLAG]: join(scratch, 'no-pack') })
  const unnamed = await blind.ask(reading)
  const unpinned = await blind.ask({ path: door, timeoutMs: PATIENCE_MS, host: current })
  const afterBlind = await reader.ask(reading)
  check(
    'an asker whose native pack cannot be loaded still reaches the daemon and is told no process: its reading names nobody, and its pinned ask is refused before a word is sent',
    unnamed.ok === true && unnamed.heard === 2 && unnamed.answeredBy === undefined && unpinned.ok === false && unpinned.code === 'EHOST' && afterBlind.heard === 3,
    { unnamed, unpinned, afterBlind },
  )

  if (WINDOWS) {
    noteProofSkip('control-answerer', 'the Windows road with a stand-in for the native pack, eight checks: on Windows the checks above already ran that road with the native pack itself, against a pipe a child process serves')
  } else {
    const standIn = nativeStandInPack({ tty: STAND_IN }, join(scratch, 'stand-in'))
    writeNativeManifest(standIn, { ...readNativeManifest(standIn)!, platform: nativePlatform('win32') })
    const next = join(scratch, 'next.json')
    const askedLog = join(scratch, 'asked.jsonl')
    writeFileSync(askedLog, '')
    const ENDS = 8
    const window = startAsker(['as-windows'], { [NATIVE_PACK_DIR_FLAG]: standIn, STAND_IN_NEXT: next, STAND_IN_ASKED: askedLog }, ENDS)
    const ends = window.ends.map(daemonEnd)
    const asked = (): Array<{ name: string; waitMs: number }> => readFileSync(askedLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { name: string; waitMs: number })
    const knock = async (answer: Answer, ask: ControlAsk): Promise<Reply> => {
      writeFileSync(next, JSON.stringify(answer))
      return window.ask(ask)
    }
    const pipe = '\\\\.\\pipe\\hermes-daemon-proof'
    const pin: Named = { pid: 4242, startedAtMs: 1_700_000_000_000 }
    const sameProcess = { pid: pin.pid, createdMs: pin.startedAtMs }

    const read = await knock({ peer: { fd: 3, ...sameProcess } }, { path: pipe, timeoutMs: PATIENCE_MS, knowHost: true })
    check(
      'on the Windows road the asker opens the pipe through the native pack, waits there no longer than the ask’s own patience, and is told the process that serves the pipe',
      read.ok === true && read.answeredBy !== undefined && read.answeredBy.pid === pin.pid && read.answeredBy.startedAtMs === pin.startedAtMs && ends[0]!.heard.length === 1 && JSON.stringify(asked()) === JSON.stringify([{ name: pipe, waitMs: PATIENCE_MS }]),
      { read, heard: ends[0]!.heard, asked: asked() },
    )

    const kept = await knock({ peer: { fd: 4, ...sameProcess } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    check('there, a pinned ask the same process serves is sent and answered', kept.ok === true && ends[1]!.heard.length === 1, { kept, heard: ends[1]!.heard })

    const restarted = await knock({ peer: { fd: 5, pid: 5353, createdMs: pin.startedAtMs + 60_000 } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    const reused = await knock({ peer: { fd: 6, pid: pin.pid, createdMs: pin.startedAtMs + 60_000 } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    const bothClosed = (await within(ends[2]!.ended, PATIENCE_MS)) && (await within(ends[3]!.ended, PATIENCE_MS))
    check(
      'there, a pipe another process serves, or one of the same number begun at another time, is refused: the connection is closed and not a word was sent on it',
      restarted.ok === false && restarted.code === 'EHOST' && reused.ok === false && reused.code === 'EHOST' && bothClosed && ends[2]!.heard.length === 0 && ends[3]!.heard.length === 0,
      { restarted, reused, bothClosed, heard: [ends[2]!.heard, ends[3]!.heard] },
    )

    const otherUser = { fd: 7, pid: pin.pid, reason: `process ${pin.pid} runs as another user` }
    const unreadReading = await knock({ peer: otherUser }, { path: pipe, timeoutMs: PATIENCE_MS, knowHost: true })
    const unreadPinned = await knock({ peer: { ...otherUser, fd: 8 } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    const unreadClosed = await within(ends[5]!.ended, PATIENCE_MS)
    check(
      'there, a server the system could not name as this user’s living process is no named daemon: a reading is answered and names nobody, and a pinned ask is refused before a word is sent',
      unreadReading.ok === true && unreadReading.answeredBy === undefined && ends[4]!.heard.length === 1 && unreadPinned.ok === false && unreadPinned.code === 'EHOST' && unreadClosed && ends[5]!.heard.length === 0,
      { unreadReading, unreadPinned, unreadClosed, heard: [ends[4]!.heard, ends[5]!.heard] },
    )

    const absent = await knock({ peer: { reason: 'CreateFileW failed: The system cannot find the file specified. (os error 2)' } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    const unhanded = await knock({ peer: { fd: 987, ...sameProcess } }, { path: pipe, timeoutMs: PATIENCE_MS, host: pin })
    check(
      'there, a pipe that could not be opened, or a connection that could not be handed to Node, is a daemon that cannot be reached, and nothing was sent',
      absent.ok === false && absent.code === 'ENOCONN' && absent.frameWritten === false && unhanded.ok === false && unhanded.code === 'ENOCONN' && unhanded.frameWritten === false,
      { absent, unhanded },
    )

    const late = await knock({ peer: { fd: 9, ...sameProcess }, afterMs: 600 }, { path: pipe, timeoutMs: 150, knowHost: true })
    const lateClosed = await within(ends[6]!.ended, PATIENCE_MS)
    check('there, a pipe opened only after the ask ran out of patience is closed unused: the ask timed out, and the late connection carried no word', late.ok === false && late.code === 'ETIMEOUT' && late.frameWritten === false && lateClosed && ends[6]!.heard.length === 0, { late, lateClosed, heard: ends[6]!.heard })

    const fellBack = await knock({ unopened: 'unsupported' }, { path: door, timeoutMs: PATIENCE_MS, knowHost: true })
    const fellBackPinned = await knock({ unopened: 'unsupported' }, { path: door, timeoutMs: PATIENCE_MS, host: current })
    const afterFallBack = await reader.ask(reading)
    check(
      'there, a native pack that does not open the pipe leaves Node’s own connection, which names nobody: the daemon is reached, a reading names no process, and a pinned ask is refused before a word is sent',
      fellBack.ok === true && fellBack.heard === 4 && fellBack.answeredBy === undefined && fellBackPinned.ok === false && fellBackPinned.code === 'EHOST' && afterFallBack.heard === 5,
      { fellBack, fellBackPinned, afterFallBack },
    )

    writeFileSync(askedLog, '')
    const atItsDoor = await knock({ peer: { fd: 10, ...sameProcess } }, { timeoutMs: PATIENCE_MS, host: pin })
    check(
      'there, a pinned daemon is asked at the control door itself, which is the only door a daemon serves on Windows, and never at a door named by its process number',
      atItsDoor.ok === true && ends[7]!.heard.length === 1 && asked().length === 1 && /^\\\\\.\\pipe\\hermes-daemon-[0-9a-f]{12}$/.test(asked()[0]!.name),
      { atItsDoor, heard: ends[7]!.heard, asked: asked() },
    )
  }
} finally {
  for (const asker of askers) await asker.close()
  for (const daemon of daemons) await end(daemon)
  rmSync(bundle, { recursive: true, force: true })
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-control-answerer: ALL LAWS HOLD' : `\nprove-control-answerer: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
