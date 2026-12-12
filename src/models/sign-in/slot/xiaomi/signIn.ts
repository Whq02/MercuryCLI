import { SignInStopped, type SignIn, type SignInIo } from '../signIn.js'

type Cluster = 'sgp' | 'ams' | 'cn'

const PAY_AS_YOU_GO = 'https://api.xiaomimimo.com/v1'
const KEYS_PAGE = 'https://platform.xiaomimimo.com/#/console/api-keys'
const CLUSTERS: readonly Cluster[] = ['sgp', 'ams', 'cn']
const CLUSTER_WORDS: Readonly<Record<Cluster, string>> = { sgp: 'Singapore', ams: 'Europe', cn: 'China' }

function tokenPlanKey(key: string): boolean {
  return key.startsWith('tp-') || key.startsWith('ttp-')
}

function clusterBase(cluster: Cluster): string {
  return `https://token-plan-${cluster}.xiaomimimo.com/v1`
}

function baseOf(key: string, cluster: string | undefined): string {
  return tokenPlanKey(key) ? clusterBase(CLUSTERS.find(known => known === cluster) ?? 'sgp') : PAY_AS_YOU_GO
}

async function keyCheck(io: SignInIo, base: string, key: string): Promise<number> {
  const answer = await io.fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } })
  await answer.body?.cancel()
  return answer.status
}

async function tokenPlanCluster(io: SignInIo, key: string): Promise<Cluster> {
  let unanswered: string | undefined
  for (const cluster of CLUSTERS) {
    let status: number
    try {
      status = await keyCheck(io, clusterBase(cluster), key)
    } catch (error) {
      if (error instanceof SignInStopped) throw error
      unanswered = error instanceof Error ? error.message : String(error)
      continue
    }
    if (status >= 200 && status < 300) return cluster
    if (status !== 401) throw new Error(`Xiaomi's ${CLUSTER_WORDS[cluster]} cluster did not take the key (HTTP ${status}); nothing was stored.`)
  }
  throw new Error(
    unanswered === undefined
      ? 'Xiaomi refused this Token Plan key in Singapore, Europe and China: copy it again from your Token Plan page and sign in again.'
      : `Xiaomi's Token Plan clusters did not take the key, and one did not answer (${unanswered}); nothing was stored.`,
  )
}

export const signIn: SignIn = {
  id: 'xiaomi',
  label: 'Xiaomi MiMo',
  how: 'API key, pay-as-you-go or Token Plan',
  note: 'an sk- pay-as-you-go key, or a Token Plan key on the cluster that takes it',
  hosts: () => ['platform.xiaomimimo.com', 'api.xiaomimimo.com', 'token-plan-sgp.xiaomimimo.com', 'token-plan-ams.xiaomimimo.com', 'token-plan-cn.xiaomimimo.com'],
  env: ['MIMO_API_KEY', 'XIAOMI_API_KEY'],
  sources: [
    { url: 'https://mimo.mi.com/docs/en-US/api/chat/openai-api-post', read: '2026-12-05' },
    { url: 'https://mimo.mi.com/docs/en-US/quick-start/faq/api-integration', read: '2026-12-05' },
    { url: 'https://mimo.mi.com/docs/en-US/api/model/list-models-get', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/quick-start/summary/model', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/subscription', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    ui.open({ url: KEYS_PAGE })
    const key = await ui.ask({ name: 'key', label: 'Xiaomi MiMo API key', hint: 'sk-… pay-as-you-go, or tp-… / ttp-… from your Token Plan page', secret: 'masked' })
    if (tokenPlanKey(key)) {
      const cluster = await tokenPlanCluster(io, key)
      if (cluster !== 'sgp') ui.say(`This Token Plan key belongs to Xiaomi's ${CLUSTER_WORDS[cluster]} cluster, so Xiaomi MiMo is signed in there.`)
      return { accessToken: key, fields: { cluster } }
    }
    const status = await keyCheck(io, PAY_AS_YOU_GO, key)
    if (status === 401 || status === 403) throw new Error(`Xiaomi refused this key (HTTP ${status}): copy a pay-as-you-go key from the console's API Keys page and sign in again.`)
    if (status < 200 || status >= 300) throw new Error(`Xiaomi did not take the key (HTTP ${status}); nothing was stored.`)
    return { accessToken: key }
  },
  wire: login => ({
    baseUrl: baseOf(login.accessToken, login.fields?.cluster),
    dialect: 'chat-completions',
    models: [
      { id: 'mimo-v2.6-pro', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
      { id: 'mimo-v2.6-flash', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
      { id: 'mimo-v2.6-pro-ultraspeed', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
    ],
    liveList: true,
    skip: ['-asr', '-tts'],
    replyCapField: 'max_completion_tokens',
    needsReasoningBack: ['.'],
  }),
}
