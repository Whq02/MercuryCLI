import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { THINKING_BINDING_CONTROLS_BETA_HEADER } from '../betaHeaders.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { getSessionId } from '../../../boot/process-state/processState.js'
import type { AssistantMessage, AttachmentMessage, DeadThinkingMark, Message } from '../../../engine/message-shapes/message.js'
import { isToolResultMessage } from '../../../engine/messages/merge.js'
import { createAttachmentMessage } from '../../../engine/attachment-shapes/attachmentMessage.js'
import type { InputTransformation } from '../../../engine/message-shapes/wire.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { getGlobalConfig } from '../../../platform/config/globalConfig.js'
import { getMercuryHome } from '../../../platform/environment/envUtils.js'
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { thinkingFromOtherModels } from '../../../engine/messages/apiFilters.js'
import { getModelKnowledgeCutoff } from '../../facts/capabilities.js'
import { getCanonicalName, getPublicModelDisplayName } from '../../catalogue/engineModel.js'
import { isFirstPartyAnthropicBaseUrl } from '../../facts/providers.js'
import { servedModelOfAssistantRow } from '../../catalogue/retainedModel.js'
import { SPAWN_SWITCH_LABEL } from '../../../daemon/switchboard/spawnSwitches.js'
import { consumeLawfulPrefixChange } from '../lawfulPrefixChange.js'
import { PUBLIC_HOME_SLUG } from '../../../platform/update-channel/channelCore.js'
import { DEAD_THINKING_PLACEHOLDER } from '../../facts/deadThinkingPlaceholder.js'
import { persistedDropState, rememberDropState, withoutCacheControl } from './prefixLedger.js'
import type { RequestContextPlan } from '../../../engine/run/requestContextPlan.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { promptTierOf } from '../../../engine/system-prompt/promptTier.js'

type PrefixMismatchBehavior = 'drop_block' | 'error'

type ThinkingBlockBinding = {
  block_binding: { prefix_mismatch_behavior: PrefixMismatchBehavior }
}

interface ThinkingBindingSetting {
  behavior: PrefixMismatchBehavior | null
  explicit: boolean
}

export function resolveThinkingBindingSetting(raw: string | undefined): ThinkingBindingSetting {
  if (raw === undefined || raw.trim() === '') return { behavior: 'drop_block', explicit: false }
  const value = raw.trim().toLowerCase()
  if (value === 'error') return { behavior: 'error', explicit: true }
  if (value === 'drop_block' || value === 'drop' || value === '1' || value === 'true') {
    return { behavior: 'drop_block', explicit: true }
  }
  if (value === '0' || value === 'off' || value === 'false' || value === 'none') {
    return { behavior: null, explicit: true }
  }
  logForDebugging(
    `MERCURY_THINKING_BINDING=${raw}: not a known value (drop_block · error · off) — riding drop_block`,
    { level: 'warn' },
  )
  return { behavior: 'drop_block', explicit: true }
}

interface ThinkingBindingReads {
  firstParty?: () => boolean
  env?: string | undefined
}

export function applyThinkingBinding<T extends { type: string }>(
  thinking: T | undefined,
  betas: string[],
  reads?: ThinkingBindingReads,
): T | (T & ThinkingBlockBinding) | undefined {
  if (thinking === undefined) return thinking
  const raw = reads !== undefined && 'env' in reads ? reads.env : flagEnv('MERCURY_THINKING_BINDING')
  const setting = resolveThinkingBindingSetting(raw)
  if (setting.behavior === null) return thinking
  if (!setting.explicit) {
    const firstParty = (reads?.firstParty ?? isFirstPartyAnthropicBaseUrl)()
    if (!firstParty) return thinking
  }
  if (!betas.includes(THINKING_BINDING_CONTROLS_BETA_HEADER)) {
    betas.push(THINKING_BINDING_CONTROLS_BETA_HEADER)
  }
  return { ...thinking, block_binding: { prefix_mismatch_behavior: setting.behavior } }
}

export function inputTransformationsOf(message: unknown): InputTransformation[] {
  const list = (message as { input_transformations?: unknown } | null | undefined)?.input_transformations
  if (!Array.isArray(list)) return []
  return list.filter(
    (entry): entry is InputTransformation =>
      typeof entry === 'object' && entry !== null && typeof (entry as { type?: unknown }).type === 'string',
  )
}

function describeInputTransformations(list: readonly InputTransformation[]): string | null {
  if (list.length === 0) return null
  const dropped = list.filter(entry => entry.type === 'thinking_dropped')
  const count = dropped.length > 0 ? dropped.length : list.length
  const first = list[0]!
  const reasons = new Set(list.map(entry => entry.reason))
  const noun = count === 1 ? 'thinking block' : 'thinking blocks'
  if (reasons.size === 1 && reasons.has('prefix_binding_mismatch')) {
    return `Preserved thinking: the API dropped ${count} ${noun} — the history before ${first.path} changed since they were written (a client-side edit); the model re-plans without that reasoning this turn.`
  }
  if (reasons.size === 1 && reasons.has('model_binding_mismatch')) {
    return `Preserved thinking: the API dropped ${count} ${noun} written by another model (the conversation switched models); the model re-plans without them this turn.`
  }
  if (reasons.size === 1 && (reasons.has('organization_binding_mismatch') || reasons.has('end_user_binding_mismatch'))) {
    return `Preserved thinking: the API dropped ${count} ${noun} written under another sign-in or account (this model's thinking stays with the sign-in that wrote it); the model re-plans without them this turn.`
  }
  return `Preserved thinking: the API dropped ${count} ${noun} (${[...reasons].join(', ')}; first at ${first.path}); the model re-plans without that reasoning this turn.`
}


