import type { UUID } from 'crypto'
import { boardLabelKey, boardNamesIn, type BoardEvent, type BoardSeat } from './contracts.js'
import type { CrewChatChannel, CrewChatKind, CrewChatLifecycle, CrewChatRole, SystemCrewChatMessage } from '../../engine/message-shapes/message.js'
import { chatSeatSlot, parkedWords } from './chat.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type BoardChatFilter = { kind: 'all' } | { kind: 'main' } | { kind: 'team'; team: string }
export type BoardChat = { on: boolean; filter: BoardChatFilter }
export const CHAT_OFF: BoardChat = Object.freeze({ on: false, filter: { kind: 'all' as const } })

type ScreenEvent = BoardEvent & Partial<{ authorRole: CrewChatRole; channel: CrewChatChannel; addresses: string[]; captain: true; recipients: BoardSeat[]; lifecycle: CrewChatLifecycle }>
type ScreenStore = { chat(): BoardChat; seats(): BoardSeat[]; screenEvents(since: number): BoardEvent[]; screenCursor(): number; markScreenCursor(seq: number): void; screenIntroduction(): BoardEvent | null; markScreenIntroduced(): void }

const PUBLIC_KINDS: ReadonlySet<string> = new Set(['ask', 'answer', 'blocker', 'result', 'correction'])
const lifeRow = (event: ScreenEvent): boolean => event.lifecycle?.kind === 'joined' || event.lifecycle?.kind === 'parked'
const lower = (names: readonly string[] | undefined): Set<string> => new Set((names ?? []).map(name => name.toLowerCase()))

function partyAdmits(event: ScreenEvent, filter: BoardChatFilter): boolean {
  if (event.lifecycle?.kind === 'done') return false
  const lifecycle = event.lifecycle !== undefined
  if (!lifecycle && !PUBLIC_KINDS.has(event.kind)) return false
  if (filter.kind === 'all') return true
  const addresses = lower(event.addresses)
  if (filter.kind === 'main') return !lifecycle && (event.authorRole === 'owner' || addresses.has('main'))
  const team = filter.team.toLowerCase()
  if (event.team?.toLowerCase() === team) return true
  if (lifecycle) return false
  return addresses.has('all') || addresses.has(team) || (event.recipients ?? []).some(seat => seat.team?.toLowerCase() === team && (addresses.has(seat.name.toLowerCase()) || addresses.has(seat.agent.toLowerCase())))
}

function lifecycleWords(lifecycle: CrewChatLifecycle, team: string | undefined): string {
  if (lifecycle.kind === 'parked') return parkedWords(lifecycle.event)
  if (lifecycle.kind === 'joined') return team === undefined ? 'joined' : `joined · team ${team}`
  return lifecycle.kind === 'launched' ? 'Swarm launched' : 'done'
}

function addressedWords(event: ScreenEvent): string {
  const said = new Set(boardNamesIn(event.text).map(boardLabelKey))
  const names = (event.addresses ?? []).filter(address => !said.has(boardLabelKey(address))).map(address => event.recipients?.find(seat => seat.agent === address || boardLabelKey(seat.name) === boardLabelKey(address))?.name ?? address)
  const unsaid = [...new Set(names)].filter(name => !said.has(boardLabelKey(name)))
  return unsaid.length === 0 ? event.text : `${unsaid.map(name => `@${name}`).join(' ')} ${event.text}`
}

