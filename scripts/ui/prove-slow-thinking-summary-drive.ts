import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADMITTED, check, childEnv, DIST, drive, endLeg, FACE_READY, finish, printFrame, requireCaptureDriver, scratch, section, startLeg } from '../computer/computerDriveKit.ts'
import { vshotBudgetMs } from '../lib/captureDriver.ts'
import { renderTurn, TITLE_ASK_MARK } from '../lib/fixtureApi.ts'
import { driveWindow } from '../lib/windowDrive.ts'
import { closeStandInProviders, events, json, sse, standInProvider } from '../lib/standInProvider.ts'

const frameAt = process.argv.indexOf('--frames')
const frames = frameAt < 0 ? null : process.argv[frameAt + 1]!
if (frames) mkdirSync(frames, { recursive: true })
const driver = requireCaptureDriver('thinking-summary-drive')
const cwd = join(scratch, 'project')
mkdirSync(cwd, { recursive: true })

const PROMPT = 'gcd of 1071 and 462'
const ASKED = '"display":"summarized"'
const SUMMARY = 'Use the Euclidean algorithm: 1071 = 2 × 462 + 147, then 462 = 3 × 147 + 21, and 147 = 7 × 21.'
const ANSWER = 'The greatest common divisor is 21.'
const LINE = 'Thinking summaries are unavailable on this sign-in; thinking stays hidden.'
const SIZES = [{ cols: 80, rows: 24 }]
const gate = { requireAwait: true, minTick: 2, awaitSettleTicks: 4 }
const CLICK = '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'
const env = { MERCURY_THINKING_DISPLAY: 'summarized', MERCURY_DESKTOP_DRIVER: 'none', MERCURY_SPLASH: 'off', MERCURY_REDUCED_MOTION: '1', MERCURY_DAEMON_DIR: 'daemon', TMPDIR: '.' }
const save = (name: string, rows: string[]): void => {
  printFrame(name, rows)
  if (frames) writeFileSync(join(frames, `thinking-summary-${name}.txt`), rows.join('\n') + '\n')
}
const turnOf = <R extends { raw: string }>(requests: R[]): R[] => requests.filter(request => request.raw.includes(PROMPT) && !request.raw.includes(TITLE_ASK_MARK))
const asks = (requests: Array<{ raw: string }>): number => requests.filter(request => request.raw.includes(ASKED)).length
const words = (rows: string[] | undefined): string => (rows ?? []).map(row => row.replace(/[│╭╮╰╯─]/g, ' ')).join(' ').replace(/\s+/g, ' ')
const empty = { kind: 'stream' as const, blocks: [{ type: 'thinking' as const, deltas: [''] }, { type: 'text' as const, deltas: [ANSWER] }], gapMs: 0 }
const ask = [
  { ...gate, awaitText: FACE_READY, data: '\r' },
  { ...gate, awaitText: ADMITTED, data: PROMPT },
  { ...gate, awaitText: `❯ ${PROMPT}`, data: '\r' },
]

async function responsesSummary(size: { cols: number; rows: number }, streamed: boolean): Promise<void> {
  const model = 'gpt-6.3-astra'
  const mode = streamed ? 'streamed' : 'completed item'
  const titles = ['Check the inputs', 'Verify the divisor']
  const summary = titles.map(title => ({ type: 'summary_text', text: `**${title}**` }))
  const leg = await startLeg(`thinking-responses-${streamed}`, [], null, cwd)
  const base = await standInProvider(({ method }, raw, path) => {
    if (method === 'GET') return json({ data: [{ id: model }] })
    if (!path.endsWith('/responses')) return json({}, 404)
    const requested = raw.includes(PROMPT) && !raw.includes(TITLE_ASK_MARK)
    const answer = requested ? ANSWER : 'Divisor'
    const items = requested ? [
      ...(streamed ? summary.flatMap(({ text }, summary_index) => [
        ...[text.slice(0, 5), text.slice(5)].map(delta => sse({ type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index, delta })),
        sse({ type: 'response.reasoning_summary_text.done', item_id: 'rs_1', summary_index, text }),
      ]) : []),
      sse({ type: 'response.output_item.done', item: { id: 'rs_1', type: 'reasoning', summary } }),
    ] : []
    return events(
      sse({ type: 'response.created', response: { id: 'resp_1', model } }),
      ...items,
      sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] } }),
      sse({ type: 'response.completed', response: { id: 'resp_1', model, usage: { input_tokens: 64, output_tokens: 24 } } }),
    )
  })
  try {
    const result = await drive(driver, leg, size, [
      ...ask,
      { ...gate, awaitText: ANSWER, data: '\x0f' },
      { ...gate, awaitText: ANSWER, data: '', mark: 'transcript' },
    ], 400, { ...env, MERCURY_MODEL: model, OPENAI_API_KEY: 'fixture-key-000', MERCURY_OPENAI_API_BASE: `${base}/v1`, ANTHROPIC_API_KEY: undefined }, ANSWER)
    const rows = result.marks.transcript ?? []
    save(`responses-${mode}`, rows)
    const [first, second] = titles.map(title => rows.findIndex(line => line.includes(title)))
    check(`Responses ${mode}: the two summary parts each appear once, in separate paragraphs`,
      result.status === 0 && result.endReason === 'ready' && first! >= 0 && second! > first! + 1 && titles.every(title => words(rows).split(title).length === 2) && !words(rows).includes('****'),
      `summary rows ${first}, ${second}; check the part boundaries in ResponsesStreamFold`)
  } finally {
    closeStandInProviders()
    await endLeg(leg)
  }
}

