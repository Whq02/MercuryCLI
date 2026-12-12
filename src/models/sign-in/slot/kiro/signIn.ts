import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import { SignInEnded, type GrantPoll, type Login, type SignIn, type SignInFlows, type SignInIo, type SignInUi } from '../signIn.js'
import { API_KEY_PREFIX, BOOTSTRAP_REGIONS, BUILDER_ID_REGION, BUILDER_ID_START_URL, SOCIAL_AUTH, isRegion, kiroHosts, oidcBase, portalHost, profileRegion, profileRegions, runtimeBase } from './addresses.js'
import { SOCIAL_HEADERS, oidcHeaders } from './identity.js'
import type { KiroProfile } from './management.js'

type Method = 'idc' | 'builder' | 'key' | 'google' | 'github'
type Answer = { ok: boolean; status: number; data?: Record<string, unknown> }

const SCOPES: readonly string[] = ['codewhisperer:completions', 'codewhisperer:analysis', 'codewhisperer:conversations']
const SOCIAL_DEFAULT_PROFILE = 'arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK'
const TOKEN_LIFETIME_MS = 3_600_000
const ENDED_BY_AWS: ReadonlySet<string> = new Set(['invalid_grant', 'InvalidGrantException', 'expired_token', 'ExpiredTokenException', 'invalid_client', 'InvalidClientException'])

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

async function post(io: SignInIo, url: string, body: unknown, headers: Record<string, string>): Promise<Answer> {
  const answer = await io.fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  const data = record(await answer.json().catch(passedOverAs(undefined)))
  return { ok: answer.ok, status: answer.status, ...(data !== undefined ? { data } : {}) }
}

function text(data: Record<string, unknown> | undefined, key: string, what: string): string {
  const value = data?.[key]
  if (typeof value !== 'string' || value === '') throw new Error(`${what} came without its ${key}; try again.`)
  return value
}

function positive(data: Record<string, unknown> | undefined, key: string, what: string): number {
  const value = data?.[key]
  if (typeof value !== 'number' || !(value > 0)) throw new Error(`${what} came without its ${key}; try again.`)
  return value
}

function tokensOf(data: Record<string, unknown> | undefined, now: number, standing?: string): { accessToken: string; refreshToken: string; expiresAtMs: number } {
  const accessToken = text(data, 'accessToken', "Kiro's token answer")
  const refreshToken = typeof data?.refreshToken === 'string' && data.refreshToken !== '' ? data.refreshToken : standing
  if (refreshToken === undefined) throw new Error("Kiro's token answer came without its refreshToken; try again.")
  const at = typeof data?.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN
  const expiresAtMs = typeof data?.expiresIn === 'number' && data.expiresIn > 0 ? now + data.expiresIn * 1000 : at > now ? at : now + TOKEN_LIFETIME_MS
  return { accessToken, refreshToken, expiresAtMs }
}

async function pickProfile(ui: SignInUi, profiles: readonly KiroProfile[]): Promise<KiroProfile> {
  if (profiles.length === 1) return profiles[0]!
  const arn = await ui.ask({ name: 'profile', label: 'Your Kiro profile', choices: profiles.map(profile => ({ value: profile.arn, label: profile.name ?? profile.arn.slice(profile.arn.lastIndexOf('/') + 1) })) })
  return profiles.find(profile => profile.arn === arn)!
}

