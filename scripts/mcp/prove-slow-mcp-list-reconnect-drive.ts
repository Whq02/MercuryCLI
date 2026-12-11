#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('mcp-list-reconnect-drive')
const REPO = join(import.meta.dir, '..', '..')
const DIST = join(REPO, 'dist', 'mercury.mjs')
const VSHOT = join(REPO, 'scripts', 'ui', 'vshot.py')
const FIXTURE_SERVER = join(import.meta.dir, '_fixture-stdio-server.mjs')
const CAUSE = 'a reconnect chosen in the /mcp list must close the list with the line /mcp reconnect prints, so what the person types next reaches the composer: run in src/commands/mcp/McpPopup.tsx and MCPSettings in src/screen/mcp/MCPSettings.tsx'
const TYPED = 'after the reconnect'
const HINT = 'esc or click outside closes'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 1200)}` : ''}`)
}

if (!existsSync(DIST)) {
  check('dist/mercury.mjs exists', false, 'run bun run build.ts, then run this drive again')
  process.exit(1)
}

const node = nodeBinPath()
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-list-reconnect-')))
const home = join(scratch, 'home')
const cwd = join(scratch, 'project')
const spawns = join(scratch, 'spawns.log')
const servers = join(scratch, 'mcp.json')
const vshotConfig = join(scratch, 'vshot.json')
const out = join(scratch, 'grid.json')
mkdirSync(cwd, { recursive: true })
writeFileSync(servers, JSON.stringify({ mcpServers: { fixsrv: { type: 'stdio', command: node, args: [FIXTURE_SERVER], env: { MCP_FIXTURE_SPAWN_LOG: spawns } } } }))
const api = await startFixtureApi([{ kind: 'text', text: 'Answered after the reconnect.' }])

type Mark = { label: string; grid: Array<Array<{ c: string }>> }
let marks: Mark[] = []
try {
  process.env.ANTHROPIC_API_KEY = FIXTURE_API_KEY
  seedFirstRun(home, [cwd])
  const down = { afterPrevTicks: 2, data: '\x1b[B' }
  writeFileSync(vshotConfig, JSON.stringify({
    argv: [node, DIST, '--only-mcp', '--mcp', servers],
    cwd,
    cols: 110,
    rows: 40,
    total: 450,
    out,
    sends: [
      { atTick: 60, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { requireAwait: true, awaitText: 'Type a prompt', minTick: 5, awaitSettleTicks: 3, data: '/mcp\r' },
      { requireAwait: true, awaitText: 'fixsrv · connected', awaitSettleTicks: 3, mark: 'list', data: '\r' },
      { requireAwait: true, awaitText: 'reconnect', awaitSettleTicks: 2, data: '\x1b[B' },
      down,
      down,
      { afterPrevTicks: 3, mark: 'chosen', data: '\r' },
      { afterPrevTicks: 25, mark: 'after-reconnect', data: TYPED },
      { afterPrevTicks: 5, mark: 'typed', data: '\r' },
      { afterPrevTicks: 30, mark: 'end', data: '' },
    ],
  }))
  const capture = spawn(driver.python, [VSHOT, vshotConfig], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      HOME: home,
      PATH: `/usr/bin:/bin`,
      TERM: 'xterm-256color',
      TMPDIR: scratch,
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(scratch, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      ANTHROPIC_API_KEY: FIXTURE_API_KEY,
      ANTHROPIC_BASE_URL: api.url,
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_TURN_RECEIPT: '0',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
    },
  })
  let stderr = ''
  capture.stderr.on('data', chunk => { stderr += String(chunk) })
  const wall = setTimeout(() => capture.kill('SIGKILL'), vshotBudgetMs(150_000))
  const status = await new Promise<number | null>(done => capture.on('close', code => done(code)))
  clearTimeout(wall)
  if (status !== 0 && status !== 3) check('the window ran under scripts/ui/vshot.py', false, `vshot exited ${status}: ${stderr.slice(-600)}`)
  if (existsSync(out)) marks = (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Mark[] }).marks ?? []
} finally {
  await api.close().catch(() => {})
}

const screenAt = (label: string): string => marks.find(mark => mark.label === label)?.grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n') ?? ''
const telling = (screen: string): string => screen.split('\n').filter(line => /›|reconnect|connected|❯|esc or click/.test(line)).map(line => line.replace(/[│╭╮╰╯─]/g, '').trim()).join(' / ')
const starts = (): number => (existsSync(spawns) ? readFileSync(spawns, 'utf8').split('\n').filter(Boolean).length : 0)

console.log('\n§ /mcp, the fixture server, reconnect chosen in the list')
const chosen = screenAt('chosen')
check('the list opened on the fixture server, and its reconnect row was chosen', /› fixsrv · connected/.test(screenAt('list')) && /›\s+reconnect/.test(chosen), `the list when it opened: ${telling(screenAt('list'))}; when Enter was pressed: ${telling(chosen)}`)
const after = screenAt('after-reconnect')
check('after the reconnect the list is closed and the line "fixsrv connected" is shown', !after.includes(HINT) && after.includes('fixsrv connected'), `${CAUSE}. 5 s after the reconnect the screen read: ${telling(after)}`)

console.log('\n§ What the person types next')
const typed = screenAt('typed')
check(`the words typed next ("${TYPED}") are in the composer`, typed.includes(TYPED) && !typed.includes(HINT), `${CAUSE}. After typing, the screen read: ${telling(typed)}`)
const asked = api.requests.some(request => request.raw.includes(TYPED))
check('their Enter sends them to the model', asked, `${CAUSE}. The fixture API received ${api.requests.length} request(s), none with "${TYPED}"`)
check(`the server was started twice, at the start and by the one reconnect (started ${starts()} times)`, starts() === 2, `${CAUSE}. The Enter after the typed words reached the list and reconnected again`)

removeScratch(scratch)
console.log(`\n${failures === 0 ? '✅ mcp-list-reconnect PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
