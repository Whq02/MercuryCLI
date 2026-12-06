#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs, type AvailableCaptureDriver } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { distBuildTree } from '../lib/refDist.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const REPO = join(import.meta.dir, '..', '..')
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const KEEP = process.argv.includes('--keep')
const DIST = argAfter('--dist') ?? process.env.MERCURY_PROOF_DIST ?? join(REPO, 'dist', 'mercury.mjs')
const ONLY = argAfter('--leg')?.split(',')
if (!existsSync(DIST)) {
  console.error(`✗ ${DIST} missing — run \`bun run build.ts\` first, or name a bundle with --dist`)
  process.exit(1)
}
let failures = 0
let checks = 0
const WHERE = 'the start and park rows are painted by src/screen/messages/CrewChatRow.tsx from the rows src/crew/board/party.ts records, the launch block by renderGroupedCrewmateToolUse in src/tools/crewmate/rows.tsx; the frame text files named in the last lines show what was painted'
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail.slice(0, 700)}${detail ? '; ' : ''}${WHERE}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))

const resolved = resolveCaptureDriver()
if (resolved.kind !== 'posix-pty') {
  console.log(`__SUITE_SKIPPED seat-rows-drive: ${resolved.kind === 'unavailable' ? `${resolved.reason} (${resolved.remedy})` : `the ${resolved.kind} capture driver is not driven by this proof`}`)
  process.exit(0)
}
const driver: AvailableCaptureDriver = resolved
const nodeBeside = (dist: string): string => {
  const vendored = vendoredNodeIn(dirname(dist))
  return existsSync(vendored) ? vendored : 'node'
}
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'seat-rows-drive-')))
const FRAMES = argAfter('--frames') ?? join(SCRATCH, 'frames')
mkdirSync(FRAMES, { recursive: true })

const CHILD_MODEL = 'claude-opus-4-6'
const CHILD_GATE = 'opus-4-6'
const START = 'START-CREW'
const JUDGE = 'SEAT-JUDGE-PROMPT'
const WRITER = 'SEAT-WRITER-PROMPT'
const HARBOUR = 'SEAT-HARBOUR-PROMPT'
const HARBOUR_JOB = 'Count every boat in the old harbour'
const WAIT_WORDS = 'seat writer posts'
const JUDGE_REPORT = 'JUDGE-REPORT the list is not here yet.\nIt waits on the writer.\nThird line of the judge report.'
const seat = (marker: string, turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, model: CHILD_MODEL, whenModel: CHILD_GATE, whenBody: marker }) as ScriptedTurn
const YARD = 'START-YARD'
const PORTER = 'SEAT-PORTER-PROMPT'
const MASON = 'SEAT-MASON-PROMPT'
const LONG_NAME = 'mason-of-the-north-yard-gate-1'

function yardScript(): ScriptedTurn[] {
  return [
    {
      kind: 'paced_tool_use',
      preDeltas: ['Sending the yard crew.'],
      gapMs: 20,
      whenBody: YARD,
      tools: [
        { name: 'Crewmate', id: 'launch-porter', input: { name: 'porter', team: 'yard', description: 'Carry the boxes', prompt: `${PORTER}: carry the boxes and report.`, crewmate_type: 'mercury-crew', model: CHILD_MODEL } },
        { name: 'Crewmate', id: 'launch-mason', input: { name: LONG_NAME, team: 'yard', description: 'Lay the wall', prompt: `${MASON}: lay the wall and report.`, crewmate_type: 'mercury-crew', model: CHILD_MODEL } },
      ],
    },
    { kind: 'text', text: 'LEAD-YARD-DONE both reported.', whenBody: YARD },
    seat(PORTER, { kind: 'stream', headerDelayMs: 5000, gapMs: 30, blocks: [], tools: [{ name: 'Bash', id: 'porter-carry', input: { command: 'sleep 8', description: 'carry the boxes' } }] }),
    seat(PORTER, { kind: 'text', text: 'PORTER-REPORT twelve boxes carried.' }),
    seat(MASON, { kind: 'stream', headerDelayMs: 9000, gapMs: 300, blocks: [{ type: 'text', deltas: Array.from({ length: 14 }, (_, n) => `Course ${n + 1} of the wall is laid. `) }] }),
    ...Array.from({ length: 6 }, () => ({ kind: 'text' as const, text: 'Noted.' })),
  ]
}

