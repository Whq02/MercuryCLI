#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'


let failures = 0
const SECTION_FIX: Record<string, string> = {
  '§1': 'change getEngineModel in src/models/catalogue/engineModel.ts, declaredRouteOf in src/models/roads/routeLaw.ts or utilityCallFor in src/models/catalogue/utilityModel.ts',
  '§2': 'change the token counters in src/models/facts/tokenEstimation.ts so they answer null without a request when the session is not on the first-party route',
  '§3': 'change src/models/facts/tokenEstimation.ts so an Anthropic-route session still posts to the count_tokens endpoint',
  '§4': 'change src/models/roads/idSpaces.ts (recognizeModelId, unrecognisedModelIdReason), src/models/roads/homeLaneAdmission.ts (homeLaneAdmissionRefusal) or src/models/roads/validateModel.ts',
  '§5': 'change homeLaneAdmissionRefusal in src/models/roads/homeLaneAdmission.ts or routedCallModel in src/models/roads/callModelRouter.ts',
  '§6': 'change src/models/catalogue/computedDefault.ts (evaluateComputedDefault, orderCredentials) or getEngineModel and getDefaultEngineModel in src/models/catalogue/engineModel.ts',
  '§7': 'change src/models/sign-in/flow-cards/loginFamilyRows.ts, nonAnthropicBootNotice in src/models/roads/providerUsability.ts or notLoggedInGateDecision in src/models/wallet/wallet.ts',
  '§8': 'change src/screen/concourse-model/workerModels.ts, src/daemon/switchboard/bootBirthFacts.ts or operatorFacingBirthReason in src/daemon/switchboard/bornSession.ts',
  '§9': 'change choiceWithdrawn in src/models/roads/providerUsage.ts, the resume road in src/daemon/concourse-workers/admit.ts, the sign-out count in src/models/sign-in/account-ledger/signInLedger.ts or the saved default in getUserSpecifiedModelSetting (src/models/catalogue/engineModel.ts)',
}
let sectionKey = ''
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const fix = SECTION_FIX[sectionKey]
  const failureText = fix === undefined ? detail : (detail ? detail + ' | ' : '') + 'to fix: ' + fix
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && failureText ? ` — ${failureText}` : ''}`)
}
function section(title: string): void {
  sectionKey = title.slice(0, 2)
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

console.log('============================================================')
console.log(' sovereign home — no first-party credential, an OpenRouter default')
console.log('============================================================')

for (const key of [
  'https_proxy',
  'HTTPS_PROXY',
  'http_proxy',
  'HTTP_PROXY',
  'MERCURY_API_UNIX_SOCKET',
  'MERCURY_CLIENT_CERT',
  'MERCURY_CLIENT_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'MERCURY_OAUTH_TOKEN',
  'MERCURY_MODEL',
  'MERCURY_DEFAULT_OPUS_MODEL',
  'MERCURY_DEFAULT_SONNET_MODEL',
  'MERCURY_DEFAULT_HAIKU_MODEL',
  'MERCURY_DEFAULT_FABLE_MODEL',
  'MERCURY_CUSTOM_MODEL_OPTION',
  'OPENAI_API_KEY',
  'ZAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'MOONSHOT_API_KEY',
  'DEEPSEEK_API_KEY',
  'HF_TOKEN',
  'MERCURY_CONFIG_DIR',
  'MERCURY_AUTH_SCOPE_DIR',
]) {
  delete process.env[key]
}
delete process.env.NODE_ENV
const scratch = mkdtempSync(join(tmpdir(), 'prove-sovereign-home-'))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
for (const key of (await import('../../src/models/sign-in/credentials/credentialEnvSpellings.js')).ALL_PROVIDER_CREDENTIAL_ENV_VARS) delete process.env[key]

const HOME_MODEL = 'openrouter/nvidia/nemotron-nano-9b-v2:free'
const HOME_SLUG = 'nvidia/nemotron-nano-9b-v2:free'

const seen: Array<{ method: string; url: string; firstParty: boolean }> = []
const CATALOGUE = {
  data: [{ id: HOME_SLUG, name: 'NVIDIA: Nemotron Nano 9B (free)', context_length: 128_000 }],
  total_count: 1,
  links: { next: null },
}
const origin = createServer((req, res) => {
  const url = req.url ?? ''
  const path = url.split('?')[0] ?? ''
  const catalogue = path.startsWith('/openrouter/')
  seen.push({ method: req.method ?? '', url, firstParty: !catalogue })
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk as Buffer))
  req.on('end', () => {
    if (catalogue) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(path.endsWith('/models') ? CATALOGUE : {}))
      return
    }
    if (Buffer.concat(chunks).toString('utf8').includes('"stream":true')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const message = { id: 'msg_fixture', type: 'message', role: 'assistant', content: [], model: 'fixture', stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 1 } }
      res.end([
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message })}`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })}`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })}`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}`,
        '',
      ].join('\n\n'))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ input_tokens: 7, id: 'msg_fixture', type: 'message', role: 'assistant', content: [], model: 'fixture', stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 1 } }))
  })
})
const port = await new Promise<number>(resolve => {
  origin.listen(0, '127.0.0.1', () => {
    const address = origin.address()
    resolve(typeof address === 'object' && address !== null ? address.port : 0)
  })
})
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`
process.env.MERCURY_OPENROUTER_API_BASE = `http://127.0.0.1:${port}/openrouter/api/v1`
const firstPartyHits = (): number => seen.filter(hit => hit.firstParty).length

