import { basename, dirname } from 'node:path'
import { createProjectionFeed, HEARTBEAT_MS, type ProjectionFeedHandle } from '../../../engine/connector/projectionFeed.js'
import { sleep } from '../../../platform/async/sleep.js'
import { startImmediate } from '../../../platform/async/timers.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { chatIdOf, chatNameOf, type ChatFacts, type ChatName, type Connection, type Door, type Heard } from '../seam.js'
import type { ChatId } from '../wire/directory.ts'
import { openChatLog, type ChatLog } from './log.js'

const BURST_ENTRIES = 200
const HELD_BYTES = 1024 * 1024
const HELD_WAIT_MS = 5
const IDLE_BEAT_MS = 2000

type Watcher = { readonly from: Connection; sent: number; told: boolean; pumping: boolean; left: boolean }

type OpenChat = {
  readonly id: ChatId
  readonly name: ChatName
  readonly log: ChatLog
  readonly feed: ProjectionFeedHandle
  readonly watchers: Map<Connection, Watcher>
}

export type Watches = {
  watch(from: Connection, frame: Heard<'watch'>): void
  unwatch(from: Connection): void
  facts(chat: ChatName): ChatFacts | null
  left(chat: ChatName): void
  end(): void
}

function breathe(): Promise<void> {
  return new Promise(resolve => startImmediate(resolve))
}

export function createWatches(door: Pick<Door, 'place' | 'chatChanged'>): Watches {
  const chats = new Map<ChatId, OpenChat>()
  const watching = new Map<Connection, OpenChat>()
  const turns = new WeakMap<Connection, Promise<void>>()
  const known = new WeakSet<Connection>()
  const closed = new WeakSet<Connection>()

  const pump = async (chat: OpenChat, watcher: Watcher): Promise<void> => {
    if (watcher.pumping) return
    watcher.pumping = true
    try {
      while (!watcher.left && watcher.sent < chat.log.head()) {
        if (watcher.from.backlog() > HELD_BYTES) {
          await sleep(HELD_WAIT_MS)
          continue
        }
        for (let told = 0; told < BURST_ENTRIES && watcher.sent < chat.log.head(); told++) {
          const logged = chat.log.entry(watcher.sent + 1)
          if (logged === undefined) break
          watcher.from.tell({ kind: 'entry', chat: chat.id, n: logged.n, at: logged.at, entry: logged.entry })
          watcher.sent = logged.n
        }
        await breathe()
      }
      if (watcher.left || watcher.told) return
      watcher.told = true
      watcher.from.tell({ kind: 'watching', chat: chat.id, head: chat.log.head() })
    } finally {
      watcher.pumping = false
    }
  }

  const refresh = async (chat: OpenChat): Promise<void> => {
    const gained = await chat.log.read()
    if (gained === 0) return
    for (const watcher of chat.watchers.values()) void pump(chat, watcher).catch(passedOver)
    door.chatChanged(chat.name)
  }

  const opened = (id: ChatId, name: ChatName, transcript: string): OpenChat => {
    const held = chats.get(id)
    if (held !== undefined) return held
    const log = openChatLog(name.session, transcript)
    const chat: OpenChat = {
      id,
      name,
      log,
      feed: createProjectionFeed(dirname(transcript), transcript, () => void refresh(chat).catch(passedOver), () => (log.turn() === null ? IDLE_BEAT_MS : HEARTBEAT_MS), { createDir: false, filename: basename(transcript) }),
      watchers: new Map(),
    }
    chats.set(id, chat)
    chat.feed.armWatcher()
    chat.feed.armTimer()
    return chat
  }

  const leave = (from: Connection): void => {
    const chat = watching.get(from)
    if (chat === undefined) return
    watching.delete(from)
    const watcher = chat.watchers.get(from)
    if (watcher !== undefined) watcher.left = true
    chat.watchers.delete(from)
    chat.log.watchedBy(chat.watchers.size)
  }

  const inTurn = (from: Connection, act: () => void | Promise<void>): void => {
    if (!known.has(from)) {
      known.add(from)
      from.onClose(() => {
        closed.add(from)
        leave(from)
      })
    }
    turns.set(from, (turns.get(from) ?? Promise.resolve()).then(act).catch(passedOver))
  }

  const enter = async (from: Connection, frame: Heard<'watch'>): Promise<void> => {
    leave(from)
    const name = chatNameOf(frame.chat)
    const place = name === null ? null : door.place(name)
    if (name === null || place === null) {
      from.tell({ kind: 'gone', chat: frame.chat })
      return
    }
    const chat = opened(chatIdOf(name), name, place.transcript)
    await chat.log.read()
    if (closed.has(from)) return
    if (frame.after > chat.log.head()) {
      from.tell({ kind: 'gone', chat: frame.chat })
      return
    }
    const watcher: Watcher = { from, sent: frame.after, told: false, pumping: false, left: false }
    chat.watchers.set(from, watcher)
    watching.set(from, chat)
    if (chat.log.watchedBy(chat.watchers.size)) door.chatChanged(chat.name)
    await pump(chat, watcher)
  }

  return {
    watch(from, frame) {
      inTurn(from, () => enter(from, frame))
    },
    unwatch(from) {
      inTurn(from, () => leave(from))
    },
    facts: chat => chats.get(chatIdOf(chat))?.log.facts() ?? null,
    left(name) {
      const chat = chats.get(chatIdOf(name))
      if (chat === undefined) return
      chats.delete(chat.id)
      chat.feed.stop()
      for (const watcher of chat.watchers.values()) {
        watcher.left = true
        watching.delete(watcher.from)
        watcher.from.tell({ kind: 'gone', chat: chat.id })
      }
      chat.watchers.clear()
    },
    end() {
      for (const chat of chats.values()) {
        chat.feed.stop()
        for (const watcher of chat.watchers.values()) watcher.left = true
      }
      chats.clear()
      watching.clear()
    },
  }
}
