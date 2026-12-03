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
type Row = (typeof COPYEDIT_ROWS)[number]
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
const roomy = [row('Q3-QAT'), row('Q4_K_M')].every(candidate => copyeditFit(candidate, machine).fits)
const unchecked = roomy ? row('Q3-QAT') : ready
const absent = roomy ? row('Q4_K_M') : ready
const sums = `${ready.sha256}  ${ready.file}\n`

const fixture = await startFixtureApi([])
const sparse = (file: string, bytes: number): void => {
  const fd = openSync(file, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
}
type Step = { awaitText: string | string[]; awaitAbsent?: string | string[]; settleMs?: number; afterPrevMs?: number; text: string }
type Walk = { scratch: string; configHome: string; daemonDir: string; folder: string; steps: Step[]; walked: Array<{ step?: number; screen?: string[] }>; said: string }
const walks: Walk[] = []
async function walk(planted: { ready?: Row; unchecked?: Row }, steps: Step[]): Promise<Walk> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-panel-drive-')))
  const configHome = join(scratch, 'config')
  const userHome = join(scratch, 'user')
  const cwd = join(scratch, 'work')
  const daemonDir = join(configHome, 'daemon')
  const bank = join(userHome, 'mercury-model-bank')
  const folder = join(bank, ready.repo.replaceAll('/', '--'))
  for (const dir of [cwd, daemonDir, folder]) mkdirSync(dir, { recursive: true })
  seedFirstRun(configHome, [cwd])
  if (planted.ready !== undefined) {
    sparse(join(folder, planted.ready.file), planted.ready.bytes)
    writeFileSync(join(folder, 'SHA256SUMS'), sums)
    mkdirSync(join(configHome, 'host'), { recursive: true })
    writeFileSync(join(configHome, 'host', 'bank.json'), JSON.stringify({ folder: bank, models: { [`${planted.ready.repo}\n${planted.ready.file}`]: { path: folder, bytes: planted.ready.bytes, verifiedAt: new Date(Date.now() + 2000).toISOString(), sha256: createHash('sha256').update(sums).digest('hex') } } }))
  }
  if (planted.unchecked !== undefined) sparse(join(folder, planted.unchecked.file), planted.unchecked.bytes)
  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    PATH: `/usr/bin:/bin:${dirname(nodeBin!)}`,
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
  const log = join(scratch, 'drive.jsonl')
  const stepsFile = join(scratch, 'steps.json')
  writeFileSync(stepsFile, JSON.stringify(steps))
  let said = ''
  await new Promise<void>(done => {
    const child = spawn(driver.python, [join(ROOT, 'scripts', 'streaming', 'ptydrive.py'), '--cols', String(COLS), '--rows', String(ROWS), '--seconds', String(Math.ceil(vshotBudgetMs(120_000) / 1000)), '--out', log, '--send-file', stepsFile, '--', nodeBin!, dist], { cwd, env })
    child.stdout.on('data', chunk => (said += chunk))
    child.stderr.on('data', chunk => (said += chunk))
    child.on('close', () => done())
  })
  const walked = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { step?: number; screen?: string[] }).filter(record => record.step !== undefined)
  const done: Walk = { scratch, configHome, daemonDir, folder, steps, walked, said }
  walks.push(done)
  return done
}

const END = '\x1b[F'
const UP = '\x1b[A'
const ESC = '\x1b'
const OPEN: Step[] = [
  { awaitText: ['>_', '↑↓'], settleMs: 900, text: '\r' },
  { awaitText: 'Type a prompt', settleMs: 800, text: '/copyedit' },
  { awaitText: '/copyedit', settleMs: 500, text: '\r' },
]
const CLOSE: Step[] = [
  { awaitText: 'Type a prompt', awaitAbsent: 'esc closes', settleMs: 600, text: '/exit' },
  { awaitText: '/exit', afterPrevMs: 500, text: '\r' },
]
console.log(`copyedit panel drive — bundle ${dist}`)
const screenOf = (done: Walk, step: number): string => (done.walked.find(record => record.step === step)?.screen ?? []).map(line => line.trimEnd()).join('\n')
type Seen = { opened: string; listed: [string, string, string]; picked: string; reopened: string; refused: string; asked: string; askedFolder: Walk; checkedFolder: Walk; pickedHome: Walk }
let seen: Seen
if (roomy) {
  const one = await walk({ ready, unchecked }, [
    ...OPEN,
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
    ...CLOSE,
  ])
  const opened = screenOf(one, 3)
  seen = { opened, listed: [opened, opened, opened], picked: screenOf(one, 6), reopened: screenOf(one, 8), refused: screenOf(one, 10), asked: screenOf(one, 12), askedFolder: one, checkedFolder: one, pickedHome: one }
} else {
  console.log(`  only ${ready.label} fits this machine (${copyeditFit(row('Q3-QAT'), machine).sentence}), so it takes each state in a Bank of its own`)
  const picking = await walk({ ready }, [
    ...OPEN,
    { awaitText: [`❯ ${ready.label}`, 'downloaded', 'esc closes'], settleMs: 900, text: '\r' },
    { awaitText: `Copyedit is on with ${ready.label}`, awaitAbsent: 'esc closes', settleMs: 900, text: '/copyedit' },
    { awaitText: '/copyedit', afterPrevMs: 600, text: '\r' },
    { awaitText: [`Copyedit is on · ${ready.label}`, 'esc closes'], settleMs: 900, text: ESC },
    ...CLOSE,
  ])
  const checking = await walk({ unchecked }, [...OPEN, { awaitText: [`❯ ${unchecked.label}`, 'in the Bank', 'esc closes'], settleMs: 900, text: '\r' }, { awaitText: 'expects', settleMs: 600, text: ESC }, ...CLOSE])
  const asking = await walk({}, [
    ...OPEN,
    { awaitText: [`❯ ${absent.label}`, 'not downloaded', 'esc closes'], settleMs: 900, text: '\r' },
    { awaitText: '↵ downloads · esc goes back', settleMs: 600, text: ESC },
    { awaitText: '↑↓ select · ↵ pick · esc closes', awaitAbsent: 'esc goes back', text: ESC },
    ...CLOSE,
  ])
  seen = { opened: screenOf(picking, 3), listed: [screenOf(picking, 3), screenOf(checking, 3), screenOf(asking, 3)], picked: screenOf(picking, 4), reopened: screenOf(picking, 6), refused: screenOf(checking, 4), asked: screenOf(asking, 4), askedFolder: asking, checkedFolder: checking, pickedHome: picking }
}
await fixture.close()
const flat = (screen: string): string => screen.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
const joined = (screen: string): string => screen.replace(/[│╭╮╰╯─\s]/g, '')
check('every step of the drive found the screen it waits for', walks.every(done => done.walked.length === done.steps.length), walks.map(done => `${done.walked.length} of ${done.steps.length} steps ran: ${done.said.slice(-1500)}`).join(' | '))
check('each row the drive presses Enter on fits this machine, so its Enter reaches the check or the question', [ready, unchecked, absent].every(candidate => copyeditFit(candidate, machine).fits), [ready, unchecked, absent].map(candidate => copyeditFit(candidate, machine).sentence).join(' | '))

