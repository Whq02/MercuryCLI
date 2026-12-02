#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { type ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: a run settles on its accepted StructuredOutput call only when the response is clean and nothing waits for the helper — the clean-response test and the yield rules in src/engine/loop/turn/afterTools.ts and noToolReply.ts, the words of a response in src/tools/crewmate/structuredResult.ts, the answer the end hooks carry in src/tools/crewmate/runCrewmate.ts'
const TOOL = 'StructuredOutput'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the settle edges proof ran past 300s: a scripted helper never settled; the last section printed above names the launch. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

const outcome = (summary: string): Record<string, unknown> => ({ outcome: 'done', summary, findings: [], unresolved: [], checks: [], recommendedNextAction: '' })
type Launch = { key: string; opening: string; parent: string; launchId: string; input: Record<string, unknown>; child: ScriptedTurn[] }
const said = (words: string): string => JSON.stringify({ text: words }).slice(1, -1)
const launchOf = (key: string, input: Record<string, unknown>, child: Array<Record<string, unknown>>): Launch => {
  const opening = `E5-${key}-child-brief`
  return { key, opening, parent: `E5-${key}-parent-ask`, launchId: `e5-${key}-launch`, input: { description: `${key} helper`, prompt: opening, ...input }, child: [...child, ...Array.from({ length: 4 }, () => ({ kind: 'text', text: `${key.toUpperCase()}-EXTRA-TURN` }))].map(turn => ({ ...turn, whenSaid: opening }) as ScriptedTurn) }
}
const call = (id: string, input: Record<string, unknown>, preText?: string): Record<string, unknown> => ({ kind: 'tool_use', name: TOOL, id, input, ...(preText !== undefined ? { preText } : {}) })
const streamed = (words: string, tools: Array<{ name: string; id: string; input: Record<string, unknown>; rawInput?: string }>, stopReason?: string): Record<string, unknown> => ({ kind: 'stream', blocks: [{ type: 'text', deltas: [words] }], gapMs: 1, tools, ...(stopReason !== undefined ? { stopReason } : {}) })

const LAUNCHES: Launch[] = [
  launchOf('cutcall', {}, [streamed('CUTCALL-FIRST-WORDS', [{ name: TOOL, id: 'e5-cutcall-yield', input: outcome('the accepted call') }, { name: 'Read', id: 'e5-cutcall-read', input: {}, rawInput: '{"file_path":"READ' }]), call('e5-cutcall-again', outcome('after the correction'), 'CUTCALL-AFTER-THE-CORRECTION')]),
  launchOf('cut', {}, [streamed('CUT-REPORT-WORDS', [{ name: TOOL, id: 'e5-cut', input: outcome('cut at the output limit after the call') }], 'max_tokens'), { kind: 'text', text: 'CUT-CLOSING-WORDS' }]),
  launchOf('refusalstop', {}, [streamed('REFUSALSTOP-REPORT-WORDS', [{ name: TOOL, id: 'e5-refusalstop', input: outcome('a refusal stop after the call') }], 'refusal'), { kind: 'text', text: 'REFUSALSTOP-CLOSING-WORDS' }]),
  launchOf('endwords', {}, [{ kind: 'tool_use', name: 'Read', id: 'e5-end-read', input: { file_path: 'README.md' }, preText: 'ENDWORDS-EARLY-NARRATION' }, call('e5-end-yield', outcome('ENDWORDS-SUMMARY-IS-THE-ANSWER'))]),
]

