import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { Login, SignIn, SignInIo } from '../signIn.js'
import { droidTurn, GEMINI, identityHeaders, RESPONSES, SEATS, type InferenceRegion } from './turn.js'

const CLIENT = 'client_01HNM792M5G5G1A2THWPXKFMXB'
const DEVICE_URL = 'https://api.workos.com/user_management/authorize/device'
const TOKEN_URL = 'https://api.workos.com/user_management/authenticate'
const DAY_MS = 86_400_000

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function claimsOf(token: string): Row {
  const payload = token.split('.')[1]
  if (payload === undefined) return {}
  try {
    return record(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function apiOf(residency: string | undefined): string {
  return residency === 'eu' ? 'https://api.eu.factory.ai' : 'https://api.factory.ai'
}

function regionOf(word: string | undefined): InferenceRegion {
  return word === 'us' || word === 'eu' ? word : 'global'
}

function timed(login: Login, now: number): Login {
  const expiry = claimsOf(login.accessToken).exp
  return { ...login, expiresAtMs: typeof expiry === 'number' && expiry > 0 ? expiry * 1000 : now + DAY_MS }
}

async function whoami(io: SignInIo, login: Login, org: string | undefined, residency: string | undefined): Promise<{ status: number; org?: string; residency?: string; inference?: string }> {
  const answer = await io.fetch(`${apiOf(residency)}/api/cli/whoami`, { headers: { accept: 'application/json', authorization: `Bearer ${login.accessToken}`, 'x-factory-whoami-extended': 'true', ...(org !== undefined ? { 'x-factory-org-id': org } : {}) } })
  if (!answer.ok) {
    await answer.body?.cancel()
    return { status: answer.status }
  }
  const body = record(await answer.json().catch(passedOverAs(undefined)))
  const named = text(body.orgId) ?? org
  const place = body.region === 'eu' || body.region === 'global' ? body.region : undefined
  const inference = body.inferenceRegion === 'global' || body.inferenceRegion === 'eu' || body.inferenceRegion === 'us' ? body.inferenceRegion : undefined
  return { status: answer.status, ...(named !== undefined ? { org: named } : {}), ...(place !== undefined ? { residency: place } : {}), ...(inference !== undefined ? { inference } : {}) }
}

async function workosOrganization(io: SignInIo, login: Login): Promise<string | undefined> {
  const answer = await io.fetch(`${apiOf(undefined)}/api/cli/org`, { headers: { accept: 'application/json', authorization: `Bearer ${login.accessToken}` } })
  if (!answer.ok) {
    await answer.body?.cancel()
    return undefined
  }
  const listed = record(await answer.json().catch(passedOverAs(undefined))).workosOrgIds
  return Array.isArray(listed) ? text(listed[0]) : undefined
}

export const signIn: SignIn = {
  id: 'factory-droid',
  label: 'Factory Droid',
  how: 'device-code sign-in',
  hosts: () => ['api.workos.com', 'auth.factory.ai', 'api.factory.ai', 'api.eu.factory.ai'],
  note: 'draws on your Factory plan; Claude models are not offered yet',
  sources: [
    { url: 'https://workos.com/docs/reference/authkit/cli-auth', read: '2026-12-04' },
    { url: 'https://workos.com/docs/authkit/cli-auth', read: '2026-12-05' },
    { url: 'https://docs.factory.com/openapi.json', read: '2026-12-05' },
    { url: 'https://docs.factory.com/droid-cli/quickstart', read: '2026-12-04' },
    { url: 'https://factory.com/pricing', read: '2026-12-04' },
  ],
  start: async (_ui, io, flows) => {
    const granted = await flows.device({ deviceUrl: DEVICE_URL, tokenUrl: TOKEN_URL, clientId: CLIENT })
    if (granted.login.refreshToken === undefined) throw new Error('Factory answered with no refresh token, so nothing was stored; start the sign-in again.')
    const user = record(granted.body.user)
    const who = text(user.email) ?? text(claimsOf(granted.login.accessToken).email)
    let login = timed(granted.login, io.now())
    let workos = text(granted.body.organization_id)
    let scope = await whoami(io, login, text(claimsOf(login.accessToken).external_org_id), undefined)
    if (scope.org === undefined && workos === undefined) {
      workos = await workosOrganization(io, login)
      if (workos !== undefined) {
        login = timed(await flows.renew({ tokenUrl: TOKEN_URL, clientId: CLIENT, tokenParams: { organization_id: workos } }, login), io.now())
        scope = await whoami(io, login, text(claimsOf(login.accessToken).external_org_id), undefined)
      }
    }
    if (scope.org === undefined) throw new Error(`Factory did not name an organization for this account (HTTP ${scope.status}); sign in to Factory once in the browser, then start this sign-in again.`)
    return {
      ...login,
      ...(who !== undefined ? { who } : {}),
      fields: { org: scope.org, ...(scope.residency !== undefined ? { residency: scope.residency } : {}), ...(scope.inference !== undefined ? { inference: scope.inference } : {}), ...(workos !== undefined ? { workos } : {}) },
    }
  },
  refresh: async (login, io, flows) => {
    const workos = login.fields?.workos
    return timed(await flows.renew({ tokenUrl: TOKEN_URL, clientId: CLIENT, ...(workos !== undefined ? { tokenParams: { organization_id: workos } } : {}) }, login), io.now())
  },
  wire: login => {
    const region = regionOf(login.fields?.inference ?? (login.fields?.residency === 'eu' ? 'eu' : undefined))
    const api = apiOf(login.fields?.residency)
    const identity = identityHeaders(login.fields?.org ?? text(claimsOf(login.accessToken).external_org_id))
    return {
      baseUrl: `${api}/api/llm/o/v1`,
      dialect: 'chat-completions',
      headers: identity,
      models: SEATS.filter(seat => seat.upstreams[region] !== undefined).map(seat => seat.model),
      liveList: false,
      alwaysSend: { temperature: 1 },
      needsReasoningBack: ['.'],
      route: model => (RESPONSES.test(model) ? { dialect: 'responses' } : undefined),
      wrap: send => (async (input: string | URL | Request, init?: RequestInit) => {
        const turn = typeof init?.body === 'string' ? await droidTurn(init.body, region) : undefined
        if (turn === undefined) return send(input, init)
        const headers = new Headers(init?.headers)
        for (const [name, value] of Object.entries(turn.headers)) headers.set(name, value)
        return send(input, { ...init, body: turn.body, headers })
      }) as typeof fetch,
      stream: (options, messages, io) =>
        GEMINI.test(options.request.model)
          ? (async function* () {
              const { droidGemini } = await import('./gemini.js')
              yield* droidGemini(options, messages, io, { api, region, headers: identity })
            })()
          : undefined,
    }
  },
}
