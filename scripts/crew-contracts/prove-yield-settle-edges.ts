#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  launchOf('cased', {}, [call('e5-cased-yield', { ...outcome('CASED-SUMMARY'), outcome: 'Done' }, 'CASED-REPORT-WORDS')]),
  launchOf('casedx', { output_schema: { type: 'object', properties: { level: { type: 'string', enum: ['low', 'high'] } }, required: ['level'], additionalProperties: false } }, [call('e5-casedx-yield', { level: 'HIGH' }, 'CASEDX-REPORT-WORDS')]),
  launchOf('limit', { output_schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } }, [call('e5-limit-yield', { answer: 'LIMIT-ACCEPTED-ANSWER' }), { kind: 'error', status: 429, errorType: 'rate_limit_error', message: 'LIMIT-CLOSING-REQUEST-REFUSED', headers: { 'x-should-retry': 'false' } }]),
  launchOf('bare', { crewmate_type: 'plain-talker' }, [{ kind: 'error', status: 429, errorType: 'rate_limit_error', message: 'BARE-ONLY-REQUEST-REFUSED', headers: { 'x-should-retry': 'false' } }]),
  launchOf('refused', {}, Array.from({ length: 4 }, (_, n) => ({ kind: 'stream', blocks: [], gapMs: 1, tools: [{ name: 'Read', id: `e5-refused-read-${n}`, input: {}, rawInput: '{"file_path":"READ' }] }))),
  launchOf('scout', { crewmate_type: 'mercury-scout' }, [call('e5-scout-yield', outcome('SCOUT-SUMMARY'), 'SCOUT-REPORT-WORDS')]),
]
const REFUSED_REPORT = { ask: 'E5-refused-report-ask', id: 'e5-refused-report', input: { ref: '' } }

const world = await makeWorld('crew-yield-edges', [
  ...LAUNCHES.flatMap(launch => [
    ...launch.child,
    { kind: 'tool_use' as const, name: 'Crewmate', id: launch.launchId, input: launch.input, whenSaid: launch.parent, model: LEAD_MODEL },
    { kind: 'text' as const, text: `PARENT-SAW-${launch.key}`, whenSaid: launch.parent, model: LEAD_MODEL },
  ]),
  { kind: 'tool_use' as const, name: 'Inspect', id: REFUSED_REPORT.id, input: REFUSED_REPORT.input, whenSaid: REFUSED_REPORT.ask, model: LEAD_MODEL },
  { kind: 'text' as const, text: 'PARENT-SAW-THE-REPORT', whenSaid: REFUSED_REPORT.ask, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const endsLog = join(world.dir, 'ends.jsonl')
mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
writeFileSync(join(world.project, '.mercury', 'agents', 'plain-talker.md'), '---\nname: plain-talker\ndescription: A helper with no tools, which answers in prose\ntools: []\n---\nYou answer in prose.\n')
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
type ResultFile = { status?: unknown; data?: Record<string, unknown>; repair?: { turns?: unknown }; run?: { ended?: unknown; yielded?: unknown } }
const resultFileOf = (launch: Launch): ResultFile | null => {
  const transcript = findFiles(projects, `agent-${agentIdOf(launch)}.jsonl`)[0]
  const file = transcript === undefined ? undefined : join(dirname(transcript), `${agentIdOf(launch)}.json`)
  return file !== undefined && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ResultFile) : null
}
const sidecarOf = (launch: Launch): { structuredOutputSpec?: { source?: unknown; draws?: unknown } } | null => {
  const transcript = findFiles(projects, `agent-${agentIdOf(launch)}.jsonl`)[0]
  const file = transcript?.replace(/\.jsonl$/, '.meta.json')
  return file !== undefined && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { structuredOutputSpec?: { source?: unknown; draws?: unknown } }) : null
}
const endLines = (): string[] => (existsSync(endsLog) ? readFileSync(endsLog, 'utf8').split('\n').filter(Boolean) : [])
type Fired = { event: string; payload: { crewmate_id?: unknown; crewmate_transcript_path?: unknown; answer?: unknown; again?: unknown; status?: unknown } }
const firedBy = (lines: string[], agentId: string): Fired[] =>
  lines
    .map(line => ({ event: line.slice(0, line.indexOf(' ')), payload: JSON.parse(line.slice(line.indexOf(' ') + 1)) as Fired['payload'] }))
    .filter(fired => agentId !== '' && (fired.payload.crewmate_id === agentId || String(fired.payload.crewmate_transcript_path ?? '').endsWith(`agent-${agentId}.jsonl`)))

const session = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'Inspect'])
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
  REFUSED_REPORT.input.ref = `mercury://agent/${agentIdOf(by.refused!)}?child=report`
  await ask(REFUSED_REPORT.ask)

  console.log('\n── a response that is not clean does not settle the run ──')
  const cutcall = childBodies(world, by.cutcall!)
  check('a refused call beside the accepted one (a second call whose arguments were cut): the run goes on and the correction is sent', cutcall.length === 2 && /not valid JSON/i.test(cutcall[1]!.raw) && resultOf('cutcall')?.text.includes('CUTCALL-AFTER-THE-CORRECTION') === true, `the helper made ${cutcall.length} request(s); the second ${cutcall[1] === undefined ? 'was never made: the run settled beside a refused call' : /not valid JSON/i.test(cutcall[1].raw) ? 'carries the correction' : 'carries no correction'}; result: ${JSON.stringify(resultOf('cutcall'))?.slice(0, 300)}`)
  const cut = childBodies(world, by.cut!)
  check('a response cut at the output limit after an intact call: the run goes on, as on 1.1.2', cut.length === 2 && resultOf('cut')?.isError === false, `the helper made ${cut.length} request(s); result: ${JSON.stringify(resultOf('cut'))?.slice(0, 300)}`)
  check('no error text reaches that helper\'s report, and the launch and the result file agree', resultOf('cut') !== null && !/API Error|output token/i.test(resultOf('cut')!.text) && resultOf('cut')!.isError === false && resultFileOf(by.cut!)?.status === 'valid', `result: ${JSON.stringify(resultOf('cut'))?.slice(0, 400)}; file status ${String(resultFileOf(by.cut!)?.status)}`)
  const refusalStop = childBodies(world, by.refusalstop!)
  check('a response the provider stopped as a refusal after an intact call: the run goes on, and the launch does not fail beside a valid file', refusalStop.length === 2 && resultOf('refusalstop')?.isError === false && resultFileOf(by.refusalstop!)?.status === 'valid', `the helper made ${refusalStop.length} request(s); result: ${JSON.stringify(resultOf('refusalstop'))?.slice(0, 300)}; file status ${String(resultFileOf(by.refusalstop!)?.status)}`)

  console.log('\n── what an outcome draws is decided at the launch ──')
  const DECIDED = 'structuredOutputSpecOf in src/tools/crewmate/call/call.ts decides what the built-in outcome draws when it resolves the contract (outcomeDrawingOf in src/crew/crewmates/crewmateTranscriptReader.ts: a note, or nothing for a one-shot built-in and with change receipts off) and the contract carries it as draws into the sidecar, where the crew view reads it'
  const wrote = (key: string): string => JSON.stringify([sidecarOf(by[key]!)?.structuredOutputSpec?.source ?? null, sidecarOf(by[key]!)?.structuredOutputSpec?.draws ?? null])
  check('the sidecar of a default helper says its outcome draws a note, a scout\'s says nothing, and a helper held to a caller\'s schema and one with no contract carry no such word', wrote('cut') === '["built-in","note"]' && wrote('scout') === '["built-in","nothing"]' && resultOf('scout')?.isError === false && wrote('casedx') === '["dispatch",null]' && wrote('bare') === '[null,null]', `default ${wrote('cut')}; scout ${wrote('scout')} (${JSON.stringify(resultOf('scout'))?.slice(0, 120)}); caller's schema ${wrote('casedx')}; no contract ${wrote('bare')} — ${DECIDED}`)

  console.log('\n── the end hooks carry the settled words ──')
  const endwords = childBodies(world, by.endwords!)
  const ends = endLines().filter(line => line.includes('ENDWORDS'))
  check('a helper that settled on its summary: turn.end and crewmate.end carry the summary as the answer, not its earlier narration', endwords.length === 2 && ['turn.end', 'crewmate.end'].every(event => ends.some(line => line.startsWith(`${event} `) && line.includes('"answer":"ENDWORDS-SUMMARY-IS-THE-ANSWER"'))), `the helper made ${endwords.length} request(s); end hook lines: ${ends.map(line => line.slice(0, 200)).join(' | ') || '(none)'}`)

  console.log('\n── a string that differs from its enum member only by case is taken as that member ──')
  const CASE = 'conformEnumCase (src/tools/structured-output/enumCase.ts) runs in the bound tool\'s call before the schema check (getSchemaBoundStructuredOutputTool in src/tools/structured-output/StructuredOutputTool.ts), and the delivered value is what the result file and the structured block hold (structuredYieldOf in src/tools/crewmate/structuredResult.ts)'
  const cased = childBodies(world, by.cased!)
  const casedFile = resultFileOf(by.cased!)
  check('a built-in outcome sent as "Done" is valid at once: one request, no repair turn', cased.length === 1 && casedFile?.status === 'valid' && casedFile.repair?.turns === 0 && resultOf('cased')?.isError === false, `the helper made ${cased.length} request(s); file: ${JSON.stringify(casedFile)?.slice(0, 300)} — ${CASE}`)
  check('the file holds done, and the launch result carries the declared outcome\'s summary', casedFile?.data?.outcome === 'done' && casedFile.data.summary === 'CASED-SUMMARY' && (resultOf('cased')?.text ?? '').includes('summary: CASED-SUMMARY'), `file data: ${JSON.stringify(casedFile?.data)?.slice(0, 200)}; result: ${JSON.stringify(resultOf('cased'))?.slice(0, 400)} — ${CASE}`)
  const casedx = childBodies(world, by.casedx!)
  const casedxFile = resultFileOf(by.casedx!)
  check('a caller\'s enum is treated the same: "HIGH" is taken as high, valid at once', casedx.length === 1 && casedxFile?.status === 'valid' && casedxFile.data?.level === 'high' && /"level":\s*"high"/.test(resultOf('casedx')?.text ?? ''), `the helper made ${casedx.length} request(s); file: ${JSON.stringify(casedxFile)?.slice(0, 300)}; result: ${JSON.stringify(resultOf('casedx'))?.slice(0, 300)} — ${CASE}`)
  {
    const { getSchemaBoundStructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
    const twins = getSchemaBoundStructuredOutputTool({ type: 'object', properties: { level: { type: 'string', enum: ['Ab', 'aB'] }, tags: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } } }, required: ['level', 'tags'], additionalProperties: false })
    const given = async (input: Record<string, unknown>): Promise<string> => {
      if (!twins.ok) return `the schema did not bind: ${twins.error}`
      try {
        return JSON.stringify(((await twins.tool.call(input as never, {} as never, undefined as never, undefined as never)) as { structured_output?: unknown }).structured_output)
      } catch (error) {
        return `refused: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`
      }
    }
    check('an enum whose members differ only by case is left alone: an exact member passes as written', await given({ level: 'aB', tags: [] }) === '{"level":"aB","tags":[]}', await given({ level: 'aB', tags: [] }))
    check('and a string that matches two of them is not guessed: the call is refused as before', (await given({ level: 'AB', tags: [] })).startsWith('refused:'), await given({ level: 'AB', tags: [] }))
    check('members inside an array are taken the same way', await given({ level: 'Ab', tags: ['X', 'y'] }) === '{"level":"Ab","tags":["x","y"]}', `${await given({ level: 'Ab', tags: ['X', 'y'] })} — ${CASE}`)
  }

  console.log('\n── how a run ended is one fact for the file, the end hook and the launch ──')
  const ENDED = 'runEndOf in src/tools/crewmate/crewmateLifecycle.ts is the one source: publishCrewmateResult (src/tools/crewmate/run/repair.ts) writes it as run.ended, fireCrewmateEndOf (src/tools/crewmate/run/crewmateEnd.ts) says it as crewmate.end\'s status, and it reads the rows the launch result reads'
  const limit = childBodies(world, by.limit!)
  const limitFile = resultFileOf(by.limit!)
  const limitEnds = endLines().filter(line => line.startsWith('crewmate.end ') && line.includes(agentIdOf(by.limit!)))
  check('an accepted silent call whose closing request the provider refused: the launch is an error', limit.length === 2 && resultOf('limit')?.isError === true, `the helper made ${limit.length} request(s); result: ${JSON.stringify(resultOf('limit'))?.slice(0, 400)}`)
  check('the file keeps the accepted outcome and does not say that run completed', limitFile?.status === 'valid' && limitFile.run?.ended === 'failed' && limitFile.run.yielded === 'valid', `file: ${JSON.stringify(limitFile)?.slice(0, 400)} — ${ENDED}`)
  check('and crewmate.end says the same: failed', limitEnds.length === 1 && limitEnds[0]!.includes('"status":"failed"'), `crewmate.end lines for that helper: ${limitEnds.map(line => line.slice(0, 260)).join(' | ') || '(none)'} — ${ENDED}`)
  const bare = childBodies(world, by.bare!)
  const bareEnds = endLines().filter(line => line.startsWith('crewmate.end ') && line.includes(agentIdOf(by.bare!)))
  check('a helper with no contract whose only request the provider refused: crewmate.end says failed too, where 1.1.2 said finished beside a failed launch', bare.length === 1 && bare[0]!.body.tools?.some(tool => tool.name === TOOL) !== true && bareEnds.length === 1 && bareEnds[0]!.includes('"status":"failed"'), `the helper made ${bare.length} request(s), ${bare[0]?.body.tools?.some(tool => tool.name === TOOL) === true ? 'offered' : 'not offered'} ${TOOL}; crewmate.end lines: ${bareEnds.map(line => line.slice(0, 260)).join(' | ') || '(none)'} — ${ENDED}; this is one of the four blessed differences with no settle asked`)

  console.log('\n── a note about a refused call is the road\'s, not the helper\'s answer ──')
  const NOTED = 'the lane marks the note it mints about a refused call as the road\'s (roadNote, set where refusedToolCalls is set: src/models/roads/anthropic/streamCore.ts at content_block_stop), and the end hooks\' answer leaves a road\'s rows out (src/tools/crewmate/structuredResult.ts); the launch result and the transcript reader keep them'
  const NOTE_WORDS = 'the provider emitted a malformed tool call (Read)'
  const refused = childBodies(world, by.refused!)
  const refusedFired = firedBy(endLines(), agentIdOf(by.refused!))
  check('a helper whose every call is refused ends its turn on the lane\'s note: four requests, three corrections, and the launch does not fail', refused.length === 4 && resultOf('refused')?.isError === false, `the helper made ${refused.length} request(s); result: ${JSON.stringify(resultOf('refused'))?.slice(0, 300)}`)
  check('the end hooks are handed no note: turn.end and crewmate.end fire once each for that helper, with no answer', ['turn.end', 'crewmate.end'].every(event => refusedFired.filter(fired => fired.event === event).length === 1 && refusedFired.find(fired => fired.event === event)!.payload.answer === undefined), `${JSON.stringify(refusedFired.map(fired => ({ event: fired.event, answer: fired.payload.answer })))} — ${NOTED}`)
  check('the launch result still shows the note, as it shows a road\'s other notes', resultOf('refused')?.text.includes(NOTE_WORDS) === true, `${JSON.stringify(resultOf('refused'))?.slice(0, 400)} — ${NOTED}`)
  const refusedReport = toolResultOf(world, REFUSED_REPORT.id)
  check('and so does ?child=report', refusedReport?.isError === false && refusedReport.text.includes(NOTE_WORDS), `${JSON.stringify(refusedReport)?.slice(0, 400)} — ${NOTED}`)
} catch (error) {
  check('the scripted journey ran to its end', false, String(error))
} finally {
  await session.end()
  await closeWorld(world)
}