type Cell = { c: string; fg: string }
type Mark = { label: string; grid: Cell[][] }

function inks(marks: Mark[], label: string, words: string): string[] {
  return (marks.find(mark => mark.label === label)?.grid ?? []).flatMap(row => {
    const start = row.map(cell => cell.c).join('').indexOf(words)
    if (start < 0) return []
    const letters = row.slice(start, start + words.length).filter(cell => cell.c !== ' ')
    return [...new Set(letters.map(cell => cell.fg))].join('/')
  })
}

const reply = 'The divisor is 21.'
const thought = 'Check the remainders.'
const repeat = 'Ask a checker to repeat it'
const childAsk = 'Verify both divisions'

async function prose(openai: boolean): Promise<Mark[]> {
  const model = openai ? 'gpt-6.3-astra' : 'claude-fable-5-2'
  const leg = await startLeg(openai ? 'ink-responses' : 'ink-messages', [], null, cwd)
  let seq = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method === 'GET') return json({ data: [{ id: model }] })
    if (path.endsWith('/count_tokens')) return json({ input_tokens: 64 })
    if (!path.endsWith(openai ? '/responses' : '/messages')) return json({}, 404)
    const raw = await request.text()
    const side = raw.includes(TITLE_ASK_MARK) || raw.includes('call_checker') || raw.includes('call_report')
    const child = !side && raw.includes(childAsk)
    const launch = !side && raw.includes(repeat)
    const turn = !side && !launch && (child || raw.includes(PROMPT))
    const read = turn && !raw.includes('call_divisor')
    const call = launch
      ? { name: 'Crewmate', id: 'call_checker', input: { description: 'division check', prompt: childAsk, crewmate_type: 'mercury-crew', run_in_background: true, output_schema: { type: 'object', properties: { divisor: { type: 'integer' } }, required: ['divisor'] } } }
      : read ? { name: 'Read', id: 'call_divisor', input: { file_path: 'numbers.txt' } }
      : child ? { name: 'StructuredOutput', id: 'call_report', input: { divisor: 21 } } : null
    const text = turn ? reply : 'Division check.'
    const id = `ink_${++seq}`
    const item = { type: 'message', id: `msg_${id}`, role: 'assistant', phase: read ? 'commentary' : 'final_answer' }
    const bytes = openai ? [
      sse({ type: 'response.created', response: { id, model } }),
      read ? sse({ type: 'response.output_item.done', item: { type: 'reasoning', id: `rs_${id}`, summary: [{ type: 'summary_text', text: thought }] } }) : '',
      sse({ type: 'response.output_item.added', item: { ...item, content: [] } }),
      sse({ type: 'response.output_text.delta', item_id: item.id, delta: text }),
      sse({ type: 'response.output_item.done', item: { ...item, content: [{ type: 'output_text', text }] } }),
      call ? sse({ type: 'response.output_item.done', item: { type: 'function_call', id: `fc_${id}`, call_id: call.id, name: call.name, arguments: JSON.stringify(call.input) } }) : '',
      sse({ type: 'response.completed', response: { id, model, usage: { input_tokens: 64, output_tokens: 24 } } }),
    ].join('') : renderTurn(call ? { kind: 'tool_use', model, ...call, preText: text, ...(read ? { thinking: thought } : {}) } : { kind: 'text', text, model }, seq)
    if (!turn || child) return events(bytes)
    const split = bytes.indexOf('\n\n', bytes.indexOf(reply)) + 2
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(bytes.slice(0, split)))
        setTimeout(() => {
          controller.enqueue(Buffer.from(bytes.slice(split)))
          controller.close()
        }, vshotBudgetMs(1500))
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
  } })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const extra = childEnv(leg, { ...env, HOME: leg.home, MERCURY_MODEL: model, MERCURY_REDUCED_MOTION: '0', MERCURY_STREAM_CARET: '1', MERCURY_BOOT_PREFLIGHT: '0',
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '3', NO_COLOR: undefined,
      ...(openai ? { OPENAI_API_KEY: 'fixture-key-000', MERCURY_OPENAI_API_BASE: `${base}/v1`, ANTHROPIC_API_KEY: undefined } : { ANTHROPIC_BASE_URL: base }),
    })
    const twice = [reply, reply].join('[\\s\\S]*')
    const result = await driveWindow({ name: leg.tag, home: leg.home, cwd, env: extra }, [], [
      ...ask,
      { awaitText: `${reply}▍`, awaitSettleTicks: 0, data: '', mark: 'live-before' },
      { awaitText: `${reply}▍`, awaitPattern: twice, awaitSettleTicks: 0, data: '', mark: 'live-after' },
      { ...gate, awaitText: 'ready ·', awaitPattern: twice, data: '\x0f', mark: 'settled' },
      { ...gate, awaitText: 'detailed transcript', awaitPattern: twice, data: '\x0f', mark: 'transcript' },
      { ...gate, awaitText: ADMITTED, data: '/concourse\r' },
      { ...gate, awaitText: 'status & title', awaitPattern: twice, data: '\x1b', mark: 'mirror' },
      { ...gate, awaitText: ADMITTED, data: `${repeat}\r` },
      { ...gate, awaitText: 'division check · completed', data: '/crewmates\r' },
      { ...gate, awaitText: 'Crewmates (1)', data: '\r' },
      { ...gate, awaitText: 'viewing division check', awaitPattern: twice, data: '', mark: 'crew' },
    ], { total: 240 })
    const path = join(leg.home, 'grid.json')
    if (frames) copyFileSync(path, join(frames, `${leg.tag}.json`))
    const settled = result.frame('settled')
    const readAt = settled.indexOf('Read 1 file')
    check(`${model}: the same reply before and after Read reaches every view`, result.reached && settled.indexOf(reply) < readAt && readAt < settled.lastIndexOf(reply), `${result.reach} ${result.last.slice(0, 400)}`)
    return JSON.parse(readFileSync(path, 'utf8')).marks ?? []
  } finally {
    server.stop(true)
    await endLeg(leg)
  }
}