type LawfulPrefixChange =
  | 'compaction'
  | 'model-switch'
  | 'account-switch'
  | 'operator-setting'
  | 'declared'
  | 'roster-switch'
  | 'build-update'
  | 'thinking-cleared'
  | 'context-edited'

interface PrefixMark {
  firstRow: string | null
  compactBoundary: string | null
  modelTransition: string | null
  rosterTransition: string | null
  rosterChange: string | null
  model: string
  settings: string
  build?: string
  buildTree?: string
  thinkingClearActive: boolean
  contextEditActive: boolean
}

interface LiveOperatorSettings {
  permissionMode?: string
  responseProfile?: string
}

const SETTING_LABELS: Record<string, string> = {
  mode: 'the permission mode',
  profile: 'the response profile',
}

function productBuild(): string {
  return typeof MACRO !== 'undefined' && typeof MACRO.VERSION === 'string' && MACRO.VERSION !== '' ? MACRO.VERSION : 'unknown'
}

function describeBuildMove(previous: string | undefined, current: string): string {
  return previous === undefined || previous === current ? `the update to ${current}` : `the update from ${previous} to ${current}`
}

function spellOperatorSettings(live: LiveOperatorSettings | undefined): string {
  let profile = live?.responseProfile
  if (profile === undefined) {
    try {
      profile = getGlobalConfig().responseProfile ?? 'balanced'
    } catch {
      profile = undefined
    }
  }
  return `mode=${live?.permissionMode ?? '?'};profile=${profile ?? '?'}`
}

function describeSettingsMove(previous: string, current: string): string | null {
  const parse = (spelled: string): Map<string, string> =>
    new Map(spelled.split(';').filter(Boolean).map(part => {
      const at = part.indexOf('=')
      return [part.slice(0, at), part.slice(at + 1)] as [string, string]
    }))
  const before = parse(previous)
  const after = parse(current)
  const moved: string[] = []
  for (const [key, value] of after) {
    const was = before.get(key)
    if (was === undefined || was === '?' || value === '?' || was === value) continue
    moved.push(`${SETTING_LABELS[key] ?? key} (${was} → ${value})`)
  }
  return moved.length === 0 ? null : moved.join(' and ')
}

export function prefixMarkOf(
  messages: readonly Message[],
  model: string,
  live?: LiveOperatorSettings,
  context?: { thinkingClearActive?: boolean; requestPlan?: RequestContextPlan },
): PrefixMark {
  let firstRow: string | null = null
  let compactBoundary: string | null = null
  let modelTransition: string | null = null
  let rosterTransition: string | null = null
  let rosterChange: string | null = null
  for (const message of messages) {
    if (message.type === 'user' || message.type === 'assistant') {
      firstRow = message.uuid
      break
    }
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.type !== 'system') continue
    const subtype = (message as { subtype?: string }).subtype
    if (compactBoundary === null && subtype === 'compact_boundary') compactBoundary = message.uuid
    if (modelTransition === null && subtype === 'model_transition') modelTransition = message.uuid
    if (rosterTransition === null && subtype === 'roster_transition') {
      rosterTransition = message.uuid
      const row = message as { toggle?: 'subagents' | 'workflows'; on?: boolean }
      rosterChange = row.toggle !== undefined ? `${SPAWN_SWITCH_LABEL[row.toggle]} ${row.on === false ? 'off' : 'on'}` : null
    }
    if (compactBoundary !== null && modelTransition !== null && rosterTransition !== null) break
  }
  const tree = runningBuildTree()
  return {
    firstRow,
    compactBoundary,
    modelTransition,
    rosterTransition,
    rosterChange,
    model,
    settings: spellOperatorSettings(live),
    build: productBuild(),
    ...(tree !== null ? { buildTree: tree } : {}),
    thinkingClearActive: context?.thinkingClearActive === true,
    contextEditActive: context?.requestPlan?.mode === 'apply' &&
      (context.requestPlan.reductions.timeBasedCleared > 0 || (context.requestPlan.reductions.pressurePruned?.cleared ?? 0) > 0),
  }
}

type DropKind = 'none' | 'first' | 'lawful' | 'recurrent'

interface DropOutcome {
  kind: DropKind
  lawful: LawfulPrefixChange | null
  detail: string | null
  rosterChange: string | null
  consecutive: number
  count: number
  path: string | null
  reason: string | null
  paint: boolean
  part: string | null
  behind?: number
}

interface OwnerDropState {
  mark: PrefixMark
  kind: DropKind
  consecutive: number
  defectNoticed: boolean
  editNoticed: boolean
}

const dropStates = new Map<string, OwnerDropState>()

const DROP_KINDS: ReadonlySet<string> = new Set(['none', 'first', 'lawful', 'recurrent'])

