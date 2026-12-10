import { createServer } from 'node:http'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const CLAUDE = 'claude-opus-4-8'
const GPT = 'gpt-5.5'
const MOST_USES = 8
const FEE_USD = 0.01
const GO = proofMark('go')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const sse = (events: unknown[]): string => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
type Sent = { tools?: { type?: string; name?: string; max_uses?: number }[]; max_tool_calls?: number }
const searching: Record<string, Sent> = {}
const reached: string[] = []
const release: Record<string, () => void> = {}
let agentCalls = 0
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', async () => {
    const path = (request.url ?? '').split('?')[0]!
    if (request.method === 'GET') return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: GPT, object: 'model' }] }))
    const sent = Buffer.concat(chunks).toString('utf8')
    const asked = JSON.parse(sent) as Sent & { model: string; stream?: boolean }
    if (!sent.includes('PROOF:')) return anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(agentCalls++ === 0 ? { shell: holdOpen(GO) } : {}) })
    const searches = sent.includes('PROOF:search')
    if (searches) searching[asked.model] = { tools: asked.tools, max_tool_calls: asked.max_tool_calls }
    reached.push(asked.model)
    await new Promise<void>(go => { release[asked.model] = go })
    if (path !== '/v1/responses') return anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, text: 'Found.' })
    const item = { type: 'message', id: 'msg_proof', role: 'assistant', content: [{ type: 'output_text', text: 'Found.' }] }
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse([
      { type: 'response.created', response: { id: 'resp_proof' } },
      ...(searches ? [1, 2, 3] : []).map(at => ({ type: 'response.output_item.done', item: { type: 'web_search_call', id: `ws_${at}`, status: 'completed', action: { type: 'search', query: `proof ${at}` } } })),
      { type: 'response.output_item.added', item: { ...item, content: [] } },
      { type: 'response.output_text.delta', delta: 'Found.' },
      { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { id: 'resp_proof', usage: { input_tokens: 1200, output_tokens: 30, input_tokens_details: { cached_tokens: 0 } } } },
    ]))
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))
const address = `http://127.0.0.1:${(provider.address() as { port: number }).port}`

const box = openCloudBox('cloud search uses', { ANTHROPIC_API_KEY: 'proof-key-search-uses-not-a-real-key', ANTHROPIC_BASE_URL: address, OPENAI_API_KEY: 'proof-key-search-uses-not-a-real-key', MERCURY_OPENAI_API_BASE: `${address}/v1` })
try {
  const run = box.agent(['--model-budget', '20', '--model', CLAUDE, '--also-model', GPT], 'Wait for the proof.')
  const runner = await run.runner()
  await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
  const asking = (model: string, searches: boolean): string => box.call(model, [{ type: 'text', text: searches ? 'PROOF:search for it' : 'PROOF:answer it now' }], {
    maxOutputTokensOverride: 4096,
    extraToolSchemas: [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 1000, max_content_tokens: 1_000_000 }, { type: 'code_execution_20250825', name: 'code_execution' }],
    ...(searches ? { nativeWebSearch: { maxUses: 100_000 } } : {}),
  })
  const settled = async (model: string, searches: boolean) => {
    const spent = box.ledger(runner).spentUsd, before = reached.length
    const answering = box.asRunner(runner, [asking(model, searches)])
    await until(`the ${model} call to reach its provider`, () => reached.length > before)
    const heldUsd = box.ledger(runner).spentUsd - spent
    release[model]!()
    const [answered] = await answering
    const spend = (answered!.frames.at(-1)?.spend ?? []) as { webSearchRequests: number; costUSD: number }[]
    return { heldUsd, chargedUsd: box.ledger(runner).spentUsd - spent, status: answered!.status, spend }
  }

  const feeHeld = (held: { heldUsd: number }, plain: { heldUsd: number }): boolean => Math.abs(held.heldUsd - plain.heldUsd - MOST_USES * FEE_USD) < 0.001

  const claudePlain = await settled(CLAUDE, false)
  const claude = await settled(CLAUDE, true)
  check(`a runner that asks Anthropic for 100000 searches and names a fetch and a code tool of the provider’s reaches the provider with the one search tool, at ${MOST_USES} uses, and the call is held the fee of ${MOST_USES} searches above the same call without search`,
    claude.status === 200 && JSON.stringify(searching[CLAUDE]!.tools) === JSON.stringify([{ type: 'web_search_20250305', name: 'web_search', max_uses: MOST_USES }]) && feeHeld(claude, claudePlain),
    { status: claude.status, sent: searching[CLAUDE], heldUsd: claude.heldUsd, withoutSearch: claudePlain.heldUsd })

  const gptPlain = await settled(GPT, false)
  const gpt = await settled(GPT, true)
  check(`the same call on the OpenAI Responses road reaches the provider with the one search tool and max_tool_calls ${MOST_USES}, is held the fee of ${MOST_USES} searches above the same call without search, and is charged the fee of the 3 the provider made above it`,
    gpt.status === 200 && JSON.stringify(searching[GPT]!.tools) === JSON.stringify([{ type: 'web_search' }]) && searching[GPT]!.max_tool_calls === MOST_USES && feeHeld(gpt, gptPlain)
    && gpt.spend.length === 1 && gpt.spend[0]!.webSearchRequests === 3 && Math.abs(gpt.chargedUsd - gpt.spend[0]!.costUSD) < 1e-9 && Math.abs(gpt.chargedUsd - gptPlain.chargedUsd - 3 * FEE_USD) < 1e-9,
    { status: gpt.status, sent: searching[GPT], heldUsd: gpt.heldUsd, withoutSearch: gptPlain.heldUsd, chargedUsd: gpt.chargedUsd, chargedWithoutSearch: gptPlain.chargedUsd, spend: gpt.spend })

  await box.sh(`touch ${GO}`)
  const ended = await run.ended
  check('the agent finishes', ended.code === 0 && ended.stray.length === 0, { code: ended.code, stray: ended.stray, err: ended.err.slice(-600) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud search uses: a relayed call reaches its provider with Mercury’s one search tool at eight uses on both roads, held and charged at the provider’s fee a search' : `❌ cloud search uses: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
