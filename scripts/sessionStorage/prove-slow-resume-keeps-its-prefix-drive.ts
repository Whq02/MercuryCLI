#!/usr/bin/env bun
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindingDropsFor, startFixtureApi, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const MODEL = 'claude-fable-5-1'
const NOTE = 'The prior session left this note for the next one.'
const BOUND_MS = 60_000
const CAUSE = 'a runner that takes a session after a restart must rebuild its system prompt from the recorded bound_prefix sections, and that record hangs off the conversation chain when a reply made several calls: notesUnderOf in src/sessions/transcripts/rowGraph.ts carries the persisted attachments that hang off the chain'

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
  console.log('\nTIMEOUT — the resume-keeps-its-prefix drive exceeded 180s')
  process.exit(1)
}, 180_000)
guard.unref?.()

type Body = { system?: unknown; tools?: unknown; messages?: unknown[] }
const bodyOf = (request: CapturedRequest | undefined): Body => (typeof request?.body === 'object' && request.body !== null ? (request.body as Body) : {})
const withoutCacheMarks = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => (key === 'cache_control' ? undefined : inner))
const systemText = (request: CapturedRequest | undefined): string => JSON.stringify(bodyOf(request).system ?? '')
const noteTagOf = (request: CapturedRequest | undefined): string => /\[handoff note · [^\]]*\]/.exec(systemText(request))?.[0] ?? '(no handoff note in the system prompt)'

const scratch = scratchHome('resume-prefix-')

type Row = { recordId?: string; parentId?: string | null; payload?: { kind?: string; attachmentType?: string } }
const transcriptOf = (sessionId: string | undefined): Row[] => {
  const projects = join(scratch.home, '.mercury', 'projects')
  const file = readdirSync(projects).map(key => join(projects, key, `${sessionId}.jsonl`)).find(existsSync)
  return file === undefined ? [] : readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Row)
}
const boundRecordsOf = (rows: Row[]): Row[] => rows.filter(row => row.payload?.kind === 'attachment' && row.payload.attachmentType === 'bound_prefix')
const chainOf = (rows: Row[]): Set<string> => {
  const byId = new Map(rows.map(row => [row.recordId, row]))
  const chain = new Set<string>()
  let at = rows.findLast(row => row.payload?.kind === 'input' || row.payload?.kind === 'output')
  while (at?.recordId !== undefined && !chain.has(at.recordId)) {
    chain.add(at.recordId)
    at = at.parentId ? byId.get(at.parentId) : undefined
  }
  return chain
}

async function runnerTurn(prompt: string, turns: ScriptedTurn[], opts: { claim?: string; settle?: boolean } = {}): Promise<{ requests: CapturedRequest[]; sessionId: string | undefined; settled: boolean }> {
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
      MERCURY_THINKING_BINDING: 'drop_block',
      MERCURY_DESKTOP_DRIVER: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      ...(opts.claim !== undefined ? { MERCURY_CONCOURSE_WORKER: '1' } : {}),
    },
    argv: ['--model', MODEL, '--mode', 'sovereign'],
  })
  const asked = (): CapturedRequest[] => api.messageRequests().filter(request => JSON.stringify(request.body).includes(prompt))
  try {
    await host.initialize({ holds_asks: true }, 90_000)
    if (opts.claim !== undefined) await host.request('session/claim', { session_id: opts.claim, resume: true }, 60_000)
    await host.prompt(prompt)
    if (opts.settle === false) await untilAsync(() => asked().length > 0, BOUND_MS, 50)
    else await untilAsync(() => host.rows.some(row => row.type === 'outcome'), BOUND_MS, 50)
    const settled = host.rows.some(row => row.type === 'outcome')
    const sessionId = (host.rows.find(row => row.type === 'session') as { session_id?: string } | undefined)?.session_id
    return { requests: asked(), sessionId, settled }
  } finally {
    await host.stop().catch(() => {})
    await api.close().catch(() => {})
  }
}

