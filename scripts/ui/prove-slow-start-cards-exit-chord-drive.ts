#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atATime } from '../lib/atATime.ts'
import { captureDriverOrExit, captureEngineEntry, noteProofSkip, resolveCaptureArgv0, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(REPO, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const driver = captureDriverOrExit()
const ENGINE = captureEngineEntry(driver, REPO)
const NODE = resolveCaptureArgv0(nodeBinPath(), driver)
const HINT = 'SetupScreenHost in src/boot/setupScreens.tsx takes the exit chord for every start card and gives it an exit that shuts Mercury down; a card that calls useExitChord under it hands its own leave up and draws the notice in its own place, and the host draws it under a card that does not (useExitChordHold in src/screen/keys/useExitChord.ts)'
const AGAIN = { c: 'press ctrl+c again to close Mercury', d: 'press ctrl+d again to close Mercury' }
const KEY = { c: '\x03', d: '\x04' }
const UNSEEN_KEY = 'proof-key-start-card-not-a-real-key-9d4c1e7a2b6f'
const TRUST_LEFT = 'Setup stopped. Run mercury again to finish.'
const EXIT_KEEPER = [
  "const { spawnSync } = require('node:child_process')",
  'const [exitFile, ...argv] = process.argv.slice(2)',
  "const ran = spawnSync(process.execPath, argv, { stdio: 'inherit' })",
  "require('node:fs').writeFileSync(exitFile, String(ran.status))",
  '',
].join('\n')

type Grid = Array<Array<{ c?: string }>>
type CaptureOutput = { grid?: Grid; marks?: Array<{ label: string; grid: Grid }>; endReason?: string }
type Send = { awaitText?: string; requireAwait?: boolean; awaitSettleTicks?: number; afterPrevTicks?: number; data: string; mark?: string }
type Drive = { capture: CaptureOutput; frame: (label?: string) => string; code: number | null; text: string; exit: string }
type Place = { dir: string; home: string; work: string }

const textOf = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const tail = (text: string): string => text.split('\n').filter(Boolean).slice(-5).join(' / ')

type Check = (label: string, ok: boolean, detail?: string) => void

function baseEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY(?:_|$)|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$|^WT_SESSION$|^WT_PROFILE_ID$|^TERM_PROGRAM|^MSYSTEM$|^ConEmuANSI$|^AGENT$|^AI_AGENT$/.test(key)) delete env[key]
  }
  return {
    ...env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_VSHOT_BUDGET_SCALE: String(vshotBudgetScale()),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    TERM: 'xterm-256color',
    ...extra,
  }
}

function place(scratch: string, name: string, seeded = true): Place {
  const dir = join(scratch, name)
  const home = join(dir, 'home')
  const work = join(dir, 'work')
  for (const d of [dir, home, work]) mkdirSync(d, { recursive: true })
  if (seeded) seedFirstRun(home, [work])
  return { dir, home, work }
}

const chord = (cardText: string, key: 'c' | 'd'): Send[] => [
  { awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: KEY[key], mark: 'card' },
  { afterPrevTicks: 3, data: '', mark: 'after-first' },
  { afterPrevTicks: 1, data: KEY[key], mark: 'second' },
]

