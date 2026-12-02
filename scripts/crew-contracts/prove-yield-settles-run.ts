#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { apiRefusalOf, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'

const WHERE = 'fix: a helper bound to a contract whose response carries text and exactly one tool call, an accepted StructuredOutput, settles its run on that response — the optional field on TurnParams (src/engine/loop/turn-machine.ts) read in src/engine/loop/turn/, set only by src/tools/crewmate/runCrewmate.ts for a bound contract; the report is the response\'s text, or a built-in outcome\'s summary when it wrote none. It settles only on a clean response: no refused call on any row of it, no synthetic error row, a stop reason that is the tool call (src/engine/loop/turn/afterTools.ts, src/tools/crewmate/structuredResult.ts); and a transcript that ends on the accepted call\'s result reads as a completed run with that response\'s words as its final text (src/crew/crewmates/crewmateTranscriptReader.ts)'
const TOOL = 'StructuredOutput'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the settle-on-call proof ran past 300s: a scripted helper never settled; the last section printed above names the launch. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

const outcome = (summary: string): Record<string, unknown> => ({ outcome: 'done', summary, findings: ['README.md:1 is the title'], unresolved: [], checks: [], recommendedNextAction: '' })
const CALL_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
type Launch = { key: string; opening: string; parent: string; launchId: string; input: Record<string, unknown>; child: ScriptedTurn[] }
const said = (words: string): string => JSON.stringify({ text: words }).slice(1, -1)
const launchOf = (key: string, input: Record<string, unknown>, child: (opening: string) => Array<Record<string, unknown>>): Launch => {
  const opening = `Y5-${key}-child-brief`
  return { key, opening, parent: `Y5-${key}-parent-ask`, launchId: `y5-${key}-launch`, input: { description: `${key} helper`, prompt: opening, ...input }, child: [...child(opening), ...Array.from({ length: 4 }, () => ({ kind: 'text', text: `${key.toUpperCase()}-EXTRA-TURN` }))].map(turn => ({ ...turn, whenSaid: opening }) as ScriptedTurn) }
}
const call = (id: string, input: Record<string, unknown>, preText?: string): Record<string, unknown> => ({ kind: 'tool_use', name: TOOL, id, input, ...(preText !== undefined ? { preText } : {}) })

