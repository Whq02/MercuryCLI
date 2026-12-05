import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import { SignInEnded, type Login, type SignInIo } from '../signIn.js'
import { adcPaths, GOOGLE_TOKEN_HOST, isGoogleTokenHost } from './signIn.js'

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform'
const TOKEN_URL = `https://${GOOGLE_TOKEN_HOST}/token`
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer'
const IMPERSONATION = /\/serviceAccounts\/([^/]+):generateAccessToken$/
const SIGN_IN_AGAIN = 'run gcloud auth application-default login, then sign in again'

type Grant = { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown; error?: unknown }
type AdcFile = Record<string, unknown>
type Minted = { accessToken: string; expiresAtMs: number; tokenHost?: string; rotated?: string; project?: string }

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

export function readAdcFile(io: SignInIo): { path: string; file: AdcFile } | undefined {
  for (const path of adcPaths(io.env, io.home, io.windows)) {
    const read = io.readFile(path)
    if (read === undefined) continue
    let file: unknown
    try {
      file = JSON.parse(read)
    } catch {
      throw new Error(`${path} is not a credentials file Mercury can read: ${SIGN_IN_AGAIN}.`)
    }
    if (file === null || typeof file !== 'object' || Array.isArray(file)) throw new Error(`${path} is not a credentials file Mercury can read: ${SIGN_IN_AGAIN}.`)
    return { path, file: file as AdcFile }
  }
  return undefined
}

async function granted(answer: Response, where: string): Promise<Grant> {
  const body = (await answer.json().catch(passedOverAs({}))) as Grant
  if (answer.ok && text(body.access_token) !== undefined) return body
  const error = text(body.error)
  if (error === 'invalid_grant') throw new SignInEnded(`Google ended this sign-in (HTTP ${answer.status}, invalid_grant): ${SIGN_IN_AGAIN}`)
  throw new Error(`${where} answered HTTP ${answer.status}${error === undefined ? '' : `, ${error}`} and gave no access token.`)
}

async function postForm(io: SignInIo, url: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<Grant> {
  const answer = await io.fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(form).toString() })
  return granted(answer, new URL(url).host)
}

async function assertion(email: string, pem: string, keyId: string | undefined, nowMs: number): Promise<string> {
  const encode = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url')
  const now = Math.floor(nowMs / 1000)
  const signed = `${encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(keyId === undefined ? {} : { kid: keyId }) }))}.${encode(JSON.stringify({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }))}`
  const der = Buffer.from(pem.replace(/-----(?:BEGIN|END) [^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  return `${signed}.${encode(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signed))))}`
}

async function userOrServiceAccount(file: AdcFile, io: SignInIo, path: string): Promise<Grant> {
  if (file.type === 'authorized_user') {
    const [clientId, clientSecret, refreshToken] = [text(file.client_id), text(file.client_secret), text(file.refresh_token)]
    if (clientId === undefined || clientSecret === undefined || refreshToken === undefined) throw new Error(`${path} names no client or refresh token: ${SIGN_IN_AGAIN}.`)
    io.secret(clientSecret)
    io.secret(refreshToken)
    return postForm(io, TOKEN_URL, { grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken })
  }
  if (file.type === 'service_account') {
    const [email, pem] = [text(file.client_email), text(file.private_key)]
    if (email === undefined || pem === undefined) throw new Error(`${path} names no service account or private key: make a new key for the service account, then sign in again.`)
    io.secret(pem)
    const jwt = await assertion(email, pem, text(file.private_key_id), io.now())
    io.secret(jwt)
    return postForm(io, TOKEN_URL, { grant_type: JWT_BEARER, assertion: jwt })
  }
  throw new Error(`${path} holds credentials of type ${String(file.type)}, which Mercury does not read: ${SIGN_IN_AGAIN}.`)
}

export async function mintFromFile(read: { path: string; file: AdcFile }, io: SignInIo, rotated: string | undefined): Promise<Minted> {
  const { path, file } = read
  const project = text(file.quota_project_id) ?? text(file.project_id)
  const minted = (grant: Grant, extra: Partial<Minted> = {}): Minted => ({ accessToken: text(grant.access_token)!, expiresAtMs: io.now() + (typeof grant.expires_in === 'number' ? grant.expires_in : 3600) * 1000, ...(project === undefined ? {} : { project }), ...extra })
  if (file.type === 'external_account_authorized_user') {
    const [clientId, clientSecret, refreshToken, tokenUrl] = [text(file.client_id), text(file.client_secret), text(file.refresh_token), text(file.token_url)]
    if (clientId === undefined || clientSecret === undefined || refreshToken === undefined || tokenUrl === undefined) throw new Error(`${path} names no client, refresh token or token address: ${SIGN_IN_AGAIN}.`)
    const address = URL.canParse(tokenUrl) ? new URL(tokenUrl) : undefined
    if (address?.protocol !== 'https:' || address.port !== '' || address.username !== '' || !isGoogleTokenHost(address.hostname)) throw new Error(`${path} names ${tokenUrl} as its token address, which is not an https address of googleapis.com: ${SIGN_IN_AGAIN}.`)
    io.field('tokenHost', address.hostname)
    io.secret(clientSecret)
    io.secret(refreshToken)
    const grant = await postForm(io, address.href, { grant_type: 'refresh_token', refresh_token: rotated ?? refreshToken }, { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` })
    const next = text(grant.refresh_token)
    return minted(grant, { tokenHost: address.hostname, ...(next === undefined ? (rotated === undefined ? {} : { rotated }) : { rotated: next }) })
  }
  if (file.type === 'impersonated_service_account') {
    const target = IMPERSONATION.exec(text(file.service_account_impersonation_url) ?? '')?.[1]
    const source = file.source_credentials
    if (target === undefined || source === null || typeof source !== 'object' || Array.isArray(source)) throw new Error(`${path} names no service account to act as, or no credentials to act from: ${SIGN_IN_AGAIN}.`)
    const from = await userOrServiceAccount(source as AdcFile, io, path)
    const sourceToken = text(from.access_token)!
    io.secret(sourceToken)
    const answer = await io.fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${target}:generateAccessToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sourceToken}` },
      body: JSON.stringify({ delegates: Array.isArray(file.delegates) ? file.delegates : [], scope: [SCOPE], lifetime: '3600s' }),
    })
    const body = (await answer.json().catch(passedOverAs({}))) as { accessToken?: unknown; expireTime?: unknown }
    const accessToken = text(body.accessToken)
    if (!answer.ok || accessToken === undefined) throw new Error(`iamcredentials.googleapis.com answered HTTP ${answer.status} and gave no access token for ${target}: check that your account may act as it, then sign in again.`)
    const expires = Date.parse(text(body.expireTime) ?? '')
    return { accessToken, expiresAtMs: Number.isNaN(expires) ? io.now() + 3_600_000 : expires, ...(project === undefined ? {} : { project }) }
  }
  return minted(await userOrServiceAccount(file, io, path))
}

export async function renewFromFile(login: Login, io: SignInIo): Promise<Login> {
  const read = readAdcFile(io)
  if (read === undefined) throw new SignInEnded(`gcloud's Application Default Credentials file is gone: ${SIGN_IN_AGAIN}`)
  const minted = await mintFromFile(read, io, login.secrets?.refresh)
  return {
    ...login,
    accessToken: minted.accessToken,
    expiresAtMs: minted.expiresAtMs,
    fields: { ...login.fields, ...(minted.tokenHost === undefined ? {} : { tokenHost: minted.tokenHost }) },
    ...(minted.rotated === undefined ? {} : { secrets: { ...login.secrets, refresh: minted.rotated } }),
  }
}
