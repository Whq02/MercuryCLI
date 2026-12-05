import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADMITTED, check, drive, endLeg, FACE_READY, finish, printFrame, requireCaptureDriver, scratch, section, startLeg } from '../computer/computerDriveKit.ts'

const frameAt = process.argv.indexOf('--frames')
const frames = frameAt < 0 ? null : process.argv[frameAt + 1]!
if (frames) mkdirSync(frames, { recursive: true })
const driver = requireCaptureDriver('thinking-summary-drive')
const cwd = join(scratch, 'project')
mkdirSync(cwd, { recursive: true })

const ASKED = '"display":"summarized"'
const SUMMARY = 'Use the Euclidean algorithm: 1071 = 2 × 462 + 147, then 462 = 3 × 147 + 21, and 147 = 7 × 21.'
const ANSWER = 'The greatest common divisor is 21.'
const LINE = 'Thinking summaries are not available on this sign-in; thinking stays hidden.'
const gate = { requireAwait: true, minTick: 2, awaitSettleTicks: 4 }
const CLICK = '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'
const env = { MERCURY_THINKING_DISPLAY: 'summarized', MERCURY_DESKTOP_DRIVER: 'none', MERCURY_SPLASH: 'off', MERCURY_REDUCED_MOTION: '1', MERCURY_DAEMON_DIR: 'daemon', TMPDIR: '.' }
const save = (name: string, rows: string[]): void => {
  printFrame(name, rows)
  if (frames) writeFileSync(join(frames, `thinking-summary-${name}.txt`), rows.join('\n') + '\n')
}
const asks = (requests: Array<{ raw: string }>): number => requests.filter(request => request.raw.includes(ASKED)).length

section('a route that takes the field: the summary lands as the folded thinking row and opens to its text')
const taken = await startLeg('thinking-summary', [
  { kind: 'text', thinking: SUMMARY, text: ANSWER, whenBody: ASKED },
  { kind: 'stream', blocks: [{ type: 'thinking', deltas: [''] }, { type: 'text', deltas: [ANSWER] }], gapMs: 0 },
], null, cwd)
try {
  const result = await drive(driver, taken, { cols: 140, rows: 50 }, [
    { ...gate, awaitText: FACE_READY, data: '\r' },
    { ...gate, awaitText: ADMITTED, data: 'gcd of 1071 and 462' },
    { ...gate, awaitText: '❯ gcd of 1071 and 462', data: '\r' },
    { ...gate, awaitText: ANSWER, data: '', mark: 'default' },
    { ...gate, awaitText: ANSWER, targetText: 'thinking… ⌄', targetDx: 3, data: CLICK },
    { ...gate, awaitText: ANSWER, data: '', mark: 'clicked' },
    { ...gate, awaitText: ANSWER, data: '\x0f' },
    { ...gate, awaitText: ANSWER, data: '', mark: 'transcript' },
  ], 400, env, ANSWER)
  for (const [name, rows] of Object.entries(result.marks)) save(name, rows)
  if (result.status !== 0) printFrame('capture stopped', result.final)
  const text = (name: string): string => (result.marks[name] ?? []).join('\n')
  const turn = taken.fixture.messageRequests().filter(request => request.raw.includes('gcd of 1071 and 462'))
  check('the cockpit completed every gesture', result.status === 0 && result.endReason === 'ready' && Object.keys(result.marks).length === 3, `the gesture script did not finish (the frames are printed above; the drive is in scripts/computer/computerDriveKit.ts) ${result.stderr.slice(-300)}`)
  check('the turn asked for the summary', turn.length === 1 && asks(turn) === 1, `the turn's request must carry thinking.display "summarized" when MERCURY_THINKING_DISPLAY=summarized; change applyThinkingDisplay in src/models/roads/anthropic/thinkingDisplay.ts. ${turn.length} request(s), ${asks(turn)} asking`)
  check('the summary is the folded thinking row above the answer', /thinking….*(?:⌄|to expand)/.test(text('default')) && text('default').includes(ANSWER) && !text('default').includes('Euclidean'), 'a turn whose thinking came back with text must show the folded thinking row and keep the text out of it; see src/screen/messages/AssistantThinkingMessage.tsx.')
  check('a click opens the row to the summary', text('clicked').includes(SUMMARY), 'a click on the thinking row must open it to the summary; see src/screen/messages/AssistantThinkingMessage.tsx.')
  check('ctrl+o shows the summary too', text('transcript').includes(SUMMARY), 'the transcript view must show the summary under the thinking row; see src/screen/messages/AssistantThinkingMessage.tsx.')
  check('no line about summaries is drawn', !text('default').includes('summaries') && !text('transcript').includes(LINE), 'the refusal line belongs to a refused request alone; see takeThinkingSummaryNotice in src/models/roads/anthropic/thinkingDisplay.ts.')
} finally {
  await endLeg(taken)
}

section('a route that answers 400 naming display: one line, and the answer')
const refused = await startLeg('thinking-summary-refused', [
  { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'thinking.adaptive.display: Extra inputs are not permitted', whenBody: ASKED },
  { kind: 'stream', blocks: [{ type: 'thinking', deltas: [''] }, { type: 'text', deltas: [ANSWER] }], gapMs: 0 },
], null, cwd)
try {
  const result = await drive(driver, refused, { cols: 140, rows: 50 }, [
    { ...gate, awaitText: FACE_READY, data: '\r' },
    { ...gate, awaitText: ADMITTED, data: 'gcd of 1071 and 462' },
    { ...gate, awaitText: '❯ gcd of 1071 and 462', data: '\r' },
    { ...gate, awaitText: ANSWER, data: '', mark: 'refused' },
  ], 400, env, ANSWER)
  for (const [name, rows] of Object.entries(result.marks)) save(name, rows)
  if (result.status !== 0) printFrame('capture stopped', result.final)
  const text = (result.marks.refused ?? []).join('\n')
  const turn = refused.fixture.messageRequests().filter(request => request.raw.includes('gcd of 1071 and 462'))
  check('the cockpit completed every gesture', result.status === 0 && result.endReason === 'ready' && Object.keys(result.marks).length === 1, `the gesture script did not finish (the frames are printed above; the drive is in scripts/computer/computerDriveKit.ts) ${result.stderr.slice(-300)}`)
  check('the request went out twice: once asking, once not', turn.length === 2 && asks(turn) === 1 && turn[0]!.raw.includes(ASKED), `a 400 naming display must be followed by one resend without the field; change the display resend in src/models/roads/anthropic/stream-core/passRetries.ts. ${turn.length} request(s), ${asks(turn)} asking`)
  check('the line is drawn once, with the answer under it', text.split(LINE).length - 1 === 1 && text.includes(ANSWER), `the chat must say "${LINE}" once; see takeThinkingSummaryNotice in src/models/roads/anthropic/thinkingDisplay.ts and settleReply in src/engine/loop/turn/readStream.ts.`)
  check('no thinking row is drawn for the empty block', !text.includes('thinking…'), 'an empty signed block draws no row by default; see src/screen/messages/AssistantThinkingMessage.tsx.')
} finally {
  await endLeg(refused)
  rmSync(scratch, { recursive: true, force: true })
}
finish('thinking-summary-drive')
