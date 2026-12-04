#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { showsId } from '../lib/pickerCells.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const REPO = join(import.meta.dir, '..', '..')
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at < 0 ? undefined : process.argv[at + 1]
}
const BIN = argAfter('--dist') ?? join(REPO, 'dist', 'mercury.mjs')
const FRAMES = argAfter('--frames')
const VSHOT = join(import.meta.dir, 'vshot.py')
const FIXTURE = join(import.meta.dir, 'openrouter-catalogue-fixture-server.ts')
const KEY = 'proof-key-ci-gate-not-a-real-key'
const OPENROUTER_KEY = 'sk-or-v1-fixture0000000000000000'
const DEAD = 'http://127.0.0.1:9'
const ESC = '\x1b'
const LEFT = `${ESC}[D`
const RIGHT = `${ESC}[C`
const SHIFT_RIGHT = `${ESC}[1;2C`
const SHIFT_LEFT = `${ESC}[1;2D`
const TAB = '\t'
const LLAMA_ID = 'openrouter/meta-llama/llama-5-405b-instruct'
const LLAMA_END = 'llama-5-405b-instruct'
const LLAMA_NAME = 'Meta: Llama 5 405B Instruct'
const SEAT_ID = 'claude-opus-5-5'
const SEAT_NAME = 'Opus 5.5'
const GROWN_ID = 'openrouter/nvidia/nemotron-3-ultra:free'
const GROWN_ALIAS_WORD = '(free)'
const CHANGED_NOTICE = 'OpenRouter — the live list changed; rows updated'
const DRAFT = 'the quick brown fox'
const PICKER_CHORD = '\x18j'
const OUTSIDE = { col: 5, row: 25 }
const CLICK_OUTSIDE = `\x1b[<0;${OUTSIDE.col};${OUTSIDE.row}M\x1b[<0;${OUTSIDE.col};${OUTSIDE.row}m`
const BACKSPACE = '\x7f'
const KEEP = process.env.MODEL_PICKER_GROUPS_KEEP === '1'

let failures = 0
function check(label: string, cond: boolean, detail = '', fixHint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 400)}` : ''}${!cond && fixHint ? ` — to fix: ${fixHint}` : ''}`)
}
const HINT_GROUPS = 'src/models/facts/modelPickerGroups.ts (title, placeholders, hint line, orderPickerGroups, composePickerLines, cyclePickerFold) and the component src/commands/model/picker/MercuryModelPicker.tsx'
const HINT_FOOTER = 'the legend line is built by modelPickerFooter in src/models/facts/modelPickerFooter.ts'
const HINT_LEDGER = 'the use record is written by recordModelUse in src/models/facts/modelUseLedger.ts, called through noteModelUse in src/commands/model/picker/rows.ts from src/commands/model/picker/apply.ts'
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

process.env.ANTHROPIC_API_KEY = KEY
process.env.MERCURY_CREDENTIAL_STORE = 'file'
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'model-picker-groups-')))
const CWD = join(ROOT, 'fixture-cwd')
mkdirSync(join(CWD, '.mercury'), { recursive: true })
writeFileSync(join(CWD, 'README.md'), 'a fixture folder\n')
const NODE = existsSync(vendoredNodeIn(dirname(BIN))) ? vendoredNodeIn(dirname(BIN)) : 'node'

