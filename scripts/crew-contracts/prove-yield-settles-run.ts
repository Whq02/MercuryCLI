#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { apiRefusalOf, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'

const WHERE = 'fix: a helper bound to a contract whose response carries text and exactly one tool call, an accepted StructuredOutput, settles its run on that response — the optional field on TurnParams (src/engine/loop/turn-machine.ts) read in src/engine/loop/turn/, set only by src/tools/crewmate/runCrewmate.ts for a bound contract; the report is the response\'s text, or a built-in outcome\'s summary when it wrote none. A transcript that ends on the accepted call\'s result reads as a completed run with that response\'s words as its final text (src/crew/crewmates/crewmateTranscriptReader.ts)'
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
  launchOf('twocalls', {}, () => [
    { kind: 'paced_tool_use', preDeltas: ['TWOCALLS-FIRST-WORDS'], gapMs: 1, tools: [{ name: TOOL, id: 'y5-twocalls-first', input: outcome('the first of two calls') }, { name: TOOL, id: 'y5-twocalls-second', input: outcome('the second of two calls') }] },
    call('y5-twocalls-final', outcome('one call at last'), 'TWOCALLS-FINAL-WORDS'),
  ]),
  launchOf('repairsettle', { output_schema: CALL_SCHEMA }, () => [{ kind: 'text', text: 'REPAIRSETTLE-PROSE-BEFORE-THE-ASK' }, call('y5-repairsettle-yield', { answer: 'given on the repair turn' })]),
  launchOf('background', { run_in_background: true }, () => [{ kind: 'paced_tool_use', preDeltas: ['BACKGROUND-', 'REPORT-', 'WORDS'], gapMs: 500, tools: [{ name: TOOL, id: 'y5-background-yield', input: outcome('the background helper is done') }] }]),
  launchOf('stopped', { run_in_background: true }, () => [call('y5-stopped-yield', outcome('accepted before the stop'), 'STALL-THIS-ANSWER while the gate is asked')]),
]
const RESUME_PARENT = 'Y5-resume-parent-ask'
const STOP_PARENT = 'Y5-stop-the-stalled-ask'
const AFTER_STOP_PARENT = 'Y5-resume-the-stopped-ask'
const stopInput = { task_id: '' }
const afterStopInput = { to: '', message: 'Y5-RESUME-AFTER-THE-STOP' }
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
  { kind: 'text', text: 'PARENT-NOTED-BACKGROUND', whenBody: 'BACKGROUND-REPORT-WORDS', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'TaskStop', id: 'y5-stop', input: stopInput, whenSaid: STOP_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'PARENT-STOP-DONE', whenSaid: STOP_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'y5-after-stop', input: afterStopInput, whenSaid: AFTER_STOP_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'PARENT-AFTER-STOP-DONE', whenSaid: AFTER_STOP_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'SendMessage', id: 'y5-later-send', input: laterSend, whenSaid: LATER.send, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-SEND-DONE', whenSaid: LATER.send, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'TaskStop', id: 'y5-later-stop', input: laterStop, whenSaid: LATER.stop, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-STOP-DONE', whenSaid: LATER.stop, model: LEAD_MODEL },
  { kind: 'paced_tool_use', preDeltas: [], gapMs: 1, tools: [{ name: 'Inspect', id: 'y5-later-record', input: laterRecord }, { name: 'Inspect', id: 'y5-later-report', input: laterReport }, { name: 'Inspect', id: 'y5-later-summary-report', input: laterSummaryReport }], whenSaid: LATER.read, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-READ-DONE', whenSaid: LATER.read, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'y5-later-resume', input: laterResume, whenSaid: LATER.resume, model: LEAD_MODEL },
  { kind: 'text', text: 'LATER-RESUME-DONE', whenSaid: LATER.resume, model: LEAD_MODEL },
  ...Array.from({ length: 16 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
writeFileSync(join(world.project, '.mercury', 'agents', 'plain-talker.md'), '---\nname: plain-talker\ndescription: A helper with no tools, which answers in prose\ntools: []\n---\nYou answer in prose.\n')
const answersLog = join(world.dir, 'turn-answers.jsonl')
const blockFlag = join(world.dir, 'blocked-once')
writeFileSync(join(world.config, 'settings.json'), JSON.stringify({ events: { hooks: { 'turn.answer': [{ name: 'answer log', run: `payload="$(cat)"; printf '%s\\n' "$payload" >> '${answersLog}'; if printf '%s' "$payload" | grep -q STALL-THIS-ANSWER; then sleep 20; fi; if [ ! -f '${blockFlag}' ] && printf '%s' "$payload" | grep -q BLOCK-THIS-ANSWER; then touch '${blockFlag}'; echo HOOK-SAYS-AGAIN >&2; exit 2; fi` }] } } }))

type Body = { messages?: Array<{ role?: string; content?: unknown }>; tools?: Array<{ name?: string }> }
type Part = { type?: string; text?: string; tool_use_id?: string; is_error?: boolean; role?: string }
const partsOf = (body: Body | undefined): Part[] => (body?.messages ?? []).flatMap(item => (Array.isArray(item.content) ? (item.content as Part[]).map(part => ({ ...part, role: item.role })) : [{ type: 'text', text: String(item.content ?? ''), role: item.role }]))
const resultThenWords = (body: Body | undefined, callId: string, words: string): boolean => {
  const parts = partsOf(body)
  const result = parts.findIndex(part => part.role === 'user' && part.type === 'tool_result' && part.tool_use_id === callId && part.is_error !== true)
  return result !== -1 && parts.some((part, at) => at > result && part.role === 'user' && part.type === 'text' && (part.text ?? '').includes(words))
}
const answered = (body: Body | undefined, callId: string): boolean => partsOf(body).some(part => part.role === 'user' && part.type === 'tool_result' && part.tool_use_id === callId)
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
type HookRow = { crewmate_id?: string; turn_id?: string; answer?: unknown; again?: unknown }
const firesOf = (launch: Launch): HookRow[] => {
  const id = agentIdOf(launch)
  return hookAnswers().map(line => JSON.parse(line) as HookRow).filter(row => id !== '' && row.crewmate_id === id)
}
const shown = (rows: HookRow[]): string => JSON.stringify(rows.map(row => ({ answer: row.answer, again: row.again })))

const session = bootLead(world, ['--sovereign', '--session-id', SID], ['Crewmate', 'ResumeCrewmate', 'TaskStop'])
const ended = (answer: string): boolean => session.frames.some(row => row.type === 'text' && row.text === answer && row.parent_call_id === undefined)
const ask = async (words: string, answer: string): Promise<void> => {
  session.submit(words)
  await session.waitFor(`the lead answered "${words}" with ${answer}`, () => ended(answer))
}
let later: ReturnType<typeof bootLead> | null = null

try {
  const by = Object.fromEntries(LAUNCHES.map(launch => [launch.key, launch])) as Record<string, Launch>
  for (const launch of LAUNCHES.filter(each => each.key !== 'stopped')) await ask(launch.parent, `PARENT-SAW-${launch.key}`)
  await session.waitFor('every foreground launch has its result', () => LAUNCHES.every(launch => launch.input.run_in_background === true || toolResultOf(world, launch.launchId) !== null))
  await session.waitFor('the background helper\'s notice started a turn of the lead', () => ended('PARENT-NOTED-BACKGROUND'))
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
  const once = (key: string, words: string): boolean => {
    const fires = firesOf(by[key]!)
    return fires.length === 1 && fires[0]!.answer === words && fires[0]!.again === false
  }
  const SETTLED: Array<[string, string]> = [['settle', 'SETTLE-REPORT-WORDS'], ['rounds', 'ROUNDS-REPORT-WORDS'], ['summary', 'SUMMARY-IS-THE-REPORT'], ['explicitsaid', 'EXPLICIT-REPORT-WORDS'], ['explicitsilent', 'EXPLICIT-CLOSING-WORDS'], ['refused', 'REFUSED-FIRST-WORDS\nREFUSED-THEN-FIXED-WORDS'], ['beside', 'BESIDE-REPORT-WORDS\nBESIDE-CLOSING-WORDS'], ['twocalls', 'TWOCALLS-FIRST-WORDS\nTWOCALLS-FINAL-WORDS'], ['background', 'BACKGROUND-REPORT-WORDS']]
  const misfired = SETTLED.filter(([key, words]) => !once(key, words))
  check('turn.answer is asked exactly once for each helper, with exactly its report as the answer and as a first asking', misfired.length === 0, misfired.map(([key, words]) => `${key} wanted one asking with ${JSON.stringify(words)} and got ${shown(firesOf(by[key]!))}`).join('; '))
  const blocked = childBodies(by.blocked!)
  check('a hook that blocks sends the helper on with the hook\'s words after the call\'s result, and its next accepted call settles', blocked.length === 2 && resultThenWords(blocked[1]?.body, 'y5-blocked-first', 'HOOK-SAYS-AGAIN') && resultOf('blocked')?.text.includes('ANSWER-AFTER-THE-HOOK') === true, `the helper made ${blocked.length} request(s); its second holds the accepted result of y5-blocked-first and then the hook's words: ${resultThenWords(blocked[1]?.body, 'y5-blocked-first', 'HOOK-SAYS-AGAIN')}; result: ${JSON.stringify(resultOf('blocked'))?.slice(0, 300)}`)
  const blockedFires = firesOf(by.blocked!)
  check('that hook is asked twice and no more: the blocked words first, then the next answer as a second asking of the same turn', blockedFires.length === 2 && blockedFires[0]!.answer === 'BLOCK-THIS-ANSWER the first time' && blockedFires[0]!.again === false && blockedFires[1]!.answer === 'ANSWER-AFTER-THE-HOOK' && blockedFires[1]!.again === true && blockedFires[0]!.turn_id === blockedFires[1]!.turn_id, `${shown(blockedFires)}; turn ids ${blockedFires.map(row => row.turn_id).join(' ')}`)

  console.log('\n── nothing else settles a run early ──')
  const refused = childBodies(by.refused!)
  check('a call the schema refuses does not settle: the helper sees the validator\'s words and calls again', refused.length === 2 && refused[1]!.raw.includes('y5-refused-bad') && /required|must have|missing/i.test(refused[1]!.raw.slice(refused[1]!.raw.indexOf('y5-refused-bad'))) && resultOf('refused')?.text.includes('REFUSED-THEN-FIXED-WORDS') === true && resultFileOf(by.refused!)?.status === 'valid', `the helper made ${refused.length} request(s); result: ${JSON.stringify(resultOf('refused'))?.slice(0, 300)}; file status ${String(resultFileOf(by.refused!)?.status)}`)
  check('a response with another tool call beside StructuredOutput does not settle: the helper is asked on', requestsOf('beside') === 2 && resultOf('beside') !== null && !resultOf('beside')!.isError, `the helper made ${requestsOf('beside')} request(s); result: ${JSON.stringify(resultOf('beside'))?.slice(0, 300)}`)
  const toolless = childBodies(by.toolless!)
  check('a helper whose roster holds no tool has no contract and is untouched: one request, no StructuredOutput offered, its prose is the report', toolless.length === 1 && !(toolless[0]!.body.tools ?? []).some(tool => tool.name === TOOL) && resultOf('toolless')?.text.includes('TOOLLESS-PROSE-REPORT') === true, `the helper made ${toolless.length} request(s) with roster ${(toolless[0]?.body.tools ?? []).map(tool => tool.name).join(' ') || '(empty)'}; result: ${JSON.stringify(resultOf('toolless'))?.slice(0, 300)}`)

  const twocalls = childBodies(by.twocalls!)
  check('two StructuredOutput calls in one response do not settle: both are answered, the helper is asked on, and its next single call is the result', twocalls.length === 2 && answered(twocalls[1]?.body, 'y5-twocalls-first') && answered(twocalls[1]?.body, 'y5-twocalls-second') && resultOf('twocalls')?.text.includes('TWOCALLS-FINAL-WORDS') === true && isDeepStrictEqual(resultFileOf(by.twocalls!)?.data, outcome('one call at last')), `the helper made ${twocalls.length} request(s); result: ${JSON.stringify(resultOf('twocalls'))?.slice(0, 300)}; file: ${JSON.stringify(resultFileOf(by.twocalls!))?.slice(0, 240)}`)

  console.log('\n── a call given on a repair turn settles too ──')
  const repairsettle = childBodies(by.repairsettle!)
  const repairFires = firesOf(by.repairsettle!)
  check('a helper under a caller\'s schema that wrote prose and then gave its call when asked makes two requests, and the result is repaired', repairsettle.length === 2 && /StructuredOutput repair 1 of 2/.test(repairsettle[1]!.raw) && resultFileOf(by.repairsettle!)?.status === 'repaired' && isDeepStrictEqual(resultFileOf(by.repairsettle!)?.data, { answer: 'given on the repair turn' }), `the helper made ${repairsettle.length} request(s); file: ${JSON.stringify(resultFileOf(by.repairsettle!))?.slice(0, 300)}`)
  check('its report is the prose it wrote before it was asked', resultOf('repairsettle') !== null && !resultOf('repairsettle')!.isError && resultOf('repairsettle')!.text.includes('REPAIRSETTLE-PROSE-BEFORE-THE-ASK'), JSON.stringify(resultOf('repairsettle'))?.slice(0, 400))
  check('turn.answer is never asked with no answer: every asking for that helper carries its prose', repairFires.length >= 1 && repairFires.every(row => row.answer === 'REPAIRSETTLE-PROSE-BEFORE-THE-ASK'), shown(repairFires))

  console.log('\n── a background helper that settles reports once ──')
  const notices = world.fixture.messageRequests().filter(request => request.raw.includes(said(by.background!.parent))).flatMap(request => partsOf(request.body as Body)).filter(part => part.role === 'user' && part.type === 'text' && (part.text ?? '').includes('<task-notification>') && (part.text ?? '').includes('BACKGROUND-REPORT-WORDS')).map(part => part.text ?? '')
  check('it makes one request, and its completion notice tells the lead it completed, with its words', requestsOf('background') === 1 && notices.length >= 1 && notices[0]!.includes('<status>completed</status>') && resultFileOf(by.background!)?.status === 'valid', `the helper made ${requestsOf('background')} request(s); the notice: ${notices[0]?.slice(0, 500) ?? '(none reached the lead)'}; file status ${String(resultFileOf(by.background!)?.status)}`)

  console.log('\n── a stop between the accepted call and the settle ──')
  session.submit(by.stopped!.parent)
  await session.waitFor('the stalled helper\'s answer reached the hook', () => hookAnswers().some(line => line.includes('STALL-THIS-ANSWER')), 60_000)
  const stoppedId = agentIdOf(by.stopped!)
  stopInput.task_id = stoppedId
  afterStopInput.to = stoppedId
  await ask(STOP_PARENT, 'PARENT-STOP-DONE')
  const stop = toolResultOf(world, 'y5-stop')
  check('TaskStop stops the helper while its accepted call waits on the hook', stoppedId !== '' && stop !== null && !stop.isError, JSON.stringify(stop)?.slice(0, 300))
  await session.waitFor('the stopped helper\'s result file is written', () => resultFileOf(by.stopped!) !== null, 30_000).catch(() => undefined)
  const stoppedFile = resultFileOf(by.stopped!) as Record<string, unknown> | null
  const saysStopped = stoppedFile !== null && Object.values(stoppedFile).some(value => value === 'stopped' || (typeof value === 'object' && value !== null && Object.values(value as Record<string, unknown>).includes('stopped')))
  check('its result file keeps the accepted data and says the run was stopped, so it does not read as a clean completed result', stoppedFile !== null && isDeepStrictEqual(stoppedFile.data, outcome('accepted before the stop')) && saysStopped, JSON.stringify(stoppedFile)?.slice(0, 500))
  const beforeAfterStop = childBodies(by.stopped!).length
  await ask(AFTER_STOP_PARENT, 'PARENT-AFTER-STOP-DONE')
  const afterStop = toolResultOf(world, 'y5-after-stop')
  if (afterStop !== null && !afterStop.isError) await session.waitFor('the stopped helper, resumed, made the request that carries the new message', () => childBodies(by.stopped!).some(request => request.raw.includes('Y5-RESUME-AFTER-THE-STOP')))
  check('it is resumable: its next request holds the accepted call\'s result and then the new message', afterStop !== null && !afterStop.isError && resultThenWords(childBodies(by.stopped!)[beforeAfterStop]?.body, 'y5-stopped-yield', 'Y5-RESUME-AFTER-THE-STOP'), `ResumeCrewmate: ${JSON.stringify(afterStop)?.slice(0, 300)}`)

  console.log('\n── a settled helper can be resumed ──')
  const before = childBodies(by.settle!).length
  await ask(RESUME_PARENT, 'PARENT-RESUME-DONE')
  const resumed = toolResultOf(world, 'y5-resume')
  if (resumed !== null && !resumed.isError) await session.waitFor('the resumed helper made the request that carries the new message', () => childBodies(by.settle!).some(request => request.raw.includes('Y5-RESUME-AFTER-SETTLE')))
  const next = childBodies(by.settle!)[before]
  check('ResumeCrewmate resumes it and its next request holds the call\'s accepted result, then the new message', resumed !== null && !resumed.isError && resultThenWords(next?.body, 'y5-settle-yield', 'Y5-RESUME-AFTER-SETTLE'), `ResumeCrewmate: ${JSON.stringify(resumed)?.slice(0, 200)}; the resumed request ${next === undefined ? 'was never made' : `was made; its last message: ${JSON.stringify(next.body.messages?.at(-1)).slice(0, 400)}`}`)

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
  const laterAsk = async (words: string, answer: string): Promise<void> => {
    later!.submit(words)
    await later!.waitFor(`the later process answered "${words}" with ${answer}`, () => later!.frames.some(row => row.type === 'text' && row.text === answer && row.parent_call_id === undefined))
  }
  const cut = /cut off|mid-turn/i
  const read = (id: string): string => toolResultOf(world, id)?.text ?? '(no result)'
  await laterAsk(LATER.send, 'LATER-SEND-DONE')
  check('SendMessage says the helper completed, not that it was cut off', roundsId !== '' && /\bcompleted\b/.test(read('y5-later-send')) && !cut.test(read('y5-later-send')), read('y5-later-send').slice(0, 400))
  await laterAsk(LATER.stop, 'LATER-STOP-DONE')
  check('the stop words say its transcript ends completed', /\bcompleted\b/.test(read('y5-later-stop')) && !cut.test(read('y5-later-stop')), read('y5-later-stop').slice(0, 400))
  await laterAsk(LATER.read, 'LATER-READ-DONE')
  check('mercury://agent/<id> reads it as completed', /\bcompleted\b/.test(read('y5-later-record')) && !cut.test(read('y5-later-record')), read('y5-later-record').slice(0, 600))
  check('its ?child=report shows the words it wrote beside its call', read('y5-later-report').includes('ROUNDS-REPORT-WORDS') && !cut.test(read('y5-later-report')), read('y5-later-report').slice(0, 600))
  check('a helper that wrote no words shows its outcome\'s summary as the report', summaryId !== '' && read('y5-later-summary-report').includes('SUMMARY-IS-THE-REPORT') && !/no final text/i.test(read('y5-later-summary-report')) && !cut.test(read('y5-later-summary-report')), read('y5-later-summary-report').slice(0, 600))
  const beforeLater = childBodies(by.rounds!).length
  await laterAsk(LATER.resume, 'LATER-RESUME-DONE')
  const laterResumed = toolResultOf(world, 'y5-later-resume')
  if (laterResumed !== null && !laterResumed.isError) await later.waitFor('the helper resumed from its transcript made the request that carries the new message', () => childBodies(by.rounds!).some(request => request.raw.includes('Y5-LATER-RESUME')))
  const laterNext = childBodies(by.rounds!)[beforeLater]
  check('ResumeCrewmate says it had completed and resumes it from its transcript: the call\'s accepted result, then the new message', laterResumed !== null && !laterResumed.isError && /\bcompleted\b/.test(laterResumed.text) && !cut.test(laterResumed.text) && resultThenWords(laterNext?.body, 'y5-rounds-yield', 'Y5-LATER-RESUME'), `ResumeCrewmate: ${JSON.stringify(laterResumed)?.slice(0, 300)}; the resumed request ${laterNext === undefined ? 'was never made' : 'was made'}`)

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
