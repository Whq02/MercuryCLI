import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { META_SIGN_IN_ROADS } from '../facts/loginWords.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import {
  evaluateGptCandidate,
  getGptSeatAvailability,
  qualifiedGptCandidates,
  GPT_DISPLAY_PINS,
  type GptDisqualification,
} from '../roads/openai/openaiCatalogue.js'
import { gptDisplayName } from '../facts/pins/gptPins.js'
import { kimiDisplayName } from '../facts/pins/kimiPins.js'
import { deepseekDisplayPin } from '../facts/pins/deepseekPins.js'
import {
  GEMINI_MODEL_GROUP,
  getGeminiModelOptions,
} from '../roads/gemini/geminiCatalogue.js'
import {
  OPENROUTER_MODEL_GROUP,
  getOpenrouterModelOptions,
} from '../roads/openrouter/openrouterCatalogue.js'
import { connectToBrowseReason } from '../roads/catalogueGate.js'
import { isCarrierShapedId, recognizeModelId } from '../roads/idSpaces.js'
import { NOUS_MODEL_GROUP, getNousModelOptions } from '../roads/nous/nousCatalogue.js'
import {
  HUGGINGFACE_MODEL_GROUP,
  getHuggingfaceModelOptions,
} from '../roads/huggingface/huggingfaceCatalogue.js'
import { LOCAL_MODEL_GROUP, getLocalModelOptions, isLocalModelId } from '../roads/local/localCatalogue.js'
import { kickMoonshotCatalogue } from '../roads/moonshot/moonshotCatalogue.js'
import { kickDeepseekCatalogue } from '../roads/deepseek/deepseekCatalogue.js'
import { getContextWindowForModel } from '../facts/capabilities.js'
import { operatorModelFacts } from './modelOverrides.js'
import { isProviderDisabled } from '../roads/disabledProviders.js'
import { declaredRouteOf, isCompatModelId } from '../roads/routeLaw.js'
import {
  getBestModel,
  getMarketingNameForModel,
  normalizeModelStringForAPI,
  parseUserSpecifiedModel,
  parseUserSpecifiedModelRaw,
  renderModelName,
} from './engineModel.js'
import { getPinnedModelIds } from '../facts/pinnedModelIds.js'
import { deriveLiveModelName, providerDisplayNameFromOption } from '../facts/liveModelName.js'
import { CANONICAL_ID_TO_KEY, DECLARED_GENERATION_STEMS, familyDefaultsModel, mirrorTwinOf, parseFirstPartyGeneration, previousGenerationKeys } from '../facts/builtInModelTable.js'
import { isModelAllowed } from './modelAllowlist.js'
import { getAgyModelOptions } from './agyModel.js'
import { isClaudeAISubscriber, isMaxSubscriber, isCrewPremiumSubscriber } from '../sign-in/credentials/auth.js'
import { modelRefusalLookup } from '../roads/anthropic/modelRefusal.js'
import type { AnthropicLiveRow } from '../roads/anthropic/anthropicCatalogue.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export type ModelOption = {
  value: string
  label: string
  description: string
  descriptionForModel?: string
  group?: string
  unavailable?: string
  cataloguePending?: true
  statedContextWindow?: number
  catalogueDoor?: { family: string; total: number }
  liveUnknown?: boolean
}

const LIVE_UNKNOWN_ROW_WORDS = 'live · unknown to mercury'

export const GPT_CONNECT_OPTION_VALUE = '__hermes_gpt_connect__'
export const ANTHROPIC_CONNECT_OPTION_VALUE = '__mercury_anthropic_connect__'

export interface ModelOptionReads {
  anthropicCredentialed?: () => boolean
  anthropicLiveRows?: () => readonly AnthropicLiveRow[]
}

function liveAnthropicCredentialed(): boolean {
  const { anthropicCredentialPresence } =
    require('../roads/providerUsage.js') as typeof import('../roads/providerUsage.js')
  return anthropicCredentialPresence().credentialed
}

function liveAnthropicRows(): readonly AnthropicLiveRow[] {
  try {
    const { anthropicLiveUnion } =
      require('../roads/anthropic/anthropicCatalogue.js') as typeof import('../roads/anthropic/anthropicCatalogue.js')
    return anthropicLiveUnion()
  } catch (error) {
    passedOver(error)
    return []
  }
}

function anthropicFamilyOf(value: string): string | undefined {
  return parseFirstPartyGeneration(resolveWithSuffix(stripContext1m(value)))?.family
}

function tableKnows(id: string): boolean {
  const lowered = id.trim().toLowerCase()
  if (CANONICAL_ID_TO_KEY[lowered] !== undefined) return true
  const parsed = parseFirstPartyGeneration(lowered)
  return parsed !== null && DECLARED_GENERATION_STEMS.has(parsed.stem)
}

function liveRowDescription(row: AnthropicLiveRow, family: string | undefined): string {
  const doors = row.doors.join(' and ')
  const name = row.displayName !== undefined ? ` (the vendor names it "${row.displayName}")` : ''
  const defaults =
    family !== undefined
      ? `served under its raw id with the ${family} family's defaults`
      : 'served under its raw id; no built-in family declares it, so the generic first-party defaults apply'
  return `${row.id} — listed live by the ${doors}${name}; not in the built-in table, so it is ${defaults}.`
}

function mirrorRowDescription(row: AnthropicLiveRow, twin: string): string {
  const doors = row.doors.join(' and ')
  const name = row.displayName !== undefined ? ` (the vendor names it "${row.displayName}")` : ''
  return `${row.id} — listed live by the ${doors}${name}; the built-in table declares it as the counterpart of ${twin}, with that model's window, effort levels and prices.`
}

const DATED_SNAPSHOT_RE = /-\d{8}$/

function listedMirrorOf(key: string): string | undefined {
  if (mirrorTwinOf(key) !== undefined) return key
  const bare = key.replace(DATED_SNAPSHOT_RE, '')
  return bare !== key && mirrorTwinOf(bare) !== undefined ? bare : undefined
}

function mergeAnthropicLiveRows(options: ModelOption[], live: readonly AnthropicLiveRow[]): ModelOption[] {
  if (live.length === 0) return options
  const merged = [...options]
  const isAnthropicModelRow = (option: ModelOption): boolean => option.group === undefined && !isSentinelValue(option.value)
  const resolvedOf = (option: ModelOption): string => resolveWithSuffix(stripContext1m(option.value)).toLowerCase()
  const listed = new Set(merged.filter(isAnthropicModelRow).map(resolvedOf))
  const bareMirrors = new Set(live.map(row => row.id.trim().toLowerCase()).filter(key => mirrorTwinOf(key) !== undefined))
  for (const row of live) {
    const id = row.id.trim()
    const key = id.toLowerCase()
    if (recognizeModelId(id).kind !== 'first-party' || listed.has(key)) continue
    const mirror = listedMirrorOf(key)
    if (mirror !== undefined && mirror !== key && (bareMirrors.has(mirror) || listed.has(mirror))) continue
    const twin = mirror === undefined ? undefined : mirrorTwinOf(mirror)
    if (twin === undefined && tableKnows(key)) continue
    listed.add(key)
    if (mirror !== undefined) listed.add(mirror)
    const family = parseFirstPartyGeneration(key)?.family
    let at = twin === undefined ? -1 : merged.findIndex(option => isAnthropicModelRow(option) && resolvedOf(option) === twin)
    if (at < 0) {
      for (let index = 0; index < merged.length; index++) {
        const option = merged[index]!
        if (!isAnthropicModelRow(option)) continue
        if (family === undefined || anthropicFamilyOf(option.value) === family) at = index
      }
    }
    const raw: ModelOption =
      twin === undefined
        ? { value: id, label: id, description: '', descriptionForModel: liveRowDescription(row, family) }
        : { value: key, label: renderModelName(mirror ?? key), description: '', descriptionForModel: mirrorRowDescription(row, twin) }
    merged.splice(at + 1, 0, raw)
  }
  return merged
}

function withRefusalWords(options: ModelOption[]): ModelOption[] {
  const modelRefusalWords = modelRefusalLookup()
  return options.map(option => {
    if (option.group !== undefined || isSentinelValue(option.value) || option.unavailable !== undefined) return option
    const words = modelRefusalWords(stripContext1m(resolveWithSuffix(stripContext1m(option.value))))
    return words === undefined ? option : { ...option, unavailable: words }
  })
}

export function anthropicNotSignedInReason(): string {
  const { subModelConnectHome } =
    require('./subModelSlots.js') as typeof import('./subModelSlots.js')
  const home = subModelConnectHome('anthropic')
  return `not signed in — ${home.command ?? home.note}`
}

export { getGptSeatAvailability }


const TRAILING_1M_RE = /\[1m\]$/i
const ANY_1M_RE = /\[1m\]/gi

export function withContext1m(value: string): string {
  if (TRAILING_1M_RE.test(value)) return value
  return `${value}[1m]`
}

