import { SignInStopped, type SignIn, type SignInModel } from '../signIn.js'

const CONSOLE = 'console.aws.amazon.com'
const API_KEYS_PAGE = `https://${CONSOLE}/bedrock`
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const GPT = /^openai\.gpt-\d/
const REPLY_CEILING = 128_000

const SEEDS: readonly SignInModel[] = [
  { id: 'openai.gpt-6.2-sol', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING },
  { id: 'openai.gpt-6.2-astra', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING },
  { id: 'openai.gpt-6.1-terra', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING },
  { id: 'openai.gpt-6-luna', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING },
  { id: 'openai.gpt-5.6-sol', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING },
]

const regionOf = (typed: string | undefined): string | undefined => {
  const region = typed?.trim().toLowerCase() ?? ''
  return REGION.test(region) ? region : undefined
}
const mantleHost = (region: string): string => `bedrock-mantle.${region}.api.aws`

export const signIn: SignIn = {
  id: 'bedrock-mantle',
  label: 'Amazon Bedrock Mantle',
  how: 'Amazon Bedrock API key and Region',
  note: 'a short-term key lasts up to 12 hours and works only in its own Region',
  hosts: fields => {
    const region = regionOf(fields.region)
    return region === undefined ? [CONSOLE] : [CONSOLE, mantleHost(region)]
  },
  sharedEnv: ['AWS_BEARER_TOKEN_BEDROCK'],
  plainEnv: ['AWS_REGION', 'AWS_DEFAULT_REGION'],
  sources: [
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/inference-responses-api.html', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints.html', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-sol.html', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/models-endpoint-availability.html', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    ui.open({ url: API_KEYS_PAGE })
    ui.say('In the Amazon Bedrock console, API keys makes a key. A short-term key works only in the Region it was made in.')
    const typed = await ui.ask({ name: 'region', label: 'AWS Region', hint: 'the Region the key was made in, such as us-east-1' })
    const region = regionOf(typed)
    if (region === undefined) throw new Error(`${typed.trim()} is not an AWS Region: type its code, such as us-east-1, and sign in again.`)
    const accessToken = (await ui.ask({ name: 'key', label: 'Amazon Bedrock API key', secret: true })).trim()
    const host = mantleHost(region)
    const checked = await io.fetch(`https://${host}/v1/models`, { headers: { authorization: `Bearer ${accessToken}` } }).catch((error: unknown) => {
      if (error instanceof SignInStopped) throw error
      throw new Error(`${host} did not answer: check that ${region} is a Region where Amazon Bedrock serves bedrock-mantle, and sign in again.`)
    })
    if (checked.status === 401 || checked.status === 403) throw new Error(`Amazon Bedrock refused this key in ${region} (HTTP ${checked.status}): a short-term key works only in the Region it was made in, and the key's IAM principal needs bedrock-mantle:CallWithBearerToken to use a key on bedrock-mantle and bedrock-mantle:CreateInference to run a model; make a key in the console's API keys and sign in again.`)
    if (!checked.ok) throw new Error(`${host} answered HTTP ${checked.status} for its model list: check the Region and sign in again.`)
    return { accessToken, fields: { region } }
  },
  ambient: env => {
    const accessToken = env.AWS_BEARER_TOKEN_BEDROCK?.trim()
    if (!accessToken) return undefined
    const region = regionOf(env.AWS_REGION || env.AWS_DEFAULT_REGION)
    return region === undefined ? { envName: 'AWS_BEARER_TOKEN_BEDROCK', lacks: 'AWS_REGION with the Region the key was made in' } : { login: { accessToken, fields: { region } }, envName: 'AWS_BEARER_TOKEN_BEDROCK' }
  },
  wire: login => {
    const host = mantleHost(regionOf(login.fields?.region) ?? '')
    return {
      baseUrl: `https://${host}/openai/v1`,
      dialect: 'responses',
      models: SEEDS,
      liveList: true,
      list: async io => {
        const answer = await io.fetch(`https://${host}/v1/models`, { headers: { authorization: `Bearer ${login.accessToken}` } })
        if (!answer.ok) throw new Error(`${host} answered HTTP ${answer.status} for its model list.`)
        const body = (await answer.json()) as { data?: readonly { id?: unknown }[] }
        return (body.data ?? []).flatMap(row => (typeof row.id === 'string' && GPT.test(row.id) ? [{ id: row.id }] : []))
      },
    }
  },
}
