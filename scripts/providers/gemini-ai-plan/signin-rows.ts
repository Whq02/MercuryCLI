import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { beginGeminiAiPlanBrowserConnect, disconnectGeminiAiPlanAtGoogle, geminiAuthPathForDisplay, maskGeminiSecrets, noteGeminiAiPlanConsentNeeded, resolveGeminiAccount, resolveGeminiRequestAuth, writePreferredGeminiSource, type GeminiConnectHandles } from '../../../src/models/roads/gemini/geminiAccounts.ts'
import * as aiPlanFacts from '../../../src/models/roads/gemini/geminiAiPlan.ts'
import { geminiAiPlanClient } from '../../../src/models/roads/gemini/geminiAiPlan.ts'
import { activateGeminiSource, finishGeminiAiPlanConnect } from '../../../src/models/roads/gemini/geminiLogin.ts'
import { geminiSlots } from '../../../src/models/roads/account-slots/gemini.ts'
import { executeSlotRemoval } from '../../../src/models/roads/accountSlots.ts'
import { geminiConnectRows, liveGeminiConnectFacts } from '../../../src/models/sign-in/gemini-connect/geminiConnectGuide.ts'
import { KEY, mountOffscreen, painted, waitFor, type Mounted } from '../../lib/settingsPopupHarness.ts'
import { getUserAgent } from '../../../src/models/roads/requestHeaders.ts'
import { getAuthConfigHomeDir } from '../../../src/platform/environment/envUtils.ts'
import { setAllowedSettingSources, setOriginalCwd, setSessionTrustAccepted } from '../../../src/boot/process-state/processState.ts'
import { resetSettingsCache } from '../../../src/platform/settings/settingsCache.ts'
import { settingsEnvironmentValues } from '../../../src/platform/environment/settingsEnv.ts'
import { PLAN_SCOPE, startGoogleStandIn, STAND_IN_CLIENT_ID, STAND_IN_CLIENT_SECRET, type GoogleStandIn } from './google-stand-in.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn, seededDpopKey } from './seed.ts'
import type { AiPlanProof } from './proof.ts'