export function stripContext1m(value: string): string {
  return value.replace(ANY_1M_RE, '')
}


function aliasRow(alias: string, description: string): ModelOption {
  const id = parseUserSpecifiedModelRaw(alias)
  return { value: id, label: renderModelName(id), description }
}

function literalRow(id: string, description: string): ModelOption {
  return { value: id, label: renderModelName(id), description }
}

function getFableOption(): ModelOption {
  return aliasRow('fable', '')
}

function previousGenerationFableRows(): ModelOption[] {
  const strings = getPinnedModelIds()
  return previousGenerationKeys('fable').map(key => literalRow(strings[key], ''))
}

function getOpusFrontierFallbackOption(): ModelOption {
  return aliasRow('opus', '')
}

function previousGenerationLargeRows(): ModelOption[] {
  const rows: ModelOption[] = []
  const strings = getPinnedModelIds()
  const currentLarge = normalizeModelStringForAPI(parseUserSpecifiedModelRaw('opus'))
  for (const key of previousGenerationKeys('opus')) {
    const id = strings[key]
    if (normalizeModelStringForAPI(id) === currentLarge) continue
    rows.push(literalRow(id, ''))
  }
  return rows
}

function previousGenerationMidRows(): ModelOption[] {
  const rows: ModelOption[] = []
  const strings = getPinnedModelIds()
  const currentMid = normalizeModelStringForAPI(parseUserSpecifiedModelRaw('sonnet'))
  for (const key of previousGenerationKeys('sonnet')) {
    const id = strings[key]
    if (normalizeModelStringForAPI(id) === currentMid) continue
    rows.push(literalRow(id, ''))
  }
  return rows
}

function previousGenerationSmallRows(): ModelOption[] {
  const strings = getPinnedModelIds()
  const currentSmall = normalizeModelStringForAPI(parseUserSpecifiedModelRaw('haiku'))
  return previousGenerationKeys('haiku')
    .map(key => strings[key])
    .filter(id => normalizeModelStringForAPI(id) !== currentSmall)
    .map(id => literalRow(id, ''))
}

function premiumSubscriberTierRows(): ModelOption[] {
  const rows: ModelOption[] = []
  rows.push(getFableOption())
  rows.push(...previousGenerationFableRows())
  rows.push(getOpusFrontierFallbackOption())
  rows.push(...previousGenerationLargeRows())
  rows.push(aliasRow('sonnet', ''))
  rows.push(...previousGenerationMidRows())
  rows.push(aliasRow('haiku', ''))
  rows.push(...previousGenerationSmallRows())
  return rows
}

function standardShapeTierRows(): ModelOption[] {
  const rows: ModelOption[] = []
  rows.push(getFableOption())
  rows.push(...previousGenerationFableRows())
  rows.push(aliasRow('sonnet', ''))
  rows.push(...previousGenerationMidRows())
  rows.push(aliasRow('opus', ''))
  rows.push(...previousGenerationLargeRows())
  rows.push(aliasRow('haiku', ''))
  rows.push(...previousGenerationSmallRows())
  return rows
}

function baseTierRows(): ModelOption[] {
  return isClaudeAISubscriber() && (isMaxSubscriber() || isCrewPremiumSubscriber())
    ? premiumSubscriberTierRows()
    : standardShapeTierRows()
}


function collectStringValues(options: ModelOption[]): Set<string> {
  const values = new Set<string>()
  for (const option of options) {
    values.add(option.value)
  }
  return values
}

function isSentinelValue(v: string): boolean {
  if (v === GPT_CONNECT_OPTION_VALUE) return true
  return v.startsWith('__') || v.includes(':')
}

function resolveWithSuffix(value: string, parse: (input: string) => string = parseUserSpecifiedModelRaw): string {
  const suffix = TRAILING_1M_RE.test(value) ? '[1m]' : ''
  const resolved = parse(stripContext1m(value))
  return TRAILING_1M_RE.test(resolved) ? resolved : `${resolved}${suffix}`
}

export function resolvesToExistingOption(options: ModelOption[], candidate: string): boolean {
  if (isSentinelValue(candidate)) return false
  const candidateResolved = resolveWithSuffix(candidate, parseUserSpecifiedModel)
  for (const option of options) {
    const value = option.value
    if (isSentinelValue(value)) continue
    if (value === candidate) continue
    if (resolveWithSuffix(value) === candidateResolved) return true
  }
  return false
}

function dedupOneModelOneRow(options: ModelOption[]): ModelOption[] {
  const collected = collectStringValues(options)
  return options.filter(option => {
    const value = option.value
    if (isSentinelValue(value)) return true
    const bare = stripContext1m(value)
    const resolved = parseUserSpecifiedModelRaw(bare)
    if (resolved === bare) return true
    return !collected.has(resolved)
  })
}

function pushIfAbsent(options: ModelOption[], row: ModelOption): void {
  if (options.some(existing => existing.value === row.value)) return
  options.push(row)
}

export const ANTHROPIC_MODEL_GROUP = 'Mercury — Anthropic models'
export const OPENAI_MODEL_GROUP = 'Mercury — OpenAI models'
export const ZAI_MODEL_GROUP = 'Mercury — Z.AI models'
export const MOONSHOT_MODEL_GROUP = 'Mercury — Moonshot models'
export const DEEPSEEK_MODEL_GROUP = 'Mercury — DeepSeek models'
export const XAI_MODEL_GROUP = 'Mercury — xAI models'
export const META_MODEL_GROUP = 'Mercury — Meta models'
export const MISTRAL_MODEL_GROUP = 'Mercury — Mistral models'
export const COMPAT_MODEL_GROUP = 'Mercury — custom endpoint'
export const ZEN_MODEL_GROUP = 'Mercury — OpenCode Zen models'
export const MINIMAX_MODEL_GROUP = 'Mercury — MiniMax models'
export const TOGETHER_MODEL_GROUP = 'Mercury — Together AI models'
export const COHERE_MODEL_GROUP = 'Mercury — Cohere models'
export const GROQ_MODEL_GROUP = 'Mercury — Groq models'
export const MELIOUS_MODEL_GROUP = 'Mercury — Melious AI models'
export const ORCAROUTER_MODEL_GROUP = 'Mercury — OrcaRouter models'
export const CEREBRAS_MODEL_GROUP = 'Mercury — Cerebras models'
export const FIREWORKS_MODEL_GROUP = 'Mercury — Fireworks models'
export const QWEN_MODEL_GROUP = 'Mercury — Qwen models'
export const DEVIN_MODEL_GROUP = 'Mercury — Devin models'
export const BEDROCK_MODEL_GROUP = 'Mercury — Amazon Bedrock models'

export const KEY_CONNECT_PREFIX = '__mercury_connect__:'
function keyConnectValue(provider: 'zai' | 'moonshot' | 'deepseek' | 'xai' | 'meta' | 'compat' | 'mistral' | 'zen' | 'minimax' | 'together' | 'cohere' | 'groq' | 'orcarouter' | 'melious' | 'cerebras' | 'fireworks' | 'qwen' | 'devin' | 'bedrock'): string {
  return `${KEY_CONNECT_PREFIX}${provider}`
}
export function parseKeyConnectValue(
  value: string,
): 'zai' | 'moonshot' | 'deepseek' | 'xai' | 'meta' | 'compat' | 'mistral' | 'zen' | 'minimax' | 'together' | 'cohere' | 'groq' | 'orcarouter' | 'melious' | 'cerebras' | 'fireworks' | 'qwen' | 'devin' | 'bedrock' | `compat/${string}` | undefined {
  if (!value.startsWith(KEY_CONNECT_PREFIX)) return undefined
  const provider = value.slice(KEY_CONNECT_PREFIX.length)
  if (/^compat\/[a-z0-9-]{1,32}$/.test(provider)) return provider as `compat/${string}`
  return provider === 'zai' || provider === 'moonshot' || provider === 'deepseek' || provider === 'xai' || provider === 'meta' || provider === 'compat' || provider === 'mistral' || provider === 'zen' || provider === 'minimax' || provider === 'together' || provider === 'cohere' || provider === 'groq' || provider === 'orcarouter' || provider === 'melious' || provider === 'cerebras' || provider === 'fireworks' || provider === 'qwen' || provider === 'devin' || provider === 'bedrock'
    ? provider
    : undefined
}

export function signInFamilyOfRow(value: string): string | undefined {
  if (value === GPT_CONNECT_OPTION_VALUE) return 'openai'
  const keyLane = parseKeyConnectValue(value)
  if (keyLane !== undefined) return keyLane === 'compat' ? undefined : keyLane
  return /^__mercury_([a-z0-9-]+)_connect__$/.exec(value)?.[1]
}

export function isCatalogueDoorRow(value: string): boolean {
  return /^__mercury_[a-z0-9-]+_expand__$/.test(value)
}

