#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'

const driver = posixCaptureDriverOrSkip('mcp-live-connect')
const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')
const VSHOT = join(REPO, 'scripts', 'ui', 'vshot.py')
const FIXTURE_SERVER = join(import.meta.dir, '_fixture-stdio-server.mjs')
const CONFIG_HOME = mkdtempSync(join(tmpdir(), 'mcp-live-home-'))

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('============================================================')
console.log(' MCP live connect — real PTY, real artifact, stdio fixture')
console.log('============================================================')

if (!existsSync(BIN)) {
  check('dist/mercury.mjs exists (build first)', false, 'run bun run build.ts to write dist/mercury.mjs, then rerun this proof')
  process.exit(1)
}

const FIX = join(tmpdir(), `mcp-live-fix-${process.pid}`)
mkdirSync(FIX, { recursive: true })
writeFileSync(join(FIX, 'README.md'), '# mcp live-connect fixture\n')

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
seedFirstRun(CONFIG_HOME, [FIX, realpathSync(FIX)])

const mcpCfgPath = join(tmpdir(), `mcp-live-cfg-${process.pid}.json`)
const clientInfoLog = join(tmpdir(), `mcp-live-clientinfo-${process.pid}.jsonl`)
writeFileSync(
  mcpCfgPath,
  JSON.stringify({
    mcpServers: {
      fixsrv: {
        type: 'stdio',
        command: process.execPath.includes('bun') ? 'node' : process.execPath,
        args: [FIXTURE_SERVER],
        env: { MCP_FIXTURE_LOG: clientInfoLog },
      },
    },
  }),
)

const SCRATCH = (name: string) => join(tmpdir(), `mcp-live-${name}-${process.pid}`)
const gridPath = join(tmpdir(), `mcp-live-grid-${process.pid}.json`)
const cfgPath = join(tmpdir(), `mcp-live-vshot-${process.pid}.json`)
writeFileSync(
  cfgPath,
  JSON.stringify({
    argv: ['node', BIN, '--only-mcp', '--mcp', mcpCfgPath],
    cwd: FIX,
    sends: [
      { atTick: 999, awaitText: 'New Session', minTick: 8, awaitSettleTicks: 4, awaitStableTicks: 3, data: '\r', mark: 'face' },
      { requireAwait: true, minTick: 5, awaitText: 'Type a prompt', awaitSettleTicks: 3, data: '/mcp\r' },
    ],
    readyText: ['fixsrv · connected'],
    stableTicks: 8,
    total: 300,
    cols: 120,
    rows: 50,
    out: gridPath,
  }),
)

const res = spawnSync(driver.python, [VSHOT, cfgPath], {
  encoding: 'utf8',
  timeout: vshotBudgetMs(180_000),
  env: {
    ...process.env,
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_CONFIG_DIR: CONFIG_HOME,
    MERCURY_DAEMON_DIR: SCRATCH('daemon'),
    MERCURY_HOME: SCRATCH('home'),
    VISUAL: '',
    EDITOR: '',
  },
})
if (res.status !== 0 && res.status !== 3) {
  check('PTY capture ran', false, 'scripts/ui/vshot.py exited with status ' + String(res.status) + ' (a timeout or crash; read its stderr): ' + (res.stderr ?? '').slice(0, 300))
  process.exit(1)
}

type Cell = { c: string }
const grid = (JSON.parse(readFileSync(gridPath, 'utf8')) as { grid: Cell[][] }).grid
const lines = grid.map(r => r.map(c => c.c).join(''))
const screen = lines.join('\n')

const inkCells = screen.replace(/\s/g, '').length
check('frame is painted (no all-blank grid)', inkCells > 400, `${inkCells} ink cells; the built dist/mercury.mjs painted nothing in the PTY, so run node dist/mercury.mjs --only-mcp by hand and read its startup error`)

const fixsrvLine = lines.find(l => l.includes('fixsrv'))
check('the /mcp panel lists the fixture server', fixsrvLine !== undefined, 'the /mcp panel (src/commands/mcp/McpPopup.tsx) shows no row for fixsrv, the server the --mcp config names; screen: ' + screen.slice(0, 1500))
check(
  'fixsrv reached CONNECTED through the owned registry path',
  /connected/.test(fixsrvLine ?? ''),
  `line: ${JSON.stringify(fixsrvLine)}; the stdio fixture scripts/mcp/_fixture-stdio-server.mjs never reached connected, so check that it starts under node and that the registry connect path does not stall`,
)
check(
  'the server is not stuck connecting/failed',
  !/connecting|failed|needs auth/i.test(fixsrvLine ?? ''),
  `line: ${JSON.stringify(fixsrvLine)}; the row shows a non-connected state, so read the state text in the /mcp panel for the reason`,
)

{
  type InitParams = { clientInfo?: { name?: string; title?: string; websiteUrl?: string } }
  const readInitParams = (): InitParams | null => {
    try {
      const raw = readFileSync(clientInfoLog, 'utf8').trim().split('\n')[0]
      return raw ? (JSON.parse(raw) as InitParams) : null
    } catch {
      return null
    }
  }
  const initParams = readInitParams()
  check('the fixture recorded the initialize params', initParams !== null, 'the fixture scripts/mcp/_fixture-stdio-server.mjs wrote no first line to its MCP_FIXTURE_LOG file, so the server was never started or never received initialize')
  check(
    "OP-4: on-wire clientInfo.name === 'mercury'",
    initParams?.clientInfo?.name === 'mercury',
    JSON.stringify(initParams?.clientInfo ?? null) + ' (the name sent on the wire is set in buildClient in src/integrations/mcp/client/protocolClient.ts)',
  )
  check("OP-4: on-wire clientInfo.title === 'Mercury'", initParams?.clientInfo?.title === 'Mercury', 'title sent on the wire: ' + String(initParams?.clientInfo?.title) + ' (set in buildClient in src/integrations/mcp/client/protocolClient.ts)')
  check(
    'OP-4: no borrowed product URL in clientInfo',
    initParams?.clientInfo?.websiteUrl === undefined,
    String(initParams?.clientInfo?.websiteUrl) + ' (remove websiteUrl from the client info built in buildClient in src/integrations/mcp/client/protocolClient.ts)',
  )
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ MCP LIVE CONNECT GREEN')
  process.exit(0)
}
console.log(` ❌ ${failures} MCP LIVE-CONNECT FAILURE(S)`)
process.exit(1)
