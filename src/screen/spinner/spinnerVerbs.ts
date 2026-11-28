import { randomInt } from 'node:crypto'
import memoize from 'lodash-es/memoize.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import type { ToolKind } from '../cockpit/toolVerb.js'
import type { SpinnerMode } from './spinnerMode.js'
import spinnerVerbsText from './spinnerVerbs.txt'

type QuicksilverMode = 'off' | 'mixed' | 'only'

export function quicksilverMode(): QuicksilverMode {
  const raw = flagEnv('MERCURY_HIP')
  if (raw === '0' || raw === 'false') return 'off'
  if (raw === '1' || raw === 'true') return 'only'
  return 'mixed'
}

export type SpinnerVerbTag = 'thinking' | 'responding' | 'preparing' | `after-${Exclude<ToolKind, 'crew'>}` | 'crew' | 'long'
type VerbList = 'desert' | 'desert-phrases' | 'stock' | 'quicksilver' | 'quicksilver-code' | 'quicksilver-flow' | 'any' | SpinnerVerbTag

const verbData = memoize(() => {
  const lists = new Map<string, string[]>()
  let list: string[] = []
  for (const line of spinnerVerbsText.split(/\r?\n/)) {
    if (line.startsWith('[')) lists.set(line.slice(1, -1), (list = []))
    else if (line !== '') list.push(line)
  }
  const of = (name: VerbList): string[] => lists.get(name) ?? []
  const quicksilver = [...of('quicksilver'), ...of('quicksilver-code'), ...of('quicksilver-flow')]
  return { lists, of, quicksilver, quicksilverLines: new Set(quicksilver) }
})

export function spinnerVerbLists(): ReadonlyMap<string, readonly string[]> {
  return verbData().lists
}

export function isQuicksilverLine(verb: string): boolean {
  return verbData().quicksilverLines.has(verb)
}

const TENSORFOLD_VERB = 'Tensorfolding'
const TENSORFOLD_VERB_WEIGHT = 12

export function isTensorFoldTurn(opts?: { model?: string; tensorfold?: boolean }): boolean {
  if (opts?.tensorfold !== undefined) return opts.tensorfold
  const model = (opts?.model ?? getInitialSettings().engine?.model ?? flagEnv('MERCURY_MODEL') ?? '').trim().toLowerCase()
  if (model.includes('tensorfold')) return true
  if (model === 'local/qwen3.5-2b' || model === 'local/qwen3.8-27b' || model === 'local/nemotron-lightning') return true
  return false
}

function vocabulary(opts?: { model?: string; tensorfold?: boolean }): { general: string[]; added: string[]; tagged: boolean } {
  const { of, quicksilver } = verbData()
  const desertOn = flagEnv('MERCURY_DESERT_VERBS') !== '0'
  const mode = quicksilverMode()
  const desert = desertOn ? [...of('desert'), ...of('desert-phrases')] : of('stock')
  const builtIn = mode === 'off' ? desert : mode === 'only' ? quicksilver : [...desert, ...quicksilver]
  const setting = getInitialSettings().activity?.verbs
  if (setting?.mode === 'replace' && setting.verbs.length > 0) return { general: [...setting.verbs], added: [], tagged: false }
  const tensorfold = desertOn && mode !== 'only' && isTensorFoldTurn(opts) ? Array<string>(TENSORFOLD_VERB_WEIGHT).fill(TENSORFOLD_VERB) : []
  const added = [...tensorfold, ...(setting?.verbs ?? [])]
  return { general: [...builtIn, ...added], added, tagged: desertOn && mode === 'mixed' }
}

export function getSpinnerVerbs(opts?: { model?: string; tensorfold?: boolean }): string[] {
  return vocabulary(opts).general
}

const LONG_TURN_MS = 5 * 60_000

function tagOfTool(kind: ToolKind): SpinnerVerbTag {
  return kind === 'crew' ? kind : `after-${kind}`
}

export function spinnerVerbTags(mode: SpinnerMode, elapsedMs: number, lastTool: ToolKind | undefined): SpinnerVerbTag[] {
  const long: SpinnerVerbTag[] = elapsedMs >= LONG_TURN_MS ? ['long'] : []
  if (mode === 'thinking') return [...long, 'thinking', ...(lastTool === undefined ? [] : [tagOfTool(lastTool)])]
  if (mode === 'responding' || mode === 'tool-input') return [...long, 'responding', 'preparing']
  return long
}

const FALLBACK_VERB = 'Thinking'

const RECENT_PICKS: string[] = []
const RECENT_WINDOW = 48
const MOMENT_DRAWS_IN_THREE = 2

export function sampleSpinnerVerb(pool?: string[], opts?: { model?: string; tensorfold?: boolean }, tags: readonly SpinnerVerbTag[] = []): string {
  const { general, added, tagged } = pool === undefined ? vocabulary(opts) : { general: pool, added: [], tagged: false }
  const { of } = verbData()
  const moment = tagged ? tags.flatMap(tag => of(tag)) : []
  const effectivePool = moment.length > 0 && randomInt(3) < MOMENT_DRAWS_IN_THREE ? [...moment, ...added] : tagged ? [...general, ...of('any')] : general
  const window = Math.min(RECENT_WINDOW, Math.floor(effectivePool.length / 2))
  const recent = new Set(RECENT_PICKS.slice(-window))
  const candidates = effectivePool.filter(verb => !recent.has(verb))
  const sampleFrom = candidates.length > 0 ? candidates : effectivePool
  const picked = sampleFrom.length > 0 ? (sampleFrom[randomInt(sampleFrom.length)] ?? FALLBACK_VERB) : FALLBACK_VERB
  RECENT_PICKS.push(picked)
  while (RECENT_PICKS.length > RECENT_WINDOW) RECENT_PICKS.shift()
  return picked
}
