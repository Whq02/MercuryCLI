#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { driveWallSeconds, driverClosed, unfiredDetail } from '../lib/ptydriveReport.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { searchPath } from '../lib/platformPath.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const DIST = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.error('✗ dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}
const driver = posixPtyDriverOrSkip('plain-world-command-honesty')
const API_KEY = 'fixture-key-000'
const { startFixtureApi } = await import('../lib/fixtureApi.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = '', fixHint = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && fixHint ? ` — ${fixHint}` : ''}`)
}

const home = mkdtempSync(join(tmpdir(), 'plainworld-honesty-home-'))
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'plainworld-honesty-cwd-')))
const configDir = join(home, '.mercury')
const daemonDir = join(home, 'daemon')
mkdirSync(configDir, { recursive: true })
writeFileSync(
  join(configDir, '.config.json'),
  JSON.stringify({
    theme: 'dark',
    hasCompletedOnboarding: true,
    showCritter: true,
    customApiKeyResponses: { approved: [API_KEY.slice(-20)] },
    projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    switchboardCapacity: { askedAt: 0, allowed: true, recommendedSeats: 5 },
  }),
)
const api = await startFixtureApi([
  { kind: 'text', text: 'The fixture answers.', whenModel: 'opus' },
  { kind: 'text', text: 'Spare.', whenModel: 'opus' },
])
const drive = join(home, 'drive.jsonl')
const nodeBin = nodeBinPath()

const sends = [
  afterBootFace(1500, '\r'),
  'after:Type a prompt:600:hello plain world',
  'after:~❯ hello plain world:400:\r',
  'after:The fixture answers.:800:/crew',
  'after:~❯ /crew:500:\r',
]
const WALL_S = driveWallSeconds(sends, { bootMs: 14_500 })
const child = spawn(
  driver.python,
  [
    join(REPO, 'scripts', 'streaming', 'ptydrive.py'),
    '--cols', '110', '--rows', '32', '--seconds', String(WALL_S), '--out', drive,
    ...sends.flatMap(s => ['--send', s]),
    '--', nodeBin, DIST, '--chat',
  ],
  {
    cwd,
    env: {
      ...(process.env.MERCURY_VSHOT_BUDGET_SCALE ? { MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE } : {}),
      HOME: home,
      PATH: searchPath('/usr/bin', '/bin', dirname(nodeBin)),
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: configDir,
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: API_KEY,
      MERCURY_DAEMON_DIR: daemonDir,
      MERCURY_TERMINAL_TITLE: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_TURN_RECEIPT: '0',
      MERCURY_OASIS_BG: '0',
    },
  },
)
let driverOut = ''
child.stdout.on('data', d => (driverOut += d))
child.stderr.on('data', d => (driverOut += d))
const killer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(WALL_S * 1000) + 22_000)
await driverClosed(child)
clearTimeout(killer)
await api.close()

try {
  const wf = join(daemonDir, 'concourse-workers.json')
  if (existsSync(wf)) {
    const raw = JSON.parse(readFileSync(wf, 'utf8')) as { workers?: Record<string, { pid?: number; endedAt?: number }> }
    for (const rec of Object.values(raw.workers ?? {})) {
      if (rec.pid !== undefined && rec.endedAt === undefined) {
        try { process.kill(rec.pid, 'SIGTERM') } catch {  }
      }
    }
  }
  const supFile = join(daemonDir, 'daemon.json')
  if (existsSync(supFile)) {
    const pid = (JSON.parse(readFileSync(supFile, 'utf8')) as { pid?: number }).pid
    if (typeof pid === 'number' && pid > 0) { try { process.kill(pid, 'SIGTERM') } catch {  } }
  }
} catch {  }

