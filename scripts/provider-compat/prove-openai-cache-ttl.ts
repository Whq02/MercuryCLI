#!/usr/bin/env bun
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { BehaviourContract } from '../../src/engine/system-prompt/behaviourContract.ts'
import { openaiSystemText } from '../../src/models/roads/openai/openaiSystemText.ts'
import { buildOpenaiResponsesRequest } from '../../src/models/roads/openai/responsesBridge.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { builtDist, withLiveRunner } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE =
  'openaiSystemText.ts sends the shared prefix as the input[0] developer input_text with prompt_cache_breakpoint { mode: explicit } on GPT-5.6+ with an API key (OpenAI itself or loopback), adding ttl 12h only when routing.openai.promptCacheTtl in src/platform/settings/settingsSchema.ts says so, and puts per-turn text in top-level instructions only from GPT-6.2 (below it, after the session facts in their developer message); responsesBridge.ts places it, prepareTurn.ts builds the request, and openaiCallModel.ts with openaiCacheBreakpoint.ts sends the turn again without the field after a 400 that names it'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 16)

type ContentBlock = { type?: string; text?: string; prompt_cache_breakpoint?: { mode?: string; ttl?: string } }
type InputItem = { type?: string; role?: string; content?: ContentBlock[] }
type Body = { model?: string; instructions?: string; tools?: unknown[]; input?: InputItem[]; prompt_cache_options?: unknown }

const captured: Array<{ tag: string; endpoint: string; body: Body }> = []
let currentTag = ''

const markOf = (body: Body | undefined): ContentBlock['prompt_cache_breakpoint'] => body?.input?.[0]?.content?.[0]?.prompt_cache_breakpoint
const marksIn = (body: Body | undefined): number => JSON.stringify(body ?? {}).split('"prompt_cache_breakpoint"').length - 1

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const [, endpoint = ''] = new URL(request.url).pathname.split('/')
    if (request.method === 'GET') {
      return Response.json({
        data: ['gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.4'].map(id => ({
          id,
          supported_reasoning_levels: ['low', 'medium', 'high'],
          visibility: 'list',
          supported_in_api: true,
          context_window: 1_050_000,
        })),
      })
    }
    const raw = await request.text()
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
    const body = JSON.parse(raw) as Body
    captured.push({ tag: currentTag, endpoint, body })
    if (endpoint === 'unrelated') return Response.json({ error: { message: 'Invalid unrelated field', type: 'invalid_request_error' } }, { status: 400 })
    if (endpoint === 'reject' && marksIn(body) > 0) {
      return Response.json(
        { error: { message: "Unknown parameter: 'input[0].content[0].prompt_cache_breakpoint'.", type: 'invalid_request_error', param: 'input[0].content[0].prompt_cache_breakpoint', code: 'unknown_parameter' } },
        { status: 400 },
      )
    }
    const id = `resp_${randomUUID()}`
    const events = [
      { type: 'response.created', response: { id, model: body.model } },
      { type: 'response.output_text.delta', delta: 'OK' },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
      { type: 'response.completed', response: { id, model: body.model, usage: { input_tokens: 200, output_tokens: 4 } } },
    ]
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'openai-cache-ttl-')))
const project = join(root, 'project')
mkdirSync(project, { recursive: true })
writeFileSync(join(project, 'README.md'), '# OpenAI 12h TTL proof\n')

