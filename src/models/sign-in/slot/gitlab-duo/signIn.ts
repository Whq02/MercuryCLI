import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { Login, Loopback, SignIn, SignInIo, SignInModel } from '../signIn.js'

const BUNDLED_APP = 'da4edff2e6ebd2bc3208611e2768bc1c1dd7be791dc5ff26ca34ca9ee44f7d4b'
const GITLAB = 'https://gitlab.com'
const TOKEN_URL = `${GITLAB}/oauth/token`
const GATEWAY = 'https://cloud.gitlab.com/ai/v1/proxy/openai/v1'
const DUO_TOKEN_MS = 25 * 60 * 1000
const GITLAB_MARGIN_MS = 5 * 60 * 1000
const LOOPBACK: Loopback = { host: 'localhost', port: 8080, path: '/callback' }
const CODEX = /-codex$/
const LATER_EFFORTS = ['low', 'medium', 'high', 'xhigh']
const MODELS: readonly SignInModel[] = [
  { id: 'gpt-5.4-2026-03-05', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: LATER_EFFORTS },
  { id: 'gpt-5.4-mini', contextWindow: 400000, maxOutputTokens: 128000, images: true, efforts: LATER_EFFORTS },
  { id: 'gpt-5.4-nano', contextWindow: 400000, maxOutputTokens: 128000, images: true, efforts: LATER_EFFORTS },
  { id: 'gpt-5.3-codex', contextWindow: 272000, maxOutputTokens: 128000, images: true, efforts: LATER_EFFORTS },
  { id: 'gpt-5.2-2025-12-11', contextWindow: 400000, maxOutputTokens: 128000, images: true, efforts: LATER_EFFORTS },
  { id: 'gpt-5.1-2025-11-13', contextWindow: 400000, maxOutputTokens: 128000, images: true, efforts: ['minimal', 'low', 'medium', 'high'] },
]

type Row = Record<string, unknown>
type Duo = { token: string; routing: Readonly<Record<string, string>> }

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function redirectOf(typed: string | undefined): Loopback | { uri: string } {
  if (typed === undefined || !URL.canParse(typed)) return LOOPBACK
  const url = new URL(typed)
  if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port !== '') return { host: url.hostname, port: Number(url.port), path: url.pathname }
  return { uri: typed }
}