function priorDropState(owner: string): OwnerDropState | undefined {
  const held = dropStates.get(owner)
  if (held !== undefined) return held
  const stored = persistedDropState(owner) as Partial<OwnerDropState> | null
  if (stored === null || typeof stored !== 'object') return undefined
  const mark = stored.mark
  if (mark === undefined || mark === null || typeof mark !== 'object' || typeof mark.model !== 'string' || typeof mark.settings !== 'string') return undefined
  if (typeof stored.kind !== 'string' || !DROP_KINDS.has(stored.kind)) return undefined
  const revived: OwnerDropState = {
    mark,
    kind: stored.kind,
    consecutive: typeof stored.consecutive === 'number' ? stored.consecutive : 0,
    defectNoticed: stored.defectNoticed === true,
    editNoticed: stored.editNoticed === true,
  }
  dropStates.set(owner, revived)
  return revived
}

function holdDropState(owner: string, state: OwnerDropState): void {
  dropStates.set(owner, state)
  rememberDropState(owner, state)
}

const rewriteNoticed = new Set<string>()

export function takeRewriteNoticeOnce(owner: string): boolean {
  if (rewriteNoticed.has(owner)) return false
  rewriteNoticed.add(owner)
  return true
}

export function classifyThinkingDrops(
  owner: string,
  list: readonly InputTransformation[],
  mark: PrefixMark,
  opts?: { byteMoved?: boolean },
): DropOutcome {
  const dropped = list.filter(entry => entry.type === 'thinking_dropped')
  const previous = priorDropState(owner)
  const declared = consumeLawfulPrefixChange(owner)
  if (dropped.length === 0) {
    holdDropState(owner, { mark, kind: 'none', consecutive: 0, defectNoticed: previous?.defectNoticed ?? false, editNoticed: previous?.editNoticed ?? false })
    return { kind: 'none', lawful: null, detail: null, rosterChange: null, consecutive: 0, count: 0, path: null, reason: null, paint: false, part: null }
  }
  let lawful: LawfulPrefixChange | null = null
  let detail: string | null = null
  if (declared !== null) {
    lawful = 'declared'
    detail = declared
  } else if (previous !== undefined) {
    if (previous.mark.build !== mark.build || (previous.mark.buildTree ?? null) !== (mark.buildTree ?? null)) {
      lawful = 'build-update'
      detail = describeBuildMove(previous.mark.build, mark.build ?? productBuild())
    } else if (previous.mark.firstRow !== mark.firstRow || previous.mark.compactBoundary !== mark.compactBoundary) {
      lawful = 'compaction'
    } else if (previous.mark.model !== mark.model || previous.mark.modelTransition !== mark.modelTransition) {
      lawful = 'model-switch'
    } else if (previous.mark.rosterTransition !== mark.rosterTransition) {
      lawful = 'roster-switch'
    } else {
      const moved = describeSettingsMove(previous.mark.settings, mark.settings)
      if (moved !== null) {
        lawful = 'operator-setting'
        detail = moved
      }
    }
  }
  const reasons = new Set(dropped.map(entry => entry.reason))
  if (reasons.size === 1 && reasons.has('model_binding_mismatch')) lawful = 'model-switch'
  if (reasons.size === 1 && (reasons.has('organization_binding_mismatch') || reasons.has('end_user_binding_mismatch'))) lawful = 'account-switch'
  if (lawful === null && opts?.byteMoved !== true) {
    if (mark.contextEditActive) lawful = 'context-edited'
    else if (mark.thinkingClearActive) lawful = 'thinking-cleared'
  }
  let kind: DropKind
  let consecutive: number
  if (lawful !== null) {
    kind = 'lawful'
    consecutive = 1
  } else if (previous !== undefined && (previous.kind === 'first' || previous.kind === 'recurrent')) {
    kind = 'recurrent'
    consecutive = previous.consecutive + 1
  } else {
    kind = 'first'
    consecutive = 1
  }
  const isSelfEdit = lawful === 'thinking-cleared' || lawful === 'context-edited'
  const defectNoticed = previous?.defectNoticed ?? false
  const editNoticed = previous?.editNoticed ?? false
  const paint = isSelfEdit ? !editNoticed : kind !== 'recurrent'
  holdDropState(owner, {
    mark,
    kind,
    consecutive,
    defectNoticed: defectNoticed || kind === 'recurrent',
    editNoticed: editNoticed || isSelfEdit,
  })
  const first = dropped[0]!
  return {
    kind,
    lawful,
    detail,
    rosterChange: lawful === 'roster-switch' ? mark.rosterChange : null,
    consecutive,
    count: dropped.length,
    path: first.path,
    reason: first.reason,
    paint,
    part: null,
  }
}

function ledgerClause(outcome: DropOutcome): string {
  if (outcome.part !== null) return ` Mercury's prefix ledger names the part that moved: ${outcome.part}.`
  if (typeof outcome.behind === 'number' && outcome.behind > 0) {
    return ` Mercury's prefix record was ${outcome.behind} request${outcome.behind === 1 ? '' : 's'} behind the history when this request went out (the previous process ended before its last write), so the part that moved is not named.`
  }
  return ''
}

export function describePrefixRewrite(part: string, path: string): string {
  return `Preserved thinking: Mercury rewrote already-sent history before this request — ${part} (${path}); the API reported no dropped block this turn. This is a Mercury defect, not the model's: run \`mercury health\` and paste its "Preserved thinking" row into a bug report at ${issuesUrl()}.`
}

function describePathTurn(path: string | null, turn: number | null): string {
  const match = path === null ? null : /^messages\.(\d+)\./.exec(path)
  if (match === null) return 'an earlier turn'
  if (turn !== null) return turn <= 1 ? 'the first turn' : `turn ${turn}`
  return Number(match[1]) <= 1 ? 'the first turn' : 'an earlier turn'
}

