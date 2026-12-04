import { errorMessage } from '../../../platform/errors/errors.js'
import { lockedRefresh } from '../lifecycle/lockedRefresh.js'
import { signInRenewals } from './renewals.js'
import { signInIo } from './io.js'
import { scrubber } from './scrub.js'
import { SignInEnded, type Login, type SignIn } from './signIn.js'
import { loginOf, signInStorePath, standingSignIn, storedSignIn, writeSignIn } from './store.js'

const REFRESH_SKEW_MS = 120_000
const EXCHANGE_DEADLINE_MS = 15_000

type Pair = Login & { refreshToken: string }

export type FreshSignIn = { login: Login; source: 'stored' | 'env'; trouble?: string } | { refusal: string }

export function signInDoor(id: string): string {
  return `/logins compat/${id}`
}

export function absentWords(signIn: Pick<SignIn, 'id' | 'label'>): string {
  return `${signIn.label} is not signed in: ${signInDoor(signIn.id)} signs in.`
}

export function endedWords(signIn: Pick<SignIn, 'id' | 'label'>, reason?: string): string {
  return `${signIn.label} ended this sign-in${reason ? ` (${reason})` : ''}: ${signInDoor(signIn.id)} signs in again.`
}

function pairOf(login: Login): Pair {
  return { ...login, refreshToken: login.refreshToken ?? login.accessToken }
}

function loginOfPair(pair: Pair): Login {
  if (pair.refreshToken !== pair.accessToken) return pair
  const { refreshToken: _standsForTheAccessToken, ...login } = pair
  return login
}

const renew = lockedRefresh<Pair>()

export async function freshSignIn(signIn: SignIn, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<FreshSignIn> {
  const standing = standingSignIn(signIn)
  if (standing.state === 'absent') return { refusal: absentWords(signIn) }
  if (standing.state === 'ended') return { refusal: endedWords(signIn) }
  const exchange = signIn.refresh
  if (standing.source === 'env' || exchange === undefined) return { login: standing.login, source: standing.source }
  const secrets = scrubber()
  const answer = await renew({
    path: signInStorePath(signIn.id),
    exchangeDeadlineMs: EXCHANGE_DEADLINE_MS,
    refreshLockFile: 'stale-by-holder',
    ...(opts.force === true ? { force: true } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    read: () => {
      const stored = storedSignIn(signIn.id)
      return stored === undefined ? undefined : pairOf(stored.login)
    },
    write: pair => writeSignIn(signIn.id, loginOfPair(pair)),
    fresh: pair => pair.expiresAtMs === undefined || pair.expiresAtMs > Date.now() + REFRESH_SKEW_MS,
    exchange: async old => {
      const before = loginOfPair(old)
      secrets.holdLogin(before)
      const io = signInIo(signIn, { fields: () => before.fields ?? {}, hold: secrets.hold, ...(opts.signal !== undefined ? { signal: opts.signal } : {}) })
      try {
        const renewed = loginOf(await exchange(before, io, signInRenewals({ label: signIn.label, io })))
        if (renewed === undefined) throw new Error(`${signIn.label} answered with no token`)
        secrets.holdLogin(renewed)
        return { state: 'refreshed', pair: pairOf(renewed) }
      } catch (error) {
        if (error instanceof SignInEnded) return { state: 'dead', error }
        throw error
      }
    },
  })
  const told = (error: unknown): string => secrets.clean(errorMessage(error))
  switch (answer.state) {
    case 'refreshed':
    case 'current':
      return { login: loginOfPair(answer.pair), source: 'stored' }
    case 'absent':
      return { refusal: standingSignIn(signIn).state === 'ended' ? endedWords(signIn) : absentWords(signIn) }
    case 'dead':
      return { refusal: endedWords(signIn, told(answer.error)) }
    case 'busy':
    case 'failed': {
      const reason = answer.state === 'busy' ? 'another Mercury is renewing it' : told(answer.error)
      if (answer.pair.expiresAtMs === undefined || answer.pair.expiresAtMs > Date.now()) return { login: loginOfPair(answer.pair), source: 'stored', trouble: reason }
      return { refusal: `${signIn.label} could not renew its sign-in (${reason}) and its token has run out: try again, or ${signInDoor(signIn.id)} signs in again.` }
    }
  }
}
