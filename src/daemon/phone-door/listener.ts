import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { Admitted, Judge, Judged } from './fence.ts'
import { DOOR_HOST } from './place.ts'

const REFUSED_LINGER_MS = 2000
const JUDGED_AT_ONCE = 4
const WAITING_AT_MOST = 32

export type Listener = {
  readonly port: number
  close(): Promise<void>
}

type ListenerNeeds = {
  readonly port: number
  readonly judge: Judge
  readonly onRequest: (request: IncomingMessage, response: ServerResponse, admitted: Admitted) => void
  readonly onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer, admitted: Admitted) => void
  readonly onLost: (why: string) => void
}

export function refusalBytes(status: string, words: string): string {
  if (status === '503 Service Unavailable') return `HTTP/1.1 ${status}\r\nRetry-After: 1\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`
  const body = `${words}\n`
  return `HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${body}`
}

export function openListener(needs: ListenerNeeds): Promise<Listener> {
  const admittedOf = new WeakMap<net.Socket, Admitted>()
  const open = new Set<net.Socket>()

  const http = createServer((request, response) => {
    const admitted = admittedOf.get(request.socket)
    if (admitted === undefined) request.socket.destroy()
    else needs.onRequest(request, response, admitted)
  })
  http.on('upgrade', (request, socket, head) => {
    const admitted = admittedOf.get(request.socket)
    if (admitted === undefined) socket.destroy()
    else needs.onUpgrade(request, socket, head, admitted)
  })
  http.on('clientError', (_error, socket) => socket.destroy())

  const waiting: Array<() => void> = []
  let judging = 0

  const refuse = (socket: net.Socket, status: string, words: string): void => {
    logForDebugging(`[phone-door] refused a connection from port ${socket.remotePort}: ${words}`)
    socket.setTimeout(REFUSED_LINGER_MS, () => socket.destroy())
    socket.end(refusalBytes(status, words))
    socket.resume()
  }

  const judgedInTurn = async (port: number, remotePort: number): Promise<Judged> => {
    if (judging >= JUDGED_AT_ONCE) await new Promise<void>(resume => waiting.push(resume))
    judging++
    try {
      return await needs.judge(port, remotePort)
    } catch (error) {
      return { admit: false, words: `The phone’s door did not take this connection: the process on its other end could not be judged (${errorMessage(error)}).` }
    } finally {
      judging--
      waiting.shift()?.()
    }
  }

  const take = async (socket: net.Socket, port: number): Promise<void> => {
    open.add(socket)
    socket.once('close', () => open.delete(socket))
    socket.on('error', () => socket.destroy())
    if (judging >= JUDGED_AT_ONCE && waiting.length >= WAITING_AT_MOST) return refuse(socket, '503 Service Unavailable', 'the door is busy')
    const judged = await judgedInTurn(port, socket.remotePort ?? 0)
    if (socket.destroyed) return
    if (!judged.admit) return refuse(socket, '403 Forbidden', judged.words)
    admittedOf.set(socket, judged.admitted)
    http.emit('connection', socket)
    socket.resume()
  }

  return new Promise<Listener>((resolve, reject) => {
    const tcp = net.createServer({ pauseOnConnect: true })
    tcp.once('error', reject)
    tcp.listen(needs.port, DOOR_HOST, () => {
      tcp.removeListener('error', reject)
      let closing = false
      const lost = (why: string): void => {
        if (closing) return
        closing = true
        logForDebugging(`[phone-door] the listener ended: ${why}`)
        needs.onLost(why)
      }
      tcp.on('error', error => {
        lost(`the listener failed: ${errorMessage(error)}`)
        tcp.close()
      })
      tcp.on('close', () => lost('the listener closed'))
      const bound = tcp.address()
      const port = typeof bound === 'object' && bound !== null ? bound.port : needs.port
      tcp.on('connection', socket => void take(socket, port))
      resolve({
        port,
        close: () =>
          new Promise<void>(closed => {
            closing = true
            tcp.close(() => closed())
            http.close()
            for (const socket of open) socket.destroy()
          }),
      })
    })
  })
}