function script(work: string): ScriptedTurn[] {
  const readme = join(work, 'README.md')
  return [
    {
      kind: 'paced_tool_use',
      preDeltas: ['Launching the crew.'],
      gapMs: 20,
      whenBody: START,
      tools: [
        { name: 'Crewmate', id: 'launch-judge', input: { name: 'judge', team: 'lists', description: 'Judge the lists', prompt: `${JUDGE}: declare the wait, then report.`, crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } },
        { name: 'Crewmate', id: 'launch-writer', input: { name: 'writer', team: 'lists', description: 'Write the list', prompt: `${WRITER}: write the list and report.`, crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } },
        { name: 'Crewmate', id: 'launch-harbour', input: { description: HARBOUR_JOB, prompt: `${HARBOUR}: count the boats and report.`, crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } },
      ],
    },
    { kind: 'text', text: 'LEAD-LAUNCHED the crew.', whenBody: START },
    seat(JUDGE, { kind: 'stream', headerDelayMs: 6000, gapMs: 30, blocks: [], tools: [{ name: 'CrewBoard', id: 'judge-wait', input: { op: 'post', clientOpId: 'judge-wait', kind: 'ask', text: `@main wake me when ${WAIT_WORDS}` } }] }),
    seat(JUDGE, { kind: 'text', text: JUDGE_REPORT }),
    seat(JUDGE, { kind: 'stream', headerDelayMs: 8000, gapMs: 30, blocks: [{ type: 'text', deltas: ['JUDGE-SECOND-REPORT the list is judged.'] }] }),
    seat(WRITER, {
      kind: 'stream',
      headerDelayMs: 10000,
      gapMs: 450,
      blocks: [{ type: 'thinking', deltas: Array.from({ length: 24 }, (_, n) => `weighing row ${n + 1} of the list. `) }],
      tools: [
        { name: 'Bash', id: 'writer-rest', input: { command: 'sleep 9', description: 'Rest a moment' } },
        { name: 'Read', id: 'writer-read', input: { file_path: readme } },
      ],
      usage: { input_tokens: 6, output_tokens: 644, cache_read_input_tokens: 17000, cache_creation_input_tokens: 8200 },
    }),
    seat(WRITER, {
      kind: 'stream',
      headerDelayMs: 600,
      gapMs: 400,
      blocks: [{ type: 'text', deltas: Array.from({ length: 16 }, (_, n) => `Row ${n + 1} of the list is written out. `) }],
      tools: [{ name: 'CrewBoard', id: 'writer-post', input: { op: 'post', clientOpId: 'writer-ready', kind: 'result', text: '@judge the list is ready ROW-RESULT' } }],
      usage: { input_tokens: 9, output_tokens: 310, cache_read_input_tokens: 25200, cache_creation_input_tokens: 900 },
    }),
    seat(WRITER, { kind: 'text', text: 'WRITER-REPORT the list is written.\nSecond line of the writer report.' }),
    seat(HARBOUR, {
      kind: 'stream',
      headerDelayMs: 14000,
      gapMs: 30,
      blocks: [],
      tools: [
        { name: 'Read', id: 'harbour-read', input: { file_path: readme } },
        { name: 'Bash', id: 'harbour-count', input: { command: 'sleep 34', description: 'count the boats' } },
      ],
    }),
    seat(HARBOUR, { kind: 'text', text: 'HARBOUR-REPORT nine boats.' }),
    ...Array.from({ length: 16 }, () => ({ kind: 'text' as const, text: 'Noted.' })),
  ]
}

type Cell = { c: string; fg: string }
type Grid = { grid: Cell[][] }
type Payload = Grid & { marks?: ({ label: string; atTick: number } & Grid)[]; endReason?: string; sendReceipts?: unknown[] }
type Send = Record<string, unknown>
type Frame = { lines: string[] }
const linesOf = (g: Grid): string[] => g.grid.map(r => r.map(c => c.c || ' ').join('').replace(/\s+$/, ''))
type Capture = { frames: Map<string, Frame>; endReason: string; receipts: number; status: number | null }

