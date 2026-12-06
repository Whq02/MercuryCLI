#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { countTokensFixtureFigure, startFixtureApi } from '../lib/fixtureApi.ts'
import { bundledMetadata } from '../../src/integrations/extensions/bundled/content.generated.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const driver = posixPtyDriverOrSkip('paraphrase-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dist = join(ROOT, 'dist', 'mercury.mjs')
const vendoredNode = vendoredNodeIn(dirname(dist))
const nodeBin = existsSync(vendoredNode) ? vendoredNode : Bun.which('node')
if (!existsSync(dist) || !nodeBin) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}

const COLS = 120
const ROWS = 40
const FIRST = 'Polish this line: the drive asks first.'
const SECOND = 'Polish the second line.'
const OFF_PROMPT = 'Say hello.'
const ABOUT = bundledMetadata.paraphrase!.manifest.description
const ABOUT_FIX = 'an extension prints its manifest description, wrapped and never cut, on the about line of its card (ExtensionView in src/screen/extensions/ExtensionView.tsx) and of the side pane (ExtensionSidePane in src/screen/extensions/board/SidePanes.tsx)'
const FIX = 'after a reload the screen reads its commands again (onExtensionsReloaded in src/screen/chat/useChatTools.ts) and pokes the daemon (armDaemonExtensionsPoke in src/daemon/control/ownedDaemon.ts), which sends extensions/changed to each runner (relayToLongLivedRunners in src/daemon/session-seat/door.ts); the runner reloads on fresh settings (reloadSessionExtensions in src/daemon/runner/mcpArms.ts)'
const LATCH_FIX = 'when a reload changes the base tools, reloadSessionExtensions in src/daemon/runner/mcpArms.ts clears the roster latches (clearToolRosterLatches in src/models/roads/toolEconomy.ts) and declares the prefix change; a latch left standing keeps the tools'
let failures = 0
const check = (label: string, ok: boolean, detail = '', fix = FIX): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — to fix: ${fix}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'paraphrase-drive-')))
const home = join(scratch, 'home')
const cwd = join(scratch, 'work')
const daemonDir = join(home, 'daemon')
mkdirSync(cwd, { recursive: true })
mkdirSync(daemonDir, { recursive: true })
seedFirstRun(home, [cwd])
const fixture = await startFixtureApi([
  { kind: 'tool_use', name: 'Paraphrase', input: { text: 'The drive asks before any text leaves.' }, whenModel: 'opus' },
  { kind: 'text', text: 'Left as it was.', whenModel: 'opus' },
  { kind: 'text', text: 'Second session answered.', whenModel: 'opus' },
  { kind: 'text', text: 'Hello from the fixture.', whenModel: 'opus' },
])
const env: NodeJS.ProcessEnv = {
  HOME: home,
  PATH: `/usr/bin:/bin:${dirname(nodeBin)}`,
  TERM: 'xterm-256color',
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/bash',
  MERCURY_CONFIG_DIR: home,
  MERCURY_DAEMON_DIR: daemonDir,
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_TERMINAL_TITLE: '0',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_UPDATE_NOTICE: '0',
  MERCURY_TURN_RECEIPT: '0',
  MERCURY_VERIFY_EVIDENCE: '0',
  MERCURY_LIVE_GLYPHS: '0',
  MERCURY_LIVE_CLOCK: '0',
  MERCURY_CRITTER_GAZE: '0',
  MERCURY_CRITTER_IDLE: '0',
  MERCURY_CRITTER_SLEEP: '0',
  MERCURY_OASIS_BG: '0',
  MERCURY_BOOT_PREFLIGHT: '0',
  ANTHROPIC_BASE_URL: fixture.url,
  ANTHROPIC_API_KEY: FIXTURE_API_KEY,
  OPENAI_API_KEY: '',
  OPENAI_BASE_URL: 'http://127.0.0.1:1',
  BROWSER: '/usr/bin/true',
}