const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.js')

function seedHome(model: string): void {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ engine: { model } }))
  resetSettingsCache()
}

async function hitsDuring<T>(work: () => Promise<T>): Promise<{ result: T | 'threw'; hits: number; last?: { method: string; url: string } }> {
  const before = firstPartyHits()
  let result: T | 'threw'
  try {
    result = await work()
  } catch {
    result = 'threw'
  }
  const hits = firstPartyHits() - before
  const last = seen.filter(hit => hit.firstParty).at(-1)
  return { result, hits, ...(hits > 0 && last ? { last: { method: last.method, url: last.url } } : {}) }
}

section('§1 the sovereign home resolves onto its own lane, the utility call included')
process.env.OPENROUTER_API_KEY = 'sk-or-fixture-sovereign-home'
seedHome(HOME_MODEL)
const { getEngineModel } = await import('../../src/models/catalogue/engineModel.js')
const { declaredRouteOf } = await import('../../src/models/roads/routeLaw.js')
const { utilityCallFor } = await import('../../src/models/catalogue/utilityModel.js')
{
  const main = getEngineModel()
  check('the main-loop model is the operator\'s OpenRouter free tier', main === HOME_MODEL, main)
  check('…and routes to openrouter', declaredRouteOf(main) === 'openrouter', declaredRouteOf(main))
  const utility = utilityCallFor().model
  check('the session\'s utility call rides the session\'s own id (never a first-party hop)', utility === HOME_MODEL, utility)
  check('…the pure resolver agrees', utilityCallFor(HOME_MODEL).model === HOME_MODEL, utilityCallFor(HOME_MODEL).model)
  check('no first-party id anywhere in the utility call', !/claude/i.test(utility), utility)
}

section('§2 the token counters answer null on the sovereign home and the origin sees nothing')
const tokEst = await import('../../src/models/facts/tokenEstimation.js')
{
  const text = 'x '.repeat(30_000)
  const a = await hitsDuring(() => tokEst.countTokensWithAPI(text))
  check('countTokensWithAPI answers null (the caller keeps its estimate)', a.result === null, JSON.stringify(a))
  check('…and no request reached the first-party origin (base: one POST carrying the OpenRouter id)', a.hits === 0, JSON.stringify(a))
  const b = await hitsDuring(() => tokEst.countMessagesTokensWithAPI([{ role: 'user', content: text }], []))
  check('countMessagesTokensWithAPI answers null', b.result === null, JSON.stringify(b))
  check('…with no request', b.hits === 0, JSON.stringify(b))
  const c = await hitsDuring(() => tokEst.countTokensViaHaikuFallback([{ role: 'user', content: text }], []))
  check('countTokensViaHaikuFallback answers null (no first-party create probe)', c.result === null, JSON.stringify(c))
  check('…with no request', c.hits === 0, JSON.stringify(c))
  check('the sovereign home never named a first-party id to the origin', firstPartyHits() === 0, JSON.stringify(seen))
}

section('§3 an Anthropic-route home with a first-party key DOES reach the origin (the spy bites)')
{
  delete process.env.OPENROUTER_API_KEY
  process.env.ANTHROPIC_API_KEY = 'sk-ant-fixture-control-leg-0000000000'
  seedHome('claude-sonnet-5')
  const main = getEngineModel()
  check('premise: the control home routes to anthropic', declaredRouteOf(main) === 'anthropic', main)
  const a = await hitsDuring(() => tokEst.countTokensWithAPI('x '.repeat(30_000)))
  check('countTokensWithAPI reached the origin', a.hits >= 1, JSON.stringify(a))
  check('…at the count endpoint', /count_tokens/.test(a.last?.url ?? ''), JSON.stringify(a.last))
  check('…and answered the origin\'s count', a.result === 7, JSON.stringify(a))
  delete process.env.ANTHROPIC_API_KEY
}

