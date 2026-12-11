#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFixtureApi, type CapturedRequest } from '../lib/fixtureApi.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const MODEL = 'claude-fable-5-1'
const BILLING = 'x-anthropic-billing-header'
const BOUND_MS = 60_000
const CAUSE = "the billing tag in system block 0 is not part of the prefix the API caches or binds, so a wake turn's cc_workload=cron in it is no rewrite of sent history: compareRecords in src/models/roads/anthropic/prefixLedger.ts passes over that block"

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
  console.log('\nTIMEOUT — the wake-turn-keeps-its-prefix drive exceeded 120s')
  process.exit(1)
}, 120_000)
guard.unref?.()

type Body = { system?: unknown; tools?: unknown; messages?: unknown[] }
const bodyOf = (request: CapturedRequest | undefined): Body => (typeof request?.body === 'object' && request.body !== null ? (request.body as Body) : {})
const withoutCacheMarks = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => (key === 'cache_control' ? undefined : inner))
const systemBlocks = (request: CapturedRequest | undefined): string[] => {
  const system = bodyOf(request).system
  return Array.isArray(system) ? system.map(block => String((block as { text?: unknown } | null)?.text ?? '')) : [String(system ?? '')]
}

const scratch = scratchHome('wake-prefix-')
const kept = join(scratch.home, '.mercury', 'preserved-thinking.json')

