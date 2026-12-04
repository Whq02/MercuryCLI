import { isModelRow, type PickerRow } from './modelPickerGroups.js'

const EFFORT_SUFFIX_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type EffortSuffixLevel = (typeof EFFORT_SUFFIX_ORDER)[number]

const EFFORT_LABELS: Readonly<Record<EffortSuffixLevel, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

const EFFORT_SYNONYMS: Readonly<Record<string, EffortSuffixLevel>> = {
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  'x-high': 'xhigh',
  'extra high': 'xhigh',
  'extra-high': 'xhigh',
  max: 'max',
}

const CARRIER_PREFIX_RE = /^(?:google|openrouter|nous|orcarouter|melious|groq|cerebras|fireworks|zen|together|local|hf|devin|bedrock|models)\//i
const COMPAT_PREFIX_RE = /^compat\/[^/]+\//i
const FIREWORKS_ACCOUNTS_RE = /^accounts\/[^/]+\/(?:models|routers)\//i
const CONTEXT_TAG_RE = /\[(?:[0-9]+m|served)\]$/gi
const TIERED_EFFORT_RE = /^(.*)-tiered-(low|medium|high|xhigh|max)$/i
const EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh|max)$/i
const TIERED_ONLY_RE = /^(.*)-tiered$/i
const SONAR_SUFFIX_RE = /^(.*)-sonar$/i
const EFFORT_PAREN_RE = /\s*\((low|medium|med|high|xhigh|x-high|extra high|extra-high|max)\)\s*$/i

const BRAND_WORDS: Readonly<Record<string, string>> = {
  ai: 'AI',
  awq: 'AWQ',
  deepseek: 'DeepSeek',
  fp4: 'FP4',
  fp8: 'FP8',
  gguf: 'GGUF',
  glm: 'GLM',
  gpt: 'GPT',
  it: 'IT',
  llm: 'LLM',
  minimax: 'MiniMax',
  moe: 'MoE',
  nvfp4: 'NVFP4',
  ocr: 'OCR',
  openai: 'OpenAI',
  oss: 'OSS',
  qvq: 'QvQ',
  qwen: 'Qwen',
  qwq: 'QwQ',
  swe: 'SWE',
  tts: 'TTS',
  vl: 'VL',
  xai: 'xAI',
}

function effortSuffixLabel(level: string): string {
  const key = EFFORT_SYNONYMS[level.trim().toLowerCase()]
  return key ? EFFORT_LABELS[key] : level.trim()
}

function stripModelCarrierPrefix(id: string): string {
  let s = id.trim().replace(CONTEXT_TAG_RE, '')
  s = s.replace(COMPAT_PREFIX_RE, '')
  while (CARRIER_PREFIX_RE.test(s)) s = s.replace(CARRIER_PREFIX_RE, '')
  s = s.replace(FIREWORKS_ACCOUNTS_RE, '')
  return s
}

type ModelVariantSuffix = {
  base: string
  kind: 'effort' | 'tiered-effort' | 'tiered' | 'sonar'
  effort?: EffortSuffixLevel
}

function parseModelVariantSuffix(id: string): ModelVariantSuffix | undefined {
  const bare = stripModelCarrierPrefix(id).replace(/:[^/]+$/, '')
  const tieredEffort = TIERED_EFFORT_RE.exec(bare)
  if (tieredEffort) {
    return { base: tieredEffort[1]!, kind: 'tiered-effort', effort: tieredEffort[2]!.toLowerCase() as EffortSuffixLevel }
  }
  const effort = EFFORT_SUFFIX_RE.exec(bare)
  if (effort) {
    return { base: effort[1]!, kind: 'effort', effort: effort[2]!.toLowerCase() as EffortSuffixLevel }
  }
  const tiered = TIERED_ONLY_RE.exec(bare)
  if (tiered) return { base: tiered[1]!, kind: 'tiered' }
  const sonar = SONAR_SUFFIX_RE.exec(bare)
  if (sonar) return { base: sonar[1]!, kind: 'sonar' }
  return undefined
}

