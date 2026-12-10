import { detectSecrets } from '../../platform/secrets/detectSecrets.js'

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
