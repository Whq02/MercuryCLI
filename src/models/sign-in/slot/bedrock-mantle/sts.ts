import { SignInEnded, type SignInIo } from '../signIn.js'
import { signedHeaders, type AwsKeys } from './sigv4.js'

export type Minted = AwsKeys & { expiresAtMs?: number }

const FORM = 'application/x-www-form-urlencoded'
const VERSION = '2011-06-15'

export const stsHost = (region: string): string => `sts.${region}.amazonaws.com`

const decoded = (text: string): string => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

function tag(xml: string, name: string): string | undefined {
  const value = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1]?.trim()
  return value ? decoded(value) : undefined
}

const sessionName = (io: SignInIo): string => `mercury-${Math.floor(io.now() / 1000)}`

async function minted(io: SignInIo, answer: Response, asked: string, remedy: string): Promise<Minted> {
  const xml = await answer.text()
  if (!answer.ok) {
    const code = tag(xml, 'Code')
    const message = tag(xml, 'Message')
    const said = `AWS STS refused ${asked} (HTTP ${answer.status}${code === undefined ? '' : `, ${code}`}${message === undefined ? '' : `: ${message}`})`
    if (answer.status >= 500 || code === 'ThrottlingException' || code === 'IDPCommunicationError') throw new Error(`${said}; try again.`)
    throw new SignInEnded(`${said}: ${remedy}.`)
  }
  const accessKeyId = tag(xml, 'AccessKeyId')
  const secretAccessKey = tag(xml, 'SecretAccessKey')
  const sessionToken = tag(xml, 'SessionToken')?.replace(/\s+/g, '')
  const expiresAtMs = Date.parse(tag(xml, 'Expiration') ?? '')
  if (!accessKeyId || !secretAccessKey || !sessionToken || Number.isNaN(expiresAtMs)) throw new Error(`AWS STS answered ${asked} with no credentials.`)
  io.secret(secretAccessKey)
  io.secret(sessionToken)
  return { accessKeyId, secretAccessKey, sessionToken, expiresAtMs }
}

export async function assumeRole(io: SignInIo, region: string, source: AwsKeys, role: { arn: string; sessionName?: string; duration?: string; externalId?: string }, profile: string): Promise<Minted> {
  const url = `https://${stsHost(region)}/`
  const body = new URLSearchParams({ Action: 'AssumeRole', Version: VERSION, RoleArn: role.arn, RoleSessionName: role.sessionName ?? sessionName(io), ...(role.duration === undefined ? {} : { DurationSeconds: role.duration }), ...(role.externalId === undefined ? {} : { ExternalId: role.externalId }) }).toString()
  const answer = await io.fetch(url, { method: 'POST', headers: signedHeaders({ url, method: 'POST', body, contentType: FORM }, source, { region, service: 'sts' }, io.now()), body })
  return minted(io, answer, `to let the AWS profile ${profile} assume ${role.arn}`, "check the role's trust policy and that the profile's source credentials may call sts:AssumeRole on it, then sign in again")
}

export async function assumeRoleWithWebIdentity(io: SignInIo, region: string, identity: { arn: string; tokenFile: string; sessionName?: string }): Promise<Minted> {
  const token = io.readFile(identity.tokenFile)?.trim()
  if (!token) throw new SignInEnded(`AWS_WEB_IDENTITY_TOKEN_FILE names ${identity.tokenFile}, which holds no token: point it at the token your identity provider writes, then sign in again.`)
  io.secret(token)
  const body = new URLSearchParams({ Action: 'AssumeRoleWithWebIdentity', Version: VERSION, RoleArn: identity.arn, RoleSessionName: identity.sessionName ?? sessionName(io), WebIdentityToken: token }).toString()
  const answer = await io.fetch(`https://${stsHost(region)}/`, { method: 'POST', headers: { 'content-type': FORM }, body })
  return minted(io, answer, `the web identity token in ${identity.tokenFile} for ${identity.arn}`, 'check AWS_ROLE_ARN and that the token in AWS_WEB_IDENTITY_TOKEN_FILE is current, then sign in again')
}
