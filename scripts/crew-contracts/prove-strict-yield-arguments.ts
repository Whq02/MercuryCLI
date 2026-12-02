#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { type ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'

const WHERE = 'fix: the strict cell of the road table (src/models/roads/toolRules.ts) says where a helper\'s bound StructuredOutput is sent with provider-constrained arguments; the Anthropic road applies it per request (src/models/roads/anthropic/stream-core/wireParams.ts), a refusal that names the flag is noted and the request goes once more without it (passRetries.ts, src/engine/requests/withRetry.ts), and the result file reads the same cell (src/tools/crewmate/run/repair.ts)'
const TOOL = 'StructuredOutput'
const BETA = 'structured-outputs-2025-12-15'
const LISTED = 'claude-opus-4-6'
const UNLISTED = 'claude-sonnet-4-5'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the strict arguments proof ran past 300s: a scripted helper never settled; the last section printed above names the launch. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

const outcome = (summary: string): Record<string, unknown> => ({ outcome: 'done', summary, findings: [], unresolved: [], checks: [], recommendedNextAction: '' })
const OUTSIDE_SCHEMA = { type: 'object', properties: { code: { type: 'string', pattern: '^[A-Z]{3}$' } }, required: ['code'], additionalProperties: false }
type Launch = { key: string; opening: string; parent: string; launchId: string; input: Record<string, unknown>; child: ScriptedTurn[] }
type World = Awaited<ReturnType<typeof makeWorld>>
type Body = { model?: string; tools?: Array<{ name?: string; strict?: unknown }> }
type Seen = { body: Body; raw: string; beta: string }
const said = (words: string): string => JSON.stringify({ text: words }).slice(1, -1)
const launchOf = (key: string, input: Record<string, unknown>, child: Array<Record<string, unknown>>): Launch => {
  const opening = `S5-${key}-child-brief`
  return { key, opening, parent: `S5-${key}-parent-ask`, launchId: `s5-${key}-launch`, input: { description: `${key} helper`, prompt: opening, ...input }, child: [...child, ...Array.from({ length: 4 }, () => ({ kind: 'text', text: `${key.toUpperCase()}-EXTRA-TURN` }))].map(turn => ({ ...turn, whenSaid: opening }) as ScriptedTurn) }
}
const read = (key: string): Record<string, unknown> => ({ kind: 'tool_use', name: 'Read', id: `s5-${key}-read`, input: { file_path: 'README.md' } })
const yielded = (key: string, input: Record<string, unknown>, words: string): Record<string, unknown> => ({ kind: 'tool_use', name: TOOL, id: `s5-${key}-yield`, input, preText: words })
const scriptOf = (launches: Launch[]): ScriptedTurn[] => [
  ...launches.flatMap(launch => [
    ...launch.child,
    { kind: 'tool_use' as const, name: 'Crewmate', id: launch.launchId, input: launch.input, whenSaid: launch.parent, model: LEAD_MODEL },
    { kind: 'text' as const, text: `PARENT-SAW-${launch.key}`, whenSaid: launch.parent, model: LEAD_MODEL },
  ]),
  ...Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
]
const requestsOf = (world: World, launch: Launch): Seen[] =>
  world.fixture.requests
    .filter(request => request.raw.includes(said(launch.opening)) && !request.raw.includes(said(launch.parent)))
    .map(request => ({ body: request.body as Body, raw: request.raw, beta: request.headers['anthropic-beta'] ?? '' }))
const yieldTool = (seen: Seen | undefined): { name?: string; strict?: unknown } | undefined => seen?.body.tools?.find(tool => tool.name === TOOL)
const fileOf = (world: World, launch: Launch): { road?: { strictArguments?: unknown; unconstrainedWhy?: unknown } } | null => {
  const projects = join(world.config, 'projects')
  for (const file of readdirSync(projects, { recursive: true }) as string[]) {
    const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
    if (!match || !readFileSync(join(projects, file), 'utf8').includes(launch.opening)) continue
    const transcript = findFiles(projects, `agent-${match[1]}.jsonl`)[0]
    const record = transcript === undefined ? undefined : join(dirname(transcript), `${match[1]}.json`)
    return record !== undefined && existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : null
  }
  return null
}
const drive = async (world: World, launches: Launch[]): Promise<void> => {
  const session = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate'])
  let outcomes = 0
  try {
    for (const launch of launches) {
      session.submit(launch.parent)
      outcomes++
      await session.waitFor(`the lead settled "${launch.parent}"`, () => session.frames.filter(row => row.type === 'outcome').length >= outcomes)
    }
  } finally {
    await session.end()
  }
}

