import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  readSessionAsks,
  readSessionFacts,
  sessionAsksPath,
  sessionFactsPath,
  type SessionAsksV1,
  type SessionFactsV1,
} from '../../engine/connector/seatProjections.js'
import { providerFamilyOfSetting } from '../../models/catalogue/modelTransition.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { headBriefLabel } from '../../screen/concourse-model/olderChats.js'
import { sessionTitleOf } from '../../screen/concourse-model/sessionNaming.js'
import { workerTranscriptPath } from '../../screen/concourse-model/workerTranscript.js'
import type { ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { readSessionWorkers } from '../concourse-workers/store.js'
import { type ChatLogs, type ChatName, type ChatPlace, chatIdOf, type LiveAsk, liveAskOf, type ServedProfile } from './seam.ts'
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

const BEAT_MS = 400
const SUMMARY_CHARS = 80
const TITLE_CHARS = 48
const PROJECT_CONFIG_FOLDER = '.mercury'

type Listed = {
  readonly name: ChatName
  readonly id: ChatId
  readonly record: ConcourseWorkerRecordV1
  readonly facts: SessionFactsV1 | null
  readonly asksRead: SessionAsksV1 | null
  readonly asks: readonly LiveAsk[]
  readonly place: ChatPlace
}

type DirectoryNeeds = {
  readonly profile: ServedProfile
  readonly profileName: string
  readonly logins: () => readonly Login[]
  readonly tell: (frame: MachineFrame) => void
}

export type DoorDirectory = {
  frame(): MachineFrame
  place(chat: ChatName): ChatPlace | null
  asksOf(chat: ChatName): readonly LiveAsk[]
  onAsksRead(heard: (chat: ChatName, read: SessionAsksV1 | null) => void): void
  onAsk(heard: (ask: LiveAsk) => void): void
  onChatLeft(heard: (chat: ChatName) => void): void
  chatLogs(logs: ChatLogs): void
  chatChanged(): void
  loginsChanged(): void
  start(): void
  stop(): void
}

const iso = (ms: number): string => new Date(ms).toISOString()

function faceOf(session: string): Deity {
  return DEITIES[createHash('sha256').update(session).digest().readUInt32BE(0) % DEITIES.length]!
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

function crewOf(facts: SessionFactsV1 | null): Crewmate[] {
  return (facts?.work ?? []).flatMap(row => {
    if (row.kind !== 'agent') return []
    const status: Crewmate['status'] = row.status === 'running' ? 'running' : row.status === 'completed' ? 'completed' : row.status === 'failed' ? 'failed' : 'stopped'
    return [{ id: row.id as CrewmateId, name: row.name, model: row.model ?? '', status, doing: row.activity ?? row.description ?? '' }]
  })
}

function chatOf(chat: Listed, logs: ChatLogs | null): Chat {
  const { record, facts } = chat
  const model = facts?.model.effective ?? record.modelKey
  const next = facts?.pendingModel ?? record.pendingModelKey ?? null
  const context = facts?.usage.context
  const log = logs?.facts(chat.name) ?? null
  return {
    id: chat.id,
    title: sessionTitleOf(record, () => headBriefLabel(record, TITLE_CHARS)),
    face: faceOf(record.sessionId),
    mode: facts?.permissionMode ?? record.permissionMode ?? 'default',
    model,
    login: providerFamilyOfSetting(model) as LoginId,
    next: next === null || next === model ? null : { model: next, login: providerFamilyOfSetting(next) as LoginId },
    context: context === undefined || context.usedTokens === null ? null : { used: Math.max(0, Math.round(context.usedTokens)), window: Math.max(0, Math.round(context.window)) },
    spent_usd: facts === null || (facts.usage.hasUnknownModelCost && facts.usage.totalCostUSD === 0) ? null : Math.max(0, facts.usage.totalCostUSD),
    activity: activityOf(chat),
    last: log?.last ?? null,
    head: log?.head ?? 0,
    unread: log?.unread ?? 0,
    crew: crewOf(facts),
  }
}

export function doorDirectory(needs: DirectoryNeeds): DoorDirectory {
  const dir = needs.profile.daemonDir
  const profile = needs.profile.id
  const reads = new Map<string, { readonly key: string; readonly value: unknown }>()
  const asksHeard: Array<(chat: ChatName, read: SessionAsksV1 | null) => void> = []
  const askHeard: Array<(ask: LiveAsk) => void> = []
  const leftHeard: Array<(chat: ChatName) => void> = []
  const seenAsks = new Set<string>()
  let logs: ChatLogs | null = null
  let sent = new Map<ChatId, Listed>()
  let body = ''
  let rev = 0
  let primed = false
  let stale = true
  let beat: ReturnType<typeof startInterval> | null = null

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

  const listed = (): Listed[] =>
    Object.values(readSessionWorkers(dir))
      .filter(record => record.endedAt === undefined)
      .sort((one, other) => one.spawnedAt - other.spawnedAt || one.sessionId.localeCompare(other.sessionId))
      .map(record => {
        const name = { profile, session: record.sessionId }
        const asksRead = fresh(sessionAsksPath(record.sessionId, dir), () => readSessionAsks(record.sessionId, dir))
        return {
          name,
          id: chatIdOf(name),
          record,
          facts: fresh(sessionFactsPath(record.sessionId, dir), () => readSessionFacts(record.sessionId, dir)),
          asksRead,
          asks: (asksRead?.asks ?? []).map(ask => liveAskOf(name, ask)),
          place: { transcript: workerTranscriptPath(record), workspace: record.workspaceId },
        }
      })

  const directoryOf = (chats: readonly Listed[]): Omit<Directory, 'rev'> => {
    const folders = new Map<string, Chat[]>()
    for (const chat of chats) folders.set(chat.record.workspaceId, [...(folders.get(chat.record.workspaceId) ?? []), chatOf(chat, logs)])
    return {
      profiles: [
        {
          id: String(profile) as ProfileId,
          name: needs.profileName,
          logins: needs.logins(),
          folders: [...folders].map(
            ([workspace, held]): Folder => ({
              id: `${profile}.${createHash('sha256').update(workspace).digest('hex').slice(0, 12)}` as FolderId,
              name: folderNameOf(workspace),
              chats: held,
            }),
          ),
        },
      ],
    }
  }

  const hearing = (what: string, each: () => void): void => {
    try {
      each()
    } catch (error) {
      logForDebugging(`[phone-door] a part failed on ${what}: ${errorMessage(error)}`, { level: 'warn' })
    }
  }

  const settle = (): void => {
    stale = false
    const chats = listed()
    const next = new Map(chats.map(chat => [chat.id, chat] as const))
    const built = JSON.stringify(directoryOf(chats))
    const before = sent
    const changed = built !== body || !primed
    if (changed) {
      body = built
      rev = Math.max(Date.now(), rev + 1)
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

  const watched = (): string => {
    const paths = [join(dir, 'concourse-workers.json'), ...[...sent.values()].flatMap(chat => [sessionFactsPath(chat.record.sessionId, dir), sessionAsksPath(chat.record.sessionId, dir)])]
    return paths
      .map(path => {
        try {
          const found = statSync(path)
          return `${found.mtimeMs}:${found.size}:${found.ino}`
        } catch {
          return 'absent'
        }
      })
      .join(' ')
  }

  let watchedKey = ''

  const tick = (): void => {
    const key = watched()
    if (key === watchedKey && !stale) return
    watchedKey = key
    try {
      settle()
    } catch (error) {
      logForDebugging(`[phone-door] the directory could not be built: ${errorMessage(error)}`, { level: 'error' })
    }
  }

  return {
    frame: frameOf,
    place: chat => sent.get(chatIdOf(chat))?.place ?? null,
    asksOf: chat => sent.get(chatIdOf(chat))?.asks ?? [],
    onAsksRead: heard => void asksHeard.push(heard),
    onAsk: heard => void askHeard.push(heard),
    onChatLeft: heard => void leftHeard.push(heard),
    chatLogs(given) {
      logs = given
      stale = true
    },
    chatChanged() {
      stale = true
    },
    loginsChanged() {
      stale = true
    },
    start() {
      settle()
      watchedKey = watched()
      beat = startInterval(tick, BEAT_MS)
      beat.unref?.()
    },
    stop() {
      if (beat !== null) stopInterval(beat)
      beat = null
    },
  }
}
