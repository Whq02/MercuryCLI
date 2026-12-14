import { getSystemPromptSectionCache, setSystemPromptSectionCacheEntry } from '../../../boot/process-state/processState.js'
import { getSystemContext } from '../../../engine/requestContext.js'
import type { BoundPrefixSection, BoundPrefixToolMark, AttachmentMessage, Message } from '../../../engine/message-shapes/message.js'
import type { Attachment } from '../../../engine/attachment-shapes/attachmentTypes.js'
import { createAttachmentMessage } from '../../../engine/attachment-shapes/attachmentMessage.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { armToolRosterRestore, conversationKeyModel, conversationRosterKey, toolRosterLatchFor, type RosterRestore } from '../toolEconomy.js'
import { getConversationToolSchemas } from '../toolSchemaCache.js'
import { clearSystemPromptSections } from '../../../engine/system-prompt/systemPromptSections.js'
import { carriesRecordedWhole, restoreWholeRecordedComposition, staticCompositionChanged } from '../../../engine/system-prompt/recordedComposition.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

interface BoundPrefixRecordOptions {
  rosterOnly?: boolean
  fold?: boolean
  context?: RequestContexts
}

export interface RequestContexts {
  userContext: Record<string, string>
  systemContext: Record<string, string>
}

interface BoundPrefixRecordData {
  boundKey: string
  rosterEnabled: boolean
  rosterModel: string
  roster: BoundPrefixToolMark[]
  sections: BoundPrefixSection[]
  systemContext: Record<string, string>
  userContext?: Record<string, string>
}

const MEMO_KEY = undefined

async function sentSystemContext(): Promise<Record<string, string>> {
  const cache = getSystemContext.cache as { has?: (key: unknown) => boolean } | undefined
  if (cache?.has?.(MEMO_KEY) !== true) return {}
  return { ...(await getSystemContext()) }
}

type BoundPrefixAttachment = Extract<Attachment, { type: 'bound_prefix' }>

const boundPrefixAttachmentOf = (message: Message): BoundPrefixAttachment | null =>
  message.type === 'attachment' && message.attachment.type === 'bound_prefix'
    ? (message.attachment as BoundPrefixAttachment)
    : null

async function buildBoundPrefixRecordData(
  rosterOwnerKey: string,
  messages: readonly Message[],
  model: string,
  opts?: BoundPrefixRecordOptions,
): Promise<BoundPrefixRecordData | null> {
  const boundKey = conversationRosterKey(rosterOwnerKey, messages, model)
  const latch = toolRosterLatchFor(rosterOwnerKey, messages, model)
  if (latch === undefined) return null
  const definitions = getConversationToolSchemas(boundKey)
  const roster: BoundPrefixToolMark[] = latch.names.map(name => ({ name, deferred: latch.deferred.has(name), ...(definitions.has(name) ? { definition: definitions.get(name)! } : {}) }))
  if (opts?.rosterOnly === true) {
    return {
      boundKey,
      rosterEnabled: latch.enabled,
      rosterModel: latch.model,
      roster,
      sections: [],
      systemContext: { ...(opts.context?.systemContext ?? {}) },
      ...(opts.context !== undefined ? { userContext: { ...opts.context.userContext } } : {}),
    }
  }
  const sections: BoundPrefixSection[] = []
  for (const [name, entry] of getSystemPromptSectionCache()) {
    for (const [key, value] of entry.byKey ?? []) {
      if (key !== entry.key) sections.push({ name, key, value })
    }
    sections.push({ name, key: entry.key, value: entry.value })
  }
  const systemContext = await sentSystemContext()
  return { boundKey, rosterEnabled: latch.enabled, rosterModel: latch.model, roster, sections, systemContext }
}

const emittedKeys = new Map<string, string>()

export async function boundPrefixRecordToEmit(
  rosterOwnerKey: string,
  messages: readonly Message[],
  model: string,
  opts?: BoundPrefixRecordOptions,
): Promise<AttachmentMessage | null> {
  const data = await buildBoundPrefixRecordData(rosterOwnerKey, messages, model, opts)
  if (data === null) return null
  const signature = rosterSignatureOf(data)
  if (emittedKeys.get(data.boundKey) === signature) return null
  emittedKeys.set(data.boundKey, signature)
  const recorded = [...messages].reverse().map(boundPrefixAttachmentOf).find(record => record?.boundKey === data.boundKey) ?? null
  const compatible = recorded !== null && Array.isArray(recorded.sections) && !staticCompositionChanged(recorded.sections)
  const recordedContexts = compatible && recorded.systemContext !== null && typeof recorded.systemContext === 'object' && !Array.isArray(recorded.systemContext)
  const sentContext = opts?.rosterOnly !== true && Object.keys(data.systemContext).length > 0 ? data.systemContext : null
  const contextStands = sentContext === null || !recordedContexts || JSON.stringify(recorded.systemContext) === JSON.stringify(sentContext)
  if (compatible && rosterSignatureOf(recorded) === signature && contextStands) return null
  return createAttachmentMessage({
    type: 'bound_prefix',
    boundKey: data.boundKey,
    rosterEnabled: data.rosterEnabled,
    rosterModel: data.rosterModel,
    roster: data.roster,
    sections: compatible ? recorded.sections : data.sections,
    systemContext: sentContext ?? (recordedContexts ? recorded.systemContext : data.systemContext),
    ...(recordedContexts && isContextRecord(recorded.userContext)
      ? { userContext: recorded.userContext }
      : data.userContext !== undefined
        ? { userContext: data.userContext }
        : {}),
  })
}

