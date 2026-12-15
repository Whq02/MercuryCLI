import { mkdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { sleep } from '../../platform/async/sleep.js'
import { startTimeout } from '../../platform/async/timers.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { machineList } from './away/machines.ts'
import { doorDirectory } from './directory.ts'
import type { Judge } from './fence.ts'
import { openListener } from './listener.ts'
import { doorMachine } from './machine.ts'
import { DOOR_HOST } from './place.ts'
import { type Revs, SET_UP_PAGE } from './record.ts'
import { doorRequests } from './requests.ts'
import type { ChatLogs, ChatName, Door, DoorEnd, DoorPart, IdentifyForwarder, Offered, OperatorAct, PhoneLine, PhoneStart, ServedProfile } from './seam.ts'
import type { Login } from './wire/directory.ts'
import type { DeviceId, MachineId } from './wire/pairing.ts'

const FRAME_CAP_BYTES = 16 * 1024 * 1024
const END_WAIT_MS = 3000
const LOGINS_HOLD_MS = 30_000
const FIRST_DIRECTORY_WITHIN_MS = 3000
const NOT_FINISHED = 'A part of the phone’s door did not finish closing.'

type OperatorActAnswer = { readonly done: true; readonly result: unknown } | { readonly done: false; readonly why: string }

export type PhoneDoor = {
  readonly port: number
  readonly localOrigin: string
  setUpAddress(): Promise<string>
  operatorAct(name: string, params: Readonly<Record<string, unknown>>): Promise<OperatorActAnswer>
  end(why: DoorEnd): Promise<readonly string[]>
}

type PhoneDoorNeeds = {
  readonly port: number
  readonly appDir: string | null
  readonly folder: string
  readonly id: string
  readonly revs: Revs
  readonly judge: Judge
  readonly profiles: () => readonly ServedProfile[]
  readonly parts: readonly DoorPart[]
  readonly logins: (profile: ServedProfile) => readonly Login[]
  readonly phoneLine: (chat: ChatName) => PhoneLine
  readonly phoneStart: () => PhoneStart
  readonly paired: (phones: number) => void
  readonly lost: (why: string) => void
  readonly onLook: () => void
}

export async function leftBehindBy(closers: ReadonlyArray<() => string | void | Promise<string | void>>): Promise<readonly string[]> {
  const left = await Promise.all(
    closers.map(close =>
      Promise.race([Promise.resolve().then(close), new Promise<string>(resolve => startTimeout(() => resolve(NOT_FINISHED), END_WAIT_MS).unref())]).catch(error => {
        logForDebugging(`[phone-door] a part did not finish closing: ${errorMessage(error)}`, { level: 'warn' })
        return NOT_FINISHED
      }),
    ),
  )
  return [...new Set(left.filter((sentence): sentence is string => typeof sentence === 'string' && sentence !== ''))]
}

export async function openPhoneDoor(needs: PhoneDoorNeeds): Promise<PhoneDoor> {
  mkdirSync(needs.folder, { recursive: true, mode: 0o700 })
  const { WebSocketServer } = await import('ws')
  const sockets = new WebSocketServer({ noServer: true, maxPayload: FRAME_CAP_BYTES })
  const localOrigin = `http://${DOOR_HOST}:${needs.port}`
  const acts = new Map<string, OperatorAct>()
  const offers: Array<() => Offered> = []
  const enders: Array<(why: DoorEnd) => string | void | Promise<string | void>> = []
  const loginsRead = new Map<number, { readonly at: number; readonly logins: readonly Login[] }>()
  let logs: ChatLogs | null = null
  const readersReady = (): Promise<void> => logs?.ready() ?? Promise.resolve()
  let identify: IdentifyForwarder | undefined
  let setUpFragment: () => string | null | Promise<string | null> = () => null

  const identity = { id: needs.id as MachineId, name: hostname().split('.')[0] || 'This computer' }
  const requests = doorRequests({
    get appDir() { return needs.appDir },
    localOrigin,
    machines: machineList(needs.folder, identity),
  })
  let firstDirectoryReady = (): void => undefined
  let muted: ((device: DeviceId) => readonly string[] | undefined) | undefined
  const machine = doorMachine({
    muted: device => muted?.(device),
    epoch: () => `${needs.id}.${logs?.version ?? '0'}`,
    offered: () => Object.assign({}, ...offers.map(read => read())),
    directory: () => directory.frame(),
    firstDirectory: new Promise<void>(ready => {
      firstDirectoryReady = ready
    }),
    attended: phones => directory.attended(phones),
  })
  const directory = doorDirectory({
    profiles: needs.profiles,
    folder: needs.folder,
    revs: needs.revs,
    logins: profile => {
      if (!profile.own) return needs.logins(profile)
      const held = loginsRead.get(profile.id)
      if (held !== undefined && Date.now() - held.at < LOGINS_HOLD_MS) return held.logins
      const read = { at: Date.now(), logins: needs.logins(profile) }
      loginsRead.set(profile.id, read)
      return read.logins
    },
    tell: frame => machine.tellEveryPhone(frame),
    onLook: needs.onLook,
  })

  const door: Door = {
    machine: identity,
    localOrigin,
    folder: needs.folder,
    hear: (kind, handler) => machine.hear(kind, handler),
    offer: read => void offers.push(read),
    profile: id => needs.profiles().find(profile => profile.id === id) ?? null,
    place: chat => directory.place(chat),
    workspaceOf: folder => directory.workspaceOf(folder),
    onChatLeft: heard => directory.onChatLeft(heard),
    chatLogs(given) {
      logs = given
      directory.chatLogs(given)
    },
    chatChanged: () => directory.chatChanged(),
    onAsksRead: heard => directory.onAsksRead(heard),
    onAsk: heard => directory.onAsk(heard),
    gate: gate => requests.setGate(gate),
    route: (method, path, route) => requests.route(method, path, route),
    onApproach: look => requests.onApproach(look),
    identifyForwarder: read => { identify = read },
    ownOrigin: (origin, admits) => requests.ownOrigin(origin, admits),
    setUpFragment(make) {
      setUpFragment = make
    },
    operatorAct(name, act) {
      if (acts.has(name)) throw new Error(`the phone's door already has an operator act named ${name}`)
      acts.set(name, act)
    },
    cut: device => machine.cut(device),
    phoneLine: chat => needs.phoneLine(chat),
    phoneStart: () => needs.phoneStart(),
    phoneMutes(read) {
      muted = read
      return directory.mutesChanged
    },
    paired: phones => needs.paired(phones),
    onEnd: then => void enders.push(then),
  }
  const listener = await openListener({
    port: needs.port,
    judge: async (port, remotePort) => {
      const judged = await needs.judge(port, remotePort)
      if (!judged.admit || !identify) return judged
      const forwarder = await identify(remotePort)
      return { admit: true, admitted: { ...judged.admitted, forwarder } }
    },
    onRequest: (request, response, admitted) => requests.serve(request, response, admitted),
    onUpgrade: (request, socket, head, admitted) => {
      void requests.admitUpgrade(request, socket, admitted).then(taken => {
        if (taken !== null) sockets.handleUpgrade(request, socket, head, opened => machine.take(opened, taken))
      })
    },
    onLost: why => needs.lost(why),
  })
  try {
    for (const part of needs.parts) part(door)
    directory.start()
    void Promise.race([readersReady(), sleep(FIRST_DIRECTORY_WITHIN_MS)]).then(() => {
      directory.look()
      firstDirectoryReady()
    })
  } catch (error) {
    directory.stop()
    sockets.close()
    await listener.close()
    throw error
  }

  return {
    port: listener.port,
    localOrigin,
    async setUpAddress() {
      const fragment = await setUpFragment()
      return `${localOrigin}/${SET_UP_PAGE}${fragment === null ? '' : `#${fragment}`}`
    },
    async operatorAct(name, params) {
      const act = acts.get(name)
      if (act === undefined) return { done: false, why: `the phone's door has no act named ${name}` }
      try {
        return { done: true, result: await act(params) }
      } catch (error) {
        return { done: false, why: errorMessage(error) }
      }
    },
    async end(why) {
      directory.stop()
      machine.close()
      sockets.close()
      await listener.close()
      return leftBehindBy(enders.map(then => () => then(why)))
    },
  }
}
