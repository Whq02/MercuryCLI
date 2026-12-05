import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Seen, StandIn } from '../../lib/signInStandIn.ts'

const REGION = 'us-east-1'
const HOST = `bedrock-mantle.${REGION}.api.aws`
const STS = `sts.${REGION}.amazonaws.com`
const PORTAL = `portal.sso.${REGION}.amazonaws.com`
export const KEY = 'walker-bedrock-mantle-typed-key-0001-zz'
export const AWS_KEYS = { id: 'AKIAWALKERMANTLE0001', secret: 'walker-bedrock-mantle-static-secret-0001-zz', session: 'walker-bedrock-mantle-static-session-0001-zz' }
export const ROLE_ARN = 'arn:aws:iam::111122223333:role/walker-mantle'
export const WEB_IDENTITY_TOKEN = 'walker-bedrock-mantle-web-identity-0001-zz'
export const SSO = { token: 'walker-bedrock-mantle-sso-access-0001-zz', account: '111122223333', role: 'WalkerMantle' }
const LISTED = ['openai.gpt-6.2-sol', 'openai.gpt-6.1-terra', 'openai.gpt-oss-120b', 'anthropic.claude-walker-5']
const SIGNED = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/

const folder = mkdtempSync(join(tmpdir(), 'walker-bedrock-mantle-'))
const credentialsFile = join(folder, 'credentials')
const configFile = join(folder, 'config')
writeFileSync(credentialsFile, `[walker-source]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, { mode: 0o600 })
writeFileSync(configFile, `[profile walker-role]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-source\nregion = ${REGION}\n`)
process.once('exit', () => rmSync(folder, { recursive: true, force: true }))

const minted = new Map<string, { secret: string; session: string }>()
const refused = (message: string): Response => Response.json({ error: { code: 'invalid_api_key', message, param: null, type: 'permission_denied_error' } }, { status: 401 })
const forbidden = (message: string): Response => Response.json({ error: { code: 'access_denied', message, param: null, type: 'permission_denied_error' } }, { status: 403 })
const stsError = (status: number, code: string, message: string): Response => new Response(`<ErrorResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>walker</RequestId></ErrorResponse>`, { status, headers: { 'content-type': 'text/xml' } })

const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const mac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text, 'utf8').digest()
const escaped = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
const whenOf = (stamp: string): number => Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`)
const keyOf = (id: string): { secret: string; session?: string } | undefined => (id === AWS_KEYS.id ? { secret: AWS_KEYS.secret } : minted.get(id))

function signatureFault(seen: Seen, service: string): string | undefined {
  const [, id = '', day = '', region, scoped, names = '', signature] = SIGNED.exec(seen.headers.get('authorization') ?? '') ?? []
  const known = keyOf(id)
  if (known === undefined) return `${id || 'no access key'} is not an access key the walker knows`
  if (region !== REGION || scoped !== service) return `the credential scope names ${region}/${scoped}, not ${REGION}/${service}`
  const stamp = seen.headers.get('x-amz-date') ?? ''
  if (!stamp.startsWith(day) || !(Math.abs(whenOf(stamp) - Date.now()) < 300_000)) return `x-amz-date ${stamp} is not now`
  const payload = hash(seen.body)
  if (seen.headers.get('x-amz-content-sha256') !== payload) return 'x-amz-content-sha256 is not the hash of the body'
  const signed = names.split(';')
  const session = seen.headers.get('x-amz-security-token')
  const unsigned = ['host', 'x-amz-date', 'x-amz-content-sha256', ...(seen.headers.has('content-type') ? ['content-type'] : []), ...(session === null ? [] : ['x-amz-security-token'])].filter(name => !signed.includes(name))
  if (unsigned.length > 0) return `SignedHeaders leaves out ${unsigned.join(', ')}`
  if (known.session !== undefined ? session !== known.session : session !== null && session !== AWS_KEYS.session) return 'x-amz-security-token is not the session these keys were given'
  const value = (name: string): string => (name === 'host' ? seen.host : (seen.headers.get(name) ?? '').trim().replace(/\s+/g, ' '))
  const query = [...seen.query].map(([name, word]) => `${escaped(name)}=${escaped(word)}`).sort().join('&')
  const canonical = [seen.method, seen.path.split('/').map(escaped).join('/'), query, signed.map(name => `${name}:${value(name)}\n`).join(''), names, payload].join('\n')
  const key = mac(mac(mac(mac(`AWS4${known.secret}`, day), REGION), service), 'aws4_request')
  const expected = mac(key, ['AWS4-HMAC-SHA256', stamp, `${day}/${REGION}/${service}/aws4_request`, hash(canonical)].join('\n')).toString('hex')
  return expected === signature ? undefined : 'the signature is not what the walker gets signing the request again with the secret it knows'
}

function mint(state: { shortLived: boolean }, tools: { mint(kind: string): string }): { id: string; secret: string; session: string; expiresAtMs: number } {
  const id = `ASIAWALKER${String(minted.size + 1).padStart(10, '0')}`
  const fresh = { secret: tools.mint('aws-secret'), session: tools.mint('aws-session') }
  minted.set(id, fresh)
  return { id, ...fresh, expiresAtMs: Date.now() + (state.shortLived ? 60 : 3600) * 1000 }
}