const sends = [
  afterBootFace(900, '\\r'),
  'after:Type a prompt:800:/paraphrase',
  'after:/paraphrase:600:\\r',
  'after:Unknown command:900:/extensions paraphrase',
  'after:/extensions paraphrase:600:\\r',
  'after:scribbr.co.uk:1200: ',
  'after:~space off ·:900:\\x1b',
  'after:~r reload · f filter · esc close:900:r',
  'after:~extensions. 4 on · 0 partial:900:\\x1b',
  `after:~extensions. 4 on · 0 partial:3200:/paraphrase ${FIRST}`,
  'after:~/paraphrase Polish this line:700:\\r',
  'after:~Do you want to proceed:1500:\\x1b',
  'after:Left as it was:1200:\\x1b[1;2D',
  'after:Left as it was:4200:n',
  `after:Left as it was:9000:/paraphrase ${SECOND}`,
  'after:~/paraphrase Polish the second line:700:\\r',
  'after:Second session answered:1200:/extensions paraphrase',
  'after:Second session answered:1900:\\r',
  'after:Second session answered:4200: ',
  'after:Second session answered:5700:\\x1b',
  'after:Second session answered:7200:r',
  'after:Second session answered:9200:\\x1b',
  `after:Second session answered:11500:${OFF_PROMPT}`,
  'after:~Say hello:700:\\r',
  'after:Hello from the fixture:1200:/paraphrase',
  'after:Hello from the fixture:1900:\\r',
]
const log = join(scratch, 'session.jsonl')
let said = ''
await new Promise<void>(done => {
  const child = spawn(
    driver.python,
    [join(ROOT, 'scripts', 'streaming', 'ptydrive.py'), '--cols', String(COLS), '--rows', String(ROWS), '--seconds', String(Math.ceil(vshotBudgetMs(75_000) / 1000)), '--end-text', 'Unknown command: /paraphrase', '--out', log, ...sends.flatMap(send => ['--send', send]), '--', nodeBin, dist, '--model', 'claude-opus-4-8'],
    { cwd, env },
  )
  child.stdout.on('data', chunk => (said += chunk))
  child.stderr.on('data', chunk => (said += chunk))
  child.on('close', () => done())
})
await fixture.close()

const records = readFileSync(log, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as { ts?: number; sent?: number; after?: string })
const t0 = records.find(record => record.ts !== undefined)?.ts ?? 0
const sentAt = (needle: string): number | undefined => records.find(record => record.after === needle)?.sent
const moments = [
  ['ask', sentAt('~Do you want to proceed')],
  ['cardBeforeOn', sentAt('scribbr.co.uk')],
  ['board', sentAt('~r reload · f filter · esc close')],
  ['cardOff', records.filter(record => record.after === 'Second session answered' && record.sent !== undefined)[3]?.sent],
]
  .filter((moment): moment is [string, number] => moment[1] !== undefined)
  .map(([name, at]) => [name, at - t0 - 80] as const)
  .sort((a, b) => a[1] - b[1])
