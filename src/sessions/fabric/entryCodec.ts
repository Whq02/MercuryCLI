import type { SessionId } from '../transcripts/ids.js'
import { asRecordId, asThreadId, asToolCallId, MAIN_THREAD, mintRecordId, type ThreadId } from './ids.js'
import type { Ordinal } from './ordinal.js'
import type {
  ActorRef,
  ContentBlock,
  MercuryRecord,
  MercuryUsage,
  RecordPayload,
  RecordSource,
  TurnOutcome,
} from './record.js'
import { SCHEMA_VERSION } from './record.js'

type Raw = Record<string, unknown>

export type EncodeContext = {
  sessionId: SessionId
  nextOrdinal: () => Ordinal
  observedAt: string
  source: RecordSource
}


function take(obj: Raw, keys: string[]): { picked: Raw; rest: Raw } {
  const picked: Raw = {}
  const rest: Raw = {}
  for (const [k, v] of Object.entries(obj)) {
    if (keys.includes(k)) picked[k] = v
    else rest[k] = v
  }
  return { picked, rest }
}

const nonEmpty = (o: Raw): Raw | undefined => (Object.keys(o).length > 0 ? o : undefined)


const USAGE_LIFT: Array<[wire: string, mercury: keyof MercuryUsage]> = [
  ['input_tokens', 'inputTokens'],
  ['output_tokens', 'outputTokens'],
  ['cache_read_input_tokens', 'cacheReadInputTokens'],
  ['cache_creation_input_tokens', 'cacheCreationInputTokens'],
  ['service_tier', 'serviceTier'],
  ['inference_geo', 'inferenceGeo'],
  ['iterations', 'iterations'],
  ['speed', 'speed'],
]

function mapUsage(u: Raw): MercuryUsage {
  const out: MercuryUsage = {}
  const rest: Raw = {}
  const liftedKeys = new Set(USAGE_LIFT.map(([l]) => l))
  for (const [k, v] of Object.entries(u)) {
    if (!liftedKeys.has(k)) rest[k] = v
  }
  for (const [wire, mercury] of USAGE_LIFT) {
    if (wire in u) (out as Raw)[mercury] = u[wire]
  }
  if ('cache_creation' in rest) {
    const cc = rest.cache_creation as Raw | null
    if (cc && typeof cc === 'object' && 'ephemeral_1h_input_tokens' in cc && 'ephemeral_5m_input_tokens' in cc && Object.keys(cc).length === 2) {
      out.cacheCreation = {
        ephemeral1hInputTokens: cc.ephemeral_1h_input_tokens as number,
        ephemeral5mInputTokens: cc.ephemeral_5m_input_tokens as number,
      }
      delete rest.cache_creation
    }
  }
  const extra = nonEmpty(rest)
  if (extra) out.extra = extra
  return out
}

function projectUsage(u: MercuryUsage): Raw {
  const out: Raw = {}
  for (const [wire, mercury] of USAGE_LIFT) {
    if (mercury in u) out[wire] = (u as Raw)[mercury as string]
  }
  if (u.cacheCreation) {
    out.cache_creation = {
      ephemeral_1h_input_tokens: u.cacheCreation.ephemeral1hInputTokens,
      ephemeral_5m_input_tokens: u.cacheCreation.ephemeral5mInputTokens,
    }
  }
  if (u.extra) Object.assign(out, u.extra)
  return out
}