async function driveAt(at: Place, name: string, sends: Send[], opts: { argv?: string[]; env?: Record<string, string>; hostProfile?: string } = {}): Promise<Drive> {
  const out = join(at.dir, `${name}-capture.json`)
  const config = join(at.dir, `${name}-config.json`)
  const keeper = join(at.dir, 'exit-keeper.cjs')
  const exitFile = join(at.dir, `${name}-exit.txt`)
  writeFileSync(keeper, EXIT_KEEPER)
  writeFileSync(
    config,
    JSON.stringify({
      argv: [NODE, keeper, exitFile, DIST, ...(opts.argv ?? [])],
      cwd: at.work,
      cols: 120,
      rows: 40,
      out,
      total: 200,
      ...(opts.hostProfile === undefined ? {} : { hostProfile: opts.hostProfile }),
      sends,
    }),
  )
  const ran = await new Promise<{ code: number | null; text: string }>(done => {
    const child = spawn(driver.python, [ENGINE, config], { cwd: REPO, env: baseEnv(at.home, opts.env), windowsHide: true })
    let text = ''
    child.stdout.on('data', chunk => (text += String(chunk)))
    child.stderr.on('data', chunk => (text += String(chunk)))
    const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(90_000))
    child.on('close', code => {
      clearTimeout(timer)
      done({ code, text })
    })
  })
  const capture = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as CaptureOutput) : {}
  const marks = new Map((capture.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const))
  const exit = existsSync(exitFile) ? readFileSync(exitFile, 'utf8') : 'still running'
  return { capture, frame: label => (label === undefined ? textOf(capture.grid) : (marks.get(label) ?? '')), exit, ...ran }
}

const chordAt = (at: Place, name: string, cardText: string, key: 'c' | 'd', opts: { argv?: string[]; env?: Record<string, string>; hostProfile?: string } = {}): Promise<Drive> =>
  driveAt(at, name, chord(cardText, key), opts)

function leaves(check: Check, run: Drive, card: string, cardText: string, key: 'c' | 'd', hint: string): void {
  check(`${card} is on the screen`, run.frame('card').includes(cardText), `engine ${run.code}: ${run.text.slice(-300)} · screen: ${tail(run.frame())}`)
  check(`after one ctrl+${key} it reads "${AGAIN[key]}"`, run.frame('after-first').includes(AGAIN[key]), `${tail(run.frame('after-first'))} — ${hint}`)
  check(`after the second ctrl+${key} Mercury has ended`, run.capture.endReason === 'eof', `endReason ${run.capture.endReason} — ${hint}`)
}

