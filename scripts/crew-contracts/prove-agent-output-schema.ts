#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'fix: outputSchema and schemaMode on BaseAgentDefinition (src/crew/agents/agentDefinition.ts) and in the codec (src/crew/agents/codec.ts); precedence and defaults where the launch builds its structuredOutputSpec (src/tools/crewmate/call/call.ts); the repair turns and the result file where the helper settles (src/tools/crewmate/runCrewmate.ts); the pointer reader in src/integrations/resources/adapters/agent.ts'
const FORCING_MODEL = 'claude-opus-4-6'
const TOOL = 'StructuredOutput'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the agent output schema proof ran past 300s: a scripted helper never settled; the last section printed above names the launch. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

const DEFINITION_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, file: { type: 'string' } }, required: ['title', 'file'], additionalProperties: false } },
    verdict: { type: 'string', enum: ['pass', 'fail'] },
  },
  required: ['findings', 'verdict'],
  additionalProperties: false,
}
const DEFINITION_YAML = [
  'outputSchema:',
  '  type: object',
  '  properties:',
  '    findings:',
  '      type: array',
  '      items:',
  '        type: object',
  '        properties:',
  '          title:',
  '            type: string',
  '          file:',
  '            type: string',
  '        required: [title, file]',
  '        additionalProperties: false',
  '    verdict:',
  '      type: string',
  '      enum: [pass, fail]',
  '  required: [findings, verdict]',
  '  additionalProperties: false',
].join('\n')
const CALL_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
const REVIEW = { findings: [{ title: 'ALPHA-FINDING-7Q', file: 'src/alpha.ts' }, { title: 'BETA-FINDING-9Z', file: 'src/beta.ts' }], verdict: 'fail' }

const agentFile = (name: string, extra: string): string => `---\nname: ${name}\ndescription: A reviewer whose result is typed by its own file\n${extra}\n---\nYou review what the brief names and hand back the typed result.\n`

type Body = { model?: string; messages?: unknown[]; tools?: Array<{ name?: string; input_schema?: unknown }>; tool_choice?: { type?: string; name?: string }; thinking?: { type?: string } }
type Launch = { key: string; opening: string; parent: string; launchId: string; input: Record<string, unknown>; child: ScriptedTurn[] }

const said = (words: string): string => JSON.stringify({ text: words }).slice(1, -1)
const launchOf = (key: string, input: Record<string, unknown>, child: (opening: string) => ScriptedTurn[]): Launch => {
  const opening = `C3-${key}-child-brief`
  return { key, opening, parent: `C3-${key}-parent-ask`, launchId: `c3-${key}-launch`, input: { description: `${key} helper`, prompt: opening, ...input }, child: child(opening) }
}
const prose = (opening: string, text: string, count: number): ScriptedTurn[] => Array.from({ length: count }, () => ({ kind: 'text' as const, text, whenSaid: opening }))
const yieldTurn = (opening: string, id: string, input: Record<string, unknown>): ScriptedTurn => ({ kind: 'tool_use', name: TOOL, id, input, whenSaid: opening })

const LAUNCHES: Launch[] = [
  launchOf('definition', { crewmate_type: 'schema-reviewer' }, opening => [yieldTurn(opening, 'c3-definition-yield', REVIEW), ...prose(opening, 'DEFINITION-HELPER-DONE', 3)]),
  launchOf('call', { crewmate_type: 'schema-reviewer', output_schema: CALL_SCHEMA }, opening => [yieldTurn(opening, 'c3-call-yield', { answer: 'the caller schema won' }), ...prose(opening, 'CALL-HELPER-DONE', 3)]),
  launchOf('builtin', {}, opening => prose(opening, 'BUILTIN-HELPER-PROSE', 4)),
  launchOf('repaired', { crewmate_type: 'schema-reviewer', model: FORCING_MODEL }, opening => [...prose(opening, 'REPAIRED-HELPER-FORGOT', 2), yieldTurn(opening, 'c3-repaired-yield', REVIEW), ...prose(opening, 'REPAIRED-HELPER-DONE', 3)]),
  launchOf('exhausted', { crewmate_type: 'schema-reviewer' }, opening => prose(opening, 'EXHAUSTED-HELPER-PROSE', 6)),
  launchOf('permissive', { crewmate_type: 'loose-reviewer' }, opening => prose(opening, 'PERMISSIVE-HELPER-PROSE', 6)),
  launchOf('callstrict', { output_schema: CALL_SCHEMA }, opening => prose(opening, 'CALLSTRICT-HELPER-PROSE', 6)),
]
const READ_PARENT = 'C3-read-one-field'
const readTurn = { kind: 'tool_use' as const, name: 'Inspect', id: 'c3-read-field', input: { ref: '' }, whenSaid: READ_PARENT, model: LEAD_MODEL }
const MISS_PARENT = 'C3-read-absent-field'
const missTurn = { kind: 'tool_use' as const, name: 'Inspect', id: 'c3-read-miss', input: { ref: '' }, whenSaid: MISS_PARENT, model: LEAD_MODEL }

