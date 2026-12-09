#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withLiveRunner } from '../lib/builtProduct.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'the fee is OPENAI_WEB_SEARCH_TOOL_PER_CALL in src/models/usage/modelCost.ts, from the Tools table of https://developers.openai.com/api/docs/pricing; the count of searches is the web_search_call items settleAttemptUsage reads in src/models/roads/openai/call-model/attemptSettle.ts'
const MODEL = 'gpt-5.5'
const PAGE_FEE_USD = 10 / 1000
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

type Body = { tools?: { type?: string; name?: string }[]; input?: { type?: string }[] }
const answered: Record<string, number> = {}
const searchTools: Record<string, unknown[]> = {}
const sse = (events: unknown[]): Response => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
const said = (text: string) => ({ type: 'message', id: 'msg_proof', role: 'assistant', content: [{ type: 'output_text', text }] })
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const [, session = ''] = new URL(request.url).pathname.split('/')
    if (request.method === 'GET') return Response.json({ data: [{ id: MODEL, supported_reasoning_levels: ['low', 'medium', 'high', 'max'], visibility: 'list', supported_in_api: true, context_window: 200_000 }] })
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
      return sse([{ type: 'response.created', response: { id: 'resp_proof' } }, { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_proof_1', name: 'WebSearch', arguments: JSON.stringify({ query: 'proof' }) } }, done])
    }
    return sse([{ type: 'response.created', response: { id: 'resp_proof' } }, { type: 'response.output_text.delta', delta: 'Done.' }, { type: 'response.output_item.done', item: said('Done.') }, done])
  },
})

type Outcome = { status?: string; cost_usd?: number; models?: Record<string, { cost_usd?: number; web_searches?: number }> }
function session(name: string, prompt: string, env: Record<string, string>): Promise<Outcome> {
  return withLiveRunner(
    async runner => {
      await runner.prompt(prompt)
      return (await runner.waitFor(`the ${name} turn ends`, row => row.type === 'outcome', 60_000)) as Outcome
    },
    { argv: ['--model', MODEL, '--allowed-tools', 'WebSearch', '--mode', 'sovereign'], env },
  )
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'openai-search-fee-')))
const home = join(scratch, 'home'), config = join(home, '.mercury')
mkdirSync(config, { recursive: true })
writeFileSync(join(config, '.openai-auth.json'), JSON.stringify({ version: 1, preferredSource: 'chatgpt-subscription', tokens: { idToken: 'proof-id-token-not-real', accessToken: 'proof-access-token-not-real', refreshToken: 'proof-refresh-token-not-real', planType: 'plus', accessTokenExpiresAtMs: Date.now() + 24 * 3600_000 } }), { mode: 0o600 })
const base = `http://127.0.0.1:${server.port}`
const onAKey = (name: string): Record<string, string> => ({ OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `${base}/${name}/v1` })

try {
  const [plain, searched, signedIn] = await Promise.all([
    session('plain', 'Answer Done.', onAKey('plain')),
    session('searched', 'PROOF:search the web for proof.', onAKey('searched')),
    session('signed-in', 'PROOF:search the web for proof.', { HOME: home, MERCURY_CONFIG_DIR: config, MERCURY_OPENAI_CHATGPT_BASE: `${base}/signed-in` }),
  ])
  const aRequest = (plain.cost_usd ?? NaN) / (answered.plain ?? NaN)
  const feeOf = (outcome: Outcome, name: string): number => (outcome.cost_usd ?? NaN) - (answered[name] ?? NaN) * aRequest
  check('a turn on an OpenAI key with no search is priced by its tokens alone', plain.status === 'completed' && aRequest > 0 && plain.models?.[MODEL]?.web_searches === 0, JSON.stringify({ plain, answered }))
  check(`a turn on an OpenAI key whose WebSearch made one native search is charged the page's $${PAGE_FEE_USD.toFixed(2)} for it above its tokens`, searched.status === 'completed' && JSON.stringify(searchTools.searched) === JSON.stringify([{ type: 'web_search' }]) && searched.models?.[MODEL]?.web_searches === 1 && Math.abs(feeOf(searched, 'searched') - PAGE_FEE_USD) < 1e-9, JSON.stringify({ searched, answered, aRequest, fee: feeOf(searched, 'searched'), tools: searchTools.searched }))
  check('the same turn on a ChatGPT sign-in shows the same figure: the price is the model’s, tokens and search alike', signedIn.status === 'completed' && signedIn.models?.[MODEL]?.web_searches === 1 && Math.abs(feeOf(signedIn, 'signed-in') - PAGE_FEE_USD) < 1e-9, JSON.stringify({ signedIn, answered, fee: feeOf(signedIn, 'signed-in') }))
} finally {
  server.stop(true)
  removeScratch(scratch)
}
console.log(`openai search fee: ${failures} failed`)
process.exit(failures ? 1 : 0)
