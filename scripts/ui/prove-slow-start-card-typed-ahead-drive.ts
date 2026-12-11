#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }

const driver = posixCaptureDriverOrSkip('start-card-typed-ahead-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distAt = process.argv.indexOf('--dist')
const DIST = distAt < 0 ? join(ROOT, 'dist', 'mercury.mjs') : resolve(process.argv[distAt + 1]!)
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(2)
}
const NODE = nodeBinPath()
const framesAt = process.argv.indexOf('--frames')
const FRAMES = framesAt < 0 ? null : resolve(process.argv[framesAt + 1]!)
if (FRAMES !== null) mkdirSync(FRAMES, { recursive: true })

const COLS = 120
const ROWS = 40
const KEYS_READ = '\x1b[?2004h'
const SLOW_PAINT_MS = Math.min(5000, Math.round(2500 * vshotBudgetScale()))
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const END = '\x1b[F'
const ENTER = '\r'
const RULE = 'Bash(node -p 42)'
const HINT = 'what to change: a start card is rendered with renderCard (src/screen/renderer/screenInstance.tsx) from showSetupDialog in src/boot/setupScreens.tsx and from src/screen/mcp/mcpServerApproval.tsx; the keys read before its first frame are dropped in src/screen/renderer/elements/AppInputLoop.ts'
const HINT_LEAVE = 'what to change: dispatchBatch in src/screen/renderer/elements/AppInputLoop.ts hands Ctrl-C and Ctrl-D on while a card is unpainted (leavesMercury), so the card\'s exit chord hears them'
const CTRL_C = '\x03'
const CTRL_D = '\x04'
const STOPPED = 'Setup stopped. Run mercury again to finish.'
const HINT_HELD = 'what to change: handleInput in src/screen/renderer/elements/AppInputLoop.ts gives a key the decoder was holding the number of the read it began in (heldSince), not of the read that finished it'
const FOCUS_REPORT = '\x1b[I'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 900)}` : ''}`)
}
const section = (title: string): void => console.log('\n' + '─'.repeat(76) + '\n' + title)

type Grid = Array<Array<{ c: string }>>
type Start = { status: number | null; ended: string; marks: Map<string, string[]>; final: string[] }
const rowsOf = (grid: Grid): string[] => grid.map(row => row.map(cell => cell.c || ' ').join('').replace(/\s+$/, ''))
const shows = (rows: string[] | undefined, words: string): boolean => rows !== undefined && rows.some(row => row.includes(words))
const shown = (rows: string[] | undefined): string => (rows ?? ['nothing captured']).filter(row => row !== '').join(' | ')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'start-card-typed-ahead-')))

async function start(tag: string, home: string, cwd: string, sends: unknown[], readyText: string | null, total: number, slowPaint: boolean, environmentKey = true): Promise<Start> {
  const out = join(scratch, `${tag}.json`)
  const cfgPath = join(scratch, `${tag}.cfg.json`)
  writeFileSync(cfgPath, JSON.stringify({ argv: [NODE, DIST], cols: COLS, rows: ROWS, total, out, title: tag, sends, ...(readyText === null ? {} : { readyText, readySettleTicks: 1 }) }))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_OPERATOR: 'sam',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_UPDATE_NOTICE: '0',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    ...(slowPaint ? { MERCURY_FRAME_COST_PAD_MS: String(SLOW_PAINT_MS) } : {}),
  }
  for (const key of ['MERCURY_HOME', 'MERCURY_DIST', 'MERCURY_CRITTER', 'MERCURY', 'AGENT', 'AI_AGENT', 'MERCURY_HOOK_EVENT', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'NODE_ENV', 'CI']) delete env[key]
  if (environmentKey) env.ANTHROPIC_API_KEY = FIXTURE_API_KEY
  pinRecorderTerminal(env)
  const child = spawn(driver.python, [captureEngineEntry(driver, ROOT), cfgPath], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.resume()
  child.stderr.resume()
  const status = await new Promise<number | null>(done => {
    const wall = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(total * 200 + 60_000))
    child.on('exit', code => {
      clearTimeout(wall)
      done(code)
    })
  })
  const payload = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { grid?: Grid; marks?: Array<{ label: string; grid: Grid }>; endReason?: string }) : {}
  const marks = new Map((payload.marks ?? []).map(mark => [mark.label, rowsOf(mark.grid)]))
  const final = payload.grid ? rowsOf(payload.grid) : []
  if (FRAMES !== null) for (const [label, rows] of [...marks, ['final', final] as const]) writeFileSync(join(FRAMES, `${tag}-${label}.txt`), rows.join('\n') + '\n')
  reapDaemonFoldersSync([join(home, 'daemon')])
  return { status, ended: payload.endReason ?? 'no capture', marks, final }
}

