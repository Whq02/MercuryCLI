import { basename, dirname, join } from 'node:path'
import { createProjectionFeed, HEARTBEAT_MS, type ProjectionFeedHandle } from '../../../engine/connector/projectionFeed.js'
import { readSessionAsks, readSessionFacts, readSessionTail, sessionTailDir, sessionTailPath, type SessionAsksV1, type SessionTailV1 } from '../../../engine/connector/seatProjections.js'
import { sleep } from '../../../platform/async/sleep.js'
import { startImmediate } from '../../../platform/async/timers.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { chatIdOf, chatNameOf, liveAskOf, type ChatFacts, type ChatName, type Connection, type Door, type Heard, type Placed } from '../seam.js'
import type { PermissionAsk } from '../wire/session.ts'
import type { ChatId } from '../wire/directory.ts'
import { readSessionWorkers, workerPidAlive } from '../../concourse-workers/concourseWorkers.js'
import { lineIdOf, type Logged } from './entries.js'
import { knownFacts } from './known.js'
import { openChatLog, type AsksHeard, type ChatLog, type LineFate, type ReadSpan, type WindowStart } from './log.js'
import type { Lines } from './lines.js'
import { liveTextOf, partialsOf, retractionOf, type LivePartial, type Told } from './tail.js'

const BURST_ENTRIES = 200
const HELD_BYTES = 1024 * 1024
const HELD_WAIT_MS = 5
const IDLE_BEAT_MS = 2000
const KNOWN_WITHIN_MS = 10_000
const KNOWN_LOOK_MS = 100

type Page = { next: number; readonly last: number; readonly before: number; readonly start: WindowStart }
type Watcher = { readonly from: Connection; readonly start: WindowStart; readonly pages: Page[]; sent: number; told: boolean; pumping: boolean; left: boolean; live: Told | null }

type HeldInput = (requestId: string, agentId: string, callId: string, tool: string) => Record<string, unknown> | undefined

type ChildSight = { full?: PermissionAsk; devices: Set<Connection['device']>; blind: WeakSet<Connection> }

type OpenChat = {
  readonly id: ChatId
  readonly name: ChatName
  readonly daemonDir: string | undefined
  readonly log: ChatLog
  readonly heldInput: HeldInput
  readonly feed: ProjectionFeedHandle | null
  readonly tailFeed: ProjectionFeedHandle | null
  firstRead: Promise<void>
  readonly watchers: Map<Connection, Watcher>
  tail: SessionTailV1 | null
  partials: number
}

export type Spoke = { readonly held: LineFate } | ({ readonly held: null } & ReadSpan)

export type Watches = {
  watch(from: Connection, frame: Heard<'watch'>): void
  earlier(from: Connection, frame: Heard<'earlier'>): void
  unwatch(from: Connection): void
  listed(chats: readonly Placed[]): void
  facts(chat: ChatName): ChatFacts | null
  ready(): Promise<void>
  missingInput(chat: ChatId, requestId: string): string | undefined
  shownChildCall(from: Connection, chat: ChatId, requestId: string): PermissionAsk | undefined
  read(chat: ChatId): Promise<void>
  spoke(chat: ChatId, line: string): Promise<Spoke | undefined>
  begunBy(profile: number, line: string): ChatId | null
  asks(chat: ChatName, read: SessionAsksV1 | null): void
  left(chat: ChatName): void
  end(): void
}

function breathe(): Promise<void> {
  return new Promise(resolve => startImmediate(resolve))
}