export function isProviderActionRow(value: string): boolean {
  return (
    value === GPT_CONNECT_OPTION_VALUE ||
    value.startsWith(KEY_CONNECT_PREFIX) ||
    /^__mercury_[a-z0-9-]+_connect__$/.test(value) ||
    isCatalogueDoorRow(value)
  )
}

export function namedByTheUser(id: string): boolean {
  return isLocalModelId(id) || isCompatModelId(id)
}

export function optionNameOf(opt: ModelOption): string {
  return namedByTheUser(opt.value) ? opt.label : deriveLiveModelName(opt.value, providerDisplayNameFromOption(opt))
}

function providerOfModelOption(opt: ModelOption): string | undefined {
  const action = signInFamilyOfRow(opt.value)
  if (action !== undefined) return action.startsWith('compat/') ? 'openai-compat' : action
  if (opt.value === `${KEY_CONNECT_PREFIX}compat`) return 'openai-compat'
  const expand = /^__mercury_([a-z0-9-]+)_expand__$/.exec(opt.value)?.[1]
  if (expand !== undefined) return expand
  if (opt.group === ANTHROPIC_MODEL_GROUP || (opt.group === undefined && !isSentinelValue(opt.value))) return 'anthropic'
  if (opt.group === OPENAI_MODEL_GROUP) return 'openai'
  if (opt.group === ZAI_MODEL_GROUP) return 'zai'
  if (opt.group === MOONSHOT_MODEL_GROUP) return 'moonshot'
  if (opt.group === DEEPSEEK_MODEL_GROUP) return 'deepseek'
  if (opt.group === XAI_MODEL_GROUP) return 'xai'
  if (opt.group === META_MODEL_GROUP) return 'meta'
  if (opt.group === MISTRAL_MODEL_GROUP) return 'mistral'
  if (opt.group === COMPAT_MODEL_GROUP || opt.value.startsWith('compat/')) return 'openai-compat'
  if (opt.group === ZEN_MODEL_GROUP) return 'zen'
  if (opt.group === MINIMAX_MODEL_GROUP) return 'minimax'
  if (opt.group === TOGETHER_MODEL_GROUP) return 'together'
  if (opt.group === COHERE_MODEL_GROUP) return 'cohere'
  if (opt.group === QWEN_MODEL_GROUP) return 'qwen'
  if (opt.group === DEVIN_MODEL_GROUP) return 'devin'
  if (opt.group === BEDROCK_MODEL_GROUP) return 'bedrock'
  if (opt.group === OPENROUTER_MODEL_GROUP) return 'openrouter'
  if (opt.group === GEMINI_MODEL_GROUP) return 'gemini'
  if (opt.group === HUGGINGFACE_MODEL_GROUP) return 'huggingface'
  if (opt.group === LOCAL_MODEL_GROUP) return 'local'
  if (opt.group === NOUS_MODEL_GROUP) return 'nous'
  return declaredRouteOf(stripContext1m(opt.value)) ?? undefined
}

export function applyModelAllowlist(options: ModelOption[]): ModelOption[] {
  options = options.filter(opt => !isProviderDisabled(providerOfModelOption(opt)))
  if (getInitialSettings().engine?.roster === undefined) return options
  return options.filter(opt => {
    if (isProviderActionRow(opt.value)) return true
    return isModelAllowed(opt.value)
  })
}

function gptDisqualificationCopy(
  why: GptDisqualification,
  sourceLabel: string,
  pin?: { availabilityNote?: string },
): string {
  switch (why.reason) {
    case 'not-in-live-catalogue':
      return pin?.availabilityNote
        ? `not served by the connected ${sourceLabel} — ${pin.availabilityNote}`
        : `not served by the connected ${sourceLabel}`
    case 'hidden-or-retired':
      return `hidden by the account source (${why.detail})`
    case 'other-endpoint':
      return `an OpenAI ${why.detail} model, not a session's model`
    case 'effort-catalogue-undecodable':
      return 'effort catalogue undecodable'
    case 'catalogue-unavailable':
      return `live catalogue unavailable${why.detail ? ` (${why.detail})` : ''}`
    case 'account-source-unavailable':
    case 'not-gpt-family':
    case 'unparseable-id':
      return 'not offered here'
  }
}

function unavailableGptRow(
  pin: (typeof GPT_DISPLAY_PINS)[number],
  reason: string,
): ModelOption {
  return {
    value: pin.id,
    label: pin.displayName,
    description: '',
    descriptionForModel: `${pin.displayName} (${pin.id}) — in the current OpenAI lineup but NOT selectable here: ${reason}.`,
    group: OPENAI_MODEL_GROUP,
    unavailable: reason,
    ...(pin.contextWindow !== undefined ? { statedContextWindow: pin.contextWindow } : {}),
  }
}

function getQualifiedGptOptions(): ModelOption[] {
  const availability = getGptSeatAvailability()
  if (availability.state !== 'ready') {
    const reason = availability.state === 'disabled' ? availability.reason : ''
    const signIn = availability.why === 'no-account' || availability.why === 'auth-expired'
    const label = signIn
      ? 'GPT — sign in'
      : availability.why === 'traffic-off'
        ? 'GPT — catalogue off'
        : availability.why === 'catalogue-error'
          ? 'GPT — catalogue unreachable'
          : 'GPT — connecting…'
    const connectRow: ModelOption = {
      value: GPT_CONNECT_OPTION_VALUE,
      label,
      description: signIn
        ? `${connectToBrowseReason('openai')} — ↵ runs /logins`
        : availability.why === 'traffic-off'
          ? reason
          : `rows appear when the live catalogue lands (${reason}) — ↵ retries now`,
      descriptionForModel: signIn
        ? 'The GPT group is not connected — no catalogue is fetched while signed out; the operator signs in with /logins and the live catalogue then qualifies candidates.'
        : availability.why === 'traffic-off'
          ? `Catalogue traffic is switched off (${reason}); no model-list request is made and no GPT model can qualify until it is re-enabled.`
          : 'The GPT group is armed but not connected — the operator signs in with /logins; no GPT model is selectable until the live catalogue qualifies candidates.',
      group: OPENAI_MODEL_GROUP,
    }
    if (signIn) return [connectRow]
    const pending = availability.why === 'catalogue-pending'
    return [connectRow, ...GPT_DISPLAY_PINS.map(pin => (pending ? { ...unavailableGptRow(pin, reason), cataloguePending: true as const } : unavailableGptRow(pin, reason)))]
  }
  const source =
    availability.sourceKind === 'chatgpt-subscription' ? 'ChatGPT subscription' : 'OpenAI API key'
  const out: ModelOption[] = []
  const listed = new Set<string>()
  for (const candidate of qualifiedGptCandidates('primary', availability.sourceKind)) {
    const id = candidate.identity.canonicalId
    listed.add(id)
    const label = gptDisplayName(id) ?? candidate.displayName
    const liveUnknown = candidate.identity.unparsed === true
    out.push({
      value: id,
      label,
      description: liveUnknown ? LIVE_UNKNOWN_ROW_WORDS : '',
      descriptionForModel: liveUnknown
        ? `${label} (${id}) — listed live by the connected ${source} but unknown to Mercury's catalogue (no GPT grammar or pin names it); offered under its raw id on the native OpenAI Responses engine, where the provider's own answer decides.`
        : `${label} (${id}) — a GPT primary agent from the live catalogue on the native OpenAI Responses engine, billed to the connected ${source}.`,
      group: OPENAI_MODEL_GROUP,
      ...(liveUnknown ? { liveUnknown: true } : {}),
    })
  }
  for (const pin of GPT_DISPLAY_PINS) {
    if (listed.has(pin.id)) continue
    const evaluated = evaluateGptCandidate(pin.id, availability.sourceKind)
    if (evaluated.ok) continue
    out.push(unavailableGptRow(pin, gptDisqualificationCopy(evaluated.why, source, pin)))
  }
  return out
}


export interface KeyLanePin {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive?: boolean
  servedAs?: { id: string; displayName: string }
  liveUnknown?: boolean
}

function keyLanePinLabel(pin: Pick<KeyLanePin, 'displayName' | 'servedAs'>): string {
  return pin.servedAs === undefined ? pin.displayName : `${pin.displayName} · ${pin.servedAs.displayName}`
}

export type KeyLaneListState =
  | { kind: 'live'; count: number }
  | { kind: 'pin' }
  | { kind: 'unread'; reading: boolean; error?: string }

