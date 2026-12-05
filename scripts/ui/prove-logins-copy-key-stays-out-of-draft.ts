#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'mercury-logins-copy-')))
const TEMPLATE = join(SCRATCH, 'home-template')
const FOLDER = join(SCRATCH, 'orchard')
for (const d of [TEMPLATE, FOLDER]) mkdirSync(d, { recursive: true })
writeFileSync(join(FOLDER, 'README.md'), '# orchard\n')
process.env.MERCURY_CONFIG_DIR = TEMPLATE
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.NODE_ENV
delete process.env.CI
delete process.env.MERCURY_DAEMON_DIR
delete process.env.MERCURY_CONCOURSE

const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')
const KEEP = process.env.MERCURY_LOGINS_COPY_KEEP === '1'
const FRAMES = process.env.MERCURY_LOGINS_COPY_FRAMES === '1'
if (!existsSync(BIN)) {
  console.error('✗ dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
const { resolveCaptureDriver } = await import('../lib/captureDriver.ts')
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { BOOT_FACE_READY } = await import('../lib/bootFace.ts')
const { readSessionWorkers } = await import('../../src/daemon/concourse-workers/concourseWorkers.ts')

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` — to fix: ${hint}` : ''}`)
}

const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') {
  console.error(`prove-logins-copy-key-stays-out-of-draft: capture driver unavailable — ${driver.kind === 'unavailable' ? `${driver.reason}; ${driver.remedy}` : driver.kind}`)
  process.exit(1)
}

seedFirstRun(TEMPLATE, [FOLDER])

const COMPOSER = 'Type a prompt'
const ROSTER_LEGEND = '↑↓ select · pgup/pgdn page · ↵ sign in · tab to search · esc back'
const CARD_FIELD = 'Paste code here if prompted >'
const CARD_HINT = 'press c to copy the URL'
const CARD_ACK = 'Copied to clipboard'
const FACE_HINT = 'c copies the URL'
const FACE_ACK = 'copied to clipboard'
const OPENAI_FIELD = 'or paste the redirected URL:'
const HANDLES_WAY_OUT = 'c copy · d device · esc cancel'
const HANDLES_EMPTY_PASTE = 'paste: ▌'
const FACE_ROWS = 80
const WARM_TICKS = 25
const LOGINS_ROW_DOWNS = 1
const DOWN = '\x1b[B'
const ESC = '\x1b'
const ENTER = '\r'
const NO_BROWSER = existsSync('/usr/bin/true') ? '/usr/bin/true' : '/bin/true'
const PROVIDER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'HF_TOKEN',
  'HUGGINGFACE_TOKEN',
  'MOONSHOT_API_KEY',
  'KIMI_API_KEY',
  'ZAI_API_KEY',
  'DEEPSEEK_API_KEY',
]

type Send = Record<string, unknown>
type Capture = { home: string; text: string; lines: string[]; status: number; tail: string; payload: Record<string, unknown> }

function freshHome(id: string): string {
  const home = join(SCRATCH, `home-${id}`)
  cpSync(TEMPLATE, home, { recursive: true })
  return home
}

async function capture(opts: { id: string; home: string; keyed: boolean; sends: Send[]; rows?: number; total?: number; env?: Record<string, string>; resizes?: Send[] }): Promise<Capture> {
  const api = await startFixtureApi([{ kind: 'text', text: 'Spare.' }, { kind: 'text', text: 'Spare.' }])
  const cfgPath = join(SCRATCH, `cfg-${opts.id}.json`)
  const outPath = join(SCRATCH, `grid-${opts.id}.json`)
  writeFileSync(
    cfgPath,
    JSON.stringify({
      argv: ['node', BIN, ...(opts.keyed ? ['--model', 'claude-sonnet-5'] : [])],
      cwd: FOLDER,
      cols: 120,
      rows: opts.rows ?? 40,
      sends: opts.sends,
      ...(opts.resizes ? { resizes: opts.resizes } : {}),
      total: opts.total ?? 300,
      out: outPath,
    }),
  )
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of ['TMUX', 'LC_TERMINAL', 'SSH_CLIENT', 'SSH_TTY', ...PROVIDER_KEYS]) delete env[key]
  const child = spawn(driver.python, [join(REPO, 'scripts', 'ui', 'vshot.py'), cfgPath], {
    env: {
      ...env,
      MERCURY_CONFIG_DIR: opts.home,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_OPERATOR: 'sam',
      MERCURY_CRITTER_IDLE: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_CRITTER_SLEEP: '0',
      MERCURY_LIVE_CLOCK: '0',
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_CACHE_CLOCK: '0',
      MERCURY_PARTY: '0',
      ANTHROPIC_BASE_URL: api.url,
      ...(opts.keyed ? { ANTHROPIC_API_KEY: 'fixture-key-000' } : {}),
      BROWSER: NO_BROWSER,
      SSH_CONNECTION: 'proof',
      ...opts.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const result = await new Promise<Capture>(resolvePromise => {
    let tail = ''
    child.stdout.on('data', d => (tail = (tail + String(d)).slice(-600)))
    child.stderr.on('data', d => (tail = (tail + String(d)).slice(-600)))
    child.on('close', status => {
      let text = ''
      let lines: string[] = []
      let payload: Record<string, unknown> = {}
      try {
        payload = JSON.parse(readFileSync(outPath, 'utf8')) as Record<string, unknown>
        const grid = payload.grid as Array<Array<{ c: string }>>
        lines = grid.map(row => row.map(cell => cell.c).join(''))
        text = lines.join('\n')
      } catch {
      }
      resolvePromise({ home: opts.home, text, lines, status: status ?? 1, tail, payload })
    })
  })
  try {
    await api.close()
  } catch {
  }
  return result
}

type Mark = { label: string; grid: Array<Array<{ c: string }>> }
function marksOf(c: Capture): Mark[] {
  return (c.payload.marks as Mark[] | undefined) ?? []
}
function markText(c: Capture, label: string): string {
  return (marksOf(c).find(m => m.label === label)?.grid ?? []).map(row => row.map(cell => cell.c).join('')).join('\n')
}

function fieldAfter(frame: string, label: string): string | null {
  const line = frame.split('\n').find(l => l.includes(label))
  if (line === undefined) return null
  return line.slice(line.indexOf(label) + label.length).replace(/[\s│]+$/, '').trim()
}
function fieldLength(frame: string, label: string): number | null {
  const held = fieldAfter(frame, label)
  return held === null ? null : held.length
}
function marksLanded(c: Capture, labels: string[]): boolean {
  const seen = new Set(marksOf(c).map(m => m.label))
  return labels.every(l => seen.has(l))
}

function draftDots(frame: string, label: 'code:' | 'paste:'): number | null {
  const m = new RegExp(`${label} (•*)▌`).exec(frame)
  return m === null ? null : m[1]!.length
}

function printFrame(id: string, frame: string): void {
  console.log(`\n┌── ${id} ──`)
  for (const l of frame.split('\n')) console.log(`│${l.replace(/\s+$/, '')}`)
  console.log('└──')
}

function report(id: string, c: Capture, needles: string[], red: boolean): void {
  console.log(`  [FRAMES] ${id}: exit ${c.status} · marks ${marksOf(c).map(m => m.label).join(' → ') || '∅'}`)
  for (const m of marksOf(c)) {
    const frame = m.grid.map(row => row.map(cell => cell.c).join('')).join('\n')
    const hits = frame.split('\n').filter(l => needles.some(n => l.includes(n))).map(l => l.trim())
    console.log(`    · ${m.label}: ${hits.join('  ‖  ') || '(no field/hint/ack line on screen)'}`)
  }
  if (red || FRAMES) {
    for (const m of marksOf(c)) printFrame(`${id} @ ${m.label}`, m.grid.map(row => row.map(cell => cell.c).join('')).join('\n'))
    printFrame(`${id} @ end`, c.text)
    if (red) console.log(`  [TAIL] ${c.tail.trim().slice(-400)}`)
  }
}

const recordsOf = (home: string): ReturnType<typeof readSessionWorkers> => readSessionWorkers(join(home, 'daemon'))
function reapHome(home: string): void {
  for (const rec of Object.values(recordsOf(home))) {
    if (rec.pid !== undefined) {
      try {
        process.kill(rec.pid, 'SIGTERM')
      } catch {
      }
    }
  }
  try {
    const pidFile = join(home, 'daemon', 'daemon.pid')
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM')
    }
  } catch {
  }
}

const g = (needle: string, data: string, extra: Send = {}): Send => ({ atTick: 999, requireAwait: true, awaitText: needle, minTick: 5, awaitSettleTicks: 2, data, ...extra })
const COPY_BEAT = (): Send[] => [
  { afterPrevTicks: 3, data: '', mark: 'after-c' },
  { afterPrevTicks: 12, data: 'a', mark: 'ack-gone' },
  { afterPrevTicks: 1, data: 'b' },
  { afterPrevTicks: 1, data: 'c' },
  { afterPrevTicks: 3, data: '', mark: 'typed' },
]
const QUIT: Send[] = [
  { afterPrevTicks: 3, data: '\x03' },
  { afterPrevTicks: 2, data: '\x03' },
]
const FACE_TO_ROSTER = (): Send[] => [
  g('↑↓', '', { awaitPattern: BOOT_FACE_READY, mark: 'face' }),
  ...Array.from({ length: LOGINS_ROW_DOWNS }, (): Send => ({ afterPrevTicks: 2, data: DOWN })),
  { afterPrevTicks: 3, data: ENTER, mark: 'logins-row' },
]
const FACE_TO_CARD = (family: string): Send[] => [
  g('↑↓', '', { awaitPattern: BOOT_FACE_READY, mark: 'face' }),
  { afterPrevTicks: WARM_TICKS, data: ENTER },
  g(COMPOSER, `/logins ${family}`, { mark: 'chat' }),
  { afterPrevTicks: 4, data: ENTER },
]

console.log('L1 — the /logins card: c copies and never lands in the paste field')
{
  const home = freshHome('card-anthropic')
  const c = await capture({
    id: 'l1-card-anthropic',
    home,
    keyed: true,
    sends: [
      ...FACE_TO_CARD('anthropic'),
      g('Anthropic — Claude subscription', ENTER, { mark: 'card', awaitPattern: '❯ Anthropic — Claude subscription', awaitStableTicks: 3 }),
      g('Sign in / re-login', ENTER, { mark: 'account', awaitPattern: '❯ 1. Sign in / re-login', awaitStableTicks: 3 }),
      g('Anthropic API key — usage-based billing', ENTER, { mark: 'pick', awaitPattern: '1. Claude subscription — browser sign-in', awaitStableTicks: 3 }),
      g('finish signing in there', 'c', { mark: 'waiting-early' }),
      g(CARD_HINT, 'c', { mark: 'prompt' }),
      ...COPY_BEAT(),
      { afterPrevTicks: 2, data: ESC },
      g(COMPOSER, '', { mark: 'closed', awaitSettleTicks: 4 }),
      ...QUIT,
    ],
  })
  const pick = markText(c, 'pick')
  const prompt = markText(c, 'prompt')
  const afterC = markText(c, 'after-c')
  const ackGone = markText(c, 'ack-gone')
  const typed = markText(c, 'typed')
  const closed = markText(c, 'closed')
  const before = failures
  check('L1 the drive walked every screen (the card reached its paste prompt)', marksLanded(c, ['card', 'account', 'pick', 'prompt', 'after-c', 'ack-gone', 'typed', 'closed']) && prompt.includes(CARD_HINT) && prompt.includes(CARD_FIELD), `exit ${c.status}`, 'the drive did not reach the paste prompt of the /logins card; read the FRAMES and TAIL dump below, and check the claudeai flow in src/models/sign-in/flow-cards/SignInFlow.tsx')
  check('L1 the Anthropic row opened the arm pick with its three roads before the flow', pick.includes('Claude subscription — browser sign-in') && pick.includes('Anthropic Console — browser sign-in') && pick.includes('Anthropic API key — usage-based billing'))
  check('L1 c before the prompt left nothing in the field', fieldAfter(prompt, CARD_FIELD) === '', JSON.stringify(fieldAfter(prompt, CARD_FIELD)), 'a c sent before the prompt must not reach the paste field of src/models/sign-in/flow-cards/SignInFlow.tsx')
  check('L1 c on the prompt copies — the ack paints', afterC.includes(CARD_ACK), '', 'the c key in src/models/sign-in/flow-cards/SignInFlow.tsx must copy the URL and paint the Copied to clipboard line')
  check('L1 THE LAW: the c never lands in the paste field (a leak paints one character)', fieldAfter(afterC, CARD_FIELD) === '', JSON.stringify(fieldAfter(afterC, CARD_FIELD)), 'the copy handler in src/models/sign-in/flow-cards/SignInFlow.tsx must consume the c key before the paste field sees it')
  check('L1 the ack is gone two seconds later and the hint is back', !ackGone.includes(CARD_ACK) && ackGone.includes(CARD_HINT))
  check('L1 a code containing a c still types: three characters, no copy', fieldLength(typed, CARD_FIELD) === 3 && !typed.includes(CARD_ACK), JSON.stringify(fieldAfter(typed, CARD_FIELD)))
  check('L1 esc closes the card back to the composer', closed.includes(COMPOSER) && !closed.includes(CARD_FIELD))
  report('l1', c, [CARD_FIELD, CARD_HINT, CARD_ACK], failures > before)
  reapHome(home)
}

console.log('L2 — the face’s logins layer: c copies and the masked draft stays empty')
{
  const home = freshHome('face-anthropic')
  const c = await capture({
    id: 'l2-face-anthropic',
    home,
    keyed: false,
    rows: FACE_ROWS,
    sends: [
      ...FACE_TO_ROSTER(),
      g(ROSTER_LEGEND, DOWN, { mark: 'roster', awaitSettleTicks: 3 }),
      { afterPrevTicks: 2, data: ENTER },
      g('Anthropic API key — usage-based billing', ENTER, { mark: 'pick', awaitSettleTicks: 3 }),
      g('the paste fallback appears in a moment', 'c', { mark: 'waiting-early' }),
      g(FACE_HINT, 'c', { mark: 'prompt' }),
      ...COPY_BEAT(),
      { afterPrevTicks: 2, data: ESC },
      g(ROSTER_LEGEND, ESC, { mark: 'back', awaitSettleTicks: 3 }),
      ...QUIT,
    ],
  })
  const roster = markText(c, 'roster')
  const pick = markText(c, 'pick')
  const prompt = markText(c, 'prompt')
  const afterC = markText(c, 'after-c')
  const ackGone = markText(c, 'ack-gone')
  const typed = markText(c, 'typed')
  const back = markText(c, 'back')
  const before = failures
  check('L2 the drive walked every screen (the roster opened, the flow reached its paste prompt)', marksLanded(c, ['roster', 'pick', 'waiting-early', 'prompt', 'after-c', 'ack-gone', 'typed', 'back']) && roster.includes('Anthropic — Claude subscription') && prompt.includes(FACE_HINT), `exit ${c.status}`)
  check('L2 the Anthropic row opened the arm pick with its three roads before the flow', pick.includes('Claude subscription — browser sign-in') && pick.includes('Anthropic Console — browser sign-in') && pick.includes('Anthropic API key — usage-based billing'))
  check('L2 c before the prompt left nothing behind (the draft line is empty)', draftDots(prompt, 'code:') === 0, String(draftDots(prompt, 'code:')), 'a c sent before the prompt must not reach the paste draft in src/screen/boot-face/BootLoginsScreen.tsx')
  check('L2 c on the prompt copies — the ack paints', afterC.includes(FACE_ACK), '', 'the c key in src/screen/boot-face/BootLoginsScreen.tsx must copy the URL and paint the copied to clipboard line')
  check('L2 THE LAW: the draft line stays `code: ▌` after the c', draftDots(afterC, 'code:') === 0, String(draftDots(afterC, 'code:')), 'the copy handler in src/screen/boot-face/BootLoginsScreen.tsx must consume the c key so the draft never receives it')
  check('L2 the ack is gone two seconds later and the hint is back', !ackGone.includes(FACE_ACK) && ackGone.includes(FACE_HINT))
  check('L2 a code containing a c still types: `code: •••▌`, no copy', draftDots(typed, 'code:') === 3 && !typed.includes(FACE_ACK), String(draftDots(typed, 'code:')))
  check('L2 esc returns to the roster', back.includes(ROSTER_LEGEND) && !back.includes(FACE_HINT))
  report('l2', c, ['code:', FACE_HINT, FACE_ACK], failures > before)
  reapHome(home)
}

console.log('L3 — the /logins card’s OpenAI browser leg: c copies the URL and the field stays empty')
{
  const home = freshHome('card-openai')
  const c = await capture({
    id: 'l3-card-openai',
    home,
    keyed: true,
    sends: [
      ...FACE_TO_CARD('openai'),
      g('OpenAI — ChatGPT subscription or API key', ENTER, { mark: 'card', awaitPattern: '❯ OpenAI — ChatGPT subscription or API key', awaitStableTicks: 3 }),
      g('ChatGPT subscription — browser sign-in', ENTER, { mark: 'arm-pick' }),
      g(OPENAI_FIELD, 'c', { mark: 'wait' }),
      ...COPY_BEAT(),
      { afterPrevTicks: 2, data: ESC },
      g(COMPOSER, '', { mark: 'closed', awaitSettleTicks: 4 }),
      ...QUIT,
    ],
  })
  const wait = markText(c, 'wait')
  const afterC = markText(c, 'after-c')
  const ackGone = markText(c, 'ack-gone')
  const typed = markText(c, 'typed')
  const closed = markText(c, 'closed')
  const before = failures
  check('L3 the drive walked every screen (the browser leg reached its wait screen)', marksLanded(c, ['card', 'arm-pick', 'wait', 'after-c', 'ack-gone', 'typed', 'closed']) && wait.includes(OPENAI_FIELD) && wait.includes('c copies the URL'), `exit ${c.status}`)
  check('L3 c copies — the ack paints', afterC.includes(CARD_ACK), '', 'the c key in src/models/sign-in/flow-cards/OpenaiConnect.tsx must copy the URL and paint the Copied to clipboard line')
  check('L3 THE LAW: the c never lands in the paste field', fieldAfter(afterC, OPENAI_FIELD) === '', JSON.stringify(fieldAfter(afterC, OPENAI_FIELD)), 'the copy handler in src/models/sign-in/flow-cards/OpenaiConnect.tsx must consume the c key before the redirected URL field sees it')
  check('L3 the ack is gone two seconds later', !ackGone.includes(CARD_ACK))
  check('L3 a paste containing a c still types (abc), no copy', fieldAfter(typed, OPENAI_FIELD) === 'abc' && !typed.includes(CARD_ACK), JSON.stringify(fieldAfter(typed, OPENAI_FIELD)))
  check('L3 esc closes the card back to the composer', closed.includes(COMPOSER) && !closed.includes(OPENAI_FIELD))
  report('l3', c, [OPENAI_FIELD, 'c copies the URL', CARD_ACK], failures > before)
  reapHome(home)
}

console.log('L4 — the face’s OpenAI browser leg: c copies and the masked paste stays empty')
{
  const home = freshHome('face-openai')
  const c = await capture({
    id: 'l4-face-openai',
    home,
    keyed: false,
    rows: FACE_ROWS,
    sends: [
      ...FACE_TO_ROSTER(),
      g(ROSTER_LEGEND, ENTER, { mark: 'roster', awaitSettleTicks: 3 }),
      g('ChatGPT subscription — browser sign-in', ENTER, { mark: 'pick' }),
      g(HANDLES_EMPTY_PASTE, 'c', { mark: 'wait' }),
      ...COPY_BEAT(),
      { afterPrevTicks: 2, data: ESC },
      g(ROSTER_LEGEND, ESC, { mark: 'back', awaitSettleTicks: 3 }),
      ...QUIT,
    ],
  })
  const wait = markText(c, 'wait')
  const afterC = markText(c, 'after-c')
  const ackGone = markText(c, 'ack-gone')
  const typed = markText(c, 'typed')
  const back = markText(c, 'back')
  const before = failures
  check('L4 the drive walked every screen (the handles wait pane is up)', marksLanded(c, ['roster', 'pick', 'wait', 'after-c', 'ack-gone', 'typed', 'back']) && wait.includes(HANDLES_WAY_OUT) && draftDots(wait, 'paste:') === 0, `exit ${c.status}`)
  check('L4 c copies — the ack paints', afterC.includes(FACE_ACK), '', 'the c key in the Boot face OpenAI browser leg (src/screen/boot-face/BootLoginsScreen.tsx) must copy the URL and paint the copied to clipboard line')
  check('L4 THE LAW: the paste line stays `paste: ▌` after the c', draftDots(afterC, 'paste:') === 0, String(draftDots(afterC, 'paste:')), 'the copy handler in the Boot face OpenAI browser leg (src/screen/boot-face/BootLoginsScreen.tsx) must consume the c key so the paste line never receives it')
  check('L4 the ack is gone two seconds later and the way out is back', !ackGone.includes(FACE_ACK) && ackGone.includes(HANDLES_WAY_OUT))
  check('L4 a paste containing a c still types: `paste: •••▌`, no copy', draftDots(typed, 'paste:') === 3 && !typed.includes(FACE_ACK), String(draftDots(typed, 'paste:')))
  check('L4 esc returns to the roster', back.includes(ROSTER_LEGEND))
  report('l4', c, ['paste:', HANDLES_WAY_OUT, FACE_ACK], failures > before)
  reapHome(home)
}

const AGAIN = 'press c again'
const RETURN_WORDS = 'Press Enter to return to Mercury…'
const NO_CLIPBOARD = { MERCURY_CLIPBOARD_FILE: '' }
const NARROW = 97
function lineScreen(frame: string): { address: string; rows: number; alone: boolean } {
  const lines = frame.split('\n')
  let end = 1
  while (end < lines.length && lines[end]!.trim() !== '') end++
  const held = lines.slice(1, end)
  const address = held.map(row => row.trimEnd()).join('')
  const alone =
    lines[0]!.trim() === '' &&
    held.length > 1 &&
    held.slice(0, -1).every(row => !/\s/.test(row)) &&
    !/\s/.test(address) &&
    (lines[end] ?? '').trim() === '' &&
    (lines[end + 1] ?? '').trimEnd() === RETURN_WORDS &&
    lines.slice(end + 2).every(row => row.trim() === '')
  return { address, rows: held.length, alone }
}

console.log('L5 — the face with no clipboard in reach: c says so, a second c writes the address on one line of the terminal’s own, Enter returns')
{
  const home = freshHome('face-line')
  const c = await capture({
    id: 'l5-face-line',
    home,
    keyed: false,
    rows: 24,
    env: NO_CLIPBOARD,
    resizes: [{ afterMark: 'kept', afterMs: 400, cols: NARROW, rows: 24 }],
    sends: [
      ...FACE_TO_ROSTER(),
      g(ROSTER_LEGEND, ENTER, { mark: 'roster', awaitSettleTicks: 3 }),
      g('ChatGPT subscription — browser sign-in', ENTER, { mark: 'pick' }),
      g(HANDLES_EMPTY_PASTE, 'c', { mark: 'wait' }),
      g(AGAIN, 'c', { mark: 'said', awaitSettleTicks: 3 }),
      g(RETURN_WORDS, '\x1b[O', { mark: 'line', awaitSettleTicks: 3 }),
      g(RETURN_WORDS, 'x', { mark: 'still', awaitSettleTicks: 3 }),
      g(RETURN_WORDS, '', { mark: 'kept', awaitSettleTicks: 3 }),
      g(RETURN_WORDS, ENTER, { mark: 'narrow', awaitPattern: `(?m)^.{${NARROW}}$`, awaitSettleTicks: 5 }),
      g(AGAIN, ESC, { mark: 'returned', awaitSettleTicks: 3 }),
      g(ROSTER_LEGEND, ESC, { mark: 'back', awaitSettleTicks: 3 }),
      ...QUIT,
    ],
  })
  const said = markText(c, 'said')
  const line = lineScreen(markText(c, 'line'))
  const returned = markText(c, 'returned')
  const before = failures
  check('L5 the drive walked every screen', marksLanded(c, ['roster', 'pick', 'wait', 'said', 'line', 'still', 'kept', 'narrow', 'returned', 'back']), `exit ${c.status}`)
  check('L5 c with no clipboard in reach never says copied: the sentence names the second c', said.includes(AGAIN) && !said.includes(FACE_ACK) && draftDots(said, 'paste:') === 0, '', 'src/models/sign-in/signInCopy.ts words the unconfirmed copy; src/screen/boot-face/logins/flowKeys.ts reads it')
  check(
    'L5 the second c leaves Mercury’s screen for the address alone: from the first column, on rows the terminal itself wrapped, a blank row above, the return words under a blank row, nothing else',
    line.alone && /^https:\/\/auth\.openai\.com\/oauth\/authorize\?\S+originator=mercury$/.test(line.address) && line.address.length > 300,
    `${line.rows} rows · ${line.address.length} chars · alone ${line.alone}`,
    'showSignInAddressLine in src/screen/boot-face/logins/lentTerminal.ts writes a blank line, the address, a blank line and the return words, and nothing else',
  )
  check('L5 it is the address the pane painted', said.replace(/\s+/g, '').includes(line.address), '', 'the second c in src/screen/boot-face/logins/flowKeys.ts must hand showSignInAddressLine the pane’s own address')
  check('L5 a focus report and a stray key leave the line up', lineScreen(markText(c, 'still')).address === line.address && lineScreen(markText(c, 'kept')).address === line.address, '', 'returnPressed in src/screen/boot-face/logins/lentTerminal.ts must end on Enter or a lone Esc only')
  const narrow = lineScreen(markText(c, 'narrow'))
  check(
    `L5 the window made narrower while the line is up (120 to ${NARROW} columns): the line is written again at that width, the whole address and nothing else`,
    narrow.alone && narrow.address === line.address && narrow.rows === Math.ceil(line.address.length / NARROW),
    `${narrow.rows} rows · ${narrow.address.length} of ${line.address.length} chars · alone ${narrow.alone}`,
    'showSignInAddressLine in src/screen/boot-face/logins/lentTerminal.ts must clear the screen and write the line again on a resize while it waits',
  )
  check('L5 Enter returns to the waiting sign-in as it was: the sentence, an empty paste line', returned.includes(AGAIN) && draftDots(returned, 'paste:') === 0 && returned.includes('logins'), String(draftDots(returned, 'paste:')), 'lendTerminal in src/screen/boot-face/logins/lentTerminal.ts must give the screen and the keys back')
  check('L5 esc then returns to the roster', markText(c, 'back').includes(ROSTER_LEGEND))
  report('l5', c, ['paste:', AGAIN, RETURN_WORDS], failures > before)
  reapHome(home)
}

console.log('L6 — the /logins card with no clipboard in reach: the same second c, and Esc returns')
{
  const home = freshHome('card-line')
  const c = await capture({
    id: 'l6-card-line',
    home,
    keyed: true,
    env: NO_CLIPBOARD,
    sends: [
      ...FACE_TO_CARD('openai'),
      g('OpenAI — ChatGPT subscription or API key', ENTER, { mark: 'card', awaitPattern: '❯ OpenAI — ChatGPT subscription or API key', awaitStableTicks: 3 }),
      g('ChatGPT subscription — browser sign-in', ENTER, { mark: 'arm-pick' }),
      g(OPENAI_FIELD, 'c', { mark: 'wait' }),
      g(AGAIN, 'c', { mark: 'said', awaitSettleTicks: 3 }),
      g(RETURN_WORDS, ESC, { mark: 'line', awaitSettleTicks: 3 }),
      g(AGAIN, ESC, { mark: 'returned', awaitSettleTicks: 3 }),
      g(COMPOSER, '', { mark: 'closed', awaitSettleTicks: 4 }),
      ...QUIT,
    ],
  })
  const said = markText(c, 'said')
  const line = lineScreen(markText(c, 'line'))
  const returned = markText(c, 'returned')
  const before = failures
  check('L6 the drive walked every screen', marksLanded(c, ['card', 'arm-pick', 'wait', 'said', 'line', 'returned', 'closed']), `exit ${c.status}`)
  check('L6 c with no clipboard in reach never says copied: the card’s sentence names the second c', said.includes(AGAIN) && !said.includes(CARD_ACK) && fieldAfter(said, OPENAI_FIELD) === '', '', 'useSignInCopy in src/models/sign-in/flow-cards/SignInCopyLine.tsx words the unconfirmed copy')
  check(
    'L6 the second c leaves the chat for the address alone, as on the face',
    line.alone && /^https:\/\/auth\.openai\.com\/oauth\/authorize\?\S+originator=mercury$/.test(line.address) && line.address.length > 300,
    `${line.rows} rows · ${line.address.length} chars · alone ${line.alone}`,
    'useSignInCopy in src/models/sign-in/flow-cards/SignInCopyLine.tsx must call showSignInAddressLine on a second c for a URL',
  )
  check('L6 Esc returns to the card as it was: the sentence, an empty field', returned.includes(AGAIN) && fieldAfter(returned, OPENAI_FIELD) === '', JSON.stringify(fieldAfter(returned, OPENAI_FIELD)))
  check('L6 esc then closes the card back to the composer', markText(c, 'closed').includes(COMPOSER))
  report('l6', c, [OPENAI_FIELD, AGAIN, RETURN_WORDS], failures > before)
  reapHome(home)
}

if (!KEEP) rmSync(SCRATCH, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-logins-copy-key-stays-out-of-draft: ALL LAWS HOLD' : `\nprove-logins-copy-key-stays-out-of-draft: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
