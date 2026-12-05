import { SignInEnded, type SignIn, type SignInModel } from '../signIn.js'
import { snowflakeAccount } from './account.js'

const CLIENT_ID = 'LOCAL_APPLICATION'
const REPLY_CEILING = 16_384
const OPENAI_EFFORTS = ['minimal', 'low', 'medium', 'high']

const MODELS: readonly SignInModel[] = [
  { id: 'claude-opus-5-5', contextWindow: 1_000_000, maxOutputTokens: REPLY_CEILING, images: true },
  { id: 'claude-sonnet-5-5', contextWindow: 1_000_000, maxOutputTokens: REPLY_CEILING, images: true },
  { id: 'claude-haiku-4-5', contextWindow: 200_000, maxOutputTokens: REPLY_CEILING, images: true },
  { id: 'openai-gpt-6-sol', maxOutputTokens: REPLY_CEILING, images: true, efforts: OPENAI_EFFORTS },
  { id: 'openai-gpt-6-luna', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING, images: true, efforts: OPENAI_EFFORTS },
  { id: 'openai-gpt-5.6-terra', contextWindow: 1_050_000, maxOutputTokens: REPLY_CEILING, images: true, efforts: OPENAI_EFFORTS },
]

const tokenUrl = (host: string): string => `https://${host}/oauth/token-request`

export const signIn: SignIn = {
  id: 'snowflake',
  label: 'Snowflake Cortex',
  how: 'browser sign-in to your Snowflake account',
  note: 'needs SNOWFLAKE$LOCAL_APPLICATION, which Snowflake is still adding to accounts',
  hosts: fields => {
    const account = snowflakeAccount(fields.account ?? '')
    return 'host' in account ? [account.host] : []
  },
  env: ['SNOWFLAKE_PAT'],
  plainEnv: ['SNOWFLAKE_ACCOUNT'],
  sources: [
    { url: 'https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-rest-api', read: '2026-12-04' },
    { url: 'https://docs.snowflake.com/en/user-guide/oauth-local-applications', read: '2026-12-04' },
    { url: 'https://docs.snowflake.com/en/user-guide/snowflake-cortex/model-availability', read: '2026-12-04' },
    { url: 'https://docs.snowflake.com/en/user-guide/snowflake-cortex/aisql-regional-availability', read: '2026-12-04' },
    { url: 'https://docs.snowflake.com/en/user-guide/admin-account-identifier', read: '2026-12-04' },
  ],
  start: async (ui, _io, flows) => {
    const account = snowflakeAccount(await ui.ask({ name: 'account', label: 'Snowflake account identifier or account URL', hint: 'myorg-myaccount, or https://myorg-myaccount.snowflakecomputing.com' }))
    if ('refused' in account) throw new Error(account.refused)
    const { login } = await flows.browser({
      authorizeUrl: `https://${account.host}/oauth/authorize`,
      tokenUrl: tokenUrl(account.host),
      clientId: CLIENT_ID,
      scope: 'refresh_token',
      redirect: { host: '127.0.0.1', port: 54551, path: '/', anyPort: true },
    })
    return { ...login, fields: { account: account.host } }
  },
  ambient: env => {
    const accessToken = env.SNOWFLAKE_PAT?.trim()
    if (!accessToken) return undefined
    const account = snowflakeAccount(env.SNOWFLAKE_ACCOUNT ?? '')
    return 'host' in account ? { login: { accessToken, fields: { account: account.host } }, envName: 'SNOWFLAKE_PAT' } : { envName: 'SNOWFLAKE_PAT', lacks: 'SNOWFLAKE_ACCOUNT as orgname-accountname or the account URL' }
  },
  refresh: async (login, io, flows) => {
    const account = snowflakeAccount(login.fields?.account ?? '')
    if ('refused' in account) throw new SignInEnded(account.refused)
    if (login.refreshToken !== undefined) return flows.renew({ tokenUrl: tokenUrl(account.host), clientId: CLIENT_ID }, login)
    if (login.expiresAtMs !== undefined && io.now() < login.expiresAtMs) return login
    throw new SignInEnded('Snowflake gave this sign-in no refresh token')
  },
  wire: login => ({
    baseUrl: `https://${login.fields?.account ?? ''}/api/v2/cortex/v1`,
    dialect: 'chat-completions',
    models: MODELS,
    liveList: false,
    replyCapField: 'max_completion_tokens',
    needsReplyCap: true,
  }),
}
