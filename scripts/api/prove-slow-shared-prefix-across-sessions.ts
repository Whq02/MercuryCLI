#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE =
  'every system-prompt section declares product, project, or session in src/engine/system-prompt/defaultSystemPrompt.ts and behaviourContract.ts, laid out in product -> project -> session order on every road with the cacheable prefix ending before the first session section (apiSystemAndToolSchema.ts, openaiSystemText.ts, openaicompat/chat-call-model/prepare.ts)'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 16)
const estTok = (value: unknown): number => Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''), 'utf8') / 4)

const SESSION_LEAK_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['scratchpad path', /Scratchpad directory:|\/scratchpad\//],
  ['lineage / session count', /# Lineage|First session of this work|\bSession \d+ of this work\b|\b\d+ sessions? before it\b/],
  ['timestamp', /\b20\d{2}-\d{2}-\d{2}[ T]\d{2}:\d{2}\b/],
  ['UUID', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['gitStatus snapshot', /This is the repository's git status|Current branch:/],
  ['runtime posture', /# Runtime posture/],
]

function prefixLeaks(text: string, sessionId: string): string[] {
  const hits: string[] = []
  if (sessionId.length >= 8 && text.includes(sessionId)) hits.push(`live session id ${sessionId}`)
  for (const [name, re] of SESSION_LEAK_PATTERNS) {
    if (re.test(text)) hits.push(name)
  }
  return hits
}

type Captured = { road: string; tag: string; sessionId: string; path: string; body: Record<string, unknown>; cacheRead: number; cacheWrite: number }
const captured: Captured[] = []
const cacheStore = new Map<string, number>()
let currentRoad = ''
let currentTag = ''

function anthropicCachedPrefix(body: Record<string, unknown>): { blocks: Array<{ text: string; cached: boolean }>; prefixText: string; sessionText: string; firstCachedIndex: number } {
  const raw = Array.isArray(body.system) ? (body.system as Array<{ text?: string; cache_control?: unknown }>) : []
  const blocks = raw.map(block => ({ text: String(block.text ?? ''), cached: block.cache_control != null }))
  const firstCachedIndex = blocks.findIndex(block => block.cached)
  const prefixText = firstCachedIndex === -1 ? '' : blocks.slice(0, firstCachedIndex + 1).map(block => block.text).join('\n\n')
  const sessionText = firstCachedIndex === -1 ? blocks.map(block => block.text).join('\n\n') : blocks.slice(firstCachedIndex + 1).map(block => block.text).join('\n\n')
  return { blocks, prefixText, sessionText, firstCachedIndex }
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method === 'GET') {
      if (path.endsWith('/v1/models')) {
        return Response.json({
          data: ['gpt-6-sol', 'gpt-6.2-sol'].map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 1_050_000 })),
        })
      }
      if (path.includes('/models')) {
        return Response.json({ models: [{ name: 'models/gemini-4-neon', inputTokenLimit: 1_000_000, outputTokenLimit: 65536 }] })
      }
      return Response.json({})
    }
    const raw = await request.text()
    if (path.includes('count_tokens') || path.includes('countTokens')) return Response.json({ input_tokens: 100, totalTokens: 100 })
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
    const body = JSON.parse(raw) as Record<string, unknown>

    if (path.includes('/v1/messages')) {
      const { prefixText, firstCachedIndex } = anthropicCachedPrefix(body)
      const prefixObj = { road: currentRoad, tools: body.tools ?? [], prefixText }
      const key = sha(prefixObj)
      const tokens = firstCachedIndex === -1 ? 0 : estTok(body.tools ?? []) + estTok(prefixText)
      const hit = firstCachedIndex !== -1 && cacheStore.has(key)
      const cacheRead = hit ? cacheStore.get(key)! : 0
      const cacheWrite = hit ? 0 : tokens
      if (firstCachedIndex !== -1 && !hit) cacheStore.set(key, tokens)
      captured.push({ road: currentRoad, tag: currentTag, sessionId: '', path, body, cacheRead, cacheWrite })
      const usage = { input_tokens: 20, output_tokens: 4, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead }
      const events: Array<[string, unknown]> = [
        ['message_start', { type: 'message_start', message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: String(body.model ?? 'claude-fable-5-2'), content: [], stop_reason: null, stop_sequence: null, usage } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } }],
        ['message_stop', { type: 'message_stop' }],
      ]
      return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
    }

    if (path.endsWith('/responses')) {
      const prefixObj = { road: currentRoad, tools: body.tools ?? [], instructions: body.instructions ?? '' }
      const key = sha(prefixObj)
      const tokens = estTok(body.tools ?? []) + estTok(body.instructions ?? '')
      const hit = cacheStore.has(key)
      const cacheRead = hit ? cacheStore.get(key)! : 0
      const cacheWrite = hit ? 0 : tokens
      if (!hit) cacheStore.set(key, tokens)
      captured.push({ road: currentRoad, tag: currentTag, sessionId: '', path, body, cacheRead, cacheWrite })
      const id = `resp_${randomUUID()}`
      const events = [
        { type: 'response.created', response: { id, model: body.model } },
        { type: 'response.output_text.delta', delta: 'OK' },
        { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
        { type: 'response.completed', response: { id, model: body.model, usage: { input_tokens: tokens + 200, output_tokens: 4, input_tokens_details: { cached_tokens: cacheRead } } } },
      ]
      return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
    }

    const prefixObj = { road: currentRoad, tools: body.tools ?? [], system_instruction: body.system_instruction ?? '' }
    const key = sha(prefixObj)
    const tokens = estTok(body.tools ?? []) + estTok(body.system_instruction ?? '')
    const hit = cacheStore.has(key)
    const cacheRead = hit ? cacheStore.get(key)! : 0
    const cacheWrite = hit ? 0 : tokens
    if (!hit) cacheStore.set(key, tokens)
    captured.push({ road: currentRoad, tag: currentTag, sessionId: '', path, body, cacheRead, cacheWrite })
    const id = `int_${randomUUID()}`
    const events: Array<[string, unknown]> = [
      ['step.start', { event_type: 'step.start', index: 0, step: { type: 'model_output', content: [] } }],
      ['step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'OK' } }],
      ['step.stop', { event_type: 'step.stop', index: 0 }],
      ['interaction.completed', { event_type: 'interaction.completed', interaction: { id, model: body.model, status: 'completed', usage: { total_input_tokens: tokens + 200, total_output_tokens: 4, total_cached_tokens: cacheRead } } }],
    ]
    return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'shared-prefix-')))