try {
  section('§ A conversation begun by hand, then a wake turn: the billing tag in block 0 says cc_workload=cron, and Mercury reports no rewrite of sent history')
  writeFileSync(
    join(scratch.home, '.mercury', '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'proof-subscriber-not-a-real-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' } }),
  )
  const api = await startFixtureApi([
    { kind: 'text', text: 'Begun by hand.', thinking: 'the person asked by hand', model: MODEL },
    { kind: 'text', text: 'Woken and answered.', thinking: 'a wake turn answers', model: MODEL },
  ])
  const host = hostRunner({
    dist: DIST,
    node,
    cwd: scratch.cwd,
    home: scratch.home,
    env: {
      ...scratch.env,
      ANTHROPIC_BASE_URL: api.url,
      MERCURY_ANTHROPIC_OAUTH_BASE: api.url,
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_THINKING_BINDING: 'drop_block',
      MERCURY_DESKTOP_DRIVER: 'none',
    },
    argv: ['--model', MODEL, '--mode', 'sovereign'],
  })
  let byHand: CapturedRequest | undefined
  let wake: CapturedRequest | undefined
  try {
    await host.initialize({ holds_asks: true }, 90_000)
    await host.prompt('Say one thing by hand.')
    if (!(await untilAsync(() => host.rows.filter(row => row.type === 'outcome').length >= 1, BOUND_MS, 50))) throw new Error('the turn begun by hand did not settle')
    await host.prompt('The wake fired; say one more thing.', { origin: { kind: 'saturn', fire: 'wake', firedAt: new Date().toISOString() } })
    if (!(await untilAsync(() => host.rows.filter(row => row.type === 'outcome').length >= 2, BOUND_MS, 50))) throw new Error('the wake turn did not settle')
    const asked = (words: string): CapturedRequest | undefined => api.messageRequests().find(request => JSON.stringify(request.body).includes(words))
    byHand = asked('Say one thing by hand.')
    wake = asked('The wake fired; say one more thing.')
  } finally {
    await host.stop().catch(() => {})
    await api.close().catch(() => {})
  }
  const handBlocks = systemBlocks(byHand)
  const wakeBlocks = systemBlocks(wake)
  const sessionId = (host.rows.find(row => row.type === 'session') as { session_id?: string } | undefined)?.session_id
  const projects = join(scratch.home, '.mercury', 'projects')
  const transcript = readdirSync(projects).map(key => join(projects, key, `${sessionId}.jsonl`)).find(existsSync)
  const told = transcript === undefined ? '' : readFileSync(transcript, 'utf8')

  check(
    'the request begun by hand carries the billing tag in block 0 without a workload, and the wake turn carries cc_workload=cron there',
    handBlocks[0]?.startsWith(BILLING) === true && !handBlocks[0].includes('cc_workload') && wakeBlocks[0]?.startsWith(BILLING) === true && wakeBlocks[0].includes('cc_workload=cron;'),
    `by hand: ${handBlocks[0] ?? '(none)'} · wake: ${wakeBlocks[0] ?? '(none)'}`,
  )
  check(
    'everything after block 0 is the same bytes: the rest of the system prompt, the tools and every message the first request carried',
    wake !== undefined &&
      withoutCacheMarks(wakeBlocks.slice(1)) === withoutCacheMarks(handBlocks.slice(1)) &&
      withoutCacheMarks(bodyOf(wake).tools) === withoutCacheMarks(bodyOf(byHand).tools) &&
      withoutCacheMarks(bodyOf(wake).messages?.slice(0, bodyOf(byHand).messages?.length ?? 0)) === withoutCacheMarks(bodyOf(byHand).messages),
    'the wake turn changed more than the billing tag',
  )
  const recorded = existsSync(kept) ? (JSON.parse(readFileSync(kept, 'utf8')) as { last?: { kind?: string; part?: string; path?: string } }).last : undefined
  check('Mercury records no rewrite of sent history for the wake turn', recorded?.kind !== 'rewrite', `${CAUSE}. preserved-thinking.json last: ${JSON.stringify(recorded)}`)
  check('the session is told nothing about a rewrite of sent history', transcript !== undefined && !told.includes('Mercury rewrote already-sent history'), `${CAUSE}. transcript ${transcript === undefined ? 'not found' : 'carries the notice'}`)

  section("§ The ledger is not blinded: a wake request whose billing tag moved and whose next system block differs by one character is named by that block, not block 0")
  const { judgeAndRecordPrefix } = await import('../../src/models/roads/anthropic/prefixLedger.ts')
  const tag = (workload: string): string => `${BILLING}: cc_version=2.1.341.c3e;cc_entrypoint=headless;${workload}`
  const after = 'You are Mercury, a terminal coding agent.\n\n# Environment\nThe prompt that follows the tag.'
  const history = [
    { role: 'user', content: 'Say one thing by hand.' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'the person asked by hand', signature: 'signed' }, { type: 'text', text: 'Begun by hand.' }] },
    { role: 'user', content: 'The wake fired; say one more thing.' },
  ]
  const request = (workload: string, body: string, messages: unknown[]) => ({ system: [{ type: 'text', text: tag(workload) }, { type: 'text', text: body, cache_control: { type: 'ephemeral' } }], tools: [], messages })
  const judged = (label: string, body: string) => {
    judgeAndRecordPrefix(label, 'one conversation', request('', after, history.slice(0, 1)), [null])
    return judgeAndRecordPrefix(label, 'one conversation', request(' cc_workload=cron;', body, history), [null, 'msg_by_hand', null]).mismatch
  }
  const tagOnly = judged('the tag alone', after)
  const both = judged('the tag and one character', after.replace('follows', 'fellows'))
  check('the billing tag moving alone is no rewrite', tagOnly === null, `${CAUSE}. The ledger named ${JSON.stringify(tagOnly)}`)
  check(
    'the tag moving with one character in the next block is a rewrite named by that block',
    both !== null && both.path.startsWith('system[1]') && !both.part.includes('block 0'),
    `the ledger named ${JSON.stringify(both)}`,
  )
} catch (error) {
  check('the drive ran to completion', false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
} finally {
  rmSync(scratch.home, { recursive: true, force: true })
  rmSync(scratch.cwd, { recursive: true, force: true })
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'wake-turn-keeps-its-prefix-drive: GREEN' : `wake-turn-keeps-its-prefix-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