async function awsLogin(ui: SignInUi, io: SignInIo, flows: SignInFlows, method: 'idc' | 'builder', startUrl: string, oidcRegion: string): Promise<Login> {
  const oidc = oidcBase(oidcRegion)
  const client = await post(io, `${oidc}/client/register`, { clientName: 'Kiro CLI', clientType: 'public', scopes: SCOPES }, oidcHeaders())
  if (!client.ok) throw new Error(`AWS did not register Kiro's sign-in in ${oidcRegion} (HTTP ${client.status}); try again.`)
  const clientId = text(client.data, 'clientId', "AWS's client registration")
  const clientSecret = text(client.data, 'clientSecret', "AWS's client registration")
  io.secret(clientSecret)
  const device = await post(io, `${oidc}/device_authorization`, { clientId, clientSecret, startUrl }, oidcHeaders())
  if (!device.ok) throw new Error(`AWS did not start the sign-in (HTTP ${device.status})${method === 'idc' ? ': check the Start URL and the Region' : ''}; nothing was stored.`)
  const deviceCode = text(device.data, 'deviceCode', "AWS's device authorization")
  io.secret(deviceCode)
  ui.open({ url: text(device.data, 'verificationUriComplete', "AWS's device authorization"), code: text(device.data, 'userCode', "AWS's device authorization") })
  const granted = await flows.wait({
    intervalMs: positive(device.data, 'interval', "AWS's device authorization") * 1000,
    expiresInMs: positive(device.data, 'expiresIn', "AWS's device authorization") * 1000,
    poll: async (): Promise<GrantPoll<Record<string, unknown>>> => {
      const answer = await post(io, `${oidc}/token`, { clientId, clientSecret, deviceCode, grantType: 'urn:ietf:params:oauth:grant-type:device_code' }, oidcHeaders())
      const error = answer.data?.error
      if (error === 'authorization_pending') return { state: 'pending' }
      if (error === 'slow_down') return { state: 'slow-down' }
      if (error === 'access_denied') throw new Error('The Kiro sign-in was declined in the browser; nothing was stored.')
      if (error === 'expired_token') throw new Error("Kiro's code ran out before it was approved; start the sign-in again.")
      if (!answer.ok || answer.data === undefined) throw new Error(`AWS refused the sign-in (HTTP ${answer.status}${typeof error === 'string' ? `, ${error}` : ''}); nothing was stored.`)
      return { state: 'granted', value: answer.data }
    },
  })
  const login = { ...tokensOf(granted, io.now()), secrets: { clientSecret }, fields: { method, oidcRegion, clientId } }
  if (method === 'builder') return { ...login, fields: { ...login.fields, region: BUILDER_ID_REGION } }
  const { listProfiles } = await import('./management.js')
  const profiles = await listProfiles(io, login.accessToken, profileRegions(oidcRegion))
  if (profiles.length === 0) throw new Error('Kiro lists no profile for this account: ask whoever runs your Identity Center to give you Kiro, then sign in again.')
  const profile = await pickProfile(ui, profiles)
  return { ...login, ...(profile.name !== undefined ? { who: profile.name } : {}), fields: { ...login.fields, startUrl, region: profileRegion(profile.arn)!, profileArn: profile.arn } }
}