function sts(seen: Seen, state: { ended: boolean; shortLived: boolean }, tools: { mint(kind: string): string }): Response {
  const form = new URLSearchParams(seen.body)
  const action = form.get('Action')
  if (seen.method !== 'POST' || seen.path !== '/' || form.get('Version') !== '2011-06-15' || !/^[\w+=,.@-]{2,64}$/.test(form.get('RoleSessionName') ?? '')) return stsError(400, 'ValidationError', 'the walker reads only AssumeRole and AssumeRoleWithWebIdentity of 2011-06-15 with a RoleSessionName')
  if (action === 'AssumeRole') {
    const fault = signatureFault(seen, 'sts')
    if (fault !== undefined) return stsError(403, 'SignatureDoesNotMatch', fault)
  } else if (action !== 'AssumeRoleWithWebIdentity' || form.get('WebIdentityToken') !== WEB_IDENTITY_TOKEN || seen.headers.has('authorization')) return stsError(400, 'InvalidIdentityToken', 'the walker knows no such web identity token')
  if (state.ended || form.get('RoleArn') !== ROLE_ARN) return stsError(403, 'AccessDenied', `the walker will not let these credentials assume ${form.get('RoleArn')}`)
  const fresh = mint(state, tools)
  const result = `${action}Result`
  return new Response(`<${action}Response xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><${result}><Credentials><AccessKeyId>${fresh.id}</AccessKeyId><SecretAccessKey>${fresh.secret}</SecretAccessKey><SessionToken>${fresh.session}</SessionToken><Expiration>${new Date(fresh.expiresAtMs).toISOString()}</Expiration></Credentials></${result}></${action}Response>`, { headers: { 'content-type': 'text/xml' } })
}

function portal(seen: Seen, state: { ended: boolean; shortLived: boolean }, tools: { mint(kind: string): string }): Response {
  if (seen.method !== 'GET' || seen.path !== '/federation/credentials') return Response.json({ message: 'the walker serves only GetRoleCredentials' }, { status: 404 })
  if (state.ended || seen.headers.get('x-amz-sso_bearer_token') !== SSO.token) return Response.json({ message: 'Session token not found or invalid' }, { status: 401 })
  if (seen.query.get('account_id') !== SSO.account || seen.query.get('role_name') !== SSO.role) return Response.json({ message: 'No access' }, { status: 404 })
  const fresh = mint(state, tools)
  return Response.json({ roleCredentials: { accessKeyId: fresh.id, secretAccessKey: fresh.secret, sessionToken: fresh.session, expiration: fresh.expiresAtMs } })
}

export const standIn: StandIn = {
  id: 'bedrock-mantle',
  typed: { road: 'aws', region: '' },
  env: { AWS_REGION: REGION, AWS_PROFILE: 'walker-role', AWS_SHARED_CREDENTIALS_FILE: credentialsFile, AWS_CONFIG_FILE: configFile },
  shared: { AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_SECRET_ACCESS_KEY: AWS_KEYS.secret, AWS_SESSION_TOKEN: AWS_KEYS.session },
  rotates: ['secretAccessKey', 'sessionToken'],
  isTurn: seen => seen.method === 'POST' && seen.path === '/openai/v1/responses',
  answer(seen, state, tools) {
    if (seen.host === 'console.aws.amazon.com') return new Response('<title>Amazon Bedrock</title>', { headers: { 'content-type': 'text/html' } })
    if (seen.host === STS) return sts(seen, state, tools)
    if (seen.host === PORTAL) return portal(seen, state, tools)
    if (seen.host !== HOST) return undefined
    const authorization = seen.headers.get('authorization') ?? ''
    if (authorization.startsWith('AWS4-HMAC-SHA256 ')) {
      const id = /Credential=([^/]+)\//.exec(authorization)?.[1] ?? ''
      const fault = signatureFault(seen, 'bedrock-mantle') ?? (state.rejected.has(id) ? 'the walker refuses these keys' : undefined)
      if (fault !== undefined) return forbidden(fault)
    } else {
      const bearer = tools.bearer(seen)
      if (bearer === undefined) return refused("Missing 'authorization' or 'x-api-key' header")
      if (bearer !== KEY || state.rejected.has(bearer)) return refused('the walker refuses this key')
    }
    if (seen.path === '/v1/models' && seen.method === 'GET') return Response.json({ object: 'list', data: LISTED.map(id => ({ id, object: 'model', created: 0, owned_by: 'walker' })) })
    if (seen.path === '/openai/v1/responses' && seen.method === 'POST') {
      const model = (JSON.parse(seen.body) as { model?: unknown }).model
      return typeof model === 'string' && model.startsWith('openai.gpt-') ? tools.chat(seen) : Response.json({ error: { message: `model ${String(model)} isn't supported on this route` } }, { status: 400 })
    }
    return undefined
  },
}