async function replyInk(): Promise<void> {
  section('The text around a tool call uses the same ink in every view, distinct from the thought')
  writeFileSync(join(cwd, 'numbers.txt'), '1071 462\n')
  process.env.MERCURY_PROOF_DIST = DIST
  const messages = await prose(false)
  const responses = await prose(true)
  const normal = inks(messages, 'settled', reply)[0]
  for (const label of ['live-before', 'live-after', 'settled', 'transcript', 'mirror', 'crew']) {
    const a = inks(messages, label, reply)
    const b = inks(responses, label, reply)
    const count = label === 'live-before' ? 1 : 2
    check(`${label}: unlabelled, commentary and final prose share the reply foreground`,
      !!normal && !normal.includes('/') && a.length === count && b.length === count && [...a, ...b].every(color => color === normal),
      `Messages ${a}, Responses ${b}; see LiveStreamingTail and AssistantTextMessage`)
  }
  const thoughts = [messages, responses].flatMap(marks => inks(marks, 'transcript', thought))
  check('both thinking blocks use a separate ink', thoughts.length === 2 && thoughts[0] === thoughts[1] && thoughts[0] !== normal, `thoughts ${thoughts}, reply ${normal}`)
}

try {
  for (const size of SIZES) {
    const at = `${size.cols}x${size.rows}`
    section(`${at}, a route that takes the field: the summary lands as the folded thinking row and opens to its text`)
    const taken = await startLeg(`thinking-summary-${at}`, [{ kind: 'text', thinking: SUMMARY, text: ANSWER, whenBody: ASKED }, empty], null, cwd)
    try {
      const result = await drive(driver, taken, size, [
        ...ask,
        { ...gate, awaitText: ANSWER, data: '', mark: 'default' },
        { ...gate, awaitText: ANSWER, targetText: 'thinking… ⌄', targetDx: 3, data: CLICK },
        { ...gate, awaitText: ANSWER, data: '', mark: 'clicked' },
        { ...gate, awaitText: ANSWER, data: '\x0f' },
        { ...gate, awaitText: ANSWER, data: '', mark: 'transcript' },
      ], 400, env, ANSWER)
      for (const [name, rows] of Object.entries(result.marks)) save(`${at}-${name}`, rows)
      if (result.status !== 0) printFrame('capture stopped', result.final)
      const turn = turnOf(taken.fixture.messageRequests())
      check(`${at}: the cockpit completed every gesture`, result.status === 0 && result.endReason === 'ready' && Object.keys(result.marks).length === 3, `the gesture script did not finish (the frames are printed above; the drive is in scripts/computer/computerDriveKit.ts) ${result.stderr.slice(-300)}`)
      check(`${at}: the turn asked for the summary`, turn.length === 1 && asks(turn) === 1, `the turn's request must carry thinking.display "summarized" when MERCURY_THINKING_DISPLAY=summarized; change applyThinkingDisplay in src/models/roads/anthropic/thinkingDisplay.ts. ${turn.length} request(s), ${asks(turn)} asking`)
      check(`${at}: the summary is the folded thinking row above the answer`, /thinking… (?:⌄|\()/.test(words(result.marks.default)) && words(result.marks.default).includes(ANSWER) && !words(result.marks.default).includes('Euclidean'), 'a turn whose thinking came back with text must show the folded thinking row and keep the text out of it; see src/screen/messages/AssistantThinkingMessage.tsx.')
      check(`${at}: a click opens the row to the summary`, words(result.marks.clicked).includes(SUMMARY), 'a click on the thinking row must open it to the summary; see src/screen/messages/AssistantThinkingMessage.tsx.')
      check(`${at}: ctrl+o shows the summary too`, words(result.marks.transcript).includes(SUMMARY), 'the transcript view must show the summary under the thinking row; see src/screen/messages/AssistantThinkingMessage.tsx.')
      check(`${at}: no line about summaries is drawn`, !words(result.marks.default).includes('summaries') && !words(result.marks.transcript).includes('summaries'), 'the refusal line belongs to a refused request alone; see takeThinkingSummaryNotice in src/models/roads/anthropic/thinkingDisplay.ts.')
    } finally {
      await endLeg(taken)
    }

    section(`${at}, a route that answers 400 naming display: one line, and the answer`)
    const refused = await startLeg(`thinking-summary-refused-${at}`, [{ kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'thinking.adaptive.display: Extra inputs are not permitted', whenBody: ASKED }, empty], null, cwd)
    try {
      const result = await drive(driver, refused, size, [...ask, { ...gate, awaitText: ANSWER, data: '', mark: 'refused' }], 400, env, ANSWER)
      for (const [name, rows] of Object.entries(result.marks)) save(`${at}-${name}`, rows)
      if (result.status !== 0) printFrame('capture stopped', result.final)
      const drawn = words(result.marks.refused)
      const turn = turnOf(refused.fixture.messageRequests())
      check(`${at}: the cockpit completed every gesture`, result.status === 0 && result.endReason === 'ready' && Object.keys(result.marks).length === 1, `the gesture script did not finish (the frames are printed above; the drive is in scripts/computer/computerDriveKit.ts) ${result.stderr.slice(-300)}`)
      check(`${at}: the request went out twice: once asking, once not`, turn.length === 2 && asks(turn) === 1 && turn[0]!.raw.includes(ASKED), `a 400 naming display must be followed by one resend without the field; change the display resend in src/models/roads/anthropic/stream-core/passRetries.ts. ${turn.length} request(s), ${asks(turn)} asking`)
      check(`${at}: the line is drawn once, on one row, with the answer under it`, drawn.split(LINE).length - 1 === 1 && (result.marks.refused ?? []).filter(row => row.includes(LINE)).length === 1 && drawn.indexOf(LINE) < drawn.lastIndexOf(ANSWER), `the chat must say "${LINE}" once, on one row at ${size.cols} columns, above the answer; see takeThinkingSummaryNotice in src/models/roads/anthropic/thinkingDisplay.ts and settleReply in src/engine/loop/turn/readStream.ts.`)
      check(`${at}: no thinking row is drawn for the empty block`, !drawn.includes('thinking…'), 'an empty signed block draws no row by default; see src/screen/messages/AssistantThinkingMessage.tsx.')
    } finally {
      await endLeg(refused)
    }
    await responsesSummary(size, true)
    await responsesSummary(size, false)
  }
  await replyInk()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
finish('thinking-summary-drive')