async function socialLogin(ui: SignInUi, io: SignInIo, flows: SignInFlows, method: 'google' | 'github'): Promise<Login> {
  const named = method === 'github' ? 'GitHub' : 'Google'
  const device = await post(io, `${SOCIAL_AUTH}/oauth/device/authorization`, { clientId: 'Kiro-CLI', loginProvider: method === 'github' ? 'Github' : 'Google' }, { ...SOCIAL_HEADERS })
  if (!device.ok) throw new Error(`Kiro did not start the ${named} sign-in (HTTP ${device.status}); try again.`)
  const deviceCode = text(device.data, 'deviceCode', "Kiro's device authorization")
  io.secret(deviceCode)
  ui.open({ url: text(device.data, 'verificationUriComplete', "Kiro's device authorization"), code: text(device.data, 'userCode', "Kiro's device authorization") })
  const granted = await flows.wait({
    intervalMs: positive(device.data, 'intervalInMilliseconds', "Kiro's device authorization"),
    expiresInMs: positive(device.data, 'expiresInMilliseconds', "Kiro's device authorization"),
    poll: async (): Promise<GrantPoll<Record<string, unknown>>> => {
      const answer = await post(io, `${SOCIAL_AUTH}/oauth/device/poll`, { deviceCode, clientId: 'Kiro-CLI' }, { ...SOCIAL_HEADERS })
      if (!answer.ok) throw new Error(`Kiro did not answer the sign-in check (HTTP ${answer.status}); start it again.`)
      if (answer.data?.status === 'authorization_pending') return { state: 'pending' }
      if (answer.data?.status === 'slow_down') return { state: 'slow-down' }
      if (typeof answer.data?.accessToken !== 'string' || answer.data.accessToken === '') throw new Error(`The ${named} sign-in to Kiro was not completed; nothing was stored.`)
      return { state: 'granted', value: answer.data }
    },
  })
  const tokens = tokensOf(granted, io.now())
  let profile: KiroProfile = { arn: SOCIAL_DEFAULT_PROFILE }
  if (profileRegion(granted.profileArn) !== undefined) profile = { arn: granted.profileArn as string }
  else {
    const { listProfiles } = await import('./management.js')
    const profiles = await listProfiles(io, tokens.accessToken, BOOTSTRAP_REGIONS)
    if (profiles.length > 0) profile = await pickProfile(ui, profiles)
  }
  return { ...tokens, ...(profile.name !== undefined ? { who: profile.name } : {}), fields: { method, region: profileRegion(profile.arn)!, profileArn: profile.arn } }
}

async function keyLogin(ui: SignInUi, io: SignInIo): Promise<Login> {
  const key = await ui.ask({ name: 'key', label: 'Kiro API key', hint: 'ksk_…, made on app.kiro.dev under API Keys', secret: 'masked' })
  if (!key.startsWith(API_KEY_PREFIX)) throw new Error('A Kiro API key starts with ksk_; nothing was stored.')
  const pinned = io.env.KIRO_API_REGION?.trim()
  if (pinned && !isRegion(pinned)) throw new Error(`KIRO_API_REGION is ${pinned}, which is not an AWS Region; nothing was stored.`)
  const { keyRegion, kiroModels } = await import('./management.js')
  const region = pinned || (await keyRegion(io, key))
  if (!region) throw new Error(`Kiro took this key in neither ${BOOTSTRAP_REGIONS.join(' nor ')} alone: check the key, or set KIRO_API_REGION to its AWS Region, then sign in again.`)
  io.field('region', region)
  const login: Login = { accessToken: key, fields: { method: 'key', region } }
  if ((await kiroModels(io, login, region)).length === 0) throw new Error(`Kiro lists no model for this key in ${region}; nothing was stored.`)
  return login
}

async function renewed(login: Login, io: SignInIo): Promise<Login> {
  const method = login.fields?.method
  if (method === 'key' || login.refreshToken === undefined) throw new SignInEnded('Kiro refused this API key')
  if (method === 'google' || method === 'github') {
    const answer = await post(io, `${SOCIAL_AUTH}/refreshToken`, { refreshToken: login.refreshToken }, { ...SOCIAL_HEADERS })
    if (answer.status === 400 || answer.status === 401) throw new SignInEnded(`Kiro answered HTTP ${answer.status} to the renewal`)
    if (!answer.ok) throw new Error(`Kiro did not renew the sign-in (HTTP ${answer.status})`)
    const profileArn = profileRegion(answer.data?.profileArn) !== undefined ? (answer.data!.profileArn as string) : login.fields?.profileArn
    const region = profileRegion(profileArn)
    if (region === undefined) throw new SignInEnded('Kiro left this sign-in with no profile')
    return { ...login, ...tokensOf(answer.data, io.now(), login.refreshToken), fields: { ...login.fields, profileArn: profileArn!, region } }
  }
  const clientId = login.fields?.clientId
  const clientSecret = login.secrets?.clientSecret
  const oidcRegion = login.fields?.oidcRegion
  if (clientId === undefined || clientSecret === undefined || !isRegion(oidcRegion)) throw new SignInEnded('this sign-in was stored without what renews it')
  const answer = await post(io, `${oidcBase(oidcRegion)}/token`, { grantType: 'refresh_token', refreshToken: login.refreshToken, clientId, clientSecret }, oidcHeaders())
  if (!answer.ok) {
    const code = String(answer.data?.error ?? answer.data?.__type ?? '').split('#').at(-1) ?? ''
    if (ENDED_BY_AWS.has(code)) throw new SignInEnded(`AWS answered ${code} to the renewal`)
    throw new Error(`AWS did not renew the sign-in (HTTP ${answer.status})`)
  }
  return { ...login, ...tokensOf(answer.data, io.now(), login.refreshToken) }
}