const world = await makeWorld('crew-agent-output-schema', [
  ...LAUNCHES.flatMap(launch => [
    ...launch.child,
    { kind: 'tool_use' as const, name: 'Crewmate', id: launch.launchId, input: launch.input, whenSaid: launch.parent, model: LEAD_MODEL },
    { kind: 'text' as const, text: `PARENT-SAW-${launch.key}`, whenSaid: launch.parent, model: LEAD_MODEL },
  ]),
  readTurn,
  { kind: 'text', text: 'PARENT-READ-DONE', whenSaid: READ_PARENT, model: LEAD_MODEL },
  missTurn,
  { kind: 'text', text: 'PARENT-MISS-DONE', whenSaid: MISS_PARENT, model: LEAD_MODEL },
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
], { repairAsks: 'script' })
mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
writeFileSync(join(world.project, '.mercury', 'agents', 'schema-reviewer.md'), agentFile('schema-reviewer', DEFINITION_YAML))
writeFileSync(join(world.project, '.mercury', 'agents', 'loose-reviewer.md'), agentFile('loose-reviewer', `${DEFINITION_YAML}\nschemaMode: permissive`))

const childRequests = (launch: Launch): Body[] => world.fixture.messageRequests().filter(request => request.raw.includes(said(launch.opening)) && !request.raw.includes(said(launch.parent))).map(request => request.body as Body)
const yieldTool = (body: Body | undefined): { name?: string; input_schema?: unknown } | undefined => body?.tools?.find(tool => tool.name === TOOL)
const forced = (body: Body | undefined): boolean => body?.tool_choice?.type === 'tool' && body.tool_choice.name === TOOL
const unforced = (body: Body | undefined): boolean => body?.tool_choice === undefined || body.tool_choice.type === 'auto'
const agentIdOf = (launch: Launch): string => {
  for (const file of readdirSync(join(world.config, 'projects'), { recursive: true }) as string[]) {
    const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
    if (match && readFileSync(join(world.config, 'projects', file), 'utf8').includes(launch.opening)) return match[1]!
  }
  return ''
}
const resultFileOf = (agentId: string): string | null => {
  if (agentId === '') return null
  const transcript = findFiles(join(world.config, 'projects'), `agent-${agentId}.jsonl`)[0]
  if (transcript === undefined) return null
  const file = join(dirname(transcript), `${agentId}.json`)
  return existsSync(file) ? file : null
}
const holds = (value: unknown, wanted: unknown): boolean => isDeepStrictEqual(value, wanted) || (typeof value === 'object' && value !== null && Object.values(value).some(inner => holds(inner, wanted)))

const lead = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'Inspect'])
let outcomes = 0
const ask = async (words: string): Promise<void> => {
  lead.submit(words)
  outcomes++
  await lead.waitFor(`the lead settled "${words}"`, () => lead.frames.filter(row => row.type === 'outcome').length >= outcomes)
}

