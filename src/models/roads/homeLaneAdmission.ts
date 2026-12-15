import { isFirstPartyAnthropicBaseUrl } from '../facts/providers.js'
import { recognizeModelId, unrecognisedModelIdReason } from './idSpaces.js'
import { canonicalWireModelId } from './routeLaw.js'

export function homeLaneAdmissionRefusal(model: string): string | null {
  const firstPartyOrigin = isFirstPartyAnthropicBaseUrl()
  if (!firstPartyOrigin) return null
  const verdict = canonicalWireModelId(model)
  if (!verdict.ok) return verdict.reason
  const recognition = recognizeModelId(model)
  if (recognition.kind !== 'unrecognised') return null
  return `${unrecognisedModelIdReason(model)}. Refused before any request — the /model picker lists the live catalogues.`
}