export function turnOrdinalOfWirePath(
  path: string | null,
  wireMessageIds: readonly (string | null)[],
  history: readonly Message[],
): number | null {
  const match = path === null ? null : /^messages\.(\d+)\./.exec(path)
  if (match === null) return null
  const messageId = wireMessageIds[Number(match[1])]
  if (typeof messageId !== 'string' || messageId.length === 0) return null
  let turns = 0
  for (const row of history) {
    if (row.type === 'user' && !isToolResultMessage(row) && (row as { isMeta?: boolean }).isMeta !== true) turns++
    if (row.type === 'assistant' && row.message.id === messageId) return turns
  }
  return null
}

function describePathClass(path: string | null): string {
  const match = path === null ? null : /^messages\.(\d+)\./.exec(path)
  if (match === null) return 'somewhere before the dropped block'
  const index = Number(match[1])
  if (index <= 1) return 'the first exchange changed: the top-level system prompt, the tools array or the first user turn'
  return `a turn before messages.${index} changed, or the system prompt or the tools array`
}

function issuesUrl(): string {
  const packaged = typeof MACRO !== 'undefined' && typeof MACRO.PACKAGE_URL === 'string' ? MACRO.PACKAGE_URL : ''
  const base = packaged.length > 0 ? packaged : `https://github.com/${PUBLIC_HOME_SLUG}`
  return `${base.replace(/\/$/, '')}/issues`
}

export function describeThinkingDrops(
  list: readonly InputTransformation[],
  outcome: DropOutcome,
  turn: number | null = null,
): string | null {
  if (outcome.kind === 'none' || !outcome.paint) return null
  const count = outcome.count
  const noun = count === 1 ? 'thinking block' : 'thinking blocks'
  const path = describePathTurn(outcome.path ?? null, turn)
  switch (outcome.kind) {
    case 'lawful':
      if (outcome.lawful === 'compaction') {
        return `Preserved thinking: the API dropped ${count} ${noun} after the compaction — the history before ${path} was folded into the summary, so the model re-plans without that reasoning this turn (expected once).`
      }
      if (outcome.lawful === 'roster-switch') {
        return `Preserved thinking: the API dropped ${count} ${noun} after you turned ${outcome.rosterChange ?? 'a spawn switch on or off'} — the tool roster changed with it, so the model re-plans without that reasoning this turn (expected once).`
      }
      if (outcome.lawful === 'operator-setting') {
        return `Preserved thinking: the API dropped ${count} ${noun} after you changed ${outcome.detail ?? 'a setting'} — the system prompt and the tool roster moved with it, so the model re-plans without that reasoning this turn (expected once).`
      }
      if (outcome.lawful === 'declared') {
        return `Preserved thinking: the API dropped ${count} ${noun} after ${outcome.detail ?? 'a change you asked for'} — the system prompt and the tool roster moved with it, so the model re-plans without that reasoning this turn (expected once).`
      }
      if (outcome.lawful === 'build-update') {
        return `Preserved thinking: the API dropped ${count} ${noun} after ${outcome.detail ?? 'an update'} — the system prompt and the tool roster moved with the build, so the model re-plans without that reasoning this turn (expected once).`
      }
      if (outcome.lawful === 'thinking-cleared') {
        return `Preserved thinking: the API dropped ${count} ${noun} — Mercury cleared reasoning older than the last turn after an hour idle (its own context edit), so the model re-plans without that earlier reasoning; later requests carry it no more (expected once).`
      }
      if (outcome.lawful === 'context-edited') {
        return `Preserved thinking: the API dropped ${count} ${noun} — Mercury pruned superseded tool results to fit the context window, and the reasoning bound to them was cleared with them, so the model re-plans without it; later requests carry it no more (expected once).`
      }
      if (outcome.lawful === 'account-switch') return describeInputTransformations(list)
      if (outcome.reason === 'model_binding_mismatch') return describeInputTransformations(list)
      return `Preserved thinking: the API dropped ${count} ${noun} after the model switch — the history before ${path} moved with it; the model re-plans without that reasoning this turn (expected once).`
    case 'first':
      return `${describeInputTransformations(list) ?? ''}${ledgerClause(outcome)}`
    case 'recurrent':
      return null
  }
}


function markOfDrop(
  entry: InputTransformation,
  wireMessageIds: readonly (string | null)[],
  stripped: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): DeadThinkingMark | null {
  if (entry.type !== 'thinking_dropped') return null
  const match = /^messages\.(\d+)\.content\.(\d+)$/.exec(entry.path ?? '')
  if (match === null) return null
  const messageId = wireMessageIds[Number(match[1])]
  if (typeof messageId !== 'string' || messageId.length === 0) return null
  const sentIndex = Number(match[2])
  const gone = stripped.get(messageId)
  if (gone === undefined || gone.size === 0) return { messageId, blockIndex: sentIndex }
  let seen = -1
  for (let index = 0; index < sentIndex + gone.size + 1; index++) {
    if (gone.has(index)) continue
    seen++
    if (seen === sentIndex) return { messageId, blockIndex: index }
  }
  return null
}

export function marksFromDrops(
  list: readonly InputTransformation[],
  wireMessageIds: readonly (string | null)[],
  stripped: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): DeadThinkingMark[] {
  const out: DeadThinkingMark[] = []
  for (const entry of list) {
    const mark = markOfDrop(entry, wireMessageIds, stripped)
    if (mark !== null && !out.some(held => held.messageId === mark.messageId && held.blockIndex === mark.blockIndex)) out.push(mark)
  }
  return out
}

