import { SignInEnded, SignInStopped, type Login, type SignIn, type SignInIo, type SignInModel, type SignInRequest, type SignInUi } from '../signIn.js'
import { awsCredentials, awsFilePaths, awsProfile } from './awsFiles.js'
import { signedHeaders, type AwsKeys } from './sigv4.js'
import { portalHost } from './sso.js'
import { stsHost, type Minted } from './sts.js'

const CONSOLE = 'console.aws.amazon.com'
const API_KEYS_PAGE = `https://${CONSOLE}/bedrock`
const SERVICE = 'bedrock-mantle'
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
const notARegion = (typed: string): string => `${typed.trim()} is not an AWS Region: type its code, such as us-east-1, and sign in again.`

function awsLogin(keys: Minted, fields: Readonly<Record<string, string>>): Login {
  return {
    accessToken: keys.accessKeyId,
    ...(keys.expiresAtMs === undefined ? {} : { expiresAtMs: keys.expiresAtMs }),
    fields: { road: 'aws', ...fields },
    secrets: { secretAccessKey: keys.secretAccessKey, ...(keys.sessionToken === undefined ? {} : { sessionToken: keys.sessionToken }) },
  }
}

function awsKeysOf(login: Login): AwsKeys | undefined {
  const secretAccessKey = login.fields?.road === 'aws' ? login.secrets?.secretAccessKey : undefined
  if (secretAccessKey === undefined) return undefined
  const sessionToken = login.secrets?.sessionToken
  return { accessKeyId: login.accessToken, secretAccessKey, ...(sessionToken === undefined ? {} : { sessionToken }) }
}

async function checkedList(io: SignInIo, region: string, headers: Readonly<Record<string, string>>, refused: (status: number) => string): Promise<void> {
  const host = mantleHost(region)
  const checked = await io.fetch(`https://${host}/v1/models`, { headers }).catch((error: unknown) => {
    if (error instanceof SignInStopped) throw error
    throw new Error(`${host} did not answer: check that ${region} is a Region where Amazon Bedrock serves bedrock-mantle, and sign in again.`)
  })
  if (checked.status === 401 || checked.status === 403) throw new Error(refused(checked.status))
  if (!checked.ok) throw new Error(`${host} answered HTTP ${checked.status} for its model list: check the Region and sign in again.`)
}

async function keyLogin(ui: SignInUi, io: SignInIo): Promise<Login> {
  ui.open({ url: API_KEYS_PAGE })
  ui.say('In the Amazon Bedrock console, API keys makes a key. A short-term key works only in the Region it was made in.')
  const typed = await ui.ask({ name: 'region', label: 'AWS Region', hint: 'the Region the key was made in, such as us-east-1' })
  const region = regionOf(typed)
  if (region === undefined) throw new Error(notARegion(typed))
  const accessToken = (await ui.ask({ name: 'key', label: 'Amazon Bedrock API key', secret: true })).trim()
  await checkedList(io, region, { authorization: `Bearer ${accessToken}` }, status => `Amazon Bedrock refused this key in ${region} (HTTP ${status}): a short-term key works only in the Region it was made in, and the key's IAM principal needs bedrock-mantle:CallWithBearerToken to use a key on bedrock-mantle and bedrock-mantle:CreateInference to run a model; make a key in the console's API keys and sign in again.`)
  return { accessToken, fields: { region } }
}

async function profileLogin(ui: SignInUi, io: SignInIo): Promise<Login> {
  const name = io.env.AWS_PROFILE?.trim() || 'default'
  const profile = awsProfile(io, name)
  if ('refusal' in profile) throw new Error(profile.refusal)
  const standing = regionOf(io.env.AWS_REGION || io.env.AWS_DEFAULT_REGION) ?? regionOf(profile.region)
  const typed = await ui.ask({ name: 'region', label: 'AWS Region', hint: standing === undefined ? 'such as us-east-1' : `empty for ${standing}`, optional: standing !== undefined })
  const region = typed.trim() === '' ? standing : regionOf(typed)
  if (region === undefined) throw new Error(notARegion(typed))
  io.field('road', 'aws')
  io.field('region', region)
  const keys = await awsCredentials(profile.plan, io, region, name)
  const url = `https://${mantleHost(region)}/v1/models`
  await checkedList(io, region, signedHeaders({ url, method: 'GET' }, keys, { region, service: SERVICE }, io.now()), status => `Amazon Bedrock refused the credentials of the AWS profile ${name} in ${region} (HTTP ${status}): their IAM principal needs bedrock-mantle:ListModels to list the models and bedrock-mantle:CreateInference to run one; check the profile and the Region, and sign in again.`)
  return awsLogin(keys, { region, profile: name })
}