const STOP_BRIEF = 'E5-stop-child-brief'
const STOP_PARENT = 'E5-stop-parent-ask'
const STOP_ASK = 'E5-stop-the-helper'
const stopInput = { task_id: '' }
const stopped = await makeWorld('crew-yield-edges-stop', [
  { kind: 'tool_use', name: TOOL, id: 'e5-stop-yield', input: { answer: 'accepted before the stop' }, whenSaid: STOP_BRIEF },
  { kind: 'hang', deltas: ['STOP', '-CLOSING', '-NEVER', '-ENDS'], whenSaid: STOP_BRIEF },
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
  const stopProjects = join(stopped.config, 'projects')
  await stopSession.waitFor('the stopped helper\'s result file is written', () => findFiles(stopProjects, `${stopInput.task_id}.json`).length > 0, 30_000).catch(() => undefined)
  const stopFile = findFiles(stopProjects, `${stopInput.task_id}.json`)[0]
  const record = stopFile !== undefined && existsSync(stopFile) ? (JSON.parse(readFileSync(stopFile, 'utf8')) as { status?: unknown; run?: { ended?: unknown } }) : null
  check('a run stopped after its accepted call: the result is valid and the file says the run was stopped', toolResultOf(stopped, 'e5-stop-call')?.isError === false && record?.status === 'valid' && record.run?.ended === 'stopped', `stop: ${JSON.stringify(toolResultOf(stopped, 'e5-stop-call'))?.slice(0, 200)}; file: ${JSON.stringify(record)?.slice(0, 300)} — CrewmateResultFile in src/tools/crewmate/resultFile.ts must say how the run ended beside the result's status`)
} catch (error) {
  check('the stopped-run journey ran to its end', false, String(error))
} finally {
  await stopSession.terminate()
  await closeWorld(stopped)
}

const BACKED_BRIEF = 'E5-backed-child-brief'
const BACKED_PARENT = 'E5-backed-parent-ask'
const LAUNCH_ENGINE = 'claude-opus-4-6'
const BACKUP_ENGINE = 'claude-sonnet-4-5'
const backed = await makeWorld('crew-yield-edges-backup', [
  ...Array.from({ length: 2 }, () => ({ kind: 'error' as const, status: 500, errorType: 'api_error', message: 'BACKED-LAUNCH-ENGINE-DOWN', headers: { 'x-should-retry': 'false' }, whenSaid: BACKED_BRIEF, whenModel: LAUNCH_ENGINE })),
  { kind: 'tool_use', name: TOOL, id: 'e5-backed-yield', input: outcome('BACKED-SUMMARY'), preText: 'BACKED-REPORT-WORDS', whenSaid: BACKED_BRIEF, whenModel: BACKUP_ENGINE },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'BACKED-EXTRA-TURN', whenSaid: BACKED_BRIEF })),
  { kind: 'tool_use', name: 'Crewmate', id: 'e5-backed-launch', input: { description: 'backed helper', prompt: BACKED_BRIEF, model: LAUNCH_ENGINE }, whenSaid: BACKED_PARENT, model: LEAD_MODEL },
  { kind: 'text', text: 'BACKED-PARENT-SAW-ONE', whenSaid: BACKED_PARENT, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
writeFileSync(join(backed.config, 'settings.json'), JSON.stringify({ engine: { backups: [BACKUP_ENGINE] } }))
const backedSession = bootLead(backed, ['--sovereign', '--session-id', randomUUID()], ['Crewmate'])
try {
  console.log('\n── the result file names the engine that answered ──')
  backedSession.submit(BACKED_PARENT)
  await backedSession.waitFor('the lead saw the backed helper end', () => backedSession.stdout().includes('BACKED-PARENT-SAW-ONE'), 60_000)
  const asked = childBodies(backed, { opening: BACKED_BRIEF, parent: BACKED_PARENT }).map(request => String((request.body as { model?: unknown }).model ?? ''))
  const backedProjects = join(backed.config, 'projects')
  const backedTranscript = (existsSync(backedProjects) ? (readdirSync(backedProjects, { recursive: true }) as string[]) : []).find(file => /agent-a[0-9a-z-]+\.jsonl$/.test(file) && readFileSync(join(backedProjects, file), 'utf8').includes(BACKED_BRIEF))
  const backedRecord = backedTranscript === undefined ? undefined : join(backedProjects, backedTranscript).replace(/agent-(a[0-9a-z-]+)\.jsonl$/, '$1.json')
  const backedFile = backedRecord !== undefined && existsSync(backedRecord) ? (JSON.parse(readFileSync(backedRecord, 'utf8')) as { status?: unknown; road?: { route?: unknown; model?: unknown } }) : null
  const servedAs = backedTranscript === undefined ? [] : [...readFileSync(join(backedProjects, backedTranscript), 'utf8').matchAll(/"model":"([^"]+)"/g)].map(match => match[1])
  check('a helper whose launch engine cannot be reached, taken by a backup engine on the same road: its result is valid and the file names the backup as the model that answered', toolResultOf(backed, 'e5-backed-launch')?.isError === false && asked.length === 3 && asked[0]!.includes(LAUNCH_ENGINE) && asked[1]!.includes(LAUNCH_ENGINE) && asked[2]!.includes(BACKUP_ENGINE) && backedFile?.status === 'valid' && backedFile.road?.route === 'anthropic' && backedFile.road.model === BACKUP_ENGINE, `requests went to ${JSON.stringify(asked)}; the rows say they were served as ${JSON.stringify([...new Set(servedAs)])}; result ${JSON.stringify(toolResultOf(backed, 'e5-backed-launch'))?.slice(0, 200)}; file ${JSON.stringify(backedFile?.road ?? null)} — the runner notes the engine each row of its run was minted on (the helper's engineModel, which the engine moves to a backup in src/engine/loop/turn/callPolicy.ts) and roadOf in src/tools/crewmate/run/repair.ts writes the engine of the accepted call's row; engine.backups may name a model on the launch model's own road`)
} catch (error) {
  check('the backup-engine journey ran to its end', false, String(error))
} finally {
  await backedSession.terminate()
  await closeWorld(backed)
}

const KEPT = { brief: 'E5-kept-child-brief', parent: 'E5-kept-parent-ask', resume: 'E5-kept-resume-ask', name: 'keeper' }
const KEPTX = { brief: 'E5-keptx-child-brief', parent: 'E5-keptx-parent-ask', resume: 'E5-keptx-resume-ask', name: 'keeperx' }
const ANSWER_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
const leadTurnsOf = (scene: typeof KEPT, input: Record<string, unknown>): ScriptedTurn[] => [
  { kind: 'tool_use', name: 'Crewmate', id: `${scene.name}-launch`, input: { description: `${scene.name} helper`, name: scene.name, prompt: scene.brief, ...input }, whenSaid: scene.parent, model: LEAD_MODEL },
  { kind: 'text', text: `${scene.name}-PARENT-SAW-ONE`, whenSaid: scene.parent, model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: `${scene.name}-resume`, input: { to: scene.name, message: `${scene.name}-SECOND-ASK` }, whenSaid: scene.resume, model: LEAD_MODEL },
  { kind: 'text', text: `${scene.name}-PARENT-RESUMED`, whenSaid: scene.resume, model: LEAD_MODEL },
]
const MISS = { brief: 'E5-miss-child-brief', parent: 'E5-miss-parent-ask', resume: 'E5-miss-resume-ask', name: 'misser' }
const BAD = { brief: 'E5-bad-child-brief', parent: 'E5-bad-parent-ask', resume: 'E5-bad-resume-ask', name: 'badder' }
const FORCING_MODEL = 'claude-opus-4-6'
const sceneOf = (name: string): typeof KEPT => ({ brief: `E5-${name}-child-brief`, parent: `E5-${name}-parent-ask`, resume: `E5-${name}-resume-ask`, name })
const CAPPED = sceneOf('capped')
const readFirst = (scene: typeof KEPT): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', id: `e5-${scene.name}-read`, input: { file_path: 'README.md' }, whenSaid: scene.brief }) as ScriptedTurn
const proseOf = (scene: typeof KEPT, text: string): ScriptedTurn => ({ kind: 'text', text, whenSaid: scene.brief })
const SILENT = sceneOf('silent')
const FILLER = sceneOf('filler')
const CORRECTED = sceneOf('corrected')
const PLAINARM = sceneOf('plainarm')
const WORDLESS = sceneOf('wordless')
const REPAIRED: Array<typeof KEPT & { child: ScriptedTurn[] }> = [
  { ...SILENT, child: [readFirst(SILENT), proseOf(SILENT, 'SILENT-REPORT-WORDS'), { ...call('e5-silent-yield', outcome('SILENT-SUMMARY-OF-THE-CALL')), whenSaid: SILENT.brief } as ScriptedTurn, proseOf(SILENT, 'SILENT-SPARE-PROSE')] },
  { ...FILLER, child: [readFirst(FILLER), proseOf(FILLER, 'FILLER-REPORT-WORDS'), { ...call('e5-filler-yield', outcome('FILLER-SUMMARY-OF-THE-CALL'), 'FILLER-BESIDE-THE-REPAIR-CALL'), whenSaid: FILLER.brief } as ScriptedTurn, proseOf(FILLER, 'FILLER-SPARE-PROSE')] },
  { ...CORRECTED, child: [readFirst(CORRECTED), proseOf(CORRECTED, 'CORRECTED-REPORT-WORDS'), { ...call('e5-corrected-bad', { ...outcome('CORRECTED-FIRST-TRY'), outcome: 'finished' }), whenSaid: CORRECTED.brief } as ScriptedTurn, { ...call('e5-corrected-yield', outcome('CORRECTED-SUMMARY-OF-THE-CALL'), 'CORRECTED-AFTER-THE-REFUSAL'), whenSaid: CORRECTED.brief } as ScriptedTurn, proseOf(CORRECTED, 'CORRECTED-SPARE-PROSE')] },
  { ...PLAINARM, child: [readFirst(PLAINARM), proseOf(PLAINARM, 'PLAINARM-REPORT-WORDS'), proseOf(PLAINARM, 'PLAINARM-ON-THE-REPAIR-TURN'), { ...call('e5-plainarm-yield', outcome('PLAINARM-SUMMARY-OF-THE-CALL')), whenSaid: PLAINARM.brief } as ScriptedTurn, proseOf(PLAINARM, 'PLAINARM-SPARE-PROSE')] },
]
const WORDLESS_CHILD: ScriptedTurn[] = [readFirst(WORDLESS), proseOf(WORDLESS, ''), proseOf(WORDLESS, ''), { ...call('e5-wordless-yield', outcome('WORDLESS-SUMMARY-BLOCKME')), whenSaid: WORDLESS.brief } as ScriptedTurn, proseOf(WORDLESS, 'WORDLESS-REPORT-AFTER-THE-BLOCK'), proseOf(WORDLESS, 'WORDLESS-SPARE-PROSE')]
const STALE = sceneOf('stale')
const NEVER = sceneOf('never')
const JOURNEY = sceneOf('journey')
const SPLIT = sceneOf('split')
const narratedRead = (scene: typeof KEPT, words: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', id: `e5-${scene.name}-read`, input: { file_path: 'README.md' }, preText: words, whenSaid: scene.brief }) as ScriptedTurn
const ANSWERED: Array<typeof KEPT & { child: ScriptedTurn[] }> = [
  { ...STALE, child: [narratedRead(STALE, 'STALE-PRE-TOOL-NARRATION'), proseOf(STALE, ''), proseOf(STALE, ''), { ...call('e5-stale-yield', outcome('STALE-FRESH-SUMMARY')), whenSaid: STALE.brief } as ScriptedTurn, proseOf(STALE, 'STALE-SPARE-PROSE')] },
  { ...NEVER, child: [narratedRead(NEVER, 'NEVER-PRE-TOOL-NARRATION'), ...Array.from({ length: 6 }, () => proseOf(NEVER, '')), proseOf(NEVER, 'NEVER-SPARE-PROSE')] },
  { ...JOURNEY, child: [{ ...streamed('JOURNEY-REPORT-WORDS', [{ name: TOOL, id: 'e5-journey-yield', input: outcome('JOURNEY-SUMMARY') }], 'max_tokens'), whenSaid: JOURNEY.brief } as ScriptedTurn, proseOf(JOURNEY, 'Done.'), proseOf(JOURNEY, 'JOURNEY-SPARE-PROSE')] },
  { ...SPLIT, child: [{ kind: 'stream', blocks: [{ type: 'text', deltas: ['SPLIT-PART-ONE'] }, { type: 'text', deltas: ['SPLIT-PART-TWO'] }], gapMs: 1, whenSaid: SPLIT.brief } as ScriptedTurn, proseOf(SPLIT, 'SPLIT-SPARE-PROSE')] },
]
const REFUSEDA = sceneOf('refuseda')
const REFUSEDW = sceneOf('refusedw')
const REFUSEDC = sceneOf('refusedc')
const refusedWith = (scene: typeof KEPT, words: string): ScriptedTurn => ({ ...call(`e5-${scene.name}-bad`, { ...outcome(`${scene.name}-first-try`), outcome: 'finished' }, words), whenSaid: scene.brief }) as ScriptedTurn
const REFUSED_FIRST: Array<typeof KEPT & { child: ScriptedTurn[]; report: string; requests: number }> = [
  { ...REFUSEDA, report: 'REFUSEDA-REPORT-WORDS', requests: 2, child: [refusedWith(REFUSEDA, 'REFUSEDA-REPORT-WORDS'), { ...call('e5-refuseda-yield', outcome('REFUSEDA-SUMMARY')), whenSaid: REFUSEDA.brief } as ScriptedTurn, proseOf(REFUSEDA, 'REFUSEDA-SPARE-PROSE')] },
  { ...REFUSEDW, report: 'REFUSEDW-REPORT-WORDS\nREFUSEDW-BESIDE-THE-CORRECTED-CALL', requests: 2, child: [refusedWith(REFUSEDW, 'REFUSEDW-REPORT-WORDS'), { ...call('e5-refusedw-yield', outcome('REFUSEDW-SUMMARY'), 'REFUSEDW-BESIDE-THE-CORRECTED-CALL'), whenSaid: REFUSEDW.brief } as ScriptedTurn, proseOf(REFUSEDW, 'REFUSEDW-SPARE-PROSE')] },
  { ...REFUSEDC, report: 'REFUSEDC-REPORT-WORDS\nDone.', requests: 3, child: [refusedWith(REFUSEDC, 'REFUSEDC-REPORT-WORDS'), { kind: 'stream', blocks: [], gapMs: 1, tools: [{ name: TOOL, id: 'e5-refusedc-yield', input: outcome('REFUSEDC-SUMMARY') }], stopReason: 'max_tokens', whenSaid: REFUSEDC.brief } as ScriptedTurn, proseOf(REFUSEDC, 'Done.'), proseOf(REFUSEDC, 'REFUSEDC-SPARE-PROSE')] },
]
const kept = await makeWorld('crew-yield-edges-kept', [
  ...Array.from({ length: 5 }, () => ({ kind: 'text' as const, text: 'MISS-PROSE-AND-NO-CALL', whenSaid: MISS.brief })),
  ...Array.from({ length: 3 }, (_, at) => [{ ...call(`e5-bad-yield-${at}`, { wrong: at }), whenSaid: BAD.brief } as ScriptedTurn, { kind: 'text' as const, text: 'BAD-PROSE-AFTER-A-REFUSED-CALL', whenSaid: BAD.brief }]).flat(),
  ...Array.from({ length: 3 }, () => ({ kind: 'text' as const, text: 'BAD-SPARE-PROSE', whenSaid: BAD.brief })),
  ...[0, 1].flatMap(at => [{ ...call(`e5-capped-yield-${at}`, { wrong: at }), whenSaid: CAPPED.brief } as ScriptedTurn, { kind: 'text' as const, text: 'CAPPED-PROSE-AFTER-A-REFUSED-CALL', whenSaid: CAPPED.brief }]),
  ...[2, 3, 4].map(at => ({ ...call(`e5-capped-yield-${at}`, { wrong: at }), whenSaid: CAPPED.brief }) as ScriptedTurn),
  ...Array.from({ length: 3 }, () => ({ kind: 'text' as const, text: 'CAPPED-PROSE-ONCE-THE-ASK-IS-GIVEN-UP', whenSaid: CAPPED.brief })),
  ...REPAIRED.flatMap(scene => scene.child),
  ...WORDLESS_CHILD,
  ...ANSWERED.flatMap(scene => scene.child),
  ...REFUSED_FIRST.flatMap(scene => scene.child),
  ...REFUSED_FIRST.flatMap(scene => leadTurnsOf(scene, {})),
  ...REPAIRED.flatMap(scene => leadTurnsOf(scene, {})),
  ...leadTurnsOf(WORDLESS, {}),
  ...ANSWERED.flatMap(scene => leadTurnsOf(scene, {})),
  ...leadTurnsOf(MISS, { output_schema: ANSWER_SCHEMA }),
  ...leadTurnsOf(BAD, { output_schema: ANSWER_SCHEMA, model: FORCING_MODEL }),
  ...leadTurnsOf(CAPPED, { output_schema: ANSWER_SCHEMA, model: FORCING_MODEL }),
  { ...call('e5-kept-yield', outcome('KEPT-FIRST-OUTCOME'), 'KEPT-FIRST-REPORT'), whenSaid: KEPT.brief } as ScriptedTurn,
  ...Array.from({ length: 3 }, () => ({ kind: 'text' as const, text: 'KEPT-SECOND-PROSE', whenSaid: KEPT.brief })),
  { ...call('e5-keptx-yield', { answer: 'KEPTX-FIRST-ANSWER' }, 'KEPTX-FIRST-REPORT'), whenSaid: KEPTX.brief } as ScriptedTurn,
  { ...call('e5-keptx-bad', { wrong: 1 }), whenSaid: KEPTX.brief } as ScriptedTurn,
  ...Array.from({ length: 6 }, () => ({ kind: 'text' as const, text: 'KEPTX-SECOND-PROSE', whenSaid: KEPTX.brief })),
  ...leadTurnsOf(KEPT, {}),
  ...leadTurnsOf(KEPTX, { output_schema: ANSWER_SCHEMA }),
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
const keptHooks = join(kept.dir, 'hooks.jsonl')
const blockOnce = `; case "$payload" in *BLOCKME*) if [ ! -e '${join(kept.dir, 'blocked-once')}' ]; then : > '${join(kept.dir, 'blocked-once')}'; echo 'WORDLESS-HOOK-WORDS' >&2; exit 2; fi;; esac`
writeFileSync(join(kept.config, 'settings.json'), JSON.stringify({ events: { hooks: Object.fromEntries(['turn.answer', 'turn.end', 'crewmate.end'].map(event => [event, [{ name: `${event} log`, run: `payload="$(cat)"; printf '%s %s\\n' '${event}' "$payload" >> '${keptHooks}'${event === 'turn.answer' ? blockOnce : ''}` }]])) } }))
const keptSession = bootLead(kept, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'ResumeCrewmate'])
try {
  type Kept = { status?: unknown; data?: Record<string, unknown>; issues?: unknown; acceptedAt?: unknown; settledAt?: unknown; repair?: { turns?: unknown; finalTurn?: { forced?: unknown; why?: unknown } }; run?: { ended?: unknown; yielded?: unknown; issues?: unknown } }
  const keptProjects = join(kept.config, 'projects')
  const fileOf = (scene: typeof KEPT): Kept | null => {
    for (const file of existsSync(keptProjects) ? (readdirSync(keptProjects, { recursive: true }) as string[]) : []) {
      const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
      if (!match || !readFileSync(join(keptProjects, file), 'utf8').includes(scene.brief)) continue
      const record = join(dirname(join(keptProjects, file)), `${match[1]}.json`)
      return existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as Kept) : null
    }
    return null
  }
  const FILE = 'publishCrewmateResult in src/tools/crewmate/run/repair.ts writes the file from the latest run alone; it must keep the last accepted outcome with acceptedAt and say under run how the latest run ended and what it yielded (CrewmateResultFile in src/tools/crewmate/resultFile.ts)'

  console.log('\n── a first run that ends with no accepted call says so at the top of the file ──')
  const FIRST = 'publishCrewmateResult in src/tools/crewmate/run/repair.ts: with no accepted outcome to keep, the file\'s top-level status is what the run yielded (missing: no call; invalid: the last call failed its schema, with its issues), and repair says how many repair turns were spent and whether the last one was forced (followUpRowOf sets it, the road reports through onToolChoiceSettled); a model that cannot be forced gets the tool choice its plain turns carry (the auto shape in src/models/roads/anthropic/stream-core/wireParams.ts)'
  type Wire = { body: { tool_choice?: { type?: string; name?: string } } }
  const forcedOn = (request: Wire | undefined): boolean => request?.body.tool_choice?.type === 'tool' && request.body.tool_choice.name === TOOL
  for (const scene of [MISS, BAD, CAPPED]) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  const missRequests = childBodies(kept, { opening: MISS.brief, parent: MISS.parent }) as Wire[]
  const missFile = fileOf(MISS)
  const missResult = toolResultOf(kept, `${MISS.name}-launch`)
  check('a helper held to a schema that never calls it: after its two repair turns the file says missing at its top, with no data and no acceptedAt', missRequests.length === 3 && missFile?.status === 'missing' && missFile.data === undefined && missFile.acceptedAt === undefined && missFile.issues === undefined && missFile.repair?.turns === 2 && missFile.run?.ended === 'completed' && missFile.run.yielded === 'missing', `the helper made ${missRequests.length} request(s); file: ${JSON.stringify(missFile)?.slice(0, 500)} — ${FIRST}`)
  check('and the launch fails: an explicit schema is strict by default', missResult?.isError === true, `${JSON.stringify(missResult)?.slice(0, 300)} — ${FIRST}`)
  check(`on ${LEAD_MODEL}, which rejects a forced tool choice, the last repair turn carried the tool choice its other turns did, and the file says so and why`, missRequests.length === 3 && new Set(missRequests.map(request => JSON.stringify(request.body.tool_choice))).size === 1 && !missRequests.some(forcedOn) && missFile?.repair?.finalTurn?.forced === false && /forced tool choice/.test(String(missFile.repair.finalTurn.why)), `tool_choice per request: ${missRequests.map(request => JSON.stringify(request.body.tool_choice)).join(' ')}; repair: ${JSON.stringify(missFile?.repair)} — ${FIRST}`)
  const badRequests = childBodies(kept, { opening: BAD.brief, parent: BAD.parent }) as Wire[]
  const badFile = fileOf(BAD)
  check('a helper whose every call fails its schema: the file says invalid at its top and carries the schema\'s issues, with no data and no acceptedAt', badRequests.length === 6 && badFile?.status === 'invalid' && typeof badFile.issues === 'string' && badFile.issues !== '' && badFile.data === undefined && badFile.acceptedAt === undefined && badFile.repair?.turns === 2 && badFile.run?.ended === 'completed' && badFile.run.yielded === 'invalid', `the helper made ${badRequests.length} request(s); file: ${JSON.stringify(badFile)?.slice(0, 500)} — ${FIRST}`)
  const lastRepair = badRequests[4]
  check(`on ${FORCING_MODEL} the last repair turn names the tool on its request and again on the request after its refused call, no earlier request does, and the file says it was forced`, badRequests.length === 6 && badFile?.repair?.finalTurn?.forced === true && forcedOn(lastRepair) && forcedOn(badRequests[5]) && badRequests.slice(0, 4).every(request => !forcedOn(request)), `tool_choice per request: ${badRequests.map(request => JSON.stringify(request.body.tool_choice)).join(' ')}; repair: ${JSON.stringify(badFile?.repair)} — ${FIRST}`)
  const cappedRequests = childBodies(kept, { opening: CAPPED.brief, parent: CAPPED.parent }) as Wire[]
  const cappedFile = fileOf(CAPPED)
  check(`on ${FORCING_MODEL} a helper that sends a new refused payload on every request is asked by name three times in its last repair turn and no more: the request after the third refusal names no tool, the run ends invalid, and the file says the ask was given up and why`, cappedRequests.length === 8 && cappedRequests.slice(0, 4).every(request => !forcedOn(request)) && cappedRequests.slice(4, 7).every(forcedOn) && !forcedOn(cappedRequests[7]) && cappedFile?.status === 'invalid' && cappedFile.repair?.turns === 2 && cappedFile.repair.finalTurn?.forced === false && /given up/.test(String(cappedFile.repair.finalTurn.why)), `the helper made ${cappedRequests.length} request(s); tool_choice per request: ${cappedRequests.map(request => JSON.stringify(request.body.tool_choice)).join(' ')}; file status ${JSON.stringify(cappedFile?.status)}; repair: ${JSON.stringify(cappedFile?.repair)} — fix: callModelOf (src/tools/crewmate/run/watch.ts) counts the outcome calls refused since the last repair ask (refusedYieldsSinceAsk in src/tools/crewmate/structuredResult.ts) and at FORCED_REFUSALS gives the ask up: the request names no tool, prose ends the run, and the file's repair.finalTurn says the ask was given up and why`)
  console.log('\n── a repair turn changes the outcome and never the report ──')
  const RULE = 'a repair turn changes the outcome and never the report: from the repair ask until something new sends the helper on, turn.answer is not asked (settledAnswerField in src/tools/crewmate/structuredResult.ts, read in src/engine/loop/turn/afterTools.ts and noToolReply.ts), the end hooks\' answer does not move (answerOf there leaves a repair turn\'s rows out, as reportOf does for the caller)'
  for (const scene of REPAIRED) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  type Fire = { answer?: unknown; again?: unknown }
  const agentOf = (scene: typeof KEPT): string => {
    for (const file of existsSync(keptProjects) ? (readdirSync(keptProjects, { recursive: true }) as string[]) : []) {
      const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
      if (match && readFileSync(join(keptProjects, file), 'utf8').includes(scene.brief)) return match[1]!
    }
    return ''
  }
  const firesOf = (event: string, scene: typeof KEPT): Fire[] => firedBy(existsSync(keptHooks) ? readFileSync(keptHooks, 'utf8').split('\n').filter(Boolean) : [], agentOf(scene)).filter(fired => fired.event === event).map(fired => fired.payload)
  const shownFires = (fires: Fire[]): string => JSON.stringify(fires.map(fire => ({ answer: fire.answer, again: fire.again })))
  const ONCE = 'one asking of turn.answer for a stretch, never two and never none, counted by the helper\'s own hook payloads (crewmate_id): repliedAnswer and settledAnswer of settledAnswerField in src/tools/crewmate/structuredResult.ts decide it from the run\'s rows, and answerOf there says the words the three hooks carry'
  for (const [scene, report, requests] of [[SILENT, 'SILENT-REPORT-WORDS', 3], [FILLER, 'FILLER-REPORT-WORDS', 3], [CORRECTED, 'CORRECTED-REPORT-WORDS', 4], [PLAINARM, 'PLAINARM-REPORT-WORDS', 4]] as const) {
    const made = childBodies(kept, { opening: scene.brief, parent: scene.parent })
    const handed = toolResultOf(kept, `${scene.name}-launch`)
    const asked = firesOf('turn.answer', scene)
    check(`${scene.name}: the caller is handed the report written before the ask and nothing written on the repair turn`, made.length === requests && fileOf(scene)?.status === 'repaired' && handed?.isError === false && handed.text.includes(report) && !/BESIDE-THE-REPAIR-CALL|AFTER-THE-REFUSAL|ON-THE-REPAIR-TURN/.test(handed.text), `the helper made ${made.length} request(s); file status ${String(fileOf(scene)?.status)}; result: ${JSON.stringify(handed)?.slice(0, 400)} — ${RULE}`)
    check(`${scene.name}: turn.answer is asked once, with that report`, asked.length === 1 && asked[0]!.answer === report && asked[0]!.again === false, `${shownFires(asked)} — ${RULE}`)
    check(`${scene.name}: turn.end and crewmate.end carry that report as the answer`, ['turn.end', 'crewmate.end'].every(event => firesOf(event, scene).length === 1 && firesOf(event, scene)[0]!.answer === report), `turn.end ${shownFires(firesOf('turn.end', scene))}; crewmate.end ${shownFires(firesOf('crewmate.end', scene))} — ${RULE}`)
  }
  keptSession.submit(WORDLESS.parent)
  await keptSession.waitFor('the lead saw the run of wordless', () => keptSession.stdout().includes(`${WORDLESS.name}-PARENT-SAW-ONE`))
  const wordlessMade = childBodies(kept, { opening: WORDLESS.brief, parent: WORDLESS.parent })
  const wordlessHanded = toolResultOf(kept, `${WORDLESS.name}-launch`)
  const wordlessAsked = firesOf('turn.answer', WORDLESS)
  const wordlessFile = fileOf(WORDLESS)
  check('wordless: two empty replies end the first turn with no words, and the run enters a repair turn where its call is accepted', wordlessMade.length === 5 && wordlessFile?.status === 'repaired' && wordlessFile.repair?.turns === 1, `the helper made ${wordlessMade.length} request(s); file: ${JSON.stringify(wordlessFile)?.slice(0, 300)} — ${ONCE}`)
  check('wordless: the wordless ending asks nothing while a repair turn is owed, and the repair turn\'s settle asks once, with the accepted outcome\'s summary', wordlessAsked[0]?.answer === 'WORDLESS-SUMMARY-BLOCKME' && wordlessAsked[0].again === false && wordlessAsked.filter(fire => fire.again === false).length === 1, `${shownFires(wordlessAsked)} — ${ONCE}`)
  const silentAsks = childBodies(kept, { opening: SILENT.brief, parent: SILENT.parent })
  check('wordless: its repair ask says no report stands and that the summary it gives is the report; a helper that wrote its report is told that report stands', wordlessMade.some(request => request.raw.includes('No report stands; the summary you give is the report.')) && !wordlessMade.some(request => request.raw.includes('Your report stands as written')) && silentAsks.some(request => request.raw.includes('Your report stands as written; do not repeat it.')) && !silentAsks.some(request => request.raw.includes('No report stands')), `wordless asks: ${JSON.stringify(wordlessMade.map(request => /StructuredOutput repair [^"]*/.exec(request.raw)?.[0] ?? null))}; silent asks: ${JSON.stringify(silentAsks.map(request => /StructuredOutput repair [^"]*/.exec(request.raw)?.[0] ?? null))} — repairRowOf in src/tools/crewmate/structuredResult.ts says a report stands only when one does (reportStands there), passed by followUpRowOf in src/tools/crewmate/run/repair.ts`)
  check('wordless: a hook that blocks that answer sends the helper on, and the reply after it is the report the caller, turn.answer, turn.end and crewmate.end all carry', wordlessAsked.length === 2 && wordlessAsked[1]!.answer === 'WORDLESS-REPORT-AFTER-THE-BLOCK' && wordlessAsked[1]!.again === true && wordlessHanded?.isError === false && wordlessHanded.text.includes('WORDLESS-REPORT-AFTER-THE-BLOCK') && ['turn.end', 'crewmate.end'].every(event => firesOf(event, WORDLESS).length === 1 && firesOf(event, WORDLESS)[0]!.answer === 'WORDLESS-REPORT-AFTER-THE-BLOCK'), `${shownFires(wordlessAsked)}; turn.end ${shownFires(firesOf('turn.end', WORDLESS))}; crewmate.end ${shownFires(firesOf('crewmate.end', WORDLESS))}; result: ${JSON.stringify(wordlessHanded)?.slice(0, 300)} — ${RULE}`)

  console.log('\n── the three hooks carry the report the caller is handed ──')
  const HANDED = 'the answer turn.answer, turn.end and crewmate.end carry is the report the caller is handed for the stretch, with a road\'s own rows left out: answerOf in src/tools/crewmate/structuredResult.ts over the run\'s rows (reportOf beside it is the caller\'s), read by the loop through settledAnswerField and by teardownCrewmateRun in src/tools/crewmate/runCrewmate.ts. The order of a report: the last response\'s own words, else the accepted outcome\'s summary, else narration from earlier in the stretch'
  for (const scene of ANSWERED) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  const carried = (scene: typeof KEPT, words: string): boolean => {
    const asked = firesOf('turn.answer', scene)
    return asked.length === 1 && asked[0]!.answer === words && asked[0]!.again === false && ['turn.end', 'crewmate.end'].every(event => firesOf(event, scene).length === 1 && firesOf(event, scene)[0]!.answer === words)
  }
  const shownAll = (scene: typeof KEPT): string => `turn.answer ${shownFires(firesOf('turn.answer', scene))}; turn.end ${shownFires(firesOf('turn.end', scene))}; crewmate.end ${shownFires(firesOf('crewmate.end', scene))}`
  const madeBy = (scene: typeof KEPT): number => childBodies(kept, { opening: scene.brief, parent: scene.parent }).length
  const handedTo = (scene: typeof KEPT): { text: string; isError: boolean } | null => toolResultOf(kept, `${scene.name}-launch`)
  check('stale: narration before a tool, a wordless ending and a repair turn whose call is accepted: the caller is handed the fresh summary, not the narration', madeBy(STALE) === 4 && fileOf(STALE)?.status === 'repaired' && fileOf(STALE)?.repair?.turns === 1 && handedTo(STALE)?.isError === false && handedTo(STALE)!.text.startsWith('STALE-FRESH-SUMMARY') && !handedTo(STALE)!.text.includes('STALE-PRE-TOOL-NARRATION'), `the helper made ${madeBy(STALE)} request(s); file: ${JSON.stringify(fileOf(STALE))?.slice(0, 200)}; result: ${JSON.stringify(handedTo(STALE))?.slice(0, 300)} — ${HANDED}`)
  check('stale: turn.answer is asked once, with that summary, and turn.end and crewmate.end carry it', carried(STALE, 'STALE-FRESH-SUMMARY'), `${shownAll(STALE)} — ${ONCE}`)
  check('never: a helper that never calls through both repair turns: the file says missing, and the caller is handed its narration', madeBy(NEVER) === 7 && fileOf(NEVER)?.status === 'missing' && fileOf(NEVER)?.repair?.turns === 2 && handedTo(NEVER)?.isError === false && handedTo(NEVER)!.text.startsWith('NEVER-PRE-TOOL-NARRATION'), `the helper made ${madeBy(NEVER)} request(s); file: ${JSON.stringify(fileOf(NEVER))?.slice(0, 200)}; result: ${JSON.stringify(handedTo(NEVER))?.slice(0, 300)} — ${HANDED}`)
  check('never: turn.answer is asked once, at the last ending, with what the caller is handed, and the end hooks carry the same', carried(NEVER, 'NEVER-PRE-TOOL-NARRATION'), `${shownAll(NEVER)} — ${ONCE}`)
  check('journey: a report beside an accepted call that does not settle the run, then a closing reply (the Gemini plan sign-in pays this request on every run): the caller is handed the report and then Done.', madeBy(JOURNEY) === 2 && fileOf(JOURNEY)?.status === 'valid' && handedTo(JOURNEY)?.isError === false && handedTo(JOURNEY)!.text.startsWith('JOURNEY-REPORT-WORDS\nDone.'), `the helper made ${madeBy(JOURNEY)} request(s); file status ${String(fileOf(JOURNEY)?.status)}; result: ${JSON.stringify(handedTo(JOURNEY))?.slice(0, 300)} — ${HANDED}`)
  check('journey: the three hooks carry the report and Done., in the caller\'s order', carried(JOURNEY, 'JOURNEY-REPORT-WORDS\nDone.'), `${shownAll(JOURNEY)} — ${HANDED}`)
  const splitRows = ((): string[] => {
    for (const file of existsSync(keptProjects) ? (readdirSync(keptProjects, { recursive: true }) as string[]) : []) {
      if (!file.endsWith(`agent-${agentOf(SPLIT)}.jsonl`)) continue
      return readFileSync(join(keptProjects, file), 'utf8').split('\n').filter(Boolean).map(line => {
        const payload = (JSON.parse(line) as { payload?: { kind?: string; content?: Array<{ kind?: string; text?: string }> } }).payload ?? {}
        return `${payload.kind}${Array.isArray(payload.content) ? payload.content.map(part => (part.kind === 'text' ? `:${part.text}` : '')).join('') : ''}`
      })
    }
    return []
  })()
  const partOne = splitRows.indexOf('output:SPLIT-PART-ONE')
  const partTwo = splitRows.indexOf('output:SPLIT-PART-TWO')
  check('split: the first response is written in two parts with a record row between them, and the caller is handed both', partOne >= 0 && partTwo > partOne + 1 && splitRows.slice(partOne + 1, partTwo).every(kind => kind.startsWith('attachment')) && madeBy(SPLIT) === 1 && handedTo(SPLIT)!.text.startsWith('SPLIT-PART-ONE\nSPLIT-PART-TWO'), `rows: ${JSON.stringify(splitRows)}; result: ${JSON.stringify(handedTo(SPLIT))?.slice(0, 200)} — ${HANDED}`)
  check('split: the three hooks carry both parts', carried(SPLIT, 'SPLIT-PART-ONE\nSPLIT-PART-TWO'), `${shownAll(SPLIT)} — ${HANDED}`)
  console.log('\n── a report written beside a refused call is the helper\'s report ──')
  const ONE_REPORT = 'one rule decides the report for the caller, the three hooks and the report read back: reportParts in src/tools/crewmate/structuredResult.ts. Words beside a StructuredOutput call the schema refused are carried as words beside an accepted one are, ahead of the summary and of any words beside the corrected call; readCrewmateTranscript in src/crew/crewmates/crewmateTranscriptReader.ts reads its final text from that rule (reportOf) and keeps none of its own'
  const { readCrewmateTranscript: readBack } = await import('../../src/crew/crewmates/crewmateTranscriptReader.ts')
  const readBackOf = async (scene: typeof KEPT): Promise<string | undefined> => {
    const file = (existsSync(keptProjects) ? (readdirSync(keptProjects, { recursive: true }) as string[]) : []).map(name => join(keptProjects, name)).find(name => name.endsWith(`agent-${agentOf(scene)}.jsonl`))
    return file === undefined ? undefined : (await readBack(file))?.finalText
  }
  for (const scene of REFUSED_FIRST) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  for (const scene of REFUSED_FIRST) {
    const handed = handedTo(scene)
    const back = await readBackOf(scene)
    check(`${scene.name}: the first call is refused and the corrected one accepted, and the caller is handed the report written beside the refused call`, madeBy(scene) === scene.requests && fileOf(scene)?.status === 'valid' && handed?.isError === false && handed.text.startsWith(scene.report), `the helper made ${madeBy(scene)} request(s); file status ${String(fileOf(scene)?.status)}; result: ${JSON.stringify(handed)?.slice(0, 300)} — ${ONE_REPORT}`)
    check(`${scene.name}: turn.answer, turn.end and crewmate.end carry that report`, carried(scene, scene.report), `${shownAll(scene)} — ${ONE_REPORT}`)
    check(`${scene.name}: the report read back from the transcript is that report`, back === scene.report, `read back: ${JSON.stringify(back)} — ${ONE_REPORT}`)
  }
  const journeyBack = await readBackOf(JOURNEY)
  check('journey: the report read back is what the caller and the hooks got, the report and then Done.', journeyBack === 'JOURNEY-REPORT-WORDS\nDone.', `read back: ${JSON.stringify(journeyBack)} — ${ONE_REPORT}`)
  console.log('\n── a later run that ends with no accepted call keeps the last accepted outcome ──')
  for (const scene of [KEPT, KEPTX]) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the first run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
    const first = fileOf(scene)
    check(`${scene.name}: the first run settles on its accepted call and the file says when it was accepted`, first?.status === 'valid' && typeof first.acceptedAt === 'string' && first.acceptedAt === first.settledAt && first.run?.ended === 'completed' && first.run.yielded === 'valid', `file after the first run: ${JSON.stringify(first)?.slice(0, 500)} — ${FILE}`)
    keptSession.submit(scene.resume)
    await keptSession.waitFor(`the lead resumed ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-RESUMED`))
    const settledAgain = await keptSession.waitFor(`the second run of ${scene.name} settled`, () => fileOf(scene)?.settledAt !== first?.settledAt, 60_000).then(() => true, () => false)
    const second = fileOf(scene)
    const yielded = scene === KEPT ? 'missing' : 'invalid'
    const answer = scene === KEPT ? first?.data?.summary === 'KEPT-FIRST-OUTCOME' && second?.data?.summary === 'KEPT-FIRST-OUTCOME' : second?.data?.answer === 'KEPTX-FIRST-ANSWER'
    check(`${scene.name}: a second run that ends ${scene === KEPT ? 'on prose with no call' : 'on a call that failed its schema'} leaves the accepted outcome in the file`, settledAgain && second?.status === 'valid' && answer && second.acceptedAt === first?.settledAt && second.settledAt !== first?.settledAt, `settled again: ${settledAgain}; file after the second run: ${JSON.stringify(second)?.slice(0, 600)} — ${FILE}`)
    check(`${scene.name}: and says how that run ended and that it yielded ${yielded}`, second?.run?.ended === 'completed' && second.run.yielded === yielded && (scene === KEPT ? second.run.issues === undefined : typeof second.run.issues === 'string' && second.run.issues !== '') && second.issues === undefined, `run: ${JSON.stringify(second?.run)}; issues: ${JSON.stringify(second?.issues)} — ${FILE}`)
  }
  const resumedResult = toolResultOf(kept, `${KEPTX.name}-resume`)
  check('the resume that started the second run is answered as before', resumedResult?.isError === false, JSON.stringify(resumedResult)?.slice(0, 300))

  console.log('\n── the close note\'s text is for the screen alone ──')
  const ALONE = 'closeNoteRowsOf in src/crew/crewmates/crewmateTranscriptReader.ts is for the views alone (src/screen/tasks/useCrewmateTranscript.ts and src/tools/crewmate/rows.tsx): the rows on disk, the launch result, the request that resumes a helper and the report read from its transcript are built from the rows the helper wrote'
  const { readCrewmateTranscript } = await import('../../src/crew/crewmates/crewmateTranscriptReader.ts')
  const keptTranscript = (existsSync(keptProjects) ? (readdirSync(keptProjects, { recursive: true }) as string[]) : []).map(file => join(keptProjects, file)).find(file => /agent-a[0-9a-z-]+\.jsonl$/.test(file) && readFileSync(file, 'utf8').includes(KEPT.brief))
  const keptRows = keptTranscript === undefined ? '' : readFileSync(keptTranscript, 'utf8')
  const keptReport = keptTranscript === undefined ? undefined : (await readCrewmateTranscript(keptTranscript))?.finalText
  const keptHanded = toolResultOf(kept, `${KEPT.name}-launch`)
  const keptResumed = childBodies(kept, { opening: KEPT.brief, parent: KEPT.parent }).at(-1)?.raw ?? ''
  check('a default helper\'s accepted call is on disk as the call it made, and no row there holds the note\'s text', keptRows.includes('"name":"StructuredOutput"') && keptRows.includes('KEPT-FIRST-OUTCOME') && !keptRows.includes('mercury-envelope'), `${keptTranscript ?? 'no transcript found'}: ${keptRows.length} bytes — ${ALONE}`)
  check('nor does anything a model reads: the launch result, the request that resumes the helper, the report read from its transcript', keptHanded?.isError === false && keptHanded.text.includes('KEPT-FIRST-REPORT') && !keptHanded.text.includes('mercury-envelope') && keptResumed.includes('KEPT-FIRST-OUTCOME') && keptResumed.includes(`${KEPT.name}-SECOND-ASK`) && !keptResumed.includes('mercury-envelope') && typeof keptReport === 'string' && !keptReport.includes('mercury-envelope'), `launch result ${JSON.stringify(keptHanded)?.slice(0, 200)}; the resuming request is ${keptResumed.length} bytes; report ${JSON.stringify(keptReport)?.slice(0, 160)} — ${ALONE}`)
} catch (error) {
  check('the kept-outcome journey ran to its end', false, String(error))
} finally {
  await keptSession.terminate()
  await closeWorld(kept)
}

