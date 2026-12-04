import * as all from './all.js'

interface KeyHostModel {
  id: string
  contextWindow?: number
  maxOutputTokens?: number
  images?: boolean
  efforts?: readonly string[]
}

export interface KeyHost {
  id: string
  label: string
  baseUrl: string
  otherAddresses?: readonly string[]
  dialect: 'chat-completions' | 'responses'
  keyEnv: readonly string[]
  keyPage: string
  keyPrefix?: string
  headers?: Readonly<Record<string, string>>
  sessionAffinityHeader?: string
  models: readonly KeyHostModel[]
  replyCapField?: 'max_tokens' | 'max_completion_tokens'
  needsReplyCap?: true
  alwaysSend?: Readonly<Record<string, unknown>>
  neverSend?: readonly ('prompt_cache_key' | 'stream_options')[]
  needsReasoningBack?: readonly string[]
  liveList: boolean
  skip?: readonly string[]
  note?: string
  addressIsYours?: boolean
  sources: readonly { url: string; read: string }[]
}

export function keyHosts(): readonly KeyHost[] {
  return Object.values(all)
}

export function keyHostById(id: string): KeyHost | undefined {
  return keyHosts().find(host => host.id === id)
}

export function keyHostEnvNames(): readonly string[] {
  return [...new Set(keyHosts().flatMap(host => host.keyEnv))]
}

export function keyHostDocuments(host: KeyHost, baseUrl: string): boolean {
  const address = (value: string): string => (URL.canParse(value) ? new URL(value).href : value).replace(/\/+$/, '')
  return [host.baseUrl, ...(host.otherAddresses ?? [])].some(documented => address(documented) === address(baseUrl))
}

export function keyHostSkips(host: KeyHost, modelId: string): boolean {
  return (host.skip ?? []).some(source => new RegExp(source, 'i').test(modelId))
}

export function keyHostModel(host: KeyHost, modelId: string): KeyHostModel | undefined {
  return host.models.find(model => model.id === modelId)
}
