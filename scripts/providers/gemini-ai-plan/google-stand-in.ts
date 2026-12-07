import { createHash, randomBytes, webcrypto } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export const STAND_IN_CLIENT_ID = 'fixture-ai-plan-client.apps.googleusercontent.example'
export const STAND_IN_CLIENT_SECRET = 'fixture-ai-plan-secret'
export const PLAN_SCOPE = 'https://www.googleapis.com/auth/generative-language.peruserquota'

type Jwk = { kty: string; crv: string; x: string; y: string }
type Proof = { header: { typ?: string; alg?: string; jwk?: Jwk }; claims: { jti?: string; htm?: string; htu?: string; iat?: number; nonce?: string }; thumb: string; verified: boolean }
export type Hit = { method: string; path: string; query: URLSearchParams; form: URLSearchParams; headers: Record<string, string | string[] | undefined>; proof?: Proof; answered: number; error?: string }
type Grant = { refreshToken: string; thumb: string; clientId: string; alive: boolean }

export interface StandInScript {
  authorize: 'grant' | 'access_denied' | 'unauthorized_client'
  exchange: 'tokens' | 'no-refresh' | 'no-scope' | 'unauthorized_client' | 'bad-nonce' | 'bad-audience'
  refresh: 'tokens' | 'invalid_grant' | 'unauthorized_client' | 'server-error'
  nonceChallenge: boolean
  clockAheadS: number
  revoke: 'ok' | 'refused'
  redirectTo?: string
}

const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

function thumbprint(jwk: Jwk): string {
  return createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url')
}

async function readProof(value: string | undefined): Promise<Proof | undefined> {
  if (!value) return undefined
  const [head, body, signature] = value.split('.')
  if (!head || !body || !signature) return undefined
  try {
    const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Proof['header']
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Proof['claims']
    if (!header.jwk) return undefined
    const key = await webcrypto.subtle.importKey('jwk', header.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const verified = await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(signature, 'base64url'), new TextEncoder().encode(`${head}.${body}`))
    return { header, claims, thumb: thumbprint(header.jwk), verified }
  } catch {
    return undefined
  }
}

export interface GoogleStandIn {
  base: string
  hits: Hit[]
  script: StandInScript
  grants: Map<string, Grant>
  nonce: string
  idNonce(): string | undefined
  bind(refreshToken: string, jwk: Jwk): void
  browse(authorizeUrl: string): Promise<{ status: number; location?: string; callback?: Response }>
  close(): void
}