const listed = launchOf('listed', { model: LISTED }, [read('listed'), yielded('listed', outcome('the listed helper is done'), 'LISTED-REPORT-WORDS')])
const unlisted = launchOf('unlisted', { model: UNLISTED }, [read('unlisted'), yielded('unlisted', outcome('the unlisted helper is done'), 'UNLISTED-REPORT-WORDS')])
const outside = launchOf('outside', { model: LISTED, output_schema: OUTSIDE_SCHEMA }, [yielded('outside', { code: 'ABC' }, 'OUTSIDE-REPORT-WORDS')])
const first = await makeWorld('crew-strict-arguments', scriptOf([listed, unlisted, outside]), { repairAsks: 'script' })
try {
  await drive(first, [listed, unlisted, outside])

  console.log('\n── a listed model and a schema inside the subset: constrained from the first request ──')
  const sent = requestsOf(first, listed)
  check(`a helper on ${LISTED} sends ${TOOL} with strict: true on every request, the first included`, sent.length === 2 && sent.every(request => yieldTool(request)?.strict === true), `the helper made ${sent.length} request(s); strict per request: ${sent.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  check('the structured-outputs beta header rides beside it', sent.length > 0 && sent.every(request => request.beta.split(',').map(part => part.trim()).includes(BETA)), `anthropic-beta per request: ${sent.map(request => request.beta || '(none)').join(' | ')}`)
  check('no other tool gains the flag', sent.length > 0 && sent.every(request => (request.body.tools ?? []).every(tool => tool.name === TOOL || tool.strict === undefined)), `tools carrying strict: ${[...new Set(sent.flatMap(request => (request.body.tools ?? []).filter(tool => tool.strict !== undefined).map(tool => tool.name)))].join(' ')}`)
  check('the tool definitions are the same bytes on every request of the run', sent.length === 2 && JSON.stringify(sent[0]!.body.tools) === JSON.stringify(sent[1]!.body.tools), 'the roster or a definition changed between the helper\'s requests')
  check('the result file says the arguments were constrained', fileOf(first, listed)?.road?.strictArguments === true && fileOf(first, listed)?.road?.unconstrainedWhy === undefined, JSON.stringify(fileOf(first, listed)?.road))

  console.log('\n── outside the list or outside the subset: not sent, and the file says why ──')
  const plain = requestsOf(first, unlisted)
  check(`a helper on ${UNLISTED}, which the strict page does not list, sends no flag and no header for it`, plain.length === 2 && plain.every(request => yieldTool(request) !== undefined && yieldTool(request)!.strict === undefined && !request.beta.includes(BETA)), `strict per request: ${plain.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}; anthropic-beta: ${plain.map(request => request.beta || '(none)').join(' | ')}`)
  check('its result file says unconstrained and names the model as the reason', fileOf(first, unlisted)?.road?.strictArguments === false && /model/i.test(String(fileOf(first, unlisted)?.road?.unconstrainedWhy)), JSON.stringify(fileOf(first, unlisted)?.road))
  const loose = requestsOf(first, outside)
  check('a schema outside the subset (a pattern) is sent without the flag on a listed model', loose.length >= 1 && loose.every(request => yieldTool(request) !== undefined && yieldTool(request)!.strict === undefined), `strict per request: ${loose.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  check('its result file says unconstrained and names the schema as the reason', fileOf(first, outside)?.road?.strictArguments === false && /pattern/i.test(String(fileOf(first, outside)?.road?.unconstrainedWhy)), JSON.stringify(fileOf(first, outside)?.road))
  check('the call is still validated here: the launch completes with its checked payload', toolResultOf(first, outside.launchId)?.isError === false && toolResultOf(first, outside.launchId)!.text.includes('<structured status="valid">'), JSON.stringify(toolResultOf(first, outside.launchId))?.slice(0, 300))
} catch (error) {
  check('the first journey ran to its end', false, String(error))
} finally {
  await closeWorld(first)
}

const refused = launchOf('refused', { model: LISTED }, [{ kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'tools.36.custom.strict: Extra inputs are not permitted' }, read('refused'), yielded('refused', outcome('the helper finished after the refusal'), 'REFUSED-REPORT-WORDS')])
const after = launchOf('after', { model: LISTED }, [yielded('after', outcome('a later helper in the same session'), 'AFTER-REPORT-WORDS')])
const second = await makeWorld('crew-strict-refused', scriptOf([refused, after]), { repairAsks: 'script' })
try {
  await drive(second, [refused, after])

  console.log('\n── a provider that refuses the flag never fails a helper ──')
  const tried = requestsOf(second, refused)
  check('the first request carried the flag and was refused by name', tried.length >= 1 && yieldTool(tried[0])?.strict === true, `the helper made ${tried.length} request(s); the first carried strict ${JSON.stringify(yieldTool(tried[0])?.strict)}`)
  check('the same request goes once more without the flag', tried.length >= 2 && yieldTool(tried[1]) !== undefined && yieldTool(tried[1])!.strict === undefined && JSON.stringify((tried[0]!.body as { messages?: unknown }).messages) === JSON.stringify((tried[1]!.body as { messages?: unknown }).messages), `the second request ${tried[1] === undefined ? 'was never made' : `carried strict ${JSON.stringify(yieldTool(tried[1])?.strict)}`}`)
  check('the helper finishes its work: the refusal cost one request and nothing else', tried.length === 4 && toolResultOf(second, refused.launchId)?.isError === false && toolResultOf(second, refused.launchId)!.text.includes('REFUSED-REPORT-WORDS'), `the helper made ${tried.length} request(s); result: ${JSON.stringify(toolResultOf(second, refused.launchId))?.slice(0, 300)}`)
  check('no later request of that helper carries the flag', tried.slice(1).every(request => yieldTool(request)?.strict === undefined), `strict per request: ${tried.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  check('its result file says unconstrained and why', fileOf(second, refused)?.road?.strictArguments === false && /refused/i.test(String(fileOf(second, refused)?.road?.unconstrainedWhy)), JSON.stringify(fileOf(second, refused)?.road))
  const later = requestsOf(second, after)
  check('the road stays unconstrained for the session: a later helper sends no flag from its first request', later.length === 1 && yieldTool(later[0]) !== undefined && yieldTool(later[0])!.strict === undefined, `the later helper made ${later.length} request(s); strict ${later.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
} catch (error) {
  check('the refusal journey ran to its end', false, String(error))
} finally {
  await closeWorld(second)
}

const main = await makeWorld('crew-strict-main', [
  { kind: 'tool_use', name: TOOL, id: 's5-main-yield', input: { answer: 'the main session answers' }, model: LEAD_MODEL },
  { kind: 'text', text: 'MAIN-CLOSING-WORDS', model: LEAD_MODEL },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const own = bootLead(main, ['--sovereign', '--session-id', randomUUID(), '--model', LISTED, '--schema', JSON.stringify({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false })], ['Read'])
try {
  console.log('\n── the main session\'s own StructuredOutput is left as it is ──')
  own.submit('S5-main-session-ask')
  await own.waitFor('the main session settled its turn', () => own.frames.some(row => row.type === 'outcome'))
  const mine = main.fixture.requests.filter(request => request.raw.includes('S5-main-session-ask')).map(request => request.body as Body)
  check('a session run with --schema sends its StructuredOutput with no strict flag', mine.length >= 1 && mine.every(body => body.tools?.some(tool => tool.name === TOOL) === true && body.tools.every(tool => tool.strict === undefined)), `the main session made ${mine.length} request(s); strict: ${mine.map(body => JSON.stringify(body.tools?.find(tool => tool.name === TOOL)?.strict)).join(' ')}`)
} catch (error) {
  check('the main-session journey ran to its end', false, String(error))
} finally {
  await own.end()
  await closeWorld(main)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