function partyRow(event: ScreenEvent, seats: readonly BoardSeat[], turnId?: string): SystemCrewChatMessage {
  const authorRole: CrewChatRole = event.lifecycle ? 'system' : event.authorRole ?? (event.author.agentId === 'main' ? 'lead' : 'peer')
  const label = event.channel === undefined ? undefined : event.channel.kind === 'general' ? 'all' : event.channel.target
  const kind: CrewChatKind = PUBLIC_KINDS.has(event.kind) ? (event.kind as CrewChatKind) : 'notice'
  const slot = authorRole === 'owner' ? undefined : chatSeatSlot(seats, event.author.agentId)
  return {
    type: 'system',
    subtype: 'crew_chat',
    level: 'info',
    isMeta: false,
    uuid: event.eventId as UUID,
    timestamp: event.createdAt,
    content: event.lifecycle !== undefined ? lifecycleWords(event.lifecycle, event.team) : authorRole === 'owner' && label !== undefined ? `@${label} ${event.text}` : addressedWords(event),
    seq: event.seq,
    name: authorRole === 'lead' ? 'main' : event.authorName ?? event.author.agentId,
    ...(lifeRow(event) ? { agent: event.author.agentId } : {}),
    ...(slot === undefined ? {} : { slot }),
    ...(event.team === undefined ? {} : { team: event.team }),
    ...(event.captain ? { captain: true } : {}),
    authorRole,
    ...(event.target === undefined ? {} : { target: event.target }),
    kind,
    mentions: event.mentions,
    addresses: event.addresses ?? [],
    ...(event.channel === undefined ? {} : { channel: event.channel }),
    ...(event.lifecycle === undefined ? {} : { lifecycle: event.lifecycle }),
    ...(turnId === undefined ? {} : { turnId }),
  }
}

function partyPaints(event: ScreenEvent, chat: BoardChat, messages: boolean): boolean {
  return event.authorRole === 'owner' || lifeRow(event) || (messages && chat.on && partyAdmits(event, chat.filter))
}

type PartyHost = {
  store: () => ScreenStore | null
  messages: () => boolean
  anchor: () => string | undefined
  record: (row: SystemCrewChatMessage) => Promise<void>
}

type PartyFeed = { check(): void; paints(event: ScreenEvent): boolean; blockOpen(): void; landed(): void; turnEnd(): void }

export function partyFeed(host: PartyHost): PartyFeed {
  let active = false
  let scanned = 0
  let open = false
  let introduction = 0
  const held: SystemCrewChatMessage[] = []
  const pending = new Set<number>()
  const advance = (): void => {
    const store = host.store()
    if (!store) return
    const frontier = pending.size ? Math.min(...pending) - 1 : scanned
    if (frontier > store.screenCursor()) store.markScreenCursor(frontier)
  }
  const commit = (row: SystemCrewChatMessage): void => {
    pending.add(row.seq)
    host.record(row).then(() => {
      if (row.seq === introduction) { host.store()?.markScreenIntroduced(); introduction = 0 }
      pending.delete(row.seq)
      advance()
    }, passedOver)
  }
  const flush = (): void => { for (const row of held.splice(0)) commit(row) }
  const admit = (event: ScreenEvent, seats: readonly BoardSeat[]): void => {
    const row = partyRow(event, seats, host.anchor())
    pending.add(row.seq)
    if (open) held.push(row)
    else commit(row)
  }
  const check = (): void => {
    const store = host.store()
    if (!store) { active = false; return }
    scanned = active ? Math.max(scanned, store.screenCursor()) : store.screenCursor()
    active = true
    const chat = store.chat()
    const messages = host.messages()
    const intro = store.screenIntroduction()
    if (scanned === 0 && intro === null && store.screenEvents(0).every(event => event.lifecycle?.kind === 'launched')) return
    if (intro !== null && !pending.has(intro.seq)) {
      if (partyPaints(intro, chat, messages)) { introduction = intro.seq; admit(intro, store.seats()) }
      else if (messages) store.markScreenIntroduced()
    }
    for (let page = store.screenEvents(scanned); page.length > 0; page = store.screenEvents(scanned)) {
      const seats = store.seats()
      for (const event of page) {
        scanned = event.seq
        if (partyPaints(event, chat, messages)) admit(event, seats)
      }
    }
    advance()
  }
  return {
    check,
    paints(event) {
      const store = host.store()
      return store !== null && partyPaints(event, store.chat(), host.messages())
    },
    blockOpen() { open = true },
    landed() { open = false; flush() },
    turnEnd() { check(); open = false; flush() },
  }
}
