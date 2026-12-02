import { copyeditFactSlips } from '../../check.js'
import type { CopyeditRecipe, CopyeditReply } from '../../engine.js'

const HUMANIZER_INSTRUCTION = [
  'Rewrite the text below so it reads like a person wrote it, not a language model.',
  '',
  'Reorganize it as you see fit. Vary sentence length on purpose. Cut hedging,',
  'throat-clearing, and any sentence that only announces what comes next.',
  'Prefer the concrete word over the abstract one. It is fine to sound uneven.',
  '',
  'Every fact, number, unit, date, name and quotation must survive unchanged.',
].join('\n')
const HUMANIZER_SEPARATOR = '\n\n### Rewritten:\n\n'
const HUMANIZER_CHINESE_RETRIES = 3
const GOHUMANIZE_SYSTEM = 'Rewrite the following text so that it reads as if a person wrote it: varied sentence length, concrete wording, natural rhythm, no filler transitions. Keep the meaning, the facts and the order of ideas. Return only the rewritten text.'
const GOHUMANIZE_TRIES = 3
const CJK = /[\u3400-\u9fff]/g
const EMPTY: CopyeditReply = { ok: false, sentence: 'The Copyedit engine answered with no text: run Copyedit again, or pick another engine in /copyedit.' }

const chineseCount = (text: string): number => text.match(CJK)?.length ?? 0
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []

function gramsOf(text: string, size = 5): Set<string> {
  const words = wordsOf(text)
  const grams = new Set<string>()
  for (let at = 0; at + size <= words.length; at++) grams.add(words.slice(at, at + size).join(' '))
  return grams
}

function copyShare(draft: string, result: string): number {
  const grams = gramsOf(result)
  if (grams.size === 0) return wordsOf(result).join(' ') === wordsOf(draft).join(' ') ? 1 : 0
  const source = gramsOf(draft)
  let shared = 0
  for (const gram of grams) if (source.has(gram)) shared++
  return shared / grams.size
}

export const HUMANIZER_RECIPE: CopyeditRecipe = {
  path: '/completion',
  partWords: 350,
  serverArgs: [],
  body: text => ({ prompt: HUMANIZER_INSTRUCTION + '\n\n' + text.trim() + HUMANIZER_SEPARATOR, temperature: 1.0, top_p: 0.95, top_k: 0, min_p: 0, repeat_penalty: 1.0, n_predict: 2048 }),
  read: answer => (typeof (answer as { content?: unknown } | null)?.content === 'string' ? (answer as { content: string }).content : undefined),
  async settle(draft, sample) {
    const english = chineseCount(draft) <= 3
    const inLanguage = async (): Promise<string | undefined> => {
      for (let attempt = 0; attempt <= HUMANIZER_CHINESE_RETRIES; attempt++) {
        const text = await sample()
        if (!english || chineseCount(text) <= 3) return text
      }
      return undefined
    }
    const first = await inLanguage()
    if (first === undefined) return { ok: false, sentence: 'The humanizer answered in Chinese four times in a row: run Copyedit again, or pick another engine in /copyedit.' }
    if (first === '') return EMPTY
    if (copyeditFactSlips(draft, first) === 0 && copyShare(draft, first) <= 0.5) return { ok: true, text: first }
    const second = await inLanguage()
    if (second === undefined || second === '') return { ok: true, text: first }
    const better = copyeditFactSlips(draft, second) < copyeditFactSlips(draft, first) || (copyeditFactSlips(draft, second) === copyeditFactSlips(draft, first) && copyShare(draft, second) < copyShare(draft, first))
    return { ok: true, text: better ? second : first }
  },
}

export const GOHUMANIZE_RECIPE: CopyeditRecipe = {
  path: '/v1/chat/completions',
  partWords: 300,
  serverArgs: ['--jinja'],
  body: text => ({ messages: [{ role: 'system', content: GOHUMANIZE_SYSTEM }, { role: 'user', content: text.trim() }], temperature: 0.9, top_p: 0.9, max_tokens: 600, chat_template_kwargs: { enable_thinking: false } }),
  read: answer => {
    const content = (answer as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content
    return typeof content === 'string' ? content : undefined
  },
  async settle(draft, sample) {
    let kept: { text: string; share: number } | undefined
    for (let attempt = 0; attempt < GOHUMANIZE_TRIES; attempt++) {
      const text = await sample()
      if (text === '') continue
      const share = copyShare(draft, text)
      if (kept === undefined || share < kept.share) kept = { text, share }
    }
    return kept === undefined ? EMPTY : { ok: true, text: kept.text }
  },
}
