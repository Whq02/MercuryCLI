#!/usr/bin/env bun
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort } from '../lib/doorPhone.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'the door names the process on the other end of a connection in src/daemon/phone-door/otherEnd.ts: macOS asks lsof, Linux reads /proc, Windows reads the system’s table of connections through tcpPeer and tcpListener of the native pack (native/crates/napi/src/tcp.rs); fence.ts judges what is named with controlGate.ts standingOfPeer'
const WAIT_MS = 15_000
const START_SLACK_MS = 2000
const CALLER = `const net = require('node:net')
const conn = net.connect(Number(process.argv[1]), '127.0.0.1', () => console.log(JSON.stringify({ port: conn.localPort, startedAtMs: Date.now() - process.uptime() * 1000 })))
conn.on('error', error => { console.log(JSON.stringify({ error: String(error) })); process.exit(1) })
conn.on('close', () => process.exit(0))
process.stdin.on('data', () => conn.destroy()).on('end', () => conn.destroy())
`

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-other-end-')))
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
delete process.env.MERCURY_HOME

const { fenceOf } = await import('../../src/daemon/phone-door/fence.ts')
const { holdersOfOtherEnd, listenerOf } = await import('../../src/daemon/phone-door/otherEnd.ts')

type Caller = { readonly child: ChildProcess; readonly pid: number; readonly port: number; readonly startedAtMs: number; hangUp(): Promise<void> }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const taken = new Set<net.Socket>()
const door = net.createServer(socket => {
  taken.add(socket)
  socket.on('error', () => undefined).once('close', () => taken.delete(socket))
})
const callers: Caller[] = []

