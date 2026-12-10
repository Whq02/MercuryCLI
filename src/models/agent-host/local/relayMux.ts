import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { cloudChildEnv, runnerSshArgs } from '../../hosting/compute/transport.js'
import { sshProgram, type SshTarget } from '../../hosting/ssh.js'

export type RunnerRuntime = { readonly node: string; readonly libraries?: string }
export type RelayMux = { readonly ended: Promise<string>; close(): void }

const OPENED = 1
const DATA = 2
const ENDED = 3
const CLOSED = 4
const HEAD = 9
const MOST = 65536
const READY = 'mercury-relay-mux-1\n'

const RUNNER_SIDE = `
const net = require('node:net')
const fs = require('node:fs')
const socketPath = process.argv[1]
const live = new Map()
const paused = new Set()
let next = 0
const frame = (type, id, data) => {
  const head = Buffer.alloc(${HEAD})
  head[0] = type
  head.writeUInt32BE(id, 1)
  head.writeUInt32BE(data === undefined ? 0 : data.length, 5)
  return process.stdout.write(data === undefined ? head : Buffer.concat([head, data]))
}
const quit = code => {
  for (const socket of live.values()) socket.destroy()
  process.exit(code)
}
process.stdout.on('drain', () => {
  for (const socket of paused) socket.resume()
  paused.clear()
})
process.stdout.on('error', () => quit(0))
try { fs.unlinkSync(socketPath) } catch {}
const server = net.createServer({ allowHalfOpen: true }, socket => {
  const id = ++next
  live.set(id, socket)
  frame(${OPENED}, id)
  socket.on('data', data => {
    let room = true
    for (let at = 0; at < data.length; at += ${MOST}) room = frame(${DATA}, id, data.subarray(at, at + ${MOST})) && room
    if (!room) {
      socket.pause()
      paused.add(socket)
    }
  })
  socket.on('end', () => frame(${ENDED}, id))
  socket.on('close', () => {
    paused.delete(socket)
    if (live.delete(id)) frame(${CLOSED}, id)
  })
  socket.on('error', () => {})
})
server.on('error', error => {
  process.stderr.write('the runner could not listen at ' + socketPath + ': ' + error.message + '\\n')
  quit(2)
})
server.listen(socketPath, () => process.stdout.write(${JSON.stringify(READY)}))
const held = []
let heldBytes = 0
let want = -1
let type = 0
let id = 0
let waits = 0
const take = count => {
  const whole = held.length === 1 ? held[0] : Buffer.concat(held, heldBytes)
  held.length = 0
  heldBytes = whole.length - count
  if (heldBytes > 0) held.push(whole.subarray(count))
  return whole.subarray(0, count)
}
const waitFor = socket => {
  if (socket.listenerCount('drain') > 0) return
  const resume = () => {
    socket.off('drain', resume).off('close', resume)
    if (--waits === 0) process.stdin.resume()
  }
  waits++
  process.stdin.pause()
  socket.once('drain', resume)
  socket.once('close', resume)
}
process.stdin.on('data', chunk => {
  held.push(chunk)
  heldBytes += chunk.length
  for (;;) {
    if (want < 0) {
      if (heldBytes < ${HEAD}) return
      const head = take(${HEAD})
      type = head[0]
      id = head.readUInt32BE(1)
      want = head.readUInt32BE(5)
      if ((type !== ${DATA} && type !== ${ENDED} && type !== ${CLOSED}) || want > ${MOST} || (type !== ${DATA} && want !== 0)) {
        process.stderr.write('the relay mux on the runner read a frame it does not speak\\n')
        quit(2)
      }
    }
    if (heldBytes < want) return
    const data = take(want)
    want = -1
    const socket = live.get(id)
    if (socket === undefined) continue
    if (type === ${DATA}) {
      if (!socket.write(data)) waitFor(socket)
    } else if (type === ${ENDED}) socket.end()
    else {
      live.delete(id)
      socket.destroy()
    }
  }
})
process.stdin.on('end', () => quit(0))
`

