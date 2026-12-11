#!/usr/bin/env bun
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindingDropsFor, startFixtureApi, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const FIXTURE = join(ROOT, 'scripts', 'mcp', '_fixture-connect-server.mjs')
const MODEL = 'claude-fable-5-1'
const CONNECT = 'mcp__app__connect'
const OPEN = 'mcp__app__document_open'
const HELD = 'held out of your tool list until the next compaction or /clear'
const BOUND_MS = 60_000
const WINDOW_MS = 6000
const FLOOR_MS = 1000
const CAUSE = "the server announced its new tools while the turn ran, and the turn must take its tool list again before its next request: refreshTools in src/daemon/runner/runnerTurn.ts, awaited by afterTools in src/engine/loop/turn/afterTools.ts before the round's attachments"
const PACED_CAUSE = 'a server that answers every tools/list with notifications/tools/list_changed must be read again no sooner than a floor after its last read ended: registerMcpListChanged in src/daemon/runner/boot/watchLiveMcp.ts'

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
  console.log('\nTIMEOUT — the tools-join-in-the-turn drive exceeded 240s')
  process.exit(1)
}, 240_000)
guard.unref?.()

type WireTool = { name?: string }
type Body = { system?: unknown; tools?: WireTool[]; messages?: Array<{ role?: string; content?: unknown }> }
const bodyOf = (request: CapturedRequest | undefined): Body => (typeof request?.body === 'object' && request.body !== null ? (request.body as Body) : {})
const toolsOf = (request: CapturedRequest | undefined): WireTool[] => bodyOf(request).tools ?? []
const lastUserOf = (request: CapturedRequest | undefined): string => JSON.stringify(bodyOf(request).messages?.findLast(message => message.role === 'user') ?? null)
const withoutCacheMarks = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => (key === 'cache_control' ? undefined : inner))
const j = (value: unknown): string => JSON.stringify(value)
const momentsOf = (log: string, word: string): number[] => log.split('\n').filter(line => line.startsWith(`${word} `)).map(line => Number(line.slice(word.length + 1)))

type Leg = { requests: CapturedRequest[]; outcomes: number; ledgerWritten: boolean; settled: boolean; log: string }

async function runLeg(label: string, toolSearch: string, turns: ScriptedTurn[], paced = false): Promise<Leg> {
  const scratch = scratchHome(`mcp-join-${label}-`)
  const mcpFile = join(scratch.home, 'app.mcp.json')
  const readsLog = join(scratch.home, 'reads.log')
  const readsSoFar = (): string => (existsSync(readsLog) ? readFileSync(readsLog, 'utf8') : '')
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: { app: { command: node, args: [FIXTURE], ...(paced ? { env: { MCP_FIXTURE_READS_FILE: readsLog } } : {}) } } }))
  const api = await startFixtureApi(turns, { bindingCheck: true })
  const host = hostRunner({
    dist: DIST,
    node: node!,
    cwd: scratch.cwd,
    home: scratch.home,
    env: {
      ...scratch.env,
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: 'fixture-key-000',
      MERCURY_TOOL_SEARCH: toolSearch,
      MERCURY_THINKING_BINDING: 'drop_block',
      MERCURY_MCP_TIMEOUT_MS: '15000',
      MERCURY_DESKTOP_DRIVER: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
    },
    argv: ['--model', MODEL, '--mode', 'sovereign', '--mcp', mcpFile, '--only-mcp'],
  })
  try {
    await host.initialize({ holds_asks: true }, 90_000)
    await host.prompt('Open landscape.png in the app.')
    const settled = await untilAsync(() => host.rows.some(row => row.type === 'outcome'), BOUND_MS, 50)
    if (!settled && !paced) throw new Error('the turn did not settle')
    const connectAt = momentsOf(readsSoFar(), 'connect')[0]
    if (connectAt !== undefined) await Bun.sleep(Math.max(0, connectAt + WINDOW_MS + 300 - Date.now()))
    return {
      requests: api.messageRequests().filter(request => toolsOf(request).some(tool => tool.name === CONNECT)),
      outcomes: host.rows.filter(row => row.type === 'outcome').length,
      ledgerWritten: existsSync(join(scratch.home, '.mercury', 'preserved-thinking.json')),
      settled,
      log: readsSoFar(),
    }
  } finally {
    await host.stop().catch(() => {})
    await api.close().catch(() => {})
    rmSync(scratch.home, { recursive: true, force: true })
    rmSync(scratch.cwd, { recursive: true, force: true })
  }
}

function prefixHolds(leg: Leg, label: string): void {
  const first = leg.requests[0]
  const later = leg.requests.slice(1)
  check(
    `${label}: signed thinking rides every later request, so the wire's binding check has something to judge`,
    later.length > 0 && later.every(request => j(bodyOf(request).messages).includes('"type":"thinking"')),
    'no thinking block was replayed; the binding check below would judge nothing',
  )
  check(
    `${label}: every later request carries the first one's system prompt, and the wire's binding check drops no thinking block`,
    later.length > 0 && later.every(request => withoutCacheMarks(bodyOf(request).system) === withoutCacheMarks(bodyOf(first).system) && bindingDropsFor(request.body).length === 0),
    `drops: ${j(later.map(request => bindingDropsFor(request.body)))}`,
  )
  check(`${label}: the prefix ledger recorded no rewrite of sent history (no preserved-thinking ledger in the session's home)`, !leg.ledgerWritten, 'Mercury recorded a rewrite or a dropped thinking block')
}

