import { GPT_SERVED_WINDOW_SUFFIX, hasGptServedWindowSuffix, parseGptModelId } from '../facts/pins/gptPins.js'
import { isModelAlias } from '../facts/aliases.js'
import { DECLARED_GENERATION_STEMS } from '../facts/builtInModelTable.js'
import { isModelFamilyWord } from './modelFamilies.js'
import { matchModelName, type ModelNameEntry, type ModelNameMatch } from '../facts/modelNameMatcher.js'
import { getModelOptions, isProviderActionRow } from './modelOptions.js'
import { recognizeModelId } from '../roads/idSpaces.js'

const CLASS_WORDS = new Set(['default', 'gpt', 'glm', 'kimi', 'deepseek', 'grok', 'compat', 'huggingface', 'local', 'gemini', 'openrouter', 'mistral', 'nous', 'zen', 'minimax', 'together', 'cohere', 'groq', 'orcarouter', 'melious', 'cerebras', 'fireworks', 'qwen', 'devin', 'bedrock', 'meta', 'inherit'])

function reachableModelEntries(): ModelNameEntry[] {
  return getModelOptions()
    .filter(option => !isProviderActionRow(option.value))
    .map(option => ({ id: option.value, name: option.label }))
}

function routeOf(id: string): string | undefined {
  const recognition = recognizeModelId(id)
  return recognition.kind === 'declared' ? recognition.route : undefined
}

function entriesOnRoadOf(typed: string): ModelNameEntry[] {
  const road = routeOf(typed)
  const entries = reachableModelEntries()
  return road === undefined ? entries : entries.filter(entry => routeOf(entry.id) === road)
}

const WINDOW_SUFFIX = /\[1m\]$/i
const ID_SHAPED = /^[a-z0-9][a-z0-9._:/-]*$/i

function isIdShapedModelWord(word: string): boolean {
  return ID_SHAPED.test(word) && /[-./]/.test(word)
}

export function matchReachableModelName(typed: string, unlistedIds: 'ask' | 'pass' = 'ask'): ModelNameMatch | null {
  const lowered = typed.trim().toLowerCase()
  if (lowered === '' || isModelAlias(lowered) || isModelFamilyWord(lowered) || CLASS_WORDS.has(lowered)) return null
  if (/^(compat|huggingface|local|openrouter|nous|zen)\//.test(lowered)) return null
  const window = hasGptServedWindowSuffix(lowered) && parseGptModelId(lowered)
    ? GPT_SERVED_WINDOW_SUFFIX
    : WINDOW_SUFFIX.exec(typed.trim())?.[0] ?? ''
  const bare = window === '' ? typed.trim() : typed.trim().slice(0, -window.length)
  const matched = matchModelName(bare, entriesOnRoadOf(bare), id => DECLARED_GENERATION_STEMS.has(id))
  if (matched.kind === 'exact') return window === '' ? matched : { ...matched, id: `${matched.id}${window}` }
  if (matched.kind === 'match') return window === '' ? matched : { ...matched, id: `${matched.id}${window}`, said: `${typed.trim()} → ${matched.id}${window}` }
  if (matched.kind === 'none' && unlistedIds === 'pass' && isIdShapedModelWord(bare)) return null
  return matched
}

export function modelNameAskWords(match: ModelNameMatch, labelOf: (id: string) => string = id => id): string {
  if (match.kind === 'ambiguous') {
    const names = match.candidates.map(labelOf)
    const list = names.length <= 2 ? names.join(' or ') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
    return `'${match.typed}' could be ${list} — pick a row below`
  }
  if (match.kind === 'none') {
    return match.nearest.length === 0
      ? `'${match.typed}' names no listed model — pick a row below`
      : `'${match.typed}' names no listed model (nearest: ${match.nearest.map(labelOf).join(' · ')}); pick a row below`
  }
  return ''
}

export function modelNameHeadlessRefusal(match: ModelNameMatch, flag: string): string {
  if (match.kind === 'ambiguous') return `${flag} '${match.typed}' could be ${match.candidates.join(' or ')} — name one.`
  if (match.kind === 'none') {
    return match.nearest.length === 0
      ? `${flag} '${match.typed}' names no listed model.`
      : `${flag} '${match.typed}' names no listed model — nearest: ${match.nearest.join(' · ')}.`
  }
  return ''
}