export function openRelayMux(target: SshTarget, socket: string, runtime: RunnerRuntime, accept: (stream: Duplex) => void): RelayMux {
  const libraries = runtime.libraries === undefined ? '' : `LD_LIBRARY_PATH=${q(runtime.libraries)} `
  const child = spawn(sshProgram('ssh'), [...runnerSshArgs(target), `${libraries}exec ${q(runtime.node)} -e ${q(RUNNER_SIDE)} ${q(socket)}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: cloudChildEnv(),
  })
  const streams = new Map<number, Duplex>()
  const pausedBy = new Set<number>()
  let ready = false
  let said = ''
  let dead: string | undefined
  let settle!: (why: string) => void
  const ended = new Promise<string>(resolve => { settle = resolve })
  const end = (why: string): void => {
    if (dead !== undefined) return
    dead = why
    for (const stream of [...streams.values()]) stream.destroy()
    streams.clear()
    child.kill()
    settle(why)
  }
  const lastWords = (): string => said.trim().split('\n').at(-1)?.trim() ?? ''
  const send = (type: number, id: number, data?: Buffer): boolean => {
    if (dead !== undefined) return true
    const head = Buffer.alloc(HEAD)
    head[0] = type
    head.writeUInt32BE(id, 1)
    head.writeUInt32BE(data === undefined ? 0 : data.length, 5)
    return child.stdin.write(data === undefined ? head : Buffer.concat([head, data]))
  }
  const drained = (): Promise<void> => new Promise(resolve => {
    const go = (): void => {
      child.stdin.off('drain', go)
      child.off('close', go)
      resolve()
    }
    child.stdin.on('drain', go)
    child.on('close', go)
  })
  const flowing = (id: number): void => {
    if (pausedBy.delete(id) && pausedBy.size === 0) child.stdout.resume()
  }
  const opened = (id: number): void => {
    const stream = new Duplex({
      read() { flowing(id) },
      write(chunk: Buffer, _encoding, done) {
        void (async () => {
          for (let at = 0; at < chunk.length; at += MOST) {
            if (!send(DATA, id, chunk.subarray(at, at + MOST)) && dead === undefined) await drained()
          }
          done()
        })()
      },
      final(done) {
        send(ENDED, id)
        done()
      },
      destroy(error, done) {
        flowing(id)
        if (streams.delete(id)) send(CLOSED, id)
        done(error)
      },
    })
    streams.set(id, stream)
    accept(stream)
  }
  const held: Buffer[] = []
  let heldBytes = 0
  let want = -1
  let type = 0
  let id = 0
  let lastOpened = 0
  let before = ''
  const take = (count: number): Buffer => {
    const whole = held.length === 1 ? held[0]! : Buffer.concat(held, heldBytes)
    held.length = 0
    heldBytes = whole.length - count
    if (heldBytes > 0) held.push(whole.subarray(count))
    return whole.subarray(0, count)
  }
  const frames = (): void => {
    for (;;) {
      if (want < 0) {
        if (heldBytes < HEAD) return
        const head = take(HEAD)
        type = head[0]!
        id = head.readUInt32BE(1)
        want = head.readUInt32BE(5)
        const known = type === DATA ? want <= MOST : (type === OPENED || type === ENDED || type === CLOSED) && want === 0
        if (!known || (type === OPENED && id <= lastOpened)) return end('the relay mux on the runner sent a frame it does not speak')
      }
      if (heldBytes < want) return
      const data = take(want)
      want = -1
      if (type === OPENED) {
        lastOpened = id
        opened(id)
        continue
      }
      const stream = streams.get(id)
      if (stream === undefined) continue
      if (type === DATA) {
        if (!stream.push(data)) {
          pausedBy.add(id)
          child.stdout.pause()
        }
      } else if (type === ENDED) stream.push(null)
      else {
        streams.delete(id)
        stream.destroy()
      }
    }
  }
  child.stdout.on('data', (chunk: Buffer) => {
    if (dead !== undefined) return
    if (!ready) {
      const text = before + chunk.toString('latin1')
      const at = text.indexOf(READY)
      if (at < 0) {
        before = text.slice(-(READY.length - 1))
        return
      }
      ready = true
      before = ''
      chunk = Buffer.from(text.slice(at + READY.length), 'latin1')
    }
    held.push(chunk)
    heldBytes += chunk.length
    frames()
  })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { said = (said + text).slice(-2048) })
  child.stdin.on('error', () => { end(`the relay's ssh session stopped taking input${lastWords() ? `: ${lastWords()}` : ''}`) })
  child.on('error', error => { end(`the relay's ssh session could not start: ${error.message}`) })
  child.on('close', code => { end(`the relay's ssh session ended${ready ? '' : ' before the runner\'s relay socket was up'} (exit ${code ?? 'by signal'})${lastWords() ? `: ${lastWords()}` : ''}`) })
  return { ended, close: () => { end('closed') } }
}