async function runOne(
  tag: string,
  home: string,
  model: string,
  ttlSetting: '30m' | '12h' | undefined,
  mode: 'api-key' | 'chatgpt-subscription' = 'api-key',
): Promise<number> {
  currentTag = tag
  mkdirSync(home, { recursive: true })
  seedFirstRun(home, [project])
  if (ttlSetting !== undefined) {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ routing: { openai: { promptCacheTtl: ttlSetting } } }))
  }
  if (mode === 'chatgpt-subscription') {
    writeFileSync(
      join(home, '.openai-auth.json'),
      JSON.stringify({
        version: 1,
        preferredSource: 'chatgpt-subscription',
        tokens: {
          idToken: 'proof-id-token-not-real',
          accessToken: 'proof-access-token-not-real',
          refreshToken: 'proof-refresh-token-not-real',
          planType: 'plus',
          accessTokenExpiresAtMs: Date.now() + 24 * 3600_000,
        },
      }),
      { mode: 0o600 },
    )
  }
  const node = nodeBinPath()
  const child = Bun.spawn([node, builtDist(), 'run', '--model', model, '--format', 'rows', 'Say OK.'], {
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
      ...(mode === 'api-key'
        ? { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
        : { MERCURY_OPENAI_CHATGPT_BASE: `http://127.0.0.1:${server.port}/backend-api/codex` }),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return child.exited
}

type Outcome = { status?: string }

const SHARED = 'PROOF-SHARED-RULES'
const FACTS = 'PROOF-SESSION-FACTS'
function contractWithTurnText(turn: string): BehaviourContract {
  const section = (name: string, cacheClass: 'product' | 'session' | 'turn', text: string) => ({ group: 'static' as const, name, scope: 'all' as const, owner: 'proof', cacheClass, text })
  return { sections: [section('rules', 'product', SHARED), section('facts', 'session', FACTS), section('per-turn', 'turn', turn)], digest: 'proof' }
}
function built(model: string, source: 'api-key' | 'chatgpt-subscription', turn: string): Body {
  const request = withFrozenEnv({}, () => buildOpenaiResponsesRequest({ model, ...openaiSystemText(contractWithTurnText(turn), model, source), messages: [] }))
  return JSON.parse(JSON.stringify(request)) as Body
}
const textAt = (body: Body, index: number): string => String(body.input?.[index]?.content?.[0]?.text ?? '')

function session(endpoint: string, models: string[]): Promise<Outcome[]> {
  return withLiveRunner(
    async runner => {
      const outcomes: Outcome[] = []
      for (const [index, model] of models.entries()) {
        if (index > 0 && model !== models[index - 1]) await runner.request('session/set_model', { model })
        await runner.prompt(`Say OK, turn ${index + 1}.`)
        outcomes.push((await runner.waitFor(`turn ${index + 1} on ${endpoint} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as Outcome)
      }
      return outcomes
    },
    { argv: ['--model', models[0]!], env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/${endpoint}/v1` } },
  )
}

try {
  console.log('\n1. Unset and 30m on gpt-6-sol with an API key: the shared prefix is marked, with no ttl')
  const home = join(root, 'h-ttl')
  const rcDefault = await runOne('default-6', home, 'gpt-6-sol', undefined)
  const rc30m = await runOne('30m-6', join(root, 'h-30m'), 'gpt-6-sol', '30m')
  check('unset and 30m runs exit 0', rcDefault === 0 && rc30m === 0, JSON.stringify({ rcDefault, rc30m }))
  const bDef = captured.find(r => r.tag === 'default-6')?.body
  const b30 = captured.find(r => r.tag === '30m-6')?.body
  for (const [name, body] of [['unset', bDef], ['30m', b30]] as const) {
    check(
      `${name} places the shared prefix in input[0] developer with prompt_cache_breakpoint exactly { mode: explicit } and omits instructions`,
      body?.input?.[0]?.role === 'developer' && JSON.stringify(markOf(body)) === '{"mode":"explicit"}' && (body.instructions === undefined || body.instructions === ''),
      JSON.stringify({ role0: body?.input?.[0]?.role, mark: markOf(body) ?? null, hasInstr: Boolean(body?.instructions) }),
    )
    check(
      `${name} marks nothing else and sends no prompt_cache_options: session facts ride unmarked in input[1] developer`,
      marksIn(body) === 1 && body?.prompt_cache_options === undefined && body?.input?.[1]?.role === 'developer' && String(body?.input?.[1]?.content?.[0]?.text ?? '').includes('Scratchpad directory:'),
      JSON.stringify({ marks: marksIn(body), options: body?.prompt_cache_options ?? null, role1: body?.input?.[1]?.role }),
    )
  }

  console.log('\n2. 12h on gpt-6-sol (two sessions) and gpt-5.6-sol with an API key')
  const rc12a = await runOne('12h-6-s1', home, 'gpt-6-sol', '12h')
  const rc12b = await runOne('12h-6-s2', home, 'gpt-6-sol', '12h')
  const rc56 = await runOne('12h-56', join(root, 'h-56'), 'gpt-5.6-sol', '12h')
  check('12h runs on gpt-6-sol (s1, s2) and gpt-5.6-sol exit 0', rc12a === 0 && rc12b === 0 && rc56 === 0, JSON.stringify({ rc12a, rc12b, rc56 }))
  const b12a = captured.find(r => r.tag === '12h-6-s1')?.body
  const b12b = captured.find(r => r.tag === '12h-6-s2')?.body
  const b56 = captured.find(r => r.tag === '12h-56')?.body
  if (b12a && b12b && b56) {
    const dev0a = b12a.input?.[0]
    const dev1a = b12a.input?.[1]
    check(
      'gpt-6-sol 12h places the shared prefix in input[0] developer with prompt_cache_breakpoint { mode: explicit, ttl: 12h } and omits instructions',
      dev0a?.role === 'developer' && markOf(b12a)?.mode === 'explicit' && markOf(b12a)?.ttl === '12h' && (b12a.instructions === undefined || b12a.instructions === ''),
      JSON.stringify({ role0: dev0a?.role, mark: markOf(b12a) ?? null, hasInstr: Boolean(b12a.instructions) }),
    )
    check(
      'gpt-6-sol 12h marks nothing else and sends no prompt_cache_options: session facts ride unmarked in input[1] developer',
      marksIn(b12a) === 1 && b12a.prompt_cache_options === undefined && dev1a?.role === 'developer' && String(dev1a?.content?.[0]?.text ?? '').includes('Scratchpad directory:'),
      JSON.stringify({ marks: marksIn(b12a), options: b12a.prompt_cache_options ?? null, role1: dev1a?.role }),
    )
    check(
      'gpt-6-sol 12h keeps tools and input[0] byte-identical across two sessions',
      sha(b12a.tools) === sha(b12b.tools) && sha(b12a.input?.[0]) === sha(b12b.input?.[0]),
      JSON.stringify({ t1: sha(b12a.tools), t2: sha(b12b.tools), d1: sha(b12a.input?.[0]), d2: sha(b12b.input?.[0]) }),
    )
    check(
      'the setting changes the ttl alone: in one home the text marked under 12h is the text marked when it is unset',
      bDef !== undefined && dev0a?.content?.[0]?.text === bDef.input?.[0]?.content?.[0]?.text && sha(b12a.tools) === sha(bDef.tools),
      JSON.stringify({ text12h: sha(dev0a?.content?.[0]?.text), textUnset: sha(bDef?.input?.[0]?.content?.[0]?.text) }),
    )
    check(
      'gpt-5.6-sol 12h also places prompt_cache_breakpoint { mode: explicit, ttl: 12h } on input[0] developer',
      b56.input?.[0]?.role === 'developer' && markOf(b56)?.mode === 'explicit' && markOf(b56)?.ttl === '12h',
      JSON.stringify({ role0: b56.input?.[0]?.role, mark: markOf(b56) ?? null }),
    )
  }

  console.log('\n3. gpt-5.4 (below the GPT-5.6 floor) and the ChatGPT sign-in, each with the 12h setting: no breakpoint')
  const rc54 = await runOne('12h-54', join(root, 'h-54'), 'gpt-5.4', '12h')
  const rcSub = await runOne('12h-sub', join(root, 'h-sub'), 'gpt-6-sol', '12h', 'chatgpt-subscription')
  check('gpt-5.4 and chatgpt-subscription runs exit 0', rc54 === 0 && rcSub === 0, JSON.stringify({ rc54, rcSub }))
  const b54 = captured.find(r => r.tag === '12h-54')?.body
  const bSub = captured.find(r => r.tag === '12h-sub')?.body
  check('gpt-5.4 sends no prompt_cache_breakpoint and keeps the shared prefix in instructions', b54 !== undefined && marksIn(b54) === 0 && typeof b54.instructions === 'string' && b54.instructions.length > 0, JSON.stringify({ marks: marksIn(b54), hasInstr: Boolean(b54?.instructions) }))
  check('the ChatGPT sign-in sends no prompt_cache_breakpoint and keeps the shared prefix in instructions', bSub !== undefined && marksIn(bSub) === 0 && typeof bSub.instructions === 'string' && bSub.instructions.length > 0, JSON.stringify({ marks: marksIn(bSub), hasInstr: Boolean(bSub?.instructions) }))

  console.log('\n4. A stand-in that answers 400 naming prompt_cache_breakpoint gets the turn again without the field')
  currentTag = 'live'
  const [refused, unrelated] = await Promise.all([session('reject', ['gpt-6-sol', 'gpt-6-sol', 'gpt-5.6-sol']), session('unrelated', ['gpt-6-sol'])])
  const rejected = captured.filter(r => r.endpoint === 'reject').map(r => r.body)
  const sentMarks = rejected.map(body => [body.model, marksIn(body)])
  check(
    'the refused turn is sent once more without the field, and the next turn on that model in the same process never sends it',
    JSON.stringify(sentMarks.slice(0, 3)) === '[["gpt-6-sol",1],["gpt-6-sol",0],["gpt-6-sol",0]]',
    JSON.stringify(sentMarks),
  )
  check('the refusal costs no answer: every turn completes', refused.length === 3 && refused.every(outcome => outcome.status === 'completed'), JSON.stringify(refused))
  if (rejected.length > 1) {
    const first = structuredClone(rejected[0]!)
    delete first.input?.[0]?.content?.[0]?.prompt_cache_breakpoint
    check('the second sending keeps every other request byte: the shared prefix stays the input[0] developer message', JSON.stringify(first) === JSON.stringify(rejected[1]) && rejected[1]!.input?.[0]?.role === 'developer', JSON.stringify({ first: sha(first), second: sha(rejected[1]) }))
  }
  check(
    "one model's refusal is its own: gpt-5.6-sol sends the field, is refused, and is sent again without it",
    JSON.stringify(sentMarks.slice(3)) === '[["gpt-5.6-sol",1],["gpt-5.6-sol",0]]',
    JSON.stringify(sentMarks),
  )
  const others = captured.filter(r => r.endpoint === 'unrelated').map(r => r.body)
  check('a 400 that does not name the field is not sent again without it', others.length === 1 && marksIn(others[0]) === 1 && unrelated[0]?.status !== 'completed', JSON.stringify({ requests: others.length, marks: others.map(marksIn), outcome: unrelated }))

  console.log('\n5. With a per-turn section in the prompt (the request as openaiSystemText and buildOpenaiResponsesRequest make it)')
  for (const model of ['gpt-6-sol', 'gpt-5.6-sol']) {
    const body = built(model, 'api-key', 'TURN-A')
    check(
      `${model} sends no top-level instructions: the per-turn text follows the session facts in their unmarked developer message, after the marked prefix`,
      body.instructions === undefined && marksIn(body) === 1 && JSON.stringify(markOf(body)) === '{"mode":"explicit"}' && textAt(body, 0) === SHARED && body.input?.[1]?.role === 'developer' && textAt(body, 1) === `${FACTS}\n\nTURN-A` && body.input?.length === 2,
      JSON.stringify(body),
    )
  }
  const turnA = built('gpt-6-sol', 'api-key', 'TURN-A')
  const turnB = built('gpt-6-sol', 'api-key', 'TURN-B')
  check(
    'gpt-6-sol: a changed per-turn text leaves everything through the marked prefix byte-identical, and the change comes after the session facts',
    sha(turnA.input?.[0]) === sha(turnB.input?.[0]) && sha({ ...turnA, input: [] }) === sha({ ...turnB, input: [] }) && textAt(turnA, 1) !== textAt(turnB, 1) && textAt(turnB, 1).startsWith(`${FACTS}\n\n`),
    JSON.stringify({ a: turnA, b: turnB }),
  )
  const from62 = built('gpt-6.2-sol', 'api-key', 'TURN-A')
  check(
    'gpt-6.2-sol keeps the per-turn text in top-level instructions, which that model appends after input; the session facts ride alone',
    from62.instructions === 'TURN-A' && textAt(from62, 0) === SHARED && marksIn(from62) === 1 && textAt(from62, 1) === FACTS && from62.input?.length === 2,
    JSON.stringify(from62),
  )
  const below = built('gpt-5.4', 'api-key', 'TURN-A')
  const signedIn = built('gpt-6-sol', 'chatgpt-subscription', 'TURN-A')
  check(
    'gpt-5.4 and the ChatGPT sign-in are as they were: the shared prefix in instructions, session facts then per-turn text in one unmarked message',
    below.instructions === SHARED && marksIn(below) === 0 && below.input?.[0]?.role === 'developer' && textAt(below, 0) === `${FACTS}\n\nTURN-A` &&
      signedIn.instructions === SHARED && marksIn(signedIn) === 0 && signedIn.input?.[0]?.role === 'user' && textAt(signedIn, 0).includes(`${FACTS}\n\nTURN-A`),
    JSON.stringify({ below, signedIn }),
  )
} finally {
  server.stop(true)
  removeScratch(root)
}

console.log(`\nprove-openai-cache-ttl: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
