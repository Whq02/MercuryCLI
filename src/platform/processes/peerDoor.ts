import { closeSync } from 'node:fs'
import net from 'node:net'
import { passedOver } from '../errors/passedOver.js'
import { logForDebugging } from '../logs/debugLog.js'
import type * as bindings from '../native/bindings.js'
import { loadNativePack } from '../native/loader.js'
import { peerRoad, readPeerProcess, type PeerRead } from './peerProcess.js'

export type PeerDoor = { readonly open: () => Promise<void>; readonly shut: () => Promise<void> }
export type PeerKnock = { readonly destroy: () => void }
type Taken = (sock: net.Socket, peer: PeerRead) => void
type Unanswered = (error: Error) => void

function socketDoor(path: string, taken: Taken): PeerDoor {
  const server = net.createServer(sock => taken(sock, readPeerProcess(sock)))
  server.on('error', (err: NodeJS.ErrnoException) => {
    logForDebugging(`the door at ${path} failed: ${err}`)
  })
  return {
    open: () =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, () => {
          server.removeListener('error', reject)
          resolve()
        })
      }),
    shut: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

function socketOf(fd: number): net.Socket | null {
  try {
    return new net.Socket({ fd, readable: true, writable: true })
  } catch (error) {
    passedOver(error)
  }
  try {
    closeSync(fd)
  } catch (error) {
    passedOver(error)
  }
  return null
}

function otherEndOf(name: string, peer: bindings.tty.PipePeer): PeerRead {
  if (peer.pid !== undefined && peer.createdMs !== undefined) return { pid: peer.pid, startedAtMs: peer.createdMs }
  return { unread: `the pipe ${name} did not name the process on its other end${peer.reason === undefined ? '' : ` (${peer.reason})`}` }
}

function pipeDoor(name: string, taken: Taken): PeerDoor {
  const taking = new Set<net.Socket>()
  let opening = 0
  let served: { readonly server: number; readonly close: (server: number) => string | null } | undefined
  const take = (mine: number, peer: bindings.tty.PipePeer): void => {
    if (peer.fd === undefined) {
      logForDebugging(`the pipe ${name} took no connection${peer.pid === undefined ? '' : ` from process ${peer.pid}`}: ${peer.reason ?? 'no reason given'}`)
      return
    }
    const sock = socketOf(peer.fd)
    if (sock === null) {
      logForDebugging(`the pipe ${name}: the connection from process ${peer.pid ?? 'unnamed'} could not be handed to Node`)
      return
    }
    if (mine !== opening) {
      sock.destroy()
      return
    }
    taking.add(sock)
    sock.once('close', () => taking.delete(sock))
    taken(sock, otherEndOf(name, peer))
  }
  return {
    open: async () => {
      const load = loadNativePack('tty')
      if (load.state !== 'ok') throw new Error(`the pipe ${name} is served by Mercury's native pack, which could not be loaded: ${load.note}`)
      const mine = ++opening
      const answer = load.addon.pipeServe(name, peer => take(mine, peer))
      if (answer.server === undefined) throw new Error(`the pipe ${name} did not open: ${answer.reason ?? 'no reason given'}`)
      served = { server: answer.server, close: load.addon.pipeClose }
    },
    shut: async () => {
      opening++
      const was = served
      served = undefined
      const unclosed = was === undefined ? null : was.close(was.server)
      if (unclosed !== null) logForDebugging(`the pipe ${name} did not close: ${unclosed}`)
      await Promise.all([...taking].map(sock => new Promise<void>(resolve => sock.once('close', () => resolve()))))
    },
  }
}

export function peerDoor(path: string, taken: Taken): PeerDoor {
  return peerRoad() === 'pipe' ? pipeDoor(path, taken) : socketDoor(path, taken)
}

function socketKnock(path: string, otherEnd: (sock: net.Socket) => PeerRead, taken: Taken, unanswered: Unanswered): PeerKnock {
  const sock = net.connect(path)
  sock.once('error', unanswered)
  sock.once('connect', () => {
    sock.removeListener('error', unanswered)
    taken(sock, otherEnd(sock))
  })
  return sock
}

function pipeKnock(name: string, waitMs: number, taken: Taken, unanswered: Unanswered): PeerKnock {
  const load = loadNativePack('tty')
  if (load.state !== 'ok') return socketKnock(name, () => ({ unread: `the pipe ${name} is opened by Mercury's native pack, which could not be loaded: ${load.note}` }), taken, unanswered)
  let left = false
  let made: net.Socket | undefined
  const unopened = load.addon.pipeConnect(name, waitMs, peer => {
    const sock = peer.fd === undefined ? null : socketOf(peer.fd)
    if (left) {
      sock?.destroy()
      return
    }
    if (sock === null) {
      unanswered(new Error(`the pipe ${name} took no connection: ${peer.fd === undefined ? (peer.reason ?? 'no reason given') : 'it could not be handed to Node'}`))
      return
    }
    made = sock
    taken(sock, otherEndOf(name, peer))
  })
  if (unopened !== null) return socketKnock(name, () => ({ unread: `the pipe ${name} was not opened by Mercury's native pack: ${unopened}` }), taken, unanswered)
  return {
    destroy: () => {
      left = true
      made?.destroy()
    },
  }
}

export function peerKnock(path: string, waitMs: number, taken: Taken, unanswered: Unanswered): PeerKnock {
  return peerRoad() === 'pipe' ? pipeKnock(path, waitMs, taken, unanswered) : socketKnock(path, readPeerProcess, taken, unanswered)
}
