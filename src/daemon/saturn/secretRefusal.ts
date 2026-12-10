import { detectSecrets } from '../../platform/secrets/detectSecrets.js'

export const SATURN_ID_PATTERN = /^[0-9a-f]{8}$/
export const SATURN_SCHEDULE_CAP = 50
export const SATURN_PROMPT_CAP = 20_000
export const SATURN_TITLE_CAP = 200
export const SATURN_TITLE_SHAPE = `one line of at most ${SATURN_TITLE_CAP} characters`

export function cleanSaturnString(v: unknown, cap: number): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (s.length === 0 || s.length > cap) return null
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)) return null
  return s
}

export function saturnSecretProseRefusal(
  field: 'prompt' | 'opening' | 'title',
  text: string,
): string | null {
  if (detectSecrets(text).length === 0) return null
  const where =
    field === 'title'
      ? 'it is persisted with the schedule and painted on its rows'
      : 'it is persisted with the schedule and re-fed when it fires'
  return `the ${field} appears to contain a secret (${where}) — keep credentials in the environment or keychain, and retry without them`
}

export function cleanSaturnTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null
  return cleanSaturnString(v.replace(/\s+/g, ' '), SATURN_TITLE_CAP)
}

export function saturnTitleRefusal(raw: unknown): string | null {
  const title = cleanSaturnTitle(raw)
  if (title === null) return `title must be ${SATURN_TITLE_SHAPE}`
  return saturnSecretProseRefusal('title', title)
}
