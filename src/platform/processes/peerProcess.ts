import net from 'node:net'
import { loadNativePack } from '../native/loader.js'
import { nativeBuildCommandFor } from '../native/pack.js'
import { flagEnv } from '../substrate/flagRegistry.js'

export type PeerRead = { readonly pid: number; readonly startedAtMs: number } | { readonly unread: string }

type PeerReading = { pid?: number; uid?: number; startedAtMs?: number; reason?: string }
type PeerReader = (fd: number) => PeerReading

const PEER_ROADS = { darwin: 'kernel', linux: 'kernel', win32: 'key-only' } as const satisfies Partial<Record<NodeJS.Platform, 'kernel' | 'key-only'>>
type PeerRoad = (typeof PEER_ROADS)[keyof typeof PEER_ROADS] | 'none'

export function peerRoad(platform: NodeJS.Platform = process.platform): PeerRoad {
  return Object.hasOwn(PEER_ROADS, platform) ? PEER_ROADS[platform as keyof typeof PEER_ROADS] : 'none'
}

export const WINDOWS_PEER_WORDS = 'On Windows Mercury cannot yet tell which process is on the other end of a connection, so any process of this user that holds the control key may act for the operator'

let reader: PeerReader | string | undefined

function peerReader(): PeerReader | string {
  if (reader !== undefined) return reader
  if (peerRoad() === 'none') return (reader = `Mercury reads the process on the other end of a connection only on macOS and Linux, and this is ${process.platform}`)
  const load = loadNativePack('tty')
  if (load.state !== 'ok') return (reader = `Mercury's native pack could not be loaded: ${load.note}`)
  const read = load.addon.peerProcess
  if (read === undefined) return (reader = `Mercury's native pack at ${load.file} cannot read the process on the other end of a connection — rebuild it: ${nativeBuildCommandFor('tty')}`)
  return (reader = read)
}

export function peerReadingFault(): { status: 'ok' | 'warn' | 'fail'; words: string } {
  if (peerRoad() === 'key-only') return { status: 'warn', words: WINDOWS_PEER_WORDS }
  const read = peerReader()
  return typeof read === 'string' ? { status: 'fail', words: `${read}, so the daemon takes no verb that acts for the operator from any process` } : { status: 'ok', words: 'the daemon reads the process on the other end of each control connection from the system and refuses a verb that acts for the operator to a process inside a Mercury session' }
}

export function readPeerProcess(sock: net.Socket): PeerRead {
  if (peerRoad() === 'key-only') return { unread: WINDOWS_PEER_WORDS }
  const read = peerReader()
  if (typeof read === 'string') return { unread: read }
  const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd
  if (typeof fd !== 'number' || fd < 0) return { unread: 'the connection carries no descriptor to ask the kernel about' }
  const answer = read(fd)
  if (answer.pid === undefined) return { unread: `the kernel did not name the process that connected (${answer.reason ?? 'no reason given'})` }
  if (answer.uid !== process.getuid?.()) return { unread: `process ${answer.pid} runs as another user` }
  if (answer.startedAtMs === undefined) return { unread: `process ${answer.pid} ended before it could be read (${answer.reason ?? 'no reason given'})` }
  return { pid: answer.pid, startedAtMs: answer.startedAtMs + (Number(flagEnv('MERCURY_PEER_START_SHIFT_MS')) || 0) }
}


export function listenerPid(path: string): Promise<number | null> {
  const read = peerReader()
  if (typeof read === 'string') return Promise.resolve(null)
  return new Promise(resolve => {
    const sock = net.connect(path)
    const done = (pid: number | null): void => {
      sock.destroy()
      resolve(pid)
    }
    sock.once('connect', () => {
      const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd
      done(typeof fd === 'number' && fd >= 0 ? read(fd).pid ?? null : null)
    })
    sock.once('error', () => done(null))
  })
}