export function keyLaneListState(provider: 'zai' | 'moonshot' | 'deepseek' | 'xai' | 'meta' | 'mistral' | 'zen' | 'minimax' | 'together' | 'cohere' | 'groq' | 'orcarouter' | 'melious' | 'cerebras' | 'fireworks' | 'qwen' | 'devin' | 'bedrock'): KeyLaneListState {
  if (provider === 'bedrock') return { kind: 'pin' }
  if (provider === 'qwen') {
    const owner = require('../roads/qwen/qwenCatalogue.js') as typeof import('../roads/qwen/qwenCatalogue.js')
    const { source } = owner.qwenCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'pins' || source.kind === 'plan') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('qwen')
    const error = !gate.allowed ? gate.reason : owner.getCachedQwenCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'minimax' || provider === 'together' || provider === 'cohere') {
    const read = provider === 'minimax'
      ? (() => { const owner = require('../roads/minimax/minimaxCatalogue.js') as typeof import('../roads/minimax/minimaxCatalogue.js'); return { snapshot: owner.getCachedMinimaxCatalogue(), source: owner.minimaxCatalogueRows().source } })()
      : provider === 'together'
        ? (() => { const owner = require('../roads/together/togetherCatalogue.js') as typeof import('../roads/together/togetherCatalogue.js'); return { snapshot: owner.getCachedTogetherCatalogue(), source: owner.togetherCatalogueRows().source } })()
        : (() => { const owner = require('../roads/cohere/cohereCatalogue.js') as typeof import('../roads/cohere/cohereCatalogue.js'); return { snapshot: owner.getCachedCohereCatalogue(), source: owner.cohereCatalogueRows().source } })()
    if (read.source.kind === 'live') return { kind: 'live', count: read.source.count }
    if (read.source.kind === 'pins') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict(provider)
    const error = !gate.allowed ? gate.reason : read.snapshot?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'groq') {
    const owner = require('../roads/groq/groqCatalogue.js') as typeof import('../roads/groq/groqCatalogue.js')
    const { source } = owner.groqCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'pins') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('groq')
    const error = !gate.allowed ? gate.reason : owner.getCachedGroqCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'melious') {
    const owner = require('../roads/melious/meliousCatalogue.js') as typeof import('../roads/melious/meliousCatalogue.js')
    const { source } = owner.meliousCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('melious')
    const error = !gate.allowed ? gate.reason : owner.getCachedMeliousCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'orcarouter') {
    const owner = require('../roads/orcarouter/orcarouterCatalogue.js') as typeof import('../roads/orcarouter/orcarouterCatalogue.js')
    const { source } = owner.orcarouterCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'pins') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('orcarouter')
    const error = !gate.allowed ? gate.reason : owner.getCachedOrcarouterCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'devin') {
    const owner = require('../roads/devin/devinCatalogue.js') as typeof import('../roads/devin/devinCatalogue.js')
    const { source } = owner.devinCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('devin')
    const error = !gate.allowed ? gate.reason : owner.getCachedDevinCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'cerebras') {
    const owner = require('../roads/cerebras/cerebrasCatalogue.js') as typeof import('../roads/cerebras/cerebrasCatalogue.js')
    const { source } = owner.cerebrasCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'pins') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('cerebras')
    const error = !gate.allowed ? gate.reason : owner.getCachedCerebrasCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'fireworks') {
    const owner = require('../roads/fireworks/fireworksCatalogue.js') as typeof import('../roads/fireworks/fireworksCatalogue.js')
    const { source } = owner.fireworksCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'pins') return { kind: 'pin' }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('fireworks')
    const error = !gate.allowed ? gate.reason : owner.getCachedFireworksCatalogue()?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'zai') {
    const { zaiCatalogueRows } = require('../roads/zai/zaiCatalogue.js') as typeof import('../roads/zai/zaiCatalogue.js')
    const { source } = zaiCatalogueRows()
    return source.kind === 'live' ? { kind: 'live', count: source.count } : { kind: 'pin' }
  }
  if (provider === 'xai') {
    const { getCachedXaiCatalogue, xaiCatalogueRows } = require('../roads/xai/xaiCatalogue.js') as typeof import('../roads/xai/xaiCatalogue.js')
    const snapshot = getCachedXaiCatalogue()
    const { source } = xaiCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('xai')
    const error = !gate.allowed ? gate.reason : snapshot?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'meta') {
    const { getCachedMetaCatalogue, metaCatalogueRows } = require('../roads/meta/metaCatalogue.js') as typeof import('../roads/meta/metaCatalogue.js')
    const snapshot = getCachedMetaCatalogue()
    const { source } = metaCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('meta')
    const error = !gate.allowed ? gate.reason : snapshot?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'mistral') {
    const { getCachedMistralCatalogue, mistralCatalogueRows } = require('../roads/mistral/mistralCatalogue.js') as typeof import('../roads/mistral/mistralCatalogue.js')
    const snapshot = getCachedMistralCatalogue()
    const { source } = mistralCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('mistral')
    const error = !gate.allowed ? gate.reason : snapshot?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'zen') {
    const { getCachedZenCatalogue, zenCatalogueRows } = require('../roads/zen/zenCatalogue.js') as typeof import('../roads/zen/zenCatalogue.js')
    const snapshot = getCachedZenCatalogue()
    const { source } = zenCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    const { catalogueTrafficVerdict } = require('../roads/catalogueGate.js') as typeof import('../roads/catalogueGate.js')
    const gate = catalogueTrafficVerdict('zen')
    const error = !gate.allowed ? gate.reason : snapshot?.lastError
    return { kind: 'unread', reading: error === undefined, ...(error ? { error } : {}) }
  }
  if (provider === 'moonshot') {
    const { moonshotCatalogueRows } =
      require('../roads/moonshot/moonshotCatalogue.js') as typeof import('../roads/moonshot/moonshotCatalogue.js')
    const { source } = moonshotCatalogueRows()
    if (source.kind === 'live') return { kind: 'live', count: source.count }
    if (source.kind === 'unread') return { kind: 'unread', reading: source.reading, ...(source.error !== undefined ? { error: source.error } : {}) }
    return { kind: 'pin' }
  }
  const { deepseekCatalogueRows } =
    require('../roads/deepseek/deepseekCatalogue.js') as typeof import('../roads/deepseek/deepseekCatalogue.js')
  const { source } = deepseekCatalogueRows()
  return source.kind === 'live' ? { kind: 'live', count: source.count } : { kind: 'pin' }
}

interface KeyLaneReads {
  zaiKeyPresent(): boolean
  moonshotCredentialPresent(): boolean
  deepseekKeyPresent(): boolean
  xaiKeyPresent?(): boolean
  metaKeyPresent?(): boolean
  mistralKeyPresent?(): boolean
  zenKeyPresent?(): boolean
  minimaxKeyPresent?(): boolean
  togetherKeyPresent?(): boolean
  cohereKeyPresent?(): boolean
  groqKeyPresent?(): boolean
  meliousKeyPresent?(): boolean
  orcarouterKeyPresent?(): boolean
  cerebrasKeyPresent?(): boolean
  fireworksKeyPresent?(): boolean
  qwenKeyPresent?(): boolean
  devinKeyPresent?(): boolean
  bedrockKeyPresent?(): boolean
  compat(): { label: string; models: string[]; keyPresent: boolean } | undefined
  namedCompat?(): ModelOption[]
}

