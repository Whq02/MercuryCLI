import { homedir } from 'node:os'
import { sleep } from '../../platform/async/sleep.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import { readSessionAsks, readSessionFacts } from '../../engine/connector/seatProjections.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { expandPath } from '../../platform/files/path.js'
import { currentProfileId, listProfiles } from '../../platform/profiles/profiles.js'
import { serviceChildNamed } from '../../tools/engines/project-services/serviceManager.js'
import { readSessionWorkers, updateConcourseWorkers } from '../concourse-workers/concourseWorkers.js'
import { pidFieldsOf } from '../concourse-workers/marks.js'
import { restsWithNothingDue } from '../concourse-workers/windowHold.js'
import { workerPidAlive } from '../concourse-workers/workerIdentity.js'
import { daemonControlRpc, daemonDir } from '../control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../control/protocol.js'
import { awayPart, closePhoneReach } from '../phone-door/away/index.ts'
import { chatPart } from '../phone-door/chat/index.ts'
import { leftBehindBy, openPhoneDoor, type PhoneDoor } from '../phone-door/door.ts'
import { fenceOf } from '../phone-door/fence.ts'
import { loginsOfThisHome } from '../phone-door/logins.ts'
import { otherEndIsNamedHere } from '../phone-door/otherEnd.ts'
import { doorPort, listensAt, phoneSettings } from '../phone-door/place.ts'
import { doorFolderIn, readDoorRecord, servedAppIn, takeApp, writeDoorRecord } from '../phone-door/record.ts'
import type { ChatName, DoorEnd, PhoneLine, ServedProfile } from '../phone-door/seam.ts'
import { thePhoneLetGo, type PhoneLetGo } from './owner.js'
import type { DaemonRunState } from './state.js'

export type PhoneDoorAsk = { readonly do: 'open' | 'close' | 'state' } | { readonly do: 'act'; readonly name: string; readonly params: Readonly<Record<string, unknown>> }
export type PhoneDoorAnswer = { readonly door: PhoneDoorStateV1; readonly result?: unknown } | { readonly refused: string }

export interface PhoneDoorHost {
  ask(request: PhoneDoorAsk): Promise<PhoneDoorAnswer>
  follow(): Promise<void>
  keepsTheDaemon(): boolean
  end(): Promise<void>
}

const PORT_MOVES_WITHIN_MS = 6000
const PORT_POLL_MS = 100
const TRIES_AGAIN_EVERY_MS = 1000
const TRIES_AGAIN_FOR_MS = 90_000
const LOOKS_AT_WHAT_IT_HOLDS_EVERY_MS = 1000
const RESTS_AFTER_LOOKS = 3
const NOT_ON_WINDOWS = 'The phone’s door stays closed on Windows for now: Mercury cannot yet tell there which program is on the other end of a connection.'
const NO_APP_FOLDER = 'Set phone.app in your user settings to the folder of the phone app’s built files, then type /phone again.'
const DOOR_IS_CLOSED = 'The phone’s door is closed: type /phone to open it.'
const NOT_THE_PLANE = 'A newer Mercury daemon serves this home now, and the phone’s door goes with it: type /phone again.'

type Unopened = { readonly why: string; readonly portTaken: boolean }

function profileName(id: number): string {
  const listed = listProfiles()
  const named = 'profiles' in listed ? listed.profiles.find(profile => profile.id === id)?.name : undefined
  return named ?? (id === 1 ? 'mercury' : `mercury${id}`)
}

export function phoneDoorOf(state: DaemonRunState, shutdown: (signal: string) => void): PhoneDoorHost {
  return (state.phoneDoor ??= phoneDoorHost(state, (why, sessions) => thePhoneLetGo(state, { shutdown }, why, sessions)))
}