function childEnv(home: string, openrouterBase: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTHROPIC_API_KEY: KEY,
    OPENROUTER_API_KEY: OPENROUTER_KEY,
    MERCURY_CRITTER: 'clam',
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    BROWSER: 'true',
    TERM_PROGRAM: 'vscode',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'),
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HOME: join(home, 'proof-home'),
    ANTHROPIC_BASE_URL: DEAD,
    MERCURY_OPENAI_API_BASE: DEAD,
    MERCURY_OPENAI_CHATGPT_BASE: DEAD,
    MERCURY_OPENAI_AUTH_BASE: DEAD,
    MERCURY_OPENROUTER_API_BASE: openrouterBase,
    MERCURY_OPENROUTER_AUTH_BASE: DEAD,
    MERCURY_GEMINI_API_BASE: DEAD,
    MERCURY_GEMINI_OAUTH_AUTH_BASE: DEAD,
    MERCURY_GEMINI_OAUTH_TOKEN_BASE: DEAD,
    MERCURY_HUGGINGFACE_API_BASE: `${DEAD}/v1`,
    MERCURY_HUGGINGFACE_HUB_BASE: DEAD,
    MERCURY_MOONSHOT_API_BASE: `${DEAD}/v1`,
    MERCURY_MOONSHOT_OAUTH_BASE: DEAD,
    MERCURY_MOONSHOT_CODING_BASE: `${DEAD}/v1`,
    MERCURY_ZAI_API_BASE: `${DEAD}/v4`,
    MERCURY_DEEPSEEK_API_BASE: DEAD,
    MERCURY_ANTHROPIC_OAUTH_BASE: 'http://127.0.0.1:1',
  }
  for (const k of [
    'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY',
    'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'NODE_ENV', 'MERCURY_DEMO', 'TERMINAL_EMULATOR',
    '__CFBundleIdentifier', 'MERCURY_MODEL', 'MERCURY_DEFAULT_FABLE_MODEL', 'MERCURY_DEFAULT_OPUS_MODEL', 'MERCURY_DEFAULT_SONNET_MODEL',
  ]) {
    delete env[k]
  }
  return env
}

function seededHome(tag: string): string {
  const home = join(ROOT, `home-${tag}`)
  seedFirstRun(home, [CWD])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  writeFileSync(join(home, 'keybindings.json'), JSON.stringify({ bindings: [{ context: 'Global', bindings: { 'ctrl+x j': 'command:model' } }] }))
  writeFileSync(
    join(home, 'critter-profile.json'),
    JSON.stringify({ v: 1, seed: '00000000-0000-4000-8000-00000000c0de', createdAt: 1787600000000, milestones: { settles: 0, recoveries: 0 }, quiet: true, seenTips: {}, openedSurfaces: [] }),
  )
  return home
}

type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
type Capture = { status: number | null; stderr: string; lines: string[]; marks: Map<string, string[]> }

const driver = resolveCaptureDriver()
const textOf = (grid: Grid): string[] => grid.map(row => row.map(cell => cell.c).join(''))

async function capture(id: string, env: NodeJS.ProcessEnv, sends: Send[], opts: { total: number; ready: string[]; meanwhile?: (running: () => boolean) => Promise<void> }): Promise<Capture> {
  if (driver.kind !== 'posix-pty') throw new Error(`no POSIX pty capture driver on this host (${driver.kind})`)
  const out = join(ROOT, `${id}.json`)
  const cfgPath = join(ROOT, `${id}.cfg.json`)
  writeFileSync(
    cfgPath,
    JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols: 178, rows: 51, total: opts.total, readySettleTicks: 4, stableTicks: 3, sends, readyText: opts.ready, out }),
  )
  const child = spawn(driver.python, [VSHOT, cfgPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stdout!.on('data', () => {})
  child.stderr!.on('data', chunk => {
    stderr += String(chunk)
  })
  let running = true
  const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)))
  const budget = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(opts.total * 200 + 90_000))
  const [status] = await Promise.all([exited.finally(() => { running = false; clearTimeout(budget) }), opts.meanwhile?.(() => running) ?? Promise.resolve()])
  const marks = new Map<string, string[]>()
  let lines: string[] = []
  if (existsSync(out)) {
    const payload = JSON.parse(readFileSync(out, 'utf8')) as { grid?: Grid; marks?: Array<{ label: string; grid: Grid }> }
    if (payload.grid) lines = textOf(payload.grid)
    for (const m of payload.marks ?? []) marks.set(m.label, textOf(m.grid))
  }
  if (status !== 0) {
    console.log(`  ── ${id}: vshot exit ${status} ──`)
    for (const row of lines) console.log('  │' + row.replace(/\s+$/, ''))
    console.log(stderr.trim().split('\n').slice(-8).join('\n'))
  }
  return { status, stderr, lines, marks }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const ledgerNamesSwitch = (ledger: string): boolean => {
  if (!existsSync(ledger)) return false
  try {
    return (JSON.parse(readFileSync(ledger, 'utf8')) as { uses?: Record<string, { model?: string }> }).uses?.openrouter?.model === LLAMA_ID
  } catch {
    return false
  }
}