const ENV_NAMES = ['MERCURY_GEMINI_AI_PLAN_CLIENT_ID', 'MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET', 'MERCURY_GEMINI_OAUTH_TOKEN_BASE', 'MERCURY_GEMINI_OAUTH_AUTH_BASE', 'MERCURY_GEMINI_OAUTH_REVOKE_BASE', 'MERCURY_GEMINI_API_BASE', 'BROWSER', 'GOOGLE_API_KEY', 'GEMINI_API_KEY'] as const
const TERMS = "Requests follow the Gemini API Unpaid Services Terms: Google may use your prompts, code and replies to improve its products, and reviewers may read them."
const ROW = "Sign in with Google (AI Ultra) — Gemini on your Google AI Ultra plan's daily quota"
const paneWords = (m: Mounted): string => m.lines().map(row => row.replace(/^.*[│╮╯]/, '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ')
const flat = (m: Mounted): string => m.lines().map(line => line.replace(/[│╭╮╰╯▲❯]/g, ' ')).join(' ').replace(/\s+/g, ' ')
const HOUR = 3_600_000

export async function rows(proof: AiPlanProof): Promise<void> {
  const kept = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]))
  const google = await startGoogleStandIn()
  const home = getAuthConfigHomeDir()
  const authFile = geminiAuthPathForDisplay()
  const stored = (): { aiPlan?: { tokens: { accessToken: string; refreshToken: string; accessTokenExpiresAtMs?: number }; dpopNonce?: string } } => (existsSync(authFile) ? JSON.parse(readFileSync(authFile, 'utf8')) : {})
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
    proof.check('a refresh token presented with a key other than the one Google bound it to is refused every refresh and answers no bearer (copying the whole auth file copies the key too: the binding is to the key, not the machine)', copied === undefined && tokenHits().at(-1)?.error === 'invalid_dpop_proof' && stored().aiPlan?.tokens.refreshToken === planted.refreshToken, `${JSON.stringify(copied)} · ${tokenHits().at(-1)?.error}`)

    seed({ accessToken: 'ya29.fixture-other-client', expiresAtMs: Date.now() + HOUR })
    process.env.MERCURY_GEMINI_AI_PLAN_CLIENT_ID = 'another-client.apps.googleusercontent.example'
    hitsBefore = google.hits.length
    proof.check('a client other than the one the grant was made for answers no bearer and sends nothing', (await ask()) === undefined && google.hits.length === hitsBefore)
    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)

    const held = stored() as { aiPlan?: { tokens: { accessToken: string; refreshToken: string }; dpopKey: { d: string } } }
    const leaked = `${held.aiPlan?.tokens.accessToken} ${held.aiPlan?.tokens.refreshToken} ${held.aiPlan?.dpopKey.d}`
    proof.check('the AI plan\'s tokens and its key are masked wherever Gemini secrets are', !/fixture|ya29|1\/\//.test(maskGeminiSecrets(leaked)) && !maskGeminiSecrets(leaked).includes(held.aiPlan!.dpopKey.d), maskGeminiSecrets(leaked))
    rmSync(authFile, { force: true })

    process.env.MERCURY_GEMINI_OAUTH_AUTH_BASE = `${google.base}/auth`
    process.env.MERCURY_GEMINI_OAUTH_REVOKE_BASE = `${google.base}/revoke`
    const opened = join(mkdtempSync(join(tmpdir(), 'ai-plan-browser-')), 'opened.txt')
    const browser = join(opened, '..', 'browser.sh')
    writeFileSync(browser, ['#!/bin/sh', `printf '%s\\n' "$1" >> '${opened}'`, 'sleep 0.3', 'exit 0', ''].join('\n'))
    chmodSync(browser, 0o755)
    process.env.BROWSER = browser
    await addressRows(proof, google, home)
    await signInRows(proof, google, stored as () => Record<string, any>)
    await screenRows(proof, google, home, opened)
  } finally {
    google.close()
    rmSync(authFile, { force: true })
    for (const name of ENV_NAMES) {
      if (kept[name] === undefined) delete process.env[name]
      else process.env[name] = kept[name]
    }
  }
}

function settled(handles: GeminiConnectHandles): Promise<{ ok: true } | { ok: false; error: string }> {
  return handles.result.then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }))
}

async function urlOf(handles: GeminiConnectHandles): Promise<URL> {
  await waitFor(() => handles.authorizeUrl !== '', 3000)
  return new URL(handles.authorizeUrl)
}

