import { getSessionId } from './process-state/processState.js'
import { generateWordSlug } from './words.js'


const slugBySession = new Map<string, string>()

export function getPlanSlug(): string {
  const sessionId = getSessionId()
  const cached = slugBySession.get(sessionId)
  if (cached) return cached
  const slug = generateWordSlug()
  slugBySession.set(sessionId, slug)
  return slug
}
