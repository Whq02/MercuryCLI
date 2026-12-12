#!/usr/bin/env bun
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { builtDist, builtRun as startRun, builtWorld, fixtureCli as startFixtureCli, FIXTURE_MODEL, withFixtureRunner as hostFixtureRunner, withLiveRunner as hostLiveRunner } from '../lib/builtProduct.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK, handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { answerOf } from '../lib/rows.ts'
import { bodyOf, closeStandInProviders, events, json, sse, standInFetch, standInProvider as provider } from '../lib/standInProvider.ts'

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

const builtRun: typeof startRun = (args, opts) => started(() => startRun(args, opts))
const fixtureCli: typeof startFixtureCli = (turns, args, opts) => started(() => startFixtureCli(turns, args, opts))
const withLiveRunner: typeof hostLiveRunner = (use, opts) => started(() => hostLiveRunner(use, opts))
const withFixtureRunner: typeof hostFixtureRunner = (turns, use, opts) => started(() => hostFixtureRunner(turns, use, opts))

async function run(model: string, args: string[], env: Env, opts: { world?: World; timeoutMs?: number } = {}): Promise<Ran> {
  const ran = await builtRun(['run', '--model', model, '--format', 'rows', ...args], { env: { ...QUIET, BROWSER: '/usr/bin/true', ...env }, world: opts.world ?? world(), timeoutMs: opts.timeoutMs })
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

async function listedModels(env: Env): Promise<string> {
  const listed = await fixtureCli([
    { kind: 'tool_use', name: 'Inspect', id: 'list', input: { ref: 'mercury://models' } },
    { kind: 'text', text: 'done' },
  ], ['run', '--model', FIXTURE_MODEL, '--allowed-tools', 'Inspect', '--sovereign', '--format', 'rows', 'list models'], { env })
  const body = listed.api.messageRequests().at(-1)?.body as { messages?: Array<{ content?: Row[] }> } | undefined
  const result = body?.messages?.flatMap(row => Array.isArray(row.content) ? row.content : []).find(row => row.tool_use_id === 'list')
  if (listed.status !== 0 || !result) throw new Error(`missing model list result: ${listed.stderr.slice(-250)}`)
  return JSON.stringify(result.content)
}

async function priced(listed: unknown, model: (id: string) => string, env: (base: string) => Env): Promise<(id: string) => Promise<{ exit: number | null; cost: unknown; stderr: string }>> {
  const base = await provider((request, raw) => (request.method !== 'POST' ? json(listed) : chat(String(bodyOf(raw).model ?? ''), 'done', { prompt_tokens: 2 * MILLION, completion_tokens: MILLION, total_tokens: 3 * MILLION, prompt_tokens_details: { cached_tokens: MILLION } })))
  return async id => {
    const ran = await run(model(id), ['say done'], env(base))
    return { exit: ran.exit, cost: outcomeOf(ran)?.cost_usd, stderr: ran.stderr }
  }
}

const CLAIMS: Record<string, { hint: string; prove: (check: Check, say: (line: string) => void) => Promise<void> }> = {
  'qwen-list-requests': {
    hint: 'only explicit sign-in checks a Coding Plan key with chat; reading the model list never sends a prompt',
    async prove(check) {
      const requests: string[] = []
      const key = 'sk-sp-fixture-plan'
      const base = await provider((request, raw, path) => {
        requests.push(`${request.method} ${path}`)
        if (path.startsWith('/qwencloud-token-plan/')) return json({}, 401)
        if (request.method === 'GET' && path.endsWith('/models')) return json({ data: [{ id: 'qwen3.8-max' }] })
        if (path === '/coding-intl/chat/completions' && bodyOf(raw).max_tokens === 1) return json({})
        return json({}, 404)
      })
      const read = async (apiKey: string, bound?: string) => {
        requests.length = 0
        const words = await listedModels({ MERCURY_QWEN_API_BASE: base, DASHSCOPE_API_KEY: apiKey, ...(bound ? { DASHSCOPE_BASE_URL: `${base}/${bound}` } : {}) })
        check('a model listing reached the stand-in without generation', requests.length > 0 && requests.every(request => request.startsWith('GET ')), requests.join(', '))
        return words
      }
      const unbound = await read(key)
      check('an unbound Coding Plan key names both ways to bind it', unbound.includes('DASHSCOPE_BASE_URL') && unbound.includes('/logins qwen'), unbound.slice(-380))
      const bound = await read(key, 'coding-intl')
      check('a bound Coding Plan shows its models', requests.includes('GET /coding-intl/models') && bound.includes('qwen3.8-max'), requests.join(', '))
      const pay = await read('sk-fixture-standard')
      check('a pay-as-you-go environment key still finds its own list', requests.includes('GET /singapore/models') && pay.includes('qwen3.8-max'), requests.join(', '))
      requests.length = 0
      const login = await builtRun(['auth', 'login', 'qwen', '--key', key], { world: world(), env: { MERCURY_QWEN_API_BASE: base } })
      check('explicit login still verifies the key on the Coding Plan endpoint', login.status === 0 && requests.filter(request => request.startsWith('POST ')).join() === 'POST /coding-intl/chat/completions', `${requests.join(', ')} ${login.stderr.slice(-220)}`)
    },
  },
  'qwen-omni-implicit-cache': {
    hint: 'Singapore International: https://www.alibabacloud.com/help/en/model-studio/qwen3-8-omni-flash and https://www.alibabacloud.com/help/en/model-studio/context-cache (read 2026-12-12): implicit cache creation costs 100% of input, only hits get the discount',
    async prove(check) {
      const model = 'qwen3.8-omni-flash'
      for (const writes of [0, 30_000]) {
        const base = await provider((req, raw) => req.method === 'GET'
          ? json({ data: [{ id: model }] })
          : chat(bodyOf(raw).model, 'done', { prompt_tokens: 100_000, completion_tokens: 100_000, total_tokens: 200_000, prompt_tokens_details: { cached_tokens: 20_000, ...(writes ? { cache_write_tokens: writes } : {}) } }))
        const ran = await run(model, ['report the price'], { DASHSCOPE_API_KEY: 'sk-fixture', MERCURY_QWEN_API_BASE: base, DASHSCOPE_BASE_URL: `${base}/singapore` })
        const outcome = outcomeOf(ran)
        const row = (outcome?.models as Record<string, Row> | undefined)?.[model]
        const expected = (80_000 * 0.15 + 20_000 * 0.016 + 100_000 * 0.47) / MILLION
        check(`Omni Flash prices 80k fresh input, 20k hits and 100k output in full when the stand-in splits out ${writes} fresh tokens as writes`,
          ran.exit === 0 && row?.cache_write_input_tokens === writes && row.cached_input_tokens === 20_000 && typeof row.cost_usd === 'number' && Math.abs(row.cost_usd - expected) < 1e-9 && row.cost_usd === outcome?.cost_usd,
          JSON.stringify({ row, cost: outcome?.cost_usd, stderr: ran.stderr.slice(-150) }))
      }
    },
  },
  'qwen-offered-default': {
    hint: 'the key chooses the highest ranked live Qwen row, never an absent pin, and the plan has its own default',
    async prove(check) {
      const ask = async (ids: string[] | undefined, endpoint: string, thinking = true) => {
        const bodies: Row[] = []
        const base = await provider((req, raw) => {
          if (req.method === 'GET') return ids ? json({ data: ids.map(id => ({ id })) }) : json({}, 503)
          const body = bodyOf(raw)
          bodies.push(body)
          return chat(body.model, 'done', { prompt_tokens: 100_000, completion_tokens: 100_000, total_tokens: 200_000 })
        })
        const ran = await run('qwen', ['name the endpoint model'], { DASHSCOPE_API_KEY: 'sk-fixture', MERCURY_QWEN_API_BASE: base, DASHSCOPE_BASE_URL: `${base}/${endpoint}`, ...(thinking ? {} : { MERCURY_THINKING_BUDGET: '0' }) })
        return { exit: ran.exit, model: bodies[0]?.model, enabled: bodies[0]?.enable_thinking, cost: outcomeOf(ran)?.cost_usd }
      }
      const both = ['qwen3.8-max', 'qwen4-max']
      const max = await ask(both, 'singapore')
      check('a pay-as-you-go list offering both selects Qwen4 Max', max.exit === 0 && max.model === 'qwen4-max' && max.enabled === true, JSON.stringify(max))
      const small = await ask(['qwen4-35b-a3b'], 'singapore')
      check('the only live row beats absent Max pins at the Qwen4 35B price', small.exit === 0 && small.model === 'qwen4-35b-a3b' && typeof small.cost === 'number' && Math.abs(small.cost - 0.042) < 0.000001, JSON.stringify(small))
      const prior = await ask(['qwen3.8-max'], 'singapore', false)
      check('no 4 Max is invented and the thinking switch stays off', prior.model === 'qwen3.8-max' && prior.enabled === false, JSON.stringify(prior))
      for (const endpoint of ['coding-intl', 'qwencloud-token-plan']) {
        const plan = await ask(undefined, endpoint)
        check(`${endpoint}: unread list keeps the plan default`, plan.exit === 0 && plan.model === 'qwen3.8-max', JSON.stringify(plan))
      }
      const empty = await ask([], 'singapore')
      check('a read but empty list never calls the model', empty.model === undefined, JSON.stringify(empty))
    },
  },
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
      const levels: unknown[] = []
      const offered = await provider((req, raw) => {
        if (req.method === 'GET') return json({ data: [{ id: 'deepseek-v4-pro', effort: { supported_levels: ['low'], default_level: 'low' } }] })
        levels.push(bodyOf(raw).reasoning_effort)
        return chat('deepseek-v4-pro', 'done')
      })
      const limited = await run('deepseek-v4-pro', ['--effort', 'max', 'say done'], { DEEPSEEK_API_KEY: 'proof-key-deepseek-not-real', MERCURY_DEEPSEEK_API_BASE: offered })
      check('DeepSeek sends only an effort the account lists, even on a pinned model', limited.exit === 0 && levels.length > 0 && levels.every(level => level === 'low'), JSON.stringify(levels))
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
        if (request.method !== 'POST') return json({ object: 'list', data: [...[DEEPSEEK, KIMI, QWEN].map(id => ({ id, object: 'model', owned_by: 'fireworks', kind: 'HF_BASE_MODEL', supports_chat: true, supports_tools: true, context_length: 262_144 })), { id: 'accounts/fireworks/models/rune' }] })
        const ask = ASKS.find(row => raw.includes(`EFFORT-ASK ${row.model} ${row.asked}.`))
        if (ask !== undefined) sent.set(`${ask.model} ${ask.asked}`, bodyOf(raw).reasoning_effort)
        return chat(bodyOf(raw).model, 'done')
      })
      const page = await listedModels({ FIREWORKS_API_KEY: 'proof-key-fireworks-not-real', MERCURY_FIREWORKS_API_BASE: `${base}/inference/v1` })
      check('the Fireworks picker excludes Rune even from a list without a capability field', page.includes(`fireworks/${DEEPSEEK}`) && !page.includes('accounts/fireworks/models/rune'))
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
      const flash = 0.45
      const sent: string[] = []
      const ROUTED = [
        { id: 'gemini-2.5-pro', to: 'gemini-3.8-flash', since: '2026-12-01', cost: flash, was: (1.25 + 10) / 10 },
        { id: 'gemini-2.5-flash', to: 'gemini-3.5-flash-lite', since: '2026-12-01', cost: (0.3 + 2.5) / 10, was: (0.3 + 2.5) / 10 },
        { id: 'gemini-3.5-flash', to: 'gemini-3.6-flash', since: '2026-10-08', cost: flash, was: 1.05 },
        { id: 'gemini-3.7-flash', to: 'gemini-3.8-flash', since: '2026-10-08', cost: flash, was: flash },
        { id: 'gemini-4-argon', to: 'gemini-4-carbon', since: '2026-12-15', cost: 2.4, was: 2.4 },
      ]
      const base = await provider((request, raw, path) => {
        if (request.method !== 'POST') return json({ models: [...ROUTED.map(row => row.id), 'gemini-3.8-flash', 'gemini-transcribe-1'].map(id => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'] })) })
        if (path.includes('interactions')) {
          sent.push(String(bodyOf(raw).model))
          return events(
            event('step.start', { event_type: 'step.start', index: 0, step: { type: 'model_output', content: [] } }),
            event('step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'done' } }),
            event('step.stop', { event_type: 'step.stop', index: 0 }),
            event('interaction.completed', { event_type: 'interaction.completed', interaction: { id: 'test', model: bodyOf(raw).model, status: 'completed', usage: { total_input_tokens: TOKENS, total_output_tokens: TOKENS } } }),
          )
        }
        const asked = /\/models\/([^/:]+):streamGenerateContent$/.exec(path)?.[1] ?? ''
        sent.push(asked)
        return events(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: `${asked} answers` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: TOKENS, candidatesTokenCount: TOKENS } }))
      })
      const asked = async (model: string, day: number): Promise<{ exit: number | null; cost: unknown; said: string; stderr: string }> => {
        sent.length = 0
        const clock = `Date.now = () => ${day} + Math.floor(performance.now())`
        const ran = await run(model, ['say which model answers'], { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(clock)}`, GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` })
        return { exit: ran.exit, cost: outcomeOf(ran)?.cost_usd, said: ran.rows.filter(row => row.type === 'text' || row.type === 'notice').map(row => String(row.text ?? '')).join('\n'), stderr: ran.stderr }
      }
      for (const row of ROUTED) {
        for (const offset of [-1, 0, 1]) {
          const when = Date.parse(`${row.since}T12:00:00Z`) + offset * 86_400_000
          const ran = await asked(row.id, when)
          const id = offset < 0 ? row.id : row.to
          const rate = offset < 0 ? row.was : row.cost
          const label = `${row.id} on ${new Date(when).toISOString().slice(0, 10)}`
          check(`${label} sends ${id} and costs $${rate.toFixed(3)}`, ran.exit === 0 && sent.length > 0 && sent.every(model => model === id) && typeof ran.cost === 'number' && Math.abs(ran.cost - rate) < 0.0005, `${sent.join(', ')} cost ${ran.cost}; ${ran.stderr.slice(-150)}`)
          check(`${label} tells the person only when Google routes the id`, offset < 0 ? !ran.said.includes('Google routes') : ran.said.includes(`Google routes ${row.id} to ${row.to} since ${row.since}`), ran.said.slice(0, 250))
        }
      }
      const page = await listedModels({ GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` })
      check('generateContent does not turn a transcription model into a chat model', page.includes('gemini-3.8-flash') && !page.includes('gemini-transcribe-1'))
      const direct = await asked('gemini-3.8-flash', Date.parse('2026-12-16T12:00:00Z'))
      check('gemini-3.8-flash named directly carries no such sentence', direct.exit === 0 && !direct.said.includes('Google routes'), direct.said.slice(0, 300))
    },
  },
  'text-append-replay': {
    hint: 'prepareCompatTurn in src/models/roads/openaicompat/chat-call-model/prepare.ts keeps the tool reference boundary before rendering admissions as text',
    async prove(check) {
      const ollama = 'local/qwen3:4b'
      const llama = 'local/json-tools'
      const engine = 'local/managed-tools'
      const other = 'local/xml-tools'
      const thinking = 'local/json-thinking'
      const full = 'local/json-full'
      for (const model of ['deepseek-flash', 'kimi-k3', 'kimi-for-coding', 'deepseek-v4-pro', ollama, llama, engine, other, thinking, full]) {
        const split = model === llama || model === engine
        const cpp = split || model === other || model === thinking || model === full
        const bodies: Array<{ reasoning_effort?: string; tools?: Array<{ function: { name: string } }>; chat_template_kwargs?: { tools?: unknown[] } }> = []
        const deepseek = model.startsWith('deepseek')
        const seen: WireRow[][] = []
        const base = await provider((request, raw, path) => {
          if (model === ollama) {
            const tag = { model: 'qwen3:4b', name: 'qwen3:4b', details: { family: 'qwen3' }, context_length: 32768 }
            if (path === '/api/tags' || path === '/api/ps') return json({ models: [tag] })
            if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], parameters: 'num_ctx 32768' })
            if (path !== '/api/chat') return json({}, 404)
            seen.push(bodyOf(raw).messages as WireRow[])
            const call = { id: 'call_load', function: { name: 'ToolSearch', arguments: { query: 'select:WebFetch' } } }
            return json({ model: tag.model, message: { role: 'assistant', ...(seen.length === 1 ? { content: '', tool_calls: [call] } : { content: 'ANSWERED' }) }, done: true, done_reason: 'stop' })
          }
          if (model === engine && path === '/v1/models') return json({ data: [{ id: 'managed-tools', owned_by: 'mercury', context_length: 32768, separate_tool_template: true, reasoning: { supported_efforts: ['none', 'high'] } }] })
          if (cpp && path === '/health') return json({ status: 'ok' })
          if (cpp && path === '/props') return json({
            build_info: 'b13082-fixture', default_generation_settings: { n_ctx: 32768 },
            chat_template_caps: { supports_tools: true, supports_tool_calls: true },
            chat_template: model !== other ? '<|im_start|>system\n<tools>{% for tool in tools %}{{ tool | tojson }}{% endfor %}</tools>\n<tool_call>\\n{"name": <function-name>, "arguments": <args-json-object>}\\n</tool_call>\n<tool_response>{{ message.content }}</tool_response>' : '<tool_call><function={{ tool.name }}>',
          })
          if (request.method === 'GET' && path.endsWith('/models')) return json({ object: 'list', data: [{ id: cpp ? model.slice(6) : model, object: 'model', owned_by: cpp ? 'llamacpp' : deepseek ? 'deepseek' : 'moonshot', supports_reasoning: true }] })
          if (request.method !== 'POST' || !path.endsWith('/chat/completions')) return json({}, 404)
          const body = bodyOf(raw)
          seen.push(body.messages as WireRow[])
          if (cpp) bodies.push(body)
          if (seen.length > 1) return chat(model, 'ANSWERED')
          const delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'call_load', type: 'function', function: { name: 'ToolSearch', arguments: JSON.stringify({ query: 'select:WebFetch' }) } }] }
          return events(sse({ id: 'step', model, choices: [{ index: 0, delta, finish_reason: null }] }), sse({ id: 'step', model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }), 'data: [DONE]\n\n')
        })
        const server = model === engine ? 'mercury' : cpp ? 'llamacpp' : 'ollama'
        const env: Env = model === ollama || cpp
          ? { MERCURY_LOCAL_PROBE_TARGETS: `${server}=${base}`, ...(cpp && model !== thinking ? { MERCURY_THINKING_BUDGET: '0' } : {}), ...(model === full ? { MERCURY_LOCAL_PROMPT_PROFILE: '0' } : {}) }
          : deepseek ? { DEEPSEEK_API_KEY: 'proof-key-not-real', MERCURY_DEEPSEEK_API_BASE: base } : { MOONSHOT_API_KEY: 'proof-key-not-real', MERCURY_MOONSHOT_API_BASE: `${base}/v1` }
        await withLiveRunner(async runner => {
          for (const turn of [1, 2]) {
            await runner.prompt(`Answer turn ${turn}.`)
            await runner.waitFor(`${model} turn ${turn} ends`, row => row.type === 'outcome' && row.turn === turn, 60_000)
          }
        }, { argv: ['--model', model, '--allowed-tools', 'ToolSearch', 'Read', 'WebFetch'], env })
        const [, before = [], after = []] = seen
        const boundary = before.findIndex(row => row.role === 'user' && row.content === 'Tool loaded.')
        check(`${model} keeps the whole ToolSearch continuation byte for byte at the next user turn`,
          boundary >= 0 && before.some(row => row.tool_call_id === 'call_load') && after.length > before.length && JSON.stringify(before) === JSON.stringify(after.slice(0, before.length)),
          JSON.stringify({ requests: seen.length, boundary, next: after[boundary]?.role, moved: before.findIndex((row, i) => !isDeepStrictEqual(row, after[i])) }))
        if (cpp) {
          const first = bodies[0]?.tools
          const later = bodies.slice(1)
          const effortKept = bodies.every(body => (body.reasoning_effort === 'none') === (model !== thinking))
          const admitted = later.every(body => body.tools?.at(-1)?.function.name === 'WebFetch' && isDeepStrictEqual(body.tools.slice(0, -1), first))
          const rendered = later.every(body => JSON.stringify(body.chat_template_kwargs?.tools) === JSON.stringify(first))
          const delivered = before.some(row => row.tool_call_id === 'call_load' && String(row.content).includes(JSON.stringify(later[0]?.tools?.at(-1))))
          check(`${model} keeps WebFetch in the grammar and ${split ? 'delivers it at ToolSearch without changing the rendered header' : 'keeps the native header outside the tested mode'}`,
            !!first?.length && !first.some(tool => tool.function.name === 'WebFetch') && later.length === 2 && effortKept && admitted && (split ? rendered && delivered : !delivered && later.every(body => body.chat_template_kwargs?.tools === undefined)),
            JSON.stringify({ requests: bodies.length, effortKept, admitted, rendered, delivered }))
        }
      }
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
  'modular-shared-rows': {
    hint: 'the Modular shared endpoint offers its published rows without a catalogue request',
    async prove(check) {
      const page = await listedModels({ MODULAR_API_KEY: 'sk-mod-fixture-not-real', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
      check('the static Modular host includes Muse Glimmer, not a dedicated-only model', page.includes('compat/modular/meta-models/Muse-Glimmer-30B') && !page.includes('compat/modular/moonshotai/Kimi-K3.1-Pro'), page.match(/compat\/modular.{0,180}/)?.[0])
    },
  },
  'huggingface-live-windows': {
    hint: 'a routed model may land on any live provider, so only the smallest reported window is safe for the unqualified id',
    async prove(check) {
      const id = 'fixture/Unpinned'
      let empty = false
      const calls: string[] = []
      const base = await provider((req, raw) => {
        if (req.method === 'GET') return json({ data: empty ? [] : [{ id, providers: [
          { provider: 'one', status: 'live', context_length: 1_048_576, supports_tools: true },
          { provider: 'two', status: 'live', context_length: 262_144, supports_tools: true },
          { provider: 'offline', status: 'staging', context_length: 65_536, supports_tools: true },
        ] }] })
        calls.push(String(bodyOf(raw).model))
        return chat(id, 'done')
      })
      const env = { HF_TOKEN: 'hf_fixture', MERCURY_HUGGINGFACE_API_BASE: `${base}/v1` }
      const page = await listedModels(env)
      check('the router offers a new model at the smallest live context', /fixture\/Unpinned[^\\]*262k window/.test(page), page.match(/fixture\/Unpinned.{0,125}/)?.[0])
      const ran = await run(`huggingface/${id}`, ['say done'], env)
      check('an unknown router model runs without an invented charge', ran.exit === 0 && calls[0] === id && outcomeOf(ran)?.cost_usd === undefined, JSON.stringify({ calls, cost: outcomeOf(ran)?.cost_usd }))
      empty = true
      const blank = await listedModels(env)
      check('a successfully read empty router list never offers the dated fallback', blank.includes('no model row') && !blank.includes('huggingface/moonshotai/Kimi-K3'), blank.slice(0, 290))
      const missing = await run('huggingface/moonshotai/Kimi-K3', ['say done'], env)
      check('an empty router list prevents a known model request', missing.exit !== 0 && calls.length === 1, JSON.stringify(calls))
    },
  },
  'cerebras-inkling': {
    hint: 'Inkling 2 Small accepts named efforts on Cerebras and reports a price even if a public list gives zero placeholders',
    async prove(check) {
      const sent: Row[] = []
      const id = 'inkling-2-small'
      const base = await provider((request, raw) => {
        if (request.method === 'GET') return json({ data: [{ id, limits: { max_context_length: 65_536, max_completion_tokens: 32_768 }, pricing: { prompt: '0', completion: '0' } }] })
        sent.push(bodyOf(raw))
        return chat(id, 'done', { prompt_tokens: 10_000, completion_tokens: 10_000 })
      })
      const env = { CEREBRAS_API_KEY: 'proof-key-cerebras-not-real', MERCURY_CEREBRAS_API_BASE: `${base}/v1` }
      const page = await listedModels(env)
      check('a lower Cerebras account limit wins over the Developer window', /inkling-2-small[^\\]*66k window/.test(page), page.match(/inkling-2-small.{0,130}/)?.[0])
      const ran = await run(`cerebras/${id}`, ['--effort', 'max', 'say done'], env)
      const cost = outcomeOf(ran)?.cost_usd
      check('Inkling sends max and 10k in and out cost $0.0169 at Developer rates', ran.exit === 0 && sent[0]?.reasoning_effort === 'max' && typeof cost === 'number' && Math.abs(cost - 0.0169) < 0.000001, JSON.stringify({ effort: sent[0]?.reasoning_effort, cost }))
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
        { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-spot', fresh: 0.2, cached: 0.004, out: 0.8 },
        { id: 'ricursive-ai/Ripple-65B-Preview', fresh: 0.2, cached: 0.02, out: 0.6 },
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
  'note-effort-refusal': {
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
        const left = await withLiveRunner(async host => {
          await host.prompt('say ok')
          await host.waitFor('the outcome of turn 1', row => row.type === 'outcome' && row.turn === 1, 60_000)
          await host.prompt('/handoff')
          await host.waitFor('the outcome of turn 2', row => row.type === 'outcome' && row.turn === 2, 60_000)
          host.end()
          return { exit: await host.exited, outcomes: host.rows.filter(row => row.type === 'outcome').length }
        }, { world: made, argv: ['--model', 'claude-opus-5-5'], env: { ...QUIET, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: 'http://api.anthropic.com', HTTP_PROXY: proxy, http_proxy: proxy } })
        const projects = join(made.env.MERCURY_CONFIG_DIR!, 'projects')
        const notes = (existsSync(projects) ? readdirSync(projects) : []).map(key => join(projects, key, 'lineage', 'ledger.jsonl')).filter(ledger => existsSync(ledger)).flatMap(ledger => readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => (JSON.parse(line) as { handoff?: { text?: string } | null }).handoff?.text))
        return { asks, left, kept: notes.includes(NOTE) }
      }))
      for (const [index, at] of WORLDS.entries()) {
        const { asks, left, kept } = closed[index]!
        const shown = JSON.stringify(asks)
        check(`${at.name}: the session answered, was asked for its note by /handoff and left`, left.exit === 0 && left.outcomes === 2, `exit ${left.exit}; ${left.outcomes} outcome rows`)
        check(`${at.name}: the note is asked at low effort beside a session at high`, asks[0]?.rows === 1 && asks[0].beta && asks[0].top === 'high', shown)
        if (at.field) {
          check(`${at.name}: the ask goes out once more without the field and the note is kept`, asks.length === 2 && asks[1]!.rows === 0 && !asks[1]!.beta && kept, shown)
        } else {
          check(`${at.name}: the ask is not sent again without the field, which the provider never refused`, asks.length === 1, shown)
          check(`${at.name}: no note is kept`, !kept)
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
  'gpt-pin-effort-wire': {
    hint: 'a key-road GPT model whose /v1/models row states no reasoning levels takes its effort words and default from its pin in src/models/facts/pins/gptPins.ts (gpt-5.2: none…xhigh, default none, per developers.openai.com/api/docs/models/gpt-5.2), applied by rowAsWireServes in src/models/roads/openai/openaiCatalogue.ts; rebuild with bun run build.ts after a change',
    async prove(check) {
      const astra = 'gpt-6.3-astra'
      type Body = { model?: string; reasoning?: { effort?: string }; prompt_cache_key?: string; tools?: unknown[]; instructions?: string; input?: Array<{ role?: string; content?: Array<{ text?: string; prompt_cache_breakpoint?: { mode?: string } }> }> }
      const bodies: Body[] = []
      const base = await standInFetch(async (req: Request) => {
        const path = new URL(req.url).pathname
        if (req.method !== 'POST') return path.endsWith('/v1/models') ? Response.json({ object: 'list', data: ['gpt-5.2', astra].map(id => ({ id, object: 'model', created: 1765411200, owned_by: 'system' })) }) : Response.json({}, { status: 404 })
        const body = await req.json() as Body
        bodies.push(body)
        const crew = path.startsWith('/crew/')
        const usage = body.model === astra && !crew
          ? { input_tokens: path.startsWith('/zen/') ? 272_001 : 272_000, input_tokens_details: { cached_tokens: 100_000, cache_write_tokens: 50_000 }, output_tokens: 1_000 }
          : { input_tokens: 20, output_tokens: 3 }
        const events = [
          { type: 'response.created', response: { id: randomUUID(), model: body.model } },
          ...(crew ? [{ type: 'response.output_item.done', item: { type: 'web_search_call', id: 'ws1', action: { type: 'search' }, status: 'completed' } }] : []),
          { type: 'response.output_text.delta', delta: 'ANSWERED' },
          { type: 'response.completed', response: { usage, service_tier: crew ? 'fast' : 'default' } },
        ]
        return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      })

      async function sent(effort?: string): Promise<{ status: number | null; reasoning: unknown }> {
        const before = bodies.length
        const answer = await builtRun(['run', '--model', 'gpt-5.2', '--allowed-tools', 'Glob', '--sovereign', '--format', 'rows', ...(effort === undefined ? [] : ['--effort', effort]), 'GPT-PIN-EFFORT-ASK'], {
          env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/v1` },
          timeoutMs: 60_000,
        })
        return { status: answer.status, reasoning: bodies.slice(before).at(-1)?.reasoning }
      }
      const standing = await sent()
      check('gpt-5.2 with no effort asked sends its page default, none', standing.status === 0 && (standing.reasoning as Body['reasoning'])?.effort === 'none', JSON.stringify(standing))
      const high = await sent('high')
      check('gpt-5.2 asked for high effort sends high', high.status === 0 && (high.reasoning as Body['reasoning'])?.effort === 'high', JSON.stringify(high))
      const max = await sent('max')
      check('gpt-5.2 asked for max, which its page does not list, sends its highest, xhigh', max.status === 0 && (max.reasoning as Body['reasoning'])?.effort === 'xhigh', JSON.stringify(max))
      for (const zen of [false, true]) {
        const model = zen ? `zen/${astra}` : astra
        const ran = await run(model, ['--effort', 'max', 'GPT-PIN-EFFORT-ASK'], zen
          ? { OPENCODE_API_KEY: 'proof-key-zen-not-real', MERCURY_ZEN_API_BASE: `${base}/zen/v1` }
          : { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/v1` })
        const sent = bodies.at(-1)
        const cost = outcomeOf(ran)?.cost_usd
        const expected = (zen ? 122_001 * 16 + 100_000 * 0.8 + 50_000 * 20 + 1_000 * 60 : 122_000 * 8 + 100_000 * 0.4 + 50_000 * 10 + 1_000 * 40) / MILLION
        const detail = JSON.stringify({ exit: ran.exit, model: sent?.model, effort: sent?.reasoning?.effort, cost, expected, error: ran.stderr.slice(-180) })
        if (zen) {
          const [head, facts] = sent?.input ?? []
          check('Zen puts Astra rules before the private session reminder and the exact user ask, without imposing a cache lifetime',
            sent?.instructions === undefined && head?.role === 'developer' && Boolean(head.content?.[0]?.text) && !JSON.stringify(head).includes('Scratchpad directory:') &&
            facts?.role === 'user' && JSON.stringify(facts).includes('Scratchpad directory:') && JSON.stringify(sent?.input?.slice(2) ?? []).includes('GPT-PIN-EFFORT-ASK') &&
            !JSON.stringify(sent ?? {}).includes('prompt_cache_'), JSON.stringify({ roles: sent?.input?.map(item => item.role), instructions: Boolean(sent?.instructions) }))
        }
        check(`${model} sends max even when the list names no efforts`, ran.exit === 0 && sent?.model === astra && sent.reasoning?.effort === 'max', detail)
        check(`${model} prices fresh, cached, written and output tokens at ${zen ? '272,001' : '272,000'} input tokens`, typeof cost === 'number' && Math.abs(cost - expected) < 1e-9, detail)
      }
      const parent = 'Ask two identical workers for independent answers.'
      const before = bodies.length
      const child = (n: number): ScriptedTurn => ({ kind: 'tool_use', name: 'Crewmate', id: `astra-child-${n}`, input: { description: `child ${n}`, prompt: `ASTRA-CHILD-${n}`, model: astra }, whenSaid: parent })
      const result = await withFixtureRunner([child(1), child(2), { kind: 'text', text: 'PARENT-DONE', whenSaid: parent }], async runner => {
        await runner.prompt(parent)
        const outcome = await runner.waitFor('the parent receives the results', row => row.type === 'outcome', 60_000)
        const facts = await runner.request('session/facts', {}) as { work?: Array<{ model?: string; cost_usd?: number }> }
        const prices = facts.work?.filter(row => row.model === astra).map(row => row.cost_usd) ?? []
        const each = (20 * 16 + 3 * 80) / MILLION + 0.01
        check('each Astra crew row counts the reported Fast tokens and one provider search exactly once', prices.length === 2 && prices.every(price => typeof price === 'number' && Math.abs(price - each) < 1e-9), JSON.stringify({ prices, each }))
        return { status: outcome.status === 'completed' ? 0 : 1, stderr: runner.stderr() }
      }, { argv: ['--allowed-tools', 'Crewmate', '--sovereign'], env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/crew/v1` } })
      const [a, b] = [1, 2].map(n => bodies.slice(before).find(body => JSON.stringify(body.input).includes(`ASTRA-CHILD-${n}`)))
      const prefix = a?.input?.[0]
      const detail = JSON.stringify({ exit: result.status, sent: bodies.length - before, keys: [a?.prompt_cache_key, b?.prompt_cache_key], marked: prefix?.content?.[0]?.prompt_cache_breakpoint, toolsEqual: isDeepStrictEqual(a?.tools, b?.tools), headEqual: isDeepStrictEqual(prefix, b?.input?.[0]), error: result.stderr.slice(-200) })
      check('two Astra crewmates share the prompt cache key, tools and explicitly marked developer rules but not the scratchpad',
        result.status === 0 && typeof a?.prompt_cache_key === 'string' && a.prompt_cache_key === b?.prompt_cache_key &&
        Boolean(a.tools?.length) && isDeepStrictEqual(a.tools, b.tools) && prefix?.role === 'developer' && prefix.content?.[0]?.prompt_cache_breakpoint?.mode === 'explicit' &&
        isDeepStrictEqual(prefix, b.input?.[0]) && !JSON.stringify(prefix).includes('Scratchpad directory:') &&
        [a, b].every(body => JSON.stringify(body.input?.[1] ?? '').includes('Scratchpad directory:')) && !isDeepStrictEqual(a.input?.[1], b.input?.[1]), detail)
    },
  },
  'kimi-key-and-plan': {
    hint: 'the key and Coding Plan have distinct defaults, limits and retirement dates',
    async prove(check) {
      const sent: string[] = []
      const base = await provider((request, raw, path) => {
        if (request.method === 'GET') return path.startsWith('/code/')
          ? json({ data: [{ id: 'k3', context_length: 128_000 }] })
          : json({ data: [{ id: 'kimi-k3' }, { id: 'kimi-k3.1-pro' }] })
        const model = String(bodyOf(raw).model)
        sent.push(model)
        return chat(model, 'done')
      })
      const key = { MOONSHOT_API_KEY: 'proof-key-moonshot-not-real', MERCURY_MOONSHOT_API_BASE: `${base}/api` }
      await run('kimi', ['say done'], key)
      const older = await run('kimi-k3', ['say done'], key)
      check('Kimi prefers 3.1 Pro on a key without changing an explicit K3', sent.join() === 'kimi-k3.1-pro,kimi-k3' && !older.stdout.includes('2026-12-18'), sent.join())
      const made = world()
      const config = made.env.MERCURY_CONFIG_DIR!
      writeFileSync(join(config, '.sign-ins.json'), JSON.stringify({ version: 1, signIns: { moonshot: { kind: 'oauth', at: Date.now() } } }))
      writeFileSync(join(config, '.moonshot-auth.json'), JSON.stringify({ version: 1, region: 'global', tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accessTokenExpiresAtMs: Date.now() + 86_400_000 } }), { mode: 0o600 })
      const env = { MERCURY_MOONSHOT_CODING_BASE: `${base}/code` }
      const page = await listedModels({ ...env, MERCURY_CONFIG_DIR: config })
      check('the smaller window the Coding Plan offers wins', /  k3  K3[^\\]*128k window/.test(page), page.match(/  k3  K3.{0,110}/)?.[0])
      const code = await run('kimi-k3', ['say done'], env, { world: made })
      check('the Code K3 row still runs under its own id and names its retirement date', code.exit === 0 && sent.at(-1) === 'k3' && code.rows.some(row => String(row.text).includes('2026-12-18')), sent.join())
    },
  },
  'kimi-for-coding-effort': {
    hint: 'the levels kimi-for-coding takes are pinned in src/models/facts/pins/kimiPins.ts and put on the wire by buildMoonshotExtras in src/models/roads/openaicompat/compatWire.ts',
    async prove(check) {
      type Body = { model?: string; reasoning_effort?: unknown }
      const seen: Body[] = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const base = await standInFetch(async (request: Request) => {
        if (request.method !== 'POST') return Response.json({ object: 'list', data: [{ id: 'kimi-for-coding', object: 'model', created: 1_790_000_000, owned_by: 'moonshot', context_length: 1_048_576, supports_reasoning: true }] })
        const body = (await request.json()) as Body
        seen.push(body)
        return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
      })

      const efforts = ['max', 'medium']
      const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'kimi-for-coding', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
        env: { MOONSHOT_API_KEY: 'proof-key-moonshot-not-real', MERCURY_MOONSHOT_API_BASE: `${base}/v1` },
        timeoutMs: 60_000,
      })))
      for (const [index, run] of runs.entries()) check(`the run on kimi-for-coding at ${efforts[index]} ends`, run.status === 0, run.stderr)
      const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
      check('kimi-for-coding is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
      check('kimi-for-coding, which takes low, high and max, is sent high for medium, as Kimi maps it', sent('medium')?.reasoning_effort === 'high', JSON.stringify(sent('medium')?.reasoning_effort))
    },
  },
  'minimax-m4-effort': {
    hint: 'MiniMax-M4\'s thinking dial and effort levels are pinned in src/models/facts/pins/minimaxPins.ts and put on the wire by buildMinimaxExtras in src/models/roads/minimax/minimaxCallModel.ts',
    async prove(check) {
      type Body = { model?: string; reasoning_effort?: unknown; thinking?: unknown }
      const seen: Body[] = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const base = await standInFetch(async (request: Request) => {
        if (request.method !== 'POST') return Response.json({ object: 'list', data: [{ id: 'MiniMax-M4', object: 'model', created: 1_790_000_000, owned_by: 'minimax' }] })
        const body = (await request.json()) as Body
        seen.push(body)
        return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
      })

      const efforts = ['max', 'medium']
      const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'MiniMax-M4', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
        env: { MINIMAX_API_KEY: 'proof-key-minimax-not-real', MERCURY_MINIMAX_API_BASE: `${base}/v1` },
        timeoutMs: 60_000,
      })))
      for (const [index, run] of runs.entries()) check(`the run on MiniMax-M4 at ${efforts[index]} ends`, run.status === 0, run.stderr)
      const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
      check('MiniMax-M4 is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
      check('MiniMax-M4, which takes low to max, is sent medium as asked', sent('medium')?.reasoning_effort === 'medium', JSON.stringify(sent('medium')?.reasoning_effort))
      check('no MiniMax-M4 request asks to turn thinking off, which it refuses', seen.length === efforts.length && seen.every(body => JSON.stringify(body.thinking ?? null) !== JSON.stringify({ type: 'disabled' })), JSON.stringify(seen.map(body => body.thinking)))
    },
  },
  'grok-knowledge': {
    hint: 'the model-specific knowledge line is part of the environment shown to the selected Grok model',
    async prove(check) {
      const id = 'grok-4.7'
      let system = ''
      const base = await provider((request, raw) => {
        if (request.method !== 'POST') return json({ data: [{ id }] })
        const messages = bodyOf(raw).messages as WireRow[]
        system = String(messages.find(row => row.role === 'system')?.content ?? '')
        return chat(id, 'done')
      })
      const ran = await run(id, ['say done'], { XAI_API_KEY: 'proof-key-xai-not-real', MERCURY_XAI_API_BASE: `${base}/v1` })
      check('Grok 4.7 knows its published knowledge month', ran.exit === 0 && system.includes('Knowledge cutoff for this model: May 2026.'), `exit ${ran.exit}, system ${system.length}`)
    },
  },
  'zai-glm-5-4-wire': {
    hint: 'GLM-5.4\'s effort levels and its thinking lock are pinned in src/models/facts/pins/glmPins.ts and put on the wire by zaiCallModel in src/models/roads/zai/zaiCallModel.ts',
    async prove(check) {
      type Body = { model?: string; reasoning_effort?: unknown; thinking?: { type?: unknown } }
      const seen: Body[] = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const base = await standInFetch(async (request: Request) => {
        if (request.method !== 'POST') return Response.json({ object: 'list', data: ['glm-5.4', 'glm-5.3-flashx-legal'].map(id => ({ id, object: 'model', owned_by: 'z-ai' })) })
        const body = (await request.json()) as Body
        seen.push(body)
        return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
      })

      const efforts = ['max', 'medium']
      const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'glm-5.4', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
        env: { ZAI_API_KEY: 'proof-key-zai-not-real', MERCURY_ZAI_API_BASE: `${base}/api/paas/v4`, MERCURY_ZAI_CODING_API_BASE: `${base}/api/coding/paas/v4` },
        timeoutMs: 60_000,
      })))
      for (const [index, run] of runs.entries()) check(`the run on GLM-5.4 at ${efforts[index]} ends`, run.status === 0, run.stderr)
      const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
      check('GLM-5.4 is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
      check('GLM-5.4, which takes low, high and max, is sent low for medium', sent('medium')?.reasoning_effort === 'low', JSON.stringify(sent('medium')?.reasoning_effort))
      check('every GLM-5.4 request has thinking enabled, the only type it takes', seen.length === efforts.length && seen.every(body => body.thinking?.type === 'enabled'), JSON.stringify(seen.map(body => body.thinking)))
      const legal = await run('glm-5.3-flashx-legal', ['--effort', 'max', 'check the document'], {
        ZAI_API_KEY: 'proof-key-zai-not-real', MERCURY_ZAI_API_BASE: `${base}/api/paas/v4`, MERCURY_ZAI_CODING_API_BASE: `${base}/api/coding/paas/v4`, MERCURY_THINKING_BUDGET: '0',
      })
      const locked = seen.find(body => body.model === 'glm-5.3-flashx-legal')
      check('GLM Legal keeps thinking on at the selected effort', legal.exit === 0 && locked?.thinking?.type === 'enabled' && locked.reasoning_effort === 'max', JSON.stringify({ thinking: locked?.thinking, effort: locked?.reasoning_effort }))
    },
  },
  'mistral-effort-levels': {
    hint: 'a typed Mistral id is matched only against its own road in matchReachableModelName in src/models/catalogue/modelNameRoad.ts, and the reasoning_effort sent is chosen by buildMistralExtras in src/models/roads/mistral/mistralCallModel.ts from the levels in the model\'s pin in src/models/facts/pins/mistralPins.ts',
    async prove(check) {
      type Body = { model?: string; reasoning_effort?: unknown }
      const seen: Body[] = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const base = await standInFetch(async (request: Request) => {
        if (request.method !== 'POST') return Response.json({ object: 'list', data: ['zai-glm-5-4', 'zai-glm-5-3', 'mistral-large-4', 'mistral-small-2603'].map(id => ({ id, object: 'model', created: 1_780_000_000, max_context_length: 1_000_000, capabilities: { completion_chat: true, function_calling: true, reasoning: true, vision: true } })) })
        const body = (await request.json()) as Body
        seen.push(body)
        const usage = JSON.stringify(body).includes(ask('zai-glm-5-4', 'max'))
          ? { prompt_tokens: 1_000_000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 1_000_000 } }
          : { prompt_tokens: 0, completion_tokens: 0 }
        return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }])
      })

      const cliAsks: Array<[string, string]> = [['zai-glm-5-4', 'max'], ['zai-glm-5-3', 'max']]
      const effortAsks: Array<[string, string]> = [['zai-glm-5-4', 'medium'], ['mistral-large-4', 'max'], ['mistral-small-2603', 'medium']]
      const ask = (model: string, effort: string): string => `Say done on ${model} at ${effort}.`
      const env = { MISTRAL_API_KEY: 'proof-key-mistral-not-real', MERCURY_MISTRAL_API_BASE: `${base}/v1`, MERCURY_TOOL_SEARCH: 'off' }
      const cliRuns = []
      for (const [model, effort] of cliAsks) {
        const run = await builtRun(['run', '--model', model, '--effort', effort, '--format', 'rows', ask(model, effort)], { env, timeoutMs: 60_000 })
        cliRuns.push(run)
        check(`the run on ${model} at ${effort} ends`, run.status === 0, run.stdout.slice(-400) + run.stderr)
      }
      const effortOutcomes = await withLiveRunner(
        async runner => {
          const results: Array<{ status?: string }> = []
          for (const [index, [model, effort]] of effortAsks.entries()) {
            if (index > 0) {
              await runner.request('session/set_model', { model })
              await runner.request('session/set_effort', { effort })
            }
            await runner.prompt(ask(model, effort))
            results.push((await runner.waitFor(`turn ${index + 1} on ${model} at ${effort} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string })
          }
          return results
        },
        { argv: ['--model', effortAsks[0]![0], '--effort', effortAsks[0]![1]], env },
      )
      for (const [index, outcome] of effortOutcomes.entries()) check(`the run on ${effortAsks[index]!.join(' at ')} ends`, outcome.status === 'completed', JSON.stringify(outcome))
      const body = (model: string, effort: string): Body | undefined => seen.find(sent => JSON.stringify(sent).includes(ask(model, effort)))
      for (const model of ['zai-glm-5-4', 'zai-glm-5-3']) check(`Mistral's ${model}, typed as its id, reaches Mistral under that id, not Z.ai's GLM`, body(model, 'max')?.model === model, JSON.stringify(body(model, 'max')?.model))
      check('GLM-5.4 on Mistral is sent max when max is asked, a level it takes', body('zai-glm-5-4', 'max')?.reasoning_effort === 'max', JSON.stringify(body('zai-glm-5-4', 'max')?.reasoning_effort))
      check('GLM-5.4 on Mistral, which takes low, high and max, is sent low for medium, the nearest level below', body('zai-glm-5-4', 'medium')?.reasoning_effort === 'low', JSON.stringify(body('zai-glm-5-4', 'medium')?.reasoning_effort))
      check('Mistral Large 4, which takes low, medium and high, is sent high for max', body('mistral-large-4', 'max')?.reasoning_effort === 'high', JSON.stringify(body('mistral-large-4', 'max')?.reasoning_effort))
      check('Mistral Small 4, which takes none and high, is sent high for medium', body('mistral-small-2603', 'medium')?.reasoning_effort === 'high', JSON.stringify(body('mistral-small-2603', 'medium')?.reasoning_effort))
      const outcome = (cliRuns[0]?.stdout ?? '').split('\n').filter(line => line.includes('"type":"outcome"')).map(line => JSON.parse(line) as { cost_usd?: number }).at(-1)
      check('a million cached input tokens on GLM-5.4 cost Mistral\'s $0.14, not Z.ai\'s $0.26', outcome?.cost_usd !== undefined && Math.abs(outcome.cost_usd - 0.14) < 1e-9, JSON.stringify(outcome?.cost_usd))
      const retiring = 'codestral-2508'
      const served: string[] = []
      const retiringBase = await provider((request, raw) => {
        if (request.method !== 'POST') return json({ data: [{ id: retiring, aliases: ['codestral-latest'], deprecation: '2026-11-30', capabilities: { completion_chat: true } }] })
        served.push(String(bodyOf(raw).model))
        return chat(retiring, 'done')
      })
      const stillListed = await run('mistral', ['say done'], { MISTRAL_API_KEY: 'proof-key-mistral-not-real', MERCURY_MISTRAL_API_BASE: `${retiringBase}/v1` })
      check('a deprecated Mistral chat id still listed is served with its retirement date', stillListed.exit === 0 && served[0] === retiring && stillListed.rows.some(row => String(row.text).includes('2026-12-31')), JSON.stringify(served))
    },
  },
  'openai-cache-retention': {
    hint: 'the OpenAI Responses request is built by buildOpenaiResponsesRequest in src/models/roads/openai/responsesBridge.ts, called from src/models/roads/openai/call-model/prepareTurn.ts; Mercury sends neither prompt_cache_retention nor prompt_cache_options, so on GPT-5.5 and earlier the organization\'s own default applies: "Organizations _without_ Zero Data Retention enabled default to `24h`. Organizations _with_ Zero Data Retention enabled default to `in_memory`." (https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-09)); on GPT-5.6 and later the lifetime is the 30-minute default, or the ttl openaiSystemText.ts puts on the prefix breakpoint when routing.openai.promptCacheTtl is 12h',
    async prove(check) {
      const MODELS = ['gpt-5.5', 'gpt-5.5-pro', 'gpt-5.4', 'gpt-5.2', 'gpt-4.1', 'gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.3-astra']
      type Body = { model?: string; prompt_cache_retention?: unknown; prompt_cache_options?: unknown; instructions?: string; input?: Array<{ role?: string; content?: Array<{ text?: string }> }> }
      const seen: Body[] = []
      const base = await standInFetch(async (request: Request) => {
        if (request.method === 'GET') return Response.json({ data: MODELS.map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 200_000 })) })
        const raw = await request.text()
        const body = JSON.parse(raw) as Body
        if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no note in this fixture' } }, { status: 400 })
        seen.push(body)
        const events = [{ type: 'response.created', response: { id: randomUUID(), model: body.model } }, { type: 'response.output_text.delta', delta: 'complete' }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 3, input_tokens_details: { cached_tokens: 10 } } } }]
        return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      })
      const outcomes = await withLiveRunner(
        async runner => {
          const statuses: Array<string | undefined> = []
          for (const [index, model] of MODELS.entries()) {
            if (index > 0) await runner.request('session/set_model', { model })
            await runner.prompt(`Answer complete, turn ${index + 1}.`)
            statuses.push(((await runner.waitFor(`turn ${index + 1} on ${model} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string }).status)
          }
          return statuses
        },
        { argv: ['--model', MODELS[0]!], env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/v1` } },
      )
      check(`a turn on each of ${MODELS.join(', ')} with an API key completes`, outcomes.length === MODELS.length && outcomes.every(status => status === 'completed'), JSON.stringify(outcomes))
      check('every model was asked', MODELS.every(model => seen.some(body => body.model === model)), JSON.stringify(seen.map(body => body.model)))
      for (const [model, date] of [['gpt-6.3-astra', 'May 18, 2026'], ['gpt-6-sol', 'April 20, 2026'], ['gpt-5.2', 'August 31, 2025']] as const) {
        const body = seen.find(row => row.model === model)
        const rules = model === 'gpt-5.2' ? body?.instructions : body?.input?.[0]?.content?.[0]?.text
        const line = rules?.split('\n').find(text => text.trim().startsWith('- Knowledge cutoff for this model:'))
        check(`${model} states its published knowledge cutoff in the environment`, line?.trim() === `- Knowledge cutoff for this model: ${date}.`, JSON.stringify({ line, date }))
      }
      const carried = seen.filter(body => body.prompt_cache_retention !== undefined || body.prompt_cache_options !== undefined)
      check('no request carries prompt_cache_retention or prompt_cache_options', carried.length === 0, JSON.stringify(carried.map(body => [body.model, body.prompt_cache_retention ?? null, body.prompt_cache_options ?? null])))
    },
  },
  'openrouter-cache-policy': {
    hint: 'the cache_control breakpoints per model family are placed by openrouterChatCache and openrouterResponsesCache in src/models/roads/openrouter/openrouterCache.ts; the Responses body is built in src/models/roads/openrouter/openrouterResponsesTransport.ts',
    async prove(check) {
      const MODELS = ['anthropic/claude-fable-5-1', 'qwen/qwen3-coder-plus', 'deepseek/deepseek-v3.2', 'qwen/qwen3.5-plus-02-15', 'google/gemini-4-argon-high', 'openai/gpt-6-astra', 'openai/gpt-6.3-astra']
      type Part = { type?: string; text?: string; cache_control?: unknown; prompt_cache_breakpoint?: { mode?: string } }
      type Body = { model: string; messages?: Array<{ role: string; content: string | Part[] }>; tools?: Array<{ type?: string; name?: string; cache_control?: unknown }>; input?: { role: string; content?: Part[] }[]; instructions?: unknown; cache_control?: unknown }
      const seen: Array<{ path: string; body: Body }> = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const base = await standInFetch(async (request: Request) => {
        const path = new URL(request.url).pathname
        if (request.method !== 'POST') return Response.json({ data: MODELS.map(id => ({ id, name: id, context_length: 200_000, supported_parameters: ['tools', 'tool_choice', 'reasoning'], architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002' }, top_provider: { max_completion_tokens: 32_000 } })) })
        const body = (await request.json()) as Body
        seen.push({ path, body })
        const last = JSON.stringify(body.input?.at(-1) ?? '')
        if (path.endsWith('/responses') && last.includes('REFUSAL-CHECK')) {
          const refusal = 'The provider declined.'
          return sse([
            { type: 'response.created', response: { id: 'declined', model: body.model } },
            ...(last.includes('ITEM-ONLY') ? [] : [{ type: 'response.refusal.delta', delta: last.includes('PARTIAL') ? 'The provider ' : refusal }]),
            { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal }] } },
            { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 1 } } },
          ])
        }
        if (path.endsWith('/responses')) return sse([
          { type: 'response.created', response: { id: 'fixture', model: body.model } },
          { type: 'response.reasoning_text.delta', item_id: 'r1', delta: 'ONE-THOUGHT' },
          { type: 'response.output_item.done', item: { type: 'reasoning', id: 'r1', content: [{ type: 'reasoning_text', text: 'ONE-THOUGHT' }], summary: [] } },
          { type: 'response.output_text.delta', delta: 'done' },
          { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 1 } } },
        ])
        return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 1 } }])
      })

      const askOf = (model: string, road: 'chat' | 'responses'): string => `Say done on the ${road} road for ${model}.`
      const session = (road: 'chat' | 'responses') =>
        withLiveRunner(
          async runner => {
            const outcomes: Array<{ status?: string }> = []
            for (const [index, model] of MODELS.entries()) {
              if (index > 0) await runner.request('session/set_model', { model: `openrouter/${model}` })
              await runner.prompt(askOf(model, road))
              outcomes.push((await runner.waitFor(`turn ${index + 1} on the ${road} road ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string })
              if (road === 'responses' && model === 'openai/gpt-6.3-astra') {
                const thought = runner.rows.filter(row => row.turn === index + 1 && row.type === 'reasoning').map(row => row.text).join('')
                check('a gateway reasoning delta and its final item reach the turn once', thought === 'ONE-THOUGHT', JSON.stringify(thought))
              }
            }
            if (road === 'responses') {
              for (const [i, form] of ['ITEM-ONLY', 'WITH-DELTA', 'PARTIAL'].entries()) {
                const turn = MODELS.length + i + 1
                await runner.prompt(`REFUSAL-CHECK ${form}`)
                await runner.waitFor(`refusal ${form}`, row => row.type === 'outcome' && row.turn === turn, 60_000)
                const rows = runner.rows.filter(row => row.turn === turn)
                const text = rows.filter(row => row.type === 'text').map(row => row.text).join('')
                const stop = rows.find(row => row.type === 'step')?.stop
                check(`gateway ${form}: the refusal is identified and displayed once`, text === 'The provider declined.' && stop === 'refusal', JSON.stringify({ text, stop }))
              }
            }
            return outcomes
          },
          { argv: ['--model', `openrouter/${MODELS[0]}`], env: { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base}/api/v1`, ...(road === 'chat' ? { MERCURY_TOOL_SEARCH: 'off' } : {}) } },
        )
      const marked = (parts: string | Part[]): boolean => Array.isArray(parts) && parts.some(part => part.cache_control !== undefined)
      const textOf = (parts: string | Part[]): string => (typeof parts === 'string' ? parts : parts.map(part => part.text ?? '').join(''))
      const [chatTurns, responsesTurns] = await Promise.all([session('chat'), session('responses')])
      for (const [index, model] of MODELS.entries()) {
        check(`the chat turn on ${model} completes`, chatTurns[index]?.status === 'completed', JSON.stringify(chatTurns[index]))
        check(`the Responses turn on ${model} completes`, responsesTurns[index]?.status === 'completed', JSON.stringify(responsesTurns[index]))
      }
      for (const model of MODELS) {
        const chat = seen.find(entry => entry.path.endsWith('/chat/completions') && entry.body.model === model)?.body
        const messages = chat?.messages ?? []
        const system = messages[0]
        const last = messages.at(-1)
        const middle = messages.slice(1, -1)
        const markedTools = (chat?.tools ?? []).filter(tool => tool.cache_control !== undefined).length
        const family = model.startsWith('anthropic/') ? 'anthropic' : model === 'qwen/qwen3-coder-plus' || model === 'deepseek/deepseek-v3.2' ? 'two' : 'none'
        const detail = JSON.stringify({ system: system && marked(system.content), last: last && marked(last.content), middle: middle.filter(message => marked(message.content)).length, markedTools })
        if (family === 'none') check(`${model} on the chat road carries no cache_control at all`, chat !== undefined && !JSON.stringify(chat).includes('cache_control'), detail)
        else check(`${model} on the chat road marks the system prompt and the last message${family === 'anthropic' ? ' and the tool list' : ', and no tool'}, and nothing between`, chat !== undefined && marked(system!.content) && marked(last!.content) && middle.every(message => !marked(message.content)) && (family === 'anthropic' ? markedTools === 1 : markedTools === 0), detail)
        check(`${model} on the chat road keeps the conversation text as asked`, messages.some(message => message.role === 'user' && textOf(message.content).includes(askOf(model, 'chat'))), JSON.stringify(messages.map(message => textOf(message.content).slice(0, 80))))
        const responses = seen.find(entry => entry.path.endsWith('/responses') && entry.body.model === model)?.body
        check(`${model} on the Responses road carries ${model.startsWith('anthropic/') ? 'only the top-level automatic control' : 'no cache control'}`, responses !== undefined && (model.startsWith('anthropic/') ? JSON.stringify(responses.cache_control) === '{"type":"ephemeral"}' : responses.cache_control === undefined), JSON.stringify(responses?.cache_control))
        check(`${model} on the Responses road puts no cache_control inside the input`, responses !== undefined && !JSON.stringify(responses.input).includes('cache_control'))
        check(`${model} keeps the Responses tool search`, responses?.tools?.[0]?.type === 'openrouter:tool_search')
        if (model === 'openai/gpt-6.3-astra') {
          const [head, facts] = responses?.input ?? []
          const marked = (part?: Part) => JSON.stringify(part?.prompt_cache_breakpoint) === '{"mode":"explicit"}' && Boolean(part?.text) && !part?.text?.includes('Scratchpad directory:')
          check('Astra Chat marks the shared system text, then carries the unmarked session', system?.role === 'system' && Array.isArray(system.content) && marked(system.content[0]) && JSON.stringify(messages[1] ?? '').includes('Scratchpad directory:') && !JSON.stringify(messages.slice(1)).includes('prompt_cache_breakpoint'), detail)
          check('Astra Responses marks shared developer input, keeps the session facts and appends the exact user ask',
            responses?.instructions === undefined && head?.role === 'developer' && marked(head.content?.[0]) && facts?.role === 'developer' &&
            JSON.stringify(facts).includes('Scratchpad directory:') && !JSON.stringify(responses?.input?.slice(1) ?? []).includes('prompt_cache_breakpoint') &&
            JSON.stringify(responses?.input ?? []).includes(askOf(model, 'responses')), JSON.stringify({ roles: responses?.input?.map(item => item.role), instructions: Boolean(responses?.instructions) }))
        } else check(`${model} keeps its Responses instructions and sends no OpenAI breakpoint on either road`, typeof responses?.instructions === 'string' && !JSON.stringify([chat, responses]).includes('prompt_cache_breakpoint'))
      }
    },
  },
  'openai-search-fee': {
    hint: 'the fee is OPENAI_WEB_SEARCH_TOOL_PER_CALL in src/models/usage/modelCost.ts, from the Tools table of https://developers.openai.com/api/docs/pricing; the count of searches is the web_search_call items settleAttemptUsage reads in src/models/roads/openai/call-model/attemptSettle.ts',
    async prove(check) {
      const MODEL = 'gpt-5.5'
      const astra = 'gpt-6.3-astra'
      const domains = Array.from({ length: 101 }, (_, i) => `host${i}.example`)
      const modelFor = (name: string) => name === 'allow' || name === 'block' ? astra : MODEL
      const PAGE_FEE_USD = 10 / 1000
      type Body = { tools?: { type?: string; name?: string }[]; input?: { type?: string }[] }
      const answered: Record<string, number> = {}
      const searchTools: Record<string, unknown[]> = {}
      const sse = (events: unknown[]): Response => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      const said = (text: string) => ({ type: 'message', id: 'msg_proof', role: 'assistant', content: [{ type: 'output_text', text }] })
      const base = await standInFetch(async (request: Request) => {
        const [, session = ''] = new URL(request.url).pathname.split('/')
        if (request.method === 'GET') return Response.json({ data: [{ id: modelFor(session), supported_reasoning_levels: ['low', 'medium', 'high', 'max'], visibility: 'list', supported_in_api: true, context_window: 200_000 }] })
        const raw = await request.text()
        if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no note in this fixture' } }, { status: 400 })
        const body = JSON.parse(raw) as Body
        answered[session] = (answered[session] ?? 0) + 1
        const hosted = (body.tools ?? []).filter(tool => tool.type !== 'function')
        const done = { type: 'response.completed', response: { id: 'resp_proof', usage: { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } } } }
        if (hosted.some(tool => tool.type === 'web_search')) {
          searchTools[session] = hosted
          return sse([{ type: 'response.created', response: { id: 'resp_proof' } }, { type: 'response.output_item.done', item: { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'proof' } } }, { type: 'response.output_text.delta', delta: 'Found.' }, { type: 'response.output_item.done', item: said('Found.') }, done])
        }
        if (raw.includes('PROOF:search') && !(body.input ?? []).some(item => item.type === 'function_call_output')) {
          const filters = session === 'allow' ? { allowed_domains: domains } : session === 'block' ? { blocked_domains: domains } : {}
          return sse([{ type: 'response.created', response: { id: 'resp_proof' } }, { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_proof_1', name: 'WebSearch', arguments: JSON.stringify({ query: 'proof', ...filters }) } }, done])
        }
        return sse([{ type: 'response.created', response: { id: 'resp_proof' } }, { type: 'response.output_text.delta', delta: 'Done.' }, { type: 'response.output_item.done', item: said('Done.') }, done])
      })

      type Outcome = { status?: string; cost_usd?: number; models?: Record<string, { cost_usd?: number; web_searches?: number }> }
      function session(name: string, prompt: string, env: Record<string, string>): Promise<Outcome> {
        return withLiveRunner(
          async runner => {
            await runner.prompt(prompt)
            return (await runner.waitFor(`the ${name} turn ends`, row => row.type === 'outcome', 60_000)) as Outcome
          },
          { argv: ['--model', modelFor(name), '--allowed-tools', 'WebSearch', '--mode', 'sovereign'], env },
        )
      }

      const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'openai-search-fee-')))
      const home = join(scratch, 'home'), config = join(home, '.mercury')
      mkdirSync(config, { recursive: true })
      writeFileSync(join(config, '.openai-auth.json'), JSON.stringify({ version: 1, preferredSource: 'chatgpt-subscription', tokens: { idToken: 'proof-id-token-not-real', accessToken: 'proof-access-token-not-real', refreshToken: 'proof-refresh-token-not-real', planType: 'plus', accessTokenExpiresAtMs: Date.now() + 24 * 3600_000 } }), { mode: 0o600 })
      const onAKey = (name: string): Record<string, string> => ({ OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/${name}/v1` })
      try {
        const [plain, searched, signedIn, allow, block] = await Promise.all([
          session('plain', 'Answer Done.', onAKey('plain')),
          session('searched', 'PROOF:search the web for proof.', onAKey('searched')),
          session('signed-in', 'PROOF:search the web for proof.', { HOME: home, MERCURY_CONFIG_DIR: config, MERCURY_OPENAI_CHATGPT_BASE: `${base}/signed-in` }),
          session('allow', 'PROOF:search with allowed domains.', onAKey('allow')),
          session('block', 'PROOF:search with excluded domains.', onAKey('block')),
        ])
        for (const [name, result, field] of [['allow', allow, 'allowed_domains'], ['block', block, 'blocked_domains']] as const) {
          const expected = [{ type: 'web_search', filters: { [field]: domains.slice(0, 100) } }]
          check(`OpenAI key: Astra forwards up to 100 ${field} to native search`, result.status === 'completed' && isDeepStrictEqual(searchTools[name], expected), JSON.stringify(searchTools[name]))
        }
        const aRequest = (plain.cost_usd ?? NaN) / (answered.plain ?? NaN)
        const feeOf = (outcome: Outcome, name: string): number => (outcome.cost_usd ?? NaN) - (answered[name] ?? NaN) * aRequest
        check('a turn on an OpenAI key with no search is priced by its tokens alone', plain.status === 'completed' && aRequest > 0 && plain.models?.[MODEL]?.web_searches === 0, JSON.stringify({ plain, answered }))
        check(`a turn on an OpenAI key whose WebSearch made one native search is charged the page's $${PAGE_FEE_USD.toFixed(2)} for it above its tokens`, searched.status === 'completed' && JSON.stringify(searchTools.searched) === JSON.stringify([{ type: 'web_search' }]) && searched.models?.[MODEL]?.web_searches === 1 && Math.abs(feeOf(searched, 'searched') - PAGE_FEE_USD) < 1e-9, JSON.stringify({ searched, answered, aRequest, fee: feeOf(searched, 'searched'), tools: searchTools.searched }))
        check('the same turn on a ChatGPT sign-in shows the same figure: the price is the model’s, tokens and search alike', signedIn.status === 'completed' && signedIn.models?.[MODEL]?.web_searches === 1 && Math.abs(feeOf(signedIn, 'signed-in') - PAGE_FEE_USD) < 1e-9, JSON.stringify({ signedIn, answered, fee: feeOf(signedIn, 'signed-in') }))
      } finally {
        removeScratch(scratch)
      }
    },
  },
  'openai-12h-write-cost': {
    hint: 'parseUsage in src/models/roads/openai/openaiWire.ts reads input_tokens_details.cache_write_tokens_details, mapOpenaiUsageToAnthropic in src/models/roads/openai/call-model/attemptSettle.ts carries ttl_12h_tokens as the write kept longest, and calculateUSDCost in src/models/usage/modelCost.ts prices it; https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-10): "multiply ordinary input tokens by the model\'s input price, `cached_tokens` by its cached-input price, `ttl_30m_tokens` by 1.25× its input price, and `ttl_12h_tokens` by 2.5× its input price"',
    async prove(check) {
      const modelOf = (scene: string) => scene === 'fast' || scene === 'priority' ? 'gpt-6.3-astra' : 'gpt-6-sol'
      type Details = { cached_tokens?: number; cache_write_tokens?: number; cache_write_tokens_details?: { ttl_30m_tokens: number; ttl_12h_tokens: number } }
      const N = 100_000
      const SCENES: Record<string, { input_tokens: number; input_tokens_details: Details }> = {
        plain: { input_tokens: N, input_tokens_details: { cached_tokens: 0 } },
        read: { input_tokens: N, input_tokens_details: { cached_tokens: N } },
        short: { input_tokens: N, input_tokens_details: { cached_tokens: 0, cache_write_tokens: N, cache_write_tokens_details: { ttl_30m_tokens: N, ttl_12h_tokens: 0 } } },
        long: { input_tokens: N, input_tokens_details: { cached_tokens: 0, cache_write_tokens: N, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: N } } },
        page: { input_tokens: 12_000, input_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 7_000, cache_write_tokens_details: { ttl_30m_tokens: 3_000, ttl_12h_tokens: 4_000 } } },
      }

      const mixed = { cached_tokens: 100_000, cache_write_tokens: 50_000, cache_write_tokens_details: { ttl_30m_tokens: 30_000, ttl_12h_tokens: 20_000 } }
      SCENES.fast = { input_tokens: 272_000, input_tokens_details: mixed }
      SCENES.priority = { input_tokens: 272_001, input_tokens_details: mixed }
      const answered: Record<string, number> = {}
      const base = await standInFetch(async (request: Request) => {
        const [, scene = ''] = new URL(request.url).pathname.split('/')
        const MODEL = modelOf(scene)
        if (request.method === 'GET') {
          return Response.json({ data: [{ id: MODEL, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 1_050_000 }] })
        }
        const raw = await request.text()
        if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
        answered[scene] = (answered[scene] ?? 0) + 1
        const id = `resp_${randomUUID()}`
        const events = [
          { type: 'response.created', response: { id, model: MODEL } },
          { type: 'response.output_text.delta', delta: 'OK' },
          { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
          { type: 'response.completed', response: { id, model: MODEL, service_tier: MODEL === 'gpt-6.3-astra' ? scene : 'default', usage: { ...SCENES[scene], output_tokens: MODEL === 'gpt-6.3-astra' ? 1_000 : 0 } } },
        ]
        return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      })

      const root = realpathSync(mkdtempSync(join(tmpdir(), 'openai-12h-cost-')))
      const project = join(root, 'project')
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, 'README.md'), '# OpenAI 12h write cost proof\n')

      async function mercury(scene: string, argv: string[]): Promise<{ status: number; stdout: string }> {
        const home = join(root, scene)
        mkdirSync(home, { recursive: true })
        seedFirstRun(home, [project])
        const node = nodeBinPath()
        const child = Bun.spawn([node, builtDist(), ...argv], {
          cwd: project,
          env: {
            PATH: `/usr/bin:/bin:${dirname(node)}`,
            HOME: root,
            TERM: 'dumb',
            MERCURY_CONFIG_DIR: home,
            MERCURY_DAEMON_DIR: join(home, 'daemon'),
            MERCURY_CREDENTIAL_STORE: 'file',
            MERCURY_LOCAL_PROBE_TARGETS: 'none',
            MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            TMPDIR: tmpdir(),
            OPENAI_API_KEY: 'proof-key-openai-not-real',
            MERCURY_OPENAI_API_BASE: `${base}/${scene}/v1`,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const [status, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
        return { status, stdout }
      }

      async function turnCost(scene: string): Promise<number> {
        const run = await started(() => mercury(scene, ['run', '--model', modelOf(scene), '--format', 'rows', 'Say OK.']))
        const outcome = run.stdout.split('\n').filter(line => line.includes('"type":"outcome"')).map(line => JSON.parse(line) as { cost_usd?: number }).at(-1)
        return run.status === 0 && answered[scene] === 1 && typeof outcome?.cost_usd === 'number' ? outcome.cost_usd : NaN
      }

      const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))
      try {
        const scenes = Object.keys(SCENES)
        const costs = await Promise.all(scenes.map(turnCost))
        const cost: Record<string, number> = Object.fromEntries(scenes.map((scene, index) => [scene, costs[index]!]))
        const told = JSON.stringify({ cost, answered })
        check('each turn exits 0 after one request and its outcome row carries a cost', Object.values(cost).every(Number.isFinite) && cost.plain! > 0 && cost.read! > 0 && cost.read! < cost.plain!, told)
        check('tokens written for 30 minutes cost 1.25× the input price', near(cost.short!, 1.25 * cost.plain!), told)
        check('tokens written for 12 hours cost 2.5× the input price, twice the 30-minute write', near(cost.long!, 2.5 * cost.plain!) && near(cost.long!, 2 * cost.short!), told)
        const byThePage = (1_000 * cost.plain! + 4_000 * cost.read! + 3_000 * 1.25 * cost.plain! + 4_000 * 2.5 * cost.plain!) / N
        check("the page's own usage example (12,000 in: 4,000 read, 3,000 written for 30 minutes, 4,000 for 12 hours) costs what its rule says", near(cost.page!, byThePage), JSON.stringify({ page: cost.page, byThePage }))
        const fast = (122_000 * 16 + 100_000 * 0.80 + 30_000 * 20 + 20_000 * 40 + 1_000 * 80) / MILLION
        const priority = (122_001 * 32 + 100_000 * 1.60 + 30_000 * 40 + 20_000 * 80 + 1_000 * 120) / MILLION
        check('Astra prices the returned Fast tier for fresh, cached, 30m, 12h and output tokens', near(cost.fast!, fast), told)
        check('Astra prices the priority spelling at the long Fast rate above 272k input', near(cost.priority!, priority), told)
        const saved = await started(() => mercury('priority', ['usage', '--history', '--json']))
        const totals = JSON.parse(saved.stdout || '{}').totals
        check('usage history keeps the served tier and counts cache reads and writes once', saved.status === 0 && totals?.inputTokens === 272_001 && totals.cacheReadTokens === 100_000 && totals.cacheWriteTokens === 50_000 && near(totals.costUSD, priority), JSON.stringify(totals))
        const history = await started(() => mercury('page', ['usage', '--history', '--json']))
        const report = JSON.parse(history.stdout || '{}') as { totals?: { turns?: number; costUSD?: number } }
        check('the saved session is priced the same when usage --history reads it back', history.status === 0 && report.totals?.turns === 1 && near(report.totals.costUSD ?? NaN, cost.page!), JSON.stringify({ status: history.status, totals: report.totals ?? null, page: cost.page }))
      } finally {
        removeScratch(root)
      }
    },
  },
  'history-table': {
    hint: 'the project column and the final line wrap in usageHistory.ts measure the same terminal cells',
    async prove(check) {
      const made = world()
      const short = 'प्रश्न'
      const long = `project-${'x'.repeat(48)}`
      for (const folder of [short, long]) {
        const cwd = join(made.cwd, folder)
        mkdirSync(cwd)
        await withFixtureRunner([{ kind: 'text', text: 'done', whenSaid: 'Say done.' }, handoffTurn()], async runner => {
          await runner.prompt('Say done.')
          await runner.waitFor('the project turn ends', row => row.type === 'outcome', 60_000)
        }, { world: made, cwd })
      }
      const figures = /^\s+\d+\s+\d+\s+\d+\.\d%\s+\$\d+\.\d{4}\s+0$/
      for (const columns of [60, 100]) {
        const table = await builtRun(['usage', '--history'], { world: made, env: { COLUMNS: String(columns) } })
        const lines = table.stdout.split(/\r?\n/)
        const sameRow = lines.find(row => row.startsWith(short))
        const longRow = lines.indexOf(long)
        const fits = lines.every(row => row.replaceAll('\u094d', '').length <= columns)
        check(`at ${columns} columns the figures stay together beside प्रश्न and on one line below the wider label`, table.status === 0 && fits && sameRow !== undefined && figures.test(sameRow.slice(short.length)) && longRow >= 0 && figures.test(lines[longRow + 1] ?? ''), table.stdout.split('By project').at(-1)?.slice(0, 400))
      }
    },
  },
  'partial-price': {
    hint: 'a turn counts a missing cache rate only where it uses those tokens, in live and retained spend',
    async prove(check) {
      const model = 'qwen4-max'
      for (const [cached, output] of [[0, 1], [1, 1], [1, MILLION], [1, 0]] as const) {
        const made = world()
        const base = await provider(request => request.method === 'GET' ? json({ data: [{ id: model }] }) : chat(model, 'done', { prompt_tokens: 1, completion_tokens: output, prompt_tokens_details: { cached_tokens: cached } }))
        const env = { DASHSCOPE_API_KEY: 'sk-fixture', MERCURY_QWEN_API_BASE: base, DASHSCOPE_BASE_URL: `${base}/beijing` }
        const ran = await run(model, ['say done'], env, { world: made })
        if (output !== 1) {
          const table = await builtRun(['usage', '--history'], { env: { ...env, COLUMNS: '100' }, world: made })
          const line = table.stdout.split(/\r?\n/).find(row => row.startsWith(model)) ?? ''
          const expected = output === 0 ? /—\s+1$/ : /\$4\.2400\s+1$/
          check(output === 0 ? 'an entirely unpriced turn shows a dash' : 'a partially priced turn shows its known output cost and one unpriced turn', ran.exit === 0 && table.status === 0 && expected.test(line), line)
          continue
        }
        const history = await builtRun(['usage', '--history', '--json'], { env, world: made })
        const totals = JSON.parse(history.stdout || '{}').totals
        const outcome = outcomeOf(ran)
        const cost = outcome?.cost_usd
        const perModel = (outcome?.models as Record<string, { cost_usd?: number }> | undefined)?.[model]?.cost_usd
        const expected = (4.24 + (cached ? 0 : 1.413)) / MILLION
        const matches = (v: unknown): boolean => typeof v === 'number' && Math.abs(v - expected) < 1e-12
        check(cached ? 'a missing cache-read rate leaves the priced output in the subtotal' : 'a fresh request uses only its stated input and output prices', ran.exit === 0 && matches(cost) && (cached ? perModel === undefined : matches(perModel)) && history.status === 0 && totals?.turns === 1 && totals.unpricedTurns === cached && matches(totals.costUSD), JSON.stringify({ outcome, totals, stderr: ran.stderr.slice(-300) }))
      }
    },
  },
  'crew-charge': {
    hint: 'foldResponseIntoLedger reads the same request price as the session ledger and the saved crewmate transcript',
    async prove(check) {
      const made = world()
      const id = 'anthropic/claude-sonnet-4.6'
      const model = `openrouter/${id}`
      const base = await provider(request => request.method === 'GET'
        ? json({ data: [{ id, context_length: 200_000, supported_parameters: ['tools'] }] })
        : chat(id, 'done', { prompt_tokens: 1, completion_tokens: 1, cost: 1 }))
      const env = { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base}/api/v1`, MERCURY_TOOL_SEARCH: 'off' }
      const parent = 'Ask for one answer.'
      const live = await withFixtureRunner([
        { kind: 'tool_use', name: 'Crewmate', input: { description: 'one answer', prompt: 'Say done.', model }, whenSaid: parent },
        { kind: 'text', text: 'The answer arrived.', whenSaid: parent },
      ], async runner => {
        await runner.prompt(parent)
        const outcome = await runner.waitFor('the answer arrives', row => row.type === 'outcome', 60_000)
        const facts = await runner.request('session/facts', {}) as { work?: Array<{ model?: string; cost_usd?: number }> }
        return { child: facts.work?.find(row => row.model === model)?.cost_usd, parent: (outcome.models as Record<string, { cost_usd?: number }> | undefined)?.[model]?.cost_usd }
      }, { world: made, argv: ['--allowed-tools', 'Crewmate', '--sovereign'], env })
      const history = await builtRun(['usage', '--history', '--json'], { env, world: made })
      const saved = JSON.parse(history.stdout || '{}').byModel?.find((row: Row) => row.key === model)
      check('the crew row, parent and retained crew usage agree on the stated charge', live.child === 1 && live.parent === 1 && saved?.turns === 1 && saved.costUSD === 1 && saved.unpricedTurns === 0, JSON.stringify({ live, saved }))
    },
  },
  'wire-charge': {
    hint: 'the compatible stream and its saved usage read one request price in src/models/usage/modelCost.ts',
    async prove(check) {
      const id = 'anthropic/claude-sonnet-4.6'
      const model = `openrouter/${id}`
      for (const charge of [1, 0]) {
        const made = world()
        let calls = 0
        const base = await provider((request, raw, path) => {
          if (request.method !== 'POST') return json({ data: [{ id, context_length: 200_000, pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['tools'] }] })
          if (raw.includes(HANDOFF_ASK_MARK) || !path.endsWith('/chat/completions')) return json({}, 400)
          calls++
          return chat(id, 'done', { prompt_tokens: 1, completion_tokens: 0, cost: charge })
        })
        const env = { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base}/api/v1`, MERCURY_TOOL_SEARCH: 'off' }
        const ran = await run(model, ['say done'], env, { world: made })
        const session = String(ran.rows.find(row => row.type === 'session')?.session_id ?? '')
        const history = await builtRun(['usage', '--history', '--json'], { env, world: made })
        const totals = JSON.parse(history.stdout || '{}').totals
        const cost = outcomeOf(ran)?.cost_usd
        check(`a stated charge of $${charge} is the price now and in usage history`, ran.exit === 0 && cost === charge && history.status === 0 && totals?.turns === 1 && totals.unpricedTurns === 0 && totals.costUSD === charge, JSON.stringify({ cost, totals, stderr: ran.stderr.slice(-300) }))
        if (charge === 0) continue
        const paid = calls
        const resumed = await run(model, ['--resume', session, '--budget', '0.50', 'continue'], env, { world: made })
        check('the resumed session counts its previous charge against the spending limit', session !== '' && outcomeOf(resumed)?.status === 'budget_limit' && calls === paid, JSON.stringify({ paid, calls, outcome: outcomeOf(resumed), stderr: resumed.stderr.slice(-300) }))
      }
    },
  },
  'openrouter-forced-choice': {
    hint: 'the OpenRouter Responses body is built by buildOpenrouterResponsesBody in src/models/roads/openrouter/openrouterResponsesTransport.ts; the chat body by streamCompatChat in src/models/roads/openaicompat/compatChatClient.ts; rebuild with bun run build.ts after a change',
    async prove(check, say) {
      const TOOL = 'StructuredOutput'
      const PARENT = 'OR-FORCED-PARENT-ASK'
      const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
      const ANSWER = { answer: 'the forced hand-back arrived' }
      const CONFLICT = 'tool_choice conflicts with openrouter:tool_search. Deferred tools are revealed through tool_choice, so it must be omitted or set to {"type": "allowed_tools", ...}.'
      type Body = { model?: string; tools?: Array<{ type?: string; name?: string; defer_loading?: boolean; function?: { name?: string } }>; tool_choice?: unknown }
      const seen: Array<{ path: string; body: Body; status: number }> = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      const named = (choice: unknown): string | undefined => {
        const c = choice as { type?: string; mode?: string; tools?: Array<{ name?: string }>; function?: { name?: string } } | undefined
        if (c?.type === 'allowed_tools' && c.mode === 'required') return c.tools?.[0]?.name
        return c?.type === 'function' ? c.function?.name : undefined
      }

      const base = await standInFetch(async (req: Request) => {
        const path = new URL(req.url).pathname
        if (req.method !== 'POST') return path.endsWith('/models') ? Response.json({ data: [] }) : Response.json({}, { status: 404 })
        const body = await req.json() as Body
        const searched = body.tools?.some(tool => tool.type === 'openrouter:tool_search') === true
        const choice = body.tool_choice as { type?: string } | string | undefined
        if (searched && choice !== undefined && choice !== 'auto' && (typeof choice !== 'object' || choice.type !== 'allowed_tools')) {
          seen.push({ path, body, status: 400 })
          return Response.json({ error: { code: 400, message: CONFLICT } }, { status: 400 })
        }
        seen.push({ path, body, status: 200 })
        const call = named(choice)
        if (path.endsWith('/responses')) {
          const id = `resp-${seen.length}`
          const output = call === undefined
            ? [{ type: 'response.output_text.delta', delta: 'CHILD-PROSE' }]
            : [
                { type: 'response.output_item.added', item: { type: 'function_call', id: `fc-${id}`, call_id: `call-${id}`, name: call } },
                { type: 'response.output_item.done', item: { type: 'function_call', id: `fc-${id}`, call_id: `call-${id}`, name: call, arguments: JSON.stringify(ANSWER) } },
              ]
          return sse([{ type: 'response.created', response: { id, model: body.model } }, ...output, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 4 } } }])
        }
        const delta = call === undefined ? { role: 'assistant', content: 'CHILD-PROSE' } : { role: 'assistant', tool_calls: [{ index: 0, id: `call-${seen.length}`, type: 'function', function: { name: call, arguments: JSON.stringify(ANSWER) } }] }
        return sse([{ id: 'chat', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }, { id: 'chat', choices: [{ index: 0, delta: {}, finish_reason: call === undefined ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 4 } }])
      })

      type Road = { label: string; model: string; env: Record<string, string>; path: string; expected: unknown; searched: boolean }
      const roads: Road[] = [
        { label: 'a Claude model on the Responses road', model: 'openrouter/anthropic/claude-sonnet-4.6', env: {}, path: '/responses', expected: { type: 'allowed_tools', mode: 'required', tools: [{ type: 'function', name: TOOL }] }, searched: true },
        { label: 'a non-Claude model with thinking off on the Responses road', model: 'openrouter/openai/gpt-4o-mini', env: { MERCURY_THINKING_BUDGET: '0' }, path: '/responses', expected: { type: 'allowed_tools', mode: 'required', tools: [{ type: 'function', name: TOOL }] }, searched: true },
        { label: 'the chat road (deferral off)', model: 'openrouter/openai/gpt-4o-mini', env: { MERCURY_THINKING_BUDGET: '0', MERCURY_TOOL_DEFER: '0' }, path: '/chat/completions', expected: { type: 'function', function: { name: TOOL } }, searched: false },
      ]

      const launch = (road: Road): Promise<{ status: number | null; stderr: string; tail: string }> => {
        const turns: ScriptedTurn[] = [
          { kind: 'tool_use', name: 'Crewmate', id: 'or-forced-launch', input: { description: 'forced hand-back', prompt: `OR-FORCED-BRIEF ${road.model}`, output_schema: SCHEMA, model: road.model }, whenSaid: PARENT },
          { kind: 'text', text: 'PARENT-DONE', whenSaid: PARENT },
        ]
        return fixtureCli(turns, ['run', '--allowed-tools', 'Crewmate', '--sovereign', '--format', 'rows', PARENT], {
          env: { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base}/api/v1`, ...road.env },
          timeoutMs: 60_000,
        }).then(answer => ({ status: answer.status, stderr: answer.stderr, tail: answer.api.requests.at(-1)?.raw ?? '' }))
      }
      try {
        const runs = await Promise.all(roads.map(launch))
        roads.forEach((road, index) => {
          say(`a crewmate's forced hand-back on ${road.label} (${road.model})`)
          const run = runs[index]!
          const asks = seen.filter(row => row.path.endsWith(road.path) && row.body.model === road.model.slice('openrouter/'.length))
          const forced = asks.filter(row => row.body.tool_choice !== undefined && row.body.tool_choice !== 'auto')
          check('the run settles', run.status === 0, `exit ${String(run.status)} ${run.stderr.slice(-600)}`)
          check('the last repair turn is the one forced request, and no other request carries a tool choice', forced.length === 1 && asks.indexOf(forced[0]!) === 2, `tool_choice per request: ${asks.map(row => JSON.stringify(row.body.tool_choice) ?? 'none').join(' ')}`)
          check(`it names ${TOOL} in the form this road documents: ${JSON.stringify(road.expected)}`, isDeepStrictEqual(forced[0]?.body.tool_choice, road.expected), `sent ${JSON.stringify(forced[0]?.body.tool_choice)}`)
          const tools = forced[0]?.body.tools ?? []
          check(road.searched ? 'beside it the body still carries openrouter:tool_search first and the deferred tools' : 'the chat body carries no openrouter:tool_search, which chat refuses', road.searched ? tools[0]?.type === 'openrouter:tool_search' && tools.some(tool => tool.defer_loading === true) : !tools.some(tool => tool.type === 'openrouter:tool_search'), `tools[0] ${JSON.stringify(tools[0])?.slice(0, 120)}; ${tools.filter(tool => tool.defer_loading === true).length} deferred`)
          check('OpenRouter refuses none of the requests', asks.every(row => row.status === 200), `statuses ${asks.map(row => row.status).join(' ')}`)
          check(`the crewmate answers through the forced ${TOOL} and its launch comes back repaired`, run.tail.includes('structured status=\\"repaired\\"') && run.tail.includes(ANSWER.answer), `the launch came back ${/structured status=\\"(\w+)\\"/.exec(run.tail)?.[0] ?? 'with no structured status'}`)
        })
      } catch (error) {
        check('the three runs ended', false, String(error))
      }
    },
  },
  'orcarouter-wire': {
    hint: 'the OrcaRouter request headers are set by extraHeaders in src/models/roads/orcarouter/orcarouterCallModel.ts and the body key by buildOrcarouterExtras beside it; the forced tool choice is decided by orcarouterNamed in src/models/roads/toolRules.ts; rebuild with bun run build.ts after a change',
    async prove(check, say) {
      const DOCUMENTED = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'orcarouter-documented.json'), 'utf8')) as { catalogue: unknown; usage: Record<string, unknown> }
      const LOWER_SESSION_HEADERS = ['x-conversation-id', 'session-id', 'thread-id', 'x-codex-parent-thread-id', 'x-session-id']
      const TOOL = 'StructuredOutput'
      const ANSWER = { answer: 'the forced hand-back arrived' }
      const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
      const PARENT_GPT = 'ORCA-FORCED-PARENT-GPT'
      const PARENT_CLAUDE = 'ORCA-FORCED-PARENT-CLAUDE'
      type Seen = { headers: Record<string, string>; body: { model?: string; prompt_cache_key?: unknown; messages?: Array<{ role?: string }>; tool_choice?: unknown } }
      const seen: Seen[] = []
      const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })

      const FOLDED = 'google/gemini-2.5-flash'
      const LANES = 'qwen/qwen3.6-plus'
      const isLaneChild = (body: Seen['body']): boolean => JSON.stringify(body).includes('ORCA-LANE-BRIEF') && !JSON.stringify(body).includes('ORCA-LANE-ASK')
      const LONG_ANSWER = `ANSWERED\n${Array.from({ length: 1024 }, (_, line) => createHash('sha256').update(String(line)).digest('hex')).join('\n')}`

      function callOrText(body: Seen['body']): { call: { name: string; arguments: string } } | { text: string } {
        const forced = (body.tool_choice as { function?: { name?: string } } | undefined)?.function?.name
        if (forced !== undefined) return { call: { name: forced, arguments: JSON.stringify(ANSWER) } }
        const raw = JSON.stringify(body)
        if (body.model === 'anthropic/claude-sonnet-4.6' && seen.filter(row => row.body.model === 'anthropic/claude-sonnet-4.6').length === 1) return { call: { name: 'Glob', arguments: '{"pattern":"*"}' } }
        if (body.model === LANES && !isLaneChild(body) && !raw.includes('ORCA-LANE-BRIEF')) return { call: { name: 'Crewmate', arguments: JSON.stringify({ description: 'lane helper', prompt: 'ORCA-LANE-BRIEF', model: `orcarouter/${LANES}` }) } }
        if (body.model !== FOLDED) return { text: `ANSWERED ${body.model}` }
        const results = body.messages?.filter(message => message.role === 'tool').length ?? 0
        const toolLast = body.messages?.at(-1)?.role === 'tool'
        if ((results === 0 && raw.includes('ORCA-BEFORE-THE-FOLD') && !raw.includes('ORCA-AFTER-THE-FOLD')) || (toolLast && results < 3)) return { call: { name: 'Glob', arguments: JSON.stringify({ pattern: ['*', '*.md', '*.ts'][results] }) } }
        return { text: toolLast ? LONG_ANSWER : 'Where Work Stands: the fixture conversation was summarised.' }
      }

      const base = await standInFetch(async (req: Request) => {
        const path = new URL(req.url).pathname
        if (req.method !== 'POST') return path === '/v1/models' ? Response.json(DOCUMENTED.catalogue) : Response.json({}, { status: 404 })
        const body = await req.json() as Seen['body']
        seen.push({ headers: Object.fromEntries(req.headers.entries()), body })
        const reply = callOrText(body)
        const delta = 'call' in reply ? { role: 'assistant', tool_calls: [{ index: 0, id: `call-${seen.length}`, type: 'function', function: reply.call }] } : { role: 'assistant', content: reply.text }
        return sse([{ id: 'chat', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }, { id: 'chat', choices: [{ index: 0, delta: {}, finish_reason: 'call' in reply ? 'tool_calls' : 'stop' }], usage: DOCUMENTED.usage }])
      })

      const orcaEnv = () => ({ ORCAROUTER_API_KEY: 'proof-key-orcarouter-not-real', MERCURY_ORCAROUTER_API_BASE: `${base}/v1` })
      const launchStatus = (raw: string): string => /structured status=\\"(\w+)\\"/.exec(raw)?.[1] ?? 'none'

      const primarySession = () => withLiveRunner(async runner => {
        for (const [turn, words] of [[1, 'ORCA-BEFORE-THE-FOLD'], [2, '/compact'], [3, 'ORCA-AFTER-THE-FOLD']] as const) {
          await runner.prompt(words)
          await runner.waitFor(`turn ${turn} (${words}) ended`, row => row.type === 'outcome' && row.turn === turn, 60_000)
        }
        await runner.request('session/set_model', { model: 'orcarouter/anthropic/claude-sonnet-4.6' })
        await runner.prompt('ORCA-NAMED-ASK')
        const named = await runner.waitFor('turn 4 (ORCA-NAMED-ASK) ended', row => row.type === 'outcome' && row.turn === 4, 60_000)
        await runner.request('session/set_model', { model: `orcarouter/${LANES}` })
        await runner.prompt('ORCA-LANE-ASK')
        await runner.waitFor('turn 5 (ORCA-LANE-ASK) ended', row => row.type === 'outcome' && row.turn === 5, 60_000)
        return named
      }, { argv: ['--model', `orcarouter/${FOLDED}`, '--allowed-tools', 'Glob', 'Crewmate'], env: { ...orcaEnv(), MERCURY_COMPACT_KEEP_TAIL: '0' } })

      const secondSession = () => {
        const turns: ScriptedTurn[] = [
          { kind: 'tool_use', name: 'Crewmate', id: 'orca-forced-gpt', input: { description: 'forced hand-back', prompt: 'ORCA-FORCED-BRIEF orcarouter/openai/gpt-4o-mini', output_schema: SCHEMA, model: 'orcarouter/openai/gpt-4o-mini' }, whenSaid: PARENT_GPT },
          { kind: 'text', text: 'PARENT-DONE', whenSaid: PARENT_GPT },
          { kind: 'tool_use', name: 'Crewmate', id: 'orca-forced-claude', input: { description: 'forced hand-back', prompt: 'ORCA-FORCED-BRIEF orcarouter/anthropic/claude-opus-4.8', output_schema: SCHEMA, model: 'orcarouter/anthropic/claude-opus-4.8' }, whenSaid: PARENT_CLAUDE },
          { kind: 'text', text: 'PARENT-DONE', whenSaid: PARENT_CLAUDE },
        ]
        return withFixtureRunner(turns, async (runner, api) => {
          await runner.prompt('ORCA-AUTO-ASK')
          const auto = await runner.waitFor('turn 1 (ORCA-AUTO-ASK) ended', row => row.type === 'outcome' && row.turn === 1, 60_000)
          await runner.request('session/set_model', { model: FIXTURE_MODEL })
          await runner.prompt(PARENT_GPT)
          await runner.waitFor('turn 2 (gpt hand-back) ended', row => row.type === 'outcome' && row.turn === 2, 60_000)
          const plain = api.messageRequests().filter(req => !req.path.includes('count_tokens') && req.raw.includes('orca-forced-gpt')).at(-1)?.raw ?? ''
          await runner.prompt(PARENT_CLAUDE)
          await runner.waitFor('turn 3 (claude hand-back) ended', row => row.type === 'outcome' && row.turn === 3, 60_000)
          const claude = api.messageRequests().filter(req => !req.path.includes('count_tokens') && req.raw.includes('orca-forced-claude')).at(-1)?.raw ?? ''
          return { auto, plain, claude }
        }, { model: 'orcarouter/orcarouter/auto', argv: ['--allowed-tools', 'Crewmate'], env: { ...orcaEnv(), MERCURY_THINKING_BUDGET: '0' } })
      }
      try {
        const [named, { auto, plain, claude }] = await Promise.all([primarySession(), secondSession()])
        check('both runs settle with the stand-in\'s answer', answerOf(named).includes('ANSWERED anthropic/claude-sonnet-4.6') && answerOf(auto).includes('ANSWERED orcarouter/auto'), `named=${JSON.stringify(named)} auto=${JSON.stringify(auto)}`)
        const conversation = seen.filter(row => row.body.model === 'anthropic/claude-sonnet-4.6')
        const other = seen.filter(row => row.body.model === 'orcarouter/auto')
        const ids = (rows: Seen[]): string[] => rows.map(row => row.headers['x-orcarouter-session-id'] ?? '(absent)')

        say('X-OrcaRouter-Session-Id: one conversation, one session')
        check('the two requests of one conversation both carry X-OrcaRouter-Session-Id, the same value', conversation.length === 2 && new Set(ids(conversation)).size === 1 && ids(conversation)[0] !== '(absent)', `headers ${JSON.stringify(ids(conversation))}`)
        check('another conversation carries its own value', other.length === 1 && ids(other)[0] !== '(absent)' && ids(other)[0] !== ids(conversation)[0], `named ${ids(conversation)[0]}, auto ${ids(other)[0]}`)
        check('the header is an opaque digest that names no path, user or session id', seen.every(row => /^mercury-conversation:[0-9a-f]{24}$/.test(row.headers['x-orcarouter-session-id'] ?? '')), JSON.stringify(ids(seen)))
        const folded = seen.filter(row => row.body.model === FOLDED)
        const cacheKeys = new Set(folded.map(row => row.body.prompt_cache_key))
        check('it survives a compaction: every request of the session carries the same value, while the body\'s prompt_cache_key moves to the folded conversation', folded.length >= 3 && new Set(ids(folded)).size === 1 && ids(folded)[0] !== '(absent)' && cacheKeys.size > 1, `${folded.length} requests; headers ${JSON.stringify(ids(folded))}; prompt_cache_key ${JSON.stringify([...cacheKeys])}`)
        const lead = ids(seen.filter(row => row.body.model === LANES && !isLaneChild(row.body)))
        const crewmate = ids(seen.filter(row => row.body.model === LANES && isLaneChild(row.body)))
        check('a crewmate in the same session carries its own value, so its conversation is never pinned with the lead\'s', lead.length >= 2 && crewmate.length >= 1 && new Set(lead).size === 1 && new Set(crewmate).size === 1 && lead[0] !== crewmate[0] && !lead.includes('(absent)'), `lead ${JSON.stringify(lead)}; crewmate ${JSON.stringify(crewmate)}`)
        check('it fits the Sessions run key: at most 64 characters of a-z 0-9 - _ . :', seen.every(row => /^[a-z0-9\-_.:]{1,64}$/.test(row.headers['x-orcarouter-session-id'] ?? '')), JSON.stringify(ids(seen)))
        check('no lower-priority session header is sent beside it', seen.every(row => LOWER_SESSION_HEADERS.every(name => row.headers[name] === undefined)), JSON.stringify(seen.map(row => LOWER_SESSION_HEADERS.filter(name => row.headers[name] !== undefined))))
        check('the cost opt-in still rides every request', seen.every(row => row.headers['x-orcarouter-include-cost'] === 'true'), JSON.stringify(seen.map(row => row.headers['x-orcarouter-include-cost'])))

        say('a crewmate\'s forced hand-back: the named tool choice the chat schema documents')
        const choices = (model: string): string[] => seen.filter(row => row.body.model === model).map(row => JSON.stringify(row.body.tool_choice) ?? 'none')
        const gpt = choices('openai/gpt-4o-mini')
        check(`with thinking off, the last repair turn on openai/gpt-4o-mini names ${TOOL} as {"type":"function","function":{"name":"${TOOL}"}}, and the turns before it ask "auto"`, gpt.length >= 3 && gpt[2] === JSON.stringify({ type: 'function', function: { name: TOOL } }) && gpt.slice(0, 2).every(choice => choice === '"auto"'), `tool_choice per request: ${gpt.join(' ')}`)
        check(`the crewmate answers through the forced ${TOOL} and its launch comes back repaired`, launchStatus(plain) === 'repaired' && plain.includes(ANSWER.answer), `the launch came back ${launchStatus(plain)}`)
        const opus = choices('anthropic/claude-opus-4.8')
        check('a Claude model is never forced, because OrcaRouter gives it manual thinking for the effort the crewmate sends', opus.length === 3 && opus.every(choice => choice === '"auto"'), `tool_choice per request: ${opus.join(' ')}; launch ${launchStatus(claude)}`)
      } catch (error) {
        check('the runs ended', false, String(error))
      }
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