async function caller(doorPort: number): Promise<Caller> {
  const child = spawn(nodeBinPath(), ['-e', CALLER, String(doorPort)], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  let said = ''
  child.stdout.setEncoding('utf8').on('data', text => (said += text))
  const told = await untilAsync(() => said.includes('\n'), WAIT_MS, 10)
  const read = told ? (JSON.parse(said.slice(0, said.indexOf('\n'))) as { port?: number; startedAtMs?: number; error?: string }) : {}
  if (child.pid === undefined || read.port === undefined || read.startedAtMs === undefined) throw new Error(`the caller did not connect: ${read.error ?? said}`)
  const port = read.port
  if (!(await untilAsync(() => [...taken].some(socket => socket.remotePort === port), WAIT_MS, 10))) throw new Error(`the door did not take the caller’s connection from port ${port}`)
  const ended = new Promise<void>(done => child.once('close', () => done()))
  const made: Caller = {
    child,
    pid: child.pid,
    port,
    startedAtMs: read.startedAtMs,
    hangUp: async () => {
      child.stdin.end('go\n')
      await ended
    },
  }
  callers.push(made)
  return made
}

try {
  await new Promise<void>(listening => door.listen(0, '127.0.0.1', () => listening()))
  const doorPort = (door.address() as net.AddressInfo).port
  const nobodyInside = fenceOf({ runnerOf: () => undefined, serviceOf: () => undefined })

  console.log('§1 a connection another process made is named as that process')
  const [one, other] = [await caller(doorPort), await caller(doorPort)]
  for (const [which, made] of [['the first', one], ['the second', other]] as const) {
    const named = await holdersOfOtherEnd(doorPort, made.port)
    const holders = 'holders' in named ? named.holders : []
    check(
      `${which} of two callers is named alone at its own port, by its process number and the time it began`,
      holders.length === 1 && holders[0]!.pid === made.pid && Math.abs(holders[0]!.startedAtMs - made.startedAtMs) < START_SLACK_MS,
      j({ named, caller: { pid: made.pid, port: made.port, startedAtMs: made.startedAtMs } }),
    )
  }

  console.log('§2 the fence takes what is named through the judgement the control door uses')
  const judged = await nobodyInside(doorPort, one.port)
  check(
    'a caller outside every Mercury session of this home is admitted with its process named, so the local road is open to it',
    judged.admit && judged.admitted.unnamed === null && judged.admitted.holders.length === 1 && judged.admitted.holders[0]!.pid === one.pid,
    j(judged),
  )
  const asRunner = await fenceOf({ runnerOf: pid => (pid === one.pid ? { short: 'r1', session: 'a-session' } : undefined), serviceOf: () => undefined })(doorPort, one.port)
  check('the same caller, once the daemon knows its process as a runner, is refused in words that say so', !asRunner.admit && asRunner.words.includes('acts for the operator') && asRunner.words.includes('runner r1'), j(asRunner))

  console.log('§3 a connection whose maker has ended names nobody')
  await one.hangUp()
  let after: Awaited<ReturnType<typeof holdersOfOtherEnd>> | undefined
  const nobody = await untilAsync(async () => {
    after = await holdersOfOtherEnd(doorPort, one.port)
    return 'holders' in after && after.holders.length === 0
  }, WAIT_MS, 50)
  check('once the caller has ended, no process is named at its port', nobody, j(after))
  const gone = await nobodyInside(doorPort, one.port)
  check('and the fence gives such a connection no local road: it is admitted only as one no process of this user holds', gone.admit && gone.admitted.holders.length === 0 && typeof gone.admitted.unnamed === 'string' && gone.admitted.unnamed.includes('no process of this user'), j(gone))
  const still = await holdersOfOtherEnd(doorPort, other.port)
  check('while the caller that stays is still named', 'holders' in still && still.holders.length === 1 && still.holders[0]!.pid === other.pid, j(still))

  console.log('§4 the listener on a port')
  const listening = await listenerOf(doorPort)
  check('the process that listens on the door’s port is named: this one', listening === process.pid, j({ listening, own: process.pid }))
  const free = await freePort()
  const silent = await listenerOf(free)
  check('and a port nobody listens on has no listener', silent === 'none', j({ port: free, silent }))

  console.log('§5 the command line of the keeper named by the pipe')
  const { pipeKeeperArguments } = await import('../../src/daemon/phone-door/keeperDispatch.ts')
  const peer = { pid: 41, startedAtMs: 1000 }
  const reads: number[] = []
  const first = Promise.withResolvers<readonly string[]>()
  const argsOf = pipeKeeperArguments(async pid => {
    reads.push(pid)
    return reads.length === 1 ? first.promise : [`read-${reads.length}`]
  })
  const concurrent = Promise.all([argsOf(peer), argsOf({ ...peer })])
  first.resolve(['read-1'])
  const lines = [...(await concurrent), await argsOf(peer)]
  check(`two simultaneous lines and a later one from the same keeper take a single command-line read (reads: ${reads.length})`, reads.length === 1 && lines.every(words => words?.[0] === 'read-1'), j({ reads, lines }))
  const reused = await argsOf({ ...peer, startedAtMs: 1001 })
  const moved = await argsOf({ pid: 42, startedAtMs: 1001 })
  check('a new start under the same number and a new number with the same start each require their own read', reused?.[0] === 'read-2' && moved?.[0] === 'read-3' && j(reads) === '[41,41,42]', j({ reads, reused, moved }))

  const late = Promise.withResolvers<readonly string[]>()
  let attempts = 0
  const retry = pipeKeeperArguments(async () => {
    attempts++
    if (attempts === 1) return late.promise
    if (attempts === 2) return null
    if (attempts === 3) throw new Error('unread')
    return ['new']
  })
  const old = retry(peer)
  const next = { ...peer, startedAtMs: 1002 }
  const missing = retry(next)
  late.resolve(['old'])
  const [missed, stale] = await Promise.all([missing, old])
  const failed = await retry(next).catch(() => null)
  const fresh = await retry(next)
  const again = await retry(next)
  check('a missing or failed read is retried; an old keeper’s late answer is discarded without displacing its successor', missed === null && failed === null && fresh?.[0] === 'new' && stale === null && again?.[0] === 'new' && attempts === 4, j({ missed, failed, fresh, stale, again, attempts }))
} finally {
  for (const made of callers) if (made.child.exitCode === null && made.child.signalCode === null) made.child.kill()
  for (const socket of taken) socket.destroy()
  door.close()
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-phone-door-other-end: ALL LAWS HOLD' : `\nprove-slow-phone-door-other-end: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