section('§4 the home lane is a declared family; an id no family declares names itself')
const { recognizeModelId, unrecognisedModelIdReason, declaredIdSpacesLine } = await import('../../src/models/roads/idSpaces.js')
const { homeLaneAdmissionRefusal } = await import('../../src/models/roads/homeLaneAdmission.js')
{
  const kind = (id: string, env?: Record<string, string | undefined>): string => {
    const r = recognizeModelId(id, env ?? {})
    return r.kind === 'declared' ? `declared:${r.route}` : r.kind === 'first-party' ? `first-party:${r.why}` : r.kind
  }
  check('the operator\'s OpenRouter id is declared:openrouter', kind(HOME_MODEL) === 'declared:openrouter', kind(HOME_MODEL))
  check('gpt-5.6-sol is declared:openai · glm is declared:zai · huggingface/x/y is declared:huggingface',
    kind('gpt-5.6-sol') === 'declared:openai' && kind('glm') === 'declared:zai' && kind('huggingface/Qwen/Qwen3') === 'declared:huggingface')
  check('a claude-* id is first-party by its mark, context rider detached', kind('claude-sonnet-5[1m]') === 'first-party:claude-mark', kind('claude-sonnet-5[1m]'))
  check('a gateway spelling keeps the mark inside the family', kind('us.anthropic.claude-opus-5-v1:0') === 'first-party:claude-mark')
  check('the setting aliases are first-party (opus · fable[1m] · sonnet5)',
    kind('opus') === 'first-party:alias' && kind('fable[1m]') === 'first-party:alias' && kind('sonnet5') === 'first-party:alias')
  check('an env-pinned id is first-party by the pin\'s own name (a gateway-served spelling included)',
    kind('my-gateway-model', { MERCURY_CUSTOM_MODEL_OPTION: 'my-gateway-model' }) === 'first-party:env-pin' &&
      kind('proxy-served', { MERCURY_MODEL: 'proxy-served[1m]' }) === 'first-party:env-pin')
  check('a bare vendor slug is carrier-shaped (the wire owner refuses it on every bare lane)',
    kind('anthropic/claude-opus-5') === 'carrier-shaped' && kind('qwen/qwen3-coder') === 'carrier-shaped')
  check('an id no family declares is UNRECOGNISED — never first-party by remainder', kind('foo-bar-9') === 'unrecognised' && kind('nemotron-nano') === 'unrecognised')
  check('the reason names the id and every declared family from the table',
    /'foo-bar-9'/.test(unrecognisedModelIdReason('foo-bar-9')) && /openrouter\/…/.test(declaredIdSpacesLine()) && /gpt-\*/.test(declaredIdSpacesLine()) && /claude-\*/.test(declaredIdSpacesLine()))

  const firstPartyNoFact = { firstPartyBaseUrl: () => true, env: {} }
  const refusal = homeLaneAdmissionRefusal('foo-bar-9', firstPartyNoFact)
  check('unrecognised + first-party origin + no earned fact ⇒ the typed refusal, byte-stable on the sentence head',
    typeof refusal === 'string' && refusal.startsWith("'foo-bar-9' is not a model id any provider family declares ("), String(refusal))
  check('…naming BOTH earned roads and the /model remedy (operator-fixable without reading code)',
    typeof refusal === 'string' && /MERCURY_MODEL, MERCURY_DEFAULT_\*_MODEL or MERCURY_CUSTOM_MODEL_OPTION pin/.test(refusal) && /ANTHROPIC_BASE_URL/.test(refusal) && /\/model/.test(refusal), String(refusal))
  check('…and stating the refusal came before any request', typeof refusal === 'string' && /Refused before any request/.test(refusal), String(refusal))
  check('a gateway base URL admits (its endpoint owns its ids)',
    homeLaneAdmissionRefusal('foo-bar-9', { ...firstPartyNoFact, firstPartyBaseUrl: () => false }) === null)
  check('the env-pin road admits — the pinned id is first-party by the pin\'s own name AND the routing law carries it home (routing joins recognition)',
    homeLaneAdmissionRefusal('proxy-served', { ...firstPartyNoFact, env: { MERCURY_MODEL: 'proxy-served' } }) === null &&
      declaredRouteOf('proxy-served', { MERCURY_MODEL: 'proxy-served' }) === 'anthropic')
  check('a first-party id keeps the lane\'s own auth refusal (admitted here)', homeLaneAdmissionRefusal('claude-sonnet-5', firstPartyNoFact) === null)
  check('a declared family never reaches this door (admitted here, routed elsewhere)', homeLaneAdmissionRefusal('gpt-5.6-sol', firstPartyNoFact) === null)

  seedHome(HOME_MODEL)
  process.env.ANTHROPIC_AUTH_TOKEN = 'fixture-gateway-token'
  const { validateModel } = await import('../../src/models/roads/validateModel.js')
  const probed = await hitsDuring(() => validateModel('foo-bar-9'))
  check('on a gateway base URL the typing door probes the endpoint (one request at the spy)', probed.hits === 1, JSON.stringify(probed))
  check('…and the gateway\'s answer validates the id (the endpoint owns it)', typeof probed.result === 'object' && probed.result !== null && (probed.result as { valid: boolean }).valid === true, JSON.stringify(probed.result))
  delete process.env.ANTHROPIC_AUTH_TOKEN

  const src = (path: string): string => join(import.meta.dir, '../../src', path)
  const doorProbe = `globalThis.MACRO = { VERSION: '1.0.0' }
for (const key of (await import(${JSON.stringify(src('models/sign-in/credentials/credentialEnvSpellings.ts'))})).ALL_PROVIDER_CREDENTIAL_ENV_VARS) delete process.env[key]
globalThis.fetch = async () => { throw new Error('the typing door made a request') }
const { PROVIDER_ID_SPACES } = await import(${JSON.stringify(src('models/roads/idSpaces.ts'))})
const { declaredRouteOf } = await import(${JSON.stringify(src('models/roads/routeLaw.ts'))})
const { validateModel } = await import(${JSON.stringify(src('models/roads/validateModel.ts'))})
const answers = []
for (const space of PROVIDER_ID_SPACES) {
  const id = space.heldIds?.[0] ?? (space.qualifiedPrefix === undefined ? space.barePrefixes[0] + 'fixture' : space.qualifiedPrefix + (space.innerGrammar === 'segments-2' ? 'fixture/model' : 'fixture-model'))
  answers.push({ route: space.route, id, declared: declaredRouteOf(id), answer: await validateModel(id) })
}
console.log('__DOOR__' + JSON.stringify({ answers, loaded: Object.keys(require.cache) }))
process.exit(0)`
  const door = spawnSync(process.execPath, ['-e', doorProbe], { env: { ...process.env, MERCURY_CONFIG_DIR: mkdtempSync(join(scratch, 'typing-door-')) }, encoding: 'utf8', timeout: 60_000 })
  const doorLine = door.stdout.split('\n').find(line => line.startsWith('__DOOR__'))
  const doorRead = doorLine === undefined ? undefined : (JSON.parse(doorLine.slice('__DOOR__'.length)) as { answers: Array<{ route: string; id: string; declared: string | null; answer: { valid: boolean; error?: string } }>; loaded: string[] })
  check('a fresh typing door answers one declared id of every id space', doorRead !== undefined && doorRead.answers.length > 20, `rc=${door.status} ${(door.stderr || door.stdout).trim().slice(0, 300)}`)
  const answers = doorRead?.answers ?? []
  check('…each id is declared to its own id space\'s route', answers.every(row => row.declared === row.route), JSON.stringify(answers.filter(row => row.declared !== row.route)))
  const spoken = answers.map(row => row.answer.error ?? 'valid')
  const shared = answers.filter((row, at) => row.answer.valid || spoken.indexOf(spoken[at]!) !== spoken.lastIndexOf(spoken[at]!))
  check('…and with no credential each route answers with its own lane\'s words — no two routes share a validator', answers.length > 0 && shared.length === 0, JSON.stringify(shared.map(row => `${row.route} (${row.id}): ${row.answer.error ?? 'valid'}`)))
  const loaded = doorRead?.loaded ?? []
  const callModules = loaded.filter(path => /\/src\/models\/roads\/[^/]+\/[a-z]+CallModel\.ts$/.test(path))
  check('the typing door loads no dispatch router and at most one call module across every route', loaded.length > 0 && !loaded.includes(src('models/roads/callModelRouter.ts')) && callModules.length <= 1, `router loaded: ${loaded.includes(src('models/roads/callModelRouter.ts'))} · call modules: ${callModules.map(path => path.slice(path.indexOf('/src/') + 1)).join(', ')}`)
}