export async function startGoogleStandIn(): Promise<GoogleStandIn> {
  const hits: Hit[] = []
  const grants = new Map<string, Grant>()
  const codes = new Map<string, { challenge: string; nonce: string; redirect: string; clientId: string }>()
  const seenJti = new Set<string>()
  const script: StandInScript = { authorize: 'grant', exchange: 'tokens', refresh: 'tokens', nonceChallenge: true, clockAheadS: 0, revoke: 'ok' }
  let lastIdNonce: string | undefined
  const stand = { nonce: 'nonce-1' } as { nonce: string }
  let issued = 0
  const nowS = (): number => Math.floor(Date.now() / 1000) + script.clockAheadS
  const answer = (res: ServerResponse, hit: Hit, status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): void => {
    hit.answered = status
    if (typeof body.error === 'string') hit.error = body.error
    res.writeHead(status, { 'content-type': 'application/json', date: new Date(nowS() * 1000).toUTCString(), ...headers })
    res.end(JSON.stringify(body))
  }
  const idToken = (clientId: string, nonce: string): string => segment({ alg: 'RS256', typ: 'JWT' }) + '.' + segment({ iss: 'https://accounts.google.com', aud: script.exchange === 'bad-audience' ? 'someone-else.apps.googleusercontent.example' : clientId, sub: '1170000000000000fixture', email: 'ultra@example.invalid', email_verified: true, nonce: script.exchange === 'bad-nonce' ? 'not-the-nonce' : nonce, iat: nowS(), exp: nowS() + 3600 }) + '.fixture-signature'
  const tokenPost = async (req: IncomingMessage, res: ServerResponse, hit: Hit, tokenUrl: string): Promise<void> => {
    const proof = await readProof(typeof req.headers.dpop === 'string' ? req.headers.dpop : undefined)
    if (proof) hit.proof = proof
    const grantType = hit.form.get('grant_type')
    const bad = (description: string): void => answer(res, hit, 400, { error: 'invalid_dpop_proof', error_description: description })
    if (!proof || !proof.verified || proof.header.typ !== 'dpop+jwt' || proof.header.alg !== 'ES256') return bad('the DPoP proof is missing or its signature does not verify')
    if (proof.claims.htm !== 'POST' || proof.claims.htu !== tokenUrl) return bad('htm or htu does not name this request')
    if (!proof.claims.jti || seenJti.has(proof.claims.jti)) return bad('jti reused')
    if (typeof proof.claims.iat !== 'number' || Math.abs(proof.claims.iat - nowS()) > 10) return bad('iat is outside the window')
    seenJti.add(proof.claims.jti)
    if (hit.form.get('client_id') !== STAND_IN_CLIENT_ID) return answer(res, hit, 401, { error: 'unauthorized_client', error_description: 'OAuth client is not authorized for this request' })
    if (grantType === 'authorization_code') {
      const code = hit.form.get('code') ?? ''
      const held = codes.get(code)
      codes.delete(code)
      if (!held) return answer(res, hit, 400, { error: 'invalid_grant', error_description: 'Malformed auth code.' })
      if (proof.claims.jti !== createHash('sha256').update(code).digest('base64url')) return bad('jti is not the hash of the code')
      if (proof.claims.nonce !== undefined) return bad('a code exchange carries no nonce')
      const verifier = hit.form.get('code_verifier') ?? ''
      if (createHash('sha256').update(verifier).digest('base64url') !== held.challenge || hit.form.get('redirect_uri') !== held.redirect) return answer(res, hit, 400, { error: 'invalid_grant', error_description: 'code_verifier or redirect_uri does not match' })
      if (script.exchange === 'unauthorized_client') return answer(res, hit, 401, { error: 'unauthorized_client', error_description: 'OAuth client is not authorized' })
      issued++
      const refreshToken = `1//fixture-ai-plan-refresh-${issued}-${randomBytes(12).toString('hex')}`
      if (script.exchange !== 'no-refresh') grants.set(refreshToken, { refreshToken, thumb: proof.thumb, clientId: held.clientId, alive: true })
      return answer(res, hit, 200, {
        access_token: `ya29.fixture-ai-plan-access-${issued}`,
        expires_in: 3599,
        token_type: 'DPoP',
        scope: script.exchange === 'no-scope' ? 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile' : `openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile ${PLAN_SCOPE}`,
        id_token: idToken(held.clientId, held.nonce),
        ...(script.exchange === 'no-refresh' ? {} : { refresh_token: refreshToken, refresh_token_expires_in: 604799 }),
      })
    }
    if (grantType === 'refresh_token') {
      const grant = grants.get(hit.form.get('refresh_token') ?? '')
      if (!grant || !grant.alive) return answer(res, hit, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
      if (grant.thumb !== proof.thumb) return bad('the proof is not signed by the key this grant is bound to')
      if (script.nonceChallenge && proof.claims.nonce !== stand.nonce) return answer(res, hit, 400, { error: 'use_dpop_nonce', error_description: 'Authorization server requires nonce in DPoP proof' }, { 'dpop-nonce': stand.nonce })
      if (script.refresh === 'invalid_grant') {
        grant.alive = false
        return answer(res, hit, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
      }
      if (script.refresh === 'unauthorized_client') return answer(res, hit, 400, { error: 'unauthorized_client', error_description: 'Unauthorized' })
      if (script.refresh === 'server-error') return answer(res, hit, 503, { error: 'temporarily_unavailable', error_description: 'try later' })
      issued++
      return answer(res, hit, 200, { access_token: `ya29.fixture-ai-plan-refreshed-${issued}`, expires_in: 3599, token_type: 'DPoP', scope: `openid ${PLAN_SCOPE}` }, { 'dpop-nonce': stand.nonce })
    }
    return answer(res, hit, 400, { error: 'unsupported_grant_type' })
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    let raw = ''
    req.on('data', chunk => { raw += String(chunk) })
    req.on('end', () => {
      const hit: Hit = { method: req.method ?? '', path: url.pathname, query: url.searchParams, form: new URLSearchParams(raw), headers: req.headers, answered: 0 }
      hits.push(hit)
      if (url.pathname === '/auth') {
        const q = url.searchParams
        const redirect = q.get('redirect_uri') ?? ''
        const state = q.get('state') ?? ''
        lastIdNonce = q.get('nonce') ?? undefined
        if (script.authorize === 'unauthorized_client') {
          hit.answered = 400
          res.writeHead(400, { 'content-type': 'text/html' })
          res.end('<title>Access blocked: This app is blocked</title>')
          return
        }
        if (script.authorize === 'access_denied') {
          hit.answered = 302
          res.writeHead(302, { location: `${redirect}?error=access_denied&state=${encodeURIComponent(state)}` })
          res.end()
          return
        }
        const code = `4/fixture-code-${randomBytes(9).toString('hex')}`
        codes.set(code, { challenge: q.get('code_challenge') ?? '', nonce: q.get('nonce') ?? '', redirect, clientId: q.get('client_id') ?? '' })
        hit.answered = 302
        res.writeHead(302, { location: `${redirect}?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}&scope=${encodeURIComponent(PLAN_SCOPE)}` })
        res.end()
        return
      }
      if (script.redirectTo !== undefined && (url.pathname === '/token' || url.pathname === '/revoke')) {
        hit.answered = 307
        res.writeHead(307, { location: script.redirectTo })
        res.end()
        return
      }
      if (url.pathname === '/token') {
        void tokenPost(req, res, hit, `${base}/token`)
        return
      }
      if (url.pathname === '/revoke') {
        const grant = grants.get(hit.form.get('token') ?? '')
        if (script.revoke === 'refused' || !grant) return answer(res, hit, 400, { error: 'invalid_token' })
        grant.alive = false
        return answer(res, hit, 200, {})
      }
      answer(res, hit, 404, { error: 'not_found' })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`
  return {
    base,
    hits,
    script,
    grants,
    get nonce() { return stand.nonce },
    set nonce(value: string) { stand.nonce = value },
    idNonce: () => lastIdNonce,
    bind: (refreshToken: string, jwk: Jwk) => {
      grants.set(refreshToken, { refreshToken, thumb: thumbprint(jwk), clientId: STAND_IN_CLIENT_ID, alive: true })
    },
    browse: async (authorizeUrl: string) => {
      const page = await fetch(authorizeUrl, { redirect: 'manual' })
      const location = page.headers.get('location') ?? undefined
      if (!location) return { status: page.status }
      return { status: page.status, location, callback: await fetch(location, { redirect: 'manual' }) }
    },
    close: () => server.close(),
  }
}
