#!/usr/bin/env bun
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf, userTextsOf } from './crew-world.ts'

const CHILD_MODEL = 'claude-opus-4-6'
const tally = makeTally('prove-slow-board-joins-on-resume')
const WHERE = 'resumeCrewmateBackground in src/tools/crewmate/resumeCrewmate.ts must decide the roster afresh for a crewmate whose record holds no board paragraph, and not restore the one its first exchange recorded'
const TOOLS = ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate']

type WireTool = { name?: string; defer_loading?: boolean; input_schema?: { properties?: Record<string, unknown> } }
type WireBody = { model?: string; system?: unknown; tools?: WireTool[]; messages?: unknown[] }
type Recorded = { payload?: { kind?: string; attachmentType?: string; fields?: { roster?: Array<{ name?: string }> } } }
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const child = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: CHILD_MODEL }) as ScriptedTurn

tally.section('§1 a crewmate recorded off the board (no board paragraph in its record, no CrewBoard in its recorded tool list) is resumed: it joins the board at once')
const world = await makeWorld('board-joins-on-resume', [
  lead({ kind: 'tool_use', name: 'ResumeCrewmate', id: 'resume-old', input: { to: 'old', message: 'RESUME-WORD post what you know' }, whenSaid: 'RESUME-THE-OLD-SEAT' }),
  lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-old', input: { name: 'old', description: 'An old seat', prompt: 'old-child. Run one command, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
  child({ kind: 'tool_use', name: 'Bash', id: 'old-pwd', input: { command: 'pwd', description: 'Where am I' } }),
  child({ kind: 'text', text: 'OLD-FIRST-RUN-DONE' }),
  child({ kind: 'tool_use', name: 'CrewBoard', id: 'old-post', input: { op: 'post', clientOpId: 'old-note', kind: 'result', text: 'OLD-NOTE now on the board', mentions: ['main'] } }),
  child({ kind: 'text', text: 'OLD-RESUMED-DONE' }),
  ...Array.from({ length: 14 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' })),
])
world.env.MERCURY_TOOL_SEARCH = 'true'
const seatBodies = (): WireBody[] => world.fixture.messageRequests().map(request => request.body as WireBody).filter(body => body?.model === CHILD_MODEL && (body.tools?.length ?? 0) > 0)
const namesOf = (body: WireBody | undefined): string => (body?.tools ?? []).map(tool => `${tool.name}${tool.defer_loading === true ? ' (deferred)' : ''}`).join(', ')
const inFull = (body: WireBody | undefined): boolean => body?.tools?.some(tool => tool.name === 'CrewBoard' && tool.defer_loading !== true && tool.input_schema?.properties?.op !== undefined) === true

const first = bootLead(world, ['--sovereign'], TOOLS)
let planted = false
try {
  first.submit('old-parent: launch the old seat, then wait.')
  await first.waitFor('the old seat never ran its command', () => toolResultOf(world, 'old-pwd') !== null)
  await first.waitFor('the old seat never finished its first run', () => seatBodies().length >= 2)
  await first.waitFor('the lead never heard the first run end', () => userTextsOf(world).some(text => text.includes('OLD-FIRST-RUN-DONE')), 30_000).catch(() => undefined)
  await first.end()
  const boardPath = findFiles(world.config, 'board.sqlite')[0]
  if (boardPath === undefined) throw new Error('the first run left no board')
  const seats = join(dirname(dirname(dirname(boardPath))), 'subagents')
  const recordName = readdirSync(seats).find(name => name.endsWith('.meta.json'))
  if (recordName === undefined) throw new Error('the first run left no crewmate record')
  const metaPath = join(seats, recordName)
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
  const hadParagraph = typeof meta.swarmBrief === 'string'
  delete meta.swarmBrief
  writeFileSync(metaPath, JSON.stringify(meta))
  const transcriptPath = metaPath.replace(/\.meta\.json$/, '.jsonl')
  let marks = 0
  const rows = readFileSync(transcriptPath, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => {
    const row = JSON.parse(line) as Recorded
    const roster = row.payload?.kind === 'attachment' && row.payload.attachmentType === 'bound_prefix' ? row.payload.fields?.roster : undefined
    if (roster === undefined) return line
    marks += roster.filter(mark => mark.name === 'CrewBoard').length
    row.payload!.fields!.roster = roster.filter(mark => mark.name !== 'CrewBoard')
    return JSON.stringify(row)
  })
  writeFileSync(transcriptPath, rows.join('\n') + '\n')
  rmSync(dirname(dirname(boardPath)), { recursive: true, force: true })
  planted = hadParagraph && marks > 0
  tally.check('the record is made an off-board one: its board paragraph, its recorded CrewBoard mark and the session\'s board file are taken out', planted, `paragraph ${hadParagraph}, marks ${marks} — the proof plants an older record by editing what this build wrote`)
} catch (error) {
  tally.check('the first run recorded a crewmate', false, error instanceof Error ? error.message : String(error))
} finally {
  record('first-out.txt', first.stdout())
  await first.terminate()
}

if (planted) {
  const resumedBody = (): WireBody | undefined => seatBodies().find(body => JSON.stringify(body.messages ?? []).includes('RESUME-WORD'))
  const second = bootLead(world, ['--sovereign', '--continue'], TOOLS)
  try {
    second.submit('RESUME-THE-OLD-SEAT')
    await second.waitFor('the resume never answered', () => toolResultOf(world, 'resume-old') !== null)
    tally.check('the lead\'s resume is taken', toolResultOf(world, 'resume-old')?.isError === false, toolResultOf(world, 'resume-old')?.text.slice(0, 300) ?? '')
    await second.waitFor('the resumed seat never asked', () => resumedBody() !== undefined, 40_000).catch(() => undefined)
    const resumed = resumedBody()
    record('resumed-tools.txt', namesOf(resumed) + '\n')
    tally.check('its first request after the resume holds CrewBoard in full', inFull(resumed), `its tools: ${namesOf(resumed).slice(0, 500)} — ${WHERE}`)
    tally.check('nothing tells it the tool is held out until a compaction', resumed !== undefined && !JSON.stringify(resumed.messages ?? []).includes('held out of your tool list'), WHERE)
    tally.check('it is told it is on the board', JSON.stringify(resumed?.system ?? '').includes('live crew board'), 'swarmBrief in src/crew/board/seam.ts must brief a seat that joins on resume')
    await second.waitFor('the resumed seat never posted', () => toolResultOf(world, 'old-post') !== null, 40_000).catch(() => undefined)
    const post = toolResultOf(world, 'old-post')
    tally.check('its post lands', post !== null && !post.isError && post.text.includes('"ok":true'), post?.text.slice(0, 300) ?? 'no result reached the model')
    await second.waitFor('the lead never read the post', () => userTextsOf(world).some(text => text.includes('OLD-NOTE')), 30_000).catch(() => undefined)
    tally.check('the lead reads it', userTextsOf(world).some(text => text.includes('OLD-NOTE')), 'a post naming main must reach the lead (src/crew/board/store/posting.ts)')
    await second.end()
  } catch (error) {
    tally.check('the resume ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('second-out.txt', second.stdout())
    await second.terminate()
  }
}
await closeWorld(world)

tally.finish()