const LAUNCHES: Launch[] = [
  launchOf('settle', { name: 'settle' }, () => [call('y5-settle-yield', outcome('the settle helper is done'), 'SETTLE-REPORT-WORDS')]),
  launchOf('rounds', {}, () => [{ kind: 'tool_use', name: 'Read', id: 'y5-rounds-read', input: { file_path: 'README.md' } }, call('y5-rounds-yield', outcome('one tool round, then the call'), 'ROUNDS-REPORT-WORDS')]),
  launchOf('summary', {}, () => [call('y5-summary-yield', outcome('SUMMARY-IS-THE-REPORT'))]),
  launchOf('explicitsaid', { output_schema: CALL_SCHEMA }, () => [call('y5-explicitsaid-yield', { answer: 'said beside the call' }, 'EXPLICIT-REPORT-WORDS')]),
  launchOf('explicitsilent', { output_schema: CALL_SCHEMA }, () => [call('y5-explicitsilent-yield', { answer: 'no words beside the call' }), { kind: 'text', text: 'EXPLICIT-CLOSING-WORDS' }]),
  launchOf('refused', {}, () => [call('y5-refused-bad', { outcome: 'done' }, 'REFUSED-FIRST-WORDS'), call('y5-refused-good', outcome('fixed after the validator spoke'), 'REFUSED-THEN-FIXED-WORDS')]),
  launchOf('beside', {}, () => [{ kind: 'paced_tool_use', preDeltas: ['BESIDE-REPORT-WORDS'], gapMs: 1, tools: [{ name: 'Read', id: 'y5-beside-read', input: { file_path: 'README.md' } }, { name: TOOL, id: 'y5-beside-yield', input: outcome('a call with another tool beside it') }] }, { kind: 'text', text: 'BESIDE-CLOSING-WORDS' }]),
  launchOf('blocked', {}, () => [call('y5-blocked-first', outcome('first try'), 'BLOCK-THIS-ANSWER the first time'), call('y5-blocked-second', outcome('second try'), 'ANSWER-AFTER-THE-HOOK')]),
  launchOf('toolless', { crewmate_type: 'plain-talker' }, () => [{ kind: 'text', text: 'TOOLLESS-PROSE-REPORT' }]),
  launchOf('dupother', {}, () => [
    { kind: 'paced_tool_use', preDeltas: ['DUPOTHER-FIRST-WORDS'], gapMs: 1, tools: [{ name: TOOL, id: 'y5-dupother-shared', input: outcome('beside a call under the same id') }, { name: 'Read', id: 'y5-dupother-shared', input: { file_path: 'README.md' } }] },
    { kind: 'tool_use', name: 'Read', id: 'y5-dupother-reissued', input: { file_path: 'README.md' } },
    call('y5-dupother-final', outcome('after the correction'), 'DUPOTHER-FINAL-WORDS'),
  ]),
  launchOf('dupyield', {}, () => [
    { kind: 'paced_tool_use', preDeltas: ['DUPYIELD-FIRST-WORDS'], gapMs: 1, tools: [{ name: TOOL, id: 'y5-dupyield-shared', input: outcome('the first of two under one id') }, { name: TOOL, id: 'y5-dupyield-shared', input: outcome('the second of two under one id') }] },
    call('y5-dupyield-final', outcome('one call, after the correction'), 'DUPYIELD-FINAL-WORDS'),
  ]),
  launchOf('cutoff', {}, () => [
    { kind: 'stream', blocks: [{ type: 'text', deltas: ['CUTOFF-FIRST-WORDS'] }], gapMs: 1, stopReason: 'max_tokens', tools: [{ name: TOOL, id: 'y5-cutoff-first', input: outcome('written before the output limit') }] },
    call('y5-cutoff-final', outcome('after the output limit'), 'CUTOFF-FINAL-WORDS'),
  ]),
  launchOf('declined', {}, () => [
    { kind: 'stream', blocks: [{ type: 'text', deltas: ['DECLINED-FIRST-WORDS'] }], gapMs: 1, stopReason: 'refusal', tools: [{ name: TOOL, id: 'y5-declined-first', input: outcome('written before the refusal stop') }] },
    call('y5-declined-final', outcome('after the refusal stop'), 'DECLINED-FINAL-WORDS'),
  ]),
]
const RESUME_PARENT = 'Y5-resume-parent-ask'
const LATER = { send: 'Y5-later-send-ask', stop: 'Y5-later-stop-ask', read: 'Y5-later-read-ask', resume: 'Y5-later-resume-ask' }
const laterSend = { to: '', message: 'Y5-LATER-MESSAGE' }
const laterStop = { task_id: '' }
const laterRecord = { ref: '' }
const laterReport = { ref: '' }
const laterSummaryReport = { ref: '' }
const laterResume = { to: '', message: 'Y5-LATER-RESUME' }
const SID = randomUUID()

