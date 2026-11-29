import { randomUUID } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { recordSignIn } from '../../sign-in/account-ledger/signInLedger.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getProductUserAgent } from '../requestHeaders.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import { generateCodeChallenge, generateCodeVerifier } from '../../sign-in/oauth/crypto.js'
import { probeCredentialJson, publishAuthScopedJson, readStoredDevinApiKey, signInLedgerPath } from '../../sign-in/account-ledger/providerSecrets.js'
import { resolveProviderKeyCommand } from '../providerKeyCommand.js'
import { isRecord } from '../../../platform/primitives/isRecord.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

const DEVIN_SIGN_IN_PAGE = 'https://app.devin.ai/auth/cli/continue'
const DEVIN_API_BASE = 'https://api.devin.ai'
const DEVIN_SERVER_BASE = 'https://server.codeium.com'
const DEVIN_CALLBACK_PATH = '/callback'
const DEVIN_SESSION_TOKEN_PREFIX = 'devin-session-token$'
export const DEVIN_ENV_KEY = 'WINDSURF_API_KEY'
export const DEVIN_SIGN_IN_EXPIRED_WORDS = 'sign-in expired — /logins devin signs in again'
const LOGIN_EXCHANGE_TIMEOUT_MS = 15_000
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost'])
const TAB_PAGE = { 'content-type': 'text/plain; charset=utf-8' }

function loopbackSeam(name: 'MERCURY_DEVIN_AUTH_BASE' | 'MERCURY_DEVIN_API_BASE' | 'MERCURY_DEVIN_SERVER_BASE', env: NodeJS.ProcessEnv): string | undefined {
  const value = flagEnv(name, env)?.trim()
  if (!value || !URL.canParse(value)) return undefined
  const address = new URL(value)
  return (address.protocol === 'http:' || address.protocol === 'https:') && LOOPBACK_HOSTS.has(address.hostname) ? address.href : undefined
}

function devinSignInPage(env: NodeJS.ProcessEnv): string {
  return loopbackSeam('MERCURY_DEVIN_AUTH_BASE', env) ?? DEVIN_SIGN_IN_PAGE
}

function devinApiBase(env: NodeJS.ProcessEnv): string {
  return (loopbackSeam('MERCURY_DEVIN_API_BASE', env) ?? DEVIN_API_BASE).replace(/\/+$/, '')
}

export function devinServerBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  return (loopbackSeam('MERCURY_DEVIN_SERVER_BASE', env) ?? DEVIN_SERVER_BASE).replace(/\/+$/, '')
}

const AUTH_FILE_NAME = '.devin-auth.json'

export interface DevinSignIn {
  token: string
  signedInAtMs: number
  expiredMessage?: string
}

export function devinAuthPathForDisplay(): string {
  return signInLedgerPath(AUTH_FILE_NAME)
}

function writeAuthFile(signIn: DevinSignIn | undefined): void {
  publishAuthScopedJson(AUTH_FILE_NAME, ({ signIn: _replaced, ...kept }) => ({ ...kept, ...(signIn ? { signIn } : {}) }))
}

export function readDevinSignIn(): DevinSignIn | undefined {
  const read = probeCredentialJson(devinAuthPathForDisplay())
  const signIn = read.state === 'ok' ? read.file.signIn : undefined
  if (!isRecord(signIn) || typeof signIn.token !== 'string' || signIn.token.trim() === '') return undefined
  return {
    token: signIn.token,
    signedInAtMs: typeof signIn.signedInAtMs === 'number' ? signIn.signedInAtMs : 0,
    ...(typeof signIn.expiredMessage === 'string' && signIn.expiredMessage !== '' ? { expiredMessage: signIn.expiredMessage } : {}),
  }
}

export function disconnectDevinSignIn(): void {
  writeAuthFile(undefined)
}

export function markDevinSignInExpired(token: string, message: string): boolean {
  const current = readDevinSignIn()
  if (current === undefined || current.token !== token) return false
  writeAuthFile({ ...current, expiredMessage: message })
  return true
}

export type DevinCredentialSource = 'env' | 'sign-in' | 'stored'

export function resolveDevinCredential(env: NodeJS.ProcessEnv = hostEnv()): { token: string; source: DevinCredentialSource } | undefined {
  const envKey = env[DEVIN_ENV_KEY]?.trim()
  if (envKey) return { token: envKey, source: 'env' }
  const signIn = readDevinSignIn()
  if (signIn && signIn.expiredMessage === undefined) return { token: signIn.token, source: 'sign-in' }
  const fromCommand = resolveProviderKeyCommand('devin')
  if (fromCommand) return { token: fromCommand, source: 'stored' }
  const stored = readStoredDevinApiKey()
  return stored ? { token: stored, source: 'stored' } : undefined
}