const grab = spawnSync(driver.python, [join(ROOT, 'scripts', 'streaming', 'screengrab.py'), log, String(COLS), String(ROWS), ...moments.map(([, at]) => String(at)), '-1'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
if (grab.stdout.trim() === '') {
  console.error(`the launch left no screen to read (screengrab: ${grab.stderr.slice(-800)}; ptydrive: ${said.slice(-800)}); the driver is scripts/streaming/ptydrive.py`)
  process.exit(1)
}
const screens = (JSON.parse(grab.stdout) as { screens: { rows: string[] }[] }).screens.map(screen => screen.rows.map(row => row.trimEnd()).join('\n'))
const screenAt = (name: string): string => screens[moments.findIndex(([moment]) => moment === name)] ?? ''
const askScreen = screenAt('ask')
const cardBeforeOnScreen = screenAt('cardBeforeOn')
const boardScreen = screenAt('board')
const cardOffScreen = screenAt('cardOff')
const lastScreen = screens.at(-1) ?? ''
const flat = (screen: string): string => screen.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
const sidePaneOf = (screen: string): string => {
  const rows = screen.split('\n')
  const top = rows.findIndex(row => row.lastIndexOf('╭') > 0)
  if (top < 0) return ''
  const left = rows[top]!.lastIndexOf('╭')
  const inside: string[] = []
  for (const row of rows.slice(top + 1)) {
    if (row[left] === '╰') break
    inside.push(row.slice(left + 1).split('│')[0] ?? '')
  }
  return inside.join('\n')
}
const requestWith = (words: string): { tools?: Array<{ name?: string }> } | undefined =>
  fixture.messageRequests().find(row => JSON.stringify(row.body).includes(words))?.body as { tools?: Array<{ name?: string }> } | undefined
const offered = (body: { tools?: Array<{ name?: string }> } | undefined): string[] => (body?.tools ?? []).map(tool => tool.name ?? '')

console.log(`paraphrase drive — bundle ${dist}`)
check('off, which is the default: /paraphrase answers as an unknown command', sentAt('Unknown command') !== undefined, `the sends that fired: ${JSON.stringify(records.filter(record => record.sent !== undefined).map(record => record.after))}`)
check('/extensions paraphrase, space and r turn it on: the board reloads with paraphrase among 4 on', sentAt('~extensions. 4 on · 0 partial') !== undefined)
const first = requestWith(FIRST)
check(
  'in the same session, /paraphrase reaches the model with its skill, and the request offers both tools',
  first !== undefined && JSON.stringify(first).includes('User-facing prose only') && offered(first).includes('Paraphrase') && offered(first).includes('ParaphraseStatus'),
  first === undefined ? `no request carried "${FIRST}" (${fixture.messageRequests().length} model requests)` : JSON.stringify(offered(first)),
)
console.log(askScreen.split('\n').filter(row => row.trim() !== '').join('\n'))
check(
  'the ask on screen names the tool and says the text is sent to scribbr.co.uk, whose tool runs on QuillBot',
  flat(askScreen).includes('Paraphrase') && flat(askScreen).includes('the text is sent to scribbr.co.uk, whose tool runs on QuillBot'),
  'the ask was not on screen before its answer',
)
const second = requestWith(SECOND)
check(
  'a new session in the same launch, on a runner warmed before the switch, has /paraphrase and both tools',
  second !== undefined && JSON.stringify(second).includes('User-facing prose only') && offered(second).includes('Paraphrase') && offered(second).includes('ParaphraseStatus'),
  second === undefined ? `no request carried "${SECOND}"` : JSON.stringify(offered(second)),
)
const offTurn = requestWith(OFF_PROMPT)
check(
  'switched off in that session, its next request offers neither tool',
  offTurn !== undefined && !offered(offTurn).includes('Paraphrase') && !offered(offTurn).includes('ParaphraseStatus'),
  offTurn === undefined ? `no request carried "${OFF_PROMPT}"` : JSON.stringify(offered(offTurn)),
  LATCH_FIX,
)
check('and /paraphrase is an unknown command again in that session', offTurn !== undefined && flat(lastScreen).includes('Unknown command: /paraphrase'), lastScreen)
const skillGone = /no longer available \(dialled off or removed\)[^}]*?paraphrase/.exec(JSON.stringify(offTurn ?? {}))
check(
  "and that request tells the model the paraphrase skill is no longer available",
  skillGone !== null,
  JSON.stringify(offTurn ?? {}).match(/no longer available[^}]{0,200}/)?.[0] ?? 'no removal notice in the request',
  'the skill listing sends removedNames for a skill that left the session (src/engine/attachment-shapes/skillListing.ts), read after the reload re-reads the commands (readActiveCommands in src/daemon/runner/mcpArms.ts)',
)
check(
  "before paraphrase was ever on, its card lists the skill its manifest declares",
  flat(cardBeforeOnScreen).includes('/paraphrase:paraphrase') && !flat(cardBeforeOnScreen).includes('declares no contributions'),
  cardBeforeOnScreen,
  'the card reads a bundled extension that is not unpacked yet from the payload shipped with Mercury (shippedFilesOf in src/integrations/extensions/bundled/index.ts, read through contentFiles in src/integrations/extensions/load/contributions.ts by src/screen/extensions/ExtensionView.tsx)',
)
check(
  'turned off again, its card says the switch is off and so is its skill',
  flat(cardOffScreen).includes('switch: off') && /paraphrase:paraphrase off/.test(flat(cardOffScreen)),
  cardOffScreen,
  'the card spells the switch from whether it is on (switchWords in src/screen/extensions/rowWords.ts), and a kind reads on only while the extension is on',
)
check(
  "where paraphrase is switched on, its card prints its manifest's own description word for word",
  flat(cardBeforeOnScreen).includes(ABOUT),
  cardBeforeOnScreen,
  ABOUT_FIX,
)
check(
  'and so does the side pane of /extensions beside its row',
  flat(sidePaneOf(boardScreen)).includes(ABOUT),
  sidePaneOf(boardScreen) || boardScreen,
  ABOUT_FIX,
)
const prefixOf = (body: unknown): string => JSON.stringify({ system: (body as { system?: unknown }).system, tools: (body as { tools?: unknown }).tools })
if (second !== undefined && offTurn !== undefined) {
  console.log(`  note: the switch moves the prefix every request opens with (system and tools) from ${countTokensFixtureFigure(prefixOf(second))} to ${countTokensFixtureFigure(prefixOf(offTurn))} tokens at four bytes a token; the next request cannot reuse the prefix the session sent before it`)
}

process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_DAEMON_DIR = daemonDir
const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')
await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 8_000 }).catch(() => undefined)
await new Promise(settle => setTimeout(settle, 1_500))
const left = spawnSync('pgrep', ['-f', scratch], { encoding: 'utf8' }).stdout.trim()
for (const pid of left === '' ? [] : left.split('\n')) {
  try {
    process.kill(Number(pid), 'SIGKILL')
  } catch {
    void 0
  }
}
console.log(`  note: processes of this run alive after the daemon shutdown: ${left === '' ? 'none' : left.replace(/\n/g, ',')}`)
console.log(`\n${failures === 0 ? 'OK' : 'FAIL'} prove-paraphrase-drive: ${failures} failure(s)`)
if (failures === 0) rmSync(scratch, { recursive: true, force: true })
else console.log(`world kept for reading: ${scratch}`)
process.exit(failures === 0 ? 0 : 1)