const FACE = { data: '\r', atTick: 999, awaitText: 'New Session', requireAwait: true, minTick: 8, awaitSettleTicks: 4, awaitStableTicks: 3 }
const COMPOSER = 'Type a prompt'
const type = (data: string, awaitBefore: string, settle = 3): Send => ({ data, atTick: 999, awaitText: awaitBefore, requireAwait: true, minTick: 2, awaitSettleTicks: settle })
const moment = (awaitText: string, mark: string, settle: number): Send => ({ data: '', atTick: 999, awaitText, requireAwait: true, minTick: 2, awaitSettleTicks: settle, mark })
const CLICK = '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'
const PARK_ROW = '[judge] parked'
const PARKED_SIDE = 'team lists · parked · waiting on'
const TRANSCRIPT_VIEW = 'detailed transcript'
const SWARM_OFF = '/swarm off'
const LAUNCH_ROW = '[main] Swarm launched'

type Leg = { tag: string; cols: number; rows: number; before: string | null; yard?: true; named?: true }
const LEGS: Leg[] = [
  { tag: 'wide', cols: 120, rows: 52, before: null, named: true },
  { tag: 'narrow', cols: 80, rows: 52, before: null },
  { tag: 'wide-chat-off', cols: 120, rows: 52, before: '/swarmchat off', named: true },
  { tag: 'narrow-chat-off', cols: 80, rows: 52, before: '/swarmchat off' },
  { tag: 'wide-swarm-off', cols: 120, rows: 52, before: SWARM_OFF, named: true },
  { tag: 'narrow-swarm-off', cols: 80, rows: 52, before: SWARM_OFF },
  { tag: 'wide-foreground', cols: 120, rows: 40, before: null, yard: true, named: true },
  { tag: 'narrow-foreground', cols: 80, rows: 40, before: null, yard: true },
]

async function run(leg: Leg): Promise<Capture> {
  const base = join(SCRATCH, leg.tag)
  const home = join(base, 'home')
  const work = join(base, 'work')
  for (const dir of [home, work]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(work, 'README.md'), '# the seat-rows fixture\n')
  seedFirstRun(home, [work])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { sovereignConsentSeen: true }, activity: { tips: { enabled: false } }, swarm: { enabled: true } }))
  const api = await startFixtureApi(leg.yard ? yardScript() : script(realpathSync(work)))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HOME: join(home, 'proof-home'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_UPDATE_NOTICE: '0',
    MERCURY_OPERATOR: 'sam',
    ANTHROPIC_BASE_URL: api.url,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    BROWSER: '/usr/bin/true',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    COLORTERM: 'truecolor',
  }
  for (const key of ['NODE_ENV', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'HF_TOKEN', 'MERCURY_MODEL', 'MERCURY_CRITTER', 'CI']) delete env[key]
  const done = leg.yard ? 'LEAD-YARD-DONE' : '[Crewmate] Count every'
  const sends: Send[] = leg.yard ? [FACE, type(`${YARD} send the yard crew\r`, COMPOSER, 4), moment('12 out · Running', 'running', 6), moment(done, 'done', 10)] : [
    FACE,
    ...(leg.before === null ? [] : [type(`${leg.before}\r`, COMPOSER, 4), type('', `❯ ${leg.before}`, 6)]),
    type(`${START} launch the crew\r`, COMPOSER, 4),
    moment('waiting for the first byte', 'start', 6),
    moment(PARKED_SIDE, 'parked', 5),
    ...(leg.before === null ? [type('\x0f', PARKED_SIDE, 3), moment(TRANSCRIPT_VIEW, 'parked-transcript', 5), type('\x0f', TRANSCRIPT_VIEW, 2)] : []),
    moment('reasoning', 'thinking', 10),
    moment('Reading', 'reading', 6),
    moment('streaming', 'streaming', 8),
    moment('[judge] joined · team lists · waiting for the first byte', 'woken', 6),
    moment(done, 'final', 10),
    ...(leg.before === null ? [{ data: CLICK, atTick: 999, awaitText: PARK_ROW, requireAwait: true, minTick: 2, awaitSettleTicks: 3, targetText: PARK_ROW, targetDx: 4 }, moment('lines ⌄', 'opened', 4)] : []),
    ...(leg.before === SWARM_OFF ? [type('/swarm on\r', COMPOSER, 4), moment(LAUNCH_ROW, 'swarm-on', 6)] : []),
  ]
  const cfgPath = join(base, 'cfg.json')
  const outPath = join(base, 'grid.json')
  const total = 900
  writeFileSync(cfgPath, JSON.stringify({ argv: [nodeBeside(DIST), DIST, '--sovereign'], cwd: work, cols: leg.cols, rows: leg.rows, total, sends, readyText: [done], stableTicks: 8, out: outPath }))
  const child = spawn(driver.python, [captureEngineEntry(driver, REPO), cfgPath], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', c => { output += String(c) })
  child.stderr.on('data', c => { output += String(c) })
  const status = await new Promise<number | null>(resolve => {
    const wall = setTimeout(() => { output += '\ncapture deadline exceeded\n'; child.kill('SIGKILL') }, vshotBudgetMs(total * 200 + 60_000))
    child.once('error', error => { output += `\n${String(error)}\n` })
    child.once('close', code => { clearTimeout(wall); resolve(code) })
  })
  await api.close()
  writeFileSync(join(base, 'vshot.log'), output)
  writeFileSync(join(base, 'requests.json'), JSON.stringify(api.requests.map(request => ({ path: request.path, model: (request.body as { model?: string } | null)?.model ?? null, bytes: request.raw.length })), null, 1))
  const frames = new Map<string, Frame>()
  let endReason = 'no capture'
  let receipts = 0
  if (existsSync(outPath)) {
    const payload = JSON.parse(readFileSync(outPath, 'utf8')) as Payload
    endReason = payload.endReason ?? 'unknown'
    receipts = payload.sendReceipts?.length ?? 0
    for (const m of [...(payload.marks ?? []), { label: 'end', atTick: 0, grid: payload.grid }]) {
      frames.set(m.label, { lines: linesOf(m) })
      writeFileSync(join(FRAMES, `${leg.tag}-${m.label}.txt`), linesOf(m).join('\n') + '\n')
    }
  }
  return { frames, endReason, receipts, status }
}