const LANEFAIL = sceneOf('lanefail')
const LANEOK = sceneOf('laneok')
const commitTurn = (scene: typeof KEPT): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', id: `e5-${scene.name}-commit`, input: { command: `printf '${scene.name}' > ${scene.name}.txt && git add ${scene.name}.txt && git commit -q -m '${scene.name} work'` }, whenSaid: scene.brief }) as ScriptedTurn
const lanes = await makeWorld('crew-yield-edges-lane', [
  commitTurn(LANEFAIL),
  ...Array.from({ length: 5 }, () => proseOf(LANEFAIL, 'LANEFAIL-PROSE-AND-NO-CALL')),
  commitTurn(LANEOK),
  proseOf(LANEOK, 'LANEOK-REPORT-WORDS'),
  { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'LANEOK-REPAIR-TURN-REFUSED', whenSaid: LANEOK.brief } as ScriptedTurn,
  ...Array.from({ length: 3 }, () => proseOf(LANEOK, 'LANEOK-SPARE-PROSE')),
  ...leadTurnsOf(LANEFAIL, { isolation: 'worktree', merge_back: true, output_schema: ANSWER_SCHEMA }),
  ...leadTurnsOf(LANEOK, { isolation: 'worktree', merge_back: true }),
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
const git = (...args: string[]): string => execFileSync('git', args, { cwd: lanes.project, encoding: 'utf8', env: gitEnv }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'proof')
git('config', 'user.email', 'proof@invalid')
git('add', '-A')
git('commit', '-q', '-m', 'first')
const laneSession = bootLead(lanes, ['--sovereign', '--session-id', randomUUID()], ['Crewmate'])
try {
  console.log('\n── a foreground launch has one verdict ──')
  const VERDICT = 'a foreground launch has one verdict, computed once from finalizeCrewmateTool before the seat is stamped and before the worktree is settled (the finally block of runForegroundCrewmate in src/tools/crewmate/foregroundExecution.tsx); the task row, the fold gate (cleanupWorktreeIfNeeded in src/tools/crewmate/call/call.ts) and the launch result all read it'
  for (const scene of [LANEFAIL, LANEOK]) {
    laneSession.submit(scene.parent)
    await laneSession.waitFor(`the lead saw the run of ${scene.name}`, () => laneSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  const endedAs = (scene: typeof KEPT): string[] => laneSession.frames.filter(row => row.type === 'task' && (row as Record<string, unknown>).state === 'ended' && JSON.stringify(row).includes(`${scene.name} helper`)).map(row => String((row as Record<string, unknown>).status))
  const subjects = (...args: string[]): string[] => git('log', ...args, '--format=%s').split('\n')
  const failed = toolResultOf(lanes, `${LANEFAIL.name}-launch`)
  check('a foreground isolated helper with merge_back whose strict result fails: the launch is an error, its task row reads failed, it is not folded and its work stays on its ref', failed?.isError === true && endedAs(LANEFAIL).join() === 'failed' && !subjects('main').includes(`${LANEFAIL.name} work`) && subjects('--all').includes(`${LANEFAIL.name} work`), `launch error: ${String(failed?.isError)}; task row ended as ${endedAs(LANEFAIL).join() || '(no row)'}; on main: ${subjects('main').join(' | ')}; on any ref: ${subjects('--all').join(' | ')} — ${VERDICT}`)
  const completed = toolResultOf(lanes, `${LANEOK.name}-launch`)
  check('a permissive helper whose repair turn ended on a provider error row reads completed in all three: the launch result, the task row and the fold', completed?.isError === false && completed.text.includes('LANEOK-REPORT-WORDS') && endedAs(LANEOK).join() === 'completed' && subjects('main').includes(`${LANEOK.name} work`), `launch: ${JSON.stringify(completed)?.slice(0, 260)}; task row ended as ${endedAs(LANEOK).join() || '(no row)'}; on main: ${subjects('main').join(' | ')} — ${VERDICT}`)
} catch (error) {
  check('the lane journey ran to its end', false, String(error))
} finally {
  await laneSession.terminate()
  await closeWorld(lanes)
}

console.log('\n── a road-minted note is not the helper\'s words ──')
{
  await import('../../src/tools/crewmate/CrewmateTool.tsx')
  const { settledAnswerField } = await import('../../src/tools/crewmate/structuredResult.ts')
  const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
  const { createUserMessage, createAssistantMessage, createAssistantAPIErrorMessage: createAssistantAPIErrorMessageEarly } = await import('../../src/engine/messages/messages.ts')
  const { createAttachmentMessage: createAttachmentMessageEarly } = await import('../../src/engine/attachments/attachments.ts')
  type Message = import('../../src/engine/message-shapes/message.ts').Message
  const row = (id: string, block: unknown, extra: Record<string, unknown> = {}): Message => {
    const message = createAssistantMessage({ content: [block] as never }) as Message
    Object.assign((message as { message: Record<string, unknown> }).message, { id, stop_reason: 'tool_use' })
    return Object.assign(message, extra)
  }
  const note = (id: string): Message => row(id, { type: 'text', text: 'Groq model list unavailable — using the dated pins; the provider decides access.', citations: null }, { roadNote: true })
  const accepted = (id: string): Message => createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content: 'Structured output provided successfully' }] as never }) as Message
  const explicit = settledAnswerField({ source: 'dispatch' }, 'claude-opus-4-6').settledAnswer!
  const builtIn = settledAnswerField({ source: 'built-in' }, 'claude-opus-4-6').settledAnswer!
  const silent = [note('n1'), row('n1', { type: 'tool_use', id: 'n1-yield', name: TOOL, input: { answer: 'silent' } })]
  check('an explicit-schema helper whose call stands beside a road note alone is not settled: its closing request is made', explicit(silent, [accepted('n1-yield')]) === undefined, `the answer was ${JSON.stringify(explicit(silent, [accepted('n1-yield')]))}`)
  const summarised = [note('n2'), row('n2', { type: 'tool_use', id: 'n2-yield', name: TOOL, input: outcome('NOTE-ROW-SUMMARY') })]
  check('a built-in helper whose call stands beside a road note alone settles on its summary', builtIn(summarised, [accepted('n2-yield')]) === 'NOTE-ROW-SUMMARY', `the answer was ${JSON.stringify(builtIn(summarised, [accepted('n2-yield')]))}`)
  const META = { prompt: 'p', resolvedAgentModel: 'claude-opus-5', isBuiltInAgent: true, startTime: Date.now() - 50, agentType: 'mercury-crew', isAsync: false, structuredSpec: { mode: 'permissive' as const, source: 'built-in' as const } }
  const finalized = finalizeCrewmateTool([createUserMessage({ content: 'brief' }) as Message, ...summarised, accepted('n2-yield')], 'a-note', META)
  check('and its report is the summary, not the note', finalized.content.map(block => block.text).join('\n') === 'NOTE-ROW-SUMMARY', JSON.stringify(finalized.content))

  console.log('\n── text a provider labels commentary is not the report ──')
  const OPENAI = 'gpt-5.2'
  const openExplicit = settledAnswerField({ source: 'dispatch' }, OPENAI).settledAnswer!
  const openBuiltIn = settledAnswerField({ source: 'built-in' }, OPENAI).settledAnswer!
  const commentary = (id: string): Message => row(id, { type: 'text', text: 'COMMENTARY-BESIDE-THE-CALL', citations: null, phase: 'commentary' })
  const commentedExplicit = [commentary('c1'), row('c1', { type: 'tool_use', id: 'c1-yield', name: TOOL, input: { answer: 'beside commentary' } })]
  check('on the OpenAI road an explicit-schema call beside commentary alone is not settled: its closing request is made', openExplicit(commentedExplicit, [accepted('c1-yield')]) === undefined, `the answer was ${JSON.stringify(openExplicit(commentedExplicit, [accepted('c1-yield')]))} — the road table (src/models/roads/toolRules.ts) says which text is a response's own words`)
  const commentedBuiltIn = [commentary('c2'), row('c2', { type: 'tool_use', id: 'c2-yield', name: TOOL, input: outcome('COMMENTARY-ROW-SUMMARY') })]
  const ONE_ANSWER = 'yieldAnswerOf in src/tools/crewmate/structuredResult.ts defines the one answer (own words beside the call; with only commentary beside it, that text followed by the summary; with no text, the summary), and the settle, the launch result and the reader all read it'
  check('a built-in helper beside commentary alone settles on that text followed by its summary', openBuiltIn(commentedBuiltIn, [accepted('c2-yield')]) === 'COMMENTARY-BESIDE-THE-CALL\nCOMMENTARY-ROW-SUMMARY', `the answer was ${JSON.stringify(openBuiltIn(commentedBuiltIn, [accepted('c2-yield')]))} — ${ONE_ANSWER}`)
  const openMeta = { ...META, resolvedAgentModel: OPENAI }
  const commentedReport = finalizeCrewmateTool([createUserMessage({ content: 'brief' }) as Message, ...commentedBuiltIn, accepted('c2-yield')], 'a-commentary', openMeta)
  check('and its report is the same answer: the commentary is not dropped', commentedReport.content.map(block => block.text).join('\n') === 'COMMENTARY-BESIDE-THE-CALL\nCOMMENTARY-ROW-SUMMARY', `${JSON.stringify(commentedReport.content)} — ${ONE_ANSWER}`)
  const finalAnswer = [row('c3', { type: 'text', text: 'FINAL-ANSWER-WORDS', citations: null, phase: 'final_answer' }), row('c3', { type: 'tool_use', id: 'c3-yield', name: TOOL, input: { answer: 'beside the final answer' } })]
  check('text labelled the final answer is the report: the run settles on it', openExplicit(finalAnswer, [accepted('c3-yield')]) === 'FINAL-ANSWER-WORDS', `the answer was ${JSON.stringify(openExplicit(finalAnswer, [accepted('c3-yield')]))}`)
  const both = [commentary('c4'), row('c4', { type: 'text', text: 'FINAL-ANSWER-AFTER-COMMENTARY', citations: null, phase: 'final_answer' }), row('c4', { type: 'tool_use', id: 'c4-yield', name: TOOL, input: outcome('BOTH-ROW-SUMMARY') })]
  const bothReport = finalizeCrewmateTool([createUserMessage({ content: 'brief' }) as Message, ...both, accepted('c4-yield')], 'a-both', openMeta).content.map(block => block.text).join('\n')
  check('own words beside the call are the answer, with what the helper wrote before them and no summary added', openBuiltIn(both, [accepted('c4-yield')]) === 'COMMENTARY-BESIDE-THE-CALL\nFINAL-ANSWER-AFTER-COMMENTARY' && bothReport === 'COMMENTARY-BESIDE-THE-CALL\nFINAL-ANSWER-AFTER-COMMENTARY', `the answer was ${JSON.stringify(openBuiltIn(both, [accepted('c4-yield')]))}; the report was ${JSON.stringify(bothReport)} — ${ONE_ANSWER}`)

  console.log('\n── the road is the one that answered, not the one that launched ──')
  const ANSWERED = 'yieldOf in src/tools/crewmate/structuredResult.ts must read the road cells (ownWords, settlesOnCall in src/models/roads/toolRules.ts) from the response rows\' message.model, falling back to the launch model'
  const answeredBy = (model: string, rows: Message[]): Message[] => rows.map(message => {
    Object.assign((message as { message: Record<string, unknown> }).message, { model })
    return message
  })
  const byGpt = answeredBy('gpt-5.2', [commentary('m1'), row('m1', { type: 'tool_use', id: 'm1-yield', name: TOOL, input: { answer: 'a backup engine answered' } })])
  check('a response a GPT model answered under a Claude launch keeps its commentary label: an explicit-schema helper is not settled', explicit(byGpt, [accepted('m1-yield')]) === undefined, `the answer was ${JSON.stringify(explicit(byGpt, [accepted('m1-yield')]))} — ${ANSWERED}`)
  const byClaude = answeredBy('claude-opus-4-6', [commentary('m2'), row('m2', { type: 'tool_use', id: 'm2-yield', name: TOOL, input: { answer: 'a claude engine answered' } })])
  check('a response a Claude model answered under a GPT launch is that road\'s own words: the helper settles on them', openExplicit(byClaude, [accepted('m2-yield')]) === 'COMMENTARY-BESIDE-THE-CALL', `the answer was ${JSON.stringify(openExplicit(byClaude, [accepted('m2-yield')]))} — ${ANSWERED}`)

  console.log('\n── a road that can carry a later message only inside the call\'s result does not settle on a call ──')
  for (const name of ['GOOGLE_API_KEY', 'GEMINI_API_KEY']) delete process.env[name]
  process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = 'https://gemini.fixture.invalid/token'
  writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123', tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } }, tierReadAtMs: Date.now() } }))
  writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credentials: { googleSignInAtOwnRisk: true } }))
  ;(await import('../../src/platform/settings/settingsCache.ts')).resetSettingsCache()
  const planLaunch = settledAnswerField({ source: 'built-in' }, 'gemini-3-pro').settledAnswer
  const worded = (id: string): Message[] => [row(id, { type: 'text', text: 'PLAN-ROAD-WORDS', citations: null }), row(id, { type: 'tool_use', id: `${id}-yield`, name: TOOL, input: outcome('PLAN-ROAD-SUMMARY') })]
  check('on the Gemini plan road no helper settles on its call: the closing request is paid', planLaunch !== undefined && planLaunch(worded('g1'), [accepted('g1-yield')]) === undefined, `${planLaunch === undefined ? 'the field is not set, so a response another road answers could never settle' : `the answer was ${JSON.stringify(planLaunch(worded('g1'), [accepted('g1-yield')]))}`} — the settlesOnCall cell of the gemini row in src/models/roads/toolRules.ts, read per response; ${ANSWERED}`)
  check('a response a Gemini model answered under that sign-in does not settle, whatever model launched the helper', builtIn(answeredBy('gemini-3-pro', worded('g2')), [accepted('g2-yield')]) === undefined, `the answer was ${JSON.stringify(builtIn(answeredBy('gemini-3-pro', worded('g2')), [accepted('g2-yield')]))} — ${ANSWERED}`)
  check('a response a Claude model answered settles under a Gemini plan launch', planLaunch?.(answeredBy('claude-opus-4-6', worded('g3')), [accepted('g3-yield')]) === 'PLAN-ROAD-WORDS', `the answer was ${JSON.stringify(planLaunch?.(answeredBy('claude-opus-4-6', worded('g3')), [accepted('g3-yield')]))} — ${ANSWERED}`)
  check('the same sign-in changes nothing for another road', builtIn(worded('g4'), [accepted('g4-yield')]) === 'PLAN-ROAD-WORDS')

  console.log('\n── one asking of turn.answer for a stretch ──')
  const ASKED = 'settledAnswerField in src/tools/crewmate/structuredResult.ts answers the loop\'s two questions from the run\'s rows: repliedAnswer for a reply that calls nothing and settledAnswer for an accepted call (src/engine/loop/turn/noToolReply.ts and afterTools.ts hand the words to handleStopHooks in src/engine/turn-entry/stopHooks.ts; null asks nothing, an empty string asks with no answer). A wordless ending with a repair turn owed asks nothing; on a repair turn only a stretch whose last response before the ask held no words is asked, once; answerOf says the words'
  const structured = (await import('../../src/tools/crewmate/structuredResult.ts')) as unknown as {
    answerOf?: (rows: readonly Message[], contract: { source: string } | undefined, model: string, completed?: boolean) => string
    settledAnswerField: (contract: { source: string } | undefined, model: string, run?: { rows: () => readonly Message[]; repairOwed: (rows: readonly Message[]) => boolean }) => { settledAnswer?: (response: readonly Message[], results: readonly Message[]) => string | null | undefined; repliedAnswer?: (response: readonly Message[], results: readonly Message[]) => string | null }
  }
  const answerOf = structured.answerOf ?? ((): string => 'answerOf is not exported')
  const fieldsOver = (source: string | undefined, rows: readonly Message[], owed = false, model = 'claude-opus-4-6'): { settled: (response: readonly Message[], results: readonly Message[]) => unknown; replied: (response: readonly Message[], results: readonly Message[]) => unknown } => {
    const fields = structured.settledAnswerField(source === undefined ? undefined : { source }, model, { rows: () => rows, repairOwed: () => owed })
    if (fields.repliedAnswer === undefined) return { settled: () => 'no repliedAnswer', replied: () => 'no repliedAnswer' }
    return { settled: (response, results) => (fields.settledAnswer === undefined ? 'no settledAnswer' : fields.settledAnswer(response, results)), replied: fields.repliedAnswer }
  }
  const said = (id: string, text: string, stop = 'end_turn'): Message => {
    const message = row(id, { type: 'text', text, citations: null })
    Object.assign((message as { message: Record<string, unknown> }).message, { stop_reason: stop })
    return message
  }
  const opening = createUserMessage({ content: 'brief' }) as Message
  const askOf = (turn: number): Message => createUserMessage({ content: `${TOOL} repair ${turn} of 2: your reply ended without a ${TOOL} call. Call ${TOOL} now with the result of the work above. Your report stands as written; do not repeat it.`, isMeta: true }) as Message
  const reading = (id: string, words?: string): Message[] => [...(words === undefined ? [] : [row(id, { type: 'text', text: words, citations: null })]), row(id, { type: 'tool_use', id: `${id}-read`, name: 'Read', input: { file_path: 'README.md' } }), accepted(`${id}-read`)]
  const filler = [row('r1', { type: 'text', text: 'FILLER-BESIDE-THE-CALL', citations: null }), row('r1', { type: 'tool_use', id: 'r1-yield', name: TOOL, input: outcome('REPAIR-TURN-SUMMARY') })]
  const reported = [opening, ...reading('q1'), said('q2', 'REPORT-BEFORE-THE-ASK')]
  check('a reply with words is asked at once, with those words, though a repair turn is owed after it', fieldsOver('built-in', reported.slice(0, -1), true).replied([reported.at(-1)!], []) === 'REPORT-BEFORE-THE-ASK', `${JSON.stringify(fieldsOver('built-in', reported.slice(0, -1), true).replied([reported.at(-1)!], []))} — ${ASKED}`)
  const onRepair = [...reported, askOf(1)]
  check('on the repair turn after it an accepted call settles and asks nothing, whatever stands beside it', fieldsOver('built-in', onRepair).settled(filler, [accepted('r1-yield')]) === null, `${JSON.stringify(fieldsOver('built-in', onRepair).settled(filler, [accepted('r1-yield')]))} — ${ASKED}`)
  check('and a reply with no call on that repair turn asks nothing, whether another repair turn is owed or not', fieldsOver('built-in', onRepair, true).replied([said('q3', 'WORDS-ON-THE-REPAIR-TURN')], []) === null && fieldsOver('built-in', onRepair, false).replied([said('q3', 'WORDS-ON-THE-REPAIR-TURN')], []) === null, `${JSON.stringify([fieldsOver('built-in', onRepair, true).replied([said('q3', 'WORDS-ON-THE-REPAIR-TURN')], []), fieldsOver('built-in', onRepair, false).replied([said('q3', 'WORDS-ON-THE-REPAIR-TURN')], [])])} — ${ASKED}`)
  const silentEnd = said('w2', '')
  const wordless = [opening, ...reading('w1')]
  check('a wordless ending asks nothing while a repair turn is owed, and asks with no answer when none is', fieldsOver('built-in', wordless, true).replied([silentEnd], []) === null && fieldsOver('built-in', wordless, false).replied([silentEnd], []) === '', `${JSON.stringify([fieldsOver('built-in', wordless, true).replied([silentEnd], []), fieldsOver('built-in', wordless, false).replied([silentEnd], [])])} — ${ASKED}`)
  const wordlessRepair = [...wordless, silentEnd, askOf(1)]
  check('the repair turn\'s accepted call is then asked once, with the built-in outcome\'s summary', fieldsOver('built-in', wordlessRepair).settled(filler, [accepted('r1-yield')]) === 'REPAIR-TURN-SUMMARY', `${JSON.stringify(fieldsOver('built-in', wordlessRepair).settled(filler, [accepted('r1-yield')]))} — ${ASKED}`)
  check('under a caller\'s schema there is no summary: that call is asked once with no answer', fieldsOver('dispatch', wordlessRepair).settled([row('r2', { type: 'text', text: 'FILLER', citations: null }), row('r2', { type: 'tool_use', id: 'r2-yield', name: TOOL, input: { answer: 'x' } })], [accepted('r2-yield')]) === '', `${JSON.stringify(fieldsOver('dispatch', wordlessRepair).settled([row('r2', { type: 'text', text: 'FILLER', citations: null }), row('r2', { type: 'tool_use', id: 'r2-yield', name: TOOL, input: { answer: 'x' } })], [accepted('r2-yield')]))} — ${ASKED}`)
  const narrated = [opening, ...reading('s1', 'NARRATION-BEFORE-THE-TOOL'), said('s2', ''), askOf(1)]
  const narratedDone = [...narrated, ...filler, accepted('r1-yield')]
  const handedOf = (rows: Message[], meta: typeof META = META): string => finalizeCrewmateTool(rows, 'a-answer', meta).content.map(block => block.text).join('\n')
  check('narration before a tool does not count as words before the ask: the summary of the repair turn\'s call outranks it, for the asking, the end hooks and the caller', fieldsOver('built-in', narrated).settled(filler, [accepted('r1-yield')]) === 'REPAIR-TURN-SUMMARY' && answerOf(narratedDone, { source: 'built-in' }, 'claude-opus-4-6') === 'REPAIR-TURN-SUMMARY' && handedOf(narratedDone) === 'REPAIR-TURN-SUMMARY', `asked ${JSON.stringify(fieldsOver('built-in', narrated).settled(filler, [accepted('r1-yield')]))}; end hooks ${JSON.stringify(answerOf(narratedDone, { source: 'built-in' }, 'claude-opus-4-6'))}; caller ${JSON.stringify(handedOf(narratedDone))} — ${ASKED}`)
  const never = [...narrated, said('s3', ''), askOf(2)]
  check('where the repair turns end with no accepted call the last ending asks once, with the narration the caller is handed; an ending with another repair turn owed asks nothing', fieldsOver('built-in', never, false).replied([said('s4', '')], []) === 'NARRATION-BEFORE-THE-TOOL' && fieldsOver('built-in', narrated, true).replied([said('s3', '')], []) === null && handedOf([...never, said('s4', '')]) === 'NARRATION-BEFORE-THE-TOOL', `last ending ${JSON.stringify(fieldsOver('built-in', never, false).replied([said('s4', '')], []))}; first repair ending ${JSON.stringify(fieldsOver('built-in', narrated, true).replied([said('s3', '')], []))}; caller ${JSON.stringify(handedOf([...never, said('s4', '')]))} — ${ASKED}`)
  const sentOn = [...onRepair, createAttachmentMessageEarly({ type: 'queued_command', prompt: 'a board post woke the helper' } as never) as Message]
  check('once something new has sent the helper on, the words beside a call are the answer again', fieldsOver('built-in', sentOn).settled(filler, [accepted('r1-yield')]) === 'FILLER-BESIDE-THE-CALL', `${JSON.stringify(fieldsOver('built-in', sentOn).settled(filler, [accepted('r1-yield')]))} — ${ASKED}`)
  const bare = structured.settledAnswerField(undefined, 'claude-opus-4-6', { rows: () => [opening], repairOwed: () => false })
  check('a helper with no contract has no settle to decide, and its reply is asked with its words all the same', bare.settledAnswer === undefined && bare.repliedAnswer?.([said('b1', 'PLAIN-HELPER-WORDS')], []) === 'PLAIN-HELPER-WORDS', `${JSON.stringify(Object.keys(bare))}; ${JSON.stringify(bare.repliedAnswer?.([said('b1', 'PLAIN-HELPER-WORDS')], []))} — ${ASKED}`)

  console.log('\n── the answer the hooks carry is the caller\'s report, a road\'s rows left out ──')
  const CARRIED = 'answerOf in src/tools/crewmate/structuredResult.ts is reportOf\'s own choice of rows with the rows a road marked left out, joined and trimmed; a stretch that ends on a provider\'s error row keeps that row\'s words, as 1.1.2 did'
  const planRows = [opening, ...answeredBy('gemini-3-pro', [row('g5', { type: 'text', text: 'PLAN-ROAD-WORDS', citations: null }), row('g5', { type: 'tool_use', id: 'g5-yield', name: TOOL, input: outcome('PLAN-ROAD-SUMMARY') })]), accepted('g5-yield')]
  const planDone = answeredBy('gemini-3-pro', [said('g6', 'Done.')])
  const planFields = fieldsOver('built-in', planRows, false, 'gemini-3-pro')
  const planMeta = { ...META, resolvedAgentModel: 'gemini-3-pro' }
  check('the Gemini plan journey: the call does not settle, its closing reply is asked with the report and then Done., and the end hooks and the caller have the same words in the same order', planFields.settled(planRows.slice(1, 3), [planRows[3]!]) === undefined && planFields.replied(planDone, []) === 'PLAN-ROAD-WORDS\nDone.' && answerOf([...planRows, ...planDone], { source: 'built-in' }, 'gemini-3-pro') === 'PLAN-ROAD-WORDS\nDone.' && handedOf([...planRows, ...planDone], planMeta) === 'PLAN-ROAD-WORDS\nDone.', `settle ${JSON.stringify(planFields.settled(planRows.slice(1, 3), [planRows[3]!]))}; asked ${JSON.stringify(planFields.replied(planDone, []))}; end hooks ${JSON.stringify(answerOf([...planRows, ...planDone], { source: 'built-in' }, 'gemini-3-pro'))}; caller ${JSON.stringify(handedOf([...planRows, ...planDone], planMeta))} — ${CARRIED}`)
  const record = createAttachmentMessageEarly({ type: 'bound_prefix' } as never) as Message
  const halves = [said('h1', 'PART-ONE', 'tool_use'), said('h1', 'PART-TWO')]
  check('a first response split by a record row: the asking carries both parts whether the runner has taken the rows yet or not, and so do the end hooks', fieldsOver('built-in', [opening, halves[0]!, record, halves[1]!]).replied(halves, []) === 'PART-ONE\nPART-TWO' && fieldsOver('built-in', [opening]).replied(halves, []) === 'PART-ONE\nPART-TWO' && answerOf([opening, halves[0]!, record, halves[1]!], undefined, 'claude-opus-4-6') === 'PART-ONE\nPART-TWO', `taken ${JSON.stringify(fieldsOver('built-in', [opening, halves[0]!, record, halves[1]!]).replied(halves, []))}; not yet ${JSON.stringify(fieldsOver('built-in', [opening]).replied(halves, []))}; end hooks ${JSON.stringify(answerOf([opening, halves[0]!, record, halves[1]!], undefined, 'claude-opus-4-6'))} — ${CARRIED}`)
  const padded = said('t1', '\n  PADDED-REPORT  \n')
  check('the answer is trimmed, as 1.1.2\'s was', fieldsOver('built-in', [opening]).replied([padded], []) === 'PADDED-REPORT' && answerOf([opening, padded], { source: 'built-in' }, 'claude-opus-4-6') === 'PADDED-REPORT', `${JSON.stringify([fieldsOver('built-in', [opening]).replied([padded], []), answerOf([opening, padded], { source: 'built-in' }, 'claude-opus-4-6')])} — ${CARRIED}`)
  const noted = note('n9')
  Object.assign((noted as { message: Record<string, unknown> }).message, { stop_reason: 'end_turn' })
  const afterNarration = [opening, ...reading('n8', 'NARRATION-BEFORE-THE-NOTE')]
  check('a reply that is only a road\'s note: turn.answer is still asked, with no answer, and the end hooks have none, though the same stretch narrated earlier; the caller keeps the note', fieldsOver('built-in', afterNarration).replied([noted], []) === '' && answerOf([...afterNarration, noted], { source: 'built-in' }, 'claude-opus-4-6') === '' && handedOf([...afterNarration, noted]).startsWith('Groq model list unavailable'), `asked ${JSON.stringify(fieldsOver('built-in', afterNarration).replied([noted], []))}; end hooks ${JSON.stringify(answerOf([...afterNarration, noted], { source: 'built-in' }, 'claude-opus-4-6'))}; caller ${JSON.stringify(handedOf([...afterNarration, noted]))} — ${CARRIED}`)
  const notedRepair = [...afterNarration, noted, askOf(1)]
  const notedDone = [...notedRepair, ...filler, accepted('r1-yield')]
  check('a response before the ask that held only a road\'s note held no words of the helper: its ending asks nothing while a repair turn is owed, the repair turn\'s call is asked once with the summary, and the caller and the end hooks have the summary', fieldsOver('built-in', afterNarration, true).replied([noted], []) === null && fieldsOver('built-in', notedRepair).settled(filler, [accepted('r1-yield')]) === 'REPAIR-TURN-SUMMARY' && answerOf(notedDone, { source: 'built-in' }, 'claude-opus-4-6') === 'REPAIR-TURN-SUMMARY' && handedOf(notedDone) === 'REPAIR-TURN-SUMMARY', `first ending ${JSON.stringify(fieldsOver('built-in', afterNarration, true).replied([noted], []))}; asked ${JSON.stringify(fieldsOver('built-in', notedRepair).settled(filler, [accepted('r1-yield')]))}; end hooks ${JSON.stringify(answerOf(notedDone, { source: 'built-in' }, 'claude-opus-4-6'))}; caller ${JSON.stringify(handedOf(notedDone))} — ${CARRIED}`)
  const ERROR_WORDS = 'API Error (429): Anthropic says: the provider refused'
  const failed = createAssistantAPIErrorMessageEarly({ content: `  ${ERROR_WORDS}\n` }) as Message
  check('a stretch that ends on a provider\'s error row keeps that row\'s words, trimmed, with narration before it or none', answerOf([...afterNarration, failed], { source: 'built-in' }, 'claude-opus-4-6', false) === ERROR_WORDS && answerOf([opening, failed], undefined, 'claude-opus-4-6', false) === ERROR_WORDS, `${JSON.stringify([answerOf([...afterNarration, failed], { source: 'built-in' }, 'claude-opus-4-6', false), answerOf([opening, failed], undefined, 'claude-opus-4-6', false)])} — ${CARRIED}`)
  check('an error row inside a repair turn moves nothing: the report before the ask stands', answerOf([...onRepair, failed], { source: 'built-in' }, 'claude-opus-4-6', true) === 'REPORT-BEFORE-THE-ASK', `${JSON.stringify(answerOf([...onRepair, failed], { source: 'built-in' }, 'claude-opus-4-6', true))} — ${CARRIED}`)

  console.log('\n── a repair turn hides the report only inside its own run ──')
  const { createAttachmentMessage } = await import('../../src/engine/attachments/attachments.ts')
  const SEGMENT = 'withoutRepairTurns in src/tools/crewmate/structuredResult.ts must cut only inside the latest run: a new message (an operator row with words, or a queued_command attachment) starts a run'
  const plain = (id: string, text: string): Message => {
    const message = row(id, { type: 'text', text, citations: null })
    Object.assign((message as { message: Record<string, unknown> }).message, { stop_reason: 'end_turn' })
    return message
  }
  const repairAsk = createUserMessage({ content: `${TOOL} repair 1 of 2: your reply ended without a ${TOOL} call. Call ${TOOL} now with the result of the work above. Your report stands as written; do not repeat it.`, isMeta: true }) as Message
  const earlier = [createUserMessage({ content: 'brief' }) as Message, plain('r1', 'REPORT-BEFORE-THE-REPAIR'), repairAsk, row('r2', { type: 'tool_use', id: 'r2-yield', name: TOOL, input: outcome('REPAIRED-SUMMARY') }), accepted('r2-yield')]
  const reportOf = (rows: Message[]): string => finalizeCrewmateTool(rows, 'a-segment', META).content.map(block => block.text).join('\n')
  check('the run the repair ask belongs to reports what was written before the ask', reportOf(earlier) === 'REPORT-BEFORE-THE-REPAIR', `${JSON.stringify(reportOf(earlier))} — ${SEGMENT}`)
  const woken = [...earlier, createAttachmentMessage({ type: 'queued_command', prompt: 'a board post woke the helper' } as never) as Message, plain('r3', 'REPLY-AFTER-THE-WAKE')]
  check('a later run woken by a queued message reports its own reply, not the report from before the old repair', reportOf(woken) === 'REPLY-AFTER-THE-WAKE', `${JSON.stringify(reportOf(woken))} — ${SEGMENT}`)
  const resumed = [...earlier, createUserMessage({ content: 'one more thing' }) as Message, plain('r4', 'REPLY-AFTER-THE-RESUME')]
  check('a later run started by a new message reports its own reply', reportOf(resumed) === 'REPLY-AFTER-THE-RESUME', `${JSON.stringify(reportOf(resumed))} — ${SEGMENT}`)
  const RULE = 'a repair turn changes the outcome and never the report: withoutRepairTurns in src/tools/crewmate/structuredResult.ts ends a repair turn only where something new sends the helper on (a queued_command row, an operator row with words, a turn.answer hook\'s block), and reportOf there says what the report is, with the accepted outcome\'s summary for a run that wrote nothing before the ask'
  const refusedCall = (id: string): Message => createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Output does not match the required schema: /outcome: must be equal to one of the allowed values' }] as never }) as Message
  const brief = createUserMessage({ content: 'brief' }) as Message
  const correctedRows = [brief, plain('j1', 'REPORT-BEFORE-THE-ASK'), repairAsk, row('j2', { type: 'tool_use', id: 'j2-bad', name: TOOL, input: { ...outcome('first try'), outcome: 'finished' } }), refusedCall('j2-bad'), row('j3', { type: 'text', text: 'CORRECTED-AFTER-THE-REFUSAL', citations: null }), row('j3', { type: 'tool_use', id: 'j3-yield', name: TOOL, input: outcome('CORRECTED-SUMMARY') }), accepted('j3-yield')]
  check('a refused call, then words and an accepted call in one repair turn: the report is what was written before the ask', reportOf(correctedRows) === 'REPORT-BEFORE-THE-ASK', `${JSON.stringify(reportOf(correctedRows))} — ${RULE}`)
  const closingRows = [brief, plain('k1', 'REPORT-BEFORE-THE-ASK'), repairAsk, row('k2', { type: 'tool_use', id: 'k2-yield', name: TOOL, input: outcome('CLOSING-SUMMARY') }), accepted('k2-yield'), plain('k3', 'Done.')]
  check('an accepted call and then a closing reply in a repair turn (the Gemini plan road): still that report', reportOf(closingRows) === 'REPORT-BEFORE-THE-ASK', `${JSON.stringify(reportOf(closingRows))} — ${RULE}`)
  const wordlessRows = [brief, row('w1', { type: 'tool_use', id: 'w1-read', name: 'Read', input: { file_path: 'README.md' } }), accepted('w1-read'), plain('w2', ''), repairAsk, row('w3', { type: 'tool_use', id: 'w3-yield', name: TOOL, input: outcome('WORDLESS-SUMMARY') }), accepted('w3-yield')]
  check('a run whose turns before the ask wrote nothing reports the accepted outcome\'s summary', reportOf(wordlessRows) === 'WORDLESS-SUMMARY', `${JSON.stringify(reportOf(wordlessRows))} — ${RULE}`)
  const blockedRows = [...wordlessRows, createAttachmentMessage({ type: 'hook', outcome: 'block', event: 'turn.answer', name: 'answer gate', words: 'say what you did' } as never) as Message, createUserMessage({ content: 'say what you did', isMeta: true }) as Message, plain('w4', 'REPORT-AFTER-THE-BLOCK')]
  check('a hook\'s block sends the helper on: the reply after it is the report', reportOf(blockedRows) === 'REPORT-AFTER-THE-BLOCK', `${JSON.stringify(reportOf(blockedRows))} — ${RULE}`)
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
  const mainSession: Message[] = [
    createUserMessage({ content: 'an earlier prompt of the operator' }) as Message,
    createAssistantMessage({ content: [{ type: 'text', text: 'running it', citations: null }, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'true' } }] as never }) as Message,
    createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ran' }] as never }) as Message,
    createUserMessage({ content: 'A-PROMPT-TYPED-AFTER-THE-ROUND-ENDED-THERE' }) as Message,
  ]
  const typed = splitCarriedOperatorTail(mainSession)
  check('in a main session too, the one prompt typed after a tool round that ended there (a hook stop, a loop stop, a turn limit) is carried round a fold, where 1.1.2 folded it', typed.carry.length === 1 && JSON.stringify(typed.carry[0]).includes('A-PROMPT-TYPED-AFTER-THE-ROUND-ENDED-THERE') && typed.head.length === 3 && JSON.stringify(typed.head.at(-1)).includes('"tool_use_id":"b1"'), `head ${typed.head.length} row(s), carry ${typed.carry.length} row(s) — splitCarriedOperatorTail in src/engine/compaction/overflowRecovery.ts: this is one of the three blessed differences with no settle asked`)
  const typedTwice = splitCarriedOperatorTail([...mainSession, createUserMessage({ content: 'a second prompt' }) as Message])
  check('two prompts after the round are not one operator turn: nothing is carried, as on 1.1.2', typedTwice.carry.length === 0 && typedTwice.head.length === 5, `head ${typedTwice.head.length}, carry ${typedTwice.carry.length}`)
}

