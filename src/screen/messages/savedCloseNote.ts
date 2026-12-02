import { z } from 'zod/v4'
import { passedOver } from '../../platform/errors/passedOver.js'
import { sliceHeadAtGrapheme } from '../../platform/text/textSegments.js'

const SAVED_TAG = 'mercury-envelope'
const DRAWN_OPEN = `<${SAVED_TAG} drawn>`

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

const anyNumberOf = (entries: typeof savedCloseNoteSchema.shape.findings) => z.array(entries.unwrap().element).optional()

const drawnCloseNoteSchema = z
  .object({
    ...savedCloseNoteSchema.shape,
    findings: anyNumberOf(savedCloseNoteSchema.shape.findings),
    unresolved: anyNumberOf(savedCloseNoteSchema.shape.unresolved),
    checks: anyNumberOf(savedCloseNoteSchema.shape.checks),
  })
  .strict()

const cutTo = (bound: z.ZodString, text: string): string => {
  const most = bound.maxLength
  return most === null || text.length <= most ? text : `${sliceHeadAtGrapheme(text, most - 1)}…`
}

export function savedCloseNoteOf(note: Required<SavedCloseNote>): string {
  const bounds = savedCloseNoteSchema.shape
  const json = JSON.stringify({
    summary: cutTo(bounds.summary.unwrap(), note.summary),
    findings: note.findings.map(entry => cutTo(bounds.findings.unwrap().element, entry)),
    unresolved: note.unresolved.map(entry => cutTo(bounds.unresolved.unwrap().element, entry)),
    recommendedNextAction: cutTo(bounds.recommendedNextAction.unwrap(), note.recommendedNextAction),
    checks: note.checks.map(entry => cutTo(bounds.checks.unwrap().element, entry)),
  })
  return `${DRAWN_OPEN}${json.replaceAll(`<${SAVED_TAG}`, `\\u003c${SAVED_TAG}`).replaceAll(`</${SAVED_TAG}`, `\\u003c/${SAVED_TAG}`)}</${SAVED_TAG}>`
}

export function holdsSavedCloseNote(text: string): boolean {
  return text.includes(`<${SAVED_TAG}>`) || text.includes(DRAWN_OPEN)
}

export function savedCloseNoteIn(text: string): { declared: SavedCloseNote | null; malformedRaw: string | null; prose: string } {
  const drawn = text.lastIndexOf(DRAWN_OPEN) > text.lastIndexOf(`<${SAVED_TAG}>`)
  const open = drawn ? DRAWN_OPEN : `<${SAVED_TAG}>`
  const close = `</${SAVED_TAG}>`
  const start = text.lastIndexOf(open)
  if (start === -1) return { declared: null, malformedRaw: null, prose: text }
  const end = text.indexOf(close, start)
  if (end === -1) return { declared: null, malformedRaw: null, prose: text }
  const raw = text.slice(start + open.length, end).trim()
  const prose = (text.slice(0, start) + text.slice(end + close.length)).trim()
  try {
    const parsed = (drawn ? drawnCloseNoteSchema : savedCloseNoteSchema).safeParse(JSON.parse(raw))
    return parsed.success ? { declared: parsed.data, malformedRaw: null, prose } : { declared: null, malformedRaw: raw, prose }
  } catch (error) {
    passedOver(error)
    return { declared: null, malformedRaw: raw, prose }
  }
}