const pickerWindow = (lines: string[]): string[] => {
  const title = lines.find(l => l.includes('Mercury · model')) ?? ''
  const at = title.indexOf('Mercury · model')
  const left = title.lastIndexOf('│', at)
  const right = title.indexOf('│', at)
  return left < 0 || right < 0 ? lines : lines.map(l => l.slice(left, right + 1))
}
const innerOf = (line: string): string => line.replace(/^.*?│ ?/, '').replace(/\s*│\s*$/, '').trim()
const headingOf = (lines: string[], name: string): string => innerOf(lines.find(l => new RegExp(`[▾▸❯] ${name} · `).test(l)) ?? '')
const headingRow = (lines: string[], name: string): number => lines.findIndex(l => new RegExp(`[▾▸❯] ${name} · `).test(l))
const boxedRow = (lines: string[]): string => innerOf(lines.find(l => l.includes('│ ❯ ')) ?? '').replace(/^❯ /, '')
const rowOf = (lines: string[], id: string): string => innerOf(lines.find(l => l.includes(`  ${id}  `) || l.includes(`  ${id}`)) ?? '')
const headingNames = (lines: string[]): string[] => lines.flatMap(l => /[▾▸❯] ([A-Z][A-Z. ]*?) · /.exec(l)?.[1] ?? [])
const aliasCell = (row: string): string => row.replace(/^❯ /, '').split(/ {2,}/)[0] ?? ''
const carriesParen = (row: string): boolean => aliasCell(row).includes('(') || showsId(row, GROWN_ID)
const groupRows = (lines: string[], name: string): string[] => {
  const at = headingRow(lines, name)
  if (at < 0) return []
  const out: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (/[▾▸❯] [A-Z][A-Z ]* · /.test(line) || /│ (?:context |\/ |↑↓ select)/.test(line) || !line.includes('│')) break
    if (/\S {2,}\S/.test(innerOf(line).replace(/^[│╭╰─ ]+/, ''))) out.push(innerOf(line))
  }
  return out
}

if (!existsSync(BIN)) {
  console.error(`  ${BIN} missing — bun run build.ts first (or pass --dist <bundle>)`)
  process.exit(1)
}