const world = await makeWorld('crew-yield-edges', [
  ...LAUNCHES.flatMap(launch => [
    ...launch.child,
    { kind: 'tool_use' as const, name: 'Crewmate', id: launch.launchId, input: launch.input, whenSaid: launch.parent, model: LEAD_MODEL },
    { kind: 'text' as const, text: `PARENT-SAW-${launch.key}`, whenSaid: launch.parent, model: LEAD_MODEL },
  ]),
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const endsLog = join(world.dir, 'ends.jsonl')
writeFileSync(join(world.config, 'settings.json'), JSON.stringify({ events: { hooks: Object.fromEntries(['turn.end', 'crewmate.end'].map(event => [event, [{ name: `${event} log`, run: `payload="$(cat)"; printf '%s %s\\n' '${event}' "$payload" >> '${endsLog}'` }]])) } }))

type Body = { messages?: Array<{ role?: string; content?: unknown }>; tools?: Array<{ name?: string }> }
const childBodies = (fixtureWorld: typeof world, launch: { opening: string; parent: string }): Array<{ body: Body; raw: string }> => fixtureWorld.fixture.messageRequests().filter(request => request.raw.includes(said(launch.opening)) && !request.raw.includes(said(launch.parent))).map(request => ({ body: request.body as Body, raw: request.raw }))
const projects = join(world.config, 'projects')
const agentIdOf = (launch: Launch): string => {
  for (const file of readdirSync(projects, { recursive: true }) as string[]) {
    const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
    if (match && readFileSync(join(projects, file), 'utf8').includes(launch.opening)) return match[1]!
  }
  return ''
}
const resultFileOf = (launch: Launch): { status?: unknown } | null => {
  const transcript = findFiles(projects, `agent-${agentIdOf(launch)}.jsonl`)[0]
  const file = transcript === undefined ? undefined : join(dirname(transcript), `${agentIdOf(launch)}.json`)
  return file !== undefined && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { status?: unknown }) : null
}
const endLines = (): string[] => (existsSync(endsLog) ? readFileSync(endsLog, 'utf8').split('\n').filter(Boolean) : [])

const session = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate'])
let outcomes = 0
const ask = async (words: string): Promise<void> => {
  session.submit(words)
  outcomes++
  await session.waitFor(`the lead settled "${words}"`, () => session.frames.filter(row => row.type === 'outcome').length >= outcomes)
}

try {
  const by = Object.fromEntries(LAUNCHES.map(launch => [launch.key, launch])) as Record<string, Launch>
  for (const launch of LAUNCHES) await ask(launch.parent)
  const resultOf = (key: string): { text: string; isError: boolean } | null => toolResultOf(world, by[key]!.launchId)

  console.log('\n── a response that is not clean does not settle the run ──')
  const cutcall = childBodies(world, by.cutcall!)
  check('a refused call beside the accepted one (a second call whose arguments were cut): the run goes on and the correction is sent', cutcall.length === 2 && /not valid JSON/i.test(cutcall[1]!.raw) && resultOf('cutcall')?.text.includes('CUTCALL-AFTER-THE-CORRECTION') === true, `the helper made ${cutcall.length} request(s); the second ${cutcall[1] === undefined ? 'was never made: the run settled beside a refused call' : /not valid JSON/i.test(cutcall[1].raw) ? 'carries the correction' : 'carries no correction'}; result: ${JSON.stringify(resultOf('cutcall'))?.slice(0, 300)}`)
  const cut = childBodies(world, by.cut!)
  check('a response cut at the output limit after an intact call: the run goes on, as on 1.1.2', cut.length === 2 && resultOf('cut')?.isError === false, `the helper made ${cut.length} request(s); result: ${JSON.stringify(resultOf('cut'))?.slice(0, 300)}`)
  check('no error text reaches that helper\'s report, and the launch and the result file agree', resultOf('cut') !== null && !/API Error|output token/i.test(resultOf('cut')!.text) && resultOf('cut')!.isError === false && resultFileOf(by.cut!)?.status === 'valid', `result: ${JSON.stringify(resultOf('cut'))?.slice(0, 400)}; file status ${String(resultFileOf(by.cut!)?.status)}`)
  const refusalStop = childBodies(world, by.refusalstop!)
  check('a response the provider stopped as a refusal after an intact call: the run goes on, and the launch does not fail beside a valid file', refusalStop.length === 2 && resultOf('refusalstop')?.isError === false && resultFileOf(by.refusalstop!)?.status === 'valid', `the helper made ${refusalStop.length} request(s); result: ${JSON.stringify(resultOf('refusalstop'))?.slice(0, 300)}; file status ${String(resultFileOf(by.refusalstop!)?.status)}`)

  console.log('\n── the end hooks carry the settled words ──')
  const endwords = childBodies(world, by.endwords!)
  const ends = endLines().filter(line => line.includes('ENDWORDS'))
  check('a helper that settled on its summary: turn.end and crewmate.end carry the summary as the answer, not its earlier narration', endwords.length === 2 && ['turn.end', 'crewmate.end'].every(event => ends.some(line => line.startsWith(`${event} `) && line.includes('"answer":"ENDWORDS-SUMMARY-IS-THE-ANSWER"'))), `the helper made ${endwords.length} request(s); end hook lines: ${ends.map(line => line.slice(0, 200)).join(' | ') || '(none)'}`)
} catch (error) {
  check('the scripted journey ran to its end', false, String(error))
} finally {
  await session.end()
  await closeWorld(world)
}

const BOARD_BRIEF = 'E5-board-child-brief'
const BOARD_PARENT = 'E5-board-parent-ask'
const board = await makeWorld('crew-yield-edges-board', [
  { kind: 'stream', blocks: [{ type: 'text', deltas: ['BOARD-HELPER-REPORT'] }], gapMs: 900, tools: [{ name: TOOL, id: 'e5-board-yield', input: outcome('the board helper is done') }], whenSaid: BOARD_BRIEF } as ScriptedTurn,
  { kind: 'text', text: 'BOARD-HELPER-READ-THE-POST', whenSaid: BOARD_BRIEF },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'BOARD-EXTRA-TURN', whenSaid: BOARD_BRIEF })),
  { kind: 'tool_use', name: 'Crewmate', id: 'e5-board-launch', input: { name: 'alpha', team: 'edges', description: 'board helper', prompt: BOARD_BRIEF, run_in_background: true }, whenSaid: BOARD_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'Bash', id: 'e5-board-wait', input: { command: 'sleep 1.2', description: 'Let the helper start its reply' }, whenSaid: BOARD_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'CrewBoard', id: 'e5-board-post', input: { op: 'post', kind: 'ask', clientOpId: 'e5-board-post', text: '@alpha BOARD-WORDS-FOR-ALPHA', mentions: ['alpha'] }, whenSaid: BOARD_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'BOARD-PARENT-POSTED', whenSaid: BOARD_PARENT, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
writeFileSync(join(board.config, 'settings.json'), JSON.stringify({ swarm: { enabled: true } }))
const boardSession = bootLead(board, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'CrewBoard', 'Bash'])
try {
  console.log('\n── a message that travels by the board is not lost at a settle ──')
  boardSession.submit('/swarm on')
  await boardSession.waitFor('the board is on', () => boardSession.stdout().includes('Swarm on for new crewmates'))
  boardSession.submit(BOARD_PARENT)
  await boardSession.waitFor('the lead posted', () => boardSession.stdout().includes('BOARD-PARENT-POSTED'))
  const helper = (): Array<{ body: Body; raw: string }> => childBodies(board, { opening: BOARD_BRIEF, parent: BOARD_PARENT })
  await boardSession.waitFor('the helper answered its first request', () => board.fixture.messageRequests().some(request => request.raw.includes('e5-board-yield')) || helper().length >= 2, 30_000).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 2500))
  const posted = toolResultOf(board, 'e5-board-post')
  const requests = helper()
  check('the lead\'s post landed on the board while the helper\'s settling response streamed', posted !== null && !posted.isError && requests.length >= 1 && !requests[0]!.raw.includes('BOARD-WORDS-FOR-ALPHA'), `post: ${JSON.stringify(posted)?.slice(0, 200)}; the helper made ${requests.length} request(s); its first ${requests[0]?.raw.includes('BOARD-WORDS-FOR-ALPHA') ? 'already held the post (the timing of this row is off)' : 'did not hold the post'}`)
  check('the helper\'s next turn starts in the same seat with the post after the call\'s result', requests.length === 2 && requests[1]!.raw.includes('e5-board-yield') && requests[1]!.raw.includes('BOARD-WORDS-FOR-ALPHA') && requests[1]!.raw.indexOf('e5-board-yield') < requests[1]!.raw.indexOf('BOARD-WORDS-FOR-ALPHA'), `the helper made ${requests.length} request(s); the second ${requests[1] === undefined ? 'was never made: the run settled and the post was left unread' : requests[1].raw.includes('BOARD-WORDS-FOR-ALPHA') ? 'holds the post' : 'does not hold the post'}`)
} catch (error) {
  check('the board journey ran to its end', false, String(error))
} finally {
  await boardSession.terminate()
  await closeWorld(board)
}

