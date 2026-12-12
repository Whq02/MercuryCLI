import { createServer } from 'node:http'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const DEAR = 'claude-opus-4-8'
const UNCOUNTED = 'claude-haiku-5-5'
const UNRECORDED = 'claude-proof-0'
const NO_COUNT_CALL = 'kimi-k3'
const GPT = 'gpt-5.5'
const GEMINI = 'gemini-3.5-flash'
const BUDGET = 3
const TOKENS_A_PAGE = 1_500
const REPLY_TOKENS = 4_096
const GO = proofMark('go')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

function blankPdf(pages: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, at) => `${at + 3} 0 R`).join(' ')}] >>`, ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')]
  const offsets: number[] = []
  let text = '%PDF-1.4\n'
  for (const [at, body] of objects.entries()) {
    offsets.push(text.length)
    text += `${at + 1} 0 obj\n${body}\nendobj\n`
  }
  return Buffer.from(`${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`, 'latin1')
}

const pagesIn = (sent: string): number => (sent.match(/JVBERi0xLjQK[A-Za-z0-9+/]*={0,2}/g) ?? []).reduce((pages, pdf) => pages + Buffer.from(pdf, 'base64').toString('latin1').split('/Type /Page ').length - 1, 0)
const sse = (events: unknown[]): string => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')

const AT_THE_LIMIT = { input_tokens: 1000, output_tokens: 2000 }
const counts: { model: string; pages: number; alone: boolean }[] = []
const read: { model: string; pages: number }[] = []
const reading: (() => void)[] = []
let agentCalls = 0
const reached: string[] = []
const release: Record<string, () => void> = {}
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', async () => {
    const path = (request.url ?? '').split('?')[0]!
    const json = (status: number, body: unknown): void => void response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (request.method === 'GET') return json(200, path.startsWith('/v1beta') ? { models: [{ name: `models/${GEMINI}`, displayName: 'Gemini proof', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1_000_000, outputTokenLimit: 65_536 }] } : { object: 'list', data: [{ id: GPT, object: 'model' }] })
    const sent = Buffer.concat(chunks).toString('utf8')
    const asked = JSON.parse(sent) as { model?: string; stream?: boolean; system?: unknown; tools?: unknown; instructions?: unknown; systemInstruction?: unknown; messages?: unknown[]; input?: unknown[]; contents?: unknown[] }
    const model = asked.model ?? decodeURIComponent(path.split('/models/')[1]?.split(':')[0] ?? '')
    const pages = pagesIn(sent)
    if (/\/count_tokens$|\/input_tokens$|:countTokens$/.test(path)) {
      counts.push({ model, pages, alone: (asked.messages ?? asked.input ?? asked.contents)?.length === 1 && asked.system === undefined && asked.tools === undefined && asked.instructions === undefined && asked.systemInstruction === undefined })
      if (model === UNCOUNTED || model === UNRECORDED) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'This gateway counts nothing.' } })
      return json(200, { input_tokens: pages * TOKENS_A_PAGE, totalTokens: pages * TOKENS_A_PAGE })
    }
    if (pages > 0) {
      read.push({ model, pages })
      await new Promise<void>(go => { reading.push(go) })
    }
    const usage = { input_tokens: pages * TOKENS_A_PAGE, output_tokens: 10 }
    if (path === '/v1/responses') {
      const item = { type: 'message', id: 'msg_proof', role: 'assistant', content: [{ type: 'output_text', text: 'Blank.' }] }
      return void response.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse([
        { type: 'response.created', response: { id: 'resp_proof' } },
        { type: 'response.output_item.added', item: { ...item, content: [] } },
        { type: 'response.output_text.delta', delta: 'Blank.' },
        { type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id: 'resp_proof', usage: { ...usage, input_tokens_details: { cached_tokens: 0 } } } },
      ]))
    }
    if (path.endsWith(':streamGenerateContent')) {
      return void response.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse([
        { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Blank.' }] } }] },
        { candidates: [{ index: 0, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: usage.input_tokens, cachedContentTokenCount: 0, candidatesTokenCount: usage.output_tokens, totalTokenCount: usage.input_tokens + usage.output_tokens } },
      ]))
    }
    const ending = /PROOF:(stops-at-the-limit|cut-mid-reply)/.exec(JSON.stringify(asked.messages))?.[1]
    if (ending !== undefined) {
      reached.push(ending)
      await new Promise<void>(go => { release[ending] = go })
      return anthropicReply(response, asked.stream === true, ending === 'cut-mid-reply' ? { model, usage: { input_tokens: 1000, output_tokens: 1 }, text: 'Half a', cut: true } : { model, usage: AT_THE_LIMIT, text: 'As far as the limit', stop: 'max_tokens' })
    }
    if (pages === 0) return anthropicReply(response, asked.stream === true, { model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(agentCalls++ === 0 ? { shell: holdOpen(GO) } : {}) })
    anthropicReply(response, asked.stream === true, { model, usage, text: 'Blank.' })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))
const address = `http://127.0.0.1:${(provider.address() as { port: number }).port}`

async function runAt(day: string, effective: string): Promise<void> {
  counts.length = read.length = reached.length = agentCalls = 0
  const clock = `Date.now = () => ${Date.parse(day + 'T12:00:00Z')} + Math.floor(performance.now())`
  const box = openCloudBox('cloud budget holds', {
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(clock)}`,
    ANTHROPIC_API_KEY: 'proof-key-budget-holds-not-a-real-key', ANTHROPIC_BASE_URL: address,
    OPENAI_API_KEY: 'proof-key-budget-holds-not-a-real-key', MERCURY_OPENAI_API_BASE: `${address}/v1`,
    GEMINI_API_KEY: 'proof-key-budget-holds-not-a-real-key', MERCURY_GEMINI_API_BASE: `${address}/v1beta`,
  })
  try {
    const run = box.agent(['--model-budget', String(BUDGET), '--model', DEAR, '--also-model', [UNCOUNTED, UNRECORDED, NO_COUNT_CALL, GPT, GEMINI].join(',')], 'Wait for the proof.')
    const runner = await run.runner()
    await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
    const short = blankPdf(10), long = blankPdf(100), longest = blankPdf(600)
    const carrying = (model: string, pdf: Buffer): string => box.call(model, [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } }, { type: 'text', text: 'What does this say?' }], { maxOutputTokensOverride: REPLY_TOKENS })
    type Answered = Awaited<ReturnType<typeof box.asRunner>>[number]
    const spentBy = (answered: Answered) => (answered.frames.at(-1)?.spend ?? []) as { model: string; inputTokens: number; outputTokens: number; costUSD: number; estimated?: true }[]
    const refusal = (answered: Answered): string => String(answered.frames[0]?.refused ?? '')
    const countsOf = (model: string) => counts.filter(count => count.model === model)
    const settled = async (body: string, arrived: () => boolean, let_go: () => void) => {
      const spent = box.ledger(runner).spentUsd
      let answered: Answered | undefined
      const asking = box.asRunner(runner, [body]).then(answers => { answered = answers[0] })
      await until('the call to reach the provider or be refused', () => arrived() || answered !== undefined)
      const heldUsd = box.ledger(runner).spentUsd - spent
      let_go()
      await asking
      return { heldUsd, chargedUsd: box.ledger(runner).spentUsd - spent, answered: answered! }
    }
    const reads = (model: string, pdf: Buffer) => {
      const before = read.length
      return settled(carrying(model, pdf), () => read.length > before, () => reading.shift()?.())
    }
    const priceOf = (answered: Answered): number => spentBy(answered).reduce((sum, row) => sum + row.costUSD, 0)

    const first = await reads(DEAR, long)
    const counted = 100 * TOKENS_A_PAGE, held = counted + counted * 5 / 100
    const billed = spentBy(first.answered)
    check(`a 100-page PDF of ${long.length} bytes on a model whose whole 1M-token window costs more than the $${BUDGET} budget goes through: the provider is asked to count the document alone, the call is held at that count and Mercury's 5% more, and it is charged the ${counted} tokens the provider reported`,
      first.answered.status === 200 && countsOf(DEAR).length === 1 && countsOf(DEAR)[0]!.pages === 100 && countsOf(DEAR)[0]!.alone && read.at(-1)?.pages === 100
      && first.heldUsd >= held * 5e-6 && first.heldUsd < BUDGET && billed.length === 1 && billed[0]!.inputTokens === counted && billed[0]!.estimated !== true && Math.abs(first.chargedUsd - billed[0]!.costUSD) < 1e-9 && first.chargedUsd < first.heldUsd,
      { status: first.answered.status, counts: countsOf(DEAR), read, heldUsd: first.heldUsd, chargedUsd: first.chargedUsd, billed, text: first.answered.text.slice(0, 500) })

    const before = box.ledger(runner)
    const sentBefore = read.length
    const pair = box.asRunner(runner, [carrying(DEAR, long), carrying(DEAR, long)])
    await until('one of the two to reach the provider', () => read.length > sentBefore)
    await until('the other to wait for room', () => rowsOf(run, 'model-wait').length > 0)
    reading.shift()!()
    const both = await pair
    const went = both.filter(answer => answer.status === 200), stopped = both.filter(answer => answer.status === 402)
    check('the same PDF sent twice more at once is counted no second time and held one call at a time: one goes through, and the other, which no longer fits what is left, is refused in words that name the count it is held at, what is spent and the budget',
      went.length === 1 && stopped.length === 1 && countsOf(DEAR).length === 1 && read.length === sentBefore + 1
      && refusal(stopped[0]!).includes(`held at ${held} tokens by the provider’s count`) && refusal(stopped[0]!).includes(`$${BUDGET.toFixed(2)} model budget`) && refusal(stopped[0]!).includes('No model call was started')
      && Math.abs(box.ledger(runner).spentUsd - before.spentUsd - priceOf(went[0]!)) < 1e-9 && box.ledger(runner).calls === before.calls + 1,
      { statuses: both.map(answer => answer.status), counts: countsOf(DEAR), refused: stopped.map(refusal), before, after: box.ledger(runner) })

    const whole = await reads(UNCOUNTED, long)
    check('where the count call answers 404 the call is held as the model’s whole window, which fits here: it goes through and is charged what the provider reported',
      whole.answered.status === 200 && countsOf(UNCOUNTED).length === 1 && whole.heldUsd > 10 * whole.chargedUsd && spentBy(whole.answered)[0]?.inputTokens === counted && Math.abs(whole.chargedUsd - priceOf(whole.answered)) < 1e-9,
      { status: whole.answered.status, counts: countsOf(UNCOUNTED), heldUsd: whole.heldUsd, chargedUsd: whole.chargedUsd, spend: spentBy(whole.answered) })

    const untouched = box.ledger(runner)
    const sentUntouched = read.length
    const [unrecorded, uncountable] = await box.asRunner(runner, [carrying(UNRECORDED, long), carrying(NO_COUNT_CALL, long)])
    check('a failed count on a priced model whose context window Mercury has no record of is refused in words that name the count call’s answer and the model, and the provider is sent no call',
      unrecorded?.status === 402 && refusal(unrecorded).includes('Anthropic’s count call answered 404') && refusal(unrecorded).includes(`no context window on record for ${UNRECORDED}`) && refusal(unrecorded).includes('No model call was started') && countsOf(UNRECORDED).length === 1,
      { status: unrecorded?.status, refused: unrecorded && refusal(unrecorded), counts: countsOf(UNRECORDED) })
    check('on a road whose provider has no count call the same PDF is held as the model’s whole window and refused in words that say so, and no provider is asked anything',
      uncountable?.status === 402 && refusal(uncountable).includes('-token window because it carries a document and its provider has no call that counts one') && refusal(uncountable).includes(`$${BUDGET.toFixed(2)} model budget`) && countsOf(NO_COUNT_CALL).length === 0
      && read.length === sentUntouched && box.ledger(runner).spentUsd === untouched.spentUsd,
      { status: uncountable?.status, refused: uncountable && refusal(uncountable), counts: countsOf(NO_COUNT_CALL), untouched, after: box.ledger(runner) })

    for (const [model, most, margin] of [[GPT, long, 0], [GEMINI, longest, 5]] as const) {
      const served = model === GEMINI ? effective : model
      const small = await reads(model, short)
      const [large] = await box.asRunner(runner, [carrying(model, most)])
      const pages = most === long ? 100 : 600
      check(`${day}: on ${model} via ${served} a 10-page PDF is counted by its provider, read by it and charged the ${10 * TOKENS_A_PAGE} tokens it reported, and a ${pages}-page one that does not fit what is left is refused at the count ${margin === 0 ? 'as the provider gave it' : 'and Mercury’s 5% more'}`,
        small.answered.status === 200 && countsOf(served).map(count => count.pages).join() === `10,${pages}` && countsOf(served).every(count => count.alone) && read.at(-1)?.model === served && read.at(-1)?.pages === 10
        && spentBy(small.answered)[0]?.model === served && spentBy(small.answered)[0]?.inputTokens === 10 * TOKENS_A_PAGE && Math.abs(small.chargedUsd - priceOf(small.answered)) < 1e-9 && small.heldUsd > small.chargedUsd
        && (model !== GEMINI || Math.abs(small.chargedUsd - (served === GEMINI ? 0.02259 : 0.0112875)) < 1e-9)
        && large?.status === 402 && refusal(large).includes(`held at ${pages * TOKENS_A_PAGE * (100 + margin) / 100} tokens by the provider’s count`),
        { status: small.answered.status, counts: countsOf(served), read: read.at(-1), heldUsd: small.heldUsd, chargedUsd: small.chargedUsd, spend: spentBy(small.answered), refused: large && refusal(large), text: small.answered.text.slice(0, 600) })
    }

    const [words] = await box.asRunner(runner, [box.call(GPT, [{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'A page of words.' } }, { type: 'text', text: 'What does this say?' }], { maxOutputTokensOverride: REPLY_TOKENS })])
    check('a document that is no PDF, on a road where Mercury asks for a count of PDFs alone, is held as the model’s whole window and refused in words that say so, with no count asked',
      words?.status === 402 && refusal(words).includes('-token window because it carries a document and Mercury asks OpenAI to count a PDF alone') && countsOf(GPT).length === 2,
      { status: words?.status, refused: words && refusal(words), counts: countsOf(GPT) })

    const asked = counts.length, made = box.ledger(runner).calls
    const [heavy] = await box.asRunner(runner, [box.call(DEAR, [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: blankPdf(7).toString('base64') } }, { type: 'text', text: 'x'.repeat(1_500_000) }], { maxOutputTokensOverride: REPLY_TOKENS })])
    check('a call whose text alone no longer fits what is left is refused before its document is counted: the provider is asked for no count and the call is not one of the runner’s calls',
      heavy?.status === 402 && refusal(heavy).includes('before its document is counted') && refusal(heavy).includes('No model call was started') && counts.length === asked && box.ledger(runner).calls === made,
      { status: heavy?.status, refused: heavy && refusal(heavy), counts: counts.length, asked, calls: box.ledger(runner).calls, made })

    const ending = (name: string, options?: Record<string, unknown>) => settled(box.call(DEAR, [{ type: 'text', text: `PROOF:${name}` }], options), () => reached.includes(name), () => release[name]?.())
    const limit = await ending('stops-at-the-limit')
    const told = limit.answered.frames.filter(frame => (frame.yield as { apiError?: string } | undefined)?.apiError === 'max_output_tokens').length
    const usage = spentBy(limit.answered)
    check(`a reply the provider ends at max_tokens with its usage reported is charged that usage: the runner is told the reply stopped at the limit, the one spend row carries the provider's ${AT_THE_LIMIT.input_tokens} input and ${AT_THE_LIMIT.output_tokens} output tokens, and the ledger moves by its price, not by the larger hold`, limit.answered.status === 200 && told === 1 && usage.length === 1 && usage[0]!.inputTokens === AT_THE_LIMIT.input_tokens && usage[0]!.outputTokens === AT_THE_LIMIT.output_tokens && usage[0]!.estimated !== true && Math.abs(limit.chargedUsd - usage[0]!.costUSD) < 1e-9 && limit.heldUsd > limit.chargedUsd, { status: limit.answered.status, told, usage, heldUsd: limit.heldUsd, chargedUsd: limit.chargedUsd })

    const cut = await ending('cut-mid-reply', { maxOutputTokensOverride: REPLY_TOKENS })
    const failed = cut.answered.frames.filter(frame => (frame.yield as { isApiErrorMessage?: boolean } | undefined)?.isApiErrorMessage === true).length
    check('a reply cut before the provider reported its usage is charged its whole hold, the part the provider never reported as an estimate, and the runner is told the call failed', cut.answered.status === 200 && failed === 1 && spentBy(cut.answered).at(-1)?.estimated === true && cut.heldUsd > 0 && Math.abs(cut.chargedUsd - cut.heldUsd) < 1e-9, { status: cut.answered.status, failed, spend: spentBy(cut.answered), heldUsd: cut.heldUsd, chargedUsd: cut.chargedUsd, frames: cut.answered.text.slice(-500) })

    const last = box.ledger(runner)
    await box.sh(`touch ${GO}`)
    const ended = await run.ended
    const model = rowsOf(ended, 'model').at(-1) as { calls?: number; spentUsd?: number } | undefined
    check(`the agent finishes inside the budget, its model row counting its own two calls, the seven that were made and the three that were refused after the provider was asked to count for them, with ${counts.length} count requests in all`, ended.code === 0 && ended.stray.length === 0 && model?.calls === 12 && counts.length === 7 && (model.spentUsd ?? 0) > last.spentUsd && (model.spentUsd ?? Infinity) <= BUDGET, { code: ended.code, stray: ended.stray, model, last, counts: counts.length, err: ended.err.slice(-600) })
  } finally {
    await box.close()
  }
}

try {
  await runAt('2026-10-07', GEMINI)
  await runAt('2026-10-08', 'gemini-3.6-flash')
  await runAt('2026-10-09', 'gemini-3.6-flash')
} finally {
  provider.closeAllConnections()
  provider.close()
}

console.log(failures === 0 ? '✅ cloud budget holds: a call that carries a document is held at what its provider counts the document to weigh, or as the model’s whole window where nothing counts it, one that does not fit the budget is refused in words, and a reply is charged the usage its provider reported whatever stopped it' : `❌ cloud budget holds: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