export const signIn: SignIn = {
  id: 'bedrock-mantle',
  label: 'Amazon Bedrock Mantle',
  how: 'Amazon Bedrock API key or AWS credentials, and a Region',
  note: 'a short-term key lasts up to 12 hours and works only in its own Region',
  hosts: fields => {
    const region = regionOf(fields.region)
    const ssoRegion = regionOf(fields.ssoRegion)
    return [CONSOLE, ...(region === undefined ? [] : [mantleHost(region), ...(fields.road === 'aws' ? [stsHost(region)] : [])]), ...(ssoRegion === undefined ? [] : [portalHost(ssoRegion)])]
  },
  sharedEnv: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK'],
  plainEnv: ['AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'AWS_ROLE_ARN', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_SESSION_NAME'],
  borrows: { whose: 'the AWS CLI', paths: ({ env, home, fields }) => awsFilePaths(env, home, fields) },
  sources: [
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/inference-responses-api.html', read: '2026-12-05' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html', read: '2026-12-04' },
    { url: 'https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-managed-agents-openai-security.html', read: '2026-12-05' },
    { url: 'https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-authentication.html', read: '2026-12-05' },
    { url: 'https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html', read: '2026-12-05' },
  ],
  start: async (ui, io) => {
    const road = await ui.ask({ name: 'road', label: 'Sign in with', choices: [{ value: 'key', label: 'an Amazon Bedrock API key' }, { value: 'aws', label: "the AWS CLI's credentials" }] })
    return road === 'aws' ? profileLogin(ui, io) : keyLogin(ui, io)
  },
  ambient: env => {
    const region = regionOf(env.AWS_REGION || env.AWS_DEFAULT_REGION)
    const bearer = env.AWS_BEARER_TOKEN_BEDROCK?.trim()
    if (bearer) return region === undefined ? { envName: 'AWS_BEARER_TOKEN_BEDROCK', lacks: 'AWS_REGION with the Region the key was made in' } : { login: { accessToken: bearer, fields: { region } }, envName: 'AWS_BEARER_TOKEN_BEDROCK' }
    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim()
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim()
    if (!accessKeyId) return undefined
    if (!secretAccessKey) return { envName: 'AWS_ACCESS_KEY_ID', lacks: 'AWS_SECRET_ACCESS_KEY with the secret of that access key' }
    if (region === undefined) return { envName: 'AWS_ACCESS_KEY_ID', lacks: 'AWS_REGION with the Region of Amazon Bedrock to use' }
    const sessionToken = env.AWS_SESSION_TOKEN?.trim()
    return { login: awsLogin({ accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }, { region }), envName: 'AWS_ACCESS_KEY_ID' }
  },
  refresh: async (login, io) => {
    const region = regionOf(login.fields?.region)
    if (login.fields?.road !== 'aws' || region === undefined) return login
    const name = login.fields.profile ?? 'default'
    const profile = awsProfile(io, name)
    if ('refusal' in profile) throw new SignInEnded(profile.refusal)
    return awsLogin(await awsCredentials(profile.plan, io, region, name), login.fields)
  },
  wire: login => {
    const region = regionOf(login.fields?.region) ?? ''
    const host = mantleHost(region)
    const keys = awsKeysOf(login)
    const sign = keys === undefined ? undefined : (request: SignInRequest): Record<string, string> => signedHeaders(request, keys, { region, service: SERVICE }, Date.now())
    return {
      baseUrl: `https://${host}/openai/v1`,
      dialect: 'responses',
      models: SEEDS,
      liveList: true,
      ...(sign === undefined ? {} : { sign }),
      list: async io => {
        const url = `https://${host}/v1/models`
        const answer = await io.fetch(url, { headers: sign?.({ url, method: 'GET' }) ?? { authorization: `Bearer ${login.accessToken}` } })
        if (!answer.ok) throw new Error(`${host} answered HTTP ${answer.status} for its model list.`)
        const body = (await answer.json()) as { data?: readonly { id?: unknown }[] }
        return (body.data ?? []).flatMap(row => (typeof row.id === 'string' && GPT.test(row.id) ? [{ id: row.id }] : []))
      },
    }
  },
}
