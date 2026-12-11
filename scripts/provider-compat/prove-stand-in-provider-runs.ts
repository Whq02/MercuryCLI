#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { builtRun, builtWorld, withLiveRunner } from '../lib/builtProduct.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { bodyOf, closeStandInProviders, events, json, sse, standInProvider as provider } from '../lib/standInProvider.ts'

type Row = Record<string, unknown>
type Env = Record<string, string>
type World = ReturnType<typeof builtWorld>
type Check = (label: string, ok: boolean, detail?: string) => void
type Ran = { exit: number | null; stdout: string; stderr: string; rows: Row[] }
type WireRow = { role?: string; content?: unknown; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: unknown; reasoning_details?: unknown }

const STARTS_AT_ONCE = 4
const MILLION = 1_000_000
const QUIET = { MERCURY_BOOT_PREFLIGHT: '0', MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0' }
const event = (type: string, body: unknown): string => `event: ${type}\n${sse(body)}`
const chat = (model: unknown, text: string, usage: unknown = { prompt_tokens: 10, completion_tokens: 1 }): Response =>
  events(sse({ id: 'fixture', model, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }), sse({ id: 'fixture', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }), 'data: [DONE]\n\n')
const outcomeOf = (ran: Ran): Row | undefined => ran.rows.find(row => row.type === 'outcome')

function world(): World {
  const made = builtWorld()
  seedFirstRun(made.env.MERCURY_CONFIG_DIR!, [made.cwd])
  return made
}

let starts = 0
const queued: Array<() => void> = []
async function started<T>(start: () => Promise<T>): Promise<T> {
  if (starts < STARTS_AT_ONCE) starts++
  else await new Promise<void>(turn => queued.push(turn))
  try {
    return await start()
  } finally {
    const next = queued.shift()
    if (next) next()
    else starts--
  }
}

async function run(model: string, args: string[], env: Env, opts: { world?: World; timeoutMs?: number } = {}): Promise<Ran> {
  const ran = await started(() => builtRun(['run', '--model', model, '--format', 'rows', ...args], { env: { ...QUIET, BROWSER: '/usr/bin/true', ...env }, world: opts.world ?? world(), timeoutMs: opts.timeoutMs }))
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try {
      return [JSON.parse(line) as Row]
    } catch {
      return []
    }
  })
  return { exit: ran.status, stdout: ran.stdout, stderr: ran.stderr, rows }
}

function claude(seq: number, model: unknown, block: { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown }): Response {
  return events(
    event('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }),
    ...(block.type === 'text'
      ? [event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } })]
      : [event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }), event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })]),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { input_tokens: 8, output_tokens: 4 } }),
    event('message_stop', { type: 'message_stop' }),
  )
}

async function replayed(model: string, call: string, listed: unknown, thought: unknown[], env: (base: string) => Env): Promise<{ ran: Ran; asked: WireRow[][]; continuation: WireRow[]; replied: WireRow | undefined }> {
  const made = world()
  writeFileSync(join(made.cwd, 'notes.txt'), 'one line of notes\n')
  const asked: WireRow[][] = []
  const chunk = (delta: unknown, finish: string | null = null): string => sse({ id: 'gen-1', object: 'chat.completion.chunk', created: 0, model: model.replace(/^openrouter\//, ''), choices: [{ index: 0, delta, finish_reason: finish }] })
  const base = await provider((request, raw, path) => {
    if (request.method !== 'POST' || !path.endsWith('/chat/completions')) return path.endsWith('/models') ? json(listed) : json({}, 404)
    const rows = (bodyOf(raw).messages ?? []) as WireRow[]
    asked.push(rows)
    if (rows.some(row => row.role === 'tool' && row.tool_call_id === call)) return events(chunk({ role: 'assistant', content: 'the notes hold one line' }), chunk({}, 'stop'), 'data: [DONE]\n\n')
    return events(...thought.map(delta => chunk(delta)), chunk({ role: 'assistant', tool_calls: [{ index: 0, id: call, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(made.cwd, 'notes.txt') }) } }] }), chunk({}, 'tool_calls'), 'data: [DONE]\n\n')
  })
  const ran = await run(model, ['--mode', 'sovereign', 'say what the notes hold'], { MERCURY_AUTO_COMPACT: '0', ...env(base) }, { world: made })
  const continuation = asked.find(rows => rows.some(row => row.role === 'tool' && row.tool_call_id === call)) ?? []
  return { ran, asked, continuation, replied: continuation.find(row => row.role === 'assistant' && Array.isArray(row.tool_calls)) }
}

async function priced(listed: unknown, model: (id: string) => string, env: (base: string) => Env): Promise<(id: string) => Promise<{ exit: number | null; cost: unknown; stderr: string }>> {
  const base = await provider((request, raw) => (request.method !== 'POST' ? json(listed) : chat(String(bodyOf(raw).model ?? ''), 'done', { prompt_tokens: 2 * MILLION, completion_tokens: MILLION, total_tokens: 3 * MILLION, prompt_tokens_details: { cached_tokens: MILLION } })))
  return async id => {
    const ran = await run(model(id), ['say done'], env(base))
    return { exit: ran.exit, cost: outcomeOf(ran)?.cost_usd, stderr: ran.stderr }
  }
}

