import { signInOf } from './list.js'
import { signInFetch } from './reach.js'
import { freshSignIn } from './refresh.js'
import { scrubber } from './scrub.js'
import type { Login, SignIn } from './signIn.js'
import { standingSignIn } from './store.js'

interface SignInFeed {
  login: Login
  source: 'env' | 'stored'
  fetch: typeof fetch
  clean(words: string): string
}

function feeding(named: string | SignIn): SignIn | undefined {
  const signIn = typeof named === 'string' ? signInOf(named) : named
  return signIn?.feeds === undefined ? undefined : signIn
}

export function signInFeedStands(named: string | SignIn): 'env' | 'stored' | undefined {
  const signIn = feeding(named)
  if (signIn === undefined) return undefined
  const standing = standingSignIn(signIn)
  return standing.state === 'signed-in' ? standing.source : undefined
}

export async function signInFeed(named: string | SignIn, signal: AbortSignal): Promise<SignInFeed | undefined> {
  const signIn = feeding(named)
  if (signIn === undefined) return undefined
  const fresh = await freshSignIn(signIn, { signal })
  if ('refusal' in fresh) return undefined
  const secrets = scrubber()
  secrets.holdLogin(fresh.login)
  const guarded = signInFetch(signIn, () => fresh.login.fields ?? {})
  return {
    login: fresh.login,
    source: fresh.source,
    fetch: ((input: string | URL | Request, init?: RequestInit) => guarded(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal })) as typeof fetch,
    clean: secrets.clean,
  }
}
