#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FIXTURE_MODEL, withFixtureRunner, withLiveRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { answerOf } from '../lib/rows.ts'

const WHERE = 'the OrcaRouter request headers are set by extraHeaders in src/models/roads/orcarouter/orcarouterCallModel.ts and the body key by buildOrcarouterExtras beside it; the forced tool choice is decided by orcarouterNamed in src/models/roads/toolRules.ts; rebuild with bun run build.ts after a change'
const DOCUMENTED = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'orcarouter-documented.json'), 'utf8')) as { catalogue: unknown; usage: Record<string, unknown> }
const LOWER_SESSION_HEADERS = ['x-conversation-id', 'session-id', 'thread-id', 'x-codex-parent-thread-id', 'x-session-id']
const TOOL = 'StructuredOutput'
const ANSWER = { answer: 'the forced hand-back arrived' }
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
const PARENT_GPT = 'ORCA-FORCED-PARENT-GPT'
const PARENT_CLAUDE = 'ORCA-FORCED-PARENT-CLAUDE'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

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

const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const path = new URL(req.url).pathname
  if (req.method !== 'POST') return path === '/v1/models' ? Response.json(DOCUMENTED.catalogue) : Response.json({}, { status: 404 })
  const body = await req.json() as Seen['body']
  seen.push({ headers: Object.fromEntries(req.headers.entries()), body })
  const reply = callOrText(body)
  const delta = 'call' in reply ? { role: 'assistant', tool_calls: [{ index: 0, id: `call-${seen.length}`, type: 'function', function: reply.call }] } : { role: 'assistant', content: reply.text }
  return sse([{ id: 'chat', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }, { id: 'chat', choices: [{ index: 0, delta: {}, finish_reason: 'call' in reply ? 'tool_calls' : 'stop' }], usage: DOCUMENTED.usage }])
} })

const orcaEnv = () => ({ ORCAROUTER_API_KEY: 'proof-key-orcarouter-not-real', MERCURY_ORCAROUTER_API_BASE: `http://127.0.0.1:${server.port}/v1` })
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

  console.log('\n── X-OrcaRouter-Session-Id: one conversation, one session ──')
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

  console.log('\n── a crewmate\'s forced hand-back: the named tool choice the chat schema documents ──')
  const choices = (model: string): string[] => seen.filter(row => row.body.model === model).map(row => JSON.stringify(row.body.tool_choice) ?? 'none')
  const gpt = choices('openai/gpt-4o-mini')
  check(`with thinking off, the last repair turn on openai/gpt-4o-mini names ${TOOL} as {"type":"function","function":{"name":"${TOOL}"}}, and the turns before it ask "auto"`, gpt.length >= 3 && gpt[2] === JSON.stringify({ type: 'function', function: { name: TOOL } }) && gpt.slice(0, 2).every(choice => choice === '"auto"'), `tool_choice per request: ${gpt.join(' ')}`)
  check(`the crewmate answers through the forced ${TOOL} and its launch comes back repaired`, launchStatus(plain) === 'repaired' && plain.includes(ANSWER.answer), `the launch came back ${launchStatus(plain)}`)
  const opus = choices('anthropic/claude-opus-4.8')
  check('a Claude model is never forced, because OrcaRouter gives it manual thinking for the effort the crewmate sends', opus.length === 3 && opus.every(choice => choice === '"auto"'), `tool_choice per request: ${opus.join(' ')}; launch ${launchStatus(claude)}`)
} catch (error) {
  check('the runs ended', false, String(error))
} finally {
  server.stop(true)
}
console.log(failures ? `\nFAIL orcarouter-wire: ${failures} failed` : '\nPASS orcarouter-wire')
process.exit(failures ? 1 : 0)
