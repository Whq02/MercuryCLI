#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CONFIG_HOME, RUNTIME_CWD, SID, cleanupScenario, encodeFixtureTranscript, scenario } from '../ui/renderScenarios.ts'
import { gridToPng } from '../ui/gridToPng.ts'
import { getProjectDir, projectSlug } from '../../src/sessions/transcripts/sessionStoragePortable.ts'
import { readSessionWorkers } from '../../src/daemon/concourse-workers/concourseWorkers.ts'
import { vshotBudgetMs } from '../lib/captureDriver.ts'

function reapRenderDaemonSessions(): void {
  const dir = process.env.MERCURY_DAEMON_DIR
  if (!dir) return
  for (const rec of Object.values(readSessionWorkers(dir))) {
    if (rec.pid !== undefined && rec.endedAt === undefined) {
      try {
        process.kill(rec.pid, 'SIGTERM')
      } catch {
      }
    }
  }
  try {
    const pidFile = join(dir, 'daemon.pid')
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM')
    }
  } catch {
  }
}

const VSHOT = join(import.meta.dir, '..', 'ui', 'vshot.py')
const REPO = join(import.meta.dir, '..', '..')
const CAPTURE_DIR = process.env.PROMPTS_PANEL_CAPTURE_DIR ?? mkdtempSync(join(tmpdir(), 'prompts-panel-captures-'))
const PROJECTS = getProjectDir(RUNTIME_CWD)

type Cell = { c: string }
type Grid = { grid: Cell[][]; endReason?: string }
const text = (g: Grid): string => g.grid.map(r => r.map(c => c.c || ' ').join('')).join('\n')
const flat = (s: string): string => s.replace(/[│╭╮╰╯─▔]/g, ' ').replace(/\s+/g, ' ')
const painted = (g: Grid): number => g.grid.reduce((n, r) => n + r.filter(c => c.c && c.c !== ' ').length, 0)
function panel(g: Grid): Grid {
  const at = (x: number, y: number): string => g.grid[y]?.[x]?.c ?? ' '
  const y = g.grid.findIndex(row => /Mercury — (prompts|workbench)/.test(row.map(c => c.c || ' ').join('')))
  if (y < 0) return g
  let left = g.grid[y]!.map(c => c.c || ' ').join('').search(/Mercury — (prompts|workbench)/)
  while (left >= 0 && at(left, y) !== '│') left--
  let top = y
  while (top >= 0 && at(left, top) !== '╭') top--
  const right = left < 0 || top < 0 ? -1 : g.grid[top]!.findIndex((c, x) => x > left && c.c === '╮')
  let bottom = y
  while (bottom < g.grid.length && at(left, bottom) !== '╰') bottom++
  if (right < 0 || bottom >= g.grid.length) return g
  return { ...g, grid: g.grid.slice(top, bottom + 1).map(row => row.slice(left, right + 1)) }
}

const ESC = '\u001b'
const UP = `${ESC}[A`
const DOWN = `${ESC}[B`
const ENTER = '\r'
const TAB = '\t'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
  if (!cond) console.log(`         change the panel in src/screen/prompts-panel/PromptsPanel.tsx (or CrewChatPanel.tsx for the crew tab) and the /workbench command in src/commands/workbench/workbench.tsx; the capture text is saved as ${CAPTURE_DIR}/<tag>-<cols>x<rows>.txt, so open the file named by the L-number in the label`)
}

mkdirSync(CAPTURE_DIR, { recursive: true })

function base(extra: Record<string, unknown>): Record<string, unknown> {
  return { isSidechain: false, entrypoint: 'cli', cwd: RUNTIME_CWD, sessionId: SID, version: '1.0.0-beta.1', gitBranch: 'main', ...extra }
}
function chain(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  let prev: string | null = null
  return rows.map((r, i) => {
    const uuid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
    const out = base({ ...r, uuid, parentUuid: prev })
    prev = uuid
    return out
  })
}
const at = (m: number, s = 0): string => `2026-08-26T09:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`
const assistant = (content: unknown[], ts: string, id: string): Record<string, unknown> => ({
  type: 'assistant',
  requestId: `req_${id}`,
  message: { id: `msg_${id}`, type: 'message', role: 'assistant', model: 'claude-opus-4-8', content, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
  timestamp: ts,
})
const userRow = (content: unknown, ts: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'user', message: { role: 'user', content }, timestamp: ts, ...extra })

