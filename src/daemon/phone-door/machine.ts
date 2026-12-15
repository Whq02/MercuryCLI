import type { WebSocket } from 'ws'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { Connection, Hear, Heard, HeardKind, Offered, PhoneIdentity } from './seam.ts'
import { type MachineFrame, phoneFrame, WIRE } from './wire/frames.ts'
import type { DeviceId } from './wire/pairing.ts'
import { faultText, readJson } from './wire/shape.ts'

const OUT_OF_TURN = 1002
const UNREADABLE = 1003
const NOT_THIS_PHONE = 1008
const FAILED = 1011
const REASON_BYTES = 123
const NO_VOICE_PART = 'This computer takes no recordings from the phone.'

type Greeted = {
  readonly connection: Connection
  readonly closers: Array<() => void>
}

type Phone = {
  readonly socket: WebSocket
  readonly paired: DeviceId | null
  readonly helloDevice: DeviceId | null
  greeted: Greeted | null
  directed: boolean
  ofAnotherWire: boolean
}

type MachineNeeds = {
  readonly epoch: () => string
  readonly offered: () => Offered
  readonly directory: () => MachineFrame
  readonly muted: (device: DeviceId) => readonly string[] | undefined
  readonly firstDirectory: Promise<void>
  readonly attended: (phones: number) => void
}

export type Machine = {
  hear<K extends HeardKind>(kind: K, handler: Hear<K>): void
  take(socket: WebSocket, identity: PhoneIdentity): void
  tellEveryPhone(frame: MachineFrame): void
  cut(device: DeviceId): void
  close(): void
}

function isOfKind<K extends HeardKind>(frame: Heard, kind: K): frame is Heard<K> {
  return frame.kind === kind
}

function reasonOf(words: string): string {
  let reason = words
  while (Buffer.byteLength(reason) > REASON_BYTES) reason = reason.slice(0, -1)
  return reason
}