const PLAIN_BRIEF = 'E5-plain-child-brief'
const PLAIN_PARENT = 'E5-plain-parent-ask'
const plain = await makeWorld('crew-yield-edges-plain', [
  { kind: 'stream', blocks: [{ type: 'text', deltas: ['PLAIN-HELPER-LAST-REPLY'] }], gapMs: 900, whenSaid: PLAIN_BRIEF } as ScriptedTurn,
  { kind: 'text', text: 'PLAIN-HELPER-READ-THE-POST', whenSaid: PLAIN_BRIEF },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'PLAIN-EXTRA-TURN', whenSaid: PLAIN_BRIEF })),
  { kind: 'tool_use', name: 'Crewmate', id: 'e5-plain-launch', input: { name: 'beta', team: 'edges', description: 'plain reply helper', prompt: PLAIN_BRIEF, run_in_background: true }, whenSaid: PLAIN_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'Bash', id: 'e5-plain-wait', input: { command: 'sleep 1.2', description: 'Let the helper start its reply' }, whenSaid: PLAIN_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'CrewBoard', id: 'e5-plain-post', input: { op: 'post', kind: 'ask', clientOpId: 'e5-plain-post', text: '@beta BOARD-WORDS-FOR-BETA', mentions: ['beta'] }, whenSaid: PLAIN_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'PLAIN-PARENT-POSTED', whenSaid: PLAIN_PARENT, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
writeFileSync(join(plain.config, 'settings.json'), JSON.stringify({ swarm: { enabled: true } }))
const plainSession = bootLead(plain, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'CrewBoard', 'Bash'])
try {
  console.log('\n── a post that names a seat while it writes a plain last reply is not lost either ──')
  plainSession.submit('/swarm on')
  await plainSession.waitFor('the board is on', () => plainSession.stdout().includes('Swarm on for new crewmates'))
  plainSession.submit(PLAIN_PARENT)
  await plainSession.waitFor('the lead posted', () => plainSession.stdout().includes('PLAIN-PARENT-POSTED'))
  await new Promise(resolve => setTimeout(resolve, 4000))
  const requests = childBodies(plain, { opening: PLAIN_BRIEF, parent: PLAIN_PARENT })
  const posted = toolResultOf(plain, 'e5-plain-post')
  check('the post landed while the seat\'s last reply streamed, and the seat was offered no call to settle on', posted !== null && !posted.isError && requests.length >= 1 && !requests[0]!.raw.includes('BOARD-WORDS-FOR-BETA'), `post: ${JSON.stringify(posted)?.slice(0, 200)}; the seat made ${requests.length} request(s)`)
  check('the seat\'s next turn starts with the post: a plain last reply is a boundary too', requests.length === 2 && requests[1]!.raw.includes('PLAIN-HELPER-LAST-REPLY') && requests[1]!.raw.includes('BOARD-WORDS-FOR-BETA'), `the seat made ${requests.length} request(s); the second ${requests[1] === undefined ? 'was never made: the reply stood and the post was left unread, as on 1.1.2' : requests[1].raw.includes('BOARD-WORDS-FOR-BETA') ? 'holds the post' : 'does not hold the post'} — the queued-message rule of a plain reply in src/engine/loop/turn/noToolReply.ts must take a waiting crew-board packet`)
} catch (error) {
  check('the plain-reply board journey ran to its end', false, String(error))
} finally {
  await plainSession.terminate()
  await closeWorld(plain)
}

