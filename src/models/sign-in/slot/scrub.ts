import { createSecretRedactor } from '../../../platform/secrets/redactSecrets.js'
import type { Login } from './signIn.js'

const SHORTEST_SECRET = 4

export interface Scrubber {
  hold(value: string | undefined): void
  holdLogin(login: Login): void
  clean(words: string): string
}

export function loginSecrets(login: Login): string[] {
  return [login.accessToken, login.refreshToken ?? '', ...Object.values(login.secrets ?? {})].filter(value => value.length >= SHORTEST_SECRET)
}

export function scrubber(): Scrubber {
  const held = new Set<string>()
  const hold = (value: string | undefined): void => {
    if (value !== undefined && value.length >= SHORTEST_SECRET) held.add(value)
  }
  return {
    hold,
    holdLogin: login => loginSecrets(login).forEach(hold),
    clean: words => createSecretRedactor([...held])(words),
  }
}