section('§5 a carrier-shaped id never reaches the first-party wire verbatim (w3-f07-01)')
{
  const firstParty = { firstPartyBaseUrl: () => true, env: {} }
  const slug = homeLaneAdmissionRefusal('anthropic/claude-opus-5', firstParty)
  check('a bare vendor slug refuses on the first-party origin even when credentialed (junk is junk)',
    typeof slug === 'string' && /'anthropic\/claude-opus-5'/.test(slug) && /carry no '\/'/.test(slug), String(slug))
  check('…with the wire-id owner\'s own catalogue words (never a 404 from the wire)', typeof slug === 'string' && /openrouter\/<vendor>\/<model>/.test(slug), String(slug))
  check('a first-party id with Mercury dressing admits (the annotation heals on the wire, the 1M rider rides)',
    homeLaneAdmissionRefusal('claude-sonnet-5[1m]', firstParty) === null)
  check('a gateway base URL admits the slug (a multi-vendor proxy on an Anthropic-compatible wire owns such ids)',
    homeLaneAdmissionRefusal('anthropic/claude-opus-5', { ...firstParty, firstPartyBaseUrl: () => false }) === null)
  check('the wire-id law precedes recognition: a slug refuses as junk, not as unrecognised',
    typeof slug === 'string' && !/any provider family declares/.test(slug))
  seedHome(HOME_MODEL)
  process.env.ANTHROPIC_AUTH_TOKEN = 'fixture-gateway-token'
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.js')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.js')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.js')
  const { createUserMessage } = await import('../../src/engine/messages/messages.js')
  const drive = await hitsDuring(async () => {
    const seen: string[] = []
    const stream = routedCallModel({
      messages: [createUserMessage({ content: 'hi' })],
      systemPrompt: asSystemPrompt([]),
      thinkingConfig: { type: 'disabled' },
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
        model: 'anthropic/claude-opus-5',
        toolChoice: undefined,
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        agents: [],
        querySource: 'model_validation',
        mcpTools: [],
        maxOutputTokens: 1,
        maxRetries: 0,
        skipCacheWrite: true,
      },
    } as never)
    await Promise.race([
      (async () => {
        for await (const message of stream) seen.push(String((message as { type?: string }).type))
      })(),
      new Promise<void>(resolve => setTimeout(resolve, 5_000)),
    ])
    return seen
  })
  check('on the gateway the seam dispatched (the spy saw the request)', drive.hits >= 1, JSON.stringify(drive))
  delete process.env.ANTHROPIC_AUTH_TOKEN
}

