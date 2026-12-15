import { readFileSync } from 'node:fs'
import net from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { expandPath } from '../../platform/files/path.js'
import { currentProfileId, familyHomes } from '../../platform/profiles/profiles.js'
import { subscribeStorageFile } from '../../sessions/transcripts/fileWatch.js'
import { sanitizeLabel } from '../../screen/concourse-model/olderChats.js'
import { serviceChildNamed } from '../../tools/engines/project-services/serviceManager.js'
import { readSessionWorkers, updateConcourseWorkers } from '../concourse-workers/concourseWorkers.js'
import { pidFieldsOf } from '../concourse-workers/marks.js'
import type { ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { sessionRests } from '../concourse-workers/windowHold.js'
import { workerPidAlive } from '../concourse-workers/workerIdentity.js'
import { daemonControlRpc, daemonDir, ownControlSockPath } from '../control/controlSocket.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { MERCURY_DAEMON_PROTO, type PhoneDoorStateV1, type PhoneReachLackV1 } from '../control/protocol.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { awayPart, closePhoneReach, unpairIn } from '../phone-door/away/index.ts'
import { chatPart, linesBornWith } from '../phone-door/chat/index.ts'
import { chatTitleOf } from '../phone-door/directory.ts'
import { leftBehindBy, openPhoneDoor, type PhoneDoor } from '../phone-door/door.ts'
import { fenceOf } from '../phone-door/fence.ts'
import { type HoldSeen, phoneHolds } from '../phone-door/hold.ts'
import type { KeeperEpoch } from '../phone-door/keeperDispatch.js'
import { type PortKeeper, stillOpenWords, whoKeepsThePort } from '../phone-door/keeper.ts'
import { keepLoginsOfThisHome, loginsOf } from '../phone-door/logins.ts'
import { doorPortOf, listensAt, phoneSettings, selectedPhoneApp } from '../phone-door/place.ts'
import { agreedOn, type DoorHost, type DoorRecord, doorRecordPath, familyDoorFolder, familyDoorLock, familyRevs, familyWithoutThisHome, type HeldDoorLock, notOnTheListWords, OPENING_ELSEWHERE, readDoorRecord, recoverApp, servedAppIn, takeApp, underFamilyDoorLock, writeDoorRecord } from '../phone-door/record.ts'
import type { ChatName, DoorEnd, PhoneLine, PhoneStart, ServedProfile } from '../phone-door/seam.ts'
import { aimedAt, atMostAtOnce } from '../phone-door/turns.ts'
import { voicePart } from '../phone-door/voice.ts'
import { forgetPublishedUsage, notePublishedUsage } from '../phone-door/usage.ts'
import { onSeatFactsPublished } from '../session-seat/facts.js'
import { onSignInReadsRefreshed } from '../session-seat/signInView.js'
import { thePhoneLetGo, type PhoneLetGo, type Stopped } from './owner.js'
import type { DaemonRunState } from './state.js'

export type PhoneDoorAsk =
  | { readonly do: 'open'; readonly agreed: boolean; readonly app?: string; readonly port?: number }
  | { readonly do: 'state'; readonly look?: boolean }
  | { readonly do: 'close' | 'pair' }
  | { readonly do: 'unpair'; readonly device: string }
  | { readonly do: 'act'; readonly name: string; readonly params: Readonly<Record<string, unknown>> }
export type PhoneDoorAnswer = { readonly door: PhoneDoorStateV1; readonly result?: unknown } | { readonly refused: string; readonly elsewhere?: DoorHost }

export interface PhoneDoorHost {
  ask(request: PhoneDoorAsk): Promise<PhoneDoorAnswer>
  follow(): Promise<void>
  standby(): Promise<void>
  siblingLine(session: string, keeper: KeeperEpoch): PhoneLine
  keepsTheDaemon(): boolean
  end(): Promise<void>
}

const PORT_MOVES_WITHIN_MS = 6000
const PORT_POLL_MS = 100
const TRIES_AGAIN_EVERY_MS = 1000
const FAMILY_TOLD_WITHIN_MS = 3000
const LOGINS_KEPT_EVERY_MS = 30_000
const OF_THIS_VERSION = { oneSwitch: true, family: true } as const
const TRIES_AGAIN_FOR_MS = 90_000
const LOOKS_AT_WHAT_IT_HOLDS_EVERY_MS = 1000
const DOOR_CALLS_AT_ONCE = 8
const DOOR_IS_CLOSED = 'The phone’s door is off: type /phone on to turn it on.'
const NOT_THE_PLANE = 'A newer Mercury daemon serves this home now, and the phone’s door goes with it: type /phone on again.'
const NOT_AGREED = 'The phone’s door turns on only once its first question is answered in a Mercury window: type /phone on there.'
const TAILSCALE_SAID_NOTHING = 'Tailscale gave no answer Mercury could read: type /phone on again in a moment.'

type Reach = { state?: unknown; address?: unknown; answered?: unknown; consent?: unknown; reason?: unknown; lacks?: unknown }

function lackOf(reach: Reach | undefined, why: string | undefined): PhoneReachLackV1 {
  if (reach?.state === 'consent' && typeof reach.consent === 'string') return { lacks: 'consent', link: reach.consent }
  const said = typeof reach?.reason === 'string' ? reach.reason : (why ?? TAILSCALE_SAID_NOTHING)
  if (reach?.state === 'lacking' && (reach.lacks === 'app' || reach.lacks === 'running' || reach.lacks === 'sign-in' || reach.lacks === 'approval' || reach.lacks === 'names' || reach.lacks === 'fenced')) return { lacks: reach.lacks, why: said }
  if (reach?.state === 'busy') return { lacks: 'busy', why: said }
  return { lacks: 'unpublished', why: said }
}

type Unopened = { readonly why: string; readonly portTaken: boolean }

const NO_LOCAL_HOLD: PhoneLine = { taken: () => undefined, dropped: () => undefined }

function whose(host: DoorHost): string {
  const id = familyHomes().find(member => member.home === host.home)?.id
  return id === undefined ? `the Mercury daemon of ${host.home}` : `profile ${id}’s Mercury daemon`
}

const keptElsewhere = (host: DoorHost): PhoneDoorAnswer => ({ refused: `The phone’s door is kept by ${whose(host)} now: type /phone again.`, elsewhere: host })

export function phoneDoorOf(state: DaemonRunState, shutdown: (signal: string) => void): PhoneDoorHost {
  return (state.phoneDoor ??= phoneDoorHost(state, (why, sessions) => thePhoneLetGo(state, { shutdown }, why, sessions)))
}

function phoneDoorHost(state: DaemonRunState, letGo: (why: PhoneLetGo, sessions: readonly string[]) => Promise<Stopped>): PhoneDoorHost {
  const folder = familyDoorFolder()
  const keeper: DoorHost = { home: getMercuryHome(), pid: process.pid, sock: ownControlSockPath() }
  const own = currentProfileId()
  const calls = atMostAtOnce(daemonControlRpc, DOOR_CALLS_AT_ONCE)
  const served = (): readonly ServedProfile[] =>
    familyHomes()
      .filter(member => member.offTheList !== true)
      .map(({ id, home, name }): ServedProfile =>
        id === own ? { id, name, home, daemonDir: daemonDir(), own: true, rpc: calls } : { id, name, home, daemonDir: join(home, 'daemon'), own: false, rpc: aimedAt(calls, join(home, 'daemon')) },
      )
      .sort((one, other) => one.id - other.id)
  const judge = fenceOf({
    runnerOf: pid => {
      const short = state.roster?.runnerOf(pid)
      return short === undefined ? undefined : { short, session: state.roster?.sessionOfRunner(short) }
    },
    serviceOf: serviceChildNamed,
  })
  let door: PhoneDoor | null = null
  let appDir: string | null = null
  let ended = false
  let said = ''
  let again: ReturnType<typeof startTimeout> | null = null
  let triesUntil = 0
  let paired = 0
  let turn = Promise.resolve()
  let resettling: Promise<void> | null = null
  let loginsDue: ReturnType<typeof startTimeout> | null = null
  let loginsKeptAt = 0
  let keepingLogins = false
  let writing: Promise<unknown> | null = null
  let standingBy: { readonly host: DoorHost; readonly conn: net.Socket } | null = null
  let unheard: number | null = null
  let unreachable: number | null = null
  let lastDisconnect: { pid: number; until: number } | undefined
  let unopenedWhy: string | null = null
  let counting = Promise.resolve()
  const waiting: Array<() => void> = []

  const inTurn = <T>(run: () => Promise<T>, kind: 'read' | 'write' = 'write'): Promise<T> => {
    const next = turn.then(run)
    if (kind === 'write') writing = next
    const release = () => {
      if (writing === next) writing = null
    }
    turn = next.then(release, release)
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

  const keepLoginsSoon = (): void => {
    if (ended || loginsDue !== null || keepingLogins) return
    loginsDue = startTimeout(() => {
      loginsDue = null
      keepingLogins = true
      try {
        if (!agreedOn(folder)) return
        loginsKeptAt = Date.now()
        keepLoginsOfThisHome(daemonDir())
      } catch (error) {
        say(`the logins this profile offers a phone were not written: ${errorMessage(error)}`)
      } finally {
        keepingLogins = false
      }
    }, Math.max(0, loginsKeptAt + LOGINS_KEPT_EVERY_MS - Date.now()))
    loginsDue.unref?.()
  }
  const signInsUnheard = onSignInReadsRefreshed(keepLoginsSoon)
  const factsUnheard = onSeatFactsPublished(facts => {
    notePublishedUsage(facts, daemonDir())
    keepLoginsSoon()
  })

  const sessionOf = (workers: Record<string, ConcourseWorkerRecordV1>, session: string): ConcourseWorkerRecordV1 | undefined =>
    Object.values(workers).find(found => found.sessionId === session && found.endedAt === undefined)

  const written = (session: string, what: string, write: (rec: ConcourseWorkerRecordV1) => boolean): boolean => {
    let done = false
    try {
      updateConcourseWorkers(workers => {
        const rec = sessionOf(workers, session)
        if (rec !== undefined) done = write(rec)
      })
    } catch (error) {
      say(`the phone’s hold on session ${session} was not ${what} its record: ${errorMessage(error)}`)
    }
    return done
  }

  const seenOf = (session: string): HoldSeen => {
    const rec = sessionOf(readSessionWorkers(), session)
    if (rec === undefined || rec.phoneHold === undefined || rec.phoneHold.pid !== process.pid) return 'gone'
    if (rec.phoneHold.letGo !== undefined) return rec.phoneHold.letGo
    if (rec.parkedAt !== undefined || rec.stoppedAt !== undefined || (rec.crash?.respawning !== true && !workerPidAlive(rec))) return 'rests'
    return sessionRests(rec) ? 'rests' : 'works'
  }

  const releasesOfTheHome = (): number | null => {
    try {
      return readDoorRecord(folder)?.releases ?? 0
    } catch (error) {
      say(`a line said on a phone is not held, because the door’s record could not be read: ${errorMessage(error)}`)
      return null
    }
  }

  const holdOfAnotherDaemon = (rec: ConcourseWorkerRecordV1): ConcourseWorkerRecordV1['phoneHold'] =>
    rec.phoneHold !== undefined && rec.phoneHold.pid !== process.pid && rec.phoneHold.letGo === undefined ? rec.phoneHold : undefined

  const letGoElsewhere = (why: Exclude<PhoneLetGo, 'idle'>): number => {
    let told = 0
    try {
      updateConcourseWorkers(workers => {
        told = 0
        for (const rec of Object.values(workers)) {
          const hold = holdOfAnotherDaemon(rec)
          if (hold === undefined) continue
          if (rec.endedAt === undefined && rec.parkedAt === undefined && workerPidAlive(hold)) told += 1
          hold.letGo = why
        }
      })
    } catch (error) {
      say(`the daemons that hold other sessions for the phone were not told to let them go: ${errorMessage(error)}`)
    }
    return told
  }

  const titled = (rec: ConcourseWorkerRecordV1): string => sanitizeLabel(chatTitleOf(rec, getMercuryHome()))

  const holds = phoneHolds({
    markAsOurs: (session, unlessHeldElsewhere, asOfRelease) =>
      written(session, 'written to', rec => {
        if (releasesOfTheHome() !== asOfRelease) return false
        const other = rec.phoneHold
        if (unlessHeldElsewhere && other !== undefined && other.pid !== process.pid && other.letGo === undefined && workerPidAlive(other)) return false
        rec.phoneHold = { pid: process.pid, ...pidFieldsOf(process.pid), at: Date.now() }
        return true
      }),
    unmark: session =>
      void written(session, 'taken off', rec => {
        if (rec.phoneHold?.pid === process.pid) delete rec.phoneHold
        return true
      }),
    seen: seenOf,
    beat: look => {
      const looking = startInterval(look, LOOKS_AT_WHAT_IT_HOLDS_EVERY_MS)
      looking.unref?.()
      return () => stopInterval(looking)
    },
    serially: inTurn,
    releasesOfTheHome,
    tellTheOthers: letGoElsewhere,
    countRelease: () => {
      counting = counting.then(async () => {
        const failed = await inTheRecord(undefined, held => {
          const record = readDoorRecord(folder)
          if (record !== null) writeDoorRecord(held, { releases: record.releases + 1 })
        })
        if (failed !== null) say(`the door’s record could not count this letting-go, so a line another daemon of this home still has out may be held when it is answered: ${failed}`)
      })
    },
    settle: async (why, sessions) => {
      try {
        const { atWork, unanswered } = await letGo(why, sessions)
        return { stopped: atWork.map(titled), unanswered: unanswered.map(titled) }
      } catch (error) {
        say(`what the phone no longer holds was not settled: ${errorMessage(error)}`)
        return { stopped: [], unanswered: [] }
      }
    },
  })

  const unwatch = subscribeStorageFile(doorRecordPath(folder), () => {
    unheard = null
    void resettle()
  })

  const phoneLine = (chat: ChatName): PhoneLine =>
    chat.profile === own && state.handover?.runnerOfSession(chat.session) === undefined ? holds.line(chat.session) : NO_LOCAL_HOLD

  const phoneStart = (): PhoneStart => {
    const begun = holds.begin()
    return chat => {
      if (chat.profile === own) begun(chat.session)
    }
  }

  const phonesPaired = (phones: number): void => {
    const were = paired
    paired = phones
    if (were === 0 || phones > 0) return
    void inTurn(() => holds.release('unpaired'))
  }

  const servesThePlane = (): boolean => state.planeServedByOther === null && !state.shuttingDown && !ended
  const openAt = (opened: PhoneDoor): Extract<PhoneDoorStateV1, { state: 'open' }> => ({ state: 'open', address: opened.localOrigin, appTakenAt: readDoorRecord(folder)?.appTakenAt ?? null })
  const standing = (): PhoneDoorStateV1 => door !== null ? openAt(door) : { state: 'closed', ...(unopenedWhy ? { unopenedWhy } : {}) }

  const daemonOfItsHome = (host: DoorHost): boolean => {
    try {
      return (JSON.parse(readFileSync(join(host.home, 'daemon', 'daemon.json'), 'utf8')) as { pid?: unknown }).pid === host.pid
    } catch (error) {
      passedOver(error)
      return false
    }
  }

  const hostOf = (record: DoorRecord | null): DoorHost | null => {
    const host = record?.host ?? null
    return host !== null && host.pid !== process.pid && host.pid !== unreachable && isProcessAlive(host.pid) ? host : null
  }

  const saysOff = (): boolean => {
    try {
      const record = readDoorRecord(folder)
      return record === null || !record.on || record.agreedAt === null
    } catch (error) {
      passedOver(error)
      return false
    }
  }

  const inTheRecord = async (held: HeldDoorLock | undefined, write: (held: HeldDoorLock) => void): Promise<string | null> => {
    try {
      if (held !== undefined) {
        write(held)
        return null
      }
      return (await underFamilyDoorLock(folder, write)) === null ? 'another Mercury daemon of this computer held its lock throughout' : null
    } catch (error) {
      return errorMessage(error)
    }
  }

  const named = (held: HeldDoorLock, change: Parameters<typeof writeDoorRecord>[1], what: string): void => {
    try {
      writeDoorRecord(held, change)
    } catch (error) {
      say(`the family’s door record could not be written (${what}): ${errorMessage(error)}`)
    }
  }

  const unclaim = async (held?: HeldDoorLock): Promise<void> => {
    if (knownRecord()?.host?.pid !== process.pid) return
    const failed = await inTheRecord(held, lock => {
      if (readDoorRecord(folder)?.host?.pid === process.pid) writeDoorRecord(lock, { host: null })
    })
    if (failed !== null) say(`the family’s door record could not be cleared of this daemon: ${failed}`)
  }

  const namesItselfAgain = async (): Promise<void> => {
    const failed = await inTheRecord(undefined, held => {
      const now = readDoorRecord(folder)
      if (door === null || now === null || !now.on || now.agreedAt === null || now.host?.pid === process.pid || hostOf(now) !== null) return
      writeDoorRecord(held, { host: keeper })
      say('the family’s door record no longer named this daemon, which keeps the door: it names it again')
      tellTheFamily()
    })
    if (failed === null) return
    say(`the family’s door record does not name this daemon, which keeps the door, and was not written: ${failed}`)
    again = startTimeout(() => void resettle(), TRIES_AGAIN_EVERY_MS)
    again.unref?.()
  }

  const tellTheFamily = (): void => {
    for (const profile of served()) {
      if (!profile.own) void profile.rpc({ op: SESSION_VERBS.phoneDoor.daemon.op, do: 'state' }, { timeoutMs: FAMILY_TOLD_WITHIN_MS }).catch(passedOver)
    }
  }

  const takenBy = async (port: number, why: string): Promise<string> => {
    const keeper = await whoKeepsThePort(port)
    if (keeper.by === 'the version before') return `profile ${keeper.profile}’s Mercury daemon of the version before keeps it`
    if (keeper.by === 'this version') return `profile ${keeper.profile}’s Mercury daemon keeps it, and was asked to name itself in the family’s record`
    if (keeper.by === 'a daemon of the family') return `profile ${keeper.profile}’s Mercury daemon keeps it and did not answer`
    return why
  }

  const letTheStandbysGo = (): void => {
    for (const release of waiting.splice(0)) release()
  }

  const lost = (why: string): void =>
    void inTurn(async () => {
      if (door === null) return
      say(`the phone’s door closed by itself (${why}), so another daemon of the family or this one opens it again`)
      for (const sentence of await stop('lost')) say(sentence)
    }).then(() => resettle())

  const unopenedBecause = async (record: DoorRecord, held: HeldDoorLock): Promise<Unopened | null> => {
    const port = doorPortOf(record)
    try {
      const custom = record.app !== null || record.appTakenAt !== null
      const from = custom ? undefined : phoneSettings().app?.trim()
      const recovered = custom ? recoverApp(folder) : !!from && recoverApp(folder, { from: expandPath(from, homedir()) })
      if (from && recovered) writeDoorRecord(held, { app: from, appTakenAt: new Date().toISOString() })
      if (custom && !recovered) return { why: 'The custom phone app is incomplete. Restore it or remove phone.app from your user settings, then type /phone on.', portTaken: false }
      appDir = recovered ? servedAppIn(folder) : null
      if (door !== null) return null
      door = await openPhoneDoor({ port, get appDir() { return appDir }, folder, id: record.id, revs: familyRevs(held), judge, profiles: served, parts: [chatPart, awayPart, voicePart], logins: loginsOf, phoneLine, phoneStart, paired: phonesPaired, lost, onLook: () => void resettle() })
      named(held, { host: keeper }, 'this daemon keeps the door')
      if (record.on) tellTheFamily()
      unheard = null
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') return { why: `The phone’s door could not open: ${errorMessage(error)}.`, portTaken: false }
      return { why: `Port ${port} on this computer is taken by another program, so the phone’s door could not open there: end that program or set phone.port in your user settings, then type /phone on again.`, portTaken: true }
    }
  }

  const start = async (record: DoorRecord, held: HeldDoorLock): Promise<Unopened | null> => {
    const unopened = await unopenedBecause(record, held)
    unopenedWhy = unopened?.why ?? null
    return unopened
  }

  const stop = async (why: DoorEnd, held?: HeldDoorLock): Promise<readonly string[]> => {
    const was = door
    door = null
    if (was === null) return []
    const left = await was.end(why)
    await unclaim(held)
    letTheStandbysGo()
    return left
  }

  const stopStandingBy = (): void => {
    const was = standingBy
    standingBy = null
    was?.conn.destroy()
  }

  const standBy = (host: DoorHost): void => {
    if (standingBy?.host.pid === host.pid || unheard === host.pid) return
    stopStandingBy()
    let key: string
    try {
      key = readFileSync(join(host.home, 'daemon', 'control.key'), 'utf8').trim()
    } catch (error) {
      say(`the phone’s door is kept by ${whose(host)}, whose control key could not be read: ${errorMessage(error)}`)
      unheard = host.pid
      return
    }
    let heard = ''
    let reached = false
    const conn = net.connect(host.sock, () => {
      reached = true
      unreachable = null
      conn.write(`${JSON.stringify({ op: SESSION_VERBS.phoneDoorStandby.daemon.op, proto: MERCURY_DAEMON_PROTO, auth: key })}\n`)
    })
    conn.setEncoding('utf8').on('data', text => (heard += text))
    conn.on('error', error => passedOver(error))
    conn.once('close', () => {
      if (standingBy?.conn !== conn) return
      standingBy = null
      if (!reached) {
        unreachable = host.pid
        void resettle()
        return
      }
      let ended = heard === ''
      try {
        if (!ended) ended = (JSON.parse(heard.trim()) as { ended?: unknown }).ended === true
      } catch (error) {
        passedOver(error)
      }
      if (!ended) {
        unheard = host.pid
        say(`the phone’s door is kept by ${whose(host)}, which does not say when it ends (${heard.trim().slice(0, 200)}): this daemon opens it when the family’s door record changes`)
        return
      }
      lastDisconnect = { pid: host.pid, until: Date.now() + PORT_MOVES_WITHIN_MS }
      void resettle()
    })
    standingBy = { host, conn }
    say(`the phone’s door is kept by ${whose(host)}: this daemon stands by`)
  }

  const reachGone = (vacantPort?: number): Promise<readonly string[]> => leftBehindBy([() => closePhoneReach(folder, vacantPort)])

  const settle = async (startsServing: boolean): Promise<void> => {
    rest()
    if (ended || state.shuttingDown) return
    keepLoginsSoon()
    if (!servesThePlane()) {
      triesUntil = 0
      stopStandingBy()
      if (door === null) return
      say('the phone’s door is closed here: another daemon serves this home now and holds it')
      for (const sentence of await stop('daemon-leaves')) say(sentence)
      return
    }
    if (familyWithoutThisHome() !== null) {
      triesUntil = 0
      stopStandingBy()
      if (door === null) return
      say('this profile is not on the family’s list of profiles, so this daemon gives the phone’s door up to a daemon of a profile on it')
      for (const sentence of await stop('daemon-leaves')) say(sentence)
      return
    }
    if (door !== null) {
      if (!saysOff()) return knownRecord()?.host?.pid === process.pid ? undefined : namesItselfAgain()
      say('the family’s door record says the phone’s door is off, so this daemon closes it')
      for (const sentence of await stop('off')) say(sentence)
      paired = 0
      await holds.release('door-closed')
      return
    }
    let record
    try {
      record = readDoorRecord(folder)
    } catch (error) {
      say(`the phone’s door stays closed: ${errorMessage(error)}`)
      return
    }
    if (!record?.agreedAt || !record.on) {
      stopStandingBy()
      if (startsServing && record?.offRequested) for (const sentence of await reachGone()) say(sentence)
      return
    }
    const host = hostOf(record)
    if (host !== null) return standBy(host)
    stopStandingBy()
    let lock: HeldDoorLock | null
    try {
      lock = await familyDoorLock(folder)
    } catch (error) {
      say(`the phone’s door stays closed: its lock could not be taken: ${errorMessage(error)}`)
      return
    }
    if (lock === null) return say('the phone’s door is being opened by another daemon of the family')
    let unopened: Unopened | null = null
    let port = 0
    try {
      const now = readDoorRecord(folder)
      const silent = now?.host ?? null
      if (silent !== null && silent.pid === unreachable) {
        if (isProcessAlive(silent.pid) && daemonOfItsHome(silent)) {
          say(`the phone’s door is kept by ${whose(silent)}, which does not answer: this daemon asks it again in a moment`)
          unreachable = null
          const moving = lastDisconnect?.pid === silent.pid && Date.now() < lastDisconnect.until
          again = startTimeout(() => void resettle(), moving ? PORT_POLL_MS : TRIES_AGAIN_EVERY_MS)
          again.unref?.()
          return
        }
        named(lock, { host: null }, 'clearing a daemon that no longer serves its home')
      }
      const kept = hostOf(now)
      if (kept !== null) return standBy(kept)
      if (now === null || !now.on || now.agreedAt === null) return
      port = doorPortOf(now)
      unopened = await start(now, lock)
    } finally {
      await lock.release()
    }
    if (unopened === null) {
      triesUntil = 0
      say(`the phone’s door is open on port ${port}, and this daemon keeps it`)
      return
    }
    const why = unopened.portTaken ? await takenBy(port, unopened.why) : unopened.why
    if (!unopened.portTaken || state.handover === null) {
      triesUntil = 0
      say(`the phone’s door is on and could not open: ${why}`)
      return
    }
    if (triesUntil === 0) triesUntil = Date.now() + TRIES_AGAIN_FOR_MS
    if (Date.now() >= triesUntil) {
      triesUntil = 0
      say(`the phone’s door is on and could not open: ${why}`)
      return
    }
    say(`the phone’s door is on and not open yet: ${why}`)
    again = startTimeout(() => void resettle(), TRIES_AGAIN_EVERY_MS)
    again.unref?.()
  }

  const follow = (): Promise<void> => inTurn(() => settle(true))
  const resettle = (): Promise<void> => {
    if (resettling !== null) return resettling
    const queued = inTurn(() => {
      resettling = null
      return settle(false)
    }).catch(error => say(`the phone’s door was not settled again, and stands as it was: ${errorMessage(error)}`))
    resettling = queued
    return queued
  }

  const open = async (agreed: boolean, app: string | undefined, port: number | undefined): Promise<PhoneDoorAnswer> => {
    if (!servesThePlane()) return { refused: NOT_THE_PLANE }
    const members = familyWithoutThisHome()
    if (members !== null) return { refused: notOnTheListWords(members) }
    let lock: HeldDoorLock | null
    try {
      lock = await familyDoorLock(folder)
    } catch (error) {
      return { refused: `The phone’s door could not be turned on: ${errorMessage(error)}.` }
    }
    if (lock === null) return { refused: 'Another Mercury window is turning the phone’s door on right now: type /phone in a moment to see where it stands.' }
    try {
      const host = hostOf(readDoorRecord(folder))
      if (host !== null) return keptElsewhere(host)
      return await opened(lock, agreed, app, port)
    } finally {
      await lock.release()
    }
  }

  const opened = async (held: HeldDoorLock, agreed: boolean, app: string | undefined, port: number | undefined): Promise<PhoneDoorAnswer> => {
    const before = readDoorRecord(folder)
    if (before?.agreedAt == null) {
      if (!agreed) return { refused: NOT_AGREED }
      const made = writeDoorRecord(held, { agreedAt: new Date().toISOString(), on: false })
      if (before === null) linesBornWith(folder, made.id)
    }
    const stood = door !== null || (before?.on === true && before.agreedAt !== null)
    const settings = phoneSettings()
    const known = readDoorRecord(folder)
    const from = selectedPhoneApp(app, settings.app, known?.app)
    const toPort = port ?? known?.port ?? settings.port ?? null
    let record: DoorRecord
    try {
      if (from === null) {
        const legacy = known?.app === null && known.appTakenAt !== null && recoverApp(folder)
        record = writeDoorRecord(held, { port: toPort, app: null, appTakenAt: legacy ? known.appTakenAt : null })
      } else {
        const took = takeApp(folder, expandPath(from, homedir()))
        if ('unfit' in took) return { refused: took.unfit }
        record = writeDoorRecord(held, { ...(took.taken || known?.appTakenAt == null ? { appTakenAt: new Date().toISOString() } : {}), app: from, port: toPort })
      }
    } catch (error) {
      return { refused: `The phone app’s files could not be copied from ${from}: ${errorMessage(error)}.` }
    }
    rest()
    triesUntil = 0
    if (door !== null && door.port !== doorPortOf(record)) for (const sentence of await stop('off', held)) say(sentence)
    let unopened = await start(record, held)
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; unopened?.portTaken === true && state.handover !== null && Date.now() < until; unopened = await start(record, held)) await sleep(PORT_POLL_MS)
    if (unopened !== null || door === null) return { refused: unopened?.why ?? DOOR_IS_CLOSED }
    const asked = await door.operatorAct('serve-on', {})
    const reach = asked.done ? (asked.result as Reach | undefined) : undefined
    if (reach?.state !== 'on' || typeof reach.address !== 'string') {
      const unreachable = lackOf(reach, asked.done ? undefined : asked.why)
      if (stood) return { door: { ...openAt(door), unreachable } }
      const leftBehind = await stop('off', held)
      return { door: { state: 'closed', unreachable, ...(leftBehind.length > 0 ? { leftBehind } : {}) } }
    }
    writeDoorRecord(held, { on: true })
    if (!record.on) tellTheFamily()
    keepLoginsSoon()
    return { door: { ...openAt(door), reach: reach.address, answered: reach.answered === true, setUp: await door.setUpAddress() }, ...(typeof reach.reason === 'string' ? { result: reach.reason } : {}) }
  }

  const close = async (): Promise<PhoneDoorAnswer> => {
    rest()
    triesUntil = 0
    const keeping = hostOf(readDoorRecord(folder))
    if (keeping !== null) return keptElsewhere(keeping)
    let lock: HeldDoorLock | null
    try {
      lock = await familyDoorLock(folder)
    } catch (error) {
      return { refused: `The phone’s door could not be turned off: ${errorMessage(error)}. Type /phone off again.` }
    }
    if (lock === null) return { refused: OPENING_ELSEWHERE }
    const heldHere = door !== null
    let port: number
    let heldElsewhere: boolean
    try {
      const record = readDoorRecord(folder)
      const host = hostOf(record)
      if (host !== null) return keptElsewhere(host)
      port = doorPortOf(record)
      heldElsewhere = !heldHere && record?.on === true && (await listensAt(port))
      if (record?.on === true) writeDoorRecord(lock, { on: 'off-requested' })
    } finally {
      await lock.release()
    }
    const ended = await stop('off')
    paired = 0
    const { stopped, unanswered, heldElsewhere: othersHold } = await holds.release('door-closed')
    let holder: PortKeeper | null = null
    const lookedUp = heldElsewhere ? whoKeepsThePort(port).then(found => (holder = found)) : null
    const lettingGo = (found: PortKeeper | null): boolean => found === null || found.by === 'this version' || found.by === 'the version before'
    for (const until = Date.now() + PORT_MOVES_WITHIN_MS; heldElsewhere && lettingGo(holder) && Date.now() < until && (await listensAt(port)); ) await sleep(PORT_POLL_MS)
    const found = lookedUp === null || !(await listensAt(port)) ? null : await lookedUp
    const stillOpen = found === null ? null : stillOpenWords(lettingGo(found) ? await whoKeepsThePort(port) : found, port)
    if (stillOpen !== null) return { refused: stillOpen }
    const leftBehind = heldHere ? ended : await reachGone(port)
    return { door: { state: 'closed', ...(leftBehind.length > 0 ? { leftBehind } : {}), ...(stopped.length > 0 ? { stopped } : {}), ...(unanswered.length > 0 ? { unanswered } : {}), ...(othersHold > 0 ? { heldElsewhere: othersHold } : {}) } }
  }

  const knownRecord = (): DoorRecord | null => {
    try {
      return readDoorRecord(folder)
    } catch (error) {
      passedOver(error)
      return null
    }
  }

  return {
    ask: request => {
      const read = request.do === 'state' || (request.do === 'act' && (request.name === 'serve-glance' || request.name === 'serve-look'))
      const alongside = read && writing !== null
      const respond = async (): Promise<PhoneDoorAnswer> => {
        switch (request.do) {
          case 'open':
            return open(request.agreed, request.app, request.port)
          case 'close':
            return close()
        }
        if (door !== null && !alongside) void resettle()
        if (door === null || alongside) {
          const record = knownRecord()
          const host = hostOf(record)
          if (host !== null && door === null && !alongside) {
            standBy(host)
            keepLoginsSoon()
          }
          if (host !== null) return keptElsewhere(host)
          if (!alongside && record?.on === true && record.agreedAt !== null) {
            await settle(false)
            const kept = hostOf(knownRecord())
            if (kept !== null) return keptElsewhere(kept)
          }
        }
        switch (request.do) {
          case 'pair':
            return door === null ? { refused: (knownRecord()?.on === true && unopenedWhy) || DOOR_IS_CLOSED } : { door: { ...openAt(door), setUp: await door.setUpAddress() } }
          case 'unpair': {
            if (door === null) return { door: standing(), result: { removed: unpairIn(folder, request.device) } }
            const answer = await door.operatorAct('unpair', { device: request.device })
            return answer.done ? { door: standing(), result: answer.result } : { refused: answer.why }
          }
          case 'state':
          case 'act': {
            const held = door
            if (request.do === 'state' && (!request.look || held === null)) return { door: { ...standing(), ...OF_THIS_VERSION } }
            if (held === null) return { refused: DOOR_IS_CLOSED }
            const looked = request.do === 'state' ? await held.operatorAct('serve-look', {}) : await held.operatorAct(request.name, request.params)
            if (alongside) {
              const host = hostOf(knownRecord())
              if (host !== null) return keptElsewhere(host)
              if (held !== door) return { door: { ...standing(), ...OF_THIS_VERSION } }
            }
            if (request.do === 'act') return looked.done ? { door: standing(), result: looked.result } : { refused: looked.why }
            const reach = looked.done ? (looked.result as Reach | undefined) : undefined
            if (reach?.state === 'off') return { door: { ...openAt(held), ...OF_THIS_VERSION } }
            return { door: { ...openAt(held), ...OF_THIS_VERSION, ...(reach?.state === 'on' && typeof reach.address === 'string' ? { reach: reach.address, answered: reach.answered === true } : { unreachable: lackOf(reach, looked.done ? undefined : looked.why) }) } }
          }
        }
      }
      return alongside ? respond() : inTurn(respond, read && door !== null ? 'read' : 'write')
    },
    follow,
    standby: () => (door === null || ended ? unclaim() : new Promise<void>(release => waiting.push(release))),
    siblingLine(session, keeper) {
      const now = knownRecord()
      if (ended || state.shuttingDown || !now?.on || now.host?.pid !== keeper.pid || now.id !== keeper.id || now.releases !== keeper.releases) return NO_LOCAL_HOLD
      if (state.planeServedByOther !== null && !(now.host.home === getMercuryHome() && state.roster?.holdsSession(session))) return NO_LOCAL_HOLD
      return holds.line(session, () => {
        const current = knownRecord()
        if (!current?.on || current.id !== keeper.id) return 'door-closed'
        return current.releases === keeper.releases ? null : 'unpaired'
      })
    },
    keepsTheDaemon: () => (door !== null && paired > 0) || holds.servingKeeper(),
    end: () => {
      ended = true
      rest()
      signInsUnheard()
      factsUnheard()
      forgetPublishedUsage()
      if (loginsDue !== null) stopTimeout(loginsDue)
      holds.end()
      stopStandingBy()
      unwatch()
      return inTurn(async () => {
        for (const sentence of await stop('daemon-leaves')) say(sentence)
        letTheStandbysGo()
      })
    },
  }
}