export function devinWireCredential(token: string): string {
  const trimmed = token.trim()
  if (trimmed.startsWith(DEVIN_SESSION_TOKEN_PREFIX)) return trimmed
  return trimmed.split('.').length === 3 ? `${DEVIN_SESSION_TOKEN_PREFIX}${trimmed}` : trimmed
}

export interface DevinAccountRef {
  provider: 'devin'
  kind: 'sign-in' | 'api-key'
  label: string
  source: DevinCredentialSource
}

const DEVIN_SIGN_IN_LABEL = 'Devin sign-in'

export function resolveDevinAccount(env: NodeJS.ProcessEnv = hostEnv()): DevinAccountRef | undefined {
  const credential = resolveDevinCredential(env)
  if (!credential) return undefined
  if (credential.source === 'sign-in') return { provider: 'devin', kind: 'sign-in', label: DEVIN_SIGN_IN_LABEL, source: 'sign-in' }
  return {
    provider: 'devin',
    kind: 'api-key',
    label: credential.source === 'env' ? `${DEVIN_ENV_KEY} (env)` : 'Devin API key (stored, auth-scoped)',
    source: credential.source,
  }
}

export interface DevinConnectHandles {
  authorizeUrl: string
  result: Promise<DevinAccountRef>
  completeWithRedirect(pasted: string): void
  cancel(reason?: string): void
  boundLoopbackPort(): number | undefined
}

function buildDevinAuthorizeUrl(env: NodeJS.ProcessEnv, challenge: string, state: string, callbackPort?: number): string {
  const params = new URLSearchParams({
    ...(callbackPort !== undefined ? { redirect_uri: `http://127.0.0.1:${callbackPort}${DEVIN_CALLBACK_PATH}` } : {}),
    state,
    prompt: 'select_account',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    cli_pkce_marker: '1',
  })
  return `${devinSignInPage(env)}?${params.toString()}`
}

async function exchangeDevinCode(code: string, verifier: string, fetchImpl: typeof fetch, env: NodeJS.ProcessEnv): Promise<string> {
  const url = `${devinApiBase(env)}/auth/cli/token`
  let response: Response
  try {
    response = await fetchWithProviderDeadline(fetchImpl, 'devin', LOGIN_EXCHANGE_TIMEOUT_MS, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': getProductUserAgent() },
      body: JSON.stringify({ code, code_verifier: verifier }),
      ...(getProxyFetchOptions() as Record<string, unknown>),
    } as RequestInit)
  } catch (error) {
    throw new Error(`devin token exchange unreachable (${url}): ${errorMessageWithCause(error)}`)
  }
  if (!response.ok) {
    throw new Error(`devin token exchange refused (HTTP ${response.status}) — the authorization code is invalid, expired or already used; retry the sign-in`)
  }
  const parsed: unknown = await response.json()
  const token = isRecord(parsed) && typeof parsed.token === 'string' ? parsed.token.trim() : ''
  if (!token) throw new Error('devin token exchange returned no token')
  return token
}

