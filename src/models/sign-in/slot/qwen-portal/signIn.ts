import type { SignIn } from '../signIn.js'

const CLIENT = 'f0304373b74a44d2b584a3fb70ca9e56'
const OAUTH = 'https://chat.qwen.ai/api/v1/oauth2'
const PORTAL = 'portal.qwen.ai'

function apiHost(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const address = text.includes('://') ? text : `https://${text}`
  if (text === '' || !URL.canParse(address)) return undefined
  const url = new URL(address)
  const ours = url.hostname === 'qwen.ai' || url.hostname.endsWith('.qwen.ai')
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' && ours ? url.hostname : undefined
}

export const signIn: SignIn = {
  id: 'qwen-portal',
  label: 'Qwen Portal',
  how: 'device-code sign-in',
  hosts: fields => {
    const host = apiHost(fields.host)
    return ['chat.qwen.ai', PORTAL, ...(host !== undefined && host !== PORTAL && host !== 'chat.qwen.ai' ? [host] : [])]
  },
  env: ['QWEN_OAUTH_TOKEN', 'QWEN_PORTAL_API_KEY'],
  note: 'for a Qwen Plus or Pro plan from chat.qwen.ai',
  sources: [
    { url: 'https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/', read: '2026-12-04' },
    { url: 'https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/qwen/qwenOAuth2.ts', read: '2026-12-04' },
    { url: 'https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/qwen/qwenContentGenerator.ts', read: '2026-12-04' },
  ],
  start: async (_ui, _io, flows) => {
    const { login, body } = await flows.device({
      deviceUrl: `${OAUTH}/device/code`,
      tokenUrl: `${OAUTH}/token`,
      clientId: CLIENT,
      scope: 'openid profile email model.completion',
      pkce: true,
      headers: { 'x-request-id': crypto.randomUUID() },
    })
    return { ...login, fields: { host: apiHost(body.resource_url) ?? PORTAL } }
  },
  refresh: (login, _io, flows) => flows.renew({ tokenUrl: `${OAUTH}/token`, clientId: CLIENT }, login),
  wire: login => ({
    baseUrl: `https://${apiHost(login.fields?.host) ?? PORTAL}/v1`,
    dialect: 'chat-completions',
    models: [
      { id: 'coder-model', contextWindow: 128000, maxOutputTokens: 8192 },
      { id: 'vision-model', contextWindow: 128000, maxOutputTokens: 8192, images: true },
    ],
    liveList: false,
  }),
}
