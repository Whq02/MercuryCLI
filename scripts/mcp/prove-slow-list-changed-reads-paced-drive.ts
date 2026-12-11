#!/usr/bin/env bun
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFixtureApi, type CapturedRequest } from '../lib/fixtureApi.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const FIXTURE = join(ROOT, 'scripts', 'mcp', '_fixture-announcing-server.mjs')
const MODEL = 'claude-fable-5-1'
const CONNECT = 'mcp__app__connect'
const OPEN = 'mcp__app__document_open'
const WINDOW_MS = 6000
const FLOOR_MS = 1000
const BOUND_MS = 60_000
const CAUSE = 'a server that answers every tools/list with notifications/tools/list_changed must be read again no sooner than a floor after its last read ended: registerMcpListChanged in src/daemon/runner/boot/watchLiveMcp.ts'

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}

if (!existsSync(DIST)) {
  console.log(`no bundle at ${DIST} — build first`)
  process.exit(1)
}
const node = Bun.which('node')
if (node === null) {
  console.log('no node binary on PATH')
  process.exit(1)
}

const guard = setTimeout(() => {
  console.log('\nTIMEOUT — the list-changed-reads-paced drive exceeded 180s')
  process.exit(1)
}, 180_000)
guard.unref?.()

type Body = { tools?: Array<{ name?: string }>; messages?: Array<{ role?: string; content?: unknown }> }
const bodyOf = (request: CapturedRequest | undefined): Body => (typeof request?.body === 'object' && request.body !== null ? (request.body as Body) : {})
const offersConnect = (request: CapturedRequest): boolean => (bodyOf(request).tools ?? []).some(tool => tool.name === CONNECT)
const lastUserOf = (request: CapturedRequest | undefined): string => JSON.stringify(bodyOf(request).messages?.findLast(message => message.role === 'user') ?? null)
const momentsOf = (log: string, word: string): number[] => log.split('\n').filter(line => line.startsWith(`${word} `)).map(line => Number(line.slice(word.length + 1)))

try {
  section(`§ A stand-in server announces a change on every tools/list: Mercury reads it again at most once a second, and its tools still join the turn`)
  const scratch = scratchHome('mcp-paced-')
  const readsLog = join(scratch.home, 'reads.log')
  const mcpFile = join(scratch.home, 'app.mcp.json')
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: { app: { command: node, args: [FIXTURE], env: { MCP_FIXTURE_READS_FILE: readsLog } } } }))
  const api = await startFixtureApi(
    [
      { kind: 'tool_use', name: CONNECT, input: {}, preText: 'Connecting to the app.', thinking: 'connect first, then open the picture', model: MODEL },
      { kind: 'tool_use', name: 'ToolSearch', input: { query: `select:${OPEN}` }, thinking: 'load the document tool the connect brought', model: MODEL },
      { kind: 'tool_use', name: OPEN, input: { path: 'landscape.png' }, thinking: 'open the picture', model: MODEL },
      { kind: 'text', text: 'Opened landscape.png.', thinking: 'done in one turn', model: MODEL },
    ],
    { bindingCheck: true },
  )
  const host = hostRunner({
    dist: DIST,
    node,
    cwd: scratch.cwd,
    home: scratch.home,
    env: {
      ...scratch.env,
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: 'fixture-key-000',
      MERCURY_TOOL_SEARCH: '1',
      MERCURY_THINKING_BINDING: 'drop_block',
      MERCURY_MCP_TIMEOUT_MS: '15000',
      MERCURY_DESKTOP_DRIVER: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
    },
    argv: ['--model', MODEL, '--mode', 'sovereign', '--mcp', mcpFile, '--only-mcp'],
  })
  let settled = false
  let outcomes = 0
  let requests: CapturedRequest[] = []
  try {
    await host.initialize({ holds_asks: true }, 90_000)
    await host.prompt('Open landscape.png in the app.')
    settled = await untilAsync(() => host.rows.some(row => row.type === 'outcome'), BOUND_MS, 50)
    const connectAt = momentsOf(existsSync(readsLog) ? readFileSync(readsLog, 'utf8') : '', 'connect')[0]
    if (connectAt !== undefined) await Bun.sleep(Math.max(0, connectAt + WINDOW_MS + 300 - Date.now()))
    outcomes = host.rows.filter(row => row.type === 'outcome').length
    requests = api.messageRequests().filter(offersConnect)
  } finally {
    await host.stop().catch(() => {})
    await api.close().catch(() => {})
  }
  const log = existsSync(readsLog) ? readFileSync(readsLog, 'utf8') : ''
  rmSync(scratch.home, { recursive: true, force: true })
  rmSync(scratch.cwd, { recursive: true, force: true })

  const connectAt = momentsOf(log, 'connect')[0]
  const reads = connectAt === undefined ? [] : momentsOf(log, 'list').filter(at => at >= connectAt && at <= connectAt + WINDOW_MS)
  const gaps = reads.slice(1).map((at, i) => at - reads[i]!)
  const ceiling = WINDOW_MS / FLOOR_MS + 1

  check('the turn ran: four requests to the model, one outcome', settled && requests.length === 4 && outcomes === 1, `settled ${settled}, requests ${requests.length}, outcomes ${outcomes}`)
  check(`${OPEN}, which connect brought, ran in that turn`, lastUserOf(requests[3]).includes('opened landscape.png'), `the call's result: ${lastUserOf(requests[3]).slice(0, 400)}`)
  check('the stand-in announced on every read, and Mercury read it again after connect (at least twice)', reads.length >= 2, `reads after connect: ${reads.length}; the log began ${JSON.stringify(log.slice(0, 200))}`)
  check(
    `in the ${WINDOW_MS / 1000} s after connect, Mercury read the stand-in's tools at most ${ceiling} times`,
    reads.length <= ceiling,
    `${CAUSE}. It read them ${reads.length} times`,
  )
  check(
    `each of those reads began at least ${FLOOR_MS} ms after the one before`,
    gaps.every(gap => gap >= FLOOR_MS - 10),
    `${CAUSE}. The shortest gap was ${gaps.reduce((shortest, gap) => Math.min(shortest, gap), Number.POSITIVE_INFINITY)} ms; the first gaps: ${JSON.stringify(gaps.slice(0, 12))}`,
  )
} catch (error) {
  check('the drive ran to completion', false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'list-changed-reads-paced-drive: GREEN' : `list-changed-reads-paced-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
