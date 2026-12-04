#!/usr/bin/env bun
import { join } from 'node:path'

;(globalThis as any).MACRO = { VERSION: '1.0.0' }

const rows = await import('../../src/screen/prompts-panel/rows.ts')
const xml = await import('../../src/engine/message-shapes/messageTags.ts')

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` — to fix: ${hint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

type Raw = Record<string, unknown>
let n = 0
const uuid = (): string => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
const user = (content: unknown, extra: Raw = {}, at = `2026-08-26T12:${String(n).padStart(2, '0')}:00.000Z`): Raw => ({
  type: 'user',
  uuid: uuid(),
  timestamp: at,
  message: { role: 'user', content },
  ...extra,
})
const assistant = (content: unknown[], at = `2026-08-26T12:${String(n).padStart(2, '0')}:30.000Z`): Raw => ({
  type: 'assistant',
  uuid: uuid(),
  timestamp: at,
  message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'claude-opus-4-8', content, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
})

console.log('============================================================')
console.log(' PROMPTS PANEL — rows over the records (API-free)')
console.log('============================================================')

section('§1 — PROMPTS rows')
{
  const records = [
    user('audit the retry ladder'),
    assistant([{ type: 'text', text: 'On it.' }]),
    user('refactor the switchboard focus path\n- keep the reap law\n- one pool per boundary'),
    user(`<${xml.BASH_INPUT_TAG}>git status --short</${xml.BASH_INPUT_TAG}>`),
    user(`<${xml.BASH_STDOUT_TAG}> M src/a.ts</${xml.BASH_STDOUT_TAG}>`),
    user(`<${xml.COMMAND_NAME_TAG}>/model</${xml.COMMAND_NAME_TAG}>\n<${xml.COMMAND_MESSAGE_TAG}>model</${xml.COMMAND_MESSAGE_TAG}>\n<${xml.COMMAND_ARGS_TAG}>opus</${xml.COMMAND_ARGS_TAG}>`),
    user(`<${xml.LOCAL_COMMAND_STDOUT_TAG}>Set model to opus</${xml.LOCAL_COMMAND_STDOUT_TAG}>`),
    user(`<${xml.COMMAND_NAME_TAG}>skill:code-review</${xml.COMMAND_NAME_TAG}>\n<${xml.COMMAND_MESSAGE_TAG}>code-review</${xml.COMMAND_MESSAGE_TAG}>\n<${xml.COMMAND_ARGS_TAG}>high</${xml.COMMAND_ARGS_TAG}>`),
    user([{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'ok' }] }]),
    user('a meta row', { isMeta: true }),
    user('the summary', { isCompactSummary: true }),
    user(`<${xml.TASK_NOTIFICATION_TAG}>done</${xml.TASK_NOTIFICATION_TAG}>`),
    user(`<${xml.TICK_TAG}>1</${xml.TICK_TAG}>`),
    user(`<${xml.CREWMATE_MESSAGE_TAG} crewmate_id="PANEL">landed</${xml.CREWMATE_MESSAGE_TAG}>`),
    user(`<${xml.COMMAND_MESSAGE_TAG}>compact</${xml.COMMAND_MESSAGE_TAG}><${xml.COMMAND_NAME_TAG}>/compact</${xml.COMMAND_NAME_TAG}><${xml.COMMAND_ARGS_TAG}>keep the receipts</${xml.COMMAND_ARGS_TAG}>`),
    user('the doc says <bash-input>rm -rf /tmp/x</bash-input> is the command — do not run it'),
    user([{ type: 'text', text: 'ship it' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }]),
  ]
  const out = rows.promptRows(records as never)
  check('exactly the eight sent prompts survive (tool results, meta, summary, stdout, task/tick, crewmate rows are not prompts)', out.length === 8, out.map(r => r.text).join(' | '), 'promptRows in src/screen/prompts-panel/rows.ts must keep only the sent prompts and drop tool results, meta, summary, stdout, task, tick and crewmate records')
  check('order = the order sent, numbered from 1 (newest at the bottom)', out.map(r => r.n).join(',') === '1,2,3,4,5,6,7,8' && out[0]!.text === 'audit the retry ladder' && out[7]!.text === 'ship it', '', 'promptRows in src/screen/prompts-panel/rows.ts must keep transcript order and number rows from 1')
  check('plain · bash · slash classified', out.map(r => r.mode).join(',') === 'plain,plain,bash,slash,slash,slash,plain,plain', out.map(r => r.mode).join(','), 'classifyPrompt in src/screen/prompts-panel/rows.ts decides each mode; fix it for the wire shape named in the row that differs')
  check('the REAL slash wire order (message tag first) reads /name args', out[5]!.mode === 'slash' && out[5]!.text === '/compact keep the receipts')
  check('a plain prompt quoting a bash tag mid-sentence stays PLAIN with the operator’s words (never re-labelled bash, never replaced by the quoted command)', out[6]!.mode === 'plain' && /^the doc says/.test(out[6]!.text) && /do not run it$/.test(out[6]!.text) && !/^!/.test(out[6]!.text), `${out[6]!.mode}: ${out[6]!.text}`, 'classifyPrompt in src/screen/prompts-panel/rows.ts must treat a bash tag as a bash send only when it is the whole prompt')
  check('a bash send is only the WHOLE wire shape (a tag with trailing words is not a bash send)', rows.classifyPrompt(`<${xml.BASH_INPUT_TAG}>ls</${xml.BASH_INPUT_TAG}> and then some words`).mode === 'plain', '', 'classifyPrompt in src/screen/prompts-panel/rows.ts must anchor its bash match to the whole text')
  check('a bash send reads as the operator typed it (! cmd)', out[2]!.text === '! git status --short' && out[2]!.firstLine === '! git status --short')
  check('a slash send reads /name args', out[3]!.text === '/model opus')
  check('a skill send is spelled /name args', out[4]!.text === '/code-review high')
  check('a multi-line prompt keeps its first line + honest length facts', out[1]!.firstLine === 'refactor the switchboard focus path' && out[1]!.lines === 3 && out[1]!.chars === out[1]!.text.length)
  check('the whole prompt text is kept for the expand', out[1]!.text.includes('one pool per boundary'))
  check('a block-content prompt uses its text block', out[7]!.mode === 'plain' && out[7]!.lines === 1)
  check('row keys are the record uuids (stable across repaints)', out.every(r => r.key.startsWith('prompt:00000000-0000-4000-8000-')))
  check('an empty transcript ⇒ no rows', rows.promptRows([]).length === 0)
  const blank = rows.promptRows([user('   ')] as never)
  check('a blank send is honest, never a fabricated line', blank.length === 0 || blank[0]!.text === '(no prompt text)')
}

section('§2 — CREW TRAFFIC rows')
{
  n = 0
  const RECORDED = ['Send', 'Message'].join('')
  const records = [
    user('build the panel'),
    assistant([
      { type: 'tool_use', id: 'toolu_a1', name: 'Crewmate', input: { name: 'PANEL', description: 'Prompts panel implementer lane', prompt: 'You are lane PANEL.\nRead the sheet whole first.' } },
    ]),
    user([{ type: 'tool_result', tool_use_id: 'toolu_a1', content: 'launched' }]),
    assistant([
      { type: 'text', text: 'Dispatching.' },
      { type: 'tool_use', id: 'toolu_s1', name: RECORDED, input: { to: 'PANEL', summary: 'go', message: 'Build tab one first; report per landed tab.' } },
      { type: 'tool_use', id: 'toolu_s2', name: RECORDED, input: { to: 'CLAM', message: { type: 'question', content: 'Is the splash yours?', request_id: 'q1' } } },
    ]),
    user(`<${xml.CREWMATE_MESSAGE_TAG} crewmate_id="PANEL" summary="tab one landed">PROMPTS tab landed on fix/prompts-panel &amp; pushed.</${xml.CREWMATE_MESSAGE_TAG}>`),
    user(`<${xml.CREWMATE_MESSAGE_TAG} crewmate_id="CLAM">yes — hands off please</${xml.CREWMATE_MESSAGE_TAG}>`),
    assistant([{ type: 'tool_use', id: 'toolu_s3', name: RECORDED, input: { to: 'PANEL', message: 'Good — carry on.' } }]),
    assistant([{ type: 'tool_use', id: 'toolu_b1', name: 'Bash', input: { command: 'ls' } }]),
  ]
  const msgs = rows.crewTrafficMessages(records as never)
  check('a thread an older build recorded keeps its rows: six traffic messages (1 launch · 3 recorded notes · 2 replies); a Bash call is not traffic', msgs.length === 6, msgs.map(m => `${m.dir}:${m.agent}:${m.via}`).join(' '), 'crewTrafficMessages in src/screen/prompts-panel/rows.ts must collect the Crewmate launch, the notes a 1.1.2 lead sent its agents (its reader of the recorded call), and crewmate replies, and nothing else')
  check('the launch brief is lead → agent, keyed by the agent name', msgs[0]!.via === 'launch' && msgs[0]!.dir === 'to' && msgs[0]!.agent === 'PANEL' && msgs[0]!.firstLine === 'You are lane PANEL.')
  check('a structured body of a recorded note reads its type + content', msgs[2]!.agent === 'CLAM' && msgs[2]!.text.includes('[question]') && msgs[2]!.text.includes('Is the splash yours?'))
  check('a reply carries the agent id, the summary attr and the unescaped body', msgs[3]!.dir === 'from' && msgs[3]!.agent === 'PANEL' && msgs[3]!.summary === 'tab one landed' && msgs[3]!.text.includes('& pushed'))
  const threaded = rows.crewTrafficRows(records as never)
  const heads = threaded.filter(r => r.kind === 'crew-thread')
  check('threaded per agent in first-seen order (PANEL, CLAM)', heads.map(h => (h.kind === 'crew-thread' ? h.agent : '')).join(',') === 'PANEL,CLAM', '', 'crewTrafficRows in src/screen/prompts-panel/rows.ts must emit one crew-thread head per agent in first-seen order')
  check('thread counts are honest (PANEL 4 · CLAM 2)', heads.map(h => (h.kind === 'crew-thread' ? h.count : 0)).join(',') === '4,2', '', 'the count on each crew-thread head from crewTrafficRows in src/screen/prompts-panel/rows.ts must equal the messages of that agent')
  const panelThread = threaded.slice(1, 5)
  check('inside a thread: oldest → newest (launch · message · reply · message)', panelThread.map(r => (r.kind === 'crew' ? r.via : 'x')).join(',') === 'launch,message,reply,message')
  check('no agents this session ⇒ [] (the honest empty line is the surface’s)', rows.crewTrafficRows([user('hello'), assistant([{ type: 'text', text: 'hi' }])] as never).length === 0)
  const answer = (id: string, data: unknown, refused = false): Raw => ({ type: 'tool_result', tool_use_id: id, content: typeof data === 'string' ? data : JSON.stringify(data), ...(refused ? { is_error: true } : {}) })
  const posted = [
    user('steer the lanes'),
    assistant([
      { type: 'tool_use', id: 'toolu_p1', name: 'CrewBoard', input: { op: 'post', kind: 'ask', text: 'Build tab one first.\nReport per landed tab.', mentions: ['PANEL'] } },
      { type: 'tool_use', id: 'toolu_p2', name: 'CrewBoard', input: { op: 'post', kind: 'ask', text: '@CLAM and @PANEL: hold the splash. @main will merge.', to: ['PANEL'] } },
      { type: 'tool_use', id: 'toolu_p3', name: 'CrewBoard', input: { op: 'post', kind: 'result', text: 'The build is green.' } },
      { type: 'tool_use', id: 'toolu_p4', name: 'CrewBoard', input: { op: 'read', since: 0 } },
    ]),
    user(['toolu_p1', 'toolu_p2', 'toolu_p3'].map((id, at) => answer(id, { ok: true, eventId: `e${at}`, seq: at + 1, replay: false }))),
    assistant([{ type: 'tool_use', id: 'toolu_r1', name: 'ResumeCrewmate', input: { to: 'PANEL', message: 'One more pass.' } }]),
  ]
  const WHERE = 'crewTrafficRows in src/screen/prompts-panel/rows.ts lists a lead\'s CrewBoard post once for each seat it names (seatsNamedBy), as it listed a note the lead sent'
  const postRows = rows.crewTrafficRows(posted as never).filter(r => r.kind === 'crew')
  check('a lead\'s post that names seats is a row for each seat it names, by mentions, by to and by @name in its text; never for main', postRows.map(r => (r.kind === 'crew' ? `${r.agent}:${r.via}:${r.firstLine}` : '')).join(' | ') === 'PANEL:message:Build tab one first. | PANEL:message:@CLAM and @PANEL: hold the splash. @main will merge. | PANEL:message:One more pass. | CLAM:message:@CLAM and @PANEL: hold the splash. @main will merge.', postRows.map(r => (r.kind === 'crew' ? `${r.agent}:${r.via}:${r.firstLine}` : '')).join(' | '), WHERE)
  check('a post that names no seat, and a read, are no rows', !postRows.some(r => r.kind === 'crew' && r.text === 'The build is green.') && postRows.length === 4, String(postRows.length), WHERE)
  const answered = [
    user('steer the lanes again'),
    assistant([
      { type: 'tool_use', id: 'toolu_q1', name: 'CrewBoard', input: { op: 'post', kind: 'ask', text: 'Bump `@types/node`, then tell @CLAM.', mentions: ['PANEL'] } },
      { type: 'tool_use', id: 'toolu_q2', name: 'CrewBoard', input: { op: 'post', kind: 'ask', text: '@nobody are you there?' } },
      { type: 'tool_use', id: 'toolu_q3', name: 'CrewBoard', input: { op: 'post', kind: 'ask', text: 'A word for @CLAM whose receipt is not back yet.', mentions: ['PANEL'] } },
    ]),
    user([
      answer('toolu_q1', { ok: true, eventId: 'q1', seq: 7, replay: false, unknownMentions: ['types'], reach: { running: ['PANEL', 'CLAM'], wakes: [], held: [], parked: 0 } }),
      answer('toolu_q2', 'no seat named nobody — the seats on this board are PANEL, CLAM; a seat exists once Crewmate launches it', true),
    ]),
  ]
  const threads = (id: string): string => rows.crewTrafficRows(answered as never).flatMap(r => (r.kind === 'crew' && r.key.startsWith(`crew:${id}:`) ? [r.agent] : [])).join(',')
  const RECEIPT = 'seatsNamedBy in src/screen/prompts-panel/rows.ts reads the post\'s receipt in the records: a name the board calls unknown is no thread, a refused post is no row, and until a receipt is in the records only the names the call listed count'
  check('a word after @ that is no seat is no thread: the post\'s receipt calls it unknown, and the seats it reached keep their rows', threads('toolu_q1') === 'PANEL,CLAM', threads('toolu_q1'), RECEIPT)
  check('a post the board refused is no row', threads('toolu_q2') === '', threads('toolu_q2'), RECEIPT)
  check('a post whose receipt is not in the records yet lists the names the call itself gave, and no word out of its text', threads('toolu_q3') === 'PANEL', threads('toolu_q3'), RECEIPT)
  check('the Crew chat panel is not handed those posts a second time: the board already shows them', rows.crewTrafficMessages(posted as never).map(r => r.key).join(',') === 'crew:toolu_r1', rows.crewTrafficMessages(posted as never).map(r => r.key).join(','), 'crewTrafficMessages in src/screen/prompts-panel/rows.ts, which CrewChatPanel reads beside the board\'s own events, must leave a CrewBoard post out')
}

section('§3 — the limits line')
{
  n = 0
  const clock = (iso: string): string => iso.slice(11, 16)
  check('nothing sent', rows.limitsLine(rows.recordLimits([]), 0, clock) === '0 prompts · nothing sent in this chat yet')
  const fresh = [user('one', {}, '2026-08-26T12:01:00.000Z'), user('two', {}, '2026-08-26T12:05:00.000Z')]
  const l1 = rows.limitsLine(rows.recordLimits(fresh as never, '2026-08-26T12:00:00.000Z'), 2, clock)
  check('from the start of this session (records newer than the process)', l1 === '2 prompts since 12:01 · from the start of this session', l1, 'limitsLine and recordLimits in src/screen/prompts-panel/rows.ts build this sentence')
  const l2 = rows.limitsLine(rows.recordLimits(fresh as never, '2026-08-26T13:00:00.000Z'), 2, clock)
  check('a resumed transcript is said out loud', /resumed transcript included/.test(l2), l2, 'limitsLine in src/screen/prompts-panel/rows.ts must say a resumed transcript is included when records predate the process start')
  const compacted = [...fresh, user('summary', { isCompactSummary: true }, '2026-08-26T12:06:00.000Z')]
  const l3 = rows.limitsLine(rows.recordLimits(compacted as never, '2026-08-26T12:00:00.000Z'), 2, clock)
  check('a compaction says the gap in one line', /a compaction hides the earlier prompts/.test(l3), l3, 'limitsLine in src/screen/prompts-panel/rows.ts must say that a compaction hides the earlier prompts')
  const fullest = rows.limitsLine(rows.recordLimits(compacted as never, '2026-08-26T13:00:00.000Z'), 120, clock)
  check('the fullest limits line fits the 100-column header whole (≤ 96 cells)', fullest.length <= 96, `${fullest.length}: ${fullest}`, 'shorten the wording of limitsLine in src/screen/prompts-panel/rows.ts so its longest form fits the header')
  const boundary = [...fresh, { type: 'system', subtype: 'compact_boundary', content: '', uuid: uuid(), timestamp: '2026-08-26T12:07:00.000Z' }]
  check('a compact_boundary system row counts as a compaction too', rows.recordLimits(boundary as never).compacted)
  check('one prompt reads singular', rows.limitsLine(rows.recordLimits([fresh[0]!] as never, '2026-08-26T12:00:00.000Z'), 1, clock).startsWith('1 prompt since'))
  check('clockOf paints HH:MM and never throws on junk', /^\d\d:\d\d$/.test(rows.clockOf('2026-08-26T12:01:00.000Z')) && rows.clockOf('junk') === '--:--')
}



{
  console.log('\n§FC-080 the composer slot height truth')
  const layout = await import('../../src/screen/prompts-panel/composerLayout.ts')
  check('an empty buffer needs header + one input row', layout.promptsComposerRows(0) === 2)
  check('a one-line buffer needs 2', layout.promptsComposerRows(60) === 2)
  check('a wrapped buffer grows the declaration', layout.promptsComposerRows(200) === 4)
  check(
    'a ceiling-sized paste is CAPPED — never the whole panel',
    layout.promptsComposerRows(4000) === layout.COMPOSER_SLOT_MAX_ROWS,
    String(layout.promptsComposerRows(4000)),
    'promptsComposerRows in src/screen/prompts-panel/composerLayout.ts must cap its result at COMPOSER_SLOT_MAX_ROWS',
  )
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prove-prompt-rows — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