console.log('\n── the mode a contract takes ──')
{
  const { resolveStructuredContract } = await import('../../src/tools/structured-output/contract.ts')
  const A = { type: 'object', properties: { a: { type: 'string' } } }
  const B = { type: 'object', properties: { b: { type: 'string' } } }
  const PRECEDENCE = 'resolveStructuredContract in src/tools/structured-output/contract.ts: a caller\'s output_schema takes the caller\'s schema_mode or strict; a definition\'s schemaMode qualifies the definition\'s schema and the built-in outcome'
  const overDefinition = resolveStructuredContract({ output_schema: B }, { outputSchema: A, schemaMode: 'permissive' })
  check('a caller\'s schema is strict unless the caller says otherwise, whatever the definition\'s mode', overDefinition.source === 'dispatch' && overDefinition.schema === B && overDefinition.mode === 'strict', `${JSON.stringify({ source: overDefinition.source, mode: overDefinition.mode })} — ${PRECEDENCE}`)
  check('the caller\'s own mode decides for the caller\'s schema', resolveStructuredContract({ output_schema: B, schema_mode: 'permissive' }, { schemaMode: 'strict' }).mode === 'permissive', PRECEDENCE)
  const ofDefinition = resolveStructuredContract({}, { outputSchema: A, schemaMode: 'permissive' })
  const builtInStrict = resolveStructuredContract({}, { schemaMode: 'strict' })
  check('a definition\'s mode qualifies its own schema and the built-in outcome, and the defaults stand', ofDefinition.source === 'agent-definition' && ofDefinition.mode === 'permissive' && builtInStrict.source === 'built-in' && builtInStrict.mode === 'strict' && resolveStructuredContract({}, {}).mode === 'permissive' && resolveStructuredContract({}, { outputSchema: A }).mode === 'strict', `${JSON.stringify([ofDefinition.mode, builtInStrict.mode, resolveStructuredContract({}, {}).mode, resolveStructuredContract({}, { outputSchema: A }).mode])} — ${PRECEDENCE}`)
}