function isContextRecord(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value as Record<string, unknown>).every(entry => typeof entry === 'string')
}

export function recordedRequestContexts(messages: readonly Message[], boundKey: string): Partial<RequestContexts> | null {
  const record = [...messages].reverse().map(boundPrefixAttachmentOf).find(entry => entry?.boundKey === boundKey) ?? null
  if (record === null) return null
  const out: Partial<RequestContexts> = {}
  if (isContextRecord(record.userContext) && Object.keys(record.userContext).length > 0) out.userContext = { ...record.userContext }
  if (isContextRecord(record.systemContext) && Object.keys(record.systemContext).length > 0) out.systemContext = { ...record.systemContext }
  return out.userContext === undefined && out.systemContext === undefined ? null : out
}

function rosterModelOf(record: { boundKey: string; rosterModel?: unknown }): string {
  return typeof record.rosterModel === 'string' ? record.rosterModel : conversationKeyModel(record.boundKey)
}

function rosterSignatureOf(record: Pick<BoundPrefixRecordData, 'boundKey' | 'rosterEnabled' | 'roster'> & { rosterModel?: unknown }): string {
  return JSON.stringify({ boundKey: record.boundKey, rosterEnabled: record.rosterEnabled, rosterModel: rosterModelOf(record), roster: record.roster })
}

export function restoreBoundPrefixFromMessages(messages: readonly Message[], opts?: BoundPrefixRecordOptions): string | null {
  const records: BoundPrefixAttachment[] = []
  for (const message of messages) {
    const attachment = boundPrefixAttachmentOf(message)
    if (attachment !== null && typeof attachment.boundKey === 'string') records.push(attachment)
  }
  const newest = records[records.length - 1]
  if (newest === undefined) return null
  const boundKey = newest.boundKey
  const record = opts?.rosterOnly === true ? null : ([...records].reverse().find(entry => Array.isArray(entry.sections) && entry.sections.length > 0) ?? newest)

  const recordedSections = record !== null && Array.isArray(record.sections) ? (record.sections as BoundPrefixSection[]) : []
  const changed = staticCompositionChanged(recordedSections)
  if (opts?.fold === true && (changed || carriesRecordedWhole(recordedSections))) return null
  if (changed) {
    emittedKeys.delete(boundKey)
    clearSystemPromptSections()
    restoreWholeRecordedComposition(boundKey)
  }
  const sections = changed ? [] : recordedSections
  for (const section of sections) {
    if (typeof section?.name !== 'string') continue
    setSystemPromptSectionCacheEntry(section.name, section.value ?? null, section.key ?? null)
  }

  let marks: RosterRestore['marks'] = []
  for (const entry of records) {
    const roster = Array.isArray(entry.roster) ? (entry.roster as BoundPrefixToolMark[]) : []
    marks = roster
      .filter(mark => typeof mark?.name === 'string')
      .map(mark => {
        if (typeof mark.definition === 'string') {
          try {
            const definition = JSON.parse(mark.definition) as { name?: unknown; input_schema?: unknown } | null
            if (definition !== null && definition.name === mark.name && typeof definition.input_schema === 'object' && definition.input_schema !== null) {
              return { name: mark.name, deferred: mark.deferred === true, definition: mark.definition }
            }
          } catch (error) { passedOver(error) }
        }
        return { name: mark.name, deferred: mark.deferred === true }
      })
    armToolRosterRestore({ key: entry.boundKey, enabled: entry.rosterEnabled === true, marks, model: rosterModelOf(entry) })
  }

  const systemContext = changed || opts?.fold === true ? undefined : record?.systemContext
  if (systemContext !== null && systemContext !== undefined && typeof systemContext === 'object' && !Array.isArray(systemContext)) {
    const cache = getSystemContext.cache as { set?: (key: unknown, value: unknown) => unknown } | undefined
    cache?.set?.(MEMO_KEY, Promise.resolve({ ...(systemContext as Record<string, string>) }))
  }

  logForDebugging(
    `prefix record: the first exchange restored (${records.length} record(s), ${marks.length} roster tools in the newest, ${sections.length} sections, ${Object.keys(systemContext ?? {}).length} context keys) for ${boundKey} — the roster, sections and system context re-send as first sent`,
  )
  return boundKey
}
