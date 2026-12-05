import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn, SignInIo } from '../signIn.js'

const CLIENT = 'client_P8X5CMWmlaRO9gyO-KSqtg'
const BIZ = 'https://api.z.ai'
const KEY_NAME = 'mercury'

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function unwrapped(body: unknown, what: string): unknown {
  const envelope = record(body)
  if (!('code' in envelope) && !('success' in envelope)) return body
  const code = envelope.code
  const ok = envelope.success !== false && (code === undefined || code === null || code === 0 || code === 200 || code === '0' || code === '200')
  if (!ok) throw new Error(`Z.AI did not ${what} (${text(envelope.msg) ?? `code ${String(code)}`}).`)
  return 'data' in envelope ? envelope.data : envelope
}

async function called(io: SignInIo, url: string, what: string, sent: { token?: string; body?: Row } = {}): Promise<unknown> {
  const answer = await io.fetch(url, {
    method: sent.body === undefined ? 'GET' : 'POST',
    headers: { accept: 'application/json', ...(sent.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(sent.token !== undefined ? { authorization: `Bearer ${sent.token}` } : {}) },
    ...(sent.body !== undefined ? { body: JSON.stringify(sent.body) } : {}),
  })
  if (!answer.ok) {
    await answer.body?.cancel()
    throw new Error(`Z.AI did not ${what} (HTTP ${answer.status}).`)
  }
  return unwrapped(await answer.json().catch(passedOverAs(undefined)), what)
}

function keysOf(listed: unknown): Row[] {
  if (Array.isArray(listed)) return listed.map(record)
  const holder = record(listed)
  const field = ['list', 'keys', 'apiKeys', 'records'].find(name => Array.isArray(holder[name]))
  return field === undefined ? [] : (holder[field] as unknown[]).map(record)
}

function held(io: SignInIo, value: string | undefined, missing: string): string {
  if (value === undefined) throw new Error(missing)
  io.secret(value)
  return value
}

export const signIn: SignIn = {
  id: 'zai-coding-plan',
  label: 'Z.AI GLM Coding Plan',
  how: 'browser sign-in, finished by pasting the zcode:// address',
  hosts: () => ['chat.z.ai', 'zcode.z.ai', 'api.z.ai'],
  offUnless: 'credentials.zaiCodingPlanSignInAtOwnRisk',
  offNote: 'It makes an API key in your Z.AI account, and whether Z.AI bills that key to your Coding Plan or pay-as-you-go is not yet known. A Coding Plan key pasted into /logins zai works today.',
  warning: 'This makes an API key in your Z.AI account, and whether Z.AI bills that key to your Coding Plan or pay-as-you-go is not yet known.',
  note: 'makes an API key named mercury in your Z.AI account',
  sources: [
    { url: 'https://docs.z.ai/devpack/overview', read: '2026-12-04' },
    { url: 'https://docs.z.ai/devpack/tool/others', read: '2026-12-04' },
    { url: 'https://docs.z.ai/devpack/notice/api-key-management', read: '2026-12-04' },
    { url: 'https://docs.z.ai/devpack/usage-policy', read: '2026-12-04' },
  ],
  start: async (_ui, io, flows) => {
    const { code, state, redirectUri } = await flows.code({ authorizeUrl: 'https://chat.z.ai/api/oauth/authorize', clientId: CLIENT, redirect: { uri: 'zcode://zai-auth/callback' }, pkce: false })
    const exchanged = record(await called(io, 'https://zcode.z.ai/api/v1/oauth/token', 'accept the sign-in', { body: { provider: 'zai', code, redirect_uri: redirectUri, state } }))
    const oauth = held(io, text(record(exchanged.zai).access_token), 'Z.AI answered the sign-in with no token; start it again.')
    const who = text(record(exchanged.user).email)
    const business = record(await called(io, `${BIZ}/api/auth/z/login`, 'open the account', { body: { token: oauth } }))
    const biz = held(io, text(business.access_token) ?? text(business.accessToken), 'Z.AI opened the account with no token; start the sign-in again.')
    const customer = record(await called(io, `${BIZ}/api/biz/customer/getCustomerInfo`, 'read the account', { token: biz }))
    const organizations = Array.isArray(customer.organizations) ? customer.organizations.map(record) : []
    const organization = organizations.find(each => each.isDefault === true) ?? organizations[0]
    const projects = Array.isArray(organization?.projects) ? organization.projects.map(record) : []
    const project = projects.find(each => each.isDefault === true) ?? projects[0]
    const organizationId = text(organization?.organizationId)
    const projectId = text(project?.projectId)
    if (organizationId === undefined || projectId === undefined) throw new Error('Z.AI names no organization or project for this account, so no key was made.')
    const keys = `${BIZ}/api/biz/v1/organization/${encodeURIComponent(organizationId)}/projects/${encodeURIComponent(projectId)}/api_keys`
    const standing = keysOf(await called(io, keys, "list the account's API keys", { token: biz })).find(key => key.name === KEY_NAME)
    const made = standing ?? record(await called(io, keys, 'make an API key', { token: biz, body: { name: KEY_NAME } }))
    const apiKey = held(io, text(made.apiKey), 'Z.AI made no API key; start the sign-in again.')
    const copied = record(await called(io, `${keys}/copy/${encodeURIComponent(apiKey)}`, 'hand over the API key', { token: biz }))
    const secretKey = held(io, text(copied.secretKey), 'Z.AI handed over no secret for the API key; start the sign-in again.')
    const key = `${apiKey}.${secretKey}`
    io.secret(key)
    return { accessToken: key, ...(who !== undefined ? { who } : {}) }
  },
  into: {
    family: 'zai',
    keep: async login => {
      const { writeStoredZaiApiKey } = await import('../../account-ledger/providerSecrets.js')
      writeStoredZaiApiKey(login.accessToken, 'coding')
    },
  },
}
