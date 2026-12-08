#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { readDistCliChunks } from '../lib/copyDistChunks.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { captureRoad, systemTextOf, type ChatRequest } from '../prompt/_localProfileCapture.ts'
import { bootLead, closeWorld, DIST, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf, userTextsOf } from './crew-world.ts'

const CHILD_MODEL = 'claude-opus-4-6'
const OTHER_MODEL = 'claude-sonnet-4-5'
const tally = makeTally('prove-board-always-on')
const SEAM = 'src/crew/board/seam.ts'

type WireTool = { name?: string; defer_loading?: boolean; input_schema?: { properties?: Record<string, unknown> } }
type WireBody = { model?: string; system?: unknown; tools?: WireTool[]; messages?: unknown[] }
type World = Awaited<ReturnType<typeof makeWorld>>

const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const child = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: CHILD_MODEL }) as ScriptedTurn
const other = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'sonnet-4-5', model: OTHER_MODEL }) as ScriptedTurn
const holds = (body: WireBody | undefined, name: string): boolean => body?.tools?.some(tool => tool.name === name) === true
const TOOLS = ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate']
const idle = (): ScriptedTurn[] => Array.from({ length: 10 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' }))
const bodiesOf = (world: World, model: string): WireBody[] => world.fixture.messageRequests().map(request => request.body as WireBody).filter(body => body?.model === model && (body.tools?.length ?? 0) > 0)
const inFull = (body: WireBody | undefined, name: string): boolean => body?.tools?.some(tool => tool.name === name && tool.defer_loading !== true && tool.input_schema?.properties?.op !== undefined) === true
const namesOf = (body: WireBody | undefined): string => (body?.tools ?? []).map(tool => `${tool.name}${tool.defer_loading === true ? ' (deferred)' : ''}`).join(', ')
const landed = (world: World, id: string): boolean => {
  const result = toolResultOf(world, id)
  return result !== null && !result.isError && result.text.includes('"ok":true')
}
const answered = (world: World, id: string): string => toolResultOf(world, id)?.text.slice(0, 240) ?? 'no result reached the model'
const leadRead = (world: World, words: string): boolean => userTextsOf(world).some(text => text.includes(words))

function settingsOf(world: World, swarm: boolean | undefined): void {
  if (swarm === undefined) return
  const path = join(world.config, 'settings.json')
  writeFileSync(path, JSON.stringify({ ...(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}), swarm: { enabled: swarm } }))
}

tally.section('§1 the default session, tool deferral on: a read-only scout holds CrewBoard and may post; the lead holds CrewBoard in full')
{
  const world = await makeWorld('board-always-on-scout', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-scout', input: { name: 'look', description: 'Read the notes', prompt: 'scout-child. Post what you read, then finish.', crewmate_type: 'mercury-scout', run_in_background: true, model: CHILD_MODEL } }),
    child({ kind: 'tool_use', name: 'CrewBoard', id: 'scout-post', input: { op: 'post', clientOpId: 'scout-note', kind: 'result', text: 'SCOUT-NOTE the notes are read', mentions: ['main'] } }),
    child({ kind: 'tool_use', name: 'Edit', id: 'scout-edit', input: { file_path: 'README.md', old_string: '# fixture', new_string: '# scout was here' } }),
    child({ kind: 'tool_use', name: 'Bash', id: 'scout-touch', input: { command: 'touch scout-wrote.txt', description: 'Write a file' } }),
    child({ kind: 'text', text: 'SCOUT-DONE' }),
    ...idle(),
  ])
  world.env.MERCURY_TOOL_SEARCH = 'true'
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('scout-parent: launch the scout, then wait.')
    await session.waitFor('the scout never reached its shell call', () => toolResultOf(world, 'scout-touch') !== null)
    await session.waitFor('the scout never finished', () => bodiesOf(world, CHILD_MODEL).length >= 4)
    const scout = bodiesOf(world, CHILD_MODEL)[0]
    const first = bodiesOf(world, LEAD_MODEL)[0]
    record('scout-first-request-tools.txt', namesOf(scout) + '\n')
    record('lead-first-request-tools.txt', namesOf(first) + '\n')
    tally.check("a scout's first request holds CrewBoard in full", inFull(scout, 'CrewBoard'), `its tools: ${namesOf(scout)} — scoutOffersTool in src/tools/crewmate/scoutPolicy.ts must admit CrewBoard`)
    tally.check('the scout is told it is on the board', JSON.stringify(scout?.system ?? '').includes('live crew board'), `swarmBrief in ${SEAM} must brief every crewmate`)
    tally.check("the scout's post lands", landed(world, 'scout-post'), `${answered(world, 'scout-post')} — scoutRefusal in src/tools/crewmate/scoutPolicy.ts must pass a CrewBoard post`)
    await session.waitFor('the lead never read the scout post', () => leadRead(world, 'SCOUT-NOTE'), 30_000).catch(() => undefined)
    tally.check('the lead reads what the scout posted', leadRead(world, 'SCOUT-NOTE'), 'a post naming main must reach the lead (src/crew/board/store/posting.ts)')
    const edit = toolResultOf(world, 'scout-edit')
    tally.check("and its Edit is still refused while its post stands on the board: the file is as it was", landed(world, 'scout-post') && edit?.isError === true && readFileSync(join(world.project, 'README.md'), 'utf8') === '# fixture\n', `${answered(world, 'scout-edit')} — restrictScoutTools in src/tools/crewmate/scoutPolicy.ts gives a scout the board and no editor`)
    const touch = toolResultOf(world, 'scout-touch')
    tally.check('the scout still cannot write: its shell write is refused and no file appears', touch?.isError === true && touch.text.includes('read-only') && !existsSync(join(world.project, 'scout-wrote.txt')), `${answered(world, 'scout-touch')} — restrictScoutTools in src/tools/crewmate/scoutPolicy.ts must keep refusing writes`)
    tally.check("the lead's first request holds CrewBoard's definition in full", inFull(first, 'CrewBoard'), `its tools: ${namesOf(first)} — the CrewBoard tool in src/crew/board/implementation.ts must load in full for a lead on a hosted model (loadInFullOnCloud), never behind ToolSearch`)
    await session.end()
  } catch (error) {
    tally.check('the scout leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('scout-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§2 swarm.enabled off in user settings: the board is on all the same — a captain launch is taken, the seat holds CrewBoard, its post reaches the lead')
{
  const world = await makeWorld('board-always-on-master', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-cap', input: { name: 'cap', team: 'lists', captain: true, description: 'Lead the lists team', prompt: 'cap-child. Post the note, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
    child({ kind: 'tool_use', name: 'CrewBoard', id: 'cap-post', input: { op: 'post', clientOpId: 'cap-note', kind: 'result', text: 'CAP-NOTE the list is whole', mentions: ['main'] } }),
    child({ kind: 'text', text: 'CAP-DONE' }),
    ...idle(),
  ])
  settingsOf(world, false)
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('cap-parent: launch the captain, then wait.')
    await session.waitFor('the captain launch never answered', () => toolResultOf(world, 'launch-cap') !== null)
    const launch = toolResultOf(world, 'launch-cap')
    tally.check('a captain launch is taken with the Swarm switch off', launch?.isError === false, `${answered(world, 'launch-cap')} — reserveSwarmLaunch in ${SEAM} must not ask for a switch`)
    await session.waitFor('the captain never posted', () => toolResultOf(world, 'cap-post') !== null, 30_000).catch(() => undefined)
    const seat = bodiesOf(world, CHILD_MODEL)[0]
    tally.check('the seat holds CrewBoard in full and is briefed as captain', inFull(seat, 'CrewBoard') && JSON.stringify(seat?.system ?? '').includes('captain of lists'), `its tools: ${namesOf(seat)} — swarmTools and swarmBrief in ${SEAM} must not read swarm.enabled`)
    tally.check("the seat's post lands", landed(world, 'cap-post'), answered(world, 'cap-post'))
    await session.waitFor('the lead never read the captain post', () => leadRead(world, 'CAP-NOTE'), 30_000).catch(() => undefined)
    tally.check('the idle lead is woken by it and reads it', leadRead(world, 'CAP-NOTE'), `watchSwarmLead in ${SEAM} must wake the lead whatever the switch says`)
    await session.end()
  } catch (error) {
    tally.check('the master-off leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('master-off-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§3 /swarm off in the session: it hides rows and nothing else — the lead posts to a running seat, the seat reads it at its next boundary and posts back')
{
  const world = await makeWorld('board-always-on-session', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-worker', input: { name: 'worker', description: 'Wait for a word', prompt: 'worker-child. Wait, read the board, post, finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'lead-post', input: { op: 'post', clientOpId: 'lead-word', kind: 'ask', text: 'LEAD-WORD keep to the plan', mentions: ['worker'] } }),
    child({ kind: 'tool_use', name: 'Bash', id: 'worker-wait', input: { command: 'sleep 4', description: 'Wait' } }),
    child({ kind: 'tool_use', name: 'CrewBoard', id: 'worker-post', input: { op: 'post', clientOpId: 'worker-note', kind: 'result', text: 'WORKER-NOTE read and done', mentions: ['main'] } }),
    child({ kind: 'text', text: 'WORKER-DONE' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('/swarm off')
    await session.waitFor('/swarm off never answered', () => /for this session|for new crewmates/.test(session.stdout()))
    tally.check('/swarm off says messages are hidden and the board stays on', session.stdout().includes('Crew chat messages hidden for this session; the board stays on. /swarm on shows them.'), 'runSwarmCommand in src/commands/swarm/swarm.ts must say what the door now does')
    session.submit('worker-parent: launch the worker, post it a word, then wait.')
    await session.waitFor('the lead post never answered', () => toolResultOf(world, 'lead-post') !== null)
    tally.check("the lead's post to a running seat lands", landed(world, 'lead-post'), `${answered(world, 'lead-post')} — swarmTools in ${SEAM} must give the lead CrewBoard whatever the switch says`)
    await session.waitFor('the worker never posted', () => toolResultOf(world, 'worker-post') !== null, 40_000).catch(() => undefined)
    const afterWait = bodiesOf(world, CHILD_MODEL).find(body => JSON.stringify(body.messages ?? []).includes('worker-wait') && JSON.stringify(body.messages ?? []).includes('tool_result'))
    tally.check('the seat reads the post at its next tool boundary', JSON.stringify(afterWait?.messages ?? []).includes('LEAD-WORD'), `swarmBoundary in ${SEAM} must deliver to a seat launched with the switch off`)
    tally.check("the seat's post back lands", landed(world, 'worker-post'), answered(world, 'worker-post'))
    await session.waitFor('the lead never read the worker post', () => leadRead(world, 'WORKER-NOTE'), 30_000).catch(() => undefined)
    tally.check('the lead reads it', leadRead(world, 'WORKER-NOTE'), `watchSwarmLead in ${SEAM} must wake the lead whatever the switch says`)
    await session.end()
  } catch (error) {
    tally.check('the session-off leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('session-off-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§4 a custom agent: a tool allow-list does not take CrewBoard away from a seat or from a lead; a disallow by name does; an agent with no tool stays without one')
{
  const PLAIN_MODEL = 'claude-opus-4-8'
  const world = await makeWorld('board-always-on-agents', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-reader', input: { name: 'reader', description: 'Read one file', prompt: 'reader-child. Finish.', crewmate_type: 'reads-only', run_in_background: true, model: CHILD_MODEL } }),
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-quiet', input: { name: 'quiet', description: 'Work without the board', prompt: 'quiet-child. Finish.', crewmate_type: 'no-board', run_in_background: true, model: OTHER_MODEL } }),
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-plain', input: { name: 'plain', description: 'Answer in prose', prompt: 'plain-child. Answer.', crewmate_type: 'no-tools', run_in_background: true, model: PLAIN_MODEL } }),
    child({ kind: 'text', text: 'READER-DONE' }),
    other({ kind: 'text', text: 'QUIET-DONE' }),
    { kind: 'text', text: 'PLAIN-DONE', whenModel: 'opus-4-8', model: PLAIN_MODEL } as ScriptedTurn,
    ...idle(),
  ])
  const agents = join(world.project, '.mercury', 'agents')
  mkdirSync(agents, { recursive: true })
  writeFileSync(join(agents, 'reads-only.md'), '---\nname: reads-only\ndescription: reads one file\ntools: Read\n---\nRead what you are asked to read.\n')
  writeFileSync(join(agents, 'no-board.md'), '---\nname: no-board\ndescription: works without the board\ndisallowedTools: CrewBoard\n---\nDo the work.\n')
  writeFileSync(join(agents, 'no-tools.md'), '---\nname: no-tools\ndescription: answers in prose\ntools: []\n---\nAnswer in prose.\n')
  writeFileSync(join(agents, 'lists-lead.md'), '---\nname: lists-lead\ndescription: a lead that lists its tools\ntools: Read\n---\nLead the listed work.\n')
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('agents-parent: launch both seats, then wait.')
    const plainAsks = (): WireBody[] => world.fixture.messageRequests().map(request => request.body as WireBody).filter(body => body?.model === PLAIN_MODEL)
    await session.waitFor('the three seats never asked', () => bodiesOf(world, CHILD_MODEL).length >= 1 && bodiesOf(world, OTHER_MODEL).length >= 1 && plainAsks().length >= 1)
    const reader = bodiesOf(world, CHILD_MODEL)[0]
    const quiet = bodiesOf(world, OTHER_MODEL)[0]
    record('allow-list-tools.txt', `${namesOf(reader)}\n${namesOf(quiet)}\n`)
    tally.check('an agent whose tools are "Read" holds Read and CrewBoard in full, and no shell', holds(reader, 'Read') && inFull(reader, 'CrewBoard') && !holds(reader, 'Bash'), `its tools: ${namesOf(reader)} — resolveAgentTools in src/tools/crewmate/crewmateLifecycle.ts must keep CrewBoard for a crewmate whose agent lists its tools`)
    tally.check('an agent that disallows CrewBoard by name does not hold it, and keeps its shell', quiet !== undefined && !holds(quiet, 'CrewBoard') && holds(quiet, 'Bash'), `its tools: ${namesOf(quiet)} — a disallowedTools entry naming CrewBoard is the user's word and must hold (resolveAgentTools)`)
    const plain = plainAsks()[0]
    tally.check('an agent whose tools are "[]" holds no tool at all: the board does not turn a helper that answers in prose into one that calls tools', plain !== undefined && (plain.tools ?? []).length === 0, `its tools: ${namesOf(plain) || 'none'} — resolveAgentTools in src/tools/crewmate/crewmateLifecycle.ts adds CrewBoard only beside a tool the agent's own list gave it`)
    await session.end()
    const asked = (): WireBody | undefined => bodiesOf(world, LEAD_MODEL).find(body => JSON.stringify(body.messages ?? []).includes('lead-under-agent:'))
    const led = bootLead(world, ['--sovereign', '--agent', 'lists-lead'], TOOLS)
    try {
      led.submit('lead-under-agent: say you are ready.')
      await led.waitFor('the lead under --agent never asked', () => asked() !== undefined)
      const own = asked()
      tally.check('a lead started under --agent, whose agent lists "Read" alone, runs on that agent\'s prompt and still holds Crewmate and CrewBoard', JSON.stringify(own?.system ?? '').includes('Lead the listed work.') && holds(own, 'Crewmate') && inFull(own, 'CrewBoard'), `its tools: ${namesOf(own).slice(0, 400)} — an agent's tool list narrows a seat, never the lead; a lead that can launch seats must be able to post to them (the main thread's list in src/tools/kit/toolList.ts)`)
      await led.end()
    } finally {
      record('agent-lead-out.txt', led.stdout())
      await led.terminate()
    }
  } catch (error) {
    tally.check('the agents leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('agents-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§5 a review seat holds CrewBoard and may post')
{
  const receiptDir = mkdtempSync(join(tmpdir(), 'board-always-on-receipt-'))
  const receipt = join(receiptDir, 'receipt.md')
  writeFileSync(receipt, '# Receipt\n\nThe author says the change holds.\n\n## Review\n')
  const world = await makeWorld('board-always-on-review', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-judge', input: { name: 'judge', description: 'Review the change', prompt: 'judge-child. Post your verdict, then close.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL, isolation: 'worktree', worktree_at: 'HEAD', review_receipt: receipt } }),
    child({ kind: 'tool_use', name: 'CrewBoard', id: 'judge-post', input: { op: 'post', clientOpId: 'judge-note', kind: 'result', text: 'JUDGE-NOTE no findings', mentions: ['main'] } }),
    child({ kind: 'text', text: 'REVIEW: CLEAN' }),
    ...idle(),
  ])
  const git = (...args: string[]): void => { execFileSync('git', ['-C', world.project, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } }) }
  git('init')
  git('add', 'README.md')
  git('commit', '-m', 'fixture')
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('review-parent: launch the review, then wait.')
    await session.waitFor('the review launch never answered', () => toolResultOf(world, 'launch-judge') !== null)
    tally.check('the review launch is taken', toolResultOf(world, 'launch-judge')?.isError === false, answered(world, 'launch-judge'))
    await session.waitFor('the review seat never posted', () => toolResultOf(world, 'judge-post') !== null, 40_000).catch(() => undefined)
    const judge = bodiesOf(world, CHILD_MODEL)[0]
    record('review-tools.txt', namesOf(judge) + '\n')
    tally.check("a review seat's first request holds CrewBoard in full", inFull(judge, 'CrewBoard'), `its tools: ${namesOf(judge)} — reviewerOffersTool in src/tools/crewmate/reviewerPolicy.ts must admit CrewBoard`)
    tally.check('its post lands', landed(world, 'judge-post'), `${answered(world, 'judge-post')} — reviewerRefusal in src/tools/crewmate/reviewerPolicy.ts must pass a CrewBoard call`)
    await session.waitFor('the lead never read the review post', () => leadRead(world, 'JUDGE-NOTE'), 30_000).catch(() => undefined)
    tally.check('the lead reads it', leadRead(world, 'JUDGE-NOTE'), 'a post naming main must reach the lead (src/crew/board/store/posting.ts)')
    await session.end()
  } catch (error) {
    tally.check('the review leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('review-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
    rmSync(receiptDir, { recursive: true, force: true })
  }
}

tally.section('§6 crew-board.mjs missing beside the bundle: a launch says so in one sentence, with what to do; the session goes on')
{
  const world = await makeWorld('board-always-on-sidecar', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-none', input: { name: 'none', description: 'Never starts', prompt: 'never-child', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
    lead({ kind: 'text', text: 'LEAD-WENT-ON' }),
    ...idle(),
  ])
  const bundle = join(world.dir, 'bundle')
  mkdirSync(bundle)
  const cli = [basename(DIST), ...readDistCliChunks(dirname(DIST))]
  for (const entry of readdirSync(dirname(DIST), { withFileTypes: true })) {
    if (entry.name === 'crew-board.mjs') continue
    const from = join(dirname(DIST), entry.name)
    if (cli.includes(entry.name) || (process.platform === 'win32' && !entry.isDirectory())) copyFileSync(from, join(bundle, entry.name))
    else symlinkSync(from, join(bundle, entry.name), 'junction')
  }
  const session = bootLead(world, ['--sovereign'], TOOLS, join(bundle, basename(DIST)))
  try {
    session.submit('sidecar-parent: launch the seat, then say how it went.')
    await session.waitFor('the launch never answered', () => toolResultOf(world, 'launch-none') !== null)
    const launch = toolResultOf(world, 'launch-none')
    const said = launch?.text ?? ''
    tally.check('the launch is refused in one sentence that names the missing file and both remedies', launch?.isError === true && said.includes('crew-board.mjs is missing beside mercury.mjs') && said.includes('mercury update') && said.includes('bun run build.ts'), `${answered(world, 'launch-none')} — loadSwarm in ${SEAM} must refuse a launch with its sidecar sentence, never start a seat that cannot be reached`)
    tally.check('no seat started', bodiesOf(world, CHILD_MODEL).length === 0, `${bodiesOf(world, CHILD_MODEL).length} seat requests — reserveSwarmLaunch in ${SEAM} runs before a crewmate is made`)
    await session.waitFor('the lead never went on', () => session.stdout().includes('LEAD-WENT-ON'), 30_000).catch(() => undefined)
    tally.check('the lead goes on with its turn', session.stdout().includes('LEAD-WENT-ON'), 'a refused launch must be a tool result the lead reads, not a crash')
    await session.end()
  } catch (error) {
    tally.check('the sidecar leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('sidecar-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section("§7 the board paragraph: a short-tier model's keeps its facts and drops the sentence on when to post; another model's is whole")
{
  const SHORT_MODEL = 'claude-opus-5-5'
  const short = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-5-5', model: SHORT_MODEL }) as ScriptedTurn
  const seat = (name: string, model: string): Record<string, unknown> => ({ name, description: `A seat named ${name}`, prompt: `${name}-child. Finish.`, crewmate_type: 'mercury-crew', run_in_background: true, model })
  const world = await makeWorld('board-always-on-tier', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-whole', input: seat('whole', CHILD_MODEL) }),
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-brief', input: seat('brief', SHORT_MODEL) }),
    child({ kind: 'text', text: 'WHOLE-DONE' }),
    short({ kind: 'text', text: 'BRIEF-DONE' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('tier-parent: launch both seats, then wait.')
    await session.waitFor('the two seats never asked', () => bodiesOf(world, CHILD_MODEL).length >= 1 && bodiesOf(world, SHORT_MODEL).length >= 1)
    const whole = JSON.stringify(bodiesOf(world, CHILD_MODEL)[0]?.system ?? '')
    const brief = JSON.stringify(bodiesOf(world, SHORT_MODEL)[0]?.system ?? '')
    const WHEN = 'CrewBoard is how the crew works as one'
    const facts = (words: string): boolean => ['live crew board', 'The lead launches seats.', 'Wait grammar:', "The owner's board posts outrank the lead's."].every(fact => words.includes(fact))
    tally.check(`a seat on ${CHILD_MODEL} is briefed whole: the facts and the sentence on when to post`, facts(whole) && whole.includes(WHEN), `swarmBriefWords in ${SEAM} must leave every model but a short-tier one its whole paragraph`)
    tally.check(`a seat on ${SHORT_MODEL} keeps the facts and is spared that one sentence`, facts(brief) && !brief.includes(WHEN), `facts ${facts(brief)}, sentence ${brief.includes(WHEN)} — prepareCrewmateRun in src/tools/crewmate/run/prepare.ts must tell swarmBrief the seat's model is on the short tier (promptTierOf)`)
    await session.end()
  } catch (error) {
    tally.check('the tier leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('tier-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§8 a local model: the lead keeps its profile, with no board definition on its request; a seat it launches holds the board in full')
{
  const isSeat = (request: ChatRequest): boolean => systemTextOf(request).includes('<subagent-doctrine>')
  const names = (request: ChatRequest | undefined): string => (request?.tools ?? []).map(tool => tool.function.name).join(', ')
  const boardOf = (request: ChatRequest | undefined): { parameters: { properties?: Record<string, unknown> } } | undefined => request?.tools?.find(tool => tool.function.name === 'CrewBoard')?.function
  const script = (): ((request: ChatRequest) => { kind: 'text'; text: string } | { kind: 'tool_calls'; calls: Array<{ name: string; args: Record<string, unknown> }> }) => {
    let steps = 0
    return request => {
      if (isSeat(request)) return { kind: 'text', text: 'LOCAL-SEAT-DONE' }
      steps++
      if (steps === 1) return { kind: 'tool_calls', calls: [{ name: 'ToolSearch', args: { query: 'select:Crewmate' } }] }
      if (steps === 2) return { kind: 'tool_calls', calls: [{ name: 'Crewmate', args: { description: 'local seat', prompt: 'Reply with the single word LOCAL-SEAT-DONE.' } }] }
      return { kind: 'text', text: 'LOCAL-LEAD-DONE' }
    }
  }
  try {
    const local = await captureRoad({ road: 'local', task: 'Delegate one fixture task to a crewmate.', reply: script(), maxTurns: 4, mode: 'flow' })
    const lead = local.requests.find(request => !isSeat(request))
    const seat = local.requests.find(isSeat)
    record('local-tools.txt', `lead: ${names(lead)}\nseat: ${names(seat)}\n`)
    tally.check("a local lead's first request holds no board definition: its tools are its profile's own", lead !== undefined && (lead.tools?.length ?? 0) > 0 && boardOf(lead) === undefined, `its tools: ${names(lead) || 'none'} — the CrewBoard tool in src/crew/board/implementation.ts is deferred and loads in full on a hosted road only (loadInFullOnCloud); defersOnLocalFor in src/tools/tool-search/prompt.ts leaves a local lead its profile`)
    tally.check('a seat a local lead launches holds the board in full on its first request', boardOf(seat)?.parameters.properties?.op !== undefined, `its tools: ${names(seat) || 'no seat request'} — crewmateToolsOf in src/tools/crewmate/run/setup.ts hands a seat its own copy of the board, loaded on every road`)
    const off = await captureRoad({ road: 'local', task: 'Say done.', reply: () => ({ kind: 'text', text: 'LOCAL-OFF-DONE' }), maxTurns: 2, env: { MERCURY_LOCAL_PROMPT_PROFILE: '0' } })
    record('local-profile-off-tools.txt', `${names(off.requests[0])}\n`)
    tally.check('with the local profile switched off, a local lead still sends no board definition: the board waits behind ToolSearch', off.requests[0] !== undefined && (off.requests[0].tools?.length ?? 0) > 0 && boardOf(off.requests[0]) === undefined && names(off.requests[0]).includes('ToolSearch'), `its tools: ${names(off.requests[0]) || 'none'} — a tool marked shouldDefer is deferred on the local road with the profile off (localToolWireGuess in src/models/roads/local/localCallModel.ts)`)
  } catch (error) {
    tally.check('the local leg ran', false, error instanceof Error ? error.message : String(error))
  }
}

tally.finish()