function liveKeyLaneReads(): KeyLaneReads {
  return {
    zaiKeyPresent: () => {
      const { resolveZaiApiKey } =
        require('../roads/providerDiscovery.js') as typeof import('../roads/providerDiscovery.js')
      return resolveZaiApiKey() !== undefined
    },
    moonshotCredentialPresent: () => {
      const { resolveMoonshotAccount } =
        require('../roads/moonshot/moonshotAccounts.js') as typeof import('../roads/moonshot/moonshotAccounts.js')
      return resolveMoonshotAccount() !== undefined
    },
    xaiKeyPresent: () => {
      const { resolveXaiCredentialSnapshot } = require('../roads/xai/xaiAccounts.js') as typeof import('../roads/xai/xaiAccounts.js')
      return resolveXaiCredentialSnapshot() !== undefined
    },
    metaKeyPresent: () => {
      const { resolveMetaApiKey } = require('../roads/meta/metaAccounts.js') as typeof import('../roads/meta/metaAccounts.js')
      return resolveMetaApiKey() !== undefined
    },
    mistralKeyPresent: () => {
      const { resolveMistralApiKey } = require('../roads/mistral/mistralAccounts.js') as typeof import('../roads/mistral/mistralAccounts.js')
      return resolveMistralApiKey() !== undefined
    },
    zenKeyPresent: () => {
      const { resolveZenApiKey } = require('../roads/zen/zenAccounts.js') as typeof import('../roads/zen/zenAccounts.js')
      return resolveZenApiKey() !== undefined
    },
    minimaxKeyPresent: () => {
      const { resolveMinimaxApiKey } = require('../roads/minimax/minimaxAccounts.js') as typeof import('../roads/minimax/minimaxAccounts.js')
      return resolveMinimaxApiKey() !== undefined
    },
    togetherKeyPresent: () => {
      const { resolveTogetherApiKey } = require('../roads/together/togetherAccounts.js') as typeof import('../roads/together/togetherAccounts.js')
      return resolveTogetherApiKey() !== undefined
    },
    cohereKeyPresent: () => {
      const { resolveCohereApiKey } = require('../roads/cohere/cohereAccounts.js') as typeof import('../roads/cohere/cohereAccounts.js')
      return resolveCohereApiKey() !== undefined
    },
    groqKeyPresent: () => {
      const { resolveGroqApiKey } = require('../roads/groq/groqAccounts.js') as typeof import('../roads/groq/groqAccounts.js')
      return resolveGroqApiKey() !== undefined
    },
    meliousKeyPresent: () => {
      const { resolveMeliousApiKey } = require('../roads/melious/meliousAccounts.js') as typeof import('../roads/melious/meliousAccounts.js')
      return resolveMeliousApiKey() !== undefined
    },
    orcarouterKeyPresent: () => {
      const { resolveOrcarouterApiKey } = require('../roads/orcarouter/orcarouterAccounts.js') as typeof import('../roads/orcarouter/orcarouterAccounts.js')
      return resolveOrcarouterApiKey() !== undefined
    },
    cerebrasKeyPresent: () => {
      const { resolveCerebrasApiKey } = require('../roads/cerebras/cerebrasAccounts.js') as typeof import('../roads/cerebras/cerebrasAccounts.js')
      return resolveCerebrasApiKey() !== undefined
    },
    fireworksKeyPresent: () => {
      const { resolveFireworksApiKey } = require('../roads/fireworks/fireworksAccounts.js') as typeof import('../roads/fireworks/fireworksAccounts.js')
      return resolveFireworksApiKey() !== undefined
    },
    devinKeyPresent: () => {
      const { resolveDevinCredential } = require('../roads/devin/devinAccounts.js') as typeof import('../roads/devin/devinAccounts.js')
      return resolveDevinCredential() !== undefined
    },
    bedrockKeyPresent: () => {
      const { resolveBedrockApiKey } = require('../roads/bedrock/bedrockAccounts.js') as typeof import('../roads/bedrock/bedrockAccounts.js')
      return resolveBedrockApiKey() !== undefined
    },
    qwenKeyPresent: () => {
      const { resolveQwenCredentialSnapshot } = require('../roads/qwen/qwenAccounts.js') as typeof import('../roads/qwen/qwenAccounts.js')
      return resolveQwenCredentialSnapshot() !== undefined
    },
    deepseekKeyPresent: () => {
      const { resolveDeepseekApiKey } =
        require('../roads/deepseek/deepseekAccounts.js') as typeof import('../roads/deepseek/deepseekAccounts.js')
      return resolveDeepseekApiKey() !== undefined
    },
    namedCompat: () => (require('../roads/openaicompat/compatCatalogue.js') as typeof import('../roads/openaicompat/compatCatalogue.js')).namedCompatModelOptions(),
    compat: () => {
      const { resolveCompatSlotConfig, resolveCompatApiKey } =
        require('../roads/openaicompat/compatAccounts.js') as typeof import('../roads/openaicompat/compatAccounts.js')
      const config = resolveCompatSlotConfig()
      if (!config) return undefined
      return {
        label: config.label,
        models: config.models,
        keyPresent: resolveCompatApiKey() !== undefined,
      }
    },
  }
}