try {
  section('§ A session whose first reply made two calls; its runner is replaced as a restarted daemon replaces it, and the next request keeps the prefix and its thinking')
  const prior = await runnerTurn('The prior session asks one thing.', [{ kind: 'text', text: 'The prior session answered.', thinking: 'the prior session thinks', model: MODEL }])
  const ledger = readdirSync(join(scratch.home, '.mercury', 'projects'))
    .map(key => join(scratch.home, '.mercury', 'projects', key, 'lineage', 'ledger.jsonl'))
    .find(existsSync)
  if (ledger === undefined || prior.sessionId === undefined) throw new Error('the prior session left no lineage ledger')
  const entry = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { sessionId?: string }).filter(row => row.sessionId === prior.sessionId).at(-1)
  const now = new Date().toISOString()
  appendFileSync(ledger, `${JSON.stringify({ ...entry, endedAt: now, outcome: 'closed', handoff: { text: NOTE, at: now } })}\n`)

  writeFileSync(join(scratch.cwd, 'notes.txt'), 'the first note\n')
  writeFileSync(join(scratch.cwd, 'more.txt'), 'the second note\n')
  const before = await runnerTurn('Read both notes.', [
    { kind: 'stream', blocks: [{ type: 'thinking', deltas: ['read both notes at once'] }], gapMs: 5, model: MODEL, tools: [{ name: 'Read', input: { file_path: join(scratch.cwd, 'notes.txt') } }, { name: 'Read', input: { file_path: join(scratch.cwd, 'more.txt') } }] },
    { kind: 'text', text: 'Both notes are read.', thinking: 'both notes are read', model: MODEL },
  ])
  const written = transcriptOf(before.sessionId)
  const records = boundRecordsOf(written)
  const chain = chainOf(written)
  await Bun.sleep(2500)
  const after = before.sessionId === undefined ? null : await runnerTurn('Now say what the notes held.', [{ kind: 'text', text: 'They held two lines.', thinking: 'recall the two notes', model: MODEL }], { claim: before.sessionId })

  const last = before.requests.at(-1)
  const next = after?.requests[0]
  check('the first runner ran the turn: two calls in one reply, then its answer', before.settled && before.requests.length === 2, `settled ${before.settled}, requests ${before.requests.length}`)
  check(`the system prompt carries the prior session's note in its Lineage section`, systemText(last).includes('# Lineage') && systemText(last).includes(NOTE), noteTagOf(last))
  check(
    'the transcript the first runner left holds its bound_prefix record off the conversation chain, the shape a transcript written before this change has',
    records.length === 1 && !chain.has(records[0]!.recordId ?? ''),
    `bound_prefix records ${records.length}, on the chain ${records.filter(row => chain.has(row.recordId ?? '')).length}`,
  )
  check('the runner that took the session after the restart claimed it and ran its turn', after !== null && after.settled && after.sessionId === before.sessionId && next !== undefined, `settled ${after?.settled}, session ${after?.sessionId} against ${before.sessionId}`)
  check(
    'its first request carries the system prompt with the same bytes as the last request before the restart',
    withoutCacheMarks(bodyOf(next).system) === withoutCacheMarks(bodyOf(last).system),
    `${CAUSE}. The note's tag before the restart: ${noteTagOf(last)} · after: ${noteTagOf(next)}`,
  )
  check(
    'its tools and every message the last request carried come again with the same bytes, so the whole prefix can be read from cache',
    withoutCacheMarks(bodyOf(next).tools) === withoutCacheMarks(bodyOf(last).tools) &&
      withoutCacheMarks(bodyOf(next).messages?.slice(0, bodyOf(last).messages?.length ?? 0)) === withoutCacheMarks(bodyOf(last).messages),
    CAUSE,
  )
  check('the API drops no thinking block of that request (no prefix_binding_mismatch)', next !== undefined && bindingDropsFor(next.body).length === 0, `${CAUSE}. Dropped: ${JSON.stringify(next === undefined ? null : bindingDropsFor(next.body))}`)
  const kept = join(scratch.home, '.mercury', 'preserved-thinking.json')
  const keptFor = (sessionId: string | undefined): string | null => {
    if (!existsSync(kept)) return null
    const text = readFileSync(kept, 'utf8')
    return (JSON.parse(text) as { session?: { id?: string } }).session?.id === sessionId ? text.slice(0, 400) : null
  }
  check('Mercury records no dropped thinking for the session', keptFor(before.sessionId) === null, `${CAUSE}. preserved-thinking.json: ${keptFor(before.sessionId)}`)

  section('§ A session whose runner went before any reply settled: no bound_prefix record exists, so the next runner composes the system prompt afresh, and nothing was bound')
  const unsettled = await runnerTurn('Start a long answer.', [{ kind: 'hang', deltas: ['Starting'] }], { settle: false })
  const unbound = boundRecordsOf(transcriptOf(unsettled.sessionId))
  await Bun.sleep(2500)
  const taken = unsettled.sessionId === undefined ? null : await runnerTurn('Answer it now.', [{ kind: 'text', text: 'Here it is.', thinking: 'answer now', model: MODEL }], { claim: unsettled.sessionId })
  const first = unsettled.requests[0]
  const resumed = taken?.requests[0]
  check('the first runner sent its request and went before the reply settled, leaving no bound_prefix record', first !== undefined && !unsettled.settled && unbound.length === 0, `request sent ${first !== undefined}, records ${unbound.length}`)
  check('the runner that took the session claimed it and ran its turn', taken !== null && taken.settled && resumed !== undefined, `settled ${taken?.settled}`)
  check(
    "with no record to restore, it composed the system prompt afresh: the note's age is the one at its own request",
    noteTagOf(resumed) !== noteTagOf(first) && withoutCacheMarks(bodyOf(resumed).system) !== withoutCacheMarks(bodyOf(first).system),
    `before: ${noteTagOf(first)} · after: ${noteTagOf(resumed)}`,
  )
  check('no thinking was bound before the restart, so the API drops none and Mercury records no drop for the session', resumed !== undefined && bindingDropsFor(resumed.body).length === 0 && keptFor(unsettled.sessionId) === null, `dropped: ${JSON.stringify(resumed === undefined ? null : bindingDropsFor(resumed.body))} · preserved-thinking.json: ${keptFor(unsettled.sessionId)}`)
} catch (error) {
  check('the drive ran to completion', false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
} finally {
  rmSync(scratch.home, { recursive: true, force: true })
  rmSync(scratch.cwd, { recursive: true, force: true })
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'resume-keeps-its-prefix-drive: GREEN' : `resume-keeps-its-prefix-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