export function freshDrops(
  list: readonly InputTransformation[],
  wireMessageIds: readonly (string | null)[],
  stripped: ReadonlyMap<string, ReadonlySet<number>>,
  known: ReadonlyMap<string, ReadonlySet<number>>,
): InputTransformation[] {
  return list.filter(entry => {
    if (entry.type !== 'thinking_dropped') return true
    const mark = markOfDrop(entry, wireMessageIds, stripped)
    return mark === null || known.get(mark.messageId)?.has(mark.blockIndex) !== true
  })
}

function collectMarks(messages: readonly Message[], read: (message: Message) => unknown): Map<string, Set<number>> {
  const marks = new Map<string, Set<number>>()
  for (const message of messages) {
    const list = read(message)
    if (!Array.isArray(list)) continue
    for (const mark of list) {
      const m = mark as { messageId?: unknown; blockIndex?: unknown }
      if (typeof m.messageId !== 'string' || typeof m.blockIndex !== 'number') continue
      let set = marks.get(m.messageId)
      if (set === undefined) {
        set = new Set<number>()
        marks.set(m.messageId, set)
      }
      set.add(m.blockIndex)
    }
  }
  return marks
}

export function deadThinkingMarks(messages: readonly Message[]): Map<string, Set<number>> {
  return collectMarks(messages, message =>
    message.type === 'attachment' && (message.attachment as { type?: string }).type === 'dead_thinking'
      ? (message.attachment as { dead?: unknown }).dead
      : message.type === 'system' && (message as { subtype?: string }).subtype === 'thinking_dead'
        ? (message as { dead?: unknown }).dead
        : undefined)
}

export function droppedThinkingMarks(messages: readonly Message[]): Map<string, Set<number>> {
  return collectMarks(messages, message =>
    message.type === 'attachment' && (message.attachment as { type?: string }).type === 'dropped_thinking'
      ? (message.attachment as { dropped?: unknown }).dropped
      : undefined)
}

export function createDeadThinkingAttachment(dead: DeadThinkingMark[]): AttachmentMessage {
  return createAttachmentMessage({ type: 'dead_thinking', dead })
}

export function createDroppedThinkingAttachment(dropped: DeadThinkingMark[]): AttachmentMessage {
  return createAttachmentMessage({ type: 'dropped_thinking', dropped })
}

const isThinkingContent = (block: unknown): boolean => {
  const type = (block as { type?: unknown } | null)?.type
  return type === 'thinking' || type === 'redacted_thinking'
}

export function stripDeadThinking<M extends Message>(messages: M[], marks: ReadonlyMap<string, ReadonlySet<number>>): M[] {
  if (marks.size === 0) return messages
  let changed = false
  const result = messages.map(msg => {
    if (msg.type !== 'assistant') return msg
    const indices = marks.get(msg.message.id)
    if (indices === undefined) return msg
    const content = msg.message.content
    if (!Array.isArray(content)) return msg
    const filtered = content.filter((block, index) => !(indices.has(index) && isThinkingContent(block)))
    if (filtered.length === content.length) return msg
    changed = true
    if (filtered.length === 0) {
      filtered.push({ type: 'text' as const, text: DEAD_THINKING_PLACEHOLDER, citations: [] })
    }
    return { ...msg, message: { ...msg.message, content: filtered } } as typeof msg
  })
  return changed ? result : messages
}


function isSameModel(a: string, b: string): boolean {
  return getCanonicalName(a) === getCanonicalName(b)
}

const THINKING_READ_BY_ALL: readonly string[] = [
  'claude-opus-4-6', 'claude-opus-4-5', 'claude-opus-4-1',
  'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-5',
  'claude-haiku-4-5',
]

const THINKING_READ_BY: Readonly<Record<string, readonly string[]>> = {
  'claude-fable-5-2': ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-opus-5-5', 'claude-fable-5', 'claude-fable-5-1'],
  'claude-fable-5-1': ['claude-opus-5', 'claude-opus-5-5', 'claude-fable-5'],
  'claude-fable-5': ['claude-opus-5'],
  'claude-opus-5-5': ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5'],
  'claude-opus-5': [],
  'claude-sonnet-5-5': ['claude-haiku-5-5'],
  'claude-haiku-5-5': [],
}

function readsThinkingOf(target: string, writer: string): boolean {
  const [to, from] = [getCanonicalName(target), getCanonicalName(writer)]
  if (to === from) return true
  const reads = Object.hasOwn(THINKING_READ_BY, to) ? THINKING_READ_BY[to] : undefined
  if (THINKING_READ_BY_ALL.includes(from)) return reads !== undefined || THINKING_READ_BY_ALL.includes(to)
  return reads?.includes(from) ?? false
}

export function thinkingPrefixDigest(system: unknown, tools: unknown): string {
  return createHash('sha256').update(JSON.stringify({ system: withoutCacheControl(system), tools: withoutCacheControl(tools) })).digest('hex').slice(0, 32)
}

export function thinkingCarryRides(reads?: ThinkingBindingReads): boolean {
  const raw = reads !== undefined && 'env' in reads ? reads.env : flagEnv('MERCURY_THINKING_BINDING')
  const setting = resolveThinkingBindingSetting(raw)
  if (setting.behavior !== 'drop_block') return false
  return setting.explicit || (reads?.firstParty ?? isFirstPartyAnthropicBaseUrl)()
}