const CLAIMS: Record<string, { hint: string; prove: (check: Check, say: (line: string) => void) => Promise<void> }> = {
  'deepseek-retired-names': {
    hint: 'a saved DeepSeek name that DeepSeek has discontinued runs as the model DeepSeek routes it to: read DEEPSEEK_RETIRED_ALIASES in src/models/facts/pins/deepseekPins.ts',
    async prove(check) {
      const SERVED = ['deepseek-v4-pro', 'deepseek-flash']
      const sent: string[] = []
      const base = await provider((request, raw) => {
        if (request.method !== 'POST') return json({ object: 'list', data: SERVED.map(id => ({ id, object: 'model', owned_by: 'deepseek' })) })
        const model = String(bodyOf(raw).model ?? '')
        sent.push(model)
        if (!SERVED.includes(model)) return json({ error: { message: 'Model Not Exist', type: 'invalid_request_error', param: null, code: 'invalid_request_error' } }, 400)
        return chat(model, `${model} answers`, { prompt_tokens: 10, completion_tokens: 2 })
      })
      const saved = async (model: string): Promise<{ exit: number | null; session: string; answer: string; sent: string[]; stderr: string }> => {
        const from = sent.length
        const ran = await run(model, ['say which model answers'], { DEEPSEEK_API_KEY: 'proof-key-deepseek-not-real', MERCURY_DEEPSEEK_API_BASE: base })
        return { exit: ran.exit, session: String(ran.rows.find(row => row.type === 'session')?.model ?? ''), answer: String(outcomeOf(ran)?.answer ?? ''), sent: sent.slice(from), stderr: ran.stderr }
      }
      for (const name of ['deepseek-chat', 'deepseek-reasoner']) {
        const ran = await saved(name)
        check(`a session saved on ${name} runs as deepseek-flash and is answered`, ran.exit === 0 && ran.session === 'deepseek-flash' && ran.answer === 'deepseek-flash answers', `exit ${ran.exit}, session ${ran.session}, answer ${JSON.stringify(ran.answer)}; ${ran.stderr.slice(-300)}`)
        check(`the discontinued name ${name} is not sent to DeepSeek`, ran.sent.length > 0 && ran.sent.every(model => model === 'deepseek-flash'), `sent: ${ran.sent.join(', ')}`)
      }
      const kept = await saved('deepseek-v4-pro')
      check('a name DeepSeek still serves is sent as it is', kept.exit === 0 && kept.sent.every(model => model === 'deepseek-v4-pro') && kept.answer === 'deepseek-v4-pro answers', `sent: ${kept.sent.join(', ')}`)
    },
  },
  'fireworks-effort-tiers': {
    hint: 'a Fireworks model offers the effort tiers Fireworks documents for it, and a level that is only another name for a tier is sent as that tier: read the efforts and effortAliases of src/models/facts/pins/fireworksPins.ts and buildFireworksExtras in src/models/roads/fireworks/fireworksCallModel.ts',
    async prove(check) {
      const DEEPSEEK = 'accounts/fireworks/models/deepseek-v4p1-flash'
      const KIMI = 'accounts/fireworks/models/kimi-k3'
      const QWEN = 'accounts/fireworks/models/qwen3p8-max'
      const ASKS: Array<{ model: string; asked: string; tier: string; why: string }> = [
        { model: DEEPSEEK, asked: 'medium', tier: 'high', why: "DeepSeek V4.1: 'medium', 'high', and 'xhigh' select 'high'" },
        { model: DEEPSEEK, asked: 'xhigh', tier: 'high', why: "DeepSeek V4.1: 'medium', 'high', and 'xhigh' select 'high'" },
        { model: DEEPSEEK, asked: 'low', tier: 'low', why: 'DeepSeek V4.1: low stays low' },
        { model: DEEPSEEK, asked: 'max', tier: 'max', why: 'DeepSeek V4.1: max stays max' },
        { model: KIMI, asked: 'medium', tier: 'high', why: 'Kimi K3: medium is promoted to high' },
        { model: KIMI, asked: 'xhigh', tier: 'max', why: 'Kimi K3: xhigh is promoted to max' },
        { model: QWEN, asked: 'max', tier: 'high', why: 'Qwen3.8 Max: high, xhigh and max share one budget' },
        { model: QWEN, asked: 'medium', tier: 'medium', why: 'Qwen3.8 Max: medium has its own budget' },
      ]
      const sent = new Map<string, unknown>()
      const base = await provider((request, raw) => {
        if (request.method !== 'POST') return json({ object: 'list', data: [DEEPSEEK, KIMI, QWEN].map(id => ({ id, object: 'model', owned_by: 'fireworks', kind: 'HF_BASE_MODEL', supports_chat: true, supports_tools: true, context_length: 262_144 })) })
        const ask = ASKS.find(row => raw.includes(`EFFORT-ASK ${row.model} ${row.asked}.`))
        if (ask !== undefined) sent.set(`${ask.model} ${ask.asked}`, bodyOf(raw).reasoning_effort)
        return chat(bodyOf(raw).model, 'done')
      })
      const exits = await Promise.all(ASKS.map(async ask => (await run(`fireworks/${ask.model}`, ['--effort', ask.asked, `EFFORT-ASK ${ask.model} ${ask.asked}.`], { FIREWORKS_API_KEY: 'proof-key-fireworks-not-real', MERCURY_FIREWORKS_API_BASE: `${base}/inference/v1` })).exit))
      check('every run ends', exits.every(exit => exit === 0), `exits ${exits.join(' ')}`)
      for (const ask of ASKS) {
        const wire = sent.get(`${ask.model} ${ask.asked}`)
        check(`${ask.model.split('/').at(-1)} asked for ${ask.asked} is sent ${ask.tier} (${ask.why})`, wire === ask.tier, `sent ${JSON.stringify(wire)}`)
      }
    },
  },
  'gemini-routed-ids': {
    hint: 'a Gemini id that Google routes to another model is priced as that model from the day the routing began, and the person is told once: read routedTo and geminiPriceTierFor in src/models/facts/pins/geminiPins.ts and the key road in src/models/roads/gemini/geminiCallModel.ts',
    async prove(check) {
      const TOKENS = 100_000
      const ROUTED = [
        { id: 'gemini-2.5-pro', to: 'gemini-3.8-flash', cost: (0.75 + 3.75) / 10, was: (1.25 + 10) / 10 },
        { id: 'gemini-2.5-flash', to: 'gemini-3.5-flash-lite', cost: (0.3 + 2.5) / 10, was: (0.3 + 2.5) / 10 },
      ]
      const base = await provider((request, _raw, path) => {
        if (request.method !== 'POST') return json({ models: [...ROUTED.map(row => row.id), 'gemini-3.8-flash'].map(id => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'] })) })
        const asked = /\/models\/([^/:]+):streamGenerateContent$/.exec(path)?.[1] ?? ''
        return events(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: `${asked} answers` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: TOKENS, candidatesTokenCount: TOKENS } }))
      })
      const asked = async (model: string): Promise<{ exit: number | null; cost: unknown; said: string; stderr: string }> => {
        const ran = await run(model, ['say which model answers'], { GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` })
        return { exit: ran.exit, cost: outcomeOf(ran)?.cost_usd, said: ran.rows.filter(row => row.type === 'text' || row.type === 'notice').map(row => String(row.text ?? '')).join('\n'), stderr: ran.stderr }
      }
      for (const row of ROUTED) {
        const ran = await asked(row.id)
        check(`${row.id}: 100,000 tokens in and 100,000 out cost $${row.cost.toFixed(3)}, the rate of ${row.to}${row.was === row.cost ? '' : ` (its own rate gave $${row.was.toFixed(3)})`}`, ran.exit === 0 && typeof ran.cost === 'number' && Math.abs(ran.cost - row.cost) < 0.0005, `exit ${ran.exit}, cost_usd ${JSON.stringify(ran.cost)}; ${ran.stderr.slice(-300)}`)
        check(`${row.id}: the person is told Google routes it to ${row.to}`, ran.said.includes(`Google routes ${row.id} to ${row.to} since 2026-12-01`), ran.said.slice(0, 500))
      }
      const direct = await asked('gemini-3.8-flash')
      check('gemini-3.8-flash named directly carries no such sentence', direct.exit === 0 && !direct.said.includes('Google routes'), direct.said.slice(0, 300))
    },
  },
  'kimi-prompt-cache-key': {
    hint: 'a Kimi request carries prompt_cache_key, one value for a session that a resumed session keeps: read buildMoonshotExtras in src/models/roads/openaicompat/compatWire.ts and mintConversationCacheKey in src/platform/cache-clock/cacheDomain.ts',
    async prove(check) {
      const TOKEN = 'fixture-access-kimi-code-plan'
      const MODEL = 'kimi-for-coding'
      const FIRST = 'KIMI-KEY-FIRST-ASK'
      const SECOND = 'KIMI-KEY-SECOND-ASK'
      const OTHER = 'KIMI-KEY-OTHER-ASK'
      const made = world()
      const config = made.env.MERCURY_CONFIG_DIR!
      writeFileSync(join(config, '.sign-ins.json'), JSON.stringify({ version: 1, signIns: { moonshot: { kind: 'oauth', at: Date.now() } } }))
      writeFileSync(join(config, '.moonshot-auth.json'), JSON.stringify({ version: 1, region: 'global', tokens: { accessToken: TOKEN, refreshToken: 'fixture-refresh-plan', accessTokenExpiresAtMs: Date.now() + 86_400_000 } }), { mode: 0o600 })
      const sent: Array<{ said: string; key: unknown }> = []
      const base = await provider((request, raw, path) => {
        if (request.headers.get('authorization') !== `Bearer ${TOKEN}`) return json({ error: { message: 'the stand-in refuses the credential' } }, 401)
        if (request.method === 'GET' && path === '/coding/v1/models') return json({ object: 'list', data: [{ id: MODEL, object: 'model', created: 1_790_000_000, owned_by: 'moonshot', context_length: 1_048_576, supports_reasoning: true }] })
        if (request.method !== 'POST' || path !== '/coding/v1/chat/completions') return json({}, 404)
        sent.push({ said: [OTHER, SECOND, FIRST].find(words => raw.includes(words)) ?? '', key: bodyOf(raw).prompt_cache_key })
        return chat(MODEL, 'done')
      })
      const asked = (args: string[]): Promise<Ran> => run(MODEL, args, { MERCURY_AUTO_COMPACT: '0', MERCURY_MOONSHOT_CODING_BASE: `${base}/coding/v1` }, { world: made })
      const first = await asked([FIRST])
      const resumed = await asked(['--continue', SECOND])
      const other = await asked([OTHER])
      const keyOf = (said: string): unknown => sent.find(row => row.said === said)?.key
      const firstKey = keyOf(FIRST)
      check('the three runs on the Kimi Code sign-in end', first.exit === 0 && resumed.exit === 0 && other.exit === 0 && sent.length >= 3, `exits ${first.exit} ${resumed.exit} ${other.exit}; ${sent.length} requests; ${resumed.stderr.slice(-300)}`)
      check('the request carries prompt_cache_key, a short word that is not the credential', typeof firstKey === 'string' && /^mercury-conversation:[0-9a-f]{24}$/.test(firstKey) && !firstKey.includes(TOKEN), `sent: ${JSON.stringify(firstKey)}`)
      check('the session continued after an exit sends the same key', keyOf(SECOND) !== undefined && keyOf(SECOND) === firstKey, `first ${JSON.stringify(firstKey)}, continued ${JSON.stringify(keyOf(SECOND))}`)
      check('another session sends another key', typeof keyOf(OTHER) === 'string' && keyOf(OTHER) !== firstKey, `first ${JSON.stringify(firstKey)}, other ${JSON.stringify(keyOf(OTHER))}`)
    },
  },
  'mistral-thinking-chunks-replay': {
    hint: 'a Mistral reply goes back into the history as Mistral wrote it, its thinking as a thinking chunk ahead of its text: read reasoningAs in mapMessagesToZai (src/models/roads/zai/zaiCodec.ts) and the Mistral profile in src/models/roads/mistral/mistralCallModel.ts',
    async prove(check) {
      const MODEL = 'mistral-large-4'
      const THOUGHT = ['The notes are ', 'in one file.']
      const WHOLE = [{ type: 'thinking', thinking: [{ type: 'text', text: THOUGHT.join('') }] }]
      const listed = { object: 'list', data: [{ id: MODEL, object: 'model', created: 1_780_000_000, max_context_length: 1_000_000, capabilities: { completion_chat: true, function_calling: true, reasoning: true, vision: true } }] }
      const { ran, asked, continuation, replied } = await replayed(MODEL, 'callread1', listed, THOUGHT.map(piece => ({ role: 'assistant', content: [{ type: 'thinking', thinking: [{ type: 'text', text: piece }] }] })), base => ({ MISTRAL_API_KEY: 'proof-key-mistral-not-real', MERCURY_MISTRAL_API_BASE: `${base}/v1` }))
      check('the run reads the file and ends completed', ran.exit === 0 && ran.stdout.includes('the notes hold one line') && asked.length === 2, `exit ${ran.exit}, ${asked.length} chat requests; ${ran.stderr.slice(-400)}`)
      check('the continuation carries the assistant message with its tool call', replied !== undefined, JSON.stringify(continuation.map(row => row.role)))
      check('that message carries its thinking as one thinking chunk of text chunks, as Mistral sent it', isDeepStrictEqual(replied?.content, WHOLE), `content sent: ${JSON.stringify(replied?.content)}`)
      check('the thinking is not sent a second time as reasoning_content', replied?.reasoning_content === undefined, JSON.stringify(replied?.reasoning_content))
    },
  },
  'openrouter-reasoning-details-replay': {
    hint: 'on the OpenRouter chat road the reasoning_details a reply carried go back, joined and in order, on the assistant message of the next request: read joinReasoningDetails, keepReasoningDetails and replayReasoningDetails in src/models/roads/openrouter/openrouterReasoningDetails.ts',
    async prove(check) {
      const STREAMED = [
        [{ type: 'reasoning.text', text: 'The notes are ', format: 'anthropic-claude-v1', index: 0 }],
        [{ type: 'reasoning.text', text: 'in one file.', format: 'anthropic-claude-v1', index: 0 }],
        [{ type: 'reasoning.text', text: '', signature: 'signature-of-the-first-block', format: 'anthropic-claude-v1', index: 0 }],
        [{ type: 'reasoning.encrypted', data: 'b3BhcXVlLWJ5dGVz', id: 'reasoning-encrypted-1', format: 'anthropic-claude-v1', index: 1 }],
      ]
      const WHOLE = [
        { type: 'reasoning.text', text: 'The notes are in one file.', signature: 'signature-of-the-first-block', format: 'anthropic-claude-v1', index: 0 },
        { type: 'reasoning.encrypted', data: 'b3BhcXVlLWJ5dGVz', id: 'reasoning-encrypted-1', format: 'anthropic-claude-v1', index: 1 },
      ]
      const { ran, asked, continuation, replied } = await replayed('openrouter/anthropic/claude-sonnet-4.6', 'call_read_notes', { data: [] }, STREAMED.map(details => ({ role: 'assistant', reasoning_details: details })), base => ({ MERCURY_TOOL_DEFER: '0', OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base}/api/v1` }))
      check('the run reads the file and ends completed on the chat road', ran.exit === 0 && ran.stdout.includes('the notes hold one line') && asked.length === 2, `exit ${ran.exit}, ${asked.length} chat requests; ${ran.stderr.slice(-400)}`)
      check('the continuation carries the assistant message with its tool call', replied !== undefined, JSON.stringify(continuation.map(row => row.role)))
      check('that message carries the reasoning_details it was given, joined from the stream and in their order', isDeepStrictEqual(replied?.reasoning_details, WHOLE), `sent: ${JSON.stringify(replied?.reasoning_details)}`)
      check('no other row of the continuation carries any', continuation.filter(row => row.reasoning_details !== undefined).length <= 1)
    },
  },
  'provider-stated-window': {
    hint: 'a length limit a provider states in its refusal is the window for that model and credential until Mercury restarts, and the person is told once: read withinStatedWindow in src/models/roads/callModelRouter.ts, src/models/roads/providerStatedWindow.ts and resolveContextWindow in src/models/facts/capabilities.ts',
    async prove(check) {
      const MODEL = 'qwen-3.8-27b'
      const SERVED = 65_536
      const FILES = 8
      const DONE = 'every file was read'
      const made = world()
      for (let file = 1; file <= FILES; file++) writeFileSync(join(made.cwd, `part${file}.txt`), Array.from({ length: 1100 }, (_, line) => `part ${file} line ${line} holds a few plain words for the count`).join('\n'))
      const served: Array<{ tokens: number; refused: boolean; tools: boolean }> = []
      let asked = 0
      const base = await provider((request, raw) => {
        if (request.method !== 'POST') return json({ object: 'list', data: [{ id: MODEL, object: 'model', created: 0, owned_by: 'Cerebras' }] })
        const tokens = Math.ceil(raw.length / 4)
        const body = bodyOf(raw)
        const tools = Array.isArray(body.tools) && body.tools.length > 0
        const refused = tokens > SERVED
        served.push({ tokens, refused, tools })
        if (refused) return json({ message: `This model's maximum context length is ${SERVED} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`, type: 'invalid_request_error', param: 'messages', code: 'context_length_exceeded' }, 400)
        const chunk = (delta: unknown, finish: string | null): string => sse({ id: 'chat', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish === null ? {} : { usage: { prompt_tokens: tokens, completion_tokens: 8, total_tokens: tokens + 8 } }) })
        if (tools && asked < FILES) {
          asked++
          return events(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_part_${asked}_${served.length}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(made.cwd, `part${asked}.txt`) }) } }] }, null), chunk({}, 'tool_calls'), 'data: [DONE]\n\n')
        }
        return events(chunk({ role: 'assistant', content: tools ? DONE : 'The files read so far hold plain numbered lines; the rest are still to read.' }, null), chunk({}, 'stop'), 'data: [DONE]\n\n')
      })
      const ran = await run(`cerebras/${MODEL}`, ['--mode', 'sovereign', 'read every part file, one at a time, then say so'], { CEREBRAS_API_KEY: 'proof-key-cerebras-not-real', MERCURY_CEREBRAS_API_BASE: `${base}/v1` }, { world: made, timeoutMs: 240_000 })
      const outcome = outcomeOf(ran)
      const notices = ran.rows.filter(row => row.type === 'notice').map(row => String(row.text ?? ''))
      const told = notices.filter(text => text.includes('stated a limit of 65,536 tokens'))
      const refusals = served.filter(row => row.refused).length
      const shape = served.map(row => `${row.refused ? 'refused' : 'served'} ${row.tokens}`).join(', ')
      check('the run reads every file and ends completed', ran.exit === 0 && outcome?.status === 'completed' && outcome.answer === DONE && asked === FILES, `exit ${ran.exit}, outcome ${JSON.stringify(outcome?.status)} ${JSON.stringify(outcome?.answer)}, ${asked} of ${FILES} files asked; ${ran.stderr.slice(-300)}`)
      check('the provider refuses for length once, and the turn that met it goes on', refusals === 1, `${refusals} refusals: ${shape}`)
      check('after that refusal no request is sent above the limit it stated', served.slice(served.findIndex(row => row.refused) + 1).every(row => row.tokens <= SERVED), shape)
      check('the person is told once what limit is in force and why', told.length === 1 && told[0]!.includes('where 131,072 was assumed'), JSON.stringify(notices).slice(0, 600))
    },
  },
  'openai-endpoint-families': {
    hint: "a row of OpenAI's model list whose id belongs to another endpoint (image generation, embeddings, realtime voice, audio, transcription, moderation) is not a session's model: read gptOtherEndpointOf in src/models/facts/pins/gptPins.ts and evaluateGptCandidate in src/models/roads/openai/openaiCatalogue.ts",
    async prove(check) {
      const OTHERS: Array<[string, string]> = [
        ['gpt-image-2.5-flare', 'image generation'],
        ['text-embedding-3-large', 'embeddings'],
        ['gpt-realtime-2.1', 'realtime voice'],
        ['gpt-live-1.1', 'realtime voice'],
        ['gpt-audio-1.5', 'audio'],
        ['gpt-transcribe', 'transcription'],
        ['omni-moderation-latest', 'moderation'],
      ]
      const TEXT = ['gpt-5.6-sol', 'gpt-9-unheard']
      const asked = async (model: string): Promise<{ exit: number | null; answer: string; said: string; sent: string[] }> => {
        const sent: string[] = []
        const base = await provider((request, raw, path) => {
          if (request.method === 'GET' && path.endsWith('/models')) return json({ object: 'list', data: [...TEXT, ...OTHERS.map(([id]) => id)].map(id => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'openai' })) })
          if (request.method !== 'POST' || !path.endsWith('/responses')) return json({}, 404)
          const sentModel = String(bodyOf(raw).model ?? '')
          sent.push(sentModel)
          return events(
            sse({ type: 'response.created', response: { id: `resp_${sent.length}` } }),
            sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${sentModel} answers` }] } }),
            sse({ type: 'response.completed', response: { id: `resp_${sent.length}`, usage: { input_tokens: 12, output_tokens: 6 } } }),
          )
        })
        const ran = await run(model, ['say which model answers'], { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/v1` })
        return { exit: ran.exit, answer: String(outcomeOf(ran)?.answer ?? ''), said: `${ran.stdout}\n${ran.stderr}`, sent }
      }
      const others = await Promise.all(OTHERS.map(([id]) => asked(id)))
      const texts = await Promise.all(TEXT.map(asked))
      for (const [index, [id, endpoint]] of OTHERS.entries()) {
        const ran = others[index]!
        check(`${id}, listed by the account, is refused as an OpenAI ${endpoint} model and nothing is sent for it`, ran.sent.length === 0 && ran.said.includes(`is an OpenAI ${endpoint} model`), `sent: ${ran.sent.join(', ') || 'nothing'}; said: ${ran.said.replace(/\s+/g, ' ').slice(-400)}`)
      }
      for (const [index, id] of TEXT.entries()) {
        const ran = texts[index]!
        check(`${id}, a text id the account lists, is sent and answered`, ran.exit === 0 && ran.sent.includes(id) && ran.answer === `${id} answers`, `exit ${ran.exit}, sent: ${ran.sent.join(', ')}, answer ${JSON.stringify(ran.answer)}`)
      }
    },
  },
  'together-glm-5-3-price': {
    hint: "the Together AI price of a model is the row of src/models/facts/pins/togetherPins.ts that Together's serverless models page gives for it, and src/models/usage/modelCost.ts reads it",
    async prove(check) {
      const PRICED = [
        { id: 'zai-org/GLM-5.3', fresh: 1.26, cached: 0.234, out: 3.96 },
        { id: 'zai-org/GLM-5.2', fresh: 1.4, cached: 0.26, out: 4.4 },
      ]
      const costOf = await priced(PRICED.map(row => ({ id: row.id, object: 'model', type: 'chat', context_length: 1_048_575 })), id => `together/${id}`, base => ({ TOGETHER_API_KEY: 'proof-key-together-not-real', MERCURY_TOGETHER_API_BASE: `${base}/v1` }))
      for (const row of PRICED) {
        const ran = await costOf(row.id)
        const expected = row.fresh + row.cached + row.out
        check(`${row.id}: a million fresh, a million cached and a million output tokens cost $${expected.toFixed(3)} ($${row.fresh} + $${row.cached} + $${row.out})`, ran.exit === 0 && typeof ran.cost === 'number' && Math.abs(ran.cost - expected) < 0.0005, `exit ${ran.exit}, cost_usd ${JSON.stringify(ran.cost)}; ${ran.stderr.slice(-300)}`)
      }
    },
  },
  'zen-listed-price': {
    hint: 'an OpenCode Zen model is priced at what its own list states when the row is a plain price, and at the pin of src/models/facts/pins/zenPins.ts otherwise: read plainPriceOf and zenListedPrice in src/models/roads/zen/zenCatalogue.ts and the zen row of src/models/usage/modelCost.ts',
    async prove(check) {
      const LISTED = { input: 0.28, read: 0.052, output: 0.88 }
      const PINNED = { input: 0.12, read: 0.0024, output: 0.48 }
      const row = (id: string, cost: unknown): unknown => ({ id, object: 'model', created: 1_796_986_318, owned_by: 'opencode', type: 'chat', limit: { context: 1_000_000, output: 131_072 }, cost })
      const costOf = await priced({ object: 'list', data: [
        row('glm-5.3', { text: { input: { price: LISTED.input, cache: { read: LISTED.read } }, output: { price: LISTED.output } } }),
        row('deepseek-v4.1-flash', { text: { input: { price: 9, cache: { read: 9 } }, output: { price: 9 } }, multipliers: [{ when: { service_tier: 'priority' }, factor: 2 }] }),
      ] }, id => `zen/${id}`, base => ({ OPENCODE_API_KEY: 'proof-key-zen-not-real', MERCURY_ZEN_API_BASE: `${base}/inference/v1` }))
      const listed = await costOf('glm-5.3')
      const listedCost = LISTED.input + LISTED.read + LISTED.output
      check(`glm-5.3: a million fresh, cached and output tokens cost $${listedCost.toFixed(3)}, the prices its own list states`, listed.exit === 0 && typeof listed.cost === 'number' && Math.abs(listed.cost - listedCost) < 0.0005, `exit ${listed.exit}, cost_usd ${JSON.stringify(listed.cost)}; ${listed.stderr.slice(-300)}`)
      const pinned = await costOf('deepseek-v4.1-flash')
      const pinnedCost = PINNED.input + PINNED.read + PINNED.output
      check(`deepseek-v4.1-flash, whose list row carries multipliers, costs $${pinnedCost.toFixed(4)}, the pin`, pinned.exit === 0 && typeof pinned.cost === 'number' && Math.abs(pinned.cost - pinnedCost) < 0.0005, `exit ${pinned.exit}, cost_usd ${JSON.stringify(pinned.cost)}; ${pinned.stderr.slice(-300)}`)
    },
  },
  'exit-note-effort-refusal': {
    hint: 'per-message effort is dropped for a model only when the provider refuses the field itself (a 400 that names output_config): read noteMessageEffortRefusal in src/models/roads/anthropic/messageEffort.ts and its reader in src/engine/requests/withRetry.ts',
    async prove(check) {
      const NOTE = 'The note for the next session.'
      const WORLDS = [
        { name: 'a 400 about an image', said: "messages.0.content.1.image.source.base64.media_type: Input should be 'image/jpeg', 'image/png', 'image/gif' or 'image/webp'", field: false },
        { name: 'the field refused where it stands', said: 'messages.2.output_config: Extra inputs are not permitted', field: true },
        { name: 'the field refused for the model', said: 'output_config.effort requires a model that supports per-turn effort; this model does not', field: true },
      ]
      type Asked = { messages?: Array<{ role?: string; output_config?: unknown }>; output_config?: { effort?: string }; model?: string }
      const closed = await Promise.all(WORLDS.map(async at => {
        const asks: Array<{ rows: number; beta: boolean; top: string }> = []
        let seq = 0
        const proxy = await provider((request, raw, path) => {
          if (path.endsWith('/count_tokens')) return json({ input_tokens: 10 })
          if (request.method !== 'POST' || !path.endsWith('/v1/messages')) return json({ type: 'error', error: { type: 'not_found_error', message: 'not an address of this stand-in' } }, 404)
          const asked = bodyOf(raw) as Asked
          const note = raw.includes(HANDOFF_ASK_MARK)
          const rows = (asked.messages ?? []).filter(message => message.role === 'system' && message.output_config !== undefined).length
          if (note) asks.push({ rows, beta: String(request.headers.get('anthropic-beta') ?? '').includes('mid-conversation-output-config'), top: String(asked.output_config?.effort ?? '') })
          if (note && (rows > 0 || !at.field)) return json({ type: 'error', error: { type: 'invalid_request_error', message: at.said } }, 400)
          return claude(++seq, asked.model, { type: 'text', text: note ? NOTE : 'ok from the stand-in' })
        })
        const made = world()
        const left = await started(() => withLiveRunner(async host => {
          await host.prompt('say ok')
          await host.waitFor('the outcome row', row => row.type === 'outcome', 60_000)
          host.end()
          return { exit: await host.exited, outcomes: host.rows.filter(row => row.type === 'outcome').length }
        }, { world: made, argv: ['--model', 'claude-opus-5-5'], env: { ...QUIET, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: 'http://api.anthropic.com', HTTP_PROXY: proxy, http_proxy: proxy } }))
        const projects = join(made.env.MERCURY_CONFIG_DIR!, 'projects')
        const notes = (existsSync(projects) ? readdirSync(projects) : []).map(key => join(projects, key, 'lineage', 'ledger.jsonl')).filter(ledger => existsSync(ledger)).flatMap(ledger => readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => (JSON.parse(line) as { handoff?: { text?: string } | null }).handoff?.text))
        return { asks, left, kept: notes.includes(NOTE) }
      }))
      for (const [index, at] of WORLDS.entries()) {
        const { asks, left, kept } = closed[index]!
        const shown = JSON.stringify(asks)
        check(`${at.name}: the session answered and left`, left.exit === 0 && left.outcomes === 1, `exit ${left.exit}; ${left.outcomes} outcome rows`)
        check(`${at.name}: the closing note is asked at low effort beside a session at high`, asks[0]?.rows === 1 && asks[0].beta && asks[0].top === 'high', shown)
        if (at.field) {
          check(`${at.name}: the ask goes out once more without the field and the note is kept`, asks.length === 2 && asks[1]!.rows === 0 && !asks[1]!.beta && kept, shown)
        } else {
          check(`${at.name}: the ask is not sent again without the field, which the provider never refused`, asks.length === 1, shown)
          check(`${at.name}: the session ends without a note`, !kept)
        }
      }
    },
  },
  'advisor-cut-answer': {
    hint: 'a settled model call that ends in an API error is that error, whatever text came before it: read settleAssistantTurn in src/models/roads/callModelRouter.ts and liveAdvisorCall in src/models/advisor/advisorCall.ts',
    async prove(check, say) {
      const QUESTION = 'May I delete the lock file now?'
      const ARRIVED = 'Delete the lock file'
      const REST = ' only after the migration has passed.'
      const ASK_ID = 'toolu_ask_advisor'
      const SEARCH_ID = 'toolu_load_advisor'
      type Told = { type?: string; tool_use_id?: string; content?: unknown }
      const agentReply = (seq: number, block: Parameters<typeof claude>[2]): Response => claude(seq, 'claude-sonnet-5', block)
      const chunk = (delta: unknown, finish: string | null, usage?: unknown): string => sse({ id: 'chat_advisor', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) })
      const drive = async (cut: boolean): Promise<{ exit: number | null; rows: Row[]; advisorAsks: number; told: string; stderr: string }> => {
        const made = world()
        const stored = join(made.env.MERCURY_CONFIG_DIR!, '.mercury.json')
        writeFileSync(stored, JSON.stringify({ ...JSON.parse(readFileSync(stored, 'utf8')), advisor: { enabled: true } }))
        let seq = 0
        let advisorAsks = 0
        let told = ''
        const base = await provider((request, raw, path) => {
          if (request.method === 'GET') return json({ object: 'list', data: [{ id: 'deepseek-flash', object: 'model' }] })
          if (path.endsWith('/count_tokens')) return json({ input_tokens: 10 })
          if (path.endsWith('/chat/completions')) {
            advisorAsks++
            const arrived = chunk({ role: 'assistant', content: ARRIVED }, null)
            return cut ? { cutAfter: arrived } : events(arrived, chunk({ content: REST }, null), chunk({}, 'stop', { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }), 'data: [DONE]\n\n')
          }
          const asked = bodyOf(raw) as { tools?: Array<{ name?: string }>; messages?: Array<{ content?: unknown }> }
          const results = (asked.messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Told[]) : [])).filter(block => block.type === 'tool_result')
          const answer = results.find(block => block.tool_use_id === ASK_ID)
          if (answer !== undefined) {
            told = typeof answer.content === 'string' ? answer.content : JSON.stringify(answer.content)
            return agentReply(++seq, { type: 'text', text: 'done' })
          }
          if (results.some(block => block.tool_use_id === SEARCH_ID)) return agentReply(++seq, { type: 'tool_use', id: ASK_ID, name: 'AskAdvisor', input: { question: QUESTION } })
          if ((asked.tools ?? []).some(tool => tool.name === 'ToolSearch')) return agentReply(++seq, { type: 'tool_use', id: SEARCH_ID, name: 'ToolSearch', input: { query: 'select:AskAdvisor' } })
          return agentReply(++seq, { type: 'text', text: 'ok' })
        })
        const ran = await run('claude-sonnet-5', ['--mode', 'sovereign', '--advise', 'ask the advisor before you go on'], { MERCURY_AUTO_COMPACT: '0', ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: base, DEEPSEEK_API_KEY: 'proof-key', MERCURY_DEEPSEEK_API_BASE: base, MERCURY_ADVISOR_MODEL: 'deepseek-flash' }, { world: made })
        return { exit: ran.exit, rows: ran.rows, advisorAsks, told, stderr: ran.stderr }
      }
      const shown = (rows: Row[]): string => String(rows.find(row => row.type === 'tool_result' && row.call_id === ASK_ID)?.output ?? '')
      const ended = (rows: Row[]): string => String(rows.find(row => row.type === 'outcome')?.status ?? '')
      say("the advisor's provider drops the stream after part of the answer")
      const cut = await drive(true)
      check('the run ends completed', cut.exit === 0 && ended(cut.rows) === 'completed', `exit ${cut.exit}, outcome ${ended(cut.rows)}; ${cut.stderr.slice(-400)}`)
      check('the advisor was asked once', cut.advisorAsks === 1, `asked ${cut.advisorAsks} times`)
      check('the agent is told the advisor did not answer, with the provider\'s failure as the reason', cut.told.startsWith('The advisor did not answer: ') && /stream fault after partial content/.test(cut.told), `the agent was told: ${JSON.stringify(cut.told)}`)
      check('the part that arrived is not handed to the agent as advice', !cut.told.includes(ARRIVED), `the agent was told: ${JSON.stringify(cut.told)}`)
      check('the AskAdvisor row a program reads says the same', shown(cut.rows) === cut.told && cut.told !== '', `the row reads: ${JSON.stringify(shown(cut.rows))}`)
      say("the advisor's provider finishes the answer")
      const whole = await drive(false)
      check('the run ends completed', whole.exit === 0 && ended(whole.rows) === 'completed', `exit ${whole.exit}, outcome ${ended(whole.rows)}; ${whole.stderr.slice(-400)}`)
      check('the whole answer reaches the agent as the advisor\'s reply', whole.told === `${ARRIVED}${REST}` && shown(whole.rows) === whole.told, `the agent was told: ${JSON.stringify(whole.told)}`)
    },
  },
}

const asked = process.argv.slice(2)
const names = Object.keys(CLAIMS).filter(name => asked.length === 0 || asked.includes(name))
let checks = 0
let failures = 0
try {
  const proven = await Promise.all(names.map(async name => {
    const lines: string[] = []
    await CLAIMS[name]!.prove((label, ok, detail = '') => {
      checks++
      if (!ok) failures++
      lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${CLAIMS[name]!.hint}${detail ? ` | ${detail.slice(0, 900)}` : ''}`}`)
    }, line => lines.push(` ${line}`))
    return [name, ...lines].join('\n')
  }))
  console.log(proven.join('\n'))
} finally {
  closeStandInProviders()
}
console.log(`\n${names.length} claims, ${checks} checks, ${failures} failures`)
process.exit(failures === 0 && names.length > 0 ? 0 : 1)
