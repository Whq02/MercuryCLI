import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { DIST, NODE, closeWorld, findFiles, makeTally, makeWorld, record } from './crew-world.ts'
import { hostRunner, type HostedRunner } from '../lib/runnerHost.ts'

const { open } = await import('../../src/crew/board/store.ts')
const requireRuntime = createRequire(import.meta.url)
const { runSwarmchatCommand } = await import('../../src/commands/swarmchat/swarmchat.ts')
const suiteHome = process.env.MERCURY_CONFIG_DIR
assert(suiteHome, 'run with a scratch MERCURY_CONFIG_DIR')
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(suiteHome, 'controls-'))
const { updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
const tally = makeTally('swarm-party-controls')
const USAGE = 'usage: /swarmchat [on|off|all|team <name>|main] — /swarmchat alone toggles board messages in the chat'

tally.section('§0 the grammar refuses bad syntax before it looks at any switch')
for (const raw of ['bogus', 'team', 'all extra', 'team lists extra', 'main now', 'on extra', 'off extra', 'ALL', 'ON', 'OFF']) tally.check(`"/swarmchat ${raw}" answers the usage line`, runSwarmchatCommand(raw) === USAGE, runSwarmchatCommand(raw))
updateSettingsForSource('userSettings', { swarm: { enabled: false } })
const KEY_HIDES = ' — hidden while Swarm is off in /config (the Swarm row).'
const SESSION_HIDES = ' — hidden while Swarm is off; /swarm on shows it.'
const answers = (forms: readonly string[]): string => forms.map(raw => runSwarmchatCommand(raw)).join(' | ')
const keyOff = answers(['off', 'on', 'main', 'team lists', 'all'])
tally.check('with the Swarm setting off in /config every form still sets the chat, and one that turns it on says the setting hides it', keyOff === ['Swarm chat off', `Swarm chat on${KEY_HIDES}`, `Swarm chat · main${KEY_HIDES}`, 'No team lists on the board.', `Swarm chat · all${KEY_HIDES}`].join(' | '), keyOff)
updateSettingsForSource('userSettings', { swarm: { enabled: undefined } })
const { runSwarmCommand } = await import('../../src/commands/swarm/swarm.ts')
runSwarmCommand('off')
const sessionOff = answers(['', '', 'main', 'team lists', 'all'])
tally.check('with /swarm off for the session every form still sets the chat, and one that turns it on names /swarm on', sessionOff === ['Swarm chat off', `Swarm chat on${SESSION_HIDES}`, `Swarm chat · main${SESSION_HIDES}`, 'No team lists on the board.', `Swarm chat · all${SESSION_HIDES}`].join(' | '), sessionOff)

tally.section('§0a an unchanged switch keeps pending rows and the screen cursor')
{
  const { swarmStore, swarmPrincipal } = await import('../../src/crew/board/seam.ts')
  runSwarmCommand('on')
  const board = swarmStore()!
  const principal = swarmPrincipal()!
  const cursor = board.screenCursor()
  const posted = board.post(principal, { clientOpId: 'pending-on', kind: 'result', text: 'A row waiting to paint.' })
  assert(posted.ok && posted.seq > cursor, `pending-on post failed or did not advance seq past cursor=${cursor} in src/crew/board/store.ts: ${JSON.stringify(posted)}`)
  for (const raw of ['on', ' on ']) tally.check('on when already on leaves the pending row unread', runSwarmchatCommand(raw) === 'Swarm chat on' && board.chat().on && board.screenCursor() === cursor && board.screenEvents(cursor).some(event => event.eventId === posted.eventId))
  runSwarmCommand('off')
}

tally.section('§0b a new board starts with the channel on; the launch row is introduced once, at the launch or by hand')
{
  const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR!, 'chat-default-'))
  const lead = (sessionId: string) => ({ author: { sessionId, agentId: 'main', executionId: 'e-main' }, name: 'main' })
  const launched = (event: unknown): boolean => (event as { lifecycle?: { kind: string } } | null)?.lifecycle?.kind === 'launched'
  const fresh = open(join(scratch, 'on', 'board.sqlite'), 'on-session')
  tally.check('a new board starts with the channel on, filter all', JSON.stringify(fresh.chat()) === JSON.stringify({ on: true, filter: { kind: 'all' } }), JSON.stringify(fresh.chat()))
  fresh.enroll(lead('on-session'))
  fresh.setChat(fresh.chat())
  tally.check('with the channel on, /swarm on (which re-applies the choice) introduces the launch row', launched(fresh.screenIntroduction()))
  fresh.markScreenIntroduced()
  fresh.setChat({ on: false, filter: { kind: 'all' } })
  fresh.setChat({ on: true, filter: { kind: 'all' } })
  tally.check('off and on again introduces nothing: the launch row never repeats', fresh.screenIntroduction() === null)
  fresh.close()
  const quiet = open(join(scratch, 'off', 'board.sqlite'), 'off-session')
  quiet.setChat({ on: false, filter: { kind: 'all' } })
  quiet.enroll(lead('off-session'))
  tally.check('with the channel off at the launch, nothing is introduced', quiet.screenIntroduction() === null)
  quiet.setChat({ on: true, filter: { kind: 'all' } })
  tally.check('turning it on by hand introduces the launch row', launched(quiet.screenIntroduction()))
  quiet.markScreenIntroduced()
  quiet.setChat({ on: false, filter: { kind: 'all' } })
  quiet.setChat({ on: true, filter: { kind: 'all' } })
  tally.check('and only once', quiet.screenIntroduction() === null)
  quiet.close()
}