async function signInRows(proof: AiPlanProof, google: GoogleStandIn, stored: () => Record<string, any>): Promise<void> {
  proof.hint('to fix, the sign-in is beginGeminiAiPlanBrowserConnect in src/models/roads/gemini/geminiAccounts.ts, its facts in src/models/roads/gemini/geminiAiPlan.ts')
  let told = ''
  const handles = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true, onAuthorizeUrl: url => { told = url } })
  const firstSync = handles.authorizeUrl
  const url = await urlOf(handles)
  const q = url.searchParams
  const redirect = new URL(q.get('redirect_uri') ?? 'http://invalid/')
  proof.check('the sign-in listens on 127.0.0.1 on a port the OS gives, then names the authorize address with that port', firstSync === '' && told === handles.authorizeUrl && redirect.hostname === '127.0.0.1' && redirect.pathname === '/oauth2callback' && Number(redirect.port) === handles.boundLoopbackPort() && Number(redirect.port) > 0, `${firstSync} · ${told} · ${handles.boundLoopbackPort()}`)
  proof.check('the authorize address asks for the plan scope alone with PKCE, a state and a nonce, for the client the environment names, and asks no consent the first time', `${url.origin}${url.pathname}` === `${google.base}/auth` && q.get('client_id') === STAND_IN_CLIENT_ID && q.get('response_type') === 'code' && q.get('scope') === `openid email profile ${PLAN_SCOPE}` && q.get('code_challenge_method') === 'S256' && (q.get('code_challenge')?.length ?? 0) >= 43 && (q.get('state')?.length ?? 0) >= 16 && (q.get('nonce')?.length ?? 0) >= 16 && q.get('state') !== q.get('nonce') && !q.has('prompt') && !q.has('login_hint'), url.href)
  google.nonce = 'stand-in-nonce-signin'
  const hitsBefore = google.hits.length
  const browsed = await google.browse(handles.authorizeUrl)
  const outcome = await settled(handles)
  const exchange = google.hits.slice(hitsBefore).find(hit => hit.path === '/token' && hit.form.get('grant_type') === 'authorization_code')
  const refreshes = google.hits.slice(hitsBefore).filter(hit => hit.path === '/token' && hit.form.get('grant_type') === 'refresh_token')
  const code = new URL(browsed.location ?? 'http://invalid/').searchParams.get('code') ?? ''
  proof.check('the browser comes back to the loopback callback and the sign-in completes', outcome.ok && browsed.callback?.status !== undefined && browsed.callback.status < 400, JSON.stringify(outcome))
  proof.check('the code exchange carries a proof whose jti is the hash of the code and no nonce, with the verifier and the loopback address', exchange?.proof?.verified === true && exchange.proof.claims.jti === Buffer.from(new Bun.CryptoHasher('sha256').update(code).digest()).toString('base64url') && exchange.proof.claims.nonce === undefined && exchange.form.get('redirect_uri') === redirect.href && (exchange.form.get('code_verifier')?.length ?? 0) >= 43 && exchange.answered === 200, JSON.stringify(exchange && { claims: exchange.proof?.claims, form: Object.fromEntries(exchange.form) }))
  proof.check('the sign-in refreshes once right away with the same key, answering the nonce challenge, so a bad key fails here and not an hour later', refreshes.length === 2 && refreshes[0]?.error === 'use_dpop_nonce' && refreshes[1]?.answered === 200 && refreshes.every(hit => hit.proof?.thumb === exchange?.proof?.thumb), JSON.stringify(refreshes.map(hit => [hit.answered, hit.error])))
  const aiPlan = stored().aiPlan
  proof.check('the sign-in is stored keyed by its subject, with the address, the client, the key, Google\'s nonce, a fresh token and the refresh token, and becomes the active source', aiPlan?.subject === '1170000000000000fixture' && aiPlan.email === 'ultra@example.invalid' && aiPlan.clientId === STAND_IN_CLIENT_ID && aiPlan.dpopKey?.kty === 'EC' && typeof aiPlan.dpopKey.d === 'string' && aiPlan.dpopNonce === 'stand-in-nonce-signin' && aiPlan.tokens.refreshToken.startsWith('1//fixture-ai-plan-refresh-') && aiPlan.tokens.accessToken.startsWith('ya29.fixture-ai-plan-refreshed-') && stored().preferredSource === 'ai-plan' && resolveGeminiAccount()?.kind === 'ai-plan', JSON.stringify(aiPlan && { ...aiPlan, dpopKey: aiPlan.dpopKey?.kty }))
  const receipt = finishGeminiAiPlanConnect().receipt
  proof.check('the receipt names the plan and the address and says the requests follow the Unpaid Services Terms', receipt.startsWith('Gemini connected: Google AI Ultra plan as ultra@example.invalid — the active source; requests ride the Gemini API on your plan\'s own daily quota and follow the Gemini API Unpaid Services Terms: Google may use your prompts, code and replies to improve its products, and reviewers may read them.'), receipt)

  for (const [script, words] of [['no-refresh', 'Google gave no lasting access to the Google AI Ultra plan, so it is not connected'], ['no-scope', 'The Gemini permission was not granted, so the Google AI Ultra plan is not connected']] as const) {
    rmSync(geminiAuthPathForDisplay(), { force: true })
    google.script.exchange = script
    const short = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
    await google.browse((await urlOf(short)).href)
    const said = await settled(short)
    proof.check(`a grant ${script === 'no-refresh' ? 'with no refresh token' : 'without the plan scope'} is not a sign-in: it says so and stores none`, !said.ok && said.error.startsWith(words) && stored().aiPlan === undefined, JSON.stringify(said))
    google.script.exchange = 'tokens'
    const again = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
    const next = (await urlOf(again)).searchParams
    proof.check(`…and the next sign-in asks for consent again, for that address`, next.get('prompt') === 'consent' && next.get('login_hint') === 'ultra@example.invalid', `${next.get('prompt')} ${next.get('login_hint')}`)
    await google.browse(again.authorizeUrl)
    await settled(again)
    const after = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
    proof.check('…and once a sign-in lands, consent is not asked again', !(await urlOf(after)).searchParams.has('prompt') && stored().aiPlan !== undefined)
    after.cancel('the proof is done with it')
    await settled(after)
  }

  noteGeminiAiPlanConsentNeeded()
  const noted = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  const notedQuery = (await urlOf(noted)).searchParams
  proof.check('when the wire meets the permission off, noteGeminiAiPlanConsentNeeded makes the next sign-in ask consent for the stored address', notedQuery.get('prompt') === 'consent' && notedQuery.get('login_hint') === 'ultra@example.invalid', notedQuery.toString())
  noted.cancel('the proof is done with it')
  await settled(noted)

  for (const [script, reason] of [['bad-nonce', 'nonce'], ['bad-audience', 'audience']] as const) {
    rmSync(geminiAuthPathForDisplay(), { force: true })
    google.script.exchange = script
    const bad = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
    await google.browse((await urlOf(bad)).href)
    const said = await settled(bad)
    proof.check(`an ID token with the wrong ${reason} is refused and nothing is stored`, !said.ok && said.error === `Google's sign-in answer did not check out (${reason}), so nothing was stored — sign in again.` && stored().aiPlan === undefined, JSON.stringify(said))
  }
  google.script.exchange = 'unauthorized_client'
  const refusedClient = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  await google.browse((await urlOf(refusedClient)).href)
  const clientSaid = await settled(refusedClient)
  proof.check('a client Google has not approved: Google\'s refusal at the exchange is said as Google said it', !clientSaid.ok && clientSaid.error === 'Google refused this OAuth client for the Google AI Ultra plan (Google said: OAuth client is not authorized).', JSON.stringify(clientSaid))
  google.script.exchange = 'tokens'
  google.script.authorize = 'unauthorized_client'
  const blocked = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  const page = await google.browse((await urlOf(blocked)).href)
  let pending = true
  void blocked.result.catch(() => {}).finally(() => { pending = false })
  await painted(200)
  proof.check('when Google blocks the client before its consent screen, nothing comes back: the sign-in keeps waiting and stores nothing', page.status === 400 && page.location === undefined && pending && (stored().aiPlan === undefined), `${page.status} ${pending}`)
  blocked.cancel('cancelled from the proof')
  proof.check('…and esc ends that wait', !(await settled(blocked)).ok)
  google.script.authorize = 'access_denied'
  const denied = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  await google.browse((await urlOf(denied)).href)
  const deniedSaid = await settled(denied)
  proof.check('cancelling on Google\'s page is said as cancelled, with nothing stored', !deniedSaid.ok && deniedSaid.error === "The Google AI Ultra plan sign-in was cancelled on Google's page — nothing stored.", JSON.stringify(deniedSaid))
  google.script.authorize = 'grant'

  const pasted = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  const hop = await fetch((await urlOf(pasted)).href, { redirect: 'manual' })
  pasted.completeWithRedirect(hop.headers.get('location') ?? '')
  proof.check('over SSH the redirected address pasted into Mercury completes the sign-in', (await settled(pasted)).ok && stored().aiPlan?.subject === '1170000000000000fixture')

  writePreferredGeminiSource('api-key')
  process.env.GEMINI_API_KEY = 'AIzaFixtureKeyForTheActivationRow000000'
  const activated = activateGeminiSource('ai-plan')
  proof.check('with an API key also stored, ↵ on the plan row makes it the active source and says so', activated.ok && activated.receipt.startsWith('Gemini: the Google AI Ultra plan is now the active source — requests ride the Gemini API on your plan\'s own daily quota') && resolveGeminiAccount()?.kind === 'ai-plan', activated.receipt)
  delete process.env.GEMINI_API_KEY

  const slot = geminiSlots({}).find(entry => entry.id === 'gemini:ai-plan')
  proof.check('/accounts shows the plan with its address as the active subscription', slot?.kindLabel === 'Google AI Ultra plan' && slot.signInEmail === 'ultra@example.invalid' && slot.active && slot.removal.route === 'gemini-ai-plan', JSON.stringify(slot))
  const grant = stored().aiPlan?.tokens.refreshToken as string
  let hitsAt = google.hits.length
  const removed = slot ? executeSlotRemoval(slot) : undefined
  proof.check('signing out on this device drops the sign-in here, sends nothing, and says the grant stays at Google', removed?.mutated === true && removed.note === 'Google AI Ultra plan signed out on this device — Google keeps the grant until it ends; /logins gemini disconnects it, or https://myaccount.google.com/connections' && stored().aiPlan === undefined && google.hits.length === hitsAt && google.grants.get(grant)?.alive === true, JSON.stringify(removed))

  const back = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  await google.browse((await urlOf(back)).href)
  await settled(back)
  const live = stored().aiPlan?.tokens.refreshToken as string
  hitsAt = google.hits.length
  const disconnected = await disconnectGeminiAiPlanAtGoogle()
  const revoke = google.hits.slice(hitsAt).find(hit => hit.path === '/revoke')
  proof.check('disconnecting revokes the grant at Google with the refresh token and no proof, and drops it here', disconnected.ok && disconnected.receipt === "Gemini: the Google AI Ultra plan is disconnected — Google revoked Mercury's access and nothing of it stays on this device." && revoke?.form.get('token') === live && revoke.headers.dpop === undefined && google.grants.get(live)?.alive === false && stored().aiPlan === undefined, JSON.stringify({ disconnected, revoke: revoke && Object.fromEntries(revoke.form) }))
  const again = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
  await google.browse((await urlOf(again)).href)
  await settled(again)
  google.script.revoke = 'refused'
  const refused = await disconnectGeminiAiPlanAtGoogle()
  proof.check('when Google does not confirm the revoke, the sign-in still leaves this device and the user is sent to Google\'s connections page', !refused.ok && refused.receipt === 'Gemini: the Google AI Ultra plan is signed out on this device, but Google did not confirm the disconnect (Google said: invalid_token) — remove Mercury at https://myaccount.google.com/connections.' && stored().aiPlan === undefined, refused.receipt)
  google.script.revoke = 'ok'
}

