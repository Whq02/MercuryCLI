import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn, SignInModel } from '../signIn.js'

const API = 'api.cloudflare.com'
const DASHBOARD = 'dash.cloudflare.com'
const AI_GATEWAY_PAGE = `https://${DASHBOARD}/?to=/:account/ai/ai-gateway`
const ACCOUNT_ID = /^[A-Za-z0-9]+$/
const GATEWAY_ID = /^[\w.-]+$/
const DEFAULT_GATEWAY = 'default'
const UNREADABLE_TOKEN = 9106

const SEEDS: readonly SignInModel[] = [
  { id: 'openai/gpt-6.2-sol', contextWindow: 1_050_000 },
  { id: 'openai/gpt-6.2-astra', contextWindow: 1_050_000 },
  { id: 'openai/gpt-6.1-terra', contextWindow: 1_050_000 },
  { id: 'xai/grok-4.7', contextWindow: 500_000, efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: '@cf/zai-org/glm-5.3', contextWindow: 1_048_576, efforts: ['low', 'high', 'max'] },
  { id: '@cf/qwen/qwen3.8-27b', contextWindow: 262_144, images: true, efforts: ['low', 'medium', 'xhigh'] },
]

const accountApi = (account: string): string => `https://${API}/client/v4/accounts/${account}/ai`

async function refusalWords(answer: Response, account: string): Promise<string> {
  const body = (await answer.json().catch(passedOverAs(undefined))) as { errors?: readonly { code?: unknown }[] } | undefined
  const code = body?.errors?.[0]?.code
  const said = `HTTP ${answer.status}${typeof code === 'number' ? `, code ${code}` : ''}`
  if (code === UNREADABLE_TOKEN) return `Cloudflare could not read this token (${said}): copy the whole token again and sign in again.`
  if (answer.status === 401 || answer.status === 403) return `Cloudflare refused this token for account ${account} (${said}): it needs Workers AI Read on that account, which an AI Gateway token alone lacks; check the Account ID, or make a token with Use REST API on the Workers AI page, and sign in again.`
  return `Cloudflare answered ${said} for account ${account}: check the Account ID and sign in again.`
}

export const signIn: SignIn = {
  id: 'cloudflare-ai-gateway',
  label: 'Cloudflare AI Gateway',
  how: 'API token, account ID and gateway',
  note: 'third-party models spend AI Gateway credits; buying credits adds a 5% fee',
  hosts: () => [API, DASHBOARD],
  env: ['CLOUDFLARE_AI_GATEWAY_API_KEY'],
  plainEnv: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_GATEWAY_ID'],
  sources: [
    { url: 'https://developers.cloudflare.com/ai-gateway/usage/rest-api/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/ai-gateway/get-started/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/ai-gateway/features/unified-billing/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/ai/models/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    ui.open({ url: AI_GATEWAY_PAGE })
    ui.say('Third-party models spend the credits this page shows. The token needs Workers AI Read: Use REST API on the Workers AI page makes one and shows the Account ID.')
    const accessToken = (await ui.ask({ name: 'token', label: 'Cloudflare API token', hint: 'with Workers AI Read', secret: 'masked' })).trim()
    const account = (await ui.ask({ name: 'account', label: 'Cloudflare Account ID', hint: 'Use REST API › Get Account ID' })).trim()
    if (!ACCOUNT_ID.test(account)) throw new Error(`${account} is not a Cloudflare Account ID: copy it from Use REST API on the Workers AI page and sign in again.`)
    const gateway = (await ui.ask({ name: 'gateway', label: 'Gateway ID', hint: `empty for ${DEFAULT_GATEWAY}, which Cloudflare makes on the first request`, optional: true })).trim() || DEFAULT_GATEWAY
    if (!GATEWAY_ID.test(gateway)) throw new Error(`${gateway} is not a gateway ID: type the gateway's name as the AI Gateway page shows it, or leave it empty for ${DEFAULT_GATEWAY}, and sign in again.`)
    const checked = await io.fetch(`${accountApi(account)}/models/search?per_page=1`, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!checked.ok) throw new Error(await refusalWords(checked, account))
    return { accessToken, fields: { account, gateway } }
  },
  ambient: env => {
    const accessToken = env.CLOUDFLARE_AI_GATEWAY_API_KEY?.trim()
    if (!accessToken) return undefined
    const account = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? ''
    if (!ACCOUNT_ID.test(account)) return { envName: 'CLOUDFLARE_AI_GATEWAY_API_KEY', lacks: 'CLOUDFLARE_ACCOUNT_ID with the Account ID' }
    const gateway = env.CLOUDFLARE_GATEWAY_ID?.trim() || DEFAULT_GATEWAY
    if (!GATEWAY_ID.test(gateway)) return { envName: 'CLOUDFLARE_AI_GATEWAY_API_KEY', lacks: 'CLOUDFLARE_GATEWAY_ID as a gateway name' }
    return { login: { accessToken, fields: { account, gateway } }, envName: 'CLOUDFLARE_AI_GATEWAY_API_KEY' }
  },
  wire: login => ({
    baseUrl: `${accountApi(login.fields?.account ?? '')}/v1`,
    dialect: 'chat-completions',
    headers: { 'cf-aig-gateway-id': login.fields?.gateway ?? DEFAULT_GATEWAY },
    models: SEEDS,
    liveList: false,
  }),
}
