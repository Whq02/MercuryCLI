import { GLYPH } from '../../screen/theme/glyphs.js'

type DeprecationEntry = {
  match: string
  name: string
  date: string | null
  replacement?: string
}

const DEPRECATION_TABLE: DeprecationEntry[] = [
  {
    match: 'claude-3-opus',
    name: 'Claude 3 Opus',
    date: 'January 5, 2026',
  },
  {
    match: 'claude-3-7-sonnet',
    name: 'Claude 3.7 Sonnet',
    date: 'February 19, 2026',
  },
  {
    match: 'claude-3-5-haiku',
    name: 'Claude 3.5 Haiku',
    date: 'February 19, 2026',
  },
  {
    match: 'claude-opus-4-20250514',
    name: 'Claude Opus 4',
    date: 'June 15, 2026',
  },
  {
    match: 'claude-sonnet-4-20250514',
    name: 'Claude Sonnet 4',
    date: 'June 15, 2026',
  },
  {
    match: 'claude-opus-4-1',
    name: 'Claude Opus 4.1',
    date: 'August 5, 2026',
  },
  {
    match: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    date: 'November 30, 2026',
  },
  {
    match: 'claude-3-5-sonnet',
    name: 'Claude 3.5 Sonnet',
    date: 'October 28, 2025',
  },
  {
    match: 'claude-3-haiku',
    name: 'Claude 3 Haiku',
    date: 'April 20, 2026',
  },
  {
    match: 'claude-opus-4-5',
    name: 'Claude Opus 4.5',
    date: 'January 22, 2027',
  },
]

function findDeprecation(id: string): { entry: DeprecationEntry; date: string | null } | null {
  if (!id) return null
  const lowered = id.toLowerCase()
  for (const entry of DEPRECATION_TABLE) {
    if (!lowered.includes(entry.match)) continue
    const date = entry.date
    if (date === null && entry.replacement === undefined) continue
    return { entry, date }
  }
  return null
}

function isDateInPast(date: string): boolean {
  const parsed = Date.parse(date)
  if (Number.isNaN(parsed)) return false
  return parsed < Date.now()
}

const WARNING_MARKER = GLYPH.warn

export function getModelDeprecationWarning(id: string | null | undefined): string | null {
  if (!id) return null
  const found = findDeprecation(id)
  if (found === null) return null
  if (found.entry.replacement !== undefined) {
    return `${WARNING_MARKER} ${found.entry.name} has been superseded; it now runs as ${found.entry.replacement}.`
  }
  const date = found.date as string
  const tense = isDateInPast(date) ? 'was retired' : 'will be retired'
  return `${WARNING_MARKER} ${found.entry.name} ${tense} on ${date}. Switch to a newer model.`
}
