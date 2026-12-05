import type { Message } from '../../../engine/message-shapes/message.js'
import type { KeyHost } from '../../hosts/keyHost.js'
import type { CompatStreamEvent, CompatStreamOptions } from '../../roads/openaicompat/compatChatClient.js'

export type SignInEnv = Readonly<Record<string, string | undefined>>
export type SignInModel = KeyHost['models'][number]

export interface Login {
  accessToken: string
  refreshToken?: string
  expiresAtMs?: number
  who?: string
  fields?: Readonly<Record<string, string>>
  secrets?: Readonly<Record<string, string>>
}

export interface SignInField {
  name: string
  label: string
  hint?: string
  secret?: boolean
  optional?: boolean
  choices?: readonly { value: string; label: string }[]
  unasked?: string
}

interface SignInPage {
  url: string
  code?: string
}

export interface SignInUi {
  ask(field: SignInField, withdrawn?: AbortSignal): Promise<string>
  open(page: SignInPage): void
  say(words: string): void
  signal: AbortSignal
}

export interface SignInKeeper {
  take<T>(key: string): T | undefined
  keep(key: string, value: unknown, held?: { bytes?: number; drop?(): void }): void
  drop(key: string): void
}

export interface SignInSocket {
  send(data: string | Uint8Array): void
  frames: AsyncIterable<string | Uint8Array>
  close(code?: number, reason?: string): void
  closed: Promise<{ code: number; reason: string }>
}

export interface SignInIo {
  fetch: typeof fetch
  socket(url: string, init?: { headers?: Readonly<Record<string, string>>; protocols?: readonly string[] }): Promise<SignInSocket>
  env: SignInEnv
  home: string
  windows: boolean
  kept: SignInKeeper
  now(): number
  sleep(ms: number): Promise<void>
  readFile(path: string): string | undefined
  secret(value: string): void
  field(name: string, value: string): void
}

export type GrantPoll<T> = { state: 'pending' } | { state: 'slow-down'; intervalMs?: number } | { state: 'granted'; value: T }

export interface GrantWait<T> {
  intervalMs: number
  expiresInMs: number
  poll(): Promise<GrantPoll<T>>
}

export interface DeviceGrant {
  deviceUrl: string
  tokenUrl: string
  clientId: string
  scope?: string
  pkce?: true
  headers?: Readonly<Record<string, string>>
}

export interface Loopback {
  host: '127.0.0.1' | 'localhost'
  port: number
  path: string
  anyPort?: true
}

export interface BrowserGrant {
  authorizeUrl: string
  tokenUrl: string
  clientId: string
  scope?: string
  redirect: Loopback | { uri: string }
  pkce?: false
  authorizeParams?: Readonly<Record<string, string>>
  tokenParams?: Readonly<Record<string, string>>
  tokenBody?: 'json'
}

export type CodeGrant = Omit<BrowserGrant, 'tokenUrl' | 'tokenParams' | 'tokenBody'>

export interface GrantCode {
  code: string
  state: string
  redirectUri: string
  verifier?: string
}

export interface RefreshGrant {
  tokenUrl: string
  clientId: string
  scope?: string
  headers?: Readonly<Record<string, string>>
  tokenParams?: Readonly<Record<string, string>>
  tokenBody?: 'json'
}

export interface GrantAnswer {
  login: Login
  body: Readonly<Record<string, unknown>>
}

export interface SignInRenewals {
  wait<T>(wait: GrantWait<T>): Promise<T>
  renew(grant: RefreshGrant, login: Login): Promise<Login>
}

export interface SignInFlows extends SignInRenewals {
  device(grant: DeviceGrant): Promise<GrantAnswer>
  browser(grant: BrowserGrant): Promise<GrantAnswer & { redirectUri: string }>
  code(grant: CodeGrant): Promise<GrantCode>
}

export type SignInDialect = 'chat-completions' | 'responses'

export interface SignInRequest {
  url: string
  method: string
  body?: string
}

export interface SignInWire extends Pick<KeyHost, 'replyCapField' | 'needsReplyCap' | 'alwaysSend' | 'neverSend' | 'needsReasoningBack'> {
  baseUrl: string
  dialect: SignInDialect
  headers?: Readonly<Record<string, string>>
  models: readonly SignInModel[]
  liveList: boolean
  skip?: readonly string[]
  replaysWithinProcess?: true
  route?(model: string): { baseUrl?: string; dialect?: SignInDialect } | undefined
  sign?(request: SignInRequest): Readonly<Record<string, string>>
  wrap?(send: typeof fetch, remembered: Map<string, string>): typeof fetch
  list?(io: SignInIo): Promise<readonly SignInModel[]>
  stream?(options: CompatStreamOptions, messages: readonly Message[], io: SignInIo): AsyncGenerator<CompatStreamEvent> | undefined
}

export interface SignIn {
  id: string
  label: string
  how: string
  hosts(fields: Readonly<Record<string, string>>): readonly string[]
  env?: readonly string[]
  sharedEnv?: readonly string[]
  plainEnv?: readonly string[]
  offUnless?: 'credentials.googleSignInAtOwnRisk' | 'credentials.zaiCodingPlanSignInAtOwnRisk'
  offNote?: string
  borrows?: { whose: string; paths(at: { env: SignInEnv; home: string; windows: boolean; fields: Readonly<Record<string, string>> }): readonly string[] }
  warning?: string
  note?: string
  sources: readonly { url: string; read: string }[]
  start(ui: SignInUi, io: SignInIo, flows: SignInFlows): Promise<Login>
  ambient?(env: SignInEnv): { login: Login; envName: string } | { envName: string; lacks: string } | undefined
  refresh?(login: Login, io: SignInIo, flows: SignInRenewals): Promise<Login>
  wire?(login: Login): SignInWire
  into?: { family: string; keep(login: Login): Promise<void> }
  feeds?: 'web-search'
}

export class SignInEnded extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SignInEnded'
  }
}

export class SignInStopped extends Error {
  constructor() {
    super('The sign-in was stopped; nothing was stored.')
    this.name = 'SignInStopped'
  }
}

export class SignInSocketRefused extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'SignInSocketRefused'
    this.status = status
  }
}
