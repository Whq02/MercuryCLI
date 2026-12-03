#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'

const driver = posixPtyDriverOrSkip('paraphrase-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dist = join(ROOT, 'dist', 'mercury.mjs')
const vendoredNode = join(dirname(dist), 'vendor', 'node', 'bin', 'node')
const nodeBin = existsSync(vendoredNode) ? vendoredNode : Bun.which('node')
if (!existsSync(dist) || !nodeBin) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}

const COLS = 120
const ROWS = 40
const PROSE = 'Polish this line: the drive asks first.'
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}`}`)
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

async function launch(name: string, sends: string[]): Promise<{ screen: string; sent: string[] }> {
  const log = join(scratch, `${name}.jsonl`)
  let said = ''
  await new Promise<void>(done => {
    const child = spawn(
      driver.python,
      [join(ROOT, 'scripts', 'streaming', 'ptydrive.py'), '--cols', String(COLS), '--rows', String(ROWS), '--seconds', String(Math.ceil(vshotBudgetMs(30_000) / 1000)), '--out', log, ...sends.flatMap(send => ['--send', send]), '--', nodeBin!, dist, '--model', 'claude-opus-4-8'],
      { cwd, env },
    )
    child.stdout.on('data', chunk => (said += chunk))
    child.stderr.on('data', chunk => (said += chunk))
    child.on('close', () => done())
  })
  const grab = spawnSync(driver.python, [join(ROOT, 'scripts', 'streaming', 'screengrab.py'), log, String(COLS), String(ROWS), '-1'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (grab.stdout.trim() === '') {
    console.error(`the ${name} launch left no screen to read (screengrab: ${grab.stderr.slice(-800)}; ptydrive: ${said.slice(-800)}); the driver is scripts/streaming/ptydrive.py`)
    process.exit(1)
  }
  const screen = (JSON.parse(grab.stdout) as { screens: { rows: string[] }[] }).screens.at(-1)!.rows.map(row => row.trimEnd()).join('\n')
  const sent = readFileSync(log, 'utf8').split('\n').filter(line => line.includes('"after"')).map(line => (JSON.parse(line) as { after: string }).after)
  return { screen, sent }
}

console.log(`paraphrase drive — bundle ${dist}`)
const toggle = await launch('toggle', [
  afterBootFace(900, '\\r'),
  'after:Type a prompt:800:/paraphrase',
  'after:/paraphrase:600:\\r',
  'after:Unknown command:900:/extensions paraphrase',
  'after:/extensions paraphrase:600:\\r',
  'after:scribbr.co.uk:1200: ',
  'after:~space off · esc back:900:\\x1b',
  'after:~r reload · f filter · esc close:900:r',
  'after:~extensions. 4 on · 0 partial:900:\\x1b',
])
check('off, which is the default: /paraphrase answers as an unknown command', toggle.screen.includes('Unknown command: /paraphrase'), toggle.screen)
check(
  '/extensions paraphrase, space and r turn it on: the board reloads with paraphrase among 4 on',
  toggle.sent.includes('~extensions. 4 on · 0 partial'),
  JSON.stringify(toggle.sent),
)

const asked = await launch('ask', [
  afterBootFace(900, '\\r'),
  `after:Type a prompt:800:/paraphrase ${PROSE}`,
  'after:~/paraphrase Polish this line:700:\\r',
])
await fixture.close()
const request = fixture.messageRequests().find(row => JSON.stringify(row.body).includes(PROSE))
const body = (request?.body ?? {}) as { tools?: Array<{ name?: string }> }
const offered = (body.tools ?? []).map(tool => tool.name)
check('in the next session /paraphrase is a command: its prompt reached the model with the skill', request !== undefined && JSON.stringify(body).includes('User-facing prose only'), `${fixture.messageRequests().length} model requests`)
check('that request offers the model both tools, Paraphrase and ParaphraseStatus', offered.includes('Paraphrase') && offered.includes('ParaphraseStatus'), JSON.stringify(offered))
console.log(asked.screen.split('\n').filter(row => row.trim() !== '').join('\n'))
const flat = asked.screen.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
check(
  "the ask on screen names the tool and says the text is sent to scribbr.co.uk, whose tool runs on QuillBot",
  flat.includes('Paraphrase') && flat.includes('the text is sent to scribbr.co.uk, whose tool runs on QuillBot'),
  asked.screen,
)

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
