import { createKnownSecretRedactor, isSecretEnvName } from '../../../platform/secrets/redactSecrets.js'

const SHORTEST_CREDENTIAL = 8

type CredentialStrike = { hear(headers: Headers): void; clean(text: string): string }

export function credentialStrike(): CredentialStrike {
  const held = new Set<string>()
  let redact = (text: string): string => text
  const hold = (value: string): void => {
    if (value.length < SHORTEST_CREDENTIAL || held.has(value)) return
    held.add(value)
    redact = createKnownSecretRedactor([...held])
  }
  return {
    hear: headers => {
      for (const [name, value] of headers) {
        if (!isSecretEnvName(name) && !/auth|cookie/i.test(name)) continue
        hold(value)
        for (const word of value.split(/\s+/)) hold(word)
      }
    },
    clean: text => redact(text),
  }
}