console.log('\n── a default helper\'s outcome is drawn as 1.1.2 drew its close note ──')
{
  const NOTE = 'the rows a view draws for a helper bound to the built-in outcome pass through closeNoteRowsOf in src/crew/crewmates/crewmateTranscriptReader.ts: the crew view in src/screen/tasks/useCrewmateTranscript.ts by the sidecar beside the transcript (outcomeDrawingBeside), the caller\'s rows in src/tools/crewmate/rows.tsx by the drawing on the progress row (src/tools/crewmate/foregroundExecution.tsx writes it); outcomeDrawingOf decides both. Where 1.1.2 drew a close note an accepted outcome call becomes the text savedCloseNoteOf writes in src/screen/messages/savedCloseNote.ts, which the reader beside it draws; where it drew none the call leaves the rows and nothing joins. The tallies leave that call out: countsAsToolUse in src/engine/tasks/local-agent/crewmateTask.tsx, read by the tracker there and by countToolUses in src/tools/crewmate/crewmateLifecycle.ts. The recording of 1.1.2 is scripts/crew-contracts/fixtures/close-note-1.1.2.json, drawn by scripts/crew-contracts/close-note-drawings.ts'
  type Drawing = { lines: string[]; ink: string[]; inks?: string[]; rawCallPainted?: boolean; rawCallHanded?: boolean[]; noteLanded?: boolean }
  type Given = { summary: string; unresolved: string[]; recommendedNextAction: string; checks: string[] }
  type Drawn = { places: Record<string, Drawing>; tallies: Record<string, { tracker: number; launch: number }>; given?: Record<string, Given>; walks?: { running: number; transcript: number; settled: number } }
  const GONE = 'crew view, task row gone'
  const TOLD = 'caller\'s rows, transcript mode'
  const STANDING = 'crew view, task row standing'
  const WATCHED = 'crew view, the call lands while it is watched'
  const REENTERED = 'crew view, entered again with the run still on its task row'
  const PLACES = [GONE, STANDING, 'task view', 'caller\'s rows, running', TOLD]
  const PROSE = 'The README opens with the heading Fixture.'
  const CLOSE = 'close note — The heading is Fixture.'
  const recorded = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'close-note-1.1.2.json'), 'utf8')) as Drawn
  const out = join(proofHome, 'close-note-drawn.json')
  mkdirSync(join(proofHome, 'close-note-home'), { recursive: true })
  const made = spawnSync(process.execPath, [join(import.meta.dir, 'close-note-drawings.ts'), ROOT, out], { encoding: 'utf8', env: { ...process.env, MERCURY_CONFIG_DIR: join(proofHome, 'close-note-home') }, timeout: 200_000 })
  const drawn = (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { places: {}, tallies: {} }) as Drawn
  const at = (variant: string, place: string): Drawing | undefined => drawn.places[`${variant} · ${place}`]
  const was = (variant: string, place: string): Drawing | undefined => recorded.places[`${variant} · ${place}`]
  const linesOf = (variant: string, place: string): string[] => at(variant, place)?.lines ?? []
  const same = (then: Drawing | undefined, now: Drawing | undefined): boolean => then !== undefined && now !== undefined && then.lines.join('\n') === now.lines.join('\n') && then.ink.join('\n') === now.ink.join('\n')
  const apart = (then: Drawing | undefined, now: Drawing | undefined): string => {
    if (then === undefined || now === undefined) return 'not drawn'
    for (let line = 0; line < Math.max(then.lines.length, now.lines.length); line++) {
      if (then.lines[line] !== now.lines[line]) return `line ${line + 1}: 1.1.2 drew |${then.lines[line] ?? '(no line)'}|, now |${now.lines[line] ?? '(no line)'}|`
      if (then.ink[line] !== now.ink[line]) return `line ${line + 1} |${now.lines[line]}| is inked ${now.ink[line]}, 1.1.2 inked it ${then.ink[line]}`
    }
    return 'the same'
  }
  const where = (lines: string[], words: string): number => lines.findIndex(line => line.includes(words))
  check('the drawing helper drew every place', made.status === 0 && Object.keys(recorded.places).every(key => drawn.places[key] !== undefined), `exit ${made.status}: ${String(made.stderr ?? '').slice(-500)} — scripts/crew-contracts/close-note-drawings.ts`)

  const moved = Object.keys(recorded.places).filter(key => !same(recorded.places[key], drawn.places[key]))
  check('a transcript a 1.1.2 helper saved and a helper held to a caller\'s schema draw as 1.1.2 drew them, cell for cell and ink for ink', moved.length === 0, `${moved.length} of ${Object.keys(recorded.places).length} drawings moved, first ${moved[0]}: ${apart(recorded.places[moved[0] ?? ''], drawn.places[moved[0] ?? ''])} — ${NOTE}`)
  for (const place of PLACES) {
    const off = ([['outcome', 'envelope'], ['outcome-alone', 'envelope-alone']] as const).filter(([now, then]) => !same(was(then, place), at(now, place)) || JSON.stringify(at(now, place)?.inks) !== JSON.stringify(at(then, place)?.inks))
    check(`a default helper in the ${place}: its outcome is drawn as 1.1.2 drew the close note, with words beside the call and with none`, off.length === 0, `${off.map(([now, then]) => `${now}: ${apart(was(then, place), at(now, place))}`).join(' | ')} — ${NOTE}`)
  }
  check('a call that lands while its helper is watched: the prose the view has painted gains its note inside the wait, and no frame holds the raw call', same(was('envelope', STANDING), at('outcome', WATCHED)) && at('outcome', WATCHED)?.rawCallPainted === false && at('outcome', WATCHED)?.noteLanded === true, `${apart(was('envelope', STANDING), at('outcome', WATCHED))}; the raw call was painted: ${at('outcome', WATCHED)?.rawCallPainted}; the note landed inside the helper's wait: ${at('outcome', WATCHED)?.noteLanded} — the list keeps a row it has drawn while its uuid stands (areMessagePropsEqual in src/screen/messages/Message.tsx), so a row that gains a note takes a derived uuid in closeNoteRowsOf — ${NOTE}`)
  check('a view entered again while the task row still holds the run: the rows it holds and the rows on disk draw one note, and no frame holds the raw call', same(was('envelope', STANDING), at('outcome', REENTERED)) && at('outcome', REENTERED)?.rawCallPainted === false && at('outcome', REENTERED)?.noteLanded === true, `${apart(was('envelope', STANDING), at('outcome', REENTERED))}; the raw call was painted: ${at('outcome', REENTERED)?.rawCallPainted}; the note landed inside the helper's wait: ${at('outcome', REENTERED)?.noteLanded} — the projection runs over the merged rows in src/screen/tasks/useCrewmateTranscript.ts — ${NOTE}`)
  for (const [now, then, who] of [['scout-outcome', 'scout', 'a scout, which 1.1.2 asked for no close note'], ['outcome-receipts-off', 'plain', 'a helper in a session with MERCURY_CHANGE_RECEIPTS=0, where 1.1.2 asked no helper for one']] as const) {
    const off = PLACES.filter(place => !same(was(then, place), at(now, place)) || JSON.stringify(at(now, place)?.inks) !== JSON.stringify(at(then, place)?.inks))
    check(`${who}: its accepted outcome draws nothing, in all five places, and its tool uses are the number 1.1.2 counted`, off.length === 0 && JSON.stringify(drawn.tallies[now]) === JSON.stringify(recorded.tallies[then]), `${off.map(place => `${place}: ${apart(was(then, place), at(now, place))}`).join(' | ')}; counted ${JSON.stringify(drawn.tallies[now])}, 1.1.2 ${JSON.stringify(recorded.tallies[then])} — 1.1.2 wrote a close note only where it asked for one (src/tools/crewmate/crewmateDoctrine.ts at 9e1c981560: not a one-shot built-in, and change receipts on), so outcomeDrawingOf in src/crew/crewmates/crewmateTranscriptReader.ts says note or nothing by those two facts — ${NOTE}`)
  }
  for (const [now, then, who] of [['scout-silent', 'scout', 'a scout whose accepted call stands with no prose'], ['silent-receipts-off', 'plain', 'a helper with change receipts off whose accepted call stands with no prose']] as const) {
    const off = PLACES.filter(place => !same(was(then, place), at(now, place)) || JSON.stringify(at(now, place)?.inks) !== JSON.stringify(at(then, place)?.inks))
    check(`${who}: the summary is drawn as its prose, in plain ink, in all five places, as 1.1.2 drew the prose such a helper always had`, off.length === 0 && JSON.stringify(drawn.tallies[now]) === JSON.stringify(recorded.tallies[then]), `${off.map(place => `${place}: ${apart(was(then, place), at(now, place))}`).join(' | ')}; counted ${JSON.stringify(drawn.tallies[now])}, 1.1.2 ${JSON.stringify(recorded.tallies[then])} — where an accepted outcome draws nothing and its response holds no prose, closeNoteRowsOf in src/crew/crewmates/crewmateTranscriptReader.ts puts the summary where the call stood, as a plain text block — ${NOTE}`)
  }
  for (const [now, then, who] of [['launched-with-receipts', 'envelope', 'a helper launched with change receipts on and viewed with them off'], ['launched-without-receipts', 'plain', 'a helper launched with change receipts off and viewed with them on']] as const) {
    const off = PLACES.filter(place => !same(was(then, place), at(now, place)) || JSON.stringify(at(now, place)?.inks) !== JSON.stringify(at(then, place)?.inks))
    check(`${who}: its outcome draws what its launch decided, in all five places`, off.length === 0, `${off.map(place => `${place}: ${apart(was(then, place), at(now, place))}`).join(' | ')} — the launch decides what an outcome draws, once, and writes it as draws beside the contract's source in the sidecar (structuredOutputSpecOf in src/tools/crewmate/call/call.ts); outcomeDrawingBeside in src/crew/crewmates/crewmateTranscriptReader.ts reads it for the crew view and the caller's rows carry the same word on their progress rows (src/tools/crewmate/foregroundExecution.tsx); a sidecar without it falls to the viewer's rule — ${NOTE}`)
  }
  const handedOn = (place: string): boolean[] => at('outcome', place)?.rawCallHanded ?? []
  check('and what a view is handed never holds the raw call, from its first render on, before any read of the transcript has landed', handedOn(REENTERED).length > 0 && handedOn(WATCHED).length > 0 && ![...handedOn(REENTERED), ...handedOn(WATCHED)].includes(true), `entered again, render by render: ${JSON.stringify(handedOn(REENTERED))}; watched: ${JSON.stringify(handedOn(WATCHED))} — the rows on the task row are drawn before the first read lands, so useCrewmateTranscript in src/screen/tasks/useCrewmateTranscript.ts reads the sidecar beside the transcript (outcomeDrawingBeside) where it first holds live rows — ${NOTE}`)

  check('one render of a helper\'s rows walks them through the projection once: the running rows once, the result row in transcript mode once, and a settled result row not at all', JSON.stringify(drawn.walks ?? null) === JSON.stringify({ running: 1, transcript: 1, settled: 0 }), `reads of one row's data in a render: ${JSON.stringify(drawn.walks ?? null)} — renderToolUseProgressMessage and renderToolResultMessage in src/tools/crewmate/rows.tsx project a helper's rows once (messagesOf) and take the display rows and the hidden count from that list; a result row outside transcript mode draws none of them`)
  const tally = (name: string): string => JSON.stringify(drawn.tallies[name])
  const counted = JSON.stringify(recorded.tallies.envelope)
  check('a default helper\'s outcome call is no tool use: the tracker the rail and the task view read and the count the caller is handed say the one number 1.1.2 said, after a refused call too', ['outcome', 'outcome-alone', 'repaired', 'outcome-25'].every(name => tally(name) === counted), `1.1.2 counted ${counted}; now ${['outcome', 'outcome-alone', 'repaired', 'outcome-25'].map(name => `${name} ${tally(name)}`).join(', ')} — ${NOTE}`)
  check('a helper held to a caller\'s schema counts its call as 1.1.2 did, whatever keys that schema carries', tally('schema') === JSON.stringify(recorded.tallies.schema) && tally('six-keys-of-a-caller') === JSON.stringify(recorded.tallies.schema), `1.1.2 counted ${JSON.stringify(recorded.tallies.schema)}; now schema ${tally('schema')}, six keys ${tally('six-keys-of-a-caller')} — ${NOTE}`)

  const repaired = at('repaired', GONE)
  const mended = repaired?.lines ?? []
  const [said, refused, error, note] = [PROSE, 'StructuredOutput outcome: "finished"', 'Output does not match the required schema', `${CLOSE} · 1 finding · no checks named`].map(words => where(mended, words)) as [number, number, number, number]
  check('a repaired run in the crew view: the refused call stands as a failed tool row with its error, and the accepted call under it is the close note in the ink of the time stamps, never a raw row', said >= 0 && said < refused && refused < error && error < note && !mended.some(line => line.includes('outcome: "done"')) && repaired!.ink[note]![mended[note]!.indexOf('close note')] === repaired!.ink[0]![0], `${mended.join(' / ').slice(0, 700)} — ${NOTE}`)
  const told = linesOf('repaired', TOLD)
  check('and in the caller\'s rows: the refused call is drawn, the accepted one is the note\'s words where 1.1.2 drew an envelope\'s, and the run is done in 1 tool use', where(told, 'outcome: "finished"') >= 0 && !told.some(line => line.includes('outcome: "done"')) && where(told, '{"summary":"The heading is Fixture."') > where(told, 'outcome: "finished"') && where(told, 'Done (1 tool use') >= 0, `${told.join(' / ').slice(0, 700)} — ${NOTE}`)

  const many = linesOf('outcome-25', GONE)
  check('an outcome with 25 findings draws a close note that says 25 findings', where(many, `${CLOSE} · 25 findings · no checks named`) === where(many, PROSE) + 1 && where(many, PROSE) >= 0 && !many.some(line => /unreadable|StructuredOutput/.test(line)), `${many.join(' / ').slice(0, 600)} — ${NOTE}`)
  const long = linesOf('outcome-long', GONE)
  const given = drawn.given?.['outcome-long']
  const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text)
  const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
  const from = where(long, 'close note —')
  const until = long.findIndex((line, n) => n > from && line === '')
  const longNote = from < 0 ? '(no close note drawn)' : flat(long.slice(from, until < 0 ? undefined : until).join(' '))
  const longWanted = given === undefined ? '(the helper gave no outcome)' : flat(`close note — ${cut(given.summary, 2000)} · 1 finding · 1 unresolved: ${cut(given.unresolved[0]!, 500)} · next: ${cut(given.recommendedNextAction, 500)} · checks: ${cut(given.checks[0]!, 200)}`)
  check('a summary past 2000 characters is drawn cut there with … to say so, and so are an entry past 500 and a check past 200; the counts stay the outcome\'s own', given !== undefined && given.summary.length > 2000 && longNote === longWanted, `drawn ${longNote.length} characters ending |${longNote.slice(-120)}|, wanted ${longWanted.length} ending |${longWanted.slice(-120)}|; the summary ends |${longNote.slice(1990, 2030)}| where |${longWanted.slice(1990, 2030)}| is wanted — ${NOTE}`)
  check('an unmarked envelope with 21 entries draws as 1.1.2 drew it: unreadable', same(was('envelope-21', GONE), at('envelope-21', GONE)) && where(linesOf('envelope-21', GONE), 'close note (unreadable)') >= 0, `${apart(was('envelope-21', GONE), at('envelope-21', GONE))} — the bounds of text a 1.1.2 helper wrote do not move (savedCloseNoteIn in src/screen/messages/savedCloseNote.ts)`)
  const six = linesOf('six-keys-of-a-caller', GONE)
  check('the contract\'s source decides and never the shape: a caller\'s schema that carries the six keys keeps its call row', where(six, 'StructuredOutput outcome: "done"') >= 0 && !six.some(line => line.includes('close note')), `${six.join(' / ').slice(0, 500)} — ${NOTE}`)
  const typed = linesOf('typed-mark', GONE)
  check('the marked opening typed in a helper\'s own prose can only draw a note: its prose, then the note under it', where(typed, PROSE) >= 0 && where(typed, `${CLOSE} · 25 findings · no checks named`) === where(typed, PROSE) + 1 && !typed.join('\n').includes('mercury-envelope'), `${typed.join(' / ').slice(0, 500)} — savedCloseNoteIn in src/screen/messages/savedCloseNote.ts`)

  type NoteGiven = { summary: string; findings: string[]; unresolved: string[]; recommendedNextAction: string; checks: string[] }
  type Read = { declared: Record<string, unknown> | null; malformedRaw: string | null; prose: string }
  const noteFile = (await import('../../src/screen/messages/savedCloseNote.ts')) as { savedCloseNoteIn(text: string): Read; savedCloseNoteOf?: (note: NoteGiven) => string }
  const readerFile = (await import('../../src/crew/crewmates/crewmateTranscriptReader.ts')) as { closeNoteRowsOf?: (rows: readonly unknown[], drawing: string | undefined) => unknown[]; outcomeDrawingOf?: (source: string | undefined, agentType: string | undefined) => string | undefined }
  const write = noteFile.savedCloseNoteOf
  const project = readerFile.closeNoteRowsOf
  check('the note\'s writer stands beside its reader and the projection in the transcript reader', typeof write === 'function' && typeof project === 'function', `savedCloseNoteOf is ${typeof write}, closeNoteRowsOf is ${typeof project} — ${NOTE}`)
  if (typeof write === 'function' && typeof project === 'function') {
    const WRITER = 'savedCloseNoteOf in src/screen/messages/savedCloseNote.ts cuts every string to the form\'s limit with … and keeps the tag\'s own words out of the JSON, so that what it writes always reads back; its marked opening lifts the three list maxima for the reader and nothing else'
    const small: NoteGiven = { summary: 's', findings: [], unresolved: [], recommendedNextAction: '', checks: [] }
    const opening = write(small).slice(0, write(small).indexOf('{'))
    const closing = write(small).slice(write(small).lastIndexOf('}') + 1)
    const plain = opening.replace(/ [a-z]+>$/, '>')
    const hard: NoteGiven = { summary: `it ends ${closing} and opens ${plain} and ${opening} inside`, findings: Array.from({ length: 30 }, (_, n) => `finding ${n + 1}`), unresolved: ['x'.repeat(501)], recommendedNextAction: 'y'.repeat(500), checks: ['z'.repeat(201)] }
    const back = noteFile.savedCloseNoteIn(`PROSE-BEFORE\n\n${write(hard)}`)
    check('what the writer writes always reads back: 30 findings, the tag\'s own words inside a string, an entry of 501 cut to 499 and …, a check of 201 cut to 199 and …, an action of 500 whole', back.malformedRaw === null && back.prose === 'PROSE-BEFORE' && JSON.stringify(back.declared) === JSON.stringify({ ...hard, unresolved: [`${'x'.repeat(499)}…`], checks: [`${'z'.repeat(199)}…`] }), `${JSON.stringify(back).slice(0, 500)} — ${WRITER}`)
    const unmarked = (note: Record<string, unknown>): Read => noteFile.savedCloseNoteIn(`${plain}${JSON.stringify(note)}${closing}`)
    const marked = (note: Record<string, unknown>): Read => noteFile.savedCloseNoteIn(`${opening}${JSON.stringify(note)}${closing}`)
    const entries = (count: number): string[] => Array.from({ length: count }, (_, n) => `entry ${n + 1}`)
    check('text a 1.1.2 helper wrote keeps every bound: 20 entries read, 21 do not', unmarked({ ...small, findings: entries(20) }).declared !== null && unmarked({ ...small, findings: entries(21) }).declared === null && unmarked({ ...small, findings: entries(21) }).malformedRaw !== null && unmarked({ ...small, checks: entries(21) }).declared === null, WRITER)
    check('the marked opening lifts the list maxima and nothing else: 21 entries read; a key the form does not have, a summary of 2001, an entry of 501 and a check of 201 do not', marked({ ...small, findings: entries(21), unresolved: entries(21), checks: entries(21) }).declared !== null && [{ ...small, outcome: 'done' }, { ...small, summary: 's'.repeat(2001) }, { ...small, findings: ['f'.repeat(501)] }, { ...small, checks: ['c'.repeat(201)] }, { ...small, recommendedNextAction: 'n'.repeat(501) }].every(note => marked(note).declared === null && marked(note).malformedRaw !== null), WRITER)

    const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
    const reply = (id: string, block: unknown): unknown => {
      const message = createAssistantMessage({ content: [block] as never })
      Object.assign((message as { message: Record<string, unknown> }).message, { id })
      return message
    }
    const answer = (id: string, content: string, refused = false): unknown => createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content, ...(refused ? { is_error: true } : {}) }] as never })
    const blocksIn = (row: unknown): Array<{ type?: string; text?: string; name?: string }> => {
      const content = (row as { message?: { content?: unknown } }).message?.content
      return Array.isArray(content) ? content : []
    }
    const textsOf = (rows: unknown[]): string[] => rows.flatMap(blocksIn).map(block => (block.type === 'text' ? String(block.text) : `${block.type}${block.name === undefined ? '' : ` ${block.name}`}`))
    const run = [createUserMessage({ content: 'brief' }), reply('p1', { type: 'text', text: 'THE-REPORT', citations: null }), reply('p1', { type: 'tool_use', id: 'y1', name: TOOL, input: outcome('THE-SUMMARY') }), answer('y1', 'Structured output provided successfully')]
    const PROJECTION = 'closeNoteRowsOf in src/crew/crewmates/crewmateTranscriptReader.ts'
    const decide = readerFile.outcomeDrawingOf ?? (() => 'absent')
    const receipts = process.env.MERCURY_CHANGE_RECEIPTS
    delete process.env.MERCURY_CHANGE_RECEIPTS
    const decided = [decide('dispatch', 'mercury-crew'), decide('agent-definition', 'mercury-crew'), decide(undefined, 'mercury-crew'), decide('built-in', 'mercury-crew'), decide('built-in', 'an-agent-file'), decide('built-in', 'mercury-scout')]
    process.env.MERCURY_CHANGE_RECEIPTS = '0'
    decided.push(decide('built-in', 'mercury-crew'), decide('dispatch', 'mercury-crew'))
    if (receipts === undefined) delete process.env.MERCURY_CHANGE_RECEIPTS
    else process.env.MERCURY_CHANGE_RECEIPTS = receipts
    check('what an accepted outcome draws is decided by the contract\'s source, the agent\'s type and the receipts switch, never by the call\'s shape: nothing to project under a caller\'s schema, a definition\'s or no contract; a note for a built-in helper; nothing for a scout and with change receipts off', JSON.stringify(decided) === JSON.stringify([undefined, undefined, undefined, 'note', 'note', 'nothing', 'nothing', undefined]), `${JSON.stringify(decided.map(kind => kind ?? null))} — outcomeDrawingOf in src/crew/crewmates/crewmateTranscriptReader.ts`)
    check('with nothing to project the projection hands back the rows it was given', project(run, undefined) === run, PROJECTION)
    const quiet = project(run, 'nothing')
    check('where 1.1.2 drew no note an accepted call and its result leave the rows and nothing joins: the response\'s words stand as the row they were', quiet.length === 2 && quiet[0] === run[0] && quiet[1] === run[1] && textsOf(quiet).join('|') === 'THE-REPORT', `${JSON.stringify(textsOf(quiet))} — ${PROJECTION}`)
    const projected = project(run, 'note')
    check('an accepted call and its result leave the rows and the note joins the words of that response', projected.length === 2 && textsOf(projected).length === 1 && textsOf(projected)[0]!.startsWith('THE-REPORT\n\n') && noteFile.savedCloseNoteIn(textsOf(projected)[0]!).declared?.summary === 'THE-SUMMARY' && textsOf(run).join('|') === 'THE-REPORT|tool_use StructuredOutput|tool_result', `${JSON.stringify(textsOf(projected)).slice(0, 400)}; the rows given read ${JSON.stringify(textsOf(run))} — ${PROJECTION}`)
    const uuidOf = (row: unknown): unknown => (row as { uuid?: unknown }).uuid
    check('the row that gains the note takes a new uuid, the same one every time, and every other row keeps its own', uuidOf(projected[1]) !== uuidOf(run[1]) && typeof uuidOf(projected[1]) === 'string' && uuidOf(project(run, 'note')[1]) === uuidOf(projected[1]) && projected[0] === run[0], `${String(uuidOf(run[1]))} -> ${String(uuidOf(projected[1]))} — ${PROJECTION}`)
    const waiting = project(run.slice(0, 3), 'note')
    check('a call whose result has not landed is drawn as nothing, neither a raw row nor a note', waiting.length === 2 && textsOf(waiting).join('|') === 'THE-REPORT', `${JSON.stringify(textsOf(waiting))} — ${PROJECTION}`)
    const silentRun = [run[0]!, reply('p2', { type: 'tool_use', id: 'y2', name: TOOL, input: outcome('THE-SUMMARY') }), answer('y2', 'Structured output provided successfully')]
    const silentQuiet = project(silentRun, 'nothing')
    check('where an accepted outcome draws nothing and its response holds no prose, the summary stands where the call stood, as plain text; a call still waiting for its result draws nothing', silentQuiet.length === 2 && textsOf(silentQuiet).join('|') === 'THE-SUMMARY' && project(silentRun.slice(0, 2), 'nothing').length === 1, `${JSON.stringify(textsOf(silentQuiet))}; waiting ${JSON.stringify(textsOf(project(silentRun.slice(0, 2), 'nothing')))} — ${PROJECTION}`)
    const proseAfter = [run[0]!, reply('p3', { type: 'tool_use', id: 'y3', name: TOOL, input: outcome('THE-SUMMARY') }), reply('p3', { type: 'text', text: 'WORDS-AFTER-THE-CALL', citations: null }), answer('y3', 'Structured output provided successfully')]
    check('prose anywhere in that response is the answer on the screen: the summary is not drawn beside it', textsOf(project(proseAfter, 'nothing')).join('|') === 'WORDS-AFTER-THE-CALL' && textsOf(quiet).join('|') === 'THE-REPORT', `${JSON.stringify(textsOf(project(proseAfter, 'nothing')))} — ${PROJECTION}`)
    const beside = (readerFile as { outcomeDrawingBeside?: (file: string) => string | undefined }).outcomeDrawingBeside ?? (() => 'absent')
    let sidecars = 0
    const besideSidecar = (spec: Record<string, unknown>): string | undefined => {
      const file = join(proofHome, `drawing-decided-${++sidecars}.jsonl`)
      writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'mercury-crew', structuredOutputSpec: { schema: { type: 'object' }, mode: 'permissive', ...spec } }))
      return beside(file)
    }
    process.env.MERCURY_CHANGE_RECEIPTS = '0'
    const readOff = [besideSidecar({ source: 'built-in', draws: 'note' }), besideSidecar({ source: 'built-in' })]
    delete process.env.MERCURY_CHANGE_RECEIPTS
    const readOn = [besideSidecar({ source: 'built-in', draws: 'nothing' }), besideSidecar({ source: 'built-in' }), besideSidecar({ source: 'dispatch', draws: 'note' }), besideSidecar({ source: 'built-in', draws: 'everything' })]
    if (receipts !== undefined) process.env.MERCURY_CHANGE_RECEIPTS = receipts
    check('what an outcome draws is read from the sidecar the launch wrote, whatever the viewer\'s setting; a sidecar without it, or with a word that is neither, falls to the viewer\'s rule; a caller\'s schema has nothing to project whatever is written', JSON.stringify([...readOff, ...readOn].map(kind => kind ?? null)) === JSON.stringify(['note', 'nothing', 'nothing', 'note', null, 'note']), `${JSON.stringify([...readOff, ...readOn].map(kind => kind ?? null))} — outcomeDrawingBeside in src/crew/crewmates/crewmateTranscriptReader.ts reads structuredOutputSpec.draws`)
    const { normalizeMessages } = await import('../../src/engine/message-shapes/normalize.ts')
    const oneRow = (id: string, blocks: unknown[]): unknown => {
      const message = createAssistantMessage({ content: blocks as never })
      Object.assign((message as { message: Record<string, unknown> }).message, { id })
      return message
    }
    const paintedOf = (rows: unknown[]): Map<string, string> => new Map((normalizeMessages(project(rows, 'note') as never) as Array<{ uuid: string; message?: { content?: unknown } }>).map(row => [row.uuid, JSON.stringify(row.message?.content ?? null)]))
    const repainted = (blocks: unknown[]): string[] => {
      const rows = [run[0]!, oneRow('o1', [{ type: 'text', text: 'AN-EARLIER-RESPONSE-IN-ONE-ROW', citations: null }, { type: 'tool_use', id: 'o1-read', name: 'Read', input: { file_path: 'README.md' } }]), answer('o1-read', 'the file'), oneRow('o2', blocks), answer('y9', 'Structured output provided successfully')]
      const before = paintedOf(rows.slice(0, 4))
      const after = paintedOf(rows)
      return [...before].filter(([key, content]) => after.has(key) && after.get(key) !== content).map(([, content]) => content.slice(0, 80))
    }
    const outcomeCall = { type: 'tool_use', id: 'y9', name: TOOL, input: outcome('THE-SUMMARY') }
    const otherCall = { type: 'tool_use', id: 'o2-read', name: 'Read', input: { file_path: 'NOTES.md' } }
    const PAINTED = 'the list keeps a row it has drawn while its uuid stands (areMessagePropsEqual in src/screen/messages/Message.tsx) and draws each block of a row under a key of its own (normalizeMessages in src/engine/message-shapes/normalize.ts), so a row that gains a note as a block of its own takes a derived uuid too (withNotedBlocks in closeNoteRowsOf, src/crew/crewmates/crewmateTranscriptReader.ts); one row holds a whole response where the Anthropic lane answers in one piece (oneShotAnswerOf in src/models/roads/anthropic/stream-core/reissueRows.ts)'
    check('a response written as one row with its outcome call before another block: no key the view has painted changes what it holds when the call\'s result lands', repainted([outcomeCall, otherCall]).length === 0, `painted keys whose content changed: ${JSON.stringify(repainted([outcomeCall, otherCall]))} — ${PAINTED}`)
    check('and with a thinking block or another call before the outcome call: the same', repainted([{ type: 'thinking', thinking: 'THINKING-BEFORE-THE-CALL', signature: 's' }, outcomeCall]).length === 0 && repainted([otherCall, outcomeCall]).length === 0, `${JSON.stringify([repainted([{ type: 'thinking', thinking: 'THINKING-BEFORE-THE-CALL', signature: 's' }, outcomeCall]), repainted([otherCall, outcomeCall])])} — ${PAINTED}`)
    const structuredFile = (await import('../../src/tools/crewmate/structuredResult.ts')) as unknown as { repairRowOf(settled: { status: string; repairTurns: number }, contract: { mode: string; source: string }, stands: boolean): unknown }
    const asked = (): unknown => structuredFile.repairRowOf({ status: 'missing', repairTurns: 0 }, { mode: 'permissive', source: 'built-in' }, true)
    const acceptedIn = (id: string, callId: string): unknown[] => [reply(id, { type: 'tool_use', id: callId, name: TOOL, input: outcome('THE-SUMMARY') }), answer(callId, 'Structured output provided successfully')]
    const readFirst = (id: string): unknown[] => [reply(id, { type: 'text', text: 'EARLY-NARRATION', citations: null }), reply(id, { type: 'tool_use', id: `${id}-read`, name: 'Read', input: { file_path: 'README.md' } }), answer(`${id}-read`, 'the file')]
    const REPAIRED = 'in a repair turn the summary is the answer only where the last response before the ask held no words, as the caller\'s report and the transcript reader have it (reportParts in src/tools/crewmate/structuredResult.ts, readCrewmateTranscript in src/crew/crewmates/crewmateTranscriptReader.ts); closeNoteRowsOf in that file follows the same rule'
    const wroteFirst = textsOf(project([run[0]!, ...readFirst('w0'), reply('w1', { type: 'text', text: 'THE-REPORT-BEFORE-THE-ASK', citations: null }), asked(), ...acceptedIn('w2', 'y4')], 'nothing'))
    const wroteNothing = textsOf(project([run[0]!, ...readFirst('w3'), oneRow('w4', []), asked(), ...acceptedIn('w5', 'y5')], 'nothing'))
    const repeated = textsOf(project([run[0]!, ...readFirst('w6'), oneRow('w7', []), asked(), reply('w8', { type: 'text', text: 'WORDS-IN-THE-REPAIR-TURN', citations: null }), ...acceptedIn('w8', 'y6')], 'nothing'))
    check('a helper that wrote its report and was then asked for the call: the call it makes draws nothing, as 1.1.2 drew that helper', wroteFirst.join('|') === 'EARLY-NARRATION|tool_use Read|tool_result|THE-REPORT-BEFORE-THE-ASK', `${JSON.stringify(wroteFirst)} — ${REPAIRED}`)
    check('a helper whose last response before the ask held no words: the call it then makes draws its summary, whatever it narrated earlier and whatever it writes in the repair turn', wroteNothing.join('|') === 'EARLY-NARRATION|tool_use Read|tool_result|THE-SUMMARY' && repeated.join('|') === 'EARLY-NARRATION|tool_use Read|tool_result|WORDS-IN-THE-REPAIR-TURN|THE-SUMMARY', `${JSON.stringify([wroteNothing, repeated])} — ${REPAIRED}`)
    const hiddenPipe = createUserMessage({ content: 'The check `bun test | tail` did not count: its runner\'s exit status was hidden by the shell command. Run it without the pipe or masking tail.', isMeta: true })
    const wroteThenMeta = textsOf(project([run[0]!, ...readFirst('w9'), reply('w10', { type: 'text', text: 'THE-REPORT-BEFORE-THE-ASK', citations: null }), hiddenPipe, asked(), ...acceptedIn('w11', 'y11')], 'nothing'))
    check('a row Mercury wrote between the report and the ask clears nothing: the call made on the repair turn still draws nothing', wroteThenMeta.join('|') === 'EARLY-NARRATION|tool_use Read|tool_result|THE-REPORT-BEFORE-THE-ASK', `${JSON.stringify(wroteThenMeta)} — whether a helper wrote before the ask is the caller\'s rule read from the helper\'s own rows (reportParts in src/tools/crewmate/structuredResult.ts): only a new response or a row that sends the helper on resets it`)
    const refusedCall = (id: string, callId: string, words: string): unknown[] => [reply(id, { type: 'text', text: words, citations: null }), reply(id, { type: 'tool_use', id: callId, name: TOOL, input: { ...outcome('FIRST-TRY'), outcome: 'finished' } }), answer(callId, '<tool_use_error>Output does not match the required schema: /outcome: must be equal to one of the allowed values</tool_use_error>', true)]
    const besideRefused = textsOf(project([run[0]!, ...refusedCall('r1', 'y12', 'THE-REPORT-BESIDE-THE-REFUSED-CALL'), ...acceptedIn('r2', 'y13')], 'nothing'))
    check('a report beside a refused call, then the corrected call alone: the accepted call draws no summary under that report', besideRefused.join('|') === 'THE-REPORT-BESIDE-THE-REFUSED-CALL|tool_use StructuredOutput|tool_result', `${JSON.stringify(besideRefused)} — words beside a refused StructuredOutput call are the helper\'s report as words beside an accepted one are (reportParts in src/tools/crewmate/structuredResult.ts), and closeNoteRowsOf asks that rule whether the summary is the answer`)
    const noteRow = Object.assign(reply('n1', { type: 'text', text: 'A-ROAD-NOTE-ABOUT-A-REFUSED-CALL', citations: null }) as object, { roadNote: true })
    const besideNote = textsOf(project([run[0]!, reply('n1', { type: 'tool_use', id: 'y7', name: TOOL, input: outcome('THE-SUMMARY') }), noteRow, answer('y7', 'Structured output provided successfully')], 'nothing'))
    const onGpt = (row: unknown): unknown => {
      Object.assign((row as { message: Record<string, unknown> }).message, { model: 'gpt-5.2' })
      return row
    }
    const besideCommentary = textsOf(project([run[0]!, onGpt(reply('g1', { type: 'text', text: 'COMMENTARY-BESIDE-THE-CALL', citations: null, phase: 'commentary' })), onGpt(reply('g1', { type: 'tool_use', id: 'y8', name: TOOL, input: outcome('THE-SUMMARY') })), answer('y8', 'Structured output provided successfully')], 'nothing'))
    const besideFinal = textsOf(project([run[0]!, onGpt(reply('g2', { type: 'text', text: 'FINAL-ANSWER-WORDS', citations: null, phase: 'final_answer' })), onGpt(reply('g2', { type: 'tool_use', id: 'y10', name: TOOL, input: outcome('THE-SUMMARY') })), answer('y10', 'Structured output provided successfully')], 'nothing'))
    check('a road\'s own note and text a provider labels commentary are not the helper\'s answer: the summary is drawn beside them, and beside the final answer it is not', besideNote.join('|') === 'THE-SUMMARY|A-ROAD-NOTE-ABOUT-A-REFUSED-CALL' && besideCommentary.join('|') === 'COMMENTARY-BESIDE-THE-CALL|THE-SUMMARY' && besideFinal.join('|') === 'FINAL-ANSWER-WORDS', `${JSON.stringify([besideNote, besideCommentary, besideFinal])} — the helper\'s own words in a response are the unmarked text its road calls its own (roadNote on the row; ownWords in src/models/roads/toolRules.ts), in ${PROJECTION} as in yieldAnswerOf (src/tools/crewmate/structuredResult.ts)`)
    const { forwardForegroundProgress } = (await import('../../src/tools/crewmate/foregroundExecution.tsx')) as { forwardForegroundProgress?: (args: Record<string, unknown>) => void }
    const forwarded: Array<{ roadNote?: unknown }> = []
    for (const message of [noteRow, reply('n2', { type: 'text', text: 'THE-HELPERS-OWN-WORDS', citations: null })]) {
      forwardForegroundProgress?.({ message, toolUseContext: { setResponseLength: () => {} }, onProgress: (progress: { data: { message: { roadNote?: unknown } } }) => forwarded.push(progress.data.message), progressToolUseID: 'launch-1', prompt: 'brief', syncAgentId: 'a-progress', outcomeDrawing: 'nothing' })
    }
    check('the rows a foreground helper hands its caller keep the road\'s mark, so the caller\'s rows and the crew view tell the same words apart', forwarded.length === 2 && forwarded[0]!.roadNote === true && !('roadNote' in forwarded[1]!), `forwardForegroundProgress is ${typeof forwardForegroundProgress}; marks ${JSON.stringify(forwarded.map(row => row.roadNote ?? null))} — forwardForegroundProgress in src/tools/crewmate/foregroundExecution.tsx copies roadNote onto each row it hands on (normalizeMessages in src/engine/message-shapes/normalize.ts does not carry it)`)
    const turnedDown = [...run.slice(0, 3), answer('y1', '<tool_use_error>Output does not match the required schema: /outcome: must be equal to one of the allowed values</tool_use_error>', true)]
    const kept = project(turnedDown, 'note')
    const keptQuiet = project(turnedDown, 'nothing')
    check('a refused call and its error stay the rows they are, whatever an accepted one would draw', kept.length === 4 && kept.every((row, n) => row === turnedDown[n]) && keptQuiet.length === 4 && keptQuiet.every((row, n) => row === turnedDown[n]), `${JSON.stringify(textsOf(kept))} — ${PROJECTION}`)
  }
}

