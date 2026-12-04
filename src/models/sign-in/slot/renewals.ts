import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { SignInEnded, type GrantWait, type Login, type RefreshGrant, type SignInIo, type SignInRenewals } from './signIn.js'

const SLOW_DOWN_STEP_MS = 5_000

export interface Renewal {
  label: string
  io: SignInIo
}

type Answer = { status: number; body: Record<string, unknown> }

export function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export async function post(io: Pick<SignInIo, 'fetch'>, url: string, params: Readonly<Record<string, string>>, opts: { json?: boolean; headers?: Readonly<Record<string, string>> } = {}): Promise<Answer> {
  const response = await io.fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': opts.json ? 'application/json' : 'application/x-www-form-urlencoded', ...opts.headers },
    body: opts.json ? JSON.stringify(params) : new URLSearchParams(params).toString(),
  })
  const parsed: unknown = await response.json().catch(passedOverAs(undefined))
  return { status: response.status, body: typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} }
}

export function refusedWith(answer: Answer): string {
  return `HTTP ${answer.status}${typeof answer.body.error === 'string' ? `, ${answer.body.error}` : ''}`
}

export function loginOfAnswer(run: Renewal, body: Record<string, unknown>, before?: Login): Login {
  const accessToken = body.access_token
  if (typeof accessToken !== 'string' || accessToken === '') throw new Error(`${run.label} answered with no token`)
  const refreshToken = typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : before?.refreshToken
  const expiresIn = typeof body.expires_in === 'string' ? Number(body.expires_in) : body.expires_in
  run.io.secret(accessToken)
  if (refreshToken) run.io.secret(refreshToken)
  const { expiresAtMs: _outlived, ...kept }: Login = before ?? { accessToken }
  return { ...kept, accessToken, ...(refreshToken !== undefined ? { refreshToken } : {}), ...(positive(expiresIn) ? { expiresAtMs: run.io.now() + expiresIn * 1000 } : {}) }
}

export async function awaitGrant<T>(run: Renewal, wait: GrantWait<T>): Promise<T> {
  const deadline = run.io.now() + wait.expiresInMs
  let interval = wait.intervalMs
  for (;;) {
    const left = deadline - run.io.now()
    if (left <= 0) throw new Error(`${run.label} was not approved before its code ran out; start the sign-in again.`)
    await run.io.sleep(Math.min(interval, left))
    const answer = await wait.poll()
    if (answer.state === 'granted') return answer.value
    if (answer.state === 'slow-down') interval = answer.intervalMs ?? interval + SLOW_DOWN_STEP_MS
  }
}

async function renewGrant(run: Renewal, grant: RefreshGrant, login: Login): Promise<Login> {
  if (!login.refreshToken) throw new SignInEnded('no refresh token was given')
  const answer = await post(run.io, grant.tokenUrl, {
    grant_type: 'refresh_token',
    refresh_token: login.refreshToken,
    client_id: grant.clientId,
    ...(grant.scope ? { scope: grant.scope } : {}),
    ...grant.tokenParams,
  }, { json: grant.tokenBody === 'json', ...(grant.headers ? { headers: grant.headers } : {}) })
  if (answer.status === 200 && answer.body.error === undefined) return loginOfAnswer(run, answer.body, login)
  if (answer.status >= 400 && answer.status < 500 && answer.body.error === 'invalid_grant') throw new SignInEnded(refusedWith(answer))
  throw new Error(refusedWith(answer))
}

export function signInRenewals(run: Renewal): SignInRenewals {
  return {
    wait: wait => awaitGrant(run, wait),
    renew: (grant, login) => renewGrant(run, grant, login),
  }
}