const STOP_BRIEF = 'E5-stop-child-brief'
const STOP_PARENT = 'E5-stop-parent-ask'
const STOP_ASK = 'E5-stop-the-helper'
const stopInput = { task_id: '' }
const stopped = await makeWorld('crew-yield-edges-stop', [
  { kind: 'tool_use', name: TOOL, id: 'e5-stop-yield', input: { answer: 'accepted before the stop' }, whenSaid: STOP_BRIEF },
  { kind: 'stream', blocks: [{ type: 'text', deltas: ['STOP', '-CLOSING', '-NEVER', '-ENDS', '-IN', '-TIME'] }], gapMs: 2500, whenSaid: STOP_BRIEF } as ScriptedTurn,
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'STOP-EXTRA-TURN', whenSaid: STOP_BRIEF })),
  { kind: 'tool_use', name: 'Crewmate', id: 'e5-stop-launch', input: { description: 'stopped helper', prompt: STOP_BRIEF, run_in_background: true, output_schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } }, whenSaid: STOP_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'STOP-PARENT-LAUNCHED', whenSaid: STOP_PARENT, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'TaskStop', id: 'e5-stop-call', input: stopInput, whenSaid: STOP_ASK, model: LEAD_MODEL },
  { kind: 'text', text: 'STOP-PARENT-STOPPED', whenSaid: STOP_ASK, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
const stopSession = bootLead(stopped, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'TaskStop'])
try {
  console.log('\n── the result file says how the run ended ──')
  stopSession.submit(STOP_PARENT)
  await stopSession.waitFor('the lead launched', () => stopSession.stdout().includes('STOP-PARENT-LAUNCHED'))
  await stopSession.waitFor('the helper is on its closing request', () => childBodies(stopped, { opening: STOP_BRIEF, parent: STOP_PARENT }).length >= 2, 30_000)
  stopInput.task_id = /agentId: (\S+)/.exec(toolResultOf(stopped, 'e5-stop-launch')?.text ?? '')?.[1] ?? ''
  stopSession.submit(STOP_ASK)
  await stopSession.waitFor('the lead stopped it', () => stopSession.stdout().includes('STOP-PARENT-STOPPED'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  const stopProjects = join(stopped.config, 'projects')
  const stopFile = findFiles(stopProjects, `${stopInput.task_id}.json`)[0]
  const record = stopFile !== undefined && existsSync(stopFile) ? (JSON.parse(readFileSync(stopFile, 'utf8')) as { status?: unknown; run?: { ended?: unknown } }) : null
  check('a run stopped after its accepted call: the result is valid and the file says the run was stopped', toolResultOf(stopped, 'e5-stop-call')?.isError === false && record?.status === 'valid' && record.run?.ended === 'stopped', `stop: ${JSON.stringify(toolResultOf(stopped, 'e5-stop-call'))?.slice(0, 200)}; file: ${JSON.stringify(record)?.slice(0, 300)} — CrewmateResultFile in src/tools/crewmate/resultFile.ts must say how the run ended beside the result's status`)
} catch (error) {
  check('the stopped-run journey ran to its end', false, String(error))
} finally {
  await stopSession.terminate()
  await closeWorld(stopped)
}

console.log('\n── a road-minted note is not the helper\'s words ──')
{
  await import('../../src/tools/crewmate/CrewmateTool.tsx')
  const { settledAnswerField } = await import('../../src/tools/crewmate/structuredResult.ts')
  const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
  const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
  type Message = import('../../src/engine/message-shapes/message.ts').Message
  const row = (id: string, block: unknown, extra: Record<string, unknown> = {}): Message => {
    const message = createAssistantMessage({ content: [block] as never }) as Message
    Object.assign((message as { message: Record<string, unknown> }).message, { id, stop_reason: 'tool_use' })
    return Object.assign(message, extra)
  }
  const note = (id: string): Message => row(id, { type: 'text', text: 'Groq model list unavailable — using the dated pins; the provider decides access.', citations: null }, { roadNote: true })
  const accepted = (id: string): Message => createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content: 'Structured output provided successfully' }] as never }) as Message
  const explicit = settledAnswerField({ source: 'dispatch' }, { turns: 0 }, 'claude-opus-4-6').settledAnswer!
  const builtIn = settledAnswerField({ source: 'built-in' }, { turns: 0 }, 'claude-opus-4-6').settledAnswer!
  const silent = [note('n1'), row('n1', { type: 'tool_use', id: 'n1-yield', name: TOOL, input: { answer: 'silent' } })]
  check('an explicit-schema helper whose call stands beside a road note alone is not settled: its closing request is made', explicit(silent, [accepted('n1-yield')]) === undefined, `the answer was ${JSON.stringify(explicit(silent, [accepted('n1-yield')]))}`)
  const summarised = [note('n2'), row('n2', { type: 'tool_use', id: 'n2-yield', name: TOOL, input: outcome('NOTE-ROW-SUMMARY') })]
  check('a built-in helper whose call stands beside a road note alone settles on its summary', builtIn(summarised, [accepted('n2-yield')]) === 'NOTE-ROW-SUMMARY', `the answer was ${JSON.stringify(builtIn(summarised, [accepted('n2-yield')]))}`)
  const META = { prompt: 'p', resolvedAgentModel: 'claude-opus-5', isBuiltInAgent: true, startTime: Date.now() - 50, agentType: 'mercury-crew', isAsync: false, structuredSpec: { mode: 'permissive' as const, source: 'built-in' as const } }
  const finalized = finalizeCrewmateTool([createUserMessage({ content: 'brief' }) as Message, ...summarised, accepted('n2-yield')], 'a-note', META)
  check('and its report is the summary, not the note', finalized.content.map(block => block.text).join('\n') === 'NOTE-ROW-SUMMARY', JSON.stringify(finalized.content))

  console.log('\n── text a provider labels commentary is not the report ──')
  const OPENAI = 'gpt-5.2'
  const openExplicit = settledAnswerField({ source: 'dispatch' }, { turns: 0 }, OPENAI).settledAnswer!
  const openBuiltIn = settledAnswerField({ source: 'built-in' }, { turns: 0 }, OPENAI).settledAnswer!
  const commentary = (id: string): Message => row(id, { type: 'text', text: 'COMMENTARY-BESIDE-THE-CALL', citations: null, phase: 'commentary' })
  const commentedExplicit = [commentary('c1'), row('c1', { type: 'tool_use', id: 'c1-yield', name: TOOL, input: { answer: 'beside commentary' } })]
  check('on the OpenAI road an explicit-schema call beside commentary alone is not settled: its closing request is made', openExplicit(commentedExplicit, [accepted('c1-yield')]) === undefined, `the answer was ${JSON.stringify(openExplicit(commentedExplicit, [accepted('c1-yield')]))} — the road table (src/models/roads/toolRules.ts) says which text is a response's own words`)
  const commentedBuiltIn = [commentary('c2'), row('c2', { type: 'tool_use', id: 'c2-yield', name: TOOL, input: outcome('COMMENTARY-ROW-SUMMARY') })]
  check('a built-in helper beside commentary alone settles on its summary', openBuiltIn(commentedBuiltIn, [accepted('c2-yield')]) === 'COMMENTARY-ROW-SUMMARY', `the answer was ${JSON.stringify(openBuiltIn(commentedBuiltIn, [accepted('c2-yield')]))}`)
  const openMeta = { ...META, resolvedAgentModel: OPENAI }
  const commentedReport = finalizeCrewmateTool([createUserMessage({ content: 'brief' }) as Message, ...commentedBuiltIn, accepted('c2-yield')], 'a-commentary', openMeta)
  check('and its report is the summary, not the commentary', commentedReport.content.map(block => block.text).join('\n') === 'COMMENTARY-ROW-SUMMARY', JSON.stringify(commentedReport.content))
  const finalAnswer = [row('c3', { type: 'text', text: 'FINAL-ANSWER-WORDS', citations: null, phase: 'final_answer' }), row('c3', { type: 'tool_use', id: 'c3-yield', name: TOOL, input: { answer: 'beside the final answer' } })]
  check('text labelled the final answer is the report: the run settles on it', openExplicit(finalAnswer, [accepted('c3-yield')]) === 'FINAL-ANSWER-WORDS', `the answer was ${JSON.stringify(openExplicit(finalAnswer, [accepted('c3-yield')]))}`)

  console.log('\n── a road that can carry a later message only inside the call\'s result does not settle on a call ──')
  const home = process.env.MERCURY_CONFIG_DIR!
  for (const name of ['GOOGLE_API_KEY', 'GEMINI_API_KEY']) delete process.env[name]
  const { mkdirSync } = await import('node:fs')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123', tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } }, tierReadAtMs: Date.now() } }))
  check('on the Gemini plan road no helper settles on its call: the field is not set and the closing request is paid', settledAnswerField({ source: 'built-in' }, { turns: 0 }, 'gemini-3-pro').settledAnswer === undefined, 'settledAnswerField answered a predicate for a Gemini model while a plan sign-in is the account — the settlesOnCall cell of the gemini row in src/models/roads/toolRules.ts')
  check('the same sign-in changes nothing for another road', settledAnswerField({ source: 'built-in' }, { turns: 0 }, 'claude-opus-4-6').settledAnswer !== undefined)
}