console.log('\n── the tool bound to the built-in outcome is named and drawn as any other ──')
{
  const { getSchemaBoundStructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
  const { CREWMATE_OUTCOME_SCHEMA } = await import('../../src/tools/structured-output/crewmateOutcome.ts')
  const { crewmateToolsOf } = await import('../../src/tools/crewmate/run/setup.ts')
  const list = { type: 'array', items: { type: 'string' } }
  const sixKeys = { type: 'object', properties: { outcome: { type: 'string', enum: ['done', 'partial', 'blocked'] }, summary: { type: 'string' }, findings: list, unresolved: list, checks: list, recommendedNextAction: { type: 'string' } }, required: ['outcome', 'summary', 'findings', 'unresolved', 'checks', 'recommendedNextAction'], additionalProperties: false }
  const payload = outcome('SIX-KEYS-OF-A-CALLER')
  const SAID = 'Structured output provided successfully'
  type Bound = { userFacingName(input: never): string; renderToolResultMessage?: (...call: never[]) => unknown }
  const drawn = (tool: Bound | undefined): { name: string; text: string } => {
    if (tool === undefined) return { name: '(no tool bound)', text: '' }
    const element = (tool.renderToolResultMessage as ((output: unknown, progress: unknown[], options: unknown) => unknown) | undefined)?.(SAID, [], { input: payload }) as { props?: { children?: unknown } } | null | undefined
    return { name: tool.userFacingName(payload as never), text: String(element?.props?.children ?? '') }
  }
  const helperToolOf = (schema: Record<string, unknown>, source: 'built-in' | 'dispatch' | 'agent-definition'): Bound | undefined =>
    crewmateToolsOf({ availableTools: [], swarm: false, mcp: { tools: [] }, structuredOutputSpec: { schema, mode: 'permissive', source }, reviewReceipt: undefined, worktreePath: undefined, readOnlyScout: false } as never).find(tool => tool.name === TOOL) as Bound | undefined
  const BOUND = 'no screen is handed a helper\'s own tools, so the close note is not a row of the tool: StructuredOutputTool in src/tools/structured-output/StructuredOutputTool.ts carries one name and one result row whatever it is bound to (crewmateToolsOf in src/tools/crewmate/run/setup.ts), and the note is drawn from the rows closeNoteRowsOf hands the views'
  const mainSession = getSchemaBoundStructuredOutputTool(sixKeys)
  const shown = [drawn(mainSession.ok ? (mainSession.tool as Bound) : undefined), drawn(helperToolOf(sixKeys, 'dispatch')), drawn(helperToolOf(sixKeys, 'agent-definition')), drawn(helperToolOf(CREWMATE_OUTCOME_SCHEMA, 'built-in'))]
  check('a --schema whose object carries the six keys, a helper\'s tool bound to such a schema of the caller\'s or of its definition, and the tool bound to the built-in outcome carry the tool\'s name and its plain result row', shown.every(row => row.name === TOOL && row.text === SAID), `${JSON.stringify(shown)} — ${BOUND}`)
}

console.log('\n── a one-shot helper\'s result names where its typed result is ──')
{
  const { crewmateToolResultBlock } = await import('../../src/tools/crewmate/call/resultBlock.ts')
  const scout = (structured: Record<string, unknown>): string => (crewmateToolResultBlock({ status: 'completed', agentId: 'ascout001', agentType: 'mercury-scout', prompt: 'p', content: [{ type: 'text', text: 'SCOUT-REPORT' }], totalToolUseCount: 1, totalDurationMs: 1, totalTokens: 1, structured } as never, 'toolu_scout').content as Array<{ text: string }>).map(block => block.text).join('\n')
  const ADDRESS = 'crewmateToolResultBlock in src/tools/crewmate/call/resultBlock.ts: the one-shot branch adds one line naming mercury://agent/<id>/ when the run wrote a typed result, and never the continuation hint'
  const typed = scout({ data: outcome('scouted'), source: 'built-in', mode: 'permissive' })
  check('with a typed result written, the result names its address in one line and carries no continuation hint', typed.split('\n').filter(line => line.includes('mercury://agent/ascout001/')).length === 1 && !/ResumeCrewmate|agentId:/.test(typed) && typed.includes('SCOUT-REPORT'), `${JSON.stringify(typed).slice(0, 400)} — ${ADDRESS}`)
  const untyped = scout({ error: 'no structured yield: the crewmate never called StructuredOutput with a conforming payload', source: 'built-in', mode: 'permissive' })
  check('with none written it names no address', !untyped.includes('mercury://agent/') && untyped.includes('SCOUT-REPORT'), `${JSON.stringify(untyped).slice(0, 400)} — ${ADDRESS}`)
}

console.log('\n── a plain helper hands the hooks what 1.1.2 handed them ──')
{
  const BYTES = 'scripts/crew-contracts/fixtures/hook-answers-1.1.2.json is what 1.1.2\'s built product handed turn.answer, turn.end and crewmate.end (scripts/crew-contracts/hook-answer-drawings.ts <out.json> --dist <a built mercury.mjs> draws it again from any build); answerOf in src/tools/crewmate/structuredResult.ts says the answer today: the report the caller is handed with a road\'s rows left out, trimmed, and the words of a provider\'s error row where a stretch ends on one'
  type Handed = { answer?: string; again?: boolean; status?: string }
  type Scenes = Record<string, Record<string, Handed[]>>
  const recorded = (JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'hook-answers-1.1.2.json'), 'utf8')) as { scenes: Scenes }).scenes
  const out = join(proofHome, 'hook-answers-drawn.json')
  mkdirSync(join(proofHome, 'hook-answers-home'), { recursive: true })
  const made = spawnSync(process.execPath, [join(import.meta.dir, 'hook-answer-drawings.ts'), out], { encoding: 'utf8', env: { ...process.env, MERCURY_CONFIG_DIR: join(proofHome, 'hook-answers-home') }, timeout: 200_000 })
  const drawn = ((existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { scenes: {} }) as { scenes: Scenes }).scenes
  const END_HOOKS = ['turn.end', 'crewmate.end']
  const answersOf = (scenes: Scenes, key: string, event: string): string => JSON.stringify((scenes[key]?.[event] ?? []).map(fired => fired.answer ?? null))
  const shown = (key: string): string => ['turn.answer', ...END_HOOKS].map(event => `${event}: 1.1.2 ${JSON.stringify(recorded[key]?.[event])}, now ${JSON.stringify(drawn[key]?.[event])}`).join('; ')
  check('the drawing helper drew every recorded scene', made.status === 0 && Object.keys(recorded).length === 6 && Object.keys(recorded).every(key => drawn[key] !== undefined), `exit ${made.status}: ${String(made.stderr ?? '').slice(-500)} — scripts/crew-contracts/hook-answer-drawings.ts`)
  for (const [key, words] of [['prose', 'a default helper that answers in prose and nothing else'], ['prose-toolless', 'a helper with no tools'], ['narration-then-prose', 'a helper that narrated before a tool and then answered']] as const) {
    check(`${words}: the three hooks are handed the bytes 1.1.2 handed them`, recorded[key] !== undefined && JSON.stringify(drawn[key]) === JSON.stringify(recorded[key]), `${shown(key)} — ${BYTES}`)
  }
  for (const [key, words] of [['error-alone', 'a stretch that ends on a provider\'s error row, with nothing before it'], ['error-after-narration', 'one that ends on a provider\'s error row after narration and a tool']] as const) {
    check(`${words}: turn.answer is not asked, and turn.end and crewmate.end keep that row\'s words as 1.1.2 did`, recorded[key] !== undefined && (drawn[key]?.['turn.answer'] ?? [null]).length === 0 && (recorded[key]!['turn.answer'] ?? [null]).length === 0 && END_HOOKS.every(event => (drawn[key]?.[event] ?? []).length === 1 && answersOf(drawn, key, event) === answersOf(recorded, key, event) && /^\["API Error \(429\)/.test(answersOf(drawn, key, event))), `${shown(key)} — ${BYTES}`)
  }
  const lastPart = recorded.split?.['turn.end']?.[0]?.answer ?? '(not recorded)'
  check('a first response split by a record row: 1.1.2 handed the hooks its last part alone, and they are handed both parts now, as the caller is', ['turn.answer', ...END_HOOKS].every(event => answersOf(recorded, 'split', event) === JSON.stringify([lastPart]) && answersOf(drawn, 'split', event) === JSON.stringify([`SPLIT-PART-ONE\n${lastPart}`])), `${shown('split')} — ${BYTES}`)
}

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