function isRawIdLike(id: string, candidate: string): boolean {
  const clean = candidate.trim()
  if (clean === '') return true
  const raw = id.trim()
  const untagged = raw.replace(CONTEXT_TAG_RE, '')
  const bare = stripModelCarrierPrefix(id)
  if (clean === raw || clean === untagged || clean === bare) return true
  if (clean.includes('/') && untagged.endsWith(`/${clean}`)) return true
  if (/\s/.test(clean)) return false
  const tail = bare.includes('/') ? bare.slice(bare.lastIndexOf('/') + 1) : bare
  return clean === tail && /[-_/]/.test(clean)
}

function normalizeEffortParenthetical(name: string): string {
  return name.replace(EFFORT_PAREN_RE, (_m, word: string) => ` (${effortSuffixLabel(word)})`)
}

function applyVariantQualifiers(id: string, name: string): string {
  const variant = parseModelVariantSuffix(id)
  if (!variant) return name
  let out = normalizeEffortParenthetical(name)
  if (variant.kind === 'tiered-effort' && variant.effort) {
    const label = EFFORT_LABELS[variant.effort]
    if (!/\btiered\b/i.test(out)) {
      out = EFFORT_PAREN_RE.test(out)
        ? out.replace(EFFORT_PAREN_RE, ` Tiered (${label})`)
        : `${out} Tiered (${label})`
    } else if (!EFFORT_PAREN_RE.test(out)) {
      out = `${out} (${label})`
    }
    return out
  }
  if (variant.kind === 'tiered' && !/\btiered\b/i.test(out)) return `${out} Tiered`
  if (variant.kind === 'sonar' && !/\bsonar\b/i.test(out)) return `${out} Sonar`
  if (variant.kind === 'effort' && variant.effort) {
    const label = EFFORT_LABELS[variant.effort]
    if (!EFFORT_PAREN_RE.test(out) && !new RegExp(`\\b${label}\\b`, 'i').test(out)) {
      out = `${out} (${label})`
    }
  }
  return out
}

function formatToken(token: string): string {
  if (token === '') return ''
  const lower = token.toLowerCase()
  const brand = BRAND_WORDS[lower]
  if (brand !== undefined) return brand
  if (/^o[0-9]+[a-z0-9.]*$/i.test(token)) return `o${token.slice(1).toLowerCase()}`
  if (/^[0-9]+(?:\.[0-9]+)?[bkmgt]$/i.test(token)) return token.toUpperCase()
  if (/^[vkrma][0-9]+(?:\.[0-9]+)?$/i.test(token)) return token.toUpperCase()
  if (/^qwen[0-9]/i.test(token)) return `Qwen${token.slice(4)}`
  if (/^[0-9]+(?:\.[0-9]+)?[a-z]?$/i.test(token)) return token
  return token.charAt(0).toUpperCase() + token.slice(1)
}

function formatBaseSlug(rawBase: string): string {
  let base = rawBase.replace(/(\d)p(\d)/gi, '$1.$2')
  base = base.replace(/^(claude-(?:opus|sonnet|haiku|fable|mythos))-(\d+)-(\d+)(?=-|$)/i, '$1-$2.$3')
  const rawTokens = base.split(/[-_]+/).filter(Boolean)
  const words: string[] = []
  for (let idx = 0; idx < rawTokens.length; idx++) {
    const cur = rawTokens[idx]!
    const next = rawTokens[idx + 1]
    if (cur.toLowerCase() === 'flash' && next?.toLowerCase() === 'lite' && rawTokens[0]?.toLowerCase() === 'gemini') {
      words.push('Flash-Lite')
      idx++
      continue
    }
    if ((cur.toLowerCase() === 'gpt' || cur.toLowerCase() === 'glm') && next !== undefined && /^[0-9]/.test(next)) {
      words.push(`${cur.toUpperCase()}-${next}`)
      idx++
      continue
    }
    words.push(formatToken(cur))
  }
  return words.join(' ')
}

