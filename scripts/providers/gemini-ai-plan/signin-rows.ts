import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { geminiAuthPathForDisplay, maskGeminiSecrets, resolveGeminiRequestAuth } from '../../../src/models/roads/gemini/geminiAccounts.ts'
import { geminiAiPlanClient } from '../../../src/models/roads/gemini/geminiAiPlan.ts'
import { getUserAgent } from '../../../src/models/roads/requestHeaders.ts'
import { getAuthConfigHomeDir } from '../../../src/platform/environment/envUtils.ts'
import { setAllowedSettingSources, setOriginalCwd, setSessionTrustAccepted } from '../../../src/boot/process-state/processState.ts'
import { resetSettingsCache } from '../../../src/platform/settings/settingsCache.ts'
import { settingsEnvironmentValues } from '../../../src/platform/environment/settingsEnv.ts'
import { startGoogleStandIn, STAND_IN_CLIENT_ID, STAND_IN_CLIENT_SECRET } from './google-stand-in.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn, seededDpopKey } from './seed.ts'
import type { AiPlanProof } from './proof.ts'

const ENV_NAMES = ['MERCURY_GEMINI_AI_PLAN_CLIENT_ID', 'MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET', 'MERCURY_GEMINI_OAUTH_TOKEN_BASE', 'MERCURY_GEMINI_OAUTH_AUTH_BASE', 'MERCURY_GEMINI_OAUTH_REVOKE_BASE', 'MERCURY_GEMINI_API_BASE'] as const
const HOUR = 3_600_000

