import { readFileSync } from 'node:fs'
import { parse as parseJson, type ParseError } from 'jsonc-parser'
import { isENOENT } from '../../platform/errors/errors.js'
import { toTildePath } from '../../platform/files/path.js'
import { getGlobalConfig } from '../../platform/settings/config.js'

export type CopyeditVoicePair = { bland: string; words: string }
export type CopyeditVoice = { path: string; pairs: CopyeditVoicePair[] }

export const COPYEDIT_VOICE_SHAPE = 'A voice file is JSON with a "pairs" list, each pair holding "bland", a plain version of a paragraph, and one more field with your own words for it.'

export function readCopyeditVoice(path: string): CopyeditVoice | { error: string } {
  const shown = toTildePath(path)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return { error: isENOENT(error) ? `${shown} does not exist` : `${shown} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'an error with no code'})` }
  }
  const errors: ParseError[] = []
  const raw: unknown = parseJson(text, errors, { disallowComments: true, allowTrailingComma: false })
  if (errors.length > 0) {
    const before = text.slice(0, errors[0]!.offset).split('\n')
    return { error: `${shown} is not valid JSON at line ${before.length}, column ${before.at(-1)!.length + 1}` }
  }
  const pairs = (raw as { pairs?: unknown } | null)?.pairs
  if (!Array.isArray(pairs) || pairs.length === 0) return { error: `${shown} has no "pairs" list` }
  const read: CopyeditVoicePair[] = []
  for (const [at, pair] of pairs.entries()) {
    const fields = pair !== null && typeof pair === 'object' ? Object.entries(pair as Record<string, unknown>).filter((field): field is [string, string] => typeof field[1] === 'string' && field[1].trim() !== '') : []
    const bland = fields.find(([key]) => key === 'bland')?.[1]
    const own = fields.filter(([key]) => key !== 'bland')
    if (bland === undefined || own.length !== 1) return { error: `pair ${at + 1} of ${shown} does not hold "bland" and one more field with your own words` }
    read.push({ bland: bland.trim(), words: own[0]![1].trim() })
  }
  return { path, pairs: read }
}

export function copyeditVoiceOfUser(): CopyeditVoice | { error: string } | undefined {
  const path = getGlobalConfig().copyeditVoice
  return path === undefined || path === '' ? undefined : readCopyeditVoice(path)
}

export function copyeditVoiceWords(voice: CopyeditVoice | { error: string } | undefined): string | undefined {
  if (voice === undefined) return undefined
  if ('error' in voice) return `The voice cannot be read: ${voice.error}. /copyedit voice <file> sets another, and /copyedit voice off clears it.`
  return `Voice: ${toTildePath(voice.path)}, ${voice.pairs.length} example${voice.pairs.length === 1 ? '' : 's'}.`
}
