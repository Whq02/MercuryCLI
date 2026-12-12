import { createHash } from 'crypto'
import { getSessionId } from '../../boot/process-state/processState.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { PromptParts } from './composer.js'

type BehaviourGroup =
  | 'static'
  | 'boundary'
  | 'dynamic'
  | 'wrapper'
  | 'mode'
  | 'antisyc'
  | 'context'
  | 'segment'

type BehaviourScope = 'all' | 'anthropic-only' | 'openai-only'

export type BehaviourCacheClass = 'product' | 'project' | 'session' | 'turn'

const CACHE_CLASS_ORDER: Readonly<Record<BehaviourCacheClass, number>> = {
  product: 0,
  project: 1,
  session: 2,
  turn: 3,
}

export function isSharedPrefixClass(cacheClass: BehaviourCacheClass): boolean {
  return cacheClass === 'product' || cacheClass === 'project'
}

export interface BehaviourSection {
  group: BehaviourGroup
  name: string
  scope: BehaviourScope
  owner: string
  cacheClass: BehaviourCacheClass
  text: string
}

export interface SharedPrefixViolation {
  name: string
  cacheClass: BehaviourCacheClass
  reason: string
}

const SCRATCHPAD_RE = /^Scratchpad directory:|mercury-\d+\/[^/\s]+\/[^/\s]+\/scratchpad\//m
const LINEAGE_COUNT_RE = /# Lineage|First session of this work|\bSession \d+ of this work\b|\b\d+ sessions? before it\b/
const TIMESTAMP_RE = /\b20\d{2}-\d{2}-\d{2}[ T]\d{2}:\d{2}\b/
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const USER_TEXT_SECTIONS: ReadonlySet<string> = new Set([
  'memory',
  'constitution-override',
  'head',
  'env_info_simple',
  'local_env',
  'mission',
])

function currentSessionIdSafe(): string {
  try {
    return String(getSessionId() ?? '')
  } catch {
    return ''
  }
}

export function findSharedPrefixViolations(
  sections: readonly BehaviourSection[],
  sessionId: string = currentSessionIdSafe(),
): SharedPrefixViolation[] {
  const violations: SharedPrefixViolation[] = []
  for (const section of sections) {
    if (!isSharedPrefixClass(section.cacheClass)) continue
    if (sessionId.length >= 8 && section.text.includes(sessionId)) {
      violations.push({ name: section.name, cacheClass: section.cacheClass, reason: 'names the live session id' })
    }
    if (SCRATCHPAD_RE.test(section.text)) {
      violations.push({ name: section.name, cacheClass: section.cacheClass, reason: 'names a scratchpad path' })
    }
    if (LINEAGE_COUNT_RE.test(section.text)) {
      violations.push({ name: section.name, cacheClass: section.cacheClass, reason: 'names a session count or lineage' })
    }
    if (!USER_TEXT_SECTIONS.has(section.name)) {
      if (TIMESTAMP_RE.test(section.text)) {
        violations.push({ name: section.name, cacheClass: section.cacheClass, reason: 'names a timestamp' })
      }
      if (UUID_RE.test(section.text)) {
        violations.push({ name: section.name, cacheClass: section.cacheClass, reason: 'names a session/UUID identifier' })
      }
    }
  }
  return violations
}

function strictPrefixCheckActive(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.MERCURY_STRICT_PREFIX_CHECK === '1'
}

export function assertSharedPrefixClean(
  sections: readonly BehaviourSection[],
  sessionId?: string,
): void {
  const violations = findSharedPrefixViolations(sections, sessionId)
  if (violations.length === 0) return
  const detail = violations
    .map(v => `section "${v.name}" declared as "${v.cacheClass}" ${v.reason}; declare it as "session" instead`)
    .join('; ')
  throw new Error(`Shared prompt prefix violation: ${detail}`)
}

export interface BehaviourContract {
  sections: readonly BehaviourSection[]
  digest: string
}

const ANTHROPIC_ONLY_SECTION_NAMES: ReadonlySet<string> = new Set([])

const OPENAI_ONLY_SECTION_NAMES: ReadonlySet<string> = new Set([])

function scopeFor(group: BehaviourGroup, name: string): BehaviourScope {
  if (ANTHROPIC_ONLY_SECTION_NAMES.has(name)) return 'anthropic-only'
  if (OPENAI_ONLY_SECTION_NAMES.has(name)) return 'openai-only'
  void group
  return 'all'
}