export function keyLanePins(provider: 'zai' | 'moonshot' | 'deepseek' | 'xai' | 'meta' | 'mistral' | 'zen' | 'minimax' | 'together' | 'cohere' | 'groq' | 'orcarouter' | 'melious' | 'cerebras' | 'fireworks' | 'qwen' | 'devin' | 'bedrock'): KeyLanePin[] {
  if (provider === 'qwen') {
    const { qwenCatalogueRows } = require('../roads/qwen/qwenCatalogue.js') as typeof import('../roads/qwen/qwenCatalogue.js')
    const { qwenDisplayPin } = require('../facts/pins/qwenPins.js') as typeof import('../facts/pins/qwenPins.js')
    return qwenCatalogueRows().rows.map(row => ({ ...row, ...(qwenDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'minimax') {
    const { minimaxCatalogueRows } = require('../roads/minimax/minimaxCatalogue.js') as typeof import('../roads/minimax/minimaxCatalogue.js')
    const { minimaxDisplayPin } = require('../facts/pins/minimaxPins.js') as typeof import('../facts/pins/minimaxPins.js')
    return minimaxCatalogueRows().rows.map(row => ({ ...row, ...(minimaxDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'together') {
    const { togetherCatalogueRows } = require('../roads/together/togetherCatalogue.js') as typeof import('../roads/together/togetherCatalogue.js')
    const { togetherDisplayPin } = require('../facts/pins/togetherPins.js') as typeof import('../facts/pins/togetherPins.js')
    return togetherCatalogueRows().rows.map(row => ({ id: row.id, displayName: row.free && !row.displayName.endsWith('(free)') ? `${row.displayName} (free)` : row.displayName, observedAt: row.observedAt, ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}), listedLive: row.listedLive, ...(togetherDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'cohere') {
    const { cohereCatalogueRows } = require('../roads/cohere/cohereCatalogue.js') as typeof import('../roads/cohere/cohereCatalogue.js')
    const { cohereDisplayPin } = require('../facts/pins/coherePins.js') as typeof import('../facts/pins/coherePins.js')
    return cohereCatalogueRows().rows.map(row => ({ ...row, ...(cohereDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'groq') {
    const { groqCatalogueRows } = require('../roads/groq/groqCatalogue.js') as typeof import('../roads/groq/groqCatalogue.js')
    const { groqDisplayPin } = require('../facts/pins/groqPins.js') as typeof import('../facts/pins/groqPins.js')
    return groqCatalogueRows().rows.map(row => ({ ...row, ...(groqDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'melious') {
    const { meliousCatalogueRows } = require('../roads/melious/meliousCatalogue.js') as typeof import('../roads/melious/meliousCatalogue.js')
    return meliousCatalogueRows().rows
  }
  if (provider === 'orcarouter') {
    const { orcarouterCatalogueRows } = require('../roads/orcarouter/orcarouterCatalogue.js') as typeof import('../roads/orcarouter/orcarouterCatalogue.js')
    return orcarouterCatalogueRows().rows
  }
  if (provider === 'devin') {
    const { devinCatalogueRows } = require('../roads/devin/devinCatalogue.js') as typeof import('../roads/devin/devinCatalogue.js')
    return devinCatalogueRows().rows
  }
  if (provider === 'bedrock') {
    const { bedrockCatalogueRows } = require('../roads/bedrock/bedrockCatalogue.js') as typeof import('../roads/bedrock/bedrockCatalogue.js')
    return bedrockCatalogueRows().rows
  }
  if (provider === 'cerebras') {
    const { cerebrasCatalogueRows } = require('../roads/cerebras/cerebrasCatalogue.js') as typeof import('../roads/cerebras/cerebrasCatalogue.js')
    const { cerebrasDisplayPin } = require('../facts/pins/cerebrasPins.js') as typeof import('../facts/pins/cerebrasPins.js')
    return cerebrasCatalogueRows().rows.map(row => ({ ...row, ...(cerebrasDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'fireworks') {
    const { fireworksCatalogueRows } = require('../roads/fireworks/fireworksCatalogue.js') as typeof import('../roads/fireworks/fireworksCatalogue.js')
    const { fireworksDisplayPin } = require('../facts/pins/fireworksPins.js') as typeof import('../facts/pins/fireworksPins.js')
    return fireworksCatalogueRows().rows.map(row => ({ ...row, ...(fireworksDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'xai') {
    const { xaiCatalogueRows } = require('../roads/xai/xaiCatalogue.js') as typeof import('../roads/xai/xaiCatalogue.js')
    const { xaiDisplayPin } = require('../facts/pins/xaiPins.js') as typeof import('../facts/pins/xaiPins.js')
    return xaiCatalogueRows().rows.map(row => ({ ...row, ...(xaiDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'meta') {
    const { metaCatalogueRows } = require('../roads/meta/metaCatalogue.js') as typeof import('../roads/meta/metaCatalogue.js')
    const { metaDisplayPin } = require('../facts/pins/metaPins.js') as typeof import('../facts/pins/metaPins.js')
    return metaCatalogueRows().rows.map(row => ({ ...row, ...(metaDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'mistral') {
    const { mistralCatalogueRows } = require('../roads/mistral/mistralCatalogue.js') as typeof import('../roads/mistral/mistralCatalogue.js')
    const { mistralDisplayPin } = require('../facts/pins/mistralPins.js') as typeof import('../facts/pins/mistralPins.js')
    return mistralCatalogueRows().rows.map(row => ({ ...row, ...(mistralDisplayPin(row.id) ? {} : { liveUnknown: true }) }))
  }
  if (provider === 'zen') {
    const { zenCatalogueRows } = require('../roads/zen/zenCatalogue.js') as typeof import('../roads/zen/zenCatalogue.js')
    const { zenDisplayPin, zenQualifiedId, zenPinObservedAt } = require('../facts/pins/zenPins.js') as typeof import('../facts/pins/zenPins.js')
    return zenCatalogueRows().rows.map(row => {
      const pin = zenDisplayPin(row.id)
      return {
        id: zenQualifiedId(row.id),
        displayName: row.free ? `${row.displayName} (free)` : row.displayName,
        observedAt: pin ? zenPinObservedAt(pin) : row.observedAt,
        ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}),
        listedLive: true,
        ...(pin ? {} : { liveUnknown: true }),
      }
    })
  }
  if (provider === 'zai') {
    const { zaiCatalogueRows } = require('../roads/zai/zaiCatalogue.js') as typeof import('../roads/zai/zaiCatalogue.js')
    return zaiCatalogueRows().rows.map(row => ({
      id: row.id,
      displayName: row.displayName,
      observedAt: row.observedAt,
      ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}),
      listedLive: row.listedLive,
      ...(row.liveUnknown === true ? { liveUnknown: true } : {}),
    }))
  }
  if (provider === 'moonshot') {
    const { moonshotCatalogueRows } =
      require('../roads/moonshot/moonshotCatalogue.js') as typeof import('../roads/moonshot/moonshotCatalogue.js')
    return moonshotCatalogueRows().rows.map(row => (row.listedLive && kimiDisplayName(row.id) === undefined ? { ...row, liveUnknown: true } : row))
  }
  const { deepseekCatalogueRows } =
    require('../roads/deepseek/deepseekCatalogue.js') as typeof import('../roads/deepseek/deepseekCatalogue.js')
  return deepseekCatalogueRows().rows.map(row => ({
    id: row.id,
    displayName: row.displayName,
    observedAt: row.observedAt,
    ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}),
    listedLive: row.listedLive,
    ...(row.listedLive && deepseekDisplayPin(row.id) === undefined ? { liveUnknown: true } : {}),
  }))
}

function keyLaneGroupRows(args: {
  group: string
  providerName: string
  connectValue: string
  connectHint: string
  connectLabel?: string
  keyPresent: boolean
  pins: KeyLanePin[]
  listState?: KeyLaneListState
  engineWords?: string
}): ModelOption[] {
  const engineWords = args.engineWords ?? 'the native chat-completions engine'
  if (args.keyPresent && args.pins.length === 0 && args.listState?.kind === 'unread') {
    const reading = args.listState.reading
    const error = args.listState.error
    return [
      {
        value: args.connectValue,
        label: reading ? `${args.providerName} — reading model list…` : `${args.providerName} — list unavailable`,
        description: reading ? "rows appear when the account's model list lands — ↵ reads it again" : `model list unavailable: ${error ?? 'the last read failed'} — ↵ retries now`,
        descriptionForModel: reading
          ? `The ${args.providerName} account is signed in and its live model list is being read; no ${args.providerName} model is selectable until the list lands.`
          : `The ${args.providerName} account is signed in but its live model list could not be read (${error ?? 'the last read failed'}); no ${args.providerName} model is selectable until a read lands.`,
        group: args.group,
        ...(reading ? {} : { unavailable: `model list unavailable — ${error ?? 'the last read failed'}` }),
      },
    ]
  }
  if (args.keyPresent) {
    const known = args.pins.filter(pin => pin.liveUnknown !== true)
    const liveOnly = args.pins.filter(pin => pin.liveUnknown === true)
    return [...known, ...liveOnly].map(pin => ({
      value: pin.id,
      label: keyLanePinLabel(pin),
      description: pin.liveUnknown === true ? LIVE_UNKNOWN_ROW_WORDS : '',
      descriptionForModel: pin.liveUnknown === true
        ? `${pin.displayName} (${pin.id}) — listed live by the ${args.providerName} account but unknown to Mercury's catalogue (no pin or grammar names it); offered under its raw id on ${engineWords}, where the provider's own answer decides.`
        : `${pin.displayName} (${pin.id}) — ${args.providerName} model on ${engineWords}, billed to the attached API key. ${pin.listedLive ? `Listed by the provider's live model list; display facts observed ${pin.observedAt}.` : `Catalogue facts observed ${pin.observedAt}; the provider's live answer governs.`}${pin.servedAs !== undefined ? ` Replies on this account name ${pin.servedAs.id} as the served model.` : ''}`,
      group: args.group,
      ...(pin.contextWindow !== undefined ? { statedContextWindow: pin.contextWindow } : {}),
      ...(pin.liveUnknown === true ? { liveUnknown: true } : {}),
    }))
  }
  return [
    {
      value: args.connectValue,
      label: `${args.providerName} — ${args.connectLabel ?? 'attach a key'}`,
      description: args.connectHint,
      descriptionForModel: `The ${args.providerName} group is visible but not credentialed — the operator attaches an API key (${args.connectHint}); no ${args.providerName} model is selectable until then.`,
      group: args.group,
    },
    ...args.pins.map(pin => ({
      value: pin.id,
      label: pin.displayName,
      description: '',
      descriptionForModel: `${pin.displayName} (${pin.id}) — in the ${args.providerName} lineup (observed ${pin.observedAt}) but NOT selectable: no API key attached.`,
      group: args.group,
      unavailable: 'no API key attached',
      ...(pin.contextWindow !== undefined ? { statedContextWindow: pin.contextWindow } : {}),
    })),
  ]
}

export function keyLaneProviderRows(reads: KeyLaneReads = liveKeyLaneReads()): ModelOption[] {
  const out: ModelOption[] = []
  out.push(
    ...keyLaneGroupRows({
      group: ZAI_MODEL_GROUP,
      providerName: 'Z.AI',
      connectValue: keyConnectValue('zai'),
      connectHint: '↵ opens /logins zai (Z.AI API key: general or GLM Coding Plan; or set ZAI_API_KEY)',
      keyPresent: reads.zaiKeyPresent(),
      pins: keyLanePins('zai'),
      listState: keyLaneListState('zai'),
    }),
  )
  out.push(
    ...keyLaneGroupRows({
      group: MOONSHOT_MODEL_GROUP,
      providerName: 'Moonshot',
      connectValue: keyConnectValue('moonshot'),
      connectHint: '↵ opens /logins moonshot (Kimi device-code sign-in, or a Moonshot API key) — MOONSHOT_API_KEY works too',
      connectLabel: 'sign in with Kimi or attach a key',
      keyPresent: reads.moonshotCredentialPresent(),
      pins: keyLanePins('moonshot'),
      listState: keyLaneListState('moonshot'),
    }),
  )
  out.push(
    ...keyLaneGroupRows({
      group: DEEPSEEK_MODEL_GROUP,
      providerName: 'DeepSeek',
      connectValue: keyConnectValue('deepseek'),
      connectHint: '↵ opens /logins deepseek (a DeepSeek API key) — DEEPSEEK_API_KEY works too',
      keyPresent: reads.deepseekKeyPresent(),
      pins: keyLanePins('deepseek'),
    }),
  )
  const xaiRows = keyLanePins('xai')
  const xaiState = keyLaneListState('xai')
  const xaiCredentialed = reads.xaiKeyPresent?.() ?? false
  if (xaiCredentialed && xaiRows.length === 0 && xaiState.kind === 'live') {
    out.push({
      value: keyConnectValue('xai'), label: 'xAI — no chat models listed', group: XAI_MODEL_GROUP,
      description: "the account's live list serves no supported chat model — /logins xai checks the key",
      descriptionForModel: 'The xAI account returned a successful empty chat-model list; no model is selectable.',
    })
  } else {
    out.push(...keyLaneGroupRows({
      group: XAI_MODEL_GROUP, providerName: 'xAI', connectValue: keyConnectValue('xai'),
      connectHint: 'opens /logins xai (an xAI API key) — XAI_API_KEY works too',
      keyPresent: xaiCredentialed, pins: xaiRows, listState: xaiState,
    }))
  }
  const metaRows = keyLanePins('meta')
  const metaState = keyLaneListState('meta')
  const metaCredentialed = reads.metaKeyPresent?.() ?? false
  if (metaCredentialed && metaRows.length === 0 && metaState.kind === 'live') {
    out.push({ value: keyConnectValue('meta'), label: 'Meta — no Muse Spark models listed', group: META_MODEL_GROUP,
      description: "the account's live list serves no supported chat model — /logins meta checks the key",
      descriptionForModel: 'The Meta account returned an empty Muse Spark list; no model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: META_MODEL_GROUP, providerName: 'Meta', connectValue: keyConnectValue('meta'),
      connectHint: `opens /logins meta (${META_SIGN_IN_ROADS}) — MODEL_API_KEY works too`,
      keyPresent: metaCredentialed, pins: metaRows, listState: metaState }))
  }
  const mistralRows = keyLanePins('mistral')
  const mistralState = keyLaneListState('mistral')
  const mistralCredentialed = reads.mistralKeyPresent?.() ?? false
  if (mistralCredentialed && mistralRows.length === 0 && mistralState.kind === 'live') {
    out.push({ value: keyConnectValue('mistral'), label: 'Mistral — no chat models listed', group: MISTRAL_MODEL_GROUP,
      description: "the account's live list serves no supported chat model — /logins mistral checks the key",
      descriptionForModel: 'The Mistral account returned an empty chat-model list; no model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: MISTRAL_MODEL_GROUP, providerName: 'Mistral', connectValue: keyConnectValue('mistral'),
      connectHint: 'opens /logins mistral (a Mistral API key) — MISTRAL_API_KEY works too',
      keyPresent: mistralCredentialed, pins: mistralRows, listState: mistralState }))
  }
  const zenRows = keyLanePins('zen')
  const zenState = keyLaneListState('zen')
  const zenCredentialed = reads.zenKeyPresent?.() ?? false
  if (zenCredentialed && zenRows.length === 0 && zenState.kind === 'live') {
    out.push({ value: keyConnectValue('zen'), label: 'OpenCode Zen — no models listed', group: ZEN_MODEL_GROUP,
      description: "the gateway's live list serves no model this road lists — /logins zen checks the key",
      descriptionForModel: 'The OpenCode Zen gateway returned an empty list for this road; no Zen model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: ZEN_MODEL_GROUP, providerName: 'OpenCode Zen', connectValue: keyConnectValue('zen'),
      connectHint: 'opens /logins zen (an OpenCode Zen API key from opencode.ai/auth) — OPENCODE_API_KEY works too',
      keyPresent: zenCredentialed, pins: zenRows, listState: zenState, engineWords: 'the OpenCode Zen gateway' }))
  }
  for (const lane of [
    { provider: 'minimax' as const, group: MINIMAX_MODEL_GROUP, name: 'MiniMax', credentialed: reads.minimaxKeyPresent?.() ?? false, hint: 'opens /logins minimax (a MiniMax API key or M Plan API key) — MINIMAX_API_KEY works too', empty: "the account's live list serves no text model — /logins minimax checks the key", engine: 'the native chat-completions engine' },
    { provider: 'together' as const, group: TOGETHER_MODEL_GROUP, name: 'Together AI', credentialed: reads.togetherKeyPresent?.() ?? false, hint: 'opens /logins together (a Together AI API key) — TOGETHER_API_KEY works too', empty: "the gateway's live list serves no chat model — /logins together checks the key", engine: 'the Together AI gateway' },
    { provider: 'cohere' as const, group: COHERE_MODEL_GROUP, name: 'Cohere', credentialed: reads.cohereKeyPresent?.() ?? false, hint: 'opens /logins cohere (a Cohere API key) — COHERE_API_KEY works too', empty: "the account's live list serves no chat model — /logins cohere checks the key", engine: 'the native chat-completions engine' },
  ]) {
    const rows = keyLanePins(lane.provider)
    const state = keyLaneListState(lane.provider)
    if (lane.credentialed && rows.length === 0 && state.kind === 'live') {
      out.push({ value: keyConnectValue(lane.provider), label: `${lane.name} — no models listed`, group: lane.group, description: lane.empty,
        descriptionForModel: `The ${lane.name} account returned an empty model list; no ${lane.name} model is selectable.` })
    } else {
      out.push(...keyLaneGroupRows({ group: lane.group, providerName: lane.name, connectValue: keyConnectValue(lane.provider), connectHint: lane.hint, keyPresent: lane.credentialed, pins: rows, listState: state, engineWords: lane.engine }))
    }
  }
  const groqRows = keyLanePins('groq')
  const groqState = keyLaneListState('groq')
  const groqCredentialed = reads.groqKeyPresent?.() ?? false
  if (groqCredentialed && groqRows.length === 0 && groqState.kind === 'live') {
    out.push({ value: keyConnectValue('groq'), label: 'Groq — no models listed', group: GROQ_MODEL_GROUP, description: 'the live list serves no text model — /logins groq checks the key', descriptionForModel: 'The Groq account returned an empty text model list; no Groq model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: GROQ_MODEL_GROUP, providerName: 'Groq', connectValue: keyConnectValue('groq'), connectHint: 'opens /logins groq (GROQ_API_KEY works too)', keyPresent: groqCredentialed, pins: groqRows, listState: groqState, engineWords: 'the Groq text models' }))
  }
  const meliousRows = keyLanePins('melious')
  const meliousState = keyLaneListState('melious')
  const meliousCredentialed = reads.meliousKeyPresent?.() ?? false
  if (meliousCredentialed && meliousRows.length === 0 && meliousState.kind === 'live') {
    out.push({ value: keyConnectValue('melious'), label: 'Melious AI — no models listed', group: MELIOUS_MODEL_GROUP, description: '/logins melious checks the key' })
  } else {
    out.push(...keyLaneGroupRows({ group: MELIOUS_MODEL_GROUP, providerName: 'Melious AI', connectValue: keyConnectValue('melious'), connectHint: 'opens /logins melious (MELIOUS_API_KEY works too)', keyPresent: meliousCredentialed, pins: meliousRows, listState: meliousState, engineWords: 'the Melious AI chat models' }))
  }
  const orcarouterRows = keyLanePins('orcarouter')
  const orcarouterState = keyLaneListState('orcarouter')
  const orcarouterCredentialed = reads.orcarouterKeyPresent?.() ?? false
  if (orcarouterCredentialed && orcarouterRows.length === 0 && orcarouterState.kind === 'live') {
    out.push({ value: keyConnectValue('orcarouter'), label: 'OrcaRouter — no models listed', group: ORCAROUTER_MODEL_GROUP, description: 'the live list serves no text model — /logins orcarouter checks the key', descriptionForModel: 'The OrcaRouter account returned an empty text model list; no OrcaRouter model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: ORCAROUTER_MODEL_GROUP, providerName: 'OrcaRouter', connectValue: keyConnectValue('orcarouter'), connectHint: 'opens /logins orcarouter (ORCAROUTER_API_KEY works too)', keyPresent: orcarouterCredentialed, pins: orcarouterRows, listState: orcarouterState, engineWords: 'the OrcaRouter gateway' }))
  }
  const cerebrasRows = keyLanePins('cerebras')
  const cerebrasState = keyLaneListState('cerebras')
  const cerebrasCredentialed = reads.cerebrasKeyPresent?.() ?? false
  if (cerebrasCredentialed && cerebrasRows.length === 0 && cerebrasState.kind === 'live') {
    out.push({ value: keyConnectValue('cerebras'), label: 'Cerebras — no models listed', group: CEREBRAS_MODEL_GROUP, description: 'the live list serves no text model — /logins cerebras checks the key', descriptionForModel: 'The Cerebras account returned an empty text model list; no Cerebras model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: CEREBRAS_MODEL_GROUP, providerName: 'Cerebras', connectValue: keyConnectValue('cerebras'), connectHint: 'opens /logins cerebras (CEREBRAS_API_KEY works too)', keyPresent: cerebrasCredentialed, pins: cerebrasRows, listState: cerebrasState, engineWords: 'the Cerebras text models' }))
  }
  const fireworksRows = keyLanePins('fireworks')
  const fireworksState = keyLaneListState('fireworks')
  const fireworksCredentialed = reads.fireworksKeyPresent?.() ?? false
  if (fireworksCredentialed && fireworksRows.length === 0 && fireworksState.kind === 'live') {
    out.push({ value: keyConnectValue('fireworks'), label: 'Fireworks — no models listed', group: FIREWORKS_MODEL_GROUP, description: 'the live list serves no text model — /logins fireworks checks the key', descriptionForModel: 'The Fireworks account returned an empty text model list; no Fireworks model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: FIREWORKS_MODEL_GROUP, providerName: 'Fireworks', connectValue: keyConnectValue('fireworks'), connectHint: 'opens /logins fireworks (FIREWORKS_API_KEY works too)', keyPresent: fireworksCredentialed, pins: fireworksRows, listState: fireworksState, engineWords: 'the Fireworks text models' }))
  }
  const qwenRows = keyLanePins('qwen')
  const qwenState = keyLaneListState('qwen')
  const qwenCredentialed = reads.qwenKeyPresent?.() ?? false
  const { qwenBoundConsole, qwenConsoleWords } = require('../roads/qwen/qwenAccounts.js') as typeof import('../roads/qwen/qwenAccounts.js')
  const qwenConsole = qwenConsoleWords(qwenBoundConsole())
  if (qwenCredentialed && qwenRows.length === 0 && qwenState.kind === 'live') {
    out.push({ value: keyConnectValue('qwen'), label: 'Qwen — no models listed', group: QWEN_MODEL_GROUP, description: "the bound endpoint's live list serves no text model — /logins qwen checks the key", descriptionForModel: `The bound ${qwenConsole} endpoint returned an empty text model list; no Qwen model is selectable.` })
  } else {
    out.push(...keyLaneGroupRows({ group: QWEN_MODEL_GROUP, providerName: 'Qwen', connectValue: keyConnectValue('qwen'), connectHint: 'opens /logins qwen (a QwenCloud or Model Studio API key) — DASHSCOPE_API_KEY works too', keyPresent: qwenCredentialed, pins: qwenRows, listState: qwenState, engineWords: `the ${qwenConsole} text models` }))
  }
  const devinRows = keyLanePins('devin')
  const devinState = keyLaneListState('devin')
  const devinCredentialed = reads.devinKeyPresent?.() ?? false
  if (devinCredentialed && devinRows.length === 0 && devinState.kind === 'live') {
    out.push({ value: keyConnectValue('devin'), label: 'Devin — no models listed', group: DEVIN_MODEL_GROUP, description: 'the live list serves no model — /logins devin signs in again', descriptionForModel: 'The Devin account returned an empty model list; no Devin model is selectable.' })
  } else {
    out.push(...keyLaneGroupRows({ group: DEVIN_MODEL_GROUP, providerName: 'Devin', connectValue: keyConnectValue('devin'), connectHint: 'opens /logins devin (WINDSURF_API_KEY works too)', connectLabel: 'sign in', keyPresent: devinCredentialed, pins: devinRows, listState: devinState, engineWords: "Devin's own model server" }))
  }
  out.push(...keyLaneGroupRows({ group: BEDROCK_MODEL_GROUP, providerName: 'Amazon Bedrock', connectValue: keyConnectValue('bedrock'), connectHint: 'opens /logins bedrock (AWS_BEARER_TOKEN_BEDROCK works too)', keyPresent: reads.bedrockKeyPresent?.() ?? false, pins: keyLanePins('bedrock'), listState: keyLaneListState('bedrock'), engineWords: "Amazon Bedrock's chat completions endpoint" }))
  const compat = reads.compat()
  const namedCompat = reads.namedCompat?.() ?? []
  if (namedCompat.length > 0) out.push(...namedCompat)
  else if (compat === undefined) {
    out.push({
      value: keyConnectValue('compat'),
      label: 'Custom endpoint — configure',
      description: 'OpenAI-compatible slot (vLLM · LM Studio · Ollama · proxies) — MERCURY_COMPAT_BASE_URL configures it',
      descriptionForModel:
        'The OpenAI-compatible endpoint slot is unconfigured — the operator sets MERCURY_COMPAT_BASE_URL (plus MERCURY_COMPAT_MODELS / an optional key) to light it.',
      group: COMPAT_MODEL_GROUP,
    })
  } else if (compat.models.length === 0) {
    out.push({
      value: keyConnectValue('compat'),
      label: `${compat.label} — name models`,
      description:
        'endpoint configured, no models named — MERCURY_COMPAT_MODELS lists them (dispatch also accepts exact compat/<id>)',
      descriptionForModel: `The ${compat.label} endpoint is configured but names no models — the operator lists vendor ids via MERCURY_COMPAT_MODELS; exact compat/<id> spellings dispatch directly.`,
      group: COMPAT_MODEL_GROUP,
    })
  } else {
    for (const id of compat.models) {
      out.push({
        value: `compat/${id}`,
        label: id,
        description: '',
        descriptionForModel: `${id} — an operator-named model on the ${compat.label} OpenAI-compatible endpoint (${compat.keyPresent ? 'billed to the attached key' : 'auth-free endpoint'}).`,
        group: COMPAT_MODEL_GROUP,
      })
    }
  }
  return out
}

export function getModelOptions(reads: ModelOptionReads = {}): ModelOption[] {
  let options = baseTierRows()

  options = dedupOneModelOneRow(options)

  const custom = flagEnv('MERCURY_CUSTOM_MODEL_OPTION')
  if (custom) {
    pushIfAbsent(options, {
      value: custom,
      label: flagEnv('MERCURY_CUSTOM_MODEL_OPTION_NAME') || custom,
      description: flagEnv('MERCURY_CUSTOM_MODEL_OPTION_DESCRIPTION') || '',
    })
  }

  options = withRefusalWords(mergeAnthropicLiveRows(options, (reads.anthropicLiveRows ?? liveAnthropicRows)()))

  for (const gpt of getQualifiedGptOptions()) {
    pushIfAbsent(options, gpt)
  }

  for (const row of getOpenrouterModelOptions()) {
    pushIfAbsent(options, row)
  }
  for (const row of getGeminiModelOptions()) {
    pushIfAbsent(options, row)
  }
  for (const row of getHuggingfaceModelOptions()) {
    pushIfAbsent(options, row)
  }
  kickDeepseekCatalogue()
  ;(require('../roads/zai/zaiCatalogue.js') as typeof import('../roads/zai/zaiCatalogue.js')).kickZaiCatalogue()
  ;(require('../roads/xai/xaiCatalogue.js') as typeof import('../roads/xai/xaiCatalogue.js')).kickXaiCatalogue()
  ;(require('../roads/meta/metaCatalogue.js') as typeof import('../roads/meta/metaCatalogue.js')).kickMetaCatalogue()
  ;(require('../roads/zen/zenCatalogue.js') as typeof import('../roads/zen/zenCatalogue.js')).kickZenCatalogue()
  kickMoonshotCatalogue()
  for (const row of keyLaneProviderRows()) {
    pushIfAbsent(options, row)
  }
  for (const row of getLocalModelOptions()) {
    pushIfAbsent(options, row)
  }
  for (const row of getNousModelOptions()) {
    pushIfAbsent(options, row)
  }
  for (const row of getAgyModelOptions()) {
    pushIfAbsent(options, row)
  }

  options = applyModelAllowlist(options)

  if (!isProviderDisabled('anthropic') && !(reads.anthropicCredentialed ?? liveAnthropicCredentialed)()) {
    const reason = anthropicNotSignedInReason()
    options = options.map(opt =>
      opt.group === undefined && !isSentinelValue(opt.value)
        ? { ...opt, unavailable: reason }
        : opt,
    )
    options.unshift({
      value: ANTHROPIC_CONNECT_OPTION_VALUE,
      label: 'Claude — sign in',
      description: 'Claude subscription or Console API key — ↵ runs /logins anthropic',
      descriptionForModel:
        'The Anthropic group is visible but not credentialed — the operator signs in with /logins anthropic (or exports ANTHROPIC_API_KEY); no Anthropic model is selectable until then.',
    })
  }

  const SECTION_ORDER: readonly string[] = [
    OPENAI_MODEL_GROUP,
    ANTHROPIC_MODEL_GROUP,
    OPENROUTER_MODEL_GROUP,
    GEMINI_MODEL_GROUP,
    HUGGINGFACE_MODEL_GROUP,
    ZAI_MODEL_GROUP,
    MOONSHOT_MODEL_GROUP,
    DEEPSEEK_MODEL_GROUP,
    XAI_MODEL_GROUP,
    META_MODEL_GROUP,
    MISTRAL_MODEL_GROUP,
    COMPAT_MODEL_GROUP,
    LOCAL_MODEL_GROUP,
    NOUS_MODEL_GROUP,
    ZEN_MODEL_GROUP,
    MINIMAX_MODEL_GROUP,
    TOGETHER_MODEL_GROUP,
    COHERE_MODEL_GROUP,
    GROQ_MODEL_GROUP,
    MELIOUS_MODEL_GROUP,
    ORCAROUTER_MODEL_GROUP,
    CEREBRAS_MODEL_GROUP,
    FIREWORKS_MODEL_GROUP,
    QWEN_MODEL_GROUP,
    DEVIN_MODEL_GROUP,
    BEDROCK_MODEL_GROUP,
  ]
  const sectionRank = (opt: ModelOption): number => {
    const index = SECTION_ORDER.indexOf(opt.group ?? ANTHROPIC_MODEL_GROUP)
    return index === -1 ? 0 : index + 1
  }
  options = SECTION_ORDER.map((_, i) => i + 1)
    .reduce(
      (acc, rank) => [...acc, ...options.filter(o => sectionRank(o) === rank)],
      options.filter(o => sectionRank(o) === 0),
    )

  return options.map(opt =>
    !isProviderActionRow(opt.value) && !isSentinelValue(opt.value) && operatorModelFacts(opt.value)?.contextWindow !== undefined
      ? { ...opt, statedContextWindow: getContextWindowForModel(opt.value) }
      : opt,
  )
}


export function focusedOptionSupports1m(value: string): boolean {
  if (isCarrierShapedId(value)) return false

  const resolved = parseUserSpecifiedModelRaw(stripContext1m(value))
  const generation = parseFirstPartyGeneration(familyDefaultsModel(resolved))?.stem
  return generation === 'claude-opus-4-6' || generation === 'claude-sonnet-4-6'
}

void getBestModel
void getMarketingNameForModel
