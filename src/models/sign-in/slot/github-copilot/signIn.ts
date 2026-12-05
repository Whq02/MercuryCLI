import type { Login, SignIn, SignInIo, SignInModel } from '../signIn.js'

const OPENCODE_APP = 'Ov23li8tweQw6odWQebz'
const COPILOT_CLI_APP = 'Ov23ctDVkRmgkPke0Mmm'
const OAUTH_AGENT = 'copilot-developer-action/0.0.1'
const CLI = 'copilot/1.0.82'
const CHAT_SURFACE = 'copilot-chat'
const CLI_SURFACE = 'copilot-developer-cli'
const SURFACE = 'copilot-integration-id'
const LEARNED_SURFACE = 'surface'
const PERSONAL_API = 'https://api.githubcopilot.com'
const PUBLIC_HOSTS: ReadonlySet<string> = new Set(['', 'github.com', 'www.github.com', 'api.github.com'])
const TENANT = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ghe\.com$/
const RESPONSES = /^(?:grok-4\.|gpt-5|gpt-6|oswe|mai-)/
const MESSAGES = /^claude-(?:haiku|sonnet|opus|fable|mythos)-/
const CONSENT_BATCH = 5
const IDENTITY: Readonly<Record<string, string>> = {
  'user-agent': CLI,
  'editor-version': CLI,
  'copilot-harness-id': 'copilot-sdk',
  'openai-intent': 'conversation-agent',
  'x-github-api-version': '2026-08-01',
}

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function hostOf(typed: string | undefined): string {
  const text = typed?.trim().toLowerCase() ?? ''
  const address = text.includes('://') ? text : `https://${text}`
  return text !== '' && URL.canParse(address) ? new URL(address).hostname : text
}

function tenantOf(typed: string | undefined): string | undefined {
  const host = hostOf(typed)
  return TENANT.test(host) ? host : undefined
}

function apiOf(login: Login): string {
  const tenant = tenantOf(login.fields?.domain)
  return login.fields?.api ?? (tenant !== undefined ? `https://copilot-api.${tenant}` : PERSONAL_API)
}

function planApi(account: Row, tenant: string | undefined): string {
  const named = record(account.endpoints).api
  const url = typeof named === 'string' && URL.canParse(named) ? new URL(named) : undefined
  const ours = url !== undefined && url.protocol === 'https:' && url.username === '' && url.port === '' && url.search === '' && (url.hostname.endsWith('.githubcopilot.com') || (tenant !== undefined && url.hostname === `copilot-api.${tenant}`))
  if (ours) return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  return tenant !== undefined ? `https://copilot-api.${tenant}` : PERSONAL_API
}

async function readRow(io: SignInIo, url: string, headers: Readonly<Record<string, string>>): Promise<Row> {
  const answer = await io.fetch(url, { headers: { accept: 'application/json', ...headers } })
  if (!answer.ok) {
    await answer.body?.cancel()
    return {}
  }
  return record(await answer.json().catch(() => undefined))
}

async function modelRows(io: SignInIo, api: string, token: string): Promise<{ ok: boolean; status: number; rows: Row[] }> {
  const answer = await io.fetch(`${api}/models`, { headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...IDENTITY, [SURFACE]: CLI_SURFACE, 'x-initiator': 'user' } })
  if (!answer.ok) {
    await answer.body?.cancel()
    return { ok: false, status: answer.status, rows: [] }
  }
  const data = record(await answer.json().catch(() => undefined)).data
  return { ok: true, status: answer.status, rows: Array.isArray(data) ? data.map(record).filter(row => typeof row.id === 'string' && row.id !== '') : [] }
}