const rowsWith = (frame: Frame | undefined, needle: string): string[] => (frame?.lines ?? []).filter(line => line.includes(needle)).map(line => (line.split('│').find(part => part.includes(needle)) ?? line).trim())
const rowWith = (frame: Frame | undefined, needle: string): string => rowsWith(frame, needle)[0] ?? ''
const count = (frame: Frame | undefined, needle: string): number => rowsWith(frame, needle).length
const treeLines = (frame: Frame | undefined): string[] => (frame?.lines ?? []).filter(line => /[├└]─ /.test(line))
const show = (frame: Frame | undefined, needles: string[]): string => needles.map(needle => rowsWith(frame, needle).join(' // ') || `(no row holds "${needle}")`).join(' | ')

console.log(`a seat's life paints one row each: the start row with its live activity, the park row, the completed notice; at 120 and 80 columns, with /swarmchat off and with the Swarm switch off (${LEGS.filter(leg => leg.named).map(leg => leg.tag).join(' and ')} run only when --leg names them)\n  bundle ${DIST} (build tree ${distBuildTree(DIST)?.slice(0, 12) ?? 'unknown'})\n  scratch ${SCRATCH}\n  frames ${FRAMES}`)
try {
  for (const leg of LEGS) {
    if (ONLY === undefined ? leg.named === true : !ONLY.includes(leg.tag)) continue
    section(`${leg.tag}: ${leg.cols}x${leg.rows}${leg.before === null ? '' : `, after ${leg.before}`}`)
    const shot = await run(leg)
    const wide = leg.cols >= 100
    const quiet = leg.before !== null
    const at = (label: string): Frame | undefined => shot.frames.get(label)
    check('the journey ran to its end', shot.endReason === 'stable' || shot.endReason === 'ready', `endReason ${shot.endReason} · ${shot.receipts} sends fired · capture exit ${shot.status}`)
    if (leg.yard) {
      const running = at('running')
      const plain = (frame: Frame | undefined, name: string): boolean => new RegExp(`^\\d\\d:\\d\\d:\\d\\d \\[${name}\\] joined · team yard$`).test(rowWith(frame, `[${name}] joined`))
      check('while a foreground launch runs, each call keeps its own live line, as it did', count(running, 'crewmate Carry the boxes') === 1 && count(running, 'crewmate Lay the wall') === 1 && count(running, '└ claude-opus-4-6 · running for') === 2, show(running, ['crewmate Carry', 'crewmate Lay', '└ claude-opus-4-6']))
      check('and its seats\' start rows say joined alone: the live activity is painted once, on the call\'s own line', plain(running, 'porter') && plain(running, LONG_NAME), show(running, ['[porter] joined', `[${LONG_NAME}] joined`]))
      const done = at('done')
      check('when the launch ends its header stands alone: no member line is painted under it', count(done, '2 crewmates finished') === 1 && treeLines(done).length === 0 && count(done, '└ claude-opus-4-6') === 0, `${count(done, '2 crewmates finished')} headers · ${treeLines(done).map(line => line.trim()).join(' // ')} · ${show(done, ['└ claude-opus-4-6'])}`)
      check('and each seat\'s start row says how long it took', /^\d\d:\d\d:\d\d \[porter\] joined · team yard · landed in \d+s · \d+ context$/.test(rowWith(done, '[porter] joined')), show(done, ['[porter] joined']))
      check(wide ? 'a seat launched with a name of 30 columns keeps it whole, and at 120 columns its row has room for the time and the context count' : 'a seat launched with a name of 30 columns keeps it whole at 80 columns, and its side yields: the context count is dropped', new RegExp(`^\\d\\d:\\d\\d:\\d\\d \\[${LONG_NAME}\\] joined · team yard · landed in \\d+s${wide ? ' · \\d+ context' : ''}$`).test(rowWith(done, `[${LONG_NAME}] joined`)), show(done, [`[${LONG_NAME}] joined`]))
      continue
    }

    const start = at('start')
    check('a seat that starts paints one row, in the joined row\'s design: the clock, the name, joined, the team', count(start, '[judge] joined · team lists') === 1 && count(start, '[writer] joined · team lists') === 1 && /^\d\d:\d\d:\d\d \[judge\] joined · team lists/.test(rowWith(start, '[judge] joined')), show(start, ['[judge] joined', '[writer] joined']))
    check('the start row carries the seat\'s live activity to its right, on one line', rowWith(start, '[writer] joined · team lists').includes('waiting for the first byte') && rowWith(start, '[judge] joined · team lists').includes('waiting for the first byte'), show(start, ['[judge] joined', '[writer] joined']))
    check('the launch block keeps its header and paints no seat a second time: no tree line stands under it', count(start, '3 background crewmates launched') === 1 && treeLines(start).length === 0, `${count(start, '3 background crewmates launched')} headers · tree lines: ${treeLines(start).map(line => line.trim()).join(' // ')}`)
    check('a crewmate with no name shows its description as its plate, cut to 24 columns while the row carries activity, and no team', /\[Count every boat in the…\] joined · /.test(rowWith(start, '[Count every')) && !rowWith(start, '[Count every').includes('team'), show(start, ['[Count every']))
    check('before any usage is reported the row paints the phase alone: the words "usage not reported" never stand on it', (start?.lines ?? []).every(line => !line.includes('usage not reported')), show(start, ['usage not reported']))

    const thinking = at('thinking')
    check('thinking: the writer\'s row says reasoning with its counter', /\[writer\] joined · team lists · .*reasoning \d+s/.test(rowWith(thinking, '[writer] joined')), show(thinking, ['[writer] joined']))

    const reading = at('reading')
    check('reading: the writer\'s row says what it reads, after its counts', /\[writer\] joined · team lists · .*context · .*Reading README\.md/.test(rowWith(reading, '[writer] joined')), show(reading, ['[writer] joined']))
    check('running: the unnamed seat\'s row says what it runs', rowWith(reading, '[Count every').includes('Running count the boats'), show(reading, ['[Count every']))
    check(wide ? 'at 120 columns the pane has room for the context count and in · out, and cached is dropped first' : 'at 80 columns cached and in · out are dropped and the context count stays', wide ? /context · \d+ in · \d+ out · Reading/.test(rowWith(reading, '[writer] joined')) && !rowWith(reading, '[writer] joined').includes('cached') : /context · Reading/.test(rowWith(reading, '[writer] joined')) && !/ in · /.test(rowWith(reading, '[writer] joined')), show(reading, ['[writer] joined']))

    const streaming = at('streaming')
    check('streaming: the writer\'s row says streaming with its token count', /\[writer\] joined · team lists · .*streaming · ~\d+ tokens so far/.test(rowWith(streaming, '[writer] joined')), show(streaming, ['[writer] joined']))

    const parked = at('parked')
    check('a seat that parks paints one row, the parked one: no completed notice stands beside it', count(parked, `[judge] parked · waiting on ${WAIT_WORDS}`) === 1 && count(parked, '[Crewmate] Judge the lists') === 0, show(parked, ['[judge] parked', '[Crewmate] Judge the lists']))
    check('the park row keeps the fold that opens the seat\'s final message: · 3 lines ›', /\[judge\] parked · waiting on seat writer posts · 3 lines ›/.test(rowWith(parked, '[judge] parked')), show(parked, ['[judge] parked']))
    check('the parked seat\'s start row says parked and what it waits on', rowWith(parked, '[judge] joined · team lists').includes(`parked · waiting on ${WAIT_WORDS}`), show(parked, ['[judge] joined']))

    const woken = at('woken')
    check('a seat woken after a park goes live again on its start row, and no row is invented for the wake', rowWith(woken, '[judge] joined · team lists').includes('waiting for the first byte') && count(woken, '[judge] joined') === 1, show(woken, ['[judge] joined']))

    const final = at('final')
    check('a seat that finishes paints one row, the completed notice', count(final, '[Crewmate] Write the list · completed') === 1 && count(final, '[Crewmate] Judge the lists · completed') === 1 && count(final, '[Crewmate] Count every') === 1, show(final, ['[Crewmate]']))
    check('a finished seat\'s start row says how long it took, then its context count', /\[writer\] joined · team lists · landed in \d+s · .*context/.test(rowWith(final, '[writer] joined')), show(final, ['[writer] joined']))
    check('the launch block still paints no seat a second time at the end', treeLines(final).length === 0 && count(final, '3 background crewmates launched') === 1, treeLines(final).map(line => line.trim()).join(' // '))

    if (!quiet) {
      const opened = at('opened')
      const under = (opened?.lines ?? []).map(line => { const parts = line.split('│'); return (parts.length >= 3 ? parts[1]!.replace(/^ /, '') : line).trimEnd() })
      const parkAt = under.findIndex(line => line.includes(PARK_ROW))
      check('a click on the park row opens the seat\'s final message under it, two columns in, as the completed notice opens', parkAt >= 0 && under[parkAt]!.includes('· 3 lines ⌄') && JUDGE_REPORT.split('\n').every((line, n) => (under[parkAt + 1 + n] ?? '') === `  ${line}`), under.slice(Math.max(0, parkAt), parkAt + 5).join(' // '))
      const whole = at('parked-transcript')
      check('the transcript view (ctrl+o) shows the park as one row too, with the seat\'s final message open under it and nowhere else', count(whole, `${PARK_ROW} · waiting on ${WAIT_WORDS} · 3 lines ⌄`) === 1 && count(whole, '[Crewmate] Judge the lists') === 0 && JUDGE_REPORT.split('\n').every(line => count(whole, line) === 1), show(whole, [PARK_ROW, '[Crewmate] Judge the lists', 'JUDGE-REPORT']))
      check('with the chat on, a seat\'s post paints as a message row', count(final, '[writer] @judge the list is ready ROW-RESULT') === 1, show(final, ['ROW-RESULT']))
      check('and the launch row of the board paints once', count(final, '[main] Swarm launched') === 1, show(final, ['Swarm launched']))
    } else {
      check(`${leg.before} hides board messages only: no message row, no Swarm launched row`, count(final, 'ROW-RESULT') === 0 && count(final, 'Swarm launched') === 0 && count(final, `[judge] @main wake me`) === 0, show(final, ['ROW-RESULT', 'Swarm launched', '[judge] @main']))
      check('a post to the lead that the chat does not paint keeps its Crewboard notice', count(final, '[Crewboard] judge · ask · @main wake me when') === 1, show(final, ['[Crewboard]']))
      if (leg.before === SWARM_OFF) {
        const shown = at('swarm-on')
        check('after /swarm on the board\'s launch row paints once, and the messages posted while Swarm was off stay unpainted', count(shown, LAUNCH_ROW) === 1 && count(shown, 'ROW-RESULT') === 0, show(shown, [LAUNCH_ROW, 'ROW-RESULT']))
      }
    }
  }
} finally {
  if (failures === 0 && !KEEP && argAfter('--frames') === undefined) removeScratch(SCRATCH)
  else console.log(`\n  frames kept at ${FRAMES}; each leg's capture log, request list and config are under ${SCRATCH}`)
}
console.log(failures === 0 ? `\n✅ A SEAT'S LIFE PAINTS ONE ROW EACH — ${checks} checks` : `\n❌ ${failures} of ${checks} checks failed`)
process.exit(failures === 0 ? 0 : 1)