export function createWatches(door: Pick<Door, 'place' | 'chatChanged' | 'profile' | 'folder'>, lines: Lines, knownWithinMs = KNOWN_WITHIN_MS): Watches {
  const chats = new Map<ChatId, OpenChat>()
  const watching = new Map<Connection, OpenChat>()
  const intents = new WeakMap<Connection, number>()
  const closed = new WeakSet<Connection>()
  const shown = new WeakMap<Logged, ChildSight>()
  const known = knownFacts(door.folder)
  let ended = false

  const markOf = (chat: OpenChat): number | null => known.of(chat.id)?.mark ?? null

  const remembered = (chat: OpenChat): void => {
    if (chats.get(chat.id) !== chat) return
    const moved = known.moved(chat.id)
    const mark = markOf(chat) ?? (moved === undefined ? chat.log.baseline() : chat.log.rebased(moved.seen))
    const kept = chat.log.kept(mark)
    if (kept !== null && kept.head >= (known.of(chat.id)?.head ?? 0)) known.keep(chat.id, kept)
  }

  const coveredTo = (chat: OpenChat, n: number): void => {
    if (chats.get(chat.id) !== chat || n <= (markOf(chat) ?? chat.log.baseline())) return
    const kept = chat.log.kept(n)
    if (kept === null) return
    const before = known.of(chat.id)?.unread
    known.keep(chat.id, kept)
    if (before !== kept.unread) door.chatChanged(chat.name)
  }

  const stream = (chat: OpenChat, watcher: Watcher): void => {
    if (watcher.left || !watcher.told || watcher.sent < chat.log.head()) return
    const seq = (): number => (chat.partials += 1)
    const tell = (partial: LivePartial): void => {
      watcher.from.tell({ kind: 'partial', chat: chat.id, offset: partial.offset, row: partial.row })
    }
    const retraction = retractionOf(chat.name.session, watcher.live, chat.tail, seq)
    if (retraction !== null) tell(retraction)
    const text = liveTextOf(chat.tail)
    const next = partialsOf(chat.name.session, retraction === null ? watcher.live : null, text !== null && chat.log.holdsText(text.message, text.block) ? null : text, seq)
    for (const partial of next.partials) tell(partial)
    watcher.live = next.told
  }

  const tellEntry = (chat: OpenChat, from: Connection, logged: Logged): void => {
    const entry = lines.dressed(logged.entry)
    const frame = { kind: 'entry' as const, chat: chat.id, n: logged.n, at: logged.at, entry }
    if (entry.is !== 'ask' || entry.request.agent_id === undefined || chat.log.openAsk(entry.id) !== logged) return from.tell(frame)
    let sight = shown.get(logged)
    if (!sight) shown.set(logged, (sight = { devices: new Set(), blind: new WeakSet() }))
    if (sight.blind.has(from)) return from.tell(frame)
    if (sight.full === undefined) {
      if (chat.log.missingInput(entry.id) === undefined) sight.full = entry.request
      else {
        const { agent_id, tool_name, tool_use_id } = entry.request
        const input = chat.heldInput(entry.id, agent_id, tool_use_id, tool_name)
        if (input !== undefined) sight.full = { kind: 'tool', agent_id, tool_name, tool_use_id, input }
      }
    }
    if (sight.full === undefined) {
      from.tell(frame)
      sight.blind.add(from)
    } else {
      from.tell({ ...frame, entry: { ...entry, request: sight.full } })
      sight.devices.add(from.device)
    }
  }

  const burst = (chat: OpenChat, watcher: Watcher, from: number, to: number): number => {
    let next = from
    for (let told = 0; told < BURST_ENTRIES && next <= to; told++) {
      const logged = chat.log.entry(next)
      if (logged === undefined) break
      tellEntry(chat, watcher.from, logged)
      next += 1
    }
    return next
  }

  const pump = async (chat: OpenChat, watcher: Watcher): Promise<void> => {
    if (watcher.pumping) return
    watcher.pumping = true
    try {
      for (;;) {
        if (watcher.left) return
        const page = watcher.told ? watcher.pages[0] : undefined
        if (page === undefined && watcher.sent >= chat.log.head()) {
          if (watcher.told) break
          watcher.told = true
          watcher.from.tell({ kind: 'watching', chat: chat.id, head: chat.log.head(), ...watcher.start })
          continue
        }
        if (watcher.from.backlog() > HELD_BYTES) {
          await sleep(HELD_WAIT_MS)
          continue
        }
        if (page === undefined) {
          watcher.sent = burst(chat, watcher, watcher.sent + 1, chat.log.head()) - 1
          coveredTo(chat, watcher.sent)
        } else {
          page.next = burst(chat, watcher, page.next, page.last)
          if (page.next > page.last) {
            watcher.pages.shift()
            watcher.from.tell({ kind: 'page', chat: chat.id, before: page.before, ...page.start })
          }
        }
        await breathe()
      }
      stream(chat, watcher)
    } finally {
      watcher.pumping = false
    }
  }

  const gainedBy = (chat: OpenChat, gained: number): void => {
    remembered(chat)
    if (gained === 0 || chats.get(chat.id) !== chat) return
    for (const watcher of chat.watchers.values()) void pump(chat, watcher).catch(passedOver)
    door.chatChanged(chat.name)
  }

  const followTail = (chat: OpenChat): void => {
    if (chat.tailFeed === null) return
    if (chat.watchers.size === 0) {
      chat.tailFeed.stop()
      chat.tail = null
      return
    }
    chat.tailFeed.armWatcher()
    chat.tailFeed.armTimer()
  }

  const refresh = async (chat: OpenChat): Promise<void> => {
    gainedBy(chat, await chat.log.read())
    if (chats.get(chat.id) !== chat) return
    chat.feed?.armTimer()
    followTail(chat)
  }

  const asksHeard = (name: ChatName, read: SessionAsksV1 | null): AsksHeard => {
    const unnamed = (read?.asks ?? []).filter(ask => ask.named !== true)
    return { open: unnamed.map(ask => liveAskOf(name, ask)), settled: read?.settled ?? [], unwaited: new Set(unnamed.flatMap(ask => (ask.virtual === true ? [ask.requestId] : []))) }
  }

  const heard = (chat: OpenChat, daemonDir: string): void => {
    chat.tail = readSessionTail(chat.name.session, daemonDir)
    for (const watcher of chat.watchers.values()) stream(chat, watcher)
  }

  const opened = (id: ChatId, name: ChatName, transcript: string, whole: boolean, daemonDirOf = (profile: number) => door.profile(profile)?.daemonDir): OpenChat => {
    const held = chats.get(id)
    if (held !== undefined && (held.feed !== null || !whole)) return held
    const daemonDir = daemonDirOf(name.profile)
    const readAsks = () => daemonDir === undefined ? null : readSessionAsks(name.session, daemonDir)
    const heldInput: HeldInput = (requestId, agentId, callId, tool) => {
      const ask = readAsks()?.asks.find(row => row.named && row.requestId === requestId && row.agentId === agentId && row.toolUseId === callId && row.toolName === tool)
      if (!ask || !Object.values(readSessionWorkers(daemonDir)).some(rec => rec.sessionId === name.session && rec.endedAt === undefined && workerPidAlive(rec))) return undefined
      return ask.input !== null && typeof ask.input === 'object' && !Array.isArray(ask.input) ? ask.input : undefined
    }
    const stored = known.of(id)
    const log = openChatLog(name.session, transcript, join(door.folder, 'chat', 'asks', `${id}.jsonl`), () => asksHeard(name, readAsks()), { whole, since: known.since, ...(stored === undefined ? {} : { known: stored }) })
    const tailPath = daemonDir === undefined ? null : sessionTailPath(name.session, daemonDir)
    const beat = (): number => (log.turn() === null ? IDLE_BEAT_MS : HEARTBEAT_MS)
    const chat: OpenChat = {
      id,
      name,
      daemonDir,
      log,
      heldInput,
      feed: whole ? createProjectionFeed(dirname(transcript), transcript, () => void refresh(chat).catch(passedOver), beat, { createDir: false, filename: basename(transcript) }) : null,
      tailFeed: !whole || daemonDir === undefined || tailPath === null ? null : createProjectionFeed(sessionTailDir(daemonDir), tailPath, () => heard(chat, daemonDir), beat, { createDir: false, filename: basename(tailPath) }),
      firstRead: Promise.resolve(),
      watchers: new Map(),
      tail: null,
      partials: 0,
    }
    chats.set(id, chat)
    chat.feed?.armWatcher()
    chat.firstRead = refresh(chat).catch(passedOver)
    return chat
  }

  const readFromItsTranscript = async (id: ChatId): Promise<OpenChat | undefined> => {
    const name = chatNameOf(id)
    const place = name === null ? null : door.place(name)
    const chat = chats.get(id) ?? (name === null || place === null || ended ? undefined : opened(id, name, place.transcript, false))
    if (chat === undefined) return undefined
    try {
      do {
        chat.log.fromItsTranscript()
        await refresh(chat)
      } while (!chat.log.fromItsTranscript())
      return chat
    } catch (error) {
      passedOver(error)
      return undefined
    }
  }

  const waitingIn = (chat: OpenChat): ReadonlySet<string> => {
    const queue = chat.daemonDir === undefined ? [] : (readSessionFacts(chat.name.session, chat.daemonDir)?.queue ?? [])
    return new Set(queue.flatMap(line => (line.uuid === undefined ? [] : [lineIdOf(chat.name.session, line.uuid)])))
  }

  const leave = (from: Connection): void => {
    const chat = watching.get(from)
    if (chat === undefined) return
    watching.delete(from)
    const watcher = chat.watchers.get(from)
    if (watcher !== undefined) watcher.left = true
    chat.watchers.delete(from)
    followTail(chat)
  }

  const intend = (from: Connection): number => {
    const before = intents.get(from)
    if (before === undefined) {
      from.onClose(() => {
        closed.add(from)
        leave(from)
      })
    }
    const intent = (before ?? 0) + 1
    intents.set(from, intent)
    leave(from)
    return intent
  }

  const enter = async (from: Connection, frame: Heard<'watch'>): Promise<void> => {
    const intent = intend(from)
    const name = chatNameOf(frame.chat)
    const place = name === null ? null : door.place(name)
    if (name === null || place === null) {
      from.tell({ kind: 'gone', chat: frame.chat })
      return
    }
    const chat = opened(chatIdOf(name), name, place.transcript, true)
    await refresh(chat)
    if (ended || closed.has(from) || intents.get(from) !== intent) return
    if (chats.get(chat.id) !== chat || frame.after > chat.log.head()) {
      from.tell({ kind: 'gone', chat: frame.chat })
      return
    }
    const start = frame.after > 0 || frame.least === undefined ? { first: frame.after + 1 } : chat.log.window(frame.least, waitingIn(chat))
    const watcher: Watcher = { from, start, pages: [], sent: start.first - 1, told: false, pumping: false, left: false, live: null }
    chat.watchers.set(from, watcher)
    watching.set(from, chat)
    followTail(chat)
    await pump(chat, watcher)
  }

  return {
    watch(from, frame) {
      if (ended || closed.has(from)) return
      void enter(from, frame).catch(passedOver)
    },
    earlier(from, frame) {
      if (ended || closed.has(from)) return
      const chat = watching.get(from)
      const watcher = chat?.watchers.get(from)
      const named = chatNameOf(frame.chat)
      if (chat === undefined || watcher === undefined || named === null || chatIdOf(named) !== chat.id || frame.before > chat.log.head() + 1) {
        from.tell({ kind: 'gone', chat: frame.chat })
        return
      }
      const start = chat.log.page(frame.before, frame.least)
      watcher.pages.push({ next: start.first, last: frame.before - 1, before: frame.before, start })
      void pump(chat, watcher).catch(passedOver)
    },
    unwatch(from) {
      if (ended || closed.has(from)) return
      intend(from)
    },
    listed(placed) {
      if (ended) return
      const daemonDirs = new Map<number, string | undefined>()
      const daemonDirOf = (profile: number): string | undefined => {
        if (!daemonDirs.has(profile)) daemonDirs.set(profile, door.profile(profile)?.daemonDir)
        return daemonDirs.get(profile)
      }
      for (const { name, place } of placed) {
        const id = chatIdOf(name)
        const held = chats.get(id)
        if (held === undefined) opened(id, name, place.transcript, false, daemonDirOf)
        else void refresh(held).catch(passedOver)
      }
    },
    facts(name) {
      const id = chatIdOf(name)
      const stored = known.of(id)
      const fallback = stored === undefined ? null : { head: stored.head, last: null, unread: stored.unread }
      const chat = chats.get(id)
      const live = chat === undefined ? null : chat.log.facts(markOf(chat) ?? chat.log.baseline())
      return live === null || (fallback !== null && live.head < fallback.head) ? fallback : live
    },
    async ready() {
      await Promise.all([...chats.values()].map(chat => chat.firstRead))
    },
    missingInput(chat, requestId) {
      const log = chats.get(chat)?.log
      const logged = log?.openAsk(requestId)
      return logged && shown.get(logged)?.full ? undefined : log?.missingInput(requestId)
    },
    shownChildCall(from, chat, requestId) {
      const logged = chats.get(chat)?.log.openAsk(requestId)
      const sight = logged && shown.get(logged)
      return sight?.devices.has(from.device) && !sight.blind.has(from) ? sight.full : undefined
    },
    async read(id) {
      await readFromItsTranscript(id)
    },
    async spoke(id, line) {
      const until = Date.now() + knownWithinMs
      for (;;) {
        const chat = await Promise.race([readFromItsTranscript(id), sleep(Math.max(0, until - Date.now())).then(() => undefined)])
        const fate = chat?.log.line(line) ?? null
        if (fate !== null) return { held: fate }
        const read = chat?.log.readThrough() ?? null
        if (read !== null) return { held: null, ...read }
        if (Date.now() >= until) return undefined
        await sleep(KNOWN_LOOK_MS)
      }
    },
    begunBy(profile, line) {
      for (const chat of chats.values()) {
        if (chat.name.profile === profile && chat.log.begunBy() === line) return chat.id
      }
      return null
    },
    asks(name, read) {
      const chat = chats.get(chatIdOf(name))
      if (chat === undefined) return
      gainedBy(chat, chat.log.asked(asksHeard(name, read)))
      if (chat.feed === null) void refresh(chat).catch(passedOver)
    },
    left(name) {
      const chat = chats.get(chatIdOf(name))
      if (chat === undefined) return
      chats.delete(chat.id)
      known.drop(chat.id)
      chat.feed?.stop()
      chat.tailFeed?.stop()
      for (const watcher of chat.watchers.values()) {
        watcher.left = true
        watching.delete(watcher.from)
        watcher.from.tell({ kind: 'gone', chat: chat.id })
      }
      chat.watchers.clear()
    },
    end() {
      ended = true
      for (const chat of chats.values()) {
        chat.feed?.stop()
        chat.tailFeed?.stop()
        for (const watcher of chat.watchers.values()) watcher.left = true
      }
      chats.clear()
      watching.clear()
    },
  }
}
