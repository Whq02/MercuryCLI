#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createECDH } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Door, LiveAsk } from '../../src/daemon/phone-door/seam.ts'
import type { MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import type { DeviceId } from '../../src/daemon/phone-door/wire/pairing.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'phone-actions-')))
for (const key of Object.keys(process.env)) if (key.startsWith('MERCURY_')) delete process.env[key]
process.env.HOME = home
process.env.MERCURY_CONFIG_DIR = home

const { sendNotices } = await import('../../src/daemon/phone-door/away/notices.ts')
const { pairPhones } = await import('../../src/daemon/phone-door/away/pairing.ts')
const { doorMachine } = await import('../../src/daemon/phone-door/machine.ts')
const { doorDirectory } = await import('../../src/daemon/phone-door/directory.ts')
const { machineFrame } = await import('../../src/daemon/phone-door/wire/frames.ts')
const { concourseWorkersPath } = await import('../../src/daemon/concourse-workers/store.ts')
const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
const { chatIdOf } = await import('../../src/daemon/phone-door/seam.ts')

let failures = 0
const check = (label: string, ok: boolean) => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ' — inspect the paired phone’s notice settings, directory revision and exact chat action receipt'}`)
}
const dir = daemonDir()
const folder = join(home, 'phone-door')
const ids = ['one', 'two']
const chat = chatIdOf({ profile: 1, session: 'one' })
const other = chatIdOf({ profile: 1, session: 'two' })
const profile = { id: 1, name: 'Home', home, daemonDir: dir, own: true, rpc: undefined as never }
const fixture = (sessionId: string) => ({ schema: 1, sessionId, runnerId: sessionId, workspaceId: home, modelKey: 'claude-opus-5-5', spawnedAt: 1, lastLiveAt: 2, parkedAt: 3, title: sessionId })
const pushTo: string[] = []
const initialFetch = globalThis.fetch
const noop = () => undefined

async function open() {
  let ask: (notice: LiveAsk) => void = noop
  let readMuted: (device: DeviceId) => readonly string[] | undefined = () => undefined
  const machine = doorMachine({
    epoch: () => 'proof.1', offered: () => ({}), firstDirectory: Promise.resolve(), attended: noop,
    directory: () => directory.frame(), muted: device => readMuted(device),
  })
  const directory = doorDirectory({
    folder, profiles: () => [profile], logins: () => [], onLook: noop,
    revs: { begin: () => ({ floor: 0, through: Number.MAX_SAFE_INTEGER }), reserve: async () => null },
    tell: frame => machine.tellEveryPhone(frame),
  })
  const door = {
    folder, localOrigin: 'http://127.0.0.1:4126', hear: machine.hear, cut: machine.cut,
    profile: (id: number) => id === 1 ? profile : null, place: directory.place, chatChanged: directory.chatChanged,
    onAsk: (listener: typeof ask) => { ask = listener },
    phoneMutes: (read: typeof readMuted) => { readMuted = read; return directory.mutesChanged },
    onEnd: noop, route: noop, gate: noop, operatorAct: noop, ownOrigin: () => noop,
    setUpFragment: noop, identifyForwarder: noop, onApproach: noop, paired: noop,
  } as unknown as Door
  sendNotices(door, pairPhones(door, 443))
  directory.start()
  await Promise.resolve()
  const connect = (device: string) => {
    const frames: MachineFrame[] = []
    const socket = Object.assign(new EventEmitter(), {
      OPEN: 1, readyState: 1, close: noop, terminate: noop,
      send(data: string) {
        const read = machineFrame(JSON.parse(data), 'frame')
        if (!read.ok) throw Error(JSON.stringify(read.fault))
        frames.push(read.value)
      },
    })
    machine.take(socket as never, device as DeviceId)
    const send = (message: object) => socket.emit('message', Buffer.from(JSON.stringify(message)), false)
    send({ kind: 'hello', device, wire: 1, life: device })
    return {
      send, frames,
      latest: () => frames.filter(frame => frame.kind === 'directory').at(-1)?.directory,
      mute(op: string, muted: boolean, target = chat) {
        send({ kind: 'set_mute', op, chat: target, muted })
        return frames.filter(frame => frame.kind === 'receipt').findLast(frame => frame.op === op)?.receipt
      },
    }
  }
  return {
    a: connect('a'), b: connect('b'),
    notify: (id: typeof chat) => ask({ chat: id, id: 'ask', expires: null } as LiveAsk),
    close: () => { directory.stop(); machine.close() },
  }
}

try {
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(folder, 'away'), { recursive: true })
  writeFileSync(concourseWorkersPath(dir), JSON.stringify({ version: 1, workers: Object.fromEntries(ids.map(id => [id, fixture(id)])) }))
  const phones = ['a', 'b'].map(device => ({
    device, pairedAt: new Date().toISOString(), origin: 'https://example.test', login: null, digest: '0'.repeat(64),
    push: { endpoint: `https://fcm.googleapis.com/${device}`, keys: { auth: Buffer.alloc(16).toString('base64url'), p256dh: createECDH('prime256v1').generateKeys().toString('base64url') } },
  }))
  writeFileSync(join(folder, 'away', 'phones.json'), JSON.stringify(phones))
  globalThis.fetch = (async (url: string) => { pushTo.push(new URL(url).pathname); return new Response(null, { status: 201 }) }) as typeof fetch
  const first = await open()
  const muted = (phone: typeof first.a) => phone.latest()?.profiles[0]?.folders[0]?.chats.find(row => row.id === chat)?.muted === true
  check('the offer advertises only the action the phone is connected to', first.a.frames.some(frame => frame.kind === 'welcome' && frame.features?.mute === true && !frame.features.archive))
  const before = first.a.latest()?.rev ?? 0
  check('a paired phone receives an acknowledgement for its mute', first.a.mute('set', true)?.to === 'set_mute')
  check('a newer directory marks only that device and exact chat', (first.a.latest()?.rev ?? 0) > before && muted(first.a) && !muted(first.b) && !first.a.latest()?.profiles[0]?.folders[0]?.chats.find(row => row.id === other)?.muted)
  first.notify(chat)
  first.notify(other)
  check('only the selected chat on the muting phone misses a notification', pushTo.join() === '/b,/a,/b')
  first.close()
  const next = await open()
  check('the mute survives a keeper change', muted(next.a) && !muted(next.b))
  check('a missing chat cannot change any settings', next.a.mute('missing', true, '1.gone' as typeof chat)?.to === 'refused')
  check('unmute restores delivery and an old request cannot undo it', next.a.mute('clear', false)?.to === 'set_mute' && next.a.mute('set', true)?.to === 'set_mute' && !muted(next.a))
  pushTo.length = 0
  next.notify(chat)
  check('both phones hear the next ask without resubscribing', pushTo.join() === '/a,/b')
  next.close()
} finally {
  globalThis.fetch = initialFetch
  removeScratch(home)
}
console.log(failures ? `prove-phone-door-actions: ${failures} FAILURE(S)` : 'prove-phone-door-actions: ALL LAWS HOLD')
process.exitCode = failures ? 1 : 0
