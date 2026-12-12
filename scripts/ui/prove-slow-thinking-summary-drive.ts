import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADMITTED, check, drive, endLeg, FACE_READY, finish, printFrame, requireCaptureDriver, scratch, section, startLeg } from '../computer/computerDriveKit.ts'
import { TITLE_ASK_MARK } from '../lib/fixtureApi.ts'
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
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
finish('thinking-summary-drive')