const project = join(root, 'project')
mkdirSync(project, { recursive: true })
writeFileSync(join(project, 'README.md'), '# Shared Prefix Project\n')
writeFileSync(join(project, 'AGENTS.md'), '# Instructions\nKeep diffs small.\n')
const git = (args: string[]): void => {
  execFileSync('git', args, { cwd: project, env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' }, stdio: 'ignore' })
}
git(['init', '-q', '-b', 'main'])
git(['add', 'README.md', 'AGENTS.md'])
git(['commit', '-q', '-m', 'Initial commit'])

const preload = join(root, 'clock-shift.mjs')
writeFileSync(
  preload,
  `const shiftMs = Number(process.env.SHIFT_MS || '0')
if (shiftMs !== 0) {
  const RealDate = Date
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + shiftMs)
      else super(...args)
    }
    static now() { return RealDate.now() + shiftMs }
  }
  globalThis.Date = ShiftedDate
}
`,
)

async function runSession(road: string, tag: string, home: string, model: string, extraEnv: Record<string, string>, shiftMs: number): Promise<{ status: number; sessionId: string; stderr: string }> {
  currentRoad = road
  currentTag = tag
  const before = captured.length
  const node = nodeBinPath()
  const child = Bun.spawn([node, builtDist(), 'run', '--model', model, '--format', 'rows', 'Say OK.'], {
    cwd: project,
    env: {
      PATH: `/usr/bin:/bin:${dirname(node)}`,
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      TMPDIR: tmpdir(),
      ...extraEnv,
      ...(shiftMs !== 0 ? { SHIFT_MS: String(shiftMs), NODE_OPTIONS: `--import ${preload}` } : {}),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  const sessionId = stdout.match(/"session_id":"([^"]+)"/)?.[1] ?? ''
  for (const row of captured.slice(before)) row.sessionId = sessionId
  return { status, sessionId, stderr }
}

function makeCommit(name: string): void {
  writeFileSync(join(project, `${name}.txt`), `${name}\n`)
  git(['add', `${name}.txt`])
  git(['commit', '-q', '-m', `Add ${name}`])
}

try {
  console.log('\nAnthropic API key (claude-fable-5-2): two sessions 1 minute apart in one git project')
  {
    const home = join(root, 'anth-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = { ANTHROPIC_API_KEY: 'sk-ant-fixture-not-real-000000000000', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}` }
    const r1 = await runSession('anthropic-key', 's1', home, 'claude-fable-5-2', env, 0)
    makeCommit('between-anth-key')
    const r2 = await runSession('anthropic-key', 's2', home, 'claude-fable-5-2', env, 60_000)
    check('anthropic-key: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'anthropic-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const p1 = anthropicCachedPrefix(s1.body)
      const p2 = anthropicCachedPrefix(s2.body)
      check('anthropic-key: tools and cached system prefix are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && p1.prefixText === p2.prefixText && p1.prefixText.length > 0, JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), p1Hash: sha(p1.prefixText), p2Hash: sha(p2.prefixText), p1Blocks: p1.blocks.length, p2Blocks: p2.blocks.length }))
      check('anthropic-key: second session first request reads the cached prefix (cache_read > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(p1.prefixText, s1.sessionId), ...prefixLeaks(p2.prefixText, s2.sessionId)]
      check('anthropic-key: cached prefix carries no session id, timestamp, session count, scratch path, gitStatus, or runtime posture', leaks.length === 0, JSON.stringify(leaks))
      check('anthropic-key: product sections precede Working directory (project), and session sections follow the breakpoint', p2.prefixText.indexOf('Working directory:') > 0 && p2.sessionText.includes('# Lineage') && p2.sessionText.includes('Scratchpad directory:') && p2.sessionText.includes('Add between-anth-key'), JSON.stringify({ wdAt: p2.prefixText.indexOf('Working directory:'), sessionLen: p2.sessionText.length }))
    }
  }

  console.log('\nAnthropic sign-in (claude-opus-5-5): two sessions 1 minute apart in one git project')
  {
    const home = join(root, 'anth-signin')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-sub-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } }))
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`, MERCURY_ANTHROPIC_OAUTH_BASE: `http://127.0.0.1:${server.port}` }
    const r1 = await runSession('anthropic-signin', 's1', home, 'claude-opus-5-5', env, 0)
    makeCommit('between-anth-signin')
    const r2 = await runSession('anthropic-signin', 's2', home, 'claude-opus-5-5', env, 60_000)
    check('anthropic-signin: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'anthropic-signin')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const p1 = anthropicCachedPrefix(s1.body)
      const p2 = anthropicCachedPrefix(s2.body)
      check('anthropic-signin: tools and cached system prefix are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && p1.prefixText === p2.prefixText && p1.prefixText.length > 0, JSON.stringify({ p1Hash: sha(p1.prefixText), p2Hash: sha(p2.prefixText) }))
      check('anthropic-signin: second session first request reads the cached prefix (cache_read > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(p1.prefixText, s1.sessionId), ...prefixLeaks(p2.prefixText, s2.sessionId)]
      check('anthropic-signin: cached prefix carries no session-scoped text', leaks.length === 0, JSON.stringify(leaks))
    }
  }

  console.log('\nOpenAI API key (gpt-6-sol): two sessions 1 minute apart in one git project')
  {
    const home = join(root, 'openai-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`openai:127.0.0.1:${server.port}`]: { verdict: 'openai-native', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
    const r1 = await runSession('openai-key', 's1', home, 'gpt-6-sol', env, 0)
    makeCommit('between-openai')
    const r2 = await runSession('openai-key', 's2', home, 'gpt-6-sol', env, 60_000)
    check('openai-key: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'openai-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const i1 = String(s1.body.instructions ?? '')
      const i2 = String(s2.body.instructions ?? '')
      check('openai-key: tools and instructions are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && i1 === i2 && i1.length > 0, JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), i1Hash: sha(i1), i2Hash: sha(i2) }))
      check('openai-key: second session first request reads the cached prefix (cached_tokens > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(i1, s1.sessionId), ...prefixLeaks(i2, s2.sessionId)]
      check('openai-key: instructions carry no session-scoped text', leaks.length === 0, JSON.stringify(leaks))
      const input2 = JSON.stringify(s2.body.input ?? [])
      check('openai-key: product sections precede Working directory, and session sections arrive in input', i2.indexOf('Working directory:') > 0 && input2.includes('# Lineage') && input2.includes('Scratchpad directory:') && input2.includes('Add between-openai'), JSON.stringify({ wdAt: i2.indexOf('Working directory:'), hasLineage: input2.includes('# Lineage') }))
    }
  }

  console.log('\nGemini API key (gemini-4-neon, Interactions): two sessions 1 minute apart in one git project')
  {
    const home = join(root, 'gemini-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const env = { GEMINI_API_KEY: 'fixture-gemini-key-not-real', MERCURY_GEMINI_API_BASE: `http://127.0.0.1:${server.port}/v1beta` }
    const r1 = await runSession('gemini-key', 's1', home, 'gemini-4-neon', env, 0)
    makeCommit('between-gemini')
    const r2 = await runSession('gemini-key', 's2', home, 'gemini-4-neon', env, 60_000)
    check('gemini-key: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'gemini-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const i1 = String(s1.body.system_instruction ?? '')
      const i2 = String(s2.body.system_instruction ?? '')
      check('gemini-key: tools and system_instruction are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && i1 === i2 && i1.length > 0, JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), i1Hash: sha(i1), i2Hash: sha(i2) }))
      check('gemini-key: system_instruction carries product + project sections (not only constitution)', i2.includes('# The project estate') && i2.includes('# Memory') && i2.includes('# Environment') && i2.includes('Working directory:'), JSON.stringify({ len: i2.length, hasEstate: i2.includes('# The project estate'), hasMem: i2.includes('# Memory'), hasEnv: i2.includes('# Environment') }))
      check('gemini-key: second session first request reads the cached prefix (total_cached_tokens > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(i1, s1.sessionId), ...prefixLeaks(i2, s2.sessionId)]
      check('gemini-key: system_instruction carries no session-scoped text', leaks.length === 0, JSON.stringify(leaks))
      const input2 = JSON.stringify(s2.body.input ?? [])
      check('gemini-key: product sections precede Working directory, and session sections arrive in input', i2.indexOf('Working directory:') > 0 && input2.includes('# Lineage') && input2.includes('Scratchpad directory:') && input2.includes('Add between-gemini'), JSON.stringify({ wdAt: i2.indexOf('Working directory:'), hasLineage: input2.includes('# Lineage') }))
    }
  }
} finally {
  server.stop(true)
  removeScratch(root)
}

console.log(`\nprove-slow-shared-prefix-across-sessions: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
