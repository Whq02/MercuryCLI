import { keyHostById, type KeyHost } from '../../hosts/keyHost.js'
import { standingWire } from '../../sign-in/slot/store.js'
import type { CompatEndpoint } from './compatAccounts.js'

type HostRequestFacts = Pick<KeyHost, 'models' | 'replyCapField' | 'needsReplyCap' | 'alwaysSend' | 'neverSend' | 'needsReasoningBack'>

export function hostRequestFacts(endpoint: CompatEndpoint): HostRequestFacts | undefined {
  return endpoint.builtIn ? keyHostById(endpoint.name) ?? standingWire(endpoint.name) : undefined
}

export function hostNeedsReasoningBack(facts: HostRequestFacts | undefined, wireId: string): boolean {
  return (facts?.needsReasoningBack ?? []).some(source => new RegExp(source, 'i').test(wireId))
}

export function hostReplyCeiling(facts: HostRequestFacts | undefined, wireId: string): number | undefined {
  return facts?.models.find(model => model.id === wireId)?.maxOutputTokens
}

export function shapeHostExtras(facts: HostRequestFacts | undefined, wireId: string, dialect: string, extras: Record<string, unknown>): Record<string, unknown> {
  if (facts === undefined) return extras
  const { max_tokens: asked, ...rest } = extras
  const ceiling = hostReplyCeiling(facts, wireId)
  const cap = typeof asked === 'number' && ceiling !== undefined ? Math.min(asked, ceiling) : asked
  const chat = dialect !== 'responses'
  return {
    ...rest,
    ...(chat ? facts.alwaysSend : {}),
    ...(cap !== undefined ? { [chat ? facts.replyCapField ?? 'max_tokens' : 'max_tokens']: cap } : {}),
  }
}