async function consent(io: SignInIo, signal: AbortSignal, api: string, token: string, surface: string, rows: readonly Row[]): Promise<void> {
  const asking = rows.flatMap(row => {
    const state = record(row.policy).state
    return typeof state === 'string' && state !== 'enabled' && state !== 'disabled' ? [String(row.id)] : []
  })
  for (let at = 0; at < asking.length; at += CONSENT_BATCH) {
    await Promise.allSettled(asking.slice(at, at + CONSENT_BATCH).map(async id => {
      const answer = await io.fetch(`${api}/models/${encodeURIComponent(id)}/policy`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}`, ...IDENTITY, [SURFACE]: surface, 'openai-intent': 'chat-policy', 'x-initiator': 'user', 'x-interaction-type': 'chat-policy' },
        body: JSON.stringify({ state: 'enabled' }),
      })
      await answer.body?.cancel()
    }))
    signal.throwIfAborted()
  }
}

function tierMax(tier: unknown): number | undefined {
  return count(record(tier).max_prompt_tokens) ?? count(record(tier).context_max)
}

function modelOf(row: Row): SignInModel | undefined {
  const id = String(row.id)
  const capabilities = record(row.capabilities)
  if (record(row.policy).state === 'disabled' || (typeof capabilities.type === 'string' && capabilities.type !== 'chat') || MESSAGES.test(id)) return undefined
  const limits = record(capabilities.limits)
  const supports = record(capabilities.supports)
  const prices = record(record(row.billing).token_prices)
  const defaultTier = tierMax(prices.long_context) !== undefined ? tierMax(prices.default) : undefined
  const ceilings = [count(limits.max_context_window_tokens) ?? count(row.context_length), count(limits.max_prompt_tokens), defaultTier].filter((value): value is number => value !== undefined)
  const contextWindow = ceilings.length > 0 ? Math.min(...ceilings) : undefined
  const reply = count(limits.max_output_tokens) ?? count(row.max_completion_tokens) ?? count(limits.max_non_streaming_output_tokens)
  const efforts = RESPONSES.test(id) && Array.isArray(supports.reasoning_effort) ? supports.reasoning_effort.filter((word): word is string => typeof word === 'string') : []
  return {
    id,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(reply !== undefined ? { maxOutputTokens: contextWindow !== undefined ? Math.min(reply, contextWindow) : reply } : {}),
    ...(typeof supports.vision === 'boolean' ? { images: supports.vision } : {}),
    ...(efforts.length > 0 ? { efforts } : {}),
  }
}

function parsed(text: string): Row | undefined {
  try {
    return record(JSON.parse(text))
  } catch {
    return undefined
  }
}

function initiatorOf(rows: readonly unknown[]): 'user' | 'agent' {
  const answered = rows.findLastIndex(row => {
    const item = record(row)
    return item.role === 'assistant' || item.type === 'function_call' || item.type === 'reasoning'
  })
  const since = rows.slice(answered + 1)
  if (rows.length > 0 && since.length === 0) return 'agent'
  return since.some(row => record(row).role === 'tool' || record(row).type === 'function_call_output') ? 'agent' : 'user'
}

function carriesImage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(carriesImage)
  if (typeof value !== 'object' || value === null) return false
  const item = value as Row
  return item.type === 'image_url' || item.type === 'input_image' || Object.values(item).some(carriesImage)
}

async function shaped(text: string): Promise<{ body: string; headers: Readonly<Record<string, string>> }> {
  const body = parsed(text)
  const rows = body === undefined ? undefined : Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : undefined
  if (body === undefined || rows === undefined) return { body: text, headers: {} }
  const initiator = initiatorOf(rows)
  const headers = { 'x-initiator': initiator, 'x-interaction-type': `conversation-${initiator}`, ...(carriesImage(rows) ? { 'copilot-vision-request': 'true' } : {}) }
  if (typeof body.model !== 'string' || !body.model.startsWith('gemini-') || !Array.isArray(body.tools) || body.tools.length === 0) return { body: text, headers }
  const { codeAssistSchema } = await import('../../../roads/gemini/geminiCodec.js')
  const tools = body.tools.map(tool => {
    const shape = record(record(tool).function)
    return shape.parameters === undefined ? tool : { ...record(tool), function: { ...shape, parameters: codeAssistSchema(shape.parameters) } }
  })
  return { body: JSON.stringify({ ...body, tools }), headers }
}

async function surfaceRefused(answer: Response): Promise<boolean> {
  if (answer.status === 403) return true
  if (answer.status !== 400) return false
  return record(record(await answer.clone().json().catch(() => undefined)).error).code === 'model_not_supported'
}

export const signIn: SignIn = {
  id: 'github-copilot',
  label: 'GitHub Copilot',
  how: 'device-code sign-in',
  hosts: fields => {
    const tenant = tenantOf(fields.domain)
    return ['github.com', 'api.github.com', '*.githubcopilot.com', ...(tenant !== undefined ? [tenant, `api.${tenant}`, `copilot-api.${tenant}`] : [])]
  },
  sharedEnv: ['COPILOT_GITHUB_TOKEN'],
  note: 'turns on, in your GitHub account, every model that asks for consent',
  sources: [
    { url: 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps', read: '2026-12-04' },
    { url: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli', read: '2026-12-04' },
    { url: 'https://docs.github.com/en/copilot/reference/copilot-allowlist-reference', read: '2026-12-05' },
    { url: 'https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth', read: '2026-12-04' },
    { url: 'https://github.com/features/copilot/plans', read: '2026-12-04' },
  ],
  start: async (ui, io, flows) => {
    const typed = await ui.ask({ name: 'domain', label: 'GitHub Enterprise Cloud host, or blank for github.com', hint: 'acme.ghe.com', optional: true })
    const tenant = tenantOf(typed)
    if (tenant === undefined && !PUBLIC_HOSTS.has(hostOf(typed))) {
      throw new Error('Nothing was sent: GitHub Copilot signs in on github.com or on an enterprise\'s own name.ghe.com. Leave the field blank for github.com, or type that ghe.com host.')
    }
    const site = tenant ?? 'github.com'
    const { login } = await flows.device({
      deviceUrl: `https://${site}/login/device/code`,
      tokenUrl: `https://${site}/login/oauth/access_token`,
      clientId: tenant !== undefined ? COPILOT_CLI_APP : OPENCODE_APP,
      scope: 'read:user',
      headers: { 'user-agent': OAUTH_AGENT },
    })
    const token = login.accessToken
    const rest = `https://api.${site}`
    const account = await readRow(io, `${rest}/copilot_internal/user`, { authorization: `token ${token}`, 'user-agent': CLI })
    const user = await readRow(io, `${rest}/user`, { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' })
    const api = planApi(account, tenant)
    ui.say('Turning on, in your GitHub account, the Copilot models that ask for consent…')
    const { rows } = await modelRows(io, api, token)
    await consent(io, ui.signal, api, token, tenant !== undefined ? CLI_SURFACE : CHAT_SURFACE, rows)
    const who = typeof user.login === 'string' && user.login !== '' ? user.login : undefined
    return { accessToken: token, ...(who !== undefined ? { who } : {}), fields: { ...(tenant !== undefined ? { domain: tenant } : {}), api } }
  },
  wire: login => ({
    baseUrl: apiOf(login),
    dialect: 'chat-completions',
    headers: { ...IDENTITY, [SURFACE]: tenantOf(login.fields?.domain) !== undefined ? CLI_SURFACE : CHAT_SURFACE },
    models: [
      { id: 'gpt-6.1-sol', contextWindow: 272000, maxOutputTokens: 128000, images: true },
      { id: 'gpt-6.2-sol', contextWindow: 272000, maxOutputTokens: 128000, images: true },
      { id: 'gpt-6-luna', contextWindow: 272000, maxOutputTokens: 128000, images: true },
      { id: 'gpt-6.1-terra', contextWindow: 272000, maxOutputTokens: 128000, images: true },
      { id: 'grok-4.7', contextWindow: 200000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
    ],
    liveList: true,
    replaysWithinProcess: true,
    route: model => (RESPONSES.test(model) ? { dialect: 'responses' } : undefined),
    wrap: (send, remembered) => (async (input: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string') return send(input, init)
      const turn = await shaped(init.body)
      const headers = new Headers(init.headers)
      for (const [name, value] of Object.entries(turn.headers)) headers.set(name, value)
      const learned = remembered.get(LEARNED_SURFACE)
      if (learned !== undefined) headers.set(SURFACE, learned)
      const asked = headers.get(SURFACE)
      const answer = await send(input, { ...init, body: turn.body, headers })
      const other = asked === CHAT_SURFACE ? CLI_SURFACE : asked === CLI_SURFACE && learned === CLI_SURFACE ? CHAT_SURFACE : undefined
      if (other === undefined || !(await surfaceRefused(answer))) return answer
      await answer.body?.cancel()
      headers.set(SURFACE, other)
      const again = await send(input, { ...init, body: turn.body, headers })
      if (again.ok) remembered.set(LEARNED_SURFACE, other)
      else remembered.delete(LEARNED_SURFACE)
      return again
    }) as typeof fetch,
    list: async io => {
      const { ok, status, rows } = await modelRows(io, apiOf(login), login.accessToken)
      if (!ok) throw new Error(`GitHub Copilot did not list its models (HTTP ${status}).`)
      return rows.flatMap(row => modelOf(row) ?? [])
    },
  }),
}
