import net from 'node:net'
import { homedir } from 'node:os'
import { sleep } from '../../platform/async/sleep.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { expandPath } from '../../platform/files/path.js'
import { currentProfileId, listProfiles } from '../../platform/profiles/profiles.js'
import { getSettingsFilePathForSource, readSettingsFileUncached } from '../../platform/settings/settings.js'
import { serviceChildNamed } from '../../tools/engines/project-services/serviceManager.js'
import { daemonControlRpc, daemonDir } from '../control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../control/protocol.js'
import { awayPart } from '../phone-door/away/index.ts'
import { chatPart } from '../phone-door/chat/index.ts'
import { openPhoneDoor, type PhoneDoor } from '../phone-door/door.ts'
import { fenceOf } from '../phone-door/fence.ts'
import { DOOR_HOST, PHONE_DOOR_PORT } from '../phone-door/listener.ts'
import { otherEndIsNamedHere } from '../phone-door/otherEnd.ts'
import { doorFolderIn, readDoorRecord, servedAppIn, takeApp, writeDoorRecord } from '../phone-door/record.ts'
import type { DoorEnd, ServedProfile } from '../phone-door/seam.ts'
import type { DaemonRunState } from './state.js'

export type PhoneDoorAsk = { readonly do: 'open' | 'close' | 'state' } | { readonly do: 'act'; readonly name: string; readonly params: Readonly<Record<string, unknown>> }
export type PhoneDoorAnswer = { readonly door: PhoneDoorStateV1; readonly result?: unknown } | { readonly refused: string }

export interface PhoneDoorHost {
  ask(request: PhoneDoorAsk): Promise<PhoneDoorAnswer>
  end(): Promise<void>
}

const KEEP_EVERY_MS = 1000
const PORT_MOVES_WITHIN_MS = 6000
const PORT_POLL_MS = 100
const NOT_ON_WINDOWS = 'The phone’s door stays closed on Windows for now: Mercury cannot yet tell there which program is on the other end of a connection.'
const NO_APP_FOLDER = 'Set phone.app in your user settings to the folder of the phone app’s built files, then type /phone again.'
const DOOR_IS_CLOSED = 'The phone’s door is closed: type /phone to open it.'

type Unopened = { readonly why: string; readonly portTaken: boolean }

function phoneSettings(): { readonly app?: string; readonly port?: number } {
  const path = getSettingsFilePathForSource('userSettings')
  return (path === undefined ? null : readSettingsFileUncached(path).settings)?.phone ?? {}
}

function profileName(id: number): string {
  const listed = listProfiles()
  const named = 'profiles' in listed ? listed.profiles.find(profile => profile.id === id)?.name : undefined
  return named ?? (id === 1 ? 'mercury' : `mercury${id}`)
}

const listens = (port: number): Promise<boolean> =>
  new Promise(resolve => {
    const probe = net.connect(port, DOOR_HOST)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })

export function phoneDoorHost(state: DaemonRunState): PhoneDoorHost {
  const folder = doorFolderIn(daemonDir())
  const profile: ServedProfile = { id: currentProfileId(), home: getMercuryHome(), daemonDir: daemonDir(), rpc: daemonControlRpc }
  const judge = fenceOf({
    runnerOf: pid => {
      const short = state.roster?.runnerOf(pid)
      return short === undefined ? undefined : { short, session: state.roster?.sessionOfRunner(short) }
    },
    serviceOf: serviceChildNamed,
  })
  let door: PhoneDoor | null = null
  let ended = false
  let said = ''
  let turn: Promise<unknown> = Promise.resolve()

  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = turn.then(run, run)
    turn = next.catch(() => undefined)
    return next
  }

  const say = (line: string): void => {
    if (line === said) return
    said = line
    console.error(`[daemon] ${line}`)
  }

  const servesThePlane = (): boolean => state.planeServedByOther === null && !state.shuttingDown && !ended
  const portNow = (): number => phoneSettings().port ?? PHONE_DOOR_PORT
  const openAt = (opened: PhoneDoor): Extract<PhoneDoorStateV1, { state: 'open' }> => ({ state: 'open', address: opened.localOrigin, appTakenAt: readDoorRecord(folder)?.appTakenAt ?? null })
  const standing = (): PhoneDoorStateV1 => (door === null ? { state: 'closed' } : openAt(door))

  const start = async (): Promise<Unopened | null> => {
    if (door !== null) return null
    if (!otherEndIsNamedHere()) return { why: NOT_ON_WINDOWS, portTaken: false }
    const port = portNow()
    try {
      const record = readDoorRecord(folder) ?? writeDoorRecord(folder, {})
      door = await openPhoneDoor({ port, appDir: servedAppIn(folder), folder, id: record.id, judge, profile, profileName: profileName(profile.id), parts: [chatPart, awayPart] })
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') return { why: `The phone’s door could not open: ${errorMessage(error)}.`, portTaken: false }
      return { why: `Port ${port} on this computer is taken by another program, so the phone’s door could not open there: end that program or set phone.port in your user settings, then type /phone again.`, portTaken: true }
    }
  }

  const stop = async (why: DoorEnd): Promise<readonly string[]> => {
    const was = door
    door = null
    return was === null ? [] : was.end(why)
  }

  const keep = (): Promise<void> =>
    inTurn(async () => {
      let on = false
      try {
        on = readDoorRecord(folder)?.on === true
      } catch (error) {
        say(`the phone's door stays as it is: ${errorMessage(error)}`)
        return
      }
      if (door !== null && !(on && servesThePlane())) {
        say(on ? 'the phone’s door is closed here: another daemon serves this home now and holds it' : 'the phone’s door is closed: it was turned off')
        for (const sentence of await stop(on ? 'daemon-leaves' : 'off')) say(sentence)
        return
      }
      if (door !== null || !on || !servesThePlane()) return
      const unopened = await start()
      say(unopened === null ? `the phone's door is open on port ${portNow()}` : `the phone's door is on and not open yet: ${unopened.why}`)
    })

  const open = async (): Promise<PhoneDoorAnswer> => {
    if (!otherEndIsNamedHere()) return { refused: NOT_ON_WINDOWS }
    const from = phoneSettings().app?.trim() ?? ''
    if (from === '') return { refused: NO_APP_FOLDER }
    try {
      const unfit = takeApp(folder, expandPath(from, homedir()))
      if (unfit !== null) return { refused: unfit }
      writeDoorRecord(folder, { appTakenAt: new Date().toISOString() })
    } catch (error) {
      return { refused: `The phone app’s files could not be copied from ${from}: ${errorMessage(error)}.` }
    }
    let unopened = await start()
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; unopened?.portTaken === true && state.handover !== null && Date.now() < until; unopened = await start()) await sleep(PORT_POLL_MS)
    if (unopened !== null || door === null) return { refused: unopened?.why ?? DOOR_IS_CLOSED }
    writeDoorRecord(folder, { on: true })
    return { door: { ...openAt(door), setUp: await door.setUpAddress() } }
  }

  const close = async (): Promise<PhoneDoorAnswer> => {
    const port = portNow()
    const held = door !== null || (readDoorRecord(folder)?.on === true && (await listens(port)))
    if (readDoorRecord(folder) !== null) writeDoorRecord(folder, { on: false })
    const leftBehind = await stop('off')
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; held && Date.now() < until && (await listens(port)); ) await sleep(PORT_POLL_MS)
    return !held || !(await listens(port)) ? { door: leftBehind.length === 0 ? { state: 'closed' } : { state: 'closed', leftBehind } } : { refused: `The phone’s door is turned off, and something still listens on port ${port}: an earlier Mercury daemon of this home closes it within moments, anything else is another program’s.` }
  }

  const beat = startInterval(() => void keep(), KEEP_EVERY_MS)
  beat.unref?.()
  void keep()

  return {
    ask: request =>
      inTurn(async (): Promise<PhoneDoorAnswer> => {
        switch (request.do) {
          case 'open':
            return open()
          case 'close':
            return close()
          case 'state':
            return { door: standing() }
          case 'act': {
            if (door === null) return { refused: DOOR_IS_CLOSED }
            const answer = await door.operatorAct(request.name, request.params)
            return answer.done ? { door: standing(), result: answer.result } : { refused: answer.why }
          }
        }
      }),
    end: () => {
      ended = true
      stopInterval(beat)
      return inTurn(async () => {
        for (const sentence of await stop('daemon-leaves')) say(sentence)
      })
    },
  }
}