const POPULATED = chain([
  userRow('audit the retry ladder and report file:line', at(1)),
  assistant([{ type: 'text', text: 'Reading the ladder now.' }], at(1, 30), 'p1'),
  userRow('refactor the switchboard focus path\n- keep the reap law\n- one pool per boundary', at(3, 10)),
  assistant([{ type: 'tool_use', id: 'toolu_agent_panel', name: 'Crewmate', input: { name: 'PANEL', description: 'Prompts panel implementer lane', prompt: 'You are lane PANEL, the prompts-panel implementer. Read the sheet whole first.' } }], at(4), 'p2'),
  userRow([{ type: 'tool_result', tool_use_id: 'toolu_agent_panel', content: 'PANEL launched' }], at(4, 5), { toolUseResult: { status: 'launched' } }),
  userRow('<bash-input>git status --short</bash-input>', at(5)),
  userRow('<bash-stdout> M src/commands/workbench/index.ts</bash-stdout>', at(5, 2)),
  userRow('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>', at(6)),
  userRow('<local-command-stdout>Set model to opus</local-command-stdout>', at(6, 1)),
  assistant([{ type: 'tool_use', id: 'toolu_send_1', name: 'SendMessage', input: { to: 'PANEL', summary: 'go', message: 'Build tab one first; report per landed tab.' } }], at(7), 'p3'),
  userRow('<crewmate-message crewmate_id="PANEL" summary="tab one landed">PROMPTS tab landed on fix/prompts-panel — captures at both sizes attached.</crewmate-message>', at(8)),
  assistant([{ type: 'tool_use', id: 'toolu_send_2', name: 'SendMessage', input: { to: 'CLAM', message: 'Keep the splash untouched while PANEL lands.' } }], at(9), 'p4'),
  userRow('<crewmate-message crewmate_id="CLAM">understood — the splash stays.</crewmate-message>', at(9, 30)),
  userRow('ship it', at(10)),
  assistant([{ type: 'text', text: 'Shipping.' }], at(10, 20), 'p5'),
])

const NO_CREW = chain([
  userRow('first task', at(1)),
  assistant([{ type: 'text', text: 'Done.' }], at(1, 30), 'q1'),
  userRow('second task', at(2)),
])

function writeTranscript(rows: Array<Record<string, unknown>>): void {
  mkdirSync(PROJECTS, { recursive: true })
  writeFileSync(join(PROJECTS, `${SID}.jsonl`), encodeFixtureTranscript(rows, SID))
}

const PANEL_FIXTURE_KEY = 'sk-ant-panel-captures-probe'
{
  const cfgPath = join(CONFIG_HOME, '.mercury.json')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
  cfg['customApiKeyResponses'] = { approved: [PANEL_FIXTURE_KEY.slice(-20)], rejected: [] }
  writeFileSync(cfgPath, JSON.stringify(cfg))
}

const settingsPath = join(CONFIG_HOME, 'settings.json')
const readSettings = (): string | null => (existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null)
const settingsAsFound = readSettings()
function setSwarmMaster(enabled: boolean): void {
  const current = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>) : {}
  writeFileSync(settingsPath, JSON.stringify({ ...current, swarm: { ...((current['swarm'] as Record<string, unknown> | undefined) ?? {}), enabled } }))
}
function restoreSettings(): void {
  if (settingsAsFound === null) rmSync(settingsPath, { force: true })
  else writeFileSync(settingsPath, settingsAsFound)
}
setSwarmMaster(false)

const savedPromptsDir = join(CONFIG_HOME, 'saved-prompts')
function clearSavedPrompts(): void {
  rmSync(savedPromptsDir, { recursive: true, force: true })
}
function seedSavedPrompts(drafts: Array<{ id: string; text: string }>): string {
  mkdirSync(savedPromptsDir, { recursive: true })
  const file = join(savedPromptsDir, `${projectSlug(RUNTIME_CWD.normalize('NFC'))}.json`)
  writeFileSync(
    file,
    JSON.stringify({ _v: 1, drafts: drafts.map(d => ({ ...d, createdAt: '2026-08-26T09:00:00.000Z', updatedAt: '2026-08-26T09:00:00.000Z' })) }, null, 2),
  )
  return file
}

