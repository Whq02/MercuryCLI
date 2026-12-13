import { createHash } from 'node:crypto'
import { existsSync, type FSWatcher, mkdirSync, readFileSync, statSync, watch as watchPlace } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  readSessionAsks,
  readSessionFacts,
  sessionAsksDir,
  sessionAsksPath,
  sessionFactsDir,
  sessionFactsPath,
  type SessionAsksV1,
  type SessionFactsV1,
} from '../../engine/connector/seatProjections.js'
import { providerFamilyOfSetting } from '../../models/catalogue/modelTransition.js'
import { declaredRouteOf } from '../../models/roads/routeLaw.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { headBriefLabel } from '../../screen/concourse-model/olderChats.js'
import { sessionTitleOf } from '../../screen/concourse-model/sessionNaming.js'
import { workerTranscriptPath } from '../../screen/concourse-model/workerTranscript.js'
import { ARCHIVE_REASON, type ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { concourseWorkersPath, readSessionWorkers, updateConcourseWorkers } from '../concourse-workers/store.js'
import { ensureDirInDaemonHome } from '../control/daemonHome.js'
import { REVS_RESERVED_AHEAD, type Revs } from './record.ts'
import { ACCOUNTS_KEPT, accountSentOn, accountsKeptIn, accountThatSent, type KeptAccounts } from './accounts.ts'
import { LOGINS_KEPT, withLocalModelsInUse } from './logins.ts'
import { bindingOf, loginsNow } from './usage.ts'
import { type ChatLogs, type ChatName, type ChatPlace, chatIdOf, type ListedFolder, type LiveAsk, liveAskOf, type ServedProfile } from './seam.ts'
import { soundDirectory } from './sound.ts'
import {
  type Activity,
  type Chat,
  type ChatId,
  type Crewmate,
  type CrewmateId,
  DEITIES,
  type Deity,
  type Directory,
  type Folder,
  type FolderId,
  type Login,
  type LoginId,
  type ProfileId,
  type Waiting,
} from './wire/directory.ts'
import type { MachineFrame } from './wire/frames.ts'

const LOOKS_AFTER_MS = 250
const LOOKS_ANYWAY_EVERY_MS = 10_000
const SUMMARY_CHARS = 80
const TITLE_CHARS = 48
const PROJECT_CONFIG_FOLDER = '.mercury'
const FACES_OF_OTHER_HOMES = 'faces.json'

type Faced = { readonly record: ConcourseWorkerRecordV1; readonly face: Deity }

type Listed = Faced & {
  readonly name: ChatName
  readonly home: string
  readonly id: ChatId
  readonly facts: SessionFactsV1 | null
  readonly asksRead: SessionAsksV1 | null
  readonly asks: readonly LiveAsk[]
  readonly place: ChatPlace
}

type DirectoryNeeds = {
  readonly profiles: () => readonly ServedProfile[]
  readonly folder: string
  readonly revs: Revs
  readonly logins: (profile: ServedProfile) => readonly Login[]
  readonly tell: (frame: MachineFrame) => void
  readonly onLook: () => void
}

type Faces = Readonly<Record<string, Deity>>
type Watched = { asks: FSWatcher | null; attended: FSWatcher[] }

export type DoorDirectory = {
  frame(): MachineFrame
  place(chat: ChatName): ChatPlace | null
  workspaceOf(folder: FolderId): ListedFolder | null
  onAsksRead(heard: (chat: ChatName, read: SessionAsksV1 | null) => void): void
  onAsk(heard: (ask: LiveAsk) => void): void
  onChatLeft(heard: (chat: ChatName) => void): void
  chatLogs(logs: ChatLogs): void
  chatChanged(): void
  mutesChanged(): void
  attended(phones: number): void
  look(): void
  start(): void
  stop(): void
}

const iso = (ms: number): string => new Date(ms).toISOString()

function deityOf(face: unknown): Deity | undefined {
  return DEITIES.find(deity => deity === face)
}

function leastUsed(taken: readonly Deity[]): Deity {
  const uses = (deity: Deity): number => taken.filter(one => one === deity).length
  return DEITIES.reduce((least, deity) => (uses(deity) < uses(least) ? deity : least))
}

function faced(listed: readonly ConcourseWorkerRecordV1[], keptOf: (record: ConcourseWorkerRecordV1) => Deity | undefined): Faced[] {
  const taken = listed.flatMap(record => keptOf(record) ?? [])
  return listed.map(record => {
    const kept = keptOf(record)
    if (kept !== undefined) return { record, face: kept }
    const face = leastUsed(taken)
    taken.push(face)
    return { record, face }
  })
}

function listedOf(workers: Record<string, ConcourseWorkerRecordV1>): ConcourseWorkerRecordV1[] {
  return Object.values(workers)
    .filter(record => record.endedAt === undefined && !(record.parkedAt !== undefined && record.parkReason === ARCHIVE_REASON))
    .sort((one, other) => one.spawnedAt - other.spawnedAt || one.sessionId.localeCompare(other.sessionId))
}

function folderNameOf(workspace: string): string {
  const name = basename(workspace)
  return name === PROJECT_CONFIG_FOLDER ? basename(dirname(workspace)) : name
}

function clipped(text: string): string {
  return text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS)}…` : text
}

function waitingOf(ask: LiveAsk): Waiting {
  const request = ask.request
  if (request.tool_name !== 'AskUserQuestion') return { kind: 'permission', tool: request.tool_name, summary: clipped(request.description ?? `Wants to use ${request.tool_name}`) }
  const questions = request.input.questions
  const first: unknown = Array.isArray(questions) ? questions[0] : undefined
  const question = typeof first === 'object' && first !== null ? (first as { question?: unknown }).question : undefined
  return { kind: 'question', summary: clipped(typeof question === 'string' ? question : 'Has a question') }
}

function activityOf(chat: Listed): Activity {
  const { record, facts } = chat
  const ask = chat.asks[0]
  if (ask !== undefined) return { state: 'needs_you', since: ask.since, waiting: waitingOf(ask), ask: ask.id, expires: ask.expires, request: ask.request }
  if (facts?.busy === true && record.parkedAt === undefined && record.stoppedAt === undefined) {
    return { state: 'working', since: iso(facts.turnStartedAt ?? facts.turnOpenedAt ?? facts.atMs), doing: record.activity?.description ?? 'working' }
  }
  return { state: 'idle', since: iso(record.lastTurnSettledAt ?? record.parkedAt ?? record.stoppedAt ?? record.lastLiveAt), turn: null }
}

const counted = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value >= 0

function crewOf(facts: SessionFactsV1 | null, offered: Offered): Crewmate[] {
  return (facts?.work ?? []).flatMap(row => {
    if (row.kind !== 'agent') return []
    const status: Crewmate['status'] = row.status === 'running' ? 'running' : row.status === 'completed' ? 'completed' : row.status === 'failed' ? 'failed' : 'stopped'
    const family = row.sentOn === undefined || row.model === undefined ? null : declaredRouteOf(row.model)
    const account = family === null || row.sentOn === undefined ? undefined : accountSentOn(offered.accounts, family, row.sentOn, row.startTime)
    const served = account === undefined ? undefined : offered.logins.find(each => each.id === family && each.account_id === account)
    const binding = served === undefined || row.model === undefined ? undefined : bindingOf(served, row.model)
    return [
      {
        id: row.id as CrewmateId,
        name: row.name,
        model: row.model ?? '',
        ...(family === null ? {} : { login: family as string as LoginId }),
        ...(account === undefined ? {} : { account_id: account }),
        ...(binding === undefined ? {} : { binding }),
        ...(counted(row.contextTokens) && counted(row.contextWindow) && row.contextWindow > 0 ? { context: { used: Math.round(row.contextTokens), window: Math.round(row.contextWindow) } } : {}),
        ...(served?.billing === 'metered' && counted(row.costUSD) && (row.unpricedTurns ?? 0) === 0 ? { spent_usd: row.costUSD } : {}),
        ...(counted(row.totalTokens) ? { tokens: Math.round(row.totalTokens) } : {}),
        status,
        doing: row.activity ?? row.description ?? '',
      },
    ]
  })
}

export function chatTitleOf(record: ConcourseWorkerRecordV1, home: string): string {
  return sessionTitleOf(record, () => headBriefLabel(record, TITLE_CHARS, { home }))
}

type Offered = { readonly accounts: KeptAccounts; readonly logins: readonly Login[] }

function runsOf({ record, facts }: Listed): Pick<Chat, 'model' | 'login' | 'next'> {
  const model = facts?.model.effective ?? record.modelKey
  const next = facts?.pendingModel ?? record.pendingModelKey ?? null
  return { model, login: providerFamilyOfSetting(model) as LoginId, next: next === null || next === model ? null : { model: next, login: providerFamilyOfSetting(next) as LoginId } }
}

function chatOf(chat: Listed, logs: ChatLogs | null, offered: Offered): Chat {
  const { record, facts } = chat
  const { model, login, next } = runsOf(chat)
  const account = accountThatSent(offered.accounts, facts?.usage.modelSpend, login)
  const served = account === undefined ? undefined : offered.logins.find(each => each.id === login && each.account_id === account)
  const binding = served === undefined ? undefined : bindingOf(served, model)
  const context = facts?.usage.context
  const log = logs?.facts(chat.name) ?? null
  return {
    id: chat.id,
    title: chatTitleOf(record, chat.home),
    face: chat.face,
    mode: facts?.permissionMode ?? record.permissionMode ?? 'default',
    model,
    login,
    ...(account === undefined ? {} : { account_id: account }),
    ...(binding === undefined ? {} : { binding }),
    next,
    context: context === undefined || context.usedTokens === null ? null : { used: Math.max(0, Math.round(context.usedTokens)), window: Math.max(0, Math.round(context.window)) },
    spent_usd: served?.billing !== 'metered' || facts === null || (facts.usage.hasUnknownModelCost && facts.usage.totalCostUSD === 0) ? null : Math.max(0, facts.usage.totalCostUSD),
    activity: activityOf(chat),
    last: log?.last ?? null,
    head: log?.head ?? 0,
    unread: log?.unread ?? 0,
    crew: crewOf(facts, offered),
  }
}

export function doorDirectory(needs: DirectoryNeeds): DoorDirectory {
  const facesPath = join(needs.folder, 'chat', FACES_OF_OTHER_HOMES)
  const reads = new Map<string, { readonly key: string; readonly value: unknown }>()
  const asksHeard: Array<(chat: ChatName, read: SessionAsksV1 | null) => void> = []
  const askHeard: Array<(ask: LiveAsk) => void> = []
  const leftHeard: Array<(chat: ChatName) => void> = []
  const seenAsks = new Set<string>()
  const watched = new Map<string, Watched>()
  let logs: ChatLogs | null = null
  let sent = new Map<ChatId, Listed>()
  let body = ''
  let rev = 0
  let revsThrough = 0
  let reserving = false
  let primed = false
  let mutesChanged = false
  let running = false
  let attendedNow = false
  let floor: ReturnType<typeof startInterval> | null = null
  let soon: ReturnType<typeof startTimeout> | null = null

  const fresh = <T>(path: string, read: () => T | null): T | null => {
    let key = 'absent'
    try {
      const found = statSync(path)
      key = `${found.mtimeMs}:${found.size}:${found.ino}`
    } catch {
      reads.delete(path)
      return null
    }
    const held = reads.get(path)
    if (held?.key === key) return held.value as T | null
    const value = read()
    reads.set(path, { key, value })
    return value
  }

  const facesOfOtherHomes = (): Faces => fresh(facesPath, () => JSON.parse(readFileSync(facesPath, 'utf8')) as Faces) ?? {}

  const facedIn = (profile: ServedProfile, remembered: Faces): Faced[] => {
    const keptOf = (record: ConcourseWorkerRecordV1): Deity | undefined => deityOf(record.phoneFace) ?? deityOf(remembered[chatIdOf({ profile: profile.id, session: record.sessionId })])
    const seen = faced(listedOf(readSessionWorkers(profile.daemonDir)), keptOf)
    if (!profile.own || seen.every(({ record, face }) => record.phoneFace === face)) return seen
    const kept = updateConcourseWorkers(workers => {
      for (const { record, face } of faced(listedOf(workers), keptOf)) record.phoneFace = face
    }, profile.daemonDir)
    return faced(listedOf(kept), keptOf)
  }

  const listedIn = (profile: ServedProfile, remembered: Faces): Listed[] =>
    facedIn(profile, remembered).map(({ record, face }) => {
      const name = { profile: profile.id, session: record.sessionId }
      const asksRead = fresh(sessionAsksPath(record.sessionId, profile.daemonDir), () => readSessionAsks(record.sessionId, profile.daemonDir))
      return {
        name,
        home: profile.home,
        id: chatIdOf(name),
        record,
        face,
        facts: fresh(sessionFactsPath(record.sessionId, profile.daemonDir), () => readSessionFacts(record.sessionId, profile.daemonDir)),
        asksRead,
        asks: (asksRead?.asks ?? []).map(ask => liveAskOf(name, ask)),
        place: { transcript: workerTranscriptPath(record, profile.home), workspace: record.workspaceId },
      }
    })

  const listed = (served: readonly ServedProfile[]): Listed[] => {
    let remembered: Faces = {}
    try {
      remembered = facesOfOtherHomes()
    } catch (error) {
      logForDebugging(`[phone-door] ${facesPath} could not be read, so the chats of other profiles are given their faces anew: ${errorMessage(error)}`, { level: 'warn' })
    }
    const chats = served.flatMap(profile => {
      try {
        return listedIn(profile, remembered)
      } catch (error) {
        logForDebugging(`[phone-door] the chats of profile ${profile.id} could not be listed: ${errorMessage(error)}`, { level: 'warn' })
        return []
      }
    })
    const others = Object.fromEntries(chats.flatMap(chat => (served.some(profile => profile.own && profile.id === chat.name.profile) ? [] : [[chat.id, chat.face] as const])))
    if (Object.entries(others).some(([id, face]) => remembered[id] !== face)) {
      try {
        mkdirSync(dirname(facesPath), { recursive: true, mode: 0o700 })
        publishAtomicSync(facesPath, `${JSON.stringify(others)}\n`, { mode: 0o600 })
      } catch (error) {
        logForDebugging(`[phone-door] the faces of other profiles’ chats could not be kept in ${facesPath}: ${errorMessage(error)}`, { level: 'warn' })
      }
    }
    return chats
  }

  const folderIdOf = (profile: number, workspace: string): FolderId => `${profile}.${createHash('sha256').update(workspace).digest('hex').slice(0, 12)}` as FolderId

  const directoryOf = (served: readonly ServedProfile[], chats: readonly Listed[]): Omit<Directory, 'rev'> => ({
    profiles: served.map(profile => {
      const held = chats.filter(chat => chat.name.profile === profile.id)
      const logins = loginsNow(withLocalModelsInUse(needs.logins(profile), held.map(runsOf)), Date.now())
      const accounts = fresh(join(profile.daemonDir, ACCOUNTS_KEPT), () => accountsKeptIn(profile.daemonDir)) ?? {}
      const folders = new Map<string, Chat[]>()
      for (const chat of held) folders.set(chat.record.workspaceId, [...(folders.get(chat.record.workspaceId) ?? []), chatOf(chat, logs, { accounts, logins })])
      return {
        id: String(profile.id) as ProfileId,
        name: profile.name,
        logins,
        folders: [...folders].map(
          ([workspace, held]): Folder => ({
            id: folderIdOf(profile.id, workspace),
            name: folderNameOf(workspace),
            chats: held,
          }),
        ),
      }
    }),
  })

  const hearing = (what: string, each: () => void): void => {
    try {
      each()
    } catch (error) {
      logForDebugging(`[phone-door] a part failed on ${what}: ${errorMessage(error)}`, { level: 'warn' })
    }
  }

  const keepFloor = (): void => {
    const wanted = running && (attendedNow || [...watched.values()].some(held => held.asks === null))
    if (wanted && floor === null) {
      floor = startInterval(() => {
        look()
        needs.onLook()
      }, LOOKS_ANYWAY_EVERY_MS)
      floor.unref?.()
    }
    if (!wanted && floor !== null) {
      stopInterval(floor)
      floor = null
    }
  }

  const watching = (place: string, only: readonly string[] | null, lost?: () => void): FSWatcher | null => {
    try {
      const watch = watchPlace(place, (_event, name) => {
        if (only === null || name === null || only.includes(name)) lookSoon()
      })
      watch.on('error', error => {
        logForDebugging(`[phone-door] the watch on ${place} failed, so a change there is seen only at the next look: ${errorMessage(error)}`, { level: 'warn' })
        watch.close()
        lost?.()
      })
      watch.unref()
      return watch
    } catch (error) {
      logForDebugging(`[phone-door] ${place} could not be watched, so a change there is seen only at the next look: ${errorMessage(error)}`, { level: 'warn' })
      return null
    }
  }

  const watchingFolder = (profile: ServedProfile, folder: string, lost?: () => void): FSWatcher | null => {
    const stands = profile.own ? ensureDirInDaemonHome('the phone’s door', folder, profile.daemonDir) : existsSync(folder)
    return stands ? watching(folder, null, lost) : null
  }

  const closed = (held: Watched): void => {
    held.asks?.close()
    held.asks = null
    for (const watch of held.attended.splice(0)) watch.close()
  }

  const keepWatches = (served: readonly ServedProfile[]): void => {
    const wanted = new Set(running ? served.map(profile => profile.daemonDir) : [])
    for (const [dir, held] of watched) {
      if (wanted.has(dir)) continue
      closed(held)
      watched.delete(dir)
    }
    for (const profile of running ? served : []) {
      const dir = profile.daemonDir
      const held = watched.get(dir) ?? { asks: null, attended: [] }
      watched.set(dir, held)
      if (held.asks === null) {
        held.asks = watchingFolder(profile, sessionAsksDir(dir), () => {
          held.asks = null
          keepFloor()
        })
      }
      if (attendedNow && held.attended.length === 0 && (profile.own || existsSync(dir))) {
        held.attended = [watching(dir, [basename(concourseWorkersPath(dir)), LOGINS_KEPT, ACCOUNTS_KEPT]), watchingFolder(profile, sessionFactsDir(dir))].filter(watch => watch !== null)
      }
      if (!attendedNow) for (const watch of held.attended.splice(0)) watch.close()
    }
    keepFloor()
  }

  const settle = (): void => {
    const served = needs.profiles()
    keepWatches(served)
    const chats = listed(served)
    logs?.listed(chats)
    const next = new Map(chats.map(chat => [chat.id, chat] as const))
    const built = JSON.stringify(soundDirectory(directoryOf(served, chats)))
    const before = sent
    const changed = built !== body || !primed || mutesChanged
    const nextRev = Math.max(Date.now(), rev + 1)
    if (changed && nextRev > revsThrough) reserveAhead()
    else if (changed) {
      if (revsThrough - nextRev < REVS_RESERVED_AHEAD / 2) reserveAhead()
      mutesChanged = false
      body = built
      rev = nextRev
      sent = next
      needs.tell(frameOf())
      for (const [id, chat] of before) {
        if (!next.has(id)) for (const heard of leftHeard) hearing('a chat leaving', () => heard(chat.name))
      }
    } else {
      sent = next
    }
    for (const chat of chats) {
      if (before.get(chat.id)?.asksRead !== chat.asksRead) for (const heard of asksHeard) hearing('a reading of asks', () => heard(chat.name, chat.asksRead))
      for (const ask of chat.asks) {
        const seen = `${chat.id} ${ask.id}`
        if (seenAsks.has(seen)) continue
        seenAsks.add(seen)
        if (primed) for (const heard of askHeard) hearing('a new ask', () => heard(ask))
      }
    }
    primed = true
  }

  const frameOf = (): MachineFrame => ({ kind: 'directory', directory: { rev, ...(JSON.parse(body) as Omit<Directory, 'rev'>) } })

  const reserveAhead = (): void => {
    if (reserving) return
    reserving = true
    needs.revs
      .reserve(Math.max(Date.now(), rev))
      .then(
        through => {
          if (through !== null) revsThrough = Math.max(revsThrough, through)
        },
        error => logForDebugging(`[phone-door] the directory’s revisions could not be reserved ahead: ${errorMessage(error)}`, { level: 'warn' }),
      )
      .finally(() => {
        reserving = false
        lookSoon()
      })
  }

  const look = (): void => {
    try {
      settle()
    } catch (error) {
      logForDebugging(`[phone-door] the directory could not be built: ${errorMessage(error)}`, { level: 'error' })
    }
  }

  const lookSoon = (): void => {
    if (!running || soon !== null) return
    soon = startTimeout(() => {
      soon = null
      look()
    }, LOOKS_AFTER_MS)
    soon.unref?.()
  }

  return {
    frame: frameOf,
    place: chat => sent.get(chatIdOf(chat))?.place ?? null,
    workspaceOf(folder) {
      const chat = [...sent.values()].find(listed => folderIdOf(listed.name.profile, listed.place.workspace) === folder)
      return chat === undefined ? null : { profile: chat.name.profile, workspace: chat.place.workspace }
    },
    onAsksRead: heard => void asksHeard.push(heard),
    onAsk: heard => void askHeard.push(heard),
    onChatLeft: heard => void leftHeard.push(heard),
    chatLogs(given) {
      logs = given
      if (attendedNow) lookSoon()
    },
    mutesChanged() {
      mutesChanged = true
      if (running) look()
    },
    chatChanged() {
      if (attendedNow) lookSoon()
    },
    attended(phones) {
      if (!running) return
      if (phones === 0) {
        attendedNow = false
        return keepWatches(needs.profiles())
      }
      if (attendedNow) return
      attendedNow = true
      keepWatches(needs.profiles())
      look()
      needs.onLook()
    },
    look() {
      if (running) look()
    },
    start() {
      const begun = needs.revs.begin()
      rev = begun.floor
      revsThrough = begun.through
      running = true
      settle()
    },
    stop() {
      running = false
      keepWatches([])
      if (soon !== null) stopTimeout(soon)
      soon = null
    },
  }
}