const world = await makeWorld('swarm-party-controls', Array.from({ length: 24 }, () => ({ kind: 'text' as const, text: 'Lead is waiting.' })))
const settings = join(world.config, 'settings.json')
const seeded = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) as Record<string, unknown> : {}
tally.check('the world leaves swarm.enabled unset: the sessions below run on the default, which is on', !('swarm' in seeded), JSON.stringify(seeded.swarm))
let raw = ''
const boot = (argv: string[]): HostedRunner => hostRunner({ dist: DIST, node: NODE, cwd: world.project, home: world.config, env: world.env as Record<string, string | undefined>, argv: ['--model', 'claude-fable-5-1', '--allowed-tools', 'Bash', 'CrewBoard', ...argv], raw: line => { raw += line } })
let host = boot([])
const until = async (label: string, test: () => boolean, timeoutMs = 60_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`${label}\n--- rows tail ---\n${raw.slice(-2000)}\n--- stderr tail ---\n${host.stderr().slice(-1500)}`)
    await new Promise(tick => setTimeout(tick, 25))
  }
}
const command = async (text: string): Promise<string> => {
  const before = raw.length
  await host.prompt(text)
  await until(`${text} answered`, () => raw.slice(before).includes('"type":"command_output"'))
  const line = raw.slice(before).split('\n').find(l => l.includes('"type":"command_output"'))!
  const output = (JSON.parse(line) as { params: { text: string; turn: number } }).params
  await until(`${text} settled`, () => host.rows.some(row => row.type === 'outcome' && row.turn === output.turn))
  assert.equal(host.rows.find(row => row.type === 'outcome' && row.turn === output.turn)?.status, 'completed', `${text} completes before the next post`)
  return output.text
}
type Painted = { id: string; text: string; fields: Record<string, unknown> }
const paintedRows = (transcript: string): Painted[] => {
  const out: Painted[] = []
  for (const line of readFileSync(transcript, 'utf8').split('\n')) {
    if (!line.includes('"crew_chat"')) continue
    let entry: { recordId: string; updates?: string; payload?: { kind?: string; noticeKind?: string; content?: unknown; fields?: Record<string, unknown> } }
    try { entry = JSON.parse(line) } catch { continue }
    if (entry.updates !== undefined || entry.payload?.kind !== 'notice' || entry.payload.noticeKind !== 'crew_chat') continue
    out.push({ id: entry.recordId, text: String(entry.payload.content ?? ''), fields: entry.payload.fields ?? {} })
  }
  return out
}
let board: ReturnType<typeof open> | undefined
let transcript = ''
try {
  await host.initialize({ partial_rows: true })
  tally.section('§1 the session switch comes first; the controls never enable it')
  tally.check('the fresh session defaults on', (await command('/swarm status')).startsWith('Crew chat messages shown for this session'))
  tally.check('/swarm off hides the crew chat messages for this session', (await command('/swarm off')).startsWith('Crew chat messages hidden for this session'))
  tally.check('after /swarm off, /swarmchat still toggles the chat: off needs no more words', (await command('/swarmchat')) === 'Swarm chat off')
  tally.check('/swarmchat off stays off', (await command('/swarmchat off')) === 'Swarm chat off')
  for (const [verb, words] of [['on', 'Swarm chat on'], ['all', 'Swarm chat · all']] as const) {
    const answer = await command(`/swarmchat ${verb}`)
    tally.check(`/swarmchat ${verb} sets the chat and says /swarm on still hides it: it never flips the session switch`, answer === `${words}${SESSION_HIDES}`, answer)
  }
  tally.check('the controls reuse the one board from session birth', findFiles(world.config, 'board.sqlite').length === 1)
  const swarmOn = await command('/swarm on')
  tally.check('/swarm on answers its usual words', swarmOn.startsWith('Crew chat messages shown for this session'), swarmOn)
  const path = findFiles(world.config, 'board.sqlite')[0]!
  const sessionDir = dirname(dirname(dirname(path)))
  const sid = basename(sessionDir)
  transcript = join(dirname(sessionDir), `${sid}.jsonl`)
  let clock = Date.now()
  board = open(path, sid, () => (clock += 20_000))
  const mainExecution = (): string => {
    const db = new (requireRuntime('bun:sqlite').Database)(path, { readonly: true }) as { prepare(sql: string): { get(): { execution: string } }; close(): void }
    try { return String(db.prepare("SELECT execution FROM members WHERE agent = 'main'").get().execution) } finally { db.close() }
  }
  const main = () => ({ author: { sessionId: sid, agentId: 'main', executionId: mainExecution() }, name: 'main' })
  const judge = { author: { sessionId: sid, agentId: 'a-judge', executionId: 'e-judge' }, name: 'lists-judge', team: 'lists' }
  const writer = { author: { sessionId: sid, agentId: 'a-writer', executionId: 'e-writer' }, name: 'lists-writer', team: 'lists' }
  const solo = { author: { sessionId: sid, agentId: 'a-solo', executionId: 'e-solo' }, name: 'solo' }
  const scout = { author: { sessionId: sid, agentId: 'a-scout', executionId: 'e-scout' }, name: 'scout', team: 'maps' }
  type Seat = { author: { sessionId: string; agentId: string; executionId: string }; name: string; team?: string }
  const post = (who: Seat, clientOpId: string, text: string, extra: Record<string, unknown> = {}): string => {
    const receipt = board!.post(who, { clientOpId, kind: 'result', text, ...extra } as never)
    assert(receipt.ok, JSON.stringify(receipt))
    return receipt.eventId
  }
  const painted = (): Painted[] => paintedRows(transcript)
  const settled = (): Promise<void> => new Promise(tick => setTimeout(tick, 750))
  const landed = async (marker: string): Promise<void> => until(`${marker} painted`, () => painted().some(row => row.text.includes(marker)))
  const absent = (marker: string): boolean => !painted().some(row => row.text.includes(marker))

  const explicitSwitches = async (): Promise<void> => {
    const filter = board!.chat().filter
    for (const verb of ['on', 'on', 'off', 'off', 'on']) {
      const words = await command(`/swarmchat ${verb}`)
      tally.check(`${verb} sets the channel without changing filter ${filter.kind}, including repeated calls`, words === (verb === 'on' ? 'Swarm chat on' : 'Swarm chat off') && JSON.stringify(board!.chat()) === JSON.stringify({ on: verb === 'on', filter }), words)
    }
  }

  tally.section('§2 every grammar arm, through the runner')
  tally.check('a fresh board starts on, filter all', JSON.stringify(board.chat()) === JSON.stringify({ on: true, filter: { kind: 'all' } }), JSON.stringify(board.chat()))
  await landed('Swarm launched')
  tally.check("with the channel on from the start, /swarm on introduces the wave's launch row once, with no command typed", painted().filter(row => row.text === 'Swarm launched').length === 1 && painted()[0]!.fields.name === 'main', painted().map(row => `${row.fields.name}:${row.text}`).join(' | '))
  const lineOf = (needle: string, file = transcript): number => readFileSync(file, 'utf8').split('\n').findIndex(line => line.includes(needle))
  tally.check('/swarm on is a local command, not a turn: the launch row carries no turn and lands after the command output', painted()[0]!.fields.turnId === undefined && lineOf('local-command-stdout>Crew chat messages shown for this session') >= 0 && lineOf('"content":"Swarm launched"') > lineOf('local-command-stdout>Crew chat messages shown for this session'), `${JSON.stringify(painted()[0]!.fields.turnId)} · ${lineOf('"content":"Swarm launched"')} vs ${lineOf('local-command-stdout>Crew chat messages shown for this session')}`)
  await explicitSwitches()
  tally.check('/swarmchat alone turns the channel off', (await command('/swarmchat')) === 'Swarm chat off' && board.chat().on === false)
  const unknownLabel = await command('/swarmchat team lists')
  tally.check('an unknown team changes nothing and says so', unknownLabel === 'No team lists on the board.' && board.chat().on === false, unknownLabel)
  board.enroll(judge)
  board.enroll(writer)
  board.enroll(solo)
  board.enroll(scout)
  const startRows = (): Painted[] => painted().filter(row => /^joined/.test(row.text))
  await until('the start rows of the four seats painted while the channel was off', () => startRows().length === 4)
  tally.check('a seat that starts while the channel is off still paints its start row, which carries the seat\'s agent id', startRows().map(row => `${row.fields.name}:${row.fields.agent}`).join(',') === 'lists-judge:a-judge,lists-writer:a-writer,solo:a-solo,scout:a-scout', startRows().map(row => `${row.fields.name}:${row.fields.agent}`).join(','))
  const labelWords = await command('/swarmchat team LISTS')
  tally.check('team selects an existing team by its canonical spelling, case-insensitively', labelWords === 'Swarm chat · team lists' && JSON.stringify(board.chat()) === JSON.stringify({ on: true, filter: { kind: 'team', team: 'lists' } }), labelWords)
  await explicitSwitches()
  const stillUnknown = await command('/swarmchat team nobody')
  tally.check('an unknown team leaves the current filter in place and names the teams', stillUnknown === 'No team nobody on the board — teams: lists, maps.' && board.chat().filter.kind === 'team', stillUnknown)
  tally.check('the toggle off keeps the filter', (await command('/swarmchat')) === 'Swarm chat off' && JSON.stringify(board.chat()) === JSON.stringify({ on: false, filter: { kind: 'team', team: 'lists' } }))
  tally.check('and the toggle on brings it back', (await command('/swarmchat')) === 'Swarm chat on' && JSON.stringify(board.chat()) === JSON.stringify({ on: true, filter: { kind: 'team', team: 'lists' } }))
  tally.check('main selects traffic addressed to the lead', (await command('/swarmchat main')) === 'Swarm chat · main' && board.chat().filter.kind === 'main')
  await explicitSwitches()
  tally.check('all selects everything', (await command('/swarmchat all')) === 'Swarm chat · all' && board.chat().filter.kind === 'all')
  tally.check('bad syntax through the runner answers the usage line and changes nothing', (await command('/swarmchat nonsense')) === USAGE && (await command('/swarmchat team')) === USAGE && JSON.stringify(board.chat()) === JSON.stringify({ on: true, filter: { kind: 'all' } }))
  tally.check('no control dumped the board: the launch row and the four start rows are all that painted', painted().length === 5 && startRows().length === 4, painted().map(row => `${row.fields.name}:${row.text}`).join(' | '))
  tally.check('a later enable never repeats the launch row', painted().filter(row => row.text === 'Swarm launched').length === 1)

  tally.section('§3 main: explicit addressing only')
  tally.check('select main', (await command('/swarmchat main')) === 'Swarm chat · main')
  const mainAsk = post(judge, 'm1', '@main the list is ready MAIN-ASK', { kind: 'ask' })
  post(judge, 'm2', 'a plain result MAIN-PLAIN')
  post(solo, 'm3', '@all the disk is full MAIN-ALL', { kind: 'blocker' })
  post(writer, 'm4', 'for the judge MAIN-TO-SEAT', { to: ['lists-judge'] })
  post(writer, 'm5', 'to main by field MAIN-TO-FIELD', { to: ['main'] })
  post(writer, 'm6', 'to main by mention MAIN-MENTION', { mentions: ['main'] })
  const leadAnswer = board.post(main(), { clientOpId: 'm7', kind: 'answer', replyTo: mainAsk, text: 'the lead answers without naming itself MAIN-LEAD' })
  assert(leadAnswer.ok, JSON.stringify(leadAnswer))
  const whisper = board.postOwner(main(), { clientOpId: 'm8', text: 'quietly MAIN-OWNER', channel: 'whisper', target: 'solo' })
  assert(whisper.ok, JSON.stringify(whisper))
  const runner = { author: { sessionId: sid, agentId: 'a-runner', executionId: 'e-runner' }, name: 'runner', team: 'maps' }
  board.enroll(runner)
  post(scout, 'm9', '@main last one for main MAIN-LAST')
  await landed('MAIN-LAST')
  tally.check('an explicit @main paints', !absent('MAIN-ASK'))
  tally.check('an unaddressed post does not', absent('MAIN-PLAIN'))
  tally.check('@all alone is not addressed to main', absent('MAIN-ALL'))
  tally.check('a post to a seat does not', absent('MAIN-TO-SEAT'))
  tally.check('to: main qualifies', !absent('MAIN-TO-FIELD'))
  tally.check('mentions: main qualifies', !absent('MAIN-MENTION'))
  tally.check("the lead's own post qualifies only when addressed to main", absent('MAIN-LEAD'))
  tally.check("the owner's command always paints, as its sender receipt", painted().some(row => row.text === '@solo quietly MAIN-OWNER' && row.fields.authorRole === 'owner' && row.fields.name === 'owner'))
  tally.check('a seat\'s start row paints under main: the filter narrows messages only', painted().some(row => row.text === 'joined · team maps' && row.fields.name === 'runner'), startRows().map(row => `${row.fields.name}:${row.text}`).join(' | '))

  tally.section('§4 team: traffic for that team, not a subscription')
  tally.check('select team lists', (await command('/swarmchat team lists')) === 'Swarm chat · team lists')
  post(judge, 't1', 'authored by the team TEAM-AUTHOR')
  post(solo, 't2', '@lists for the label TEAM-LABEL')
  post(solo, 't3', '@lists-judge for a member TEAM-MEMBER')
  post(solo, 't4', '@all for everyone TEAM-ALL')
  post(solo, 't5', 'nothing to do with lists TEAM-NONE')
  post(scout, 't6', '@maps for the other team TEAM-OTHER')
  const leadToMember = board.post(main(), { clientOpId: 't7', kind: 'result', text: '@lists-writer the lead to a member TEAM-LEAD' })
  assert(leadToMember.ok, JSON.stringify(leadToMember))
  const general = board.postOwner(main(), { clientOpId: 't8', text: 'everyone TEAM-OWNER', channel: 'general' })
  assert(general.ok, JSON.stringify(general))
  const reader = { author: { sessionId: sid, agentId: 'a-reader', executionId: 'e-reader' }, name: 'lists-reader', team: 'lists' }
  board.enroll(reader)
  const keeper = { author: { sessionId: sid, agentId: 'a-keeper', executionId: 'e-keeper' }, name: 'keeper', team: 'maps' }
  board.enroll(keeper)
  post(judge, 't9', 'closing the team leg TEAM-LAST')
  await landed('TEAM-LAST')
  tally.check('authored by the team paints', !absent('TEAM-AUTHOR'))
  tally.check('addressed to the team label paints', !absent('TEAM-LABEL'))
  tally.check('addressed to a member paints', !absent('TEAM-MEMBER'))
  tally.check('@all is traffic for every team', !absent('TEAM-ALL'))
  tally.check('an unaddressed post from elsewhere does not paint', absent('TEAM-NONE'))
  tally.check("another team's traffic does not paint", absent('TEAM-OTHER'))
  tally.check("the lead's post to a member paints", !absent('TEAM-LEAD'))
  tally.check("the owner's broadcast paints as the sender receipt", painted().some(row => row.text === '@all everyone TEAM-OWNER' && row.fields.authorRole === 'owner'))
  tally.check("a team seat's Joined row paints", painted().some(row => row.text === 'joined · team lists' && row.fields.name === 'lists-reader'))
  tally.check("another team's start row paints too: the filter narrows messages only", painted().some(row => row.text === 'joined · team maps' && row.fields.name === 'keeper'), startRows().map(row => `${row.fields.name}:${row.text}`).join(' | '))

  tally.section('§5 all: every public kind and lifecycle row, nothing else')
  tally.check('select all', (await command('/swarmchat all')) === 'Swarm chat · all')
  post(solo, 'a1', 'a message is traffic, not a post ALL-MESSAGE', { kind: 'message', to: ['lists-judge'] })
  assert(board.post(solo, { clientOpId: 'a2', kind: 'notice', text: 'a plain mirrored notice ALL-NOTICE' }, 'mirror').ok, 'mirror notice a2 failed in src/crew/board/store.ts')
  const earlier = post(solo, 'a3', 'a result to correct ALL-RESULT')
  post(solo, 'a4', 'a correction ALL-CORRECTION', { kind: 'correction', corrects: earlier })
  post(solo, 'a5', 'an ask ALL-ASK', { kind: 'ask' })
  assert(board.post(solo, { clientOpId: 'a6', kind: 'notice', text: 'Crewmate "solo" completed', lifecycle: { kind: 'done' } }, 'mirror').ok, 'mirror lifecycle done notice a6 failed in src/crew/board/store.ts')
  post(scout, 'a7', 'closing the all leg ALL-LAST')
  await landed('ALL-LAST')
  tally.check('a message kind never paints', absent('ALL-MESSAGE'))
  tally.check('a plain notice never paints', absent('ALL-NOTICE'))
  tally.check('corrections and asks paint', !absent('ALL-CORRECTION') && !absent('ALL-ASK'))
  tally.check('a completed run paints no done row: the completion notice carries it', painted().filter(row => row.text === 'done' && row.fields.name === 'solo').length === 0)
  const workbench = board.view()
  tally.check('the Workbench projection is untouched by the display controls: no lifecycle launch or Joined rows, the public posts and the completion notice', workbench.events.every(event => { const lifecycle = (event as { lifecycle?: { kind: string } }).lifecycle; return lifecycle === undefined || lifecycle.kind === 'done' }) && workbench.events.some(event => event.text.includes('ALL-MESSAGE')), workbench.events.map(event => event.text.slice(0, 20)).join(' | '))
  const consumed = (): Record<string, number> => {
    const db = new (requireRuntime('bun:sqlite').Database)(path, { readonly: true }) as { prepare(sql: string): { get(): { n: number } }; close(): void }
    const count = (sql: string): number => Number(db.prepare(sql).get().n)
    try { return { presented: count("SELECT COUNT(*) AS n FROM deliveries WHERE state != 'pending'"), seen: count('SELECT COUNT(*) AS n FROM seen_events'), read: count('SELECT COUNT(*) AS n FROM read_events') } } finally { db.close() }
  }
  const beforeBurst = consumed()

  tally.section('§6 a burst larger than the Workbench page paints whole, in sequence')
  for (let i = 0; i < 40; i++) post(writer, `burst-${i}`, `burst row ${String(i).padStart(2, '0')} BURST-${String(i).padStart(2, '0')}`)
  await landed('BURST-39')
  const burst = painted().filter(row => row.text.includes('BURST-')).map(row => row.text.slice(-2))
  tally.check('all forty rows painted, in order', burst.length === 40 && burst.every((n, i) => Number(n) === i), burst.join(','))
  tally.check('no row painted twice', new Set(painted().map(row => row.id)).size === painted().length)
  const afterBurst = consumed()
  tally.check('painting forty rows presented, read or marked nothing for any seat: the deliveries the posts created stay pending', JSON.stringify(afterBurst) === JSON.stringify(beforeBurst), `${JSON.stringify(beforeBurst)} → ${JSON.stringify(afterBurst)}`)

  tally.section('§7 off stops new rows, on resumes at the current sequence; /swarm off suspends, /swarm on resumes')
  tally.check('explicit off', (await command('/swarmchat off')) === 'Swarm chat off')
  post(judge, 'o1', 'posted while the chat is off OFF-1')
  post(judge, 'o2', 'posted while the chat is off OFF-2')
  const late = { author: { sessionId: sid, agentId: 'a-late', executionId: 'e-late' }, name: 'late', team: 'lists' }
  board.enroll(late)
  assert(board.post(late, { clientOpId: 'park-late', kind: 'notice', text: 'Crewmate "late" completed', lifecycle: { kind: 'parked', event: 'seat lists-judge posts', result: 'LATE-REPORT' } }, 'mirror').ok, 'mirror parked notice park-late failed in src/crew/board/store.ts')
  await until('the park row of the seat that started while the chat was off painted', () => painted().some(row => row.fields.name === 'late' && row.text.startsWith('parked')))
  const lateRows = painted().filter(row => row.fields.name === 'late')
  tally.check('with /swarmchat off a seat that starts paints its start row and one that parks its park row, which carries the seat\'s final message', lateRows.map(row => row.text).join(' | ') === 'joined · team lists | parked · waiting on seat lists-judge posts' && lateRows.every(row => row.fields.agent === 'a-late') && (lateRows[1]!.fields.lifecycle as { result?: string }).result === 'LATE-REPORT', lateRows.map(row => `${row.text} ${JSON.stringify(row.fields.lifecycle)}`).join(' | '))
  tally.check('explicit on', (await command('/swarmchat on')) === 'Swarm chat on')
  post(judge, 'o3', 'posted after the chat came back ON-1')
  await landed('ON-1')
  tally.check('the posts made while off never paint', absent('OFF-1') && absent('OFF-2'))
  const swarmOff = await command('/swarm off')
  tally.check('/swarm off answers its usual words', swarmOff.startsWith('Crew chat messages hidden for this session'), swarmOff)
  post(judge, 's1', 'posted while swarm is off SUSPENDED-1')
  tally.check('the session choice survives /swarm off', board.chat().on === true)
  tally.check('/swarm on answers its usual words again', (await command('/swarm on')).startsWith('Crew chat messages shown for this session'))
  await settled()
  post(judge, 's2', 'posted after swarm came back RESUMED-1')
  await landed('RESUMED-1')
  tally.check('the post made while swarm was off never paints', absent('SUSPENDED-1'))

  tally.section('§8 a resumed session keeps its choice; a new session starts on; a board whose channel was off at the launch is introduced by hand')
  const before = painted().length
  host.end()
  await host.stop(30_000)
  host = boot(['--resume', sid])
  await host.initialize({ partial_rows: true })
  await settled()
  post(judge, 'r1', 'posted to the resumed session RESUMED-ROW')
  await landed('RESUMED-ROW')
  tally.check('the resumed session paints without a command', painted().length === before + 1)
  tally.check('its first answer is the toggle off, so the choice was on', (await command('/swarmchat')) === 'Swarm chat off')
  host.end()
  await host.stop(30_000)
  host = boot([])
  await host.initialize({ partial_rows: true })
  tally.check('a new session: /swarm on', (await command('/swarm on')).startsWith('Crew chat messages shown for this session'))
  const fresh = findFiles(world.config, 'board.sqlite').find(p => p !== path)!
  const freshBoard = open(fresh, basename(dirname(dirname(dirname(fresh)))))
  tally.check('its channel starts on, filter all', JSON.stringify(freshBoard.chat()) === JSON.stringify({ on: true, filter: { kind: 'all' } }), JSON.stringify(freshBoard.chat()))
  tally.check('and its first toggle switches it off', (await command('/swarmchat')) === 'Swarm chat off')
  freshBoard.close()
  host.end()
  await host.stop(30_000)
  host = boot([])
  const quiet = String((await host.initialize({ partial_rows: true })).session_id)
  const quietPath = join(dirname(sessionDir), quiet, 'boards', 'wave', 'board.sqlite')
  const prepared = open(quietPath, quiet)
  prepared.setChat({ on: false, filter: { kind: 'all' } })
  prepared.close()
  const quietTranscript = join(dirname(sessionDir), `${quiet}.jsonl`)
  const quietOn = await command('/swarm on')
  tally.check('a third session: /swarm on against a board whose channel is already off says the messages are on and that Swarm chat still hides them', quietOn === 'Crew chat messages are on for this session — hidden while Swarm chat is off; /swarmchat on shows them.', quietOn)
  await settled()
  tally.check('no launch row paints while the channel is off', !paintedRows(quietTranscript).some(row => row.text === 'Swarm launched'), paintedRows(quietTranscript).map(row => row.text).join(' | '))
  tally.check('/swarmchat turns it on by hand', (await command('/swarmchat')) === 'Swarm chat on')
  await until('the launch row introduced by hand painted', () => paintedRows(quietTranscript).some(row => row.text === 'Swarm launched'))
  tally.check('the launch row introduced by hand lands once, after the command output', paintedRows(quietTranscript).filter(row => row.text === 'Swarm launched').length === 1 && lineOf('"content":"Swarm launched"', quietTranscript) > lineOf('local-command-stdout>Swarm chat on', quietTranscript), `${lineOf('"content":"Swarm launched"', quietTranscript)} vs ${lineOf('local-command-stdout>Swarm chat on', quietTranscript)}`)
  tally.check('and a later off and on never repeats it', (await command('/swarmchat')) === 'Swarm chat off' && (await command('/swarmchat')) === 'Swarm chat on' && paintedRows(quietTranscript).filter(row => row.text === 'Swarm launched').length === 1)
} finally {
  record('swarm-party-controls-out.txt', raw)
  if (transcript && existsSync(transcript)) record('swarm-party-controls-transcript.jsonl', readFileSync(transcript, 'utf8'))
  if (board) record('swarm-party-controls-board.json', JSON.stringify({ view: board.view(), cursor: board.screenCursor(), events: board.screenEvents(0) }))
  board?.close()
  await host.stop(5_000)
  await closeWorld(world)
}
tally.finish()