const SECTION_OWNERS: ReadonlyMap<string, string> = new Map([
  ['static:constitution', 'src/engine/system-prompt/mercuryContract.ts'],
  ['dynamic:memory', 'src/sessions/mneme/mnemeFrontPage.ts'],
  ['dynamic:memory_at_start', 'src/sessions/mneme/entryKnapsack.ts'],
  ['dynamic:harness_map', 'src/screen/cockpit-gauges/harnessMap.ts'],
  ['dynamic:runtime_posture', 'src/engine/posture/runtimePosture.ts'],
  ['mode:mode-apollo', 'src/engine/system-prompt/apolloMode.ts'],
  ['mode:mode-vulcan', 'src/integrations/vulcan/vulcanGates.ts'],
])

const GROUP_OWNERS: Readonly<Record<BehaviourGroup, string>> = {
  static: 'src/engine/system-prompt/defaultSystemPrompt.ts',
  boundary: 'src/engine/system-prompt/defaultSystemPrompt.ts',
  dynamic: 'src/engine/system-prompt/defaultSystemPrompt.ts',
  wrapper: 'src/engine/system-prompt/mercuryContract.ts',
  mode: 'src/engine/system-prompt/defaultSystemPrompt.ts',
  antisyc: 'src/engine/system-prompt/antiSycophancy.ts',
  context: 'runtime (appendSystemContext)',
  segment: 'unresolved (raw decode)',
}

function ownerFor(group: BehaviourGroup, name: string): string {
  return SECTION_OWNERS.get(`${group}:${name}`) ?? GROUP_OWNERS[group]
}

function digestOf(
  sections: readonly BehaviourSection[],
  digested: (section: BehaviourSection) => boolean = section => section.group !== 'context',
): string {
  const hash = createHash('sha256')
  for (const section of sections) {
    if (!digested(section)) continue
    hash.update(section.group)
    hash.update('\u001f')
    hash.update(section.name)
    hash.update('\u001f')
    hash.update(section.scope)
    hash.update('\u001f')
    hash.update(section.text)
    hash.update('\u001e')
  }
  return `bc1-${hash.digest('hex').slice(0, 24)}`
}

export function stableBehaviourDigest(contract: BehaviourContract): string {
  return digestOf(contract.sections, section => isSharedPrefixClass(section.cacheClass))
}

export function withCrewmatePrefix(contract: BehaviourContract): BehaviourContract {
  if (contract.sections.some(section => section.group !== 'segment')) return contract
  const environment = contract.sections.findIndex(section => SCRATCHPAD_RE.test(section.text))
  if (environment <= 0) return contract
  const rules = contract.sections.slice(0, environment).map(section => ({ ...section, cacheClass: 'project' as const }))
  if (findSharedPrefixViolations(rules).length > 0) return contract
  return { ...contract, sections: [...rules, ...contract.sections.slice(environment)] }
}

export function buildBehaviourContract(parts: PromptParts): BehaviourContract {
  const raw: BehaviourSection[] = []
  const push = (
    group: BehaviourGroup,
    name: string,
    cacheClass: BehaviourCacheClass,
    text: string,
  ): void => {
    raw.push({
      group,
      name,
      scope: scopeFor(group, name),
      owner: ownerFor(group, name),
      cacheClass,
      text,
    })
  }

  for (const section of parts.staticSections) {
    if (section.text === null) continue
    push('static', section.name, section.cacheClass, section.text)
  }
  for (const text of parts.dynamicBoundary) {
    push('boundary', 'cache-boundary', 'project', text)
  }
  parts.dynamicResolved.forEach((text, index) => {
    if (text === null) return
    const spec = parts.dynamicSpecs[index]
    push(
      'dynamic',
      spec?.name ?? `dynamic-${index}`,
      spec?.cacheBreak ? 'turn' : (spec?.cacheClass ?? 'session'),
      text,
    )
  })
  for (const section of parts.wrapperSections) {
    push('wrapper', section.name, 'product', section.text)
  }
  for (const section of parts.modeSections) {
    push('mode', section.name, 'project', section.text)
  }
  parts.antiSycSections.forEach((text, index) => {
    const name =
      parts.antiSycSections.length === 1
        ? 'anti-sycophancy'
        : `anti-sycophancy-${index}`
    push('antisyc', name, 'product', text)
  })
  let sections = [...raw].sort((a, b) => CACHE_CLASS_ORDER[a.cacheClass] - CACHE_CLASS_ORDER[b.cacheClass])
  const violations = findSharedPrefixViolations(sections)
  if (violations.length > 0) {
    if (strictPrefixCheckActive()) assertSharedPrefixClean(sections)
    const badNames = new Set(violations.map(v => v.name))
    logForDebugging(
      `shared prompt prefix: demoted ${[...badNames].join(', ')} to session (${violations.map(v => `${v.name}: ${v.reason}`).join('; ')})`,
    )
    sections = sections
      .map(s => (badNames.has(s.name) && isSharedPrefixClass(s.cacheClass) ? { ...s, cacheClass: 'session' as const } : s))
      .sort((a, b) => CACHE_CLASS_ORDER[a.cacheClass] - CACHE_CLASS_ORDER[b.cacheClass])
  }
  return { sections, digest: digestOf(sections) }
}