section('§6 a home with no first-party credential lands its default on a credentialed lane — any lane, by sign-in recency')
const { getDefaultEngineModel } = await import('../../src/models/catalogue/engineModel.js')
const { evaluateComputedDefault, orderCredentials, resetComputedDefaultMemo } = await import('../../src/models/catalogue/computedDefault.js')
{
  const REG = ['anthropic', 'openai', 'zai', 'openrouter', 'gemini', 'moonshot', 'deepseek', 'openai-compat', 'huggingface', 'local'] as const
  type Verdict = { usable: true; setting: string; row: string; why: string } | { usable: false; why: string }
  const usable = (setting: string): Verdict => ({ usable: true, setting, row: setting, why: 'usable' })
  const gated = (why: string): Verdict => ({ usable: false, why })
  const KEYLESS = { setting: 'claude-opus-5', why: 'no provider is signed in yet' }
  const T = 1_788_298_400_000
  const decide = (credentials: Array<{ family: string; at: number | null }>, rows: Record<string, Verdict>, recorded?: string) =>
    evaluateComputedDefault({ credentials, ...(recorded !== undefined ? { recordedDefaultProvider: recorded } : {}), registryOrder: REG, laneRow: family => rows[family] ?? gated('no selectable row'), keyless: KEYLESS })
  const names = (list: ReadonlyArray<{ family: string }>): string => list.map(c => c.family).join(',')
  check('THE ORDER: sign-in recency, every family alike — the home lane is a family like every other, never the remainder',
    names(orderCredentials({ credentials: [{ family: 'anthropic', at: T + 2 }, { family: 'openrouter', at: T + 1 }], registryOrder: REG })) === 'anthropic,openrouter' &&
      names(orderCredentials({ credentials: [{ family: 'anthropic', at: T + 1 }, { family: 'openrouter', at: T + 2 }], registryOrder: REG })) === 'openrouter,anthropic')
  check('the most recent sign-in wins over a ready GPT seat signed in earlier',
    decide([{ family: 'openai', at: T + 1 }, { family: 'openrouter', at: T + 2 }], { openai: usable('gpt-5.6-sol'), openrouter: usable(HOME_MODEL) }).setting === HOME_MODEL)
  const unqualified = decide([{ family: 'openai', at: T + 2 }, { family: 'zai', at: T + 1 }], { openai: gated('GPT-5.6: not served by the connected source'), zai: usable('glm-5.2') })
  check('a credentialed seat that is not QUALIFIED (no selectable row) answers nothing — the default falls through to the next sign-in, named',
    unqualified.setting === 'glm-5.2' && unqualified.source === 'fallthrough' && unqualified.why.includes('Skipped: openai'), unqualified.why)
  const nothing = decide([], {})
  check('no credential anywhere ⇒ NO default: the keyless placeholder, named no sign-in yet (typed refusal downstream, never silent)',
    nothing.source === 'keyless' && nothing.setting === 'claude-opus-5' && nothing.row === 'no sign-in yet' && nothing.provider === null)
  check('a first-party credential is one lane among equals — it wins exactly when it is the most recent sign-in',
    decide([{ family: 'anthropic', at: T + 2 }, { family: 'openrouter', at: T + 1 }], { anthropic: usable('claude-opus-5'), openrouter: usable(HOME_MODEL) }).setting === 'claude-opus-5' &&
      decide([{ family: 'anthropic', at: T + 1 }, { family: 'openrouter', at: T + 2 }], { anthropic: usable('claude-opus-5'), openrouter: usable(HOME_MODEL) }).setting === HOME_MODEL)
  check('untimed credentials (before the ledger; env keys) order after every timed sign-in, the recorded default provider leading them',
    names(orderCredentials({ credentials: [{ family: 'zai', at: null }, { family: 'openrouter', at: null }, { family: 'deepseek', at: T }], recordedDefaultProvider: 'openrouter', registryOrder: REG })) === 'deepseek,openrouter,zai')

  rmSync(join(home, 'settings.json'), { force: true })
  resetSettingsCache()
  process.env.OPENROUTER_API_KEY = 'sk-or-fixture-sovereign-home'
  resetComputedDefaultMemo()
  const { refreshOpenrouterCatalogue } = await import('../../src/models/roads/openrouter/openrouterCatalogue.js')
  const snapshot = await refreshOpenrouterCatalogue('env', { force: true }).catch(() => null)
  check('premise: the catalogue stand-in served the free row', (snapshot?.models.length ?? 0) === 1, JSON.stringify(snapshot?.models))
  const walked = await hitsDuring(async () => getEngineModel())
  check('LIVE: the env-key-only home boots its default onto the OpenRouter free row (base: claude-opus-5, every turn refused)', walked.result === HOME_MODEL, JSON.stringify(walked))
  check('…with no first-party request', walked.hits === 0, JSON.stringify(walked))

  const { saveGlobalConfig, getGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
  saveGlobalConfig(config => ({ ...config, defaultProvider: 'openrouter' }))
  resetComputedDefaultMemo()
  check('premise: the recorded default provider is openrouter', (getGlobalConfig() as { defaultProvider?: string }).defaultProvider === 'openrouter')
  const recorded = await hitsDuring(async () => getDefaultEngineModel())
  check('LIVE: the recorded OpenRouter default lands on the lane\'s first picker row (the latch; base: the frontier default by swallowed overflow)', recorded.result === HOME_MODEL, JSON.stringify(recorded))
  check('…and the main-loop model agrees', getEngineModel() === HOME_MODEL, getEngineModel())
  saveGlobalConfig(config => {
    const { defaultProvider: _drop, ...rest } = config as { defaultProvider?: string }
    return rest as typeof config
  })
  delete process.env.OPENROUTER_API_KEY
  resetComputedDefaultMemo()
}

section("§7 the surfaces name the session's family — never the first-party one by default")
{
  const { anthropicArmPickRows, loginFamilyFocusFor, loginFamilyRows } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
  check("the /logins card pre-focuses the recorded default provider's own row (anthropic → its one row; unset or row-less → the list's first)",
    loginFamilyFocusFor('openrouter') === 'openrouter' && loginFamilyFocusFor('anthropic') === 'anthropic' && loginFamilyFocusFor(undefined) === undefined && loginFamilyFocusFor('local') === undefined)
  const rows = loginFamilyRows({ engineLegs: true })
  const consoleRow = anthropicArmPickRows.find(r => r.value === 'console')
  check('the usage-based door is purely Anthropic (OS-AUTH-1 split — a revived two-vendor door reds)', /Anthropic Console/.test(consoleRow?.label ?? '') && !/OpenAI/.test(consoleRow?.label ?? ''), consoleRow?.label)
  const openaiRow = rows.find(r => r.value === 'openai')
  check("…and the OpenAI key's home is the OpenAI family's own row", /OpenAI/.test(openaiRow?.label ?? '') && /API key/.test(openaiRow?.label ?? ''), openaiRow?.label)
  check('…and the host without engine legs still offers the Anthropic row that carries the Console arm', loginFamilyRows({ engineLegs: false }).some(r => r.value === 'anthropic' && /Console/.test(r.label)))
  const { nonAnthropicBootNotice } = await import('../../src/models/roads/providerUsability.js')
  const lane = (provider: string, usable: boolean) => ({ provider, credential: usable ? 'api-key' : 'none', limit: 'unknown', usable, blockers: usable ? [] : ['x'] })
  const notice = nonAnthropicBootNotice({ anthropic: lane('anthropic', false), openai: lane('openai', false), openrouter: lane('openrouter', true) } as never)
  check('the boot honesty notice LEADS with the ready provider (base: "No Anthropic credential: …")', typeof notice === 'string' && /^OpenRouter is ready/.test(notice), String(notice))
  check('…and still names the dormant first-party surfaces honestly', typeof notice === 'string' && /usage windows/.test(notice) && /No Anthropic credential —/.test(notice), String(notice))
  const { notLoggedInGateDecision } = await import('../../src/models/wallet/wallet.js')
  const missing = notLoggedInGateDecision([{ provider: 'openai' }] as never, 'anthropic')
  check('the wallet gate names the missing family by its one-owner display name', missing.state === 'provider-missing' && missing.missingProvider === 'Anthropic' && /No Anthropic account/.test(missing.steering), JSON.stringify(missing))
  check('a session on a key lane is never steered to the first-party sign-in', notLoggedInGateDecision([], 'openrouter').state === 'ok')
}

section("§8 the operator's sighting: a fresh box's New Session is born keyless; a spelled-out id keeps its family's door, spoken to the operator")
{
  const wm = await import('../../src/screen/concourse-model/workerModels.js')
  const ruled = wm.noAccountRefusal('no-credential:anthropic', undefined, false)
  check('no default recorded + nothing signed in ⇒ the ruled door sentence', ruled !== undefined && ruled.reason === 'no-credential:any' && ruled.action === '/logins to choose an account or connect an API key', JSON.stringify(ruled))
  check('…and no family word rides it', ruled !== undefined && !/anthropic|claude|openai|openrouter|gemini|zai|moonshot|deepseek|huggingface/i.test(`${ruled.detail} ${ruled.action}`), JSON.stringify(ruled))
  check('a recorded default is the drift note\'s case, not this one', wm.noAccountRefusal('no-credential:anthropic', 'openrouter', false) === undefined)
  check('any credentialed family means the launch lands there — never this refusal', wm.noAccountRefusal('no-credential:anthropic', undefined, true) === undefined)
  check('a non-credential refusal is untouched', wm.noAccountRefusal('unknown-model', undefined, false) === undefined)

  rmSync(join(home, 'settings.json'), { force: true })
  resetSettingsCache()
  const fresh = await wm.validateWorkerModelChoice(undefined, 'session')
  const freshLine = fresh.ok ? `ok · keyless=${String(fresh.keyless)} · ${fresh.entry.displayName}` : `${fresh.reason} · ${fresh.action ?? ''} — ${fresh.detail ?? ''}`
  check("LIVE: the fresh box's unnamed launch is BORN keyless (base: '…run /logins anthropic — the anthropic family holds no credential on this account', then the two-door refusal)",
    fresh.ok && fresh.keyless === true && fresh.entry.displayName === 'no sign-in yet', freshLine)
  check('…naming no family anywhere on the row', !/anthropic|claude|openai|openrouter|gemini|zai|moonshot|deepseek|huggingface/i.test(freshLine), freshLine)
  const freshCrew = await wm.validateWorkerModelChoice(undefined, 'crew')
  check('…while the keyless CREW seat keeps the ruled two-door sentence (naming no family)', !freshCrew.ok && freshCrew.reason === 'no-credential:any' && !/anthropic|claude|openai/i.test(`${freshCrew.detail} ${freshCrew.action}`), JSON.stringify(freshCrew))

  const facts = await import('../../src/daemon/switchboard/bootBirthFacts.js')
  ;(await import('../../src/models/catalogue/computedDefault.js')).resetComputedDefaultMemo()
  check("LIVE: the face's road sends NO model on the fresh box (screenBirthModel is nothing while the default reads keyless)", facts.screenBirthModel() === undefined, String(facts.screenBirthModel()))
  const { setEngineModelOverride } = await import('../../src/boot/process-state/processState.js')
  const { resetComputedDefaultMemo } = await import('../../src/models/catalogue/computedDefault.js')
  process.env.OPENAI_API_KEY = 'fixture-openai-key-for-the-birth'
  resetComputedDefaultMemo()
  check("LIVE: an OpenAI key alone with no catalogue fetched still reads keyless at the face's road with no explicit choice (the verdict itself stands)", facts.screenBirthModel() === undefined, String(facts.screenBirthModel()))
  setEngineModelOverride('gpt-5.5')
  check("LIVE: with --model on argv the face's road carries the operator's own model to the birth on that OpenAI-only home (the keyless-until-catalogue read never drops it)", facts.screenBirthModel() === 'gpt-5.5', String(facts.screenBirthModel()))
  setEngineModelOverride(undefined)
  delete process.env.OPENAI_API_KEY
  resetComputedDefaultMemo()
  const facedRegistry = await wm.composeWorkerModelRegistry()
  const facedId = wm.defaultWorkerModelId(facedRegistry, 'session')
  const faced = await wm.validateWorkerModelChoice(facedId, 'session')
  const facedLine = faced.ok ? 'ok' : `${faced.reason} · ${faced.action ?? ''} — ${faced.detail ?? ''}`
  check("LIVE: the registry's keyless seed is the 'choose a model' entry — a model no provider declares, so spelled out as a NAMED id it keeps the two-door sentence (base: the first-party fallback's own door)",
    facedId === 'choose-a-model' && !faced.ok && faced.reason === 'no-credential:any' && faced.action === '/logins to choose an account or connect an API key', facedLine)
  check('…naming no family on that line', !/anthropic|claude|opus|openai|openrouter|gemini|zai|moonshot|deepseek|huggingface/i.test(facedLine), facedLine)
  const { operatorFacingBirthReason } = await import('../../src/daemon/switchboard/bornSession.js')
  const spoken = operatorFacingBirthReason(`model refused (${faced.ok ? '' : faced.reason}) · ${faced.ok ? '' : faced.action ?? ''} — ${faced.ok ? '' : faced.detail ?? ''} (got "${facedId}")`)
  check("…and on the operator's own road the sentence is spoken TO the operator — no 'ask the operator', the door kept", !/ask the operator/.test(spoken) && /\/logins to choose an account/.test(spoken), spoken)
  const otherEntry = facedRegistry.entries.find(e => e.modelId !== facedId && e.session.availability !== 'available')
  if (otherEntry !== undefined) {
    const named = await wm.validateWorkerModelChoice(otherEntry.modelId, 'session')
    check(`a named NON-default id (${otherEntry.modelId}) keeps its own family's refusal`, !named.ok && named.reason !== 'no-credential:any', named.ok ? 'ok' : `${named.reason}`)
  }

  const { switchDefaultProvider } = await import('../../src/models/facts/defaultProviderRung.js')
  const { signOutEveryEngineCredential } = await import('../../src/models/roads/account-slots/removal.js')
  const { signInRecordRestorer } = await import('../../src/models/sign-in/account-ledger/signInLedger.js')
  const launchLine = (answer: Awaited<ReturnType<typeof wm.validateWorkerModelChoice>>): string => answer.ok ? `ok · keyless=${String(answer.keyless)} · ${answer.entry.modelId} · ${answer.entry.displayName}` : `${answer.reason} — ${answer.detail ?? ''}`
  process.env.AWS_BEARER_TOKEN_BEDROCK = 'proof-key-bedrock-neutral-home-not-a-real-key'
  resetComputedDefaultMemo()
  const variableAlone = await wm.validateWorkerModelChoice(undefined, 'session')
  check('LIVE: with only AWS_BEARER_TOKEN_BEDROCK set, a variable other tools read too, the unnamed launch is born keyless as on the fresh box, never on Amazon Ergo (the first-available rung and anyCredentialed ask presenceSignedIn in src/models/roads/providerUsage.ts)', variableAlone.ok && variableAlone.keyless === true && variableAlone.entry.displayName === 'no sign-in yet', launchLine(variableAlone))
  const namedErgo = await wm.validateWorkerModelChoice('bedrock/global.amazon.ergo-1.0', 'session')
  check('…while a named Ergo id still runs on that variable, as /model does', namedErgo.ok && namedErgo.keyless !== true && namedErgo.entry.modelId === 'bedrock/global.amazon.ergo-1.0', launchLine(namedErgo))
  const restoreSwitch = signInRecordRestorer('bedrock')
  switchDefaultProvider('bedrock')
  signOutEveryEngineCredential()
  resetComputedDefaultMemo()
  const afterSignOut = await wm.validateWorkerModelChoice(undefined, 'session')
  restoreSwitch()
  check('…and after /defaultprovider bedrock and a sign-out the unnamed launch is keyless again', afterSignOut.ok && afterSignOut.keyless === true && afterSignOut.entry.displayName === 'no sign-in yet', launchLine(afterSignOut))
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  process.env.OPENAI_API_KEY = 'fixture-openai-key-for-the-launch'
  resetComputedDefaultMemo()
  const openaiAlone = await wm.validateWorkerModelChoice(undefined, 'session')
  console.log(`  OPENAI_API_KEY alone: ${launchLine(openaiAlone)}`)
  check('an OPENAI_API_KEY alone counts at the unnamed launch exactly as in 1.1.2: it lands on an OpenAI row', openaiAlone.ok && openaiAlone.keyless !== true && declaredRouteOf(openaiAlone.entry.modelId) === 'openai', launchLine(openaiAlone))
  delete process.env.OPENAI_API_KEY
  resetComputedDefaultMemo()

  process.env.OPENROUTER_API_KEY = 'sk-or-fixture-sovereign-home'
  seedHome(HOME_MODEL)
  const chosen = await wm.validateWorkerModelChoice(undefined, 'session')
  check("LIVE: with only an OpenRouter key and /model naming nemotron:free, the unnamed launch lands ON the operator's chosen model (base: the lane's first catalogue row)",
    chosen.ok && chosen.entry.modelId === HOME_MODEL, chosen.ok ? chosen.entry.modelId : freshLine)
  rmSync(join(home, 'settings.json'), { force: true })
  resetSettingsCache()
  const keyOnly = await wm.validateWorkerModelChoice(undefined, 'session')
  check('LIVE: with the key alone the unnamed launch lands on the credentialed lane, never a keyless first-party row',
    keyOnly.ok && declaredRouteOf(keyOnly.entry.modelId) === 'openrouter', keyOnly.ok ? keyOnly.entry.modelId : `${keyOnly.reason}`)
  delete process.env.OPENROUTER_API_KEY
}

section("§9 a session's model and a saved default do not outlive a sign-out of their family, even with the variable set")
{
  const ERGO = 'bedrock/global.amazon.ergo-1.0'
  const { saveGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
  saveGlobalConfig(config => ({ ...config, switchboardCapacity: { askedAt: Date.now(), allowed: true, recommendedSeats: 8 } }))
  const workers = await import('../../src/daemon/concourse-workers/concourseWorkers.js')
  const { storeBedrockApiKeyLogin } = await import('../../src/models/roads/bedrock/bedrockLogin.js')
  const { persistModelChoice } = await import('../../src/commands/model/persistModelChoice.js')
  const { signOutEveryEngineCredential } = await import('../../src/models/roads/account-slots/removal.js')
  const { resetComputedDefaultMemo } = await import('../../src/models/catalogue/computedDefault.js')
  const project = join(scratch, 'project')
  const daemonDir = join(scratch, 'daemon')
  mkdirSync(project, { recursive: true })
  mkdirSync(daemonDir, { recursive: true })
  const roster = { has: () => ({ present: false, alive: false, ready: false }), list: () => [], registerLongLived: () => ({ ok: true, pid: process.pid }), control: () => true, kill: () => true }
  const admit = workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })
  const said = (answer: Awaited<ReturnType<typeof admit>>): string => answer.ok ? `${answer.modelId} · ${answer.note ?? 'no note'}` : answer.error
  const ended = (answer: Awaited<ReturnType<typeof admit>>): string => {
    const sessionId = answer.ok ? answer.sessionId : ''
    workers.updateConcourseWorkers(all => {
      for (const rec of Object.values(all)) {
        if (rec.sessionId !== sessionId) continue
        rec.endedAt = Date.now()
        mkdirSync(dirname(workers.concourseTranscriptPath(rec)), { recursive: true })
        writeFileSync(workers.concourseTranscriptPath(rec), '')
      }
    }, daemonDir)
    return sessionId
  }
  process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-key-for-the-resume'
  const stored = await storeBedrockApiKeyLogin('proof-key-bedrock-neutral-home-stored-not-a-real-key')
  resetComputedDefaultMemo()
  const before = await admit({ workspaceDir: project })
  check('premise: with a key stored in Logins and no variable, an unnamed session is born on Amazon Ergo', stored.stored && before.ok && before.modelId === ERGO, said(before))
  const savedBefore = persistModelChoice(ERGO)
  check('premise: /model saves Amazon Ergo as the default before the sign-out', savedBefore.outcome === 'saved', savedBefore.sentence)
  const beforeId = ended(before)
  signOutEveryEngineCredential()
  process.env.AWS_BEARER_TOKEN_BEDROCK = 'proof-key-bedrock-neutral-home-env-not-a-real-key'
  resetComputedDefaultMemo()
  const resumed = await admit({ workspaceDir: project, resumeSessionId: beforeId })
  check(`after /logout, with AWS_BEARER_TOKEN_BEDROCK exported, the resume of that session continues on the neutral default with the no-credential note and not on Amazon Ergo (base: ${ERGO} with no note, so the next prompt is billed to the variable's key)`,
    resumed.ok && resumed.modelId !== ERGO && (resumed.note ?? '').startsWith(`Amazon Bedrock was signed out after the session's model ${ERGO} was chosen, and AWS_BEARER_TOKEN_BEDROCK is set, not a sign-in — it continues on `) && (resumed.note ?? '').includes('(the neutral default); /model chooses'), said(resumed))
  const unnamed = await admit({ workspaceDir: project })
  check(`the default saved with /model before the sign-out does not outlive it either: an unnamed launch is not born on Amazon Ergo (base: ${ERGO})`, unnamed.ok && unnamed.modelId !== ERGO && getEngineModel() !== ERGO, `${said(unnamed)} · getEngineModel ${getEngineModel()}`)
  const named = await admit({ workspaceDir: project, modelKey: ERGO })
  check('a session the user names Amazon Ergo on the variable after the sign-out is born on Ergo, as /model does', named.ok && named.modelId === ERGO, said(named))
  const namedResumed = await admit({ workspaceDir: project, resumeSessionId: ended(named) })
  check('…and with no sign-out since, its resume continues on Ergo with no note, as today', namedResumed.ok && namedResumed.modelId === ERGO && namedResumed.note === undefined, said(namedResumed))
  const savedAfter = persistModelChoice(ERGO)
  const unnamedAfter = await admit({ workspaceDir: project })
  check('a default saved with /model after the sign-out stands: an unnamed launch is born on Amazon Ergo', savedAfter.outcome === 'saved' && unnamedAfter.ok && unnamedAfter.modelId === ERGO, `${savedAfter.sentence} · ${said(unnamedAfter)}`)
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  delete process.env.DEEPSEEK_API_KEY
  rmSync(join(home, 'settings.json'), { force: true })
  resetSettingsCache()
  resetComputedDefaultMemo()
}

await new Promise<void>(resolve => origin.close(() => resolve()))
try {
  rmSync(scratch, { recursive: true, force: true })
} catch {
}
console.log(failures === 0 ? '\n✅ prove-neutral-home — all checks pass' : `\n❌ prove-neutral-home — ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