export function doorMachine(needs: MachineNeeds): Machine {
  const phones = new Set<Phone>()
  const handlers = new Map<HeardKind, (from: Connection, frame: Heard) => void>()
  let directoryOut = false

  const forPhone = (phone: Phone, frame: MachineFrame): MachineFrame => {
    if (frame.kind !== 'directory' || phone.paired === null) return frame
    const ids = needs.muted(phone.paired)
    if (!ids?.length) return frame
    const muted = new Set(ids)
    const profiles = frame.directory.profiles.map(profile => ({
      ...profile,
      folders: profile.folders.map(folder => ({
        ...folder,
        chats: folder.chats.map(chat => muted.has(chat.id) ? { ...chat, muted: true } : chat),
      })),
    }))
    return { kind: 'directory', directory: { ...frame.directory, profiles } }
  }

  const inItsOwnName = (phone: Phone, frame: MachineFrame): MachineFrame => {
    const { paired, helloDevice } = phone
    if (frame.kind !== 'entry' || paired === null || helloDevice === null || helloDevice === paired) return frame
    const { entry } = frame
    const itself = { kind: 'phone', device: helloDevice } as const
    if ((entry.is === 'queued' || entry.is === 'prompt') && entry.prompt.origin?.kind === 'phone' && entry.prompt.origin.device === paired) {
      return { ...frame, entry: { ...entry, prompt: { ...entry.prompt, origin: itself } } }
    }
    if (entry.is === 'settled' && entry.by.kind === 'phone' && entry.by.device === paired) return { ...frame, entry: { ...entry, by: itself } }
    return frame
  }

  const direct = (phone: Phone): void => {
    phone.directed = true
    tell(phone, forPhone(phone, needs.directory()))
  }

  void needs.firstDirectory.then(() => {
    directoryOut = true
    for (const phone of phones) if (phone.greeted !== null && !phone.directed) direct(phone)
  })

  const greetedPhones = (): number => [...phones].filter(phone => phone.greeted !== null).length

  const leave = (phone: Phone): void => {
    const greeted = phone.greeted
    if (greeted === null) return
    phone.greeted = null
    for (const closer of greeted.closers.splice(0)) {
      try {
        closer()
      } catch (error) {
        logForDebugging(`[phone-door] a part failed as a phone left: ${errorMessage(error)}`, { level: 'warn' })
      }
    }
    needs.attended(greetedPhones())
  }

  const drop = (phone: Phone): void => {
    phones.delete(phone)
    leave(phone)
    phone.socket.terminate()
  }

  const tell = (phone: Phone, frame: MachineFrame): void => {
    if (phone.socket.readyState === phone.socket.OPEN) phone.socket.send(JSON.stringify(inItsOwnName(phone, frame)))
  }

  const greet = (phone: Phone, helloDevice: DeviceId, life: string): void => {
    if (phone.helloDevice !== null && phone.helloDevice !== helloDevice) {
      phone.socket.close(NOT_THIS_PHONE, 'this phone is paired as another device')
      return
    }
    const device = phone.paired ?? helloDevice
    for (const earlier of [...phones]) {
      if (earlier !== phone && earlier.greeted?.connection.life === life) drop(earlier)
    }
    if (phone.greeted === null || phone.greeted.connection.device !== device || phone.greeted.connection.life !== life) {
      leave(phone)
      needs.attended(greetedPhones() + 1)
      const closers: Array<() => void> = []
      phone.greeted = {
        closers,
        connection: {
          device,
          life,
          tell: frame => tell(phone, frame),
          backlog: () => phone.socket.bufferedAmount,
          refuse: words => phone.socket.close(UNREADABLE, reasonOf(words)),
          onClose: then => {
            if (phone.greeted?.closers === closers) closers.push(then)
            else then()
          },
        },
      }
    }
    const archive = handlers.has('archive')
    const mute = handlers.has('set_mute') && phone.paired !== null
    const features = { ...(archive || mute ? { archive, mute } : {}), ...needs.offered() }
    tell(phone, { kind: 'welcome', wire: WIRE, epoch: needs.epoch(), ...(Object.keys(features).length > 0 ? { features } : {}) })
    if (directoryOut) direct(phone)
  }

  const unheard = (connection: Connection, frame: Heard): void => {
    if (frame.kind === 'watch' || frame.kind === 'earlier') connection.tell({ kind: 'gone', chat: frame.chat })
    else if (frame.kind === 'transcribe' || frame.kind === 'cancel') connection.tell({ kind: 'receipt', op: frame.op, receipt: { to: 'not_transcribed', why: frame.kind === 'cancel' ? 'cancelled' : 'unsupported', words: NO_VOICE_PART } })
    else if (frame.kind !== 'unwatch') connection.tell({ kind: 'receipt', op: frame.op, receipt: { to: 'refused', why: frame.kind === 'start' ? 'no_such_folder' : 'no_such_chat' } })
  }

  const greetAnotherWire = (phone: Phone): void => {
    leave(phone)
    phone.ofAnotherWire = true
    tell(phone, { kind: 'welcome', wire: WIRE, epoch: needs.epoch() })
  }

  const heard = (phone: Phone, data: string): void => {
    if (!phones.has(phone) || phone.ofAnotherWire) return
    const read = readJson(phoneFrame, data, 'frame')
    if (!read.ok) {
      phone.socket.close(UNREADABLE, reasonOf(faultText(read.fault)))
      return
    }
    const frame = read.value
    if (frame.kind === 'hello') return frame.wire === WIRE ? greet(phone, frame.device, frame.life) : greetAnotherWire(phone)
    if (frame.kind === 'ping') return tell(phone, { kind: 'pong', n: frame.n, at: new Date().toISOString() })
    const connection = phone.greeted?.connection
    if (connection === undefined) {
      phone.socket.close(OUT_OF_TURN, 'hello comes first')
      return
    }
    try {
      const handler = handlers.get(frame.kind)
      if (handler === undefined) unheard(connection, frame)
      else handler(connection, frame)
    } catch (error) {
      logForDebugging(`[phone-door] the handler of ${frame.kind} failed: ${errorMessage(error)}`, { level: 'error' })
      phone.socket.close(FAILED, reasonOf(`the door failed on ${frame.kind}`))
    }
  }

  return {
    hear(kind, handler) {
      if (handlers.has(kind)) throw new Error(`the phone's door already has a handler for ${kind}`)
      handlers.set(kind, (from, frame) => {
        if (isOfKind(frame, kind)) handler(from, frame)
      })
    },
    take(socket, { paired, helloDevice = paired }) {
      const phone: Phone = { socket, paired, helloDevice, greeted: null, directed: false, ofAnotherWire: false }
      phones.add(phone)
      socket.on('message', (data, isBinary) => {
        if (isBinary) socket.close(UNREADABLE, 'the door reads text frames')
        else heard(phone, data.toString())
      })
      socket.on('error', () => socket.terminate())
      socket.on('close', () => {
        phones.delete(phone)
        leave(phone)
      })
    },
    tellEveryPhone(frame) {
      const data = JSON.stringify(frame)
      for (const phone of phones) {
        if (phone.greeted === null || !phone.directed || phone.socket.readyState !== phone.socket.OPEN) continue
        const personal = inItsOwnName(phone, forPhone(phone, frame))
        phone.socket.send(personal === frame ? data : JSON.stringify(personal))
      }
    },
    cut(device) {
      for (const phone of [...phones]) {
        if (phone.paired === device || phone.greeted?.connection.device === device) drop(phone)
      }
    },
    close() {
      for (const phone of [...phones]) drop(phone)
    },
  }
}