async function screenRows(proof: AiPlanProof, google: GoogleStandIn, home: string, opened: string): Promise<void> {
  proof.hint('to fix, the rows are geminiConnectRows in src/models/sign-in/gemini-connect/geminiConnectGuide.ts, the card src/models/sign-in/flow-cards/GeminiConnect.tsx, the boot face src/screen/boot-face/logins/picks.ts and runs.ts')
  const handed = (): string[] => (existsSync(opened) ? readFileSync(opened, 'utf8').split('\n').filter(Boolean) : [])
  const { GeminiConnect } = await import('../../../src/models/sign-in/flow-cards/GeminiConnect.tsx')
  const { BootLoginsScreen, collectLoginsScreenFacts } = await import('../../../src/screen/boot-face/BootLoginsScreen.tsx')
  const { AppStateProvider } = await import('../../../src/screen/app-state/AppState.tsx')
  const { KeybindingSetup } = await import('../../../src/screen/keys/KeybindingProviderSetup.tsx')
  const { ThemeProvider } = await import('../../../src/screen/theme/ThemeProvider.tsx')
  const { PopupCompactContext } = await import('../../../src/screen/overlays/popupFormContext.ts')
  const { Box } = await import('../../../src/screen/themedRenderer.ts')
  const wrap = (child: never, columns: number, rows: number) => createElement(AppStateProvider as never, {}, createElement(ThemeProvider as never, {}, createElement(KeybindingSetup as never, {}, createElement(Box as never, { width: columns, height: rows, flexDirection: 'column' }, child))))
  const card = async (columns: number, rows: number, results: unknown[]) => mountOffscreen(wrap(createElement(PopupCompactContext.Provider, { value: { compact: false, setMarker: () => {} } }, createElement(GeminiConnect, { onResult: (result: unknown) => results.push(result) })) as never, columns, rows), columns, rows)
  const face = async (columns: number, rows: number) => {
    const m = await mountOffscreen(wrap(createElement(BootLoginsScreen as never, { facts: collectLoginsScreenFacts(), family: 'gemini', fullScene: { columns, rows } }) as never, columns, rows), columns, rows)
    await waitFor(() => m.lines().some(line => line.includes('❯')), 3000)
    m.push(KEY.enter)
    await painted(200)
    return m
  }

  seedGeminiAiPlanSignIn(home, { accessToken: 'ya29.fixture-hidden', expiresAtMs: Date.now() + HOUR, preferred: true })
  for (const name of ['MERCURY_GEMINI_AI_PLAN_CLIENT_ID', 'MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET']) delete process.env[name]
  proof.check('without a client a stored AI plan sign-in, even preferred, is not the active source, not on /accounts and not among the rows', resolveGeminiAccount()?.kind !== 'ai-plan' && !geminiSlots({}).some(entry => entry.id === 'gemini:ai-plan') && !geminiConnectRows(liveGeminiConnectFacts()).some(row => row.value === 'ai-plan' || row.value === 'ai-plan-off'), JSON.stringify(geminiConnectRows(liveGeminiConnectFacts()).map(row => row.value)))
  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    const results: unknown[] = []
    const shownCard = await card(columns, rows, results)
    await waitFor(() => flat(shownCard).includes('Connect Google Gemini'), 2000)
    proof.check(`without a client, the card at ${columns}x${rows} shows nothing of the AI Ultra road`, flat(shownCard).includes('Connect Google Gemini') && !/Sign in with Google \(AI Ultra\)|Google AI Ultra plan|Unpaid Services/.test(flat(shownCard)), flat(shownCard))
    shownCard.unmount()
    const shownFace = await face(columns, rows)
    proof.check(`without a client, the boot face's Logins at ${columns}x${rows} shows nothing of the AI Ultra road`, flat(shownFace).includes('Google Gemini') && !/Sign in with Google \(AI Ultra\)|Google AI Ultra plan|Unpaid Services/.test(flat(shownFace)), flat(shownFace))
    shownFace.unmount()
  }
  rmSync(geminiAuthPathForDisplay(), { force: true })

  Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)
  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    const results: unknown[] = []
    const shownCard = await card(columns, rows, results)
    await waitFor(() => flat(shownCard).includes('Connect Google Gemini'), 2000)
    proof.check(`with a client, the card at ${columns}x${rows} offers Sign in with Google (AI Ultra) second, under the present Sign in with Google`, flat(shownCard).includes(ROW) && flat(shownCard).indexOf('Sign in with Google — your plan') < flat(shownCard).indexOf(ROW) && flat(shownCard).indexOf(ROW) < flat(shownCard).indexOf('API key — the easiest'), flat(shownCard))
    shownCard.push(KEY.down)
    await painted(120)
    const handedBefore = handed().length
    shownCard.push(KEY.enter)
    const waiting = await waitFor(() => flat(shownCard).includes(`${google.base}/auth?`), 3000)
    const words = flat(shownCard)
    proof.check(`with a client, ↵ on it in the card at ${columns}x${rows} starts the sign-in at once: the title, the Unpaid Services words and Google's terms address, and the address to visit`, waiting && words.includes('Sign in with Google (AI Ultra)') && words.includes(TERMS) && words.includes('https://ai.google.dev/gemini-api/terms#unpaid-services') && words.includes('or paste the redirected URL'), words)
    await waitFor(() => handed().length > handedBefore, 3000)
    const lastOpened = handed().slice(handedBefore).at(-1) ?? ''
    if (columns === 120 && lastOpened.startsWith(`${google.base}/auth?`)) {
      await google.browse(lastOpened)
      proof.check('the browser the card opened completes the sign-in and the card says it is connected', (await waitFor(() => results.length > 0, 4000)) && JSON.stringify(results).includes('Gemini connected: Google AI Ultra plan as ultra@example.invalid'), JSON.stringify(results))
    }
    proof.check(`the card at ${columns}x${rows} handed the browser the stand-in's authorize address`, lastOpened.startsWith(`${google.base}/auth?`), lastOpened)
    shownCard.unmount()
  }
  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    const shownFace = await face(columns, rows)
    shownFace.push(KEY.down)
    await painted(150)
    proof.check(`with a client, the boot face's Logins at ${columns}x${rows} lists the AI Ultra row${columns >= 100 ? ' and its pane gives the Unpaid Services words' : ''}`, /❯ Sign in with Google \(AI Ultra\)|Google AI Ultra plan — connected/.test(shownFace.lines().join('\n').replace(/[│]/g, ' ')) && (columns < 100 || paneWords(shownFace).includes(TERMS)), paneWords(shownFace))
    shownFace.push(KEY.enter)
    const facing = await waitFor(() => flat(shownFace).includes('If nothing opened, visit:'), 3000)
    proof.check(`↵ on it in the boot face at ${columns}x${rows} starts the sign-in at once and shows the wait with the plan's words`, facing && flat(shownFace).replace(/\s+/g, '').includes('SigninwithGoogle(AIUltra):'), flat(shownFace))
    shownFace.unmount()
  }
}