type Card = { title: string; opensOn: string; typedAtOnce: string; typedLater: string; move: string; movedTo: string }

function typedAhead(card: Card): unknown[] {
  return [
    { requireAwait: true, awaitRaw: KEYS_READ, data: card.typedAtOnce, mark: 'typed-at-once' },
    { afterPrevTicks: 4, data: card.typedLater, mark: 'typed-later' },
    { requireAwait: true, awaitText: card.opensOn, awaitSettleTicks: 1, data: '', mark: 'painted' },
    { requireAwait: true, awaitText: card.movedTo, repeatEveryTicks: 3, data: card.move, mark: 'moved' },
  ]
}

function readCard(name: string, card: Card, run: Start): void {
  const atOnce = run.marks.get('typed-at-once')
  const later = run.marks.get('typed-later')
  const painted = run.marks.get('painted')
  const moved = run.marks.get('moved')
  check(`${name}: typed with no card on the screen yet, once when the window began to read keys and again while it was still painting`, atOnce !== undefined && later !== undefined && !shows(atOnce, card.title) && !shows(later, card.title), `the screen at the first keys: ${shown(atOnce)} · at the later keys: ${shown(later)}`)
  check(`${name}: the card is then painted and still asks, marked where it opens: ${JSON.stringify(card.opensOn)}`, shows(painted, card.title) && shows(painted, card.opensOn), `the card never came to the screen with that mark (the capture ended ${run.status === 0 ? 'by itself' : `with status ${run.status}`}); the last screen: ${shown(painted ?? run.final).slice(0, 500)} · ${HINT}`)
  check(`${name}: a key pressed after it is painted is taken: ${JSON.stringify(card.movedTo)}`, shows(moved, card.movedTo), `the last screen: ${shown(moved ?? run.final).slice(0, 500)} · ${HINT}`)
}

const everyFileUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? everyFileUnder(join(dir, entry.name)) : [join(dir, entry.name)])) : [])
const world = (name: string, trusted: boolean): { home: string; cwd: string } => {
  const home = join(scratch, name, 'home')
  const cwd = join(scratch, name, 'project')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, trusted ? [cwd] : [])
  return { home, cwd }
}

