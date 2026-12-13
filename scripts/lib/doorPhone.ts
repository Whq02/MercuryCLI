import { mkdirSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import WebSocket from 'ws'
import type { Chat, Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import { type MachineFrame, machineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { readJson } from '../../src/daemon/phone-door/wire/shape.ts'
import { untilAsync } from './untilAsync.ts'

export type EntryFrame = Extract<MachineFrame, { kind: 'entry' }>

export type DoorPhone = {
  readonly frames: MachineFrame[]
  readonly heardAt: number[]
  readonly openedAt: () => number | null
  say(frame: Record<string, unknown>): void
  entries(): EntryFrame[]
  sent(holds: (frame: EntryFrame) => boolean): Promise<EntryFrame | undefined>
  hangUp(): void
}

const WAIT_MS = 30_000
const phones: DoorPhone[] = []

export function writePhoneApp(folder: string, index = '<!doctype html><title>the app</title>'): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'index.html'), index)
  writeFileSync(join(folder, 'install.html'), '<!doctype html><title>setup</title>')
}

export function freePort(): Promise<number> {
  return new Promise(done => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => done(port))
    })
  })
}

export const listens = (port: number): Promise<boolean> =>
  new Promise(done => {
    const probe = net.connect(port, '127.0.0.1')
    probe.on('connect', () => {
      probe.destroy()
      done(true)
    })
    probe.on('error', () => done(false))
  })

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const chatsOf = (directory: Directory | undefined): Chat[] => (directory?.profiles ?? []).flatMap(profile => profile.folders.flatMap(folder => folder.chats))

export async function pairedCookie(origin: string, setUp: string, device: string): Promise<string> {
  const code = new URLSearchParams(new URL(setUp === '' ? origin : setUp).hash.slice(1)).get('pair')
  const paired = await fetch(origin + PAIRING_PATH, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ device, code }) })
  return (paired.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

export function doorPhone(origin: string, cookie: string, published?: string): DoorPhone {
  const frames: MachineFrame[] = []
  const heardAt: number[] = []
  let opened: number | null = null
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/door`, published === undefined ? { origin, headers: { Cookie: cookie } } : { origin: published, headers: { Cookie: cookie, Host: new URL(published).host } })
  const waiting: string[] = []
  socket.on('open', () => {
    opened = performance.now()
    for (const data of waiting.splice(0)) socket.send(data)
  })
  socket.on('message', data => {
    const read = readJson(machineFrame, data.toString(), 'frame')
    if (!read.ok) return
    frames.push(read.value)
    heardAt.push(performance.now())
  })
  socket.on('error', () => undefined)
  const entries = (): EntryFrame[] => frames.filter((frame): frame is EntryFrame => frame.kind === 'entry')
  const made: DoorPhone = {
    frames,
    heardAt,
    openedAt: () => opened,
    say(frame) {
      const data = JSON.stringify(frame)
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
      else waiting.push(data)
    },
    entries,
    async sent(holds) {
      await untilAsync(() => entries().some(holds), WAIT_MS, 25)
      return entries().find(holds)
    },
    hangUp: () => socket.terminate(),
  }
  phones.push(made)
  return made
}

export function hangUpEveryPhone(): void {
  for (const made of phones) made.hangUp()
}