async function addressRows(proof: AiPlanProof, google: GoogleStandIn, home: string): Promise<void> {
  const geminiAiPlanAddress = (aiPlanFacts as Partial<typeof aiPlanFacts>).geminiAiPlanAddress ?? ((_kind: string, configured: string): string | undefined => configured)
  proof.hint('to fix, every address of the AI plan passes geminiAiPlanAddress in src/models/roads/gemini/geminiAiPlan.ts before anything is sent: Google\'s own address exactly, or a canonical loopback address in a proof-shape run')
  const port = new URL(google.base).port
  const official = { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke', api: 'https://generativelanguage.googleapis.com/v1beta' } as const
  const refused = [
    'https://evil.example/token',
    'https://oauth2.googleapis.com.evil.example/token',
    'https://oauth2.googleapis.com@evil.example/token',
    'https://user:pass@oauth2.googleapis.com/token',
    'http://oauth2.googleapis.com/token',
    'https://oauth2.googleapis.com:443/token',
    'https://OAUTH2.googleapis.com/token',
    'https://oauth2.googleapis.com/token?x=1',
    `http://2130706433:${port}/token`,
    `http://0x7f.0.0.1:${port}/token`,
    `http://127.1:${port}/token`,
    `http://017700000001:${port}/token`,
    `http://localhost:${port}/token`,
    `http://127.0.0.2:${port}/token`,
    `http://user@127.0.0.1:${port}/token`,
    `http://127.0.0.1/token`,
    `http://127.0.0.1:${port}/token#x`,
    'file:///etc/passwd',
    'not a url',
  ]
  const kinds = ['authorize', 'token', 'revoke', 'api'] as const
  proof.check('Google\'s own address of each kind passes as it is', kinds.every(kind => geminiAiPlanAddress(kind, official[kind]) === official[kind]))
  const passed = refused.flatMap(address => kinds.filter(kind => geminiAiPlanAddress(kind, address) !== undefined).map(kind => `${kind}: ${address}`))
  proof.check('another origin, a lookalike host, userinfo, plain http, an explicit default port, other letter case, a query or fragment, a numeric or short spelling of loopback, localhost, another loopback address, or no port: none passes for any kind', passed.length === 0, passed.join(' · '))
  proof.check('a canonical 127.0.0.1 address with a port passes in this proof-shape run', geminiAiPlanAddress('token', `${google.base}/token`) === `${google.base}/token` && geminiAiPlanAddress('api', `http://[::1]:${port}/v1beta`) === `http://[::1]:${port}/v1beta`)
  const shape = process.env.MERCURY_LOCAL_PROBE_TARGETS
  delete process.env.MERCURY_LOCAL_PROBE_TARGETS
  const outside = kinds.map(kind => geminiAiPlanAddress(kind, `${google.base}/${kind}`))
  const officialOutside = kinds.every(kind => geminiAiPlanAddress(kind, official[kind]) === official[kind])
  if (shape === undefined) delete process.env.MERCURY_LOCAL_PROBE_TARGETS
  else process.env.MERCURY_LOCAL_PROBE_TARGETS = shape
  proof.check('outside a proof-shape run no loopback address passes either: only Google\'s own', outside.every(address => address === undefined) && officialOutside, JSON.stringify(outside))

  const elsewhere = await startGoogleStandIn()
  try {
    for (const [name, value] of [['MERCURY_GEMINI_OAUTH_TOKEN_BASE', `http://2130706433:${new URL(elsewhere.base).port}/token`], ['MERCURY_GEMINI_OAUTH_TOKEN_BASE', 'https://evil.example/token']] as const) {
      const kept = process.env[name]
      process.env[name] = value
      const planted = seedGeminiAiPlanSignIn(home, { accessToken: 'ya29.fixture-address-stale', expiresAtMs: Date.now() - 1, refreshToken: `1//fixture-address-${value.length}` })
      google.bind(planted.refreshToken, planted.key)
      const before = elsewhere.hits.length + google.hits.length
      const answered = await resolveGeminiRequestAuth({ sourceKind: 'ai-plan' })
      const started = beginGeminiAiPlanBrowserConnect({ skipBrowserOpen: true })
      const said = await Promise.race([settled(started), painted(1500).then(() => ({ ok: false as const, error: `the sign-in started and waited on port ${started.boundLoopbackPort()}` }))])
      started.cancel('the proof is done with it')
      proof.check(`${name}=${value}: the refresh sends nothing and answers no bearer; the sign-in refuses to start and says why`, answered === undefined && elsewhere.hits.length + google.hits.length === before && !said.ok && said.error === "The Google AI Ultra plan talks only to Google's own addresses, and MERCURY_GEMINI_OAUTH_TOKEN_BASE names another, so nothing was sent." && started.boundLoopbackPort() === undefined, `${JSON.stringify(answered)} · ${JSON.stringify(said)}`)
      if (kept === undefined) delete process.env[name]
      else process.env[name] = kept
    }
    const keptApi = process.env.MERCURY_GEMINI_API_BASE
    process.env.MERCURY_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com.evil.example/v1beta'
    seedGeminiAiPlanSignIn(home, { accessToken: 'ya29.fixture-address-fresh', expiresAtMs: Date.now() + HOUR })
    const before = google.hits.length
    proof.check('MERCURY_GEMINI_API_BASE naming another origin: no bearer is answered for the wire, and nothing is refreshed', (await resolveGeminiRequestAuth({ sourceKind: 'ai-plan' })) === undefined && google.hits.length === before)
    process.env.MERCURY_GEMINI_API_BASE = keptApi

    google.script.redirectTo = `${elsewhere.base}/token`
    const planted = seedGeminiAiPlanSignIn(home, { accessToken: 'ya29.fixture-redirected', expiresAtMs: Date.now() - 1, refreshToken: '1//fixture-redirected-refresh' })
    google.bind(planted.refreshToken, planted.key)
    const elsewhereBefore = elsewhere.hits.length
    const redirected = await resolveGeminiRequestAuth({ sourceKind: 'ai-plan' })
    const revokeKept = process.env.MERCURY_GEMINI_OAUTH_REVOKE_BASE
    process.env.MERCURY_GEMINI_OAUTH_REVOKE_BASE = `${google.base}/revoke`
    const revoked = await disconnectGeminiAiPlanAtGoogle()
    process.env.MERCURY_GEMINI_OAUTH_REVOKE_BASE = revokeKept
    google.script.redirectTo = undefined
    proof.check('a token or revoke answer that redirects elsewhere is not followed: the refresh token and the proof reach no other server', redirected === undefined && elsewhere.hits.length === elsewhereBefore && !revoked.ok && google.hits.filter(hit => hit.answered === 307).length >= 2, `${elsewhere.hits.length - elsewhereBefore} reached elsewhere · ${revoked.receipt}`)
  } finally {
    elsewhere.close()
    rmSync(geminiAuthPathForDisplay(), { force: true })
  }
}
