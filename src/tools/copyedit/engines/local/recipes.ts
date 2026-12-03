import { copyeditFactSlips } from '../../check.js'
import type { CopyeditRecipe, CopyeditReply } from '../../engine.js'

const HUMANIZER_INSTRUCTION = `Rewrite the text below so it reads like a person wrote it, not a language model.

Reorganize it as you see fit. Vary sentence length on purpose. Cut hedging,
throat-clearing, and any sentence that only announces what comes next.
Prefer the concrete word over the abstract one. It is fine to sound uneven.

Every fact, number, unit, date, name and quotation must survive unchanged.`
const HUMANIZER_SEPARATOR = '\n\n### Rewritten:\n\n'
const HUMANIZER_SCRIPT_RETRIES = 3
const HUMANIZER_LENGTH_RATIO = 2
const HUMANIZER_LENGTH_FLOOR = 32
const HUMANIZER_LENGTH_CEILING = 2048
const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/gu
const EMPTY: CopyeditReply = { ok: false, sentence: 'The Copyedit engine answered with no text: run Copyedit again, or pick another engine in /copyedit.' }
const RAN_ON = 'Copyedit returned this as written: two answers in a row ran on well past the length of the draft and were thrown away. Run Copyedit on it again, or leave it as it is.'

type Drawn = { kind: 'text'; text: string } | { kind: 'ran on' } | { kind: 'other script' }

const otherScriptCount = (text: string): number => text.match(OTHER_SCRIPT)?.length ?? 0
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
  body: (text, tokens) => ({ prompt: HUMANIZER_INSTRUCTION + '\n\n' + text.trim() + HUMANIZER_SEPARATOR, temperature: 1.0, top_p: 0.95, top_k: 0, min_p: 0, repeat_penalty: 1.0, n_predict: Math.min(HUMANIZER_LENGTH_CEILING, Math.max(HUMANIZER_LENGTH_FLOOR, Math.ceil(HUMANIZER_LENGTH_RATIO * tokens))) }),
  read: answer => {
    const reply = answer as { content?: unknown; stop_type?: unknown } | null
    return typeof reply?.content === 'string' ? { text: reply.content, capped: reply.stop_type === 'limit' } : undefined
  },
  async settle(draft, sample) {
    const latin = otherScriptCount(draft) <= 3
    let ranOn = 0
    const draw = async (): Promise<Drawn> => {
      for (let attempt = 0; attempt <= HUMANIZER_SCRIPT_RETRIES; ) {
        const answer = await sample()
        if (answer.capped) {
          if (++ranOn >= 2) return { kind: 'ran on' }
          continue
        }
        if (!latin || otherScriptCount(answer.text) <= 3) return { kind: 'text', text: answer.text }
        attempt++
      }
      return { kind: 'other script' }
    }
    const drawn = await draw()
    if (drawn.kind === 'ran on') return { ok: true, text: draft, asWritten: RAN_ON }
    if (drawn.kind === 'other script') return { ok: false, sentence: 'The humanizer answered in another language four times in a row: run Copyedit again, or pick another engine in /copyedit.' }
    const first = drawn.text
    if (first === '') return EMPTY
    if (copyeditFactSlips(draft, first) === 0 && copyShare(draft, first) <= 0.5) return { ok: true, text: first }
    const next = await draw()
    const second = next.kind === 'text' ? next.text : ''
    if (second === '') return { ok: true, text: first }
    const better = copyeditFactSlips(draft, second) < copyeditFactSlips(draft, first) || (copyeditFactSlips(draft, second) === copyeditFactSlips(draft, first) && copyShare(draft, second) < copyShare(draft, first))
    return { ok: true, text: better ? second : first }
  },
}