type ContractRenderFamily = 'anthropic' | 'openai' | 'generic'

function sectionsFor(contract: BehaviourContract, family: ContractRenderFamily): BehaviourSection[] {
  return contract.sections.filter(
    section =>
      section.scope === 'all' ||
      (section.scope === 'anthropic-only' && family === 'anthropic') ||
      (section.scope === 'openai-only' && family === 'openai'),
  )
}

function renderContractSections(
  contract: BehaviourContract,
  family: ContractRenderFamily,
): string[] {
  return sectionsFor(contract, family).map(section => section.text)
}

export function renderAnthropicSections(contract: BehaviourContract): string[] {
  return renderContractSections(contract, 'anthropic')
}

export function renderOpenaiInstructions(contract: BehaviourContract): string {
  return renderContractSections(contract, 'openai').join('\n\n')
}

export function splitContractByPrefix(
  contract: BehaviourContract,
  family: ContractRenderFamily,
): { shared: string; session: string; turn: string } {
  const sections = sectionsFor(contract, family)
  const shared = sections.filter(section => isSharedPrefixClass(section.cacheClass)).map(section => section.text).join('\n\n')
  const session = sections.filter(section => section.cacheClass === 'session').map(section => section.text).join('\n\n')
  const turn = sections.filter(section => section.cacheClass === 'turn').map(section => section.text).join('\n\n')
  return { shared, session, turn }
}

export function renderOpenaiSystemText(contract: BehaviourContract): { shared: string; session: string; turn: string } {
  return splitContractByPrefix(contract, 'openai')
}

export function renderGenericInstructions(contract: BehaviourContract): string {
  return renderContractSections(contract, 'generic').join('\n\n')
}

export function renderGenericInstructionsByLifetime(contract: BehaviourContract): { shared: string; session: string; turn: string } {
  return splitContractByPrefix(contract, 'generic')
}


const REGISTRY_MAX = 8
const registry = new Map<string, BehaviourContract>()

function contentKey(segments: readonly string[]): string {
  const hash = createHash('sha256')
  for (const segment of segments) {
    hash.update(segment)
    hash.update('\u001e')
  }
  return hash.digest('hex')
}

export function registerComposedContract(contract: BehaviourContract): void {
  const key = contentKey(renderAnthropicSections(contract))
  registry.delete(key)
  registry.set(key, contract)
  while (registry.size > REGISTRY_MAX) {
    const oldest = registry.keys().next().value
    if (oldest === undefined) break
    registry.delete(oldest)
  }
}

function contractFromSegments(segments: readonly string[]): BehaviourContract {
  const sections: BehaviourSection[] = segments.map((text, index) => ({
    group: 'segment' as const,
    name: `segment-${index}`,
    scope: 'all' as const,
    owner: GROUP_OWNERS.segment,
    cacheClass: 'session' as const,
    text,
  }))
  return { sections, digest: digestOf(sections) }
}

export function resolveBehaviourContract(segments: readonly string[]): BehaviourContract {
  const exact = registry.get(contentKey(segments))
  if (exact) return exact
  for (let tailCount = 1; tailCount <= 2 && segments.length > tailCount; tailCount++) {
    const base = registry.get(contentKey(segments.slice(0, -tailCount)))
    if (!base) continue
    const extra: BehaviourSection[] = segments.slice(-tailCount).map(text => {
      const isGitRules = text.startsWith('gitRules:')
      return {
        group: 'context',
        name: isGitRules ? 'git-rules' : 'system-context',
        scope: 'all',
        owner: GROUP_OWNERS.context,
        cacheClass: isGitRules ? 'project' : 'session',
        text,
      }
    })
    const sections = [...base.sections, ...extra].sort((a, b) => CACHE_CLASS_ORDER[a.cacheClass] - CACHE_CLASS_ORDER[b.cacheClass])
    return { sections, digest: base.digest }
  }
  return contractFromSegments(segments)
}