function formatModelSlug(bare: string): string {
  const colonIdx = bare.indexOf(':')
  const main = colonIdx >= 0 ? bare.slice(0, colonIdx) : bare
  const flavor = colonIdx >= 0 ? bare.slice(colonIdx + 1).trim() : ''
  const modelPart = main.includes('/') ? main.slice(main.lastIndexOf('/') + 1) : main
  const variant = parseModelVariantSuffix(modelPart)
  const baseText = formatBaseSlug(variant ? variant.base : modelPart)
  let out = baseText
  if (variant?.kind === 'tiered-effort' && variant.effort) {
    out = `${baseText} Tiered (${EFFORT_LABELS[variant.effort]})`
  } else if (variant?.kind === 'effort' && variant.effort) {
    out = `${baseText} (${EFFORT_LABELS[variant.effort]})`
  } else if (variant?.kind === 'tiered') {
    out = `${baseText} Tiered`
  } else if (variant?.kind === 'sonar') {
    out = `${baseText} Sonar`
  }
  if (flavor !== '') {
    out = `${out} (${formatBaseSlug(flavor)})`
  }
  return out.trim()
}

export function deriveLiveModelName(id: string, providerDisplayName?: string): string {
  const trimmedId = id.trim()
  if (providerDisplayName !== undefined && !isRawIdLike(trimmedId, providerDisplayName)) {
    const qualified = applyVariantQualifiers(trimmedId, providerDisplayName.trim())
    if (qualified.trim() !== '' && qualified.trim() !== trimmedId) return qualified
  }
  const derived = formatModelSlug(stripModelCarrierPrefix(trimmedId))
  if (derived !== '' && derived !== trimmedId) return derived
  return `Model ${trimmedId}`
}

export function providerDisplayNameFromOption(opt: {
  value: string
  label: string
  descriptionForModel?: string
}): string | undefined {
  if (!isRawIdLike(opt.value, opt.label)) return opt.label.trim()
  const desc = opt.descriptionForModel
  if (!desc) return undefined
  const vendorNamed = /the vendor names it "([^"]+)"/.exec(desc)?.[1]?.trim()
  if (vendorNamed && !isRawIdLike(opt.value, vendorNamed)) return vendorNamed
  const candidates = [opt.value.trim(), stripModelCarrierPrefix(opt.value)]
  for (const id of candidates) {
    const marker = ` (${id})`
    const at = desc.indexOf(marker)
    if (at > 0) {
      const head = desc.slice(0, at).trim()
      if (!head.includes('\n') && !isRawIdLike(opt.value, head)) return head
    }
  }
  return undefined
}

function variantSortRank(id: string): { base: string; rank: number } | undefined {
  const bare = stripModelCarrierPrefix(id).toLowerCase()
  const variant = parseModelVariantSuffix(bare)
  if (!variant) return undefined
  const effortIdx = variant.effort ? EFFORT_SUFFIX_ORDER.indexOf(variant.effort) : -1
  if (variant.kind === 'effort') return { base: variant.base.toLowerCase(), rank: 1 + effortIdx }
  if (variant.kind === 'tiered') return { base: variant.base.toLowerCase(), rank: 10 }
  if (variant.kind === 'tiered-effort') return { base: variant.base.toLowerCase(), rank: 11 + effortIdx }
  return { base: variant.base.toLowerCase(), rank: 20 }
}

function orderVariantSiblings<T extends PickerRow>(rows: T[], namedByTheUser: (id: string) => boolean): T[] {
  const groupsByBase = new Map<string, number[]>()
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (!isModelRow(row) || namedByTheUser(row.id)) continue
    const info = variantSortRank(row.id)
    if (!info) continue
    const list = groupsByBase.get(info.base) ?? []
    list.push(i)
    groupsByBase.set(info.base, list)
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (!isModelRow(row) || namedByTheUser(row.id)) continue
    const bare = stripModelCarrierPrefix(row.id).toLowerCase()
    if (groupsByBase.has(bare) && !variantSortRank(row.id)) {
      groupsByBase.get(bare)!.push(i)
    }
  }
  const multiBases = new Map<string, T[]>()
  const claimed = new Set<number>()
  const anchorAt = new Map<number, string>()
  for (const [base, indices] of groupsByBase) {
    if (indices.length < 2) continue
    indices.sort((a, b) => a - b)
    anchorAt.set(indices[0]!, base)
    for (const idx of indices) claimed.add(idx)
    const sorted = indices
      .map(idx => ({ row: rows[idx]!, idx, rank: variantSortRank(rows[idx]!.id)?.rank ?? 0 }))
      .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
      .map(item => item.row)
    multiBases.set(base, sorted)
  }
  if (multiBases.size === 0) return rows
  const out: T[] = []
  for (let i = 0; i < rows.length; i++) {
    const anchor = anchorAt.get(i)
    if (anchor !== undefined) {
      out.push(...multiBases.get(anchor)!)
      continue
    }
    if (claimed.has(i)) continue
    out.push(rows[i]!)
  }
  return out
}

