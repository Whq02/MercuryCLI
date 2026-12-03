import type { CopyeditRecipe } from '../../engine.js'
import type { CopyeditVoicePair } from '../../voice.js'

const HUMANIZER_INSTRUCTION = `Rewrite the text below so it reads like a person wrote it, not a language model.

Reorganize it as you see fit. Vary sentence length on purpose. Cut hedging,
throat-clearing, and any sentence that only announces what comes next.
Prefer the concrete word over the abstract one. It is fine to sound uneven.

Every fact, number, unit, date, name and quotation must survive unchanged.`
const HUMANIZER_SEPARATOR = '\n\n### Rewritten:\n\n'
const HUMANIZER_LENGTH_RATIO = 2
const HUMANIZER_LENGTH_FLOOR = 32
const HUMANIZER_LENGTH_CEILING = 2048
const HUMANIZER_VOICE_TEMPERATURE = 0.6
const HUMANIZER_VOICE_STOPS = ['\n\n\nRewrite the text below', 'Rewrite the text below so it reads', '### Rewritten:']
const HUMANIZER_BETWEEN_EXAMPLES = '\n\n\n'

const shotsOf = (voice: readonly CopyeditVoicePair[]): string => voice.map(pair => HUMANIZER_INSTRUCTION + '\n\n' + pair.bland + HUMANIZER_SEPARATOR + pair.words + HUMANIZER_BETWEEN_EXAMPLES).join('')

export const HUMANIZER_RECIPE: CopyeditRecipe = {
  path: '/completion',
  partWords: 350,
  instruction: HUMANIZER_INSTRUCTION,
  body(text, tokens, voice) {
    const card = { prompt: HUMANIZER_INSTRUCTION + '\n\n' + text.trim() + HUMANIZER_SEPARATOR, temperature: 1.0, top_p: 0.95, top_k: 0, min_p: 0, repeat_penalty: 1.0, n_predict: Math.min(HUMANIZER_LENGTH_CEILING, Math.max(HUMANIZER_LENGTH_FLOOR, Math.ceil(HUMANIZER_LENGTH_RATIO * tokens))) }
    return voice === undefined || voice.length === 0 ? card : { ...card, prompt: shotsOf(voice) + card.prompt, temperature: HUMANIZER_VOICE_TEMPERATURE, stop: HUMANIZER_VOICE_STOPS }
  },
  examples: shotsOf,
  read: answer => {
    const reply = answer as { content?: unknown; stop_type?: unknown } | null
    return typeof reply?.content === 'string' ? { text: reply.content, capped: reply.stop_type === 'limit' } : undefined
  },
}