type Send = { atTick?: number; afterPrevTicks?: number; awaitText?: string; minTick?: number; awaitSettleTicks?: number; data: string }

function capture(
  tag: string,
  cols: number,
  rows: number,
  opts: {
    transcript?: Array<Record<string, unknown>> | 'none'
    sends: Send[]
    readyText: string | string[]
    total?: number
    env?: Record<string, string | undefined>
  },
): Grid {
  const gridPath = join(CAPTURE_DIR, `${tag}-${cols}x${rows}.grid.json`)
  const cfg = { ...scenario('resume-2turn', cols, rows), out: gridPath } as Record<string, unknown> & { argv: string[]; sends: Send[] }
  if (opts.transcript === 'none') {
    cfg.argv = cfg.argv.filter((a: string) => a !== '--resume' && a !== SID)
  } else if (opts.transcript) {
    writeTranscript(opts.transcript)
  }
  cfg.sends = opts.sends
  cfg.readyText = opts.readyText
  cfg.readySettleTicks = 3
  cfg.total = opts.total ?? 140
  const cfgPath = join(CAPTURE_DIR, `${tag}-${cols}x${rows}.vshot.json`)
  writeFileSync(cfgPath, JSON.stringify(cfg))
  const env: NodeJS.ProcessEnv = { ...process.env, MERCURY_CONFIG_DIR: CONFIG_HOME, ANTHROPIC_API_KEY: PANEL_FIXTURE_KEY, ...(opts.env ?? {}) }
  for (const [k, v] of Object.entries(opts.env ?? {})) if (v === undefined) delete env[k]
  let grid: Grid = { grid: [] }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = spawnSync('/usr/bin/python3', [VSHOT, cfgPath], { encoding: 'utf-8', timeout: vshotBudgetMs(120000), env })
    if (res.status !== 0) {
      console.log(`    (vshot exit ${res.status}: ${(res.stderr || '').slice(-300)})`)
      continue
    }
    grid = JSON.parse(readFileSync(gridPath, 'utf8')) as Grid
    if (painted(grid) >= 40) break
  }
  if (opts.transcript === 'none') reapRenderDaemonSessions()
  const txt = text(grid)
  writeFileSync(join(CAPTURE_DIR, `${tag}-${cols}x${rows}.txt`), txt + '\n')
  void gridToPng(gridPath, join(CAPTURE_DIR, `${tag}-${cols}x${rows}.png`)).catch(() => {})
  return grid
}

const then = (awaitText: string, data: string, settle = 2): Send => ({ atTick: 999, awaitText, minTick: 5, awaitSettleTicks: settle, data })
const after = (ticks: number, data: string): Send => ({ afterPrevTicks: ticks, data })
const OPEN_PANEL: Send[] = [then('? for shortcuts', '/workbench'), then('/workbench', ENTER)]
const OPEN_PANEL_BARE: Send[] = [
  then('New Session', ENTER),
  then('Type a prompt', '/workbench'),
  then('/workbench', ENTER),
]

const SIZES: Array<[number, number, number, number]> = [
  [100, 30, 164, 40],
]

console.log('============================================================')
console.log(' PROMPTS PANEL — captures on the built bundle (100x30; the rail card at 120x40 · 100x30)')
console.log('============================================================')

