import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { MODEL_PICKER_TITLE } from '../../src/models/facts/modelPickerGroups.ts'
import { keyHintLabel } from '../../src/screen/widgets/keyHintLabel.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const root = join(import.meta.dir, '..', '..')
const arg = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at < 0 ? undefined : process.argv[at + 1]
}
const dist = arg('--dist') ?? join(root, 'dist', 'mercury.mjs')
const frames = arg('--frames')
const scratch = mkdtempSync(join(realpathSync(arg('--worlds') ?? tmpdir()), 'panel-dismissal-'))
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty' || !existsSync(dist)) {
  rmSync(scratch, { recursive: true, force: true })
  throw new Error(driver.kind !== 'posix-pty' ? 'this drive needs a POSIX terminal' : 'build the product before this drive')
}
const vendoredNode = vendoredNodeIn(join(dist, '..'))
const node = existsSync(vendoredNode) ? vendoredNode : 'node'
type Cell = { c: string; fg: string; bg: string; bold: boolean; rev: boolean }
type Grid = Cell[][]
type Mark = { label: string; grid: Grid }
type Capture = { grid: Grid; marks: Mark[]; endReason: string }
const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('')).join('\n')
const inkOfCells = (cells: Cell[]): string => cells.map(cell => `${cell.c}${cell.fg}/${cell.bg}/${cell.bold ? 1 : 0}`).join(' ')
const inkOfRails = (grid: Grid, leftNeedle: string, rightNeedle: string): { left: string; right: string | null } | null => {
  const top = (grid[0] ?? []).map(cell => cell.c).join('')
  const paneLeft = top.indexOf('╭', 1)
  if (paneLeft <= 0) return null
  const paneRight = top.indexOf('╮', paneLeft + 1)
  if (paneRight <= paneLeft) return null
  const leftRow = grid.find(cells => cells.slice(0, paneLeft).map(cell => cell.c).join('').includes(leftNeedle))
  if (leftRow === undefined) return null
  if (paneRight + 1 >= top.length) return { left: inkOfCells(leftRow.slice(0, paneLeft)), right: null }
  const rightRow = grid.find(cells => cells.slice(paneRight + 1).map(cell => cell.c).join('').includes(rightNeedle))
  if (rightRow === undefined) return null
  return { left: inkOfCells(leftRow.slice(0, paneLeft)), right: inkOfCells(rightRow.slice(paneRight + 1)) }
}
const click = (x: string | number, y: string | number): string => `\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`
const firstDifference = (a: string, b: string): string => {
  const rows = a.split('\n')
  const others = b.split('\n')
  const at = rows.findIndex((row, i) => row !== others[i])
  return at < 0 ? '' : `row ${at}: ${JSON.stringify(rows[at]!.trimEnd().slice(0, 100))} against ${JSON.stringify((others[at] ?? '').trimEnd().slice(0, 100))}`
}
const VSHOT_SLOT_WAIT_MS = 300_000
let failures = 0
const index: string[] = []
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  const failHint = ' — outside-press dismissal and the recess live in src/screen/renderer/recessLayer.ts (dismissByOutsidePress, registerElevatedSurface); rerun with --frames <dir> to read each mark as text, and build dist first if the journey did not reach its marks'
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${ok ? '' : failHint}`)
}
const deadProviders = Object.fromEntries([
  'MERCURY_ANTHROPIC_OAUTH_BASE', 'ANTHROPIC_BASE_URL', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_OPENAI_CHATGPT_BASE',
  'MERCURY_OPENROUTER_API_BASE', 'MERCURY_OPENROUTER_AUTH_BASE', 'MERCURY_GEMINI_API_BASE', 'MERCURY_GEMINI_OAUTH_AUTH_BASE', 'MERCURY_GEMINI_OAUTH_TOKEN_BASE',
  'MERCURY_MOONSHOT_API_BASE', 'MERCURY_MOONSHOT_OAUTH_BASE', 'MERCURY_MOONSHOT_CODING_BASE', 'MERCURY_ZAI_API_BASE', 'MERCURY_DEEPSEEK_API_BASE',
  'MERCURY_HUGGINGFACE_API_BASE', 'MERCURY_HUGGINGFACE_HUB_BASE', 'MERCURY_UPDATE_API_BASE_URL',
].map(key => [key, 'http://127.0.0.1:1']))
try {
  for (const [cols, rows, noDim] of [[178, 51, false], [120, 40, false], [178, 51, true]] as const) {
    if (process.argv.includes('--no-dim-only') && !noDim) continue
    for (const panel of noDim ? ['crewmates'] : ['crewmates', 'runs', 'model']) {
      const tag = `${panel}-${cols}x${rows}${noDim ? '-no-dim' : ''}`
      const world = join(scratch, tag)
      const cwd = join(world, 'cwd')
      const home = join(world, 'config')
      mkdirSync(cwd, { recursive: true })
      seedFirstRun(home, [cwd])
      writeFileSync(join(home, 'settings.json'), '{}')
      const out = join(world, 'capture.json')
      const config = join(world, 'capture-config.json')
      const title = panel === 'crewmates' ? 'Mercury — crew' : panel === 'model' ? MODEL_PICKER_TITLE : `Mercury — ${panel}`
      const needle = panel === 'crewmates' ? 'Crewmates' : title
      const ready = { requireAwait: true, awaitText: 'ready ·', awaitPattern: '(?:^|\\n) ?ready ·', targetText: keyHintLabel('⇧← back'), awaitSettleTicks: 6 }
      const panelReady = { requireAwait: true, awaitText: needle, awaitSettleTicks: 8 }
      writeFileSync(config, JSON.stringify({ argv: [node, dist], cwd, cols, rows, out, total: 400, stableTicks: 4, sends: [
        { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 10, awaitSettleTicks: 6, data: '\r' },
        { ...ready, data: `/${panel}\r`, mark: 'chat' },
        { ...panelReady, targetText: `│ ${title}`, data: click('{X}', '{Y}'), mark: 'open' },
        panel === 'model'
          ? { afterPrevTicks: 6, targetText: title, targetDx: -11, data: '\x1b[<0;{X};{Y}M', mark: 'edge' }
          : { afterPrevTicks: 6, data: '\x1b[<0;1;1M', mark: 'edge' },
        { requireAwait: true, awaitText: 'ready ·', awaitPattern: `\\A(?![\\s\\S]*${needle})(?=[\\s\\S]*\\n ?ready ·)`, awaitSettleTicks: 2, data: '\x1b[<32;2;1M\x1b[<0;2;1m', mark: 'pressed' },
        { afterPrevTicks: 6, data: '\x1b', mark: 'clicked' },
        { ...ready, data: `/${panel}\r`, mark: 'closed' },
        { ...panelReady, data: '\x1b', mark: 'reopened' },
        { ...ready, data: '', mark: 'escaped' },
      ] }))
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...deadProviders,
        TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', BROWSER: '/usr/bin/true',
        MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_API_KEY: 'fixture-key-000',
        MERCURY_DAEMON_DIR: join(world, 'daemon'), MERCURY_CREW_DIR: join(world, 'crew'),
        MERCURY_HOME: join(world, 'home'), MERCURY_HEALTH_STATE_DIR: join(world, 'health'),
        MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_BOOT_PREFLIGHT: '0',
        MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
        MERCURY_DECK_COMPANION: '0', MERCURY_AWAY_SUMMARY: '0', MERCURY_TURN_RECEIPT: '0', MERCURY_RECESS: noDim ? '0' : '1',
      }
      for (const key of ['NODE_ENV', 'MERCURY_DEMO', 'CI', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_API_KEY_FILE_DESCRIPTOR', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN']) delete env[key]
      const child = spawn(driver.python, [captureEngineEntry(driver, root), config], { env, stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', chunk => { stderr += String(chunk) })
      const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(150_000) + VSHOT_SLOT_WAIT_MS)
      const code = await new Promise<number>((resolve, reject) => { child.on('close', code => resolve(code ?? 1)); child.on('error', reject) }).finally(() => clearTimeout(timer))
      check(`${tag}: the complete journey reaches its marks`, code === 0, stderr)
      if (!existsSync(out)) continue
      const capture = JSON.parse(readFileSync(out, 'utf8')) as Capture
      if (frames !== undefined) {
        mkdirSync(frames, { recursive: true })
        for (const mark of capture.marks ?? []) {
          const name = `${tag}-${mark.label}`
          writeFileSync(join(frames, `${name}.json`), JSON.stringify({ cols, rows, grid: mark.grid }))
          writeFileSync(join(frames, `${name}.txt`), text(mark.grid) + '\n')
          index.push(`${name}.txt — /${panel} at ${cols}×${rows}, ${mark.label}`)
        }
      }
      if (code !== 0) continue
      const marks = Object.fromEntries(capture.marks.map(mark => [mark.label, mark.grid]))
      const viewBefore = inkOfRails(marks.chat!, 'workbench', 'usage')
      const viewOpen = inkOfRails(marks.open!, 'workbench', 'usage')
      const railDetail = `left before ${viewBefore?.left.slice(0, 80)} · open ${viewOpen?.left.slice(0, 80)}${viewBefore?.right !== null ? ` | right before ${viewBefore?.right.slice(0, 80)} · open ${viewOpen?.right?.slice(0, 80)}` : ''}`
      if (noDim) check(`${tag}: with the recess off the cockpit stays around the window with its ink untouched (the rail rows read as before the open)`, viewBefore !== null && viewOpen !== null && viewOpen.left === viewBefore.left && viewOpen.right === viewBefore.right, railDetail)
      else if (panel === 'crewmates') check(`${tag}: the cockpit stays around the window, dimmed by the elevated registration (the rail rows' ink moved)`, viewBefore !== null && viewOpen !== null && viewOpen.left !== viewBefore.left && (viewBefore.right === null ? viewOpen.right === null : viewOpen.right !== null && viewOpen.right !== viewBefore.right), railDetail)
      check(`${tag}: clicking the frame edge does not close`, text(marks.edge!).includes(needle))
      check(`${tag}: the outside press closes the panel`, !text(marks.pressed!).includes(needle))
      check(`${tag}: its release is consumed`, text(marks.pressed!) === text(marks.clicked!), firstDifference(text(marks.pressed!), text(marks.clicked!)))
      check(`${tag}: Escape still closes a freshly opened panel`, text(marks.reopened!).includes(needle) && !text(marks.escaped!).includes(needle))
      check(`${tag}: no text selection starts`, !marks.clicked!.some(row => row.some(cell => cell.rev)))
      check(`${tag}: the composer is empty after dismissal`, text(marks.clicked!).includes('Type a prompt') && !/│ ❯ (?:spend|ctx|◌ no cert)/.test(text(marks.clicked!)))
      check(`${tag}: every chat cell matches the Escape close`, JSON.stringify(marks.clicked) === JSON.stringify(marks.escaped), firstDifference(text(marks.clicked!), text(marks.escaped!)) || 'the words are the same; a colour or weight differs')
    }
  }
} finally {
  if (frames !== undefined) {
    mkdirSync(frames, { recursive: true })
    writeFileSync(join(frames, 'index.txt'), index.join('\n') + '\n')
  }
  rmSync(scratch, { recursive: true, force: true })
}
console.log(`panel dismissal drive: ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
