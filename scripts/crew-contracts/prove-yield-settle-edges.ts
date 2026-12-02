#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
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
const WORDLESS_CHILD: ScriptedTurn[] = [readFirst(WORDLESS), proseOf(WORDLESS, ''), { ...call('e5-wordless-yield', outcome('WORDLESS-SUMMARY-BLOCKME')), whenSaid: WORDLESS.brief } as ScriptedTurn, proseOf(WORDLESS, 'WORDLESS-REPORT-AFTER-THE-BLOCK'), proseOf(WORDLESS, 'WORDLESS-SPARE-PROSE')]
const kept = await makeWorld('crew-yield-edges-kept', [
  ...Array.from({ length: 5 }, () => ({ kind: 'text' as const, text: 'MISS-PROSE-AND-NO-CALL', whenSaid: MISS.brief })),
  ...Array.from({ length: 3 }, (_, at) => [{ ...call(`e5-bad-yield-${at}`, { wrong: at }), whenSaid: BAD.brief } as ScriptedTurn, { kind: 'text' as const, text: 'BAD-PROSE-AFTER-A-REFUSED-CALL', whenSaid: BAD.brief }]).flat(),
  ...Array.from({ length: 3 }, () => ({ kind: 'text' as const, text: 'BAD-SPARE-PROSE', whenSaid: BAD.brief })),
  ...REPAIRED.flatMap(scene => scene.child),
  ...WORDLESS_CHILD,
  ...REPAIRED.flatMap(scene => leadTurnsOf(scene, {})),
  ...leadTurnsOf(WORDLESS, {}),
  ...leadTurnsOf(MISS, { output_schema: ANSWER_SCHEMA }),
  ...leadTurnsOf(BAD, { output_schema: ANSWER_SCHEMA, model: FORCING_MODEL }),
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
  for (const scene of [MISS, BAD]) {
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
  check(`on ${FORCING_MODEL} the last repair turn names the tool, no other request does, and the file says it was forced`, badRequests.length === 6 && badFile?.repair?.finalTurn?.forced === true && forcedOn(lastRepair) && badRequests.every((request, at) => at === 4 || !forcedOn(request)), `tool_choice per request: ${badRequests.map(request => JSON.stringify(request.body.tool_choice)).join(' ')}; repair: ${JSON.stringify(badFile?.repair)} — ${FIRST}`)
  console.log('\n── a repair turn changes the outcome and never the report ──')
  const RULE = 'a repair turn changes the outcome and never the report: from the repair ask until something new sends the helper on, turn.answer is not asked (settledAnswerField in src/tools/crewmate/structuredResult.ts, read in src/engine/loop/turn/afterTools.ts and noToolReply.ts), the end hooks\' answer does not move (recordAssistantStats in src/tools/crewmate/runCrewmate.ts), and reportOf (structuredResult.ts) says what the caller is handed'
  for (const scene of REPAIRED) {
    keptSession.submit(scene.parent)
    await keptSession.waitFor(`the lead saw the run of ${scene.name}`, () => keptSession.stdout().includes(`${scene.name}-PARENT-SAW-ONE`))
  }
  type Fire = { answer?: unknown; again?: unknown }
  const firesOf = (event: string, mark: string): Fire[] => (existsSync(keptHooks) ? readFileSync(keptHooks, 'utf8').split('\n') : []).filter(line => line.startsWith(`${event} `) && line.includes(mark)).map(line => JSON.parse(line.slice(event.length + 1)) as Fire)
  const shownFires = (fires: Fire[]): string => JSON.stringify(fires.map(fire => ({ answer: fire.answer, again: fire.again })))
  for (const [scene, mark, report, requests] of [[SILENT, 'SILENT-', 'SILENT-REPORT-WORDS', 3], [FILLER, 'FILLER-', 'FILLER-REPORT-WORDS', 3], [CORRECTED, 'CORRECTED-', 'CORRECTED-REPORT-WORDS', 4], [PLAINARM, 'PLAINARM-', 'PLAINARM-REPORT-WORDS', 4]] as const) {
    const made = childBodies(kept, { opening: scene.brief, parent: scene.parent })
    const handed = toolResultOf(kept, `${scene.name}-launch`)
    const asked = firesOf('turn.answer', mark)
    check(`${scene.name}: the caller is handed the report written before the ask and nothing written on the repair turn`, made.length === requests && fileOf(scene)?.status === 'repaired' && handed?.isError === false && handed.text.includes(report) && !/BESIDE-THE-REPAIR-CALL|AFTER-THE-REFUSAL|ON-THE-REPAIR-TURN/.test(handed.text), `the helper made ${made.length} request(s); file status ${String(fileOf(scene)?.status)}; result: ${JSON.stringify(handed)?.slice(0, 400)} — ${RULE}`)
    check(`${scene.name}: turn.answer is asked once, with that report`, asked.length === 1 && asked[0]!.answer === report && asked[0]!.again === false, `${shownFires(asked)} — ${RULE}`)
    check(`${scene.name}: turn.end and crewmate.end carry that report as the answer`, ['turn.end', 'crewmate.end'].every(event => firesOf(event, mark).length === 1 && firesOf(event, mark)[0]!.answer === report), `turn.end ${shownFires(firesOf('turn.end', mark))}; crewmate.end ${shownFires(firesOf('crewmate.end', mark))} — ${RULE}`)
  }
  keptSession.submit(WORDLESS.parent)
  await keptSession.waitFor('the lead saw the run of wordless', () => keptSession.stdout().includes(`${WORDLESS.name}-PARENT-SAW-ONE`))
  const wordlessMade = childBodies(kept, { opening: WORDLESS.brief, parent: WORDLESS.parent })
  const wordlessHanded = toolResultOf(kept, `${WORDLESS.name}-launch`)
  const wordlessAsked = firesOf('turn.answer', 'WORDLESS-')
  check('wordless: a run that wrote nothing before the ask is asked once, with the accepted outcome\'s summary', wordlessMade.length === 4 && wordlessAsked[0]?.answer === 'WORDLESS-SUMMARY-BLOCKME' && wordlessAsked[0].again === false && wordlessAsked.filter(fire => fire.answer === 'WORDLESS-SUMMARY-BLOCKME').length === 1, `the helper made ${wordlessMade.length} request(s); ${shownFires(wordlessAsked)} — ${RULE}`)
  check('wordless: a hook that blocks that answer sends the helper on, and the reply after it is the report the caller, turn.answer, turn.end and crewmate.end all carry', wordlessAsked.length === 2 && wordlessAsked[1]!.answer === 'WORDLESS-REPORT-AFTER-THE-BLOCK' && wordlessAsked[1]!.again === true && wordlessHanded?.isError === false && wordlessHanded.text.includes('WORDLESS-REPORT-AFTER-THE-BLOCK') && ['turn.end', 'crewmate.end'].every(event => firesOf(event, 'WORDLESS-').length === 1 && firesOf(event, 'WORDLESS-')[0]!.answer === 'WORDLESS-REPORT-AFTER-THE-BLOCK'), `${shownFires(wordlessAsked)}; turn.end ${shownFires(firesOf('turn.end', 'WORDLESS-'))}; crewmate.end ${shownFires(firesOf('crewmate.end', 'WORDLESS-'))}; result: ${JSON.stringify(wordlessHanded)?.slice(0, 300)} — ${RULE}`)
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
  const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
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
  writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123', tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } }, tierReadAtMs: Date.now() } }))
  const planLaunch = settledAnswerField({ source: 'built-in' }, 'gemini-3-pro').settledAnswer
  const worded = (id: string): Message[] => [row(id, { type: 'text', text: 'PLAN-ROAD-WORDS', citations: null }), row(id, { type: 'tool_use', id: `${id}-yield`, name: TOOL, input: outcome('PLAN-ROAD-SUMMARY') })]
  check('on the Gemini plan road no helper settles on its call: the closing request is paid', planLaunch !== undefined && planLaunch(worded('g1'), [accepted('g1-yield')]) === undefined, `${planLaunch === undefined ? 'the field is not set, so a response another road answers could never settle' : `the answer was ${JSON.stringify(planLaunch(worded('g1'), [accepted('g1-yield')]))}`} — the settlesOnCall cell of the gemini row in src/models/roads/toolRules.ts, read per response; ${ANSWERED}`)
  check('a response a Gemini model answered under that sign-in does not settle, whatever model launched the helper', builtIn(answeredBy('gemini-3-pro', worded('g2')), [accepted('g2-yield')]) === undefined, `the answer was ${JSON.stringify(builtIn(answeredBy('gemini-3-pro', worded('g2')), [accepted('g2-yield')]))} — ${ANSWERED}`)
  check('a response a Claude model answered settles under a Gemini plan launch', planLaunch?.(answeredBy('claude-opus-4-6', worded('g3')), [accepted('g3-yield')]) === 'PLAN-ROAD-WORDS', `the answer was ${JSON.stringify(planLaunch?.(answeredBy('claude-opus-4-6', worded('g3')), [accepted('g3-yield')]))} — ${ANSWERED}`)
  check('the same sign-in changes nothing for another road', builtIn(worded('g4'), [accepted('g4-yield')]) === 'PLAN-ROAD-WORDS')

  console.log('\n── on a repair turn the settle asks nothing new ──')
  const ASKED = 'settledAnswerField in src/tools/crewmate/structuredResult.ts: while the run says it is on a repair turn the settle answers the empty string (the loop settles and asks no turn.answer, src/engine/turn-entry/stopHooks.ts) and hears nothing; when nothing was written before the ask it answers the built-in outcome\'s summary, once; answerStands tells the plain-reply arm (src/engine/loop/turn/noToolReply.ts) the same'
  const heardWords: string[] = []
  const state = { repairing: true, wrote: true }
  const onRepair = settledAnswerField({ source: 'built-in' }, 'claude-opus-4-6', { repairing: () => state.repairing, wrote: () => state.wrote, heard: words => { heardWords.push(words); state.wrote = true } })
  const filler = [row('r1', { type: 'text', text: 'FILLER-BESIDE-THE-CALL', citations: null }), row('r1', { type: 'tool_use', id: 'r1-yield', name: TOOL, input: outcome('REPAIR-TURN-SUMMARY') })]
  const onRepairSaid = onRepair.settledAnswer!(filler, [accepted('r1-yield')])
  check('a call on a repair turn settles with no words, whatever stands beside it, and moves no answer', onRepairSaid === '' && heardWords.length === 0 && onRepair.answerStands!() === true, `${JSON.stringify(onRepairSaid)}; heard ${JSON.stringify(heardWords)} — ${ASKED}`)
  state.wrote = false
  const firstAsking = onRepair.settledAnswer!(filler, [accepted('r1-yield')])
  const secondAsking = onRepair.settledAnswer!(filler, [accepted('r1-yield')])
  check('with nothing written before the ask the built-in outcome\'s summary is the answer, asked once', firstAsking === 'REPAIR-TURN-SUMMARY' && secondAsking === '' && heardWords.join() === 'REPAIR-TURN-SUMMARY', `${JSON.stringify([firstAsking, secondAsking])}; heard ${JSON.stringify(heardWords)} — ${ASKED}`)
  const ownSchema = settledAnswerField({ source: 'dispatch' }, 'claude-opus-4-6', { repairing: () => true, wrote: () => false, heard: words => { heardWords.push(words) } })
  const ownSaid = ownSchema.settledAnswer!([row('r2', { type: 'text', text: 'FILLER', citations: null }), row('r2', { type: 'tool_use', id: 'r2-yield', name: TOOL, input: { answer: 'x' } })], [accepted('r2-yield')])
  check('a caller\'s schema has no summary: its repair-turn call settles with no words', ownSaid === '' && heardWords.length === 1, `${JSON.stringify(ownSaid)}; heard ${JSON.stringify(heardWords)} — ${ASKED}`)
  state.repairing = false
  check('once something new has sent the helper on, the words beside a call are the answer again', onRepair.settledAnswer!(filler, [accepted('r1-yield')]) === 'FILLER-BESIDE-THE-CALL' && onRepair.answerStands!() === false, ASKED)
  check('a helper with no contract sets neither field', Object.keys(settledAnswerField(undefined, 'claude-opus-4-6')).length === 0, ASKED)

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

console.log('\n── the close note belongs to the tool bound to the built-in outcome ──')
{
  const { getOutcomeBoundStructuredOutputTool, getSchemaBoundStructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
  const { CREWMATE_OUTCOME_SCHEMA } = await import('../../src/tools/structured-output/crewmateOutcome.ts')
  const { crewmateToolsOf } = await import('../../src/tools/crewmate/run/setup.ts')
  const list = { type: 'array', items: { type: 'string' } }
  const sixKeys = { type: 'object', properties: { outcome: { type: 'string', enum: ['done', 'partial', 'blocked'] }, summary: { type: 'string' }, findings: list, unresolved: list, checks: list, recommendedNextAction: { type: 'string' } }, required: ['outcome', 'summary', 'findings', 'unresolved', 'checks', 'recommendedNextAction'] }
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
  const BOUND = 'the close note and the empty name are the rows of the tool bound to a built-in contract (getOutcomeBoundStructuredOutputTool in src/tools/structured-output/StructuredOutputTool.ts, chosen by the contract\'s source in crewmateToolsOf, src/tools/crewmate/run/setup.ts); getSchemaBoundStructuredOutputTool names and draws every other bound tool plainly, whatever its input looks like'
  const mainSession = getSchemaBoundStructuredOutputTool(sixKeys)
  const main = drawn(mainSession.ok ? (mainSession.tool as Bound) : undefined)
  const own = drawn(helperToolOf(sixKeys, 'dispatch'))
  const defined = drawn(helperToolOf(sixKeys, 'agent-definition'))
  check('a --schema whose object carries the six keys is named and drawn as any other', main.name === TOOL && main.text === SAID, `${JSON.stringify(main)} — ${BOUND}`)
  check('so is a helper\'s tool bound to a schema of the caller\'s or of its definition that carries them', own.name === TOOL && own.text === SAID && defined.name === TOOL && defined.text === SAID, `${JSON.stringify([own, defined])} — ${BOUND}`)
  const builtIn = drawn(helperToolOf(CREWMATE_OUTCOME_SCHEMA, 'built-in'))
  const restored = drawn(helperToolOf(JSON.parse(JSON.stringify(CREWMATE_OUTCOME_SCHEMA)) as Record<string, unknown>, 'built-in'))
  check('the tool bound to the built-in outcome draws the close note under no name, and so does the copy a resumed helper restores', [builtIn, restored].every(row => row.name === '' && row.text.includes('SIX-KEYS-OF-A-CALLER') && row.text !== SAID), `${JSON.stringify([builtIn, restored])} — ${BOUND}`)
  const unbound = getOutcomeBoundStructuredOutputTool(CREWMATE_OUTCOME_SCHEMA)
  check('a call the built-in outcome\'s tool refused keeps the tool\'s name', unbound.ok && unbound.tool.userFacingName({ outcome: 'finished' } as never) === TOOL, BOUND)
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

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