try {
  const by = Object.fromEntries(LAUNCHES.map(launch => [launch.key, launch])) as Record<string, Launch>
  for (const launch of LAUNCHES) await ask(launch.parent)

  console.log('\n── an agent file\'s outputSchema is parsed and applied ──')
  const definition = childRequests(by.definition!)
  check('a helper launched from an agent file with outputSchema is offered StructuredOutput bound to that schema', isDeepStrictEqual(yieldTool(definition[0])?.input_schema, DEFINITION_SCHEMA), `the helper's first request offered ${JSON.stringify(yieldTool(definition[0])?.input_schema) ?? `no ${TOOL} tool (roster: ${definition[0]?.tools?.map(tool => tool.name).join(' ')})`}`)
  const definitionResult = toolResultOf(world, by.definition!.launchId)
  check('its conforming StructuredOutput call is accepted and the launch completes', definitionResult !== null && !definitionResult.isError && definitionResult.text.includes('<structured status="valid">') && toolResultOf(world, 'c3-definition-yield')?.isError !== true, `launch: ${JSON.stringify(definitionResult)}; the StructuredOutput call: ${JSON.stringify(toolResultOf(world, 'c3-definition-yield'))}`)

  console.log('\n── precedence: the call, then the agent file, then the built-in CrewmateOutcome ──')
  const call = childRequests(by.call!)
  check('output_schema on the call wins over the agent file\'s outputSchema', isDeepStrictEqual(yieldTool(call[0])?.input_schema, CALL_SCHEMA), `the helper's first request offered ${JSON.stringify(yieldTool(call[0])?.input_schema) ?? `no ${TOOL} tool`}`)
  const builtin = childRequests(by.builtin!)
  const builtinSchema = yieldTool(builtin[0])?.input_schema as { type?: unknown } | undefined
  check('a helper launched with no schema anywhere is still offered StructuredOutput, bound to the built-in CrewmateOutcome', builtinSchema !== undefined && builtinSchema.type === 'object' && !isDeepStrictEqual(builtinSchema, DEFINITION_SCHEMA) && !isDeepStrictEqual(builtinSchema, CALL_SCHEMA), `the default helper's first request offered ${JSON.stringify(builtinSchema) ?? `no ${TOOL} tool (roster: ${builtin[0]?.tools?.map(tool => tool.name).join(' ')})`}`)
  const builtinResult = toolResultOf(world, by.builtin!.launchId)
  check('the built-in schema stays permissive: a helper that answers in prose alone still completes with its prose', builtinResult !== null && !builtinResult.isError && builtinResult.text.includes('BUILTIN-HELPER-PROSE'), JSON.stringify(builtinResult))

  console.log('\n── a helper that ends without a valid StructuredOutput is given its repair turns ──')
  const repaired = childRequests(by.repaired!)
  check('two endings without a payload bring two repair turns, and the helper is asked again each time', repaired.length >= 3 && repaired.length <= 4, `the helper made ${repaired.length} request(s); a helper that ends with no valid ${TOOL} call must be sent a repair turn, twice at most, and its accepted call on the last of them ends the run or is followed by one closing request`)
  const lastRepair = repaired[2]
  const mayForce = lastRepair?.thinking?.type !== 'enabled'
  check(`the last repair turn forces ${TOOL} on a road that can force a named tool (${FORCING_MODEL})`, mayForce ? forced(lastRepair) : unforced(lastRepair), `the third request carried tool_choice ${JSON.stringify(lastRepair?.tool_choice)} with thinking ${JSON.stringify(lastRepair?.thinking)}; expected ${mayForce ? `{"type":"tool","name":"${TOOL}"}` : 'no forced choice under manual thinking'}`)
  check('no earlier turn and no later turn is forced', repaired.length >= 3 && repaired.every((body, index) => index === 2 || unforced(body)), `tool_choice per request: ${repaired.map(body => JSON.stringify(body.tool_choice)).join(' ')}`)
  check('the tool roster and the StructuredOutput definition are byte-identical on every turn, the repair turns included', repaired.length >= 3 && repaired.every(body => JSON.stringify(body.tools) === JSON.stringify(repaired[0]!.tools)) && yieldTool(repaired[0]) !== undefined, `rosters differ across the ${repaired.length} request(s), or ${TOOL} is absent: ${repaired.map(body => JSON.stringify(yieldTool(body))?.length ?? 'absent').join(' ')}`)
  const repairedResult = toolResultOf(world, by.repaired!.launchId)
  check('the repaired helper completes', repairedResult !== null && !repairedResult.isError, JSON.stringify(repairedResult))

  console.log('\n── an explicit schema is strict by default ──')
  const exhausted = childRequests(by.exhausted!)
  const exhaustedResult = toolResultOf(world, by.exhausted!.launchId)
  check('a prose-only helper gets exactly its two repair turns', exhausted.length === 3, `the helper made ${exhausted.length} request(s); expected the first turn and two repair turns`)
  check(`on ${LEAD_MODEL}, which refuses a forced tool, the last repair turn asks plainly`, exhausted.length === 3 && exhausted.every(unforced), `tool_choice per request: ${exhausted.map(body => JSON.stringify(body.tool_choice)).join(' ')}`)
  check('with no schemaMode in the agent file the launch fails once the repair turns are spent', exhaustedResult !== null && (exhaustedResult.isError || /\bfailed\b/i.test(exhaustedResult.text)), JSON.stringify(exhaustedResult))
  const callStrictResult = toolResultOf(world, by.callstrict!.launchId)
  check('output_schema on the call with no schema_mode is strict too', callStrictResult !== null && (callStrictResult.isError || /\bfailed\b/i.test(callStrictResult.text)), JSON.stringify(callStrictResult))
  const permissive = childRequests(by.permissive!)
  const permissiveResult = toolResultOf(world, by.permissive!.launchId)
  check('schemaMode: permissive in the agent file is honoured: the same helper completes with its prose, marked as carrying no checked payload', isDeepStrictEqual(yieldTool(permissive[0])?.input_schema, DEFINITION_SCHEMA) && permissiveResult !== null && !permissiveResult.isError && permissiveResult.text.includes('PERMISSIVE-HELPER-PROSE') && /missing/i.test(permissiveResult.text), JSON.stringify(permissiveResult))

  console.log('\n── the result file and its reader ──')
  const reviewer = agentIdOf(by.definition!)
  const file = resultFileOf(reviewer)
  const record = file === null ? null : JSON.parse(readFileSync(file, 'utf8')) as unknown
  check('<agentId>.json sits beside the helper\'s transcript and holds the checked payload with status valid', file !== null && holds(record, REVIEW) && holds(record, 'valid'), `agent ${reviewer || '(not found)'}: ${file === null ? 'no result file beside the transcript' : `${basename(file)} holds ${JSON.stringify(record)}`}`)
  const repairedFile = resultFileOf(agentIdOf(by.repaired!))
  check('the repaired helper\'s result file says repaired', repairedFile !== null && holds(JSON.parse(readFileSync(repairedFile, 'utf8')), 'repaired') && holds(JSON.parse(readFileSync(repairedFile, 'utf8')), REVIEW), repairedFile === null ? 'no result file beside the transcript' : readFileSync(repairedFile, 'utf8'))
  readTurn.input.ref = `mercury://agent/${reviewer}/findings/1/title`
  await ask(READ_PARENT)
  const read = toolResultOf(world, 'c3-read-field')
  check('mercury://agent/<id>/<json-pointer> returns the one field', read !== null && !read.isError && read.text.includes('BETA-FINDING-9Z') && !read.text.includes('ALPHA-FINDING-7Q') && !read.text.includes('src/beta.ts'), `Inspect ${readTurn.input.ref} answered ${JSON.stringify(read)}`)
  missTurn.input.ref = `mercury://agent/${reviewer}/no-such-field`
  await ask(MISS_PARENT)
  const miss = toolResultOf(world, 'c3-read-miss')
  check('a pointer that matches nothing names the top-level fields', miss !== null && miss.text.includes('findings') && miss.text.includes('verdict') && !miss.text.includes('ALPHA-FINDING-7Q'), `Inspect ${missTurn.input.ref} answered ${JSON.stringify(miss)}`)
} catch (error) {
  check('the scripted journey ran to its end', false, String(error))
} finally {
  await lead.end()
  await closeWorld(world)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