export function carriesThinking(
  row: AssistantMessage,
  target: string,
  prefix: string | undefined,
  dropped: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): boolean {
  if (isSameModel(row.message.model, target)) return true
  if (prefix === undefined || row.thinkingPrefix !== prefix || !readsThinkingOf(target, row.message.model)) return false
  return (dropped.get(row.message.id)?.size ?? 0) === 0
}

function expectedToCarry(row: AssistantMessage, target: string, standing: string | undefined, dropped: ReadonlyMap<string, ReadonlySet<number>>): boolean {
  if (isSameModel(row.message.model, target)) return true
  if (!thinkingCarryRides() || getModelKnowledgeCutoff(row.message.model) !== getModelKnowledgeCutoff(target) || promptTierOf(row.message.model) !== promptTierOf(target)) return false
  return carriesThinking(row, target, standing, dropped)
}

function lastServedRow(messages: readonly Message[]): { uuid: string; model: string } | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]!
    if (row.type !== 'assistant') continue
    const model = servedModelOfAssistantRow(row)
    if (model !== undefined) return { uuid: String(row.uuid), model }
  }
  return null
}

function standingThinkingPrefix(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]!
    if (row.type === 'assistant' && servedModelOfAssistantRow(row) !== undefined) return row.thinkingPrefix
  }
  return undefined
}

export function modelSwitchReceipt(
  owner: string,
  messages: readonly Message[],
  currentModel: string,
): { key: string; text: string } | null {
  const previous = lastServedRow(messages)
  if (previous === null || isSameModel(previous.model, currentModel)) return null
  const standing = standingThinkingPrefix(messages)
  const dropped = droppedThinkingMarks(messages)
  const foreign = thinkingFromOtherModels(messages, currentModel, (_writer, target, row) => expectedToCarry(row, target, standing, dropped))
  if (foreign.count === 0) return null
  const display = (model: string): string => getPublicModelDisplayName(model) ?? model
  const writers = foreign.models.map(display).join(', ')
  const one = foreign.count === 1
  return {
    key: `${owner}|${previous.uuid}|${getCanonicalName(currentModel)}`,
    text: `Preserved thinking: ${foreign.count} ${one ? 'thinking block' : 'thinking blocks'} written by ${writers} ${one ? 'stays' : 'stay'} out of the requests to ${display(currentModel)} (the conversation switched models); the model re-plans without ${one ? 'it' : 'them'}.`,
  }
}


interface ThinkingDropLedger {
  last: {
    at: string
    kind: Exclude<DropKind, 'none'> | 'rewrite'
    lawful: LawfulPrefixChange | null
    detail?: string | null
    reason: string | null
    path: string | null
    count: number
    consecutive: number
    model: string
    part?: string | null
    behind?: number
  }
  longestRun: number
  session?: {
    id: string
    drops: number
    accountSwitches?: number
    lawfulDrops?: number
    notice: string | null
  }
}

function thinkingDropLedgerPath(): string {
  return join(getMercuryHome(), 'preserved-thinking.json')
}

function sessionRecord(
  previous: ThinkingDropLedger | null,
  sessionId: string,
  deltas: { drops: number; accountSwitches?: number; lawfulDrops?: number },
  notice: string | null,
): NonNullable<ThinkingDropLedger['session']> {
  const same = previous?.session?.id === sessionId ? previous.session : undefined
  const accountSwitches = (typeof same?.accountSwitches === 'number' ? same.accountSwitches : 0) + (deltas.accountSwitches ?? 0)
  const lawfulDrops = (typeof same?.lawfulDrops === 'number' ? same.lawfulDrops : 0) + (deltas.lawfulDrops ?? 0)
  return {
    id: sessionId,
    drops: (typeof same?.drops === 'number' ? same.drops : 0) + deltas.drops,
    ...(accountSwitches > 0 ? { accountSwitches } : {}),
    ...(lawfulDrops > 0 ? { lawfulDrops } : {}),
    notice: notice ?? (typeof same?.notice === 'string' ? same.notice : null),
  }
}

export function recordThinkingDropLedger(
  outcome: DropOutcome,
  model: string,
  notice: string | null = null,
  sessionId: string = getSessionId(),
): void {
  if (outcome.kind === 'none') return
  try {
    const previous = readThinkingDropLedger()
    const isLawful = outcome.kind === 'lawful'
    if (outcome.part === null && outcome.kind === 'recurrent' && typeof previous?.last.part === 'string' && previous.last.kind !== 'lawful') {
      outcome.part = previous.last.part
    }
    if (outcome.part === null && outcome.behind === undefined && outcome.kind === 'recurrent' && typeof previous?.last.behind === 'number' && previous.last.kind !== 'lawful') {
      outcome.behind = previous.last.behind
    }
    const nextSession = sessionRecord(
      previous,
      sessionId,
      isLawful
        ? { drops: 0, accountSwitches: outcome.lawful === 'account-switch' ? 1 : 0, lawfulDrops: 1 }
        : { drops: 1 },
      isLawful && previous?.session?.id === sessionId && (previous.session.drops > 0 || previous.last.kind === 'rewrite')
        ? previous.session.notice
        : notice,
    )
    const keepPriorFault =
      isLawful &&
      previous !== null &&
      previous.session?.id === sessionId &&
      (previous.last.kind === 'rewrite' || previous.last.kind === 'recurrent' || (previous.last.kind === 'first' && typeof previous.last.part === 'string' && previous.last.part.length > 0))
    const ledger: ThinkingDropLedger = {
      last: keepPriorFault
        ? previous.last
        : {
            at: new Date().toISOString(),
            kind: outcome.kind,
            lawful: outcome.lawful,
            ...(outcome.detail !== null ? { detail: outcome.detail } : {}),
            reason: outcome.reason,
            path: outcome.path,
            count: outcome.count,
            consecutive: outcome.consecutive,
            model,
            ...(outcome.part !== null ? { part: outcome.part } : {}),
            ...(typeof outcome.behind === 'number' && outcome.behind > 0 ? { behind: outcome.behind } : {}),
          },
      longestRun: Math.max(previous?.longestRun ?? 0, isLawful ? 0 : outcome.consecutive),
      session: nextSession,
    }
    writeThinkingDropLedger(ledger)
  } catch (error) {
    logForDebugging(`preserved thinking: the health ledger could not be written (${String(error)})`, { level: 'warn' })
  }
}

