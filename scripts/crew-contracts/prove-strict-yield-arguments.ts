#!/usr/bin/env bun
import { proofHome as HOME } from '../lib/hermetic.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { type ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeWorld, ROOT, toolResultOf } from '../crew/crew-world.ts'

const WHERE = 'fix: the strict cell of the road table (src/models/roads/toolRules.ts) says where a helper\'s bound StructuredOutput is sent with provider-constrained arguments, by modelSupportsStructuredOutputs and the subset; the decision is made at a conversation\'s first request and held on its ask (withStrictTool in src/models/roads/anthropic/strictTools.ts, called from stream-core/wireParams.ts); a refused flagged request goes once more without flag and header inside the pass (stream-core/passRetries.ts) and is remembered per model only when that resend is accepted; the result file says what the run\'s requests carried (src/tools/crewmate/run/repair.ts)'
const TOOL = 'StructuredOutput'
const BETA = 'structured-outputs-2025-12-15'
const LISTED = 'claude-opus-4-6'
const OTHER = 'claude-opus-5'
const UNLISTED = 'claude-sonnet-4'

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
type Road = { strictArguments?: unknown; unconstrainedWhy?: unknown; strict?: { flagged?: unknown; plain?: unknown; resend?: { outcome?: unknown; words?: unknown } } }
const fileOf = (world: World, launch: Launch): { road?: Road } | null => {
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
type Session = ReturnType<typeof bootLead>
const drive = async (world: World, asks: Array<{ parent: string }>, before: (session: Session) => Promise<void> = async () => {}): Promise<void> => {
  const session = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'ResumeCrewmate'])
  let outcomes = 0
  try {
    for (const ask of asks) {
      session.submit(ask.parent)
      outcomes++
      await session.waitFor(`the lead settled "${ask.parent}"`, () => session.frames.filter(row => row.type === 'outcome').length >= outcomes)
    }
    await before(session)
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
  check('the result file says the arguments were constrained, and how many of the run\'s requests carried the flag', fileOf(first, listed)?.road?.strictArguments === true && fileOf(first, listed)?.road?.unconstrainedWhy === undefined && fileOf(first, listed)?.road?.strict?.flagged === 2 && fileOf(first, listed)?.road?.strict?.plain === 0 && fileOf(first, listed)?.road?.strict?.resend === undefined, JSON.stringify(fileOf(first, listed)?.road))

  console.log('\n── outside the list or outside the subset: not sent, and the file says why ──')
  const plain = requestsOf(first, unlisted)
  check(`a helper on ${UNLISTED}, which the structured-outputs fact does not name, sends no flag and no header for it`, plain.length === 2 && plain.every(request => yieldTool(request) !== undefined && yieldTool(request)!.strict === undefined && !request.beta.includes(BETA)), `strict per request: ${plain.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}; anthropic-beta: ${plain.map(request => request.beta || '(none)').join(' | ')}`)
  check('its result file says unconstrained and names the model as the reason', fileOf(first, unlisted)?.road?.strictArguments === false && /model/i.test(String(fileOf(first, unlisted)?.road?.unconstrainedWhy)) && fileOf(first, unlisted)?.road?.strict?.flagged === 0 && fileOf(first, unlisted)?.road?.strict?.plain === 2, JSON.stringify(fileOf(first, unlisted)?.road))
  const loose = requestsOf(first, outside)
  check('a schema outside the subset (a pattern) is sent without the flag on a listed model', loose.length >= 1 && loose.every(request => yieldTool(request) !== undefined && yieldTool(request)!.strict === undefined), `strict per request: ${loose.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  check('its result file says unconstrained and names the schema as the reason', fileOf(first, outside)?.road?.strictArguments === false && /pattern/i.test(String(fileOf(first, outside)?.road?.unconstrainedWhy)), JSON.stringify(fileOf(first, outside)?.road))
  check('the call is still validated here: the launch completes with its checked payload', toolResultOf(first, outside.launchId)?.isError === false && toolResultOf(first, outside.launchId)!.text.includes('<structured status="valid">'), JSON.stringify(toolResultOf(first, outside.launchId))?.slice(0, 300))
} catch (error) {
  check('the first journey ran to its end', false, String(error))
} finally {
  await closeWorld(first)
}

const NAMED = 'tools.36.custom.strict: Extra inputs are not permitted'
const held = launchOf('held', { model: LISTED, name: 'held' }, [yielded('held', outcome('the held helper, first run'), 'HELD-FIRST-REPORT'), yielded('held-again', outcome('the held helper, second run'), 'HELD-SECOND-REPORT')])
const refused = launchOf('refused', { model: LISTED }, [{ kind: 'error', status: 400, errorType: 'invalid_request_error', message: NAMED }, read('refused'), yielded('refused', outcome('the helper finished after the refusal'), 'REFUSED-REPORT-WORDS')])
const after = launchOf('after', { model: LISTED }, [yielded('after', outcome('a later helper on the same model'), 'AFTER-REPORT-WORDS')])
const other = launchOf('other', { model: OTHER }, [yielded('other', outcome('a later helper on another model'), 'OTHER-REPORT-WORDS')])
const mid = launchOf('mid', { model: 'claude-sonnet-5' }, [read('mid'), { kind: 'error', status: 400, errorType: 'invalid_request_error', message: NAMED }, yielded('mid', outcome('the helper finished after a refusal in mid-conversation'), 'MID-REPORT-WORDS')])
const own = launchOf('own', { model: 'claude-haiku-4-5' }, [read('own'), { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' }])
const RESUME = { parent: 'S5-held-resume-ask' }
const second = await makeWorld('crew-strict-refused', [
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 's5-held-resume', input: { to: 'held', message: 'HELD-SECOND-ASK' }, whenSaid: RESUME.parent, model: LEAD_MODEL },
  { kind: 'text', text: 'PARENT-RESUMED-held', whenSaid: RESUME.parent, model: LEAD_MODEL },
  ...scriptOf([held, refused, after, other, mid, own]),
], { repairAsks: 'script' })
try {
  await drive(second, [held, refused, after, other, mid, own, RESUME], async session => {
    await session.waitFor('the resumed held helper sent its second request', () => requestsOf(second, held).some(request => request.raw.includes('HELD-SECOND-ASK')))
    await session.waitFor('the resumed held helper wrote its second result file', () => (fileOf(second, held) as { data?: { summary?: unknown } } | null)?.data?.summary === 'the held helper, second run')
  })
  const heldRequests = requestsOf(second, held)

  console.log('\n── a provider that refuses the flag never fails a helper ──')
  const tried = requestsOf(second, refused)
  check('the first request carried the flag and was refused by name', tried.length >= 1 && yieldTool(tried[0])?.strict === true && tried[0]!.beta.includes(BETA), `the helper made ${tried.length} request(s); the first carried strict ${JSON.stringify(yieldTool(tried[0])?.strict)}`)
  check('the same request goes once more without the flag and without the header', tried.length >= 2 && yieldTool(tried[1]) !== undefined && yieldTool(tried[1])!.strict === undefined && !tried[1]!.beta.includes(BETA) && JSON.stringify((tried[0]!.body as { messages?: unknown }).messages) === JSON.stringify((tried[1]!.body as { messages?: unknown }).messages), `the second request ${tried[1] === undefined ? 'was never made' : `carried strict ${JSON.stringify(yieldTool(tried[1])?.strict)} and anthropic-beta ${tried[1].beta || '(none)'}`}`)
  check('the helper finishes its work: the refusal cost one request and nothing else', tried.length === 3 && toolResultOf(second, refused.launchId)?.isError === false && toolResultOf(second, refused.launchId)!.text.includes('REFUSED-REPORT-WORDS'), `the helper made ${tried.length} request(s); result: ${JSON.stringify(toolResultOf(second, refused.launchId))?.slice(0, 300)}`)
  check('no later request of that helper carries the flag or the header', tried.slice(1).every(request => yieldTool(request)?.strict === undefined && !request.beta.includes(BETA)), `strict per request: ${tried.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  const refusedRoad = fileOf(second, refused)?.road
  check('its result file says unconstrained, why, in whose words, and what its requests carried', refusedRoad?.strictArguments === false && /refused/i.test(String(refusedRoad.unconstrainedWhy)) && String(refusedRoad.unconstrainedWhy).includes('in this run of Mercury') && !/session/i.test(String(refusedRoad.unconstrainedWhy)) && refusedRoad.strict?.flagged === 1 && refusedRoad.strict.plain === 2 && refusedRoad.strict.resend?.outcome === 'accepted' && String(refusedRoad.strict.resend.words).includes(NAMED), JSON.stringify(refusedRoad))

  console.log('\n── the refusal is remembered for that model, for conversations that start after it ──')
  const later = requestsOf(second, after)
  check(`a later helper on ${LISTED} sends no flag from its first request`, later.length === 1 && yieldTool(later[0]) !== undefined && yieldTool(later[0])!.strict === undefined && !later[0]!.beta.includes(BETA), `the later helper made ${later.length} request(s); strict ${later.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  const elsewhere = requestsOf(second, other)
  check(`a later helper on ${OTHER} still sends the flag: the refusal is not the whole road's`, elsewhere.length === 1 && yieldTool(elsewhere[0])?.strict === true && elsewhere[0]!.beta.includes(BETA) && fileOf(second, other)?.road?.strictArguments === true, `the helper on ${OTHER} made ${elsewhere.length} request(s); strict ${elsewhere.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}; file ${JSON.stringify(fileOf(second, other)?.road)}`)
  check('a helper that was flagged before the refusal keeps its flag when it is resumed after it: the decision is the conversation\'s', heldRequests.length === 2 && heldRequests.every(request => yieldTool(request)?.strict === true && request.beta.includes(BETA)) && JSON.stringify(heldRequests[0]!.body.tools) === JSON.stringify(heldRequests[1]!.body.tools) && fileOf(second, held)?.road?.strictArguments === true, `the held helper made ${heldRequests.length} request(s); strict per request: ${heldRequests.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}; file ${JSON.stringify(fileOf(second, held)?.road)}`)

  console.log('\n── in the middle of a conversation ──')
  const midway = requestsOf(second, mid)
  const midRoad = fileOf(second, mid)?.road
  check('a 400 that names the flag after an accepted flagged request is resent once without it, and the helper finishes', midway.length === 3 && yieldTool(midway[0])?.strict === true && yieldTool(midway[1])?.strict === true && yieldTool(midway[2]) !== undefined && yieldTool(midway[2])!.strict === undefined && !midway[2]!.beta.includes(BETA) && toolResultOf(second, mid.launchId)?.isError === false && toolResultOf(second, mid.launchId)!.text.includes('MID-REPORT-WORDS'), `the helper made ${midway.length} request(s); strict per request: ${midway.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}; result: ${JSON.stringify(toolResultOf(second, mid.launchId))?.slice(0, 200)}`)
  check('its result file says the refusal happened and what the run\'s requests carried', midRoad?.strictArguments === false && /refused/i.test(String(midRoad.unconstrainedWhy)) && midRoad.strict?.flagged === 2 && midRoad.strict.plain === 1 && midRoad.strict.resend?.outcome === 'accepted', JSON.stringify(midRoad))
  const ownway = requestsOf(second, own)
  const ownRoad = fileOf(second, own)?.road
  check('a 400 that does not name the flag after an accepted flagged request is not resent: it goes to the recovery it always had, with the tools unchanged', ownway.length === 2 && ownway.every(request => yieldTool(request)?.strict === true) && JSON.stringify(ownway[0]!.body.tools) === JSON.stringify(ownway[1]!.body.tools), `the helper made ${ownway.length} request(s); strict per request: ${ownway.map(request => JSON.stringify(yieldTool(request)?.strict)).join(' ')}`)
  check('its result file says the arguments stayed constrained and that no resend was made', ownRoad?.strictArguments === true && ownRoad.strict?.flagged === 2 && ownRoad.strict.plain === 0 && ownRoad.strict.resend === undefined, JSON.stringify(ownRoad))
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
const mainSession = bootLead(main, ['--sovereign', '--session-id', randomUUID(), '--model', LISTED, '--schema', JSON.stringify({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false })], ['Read'])
try {
  console.log('\n── the main session\'s own StructuredOutput is left as it is ──')
  mainSession.submit('S5-main-session-ask')
  await mainSession.waitFor('the main session settled its turn', () => mainSession.frames.some(row => row.type === 'outcome'))
  const mine = main.fixture.requests.filter(request => request.raw.includes('S5-main-session-ask')).map(request => request.body as Body)
  check('a session run with --schema sends its StructuredOutput with no strict flag', mine.length >= 1 && mine.every(body => body.tools?.some(tool => tool.name === TOOL) === true && body.tools.every(tool => tool.strict === undefined)), `the main session made ${mine.length} request(s); strict: ${mine.map(body => JSON.stringify(body.tools?.find(tool => tool.name === TOOL)?.strict)).join(' ')}`)
} catch (error) {
  check('the main-session journey ran to its end', false, String(error))
} finally {
  await mainSession.end()
  await closeWorld(main)
}

const CASE_SCHEMA = { type: 'object', properties: { level: { type: 'string', enum: ['low', 'high'] }, twin: { type: 'string', enum: ['Ab', 'aB'] } }, required: ['level', 'twin'], additionalProperties: false }
const cased = await makeWorld('crew-strict-main-case', [
  { kind: 'tool_use', name: TOOL, id: 's5-case-first', input: { level: 'HIGH', twin: 'aB' }, model: LEAD_MODEL },
  { kind: 'text', text: 'CASE-FIRST-CLOSING', model: LEAD_MODEL },
  { kind: 'tool_use', name: TOOL, id: 's5-case-twins', input: { level: 'low', twin: 'AB' }, model: LEAD_MODEL },
  { kind: 'tool_use', name: TOOL, id: 's5-case-exact', input: { level: 'low', twin: 'Ab' }, model: LEAD_MODEL },
  { kind: 'text', text: 'CASE-SECOND-CLOSING', model: LEAD_MODEL },
  ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'FIXTURE-SPARE-TURN' })),
])
const casedSession = bootLead(cased, ['--sovereign', '--session-id', randomUUID(), '--model', LISTED, '--schema', JSON.stringify(CASE_SCHEMA)], ['Read'])
try {
  console.log('\n── a main session run with --schema takes a value off by case as the member ──')
  const CASE = 'conformEnumCase (src/tools/structured-output/enumCase.ts) runs in the bound tool\'s call (getSchemaBoundStructuredOutputTool in src/tools/structured-output/StructuredOutputTool.ts), which the main session\'s --schema shares: a string that is no member and matches exactly one member when case is ignored is delivered as that member; an exact member is left alone; a string that matches two members is refused as on 1.1.2'
  const settledOutcomes = (): Array<Record<string, unknown>> => casedSession.frames.filter(row => row.type === 'outcome') as Array<Record<string, unknown>>
  casedSession.submit('S5-case-first-ask')
  await casedSession.waitFor('the main session settled its first turn', () => settledOutcomes().length >= 1)
  const firstOutcome = JSON.stringify(settledOutcomes()[0])
  check('a value off by case arrives as the member, and an exact member is unchanged', firstOutcome.includes('"level":"high"') && firstOutcome.includes('"twin":"aB"') && !firstOutcome.includes('"level":"HIGH"'), `${firstOutcome.slice(0, 500)} — ${CASE}`)
  casedSession.submit('S5-case-second-ask')
  await casedSession.waitFor('the main session settled its second turn', () => settledOutcomes().length >= 2)
  const secondOutcome = JSON.stringify(settledOutcomes()[1])
  const corrections = cased.fixture.requests.filter(request => request.raw.includes('s5-case-twins') && /does not match the required schema/i.test(request.raw))
  check('an enum whose members differ only by case is not guessed: the call is refused as on 1.1.2, and the exact member given next is the result', corrections.length >= 1 && secondOutcome.includes('"twin":"Ab"') && secondOutcome.includes('"level":"low"'), `requests carrying the refusal: ${corrections.length}; ${secondOutcome.slice(0, 500)} — ${CASE}`)
} catch (error) {
  check('the main-session case journey ran to its end', false, String(error))
} finally {
  await casedSession.end()
  await closeWorld(cased)
}
{
  process.env.MERCURY_HOME = HOME
  process.env.MERCURY_DAEMON_DIR = join(HOME, 'daemon')
  process.env.MERCURY_CREDENTIAL_STORE = 'file'
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
  for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MAX_RETRIES', 'MERCURY_MODEL', 'NODE_ENV', 'MERCURY_AUTH_SCOPE_DIR']) delete process.env[name]
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  ;(await import('../../src/boot/process-state/processState.ts')).setIsInteractive(false)
  const { anthropicCallModel } = await import('../../src/models/roads/anthropic/streamCore.ts')
  const { strictArgumentsOf } = await import('../../src/models/roads/toolRules.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { getSchemaBoundStructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
  const { CREWMATE_OUTCOME_SCHEMA } = await import('../../src/tools/structured-output/crewmateOutcome.ts')
  type Row = Record<string, unknown>
  type Reply = 'ok' | { status: number; type: string; message: string; headers?: Record<string, string> }
  type Sent = { strict: boolean; beta: boolean; tools: string; at: number }
  const ANSWER_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
  const HEADER_WORDS = `Unexpected value(s) \`${BETA}\` for the \`anthropic-beta\` header. Please consult our documentation at platform.claude.com/docs or try again without the header.`
  const COMPLEX_WORDS = 'Schema is too complex for compilation.'
  const LONG_WORDS = 'prompt is too long: 250000 tokens > 200000 maximum'
  const LEASES_WORDS = 'tools.12.custom.input_schema.properties.strict_leases: Extra inputs are not permitted'
  const bad = (message: string): Reply => ({ status: 400, type: 'invalid_request_error', message })
  const DOWN: Reply = { status: 500, type: 'api_error', message: 'Internal server error' }
  const frames = (model: string): string[] => {
    const event = (name: string, body: unknown): string => `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
    const usage = { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }
    return [
      event('message_start', { type: 'message_start', message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } }),
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${randomUUID().slice(0, 8)}`, name: TOOL, input: {} } }),
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(outcome('the lane fixture is done')) } }),
      event('content_block_stop', { type: 'content_block_stop', index: 0 }),
      event('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { ...usage, output_tokens: 40 } }),
      event('message_stop', { type: 'message_stop' }),
    ]
  }
  const answer = (model: string, reply: Reply): Response => {
    if (reply !== 'ok') return new Response(JSON.stringify({ type: 'error', error: { type: reply.type, message: reply.message } }), { status: reply.status, headers: { 'content-type': 'application/json', 'request-id': 'req_strict_net', ...(reply.headers ?? {}) } })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames(model)) controller.enqueue(new TextEncoder().encode(frame))
        controller.close()
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_strict_net' } })
  }
  type Ask = { name: string; schema: unknown }
  const askOf = (schema: unknown = CREWMATE_OUTCOME_SCHEMA): Ask => ({ name: TOOL, schema })
  const request = async (model: string, ask: Ask | undefined, replies: Reply[], maxRetries = 0): Promise<{ sent: Sent[]; error: string }> => {
    const bound = getSchemaBoundStructuredOutputTool((ask?.schema ?? CREWMATE_OUTCOME_SCHEMA) as object)
    if (!bound.ok) throw new Error(bound.error)
    const sent: Sent[] = []
    const fetchOverride = async (input: unknown, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers)
      const text = input instanceof Request ? await input.clone().text() : typeof init?.body === 'string' ? init.body : ''
      const tools = ((JSON.parse(text || '{}') as { tools?: Array<{ name?: string; strict?: unknown }> }).tools ?? [])
      sent.push({ strict: tools.find(tool => tool.name === TOOL)?.strict === true, beta: (headers.get('anthropic-beta') ?? '').includes(BETA), tools: JSON.stringify(tools), at: Date.now() })
      return answer(model, replies.shift() ?? 'ok')
    }
    const call = {
      messages: [{ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: 'Report and call the tool.' } }],
      systemPrompt: asSystemPrompt(['Only answer the request.']),
      thinkingConfig: { type: 'disabled' },
      tools: [bound.tool],
      signal: new AbortController().signal,
      options: { model, querySource: 'sdk', agentId: 'a-strict-net', onWait: () => {}, isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], fetchOverride, maxRetries, ...(ask !== undefined ? { strictTool: ask } : {}) },
    }
    const errors: string[] = []
    for await (const item of anthropicCallModel(call as never) as AsyncGenerator<Row>) {
      if (item.type === 'assistant' && item.isApiErrorMessage === true) errors.push(JSON.stringify(((item.message as Row).content as Array<{ text?: string }>).map(block => block.text ?? '')))
    }
    return { sent, error: errors.join(' | ') }
  }
  const shape = (sent: Sent[]): string => sent.map(one => `${one.strict ? 'flag' : 'plain'}${one.beta ? '+header' : ''}`).join(' ') || '(no request)'
  const cellOf = (model: string, schema: unknown = CREWMATE_OUTCOME_SCHEMA): { strictArguments: boolean; unconstrainedWhy?: string } => strictArgumentsOf('anthropic', { model, schema })
  const NET = 'the one resend lives in the pass operation (strictResendOwed and the send in src/models/roads/anthropic/stream-core/passRetries.ts with strictTools.ts): any 4xx but 401 and 429 on a flagged request before the conversation\'s first accepted flagged request; after it, only a 4xx that names the flag as a whole word or the header; a 5xx only on an endpoint that is not Anthropic\'s own and only until it has accepted one flagged request. The refusal is recorded (noteStrictRefusal in src/models/roads/toolRules.ts) only when the resend is accepted: per model when the words name the flag or the header, for that model and schema otherwise'

  console.log('\n── the cell: one door for the model question, and what the page documents for the schema ──')
  check('a model the structured-outputs fact names is constrained, the ones the old list lacked included', cellOf('claude-opus-4-1').strictArguments && cellOf('claude-sonnet-4-5').strictArguments && cellOf('claude-opus-4-8').strictArguments, `${JSON.stringify(cellOf('claude-opus-4-1'))} ${JSON.stringify(cellOf('claude-sonnet-4-5'))} ${JSON.stringify(cellOf('claude-opus-4-8'))} — the Anthropic strict cell asks modelSupportsStructuredOutputs (src/models/facts/capabilities.ts) and keeps no model list of its own`)
  check('a model it does not name is not, and the reason names structured outputs', !cellOf(UNLISTED).strictArguments && /structured outputs/i.test(String(cellOf(UNLISTED).unconstrainedWhy)), JSON.stringify(cellOf(UNLISTED)))
  const emptyEnum = { type: 'object', properties: { kind: { type: 'string', enum: [] } }, required: ['kind'], additionalProperties: false }
  const strayRequired = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer', 'missing'], additionalProperties: false }
  check('an enum with no member is outside the subset', !cellOf(LISTED, emptyEnum).strictArguments && /enum/i.test(String(cellOf(LISTED, emptyEnum).unconstrainedWhy)), `${JSON.stringify(cellOf(LISTED, emptyEnum))} — strictSubsetProblem in src/models/roads/toolRules.ts`)
  check('a required key that names no property is outside the subset', !cellOf(LISTED, strayRequired).strictArguments && /missing/.test(String(cellOf(LISTED, strayRequired).unconstrainedWhy)), `${JSON.stringify(cellOf(LISTED, strayRequired))} — strictSubsetProblem in src/models/roads/toolRules.ts`)

  console.log('\n── on the provider\'s own endpoint a 5xx never drops the flag ──')
  const ownEndpoint = await request('claude-haiku-5-5', askOf(), [DOWN, 'ok'], 1)
  check('a 500 on the first flagged request is retried as it always was, with the flag and the header', ownEndpoint.sent.length === 2 && ownEndpoint.sent.every(one => one.strict && one.beta), `${shape(ownEndpoint.sent)} — ${NET}`)

  process.env.ANTHROPIC_BASE_URL = 'https://gateway.fixture.invalid'
  console.log('\n── an endpoint that is not the provider\'s own: the net under the flag ──')
  const byHeader = await request(LISTED, askOf(), [bad(HEADER_WORDS), 'ok'])
  check('a 400 that names only the header: one resend without the flag and the header, and the request is served', shape(byHeader.sent) === 'flag+header plain' && byHeader.error === '', `${shape(byHeader.sent)} · error ${byHeader.error || '(none)'} — ${NET}`)
  check('it is remembered for that model, in the right words, and for no other model', !cellOf(LISTED).strictArguments && String(cellOf(LISTED).unconstrainedWhy).includes('in this run of Mercury') && !cellOf(LISTED, ANSWER_SCHEMA).strictArguments && cellOf(OTHER).strictArguments, `${LISTED}: ${JSON.stringify(cellOf(LISTED))}; another schema: ${JSON.stringify(cellOf(LISTED, ANSWER_SCHEMA))}; ${OTHER}: ${JSON.stringify(cellOf(OTHER))} — ${NET}`)
  const startsPlain = await request(LISTED, askOf(), ['ok'])
  check('a conversation that starts after it on that model sends no flag', shape(startsPlain.sent) === 'plain', shape(startsPlain.sent))
  const byComplexity = await request(OTHER, askOf(), [bad(COMPLEX_WORDS), 'ok'])
  check('a 400 that names neither (the schema is too complex): one resend, served', shape(byComplexity.sent) === 'flag+header plain' && byComplexity.error === '', `${shape(byComplexity.sent)} · error ${byComplexity.error || '(none)'} — ${NET}`)
  check('it is remembered for that schema on that model alone: another schema keeps the flag', !cellOf(OTHER).strictArguments && cellOf(OTHER, ANSWER_SCHEMA).strictArguments, `same schema: ${JSON.stringify(cellOf(OTHER))}; another schema: ${JSON.stringify(cellOf(OTHER, ANSWER_SCHEMA))} — ${NET}`)
  const byLeases = await request('claude-haiku-4-5', askOf(), [bad(LEASES_WORDS), bad(LEASES_WORDS)])
  check('a 400 about a property named strict_leases, the same on both sends: one resend and nothing is remembered', shape(byLeases.sent) === 'flag+header plain' && byLeases.error.includes('strict_leases') && cellOf('claude-haiku-4-5').strictArguments, `${shape(byLeases.sent)} · error ${byLeases.error.slice(0, 120) || '(none)'} · cell ${JSON.stringify(cellOf('claude-haiku-4-5'))} — ${NET}`)
  const gatewayDown = await request('claude-opus-4-1', askOf(), [DOWN, 'ok'], 1)
  check('a gateway 500 on the first flagged request: one resend without the flag before any backoff, served', shape(gatewayDown.sent) === 'flag+header plain' && gatewayDown.error === '' && gatewayDown.sent[1]!.at - gatewayDown.sent[0]!.at < 300, `${shape(gatewayDown.sent)} · ${gatewayDown.sent.length === 2 ? `${gatewayDown.sent[1]!.at - gatewayDown.sent[0]!.at} ms apart` : ''} · error ${gatewayDown.error || '(none)'} — ${NET}`)
  check('and it is remembered for that schema on that model', !cellOf('claude-opus-4-1').strictArguments && cellOf('claude-opus-4-1', ANSWER_SCHEMA).strictArguments, `${JSON.stringify(cellOf('claude-opus-4-1'))}; another schema: ${JSON.stringify(cellOf('claude-opus-4-1', ANSWER_SCHEMA))}`)

  console.log('\n── a 400 that is not about the flag ──')
  const control = await request('claude-sonnet-5', undefined, [bad(LONG_WORDS)])
  const fresh = askOf()
  const tooLong = await request('claude-sonnet-5', fresh, [bad(LONG_WORDS), bad(LONG_WORDS)])
  check('before the conversation\'s first accepted flagged request it is resent once, and the same error goes down the road an unflagged request takes', shape(tooLong.sent) === 'flag+header plain' && tooLong.error !== '' && tooLong.error === control.error, `${shape(tooLong.sent)} · error ${tooLong.error.slice(0, 160)} · an unflagged request's error ${control.error.slice(0, 160)} — ${NET}`)
  check('nothing is remembered: the cell still answers yes', cellOf('claude-sonnet-5').strictArguments, JSON.stringify(cellOf('claude-sonnet-5')))
  const sameAgain = await request('claude-sonnet-5', fresh, [bad(LONG_WORDS)])
  check('the same answer to that conversation\'s next flagged request is not resent a second time', shape(sameAgain.sent) === 'flag+header' && sameAgain.error === control.error, `${shape(sameAgain.sent)} — ${NET}`)
  const served = await request('claude-sonnet-5', fresh, ['ok'])
  const midLong = await request('claude-sonnet-5', fresh, [bad(LONG_WORDS)])
  const afterLong = await request('claude-sonnet-5', fresh, ['ok'])
  check('after an accepted flagged request a prompt-too-long 400 is answered by its own recovery: no resend, and the tools are the same bytes before and after', shape(served.sent) === 'flag+header' && shape(midLong.sent) === 'flag+header' && midLong.error === control.error && shape(afterLong.sent) === 'flag+header' && served.sent[0]!.tools === afterLong.sent[0]!.tools, `served ${shape(served.sent)} · the 400 ${shape(midLong.sent)} · after ${shape(afterLong.sent)} — ${NET}`)
  const gatewayLater = await request('claude-sonnet-5', fresh, [DOWN, 'ok'], 1)
  check('once the endpoint has accepted a flagged request a 500 is retried as it always was, with the flag', gatewayLater.sent.length === 2 && gatewayLater.sent.every(one => one.strict && one.beta), `${shape(gatewayLater.sent)} — ${NET}`)

  console.log('\n── the flag belongs to the conversation ──')
  const running = askOf()
  const runningFirst = await request('claude-sonnet-5-5', running, ['ok'])
  const refusedLater = await request('claude-sonnet-5-5', askOf(), [bad(NAMED), 'ok'])
  const runningNext = await request('claude-sonnet-5-5', running, ['ok'])
  const startedAfter = await request('claude-sonnet-5-5', askOf(), ['ok'])
  check('a refusal another helper met does not change a helper already running: its next request carries the flag and the same tools', shape(runningFirst.sent) === 'flag+header' && shape(refusedLater.sent) === 'flag+header plain' && shape(runningNext.sent) === 'flag+header' && runningFirst.sent[0]!.tools === runningNext.sent[0]!.tools, `running ${shape(runningFirst.sent)} · the other helper ${shape(refusedLater.sent)} · running, next ${shape(runningNext.sent)} — the decision is made at a conversation's first request and held on its ask (withStrictTool in src/models/roads/anthropic/strictTools.ts)`)
  check('a conversation that starts after the refusal on that model sends no flag', shape(startedAfter.sent) === 'plain', shape(startedAfter.sent))
  const midNamed = await request('claude-sonnet-5-5', running, [bad(NAMED), 'ok'])
  const midNamedNext = await request('claude-sonnet-5-5', running, ['ok'])
  check('a 400 that names the flag in the middle of a conversation is resent once without it, and that conversation goes on without it', shape(midNamed.sent) === 'flag+header plain' && midNamed.error === '' && shape(midNamedNext.sent) === 'plain', `${shape(midNamed.sent)} · next ${shape(midNamedNext.sent)} — ${NET}`)

  console.log('\n── a resumed conversation is told a flagged request was accepted only when one was ──')
  await import('../../src/tools/crewmate/CrewmateTool.tsx')
  const { strictToolField, publishCrewmateResult } = await import('../../src/tools/crewmate/run/repair.ts')
  const { readCrewmateResultFile } = await import('../../src/tools/crewmate/resultFile.ts')
  const { asAgentId } = await import('../../src/sessions/transcripts/ids.ts')
  const ACCEPTED = 'noteStrictAccepted (src/models/roads/anthropic/strictTools.ts) is the one writer of the fact: publishCrewmateResult writes it into road.strict.accepted and strictToolField reads it back (src/tools/crewmate/run/repair.ts); it is never inferred from the count of flagged requests'
  const CUT = 'claude-opus-4-5'
  const cutContract = { schema: CREWMATE_OUTCOME_SCHEMA as Record<string, unknown>, mode: 'permissive' as const, source: 'built-in' as const }
  const cutId = asAgentId('astrictc01')
  const cutAsk = askOf()
  const cutFirst = await request(CUT, cutAsk, [{ status: 429, type: 'rate_limit_error', message: 'rate limited before any flagged request was served', headers: { 'x-should-retry': 'false' } }])
  await publishCrewmateResult({ agentId: cutId, agentType: 'mercury-crew', model: CUT, contract: cutContract, runRows: [], repair: { turns: 0 } as never, ended: 'failed', permission: getEmptyToolPermissionContext(), strictTool: cutAsk as never, engineOf: () => undefined })
  const cutFile = (await readCrewmateResultFile(cutId)) as { road?: { strictArguments?: boolean; strict?: { flagged?: number; accepted?: boolean } } } | null
  check('a run whose only flagged request was answered 429 writes that no flagged request was accepted', shape(cutFirst.sent) === 'flag+header' && cutFirst.error !== '' && cutFile?.road?.strictArguments === true && cutFile.road.strict?.flagged === 1 && cutFile.road.strict.accepted === false, `${shape(cutFirst.sent)} · error ${cutFirst.error.slice(0, 80) || '(none)'} · road ${JSON.stringify(cutFile?.road)} — ${ACCEPTED}`)
  const resumedAsk = (await strictToolField(cutId, CUT, cutContract)).strictTool as (Ask & { accepted?: boolean }) | undefined
  check('the resumed conversation is not told one was', resumedAsk !== undefined && resumedAsk.accepted !== true, `${JSON.stringify(resumedAsk === undefined ? null : { accepted: resumedAsk.accepted })} — ${ACCEPTED}`)
  const cutResumed = await request(CUT, resumedAsk, [bad(COMPLEX_WORDS), 'ok'])
  check('so a 400 that names neither on its first request after the resume is resent once, and served', shape(cutResumed.sent) === 'flag+header plain' && cutResumed.error === '', `${shape(cutResumed.sent)} · error ${cutResumed.error.slice(0, 120) || '(none)'} — ${ACCEPTED}`)
  const servedAsk = askOf()
  const servedId = asAgentId('astrictc02')
  await request('claude-sonnet-4-5', servedAsk, ['ok'])
  await publishCrewmateResult({ agentId: servedId, agentType: 'mercury-crew', model: 'claude-sonnet-4-5', contract: cutContract, runRows: [], repair: { turns: 0 } as never, ended: 'completed', permission: getEmptyToolPermissionContext(), strictTool: servedAsk as never, engineOf: () => undefined })
  const servedResumed = (await strictToolField(servedId, 'claude-sonnet-4-5', cutContract)).strictTool as (Ask & { accepted?: boolean }) | undefined
  check('a run whose flagged request was served writes that, and the resume reads it', ((await readCrewmateResultFile(servedId)) as { road?: { strict?: { accepted?: boolean } } } | null)?.road?.strict?.accepted === true && servedResumed?.accepted === true, `${JSON.stringify(servedResumed === undefined ? null : { accepted: servedResumed.accepted })} — ${ACCEPTED}`)

  console.log('\n── an answer that differs only in a count is the same answer ──')
  const SAME = 'noteStrictResend and strictResendOwed (src/models/roads/anthropic/strictTools.ts) compare the two answers by status, error type and their words with every number folded, so a count or an id that moves between the two sends does not read as a different answer'
  const COUNTED = 'claude-sonnet-4-6'
  const counted = askOf() as Ask & { resend?: { outcome?: string } }
  const countedFirst = await request(COUNTED, counted, [bad('prompt is too long: 200105 tokens > 200000 maximum'), bad('prompt is too long: 200101 tokens > 200000 maximum')])
  check('a 400 whose count moves between the flagged send and the plain one is recorded as unrelated to the flag', shape(countedFirst.sent) === 'flag+header plain' && counted.resend?.outcome === 'unrelated' && cellOf(COUNTED).strictArguments, `${shape(countedFirst.sent)} · resend ${JSON.stringify(counted.resend)} — ${SAME}`)
  const countedAgain = await request(COUNTED, counted, [bad('prompt is too long: 200207 tokens > 200000 maximum')])
  check('and that answer to the conversation\'s next flagged request is not resent', shape(countedAgain.sent) === 'flag+header', `${shape(countedAgain.sent)} — ${SAME}`)

  console.log('\n── an answer that differs only in an id is the same answer ──')
  const FOLDED = 'answerKindOf (src/models/roads/anthropic/strictTools.ts) compares the HTTP status, the error type and the provider\'s words with what moves between two sends folded: every number, a hex run of 12 or more, a hyphenated UUID, a req_ id and any run of 8 or more letters and digits that holds both'
  const moved = async (model: string, first: string, second: string, third: string): Promise<{ sent: string; outcome: unknown; again: string }> => {
    const ask = askOf() as Ask & { resend?: { outcome?: string } }
    const sent = await request(model, ask, [bad(first), bad(second)])
    const outcome = ask.resend?.outcome
    const again = await request(model, ask, [bad(third), bad(third)])
    return { sent: shape(sent.sent), outcome, again: shape(again.sent) }
  }
  const byUuid = await moved(COUNTED, 'the gateway could not serve request 550e8400-e29b-41d4-a716-446655440000', 'the gateway could not serve request 9b2f6c1a-7d3e-4f80-b5a1-c0ffee123456', 'the gateway could not serve request 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
  check('a 400 whose words differ only in a hyphenated UUID is one answer: unrelated to the flag, and not resent the next time', byUuid.sent === 'flag+header plain' && byUuid.outcome === 'unrelated' && byUuid.again === 'flag+header', `${JSON.stringify(byUuid)} — ${FOLDED}`)
  const byRequestId = await moved(COUNTED, 'upstream refused the request (req_011CAbCdEfGhJkLmNpQr)', 'upstream refused the request (req_01XyZwVuTsRqPoNmLkJi)', 'upstream refused the request (req_01HgFeDcBaZyXwVuTsRq)')
  const byTrace = await moved(COUNTED, 'upstream refused the request, trace msg_01AbCdEfGh2JkLmN', 'upstream refused the request, trace msg_09ZyXwVuTs8RqPoN', 'upstream refused the request, trace msg_05QwErTyUi3OpAsD')
  check('and so is one whose words differ only in a req_ id, or in another id of letters and digits', byRequestId.outcome === 'unrelated' && byRequestId.again === 'flag+header' && byTrace.outcome === 'unrelated' && byTrace.again === 'flag+header', `req_ ${JSON.stringify(byRequestId)}; another id ${JSON.stringify(byTrace)} — ${FOLDED}`)
  const twoAnswers = await moved('claude-opus-4-8', 'the gateway refused the tools block', 'the gateway refused the messages block', 'the gateway refused the tools block')
  check('two answers whose words differ in a word stay two: the first is the flag\'s refusal, and it is resent without the flag the next time', twoAnswers.sent === 'flag+header plain' && twoAnswers.outcome === 'refused' && twoAnswers.again === 'flag+header plain', `${JSON.stringify(twoAnswers)} — ${FOLDED}`)
  delete process.env.ANTHROPIC_BASE_URL
}

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
