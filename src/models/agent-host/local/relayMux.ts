import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { cloudChildEnv, runnerSshArgs } from '../../hosting/compute/transport.js'
import { sshProgram, type SshTarget } from '../../hosting/ssh.js'

export type RunnerRuntime = { readonly node: string; readonly libraries?: string }

const OPENED = 1
const DATA = 2
const ENDED = 3
const HEAD = 9

const RUNNER_SIDE = `
const net = require('node:net')
const fs = require('node:fs')
const socketPath = process.argv[1]
const live = new Map()
let next = 0
const frame = (type, id, data) => {
  const head = Buffer.alloc(${HEAD})
  head[0] = type
  head.writeUInt32BE(id, 1)
  head.writeUInt32BE(data === undefined ? 0 : data.length, 5)
  process.stdout.write(data === undefined ? head : Buffer.concat([head, data]))
}
try { fs.unlinkSync(socketPath) } catch {}
net.createServer(socket => {
  const id = ++next
  live.set(id, socket)
  frame(${OPENED}, id)
  socket.on('data', data => frame(${DATA}, id, data))
  socket.on('end', () => frame(${ENDED}, id))
  socket.on('close', () => live.delete(id))
  socket.on('error', () => {})
}).listen(socketPath)
let held = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  held = Buffer.concat([held, chunk])
  while (held.length >= ${HEAD}) {
    const size = held.readUInt32BE(5)
    if (held.length < ${HEAD} + size) break
    const type = held[0]
    const socket = live.get(held.readUInt32BE(1))
    const data = held.subarray(${HEAD}, ${HEAD} + size)
    held = held.subarray(${HEAD} + size)
    if (socket === undefined) continue
    if (type === ${DATA}) socket.write(data)
    else socket.end()
  }
})
process.stdin.on('end', () => process.exit(0))
`

export function openRelayMux(target: SshTarget, socket: string, runtime: RunnerRuntime, accept: (stream: Duplex) => void): { close(): void } {
  const libraries = runtime.libraries === undefined ? '' : `LD_LIBRARY_PATH=${q(runtime.libraries)} `
  const child = spawn(sshProgram('ssh'), [...runnerSshArgs(target), `${libraries}exec ${q(runtime.node)} -e ${q(RUNNER_SIDE)} ${q(socket)}`], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    env: cloudChildEnv(),
  })
  const streams = new Map<number, Duplex>()
  const frame = (type: number, id: number, data?: Buffer): void => {
    const head = Buffer.alloc(HEAD)
    head[0] = type
    head.writeUInt32BE(id, 1)
    head.writeUInt32BE(data === undefined ? 0 : data.length, 5)
    child.stdin.write(data === undefined ? head : Buffer.concat([head, data]))
  }
  const opened = (id: number): void => {
    const stream = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        frame(DATA, id, chunk)
        done()
      },
      final(done) {
        frame(ENDED, id)
        done()
      },
    })
    stream.on('close', () => streams.delete(id))
    streams.set(id, stream)
    accept(stream)
  }
  let held = Buffer.alloc(0)
  child.stdout.on('data', (chunk: Buffer) => {
    held = Buffer.concat([held, chunk])
    while (held.length >= HEAD) {
      const size = held.readUInt32BE(5)
      if (held.length < HEAD + size) break
      const type = held[0]
      const id = held.readUInt32BE(1)
      const data = held.subarray(HEAD, HEAD + size)
      held = held.subarray(HEAD + size)
      if (type === OPENED) opened(id)
      else if (type === DATA) streams.get(id)?.push(data)
      else streams.get(id)?.push(null)
    }
  })
  const gone = (): void => {
    for (const stream of streams.values()) stream.destroy()
    streams.clear()
  }
  child.stdin.on('error', gone)
  child.on('error', gone)
  child.on('close', gone)
  return {
    close: () => {
      child.kill()
      gone()
    },
  }
}
