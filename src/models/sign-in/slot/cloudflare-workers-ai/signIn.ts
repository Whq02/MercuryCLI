import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn, SignInModel } from '../signIn.js'

const API = 'api.cloudflare.com'
const DASHBOARD = 'dash.cloudflare.com'
const WORKERS_AI_PAGE = `https://${DASHBOARD}/?to=/:account/ai/workers-ai`
const ACCOUNT_ID = /^[A-Za-z0-9]+$/
const TOKEN_NAMES = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_AUTH_TOKEN']
const UNREADABLE_TOKEN = 9106

const SEEDS: readonly SignInModel[] = [
  { id: '@cf/zai-org/glm-5.3', contextWindow: 1_048_576, efforts: ['low', 'high', 'max'] },
  { id: '@cf/deepseek-ai/deepseek-v4.1-flash-1017', contextWindow: 1_048_576, images: true, efforts: ['none', 'low', 'high', 'max'] },
  { id: '@cf/qwen/qwen3.8-27b', contextWindow: 262_144, images: true, efforts: ['low', 'medium', 'xhigh'] },
  { id: '@cf/openai/gpt-oss-120b', contextWindow: 128_000 },
  { id: '@cf/google/gemma-4-26b-a4b-it', contextWindow: 256_000, images: true },
  { id: '@cf/zai-org/glm-4.7-flash', contextWindow: 131_072 },
]

const accountApi = (account: string): string => `https://${API}/client/v4/accounts/${account}/ai`

async function refusalWords(answer: Response, account: string): Promise<string> {
  const body = (await answer.json().catch(passedOverAs(undefined))) as { errors?: readonly { code?: unknown }[] } | undefined
  const code = body?.errors?.[0]?.code
  const said = `HTTP ${answer.status}${typeof code === 'number' ? `, code ${code}` : ''}`
  if (code === UNREADABLE_TOKEN) return `Cloudflare could not read this token (${said}): copy the whole token again and sign in again.`
  if (answer.status === 401 || answer.status === 403) return `Cloudflare refused this token for account ${account} (${said}): check the Account ID, or make a token with Use REST API on the Workers AI page, and sign in again.`
  return `Cloudflare answered ${said} for account ${account}: check the Account ID and sign in again.`
}

export const signIn: SignIn = {
  id: 'cloudflare-workers-ai',
  label: 'Cloudflare Workers AI',
  how: 'API token and account ID',
  note: 'glm-5.3 and deepseek-v4.1 need Workers Paid; free use is 10,000 Neurons a day',
  hosts: () => [API, DASHBOARD],
  sharedEnv: TOKEN_NAMES,
  plainEnv: ['CLOUDFLARE_ACCOUNT_ID'],
  sources: [
    { url: 'https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/workers-ai/get-started/rest-api/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/workers-ai/platform/pricing/', read: '2026-12-04' },
    { url: 'https://developers.cloudflare.com/workers-ai/models/', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    ui.open({ url: WORKERS_AI_PAGE })
    ui.say('On the Workers AI page, Use REST API makes a token and shows the Account ID.')
    const accessToken = (await ui.ask({ name: 'token', label: 'Cloudflare API token', hint: 'Use REST API › Create a Workers AI API Token', secret: 'masked' })).trim()
    const account = (await ui.ask({ name: 'account', label: 'Cloudflare Account ID', hint: 'Use REST API › Get Account ID' })).trim()
    if (!ACCOUNT_ID.test(account)) throw new Error(`${account} is not a Cloudflare Account ID: copy it from Use REST API on the Workers AI page and sign in again.`)
    const checked = await io.fetch(`${accountApi(account)}/models/search?per_page=1`, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!checked.ok) throw new Error(await refusalWords(checked, account))
    return { accessToken, fields: { account } }
  },
  ambient: env => {
    const envName = TOKEN_NAMES.find(name => env[name]?.trim())
    if (envName === undefined) return undefined
    const account = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? ''
    if (!ACCOUNT_ID.test(account)) return { envName, lacks: 'CLOUDFLARE_ACCOUNT_ID with the Account ID' }
    return { login: { accessToken: env[envName]?.trim() ?? '', fields: { account } }, envName }
  },
  wire: login => ({
    baseUrl: `${accountApi(login.fields?.account ?? '')}/v1`,
    dialect: 'chat-completions',
    models: SEEDS,
    liveList: false,
    needsReplyCap: true,
  }),
}
