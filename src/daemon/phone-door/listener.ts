import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { Admitted, Judge } from './fence.ts'

export const DOOR_HOST = '127.0.0.1'
export const PHONE_DOOR_PORT = 4126

const REFUSED_LINGER_MS = 2000

export type Listener = {
  readonly port: number
  close(): Promise<void>
}

type ListenerNeeds = {
  readonly port: number
  readonly judge: Judge
  readonly onRequest: (request: IncomingMessage, response: ServerResponse, admitted: Admitted) => void
  readonly onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer, admitted: Admitted) => void
}

export function refusalBytes(status: string, words: string): string {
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

  const take = async (socket: net.Socket, port: number): Promise<void> => {
    open.add(socket)
    socket.once('close', () => open.delete(socket))
    socket.on('error', () => socket.destroy())
    const judged = await needs.judge(port, socket.remotePort ?? 0).catch(error => ({ admit: false as const, words: `The phone’s door did not take this connection: the process on its other end could not be judged (${errorMessage(error)}).` }))
    if (socket.destroyed) return
    if (!judged.admit) {
      logForDebugging(`[phone-door] refused a connection from port ${socket.remotePort}: ${judged.words}`)
      socket.setTimeout(REFUSED_LINGER_MS, () => socket.destroy())
      socket.end(refusalBytes('403 Forbidden', judged.words))
      socket.resume()
      return
    }
    admittedOf.set(socket, judged.admitted)
    http.emit('connection', socket)
    socket.resume()
  }

  return new Promise<Listener>((resolve, reject) => {
    const tcp = net.createServer({ pauseOnConnect: true })
    tcp.once('error', reject)
    tcp.listen(needs.port, DOOR_HOST, () => {
      tcp.removeListener('error', reject)
      tcp.on('error', error => logForDebugging(`[phone-door] the listener failed: ${errorMessage(error)}`))
      const bound = tcp.address()
      const port = typeof bound === 'object' && bound !== null ? bound.port : needs.port
      tcp.on('connection', socket => void take(socket, port))
      resolve({
        port,
        close: () =>
          new Promise<void>(closed => {
            tcp.close(() => closed())
            http.close()
            for (const socket of open) socket.destroy()
          }),
      })
    })
  })
}
