#!/usr/bin/env bun
import { withLiveRunner } from '../lib/builtProduct.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

const WHERE = 'the cache field and its one retry are sendWithCacheField and fieldRefused in src/models/roads/cacheFieldRetry.ts; the field is added for the openai-compat and openrouter lanes by makeRequestExtra in src/models/roads/openaicompat/compatChatCallModel.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; prompt_cache_key?: unknown }
const seen: Array<{ endpoint: string; body: Body }> = []
const refusedOnce = new Set<string>()
const json = (status: number, value: unknown): Response => Response.json(value, { status })
const text = (status: number, words: string): Response => new Response(words, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
const refusal: Record<string, (body: Body) => Response | null> = {
  accept: () => null,
  reject: body => (body.prompt_cache_key !== undefined ? json(400, { error: { message: 'Unknown field prompt_cache_key', param: 'prompt_cache_key' } }) : null),
  unrelated: () => json(400, { error: { message: 'Invalid tool name' } }),
  unprocessable: body => (body.prompt_cache_key !== undefined ? text(422, 'Failed to deserialize the JSON body into the target type: unknown field `prompt_cache_key`, expected one of `model`, `messages`, `stream`') : null),
  'unrelated-unprocessable': () => json(422, { error: { message: 'Invalid tool name' } }),
  'extra-forbidden': body => (body.prompt_cache_key !== undefined ? json(422, { detail: [{ type: 'extra_forbidden', loc: ['body', 'prompt_cache_key'], msg: 'Extra inputs are not permitted', input: body.prompt_cache_key }] }) : null),
  'expected-list': () => text(422, 'Failed to deserialize the JSON body into the target type: unknown field `rejected_other`, expected one of `model`, `messages`, `prompt_cache_key`'),
  'schema-dump': () => json(400, { error: { message: "Invalid value for 'temperature'; supported parameters are model, messages, stream, prompt_cache_key", type: 'invalid_request_error' } }),
  'not-supported': body => (body.prompt_cache_key !== undefined ? json(400, { error: { message: 'The following request parameters are not supported: prompt_cache_key', type: 'invalid_request_error' } }) : null),
  'subject-first': body => (body.prompt_cache_key !== undefined ? json(400, { error: { message: 'prompt_cache_key: Extra inputs are not permitted', type: 'invalid_request_error' } }) : null),
  'prefixed-field': () => text(422, 'unknown field `prompt_cache_key_version`, expected one of `model`, `prompt_cache_key`'),
}
const ONCE = new Set(['expected-list', 'schema-dump', 'prefixed-field'])
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const [, endpoint = ''] = new URL(request.url).pathname.split('/')
    if (request.method !== 'POST') return json(200, { data: [{ id: 'fixture-model', object: 'model' }] })
    const raw = await request.text()
    const body = JSON.parse(raw) as Body
    if (!raw.includes(HANDOFF_ASK_MARK)) seen.push({ endpoint, body })
    const variant = endpoint.replace(/^(?:compat|openrouter|again)-/, '')
    const refused = ONCE.has(variant) && refusedOnce.has(endpoint) ? null : refusal[variant]?.(body) ?? null
    if (refused !== null) {
      if (ONCE.has(variant)) refusedOnce.add(endpoint)
      return refused
    }
    const events = [{ model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'complete' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 3 } }]
    return new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  },
})
const base = (endpoint: string): string => `http://127.0.0.1:${server.port}/${endpoint}`
type Outcome = { status?: string }

async function twoTurns(endpoint: string): Promise<Outcome[]> {
  const openrouter = endpoint.startsWith('openrouter-')
  const argv = ['--model', openrouter ? 'openrouter/qwen/qwen3-coder-plus' : 'compat/fixture-model']
  const env = openrouter ? { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `${base(endpoint)}/api/v1`, MERCURY_TOOL_SEARCH: 'off' } : { MERCURY_COMPAT_BASE_URL: `${base(endpoint)}/v1`, MERCURY_COMPAT_MODELS: 'fixture-model' }
  return withLiveRunner(
    async runner => {
      const outcomes: Outcome[] = []
      for (const turn of [1, 2]) {
        await runner.prompt(`Say complete, turn ${turn}.`)
        outcomes.push((await runner.waitFor(`turn ${turn} on ${endpoint} ends`, row => row.type === 'outcome' && row.turn === turn, 60_000)) as Outcome)
      }
      return outcomes
    },
    { argv, env },
  )
}
const keys = (endpoint: string): boolean[] => seen.filter(entry => entry.endpoint === endpoint).map(entry => typeof entry.body.prompt_cache_key === 'string')
const shown = (endpoint: string, outcomes?: Outcome[]): string => `${JSON.stringify(keys(endpoint))} keys per request; outcomes ${JSON.stringify(outcomes?.map(outcome => outcome.status))}`