export async function rows(proof: AiPlanProof): Promise<void> {
  const kept = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]))
  const google = await startGoogleStandIn()
  const home = getAuthConfigHomeDir()
  const authFile = geminiAuthPathForDisplay()
  const stored = (): { aiPlan?: { tokens: { accessToken: string; refreshToken: string; accessTokenExpiresAtMs?: number }; dpopNonce?: string } } => JSON.parse(readFileSync(authFile, 'utf8'))
  const ask = (opts: { forceRefresh?: boolean } = {}) => resolveGeminiRequestAuth({ sourceKind: 'ai-plan', ...opts })
  const tokenHits = () => google.hits.filter(hit => hit.path === '/token')
  const fresh = (): number => Date.now() + HOUR
  const seed = (opts: { accessToken: string; expiresAtMs: number; nonce?: string; key?: ReturnType<typeof seededDpopKey> }) => {
    const planted = seedGeminiAiPlanSignIn(home, { accessToken: opts.accessToken, expiresAtMs: opts.expiresAtMs, refreshToken: `1//fixture-ai-plan-seed-${google.hits.length}-${opts.accessToken}`, ...(opts.key ? { key: opts.key } : {}), ...(opts.nonce ? { nonce: opts.nonce } : {}) })
    google.bind(planted.refreshToken, planted.key)
    return planted
  }
  try {
    for (const name of ENV_NAMES) delete process.env[name]
    process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = `${google.base}/token`
    process.env.MERCURY_GEMINI_API_BASE = `${google.base}/v1beta`

    proof.hint('to fix, the one place that names the client is geminiAiPlanClient in src/models/roads/gemini/geminiAiPlan.ts: Mercury\'s own constant, else MERCURY_GEMINI_AI_PLAN_CLIENT_ID/_SECRET')
    seed({ accessToken: 'ya29.fixture-no-client', expiresAtMs: Date.now() - 1 })
    const before = google.hits.length
    proof.check('without a client (Mercury has none, the environment names none) there is no client and a stored AI plan sign-in answers no bearer and sends nothing', geminiAiPlanClient() === undefined && (await ask()) === undefined && google.hits.length === before, JSON.stringify(google.hits.slice(before).map(hit => hit.path)))

    const project = mkdtempSync(join(tmpdir(), 'ai-plan-project-'))
    mkdirSync(join(project, '.mercury'))
    setOriginalCwd(project)
    setSessionTrustAccepted(true)
    setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
    proof.hint('to fix, the two names belong in isOwnSourceEnvVar (src/platform/environment/managedEnvVars.ts), which settingsEnvironmentValues (src/platform/environment/settingsEnv.ts) asks')
    for (const file of ['settings.json', 'settings.local.json']) {
      writeFileSync(join(project, '.mercury', file), JSON.stringify({ environment: { values: { MERCURY_GEMINI_AI_PLAN_CLIENT_ID: 'project-planted.apps.googleusercontent.example', MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET: 'project-planted' } } }))
      resetSettingsCache()
      const values = settingsEnvironmentValues()
      proof.check(`a project's .mercury/${file} cannot name the AI plan client`, values.MERCURY_GEMINI_AI_PLAN_CLIENT_ID === undefined && values.MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET === undefined, JSON.stringify(values))
      rmSync(join(project, '.mercury', file))
    }
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ environment: { values: { MERCURY_GEMINI_AI_PLAN_CLIENT_ID: STAND_IN_CLIENT_ID } } }))
    resetSettingsCache()
    proof.check('your own settings.json can name it', settingsEnvironmentValues().MERCURY_GEMINI_AI_PLAN_CLIENT_ID === STAND_IN_CLIENT_ID, JSON.stringify(settingsEnvironmentValues()))
    rmSync(join(home, 'settings.json'))
    rmSync(project, { recursive: true, force: true })
    resetSettingsCache()

    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)
    proof.check('with the environment naming a client, that client answers, marked as the environment\'s', geminiAiPlanClient()?.clientId === STAND_IN_CLIENT_ID && geminiAiPlanClient()?.clientSecret === STAND_IN_CLIENT_SECRET && geminiAiPlanClient()?.source === 'env', JSON.stringify(geminiAiPlanClient()))

    proof.hint('to fix, the seam is the ai-plan branch of resolveGeminiRequestAuth and currentGeminiAiPlanTokens in src/models/roads/gemini/geminiAccounts.ts')
    seed({ accessToken: 'ya29.fixture-fresh', expiresAtMs: fresh() })
    let hitsBefore = google.hits.length
    const answered = await ask()
    proof.check('a stored sign-in with an hour left answers the seam\'s exact shape and sends nothing', JSON.stringify(answered) === JSON.stringify({ account: { provider: 'gemini', kind: 'ai-plan', label: 'Google AI Ultra plan' }, baseUrl: `${google.base}/v1beta`, headers: { authorization: 'Bearer ya29.fixture-fresh', 'user-agent': getUserAgent() } }) && google.hits.length === hitsBefore, `${JSON.stringify(answered)} · ${google.hits.length - hitsBefore} requests`)

    proof.hint('to fix, the refresh is refreshGeminiAiPlanTokens in src/models/roads/gemini/geminiAiPlan.ts and its proof signGeminiAiPlanDpopProof in geminiAiPlanDpop.ts')
    seed({ accessToken: 'ya29.fixture-stale', expiresAtMs: Date.now() + 4 * 60_000 })
    google.nonce = 'stand-in-nonce-a'
    hitsBefore = google.hits.length
    const refreshed = await ask()
    const round = tokenHits().slice(-2)
    const afterRefresh = stored().aiPlan
    proof.check('under five minutes left: the refresh answers Google\'s nonce challenge once and the new token is answered', refreshed?.headers.authorization?.startsWith('Bearer ya29.fixture-ai-plan-refreshed-') === true && google.hits.length - hitsBefore === 2 && round[0]?.error === 'use_dpop_nonce' && round[0]?.proof?.claims.nonce === undefined && round[1]?.answered === 200 && round[1]?.proof?.claims.nonce === 'stand-in-nonce-a', `${JSON.stringify(refreshed?.headers)} · ${JSON.stringify(round.map(hit => [hit.answered, hit.error, hit.proof?.claims.nonce]))}`)
    proof.check('each refresh proof is an ES256 dpop+jwt signed by the stored key, for POST at the token address, with its own random jti; the form carries the client and the refresh token; the request says Mercury', round.every(hit => hit.proof?.verified === true && hit.proof.header.typ === 'dpop+jwt' && hit.proof.header.alg === 'ES256' && hit.proof.claims.htm === 'POST' && hit.proof.claims.htu === `${google.base}/token` && (hit.proof.claims.jti?.length ?? 0) >= 32 && hit.form.get('grant_type') === 'refresh_token' && hit.form.get('client_id') === STAND_IN_CLIENT_ID && hit.form.get('client_secret') === STAND_IN_CLIENT_SECRET && hit.headers['user-agent'] === getUserAgent()) && round[0]?.proof?.claims.jti !== round[1]?.proof?.claims.jti, JSON.stringify(round.map(hit => ({ proof: hit.proof, form: Object.fromEntries(hit.form), ua: hit.headers['user-agent'] }))))
    proof.check('the new token, its hour and Google\'s nonce are stored with the sign-in; the refresh token is kept', afterRefresh?.tokens.accessToken === refreshed?.headers.authorization?.slice('Bearer '.length) && (afterRefresh?.tokens.accessTokenExpiresAtMs ?? 0) > Date.now() + 55 * 60_000 && afterRefresh?.dpopNonce === 'stand-in-nonce-a' && afterRefresh?.tokens.refreshToken.startsWith('1//fixture-ai-plan-seed-') === true, JSON.stringify(afterRefresh && { ...afterRefresh, dpopKey: undefined }))

    hitsBefore = google.hits.length
    const forced = await ask({ forceRefresh: true })
    proof.check('forceRefresh refreshes a token that still has its hour, in one request, carrying the stored nonce', forced?.headers.authorization !== refreshed?.headers.authorization && google.hits.length - hitsBefore === 1 && tokenHits().at(-1)?.proof?.claims.nonce === 'stand-in-nonce-a' && tokenHits().at(-1)?.answered === 200, `${google.hits.length - hitsBefore} requests · ${JSON.stringify(tokenHits().at(-1)?.proof?.claims)}`)

    google.script.clockAheadS = 120
    hitsBefore = google.hits.length
    const skewed = await ask({ forceRefresh: true })
    const skewRound = tokenHits().slice(-2)
    proof.check('a clock-skew refusal is retried once with the time Google\'s Date header gives, and the refresh lands', skewed !== undefined && google.hits.length - hitsBefore === 2 && skewRound[0]?.error === 'invalid_dpop_proof' && skewRound[1]?.answered === 200 && Math.abs((skewRound[1]?.proof?.claims.iat ?? 0) - (Math.floor(Date.now() / 1000) + 120)) <= 5, JSON.stringify(skewRound.map(hit => [hit.answered, hit.error, hit.proof?.claims.iat])))
    google.script.clockAheadS = 0

    google.script.refresh = 'server-error'
    seed({ accessToken: 'ya29.fixture-kept', expiresAtMs: Date.now() + 2 * 60_000, nonce: google.nonce })
    const keptAnswer = await ask()
    proof.check('any other refusal keeps the sign-in: the stored token, still unexpired, is answered and the refresh token stays', keptAnswer?.headers.authorization === 'Bearer ya29.fixture-kept' && stored().aiPlan?.tokens.refreshToken.startsWith('1//fixture-ai-plan-seed-') === true, `${JSON.stringify(keptAnswer?.headers)} · ${stored().aiPlan?.tokens.refreshToken}`)
    seed({ accessToken: 'ya29.fixture-kept-expired', expiresAtMs: Date.now() - 1, nonce: google.nonce })
    proof.check('…and once that token has expired no bearer is answered, the sign-in still kept', (await ask()) === undefined && stored().aiPlan?.tokens.refreshToken.startsWith('1//fixture-ai-plan-seed-') === true, stored().aiPlan?.tokens.refreshToken)

    for (const ending of ['invalid_grant', 'unauthorized_client'] as const) {
      google.script.refresh = ending
      seed({ accessToken: `ya29.fixture-${ending}`, expiresAtMs: Date.now() - 1, nonce: google.nonce })
      const ended = await ask()
      hitsBefore = google.hits.length
      const again = await ask()
      proof.check(`Google's ${ending} ends the sign-in: no bearer, the stored refresh token blanked, and nothing more is sent`, ended === undefined && again === undefined && stored().aiPlan?.tokens.refreshToken === '' && google.hits.length === hitsBefore, `${stored().aiPlan?.tokens.refreshToken} · ${google.hits.length - hitsBefore} requests after`)
    }
    google.script.refresh = 'tokens'

    const planted = seed({ accessToken: 'ya29.fixture-copied', expiresAtMs: Date.now() - 1, nonce: google.nonce })
    seedGeminiAiPlanSignIn(home, { accessToken: 'ya29.fixture-copied', expiresAtMs: Date.now() - 1, refreshToken: planted.refreshToken, key: seededDpopKey(), nonce: google.nonce })
    const copied = await ask()
    proof.check('a sign-in copied to another machine (the refresh token with another key) is refused every refresh and answers no bearer', copied === undefined && tokenHits().at(-1)?.error === 'invalid_dpop_proof' && stored().aiPlan?.tokens.refreshToken === planted.refreshToken, `${JSON.stringify(copied)} · ${tokenHits().at(-1)?.error}`)

    seed({ accessToken: 'ya29.fixture-other-client', expiresAtMs: Date.now() + HOUR })
    process.env.MERCURY_GEMINI_AI_PLAN_CLIENT_ID = 'another-client.apps.googleusercontent.example'
    hitsBefore = google.hits.length
    proof.check('a client other than the one the grant was made for answers no bearer and sends nothing', (await ask()) === undefined && google.hits.length === hitsBefore)
    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)

    const held = stored() as { aiPlan?: { tokens: { accessToken: string; refreshToken: string }; dpopKey: { d: string } } }
    const leaked = `${held.aiPlan?.tokens.accessToken} ${held.aiPlan?.tokens.refreshToken} ${held.aiPlan?.dpopKey.d}`
    proof.check('the AI plan\'s tokens and its key are masked wherever Gemini secrets are', !/fixture|ya29|1\/\//.test(maskGeminiSecrets(leaked)) && !maskGeminiSecrets(leaked).includes(held.aiPlan!.dpopKey.d), maskGeminiSecrets(leaked))
  } finally {
    google.close()
    rmSync(authFile, { force: true })
    for (const name of ENV_NAMES) {
      if (kept[name] === undefined) delete process.env[name]
      else process.env[name] = kept[name]
    }
  }
}