console.log('\n── one response written in two blocks is reported whole ──')
{
  const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
  const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
  const { createAttachmentMessage } = await import('../../src/engine/attachments/attachments.ts')
  type Message = import('../../src/engine/message-shapes/message.ts').Message
  const block = (text: string): Message => {
    const message = createAssistantMessage({ content: [{ type: 'text', text, citations: null }] as never }) as Message
    Object.assign((message as { message: Record<string, unknown> }).message, { id: 'msg-two-blocks', stop_reason: 'end_turn' })
    return message
  }
  const record = createAttachmentMessage({ type: 'structured_output', data: {} } as never) as Message
  const rows = [createUserMessage({ content: 'brief' }) as Message, block('FIRST-BLOCK-OF-THE-REPLY'), record, block('SECOND-BLOCK-OF-THE-REPLY')]
  const report = finalizeCrewmateTool(rows, 'a-two-blocks', { prompt: 'p', resolvedAgentModel: 'claude-opus-5', isBuiltInAgent: true, startTime: Date.now() - 50, agentType: 'mercury-crew', isAsync: false }).content.map(part => part.text)
  check('a record row between two blocks of one response does not cut the report: both blocks are reported, with or without a contract', report.join('|') === 'FIRST-BLOCK-OF-THE-REPLY|SECOND-BLOCK-OF-THE-REPLY', `${JSON.stringify(report)} — finalResponseOf in src/tools/crewmate/crewmateLifecycle.ts joins the blocks of one message id across attachment, progress and system rows`)
}