const SECTIONS_AT_ONCE = 3
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'start-cards-exit-chord-')))
const SECTIONS: Array<{ title: string; drive: (check: Check) => Promise<void> }> = [
  {
    title: '§1 the terminal check card',
    async drive(check) {
      if (driver.kind === 'windows-conpty') {
        const at = place(SCRATCH, 'terminal', false)
        const cardText = 'This window cannot show Mercury the way it is designed'
        const run = await chordAt(at, 'terminal', cardText, 'c', { hostProfile: 'none', env: { TERM_PROGRAM: 'mintty' } })
        leaves(check, run, 'the terminal check card', cardText, 'c', HINT)
      } else {
        noteProofSkip('start-cards-exit-chord-drive (§1 the terminal check card)', `the leg names a window the profile refuses through the ConPTY engine's hostProfile, and this host captures through ${driver.kind}`)
      }
    },
  },
  {
    title: '§2 the sovereign mode card',
    async drive(check) {
      const at = place(SCRATCH, 'sovereign')
      const cardText = 'Mercury running in Sovereign Mode'
      const run = await chordAt(at, 'sovereign', cardText, 'c', { argv: ['--sovereign'] })
      leaves(check, run, 'the sovereign mode card', cardText, 'c', HINT)
      const settings = join(at.home, 'settings.json')
      const written = existsSync(settings) ? readFileSync(settings, 'utf8') : ''
      check('sovereign mode was not accepted on the way out', !written.includes('sovereignConsentSeen'), written.slice(0, 300))
    },
  },
  {
    title: '§3 the API key card',
    async drive(check) {
      const at = place(SCRATCH, 'api-key')
      const cardText = 'An Anthropic API key is set in your environment'
      const run = await chordAt(at, 'api-key', cardText, 'c', { env: { ANTHROPIC_API_KEY: UNSEEN_KEY } })
      leaves(check, run, 'the API key card', cardText, 'c', HINT)
      const config = readFileSync(join(at.home, '.mercury.json'), 'utf8')
      check('no answer about the key was recorded on the way out', !config.includes(UNSEEN_KEY.slice(-20)), config.slice(0, 300))
    },
  },
  {
    title: '§4 the project settings card',
    async drive(check) {
      const at = place(SCRATCH, 'project-settings')
      const settings = join(at.work, '.mercury', 'settings.json')
      mkdirSync(dirname(settings), { recursive: true })
      writeFileSync(settings, '{}\n')
      const sealed = await chordAt(at, 'sealed', 'New Session', 'c')
      check('a first start seals the project settings and reaches the launcher', sealed.frame('card').includes('New Session') && sealed.capture.endReason === 'eof', `engine ${sealed.code}: ${sealed.text.slice(-300)} · screen: ${tail(sealed.frame())}`)
      writeFileSync(settings, JSON.stringify({ environment: { values: { START_CARD_PROOF: '1' } } }))
      const cardText = 'Project settings changed'
      const run = await chordAt(at, 'changed', cardText, 'c')
      leaves(check, run, 'the project settings card', cardText, 'c', `${HINT}`)
    },
  },
  {
    title: '§5 the settings warning card, built on Dialog',
    async drive(check) {
      for (const key of ['c', 'd'] as const) {
        const at = place(SCRATCH, `settings-warning-${key}`)
        mkdirSync(join(at.work, '.mercury'), { recursive: true })
        writeFileSync(join(at.work, '.mercury', 'settings.json'), JSON.stringify({ notAMercurySetting: true }))
        const cardText = 'Settings Warning'
        const run = await chordAt(at, `settings-warning-${key}`, cardText, key)
        leaves(check, run, 'the settings warning card', cardText, key, HINT)
      }
    },
  },
  {
    title: '§6 the first-run theme card, which gives its own leave and draws the notice in its own footer',
    async drive(check) {
      const first = place(SCRATCH, 'first-run', false)
      leaves(check, await chordAt(first, 'first-run', 'Choose your theme', 'c'), 'the first-run theme card', 'Choose your theme', 'c', HINT)
    },
  },
  {
    title: '§7 the workspace trust card: ctrl+c twice, esc and "No, exit" leave it the same way',
    async drive(check) {
      const cardText = 'Trust this folder?'
      const ways: Array<{ name: string; sends: Send[] }> = [
        { name: 'ctrl+c twice', sends: chord(cardText, 'c') },
        { name: 'esc', sends: [{ awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: '\x1b', mark: 'card' }] },
        { name: 'No, exit', sends: [{ awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: '\x1b[B', mark: 'card' }, { afterPrevTicks: 2, data: '\r' }] },
      ]
      const left: string[] = []
      for (const [index, way] of ways.entries()) {
        const at = place(SCRATCH, `trust-${index}`, false)
        seedFirstRun(at.home, [])
        const run = await driveAt(at, 'trust', way.sends)
        check(`${way.name}: the trust card is on the screen and Mercury ends`, run.frame('card').includes(cardText) && run.capture.endReason === 'eof', `engine ${run.code}: ${run.text.slice(-300)} · endReason ${run.capture.endReason} · screen: ${tail(run.frame())} — ${HINT}`)
        check(`${way.name}: it leaves with "${TRUST_LEFT}"`, run.frame().includes(TRUST_LEFT), `${tail(run.frame())} — ${HINT}`)
        left.push(run.exit)
      }
      check(`the three ways end with one exit code (${left.join(', ')})`, left.every(code => code === left[0] && /^\d+$/.test(code)), `${ways.map((way, index) => `${way.name}: ${left[index]}`).join(' · ')} — ${HINT}`)
    },
  },
]

let failures = 0
try {
  const said = await atATime(SECTIONS_AT_ONCE, SECTIONS, async section => {
    const lines = [section.title]
    await section.drive((label, ok, detail = '') => {
      if (!ok) failures++
      lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
    })
    return lines.join('\n')
  })
  console.log(said.join('\n'))
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? 'prove-slow-start-cards-exit-chord-drive: ALL HOLD' : `prove-slow-start-cards-exit-chord-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
