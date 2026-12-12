import { homedir } from 'node:os'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { expandPath } from '../../platform/files/path.js'
import { currentProfileId, listProfiles } from '../../platform/profiles/profiles.js'
import { getSettingsFilePathForSource, readSettingsFileUncached } from '../../platform/settings/settings.js'
import { serviceChildNamed } from '../../tools/engines/project-services/serviceManager.js'
import { daemonControlRpc, daemonDir } from '../control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../control/protocol.js'
import { openPhoneDoor, type PhoneDoor } from '../phone-door/door.ts'
import { fenceOf } from '../phone-door/fence.ts'
import { PHONE_DOOR_PORT } from '../phone-door/listener.ts'
import { otherEndIsNamedHere } from '../phone-door/otherEnd.ts'
import { doorFolderIn, readDoorRecord, servedAppIn, takeApp, writeDoorRecord } from '../phone-door/record.ts'
import type { DoorEnd, ServedProfile } from '../phone-door/seam.ts'
import type { DaemonRunState } from './state.js'

export type PhoneDoorAsk = { readonly do: 'open' | 'close' | 'state' } | { readonly do: 'act'; readonly name: string; readonly params: Readonly<Record<string, unknown>> }
export type PhoneDoorAnswer = { readonly door: PhoneDoorStateV1; readonly result?: unknown } | { readonly refused: string }

export interface PhoneDoorHost {
  reopen(): Promise<void>
  ask(request: PhoneDoorAsk): Promise<PhoneDoorAnswer>
  end(): Promise<void>
}

const NOT_ON_WINDOWS = 'The phone’s door stays closed on Windows for now: Mercury cannot yet tell there which program is on the other end of a connection.'
const NO_APP_FOLDER = 'Set phone.app in your user settings to the folder of the phone app’s built files, then type /phone again.'
const DOOR_IS_CLOSED = 'The phone’s door is closed: type /phone to open it.'

function phoneSettings(): { readonly app?: string; readonly port?: number } {
  const path = getSettingsFilePathForSource('userSettings')
  return (path === undefined ? null : readSettingsFileUncached(path).settings)?.phone ?? {}
}

function profileName(id: number): string {
  const listed = listProfiles()
  const named = 'profiles' in listed ? listed.profiles.find(profile => profile.id === id)?.name : undefined
  return named ?? (id === 1 ? 'mercury' : `mercury${id}`)
}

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
  let turn: Promise<unknown> = Promise.resolve()

  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = turn.then(run, run)
    turn = next.catch(() => undefined)
    return next
  }

  const openAt = (opened: PhoneDoor): Extract<PhoneDoorStateV1, { state: 'open' }> => ({ state: 'open', address: opened.localOrigin, appTakenAt: readDoorRecord(folder)?.appTakenAt ?? null })
  const standing = (): PhoneDoorStateV1 => (door === null ? { state: 'closed' } : openAt(door))

  const start = async (): Promise<string | null> => {
    if (door !== null) return null
    if (!otherEndIsNamedHere()) return NOT_ON_WINDOWS
    const port = phoneSettings().port ?? PHONE_DOOR_PORT
    try {
      const record = readDoorRecord(folder) ?? writeDoorRecord(folder, {})
      door = await openPhoneDoor({ port, appDir: servedAppIn(folder), folder, id: record.id, judge, profile, profileName: profileName(profile.id), parts: [] })
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return `Port ${port} on this computer is taken by another program, so the phone’s door could not open there: end that program or set phone.port in your user settings, then type /phone again.`
      return `The phone’s door could not open: ${errorMessage(error)}.`
    }
  }

  const stop = async (why: DoorEnd): Promise<void> => {
    const was = door
    door = null
    await was?.end(why)
  }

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
    const unopened = await start()
    if (unopened !== null || door === null) return { refused: unopened ?? DOOR_IS_CLOSED }
    writeDoorRecord(folder, { on: true })
    return { door: { ...openAt(door), setUp: door.setUpAddress() } }
  }

  return {
    reopen: () =>
      inTurn(async () => {
        let on = false
        try {
          on = readDoorRecord(folder)?.on === true
        } catch (error) {
          console.error(`[daemon] the phone's door stays closed: ${errorMessage(error)}`)
        }
        if (!on) return
        const unopened = await start()
        console.error(unopened === null ? `[daemon] the phone's door is open again at ${door?.localOrigin}` : `[daemon] the phone's door was on and did not open again: ${unopened}`)
      }),
    ask: request =>
      inTurn(async (): Promise<PhoneDoorAnswer> => {
        switch (request.do) {
          case 'open':
            return open()
          case 'close':
            if (readDoorRecord(folder) !== null) writeDoorRecord(folder, { on: false })
            await stop('off')
            return { door: standing() }
          case 'state':
            return { door: standing() }
          case 'act': {
            if (door === null) return { refused: DOOR_IS_CLOSED }
            const answer = await door.operatorAct(request.name, request.params)
            return answer.done ? { door: standing(), result: answer.result } : { refused: answer.why }
          }
        }
      }),
    end: () => inTurn(() => stop('daemon-leaves')),
  }
}
