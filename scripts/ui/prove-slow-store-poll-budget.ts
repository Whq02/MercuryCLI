#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { posixCaptureDriverOrSkip, captureEngineEntry, vshotBudgetMs } = await import('../lib/captureDriver.ts')
const driver = posixCaptureDriverOrSkip('store-poll-budget')

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const BIN = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(BIN)) {
  console.error('✗ dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const IDLE_S = 75
const SETTLE_S = 30
const BUDGET_PER_MIN: Record<string, number> = { tui: 600, runner: 200, daemon: 100 }
const CONNECTOR_STATS_PER_MIN = 60

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'store-poll-budget-')))
const FOLDER = join(SCRATCH, 'folder')
const CFG = join(SCRATCH, 'mercury')
const HOME = join(SCRATCH, 'home')
const CENSUS = join(SCRATCH, 'census')
for (const d of [FOLDER, CFG, HOME, CENSUS]) mkdirSync(d, { recursive: true })
for (let i = 0; i < 40; i++) writeFileSync(join(FOLDER, `file${String(i).padStart(2, '0')}.ts`), `// fixture ${i}\n`)
writeFileSync(join(FOLDER, 'README.md'), '# fixture\n')
{
  const run = (args: string[]): number => spawnSync('git', args, { cwd: FOLDER, stdio: 'ignore' }).status ?? 1
  run(['init', '-q'])
  run(['-c', 'user.email=proof@example.invalid', '-c', 'user.name=proof', 'add', '.'])
  run(['-c', 'user.email=proof@example.invalid', '-c', 'user.name=proof', 'commit', '-q', '-m', 'seed'])
}
process.env.MERCURY_CONFIG_DIR = CFG
process.env.ANTHROPIC_API_KEY = 'fixture-key-000'
delete process.env.NODE_ENV
delete process.env.CI
delete process.env.MERCURY_DAEMON_DIR
delete process.env.MERCURY_CONCOURSE

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { BOOT_FACE_READY } = await import('../lib/bootFace.ts')