console.log('\n── a message that resumes a settled helper survives a fold at its first request ──')
{
  const { splitCarriedOperatorTail } = await import('../../src/engine/compaction/overflowRecovery.ts')
  const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
  type Message = import('../../src/engine/message-shapes/message.ts').Message
  const rows: Message[] = [
    createUserMessage({ content: 'the first brief' }) as Message,
    createAssistantMessage({ content: [{ type: 'text', text: 'the report', citations: null }, { type: 'tool_use', id: 'f1', name: TOOL, input: outcome('done') }] as never }) as Message,
    createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'f1', content: 'Structured output provided successfully' }] as never }) as Message,
    createUserMessage({ content: 'CARRY-THIS-MESSAGE-THROUGH-THE-FOLD' }) as Message,
  ]
  const split = splitCarriedOperatorTail(rows)
  check('the new message is carried and the settled round is folded whole', split.carry.length === 1 && JSON.stringify(split.carry[0]).includes('CARRY-THIS-MESSAGE-THROUGH-THE-FOLD') && split.head.length === 3 && JSON.stringify(split.head.at(-1)).includes('"tool_use_id":"f1"'), `head ${split.head.length} row(s), carry ${split.carry.length} row(s) — splitCarriedOperatorTail in src/engine/compaction/overflowRecovery.ts carries nothing from a tail that holds a tool result`)
  const midRound = splitCarriedOperatorTail(rows.slice(0, 3))
  check('a tail that is only the round\'s tool result still carries nothing', midRound.carry.length === 0 && midRound.head.length === 3, `head ${midRound.head.length}, carry ${midRound.carry.length}`)
}

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
