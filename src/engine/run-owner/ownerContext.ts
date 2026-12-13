import { AsyncLocalStorage } from 'node:async_hooks'
import type { SpendCredential } from '../../models/usage/spendCredential.js'
import type { ApiUsage } from '../message-shapes/wire.js'
import type { OwnerKey } from './ownerKey.js'

export type InvocationKind = 'spawn' | 'resume'

export type CrewmateContext = {
  agentType: 'subagent'
  agentId: string
  invokingRequestId?: string
  invocationKind?: InvocationKind
  invocationEmitted?: boolean
}

export interface LeaseHolder {
  sessionId: string
  agentId: string
  pid: number
  procStart?: string
  seat?: string
}

export interface LeaseScope {
  requireOwned: boolean
  scratchpad?: () => string
  shellShown?: Map<string, { command: string; powershell: boolean; cwd: string }>
}

type OwnerDirectoryContext = {
  cwd: string | undefined
  shellCwd: string | null
}

export type OwnerSpend = {
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  webSearchRequests: number
  costUSD: number
  basis?: 'wire-stated' | 'same-attempt'
  estimated?: true
}

export type LocalUsage = {
  readonly usage: ApiUsage
  readonly sentOn?: SpendCredential
  readonly unpriced: boolean
}

type OwnerContext = {
  agent?: CrewmateContext
  directory?: OwnerDirectoryContext
  workload?: string | undefined
  spendSink?: (spend: OwnerSpend, local: LocalUsage) => void
  sent?: { requestHeaders(headers: Headers): void }
  relay?: { requestHeaders(headers: Headers): void }
  authHome?: string
  fetchSession?: OwnerKey
  leaseHolder?: LeaseHolder
  leaseScope?: LeaseScope
  modelChoice?: { model: string; signOuts: number | undefined }
}

const ownerContextStorage = new AsyncLocalStorage<OwnerContext>()

export function getOwnerContext(): OwnerContext | undefined {
  return ownerContextStorage.getStore()
}

export function noteRequestHeaders(headers: Headers): void {
  const owner = ownerContextStorage.getStore()
  owner?.relay?.requestHeaders(headers)
  owner?.sent?.requestHeaders(headers)
}

export function withOwnerContext<T>(patch: OwnerContext, work: () => T): T {
  const parent = ownerContextStorage.getStore()
  const next: OwnerContext = parent ? { ...parent, ...patch } : { ...patch }
  return ownerContextStorage.run(next, work)
}