function distinguishingTag(id: string, peers: readonly string[]): string {
  const bare = stripModelCarrierPrefix(id)
  const peerBares = peers.map(stripModelCarrierPrefix)
  const slashIdx = bare.indexOf('/')
  if (slashIdx > 0) {
    const org = bare.slice(0, slashIdx)
    const orgs = new Set(peerBares.map(p => (p.includes('/') ? p.slice(0, p.indexOf('/')) : '')))
    if (orgs.size === peers.length && org !== '') return org
  }
  const tokens = bare.split(/[-_/:]+/).filter(Boolean)
  const peerTokenSets = peerBares.map(p => new Set(p.toLowerCase().split(/[-_/:]+/).filter(Boolean)))
  const uniqueTokens = tokens.filter(token => !peerTokenSets.every(set => set.has(token.toLowerCase())))
  if (uniqueTokens.length > 0) return uniqueTokens.join('-')
  return bare
}

function disambiguateBucket<T extends PickerRow>(rows: T[], namedByTheUser: (id: string) => boolean): T[] {
  const out = rows.map(row => ({ ...row }))
  const byName = new Map<string, number[]>()
  for (let i = 0; i < out.length; i++) {
    const row = out[i]!
    if (!isModelRow(row) || namedByTheUser(row.id)) continue
    const key = row.name.trim().toLowerCase()
    const list = byName.get(key) ?? []
    list.push(i)
    byName.set(key, list)
  }
  for (const indices of byName.values()) {
    if (indices.length < 2) continue
    const distinctIds = new Set(indices.map(idx => out[idx]!.id.toLowerCase()))
    if (distinctIds.size < 2) continue
    for (const idx of indices) {
      out[idx] = { ...out[idx]!, name: deriveLiveModelName(out[idx]!.id) }
    }
    const stillTied = new Map<string, number[]>()
    for (const idx of indices) {
      const key = out[idx]!.name.trim().toLowerCase()
      const list = stillTied.get(key) ?? []
      list.push(idx)
      stillTied.set(key, list)
    }
    for (const tied of stillTied.values()) {
      if (tied.length < 2) continue
      const peerIds = tied.map(idx => out[idx]!.id)
      const proposed = tied.map(idx => `${out[idx]!.name} (${distinguishingTag(out[idx]!.id, peerIds)})`)
      const unique = new Set(proposed.map(name => name.toLowerCase())).size === tied.length
      for (let k = 0; k < tied.length; k++) {
        const idx = tied[k]!
        const candidate = unique ? proposed[k]! : `${out[idx]!.name} [${stripModelCarrierPrefix(out[idx]!.id)}]`
        out[idx] = { ...out[idx]!, name: candidate !== out[idx]!.id ? candidate : `${candidate} (variant)` }
      }
    }
  }
  return out
}

export function normalizePickerRows<T extends PickerRow>(rows: readonly T[], namedByTheUser: (id: string) => boolean): T[] {
  const named = rows.map(row => (isModelRow(row) && !namedByTheUser(row.id) ? { ...row, name: deriveLiveModelName(row.id, row.name) } : row))
  const buckets = new Map<string, number[]>()
  for (let i = 0; i < named.length; i++) {
    const row = named[i]!
    const key = `${row.group}\0${row.door ?? ''}`
    const list = buckets.get(key) ?? []
    list.push(i)
    buckets.set(key, list)
  }
  const result = [...named]
  for (const indices of buckets.values()) {
    const slice = indices.map(idx => result[idx]!)
    const normalized = disambiguateBucket(orderVariantSiblings(slice, namedByTheUser), namedByTheUser)
    for (let k = 0; k < indices.length; k++) {
      result[indices[k]!] = normalized[k]!
    }
  }
  return result
}
