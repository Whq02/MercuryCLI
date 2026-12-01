import { z } from 'zod/v4'
import { passedOver } from '../../platform/errors/passedOver.js'

const SAVED_TAG = 'mercury-envelope'

const savedCloseNoteSchema = z
  .object({
    summary: z.string().max(2000).optional(),
    findings: z.array(z.string().max(500)).max(20).optional(),
    unresolved: z.array(z.string().max(500)).max(20).optional(),
    recommendedNextAction: z.string().max(500).optional(),
    checks: z.array(z.string().max(200)).max(20).optional(),
  })
  .strict()

type SavedCloseNote = z.infer<typeof savedCloseNoteSchema>

export function holdsSavedCloseNote(text: string): boolean {
  return text.includes(`<${SAVED_TAG}>`)
}

export function savedCloseNoteIn(text: string): { declared: SavedCloseNote | null; malformedRaw: string | null; prose: string } {
  const open = `<${SAVED_TAG}>`
  const close = `</${SAVED_TAG}>`
  const start = text.lastIndexOf(open)
  if (start === -1) return { declared: null, malformedRaw: null, prose: text }
  const end = text.indexOf(close, start)
  if (end === -1) return { declared: null, malformedRaw: null, prose: text }
  const raw = text.slice(start + open.length, end).trim()
  const prose = (text.slice(0, start) + text.slice(end + close.length)).trim()
  try {
    const parsed = savedCloseNoteSchema.safeParse(JSON.parse(raw))
    return parsed.success ? { declared: parsed.data, malformedRaw: null, prose } : { declared: null, malformedRaw: raw, prose }
  } catch (error) {
    passedOver(error)
    return { declared: null, malformedRaw: raw, prose }
  }
}