export function beginDevinConnect(opts?: {
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  mode?: 'browser' | 'headless'
  skipBrowserOpen?: boolean
  onListenerIssue?: (message: string) => void
  onAuthorizeUrl?: (authorizeUrl: string) => void
  onSettledAfterCancel?: (ref: DevinAccountRef) => void
}): DevinConnectHandles {
  const env = opts?.env ?? hostEnv()
  const mode = opts?.mode ?? 'browser'
  const verifier = generateCodeVerifier()
  const challenge = generateCodeChallenge(verifier)
  const state = randomUUID()
  let authorizeUrl = ''
  const fetchImpl = opts?.fetchImpl ?? getApiFetch()

  let settle!: (ref: DevinAccountRef) => void
  let fail!: (error: Error) => void
  const result = new Promise<DevinAccountRef>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  let server: Server | undefined
  let done = false
  let exchangeInFlight = false
  let cancelledMidExchange = false
  let settled = false
  const closeListener = (): void => {
    server?.close()
    server = undefined
  }
  const doFail = (error: unknown): void => {
    if (settled) return
    settled = true
    fail(error instanceof Error ? error : new Error(String(error)))
  }

  const signIn = async (code: string): Promise<void> => {
    exchangeInFlight = true
    try {
      const token = await exchangeDevinCode(code, verifier, fetchImpl, env)
      writeAuthFile({ token, signedInAtMs: Date.now() })
      recordSignIn('devin', 'subscription')
      const ref: DevinAccountRef = { provider: 'devin', kind: 'sign-in', label: DEVIN_SIGN_IN_LABEL, source: 'sign-in' }
      if (cancelledMidExchange) {
        opts?.onSettledAfterCancel?.(ref)
        return
      }
      if (settled) return
      settled = true
      settle(ref)
    } finally {
      exchangeInFlight = false
    }
  }

  const finish = async (code: string): Promise<void> => {
    if (done || exchangeInFlight) return
    done = true
    try {
      await signIn(code)
    } catch (error) {
      doFail(error)
    } finally {
      closeListener()
    }
  }

  const finishFromListener = async (code: string, res: ServerResponse): Promise<void> => {
    if (done || exchangeInFlight) {
      res.writeHead(409, TAB_PAGE).end('Mercury: a sign-in exchange is already underway — return to the terminal.')
      return
    }
    try {
      await signIn(code)
      done = true
      res.writeHead(200, TAB_PAGE).end('Mercury: Devin signed in. You can close this tab.')
      closeListener()
    } catch (error) {
      if (done) {
        res.writeHead(409, TAB_PAGE).end('Mercury: Devin refused this authorization code and the sign-in already ended in the terminal — start again from /logins.')
        return
      }
      res.writeHead(400, TAB_PAGE).end('Mercury: Devin refused this authorization code — the sign-in is still waiting; retry from the terminal or paste the redirected URL.')
      opts?.onListenerIssue?.(`a loopback code was refused (${error instanceof Error ? error.message : String(error)}) — still listening; the paste route also completes the sign-in`)
    }
  }

  const portOf = (bound: Server | undefined): number | undefined => {
    const address = bound?.address()
    return typeof address === 'object' && address !== null ? address.port : undefined
  }

  const failTerminal = (error: Error): void => {
    if (done) return
    done = true
    closeListener()
    doFail(error)
  }

  const openAt = (callbackPort?: number): void => {
    authorizeUrl = buildDevinAuthorizeUrl(env, challenge, state, callbackPort)
    opts?.onAuthorizeUrl?.(authorizeUrl)
    if (!opts?.skipBrowserOpen) void openBrowser(authorizeUrl)
  }

  if (mode === 'browser') {
    const listener = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== DEVIN_CALLBACK_PATH) {
        res.writeHead(404).end()
        return
      }
      const refused = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      if (url.searchParams.get('state') !== state || !(refused || code)) {
        res.writeHead(400, TAB_PAGE).end('Mercury: sign-in state mismatch — return to the terminal and retry.')
        return
      }
      if (refused) {
        const word = /^\w{1,40}$/.test(refused) ? refused : 'error'
        res.writeHead(200, TAB_PAGE).end(`Mercury: Devin answered ${word} — return to the terminal and retry.`)
        failTerminal(new Error(`devin sign-in refused: ${word}`))
        return
      }
      if (code) void finishFromListener(code, res)
    })
    server = listener
    listener.on('error', error => {
      if (done) return
      closeListener()
      opts?.onListenerIssue?.(`loopback listener unavailable (${error instanceof Error ? error.message : String(error)}) — Devin shows a code instead; paste it here`)
      openAt()
    })
    listener.listen(0, '127.0.0.1', () => {
      const port = portOf(listener)
      if (!done && port !== undefined) openAt(port)
    })
    listener.unref?.()
  } else {
    openAt()
  }

  return {
    get authorizeUrl(): string {
      return authorizeUrl
    },
    result,
    completeWithRedirect(pasted: string): void {
      const trimmed = pasted.trim()
      const redirected = /^https?:\/\//i.test(trimmed) && URL.canParse(trimmed) ? new URL(trimmed).searchParams : undefined
      const code = redirected ? redirected.get('code') ?? '' : trimmed
      if (!code) {
        failTerminal(new Error('no authorization code found in the pasted value'))
        return
      }
      if (redirected && redirected.get('state') !== state) {
        failTerminal(new Error('pasted state does not match this sign-in attempt'))
        return
      }
      void finish(code)
    },
    cancel(reason?: string): void {
      if (exchangeInFlight) cancelledMidExchange = true
      done = true
      closeListener()
      doFail(new Error(reason ?? 'devin connect cancelled'))
    },
    boundLoopbackPort: () => portOf(server),
  }
}
