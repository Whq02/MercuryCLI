import { closeSync } from 'node:fs'
import net from 'node:net'
import { passedOver } from '../../platform/errors/passedOver.js'
import { localIpcDoorKind } from '../../platform/host-os/files.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type * as bindings from '../../platform/native/bindings.js'
import { loadNativePack } from '../../platform/native/loader.js'
import { readPeerProcess, type PeerRead } from '../../platform/processes/peerProcess.js'

export type ControlDoor = { readonly open: () => Promise<void>; readonly shut: () => Promise<void> }
type Taken = (sock: net.Socket, peer: PeerRead) => void

function socketDoor(path: string, taken: Taken): ControlDoor {
  const server = net.createServer(sock => taken(sock, readPeerProcess(sock)))
  server.on('error', (err: NodeJS.ErrnoException) => {
    logForDebugging(`[daemon] control server error: ${err}`)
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

function pipeDoor(name: string, taken: Taken): ControlDoor {
  const taking = new Set<net.Socket>()
  let opening = 0
  let served: { readonly server: number; readonly close: (server: number) => string | null } | undefined
  const take = (mine: number, peer: bindings.tty.PipePeer): void => {
    if (peer.fd === undefined) {
      logForDebugging(`[daemon] the control pipe took no connection${peer.pid === undefined ? '' : ` from process ${peer.pid}`}: ${peer.reason ?? 'no reason given'}`)
      return
    }
    const sock = socketOf(peer.fd)
    if (sock === null) {
      logForDebugging(`[daemon] the control pipe's connection from process ${peer.pid ?? 'unnamed'} could not be handed to Node`)
      return
    }
    if (mine !== opening) {
      sock.destroy()
      return
    }
    taking.add(sock)
    sock.once('close', () => taking.delete(sock))
    taken(sock, peer.pid === undefined || peer.createdMs === undefined ? { unread: 'the control pipe did not name the process that connected' } : { pid: peer.pid, startedAtMs: peer.createdMs })
  }
  return {
    open: async () => {
      const load = loadNativePack('tty')
      if (load.state !== 'ok') throw new Error(`the control pipe is served by Mercury's native pack, which could not be loaded: ${load.note}`)
      const mine = ++opening
      const answer = load.addon.pipeServe(name, peer => take(mine, peer))
      if (answer.server === undefined) throw new Error(`the control pipe ${name} did not open: ${answer.reason ?? 'no reason given'}`)
      served = { server: answer.server, close: load.addon.pipeClose }
    },
    shut: async () => {
      opening++
      const was = served
      served = undefined
      const unclosed = was === undefined ? null : was.close(was.server)
      if (unclosed !== null) logForDebugging(`[daemon] the control pipe ${name} did not close: ${unclosed}`)
      await Promise.all([...taking].map(sock => new Promise<void>(resolve => sock.once('close', () => resolve()))))
    },
  }
}

export function controlDoor(path: string, taken: Taken): ControlDoor {
  return localIpcDoorKind() === 'named-pipe' ? pipeDoor(path, taken) : socketDoor(path, taken)
}