function routingOf(login: Login): Readonly<Record<string, string>> {
  const fields = login.fields?.routing
  if (fields === undefined) return {}
  try {
    return Object.fromEntries(Object.entries(record(JSON.parse(fields))).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}

async function duoToken(io: SignInIo, gitlabToken: string): Promise<Duo | undefined> {
  const answer = await io.fetch(`${GITLAB}/api/v4/ai/third_party_agents/direct_access`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${gitlabToken}` },
    body: JSON.stringify({ feature_flags: { DuoAgentPlatformNext: true } }),
  })
  if (answer.status === 401) {
    await answer.body?.cancel()
    return undefined
  }
  if (answer.status === 403) {
    await answer.body?.cancel()
    throw new Error('GitLab Duo is not turned on for this GitLab account (HTTP 403). Turn on GitLab Duo for your account or its group, then sign in again.')
  }
  if (!answer.ok) {
    await answer.body?.cancel()
    throw new Error(`GitLab did not hand out a GitLab Duo token (HTTP ${answer.status}).`)
  }
  const body = record(await answer.json().catch(passedOverAs(undefined)))
  const token = text(body.token)
  if (token === undefined) throw new Error('GitLab answered with no GitLab Duo token.')
  io.secret(token)
  return { token, routing: Object.fromEntries(Object.entries(record(body.headers)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
}

function joined(gitlab: Login, duo: Duo, now: number, kept: Readonly<Record<string, string>>, who: string | undefined): Login {
  return {
    accessToken: duo.token,
    ...(gitlab.refreshToken !== undefined ? { refreshToken: gitlab.refreshToken } : {}),
    expiresAtMs: now + DUO_TOKEN_MS,
    ...(who !== undefined ? { who } : {}),
    fields: { ...kept, routing: JSON.stringify(duo.routing), ...(gitlab.expiresAtMs !== undefined ? { gitlabExpires: String(gitlab.expiresAtMs) } : {}) },
    secrets: { gitlab: gitlab.accessToken },
  }
}

export const signIn: SignIn = {
  id: 'gitlab-duo',
  label: 'GitLab Duo',
  how: 'browser sign-in to gitlab.com',
  hosts: () => ['gitlab.com', 'cloud.gitlab.com'],
  plainEnv: ['GITLAB_CLIENT_ID', 'GITLAB_REDIRECT_URI'],
  note: 'GPT models through GitLab Duo; Claude models are not offered yet',
  sources: [
    { url: 'https://docs.gitlab.com/api/oauth2/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/user/duo_agent_platform/agents/external/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/administration/gitlab_duo/configure/', read: '2026-12-05' },
    { url: 'https://docs.gitlab.com/subscriptions/subscription-add-ons/', read: '2026-12-04' },
  ],
  start: async (_ui, io, flows) => {
    const client = text(io.env.GITLAB_CLIENT_ID) ?? BUNDLED_APP
    const { login, redirectUri } = await flows.browser({ authorizeUrl: `${GITLAB}/oauth/authorize`, tokenUrl: TOKEN_URL, clientId: client, scope: 'api', redirect: redirectOf(text(io.env.GITLAB_REDIRECT_URI)) })
    const user = await io.fetch(`${GITLAB}/api/v4/user`, { headers: { accept: 'application/json', authorization: `Bearer ${login.accessToken}` } })
    const who = user.ok ? text(record(await user.json().catch(passedOverAs(undefined))).username) : undefined
    if (!user.ok) await user.body?.cancel()
    const duo = await duoToken(io, login.accessToken)
    if (duo === undefined) throw new Error('GitLab refused the token it had just given (HTTP 401); start the sign-in again.')
    return joined(login, duo, io.now(), { client, redirect: redirectUri }, who)
  },
  refresh: async (login, io, flows) => {
    const kept = { client: login.fields?.client ?? BUNDLED_APP, redirect: login.fields?.redirect ?? `http://${LOOPBACK.host}:${LOOPBACK.port}${LOOPBACK.path}` }
    const standing = login.secrets?.gitlab
    const gitlabExpires = Number(login.fields?.gitlabExpires ?? 0)
    if (standing !== undefined && gitlabExpires - io.now() > GITLAB_MARGIN_MS) {
      const duo = await duoToken(io, standing)
      if (duo !== undefined) return joined({ accessToken: standing, ...(login.refreshToken !== undefined ? { refreshToken: login.refreshToken } : {}), expiresAtMs: gitlabExpires }, duo, io.now(), kept, login.who)
    }
    const gitlab = await flows.renew({ tokenUrl: TOKEN_URL, clientId: kept.client, tokenParams: { redirect_uri: kept.redirect } }, { accessToken: standing ?? login.accessToken, ...(login.refreshToken !== undefined ? { refreshToken: login.refreshToken } : {}) })
    const duo = await duoToken(io, gitlab.accessToken)
    if (duo === undefined) throw new Error('GitLab refused the token it had just renewed (HTTP 401).')
    return joined(gitlab, duo, io.now(), kept, login.who)
  },
  wire: login => ({
    baseUrl: GATEWAY,
    dialect: 'chat-completions',
    models: MODELS,
    liveList: false,
    route: model => (CODEX.test(model) ? { dialect: 'responses' } : undefined),
    wrap: send => (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      for (const [name, value] of Object.entries(routingOf(login))) if (!headers.has(name)) headers.set(name, value)
      return send(input, { ...init, headers })
    }) as typeof fetch,
  }),
}
