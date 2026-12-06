#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { vshotBudgetMs } from '../lib/captureDriver.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(BIN)) {
  console.error('✗ dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

let failures = 0
function check(label: string, cond: boolean, detail = '', failHint = ''): void {
  if (!cond) failures++
  const shownDetail = !cond && failHint ? (detail ? `${detail} — ${failHint}` : failHint) : detail
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shownDetail ? ` — ${shownDetail}` : ''}`)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'mercury-health-mcp-row-')))
const HOME = join(SCRATCH, 'home')
const CWD = join(SCRATCH, 'project')
mkdirSync(HOME, { recursive: true })
mkdirSync(CWD, { recursive: true })
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_RENDER_CWD = CWD
delete process.env.NODE_ENV
delete process.env.CI

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
seedFirstRun(HOME, [CWD])
const cfgPath = join(HOME, '.mercury.json')
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
cfg['mcpServers'] = { 'fixture-echo': { type: 'stdio', command: 'node', args: ['-e', 'setInterval(() => {}, 1000000)'] } }
writeFileSync(cfgPath, JSON.stringify(cfg))

type Row = { id?: string; label?: string; evidence?: string }
function mcpRowOf(jsonText: string): Row | undefined {
  let found: Row | undefined
  const walk = (o: unknown): void => {
    if (found) return
    if (Array.isArray(o)) {
      for (const v of o) walk(v)
      return
    }
    if (o && typeof o === 'object') {
      const r = o as Row
      if (r.id === 'mcp' || r.label === 'MCP policy') {
        found = r
        return
      }
      for (const v of Object.values(o)) walk(v)
    }
  }
  try {
    walk(JSON.parse(jsonText))
  } catch {
    return undefined
  }
  return found
}
function healthJson(bin: string): { text: string; status: number | null } {
  const res = spawnSync('node', [bin, 'health', '--json'], {
    cwd: CWD,
    encoding: 'utf8',
    timeout: vshotBudgetMs(120_000),
    env: { ...process.env, MERCURY_CONFIG_DIR: HOME, MERCURY_HOME: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { text: res.stdout ?? '', status: res.status }
}

try {
  console.log('J health --json names the fixture server on the mcp row')
  const j = healthJson(BIN)
  const row = mcpRowOf(j.text)
  check('health --json produces the record (0/3 by verdict — FC-044) and carries the mcp row', (j.status === 0 || j.status === 3) && row !== undefined, `status=${String(j.status)}`, 'run node dist/mercury.mjs health --json in a project with an mcpServers entry; the mcp row is built by mcpCheck in src/platform/health/sections/runtime/services.ts, and an exit other than 0 or 3 or a missing row id mcp means the health command or that check broke')
  check('the row names the server with its state', typeof row?.evidence === 'string' && /\bfixture-echo \((configured|starting|failed|ready|needs-auth|disabled)\)/.test(row.evidence), row?.evidence?.slice(0, 120) ?? '', 'the evidence must list the configured fixture-echo server as name (state); fix the serverList line of mcpCheck in src/platform/health/sections/runtime/services.ts')
  check('no evidence anywhere reads [object Object]', !j.text.includes('[object Object]'), 'an object was interpolated into an evidence string; find [object Object] in the health --json output and fix the check that built that row (the mcp row is mcpCheck in src/platform/health/sections/runtime/services.ts)')
} finally {
  rmSync(SCRATCH, { recursive: true, force: true })
}

console.log(failures === 0 ? 'HEALTH MCP ROW LAWS HOLD' : `${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
