import { createHash } from 'node:crypto'
import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import { SignInEnded, type SignInIo } from '../signIn.js'
import type { Minted } from './sts.js'

export interface Sso {
  startUrl: string
  ssoRegion: string
  accountId: string
  roleName: string
  cache: string
}

export const SSO_CACHE = /^[0-9a-f]{40}\.json$/
export const ssoCacheName = (key: string): string => `${createHash('sha1').update(key, 'utf8').digest('hex')}.json`
export const portalHost = (region: string): string => `portal.sso.${region}.amazonaws.com`

function cachedToken(read: string | undefined, path: string, again: string): { accessToken: string; expiresAtMs: number } {
  if (read === undefined) throw new SignInEnded(`IAM Identity Center has no sign-in cached at ${path}: ${again}.`)
  let cached: unknown
  try {
    cached = JSON.parse(read)
  } catch {
    throw new SignInEnded(`${path} is not a sign-in Mercury can read: ${again}.`)
  }
  const { accessToken, expiresAt } = (cached ?? {}) as { accessToken?: unknown; expiresAt?: unknown }
  const expiresAtMs = typeof expiresAt === 'string' ? Date.parse(expiresAt) : Number.NaN
  if (typeof accessToken !== 'string' || accessToken === '' || Number.isNaN(expiresAtMs)) throw new SignInEnded(`${path} holds no access token: ${again}.`)
  return { accessToken, expiresAtMs }
}

export async function ssoCredentials(io: SignInIo, sso: Sso, path: string, profile: string): Promise<Minted> {
  const again = `run aws sso login --profile ${profile}, then sign in again`
  io.field('ssoRegion', sso.ssoRegion)
  io.field('ssoCache', sso.cache)
  const token = cachedToken(io.readFile(path), path, again)
  if (token.expiresAtMs <= io.now()) throw new SignInEnded(`IAM Identity Center's sign-in for ${sso.startUrl} has run out: ${again}.`)
  io.secret(token.accessToken)
  const host = portalHost(sso.ssoRegion)
  const answer = await io.fetch(`https://${host}/federation/credentials?account_id=${encodeURIComponent(sso.accountId)}&role_name=${encodeURIComponent(sso.roleName)}`, { headers: { 'x-amz-sso_bearer_token': token.accessToken } })
  if (answer.status === 401 || answer.status === 403 || answer.status === 404) throw new SignInEnded(`IAM Identity Center refused the role ${sso.roleName} in account ${sso.accountId} (HTTP ${answer.status}): check sso_account_id and sso_role_name, or ${again}.`)
  if (!answer.ok) throw new Error(`${host} answered HTTP ${answer.status} for the role ${sso.roleName} in account ${sso.accountId}; try again.`)
  const { roleCredentials: role } = (await answer.json().catch(passedOverAs({}))) as { roleCredentials?: { accessKeyId?: unknown; secretAccessKey?: unknown; sessionToken?: unknown; expiration?: unknown } }
  if (typeof role?.accessKeyId !== 'string' || typeof role.secretAccessKey !== 'string' || typeof role.sessionToken !== 'string' || typeof role.expiration !== 'number') throw new Error(`${host} gave no credentials for the role ${sso.roleName} in account ${sso.accountId}.`)
  io.secret(role.secretAccessKey)
  io.secret(role.sessionToken)
  return { accessKeyId: role.accessKeyId, secretAccessKey: role.secretAccessKey, sessionToken: role.sessionToken, expiresAtMs: role.expiration }
}
