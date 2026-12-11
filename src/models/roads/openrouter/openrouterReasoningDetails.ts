import { createHmac } from 'node:crypto'
import type { AssistantMessage, Message } from '../../../engine/message-shapes/message.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import type { ZaiWireMessage } from '../zai/zaiClient.js'

type Detail = Record<string, unknown>

const GROWING_FIELDS = ['text', 'summary', 'data'] as const

function continues(held: Detail, next: Detail): boolean {
  if (held.type !== next.type || held.index !== next.index) return false
  return held.id === undefined || held.id === null || next.id === undefined || next.id === null || held.id === next.id
}

export function joinReasoningDetails(held: Detail[], arrived: readonly unknown[]): void {
  for (const item of arrived) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const next = item as Detail
    const last = held.at(-1)
    if (last === undefined || !continues(last, next)) {
      held.push({ ...next })
      continue
    }
    for (const [name, value] of Object.entries(next)) {
      const before = last[name]
      if ((GROWING_FIELDS as readonly string[]).includes(name) && typeof before === 'string' && typeof value === 'string') last[name] = before + value
      else if (before === undefined || before === null) last[name] = value
    }
  }
}

function proofOf(key: string, model: string, endpoint: string, id: string, content: unknown, details: readonly unknown[]): string {
  return createHmac('sha256', key).update(JSON.stringify(['openrouter-chat', model, endpoint, id, content, details])).digest('hex')
}

export function keepReasoningDetails(rows: readonly AssistantMessage[], details: readonly unknown[], sent: { model: string; endpoint: string; key: string }): void {
  const last = rows.at(-1)
  if (last === undefined || details.length === 0) return
  last.openrouterProviderTurn = {
    model: sent.model,
    items: [],
    reasoningDetails: {
      endpoint: sent.endpoint,
      accountFingerprint: credentialFingerprint(sent.key),
      projection: proofOf(sent.key, sent.model, sent.endpoint, last.message.id, rows.flatMap(row => row.message.content), details),
      details: [...details],
    },
  }
}

export function replayReasoningDetails(mapped: ZaiWireMessage[], rows: readonly Message[], sent: { model: string; endpoint: string; key: string }): ZaiWireMessage[] {
  const assistants = rows.filter(row => row.type === 'assistant')
  const accountFingerprint = credentialFingerprint(sent.key)
  let index = 0
  return mapped.map(wire => {
    if (wire.role !== 'assistant') return wire
    const row = assistants[index++]
    const kept = row?.openrouterProviderTurn?.reasoningDetails
    if (!row || !kept || row.openrouterProviderTurn?.model !== sent.model || kept.endpoint !== sent.endpoint || kept.accountFingerprint !== accountFingerprint) return wire
    return kept.projection === proofOf(sent.key, sent.model, sent.endpoint, row.message.id, row.message.content, kept.details) ? { ...wire, reasoning_details: kept.details } : wire
  })
}