const CONNECT_THEN_OPEN: ScriptedTurn[] = [
  { kind: 'tool_use', name: CONNECT, input: {}, preText: 'Connecting to the app.', thinking: 'connect first, then open the picture', model: MODEL },
  { kind: 'tool_use', name: 'ToolSearch', input: { query: `select:${OPEN}` }, thinking: 'load the document tool the connect brought', model: MODEL },
  { kind: 'tool_use', name: OPEN, input: { path: 'landscape.png' }, thinking: 'open the picture', model: MODEL },
  { kind: 'text', text: 'Opened landscape.png.', thinking: 'done in one turn', model: MODEL },
]

try {
  const [defers, holds, read] = await Promise.all([
    runLeg('defers', '1', CONNECT_THEN_OPEN),
    runLeg('holds', '0', [
      { kind: 'tool_use', name: CONNECT, input: {}, preText: 'Connecting to the app.', thinking: 'connect first', model: MODEL },
      { kind: 'text', text: 'The document tools are held until /clear or the next compaction.', thinking: 'tell the person', model: MODEL },
    ]),
    runLeg('paced', '1', CONNECT_THEN_OPEN, true),
  ])
  section('§1 A route that defers: the first request connects, then loads and calls the new tool in the same turn')
  const [, afterConnect, afterSearch, afterOpen] = defers.requests
  check('defers: one turn, four requests to the model, one outcome', defers.requests.length === 4 && defers.outcomes === 1, `requests ${defers.requests.length}, outcomes ${defers.outcomes}`)
  check(
    `defers: the request after connect offers ${OPEN} and announces it after the call's result`,
    toolsOf(afterConnect).some(tool => tool.name === OPEN) && lastUserOf(afterConnect).includes(OPEN),
    `${CAUSE}. Offered: ${j(toolsOf(afterConnect).map(tool => tool.name))}`,
  )
  check(
    `defers: ToolSearch loaded ${OPEN} in that turn`,
    lastUserOf(afterSearch).includes('tool_reference') && lastUserOf(afterSearch).includes(OPEN) && !lastUserOf(afterSearch).includes('Nothing was loaded'),
    `${CAUSE}. ToolSearch answered: ${lastUserOf(afterSearch).slice(0, 400)}`,
  )
  check(`defers: ${OPEN} ran in that turn`, lastUserOf(afterOpen).includes('opened landscape.png'), `${CAUSE}. The call's result: ${lastUserOf(afterOpen).slice(0, 400)}`)
  prefixHolds(defers, 'defers')

  section('§2 A route that cannot defer (tool search off): the tools the call brings are held, and the model hears so in that turn')
  const [beforeConnect, heldAfterConnect] = holds.requests
  check('holds: one turn, two requests to the model, one outcome', holds.requests.length === 2 && holds.outcomes === 1, `requests ${holds.requests.length}, outcomes ${holds.outcomes}`)
  check(
    `holds: the request after connect tells the model that ${OPEN} is held, and what brings it in`,
    lastUserOf(heldAfterConnect).includes(HELD) && lastUserOf(heldAfterConnect).includes(OPEN),
    `${CAUSE}. The request after connect said: ${lastUserOf(heldAfterConnect).slice(0, 400)}`,
  )
  check(
    'holds: the tool list on the wire is the first request\'s',
    beforeConnect !== undefined && withoutCacheMarks(toolsOf(heldAfterConnect)) === withoutCacheMarks(toolsOf(beforeConnect)) && !toolsOf(heldAfterConnect).some(tool => tool.name === OPEN),
    `before: ${j(toolsOf(beforeConnect).map(tool => tool.name))}; after: ${j(toolsOf(heldAfterConnect).map(tool => tool.name))}`,
  )
  prefixHolds(holds, 'holds')

  section(`§3 A stand-in server announces a change on every tools/list: Mercury reads it again at most once a second, and its tools still join the turn`)
  const { settled, requests, outcomes, log } = read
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
    `${PACED_CAUSE}. It read them ${reads.length} times`,
  )
  check(
    `each of those reads began at least ${FLOOR_MS} ms after the one before`,
    gaps.every(gap => gap >= FLOOR_MS - 10),
    `${PACED_CAUSE}. The shortest gap was ${gaps.reduce((shortest, gap) => Math.min(shortest, gap), Number.POSITIVE_INFINITY)} ms; the first gaps: ${JSON.stringify(gaps.slice(0, 12))}`,
  )
} catch (error) {
  check('the drive ran to completion', false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'tools-join-in-the-turn-drive: GREEN' : `tools-join-in-the-turn-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
