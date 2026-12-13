import type { OutcomeError, OutcomeRow, TaskRow } from 'mercury-cli-sdk'
import { type AskId, permissionAsk } from './session.ts'
import {
  amount,
  count,
  flag,
  id,
  type Id,
  type Infer,
  instant,
  listOf,
  maybe,
  oneOf,
  orNull,
  record,
  text,
  variants,
} from './shape.ts'

export type ProfileId = Id<'profile'>
export type FolderId = Id<'folder'>
export type ChatId = Id<'chat'>
export type CrewmateId = Id<'crewmate'>
export type LoginId = Id<'login'>
export type AccountId = Id<'account'>

export const DEITIES = [
  'jupiter',
  'juno',
  'neptune',
  'minerva',
  'mars',
  'venus',
  'apollo',
  'diana',
  'vulcan',
  'vesta',
  'ceres',
  'bacchus',
] as const

export type Deity = (typeof DEITIES)[number]

const CREW_STATUSES = ['running', 'completed', 'failed', 'stopped'] as const satisfies readonly (
  'running' | NonNullable<TaskRow['status']>
)[]

const TURN_ENDS = [
  'completed',
  'blocked',
  'refused',
  'interrupted',
  'turn_limit',
  'budget_limit',
  'time_limit',
  'schema_unmet',
  'loop_stopped',
  'failed',
] as const satisfies readonly OutcomeRow['status'][]

const ERROR_CLASSES = [
  'model',
  'auth',
  'billing',
  'rate_limit',
  'invalid_request',
  'server',
  'output_limit',
  'context_overflow',
  'context_limit',
  'image',
  'refill_breaker',
  'idle_timeout',
  'cut',
  'internal',
  'option',
  'command',
  'hook',
  'load',
  'interrupt',
  'turn_limit',
  'budget_limit',
  'time_limit',
  'schema_unmet',
  'loop_stopped',
  'blocked',
] as const satisfies readonly OutcomeError['class'][]

const turnEnd = record({
  status: oneOf(TURN_ENDS),
  error: orNull(oneOf(ERROR_CLASSES)),
})

const waiting = variants('kind', {
  permission: { tool: text, summary: text },
  question: { summary: text },
})

const activity = variants('state', {
  working: { since: instant, doing: text },
  needs_you: {
    since: instant,
    waiting,
    ask: id<AskId>(),
    expires: orNull(instant),
    request: permissionAsk,
  },
  idle: { since: instant, turn: orNull(turnEnd) },
  ended: { since: instant },
})

const context = record({
  used: count,
  window: count,
})

const crewmate = record({
  id: id<CrewmateId>(),
  name: text,
  model: text,
  login: maybe(id<LoginId>()),
  account_id: maybe(id<AccountId>()),
  binding: maybe(id<string>()),
  context: maybe(context),
  spent_usd: maybe(amount),
  tokens: maybe(count),
  status: oneOf(CREW_STATUSES),
  doing: text,
})

const lastLine = record({
  from: oneOf(['you', 'mercury']),
  text,
  at: instant,
})

const usageWindow = record({
  minutes: count,
  used_pct: amount,
  resets: orNull(instant),
})

const usageMeter = record({
  key: id<string>(),
  label: text,
  value: variants('kind', {
    percent: { used_pct: amount },
    figure: { display: text },
    unknown: {},
  }),
  resets: maybe(instant),
  fresh_until: maybe(instant),
  stale: maybe(flag),
  as_of: maybe(instant),
})

const offered = record({
  id: text,
  name: text,
})

const login = record({
  id: id<LoginId>(),
  provider: text,
  by: oneOf(['api_key', 'oauth']),
  account: maybe(text),
  account_id: maybe(id<AccountId>()),
  billing: maybe(oneOf(['plan', 'metered', 'free'])),
  local: maybe(flag),
  limited_until: maybe(instant),
  meters: maybe(listOf(usageMeter)),
  stale: maybe(flag),
  as_of: maybe(instant),
  windows: listOf(usageWindow),
  models: listOf(offered),
})

const runsOn = record({
  model: text,
  login: id<LoginId>(),
})

const chat = record({
  id: id<ChatId>(),
  title: text,
  face: oneOf(DEITIES),
  mode: text,
  model: text,
  login: id<LoginId>(),
  account_id: maybe(id<AccountId>()),
  binding: maybe(id<string>()),
  next: orNull(runsOn),
  context: orNull(context),
  spent_usd: orNull(amount),
  main_spent_usd: maybe(amount),
  activity,
  last: orNull(lastLine),
  head: count,
  unread: count,
  muted: maybe(flag),
  crew: listOf(crewmate),
})

const folder = record({
  id: id<FolderId>(),
  name: text,
  chats: listOf(chat),
})

const profile = record({
  id: id<ProfileId>(),
  name: text,
  logins: listOf(login),
  accounts: maybe(listOf(login)),
  folders: listOf(folder),
})

export const directory = record({
  rev: count,
  profiles: listOf(profile),
})

export type TurnEnd = Infer<typeof turnEnd>
export type Waiting = Infer<typeof waiting>
export type Activity = Infer<typeof activity>
export type Crewmate = Infer<typeof crewmate>
export type LastLine = Infer<typeof lastLine>
export type UsageMeter = Infer<typeof usageMeter>
export type UsageWindow = Infer<typeof usageWindow>
export type Offered = Infer<typeof offered>
export type Login = Infer<typeof login>
export type RunsOn = Infer<typeof runsOn>
export type Chat = Infer<typeof chat>
export type Folder = Infer<typeof folder>
export type Profile = Infer<typeof profile>
export type Directory = Infer<typeof directory>