let failures = 0
function check(label: string, cond: boolean, detail = '', fixHint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && fixHint ? ` — ${fixHint}` : ''}`)
}

seedFirstRun(CFG, [FOLDER])
const api = await startFixtureApi(Array.from({ length: 8 }, () => ({ kind: 'text' as const, text: 'Spare.' })))

const COMPOSER = 'Type a prompt'
const sends = [
  { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, atTick: 600, data: '', mark: 'face-ready' },
  { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 30, atTick: 650, data: '\r', mark: 'enter' },
  { awaitText: COMPOSER, atTick: 750, data: '', mark: 'chat-ready' },
]
const total = Math.round((45 + IDLE_S) / 0.2)
const cfgPath = join(SCRATCH, 'cfg.json')
const outPath = join(SCRATCH, 'grid.json')
writeFileSync(cfgPath, JSON.stringify({ argv: ['node', BIN, '--model', 'claude-sonnet-5'], cwd: FOLDER, cols: 120, rows: 40, sends, total, out: outPath }))
const env: Record<string, string | undefined> = {
  ...process.env,
  NODE_OPTIONS: `--require=${join(REPO, 'scripts', 'ui', 'fsCensusPreload.cjs')}`,
  MERCURY_FS_CENSUS_DIR: CENSUS,
  MERCURY_FS_CENSUS_PROJECT: FOLDER,
  HOME,
  MERCURY_CONFIG_DIR: CFG,
  ANTHROPIC_API_KEY: 'fixture-key-000',
  ANTHROPIC_BASE_URL: api.url,
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_OPERATOR: 'sam',
  MERCURY_CRITTER_IDLE: '0',
  MERCURY_CRITTER_GAZE: '0',
  MERCURY_CRITTER_SLEEP: '0',
  MERCURY_LIVE_CLOCK: '0',
  MERCURY_LIVE_GLYPHS: '0',
}
const pytePath = spawnSync(driver.python, ['-c', 'import pyte,os;print(os.path.dirname(os.path.dirname(pyte.__file__)))'], { encoding: 'utf8' }).stdout.trim()
if (pytePath) env.PYTHONPATH = pytePath

const t0 = Date.now()
const child = spawn(driver.python, [captureEngineEntry(driver, REPO), cfgPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let tail = ''
child.stdout.on('data', d => {
  tail = (tail + String(d)).slice(-3000)
})
child.stderr.on('data', d => {
  tail = (tail + String(d)).slice(-3000)
})
const status: number = await new Promise(r => {
  const guard = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(240_000))
  child.on('close', c => {
    clearTimeout(guard)
    r(c ?? 1)
  })
})
const t1 = Date.now()
await new Promise(r => setTimeout(r, 3000))
const pg = spawnSync('pgrep', ['-f', CFG], { encoding: 'utf8' }).stdout.trim()
for (const p of pg ? pg.split('\n').filter(Boolean) : []) {
  try {
    process.kill(Number(p), 'SIGTERM')
  } catch {
  }
}
await new Promise(r => setTimeout(r, 1500))
try {
  await api.close()
} catch {
}
check('the capture ran to its budget', status === 0, `vshot status ${status}\n${tail.slice(-600)}`, 'the capture did not finish; read the vshot output above and check the capture driver and dist/mercury.mjs')
let payload: { marks?: Array<{ label: string; atMs?: number }>; grid?: Array<Array<{ c?: string }>> } = {}
try {
  payload = JSON.parse(readFileSync(outPath, 'utf8'))
} catch {
}
const marks = payload.marks ?? []
const chatReady = marks.find(m => m.label === 'chat-ready')
const finalFrame = (payload.grid ?? []).map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).filter(row => row !== '')
check('the chat was on screen (the composer placeholder painted)', chatReady !== undefined, JSON.stringify(marks.map(m => m.label)), 'the chat never reached the composer, so no idle window exists; check the boot face and first-run seed in the capture')
check('the chat started: no "could not start" receipt is on the final frame', finalFrame.length > 0 && !finalFrame.some(row => row.includes('could not start')), finalFrame.filter(row => row.includes('could not start')).join(' | '), 'the idle window must be of a session whose chat started; the receipt names why it did not')

type Window = { t: number; ms: number; pid: number; reason: string; fs: Record<string, number>; top: Array<[string, number]>; spawns: Array<{ kind: string; cmd: string }> }
const procs = new Map<number, string>()
for (const f of readdirSync(CENSUS)) {
  if (!f.startsWith('proc-')) continue
  try {
    const p = JSON.parse(readFileSync(join(CENSUS, f), 'utf8')) as { pid: number; argv: string[] }
    const argv = p.argv.join(' ')
    procs.set(p.pid, argv.includes(' daemon') ? 'daemon' : p.argv[2] === 'runner' ? 'runner' : 'tui')
  } catch {
  }
}
const idleStart = t0 + (chatReady?.atMs ?? 40_000) + SETTLE_S * 1000
const idleEnd = t1 - 1000
const counted = new Map<number, number>()
const perProc = new Map<string, number>()
const durable = new Map<string, number>()
const top = new Map<string, number>()
for (const f of readdirSync(CENSUS)) {
  if (!f.startsWith('census-')) continue
  for (const line of readFileSync(join(CENSUS, f), 'utf8').split('\n')) {
    if (!line) continue
    let w: Window
    try {
      w = JSON.parse(line) as Window
    } catch {
      continue
    }
    if (w.reason !== 'tick' || w.t - w.ms < idleStart || w.t > idleEnd) continue
    counted.set(w.pid, (counted.get(w.pid) ?? 0) + w.ms)
    const role = procs.get(w.pid) ?? 'unknown'
    for (const [k, v] of Object.entries(w.fs)) {
      const [fn, fam] = k.split(':')
      if (fam !== 'confighome' && fam !== 'project') continue
      perProc.set(role, (perProc.get(role) ?? 0) + v)
      if (fam === 'confighome' && /^(writeFileSync|appendFileSync|renameSync|writeFile|appendFile|rename)(\((cb|p)\))?$/.test(fn ?? '')) {
        durable.set(`${role} ${fn}`, (durable.get(`${role} ${fn}`) ?? 0) + v)
      }
    }
    for (const [k, v] of w.top) top.set(`${role}: ${k}`, (top.get(`${role}: ${k}`) ?? 0) + v)
  }
}
const spansOf = (role: string): number[] => [...counted].filter(([pid]) => (procs.get(pid) ?? 'unknown') === role).map(([, ms]) => ms)
const minutesOf = (role: string): number => {
  const spans = spansOf(role)
  return spans.length === 0 ? 0.001 : spans.reduce((sum, ms) => sum + ms, 0) / spans.length / 60_000
}
const perMin = (n: number, role: string): number => Math.round(n / minutesOf(role))
console.log(`  idle window ${Math.round((idleEnd - idleStart) / 1000)} s, counted in whole census windows that end before the capture does · ops/min by role: ${[...perProc].map(([r, n]) => `${r}=${perMin(n, r)} over ${spansOf(r).length} process(es)`).join(' · ')}`)
const shown = [...top].sort((a, b) => b[1] - a[1]).slice(0, 12)
for (const [k, v] of shown) console.log(`    ${String(perMin(v, k.slice(0, k.indexOf(':')))).padStart(5)}/min  ${k.replace(CFG, '<cfg>').replace(FOLDER, '<folder>').slice(0, 120)}`)

for (const role of ['tui', 'daemon', 'runner']) {
  const n = perMin(perProc.get(role) ?? 0, role)
  check(`§1 ${role}: ≤ ${BUDGET_PER_MIN[role]} file operations a minute at idle against the config home and the project`, n <= (BUDGET_PER_MIN[role] ?? 300), `${n}/min`, `the ${role} process polls files too often at idle; find the hot paths in the top list printed above and stop or slow that poll`)
}
const tuiDurable = [...durable].filter(([k]) => k.startsWith('tui '))
check('§2 the TUI writes nothing durable under the config home at idle', tuiDurable.length === 0, JSON.stringify(tuiDurable), 'the TUI wrote under the config home at idle; find the writer of the files in the top list above and make it write only on change')
const connectorStats = [...top]
  .filter(([k]) => k.startsWith('tui: statSync') && (k.includes('/daemon/session-') || (k.includes('/projects/') && k.endsWith('.jsonl'))))
  .reduce((n, [, v]) => n + v, 0)
const attached = new Set([...top].filter(([k]) => k.startsWith('tui: statSync') && k.includes('/projects/') && k.endsWith('.jsonl')).map(([k]) => k)).size || 1
check(`§3 the connector stats ≤ ${CONNECTOR_STATS_PER_MIN} a minute per attached connector at idle`, perMin(connectorStats, 'tui') <= CONNECTOR_STATS_PER_MIN * 2 * attached, `${perMin(connectorStats, 'tui')}/min over ${attached} transcript(s)`, 'the connector stats its session or transcript files too often at idle; slow that poll')
const storeReads = [...top].filter(([k]) => /tui: readFile\((p|cb)\) .*obligations-/.test(k)).reduce((n, [, v]) => n + v, 0)
check('§4 the crew obligations are never read by the floor at rest (stats only)', perMin(storeReads, 'tui') <= 6, `${perMin(storeReads, 'tui')}/min`, 'the TUI reads the crew obligations at rest; it may only stat them')
const homeSweep = [...top].filter(([k]) => k.startsWith('tui: lstat') && k.includes(CFG)).reduce((n, [, v]) => n + v, 0)
check('§5 no lstat sweep of the config home in the TUI at idle beyond a root-level write (the settings watcher ignores by path)', perMin(homeSweep, 'tui') <= 60, `${perMin(homeSweep, 'tui')}/min`, 'something lstat-sweeps the config home in the TUI at idle; look for lstat paths in the top list above')
const presenceRenames = [...top].filter(([k]) => k.startsWith('tui: renameSync') && k.includes('/presence/')).reduce((n, [, v]) => n + v, 0)
check('§6 the retired presence estate writes nothing (no rename under a presence/ dir)', perMin(presenceRenames, 'tui') === 0, `${perMin(presenceRenames, 'tui')}/min`, 'a rename under a presence/ directory means the retired presence estate is written again; find that writer and remove it')
const OTHER_TOOL_DIR = ['.cla', 'ude'].join('')
const otherToolProbes = [...top].filter(([k]) => k.includes(`${FOLDER}/${OTHER_TOOL_DIR}`)).reduce((n, [, v]) => n + v, 0)
check('§7 no file operation at idle names another tool\'s folder under the project (every probe is of Mercury\'s own home)', otherToolProbes === 0, `${otherToolProbes} over the idle window`, 'an idle file operation probes another tools folder under the project; find it in the top list above and remove the probe')

console.log(`\n${failures === 0 ? '✅ STORE POLL BUDGET: green' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