export function recordPrefixRewriteLedger(
  part: string,
  path: string,
  model: string,
  notice: string | null = null,
  sessionId: string = getSessionId(),
): void {
  try {
    const previous = readThinkingDropLedger()
    writeThinkingDropLedger({
      last: { at: new Date().toISOString(), kind: 'rewrite', lawful: null, reason: null, path, count: 0, consecutive: 1, model, part },
      longestRun: Math.max(previous?.longestRun ?? 0, 1),
      session: sessionRecord(previous, sessionId, { drops: 0 }, notice),
    })
  } catch (error) {
    logForDebugging(`preserved thinking: the health ledger could not be written (${String(error)})`, { level: 'warn' })
  }
}

function writeThinkingDropLedger(ledger: ThinkingDropLedger): void {
  const path = thinkingDropLedgerPath()
  mkdirSync(dirname(path), { recursive: true })
  const staging = `${path}.${process.pid}.tmp`
  writeFileSync(staging, JSON.stringify(ledger, null, 2) + '\n')
  renameSync(staging, path)
}

const THINKING_DROP_NOTICE_MS = 60 * 60 * 1000

function thinkingDropIsRecent(ledger: ThinkingDropLedger, nowMs: number, sessionId: string): boolean {
  if (ledger.session?.id === sessionId) return true
  const at = Date.parse(ledger.last.at)
  return !Number.isFinite(at) || nowMs - at <= THINKING_DROP_NOTICE_MS
}

export function forgetThinkingDropLedger(): boolean {
  try {
    unlinkSync(thinkingDropLedgerPath())
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export function readThinkingDropLedgerStrict(): ThinkingDropLedger | null {
  const path = thinkingDropLedgerPath()
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
  const parsed = JSON.parse(raw) as unknown
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`thinking drop ledger at ${path} is malformed`)
  }
  const last = (parsed as { last?: unknown }).last
  if (typeof last !== 'object' || last === null) {
    throw new Error(`thinking drop ledger at ${path} is malformed`)
  }
  return parsed as ThinkingDropLedger
}

function readThinkingDropLedger(): ThinkingDropLedger | null {
  try {
    return readThinkingDropLedgerStrict()
  } catch (error) {
    passedOver(error)
    return null
  }
}

function rewriteCauseClass(part: string | null | undefined, path: string | null | undefined): string {
  const p = (part ?? '').toLowerCase()
  const w = (path ?? '').toLowerCase()
  if (p.includes('system prompt') || w.startsWith('system[')) return 'system prompt changed'
  if (p.includes('tools set') || p.includes('tool ') || w.startsWith('tools')) return 'tool list changed'
  if (p.includes('reasoning')) return 'reasoning history changed'
  if (p.includes('turn ') || w.startsWith('messages')) return 'sent message history changed'
  return 'history prefix changed'
}

function sessionClause(ledger: ThinkingDropLedger, sessionId: string): string {
  const session = ledger.session
  if (session === undefined || typeof session.id !== 'string' || typeof session.drops !== 'number') return ''
  const where = session.id === sessionId ? 'this session' : `in session ${session.id.slice(0, 8)}`
  const parts: string[] = []
  if (session.drops > 0) {
    parts.push(`${session.drops} unexpected ${session.drops === 1 ? 'drop' : 'drops'} ${where}`)
  }
  if (typeof session.accountSwitches === 'number' && session.accountSwitches > 0) {
    parts.push(`${session.accountSwitches} sign-in ${session.accountSwitches === 1 ? 'change' : 'changes'} ${where}`)
  }
  if (typeof session.notice === 'string' && session.notice.length > 0 && session.drops > 0) {
    parts.push(`last cause: ${session.notice}`)
  }
  return parts.length === 0 ? '' : ` · ${parts.join(' · ')}`
}

export function preservedThinkingHealth(ledger: ThinkingDropLedger | null, sessionId: string = getSessionId(), nowMs: number = Date.now()): {
  status: 'ok' | 'info' | 'warn'
  evidence: string
  detail?: string
  fix?: string
} {
  if (ledger === null) {
    return { status: 'ok', evidence: 'no dropped thinking block recorded on this machine (input_transformations empty on every response seen)' }
  }
  const fresh = preservedThinkingFreshHealth(ledger, sessionId)
  if (fresh.status !== 'warn' || thinkingDropIsRecent(ledger, nowMs, sessionId)) return fresh
  return {
    ...fresh,
    status: 'info',
    detail: `${fresh.detail ?? ''}${fresh.detail ? ' ' : ''}Older than an hour and from another session (informational only).`,
  }
}

