import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { removeScratch } from '../lib/removeScratch.ts'
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
delete process.env.MERCURY_HOME
const proofHome = mkdtempSync(join(tmpdir(), 'prove-bedrock-wire-'))
process.env.MERCURY_CONFIG_DIR = proofHome
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
for (const key of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'MERCURY_BEDROCK_REGION', 'MERCURY_BEDROCK_API_BASE', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'ANTHROPIC_BASE_URL']) delete process.env[key]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_BUSY_RETRY_SCALE = '0.2'
process.env.MERCURY_MAX_RETRIES = '1'

const GLOBAL = 'bedrock/global.amazon.ergo-1.0'
const US = 'bedrock/us.amazon.ergo-1.0'
const SERVED = ['global.amazon.ergo-1.0', 'us.amazon.ergo-1.0']
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const BASE_ID_WORDS = "Invocation of model ID amazon.ergo-1.0 with in-region isn't supported"
const WRONG_ID_WORDS = 'The provided model identifier is invalid'
const NAME_ONLY = 'fixture: Amazon documents this refusal by status and name, with no body words'
let bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
process.env.AWS_BEARER_TOKEN_BEDROCK = bearer

type Capture = { path: string; method: string; body: Record<string, any>; authorization: string | null }
const captures: Capture[] = []
const documented = { baseId: 0, effortNone: 0, underLimit: 0 }
let strays = 0
let mode = 'text'
let echoWords = ''
let envelope = 'aws-header'
const refuse = (status: number, name: string | null, message: string): Response => {
  const headers = { 'x-request-id': 'fixture-request-id' }
  if (envelope === 'aws-header') return Response.json({ message }, { status, headers: name === null ? headers : { ...headers, 'x-amzn-errortype': `${name}:http://internal.amazon.com/coral/com.amazon.bedrock/` } })
  if (envelope === 'aws-worded') return Response.json({ message: name === null ? message : `${name}: ${message}` }, { status, headers })
  if (envelope === 'openai-code') return Response.json({ error: { message, type: 'invalid_request_error', ...(name === null ? {} : { code: name }) } }, { status, headers })
  return Response.json({ error: { message, type: name ?? 'invalid_request_error' } }, { status, headers })
}
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const url = new URL(req.url)
  const refusesUsageOption = url.pathname.startsWith('/refuses-usage-option')
  const path = refusesUsageOption ? url.pathname.slice('/refuses-usage-option'.length) : url.pathname
  if (path !== '/openai/v1/chat/completions' || req.method !== 'POST') { strays++; return refuse(404, 'UnknownOperationException', NAME_ONLY) }
  const body = await req.json() as Record<string, any>
  captures.push({ path, method: req.method, body, authorization: req.headers.get('authorization') })
  if (req.headers.get('authorization') !== `Bearer ${bearer}`) return refuse(403, 'UnrecognizedClientException', NAME_ONLY)
  if (body.model === 'amazon.ergo-1.0') { documented.baseId++; return refuse(400, null, BASE_ID_WORDS) }
  if (!SERVED.includes(body.model)) return refuse(400, null, WRONG_ID_WORDS)
  if (body.reasoning_effort === 'none') { documented.effortNone++; return refuse(400, null, NAME_ONLY) }
  if (refusesUsageOption && 'stream_options' in body) return Response.json({ error: { message: 'Unsupported parameter: stream_options', type: 'invalid_request_error', param: 'stream_options' } }, { status: 400 })
  if (mode === 'key') return refuse(403, 'UnrecognizedClientException', NAME_ONLY)
  if (mode === 'echo') return refuse(403, 'UnrecognizedClientException', echoWords.replace('KEY', bearer))
  if (mode === 'own-words') return refuse(400, 'ValidationException', "fixture: Invalid 'max_completion_tokens': integer below minimum value")
  if (mode === 'access') return refuse(403, 'AccessDeniedException', NAME_ONLY)
  if (mode === 'throttle') return refuse(429, 'ThrottlingException', NAME_ONLY)
  if (mode === 'region') return refuse(400, null, WRONG_ID_WORDS)
  if (mode === 'base-id') return refuse(400, null, BASE_ID_WORDS)
  const row = (fields: Record<string, unknown>): string => `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: body.model, ...fields })}\n\n`
  const chunk = (delta: unknown, finish: string | null = null): string => row({ choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = (figures: Record<string, unknown>): string => body.stream_options?.include_usage === true ? row({ choices: [], usage: figures }) : ''
  const starved = typeof body.max_completion_tokens === 'number' && body.max_completion_tokens < 8192
  if (starved) documented.underLimit++
  let stream = chunk({ role: 'assistant', content: '' })
  if (starved || mode === 'spent') {
    stream += chunk({}, 'length') + usage({ prompt_tokens: 2048, completion_tokens: body.max_completion_tokens ?? 0, total_tokens: 2048 + (body.max_completion_tokens ?? 0) }) + 'data: [DONE]\n\n'
  } else if (mode === 'tools') {
    stream += chunk({ reasoning_content: 'Weighing the fixture.' })
    stream += chunk({ tool_calls: [{ index: 0, id: 'call_fixture_1', type: 'function', function: { name: 'FixtureEcho', arguments: '{"text":' } }] })
    stream += chunk({ tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }] })
    stream += chunk({}, 'tool_calls')
    stream += usage({ prompt_tokens: 2048, completion_tokens: 256, total_tokens: 2304, prompt_tokens_details: { cached_tokens: 1920, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 192 } }) + 'data: [DONE]\n\n'
  } else {
    stream += chunk({ reasoning: 'Reasoning in the delta.' }) + chunk({ content: 'ERGO-FIXTURE-SETTLED' })
    if (mode !== 'truncated') stream += chunk({}, 'stop') + usage({ prompt_tokens: 2304, completion_tokens: 64, total_tokens: 2368, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 2048 } })
    if (mode !== 'truncated' && mode !== 'no-done') stream += 'data: [DONE]\n\n'
  }
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'fixture-request-id' } })
} })
const loopback = `http://127.0.0.1:${server.port}`
process.env.MERCURY_BEDROCK_API_BASE = `${loopback}/openai/v1`

const realFetch = globalThis.fetch
const outbound: string[] = []
let reroute = false
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (target.hostname === '127.0.0.1') return realFetch(input, init)
  outbound.push(target.href)
  if (reroute && /^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/.test(target.hostname)) return realFetch(`${loopback}${target.pathname}`, init)
  return Promise.reject(new Error(`the Bedrock wire proof reaches no network, and something asked for ${target.host}`))
}) as typeof fetch

