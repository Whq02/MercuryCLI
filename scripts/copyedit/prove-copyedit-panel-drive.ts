#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'

const driver = posixPtyDriverOrSkip('copyedit-panel-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const at = process.argv.indexOf('--dist')
const dist = resolve(at >= 0 ? process.argv[at + 1]! : join(ROOT, 'dist', 'mercury.mjs'))
const vendoredNode = join(dirname(dist), 'vendor', 'node', 'bin', 'node')
const nodeBin = existsSync(vendoredNode) ? vendoredNode : Bun.which('node')
if (!existsSync(dist) || !nodeBin) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { copyeditFit, readCopyeditMachine } = await import('../../src/tools/copyedit/engines/local/fit.ts')
const machine = await readCopyeditMachine()

const COLS = 120
const ROWS = 40
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1200)} — change the panel in src/screen/copyedit/CopyeditPanel.tsx or the file states in src/tools/copyedit/engines/local/files.ts`}`)
}
const row = (fragment: string) => COPYEDIT_ROWS.find(candidate => candidate.file.includes(fragment))!
const ready = row('IQ2_XS')
const unchecked = row('Q3-QAT')
const absent = row('Q4_K_M')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-panel-drive-')))
const configHome = join(scratch, 'config')
const userHome = join(scratch, 'user')
const cwd = join(scratch, 'work')
const daemonDir = join(configHome, 'daemon')
const bank = join(userHome, 'mercury-model-bank')
const folder = join(bank, ready.repo.replaceAll('/', '--'))
for (const dir of [cwd, daemonDir, folder]) mkdirSync(dir, { recursive: true })
seedFirstRun(configHome, [cwd])
const sparse = (file: string, bytes: number): void => {
  const fd = openSync(file, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
}
sparse(join(folder, ready.file), ready.bytes)
sparse(join(folder, unchecked.file), unchecked.bytes)
const sums = `${ready.sha256}  ${ready.file}\n`
writeFileSync(join(folder, 'SHA256SUMS'), sums)
mkdirSync(join(configHome, 'host'), { recursive: true })
writeFileSync(join(configHome, 'host', 'bank.json'), JSON.stringify({ folder: bank, models: { [`${ready.repo}\n${ready.file}`]: { path: folder, bytes: ready.bytes, verifiedAt: new Date(Date.now() + 2000).toISOString(), sha256: createHash('sha256').update(sums).digest('hex') } } }))

const fixture = await startFixtureApi([])
const env: NodeJS.ProcessEnv = {
  HOME: userHome,
  PATH: `/usr/bin:/bin:${dirname(nodeBin)}`,
  TERM: 'xterm-256color',
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/bash',
  MERCURY_CONFIG_DIR: configHome,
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
  MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_BASE_URL: fixture.url,
  ANTHROPIC_API_KEY: FIXTURE_API_KEY,
  OPENAI_API_KEY: '',
  OPENAI_BASE_URL: 'http://127.0.0.1:1',
  MERCURY_HUGGINGFACE_HUB_BASE: 'http://127.0.0.1:1',
  HF_ENDPOINT: 'http://127.0.0.1:1',
  BROWSER: '/usr/bin/true',
}

const END = '\x1b[F'
const UP = '\x1b[A'
const ESC = '\x1b'
type Step = { awaitText: string | string[]; awaitAbsent?: string | string[]; settleMs?: number; afterPrevMs?: number; text: string }
const STEPS: Step[] = [
  { awaitText: ['>_', '↑↓'], settleMs: 900, text: '\r' },
  { awaitText: 'Type a prompt', settleMs: 800, text: '/copyedit' },
  { awaitText: '/copyedit', settleMs: 500, text: '\r' },
  { awaitText: [unchecked.label, 'in the Bank', 'esc closes'], settleMs: 900, text: END },
  { awaitText: '❯ Off', text: UP },
  { awaitText: `❯ ${ready.label}`, text: '\r' },
  { awaitText: `Copyedit is on with ${ready.label}`, awaitAbsent: 'esc closes', settleMs: 900, text: '/copyedit' },
  { awaitText: '/copyedit', afterPrevMs: 600, text: '\r' },
  { awaitText: [`Copyedit is on · ${ready.label}`, 'esc closes'], settleMs: 900, text: UP },
  { awaitText: `❯ ${unchecked.label}`, text: '\r' },
  { awaitText: 'expects', settleMs: 600, text: UP },
  { awaitText: `❯ ${absent.label}`, text: '\r' },
  { awaitText: '↵ downloads · esc goes back', settleMs: 600, text: ESC },
  { awaitText: '↑↓ select · ↵ pick · esc closes', awaitAbsent: 'esc goes back', text: ESC },
  { awaitText: 'Type a prompt', awaitAbsent: 'esc closes', settleMs: 600, text: '/exit' },
  { awaitText: '/exit', afterPrevMs: 500, text: '\r' },
]
const log = join(scratch, 'drive.jsonl')
const steps = join(scratch, 'steps.json')
writeFileSync(steps, JSON.stringify(STEPS))
let said = ''
console.log(`copyedit panel drive — bundle ${dist}`)
await new Promise<void>(done => {
  const child = spawn(driver.python, [join(ROOT, 'scripts', 'streaming', 'ptydrive.py'), '--cols', String(COLS), '--rows', String(ROWS), '--seconds', String(Math.ceil(vshotBudgetMs(120_000) / 1000)), '--out', log, '--send-file', steps, '--', nodeBin, dist], { cwd, env })
  child.stdout.on('data', chunk => (said += chunk))
  child.stderr.on('data', chunk => (said += chunk))
  child.on('close', () => done())
})
await fixture.close()
const walked = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { step?: number; screen?: string[] }).filter(record => record.step !== undefined)
const before = (step: number): string => (walked.find(record => record.step === step)?.screen ?? []).map(line => line.trimEnd()).join('\n')
const flat = (screen: string): string => screen.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
const joined = (screen: string): string => screen.replace(/[│╭╮╰╯─\s]/g, '')
check('every step of the drive found the screen it waits for', walked.length === STEPS.length, `${walked.length} of ${STEPS.length} steps ran: ${said.slice(-1500)}`)
check('each row the drive presses Enter on fits this machine, so its Enter reaches the check or the question', [ready, unchecked, absent].every(candidate => copyeditFit(candidate, machine).fits), [ready, unchecked, absent].map(candidate => copyeditFit(candidate, machine).sentence).join(' | '))