export const signIn: SignIn = {
  id: 'kiro',
  label: 'Kiro',
  how: 'AWS, Google or GitHub sign-in, or a Kiro API key',
  hosts: kiroHosts,
  sharedEnv: ['KIRO_API_KEY'],
  plainEnv: ['KIRO_API_REGION'],
  sources: [
    { url: 'https://kiro.dev/docs/getting-started/authentication/', read: '2026-12-04' },
    { url: 'https://kiro.dev/pricing/', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_StartDeviceAuthorization.html', read: '2026-12-05' },
    { url: 'https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html', read: '2026-12-05' },
  ],
  start: async (ui, io, flows) => {
    const method = (await ui.ask({
      name: 'method',
      label: 'How you sign in to Kiro',
      choices: [
        { value: 'idc', label: "IAM Identity Center, your organization's AWS access portal" },
        { value: 'builder', label: 'AWS Builder ID, a personal account' },
        { value: 'key', label: 'a Kiro API key (ksk_…), on a paid plan' },
        { value: 'google', label: 'Google' },
        { value: 'github', label: 'GitHub' },
      ],
    })) as Method
    if (method === 'key') return keyLogin(ui, io)
    if (method === 'google' || method === 'github') return socialLogin(ui, io, flows, method)
    if (method === 'builder') return awsLogin(ui, io, flows, 'builder', BUILDER_ID_START_URL, BUILDER_ID_REGION)
    const startUrl = await ui.ask({ name: 'startUrl', label: "Your AWS access portal's Start URL", hint: 'https://…awsapps.com/start' })
    if (portalHost(startUrl) === undefined) throw new Error(`${startUrl} is not the https address of an AWS access portal (….awsapps.com or ….app.aws); nothing was stored.`)
    const oidcRegion = await ui.ask({ name: 'oidcRegion', label: 'The AWS Region of your Identity Center', hint: 'such as us-east-1' })
    if (!isRegion(oidcRegion)) throw new Error(`${oidcRegion} is not an AWS Region; nothing was stored.`)
    return awsLogin(ui, io, flows, 'idc', startUrl, oidcRegion)
  },
  ambient: env => {
    const key = env.KIRO_API_KEY?.trim()
    if (!key) return undefined
    const region = env.KIRO_API_REGION?.trim()
    if (!region) return { envName: 'KIRO_API_KEY', lacks: 'KIRO_API_REGION' }
    return key.startsWith(API_KEY_PREFIX) && isRegion(region) ? { login: { accessToken: key, fields: { method: 'key', region } }, envName: 'KIRO_API_KEY' } : undefined
  },
  refresh: (login, io) => renewed(login, io),
  wire: login => {
    const region = isRegion(login.fields?.region) ? login.fields.region : BUILDER_ID_REGION
    return {
      baseUrl: runtimeBase(region),
      dialect: 'chat-completions',
      models: [],
      liveList: true,
      list: async io => (await import('./management.js')).kiroModels(io, login, region),
      stream: async function* (options, messages, io) {
        const { kiroTurn } = await import('./turn.js')
        yield* kiroTurn(login, region, options, messages, io)
      },
    }
  },
}