try {
  const endpoints = [...Object.keys(refusal).map(name => `compat-${name}`), 'openrouter-accept', 'openrouter-reject']
  const ran = Object.fromEntries(await Promise.all(endpoints.map(async endpoint => [endpoint, await twoTurns(endpoint)] as const)))
  const answered = (endpoint: string): boolean => ran[endpoint]!.every(outcome => outcome.status === 'completed')
  for (const lane of ['compat', 'openrouter']) {
    const accept = seen.filter(entry => entry.endpoint === `${lane}-accept`).map(entry => entry.body.prompt_cache_key)
    check(`${lane}: both turns send the same minted prompt_cache_key`, accept.length === 2 && typeof accept[0] === 'string' && accept[0] === accept[1], JSON.stringify(accept))
    check(`${lane}: a 400 that names the field is retried once without it and remembered for the next turn, and both turns are answered`, JSON.stringify(keys(`${lane}-reject`)) === '[true,false,false]' && answered(`${lane}-reject`), shown(`${lane}-reject`, ran[`${lane}-reject`]))
  }
  check('an unrelated 400 is not retried as a cache refusal', keys('compat-unrelated').length === 2, shown('compat-unrelated'))
  check('a 422 naming the field as an unknown field in an unprocessable body is retried once without it', JSON.stringify(keys('compat-unprocessable')) === '[true,false,false]' && answered('compat-unprocessable'), shown('compat-unprocessable', ran['compat-unprocessable']))
  check('an unrelated 422 is not retried as a cache refusal', keys('compat-unrelated-unprocessable').length === 2, shown('compat-unrelated-unprocessable'))
  check('a 422 whose validation detail locates the field (detail[].loc) is retried once without it', JSON.stringify(keys('compat-extra-forbidden')) === '[true,false,false]' && answered('compat-extra-forbidden'), shown('compat-extra-forbidden', ran['compat-extra-forbidden']))
  for (const endpoint of ['compat-expected-list', 'compat-schema-dump', 'compat-prefixed-field']) check(`${endpoint.slice(7)}: a refusal of another field that lists prompt_cache_key among the accepted ones is not a cache refusal: no retry, and the next turn still sends the key and is answered`, JSON.stringify(keys(endpoint)) === '[true,true]' && ran[endpoint]![1]!.status === 'completed', shown(endpoint, ran[endpoint]))
  check('"the following request parameters are not supported: prompt_cache_key" is a cache refusal: one retry, both turns answered, the next turn without it', JSON.stringify(keys('compat-not-supported')) === '[true,false,false]' && answered('compat-not-supported'), shown('compat-not-supported', ran['compat-not-supported']))
  check('"prompt_cache_key: Extra inputs are not permitted" is a cache refusal: one retry without the field', JSON.stringify(keys('compat-subject-first')) === '[true,false,false]' && answered('compat-subject-first'), shown('compat-subject-first', ran['compat-subject-first']))
  check('each endpoint is asked with the field first, so one endpoint refusal never disables another', endpoints.every(endpoint => keys(endpoint)[0] === true), JSON.stringify(Object.fromEntries(endpoints.map(endpoint => [endpoint, keys(endpoint)]))))
  const before = seen.length
  await twoTurns('compat-reject')
  check('a later session asks a refusing endpoint again with the field, then remembers the refusal', JSON.stringify(seen.slice(before).map(entry => typeof entry.body.prompt_cache_key === 'string')) === '[true,false,false]', JSON.stringify(seen.slice(before).map(entry => entry.body.prompt_cache_key)))
} finally {
  server.stop(true)
}
console.log(`prompt cache delivery: ${failures} failed`)
process.exit(failures ? 1 : 0)
