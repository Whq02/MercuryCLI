import { execFile } from 'node:child_process'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { basename } from 'node:path'
import type { PeerProcess } from '../../platform/processes/operatorCaller.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { loadNativePack } from '../../platform/native/loader.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'

export type OtherEnd = { readonly holders: readonly PeerProcess[] } | { readonly unread: string }
export type OtherEndReader = { readonly lsof: string; readonly limitMs: number }

export const SYSTEM_READER: OtherEndReader = { lsof: '/usr/sbin/lsof', limitMs: 3000 }

const PS = '/bin/ps'
const LOOPBACK = '127.0.0.1'
const PROC_LOOPBACK = '0100007F'
const PROC_TICKS_PER_SECOND = 100

const unnamed = (fault: string): string => `the process on the other end of the connection could not be named (${fault})`

type Ran = { readonly said: string; readonly fault: string | null }

function run(file: string, args: readonly string[], limitMs: number, env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  return new Promise(resolve => {
    execFile(file, [...args], { timeout: limitMs, env: { ...subprocessEnv(), ...env }, windowsHide: true }, (error, stdout, stderr) => {
      if (error === null) return resolve({ said: stdout, fault: null })
      if (error.killed === true) return resolve({ said: '', fault: `${basename(file)} did not answer within ${limitMs / 1000} s` })
      if (typeof error.code !== 'number') return resolve({ said: '', fault: `${file} could not be run (${String(error.code ?? error.message)})` })
      const complaint = stderr.trim().split('\n')[0] ?? ''
      resolve({ said: stdout, fault: complaint === '' ? null : `${basename(file)} said: ${complaint}` })
    })
  })
}

async function holdersOnDarwin(doorPort: number, remotePort: number, reader: OtherEndReader): Promise<OtherEnd> {
  const listed = await run(reader.lsof, ['-nP', `-iTCP@${LOOPBACK}:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], reader.limitMs)
  const theirs = `n${LOOPBACK}:${remotePort}->${LOOPBACK}:${doorPort}`
  const pids = new Set<number>()
  let pid: number | undefined
  for (const line of listed.said.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line === theirs && pid !== undefined && Number.isInteger(pid) && pid > 0) pids.add(pid)
  }
  if (pids.size === 0) return listed.fault === null ? { holders: [] } : { unread: unnamed(listed.fault) }
  const started = await run(PS, ['-o', 'pid=,lstart=', '-p', [...pids].join(',')], reader.limitMs, { LC_ALL: 'C', TZ: 'UTC' })
  const holders: PeerProcess[] = []
  for (const line of started.said.split('\n')) {
    const read = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (read === null) continue
    const startedAtMs = Date.parse(`${read[2]} UTC`)
    if (pids.has(Number(read[1])) && !Number.isNaN(startedAtMs)) holders.push({ pid: Number(read[1]), startedAtMs })
  }
  const unstarted = [...pids].find(holder => !holders.some(named => named.pid === holder))
  return unstarted === undefined ? { holders } : { unread: started.fault === null ? `process ${unstarted} ended before it could be read` : unnamed(started.fault) }
}

async function socketInode(doorPort: number, remotePort: number): Promise<string | null> {
  const local = `${PROC_LOOPBACK}:${remotePort.toString(16).toUpperCase().padStart(4, '0')}`
  const remote = `${PROC_LOOPBACK}:${doorPort.toString(16).toUpperCase().padStart(4, '0')}`
  const uid = String(process.getuid?.())
  for (const line of (await readFile('/proc/net/tcp', 'utf8')).split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields[1] === local && fields[2] === remote && fields[7] === uid && fields[9] !== undefined && fields[9] !== '0') return fields[9]
  }
  return null
}

async function startedAtOnLinux(pid: number): Promise<number | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    const booted = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))?.[1])
    return Number.isFinite(ticks) && Number.isFinite(booted) ? booted * 1000 + (ticks / PROC_TICKS_PER_SECOND) * 1000 : null
  } catch {
    return null
  }
}

async function holdersOnLinux(doorPort: number, remotePort: number): Promise<OtherEnd> {
  let inode: string | null
  let names: string[]
  try {
    inode = await socketInode(doorPort, remotePort)
    names = await readdir('/proc')
  } catch (error) {
    return { unread: `the system's list of open connections could not be read (${error instanceof Error ? error.message : String(error)})` }
  }
  if (inode === null) return { holders: [] }
  const held = `socket:[${inode}]`
  const holders: PeerProcess[] = []
  for (const name of names) {
    const pid = Number(name)
    if (!Number.isInteger(pid) || pid === process.pid) continue
    const descriptors = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[])
    const links = await Promise.all(descriptors.map(descriptor => readlink(`/proc/${pid}/fd/${descriptor}`).catch(() => null)))
    if (!links.includes(held)) continue
    const startedAtMs = await startedAtOnLinux(pid)
    if (startedAtMs === null) return { unread: `process ${pid} ended before it could be read` }
    holders.push({ pid, startedAtMs })
  }
  return { holders }
}