type Rec = { sent?: number; ts?: number }
const recs: Rec[] = readFileSync(drive, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const firstOut = recs.find(r => r.ts !== undefined)?.ts ?? 0
const sendRecs = recs.filter(r => r.sent !== undefined)
check('the drive ladder fired whole', sendRecs.length === sends.length, `${sendRecs.length}/${sends.length}${sendRecs.length < sends.length ? ` · ${unfiredDetail(driverOut)}` : ''}`, 'a send of the drive ladder never fired because the screen text it waits for did not appear: read the drive file under the scratch home and rebuild with bun run build.ts if dist is stale')
const submitAt = Math.round((sendRecs[4]?.sent ?? firstOut) - firstOut)

const res = spawnSync(
  driver.python,
  [join(REPO, 'scripts', 'streaming', 'screengrab.py'), drive, '110', '32', String(submitAt + 1200), String(submitAt + 2400), '-1'],
  { encoding: 'utf8', timeout: vshotBudgetMs(60_000), maxBuffer: 64 * 1024 * 1024 },
)
if (res.status !== 0) {
  console.error(`screengrab failed: ${res.stderr}`)
  process.exit(1)
}
const screens = (JSON.parse(res.stdout) as { screens: { atMs: number; rows: string[] }[] }).screens
const joined = screens.map(s => s.rows.join('\n')).join('\n@@@\n')

check(
  '§1 the honest plain-world sentence paints (the router speaks)',
  /opens a Session Manager surface/.test(joined) && /the Session Manager is off/.test(joined) && /in this boot \(--chat\)/.test(joined),
  '',
  'typing a Concourse-only command such as /crew in a plain-world boot must paint the sentence built in src/engine/user-input/processSlashCommand.ts (the The /name command opens a Session Manager surface line)',
)
check('§2 POISON: the headless-form refusal never paints', !/no headless form/.test(joined), '', 'the plain-world /crew must not paint the headless-form refusal: see the branch order in src/engine/user-input/processSlashCommand.ts')
const projectsDir = join(configDir, 'projects')
let transcriptBytes = ''
if (existsSync(projectsDir)) {
  for (const proj of readdirSync(projectsDir)) {
    const pd = join(projectsDir, proj)
    for (const f of readdirSync(pd)) {
      if (f.endsWith('.jsonl')) transcriptBytes += readFileSync(join(pd, f), 'utf8')
    }
  }
}
check('§3 a transcript exists (the seeded turn persisted)', transcriptBytes.includes('hello plain world'), '', 'the first typed turn was not written under projects/ in the scratch config folder: the drive never reached the first reply, read the drive file')
check(
  '§3 NO transcript byte carries the gated command or a refusal sentence',
  !transcriptBytes.includes('/crew') && !transcriptBytes.includes('no headless form') && !transcriptBytes.includes('Session Manager surface'),
  '',
  'the gated /crew line and the router reply must not be written to the transcript: see the plain-world branch in src/engine/user-input/processSlashCommand.ts',
)
const doubled = /· ready · [^\n·]+ · ready/
check('§3b the status row never repeats "· <project> · ready" twice', !doubled.test(joined), joined.split('\n').filter(r => doubled.test(r)).map(r => r.trim().slice(0, 110)).join(' | ') || 'clean', 'the status row paints the project and ready twice; the row text is printed above')
const titleRows = joined.split('\n').filter(r => /✶ VIEW/.test(r))
const statusRows = joined.split('\n').filter(r => /^ ?ready · |· thinking|· running a tool|· replying|esc interrupts/.test(r))
check('§3c no title row paints and "new session" is nowhere after the first words; the status row leads with the model and its effort while a turn runs and rests on ready · the model · the effort, the folder at its right end', titleRows.length === 0 && !/new session/.test(joined) && statusRows.length > 0 && statusRows.every(r => r.trimStart().startsWith('Opus 5.5 · ') || r.trimStart().startsWith('ready · Opus 5.5')) && statusRows.some(r => new RegExp(`^ ?ready · Opus 5\\.5 · \\S+ {2,}${basename(cwd)}(?: ⌥ \\S+)? {2}`).test(r)) && !statusRows.some(r => r.includes(`${basename(cwd)} · ready`)), [...titleRows.slice(0, 1), ...statusRows.slice(0, 1)].map(r => r.trim().slice(0, 100)).join(' | ') || 'no title or status row', 'expected no title row, no new session text, and a status row that leads with the model and effort and rests on ready, the model, the effort, then the folder; the rows seen are printed above')
const typedNeedle = /(?<![:/\w])\/crew\b/
const wireHits = api.requests.filter((r: { raw: string }) => typedNeedle.test(r.raw))
check('§4 the wire never saw /crew', wireHits.length === 0, `${wireHits.length} of ${api.requests.length}`, 'the typed /crew line reached the model request: the plain-world slash command must be answered locally in src/engine/user-input/processSlashCommand.ts, the wire evidence is printed below')
for (const hit of wireHits.slice(0, 2)) {
  const raw = (hit as { raw: string }).raw
  const idx = raw.search(typedNeedle)
  console.log(`    wire evidence: …${raw.slice(Math.max(0, idx - 220), idx + 120).replace(/\n/g, ' ')}…`)
}

removeScratch(home)
removeScratch(cwd)
console.log(failures === 0 ? '\nprove-plain-world-command-honesty: ALL LAWS HOLD' : `\nprove-plain-world-command-honesty: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