for (const [cols, rows, screenCols, screenRows] of SIZES) {
  const size = `${cols}x${rows}`
  console.log(`\n▶ ${size}`)

  {
    clearSavedPrompts()
    const g = text(panel(capture('L1-prompts', screenCols, screenRows, { transcript: POPULATED, sends: OPEN_PANEL, readyText: 'SAVED PROMPTS' })))
    check(`[${size}] L1 the three tabs are on screen`, /PROMPTS/.test(g) && /CREW TRAFFIC/.test(g) && /SAVED PROMPTS/.test(g))
    check(`[${size}] L1 the receipt roll lists the sent prompts in order`, g.indexOf('audit the retry ladder') !== -1 && g.indexOf('audit the retry ladder') < g.indexOf('refactor the switchboard') && g.indexOf('refactor the switchboard') !== -1 && g.indexOf('refactor the switchboard') < g.indexOf('ship it'))
    check(`[${size}] L1 modes read plain · bash · slash`, /plain/.test(g) && /bash/.test(g) && /slash/.test(g))
    check(`[${size}] L1 a bash send reads as typed (! git status --short)`, /! git status --short/.test(g))
    check(`[${size}] L1 a slash send reads /model opus`, /\/model opus/.test(g))
    check(`[${size}] L1 the long prompt is truncated honestly (+2 lines)`, /\+2 lines/.test(g))
    check(`[${size}] L1 the newest prompt is at the bottom under the cursor`, /▸.*ship it/.test(g))
    check(`[${size}] L6 the limits line says since when and that the transcript was resumed`, /5 prompts since \d\d:\d\d · resumed transcript included/.test(g))
    check(`[${size}] L10 no retired WORK option label reappears`, !/\bLANES\b|\bREVIEW\b|\bGRAPH\b|TO-REVIEW|no running work/.test(g))
    check(`[${size}] L4 the footer teaches the panes grammar (tab/1-9 · esc close)`, /tab\/1-9 section/.test(g) && /esc close/.test(g))
  }

  {
    setSwarmMaster(true)
    const g = text(panel(capture('L1-board', screenCols, screenRows, { transcript: POPULATED, sends: OPEN_PANEL, readyText: ['SAVED PROMPTS', 'Crew chat'] })))
    setSwarmMaster(false)
    check(`[${size}] L1b with the board on, the middle tab is the crew chat (Crew chat · PROMPTS · SAVED PROMPTS)`, /PROMPTS/.test(g) && /Crew chat/.test(g) && /SAVED PROMPTS/.test(g) && !/CREW TRAFFIC/.test(g))
  }

  {
    const g = text(panel(
      capture('L1-prompts-expanded', screenCols, screenRows, {
        transcript: POPULATED,
        sends: [...OPEN_PANEL, then('SAVED PROMPTS', UP), after(1, UP), after(1, UP), after(1, ENTER)],
        readyText: 'the prompt as sent',
      }),
    ))
    check(`[${size}] L1x ↵ expands the long prompt — the whole text shows`, /keep the reap law/.test(g) && /one pool per boundary/.test(g))
    check(`[${size}] L1x the detail names the prompt (prompt #2)`, /prompt #2/.test(g))
    check(`[${size}] L1x the length facts are honest (3 lines)`, /3 lines/.test(g))
  }

  {
    const g = text(panel(capture('L1-prompts-empty', screenCols, screenRows, { transcript: 'none', sends: OPEN_PANEL_BARE, readyText: 'SAVED PROMPTS' })))
    check(`[${size}] L1e an empty chat says so honestly`, /no prompts sent in this chat yet/.test(g))
    check(`[${size}] L6e the limits line reads nothing sent`, /0 prompts · nothing sent in this chat yet/.test(g))
  }

  {
    const g = text(panel(capture('L3-crew', screenCols, screenRows, { transcript: POPULATED, sends: [...OPEN_PANEL, then('SAVED PROMPTS', '2')], readyText: 'PANEL replied' })))
    check(`[${size}] L3 two agent threads (PANEL · CLAM), first-seen order`, g.indexOf('PANEL') !== -1 && g.indexOf('PANEL') < g.indexOf('CLAM'))
    check(`[${size}] L3 the lead's messages TO an agent and the reply back`, /to PANEL/.test(g) && /PANEL replied/.test(g) && /to CLAM/.test(g))
    check(`[${size}] L3 the launch brief is marked`, /brief ·/.test(g))
    check(`[${size}] L3 thread counts are honest (PANEL 3 messages · CLAM 2 messages)`, /3 messages/.test(g) && /2 messages/.test(g))
    check(`[${size}] L3 the header counts the agents`, /2 crewmates/.test(g))
  }

  {
    const g = text(panel(capture('L3-crew-empty', screenCols, screenRows, { transcript: NO_CREW, sends: [...OPEN_PANEL, then('SAVED PROMPTS', '2')], readyText: 'no crewmate traffic this session' })))
    check(`[${size}] L3e no agents ⇒ the honest empty line`, /no crewmate traffic this session/.test(g))
  }

  {
    clearSavedPrompts()
    const g = text(panel(capture('L7-saved-empty', screenCols, screenRows, { transcript: NO_CREW, sends: [...OPEN_PANEL, then('SAVED PROMPTS', '3')], readyText: 'no saved prompts yet' })))
    check(`[${size}] L7e an empty list says so and teaches a`, /no saved prompts yet — a writes one/.test(g))
    check(`[${size}] L7e the footer offers a new`, /a new/.test(g))
    check(`[${size}] L7e an empty tab never advertises c clear (armed ⇔ advertised)`, !/c clear/.test(g))
  }

  {
    clearSavedPrompts()
    const g = text(panel(
      capture('L7-saved-written', screenCols, screenRows, {
        transcript: NO_CREW,
        sends: [
          ...OPEN_PANEL,
          then('SAVED PROMPTS', '3'),
          then('no saved prompts yet', 'a'),
          then('new saved prompt', 'audit the retry ladder — MUST name file:line'),
          after(2, ENTER),
          then('written', 'a'),
          then('new saved prompt', 'write the release notes for 1.5.8'),
          after(2, ENTER),
          then('release notes', DOWN),
          after(2, '['),
        ],
        readyText: 'moved #2 up',
      }),
    ))
    check(`[${size}] L7w both saved prompts are listed`, /audit the retry ladder — MUST name file:line/.test(g) && /write the release notes for 1\.5\.8/.test(g))
    check(`[${size}] L7w [ reordered — the release notes now sit above the audit`, g.indexOf('write the release notes') !== -1 && g.indexOf('write the release notes') < g.indexOf('audit the retry ladder — MUST'))
    check(`[${size}] L7w the receipt names the move`, /moved #2 up/.test(g))
    check(`[${size}] L7w the footer teaches the verbs (s to composer · e edit · d delete · c clear)`, /s to composer/.test(g) && /e edit/.test(g) && /d delete/.test(g) && /c clear/.test(g))
    const files = existsSync(savedPromptsDir) ? readdirSync(savedPromptsDir) : []
    check(`[${size}] L7w the list persisted to ONE per-project JSON under the config home`, files.length === 1 && files[0]!.endsWith('.json'), files.join(', '))
    if (files.length === 1) {
      const parsed = JSON.parse(readFileSync(join(savedPromptsDir, files[0]!), 'utf8')) as { drafts: Array<{ text: string }> }
      check(`[${size}] L7w the file holds the reordered list (release notes first)`, parsed.drafts.length === 2 && parsed.drafts[0]!.text.startsWith('write the release notes'))
    }
  }

  {
    const g = text(panel(
      capture('L7-saved-clear-confirm', screenCols, screenRows, {
        transcript: NO_CREW,
        sends: [...OPEN_PANEL, then('SAVED PROMPTS', '3'), then('release notes', 'c')],
        readyText: 'clear all 2 saved prompts?',
      }),
    ))
    check(`[${size}] L7c the confirm paints in place before anything is wiped`, /clear all 2 saved prompts\? · ↵ clears · esc keeps them/.test(flat(g)))
    check(`[${size}] L7c the list is still there behind the confirm`, /write the release notes for 1\.5\.8/.test(g) && /audit the retry ladder — MUST/.test(g))
    check(`[${size}] L7c the row verbs are parked while the confirm owns input`, !/s to composer/.test(g) && /esc composer/.test(g))
    const g2 = text(panel(
      capture('L7-saved-cleared', screenCols, screenRows, {
        transcript: NO_CREW,
        sends: [...OPEN_PANEL, then('SAVED PROMPTS', '3'), then('release notes', 'c'), then('clear all', ENTER)],
        readyText: 'no saved prompts yet',
      }),
    ))
    check(`[${size}] L7c ↵ clears — the honest empty state paints`, /no saved prompts yet — a writes one/.test(g2))
    check(`[${size}] L7c the receipt says what was cleared`, /cleared 2 saved prompts — the list is empty/.test(flat(g2)))
    check(`[${size}] L7c the empty list no longer advertises c clear (armed ⇔ advertised)`, !/c clear/.test(g2))
    const files = existsSync(savedPromptsDir) ? readdirSync(savedPromptsDir) : []
    if (files.length === 1) {
      const parsed = JSON.parse(readFileSync(join(savedPromptsDir, files[0]!), 'utf8')) as { drafts: unknown[] }
      check(`[${size}] L7c on disk: the list is empty (survives a restart empty)`, parsed.drafts.length === 0)
    } else {
      check(`[${size}] L7c on disk: one per-project file`, false, files.join(', '))
    }
    seedSavedPrompts([
      { id: 'cc33dd', text: 'write the release notes for 1.5.8' },
      { id: 'dd44ee', text: 'audit the retry ladder — MUST name file:line' },
    ])
  }

  {
    const g = text(panel(
      capture('L7-saved-sent', screenCols, screenRows, {
        transcript: NO_CREW,
        sends: [...OPEN_PANEL, then('SAVED PROMPTS', '3'), then('release notes', 's')],
        readyText: 'write the release notes for 1.5.8',
        total: 120,
      }),
    ))
    check(`[${size}] L7s the panel closed and the composer holds the saved prompt, unsent`, /write the release notes for 1\.5\.8/.test(g) && !/SAVED PROMPTS \(/.test(g))
  }

  {
    clearSavedPrompts()
    mkdirSync(savedPromptsDir, { recursive: true })
    writeFileSync(join(savedPromptsDir, `${projectSlug(RUNTIME_CWD.normalize('NFC'))}.json`), '{"_v":1,"drafts":[{"id":"aa11bb","text":"was here" this is not json')
    const g = text(panel(capture('L7-saved-corrupt', screenCols, screenRows, { transcript: NO_CREW, sends: [...OPEN_PANEL, then('SAVED PROMPTS', '3')], readyText: 'could not be read' })))
    check(`[${size}] L7x a damaged file is said out loud in the tab (never 'reading…' for ever)`, /the saved-prompts file could not be read/.test(flat(g)) && /saved prompts unreadable/.test(flat(g)))
    check(`[${size}] L7x the tab still offers a (a fresh list)`, /a new/.test(g))
    check(`[${size}] L7x no crash — the panel's chrome is whole`, /SAVED PROMPTS \(0\)/.test(g) && /esc close/.test(g))
  }
}

for (const [cols, rows] of [[120, 40], [100, 30]] as const) {
  const size = `${cols}x${rows}`
  {
    const band = (s: string): string => s.split('\n').map(l => l.slice(0, 26)).join('\n')
    const berth = cols >= 120
    const gp = band(text(capture('L11-rail-populated', cols, rows, { transcript: POPULATED, sends: [], readyText: 'ship it', total: 90 })))
    const cardShown = /workbench/.test(gp) && /ship it/.test(gp)
    const pointerShown = /more: [^\n]*\/workbench/.test(gp)
    if (berth) {
      check(`[${size}] L11 the card paints at the ruled berth and carries the LAST sent prompt`, cardShown, gp.includes('workbench') ? 'header without content' : pointerShown ? 'only the shed pointer — the card is missing at the berth' : 'no workbench in the rail band')
    } else {
      check(`[${size}] L11 the card carries the LAST sent prompt (or the honest shed pointer names /workbench)`, cardShown || pointerShown, gp.includes('workbench') ? 'header without content' : 'no workbench in the rail band')
    }
    if (cardShown) {
      check(`[${size}] L11 the card stands without the retired notepad or the retired SEAT box`, !/TABULA/.test(gp) && !/SEAT ·/.test(gp))
    }
    const ge = band(text(capture('L11-rail-empty', cols, rows, { transcript: 'none', sends: [then('New Session', ENTER)], readyText: 'Type a prompt', total: 110 })))
    const emptyShown = /workbench/.test(ge) && /no prompts yet/.test(ge)
    const emptyPointer = /more: [^\n]*\/workbench/.test(ge)
    if (berth) {
      check(`[${size}] L11e before any prompt the card says so honestly at the ruled berth`, emptyShown, ge.includes('workbench') ? 'header without placeholder' : emptyPointer ? 'only the shed pointer — the card is missing at the berth' : 'no workbench in the rail band')
    } else {
      check(`[${size}] L11e before any prompt the card says so honestly (or the shed pointer names /workbench)`, emptyShown || emptyPointer, ge.includes('workbench') ? 'header without placeholder' : 'no workbench in the rail band')
    }
  }
}

cleanupScenario('resume-2turn')
clearSavedPrompts()
restoreSettings()
check("the home's settings.json ends as this proof found it: a later suite in the same home reads the swarm switch it was given", readSettings() === settingsAsFound, `found ${settingsAsFound ?? 'no file'} · left ${readSettings() ?? 'no file'}`)
console.log(`\n  captures: ${CAPTURE_DIR}`)
console.log(`\n${failures === 0 ? '✅' : '❌'} prove-panel-captures — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
