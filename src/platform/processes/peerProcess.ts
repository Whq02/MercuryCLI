import net from 'node:net'
import { loadNativePack } from '../native/loader.js'
import { nativeBuildCommandFor } from '../native/pack.js'
import { mercuryHomeIn } from '../environment/envUtils.js'

export type PeerRead = { readonly pid: number; readonly startedAtMs: number } | { readonly unread: string }

type PeerReading = { pid?: number; uid?: number; startedAtMs?: number; reason?: string }
type PeerReader = (fd: number) => PeerReading

const PEER_ROADS = { darwin: 'kernel', linux: 'kernel', win32: 'key-only' } as const satisfies Partial<Record<NodeJS.Platform, 'kernel' | 'key-only'>>
type PeerRoad = (typeof PEER_ROADS)[keyof typeof PEER_ROADS] | 'none'

export function peerRoad(platform: NodeJS.Platform = process.platform): PeerRoad {
  return Object.hasOwn(PEER_ROADS, platform) ? PEER_ROADS[platform as keyof typeof PEER_ROADS] : 'none'
}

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

export function peerReadingFault(): { status: 'ok' | 'fail'; words: string } {
  const pipe = peerRoad() === 'key-only' ? loadNativePack('tty') : undefined
  const fault = pipe === undefined ? peerReader() : pipe.state === 'ok' ? undefined : `Mercury's native pack could not be loaded: ${pipe.note}`
  return typeof fault === 'string' ? { status: 'fail', words: `${fault}, so the daemon takes no verb that acts for the operator from any process` } : { status: 'ok', words: 'the daemon reads the process on the other end of each control connection from the system and refuses a verb that acts for the operator to a process inside a Mercury session' }
}

export function readPeerProcess(sock: net.Socket): PeerRead {
  if (peerRoad() === 'key-only') return { unread: 'on Windows a connection Node took itself does not name the process on its other end' }
  const read = peerReader()
  if (typeof read === 'string') return { unread: read }
  const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd
  if (typeof fd !== 'number' || fd < 0) return { unread: 'the connection carries no descriptor to ask the kernel about' }
  const answer = read(fd)
  if (answer.pid === undefined) return { unread: `the kernel did not name the process that connected (${answer.reason ?? 'no reason given'})` }
  if (answer.uid !== process.getuid?.()) return { unread: `process ${answer.pid} runs as another user` }
  if (answer.startedAtMs === undefined) return { unread: `process ${answer.pid} ended before it could be read (${answer.reason ?? 'no reason given'})` }
  return { pid: answer.pid, startedAtMs: answer.startedAtMs }
}

export function processArguments(pid: number): readonly string[] | null {
  const load = loadNativePack('tty')
  return (load.state === 'ok' ? load.addon.processArguments?.(pid).arguments : undefined) ?? null
}

export function processHome(pid: number): string | null {
  const load = loadNativePack('tty')
  const variables = load.state === 'ok' ? load.addon.processEnvironment?.(pid).variables : undefined
  if (variables === undefined) return null
  return mercuryHomeIn(Object.fromEntries(variables.map(variable => [variable.slice(0, Math.max(variable.indexOf('='), 0)), variable.slice(variable.indexOf('=') + 1)])))
}