function preservedThinkingFreshHealth(ledger: ThinkingDropLedger, sessionId: string): {
  status: 'ok' | 'info' | 'warn'
  evidence: string
  detail?: string
  fix?: string
} {
  const { last } = ledger
  const blocks = `${last.count} ${last.count === 1 ? 'block' : 'blocks'}`
  const where = `${last.reason ?? 'unknown reason'} at ${last.path ?? 'unknown path'}`
  const named = typeof last.part === 'string' && last.part.length > 0 ? ` Mercury's prefix ledger named the part that moved: ${last.part}.` : ''
  const behindClause = named.length === 0 && typeof last.behind === 'number' && last.behind > 0 ? ` Mercury's prefix record was ${last.behind} request${last.behind === 1 ? '' : 's'} behind the history at that drop (the previous process ended before its last write), so the part is not named.` : ''
  const session = sessionClause(ledger, sessionId)
  const causeClass = rewriteCauseClass(last.part, last.path)
  if (last.kind === 'rewrite') {
    return {
      status: 'warn',
      evidence: `Mercury rewrote sent history at ${last.at} (${causeClass}) — ${last.part ?? 'an unnamed part'} (${last.path ?? 'unknown path'}, model ${last.model}); the API reported no dropped block on that response${session}`,
      detail: `Cause class: ${causeClass} (Mercury defect, not yours to fix). Longest run on this machine: ${ledger.longestRun}.`,
      fix: `Paste this row into a bug report at ${issuesUrl()} (the bug template, with the output of mercury health --json).`,
    }
  }
  if (last.kind === 'lawful') {
    if (last.lawful === 'account-switch') {
      const switches = ledger.session?.accountSwitches ?? 1
      const whereSession = ledger.session?.id === sessionId ? 'in this session' : ledger.session?.id ? `in session ${ledger.session.id.slice(0, 8)}` : 'on this machine'
      const unexpectedDrops = typeof ledger.session?.drops === 'number' ? ledger.session.drops : 0
      if (unexpectedDrops > 0) {
        return {
          status: 'info',
          evidence: `your sign-in or account changed ${switches} ${switches === 1 ? 'time' : 'times'} ${whereSession} (reasoning from before each change cannot be sent to the new one; last ${last.at}, model ${last.model}), and ${unexpectedDrops} earlier unexpected ${unexpectedDrops === 1 ? 'drop was' : 'drops were'} also recorded ${whereSession}${typeof ledger.session?.notice === 'string' && ledger.session.notice.length > 0 ? ` · last cause: ${ledger.session.notice}` : ''}`,
        }
      }
      return {
        status: 'info',
        evidence: `your sign-in or account changed ${switches} ${switches === 1 ? 'time' : 'times'} ${whereSession}; reasoning from before each change cannot be sent to the new one — nothing to do (last ${last.at}, model ${last.model})`,
      }
    }
    const cause =
      last.lawful === 'compaction'
        ? 'a compaction'
        : last.lawful === 'operator-setting'
          ? `a setting change (${last.detail ?? 'unnamed'})`
          : last.lawful === 'declared'
            ? `a change you asked for (${last.detail ?? 'unnamed'})`
            : last.lawful === 'build-update'
              ? (last.detail ?? 'an update')
            : last.lawful === 'roster-switch'
              ? "the operator's spawn-switch toggle"
              : last.lawful === 'thinking-cleared'
                ? "Mercury's idle-hour thinking clear (its own context edit)"
                : last.lawful === 'context-edited'
                  ? "Mercury's tool-result prune (its own context edit)"
                  : 'a model switch'
    return {
      status: 'info',
      evidence: `last drop ${last.at}: ${blocks} after ${cause} (${where}, model ${last.model}) — expected once, nothing to do${session}`,
    }
  }
  if (last.kind === 'first') {
    return {
      status: named.length > 0 ? 'warn' : 'info',
      evidence: `last drop ${last.at}: ${blocks} (${where}, model ${last.model}) — ${named.length > 0 ? `a rewrite of sent history (${causeClass}).${named}` : `a single drop; a resumed session's first request or a client-side edit${behindClause.length > 0 ? `.${behindClause}` : ''}`}${session}`,
      detail: `${named.length > 0 ? `Cause class: ${causeClass} (Mercury defect, not yours to fix). ` : ''}Longest run of consecutive drops on this machine: ${ledger.longestRun}.`,
      ...(named.length > 0 ? { fix: `Paste this row into a bug report at ${issuesUrl()} (the bug template, with the output of mercury health --json).` } : {}),
    }
  }
  return {
    status: 'warn',
    evidence: `Mercury rewrote sent history on ${last.consecutive} consecutive requests (${causeClass}) — last ${last.at}: ${blocks} dropped, ${where}, model ${last.model}${named}${behindClause}${session}`,
    detail: `Cause class: ${causeClass} (Mercury defect, not yours to fix). ${describePathClass(last.path)}. Longest run on this machine: ${ledger.longestRun}.`,
    fix: `Paste this row into a bug report at ${issuesUrl()} (the bug template, with the output of mercury health --json).`,
  }
}