let count = 0
const check = (name: string, value: unknown): void => { assert.ok(value, name + ' - fix the request body, the refusals or the error sentences in src/models/roads/bedrock/bedrockCallModel.ts, the Region and key in src/models/roads/bedrock/bedrockAccounts.ts, the rows in src/models/facts/pins/bedrockPins.ts, or the registration row the check names; the fixture server in this script answers what Amazon\'s pages say bedrock-runtime answers'); count++; console.log(`[PASS] ${name}`) }
try {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts'); enableConfigs()
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
  const tool = { name: 'FixtureEcho', description: async () => 'Echo fixture', prompt: async () => 'Echo fixture', inputSchema: z.object({ text: z.string() }), userFacingName: () => 'FixtureEcho', isEnabled: () => true, isConcurrencySafe: () => true, isReadOnly: () => true, isMcp: false, needsPermissions: () => false } as never
  const ask = createUserMessage({ content: 'hello fixture' }) as Message
  function params(model = GLOBAL, effort: string | null = 'max', thinking = true, messages: Message[] = [ask], extra: Record<string, unknown> = {}) {
    return { messages, tools: [tool], systemPrompt: asSystemPrompt(['Fixture system']), thinkingConfig: thinking ? { type: 'enabled', budgetTokens: 4096 } : { type: 'disabled' }, signal: new AbortController().signal,
      options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: effort ?? undefined, ...extra } as never }
  }
  async function run(p: ReturnType<typeof params> = params(), call: (p: never) => AsyncIterable<{ type: string }> = routedCallModel as never): Promise<AssistantMessage[]> {
    const settled: AssistantMessage[] = []
    for await (const event of call(p as never)) if (event.type === 'assistant') settled.push(event as AssistantMessage)
    return settled
  }
  const blocks = (rows: AssistantMessage[]) => rows.flatMap(row => row.message.content)
  const textOf = (rows: AssistantMessage[]): string => blocks(rows).map(block => block.type === 'text' ? block.text : '').join('')
  const thinkingOf = (rows: AssistantMessage[]): string => blocks(rows).map(block => block.type === 'thinking' ? block.thinking : '').join('')
  const words = (rows: AssistantMessage[]): string => rows.filter(row => row.isApiErrorMessage).map(row => row.message.content.map(block => block.type === 'text' ? block.text : '').join('')).join(' ')
  const last = (): Record<string, any> => captures.at(-1)!.body

  console.log('one turn on Amazon Ergo with one tool')
  mode = 'tools'
  const first = await run()
  if (captures.length === 0) console.log(`  no request reached the fixture: ${words(first) || 'the turn settled nothing'}`)
  check('a turn on bedrock/global.amazon.ergo-1.0 reaches bedrock-runtime with one request', captures.length === 1)
  const sent = captures[0]!
  check('the request is a POST to /openai/v1/chat/completions carrying the Bedrock API key as the bearer', sent.method === 'POST' && sent.path === '/openai/v1/chat/completions' && sent.authorization === `Bearer ${bearer}`)
  check('the wire id is the cross-Region inference profile id, never the bare one', sent.body.model === 'global.amazon.ergo-1.0')
  check('the output limit is max_completion_tokens, at least 8,192 and at most 131,072', Number.isInteger(sent.body.max_completion_tokens) && sent.body.max_completion_tokens >= 8192 && sent.body.max_completion_tokens <= 131072 && !('max_tokens' in sent.body))
  check('the effort is reasoning_effort and one of the five levels (max asked, max sent)', sent.body.reasoning_effort === 'max')
  check('the tool rides as a function tool with its JSON schema', sent.body.tools.length === 1 && sent.body.tools[0].type === 'function' && sent.body.tools[0].function.name === 'FixtureEcho' && sent.body.tools[0].function.parameters.properties.text.type === 'string')
  check('the body holds the documented fields and no other (no tool_choice, no cache key, no server-side tool)', Object.keys(sent.body).sort().join(',') === 'max_completion_tokens,messages,model,reasoning_effort,stream,stream_options,tools' && sent.body.stream === true && sent.body.stream_options.include_usage === true)
  check('the system prompt and the ask go out as system and user rows', sent.body.messages.map((row: any) => row.role).join(',') === 'system,user')
  const calls = blocks(first).filter(block => block.type === 'tool_use') as Array<{ id: string; name: string; input: unknown }>
  check('the streamed, fragmented tool call comes back as one tool call with Amazon\'s id', calls.length === 1 && calls[0]!.id === 'call_fixture_1' && calls[0]!.name === 'FixtureEcho' && JSON.stringify(calls[0]!.input) === '{"text":"hello"}' && first.at(-1)?.message.stop_reason === 'tool_use' && !first.some(row => row.isApiErrorMessage))
  check('the streamed reasoning is shown as thinking', thinkingOf(first) === 'Weighing the fixture.')
  const figures = first.at(-1)!.message.usage
  check('the cached-token figure lands in the turn\'s usage, apart from fresh input', figures.cache_read_input_tokens === 1920 && figures.input_tokens === 128 && figures.cache_creation_input_tokens === 0 && figures.output_tokens === 256)
  const { getModelUsage } = await import('../../src/boot/process-state/processState.ts')
  const { usageForProvider } = await import('../../src/models/roads/providerUsage.ts')
  const near = (value: number, wanted: number): boolean => Math.abs(value - wanted) < 1e-9
  const spendAfterFirst = usageForProvider('bedrock').spend
  check('the session ledger /usage reads holds the cached figure and prices it at $0.03 per million', getModelUsage()[GLOBAL]?.cacheReadInputTokens === 1920 && spendAfterFirst.inputTokens === 2048 && spendAfterFirst.outputTokens === 256 && near(spendAfterFirst.costUSD, (128 * 1 + 1920 * 0.03 + 256 * 3) / 1e6) && spendAfterFirst.pricing === undefined)
  mode = 'text'
  const answered = await run(params(GLOBAL, 'high', true, [ask, ...first, createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'call_fixture_1', content: 'hello' }] }) as Message]))
  const history = last().messages as Array<Record<string, any>>
  check('the tool\'s result goes out in the next request under the same call id', history.map(row => row.role).join(',') === 'system,user,assistant,tool' && history[2]!.tool_calls[0].id === 'call_fixture_1' && history[2]!.tool_calls[0].function.name === 'FixtureEcho' && history[2]!.tool_calls[0].function.arguments === '{"text":"hello"}' && history[3]!.tool_call_id === 'call_fixture_1' && String(history[3]!.content).includes('hello'))
  check('no reasoning is sent back across the tool call, as Amazon\'s sample sends none', history.every(row => !('reasoning_content' in row) && !('reasoning' in row) && !('reasoning_details' in row)) && last().reasoning_effort === 'high')
  check('the answer settles as text with its reasoning, and a cache write is counted and priced at $1.25 per million', textOf(answered) === 'ERGO-FIXTURE-SETTLED' && thinkingOf(answered) === 'Reasoning in the delta.' && answered.at(-1)?.message.usage.cache_creation_input_tokens === 2048 && answered.at(-1)?.message.usage.input_tokens === 256 && near(usageForProvider('bedrock').spend.costUSD, (128 * 1 + 1920 * 0.03 + 256 * 3 + 256 * 1 + 2048 * 1.25 + 64 * 3) / 1e6))

  console.log('\nthe rows and their facts')
  const { classifyModelRoute } = await import('../../src/models/roads/routeLaw.ts')
  const { resolvePrimaryAgentBackend } = await import('../../src/models/roads/primaryBackend.ts')
  const { getContextWindowForModel, getModelMaxOutputTokens, effortVocabularyFor } = await import('../../src/models/facts/capabilities.ts')
  const { resolveModelPricing } = await import('../../src/models/usage/modelCost.ts')
  const { keyLaneListState, keyLanePins } = await import('../../src/models/catalogue/modelOptions.ts')
  const { resolveEngineDispatch } = await import('../../src/crew/crewmates/engineDispatch.ts')
  const { knownModelsReference } = await import('../../src/integrations/resources/adapters/models.ts')
  const { readStoredBedrockApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { bedrockDisplayPin } = await import(new URL('../../src/models/facts/pins/bedrockPins.ts', import.meta.url).href)
  const { bedrockChatCompletionsUrl, bedrockRegion } = await import(new URL('../../src/models/roads/bedrock/bedrockAccounts.ts', import.meta.url).href)
  const { buildBedrockExtras, bedrockCallModel } = await import(new URL('../../src/models/roads/bedrock/bedrockCallModel.ts', import.meta.url).href)
  const { storeBedrockApiKeyLogin, bedrockKeyStoreLine } = await import(new URL('../../src/models/roads/bedrock/bedrockLogin.ts', import.meta.url).href)
  check('both qualified ids are declared, and a bare Amazon id belongs to no family', classifyModelRoute(GLOBAL).route === 'bedrock' && classifyModelRoute(US).route === 'bedrock' && classifyModelRoute('global.amazon.ergo-1.0').kind === 'unrecognised')
  check('readiness is ready only after a settled turn', resolvePrimaryAgentBackend(GLOBAL)?.readiness().state === 'ready')
  check('the picker lists the two rows from the tree, named, as a pinned list', keyLanePins('bedrock').map(pin => pin.id).join(',') === `${GLOBAL},${US}` && keyLanePins('bedrock').every(pin => pin.displayName.startsWith('Amazon Ergo') && pin.contextWindow === 1_048_568) && keyLaneListState('bedrock').kind === 'pin')
  const effortView = effortVocabularyFor(GLOBAL) as { kind: string; vocabulary?: readonly string[]; defaultEffort?: string; thinkingOffWire?: string }
  check('context is 1,048,568, output tops out at 131,072, and the effort levels are the five Amazon lists with medium the default and low the floor', getContextWindowForModel(GLOBAL) === 1_048_568 && getContextWindowForModel(US) === 1_048_568 && getModelMaxOutputTokens(GLOBAL).upperLimit === 131_072 && effortView.kind === 'provider' && effortView.vocabulary?.join(',') === LEVELS.join(',') && effortView.defaultEffort === 'medium' && effortView.thinkingOffWire === 'low')
  const price = (model: string) => { const { costs, basis } = resolveModelPricing(model); return `${basis}:${costs.inputTokens}/${costs.outputTokens}/${costs.promptCacheReadTokens}/${costs.promptCacheWriteTokens}` }
  check('the global and the US id carry their own recorded prices', price(GLOBAL) === 'recorded:1/3/0.03/1.25' && price(US) === 'recorded:1.1/3.3/0.033/1.375')
  await run(params(US))
  check('the US row sends the US inference profile id', last().model === 'us.amazon.ergo-1.0')
  check('Agent dispatch keeps the qualified id, and the family word picks the global row', (await resolveEngineDispatch(US))?.model === US && (await resolveEngineDispatch('bedrock'))?.model === GLOBAL)
  const { computedDefault, resetComputedDefaultMemo } = await import('../../src/models/catalogue/computedDefault.ts')
  const { resetProviderSnapshotMemo } = await import('../../src/models/roads/modelRegistry.ts')
  const { switchDefaultProvider } = await import('../../src/models/facts/defaultProviderRung.ts')
  const { signInRecordRestorer, signInLedgerEpoch, recordSignIn } = await import('../../src/models/sign-in/account-ledger/signInLedger.ts')
  const decide = () => { resetProviderSnapshotMemo(); resetComputedDefaultMemo(); return computedDefault() }
  const ambient = decide()
  console.log(`  ${ambient.source}: ${ambient.why}`)
  check('AWS_BEARER_TOKEN_BEDROCK alone, a variable other tools read too, makes no default: with no other sign-in the default is the keyless one, as in 1.1.2 - fix presenceSignedIn and userWordStands in src/models/roads/providerUsage.ts, which the default\'s candidates read, or SHARED_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts', ambient.source === 'keyless' && ambient.provider === null && !ambient.considered.some(row => row.family === 'bedrock'))
  const { recentSignIns } = await import('../../src/models/catalogue/computedDefault.ts')
  const { acpSignInRequired } = await import('../../src/integrations/acp/acpSignIn.ts')
  const { authChecks } = await import('../../src/platform/health/sections/auth.ts')
  const health = await (await authChecks()).find(spec => spec.id === 'auth-anthropic')!.run()
  console.log(`  /health: ${health.status} - ${health.evidence}`)
  check('the variable alone is no sign-in anywhere: the sign-in order the screens read, /health and the ACP gate agree with the default - fix signedInPresences in src/models/roads/providerUsage.ts, which recentSignIns and the default share', !recentSignIns().some(row => row.family === 'bedrock') && await acpSignInRequired() && health.status === 'warn' && !String(health.evidence).includes('bedrock'))
  const { buildProviderSnapshot } = await import('../../src/models/roads/modelRegistry.ts')
  const bedrockAccountKind = (): string | undefined => buildProviderSnapshot().providers.find(provider => provider.id === 'bedrock')?.description.account.kind
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  resetProviderSnapshotMemo()
  const unsetKind = bedrockAccountKind()
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  check('the provider snapshot keys on the variable, so a key set mid-session is seen at once, as every other spelling is - fix credentialEnvNames in src/models/sign-in/account-ledger/providerSecrets.ts', unsetKind === 'none' && bedrockAccountKind() === 'api-key')
  const { liveModelsReference } = await import('../../src/integrations/resources/adapters/models.ts')
  const { composeSignInView } = await import('../../src/daemon/session-seat/signInView.ts')
  const modelsPage = await liveModelsReference({ engineModel: undefined } as never)
  const daemonRow = composeSignInView().families.find(row => row.family === 'bedrock')
  console.log(`  mercury://models signed in: [${modelsPage.providers.map(row => row.provider).join(', ')}], not signed in: [${modelsPage.notSignedIn.join(', ')}] · the daemon's bedrock row: ${daemonRow?.why}`)
  check('the variable alone is no sign-in in mercury://models either: Amazon Bedrock is listed as not signed in - fix liveModelsReference in src/integrations/resources/adapters/models.ts, which must ask presenceSignedIn in src/models/roads/providerUsage.ts', !modelsPage.providers.some(row => row.provider === 'bedrock') && modelsPage.notSignedIn.includes('Amazon Bedrock'))
  check('and the daemon\'s sign-in view gives the true reason, not a read that missed it - fix composeSignInView in src/daemon/session-seat/signInView.ts, which must ask presenceSignedIn', daemonRow !== undefined && daemonRow.usable === false && String(daemonRow.why).includes('AWS_BEARER_TOKEN_BEDROCK') && !String(daemonRow.why).includes('did not enumerate'))
  const { defaultProviderRowWords } = await import('../../src/commands/defaultprovider/defaultprovider.tsx')
  const { providerFamilyPresences } = await import('../../src/models/roads/providerUsage.ts')
  const pickerWords = defaultProviderRowWords('bedrock', providerFamilyPresences().find(presence => presence.id === 'bedrock'))
  console.log(`  /defaultprovider\'s Amazon Bedrock row: ${pickerWords}`)
  check('/defaultprovider\'s row for Amazon Bedrock on the variable alone stays pickable and does not read as a sign-in - fix defaultProviderRowWords in src/commands/defaultprovider/defaultprovider.tsx, which must ask presenceSignedIn', pickerWords === 'AWS_BEARER_TOKEN_BEDROCK (env) is set, not a sign-in until you pick it here')
  const restoreLedger = signInRecordRestorer('bedrock')
  switchDefaultProvider('bedrock')
  const switched = decide()
  restoreLedger()
  check('/defaultprovider bedrock then makes Amazon Ergo the default', switched.provider === 'bedrock' && switched.setting === GLOBAL)
  const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
  const keyCommand = (command: string | null): void => { writeFileSync(join(proofHome, 'settings.json'), JSON.stringify(command === null ? {} : { credentials: { keyCommands: { bedrock: command } } })); resetSettingsCache() }
  keyCommand('printf proof-key-bedrock-command-fixture-not-a-real-key')
  const besideCommand = decide()
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  const commandAlone = decide()
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  keyCommand(null)
  const commandRemoved = decide()
  check('beside the variable a key command is a word that stands, so Amazon Ergo is the default', besideCommand.provider === 'bedrock')
  check('with the command removed, the variable alone is no candidate again', commandRemoved.source === 'keyless' && !commandRemoved.considered.some(row => row.family === 'bedrock'))
  const { signOutEveryEngineCredential, executeSlotRemoval } = await import('../../src/models/roads/account-slots/removal.ts')
  const { deriveFamilySlotGroups } = await import('../../src/models/roads/accountSlots.ts')
  const { recentSignIns: signInOrder } = await import('../../src/models/catalogue/computedDefault.ts')
  const tick = (): Promise<void> => Bun.sleep(2)
  const restoreSwitch = signInRecordRestorer('bedrock')
  switchDefaultProvider('bedrock')
  const switchedBeforeLogout = decide()
  await tick()
  signOutEveryEngineCredential()
  const switchAfterLogout = decide()
  await tick()
  switchDefaultProvider('bedrock')
  const switchedAgain = decide()
  restoreSwitch()
  console.log(`  /defaultprovider bedrock, then /logout: ${switchAfterLogout.source}: ${switchAfterLogout.why}`)
  check('with only the variable set, /defaultprovider bedrock and then /logout leave the default keyless, as a switch stands only while it is newer than the last sign-out - fix userWordStands in src/models/roads/providerUsage.ts or the stamp recordSignOut writes in src/models/sign-in/account-ledger/signInLedger.ts', switchedBeforeLogout.provider === 'bedrock' && switchAfterLogout.source === 'keyless' && !switchAfterLogout.considered.some(row => row.family === 'bedrock'))
  check('a /defaultprovider bedrock made after the sign-out stands: Amazon Ergo is the default again', switchedAgain.provider === 'bedrock')
  const { providerAuthLogout } = await import('../../src/commands/verbs/providerAuth.ts')
  const bedrockSlot = (route: string) => deriveFamilySlotGroups().flatMap(group => group.slots).find(slot => slot.family === 'bedrock' && slot.removal.route === route)!
  const restoreDoors = signInRecordRestorer('bedrock')
  switchDefaultProvider('bedrock')
  await tick()
  const verbSaid = (await providerAuthLogout('bedrock', { writeOut: () => {}, writeErr: () => {} })).receipt
  const afterVerb = decide()
  await tick()
  switchDefaultProvider('bedrock')
  await tick()
  const beforeEnvRow = signInLedgerEpoch()
  const envRowSaid = executeSlotRemoval(bedrockSlot('env')).note
  const envRowMoves = signInLedgerEpoch() - beforeEnvRow
  const afterEnvRow = decide()
  const beforeSecondEnvRow = signInLedgerEpoch()
  executeSlotRemoval(bedrockSlot('env'))
  const secondEnvRowMoves = signInLedgerEpoch() - beforeSecondEnvRow
  restoreDoors()
  console.log(`  mercury auth logout bedrock with nothing stored: ${verbSaid} -> ${afterVerb.source}`)
  console.log(`  the environment row removed: ${envRowSaid} -> ${afterEnvRow.source}`)
  check('mercury auth logout bedrock with only the variable keeps its words and still withdraws the earlier switch - fix providerAuthLogout in src/commands/verbs/providerAuth.ts, which must stamp the sign-out', verbSaid.includes('unset it in your shell') && afterVerb.source === 'keyless')
  check('the environment row removed in Logins keeps its words and still withdraws the earlier switch - fix the env branch of routeSlotRemoval in src/models/roads/account-slots/removal.ts, which must stamp the sign-out', envRowSaid.includes('unset it in your shell') && afterEnvRow.source === 'keyless')
  check('that withdrawal is one move, announced once, and the same removal with no switch left to withdraw announces nothing - fix recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts, which writes only a switch it withdraws, and the env branch of routeSlotRemoval, which announces it', envRowMoves === 1 && secondEnvRowMoves === 0, JSON.stringify({ envRowMoves, secondEnvRowMoves }))
  const restoreClock = signInRecordRestorer('bedrock')
  recordSignIn('bedrock', 'operator-switch', { now: () => Date.now() + 60_000 })
  signOutEveryEngineCredential()
  const aheadThenSignOut = decide()
  recordSignIn('bedrock', 'operator-switch', { now: () => Date.now() - 60_000 })
  const behindAfterSignOut = decide()
  restoreClock()
  check('a /defaultprovider bedrock written by a clock a minute ahead is withdrawn by the next sign-out, as the stamp names that switch and compares no times - fix recordSignOut and withdrawnSwitchAt in src/models/sign-in/account-ledger/signInLedger.ts and userWordStands in src/models/roads/providerUsage.ts', aheadThenSignOut.source === 'keyless', `${aheadThenSignOut.source}: ${aheadThenSignOut.why}`)
  check('and a switch made after that sign-out stands though the clock has stepped back a minute', behindAfterSignOut.provider === 'bedrock', `${behindAfterSignOut.source}: ${behindAfterSignOut.why}`)
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  process.env.DEEPSEEK_API_KEY = 'proof-key-deepseek-env-fixture-not-a-real-key'
  process.env.GROQ_API_KEY = 'proof-key-groq-env-fixture-not-a-real-key'
  const restoreOthers = [signInRecordRestorer('deepseek'), signInRecordRestorer('groq')]
  switchDefaultProvider('groq')
  await tick()
  signOutEveryEngineCredential()
  const others = decide()
  const otherOrder = signInOrder().map(row => row.family).join(',')
  for (const restore of restoreOthers) restore()
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.GROQ_API_KEY
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  console.log(`  other families after /logout: ${others.provider} (${others.setting}) · ${otherOrder}`)
  check('two other families signed in by their environment keys, a switch to one, then /logout: the default and the order are what they were before the stamp - fix userWordStands in src/models/roads/providerUsage.ts, which reads the stamp for a shared-variable family only', others.provider === 'deepseek' && otherOrder === 'groq,deepseek')
  check('a key command alone makes Amazon Ergo the default, as any family\'s own key does', commandAlone.provider === 'bedrock')
  const known = (await knownModelsReference()).providers.find(row => row.provider === 'bedrock')
  check('the models resource carries both rows under the family word', known?.familyWord === 'bedrock' && known.models.map(row => row.id).join(',') === `${GLOBAL},${US}`)

  switchDefaultProvider('bedrock')
  console.log('\neffort and the output limit never reach a documented refusal')
  for (const [asked, wanted] of [['minimal', 'low'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max'], [null, 'medium']] as const) {
    await run(params(GLOBAL, asked))
    check(`effort ${asked ?? 'unset'} goes out as ${wanted}`, last().reasoning_effort === wanted)
  }
  await run(params(GLOBAL, 'max', false))
  check('thinking off sends the lowest level, never none and never no effort', last().reasoning_effort === 'low')
  await run(params(GLOBAL, 'high', true, [ask], { maxOutputTokensOverride: 1024 }))
  check('a small utility limit is raised to the 8,192 the model needs', last().max_completion_tokens === 8192)
  await run(params(GLOBAL, 'high', true, [ask], { maxOutputTokensOverride: 500_000 }))
  check('an oversized limit is held at the model\'s 131,072', last().max_completion_tokens === 131072)
  check('with no limit asked the road sends 32,000, since Amazon reserves the whole limit against quota', JSON.stringify(buildBedrockExtras(bedrockDisplayPin(GLOBAL), { wireModel: 'global.amazon.ergo-1.0', effortValue: undefined, thinkingEnabled: true, maxOutputTokensOverride: undefined })) === '{"stream_options":{"include_usage":true},"reasoning_effort":"medium","max_completion_tokens":32000}')
  const OTHER_ROAD = 'deepseek-v4-pro'
  const otherBefore = getModelMaxOutputTokens(OTHER_ROAD)
  const stateOutput = (value: number | null, id = GLOBAL): void => { writeFileSync(join(proofHome, 'settings.json'), JSON.stringify(value === null ? {} : { models: { [id]: { maxOutputTokens: value } } })); resetSettingsCache() }
  const askedWith = async (value: number): Promise<unknown> => { stateOutput(value); await run(params(GLOBAL)); return last().max_completion_tokens }
  const asks = { 4096: await askedWith(4_096), 16000: await askedWith(16_000), 64000: await askedWith(64_000), 200000: await askedWith(200_000) }
  stateOutput(16_000)
  const lowered = getModelMaxOutputTokens(GLOBAL)
  stateOutput(200_000)
  const above = getModelMaxOutputTokens(GLOBAL)
  const { decideCutToolCallRecovery } = await import('../../src/engine/loop/turn/judgements.ts')
  const retryAfterCutAt = (cutAt: number) => decideCutToolCallRecovery({ recoveryCount: 0, sentCap: undefined, cutAt, upperLimit: above.upperLimit, room: 1_000_000, routeTakesCap: true })
  const retries = { at100000: retryAfterCutAt(100_000), at131072: retryAfterCutAt(131_072) }
  stateOutput(16_000, OTHER_ROAD)
  const otherStated = getModelMaxOutputTokens(OTHER_ROAD)
  stateOutput(null)
  console.log(`  stated 200,000: ${JSON.stringify({ above, retries })}`)
  console.log(`  ${JSON.stringify({ asks, lowered, otherBefore, otherStated })}`)
  check('a stated models["bedrock/global.amazon.ergo-1.0"].maxOutputTokens is the ask, so Amazon\'s advice for a 429 works: 16,000 asks 16,000 and 64,000 asks 64,000 - fix statedAskFloor in getModelMaxOutputTokens (src/models/facts/capabilities.ts)', asks[16000] === 16_000 && asks[64000] === 64_000)
  check('a stated value under 8,192 asks 8,192, the least Ergo answers in: 4,096 asks 8,192', asks[4096] === 8192)
  check('a stated value at or above the ceiling asks the ceiling: 200,000 asks 131,072', asks[200000] === 131_072)
  check('a lower stated value leaves 131,072 as the ceiling a cut tool call is retried up to', lowered.default === 16_000 && lowered.upperLimit === 131_072)
  check('a stated 200,000 is held at 131,072 wherever it is read: the recorded limit, and a tool call cut at 100,000 is asked again with room for 131,072, while one cut at 131,072 is not sent again - fix statedAskFloor in getModelMaxOutputTokens (src/models/facts/capabilities.ts)', above.default === 131_072 && above.upperLimit === 131_072 && retries.at100000.kind === 'retry' && retries.at100000.outputTokens === 131_072 && retries.at131072.kind === 'surface')
  check('no other road\'s ask moves: a stated 16,000 on deepseek-v4-pro asks its recorded ceiling, by the shared rule', otherStated.default === otherBefore.upperLimit && otherStated.upperLimit === otherBefore.upperLimit && otherBefore.upperLimit > 16_000)
  let verdict: { forced?: boolean; why?: string } | undefined
  await run(params(GLOBAL, 'high', true, [ask], { toolChoice: { type: 'tool', name: 'FixtureEcho' }, onToolChoiceSettled: (settled: typeof verdict) => { verdict = settled } }))
  check('a named tool choice is reported as not carried, and no tool_choice is sent', verdict?.forced === false && /Amazon/.test(verdict.why ?? '') && !('tool_choice' in last()))

  console.log('\nrefusals before any request')
  const quiet = async (label: string, p: ReturnType<typeof params>, needles: string[], call?: (p: never) => AsyncIterable<{ type: string }>): Promise<string> => {
    const before = captures.length
    const rows = await run(p, call)
    const said = words(rows)
    console.log(`  ${said}`)
    check(label, captures.length === before && rows.length === 1 && rows[0]!.isApiErrorMessage === true && needles.every(needle => said.includes(needle)))
    return said
  }
  await quiet('the bare id is refused here with both ids named', params('bedrock/amazon.ergo-1.0'), [GLOBAL, US], bedrockCallModel)
  await quiet('an id outside the rows is refused here', params('bedrock/us.anthropic.claude-fixture'), [GLOBAL, US], bedrockCallModel)
  await quiet('a nested prefix is refused here', params('bedrock/bedrock/global.amazon.ergo-1.0'), ['bedrock/'], bedrockCallModel)
  process.env.MERCURY_BEDROCK_REGION = 'us-west-2.fixture.example/x'
  await quiet('a Region value that is no Region name is refused here, so the key goes to no other host', params(), ['MERCURY_BEDROCK_REGION', 'us-west-2'])
  delete process.env.MERCURY_BEDROCK_REGION
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  const keyless = await quiet('with no key the turn fails naming the key and where to enter it', params(), ['AWS_BEARER_TOKEN_BEDROCK', '/logins bedrock'])
  check('that refusal is one sentence', (keyless.match(/[.!?](?=\s|$)/g) ?? []).length === 1 && keyless.endsWith('.'))
  check('with no key the road reads unavailable and /usage says where to connect', resolvePrimaryAgentBackend(GLOBAL)?.readiness().state === 'unavailable' && usageForProvider('bedrock').sourceKind === 'none' && (usageForProvider('bedrock').whyNot ?? '').includes('/logins bedrock'))

  console.log('\nthe key in Logins/Keys')
  check('an empty paste stores nothing', (await storeBedrockApiKeyLogin('   ')).stored === false && readStoredBedrockApiKey() === undefined)
  const login = await storeBedrockApiKeyLogin('  proof-key-bedrock-stored-fixture-not-a-real-key  ')
  console.log(`  ${login.receipt}`)
  check('a stored key makes Amazon Ergo the default', decide().provider === 'bedrock')
  check('a pasted key is stored trimmed, and the receipt says it was not checked and names the Region', login.ok && login.stored && readStoredBedrockApiKey() === 'proof-key-bedrock-stored-fixture-not-a-real-key' && login.receipt.includes('not checked') && login.receipt.includes('us-west-2') && login.receipt.includes('MERCURY_BEDROCK_REGION') && !login.receipt.includes('proof-key'))
  bearer = 'proof-key-bedrock-stored-fixture-not-a-real-key'
  const stored = await run()
  check('the stored key is the bearer when the environment has none', textOf(stored) === 'ERGO-FIXTURE-SETTLED' && captures.at(-1)?.authorization === `Bearer ${bearer}` && usageForProvider('bedrock').sourceKind === 'api-key')
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  const shadowed = await storeBedrockApiKeyLogin('proof-key-bedrock-stored-fixture-not-a-real-key')
  await run()
  check('AWS_BEARER_TOKEN_BEDROCK wins over the stored key, and the receipt says so', captures.at(-1)?.authorization === `Bearer ${bearer}` && shadowed.receipt.includes('AWS_BEARER_TOKEN_BEDROCK is set and wins'))
  check('beside the variable a stored key is a word that stands, so Amazon Ergo stays the default', decide().provider === 'bedrock')
  const { readSignInLedger } = await import('../../src/models/sign-in/account-ledger/signInLedger.ts')
  signOutEveryEngineCredential()
  const signedOut = decide()
  console.log(`  after /logout: ${signedOut.source}: ${signedOut.why}`)
  check('after /logout, with the variable still exported, the record the ledger keeps is no word: the default is not Amazon Ergo, so nothing is billed - fix userWordStands in src/models/roads/providerUsage.ts', readStoredBedrockApiKey() === undefined && readSignInLedger().bedrock !== undefined && signedOut.provider !== 'bedrock' && !recentSignIns().some(row => row.family === 'bedrock'))
  await storeBedrockApiKeyLogin('proof-key-bedrock-stored-fixture-not-a-real-key')
  const restoreStoredSwitch = signInRecordRestorer('bedrock')
  switchDefaultProvider('bedrock')
  await tick()
  const beforeRemoval = signInLedgerEpoch()
  executeSlotRemoval(deriveFamilySlotGroups().flatMap(group => group.slots).find(slot => slot.family === 'bedrock' && slot.removal.route === 'bedrock-stored-key')!)
  const removalMoves = signInLedgerEpoch() - beforeRemoval
  const afterRemoval = decide()
  await tick()
  switchDefaultProvider('bedrock')
  const afterRemovalAgain = decide()
  restoreStoredSwitch()
  console.log(`  /defaultprovider bedrock, then the stored key removed in Logins: ${afterRemoval.source}`)
  check('the same with the stored key removed in Logins in place of /logout: the earlier switch no longer stands, and one made after it does', readStoredBedrockApiKey() === undefined && afterRemoval.source === 'keyless' && afterRemovalAgain.provider === 'bedrock')
  check('one removal is one move: the stamp rides the store\'s own announcement, so the epoch moved once - fix recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts, which must not announce on its own, and afterCredentialLeft in src/models/roads/account-slots/removal.ts', removalMoves === 1, `the epoch moved ${removalMoves} times`)
  await storeBedrockApiKeyLogin('proof-key-bedrock-stored-fixture-not-a-real-key')

  console.log('\nAmazon\'s refusals as sentences')
  process.env.MERCURY_BEDROCK_REGION = 'eu-central-1'
  const refused = async (testMode: string, typed: string, requests: number, needles: string[]): Promise<void> => {
    for (const shape of ['aws-header', 'aws-worded', 'openai-code', 'openai-type']) {
      mode = testMode; envelope = shape
      const before = captures.length
      const rows = await run()
      const said = words(rows)
      if (shape === 'aws-header') console.log(`  ${said}`)
      check(`${testMode} in the ${shape} envelope says what to do`, captures.length === before + requests && rows.some(row => row.error === typed) && needles.every(needle => said.includes(needle)))
    }
    mode = 'text'; envelope = 'aws-header'
  }
  await refused('key', 'authentication_failed', 1, ['/logins bedrock', 'AWS_BEARER_TOKEN_BEDROCK', 'eu-central-1', 'MERCURY_BEDROCK_REGION'])
  mode = 'key'
  const envRefused = words(await run())
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  bearer = readStoredBedrockApiKey()!
  const storedRefused = words(await run())
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  mode = 'text'
  console.log(`  ${envRefused}`)
  console.log(`  ${storedRefused}`)
  check('a refused key from the environment is named before /logins bedrock - fix authRemedy in src/models/roads/bedrock/bedrockCallModel.ts', envRefused.includes('Put a current key in AWS_BEARER_TOKEN_BEDROCK, which wins over a key stored with /logins bedrock, or set MERCURY_BEDROCK_REGION to the Region that issued it.'))
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  bearer = 'proof-key-bedrock-command-fixture-not-a-real-key'
  keyCommand(`printf ${bearer}`)
  mode = 'key'
  const commandRefused = words(await run())
  mode = 'text'
  keyCommand(null)
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  console.log(`  ${commandRefused}`)
  check('a refused key from a key command names credentials.keyCommands.bedrock first, since a stored key cannot win over the command - fix authRemedy in src/models/roads/bedrock/bedrockCallModel.ts', commandRefused.includes('Make credentials.keyCommands.bedrock print a current key, which wins over a key stored with /logins bedrock, or set MERCURY_BEDROCK_REGION to the Region that issued it.'))
  const rotating = join(proofHome, 'rotating-key.sh')
  const counter = join(proofHome, 'rotating-key.count')
  writeFileSync(rotating, `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; printf proof-key-bedrock-rotating-$n`)
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  const rotatingRun = async (refusal: string): Promise<{ said: string; sent: string[] }> => {
    writeFileSync(counter, '0')
    keyCommand(`sh '${rotating}' ${refusal}`)
    bearer = 'proof-key-bedrock-rotating-1'
    mode = refusal
    const before = captures.length
    const said = words(await run())
    mode = 'text'
    keyCommand(null)
    return { said, sent: captures.slice(before).map(capture => capture.authorization ?? '') }
  }
  const accessRotating = await rotatingRun('access')
  const keyRotating = await rotatingRun('key')
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  console.log(`  a command that prints a new key each run, access: ${accessRotating.sent.join(' then ')}: ${accessRotating.said}`)
  console.log(`  a command that prints a new key each run, key: ${keyRotating.sent.join(' then ')}: ${keyRotating.said}`)
  check('an access refusal is not asked again with a fresh key, so the IAM sentence shows - fix bedrockEvents in src/models/roads/bedrock/bedrockCallModel.ts, which takes a fresh command key for a refused key only', accessRotating.sent.length === 1 && accessRotating.said.includes('its IAM identity may not call this model') && !accessRotating.said.includes('sign-in expired'))
  check('a refused key from a command that prints a new key each run is asked again once with the fresh key, and the second refusal reads the lane\'s sentence, not the shared sign-in wall - fix bedrockEvents in src/models/roads/bedrock/bedrockCallModel.ts', keyRotating.sent.join(',') === 'Bearer proof-key-bedrock-rotating-1,Bearer proof-key-bedrock-rotating-2' && keyRotating.said.includes('Make credentials.keyCommands.bedrock print a current key') && !keyRotating.said.includes('sign-in expired'))
  check('a refused stored key is sent to /logins bedrock first', storedRefused.includes('Store a current key with /logins bedrock or set AWS_BEARER_TOKEN_BEDROCK, or set MERCURY_BEDROCK_REGION to the Region that issued it.'))
  await refused('access', 'authentication_failed', 1, ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream', 'on the two Amazon Ergo inference profiles and the foundation model amazon.ergo-1.0 to that identity'])
  await refused('throttle', 'rate_limit', 2, ['quota', '32,000', 'set models["bedrock/global.amazon.ergo-1.0"].maxOutputTokens in settings below 32,000 (8,192 at least)', 'quota increase'])
  await refused('region', 'invalid_request', 1, [WRONG_ID_WORDS, 'eu-central-1', 'MERCURY_BEDROCK_REGION'])
  await refused('base-id', 'invalid_request', 1, [GLOBAL, US])
  const debugLog = await import('../../src/platform/logs/debugLog.ts')
  const { readSignInRefusal } = await import('../../src/models/roads/signInRefusal.ts')
  debugLog.enableDebugLogging()
  delete process.env.AWS_BEARER_TOKEN_BEDROCK
  bearer = readStoredBedrockApiKey()!
  const echo = async (said: string): Promise<string> => { echoWords = said; mode = 'echo'; const rows = await run(); mode = 'text'; return words(rows) }
  const plain = await echo('fixture: the security token KEY included in the request is invalid')
  const recorded = JSON.stringify(readSignInRefusal('bedrock') ?? null)
  const walled = await echo('fixture: a revoked token, KEY, was included in the request')
  const echoedKey = bearer
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  process.env.AWS_BEARER_TOKEN_BEDROCK = bearer
  await debugLog.flushDebugLogs()
  const logged = readFileSync(debugLog.getDebugLogPath(), 'utf8').split('\n').filter(line => line.includes('fixture: a revoked token')).join('\n')
  console.log(`  ${plain}`)
  console.log(`  refusal record: ${recorded}`)
  console.log(`  debug log: ${logged}`)
  check('a refusal that echoes the key reaches the error row, the refusal record and the debug log with the key replaced - fix bedrockEvents in src/models/roads/bedrock/bedrockCallModel.ts', plain.includes('fixture: the security token [redacted] included') && recorded.includes('fixture: the security token [redacted] included') && logged.includes('fixture: a revoked token, [redacted], was included') && ![plain, recorded, walled, logged].some(text => text.includes(echoedKey)))
  mode = 'own-words'
  const ownWords = words(await run())
  mode = 'text'
  const { withoutKey } = await import(new URL('../../src/models/roads/bedrock/bedrockAccounts.ts', import.meta.url).href)
  console.log(`  ${ownWords}`)
  check('Amazon\'s own words reach the error row as Amazon wrote them, and the key is taken out of its plain and its JSON-escaped form alike - fix withoutKey in src/models/roads/bedrock/bedrockAccounts.ts, which bedrockEvents and the login receipt share', ownWords.includes("fixture: Invalid 'max_completion_tokens': integer below minimum value") && withoutKey('{"message":"key a\\"b refused, a"b too"}', 'a"b') === '{"message":"key [redacted] refused, [redacted] too"}')
  bearer = 'proof-key-bedrock-rotated-fixture-not-a-real-key'
  const stale = await run()
  bearer = 'proof-key-bedrock-wire-fixture-not-a-real-key'
  check('a key the endpoint does not recognise gets the same sentence, with the Region the request went to', stale.some(row => row.error === 'authentication_failed') && ['/logins bedrock', 'eu-central-1', 'MERCURY_BEDROCK_REGION'].every(needle => words(stale).includes(needle)))
  delete process.env.MERCURY_BEDROCK_REGION

  console.log('\nthe Region and the address')
  const address = (region: string): string => `https://bedrock-runtime.${region}.amazonaws.com/openai/v1/chat/completions`
  const badRegion = { ...process.env, AWS_REGION: 'us-west-2.fixture.example/x' }
  const card = bedrockKeyStoreLine(badRegion)
  const receipt = (await storeBedrockApiKeyLogin(readStoredBedrockApiKey()!, { env: badRegion })).receipt
  console.log(`  ${card}`)
  console.log(`  ${receipt}`)
  const { receiptPaneLines } = await import('../../src/screen/boot-face/logins/anthropicLines.ts')
  check('with a Region value that is no Region name, the card and the store receipt say the refusal, not a Region requests go to, and the receipt fits the Logins pane uncut beside the variable\'s note - fix bedrockKeyStoreLine and storeBedrockApiKeyLogin in src/models/roads/bedrock/bedrockLogin.ts', [card, receipt].every(text => text.includes("AWS_REGION is 'us-west-2.fixture.example/x', which is no AWS Region name such as us-west-2: correct it, or set MERCURY_BEDROCK_REGION to the Region the Amazon Bedrock key works in.") && !text.includes('Requests go to Region')) && receipt.includes('NOTE: AWS_BEARER_TOKEN_BEDROCK is set') && !receiptPaneLines(receipt, true).includes('…'))
  const urlFor = (env: NodeJS.ProcessEnv): string => { const where = bedrockRegion(env); return 'region' in where ? bedrockChatCompletionsUrl(where.region, env) : where.refusal }
  check('the Region is MERCURY_BEDROCK_REGION, then AWS_REGION, then AWS_DEFAULT_REGION, then us-west-2', urlFor({}) === address('us-west-2') && urlFor({ AWS_DEFAULT_REGION: 'eu-west-1' }) === address('eu-west-1') && urlFor({ AWS_REGION: 'us-east-2', AWS_DEFAULT_REGION: 'eu-west-1' }) === address('us-east-2') && urlFor({ MERCURY_BEDROCK_REGION: 'ap-southeast-2', AWS_REGION: 'us-east-2', AWS_DEFAULT_REGION: 'eu-west-1' }) === address('ap-southeast-2'))
  check('the proof seam is honoured for a loopback host only, so no setting sends the key to another host', urlFor({ MERCURY_BEDROCK_API_BASE: 'https://fixture.example/openai/v1' }) === address('us-west-2') && urlFor({ MERCURY_BEDROCK_API_BASE: `${loopback}/openai/v1` }) === `${loopback}/openai/v1/chat/completions`)
  check('a host that only looks like loopback is not the seam: a name that begins 127. or localhost., or a loopback address written as the user of another host, gets the Region\'s own address, while another 127 address, [::1] and localhost are still the seam', ['https://127.0.0.1.fixture.example/openai/v1', 'https://127.fixture.example/v1', 'http://localhost.fixture.example/v1', 'http://127.0.0.1@fixture.example/v1'].every(look => urlFor({ MERCURY_BEDROCK_API_BASE: look }) === address('us-west-2')) && ['http://127.0.0.2:9/v1', 'http://[::1]:9/v1', 'http://localhost:9/v1'].every(real => urlFor({ MERCURY_BEDROCK_API_BASE: real }) === `${real}/chat/completions`))
  const seam = process.env.MERCURY_BEDROCK_API_BASE
  delete process.env.MERCURY_BEDROCK_API_BASE
  process.env.AWS_REGION = 'eu-west-1'; process.env.MERCURY_BEDROCK_REGION = 'us-east-2'
  reroute = true
  const routed = await run()
  reroute = false
  delete process.env.AWS_REGION; delete process.env.MERCURY_BEDROCK_REGION
  process.env.MERCURY_BEDROCK_API_BASE = seam
  check('without the proof seam the product itself asks bedrock-runtime in the set Region, with the bearer', textOf(routed) === 'ERGO-FIXTURE-SETTLED' && outbound.join(' ') === address('us-east-2') && captures.at(-1)?.authorization === `Bearer ${bearer}`)

  console.log('\na gateway\'s bedrock/ ids on a re-pointed home base, as in 1.1.2')
  const GATEWAY_ID = 'bedrock/us.anthropic.claude-sonnet-4-6'
  const { startFixtureApi } = await import('../lib/fixtureApi.ts')
  const gateway = await startFixtureApi([{ kind: 'text', text: 'GATEWAY-SETTLED' }], {})
  process.env.ANTHROPIC_BASE_URL = gateway.url
  process.env.ANTHROPIC_API_KEY = 'proof-key-gateway-fixture-not-a-real-key'
  const beforeGateway = captures.length
  const viaGateway = await run(params(GATEWAY_ID, null, false))
  const gatewayBody = gateway.messageRequests()[0]?.body as Record<string, unknown> | undefined
  console.log(`  ${JSON.stringify({ model: gatewayBody?.model, temperature: gatewayBody?.temperature, max_tokens: gatewayBody?.max_tokens, said: words(viaGateway) || textOf(viaGateway) })}`)
  check('with ANTHROPIC_BASE_URL at a gateway, a bedrock/ id the pins do not hold rides the home lane to the gateway with the request 1.1.2 sent (temperature 1, max_tokens 32,000), and Amazon Bedrock sends nothing - fix heldIds and qualifiedIdSpaceOf in src/models/roads/idSpaces.ts, or isBedrockModelId in src/models/facts/pins/bedrockPins.ts', gateway.messageRequests().length === 1 && gatewayBody?.model === GATEWAY_ID && gatewayBody.temperature === 1 && gatewayBody.max_tokens === 32_000 && textOf(viaGateway) === 'GATEWAY-SETTLED' && captures.length === beforeGateway)
  await run(params(GLOBAL))
  check('on the same re-pointed base Mercury\'s two ids keep the Amazon Bedrock road', captures.length === beforeGateway + 1 && last().model === 'global.amazon.ergo-1.0' && gateway.messageRequests().length === 1)
  const { unrecognisedModelWordRefusal } = await import('../../src/crew/crewmates/engineDispatch.ts')
  const { modelChoiceOf } = await import('../../src/commands/model/picker/rows.ts')
  const seen = async (id: string): Promise<string> => {
    const { id: _id, name: _name, ...row } = modelChoiceOf({ value: id, label: id, description: 'fixture' } as never, undefined)
    return JSON.stringify({ dispatch: await resolveEngineDispatch(id), refusal: unrecognisedModelWordRefusal(id)?.replaceAll(id, '<id>') ?? null, row })
  }
  const gatewaySeen = await seen(GATEWAY_ID)
  console.log(`  ${gatewaySeen}`)
  check('there Agent dispatch and the picker treat it as any carrier id, as in 1.1.2 - fix qualifiedIdSpaceOf in src/models/roads/idSpaces.ts, which both read', gatewaySeen === await seen('acme/fixture-model'))
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.ANTHROPIC_API_KEY
  await gateway.close()
  await quiet('on the first-party base the same id is Amazon Bedrock\'s to refuse, with both ids named, before any request', params(GATEWAY_ID), [GLOBAL, US])
  const launch = await resolveEngineDispatch(GATEWAY_ID).then(dispatch => JSON.stringify(dispatch), (error: Error) => error.message)
  console.log(`  ${launch}`)
  check('and Agent dispatch refuses it, naming both ids: nothing is launched - fix the Amazon Bedrock branch of resolveEngineDispatch in src/crew/crewmates/engineDispatch.ts', launch.startsWith(`Amazon Bedrock model '${GATEWAY_ID}' is not on Mercury's list`) && launch.includes(GLOBAL) && launch.includes(US))

  console.log('\nthe stream\'s ends')
  mode = 'no-done'
  check('an answer that ends on finish_reason without [DONE] settles', textOf(await run()) === 'ERGO-FIXTURE-SETTLED')
  mode = 'truncated'
  check('an answer cut before finish_reason is a visible fault', (await run()).some(row => row.isApiErrorMessage))
  mode = 'spent'
  const spent = await run()
  console.log(`  ${JSON.stringify(spent.map(row => ({ stop: row.message.stop_reason, error: row.error, text: textOf([row]) })))}`)
  check('an empty answer with finish_reason length reaches the turn loop as an output-limit stop, which it recovers', spent.at(-1)?.message.stop_reason === 'max_tokens')
  mode = 'text'
  const aborted = new AbortController(); aborted.abort()
  const beforeAbort = captures.length
  check('a turn aborted before it starts sends nothing', (await run({ ...params(), signal: aborted.signal })).length === 0 && captures.length === beforeAbort)

  console.log('\nthe one field no Amazon page shows: stream_options')
  process.env.MERCURY_BEDROCK_API_BASE = `${loopback}/refuses-usage-option/openai/v1`
  const beforeNet = captures.length
  const healed = await run()
  check('an endpoint that refuses stream_options is asked once more without it, and the turn settles', textOf(healed) === 'ERGO-FIXTURE-SETTLED' && !healed.some(row => row.isApiErrorMessage) && captures.length === beforeNet + 2 && 'stream_options' in captures.at(-2)!.body && !('stream_options' in captures.at(-1)!.body))
  await run()
  check('the next turn to that endpoint leaves the field out from the start', captures.length === beforeNet + 3 && !('stream_options' in last()))
  process.env.MERCURY_BEDROCK_API_BASE = seam

  console.log('\nevery request this proof captured')
  check('none carried the bare id, an effort outside the five levels, a limit under 8,192, a tool_choice or a model list read', captures.length > 40 && captures.every(capture => SERVED.includes(capture.body.model) && LEVELS.includes(capture.body.reasoning_effort) && Number.isInteger(capture.body.max_completion_tokens) && capture.body.max_completion_tokens >= 8192 && capture.body.stream === true && !('tool_choice' in capture.body) && (capture.body.tools ?? []).every((entry: any) => entry.type === 'function')) && documented.baseId === 0 && documented.effortNone === 0 && documented.underLimit === 0 && strays === 0)
  check('nothing left for the network but the one rerouted bedrock-runtime request', outbound.length === 1)
  console.log(`BEDROCK WIRE GREEN (${count} checks; loopback fixture only, no request to Amazon)`)
} finally { globalThis.fetch = realFetch; server.stop(true); removeScratch(proofHome) }