section('the picker on the built product: open · filter · fold · switch · a second session sees the top group change')
const growMarker = join(ROOT, 'grow-the-list')
const fixture = spawn(process.execPath, ['run', FIXTURE, '0', growMarker], { stdio: ['ignore', 'pipe', 'pipe'] })
let fixtureOutput = ''
try {
  const port = await new Promise<number>((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new Error('the OpenRouter fixture did not print PORT')), vshotBudgetMs(15_000))
    fixture.stdout!.on('data', chunk => {
      fixtureOutput += String(chunk)
      const match = /PORT (\d+)/.exec(fixtureOutput)
      if (match) {
        clearTimeout(timer)
        resolvePort(Number(match[1]))
      }
    })
    fixture.on('exit', code => {
      clearTimeout(timer)
      reject(new Error(`the OpenRouter fixture exited ${code}`))
    })
  })
  const home = seededHome('two-sessions')
  const env = childEnv(home, `http://127.0.0.1:${port}/api/v1`)
  const ledger = join(home, '.model-use.json')
  const birth: Send[] = [
    { requireAwait: true, awaitText: '+ new · n', awaitStableTicks: 3, data: 'n' },
    { requireAwait: true, awaitText: '← back', minTick: 5, awaitSettleTicks: 4, awaitStableTicks: 3, data: '' },
  ]
  const openPicker: Send[] = [
    { requireAwait: true, awaitText: 'Type a prompt', minTick: 2, awaitSettleTicks: 2, data: '/model' },
    { requireAwait: true, awaitText: '❯ /model', awaitStableTicks: 2, data: '\r' },
  ]
  const c = await capture('two-sessions', env, [
    { atTick: 999, requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: SHIFT_RIGHT },
    ...birth,
    ...openPicker,
    { requireAwait: true, awaitText: 'Mercury · model', awaitStableTicks: 3, mark: 'open', data: 'llama' },
    { requireAwait: true, awaitText: '/ llama', awaitStableTicks: 3, mark: 'typed-in-rows', data: ESC },
    { requireAwait: true, awaitText: '/ search by name or id', awaitStableTicks: 2, mark: 'box', data: 'llama' },
    { requireAwait: true, awaitText: '/ llama', awaitStableTicks: 3, mark: 'filtered', data: TAB },
    { requireAwait: true, awaitText: 'ctrl+w context', awaitStableTicks: 3, mark: 'kept', data: ESC },
    { requireAwait: true, awaitText: 'type to search by name or id', awaitStableTicks: 2, mark: 'cleared', data: LEFT },
    { afterPrevTicks: 3, data: LEFT },
    { afterPrevTicks: 4, mark: 'folded', data: RIGHT },
    { afterPrevTicks: 4, mark: 'unfolded', data: TAB },
    { requireAwait: true, awaitText: 'type to search', awaitStableTicks: 2, data: 'llama' },
    { requireAwait: true, awaitText: '/ llama', awaitStableTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: `Set model to ${LLAMA_NAME}`, awaitStableTicks: 3, mark: 'switched', data: '' },
    ...openPicker,
    { requireAwait: true, awaitText: 'Mercury · model', awaitStableTicks: 3, mark: 'reopened', data: '/' },
    { requireAwait: true, awaitText: 'type to search', awaitStableTicks: 2, data: '(' },
    { requireAwait: true, awaitText: '/ (', awaitStableTicks: 3, mark: 'metacharacter', data: ESC },
    { requireAwait: true, awaitText: '/ search by name or id', awaitStableTicks: 2, mark: 'cleared-in-box', data: ESC },
    { requireAwait: true, awaitText: 'Kept model as', awaitStableTicks: 2, data: DRAFT },
    { requireAwait: true, awaitText: DRAFT, awaitStableTicks: 2, data: PICKER_CHORD[0]! },
    { afterPrevTicks: 2, data: PICKER_CHORD[1]! },
    { requireAwait: true, awaitText: 'Mercury · model', awaitStableTicks: 3, mark: 'draft-open', data: CLICK_OUTSIDE },
    { requireAwait: true, awaitText: 'Kept model as', awaitStableTicks: 3, mark: 'draft-closed', data: BACKSPACE.repeat(DRAFT.length) },
    ...openPicker,
    { requireAwait: true, awaitText: 'Mercury · model', awaitStableTicks: 3, data: TAB },
    { requireAwait: true, awaitText: 'type to search', awaitStableTicks: 2, data: SEAT_ID },
    { requireAwait: true, awaitText: `/ ${SEAT_ID}`, awaitStableTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: `Set model to ${SEAT_NAME}`, awaitStableTicks: 3, mark: 'back', data: '' },
    { requireAwait: true, awaitText: 'Type a prompt', awaitStableTicks: 2, data: SHIFT_LEFT },
    { requireAwait: true, awaitText: 'status & title', awaitStableTicks: 3, data: '' },
    ...birth,
    ...openPicker,
    { requireAwait: true, awaitText: 'Mercury · model', awaitStableTicks: 3, mark: 'second', data: '' },
    { afterPrevTicks: 8, mark: 'refreshed', data: ESC },
    { afterPrevTicks: 4, data: '' },
  ], {
    total: 1100,
    ready: ['Type a prompt'],
    meanwhile: async running => {
      while (running() && !ledgerNamesSwitch(ledger)) await sleep(100)
      if (running()) writeFileSync(growMarker, '')
    },
  })
  if (FRAMES !== undefined) {
    mkdirSync(FRAMES, { recursive: true })
    for (const [mark, lines] of c.marks) writeFileSync(join(FRAMES, `groups-178x51-${mark}.txt`), lines.join('\n') + '\n')
  }
  const open = pickerWindow(c.marks.get('open') ?? [])
  const typedInRows = pickerWindow(c.marks.get('typed-in-rows') ?? [])
  const box = pickerWindow(c.marks.get('box') ?? [])
  const filtered = pickerWindow(c.marks.get('filtered') ?? [])
  const kept = pickerWindow(c.marks.get('kept') ?? [])
  const cleared = pickerWindow(c.marks.get('cleared') ?? [])
  const clearedInBox = pickerWindow(c.marks.get('cleared-in-box') ?? [])
  const folded = pickerWindow(c.marks.get('folded') ?? [])
  const unfolded = pickerWindow(c.marks.get('unfolded') ?? [])
  const switched = c.marks.get('switched') ?? []
  const reopened = pickerWindow(c.marks.get('reopened') ?? [])
  const metacharacter = pickerWindow(c.marks.get('metacharacter') ?? [])
  const draftOpen = c.marks.get('draft-open') ?? []
  const draftOpenPicker = pickerWindow(draftOpen)
  const draftClosed = c.marks.get('draft-closed') ?? []
  const back = c.marks.get('back') ?? []
  const second = pickerWindow(c.marks.get('second') ?? [])
  const refreshed = pickerWindow(c.marks.get('refreshed') ?? [])
  check('the drive delivered every send (exit 0)', c.status === 0, `exit ${c.status}`, 'the vshot run did not deliver every send or died first; read the vshot exit lines and stderr printed above this check, find the send whose awaited text never appeared, and fix the picker screen that should show it (' + HINT_GROUPS + '); rebuild with bun run build.ts before re-running')
  check('the picker opens with the plain title and no CHOOSE A MODEL line', open.some(l => innerOf(l) === 'Mercury · model') && !open.some(l => l.includes('CHOOSE A MODEL')), open.slice(2, 6).map(innerOf).join(' | '), 'the title is MODEL_PICKER_TITLE and must be plain, with no second line under it; see ' + HINT_GROUPS)
  check("the seat's own provider leads: ANTHROPIC · API key · its tail · N live, its current row boxed", /^▾ ANTHROPIC · API key · …\S+ · \d+ live$/.test(headingOf(open, 'ANTHROPIC')) && headingRow(open, 'ANTHROPIC') < headingRow(open, 'OPENROUTER') && /\S.* {2,}claude-\S+ {2,}current {2,}/.test(boxedRow(open)), `${headingOf(open, 'ANTHROPIC')} · ${boxedRow(open)}`, 'the seat own provider must lead and its current row be boxed; see orderPickerGroups and composePickerLines in ' + HINT_GROUPS)
  check('the OpenRouter heading reads the key door with the fixture count', /^[▾▸] OPENROUTER · API key · …\S+ · 5 live$/.test(headingOf(open, 'OPENROUTER')), headingOf(open, 'OPENROUTER'), 'the heading must read the key door, tail and live count (5 from the fixture); see composePickerLines in src/models/facts/modelPickerGroups.ts and the fixture scripts/ui/openrouter-catalogue-fixture-server.ts')
  check('no row reads switch and no ○ / ● glyph paints', !open.some(l => l.includes('○') || l.includes('●') || / switch {2,}/.test(l)), '', 'rows must not print a switch word or an o or filled-dot glyph; see composePickerLines in src/models/facts/modelPickerGroups.ts and the row painting in src/commands/model/picker/MercuryModelPicker.tsx')
  check('the hint row is the ratified line', open.some(l => innerOf(l) === '↑↓ select · ↵ switch · ctrl+w context · → ← fold · tab to search · esc or click outside closes'), open.filter(l => l.includes('↑↓ select')).map(innerOf).join(' | '), 'the ratified line is MODEL_PICKER_HINT in src/models/facts/modelPickerGroups.ts; also ' + HINT_FOOTER)
  check('the search box sits at the top, under the title, and says to type', open.findIndex(l => innerOf(l) === '/ type to search by name or id') === open.findIndex(l => innerOf(l) === 'Mercury · model') + 1, open.slice(1, 4).map(innerOf).join(' | '), 'the search box sits directly under the title with MODEL_PICKER_FILTER_PLACEHOLDER; see ' + HINT_GROUPS)
  check('letters typed in the rows are a search (the box shows them, the header counts, nothing fires)', typedInRows.some(l => innerOf(l) === '/ llama') && /Mercury · model · 1 of \d+ match/.test(typedInRows.map(innerOf).join('\n')) && !typedInRows.some(l => l.includes('localsetup') || l.includes('Find a server')), typedInRows.slice(1, 4).map(innerOf).join(' | '), 'letters typed in the rows must feed the search (isSearchCharacter, matchesPickerFilter) and the header must count the match; see ' + HINT_GROUPS)
  check('esc clears the typed search and keeps the box focused: the legend reads type to search · tab back to the rows, the placeholder swaps', box.some(l => innerOf(l) === '/ search by name or id') && box.some(l => innerOf(l).includes('type to search') && innerOf(l).includes('tab back to the rows')), box.filter(l => l.includes('↑↓ select') || l.includes('/ ')).map(innerOf).join(' | '), 'esc in the filtered rows must clear the search, keep the box focused and swap the placeholder to MODEL_PICKER_SEARCH_PLACEHOLDER; ' + HINT_FOOTER + ' (tab back to the rows)')
  check('tab again returns to the rows with the search kept: the matches stand, the header counts, the legend is the rows’ own and says esc clears the search', kept.some(l => innerOf(l) === '/ llama') && /Mercury · model · 1 of \d+ match/.test(kept.map(innerOf).join('\n')) && kept.some(l => innerOf(l).includes('ctrl+w context') && innerOf(l).endsWith('esc clears the search')), kept.filter(l => l.includes('↑↓ select') || l.includes('/ ') || l.includes('Mercury · model')).map(innerOf).join(' | '), 'tab from the box must return to the rows with the search kept and the legend ending esc clears the search; ' + HINT_FOOTER)
  check('the filter narrows every group: the header counts the match, only OpenRouter stands, the llama row is boxed', /Mercury · model · 1 of \d+ match/.test(filtered.map(innerOf).join('\n')) && headingRow(filtered, 'ANTHROPIC') < 0 && headingRow(filtered, 'OPENROUTER') >= 0 && boxedRow(filtered).includes(LLAMA_END), `${filtered.slice(2, 8).map(innerOf).join(' | ')} · ${boxedRow(filtered)}`, 'the filter must narrow every group, count the match in the header and box the llama row; see matchesPickerFilter and composePickerLines in ' + HINT_GROUPS)
  check('the first esc clears the search and keeps the picker (the placeholder is back, the header plain)', cleared.some(l => innerOf(l) === '/ type to search by name or id') && cleared.some(l => innerOf(l) === 'Mercury · model') && headingRow(cleared, 'ANTHROPIC') >= 0, cleared.slice(1, 6).map(innerOf).join(' | '), 'the first esc must clear the search and keep the picker open with the placeholder back; see ' + HINT_GROUPS)
  check('esc in the box clears the search and keeps the box focused; the next esc closes', clearedInBox.some(l => innerOf(l) === '/ search by name or id') && clearedInBox.some(l => innerOf(l) === 'Mercury · model'), clearedInBox.slice(1, 4).map(innerOf).join(' | '), 'esc in the box must clear the search and keep the box focused; see ' + HINT_GROUPS)
  check('the cleared filter leaves the cursor on the row it focused (the llama row, in OPENROUTER)', boxedRow(cleared).includes(LLAMA_END), boxedRow(cleared), 'clearing the filter must leave the cursor on the row it focused; see the cursor handling in src/commands/model/picker/MercuryModelPicker.tsx')
  check('← ← folds the provider the cursor was in — OPENROUTER: the first ← climbs to its heading, the second folds it (▸ or ❯, no row under it); ANTHROPIC keeps its rows', /^[▸❯] OPENROUTER · /.test(headingOf(folded, 'OPENROUTER')) && groupRows(folded, 'OPENROUTER').length === 0 && groupRows(folded, 'ANTHROPIC').some(row => row.includes('claude-')), `${headingOf(folded, 'OPENROUTER')} · ${groupRows(folded, 'OPENROUTER').length} openrouter rows · ${groupRows(folded, 'ANTHROPIC').length} anthropic rows`, 'the second left arrow must fold the provider the cursor was in and leave the others open; see cyclePickerFold and initialPickerFolds in src/models/facts/modelPickerGroups.ts and the key handling in src/commands/model/picker/MercuryModelPicker.tsx')
  check('→ unfolds it again (the openrouter rows are back under an open heading)', /^[▾❯] OPENROUTER · /.test(headingOf(unfolded, 'OPENROUTER')) && groupRows(unfolded, 'OPENROUTER').some(row => row.includes('openrouter/')), `${headingOf(unfolded, 'OPENROUTER')} · ${groupRows(unfolded, 'OPENROUTER').length} rows`, 'the right arrow must unfold the heading and bring its rows back; see cyclePickerFold in src/models/facts/modelPickerGroups.ts and the key handling in src/commands/model/picker/MercuryModelPicker.tsx')
  check('↵ on the filtered row switches the session: the receipt names the row', switched.some(l => l.includes(`Set model to ${LLAMA_NAME}`)), switched.filter(l => l.includes('Set model')).map(innerOf).join(' | '), 'enter on the filtered row must switch the session and print the Set model to receipt; see src/commands/model/picker/apply.ts')
  check('re-opened from the session now on an OpenRouter model: OPENROUTER leads, its row current, ANTHROPIC after it', headingRow(reopened, 'OPENROUTER') >= 0 && headingRow(reopened, 'OPENROUTER') < headingRow(reopened, 'ANTHROPIC') && /\S.* {2,}\S*llama-5-405b-instruct {2,}current {2,}/.test(rowOf(reopened, LLAMA_END) || boxedRow(reopened)), `${headingOf(reopened, 'OPENROUTER')} · ${boxedRow(reopened)}`, 'the seat provider must lead and its row read current; see orderPickerGroups in src/models/facts/modelPickerGroups.ts and the seat handling in src/commands/model/picker/MercuryModelPicker.tsx')
  check(`a pick saves the default (the receipt says so), so the session switches back to ${SEAT_NAME} before the second session: the receipt names it`, back.some(l => l.includes(`Set model to ${SEAT_NAME}`) && l.includes('saved as your default')), back.filter(l => l.includes('Set model')).map(innerOf).join(' | '), 'the pick must print the Set model to receipt with saved as your default; see src/commands/model/persistModelChoice.ts and src/commands/model/picker/apply.ts')
  check("a second session on the saved default: ANTHROPIC leads again (the seat's own), OPENROUTER next by most recent use (the ledger's), OPENAI after it in today's order", headingRow(second, 'ANTHROPIC') >= 0 && headingRow(second, 'ANTHROPIC') < headingRow(second, 'OPENROUTER') && headingRow(second, 'OPENROUTER') < headingRow(second, 'OPENAI'), `${headingRow(second, 'ANTHROPIC')} / ${headingRow(second, 'OPENROUTER')} / ${headingRow(second, 'OPENAI')}`, 'groups order as seat provider, then most recent use from the ledger, then the fixed order; see orderPickerGroups in src/models/facts/modelPickerGroups.ts; ' + HINT_LEDGER)
  const drawn = headingNames(metacharacter).flatMap(name => groupRows(metacharacter, name))
  const parenthesised = drawn.filter(carriesParen).length
  const grownDrawn = drawn.some(row => showsId(row, GROWN_ID))
  const matchHeader = /Mercury · model · (\d+) of ([1-9]\d*) match/.exec(metacharacter.map(innerOf).join('\n'))
  check(`a regex metacharacter in the filter is text: "(" matches exactly the rows of the reach whose alias carries one (the grown ${GROWN_ALIAS_WORD} row once it has landed, every other such row of the reach, never a heading) and the header counts them of the whole reach, never 0 of 0`, matchHeader !== null && Number(matchHeader[1]) === parenthesised && parenthesised === drawn.length && !metacharacter.some(l => l.includes('0 of 0 match')) && metacharacter.some(l => innerOf(l) === '/ (') && (grownDrawn ? showsId(boxedRow(metacharacter), GROWN_ID) : headingRow(metacharacter, 'OPENROUTER') < 0), `${metacharacter.filter(l => l.includes('Mercury · model') || l.includes('/ (')).map(innerOf).join(' | ')} · ${parenthesised} of ${drawn.length} drawn row(s) carry one: ${drawn.map(aliasCell).join(' | ')} · boxed: ${boxedRow(metacharacter)}`, 'the filter must treat a regex metacharacter as plain text and count matches of the whole reach, never 0 of 0; see matchesPickerFilter and pickerReachTotal in src/models/facts/modelPickerGroups.ts')
  const composerOf = (lines: string[]): string => (lines.find(l => l.includes('│❯ ')) ?? '').replace(/^.*?│❯ /, '').replace(/\s*│?\s*$/, '').trim()
  check('the picker opened by the chord over a typed draft (the composer never submitted it: the draft still stands in the composer under the picker, no switch receipt)', draftOpenPicker.some(l => innerOf(l) === 'Mercury · model') && composerOf(draftOpen) === DRAFT && !draftOpen.some(l => l.includes('Set model to')), `${draftOpenPicker.slice(1, 4).map(innerOf).join(' | ')} · composer "${composerOf(draftOpen)}"`, 'the picker opened by the ctrl+x j chord (command:model) must leave the typed composer draft unsent and print no switch receipt; the picker is src/commands/model/picker/MercuryModelPicker.tsx')
  check(`a click outside the picker (col ${OUTSIDE.col}, row ${OUTSIDE.row}: the margin beside the panel) closes it and the draft is back in the composer exactly as typed`, !draftClosed.some(l => l.includes('Mercury · model')) && draftClosed.some(l => l.includes('Kept model as')) && composerOf(draftClosed) === DRAFT, `composer "${composerOf(draftClosed)}"`, 'a click on the margin outside the panel must close the picker and leave the composer draft as typed; the picker is src/commands/model/picker/MercuryModelPicker.tsx')
  const laterOpens = [reopened, metacharacter, draftOpenPicker, second, refreshed]
  const requestsServed = fixtureOutput.split('\n').filter(l => l.startsWith('REQUEST '))
  const grewAt = requestsServed.findIndex(l => l.endsWith('rows=6')) + 1
  check('the list grows only after the product recorded the switch (the fixture served the first open five rows; the grown list answers a later request)', existsSync(growMarker) && grewAt >= 2, `${requestsServed.length} requests · grown from request ${grewAt || 'never'}`, 'the drive writes the grow marker once the ledger names the OpenRouter switch (ledgerNamesSwitch), then the fixture scripts/ui/openrouter-catalogue-fixture-server.ts serves six rows; fix the switch so the use record lands (' + HINT_LEDGER + ') or the fixture grow rule')
  check('the refresh on a later open re-reads the list and repaints in place: the changed-list notice names OpenRouter on the open that first saw the grown list', laterOpens.some(frame => frame.some(l => l.includes(CHANGED_NOTICE))), `${laterOpens.map(frame => frame.filter(l => l.includes('live list')).map(innerOf).join(' | ') || '-').join(' / ')} · ${requestsServed.length} requests · grown from request ${grewAt || 'never'}`, 'a later open must re-read the catalogue and set the notice when the list changed; see useCatalogueRefreshOnOpen in src/commands/model/picker/roads.ts')
  check('the last open lists the grown id as a row (its cell cut to the column with …) and its heading counts six', refreshed.some(l => showsId(l, GROWN_ID)) && /^[▾▸❯] OPENROUTER · API key · …\S+ · 6 live$/.test(headingOf(refreshed, 'OPENROUTER')), `${headingOf(refreshed, 'OPENROUTER')} · ${refreshed.filter(l => l.includes('nemotron')).map(innerOf).join(' | ')}`, 'the last open must list the grown id cut to the column and the heading must count six live; see composePickerLines in src/models/facts/modelPickerGroups.ts and useCatalogueRefreshOnOpen in src/commands/model/picker/roads.ts')
  check('the use record landed under the config home and names the OpenRouter switch', existsSync(ledger) && (JSON.parse(readFileSync(ledger, 'utf8')) as { uses?: Record<string, { model?: string }> }).uses?.openrouter?.model === LLAMA_ID, existsSync(ledger) ? readFileSync(ledger, 'utf8').slice(0, 300) : 'absent', 'the use record must land under the config home as .model-use.json naming the OpenRouter model; ' + HINT_LEDGER)
} finally {
  fixture.kill('SIGTERM')
}

if (!KEEP) rmSync(ROOT, { recursive: true, force: true })
else console.log(`\n  kept: ${ROOT}`)
console.log(failures === 0 ? '\n✅ the model picker: provider groups that fold, a filter, the seat on top, the order following use' : `\n❌ ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