function mapBlock(b: Raw): ContentBlock {
  const t = b.type
  if (t === 'text') {
    const { picked, rest } = take(b, ['type', 'text', 'citations'])
    const block: Extract<ContentBlock, { kind: 'text' }> = { kind: 'text', text: picked.text as string }
    if ('citations' in picked) block.citations = picked.citations as unknown[] | null
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'thinking') {
    const { picked, rest } = take(b, ['type', 'thinking'])
    const block: Extract<ContentBlock, { kind: 'reasoning' }> = { kind: 'reasoning', text: picked.thinking as string }
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'redacted_thinking') {
    const { rest } = take(b, ['type'])
    const block: Extract<ContentBlock, { kind: 'redacted-reasoning' }> = { kind: 'redacted-reasoning' }
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'tool_use') {
    const { picked, rest } = take(b, ['type', 'id', 'name', 'input'])
    const block: Extract<ContentBlock, { kind: 'tool-use' }> = {
      kind: 'tool-use',
      callId: asToolCallId(String(picked.id)),
      name: picked.name as string,
      input: picked.input,
    }
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'tool_result') {
    const { picked, rest } = take(b, ['type', 'tool_use_id', 'content', 'is_error'])
    const block: Extract<ContentBlock, { kind: 'tool-result' }> = { kind: 'tool-result', callId: asToolCallId(String(picked.tool_use_id)) }
    if ('content' in picked) {
      block.body = Array.isArray(picked.content)
        ? (picked.content as Raw[]).map(mapBlock)
        : (picked.content as string)
    }
    if ('is_error' in picked) block.isError = picked.is_error as boolean
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'image') {
    const { picked, rest } = take(b, ['type', 'source'])
    const block: Extract<ContentBlock, { kind: 'image' }> = { kind: 'image', source: picked.source }
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  if (t === 'document') {
    const { picked, rest } = take(b, ['type', 'source'])
    const block: Extract<ContentBlock, { kind: 'document' }> = { kind: 'document', source: picked.source }
    const extra = nonEmpty(rest)
    if (extra) block.extra = extra
    return block
  }
  return { kind: 'opaque', provider: 'anthropic', blockType: String(t), payload: b }
}

function projectBlock(b: ContentBlock): Raw {
  switch (b.kind) {
    case 'text': {
      const out: Raw = { type: 'text', text: b.text }
      if ('citations' in b) out.citations = b.citations
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'reasoning': {
      const out: Raw = { type: 'thinking', thinking: b.text }
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'redacted-reasoning': {
      const out: Raw = { type: 'redacted_thinking' }
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'tool-use': {
      const out: Raw = { type: 'tool_use', id: b.callId, name: b.name, input: b.input }
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'tool-result': {
      const out: Raw = { type: 'tool_result', tool_use_id: b.callId }
      if ('body' in b && b.body !== undefined) {
        out.content = Array.isArray(b.body) ? b.body.map(projectBlock) : b.body
      }
      if ('isError' in b) out.is_error = b.isError
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'image': {
      const out: Raw = { type: 'image', source: b.source }
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'document': {
      const out: Raw = { type: 'document', source: b.source }
      if (b.extra) Object.assign(out, b.extra)
      return out
    }
    case 'opaque':
      return b.payload as Raw
    default: {
      const _exhaustive: never = b
      return _exhaustive
    }
  }
}


function mapOutcome(stopReason: unknown, stopSequence: unknown): TurnOutcome {
  const special: Record<string, 'refusal' | 'context-limit' | 'output-limit'> = {
    refusal: 'refusal',
    model_context_window_exceeded: 'context-limit',
    max_tokens: 'output-limit',
  }
  const kind = typeof stopReason === 'string' ? special[stopReason] : undefined
  const out: TurnOutcome = kind ? { result: kind } : { result: 'completed' }
  if (!kind && stopReason !== undefined) (out as { stopReason?: unknown }).stopReason = stopReason
  if (stopSequence !== undefined) (out as { stopSequence?: unknown }).stopSequence = stopSequence
  return out
}

function projectOutcome(o: TurnOutcome): Raw {
  switch (o.result) {
    case 'refusal':
    case 'context-limit':
    case 'output-limit': {
      const reasons = { refusal: 'refusal', 'context-limit': 'model_context_window_exceeded', 'output-limit': 'max_tokens' } as const
      const out: Raw = { stop_reason: reasons[o.result] }
      if ('stopSequence' in o) out.stop_sequence = o.stopSequence
      return out
    }
    case 'completed': {
      const out: Raw = {}
      if ('stopReason' in o) out.stop_reason = o.stopReason
      if ('stopSequence' in o) out.stop_sequence = o.stopSequence
      return out
    }
    case 'interrupted':
    case 'cancelled':
    case 'error':
      return { stop_reason: null, stop_sequence: null }
    default: {
      const _exhaustive: never = o
      return _exhaustive
    }
  }
}


function deriveThread(entry: Raw): ThreadId {
  if (typeof entry.agentId === 'string' && entry.agentId) return asThreadId(`agent:${entry.agentId}`)
  if (entry.isSidechain === true) return asThreadId('sidechain')
  return MAIN_THREAD
}

function envelope(
  entry: Raw,
  ctx: EncodeContext,
  actor: ActorRef,
  payload: RecordPayload,
  annotations: Raw | undefined,
): MercuryRecord {
  const ordinal = ctx.nextOrdinal()
  const rec: MercuryRecord = {
    schemaVersion: SCHEMA_VERSION,
    recordId: typeof entry.uuid === 'string' && entry.uuid ? asRecordId(entry.uuid) : mintRecordId(),
    sessionId: (typeof entry.sessionId === 'string' && entry.sessionId ? entry.sessionId : ctx.sessionId) as SessionId,
    threadId: deriveThread(entry),
    creationOrdinal: ordinal,
    updateOrdinal: ordinal,
    occurredAt: typeof entry.timestamp === 'string' && entry.timestamp ? entry.timestamp : ctx.observedAt,
    actor,
    source: ctx.source,
    payload,
  }
  if (typeof entry.parentUuid === 'string' && entry.parentUuid) rec.parentId = asRecordId(entry.parentUuid)
  if (annotations) rec.annotations = annotations
  return rec
}


export function entryToRecord(entry: Raw, ctx: EncodeContext): MercuryRecord {
  const t = entry.type

  if (t === 'assistant') {
    const { picked, rest } = take(entry, ['type', 'message', 'effort'])
    const msg = (picked.message ?? {}) as Raw
    const m = take(msg, ['content', 'model', 'id', 'usage', 'stop_reason', 'stop_sequence'])
    const content = Array.isArray(m.picked.content) ? (m.picked.content as Raw[]).map(mapBlock) : []
    const payload: RecordPayload = {
      kind: 'output',
      model: String(m.picked.model ?? ''),
      content,
      usage: mapUsage((m.picked.usage ?? {}) as Raw),
      outcome:
        entry.isApiErrorMessage === true
          ? {
              result: 'error',
              classification: typeof rest.error === 'string' && rest.error !== '' ? rest.error : 'unknown',
              ...(typeof rest.errorDetails === 'string' && rest.errorDetails !== '' ? { detail: rest.errorDetails } : {}),
            }
          : mapOutcome(
              'stop_reason' in m.picked ? m.picked.stop_reason : undefined,
              'stop_sequence' in m.picked ? m.picked.stop_sequence : undefined,
            ),
    }
    if ('id' in m.picked) payload.providerMessageId = String(m.picked.id)
    const apiRest = nonEmpty(m.rest)
    const meta: Raw = {}
    if (apiRest) meta.apiRest = apiRest
    if (!('stop_reason' in m.picked)) meta.noStopReason = true
    if (!('usage' in m.picked)) meta.noUsage = true
    if ('effort' in picked && picked.effort !== undefined) meta.effort = picked.effort
    if (Object.keys(meta).length > 0) payload.meta = meta
    return envelope(entry, ctx, { role: 'assistant', model: payload.model }, payload, nonEmpty(rest))
  }

  if (t === 'user') {
    const { picked, rest } = take(entry, ['type', 'message'])
    const msg = (picked.message ?? {}) as Raw
    const m = take(msg, ['content'])
    const content =
      typeof m.picked.content === 'string'
        ? m.picked.content
        : Array.isArray(m.picked.content)
          ? (m.picked.content as Raw[]).map(mapBlock)
          : ''
    const payload: RecordPayload = { kind: 'input', content }
    const meta: Raw = {}
    const msgRest = nonEmpty(m.rest)
    if (msgRest) meta.msgRest = msgRest
    if (Object.keys(meta).length > 0) payload.meta = meta
    return envelope(entry, ctx, { role: 'operator' }, payload, nonEmpty(rest))
  }

  if (t === 'progress') {
    const { picked, rest } = take(entry, ['type', 'data', 'toolUseID', 'parentToolUseID'])
    const payload: RecordPayload = {
      kind: 'progress',
      callId: asToolCallId(String(picked.toolUseID ?? '')),
      data: picked.data,
    }
    if ('parentToolUseID' in picked) payload.parentCallId = asToolCallId(String(picked.parentToolUseID))
    return envelope(entry, ctx, { role: 'system' }, payload, nonEmpty(rest))
  }

  if (t === 'attachment') {
    const { picked, rest } = take(entry, ['type', 'attachment'])
    const att = (picked.attachment ?? {}) as Raw
    const a = take(att, ['type'])
    const payload: RecordPayload = {
      kind: 'attachment',
      attachmentType: String(a.picked.type ?? ''),
      fields: a.rest,
    }
    return envelope(entry, ctx, { role: 'system' }, payload, nonEmpty(rest))
  }

  if (t === 'system') {
    const sub = entry.subtype
    if (
      sub === 'compact_boundary' ||
      sub === 'microcompact_boundary' ||
      sub === 'fork_boundary' ||
      sub === 'rewind_boundary'
    ) {
      const { picked, rest } = take(entry, ['type', 'subtype', 'content', 'logicalParentUuid'])
      const payload: RecordPayload = {
        kind: 'boundary',
        boundaryKind:
          sub === 'compact_boundary'
            ? 'compact'
            : sub === 'microcompact_boundary'
              ? 'microcompact'
              : sub === 'fork_boundary'
                ? 'fork'
                : 'rewind',
        fields: rest,
      }
      if ('content' in picked) payload.content = String(picked.content)
      if (typeof picked.logicalParentUuid === 'string') payload.logicalParent = asRecordId(picked.logicalParentUuid)
      return envelope(entry, ctx, { role: 'system' }, payload, undefined)
    }
    const { picked, rest } = take(entry, ['type', 'subtype', 'content', 'level'])
    const payload: RecordPayload = {
      kind: 'notice',
      noticeKind: String(sub ?? ''),
      fields: rest,
    }
    if ('content' in picked && typeof picked.content === 'string') payload.content = picked.content
    else if ('content' in picked) payload.fields.content = picked.content
    if ('level' in picked && typeof picked.level === 'string') payload.level = picked.level
    return envelope(entry, ctx, { role: 'system' }, payload, undefined)
  }

  if (typeof t === 'string') {
    const { rest } = take(entry, ['type'])
    const payload: RecordPayload = { kind: 'session-meta', metaKind: t, fields: rest }
    return envelope(entry, ctx, { role: 'system' }, payload, undefined)
  }

  return envelope(
    entry,
    ctx,
    { role: 'system' },
    { kind: 'unknown-retained', sourceKind: String(t), fields: { line: entry } },
    undefined,
  )
}


export function recordToEntry(rec: MercuryRecord): Raw {
  const p = rec.payload

  if (p.kind === 'output') {
    const meta = (p.meta ?? {}) as Raw
    const message: Raw = {
      content: p.content.map(projectBlock),
      model: p.model,
    }
    if ('providerMessageId' in p) message.id = p.providerMessageId
    if (!meta.noUsage) message.usage = projectUsage(p.usage)
    if (!meta.noStopReason) Object.assign(message, projectOutcome(p.outcome))
    else {
      const oc = projectOutcome(p.outcome)
      delete oc.stop_reason
      if ('stop_sequence' in oc) message.stop_sequence = oc.stop_sequence
    }
    if (meta.apiRest) Object.assign(message, meta.apiRest as Raw)
    const out: Raw = { ...(rec.annotations ?? {}), type: 'assistant', message }
    if (meta.effort !== undefined) out.effort = meta.effort
    return out
  }

  if (p.kind === 'input') {
    const meta = (p.meta ?? {}) as Raw
    const message: Raw = {
      content: typeof p.content === 'string' ? p.content : p.content.map(projectBlock),
    }
    if (meta.msgRest) Object.assign(message, meta.msgRest as Raw)
    return { ...(rec.annotations ?? {}), type: 'user', message }
  }

  if (p.kind === 'progress') {
    const out: Raw = { ...(rec.annotations ?? {}), type: 'progress', data: p.data, toolUseID: p.callId }
    if ('parentCallId' in p) out.parentToolUseID = p.parentCallId
    return out
  }

  if (p.kind === 'attachment') {
    return {
      ...(rec.annotations ?? {}),
      type: 'attachment',
      attachment: { type: p.attachmentType, ...p.fields },
    }
  }

  if (p.kind === 'boundary') {
    const out: Raw = {
      ...p.fields,
      type: 'system',
      subtype:
        p.boundaryKind === 'compact'
          ? 'compact_boundary'
          : p.boundaryKind === 'microcompact'
            ? 'microcompact_boundary'
            : p.boundaryKind === 'fork'
              ? 'fork_boundary'
              : p.boundaryKind === 'rewind'
                ? 'rewind_boundary'
                : 'microcompact_boundary',
    }
    if ('content' in p) out.content = p.content
    if (p.logicalParent !== undefined) out.logicalParentUuid = p.logicalParent
    return out
  }

  if (p.kind === 'notice') {
    const out: Raw = { ...p.fields, type: 'system', subtype: p.noticeKind }
    if ('content' in p) out.content = p.content
    if ('level' in p) out.level = p.level
    return out
  }

  if (p.kind === 'session-meta') {
    return { type: p.metaKind, ...p.fields }
  }

  if (p.kind === 'unknown-retained') {
    return (p.fields.line ?? p.fields) as Raw
  }

  throw new Error(`no entry projection for record kind ${p.kind}`)
}
