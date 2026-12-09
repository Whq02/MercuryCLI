import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist, builtRun } from '../lib/builtProduct.ts'
import { posixCaptureOrNoteSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

let failures = 0
const check = (ok: boolean, label: string, detail = ''): void => {
  console.log(`${ok ? '✓' : '✗'} ${label}`)
  if (!ok) {
    failures++
    console.log(`  ${detail ? `${detail} — ` : ''}change collectReadiness in src/platform/health/readiness.ts so this row reads as the label says`)
  }
}

interface Rec {
  id: string
  kind: string
  label: string
  state: string
  detail: string
  remedy?: string
  source: string
  lastCheckedAt: number
}

const VOCAB = new Set(['ready', 'starting', 'configured', 'degraded', 'unavailable', 'disabled', 'failed', 'stale'])
const scratch = mkdtempSync(join(tmpdir(), 'readiness-'))

async function healthOf(home: string): Promise<{ status: number | null; records: Rec[]; stderr: string }> {
  const ran = await builtRun(['health', '--json'], { env: { MERCURY_CONFIG_DIR: home, ANTHROPIC_API_KEY: 'fixture-anthropic-key' }, timeoutMs: 90_000 })
  let records: Rec[] = []
  try {
    records = (JSON.parse(ran.stdout) as { readiness?: Rec[] }).readiness ?? []
  } catch {
    records = []
  }
  return { status: ran.status, records, stderr: ran.stderr }
}

type Grid = Array<Array<{ c: string }>>
const textOf = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')

function capabilityCenter(python: string): { marks: Map<string, string>; log: string } {
  const root = join(scratch, 'center')
  const home = join(root, 'home')
  const work = join(root, 'work')
  mkdirSync(work, { recursive: true })
  seedFirstRun(home, [work])
  const config = JSON.parse(readFileSync(join(home, '.mercury.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ ...config, mcpServers: { 'probe-server': { command: 'true', args: [] } } }))
  const out = join(root, 'grid.json')
  const filter = (words: string, mark: string) => [
    { afterPrevTicks: 3, data: '/' },
    { afterPrevTicks: 3, data: words },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: `/ ${words} · esc clears`, awaitSettleTicks: 3, data: '\u001b', mark },
  ]
  writeFileSync(
    join(root, 'capture.json'),
    JSON.stringify({
      cols: 120,
      rows: 40,
      total: 400,
      argv: ['node', builtDist()],
      out,
      cwd: work,
      sends: [
        { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
        { requireAwait: true, awaitText: '? for shortcuts', minTick: 5, awaitSettleTicks: 5, data: '/capabilities' },
        { afterPrevTicks: 3, data: '\r' },
        { requireAwait: true, awaitText: 'capability center', awaitSettleTicks: 3, data: '' },
        ...filter('MERCURY_', 'registry'),
        ...filter('MERCURY_REFS', 'refs'),
        ...filter('MERCURY_LSP_WEB', 'default-on'),
        ...filter('probe-server', 'mcp'),
      ],
      readyText: 'capability center',
      readySettleTicks: 3,
    }),
  )
  const ran = spawnSync(python, ['scripts/ui/vshot.py', join(root, 'capture.json')], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_REFS: '0',
      ANTHROPIC_API_KEY: 'fixture-key-000',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
      ...(process.env.MERCURY_VSHOT_BUDGET_SCALE ? { MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE } : {}),
    },
    encoding: 'utf8',
    timeout: vshotBudgetMs(180_000),
  })
  reapDaemonFoldersSync([root])
  const payload = (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}) as { marks?: Array<{ label: string; grid: Grid }> }
  return { marks: new Map((payload.marks ?? []).map(mark => [mark.label, textOf(mark.grid)])), log: `exit ${ran.status}: ${`${ran.stdout ?? ''}${ran.stderr ?? ''}`.slice(-600)}` }
}

try {
  const home = join(scratch, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ mcpServers: { 'probe-server': { command: 'true' } } }))
  const corruptHome = join(scratch, 'corrupt-extensions')
  mkdirSync(join(corruptHome, 'extensions'), { recursive: true })
  writeFileSync(join(corruptHome, '.mercury.json'), JSON.stringify({}))
  writeFileSync(join(corruptHome, 'extensions', 'installed.json'), '{ not json')
  const [base, corrupt] = await Promise.all([healthOf(home), healthOf(corruptHome)])

  check(base.status === 0, `health --json exits 0 with a credential present (${base.status})`, base.stderr.slice(-300))
  const probeRow = base.records.find(r => r.id === 'mcp:probe-server')
  check(!!probeRow, 'configured MCP server has a readiness row')
  check(probeRow?.state === 'configured', `config-only server reads configured (got ${probeRow?.state})`)
  check(/no connection in this process/.test(probeRow?.detail ?? ''), 'detail says no current-process connection')
  check(!base.records.some(r => r.kind === 'mcp' && (r.state === 'ready' || r.state === 'live')), 'NO config-only MCP row ever reads ready/live')
  const search = base.records.find(r => r.id === 'tool:search')
  check(!!search && (search.state === 'ready' || search.state === 'unavailable'), 'tool:search present with a probed state')
  check(/probe/.test(search?.source ?? ''), 'search source names the live probe')
  check(base.records.length > 0 && base.records.every(r => VOCAB.has(r.state)), 'every state is in the shared vocabulary', JSON.stringify(base.records.filter(r => !VOCAB.has(r.state)).slice(0, 3)))
  check(base.records.every(r => r.id && r.kind && r.label && r.detail && r.source && typeof r.lastCheckedAt === 'number'), 'every record carries id/kind/label/detail/source/lastCheckedAt')

  check(corrupt.records.length > 0, 'corrupt installed.json: the report still builds (no crash)', `exit ${corrupt.status} ${corrupt.stderr.slice(-300)}`)
  const ext = corrupt.records.find(r => r.id === 'extension:health')
  check(!!ext && (ext.state === 'unavailable' || ext.state === 'disabled'), `extensions degrade alone (got ${ext?.state ?? 'no row'})`)
  check(corrupt.records.some(r => r.id === 'tool:search'), 'other sections stay collected (search row unaffected)')

  const captureDriver = posixCaptureOrNoteSkip('readiness (capability center)')
  if (captureDriver !== null) {
    const center = capabilityCenter(captureDriver.python)
    const rowsOf = (text: string): number => Number(/capability center · (\d+) row\(s\)/.exec(text)?.[1] ?? 0)
    const rowOf = (text: string, label: string): string => text.split('\n').find(line => new RegExp(`[●○◌◐◑✕—↻] ${label}\\s`).test(line)) ?? ''
    const registry = center.marks.get('registry') ?? ''
    check(rowsOf(registry) >= 150, `the capability center's environment section carries the registry (${rowsOf(registry)} rows ≥ 150 — no caps)`, center.log)
    const refs = rowOf(center.marks.get('refs') ?? '', 'MERCURY_REFS')
    check(/○ MERCURY_REFS\s+off — /.test(refs), `a default-on gate set to 0 reads disabled, with the off contract (${refs.trim()})`, center.log)
    const web = rowOf(center.marks.get('default-on') ?? '', 'MERCURY_LSP_WEB')
    check(/● MERCURY_LSP_WEB\s+on \(default\)/.test(web), `an unset default-on gate reads ready (${web.trim()})`, center.log)
    const mcp = rowOf(center.marks.get('mcp') ?? '', 'probe-server')
    check(/◌ probe-server\s+configured — no connection in this proce/.test(mcp), `the capability center of the cockpit calls a configured MCP server configured, never ready (${mcp.trim()})`, center.log)
  }
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '✅ readiness truth GREEN' : `❌ readiness truth RED (${failures})`)
process.exit(failures === 0 ? 0 : 1)