const opened = flat(seen.opened)
const lineOf = (screen: string, label: string): string => screen.split('\n').find(line => line.includes(`${label} `) && !line.includes(`${label} needs`)) ?? ''
const states = [lineOf(seen.listed[0], ready.label), lineOf(seen.listed[1], unchecked.label), lineOf(seen.listed[2], absent.label)]
check('the panel lists the planted Bank: one row downloaded, one in the Bank unchecked, one not downloaded', /\bdownloaded\b/.test(states[0]!) && !/not downloaded/.test(states[0]!) && /in the Bank/.test(states[1]!) && /not downloaded/.test(states[2]!), states.join(' | '))
check('it says Copyedit is off and that it rewrites on this machine', /Copyedit is off/.test(opened) && /Copyedit rewrites your text on this machine\./.test(opened), opened)

const picked = flat(seen.picked)
check('Enter on the downloaded row turns Copyedit on at once, with no check and no download', picked.includes(`Copyedit is on with ${ready.label}`), picked)

const reopened = flat(seen.reopened)
check('reopened, the panel says Copyedit is on with that engine and lands on it', reopened.includes(`Copyedit is on · ${ready.label}`) && reopened.includes(`❯ ${ready.label}`), reopened)

const refused = flat(seen.refused)
check('Enter on the unchecked row runs the check to its end over the whole file and says the file is not the one it expects', refused.includes('is not the one Copyedit expects') && refused.includes('move it away, then pick the engine again to download it'), refused)

const asked = flat(seen.asked)
check('Enter on the row not downloaded asks once, with its size and the folder it goes to', asked.includes('↵ downloads · esc goes back') && asked.includes(`${(absent.bytes / 1e9).toFixed(1)} GB`) && joined(seen.asked).includes('mercury-model-bank'), asked)

const left = readdirSync(seen.askedFolder.folder).sort()
check('Escape at the question downloads nothing: no file and no part of one', !left.includes(absent.file) && !existsSync(join(seen.askedFolder.folder, '.cache')), JSON.stringify(left))
const held = existsSync(join(seen.checkedFolder.folder, 'SHA256SUMS')) ? readFileSync(join(seen.checkedFolder.folder, 'SHA256SUMS'), 'utf8') : ''
check(`the refused check wrote nothing into the Bank: ${roomy ? 'its sums still hold the one line' : 'it holds no sums'}`, held === (roomy ? sums : ''), held)
const sessions = join(seen.pickedHome.configHome, 'copyedit', 'sessions')
const switches = existsSync(sessions) ? readdirSync(sessions).map(name => readFileSync(join(sessions, name), 'utf8')) : []
check('the session\'s switch names the engine picked', switches.some(text => text.includes(ready.id)), JSON.stringify(switches))

console.log('\nwhat this drive cannot drive: a real download (it stops at the question), a matching digest for a file it has not got (the unchecked row is a sparse file, so its check refuses), the engine\'s rewrite (no engine starts), and a machine other than this one (the fit reads this machine; where only the smallest engine fits, it takes each state in a Bank of its own).')
const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')
const alive: string[] = []
for (const done of walks) {
  process.env.MERCURY_CONFIG_DIR = done.configHome
  process.env.MERCURY_DAEMON_DIR = done.daemonDir
  await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 8_000 }).catch(() => undefined)
}
await new Promise(settle => setTimeout(settle, 1_500))
for (const done of walks) {
  const found = spawnSync('pgrep', ['-f', done.scratch], { encoding: 'utf8' }).stdout.trim()
  for (const pid of found === '' ? [] : found.split('\n')) {
    alive.push(pid)
    try {
      process.kill(Number(pid), 'SIGKILL')
    } catch {
      void 0
    }
  }
}
console.log(`  note: processes of this run alive after the daemon shutdown: ${alive.length === 0 ? 'none' : alive.join(',')}`)
console.log(`\n${failures === 0 ? 'OK' : 'FAIL'} prove-copyedit-panel-drive: ${failures} failure(s)`)
for (const done of walks) {
  if (failures === 0) rmSync(done.scratch, { recursive: true, force: true })
  else console.log(`world kept for reading: ${done.scratch}`)
}
process.exit(failures === 0 ? 0 : 1)