function phoneDoorHost(state: DaemonRunState, letGo: (why: PhoneLetGo, sessions: readonly string[]) => Promise<void>): PhoneDoorHost {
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
  let again: ReturnType<typeof startTimeout> | null = null
  let triesUntil = 0
  let paired = 0
  let looking: ReturnType<typeof startInterval> | null = null
  const held = new Map<string, { rested: number }>()
  const linesInFlight = new Map<string, number>()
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

  const rest = (): void => {
    if (again !== null) stopTimeout(again)
    again = null
  }

  const mark = (session: string, holds: boolean): void => {
    try {
      updateConcourseWorkers(workers => {
        const rec = Object.values(workers).find(found => found.sessionId === session && found.endedAt === undefined)
        if (rec === undefined) return
        if (holds) rec.phoneHold = { pid: process.pid, ...pidFieldsOf(process.pid), at: Date.now() }
        else if (rec.phoneHold?.pid === process.pid) delete rec.phoneHold
      })
    } catch (error) {
      say(`the phone’s hold on session ${session} was not ${holds ? 'written' : 'taken off'} its record: ${errorMessage(error)}`)
    }
  }

  type Seen = 'works' | 'rests' | 'gone' | PhoneLetGo

  const seenOf = (session: string): Seen => {
    const rec = Object.values(readSessionWorkers()).find(found => found.sessionId === session && found.endedAt === undefined)
    if (rec === undefined || rec.phoneHold === undefined || rec.phoneHold.pid !== process.pid) return 'gone'
    if (rec.phoneHold.letGo !== undefined) return rec.phoneHold.letGo
    if (rec.parkedAt !== undefined || rec.stoppedAt !== undefined || (rec.crash?.respawning !== true && !workerPidAlive(rec))) return 'rests'
    return restsWithNothingDue(rec, readSessionFacts(session), readSessionAsks(session)?.asks.length ?? 0) ? 'rests' : 'works'
  }

  const letAllGo = async (why: PhoneLetGo, sessions: readonly string[] = [...held.keys()]): Promise<void> => {
    for (const session of sessions) {
      held.delete(session)
      mark(session, false)
    }
    if (held.size === 0 && looking !== null) {
      stopInterval(looking)
      looking = null
    }
    try {
      await letGo(why, sessions)
    } catch (error) {
      say(`what the phone no longer holds was not settled: ${errorMessage(error)}`)
    }
  }

  const letGoElsewhere = (why: Exclude<PhoneLetGo, 'idle'>): void => {
    try {
      if (!Object.values(readSessionWorkers()).some(rec => rec.phoneHold !== undefined && rec.phoneHold.pid !== process.pid && rec.phoneHold.letGo === undefined)) return
      updateConcourseWorkers(workers => {
        for (const rec of Object.values(workers)) {
          if (rec.phoneHold !== undefined && rec.phoneHold.pid !== process.pid && rec.phoneHold.letGo === undefined) rec.phoneHold.letGo = why
        }
      })
    } catch (error) {
      say(`the daemons that hold other sessions for the phone were not told to let them go: ${errorMessage(error)}`)
    }
  }

  const lookAtWhatItHolds = (): Promise<void> =>
    inTurn(async () => {
      const ends = new Map<PhoneLetGo, string[]>()
      for (const [session, looks] of held) {
        const seen = seenOf(session)
        if (seen === 'gone') {
          held.delete(session)
          continue
        }
        looks.rested = seen === 'rests' ? looks.rested + 1 : 0
        const why = seen === 'works' ? null : seen === 'rests' ? (looks.rested >= RESTS_AFTER_LOOKS ? 'idle' : null) : seen
        if (why !== null) ends.set(why, [...(ends.get(why) ?? []), session])
      }
      for (const [why, sessions] of ends) await letAllGo(why, sessions)
      if (held.size === 0 && looking !== null) {
        stopInterval(looking)
        looking = null
      }
    })

  const phoneLine = (chat: ChatName): PhoneLine => {
    const session = chat.session
    let open = chat.profile === profile.id
    if (open) {
      linesInFlight.set(session, (linesInFlight.get(session) ?? 0) + 1)
      if (!held.has(session)) mark(session, true)
    }
    const settle = (taken: boolean): void => {
      if (!open) return
      open = false
      const others = (linesInFlight.get(session) ?? 1) - 1
      if (others > 0) linesInFlight.set(session, others)
      else linesInFlight.delete(session)
      if (taken) {
        held.set(session, { rested: 0 })
        looking ??= startInterval(() => void lookAtWhatItHolds(), LOOKS_AT_WHAT_IT_HOLDS_EVERY_MS)
        looking.unref?.()
      } else if (others === 0 && !held.has(session)) {
        mark(session, false)
      }
    }
    return { taken: () => settle(true), dropped: () => settle(false) }
  }

  const phonesPaired = (phones: number): void => {
    const were = paired
    paired = phones
    if (were === 0 || phones > 0) return
    letGoElsewhere('unpaired')
    void inTurn(() => letAllGo('unpaired'))
  }

  const servesThePlane = (): boolean => state.planeServedByOther === null && !state.shuttingDown && !ended
  const openAt = (opened: PhoneDoor): Extract<PhoneDoorStateV1, { state: 'open' }> => ({ state: 'open', address: opened.localOrigin, appTakenAt: readDoorRecord(folder)?.appTakenAt ?? null })
  const standing = (): PhoneDoorStateV1 => (door === null ? { state: 'closed' } : openAt(door))

  const start = async (): Promise<Unopened | null> => {
    if (door !== null) return null
    if (!otherEndIsNamedHere()) return { why: NOT_ON_WINDOWS, portTaken: false }
    const port = doorPort()
    try {
      const record = readDoorRecord(folder) ?? writeDoorRecord(folder, {})
      door = await openPhoneDoor({ port, appDir: servedAppIn(folder), folder, id: record.id, judge, profile, profileName: profileName(profile.id), parts: [chatPart, awayPart], logins: loginsOfThisHome, phoneLine, paired: phonesPaired })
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

  const reachGone = (): Promise<readonly string[]> => leftBehindBy([() => closePhoneReach(folder)])

  const follow = (): Promise<void> =>
    inTurn(async () => {
      rest()
      if (!servesThePlane()) {
        triesUntil = 0
        if (door === null) return
        say('the phone’s door is closed here: another daemon serves this home now and holds it')
        for (const sentence of await stop('daemon-leaves')) say(sentence)
        return
      }
      if (door !== null) return
      let on = false
      try {
        on = readDoorRecord(folder)?.on === true
      } catch (error) {
        say(`the phone’s door stays closed: ${errorMessage(error)}`)
        return
      }
      if (!on) {
        for (const sentence of await reachGone()) say(sentence)
        return
      }
      const unopened = await start()
      if (unopened === null) {
        triesUntil = 0
        say(`the phone’s door is open on port ${doorPort()}`)
        return
      }
      if (triesUntil === 0) triesUntil = Date.now() + TRIES_AGAIN_FOR_MS
      if (!unopened.portTaken || Date.now() >= triesUntil) {
        triesUntil = 0
        say(`the phone’s door is on and could not open: ${unopened.why}`)
        return
      }
      say(`the phone’s door is on and not open yet: ${unopened.why}`)
      again = startTimeout(() => void follow(), TRIES_AGAIN_EVERY_MS)
      again.unref?.()
    })

  const open = async (): Promise<PhoneDoorAnswer> => {
    if (!otherEndIsNamedHere()) return { refused: NOT_ON_WINDOWS }
    if (!servesThePlane()) return { refused: NOT_THE_PLANE }
    const from = phoneSettings().app?.trim() ?? ''
    if (from === '') return { refused: NO_APP_FOLDER }
    try {
      const unfit = takeApp(folder, expandPath(from, homedir()))
      if (unfit !== null) return { refused: unfit }
      writeDoorRecord(folder, { appTakenAt: new Date().toISOString() })
    } catch (error) {
      return { refused: `The phone app’s files could not be copied from ${from}: ${errorMessage(error)}.` }
    }
    rest()
    triesUntil = 0
    let unopened = await start()
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; unopened?.portTaken === true && state.handover !== null && Date.now() < until; unopened = await start()) await sleep(PORT_POLL_MS)
    if (unopened !== null || door === null) return { refused: unopened?.why ?? DOOR_IS_CLOSED }
    writeDoorRecord(folder, { on: true })
    return { door: { ...openAt(door), setUp: await door.setUpAddress() } }
  }

  const close = async (): Promise<PhoneDoorAnswer> => {
    rest()
    triesUntil = 0
    const port = doorPort()
    const record = readDoorRecord(folder)
    const heldHere = door !== null
    const heldElsewhere = !heldHere && record?.on === true && (await listensAt(port))
    if (record?.on === true) writeDoorRecord(folder, { on: false })
    const ended = await stop('off')
    paired = 0
    letGoElsewhere('door-closed')
    await letAllGo('door-closed')
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; heldElsewhere && Date.now() < until && (await listensAt(port)); ) await sleep(PORT_POLL_MS)
    if (heldElsewhere && (await listensAt(port))) return { refused: `The phone’s door is turned off, and something still listens on port ${port}: an earlier Mercury daemon of this home closes it within moments, anything else is another program’s.` }
    const leftBehind = heldHere ? ended : await reachGone()
    return { door: leftBehind.length === 0 ? { state: 'closed' } : { state: 'closed', leftBehind } }
  }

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
    follow,
    keepsTheDaemon: () => door !== null && paired > 0,
    end: () => {
      ended = true
      rest()
      if (looking !== null) stopInterval(looking)
      looking = null
      return inTurn(async () => {
        for (const sentence of await stop('daemon-leaves')) say(sentence)
      })
    },
  }
}