function holdersOnWindows(doorPort: number, remotePort: number): OtherEnd {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return { unread: unnamed(tty.note) }
  const made = tty.addon.tcpPeer(doorPort, remotePort)
  if (made.reason !== undefined) return { unread: made.reason }
  return { holders: made.pid === undefined || made.createdMs === undefined ? [] : [{ pid: made.pid, startedAtMs: made.createdMs }] }
}

async function listenerOnDarwin(port: number, reader: OtherEndReader): Promise<number | 'none' | null> {
  const listed = await run(reader.lsof, ['-nP', `-iTCP@${LOOPBACK}:${port}`, '-sTCP:LISTEN', '-Fp'], reader.limitMs)
  const pid = Number(/^p(\d+)$/m.exec(listed.said)?.[1])
  if (Number.isInteger(pid) && pid > 0) return pid
  return listed.fault === null ? 'none' : null
}

async function listenerOnLinux(port: number): Promise<number | 'none' | null> {
  const local = `${PROC_LOOPBACK}:${port.toString(16).toUpperCase().padStart(4, '0')}`
  const uid = String(process.getuid?.())
  try {
    const inode = (await readFile('/proc/net/tcp', 'utf8')).split('\n').map(line => line.trim().split(/\s+/)).find(fields => fields[1] === local && fields[3] === '0A' && fields[7] === uid)?.[9]
    if (inode === undefined || inode === '0') return 'none'
    for (const name of await readdir('/proc')) {
      const pid = Number(name)
      if (!Number.isInteger(pid)) continue
      const descriptors = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[])
      const links = await Promise.all(descriptors.map(descriptor => readlink(`/proc/${pid}/fd/${descriptor}`).catch(() => null)))
      if (links.includes(`socket:[${inode}]`)) return pid
    }
    return null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function listenerOnWindows(port: number): number | 'none' | null {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return null
  const listening = tty.addon.tcpListener(port)
  return listening.pid ?? (listening.reason === undefined ? 'none' : null)
}

export function listenerOf(port: number, reader: OtherEndReader = SYSTEM_READER): Promise<number | 'none' | null> {
  if (process.platform === 'darwin') return listenerOnDarwin(port, reader)
  if (process.platform === 'linux') return listenerOnLinux(port)
  if (process.platform === 'win32') return Promise.resolve(listenerOnWindows(port))
  return Promise.resolve(null)
}

export async function holdersOfOtherEnd(doorPort: number, remotePort: number, reader: OtherEndReader = SYSTEM_READER): Promise<OtherEnd> {
  if (process.platform === 'darwin') return holdersOnDarwin(doorPort, remotePort, reader)
  if (process.platform === 'linux') return holdersOnLinux(doorPort, remotePort)
  if (process.platform === 'win32') return holdersOnWindows(doorPort, remotePort)
  return { unread: `Mercury names the process on the other end of a TCP connection only on macOS, Linux and Windows, and this is ${process.platform}` }
}
