import type { SessionAskProjectionV1, SessionAsksV1 } from '../../engine/connector/seatProjections.js'
import type { daemonControlRpc } from '../control/controlSocket.js'
import type { ChatId, FolderId, LastLine } from './wire/directory.ts'
import type { MachineFrame, PhoneFrame } from './wire/frames.ts'
import type { DeviceId, PairedMachine } from './wire/pairing.ts'
import type { AskId, PermissionAsk } from './wire/session.ts'

export type ChatName = { readonly profile: number; readonly session: string }

const CHAT_ID = /^([1-9][0-9]*)\.(.+)$/s

export function chatIdOf(name: ChatName): ChatId {
  return `${name.profile}.${name.session}` as ChatId
}

export function chatNameOf(chat: ChatId): ChatName | null {
  const read = CHAT_ID.exec(chat)
  return read === null ? null : { profile: Number(read[1]), session: read[2]! }
}

export function askIdOf(requestId: string): AskId {
  return requestId as AskId
}

export function requestIdOf(ask: AskId): string {
  return ask
}

export type LiveAsk = {
  readonly chat: ChatId
  readonly id: AskId
  readonly since: string
  readonly expires: string | null
  readonly request: PermissionAsk
}

export function liveAskOf(chat: ChatName, ask: SessionAskProjectionV1): LiveAsk {
  return {
    chat: chatIdOf(chat),
    id: askIdOf(ask.requestId),
    since: new Date(ask.askedAt).toISOString(),
    expires: ask.limitMs === undefined ? null : new Date(ask.askedAt + ask.limitMs).toISOString(),
    request: {
      kind: 'tool',
      tool_use_id: ask.toolUseId,
      tool_name: ask.toolName,
      input: ask.input,
      ...(ask.description === undefined ? {} : { description: ask.description }),
      ...(ask.suggestions === undefined ? {} : { suggestions: ask.suggestions }),
      ...(ask.blockedPath === undefined ? {} : { blocked_path: ask.blockedPath }),
      ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
      ...(ask.decisionReason === undefined ? {} : { reason: ask.decisionReason }),
      ...(ask.decisionReasonDetail === undefined ? {} : { reason_detail: ask.decisionReasonDetail }),
      ...(ask.agentId === undefined ? {} : { agent_id: ask.agentId }),
    },
  }
}

export type ProfileRpc = typeof daemonControlRpc

export type ServedProfile = {
  readonly id: number
  readonly name: string
  readonly home: string
  readonly daemonDir: string
  readonly own: boolean
  readonly rpc: ProfileRpc
}

export type ChatPlace = { readonly transcript: string; readonly workspace: string }

export type ListedFolder = { readonly profile: number; readonly workspace: string }

export type HeardKind = Exclude<PhoneFrame['kind'], 'hello' | 'ping'>
export type Heard<K extends HeardKind = HeardKind> = Extract<PhoneFrame, { kind: K }>

export type Connection = {
  readonly device: DeviceId
  readonly life: string
  tell(frame: MachineFrame): void
  backlog(): number
  refuse(words: string): void
  onClose(then: () => void): void
}

export type Hear<K extends HeardKind> = (from: Connection, frame: Heard<K>) => void

export type Offered = Pick<NonNullable<Extract<MachineFrame, { kind: 'welcome' }>['features']>, 'images' | 'voice'>

export type ChatFacts = {
  readonly head: number
  readonly last: LastLine | null
  readonly unread: number
}

export type Placed = { readonly name: ChatName; readonly place: ChatPlace }

export type ChatLogs = {
  readonly version: string
  listed(chats: readonly Placed[]): void
  facts(chat: ChatName): ChatFacts | null
  ready(): Promise<void>
}

export type Via = 'local' | 'serve'
type TailDevice = { readonly id: string; readonly name: string; readonly login: string | null }
export const OPEN_ON_PHONE = 'Open this address on your phone.'
export type Forwarder = 'web' | 'self' | 'retry' | 'refused' | TailDevice | undefined
export type IdentifyForwarder = (sourcePort: number) => Promise<Forwarder>

export type Asked = {
  readonly via: Via
  readonly device?: TailDevice
  readonly method: string
  readonly path: string
  readonly host: string
  readonly origin: string | null
  header(name: string): string | null
  cookie(name: string): string | null
}

export type Answer = {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  readonly json?: unknown
}

export type PhoneIdentity = { readonly paired: DeviceId | null; readonly helloDevice?: DeviceId }
export type Admission = ({ readonly admit: true } & PhoneIdentity) | { readonly admit: false; readonly answer: Answer }

export type Gate = (asked: Asked) => Admission | Promise<Admission>

export type Route = (asked: Asked, body: string) => Answer | Promise<Answer>

export type OperatorAct = (params: Readonly<Record<string, unknown>>) => unknown | Promise<unknown>

export type DoorEnd = 'off' | 'daemon-leaves' | 'lost'

export type PhoneLine = { taken(): void; dropped(): void }

export type PhoneStart = (chat: ChatName) => void

export type Door = {
  readonly machine: Pick<PairedMachine, 'id' | 'name'>
  readonly localOrigin: string
  readonly folder: string
  hear<K extends HeardKind>(kind: K, handler: Hear<K>): void
  offer(read: () => Offered): void
  profile(id: number): ServedProfile | null
  place(chat: ChatName): ChatPlace | null
  workspaceOf(folder: FolderId): ListedFolder | null
  onChatLeft(heard: (chat: ChatName) => void): void
  chatLogs(logs: ChatLogs): void
  chatChanged(chat: ChatName): void
  onAsksRead(heard: (chat: ChatName, read: SessionAsksV1 | null) => void): void
  onAsk(heard: (ask: LiveAsk) => void): void
  gate(gate: Gate): void
  route(method: 'GET' | 'POST' | 'DELETE', path: string, route: Route): void
  onApproach(look: (host: string) => Promise<void>): void
  identifyForwarder(identify: IdentifyForwarder): void
  ownOrigin(origin: string, admits?: (peer: Forwarder) => boolean): () => void
  setUpFragment(make: () => string | null | Promise<string | null>): void
  operatorAct(name: string, act: OperatorAct): void
  cut(device: DeviceId): void
  phoneLine(chat: ChatName): PhoneLine
  phoneStart(): PhoneStart
  phoneMutes(read: (device: DeviceId) => readonly string[] | undefined): () => void
  paired(phones: number): void
  onEnd(then: (why: DoorEnd) => string | void | Promise<string | void>): void
}

export type DoorPart = (door: Door) => void