const world = await makeWorld('crew-yield-settles', [
  ...LAUNCHES.flatMap(launch => [
    ...launch.child,
    { kind: 'tool_use' as const, name: 'Crewmate', id: launch.launchId, input: launch.input, whenSaid: launch.parent, model: LEAD_MODEL },
    { kind: 'text' as const, text: `PARENT-SAW-${launch.key}`, whenSaid: launch.parent, model: LEAD_MODEL },
  ]),
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'y5-resume', input: { to: 'settle', message: 'Y5-RESUME-AFTER-SETTLE' }, whenSaid: RESUME_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'PARENT-RESUME-DONE', whenSaid: RESUME_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'SendMessage', id: 'y5-later-send', input: laterSend, whenSaid: LATER.send, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-SEND-DONE', whenSaid: LATER.send, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'TaskStop', id: 'y5-later-stop', input: laterStop, whenSaid: LATER.stop, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-STOP-DONE', whenSaid: LATER.stop, model: LEAD_MODEL },
  { kind: 'paced_tool_use', preDeltas: [], gapMs: 1, tools: [{ name: 'Inspect', id: 'y5-later-record', input: laterRecord }, { name: 'Inspect', id: 'y5-later-report', input: laterReport }, { name: 'Inspect', id: 'y5-later-summary-report', input: laterSummaryReport }], whenSaid: LATER.read, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-READ-DONE', whenSaid: LATER.read, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'y5-later-resume', input: laterResume, whenSaid: LATER.resume, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-RESUME-DONE', whenSaid: LATER.resume, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
writeFileSync(join(world.project, '.mercury', 'agents', 'plain-talker.md'), '---\nname: plain-talker\ndescription: A helper with no tools, which answers in prose\ntools: []\n---\nYou answer in prose.\n')
const answersLog = join(world.dir, 'turn-answers.jsonl')
const blockFlag = join(world.dir, 'blocked-once')
writeFileSync(join(world.config, 'settings.json'), JSON.stringify({ events: { hooks: { 'turn.answer': [{ name: 'answer log', run: `payload="$(cat)"; printf '%s\\n' "$payload" >> '${answersLog}'; if [ ! -f '${blockFlag}' ] && printf '%s' "$payload" | grep -q BLOCK-THIS-ANSWER; then touch '${blockFlag}'; echo HOOK-SAYS-AGAIN >&2; exit 2; fi` }] } } }))

type Body = { messages?: Array<{ role?: string; content?: unknown }>; tools?: Array<{ name?: string }> }
const childBodies = (launch: Launch): Array<{ body: Body; raw: string }> => world.fixture.messageRequests().filter(request => request.raw.includes(said(launch.opening)) && !request.raw.includes(said(launch.parent))).map(request => ({ body: request.body as Body, raw: request.raw }))
const projects = join(world.config, 'projects')
const agentIdOf = (launch: Launch): string => {
  for (const file of readdirSync(projects, { recursive: true }) as string[]) {
    const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
    if (match && readFileSync(join(projects, file), 'utf8').includes(launch.opening)) return match[1]!
  }
  return ''
}
const transcriptOf = (launch: Launch): string | undefined => findFiles(projects, `agent-${agentIdOf(launch)}.jsonl`)[0]
const resultFileOf = (launch: Launch): { status?: unknown; data?: unknown } | null => {
  const transcript = transcriptOf(launch)
  const file = transcript === undefined ? undefined : join(dirname(transcript), `${agentIdOf(launch)}.json`)
  return file !== undefined && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { status?: unknown; data?: unknown }) : null
}
const lastTurnRow = (launch: Launch): string => {
  const transcript = transcriptOf(launch)
  if (transcript === undefined) return '(no transcript)'
  const rows = readFileSync(transcript, 'utf8').split('\n').filter(line => line.includes('"kind":"input"') || line.includes('"kind":"output"'))
  return rows.at(-1) ?? '(empty)'
}
const hookAnswers = (): string[] => (existsSync(answersLog) ? readFileSync(answersLog, 'utf8').split('\n').filter(Boolean) : [])

const session = bootLead(world, ['--sovereign', '--session-id', SID], ['Crewmate', 'ResumeCrewmate'])
let outcomes = 0
const ask = async (words: string): Promise<void> => {
  session.submit(words)
  outcomes++
  await session.waitFor(`the lead settled "${words}"`, () => session.frames.filter(row => row.type === 'outcome').length >= outcomes)
}
let later: ReturnType<typeof bootLead> | null = null

try {
  const by = Object.fromEntries(LAUNCHES.map(launch => [launch.key, launch])) as Record<string, Launch>
  for (const launch of LAUNCHES) await ask(launch.parent)
  const requestsOf = (key: string): number => childBodies(by[key]!).length
  const resultOf = (key: string): { text: string; isError: boolean } | null => toolResultOf(world, by[key]!.launchId)

  console.log('\n── an accepted call beside the helper\'s words settles the run ──')
  check('one response with text and an accepted StructuredOutput call is the helper\'s only request', requestsOf('settle') === 1, `the helper made ${requestsOf('settle')} request(s); a compliant helper must not pay a closing request`)
  check('the launch result\'s report is the text of that response', resultOf('settle') !== null && !resultOf('settle')!.isError && resultOf('settle')!.text.includes('SETTLE-REPORT-WORDS') && !resultOf('settle')!.text.includes('SETTLE-EXTRA-TURN'), JSON.stringify(resultOf('settle'))?.slice(0, 400))
  check('the typed result is valid and in <agentId>.json', resultFileOf(by.settle!)?.status === 'valid' && isDeepStrictEqual(resultFileOf(by.settle!)?.data, outcome('the settle helper is done')), JSON.stringify(resultFileOf(by.settle!))?.slice(0, 400))
  check('the transcript ends on the call\'s result row', lastTurnRow(by.settle!).includes('"kind":"tool-result"') && lastTurnRow(by.settle!).includes('y5-settle-yield'), lastTurnRow(by.settle!).slice(0, 400))
  check('a helper that used one tool first costs that round plus one', requestsOf('rounds') === 2 && resultOf('rounds')?.text.includes('ROUNDS-REPORT-WORDS') === true, `the helper made ${requestsOf('rounds')} request(s); result: ${JSON.stringify(resultOf('rounds'))?.slice(0, 300)}`)
  check('with no words beside the call, a built-in outcome\'s summary is the report and the run still settles', requestsOf('summary') === 1 && resultOf('summary')?.text.includes('SUMMARY-IS-THE-REPORT') === true, `the helper made ${requestsOf('summary')} request(s); result: ${JSON.stringify(resultOf('summary'))?.slice(0, 300)}`)
  check('an explicit schema with words beside its call settles the same way and keeps its structured block', requestsOf('explicitsaid') === 1 && resultOf('explicitsaid')?.text.includes('EXPLICIT-REPORT-WORDS') === true && resultOf('explicitsaid')?.text.includes('<structured status="valid">') === true, `the helper made ${requestsOf('explicitsaid')} request(s); result: ${JSON.stringify(resultOf('explicitsaid'))?.slice(0, 400)}`)
  check('an explicit schema with no words beside its call gets its closing request, as before', requestsOf('explicitsilent') === 2 && resultOf('explicitsilent')?.text.includes('EXPLICIT-CLOSING-WORDS') === true, `the helper made ${requestsOf('explicitsilent')} request(s); result: ${JSON.stringify(resultOf('explicitsilent'))?.slice(0, 300)}`)

  console.log('\n── the turn.answer hook still has its say ──')
  check('turn.answer fires for the settled helper with the response\'s text as the answer', hookAnswers().some(line => line.includes('SETTLE-REPORT-WORDS')), `the hook saw ${hookAnswers().length} answer(s): ${hookAnswers().map(line => line.slice(0, 120)).join(' | ')}`)
  const blocked = childBodies(by.blocked!)
  check('a hook that blocks sends the helper on with the hook\'s words after the tool result, and its next accepted call settles', blocked.length === 2 && blocked[1]!.raw.includes('HOOK-SAYS-AGAIN') && blocked[1]!.raw.includes('y5-blocked-first') && resultOf('blocked')?.text.includes('ANSWER-AFTER-THE-HOOK') === true, `the helper made ${blocked.length} request(s); second carries the hook's words: ${blocked[1]?.raw.includes('HOOK-SAYS-AGAIN')}; result: ${JSON.stringify(resultOf('blocked'))?.slice(0, 300)}`)

  console.log('\n── nothing else settles a run early ──')
  const refused = childBodies(by.refused!)
  check('a call the schema refuses does not settle: the helper sees the validator\'s words and calls again', refused.length === 2 && refused[1]!.raw.includes('y5-refused-bad') && /required|must have|missing/i.test(refused[1]!.raw.slice(refused[1]!.raw.indexOf('y5-refused-bad'))) && resultOf('refused')?.text.includes('REFUSED-THEN-FIXED-WORDS') === true && resultFileOf(by.refused!)?.status === 'valid', `the helper made ${refused.length} request(s); result: ${JSON.stringify(resultOf('refused'))?.slice(0, 300)}; file status ${String(resultFileOf(by.refused!)?.status)}`)
  check('a response with another tool call beside StructuredOutput does not settle: the helper is asked on', requestsOf('beside') === 2 && resultOf('beside') !== null && !resultOf('beside')!.isError, `the helper made ${requestsOf('beside')} request(s); result: ${JSON.stringify(resultOf('beside'))?.slice(0, 300)}`)
  const toolless = childBodies(by.toolless!)
  check('a helper whose roster holds no tool has no contract and is untouched: one request, no StructuredOutput offered, its prose is the report', toolless.length === 1 && !(toolless[0]!.body.tools ?? []).some(tool => tool.name === TOOL) && resultOf('toolless')?.text.includes('TOOLLESS-PROSE-REPORT') === true, `the helper made ${toolless.length} request(s) with roster ${(toolless[0]?.body.tools ?? []).map(tool => tool.name).join(' ') || '(empty)'}; result: ${JSON.stringify(resultOf('toolless'))?.slice(0, 300)}`)

  console.log('\n── a refused call beside the accepted one stops the settle ──')
  const dupother = childBodies(by.dupother!)
  check('a second call under the accepted call\'s id does not settle the run: the correction is sent', dupother.length >= 2 && /duplicate call id/i.test(dupother[1]!.raw) && dupother[1]!.raw.includes('y5-dupother-shared'), `the helper made ${dupother.length} request(s); a response holding a refused call must be followed by the correction naming it`)
  check('the helper re-issues the other call, it is answered, and its next accepted call settles', dupother.length === 3 && dupother[2]!.raw.includes('"tool_use_id":"y5-dupother-reissued"') && resultOf('dupother')?.text.includes('DUPOTHER-FINAL-WORDS') === true && resultFileOf(by.dupother!)?.status === 'valid' && isDeepStrictEqual(resultFileOf(by.dupother!)?.data, outcome('after the correction')), `the helper made ${dupother.length} request(s); result: ${JSON.stringify(resultOf('dupother'))?.slice(0, 300)}; file: ${JSON.stringify(resultFileOf(by.dupother!))?.slice(0, 200)}`)
  check('the harness\'s note about the refused call is in neither the report nor a turn.answer', resultOf('dupother') !== null && !/provider emitted|call id already used/i.test(resultOf('dupother')!.text) && !hookAnswers().some(line => line.includes('DUPOTHER') && /provider emitted|call id already used/i.test(line)), `result: ${JSON.stringify(resultOf('dupother'))?.slice(0, 400)}; hook answers naming it: ${hookAnswers().filter(line => line.includes('DUPOTHER')).map(line => line.slice(0, 200)).join(' | ')}`)
  const dupyield = childBodies(by.dupyield!)
  check('two StructuredOutput calls under one id do not settle on the first: the correction is sent and the next single call settles', dupyield.length === 2 && /duplicate call id/i.test(dupyield[1]!.raw) && resultOf('dupyield')?.text.includes('DUPYIELD-FINAL-WORDS') === true && isDeepStrictEqual(resultFileOf(by.dupyield!)?.data, outcome('one call, after the correction')), `the helper made ${dupyield.length} request(s); result: ${JSON.stringify(resultOf('dupyield'))?.slice(0, 300)}; file: ${JSON.stringify(resultFileOf(by.dupyield!))?.slice(0, 200)}`)

  console.log('\n── a response that did not end on its tool call does not settle ──')
  const errorWords = /API Error|output token maximum|declined|refus/i
  const agree = (key: string): boolean => {
    const result = resultOf(key)
    const file = resultFileOf(by[key]!)
    if (result === null) return false
    const failed = result.isError || /\bfailed\b/i.test(result.text.slice(0, 240))
    return failed ? file?.status !== 'valid' : file?.status === 'valid' || file?.status === 'repaired'
  }
  const cutoff = childBodies(by.cutoff!)
  check('a response cut at the output limit after an intact call does not settle: the helper is asked on, as on 1.1.2', cutoff.length === 2 && cutoff[1]!.raw.includes('"tool_use_id":"y5-cutoff-first"') && resultOf('cutoff')?.text.includes('CUTOFF-FINAL-WORDS') === true, `the helper made ${cutoff.length} request(s); result: ${JSON.stringify(resultOf('cutoff'))?.slice(0, 300)}`)
  check('no error text reaches a turn.answer or the report, and the launch result agrees with the result file', resultOf('cutoff') !== null && !errorWords.test(resultOf('cutoff')!.text) && !hookAnswers().some(line => line.includes('CUTOFF') && errorWords.test(line)) && agree('cutoff'), `result: ${JSON.stringify(resultOf('cutoff'))?.slice(0, 300)}; file status ${String(resultFileOf(by.cutoff!)?.status)}; hook answers naming it: ${hookAnswers().filter(line => line.includes('CUTOFF')).map(line => line.slice(0, 240)).join(' | ')}`)
  const declined = childBodies(by.declined!)
  check('a response whose stop reason is a provider refusal does not settle on the call it carries', !(declined.length === 1 && resultFileOf(by.declined!)?.status === 'valid') && !hookAnswers().some(line => line.includes('DECLINED-FIRST-WORDS') && !line.includes('DECLINED-FINAL-WORDS') && resultFileOf(by.declined!)?.status === 'valid' && declined.length === 1), `the helper made ${declined.length} request(s) and its result file says ${String(resultFileOf(by.declined!)?.status)}; result: ${JSON.stringify(resultOf('declined'))?.slice(0, 300)}`)
  check('its launch result and its result file agree, and no error text is in a turn.answer', agree('declined') && !hookAnswers().some(line => line.includes('DECLINED') && /API Error/i.test(line)), `result: ${JSON.stringify(resultOf('declined'))?.slice(0, 300)}; file status ${String(resultFileOf(by.declined!)?.status)}; hook answers naming it: ${hookAnswers().filter(line => line.includes('DECLINED')).map(line => line.slice(0, 240)).join(' | ')}`)

  console.log('\n── a settled helper can be resumed ──')
  const before = childBodies(by.settle!).length
  await ask(RESUME_PARENT)
  const resumed = toolResultOf(world, 'y5-resume')
  if (resumed !== null && !resumed.isError) await session.waitFor('the resumed helper made a request', () => childBodies(by.settle!).length > before)
  const next = childBodies(by.settle!)[before]
  check('ResumeCrewmate resumes it and its next request carries the call\'s result row, then the new message', resumed !== null && !resumed.isError && next !== undefined && next.raw.includes('y5-settle-yield') && next.raw.includes('Y5-RESUME-AFTER-SETTLE') && next.raw.indexOf('y5-settle-yield') < next.raw.indexOf('Y5-RESUME-AFTER-SETTLE'), `ResumeCrewmate: ${JSON.stringify(resumed)?.slice(0, 200)}; the resumed request ${next === undefined ? 'was never made' : 'was made'}`)

  console.log('\n── read in a later process, a settled helper is a completed one ──')
  await session.end()
  const roundsId = agentIdOf(by.rounds!)
  const summaryId = agentIdOf(by.summary!)
  laterSend.to = roundsId
  laterStop.task_id = roundsId
  laterRecord.ref = `mercury://agent/${roundsId}`
  laterReport.ref = `mercury://agent/${roundsId}?child=report`
  laterSummaryReport.ref = `mercury://agent/${summaryId}?child=report`
  laterResume.to = roundsId
  later = bootLead(world, ['--sovereign', '--resume', SID], ['SendMessage', 'ResumeCrewmate', 'TaskStop', 'Inspect'])
  let laterOutcomes = 0
  const laterAsk = async (words: string): Promise<void> => {
    later!.submit(words)
    laterOutcomes++
    await later!.waitFor(`the later process settled "${words}"`, () => later!.frames.filter(row => row.type === 'outcome').length >= laterOutcomes)
  }
  const cut = /cut off|mid-turn/i
  const read = (id: string): string => toolResultOf(world, id)?.text ?? '(no result)'
  await laterAsk(LATER.send)
  check('SendMessage says the helper completed, not that it was cut off', roundsId !== '' && /\bcompleted\b/.test(read('y5-later-send')) && !cut.test(read('y5-later-send')), read('y5-later-send').slice(0, 400))
  await laterAsk(LATER.stop)
  check('the stop words say its transcript ends completed', /\bcompleted\b/.test(read('y5-later-stop')) && !cut.test(read('y5-later-stop')), read('y5-later-stop').slice(0, 400))
  await laterAsk(LATER.read)
  check('mercury://agent/<id> reads it as completed', /\bcompleted\b/.test(read('y5-later-record')) && !cut.test(read('y5-later-record')), read('y5-later-record').slice(0, 600))
  check('its ?child=report shows the words it wrote beside its call', read('y5-later-report').includes('ROUNDS-REPORT-WORDS') && !cut.test(read('y5-later-report')), read('y5-later-report').slice(0, 600))
  check('a helper that wrote no words shows its outcome\'s summary as the report', summaryId !== '' && read('y5-later-summary-report').includes('SUMMARY-IS-THE-REPORT') && !/no final text/i.test(read('y5-later-summary-report')) && !cut.test(read('y5-later-summary-report')), read('y5-later-summary-report').slice(0, 600))
  const beforeLater = childBodies(by.rounds!).length
  await laterAsk(LATER.resume)
  const laterResumed = toolResultOf(world, 'y5-later-resume')
  if (laterResumed !== null && !laterResumed.isError) await later.waitFor('the helper resumed from its transcript made a request', () => childBodies(by.rounds!).length > beforeLater)
  const laterNext = childBodies(by.rounds!)[beforeLater]
  check('ResumeCrewmate says it had completed and resumes it from its transcript: the call\'s result row, then the new message', laterResumed !== null && !laterResumed.isError && /\bcompleted\b/.test(laterResumed.text) && !cut.test(laterResumed.text) && laterNext !== undefined && laterNext.raw.includes('y5-rounds-yield') && laterNext.raw.includes('Y5-LATER-RESUME') && laterNext.raw.indexOf('y5-rounds-yield') < laterNext.raw.indexOf('Y5-LATER-RESUME'), `ResumeCrewmate: ${JSON.stringify(laterResumed)?.slice(0, 300)}; the resumed request ${laterNext === undefined ? 'was never made' : 'was made'}`)

  const malformed = world.fixture.messageRequests().map((request, at) => ({ at, refusal: apiRefusalOf(request.body) })).filter(row => row.refusal !== null)
  check('every request of this journey is one the provider would accept: each tool_use is answered in the next message', malformed.length === 0, malformed.map(row => `request ${row.at + 1}: ${row.refusal}`).join(' | '))
} catch (error) {
  check('the scripted journey ran to its end', false, String(error))
} finally {
  await session.end()
  if (later !== null) await later.end()
  await closeWorld(world)
}

const main = await makeWorld('crew-yield-main-schema', [
  { kind: 'tool_use', name: TOOL, id: 'y5-main-yield', input: { answer: 'the main session answers' }, preText: 'MAIN-WORDS-BESIDE-THE-CALL', model: LEAD_MODEL },
  { kind: 'text', text: 'MAIN-CLOSING-WORDS', model: LEAD_MODEL },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const own = bootLead(main, ['--sovereign', '--session-id', randomUUID(), '--schema', JSON.stringify(CALL_SCHEMA)], ['Read'])
try {
  console.log('\n── the main session\'s own StructuredOutput is untouched ──')
  own.submit('Y5-main-session-ask')
  await own.waitFor('the main session settled its turn', () => own.frames.some(row => row.type === 'outcome'))
  const requests = main.fixture.messageRequests().length
  check('a session run with --schema still makes its closing request after its own StructuredOutput call', requests === 2 && JSON.stringify(own.frames).includes('MAIN-CLOSING-WORDS'), `the main session made ${requests} request(s)`)
} catch (error) {
  check('the main-session journey ran to its end', false, String(error))
} finally {
  await own.end()
  await closeWorld(main)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
