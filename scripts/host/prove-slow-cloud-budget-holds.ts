import { createServer } from 'node:http'
import { anthropicReply, holdOpen, openCloudBox, rowsOf, until } from './cloudBox.ts'

const DEAR = 'claude-opus-4-8'
const CHEAP = 'claude-haiku-5-5'
const UNRECORDED = 'claude-proof-0'
const BUDGET = 2
const PAGES = 100
const TOKENS_A_PAGE = 1_500
const GO = '/tmp/proof-go'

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

const pdf = blankPdf(PAGES)
const AT_THE_LIMIT = { input_tokens: 1000, output_tokens: 2000 }
type Asked = { model: string; stream?: boolean; messages: { content: unknown }[] }
const pagesIn = (asked: Asked): number[] => asked.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter((block): block is { type: 'document'; source: { data: string } } => (block as { type?: unknown }).type === 'document').map(block => Buffer.from(block.source.data, 'base64').toString('latin1').split('/Type /Page ').length - 1)

const documents: { model: string; pages: number }[] = []
let agentCalls = 0
let documentsAtOnce = 0, mostDocumentsAtOnce = 0
const reached: string[] = []
const release: Record<string, () => void> = {}
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', async () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked
    const pages = pagesIn(asked).reduce((sum, count) => sum + count, 0)
    const ending = /PROOF:(stops-at-the-limit|cut-mid-reply)/.exec(JSON.stringify(asked.messages))?.[1]
    if (ending !== undefined) {
      reached.push(ending)
      await new Promise<void>(go => { release[ending] = go })
      return anthropicReply(response, asked.stream === true, ending === 'cut-mid-reply' ? { model: asked.model, usage: { input_tokens: 1000, output_tokens: 1 }, text: 'Half a', cut: true } : { model: asked.model, usage: AT_THE_LIMIT, text: 'As far as the limit', stop: 'max_tokens' })
    }
    if (pages === 0) return anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(agentCalls++ === 0 ? { shell: holdOpen(GO) } : {}) })
    documents.push({ model: asked.model, pages })
    mostDocumentsAtOnce = Math.max(mostDocumentsAtOnce, ++documentsAtOnce)
    await new Promise(read => setTimeout(read, 300))
    documentsAtOnce--
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: pages * TOKENS_A_PAGE, output_tokens: 10 }, text: 'Blank.' })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud budget holds', { ANTHROPIC_API_KEY: 'proof-key-budget-holds-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const run = box.agent(['--model-budget', String(BUDGET), '--model', DEAR, '--also-model', `${CHEAP},${UNRECORDED}`], 'Wait for the proof.')
  const runner = await run.runner()
  await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
  const reading = (model: string): string => box.call(model, [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } }, { type: 'text', text: 'What does this say?' }])
  const spentBy = (answered: { frames: Record<string, unknown>[] }) => (answered.frames.at(-1)?.spend ?? []) as { inputTokens: number; outputTokens: number; costUSD: number; estimated?: true }[]

  const before = box.ledger(runner)
  const dear = await box.asRunner(runner, Array.from({ length: 4 }, () => reading(DEAR)))
  const words = dear.map(answer => String(answer.frames[0]?.refused ?? ''))
  check(`four calls sent at once, each carrying a ${PAGES}-page PDF of ${pdf.length} bytes, on a model whose whole window costs more than the $${BUDGET} budget: each is refused in words that name the document, the window it is held at and the budget, and the provider is sent nothing`, dear.every(answer => answer.status === 402) && words.every(said => said.includes('carries a document') && said.includes('-token window') && said.includes(`$${BUDGET.toFixed(2)} model budget`) && said.includes('No model call was started')) && documents.length === 0 && box.ledger(runner).spentUsd === before.spentUsd, { statuses: dear.map(answer => answer.status), words: words[0], documents, before, after: box.ledger(runner) })

  const [unrecorded] = await box.asRunner(runner, [reading(UNRECORDED)])
  const said = String(unrecorded?.frames[0]?.refused ?? '')
  check('the same call on a priced model whose context window Mercury has no record of is refused in words that name the model, and the provider is sent nothing', unrecorded?.status === 402 && said.includes(`no context window on record for ${UNRECORDED}`) && said.includes('No model call was started') && documents.length === 0 && box.ledger(runner).spentUsd === before.spentUsd, { status: unrecorded?.status, said, documents })

  const cheap = await box.asRunner(runner, Array.from({ length: 4 }, () => reading(CHEAP)))
  const billed = cheap.flatMap(spentBy)
  const after = box.ledger(runner)
  check(`the same four calls on a model whose whole window fits the budget are held one at a time: the provider reads the ${PAGES} pages of one before the next is sent, and each is charged the ${PAGES * TOKENS_A_PAGE} tokens the provider billed`, cheap.every(answer => answer.status === 200) && documents.length === 4 && documents.every(sent => sent.model === CHEAP && sent.pages === PAGES) && mostDocumentsAtOnce === 1 && billed.length === 4 && billed.every(row => row.inputTokens === PAGES * TOKENS_A_PAGE && row.estimated !== true) && Math.abs(after.spentUsd - before.spentUsd - billed.reduce((sum, row) => sum + row.costUSD, 0)) < 1e-9 && rowsOf(run, 'model-wait').length > 0, { statuses: cheap.map(answer => answer.status), documents, mostDocumentsAtOnce, billed, before, after, waits: rowsOf(run, 'model-wait').length, first: cheap[0]?.text.slice(0, 600) })

  const settled = async (ending: string, options?: Record<string, unknown>) => {
    const spent = box.ledger(runner).spentUsd
    let answered: Awaited<ReturnType<typeof box.asRunner>>[number] | undefined
    const asking = box.asRunner(runner, [box.call(DEAR, [{ type: 'text', text: `PROOF:${ending}` }], options)]).then(answers => { answered = answers[0] })
    await until(`the ${ending} call to reach the provider or be refused`, () => reached.includes(ending) || answered !== undefined)
    const heldUsd = box.ledger(runner).spentUsd - spent
    release[ending]?.()
    await asking
    return { heldUsd, chargedUsd: box.ledger(runner).spentUsd - spent, answered: answered! }
  }

  const limit = await settled('stops-at-the-limit')
  const told = limit.answered.frames.filter(frame => (frame.yield as { apiError?: string } | undefined)?.apiError === 'max_output_tokens').length
  const usage = spentBy(limit.answered)
  check(`a reply the provider ends at max_tokens with its usage reported is charged that usage: the runner is told the reply stopped at the limit, the one spend row carries the provider's ${AT_THE_LIMIT.input_tokens} input and ${AT_THE_LIMIT.output_tokens} output tokens, and the ledger moves by its price, not by the larger hold`, limit.answered.status === 200 && told === 1 && usage.length === 1 && usage[0]!.inputTokens === AT_THE_LIMIT.input_tokens && usage[0]!.outputTokens === AT_THE_LIMIT.output_tokens && usage[0]!.estimated !== true && Math.abs(limit.chargedUsd - usage[0]!.costUSD) < 1e-9 && limit.heldUsd > limit.chargedUsd, { status: limit.answered.status, told, usage, heldUsd: limit.heldUsd, chargedUsd: limit.chargedUsd })

  const cut = await settled('cut-mid-reply', { maxOutputTokensOverride: 4096 })
  const failed = cut.answered.frames.filter(frame => (frame.yield as { isApiErrorMessage?: boolean } | undefined)?.isApiErrorMessage === true).length
  check('a reply cut before the provider reported its usage is charged its whole hold, the part the provider never reported as an estimate, and the runner is told the call failed', cut.answered.status === 200 && failed === 1 && spentBy(cut.answered).at(-1)?.estimated === true && cut.heldUsd > 0 && Math.abs(cut.chargedUsd - cut.heldUsd) < 1e-9, { status: cut.answered.status, failed, spend: spentBy(cut.answered), heldUsd: cut.heldUsd, chargedUsd: cut.chargedUsd, frames: cut.answered.text.slice(-500) })

  const last = box.ledger(runner)
  await box.sh(`touch ${GO}`)
  const ended = await run.ended
  const model = rowsOf(ended, 'model').at(-1) as { calls?: number; spentUsd?: number } | undefined
  check('the agent finishes, and its model row counts its own two calls and the six that were made, with a spend inside the budget', ended.code === 0 && ended.stray.length === 0 && model?.calls === 8 && (model.spentUsd ?? 0) > last.spentUsd && (model.spentUsd ?? Infinity) <= BUDGET, { code: ended.code, stray: ended.stray, model, last, err: ended.err.slice(-600) })
} finally {
  provider.closeAllConnections()
  provider.close()
  box.close()
}

console.log(failures === 0 ? '✅ cloud budget holds: a call that carries a document is held at the most a provider can bill for it, one that does not fit the budget is refused in words, and a reply is charged the usage its provider reported whatever stopped it' : `❌ cloud budget holds: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