const opened = flat(before(3))
const lineOf = (screen: string, label: string): string => screen.split('\n').find(line => line.includes(`${label} `)) ?? ''
const states = [lineOf(before(3), ready.label), lineOf(before(3), unchecked.label), lineOf(before(3), absent.label)]
check('the panel lists the planted Bank: one row downloaded, one in the Bank unchecked, one not downloaded', /\bdownloaded\b/.test(states[0]!) && !/not downloaded/.test(states[0]!) && /in the Bank/.test(states[1]!) && /not downloaded/.test(states[2]!), states.join(' | '))
check('it says Copyedit is off and that it rewrites on this machine', /Copyedit is off/.test(opened) && /Copyedit rewrites your text on this machine\./.test(opened), opened)

const picked = flat(before(6))
check('Enter on the downloaded row turns Copyedit on at once, with no check and no download', picked.includes(`Copyedit is on with ${ready.label}`), picked)

const reopened = flat(before(8))
check('reopened, the panel says Copyedit is on with that engine and lands on it', reopened.includes(`Copyedit is on · ${ready.label}`) && reopened.includes(`❯ ${ready.label}`), reopened)

const refused = flat(before(10))
check('Enter on the unchecked row runs the check to its end over the whole file and says the file is not the one it expects', refused.includes('is not the one Copyedit expects') && refused.includes('move it away, then pick the engine again to download it'), refused)

const asked = flat(before(12))
check('Enter on the row not downloaded asks once, with its size and the folder it goes to', asked.includes('↵ downloads · esc goes back') && asked.includes('7.6 GB') && joined(before(12)).includes('mercury-model-bank'), asked)

const left = readdirSync(folder).sort()
check('Escape at the question downloads nothing: no file and no part of one', !left.includes(absent.file) && !existsSync(join(folder, '.cache')), JSON.stringify(left))
check('the refused check wrote nothing into the Bank: its sums still hold the one line', readFileSync(join(folder, 'SHA256SUMS'), 'utf8') === sums, readFileSync(join(folder, 'SHA256SUMS'), 'utf8'))
const switches = existsSync(join(configHome, 'copyedit', 'sessions')) ? readdirSync(join(configHome, 'copyedit', 'sessions')).map(name => readFileSync(join(configHome, 'copyedit', 'sessions', name), 'utf8')) : []
check('the session\'s switch names the engine picked', switches.some(text => text.includes(ready.id)), JSON.stringify(switches))

console.log('\nwhat this drive cannot drive: a real download (it stops at the question), a matching digest for a file it has not got (the unchecked row is a sparse file, so its check refuses), the engine\'s rewrite (no engine starts), and a machine other than this one (the fit reads this machine).')
process.env.MERCURY_CONFIG_DIR = configHome
process.env.MERCURY_DAEMON_DIR = daemonDir
const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')
await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 8_000 }).catch(() => undefined)
await new Promise(settle => setTimeout(settle, 1_500))
const alive = spawnSync('pgrep', ['-f', scratch], { encoding: 'utf8' }).stdout.trim()
for (const pid of alive === '' ? [] : alive.split('\n')) {
  try {
    process.kill(Number(pid), 'SIGKILL')
  } catch {
    void 0
  }
}
console.log(`  note: processes of this run alive after the daemon shutdown: ${alive === '' ? 'none' : alive.replace(/\n/g, ',')}`)
console.log(`\n${failures === 0 ? 'OK' : 'FAIL'} prove-copyedit-panel-drive: ${failures} failure(s)`)
if (failures === 0) rmSync(scratch, { recursive: true, force: true })
else console.log(`world kept for reading: ${scratch}`)
process.exit(failures === 0 ? 0 : 1)