try {
  section('§1 "Project settings changed": Up and Enter typed before the card is painted pick nothing')
  const settings: Card = { title: 'Project settings changed', opensOn: '› Keep the approved settings', typedAtOnce: UP + ENTER, typedLater: UP + ENTER + UP + ENTER, move: UP, movedTo: '› Use these settings' }
  for (const [name, arrow] of [['Up then Enter', UP], ['Down then Enter', DOWN]] as const) {
    const at = world(`settings-${arrow === UP ? 'up' : 'down'}`, true)
    const sealed = await start(`sealed-${arrow === UP ? 'up' : 'down'}`, at.home, at.cwd, [], 'New Session', 150, false)
    mkdirSync(join(at.cwd, '.mercury'), { recursive: true })
    writeFileSync(join(at.cwd, '.mercury', 'settings.local.json'), JSON.stringify({ guardrails: { allow: [RULE] } }))
    const run = await start(`settings-${arrow === UP ? 'up' : 'down'}`, at.home, at.cwd, typedAhead({ ...settings, typedAtOnce: arrow + ENTER, typedLater: arrow + ENTER + arrow + ENTER }), settings.movedTo, 90, true)
    check(`${name}: the scene: a first start in the folder, before its settings change`, sealed.status === 0 && shows(sealed.final, 'New Session'), `status ${sealed.status}; ${shown(sealed.final).slice(0, 500)}`)
    readCard(name, settings, run)
    const approved = everyFileUnder(join(at.home, 'project-consent')).filter(file => readFileSync(file, 'utf8').includes('node -p 42'))
    check(`${name}: the changed settings are not approved`, approved.length === 0, `the approval record holds the new rule: ${approved.join(', ')} · ${HINT}`)
  }

  section('§2 "Trust this folder?": Enter typed before the card is painted does not trust the folder')
  {
    const at = world('trust', false)
    const trust: Card = { title: 'Trust this folder?', opensOn: '❯ 1. Yes, I trust this folder', typedAtOnce: ENTER, typedLater: ENTER + ENTER + ENTER, move: END, movedTo: '❯ 2. No, exit' }
    const before = readFileSync(join(at.home, '.mercury.json'), 'utf8')
    const run = await start('trust', at.home, at.cwd, typedAhead(trust), trust.movedTo, 90, true)
    readCard('Enter', trust, run)
    const after = readFileSync(join(at.home, '.mercury.json'), 'utf8')
    check('Enter: the folder is not trusted', !after.includes('hasTrustDialogAccepted') && !after.includes(at.cwd), `the home's config went from ${before.replace(/\s+/g, ' ').slice(0, 200)} to ${after.replace(/\s+/g, ' ').slice(0, 400)} · ${HINT}`)
  }

  section('§3 "Use this project server?": Enter typed before the card is painted approves no MCP server')
  {
    const at = world('mcp', true)
    mkdirSync(join(at.cwd, '.mercury'), { recursive: true })
    writeFileSync(join(at.cwd, '.mercury', 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'true', args: [] } } }))
    const mcp: Card = { title: 'MCP servers may execute code', opensOn: '❯ 2. Use this MCP server', typedAtOnce: ENTER, typedLater: ENTER + ENTER + ENTER, move: END, movedTo: '❯ 3. Continue without this MCP server' }
    const run = await start('mcp', at.home, at.cwd, typedAhead(mcp), mcp.movedTo, 90, true)
    readCard('Enter', mcp, run)
    const written = join(at.cwd, '.mercury', 'settings.local.json')
    check('Enter: no MCP server is approved for the project', !existsSync(written), `.mercury/settings.local.json was written: ${existsSync(written) ? readFileSync(written, 'utf8').slice(0, 300) : ''} · ${HINT}`)
  }

  section('§4 the keys that leave are heard before the card is painted: Ctrl-C twice, or Ctrl-D twice, closes Mercury and trusts nothing')
  for (const [name, key] of [['Ctrl-C twice', CTRL_C], ['Ctrl-D twice', CTRL_D]] as const) {
    const at = world(`leave-${key === CTRL_C ? 'c' : 'd'}`, false)
    const run = await start(`leave-${key === CTRL_C ? 'c' : 'd'}`, at.home, at.cwd, [{ requireAwait: true, awaitRaw: KEYS_READ, data: key + key, mark: 'typed-at-once' }], null, 100, true)
    const config = readFileSync(join(at.home, '.mercury.json'), 'utf8')
    check(`${name}: typed with no card on the screen yet`, run.marks.has('typed-at-once') && !shows(run.marks.get('typed-at-once'), 'Trust this folder?'), `the screen at the keys: ${shown(run.marks.get('typed-at-once'))}`)
    check(`${name}: Mercury closes and says ${JSON.stringify(STOPPED)}`, run.ended === 'eof' && shows(run.final, STOPPED), `the capture ended by ${run.ended}; the last screen: ${shown(run.final).slice(0, 500)} · ${HINT_LEAVE}`)
    check(`${name}: the folder is not trusted`, !config.includes('hasTrustDialogAccepted') && !config.includes(at.cwd), `the home's config: ${config.replace(/\s+/g, ' ').slice(0, 400)} · ${HINT_LEAVE}`)
  }

  section('§5 eight Enters typed at one card: the first answers it, and none of the rest answers the card that comes next')
  {
    const at = world('burst', true)
    const sealed = await start('sealed-burst', at.home, at.cwd, [], 'New Session', 150, false)
    mkdirSync(join(at.cwd, '.mercury'), { recursive: true })
    writeFileSync(join(at.cwd, '.mercury', 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'true', args: [] } } }))
    const next: Card = { title: 'MCP servers may execute code', opensOn: '❯ 2. Use this MCP server', typedAtOnce: '', typedLater: '', move: END, movedTo: '❯ 3. Continue without this MCP server' }
    const run = await start('burst', at.home, at.cwd, [
      { requireAwait: true, awaitText: '› Use these settings', repeatEveryTicks: 3, data: UP, mark: 'first-card' },
      { afterPrevTicks: 1, data: ENTER.repeat(8), mark: 'typed' },
      { requireAwait: true, awaitText: next.opensOn, awaitSettleTicks: 1, data: '', mark: 'painted' },
      { requireAwait: true, awaitText: next.movedTo, repeatEveryTicks: 3, data: next.move, mark: 'moved' },
    ], next.movedTo, 120, true)
    const typed = run.marks.get('typed')
    const approved = everyFileUnder(join(at.home, 'project-consent')).filter(file => readFileSync(file, 'utf8').includes('demo'))
    const written = join(at.cwd, '.mercury', 'settings.local.json')
    check('the scene: a first start in the folder; then .mercury/mcp.json names a server, so the next start shows "Project settings changed" and after it the server\'s card', sealed.status === 0 && shows(sealed.final, 'New Session'), `status ${sealed.status}; ${shown(sealed.final).slice(0, 500)}`)
    check('the eight Enters are typed at the first card, painted and marked on "Use these settings", with the server\'s card not on the screen', shows(typed, 'Project settings changed') && shows(typed, '› Use these settings') && !shows(typed, next.title), `the screen at the keys: ${shown(typed).slice(0, 500)}`)
    check('the first Enter answers the first card: the changed settings are approved', approved.length > 0, `no approval record names the server · ${shown(run.final).slice(0, 300)}`)
    check(`the server's card is then painted and still asks, marked where it opens: ${JSON.stringify(next.opensOn)}`, shows(run.marks.get('painted'), next.title) && shows(run.marks.get('painted'), next.opensOn), `the card never came to the screen with that mark (the capture ended by ${run.ended}); the last screen: ${shown(run.marks.get('painted') ?? run.final).slice(0, 500)} · ${HINT}`)
    check(`a key pressed after it is painted is taken: ${JSON.stringify(next.movedTo)}`, shows(run.marks.get('moved'), next.movedTo), `the last screen: ${shown(run.marks.get('moved') ?? run.final).slice(0, 500)} · ${HINT}`)
    check('no MCP server is approved for the project', !existsSync(written), `.mercury/settings.local.json was written: ${existsSync(written) ? readFileSync(written, 'utf8').slice(0, 300) : ''} · ${HINT}`)
  }

  section('§6 an Enter the window is still holding when the next card is painted does not answer it')
  {
    const at = world('held-server', true)
    const sealed = await start('sealed-held', at.home, at.cwd, [], 'New Session', 150, false)
    mkdirSync(join(at.cwd, '.mercury'), { recursive: true })
    writeFileSync(join(at.cwd, '.mercury', 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'true', args: [] } } }))
    const title = 'MCP servers may execute code'
    const run = await start('held-server', at.home, at.cwd, [
      { requireAwait: true, awaitText: '› Use these settings', repeatEveryTicks: 3, data: UP, mark: 'first-card' },
      { afterPrevTicks: 1, data: `${ENTER}y${ENTER}`, mark: 'typed' },
      { requireAwait: true, awaitText: '↵ confirm · esc reject', data: FOCUS_REPORT, mark: 'seen' },
      { requireAwait: true, awaitText: '❯ 3. Continue without this MCP server', repeatEveryTicks: 3, data: END, mark: 'moved' },
    ], '❯ 3. Continue without this MCP server', 120, false)
    const typed = run.marks.get('typed')
    const written = join(at.cwd, '.mercury', 'settings.local.json')
    check('the server\'s card: the scene is a first start, then .mercury/mcp.json, then "Project settings changed" marked on "Use these settings"', sealed.status === 0 && shows(typed, 'Project settings changed') && shows(typed, '› Use these settings') && !shows(typed, title), `status ${sealed.status}; the screen at the keys: ${shown(typed).slice(0, 500)}`)
    check('the server\'s card: Enter, y and Enter are typed at the first card in one go, and when the whole of the server\'s card is on the screen the window is sent a focus report', shows(run.marks.get('seen'), title) && shows(run.marks.get('seen'), '↵ confirm · esc reject'), `the server's card never came to the screen (the capture ended by ${run.ended}); the last screen: ${shown(run.final).slice(0, 500)}`)
    check('the server\'s card: the second Enter, held back when it was read, approves no MCP server', !existsSync(written), `.mercury/settings.local.json was written: ${existsSync(written) ? readFileSync(written, 'utf8').slice(0, 300) : ''} · ${HINT_HELD}`)
    check('the server\'s card: it still asks, and a key pressed now is taken: "❯ 3. Continue without this MCP server"', shows(run.marks.get('moved'), '❯ 3. Continue without this MCP server'), `the last screen: ${shown(run.marks.get('moved') ?? run.final).slice(0, 500)} · ${HINT_HELD}`)
  }
  {
    const home = join(scratch, 'held-trust', 'home')
    const cwd = join(scratch, 'held-trust', 'project')
    mkdirSync(home, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    const run = await start('held-trust', home, cwd, [
      { requireAwait: true, awaitText: 'Choose your theme', awaitSettleTicks: 3, data: ENTER },
      { requireAwait: true, awaitText: 'sign in · 2/', awaitSettleTicks: 3, data: 's' },
      { requireAwait: true, awaitText: 'guardrails · 3/4', awaitSettleTicks: 3, data: `${ENTER}y${ENTER}`, mark: 'typed' },
      { requireAwait: true, awaitText: '↵ select · esc exit', data: FOCUS_REPORT, mark: 'seen' },
      { requireAwait: true, awaitText: '❯ 2. No, exit', repeatEveryTicks: 3, data: END, mark: 'moved' },
    ], '❯ 2. No, exit', 150, false, false)
    const typed = run.marks.get('typed')
    const config = existsSync(join(home, '.mercury.json')) ? readFileSync(join(home, '.mercury.json'), 'utf8') : ''
    check('the trust card: the scene is a first run walked to its last card before trust, "guardrails · 3/4"', shows(typed, 'guardrails · 3/4') && !shows(typed, 'Trust this folder?'), `the screen at the keys: ${shown(typed).slice(0, 500)} · ${shown(run.final).slice(0, 300)}`)
    check('the trust card: Enter, y and Enter are typed at the guardrails card in one go, and when the whole of "Trust this folder?" is on the screen the window is sent a focus report', shows(run.marks.get('seen'), 'Trust this folder?') && shows(run.marks.get('seen'), '↵ select · esc exit'), `the trust card never came to the screen (the capture ended by ${run.ended}); the last screen: ${shown(run.final).slice(0, 500)}`)
    check('the trust card: the second Enter, held back when it was read, does not trust the folder', !config.includes('hasTrustDialogAccepted') && !config.includes(cwd), `the home's config: ${config.replace(/\s+/g, ' ').slice(0, 400)} · ${HINT_HELD}`)
    check('the trust card: it still asks, and a key pressed now is taken: "❯ 2. No, exit"', shows(run.marks.get('moved'), '❯ 2. No, exit'), `the last screen: ${shown(run.marks.get('moved') ?? run.final).slice(0, 500)} · ${HINT_HELD}`)
  }
} finally {
  removeScratch(scratch)
}

console.log(`\nprove-start-card-typed-ahead-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
