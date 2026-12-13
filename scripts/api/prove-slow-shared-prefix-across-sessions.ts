#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { searchPath } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const WHERE =
  'every system-prompt section declares product, project, or session in src/engine/system-prompt/defaultSystemPrompt.ts and behaviourContract.ts, laid out in product -> project -> session order on every road with the cacheable prefix ending before the first session section (apiSystemAndToolSchema.ts, openaiSystemText.ts, responsesBridge.ts, openaicompat/chat-call-model/prepare.ts)'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 16)
const estTok = (value: unknown): number => Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''), 'utf8') / 4)
const countOccurrences = (haystack: string, needle: string): number => (haystack === '' || needle === '' ? 0 : haystack.split(needle).length - 1)

const SESSION_LEAK_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['scratchpad path', /^Scratchpad directory:|mercury-\d+\/[^/\s]+\/[^/\s]+\/scratchpad\//m],
  ['lineage / session count', /# Lineage|First session of this work|\bSession \d+ of this work\b|\b\d+ sessions? before it\b/],
  ['gitStatus snapshot', /This is the repository's git status|Current branch:/],
]

function prefixLeaks(text: string, sessionId: string): string[] {
  const hits: string[] = []
  if (sessionId.length >= 8 && text.includes(sessionId)) hits.push(`live session id ${sessionId}`)
  for (const [name, re] of SESSION_LEAK_PATTERNS) {
    if (re.test(text)) hits.push(name)
  }
  return hits
}

type Captured = { road: string; tag: string; sessionId: string; path: string; body: Record<string, unknown>; cacheRead: number; cacheWrite: number; readAt?: string; cacheWrite12h?: number }
const captured: Captured[] = []
const cacheStore = new Map<string, number>()

const OPENAI_CACHE_PAGE = 'https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-10), GPT-5.6 and later'
const OPENAI_MIN_CACHEABLE_TOKENS = 1024
type ResponsesItem = { type?: string; role?: string; content?: Array<Record<string, unknown>> }
type ResponsesBoundary = { at: 'explicit breakpoint' | 'message ending' | 'initial developer messages'; key: string; tokens: number; ttl?: string }

function responsesBoundaries(road: string, body: Record<string, unknown>): { writes: ResponsesBoundary[]; lookups: ResponsesBoundary[]; input: number } {
  const items = Array.isArray(body.input) ? (body.input as ResponsesItem[]) : []
  const instructions = body.model === 'gpt-6.3-astra' ? '' : body.instructions ?? ''
  const prefix = createHash('sha256').update(JSON.stringify([road, body.model, body.prompt_cache_key, body.reasoning, instructions, body.tools]))
  let tokens = estTok(instructions) + estTok(body.tools ?? [])
  const explicit: ResponsesBoundary[] = []
  const endings: ResponsesBoundary[] = []
  let developerBlock: ResponsesBoundary | undefined
  let leading = true
  items.forEach((item, index) => {
    const isMessage = item.type === 'message' && Array.isArray(item.content)
    if (isMessage) {
      prefix.update(JSON.stringify([item.type, item.role]))
      for (const block of item.content!) {
        const { prompt_cache_breakpoint: mark, ...sent } = block as { prompt_cache_breakpoint?: { mode?: string; ttl?: string } }
        prefix.update(JSON.stringify(sent))
        tokens += estTok(sent)
        if (mark?.mode === 'explicit') explicit.push({ at: 'explicit breakpoint', key: prefix.copy().digest('hex'), tokens, ttl: mark.ttl ?? '30m' })
      }
    } else {
      prefix.update(JSON.stringify(item))
      tokens += estTok(item)
    }
    const ending = (at: ResponsesBoundary['at']): ResponsesBoundary => ({ at, key: prefix.copy().digest('hex'), tokens, ttl: '30m' })
    const next = items[index + 1]
    const developer = isMessage && item.role === 'developer'
    if (leading && developer && !(next?.type === 'message' && next.role === 'developer')) {
      developerBlock = ending('initial developer messages')
      endings.push(developerBlock)
    }
    if (!developer) leading = false
    if (isMessage && item.role === 'user') endings.push(ending('message ending'))
    if (item.type === 'function_call_output' && next?.type !== 'function_call_output') endings.push(ending('message ending'))
  })
  const implicit = endings.at(-1)
  const cacheable = (boundary: ResponsesBoundary | undefined): boundary is ResponsesBoundary => boundary !== undefined && boundary.tokens >= OPENAI_MIN_CACHEABLE_TOKENS
  return {
    writes: [...explicit, implicit].filter(cacheable),
    lookups: [...explicit.slice(0, 2), ...explicit.slice(-50), implicit, ...endings.slice(-21, -1), developerBlock].filter(cacheable),
    input: tokens + (typeof body.instructions === 'string' && instructions === '' ? estTok(body.instructions) : 0),
  }
}

function responsesCacheTurn(store: Map<string, number>, road: string, body: Record<string, unknown>): { read: number; readAt: string; write: number; write12h: number; input: number } {
  const { writes, lookups, input } = responsesBoundaries(road, body)
  const hit = lookups.filter(boundary => store.has(boundary.key)).sort((a, b) => b.tokens - a.tokens)[0]
  const read = hit?.tokens ?? 0
  const fresh = writes.filter(boundary => !store.has(boundary.key))
  for (const boundary of fresh) store.set(boundary.key, boundary.tokens)
  const beyondRead = (boundaries: ResponsesBoundary[]): number => Math.max(0, ...boundaries.map(boundary => boundary.tokens - read))
  const write = beyondRead(fresh)
  return { read, readAt: hit?.at ?? '', write, write12h: Math.min(write, beyondRead(fresh.filter(boundary => boundary.ttl === '12h'))), input }
}

function withoutBreakpoints(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBreakpoints)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'prompt_cache_breakpoint').map(([key, inner]) => [key, withoutBreakpoints(inner)]))
}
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
          data: ['gpt-6-sol', 'gpt-6.2-sol', 'gpt-6.3-astra'].map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 1_050_000 })),
        })
      }
      if (path.includes('/api/v1/models')) {
        return Response.json({
          data: [
            { id: 'anthropic/claude-fable-5-2', name: 'Claude Fable 5.2', context_length: 200_000, supported_parameters: ['tools', 'tool_choice'] },
            { id: 'deepseek/deepseek-v3.2', name: 'DeepSeek V3.2', context_length: 128_000, supported_parameters: ['tools', 'tool_choice'] },
          ],
        })
      }
      if (path.includes('/models')) {
        return Response.json({ models: [{ name: 'models/gemini-4-neon', inputTokenLimit: 1_000_000, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }] })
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

    if (path.endsWith('/chat/completions')) {
      const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: string; content?: unknown }>) : []
      const sys0 = messages[0]?.role === 'system' ? messages[0].content : ''
      const prefixObj = { road: currentRoad, tools: body.tools ?? [], sys0 }
      const key = sha(prefixObj)
      const tokens = estTok(body.tools ?? []) + estTok(sys0)
      const hit = cacheStore.has(key)
      const cacheRead = hit ? cacheStore.get(key)! : 0
      const cacheWrite = hit ? 0 : tokens
      if (!hit) cacheStore.set(key, tokens)
      captured.push({ road: currentRoad, tag: currentTag, sessionId: '', path, body, cacheRead, cacheWrite })
      const events = [
        { id: `chat_${randomUUID()}`, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }] },
        { id: `chat_${randomUUID()}`, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: tokens + 200, completion_tokens: 4, prompt_tokens_details: { cached_tokens: cacheRead } } },
      ]
      return new Response(`${events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }

    if (path.endsWith('/responses')) {
      const cache = responsesCacheTurn(cacheStore, currentRoad, body)
      captured.push({ road: currentRoad, tag: currentTag, sessionId: '', path, body, cacheRead: cache.read, cacheWrite: cache.write, readAt: cache.readAt, cacheWrite12h: cache.write12h })
      const id = `resp_${randomUUID()}`
      const isSummary = raw.includes('Produce the summary now.')
      const step = currentRoad === 'openai-fold' && !isSummary ? captured.filter(c => c.road === currentRoad).length : 0
      const call = step === 1
        ? { type: 'function_call', id: 'fc_context', call_id: 'call_context', name: 'ContextLeft', arguments: '{}' }
        : step === 2 ? { type: 'function_call', id: 'fc_1', call_id: 'call_read_1', name: 'Read', arguments: '{"file_path":"README.md"}' } : undefined
      const events = call
        ? [
            { type: 'response.created', response: { id, model: body.model } },
            { type: 'response.output_item.added', item: { ...call, arguments: '' } },
            { type: 'response.function_call_arguments.delta', item_id: call.id, delta: call.arguments },
            { type: 'response.output_item.done', item: call },
            { type: 'response.completed', response: { id, model: body.model, usage: { input_tokens: step === 2 ? 150_000 : cache.input, output_tokens: 12 } } },
          ]
        : [
            { type: 'response.created', response: { id, model: body.model } },
            { type: 'response.output_text.delta', delta: isSummary ? 'Where Work Stands: folded README read.' : 'OK' },
            { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: isSummary ? 'Where Work Stands: folded README read.' : 'OK' }] } },
            { type: 'response.completed', response: { id, model: body.model, usage: { input_tokens: cache.input, output_tokens: 4, input_tokens_details: { cached_tokens: cache.read, cache_write_tokens: cache.write, cache_write_tokens_details: { ttl_30m_tokens: cache.write - cache.write12h, ttl_12h_tokens: cache.write12h } } } } },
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
const project = join(root, 'scratchpad', '2026-12-09-project')
mkdirSync(project, { recursive: true })
writeFileSync(join(project, 'README.md'), '# Shared Prefix Project\n')
writeFileSync(join(project, 'AGENTS.md'), '# Instructions\nKeep diffs small.\nPinned ref 11111111-2222-4333-8444-555555555555 at 2026-12-09 10:00.\n')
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

async function runCli(road: string, tag: string, home: string, model: string, extraArgs: string[], extraEnv: Record<string, string>, shiftMs: number): Promise<{ status: number; sessionId: string; stderr: string }> {
  currentRoad = road
  currentTag = tag
  const before = captured.length
  const node = nodeBinPath()
  const child = Bun.spawn([node, builtDist(), 'run', '--model', model, '--format', 'rows', ...extraArgs, 'Say OK.'], {
    cwd: project,
    env: {
      PATH: process.platform === 'win32' ? searchPath(dirname(node), process.env.PATH ?? '') : searchPath('/usr/bin', '/bin', dirname(node)),
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      MERCURY_STRICT_PREFIX_CHECK: '1',
      TMPDIR: tmpdir(),
      ...extraEnv,
      ...(shiftMs !== 0 ? { SHIFT_MS: String(shiftMs), NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` } : {}),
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
  console.log('\n1. Anthropic API key (claude-fable-5-2): two sessions 1 minute apart in a project under scratchpad/ with UUID & timestamp in AGENTS.md')
  {
    const home = join(root, 'anth-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = { ANTHROPIC_API_KEY: 'sk-ant-fixture-not-real-000000000000', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}` }
    const r1 = await runCli('anthropic-key', 's1', home, 'claude-fable-5-2', [], env, 0)
    makeCommit('between-anth-key')
    const r2 = await runCli('anthropic-key', 's2', home, 'claude-fable-5-2', [], env, 60_000)
    check('anthropic-key: both sessions exit 0 (scratchpad folder + UUID/timestamp AGENTS.md never trip strict check)', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'anthropic-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const p1 = anthropicCachedPrefix(s1.body)
      const p2 = anthropicCachedPrefix(s2.body)
      check('anthropic-key: tools and cached system prefix are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && p1.prefixText === p2.prefixText && p1.prefixText.length > 0, JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), p1Hash: sha(p1.prefixText), p2Hash: sha(p2.prefixText) }))
      check('anthropic-key: second session first request reads the cached prefix (cache_read > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(p1.prefixText, s1.sessionId), ...prefixLeaks(p2.prefixText, s2.sessionId)]
      check('anthropic-key: cached prefix carries no session id, scratchpad path, lineage, or gitStatus', leaks.length === 0, JSON.stringify(leaks))
      check('anthropic-key: rules (Runtime posture, gitRules, Working directory, Memory) stay inside cached system prefix; facts follow breakpoint', p2.prefixText.indexOf('Working directory:') > 0 && p2.prefixText.includes('# Runtime posture') && p2.prefixText.includes('gitRules:') && p2.sessionText.includes('# Lineage') && p2.sessionText.includes('Scratchpad directory:') && p2.sessionText.includes('Add between-anth-key'), JSON.stringify({ wdAt: p2.prefixText.indexOf('Working directory:'), hasPosture: p2.prefixText.includes('# Runtime posture'), hasGitRules: p2.prefixText.includes('gitRules:'), lineage: p2.sessionText.includes('# Lineage'), scratchpad: p2.sessionText.includes('Scratchpad directory:'), commit: p2.sessionText.includes('Add between-anth-key') }))
    }
  }

  console.log('\n2. Anthropic sign-in (claude-opus-5-5): two sessions 1 minute apart')
  {
    const home = join(root, 'anth-signin')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-sub-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } }))
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`, MERCURY_ANTHROPIC_OAUTH_BASE: `http://127.0.0.1:${server.port}` }
    const r1 = await runCli('anthropic-signin', 's1', home, 'claude-opus-5-5', [], env, 0)
    makeCommit('between-anth-signin')
    const r2 = await runCli('anthropic-signin', 's2', home, 'claude-opus-5-5', [], env, 60_000)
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
      check('anthropic-signin: cached prefix carries no session-scoped facts', leaks.length === 0, JSON.stringify(leaks))
    }
  }

  console.log('\n3. OpenAI API key (gpt-6-sol): two sessions 1 minute apart, resume, and fork')
  {
    const home = join(root, 'openai-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const env = { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
    const r1 = await runCli('openai-key', 's1', home, 'gpt-6-sol', [], env, 0)
    makeCommit('between-openai')
    const r2 = await runCli('openai-key', 's2', home, 'gpt-6-sol', [], env, 60_000)
    const rRes1 = await runCli('openai-key', 'resume1', home, 'gpt-6-sol', ['--resume', r1.sessionId], env, 120_000)
    const rRes2 = await runCli('openai-key', 'resume2', home, 'gpt-6-sol', ['--resume', r2.sessionId], env, 180_000)
    check('openai-key: s1, s2, resume1, and resume2 all exit 0', r1.status === 0 && r2.status === 0 && rRes1.status === 0 && rRes2.status === 0, JSON.stringify({ r1, r2, rRes1, rRes2 }))
    const rows = captured.filter(r => r.road === 'openai-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    const res1 = rows.find(r => r.tag === 'resume1')
    const res2 = rows.find(r => r.tag === 'resume2')
    if (s1 && s2 && res1 && res2) {
      type WireItem = { role?: string; content?: Array<{ text?: string; prompt_cache_breakpoint?: unknown }> }
      const input1 = (s1.body.input as WireItem[]) ?? []
      const input2 = (s2.body.input as WireItem[]) ?? []
      const i1 = input1[0]?.role === 'developer' ? String(input1[0].content?.[0]?.text ?? '') : ''
      const i2 = input2[0]?.role === 'developer' ? String(input2[0].content?.[0]?.text ?? '') : ''
      check('openai-key: tools and the first developer message, marked { mode: explicit }, are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && sha(input1[0]) === sha(input2[0]) && i1.length > 0 && JSON.stringify(input2[0]?.content?.[0]?.prompt_cache_breakpoint) === '{"mode":"explicit"}', JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), d1: sha(input1[0]), d2: sha(input2[0]), mark: input2[0]?.content?.[0]?.prompt_cache_breakpoint ?? null }))
      check('openai-key: second session first request reads the cached prefix (cached_tokens > 0)', s2.cacheRead > 0 && s2.readAt === 'explicit breakpoint', JSON.stringify({ cacheRead: s2.cacheRead, readAt: s2.readAt, cacheWrite: s2.cacheWrite }))
      const unmarked = new Map<string, number>()
      responsesCacheTurn(unmarked, 'unmarked', withoutBreakpoints(s1.body) as Record<string, unknown>)
      const control = responsesCacheTurn(unmarked, 'unmarked', withoutBreakpoints(s2.body) as Record<string, unknown>)
      check('openai-key: the same two requests without the breakpoint read nothing, so the read is the breakpoint\'s', control.read === 0, `${JSON.stringify(control)} — ${OPENAI_CACHE_PAGE}: a prefix is written where an explicit breakpoint ends it and at the latest user message or tool result, and read only at one of the request's own boundaries`)
      const leaks = [...prefixLeaks(i1, s1.sessionId), ...prefixLeaks(i2, s2.sessionId)]
      check('openai-key: the marked developer message carries rules (Runtime posture, gitRules, Working directory) and zero session facts', leaks.length === 0 && i2.indexOf('Working directory:') > 0 && i2.includes('# Runtime posture') && i2.includes('gitRules:'), JSON.stringify({ leaks, wdAt: i2.indexOf('Working directory:'), hasPosture: i2.includes('# Runtime posture'), hasGitRules: i2.includes('gitRules:') }))
      const factsText = input2[1]?.role === 'developer' ? String(input2[1].content?.[0]?.text ?? '') : ''
      check('openai-key: session facts ride unmarked in input[1] with role: developer (not user)', input2[1]?.role === 'developer' && input2[1].content?.[0]?.prompt_cache_breakpoint === undefined && factsText.includes('# Lineage') && factsText.includes('Scratchpad directory:') && factsText.includes('Add between-openai'), JSON.stringify({ role1: input2[1]?.role, unmarked: input2[1]?.content?.[0]?.prompt_cache_breakpoint === undefined, lineage: factsText.includes('# Lineage'), scratchpad: factsText.includes('Scratchpad directory:'), commit: factsText.includes('Add between-openai'), head: factsText.slice(0, 120) }))
      const res1Wire = JSON.stringify(res1.body)
      const res2Wire = JSON.stringify(res2.body)
      check('openai-key: resuming s1 sends # Lineage and Scratchpad directory exactly once with s1 id', countOccurrences(res1Wire, '# Lineage') === 1 && countOccurrences(res1Wire, 'Scratchpad directory:') === 1 && res1Wire.includes(r1.sessionId), JSON.stringify({ lineage: countOccurrences(res1Wire, '# Lineage'), scratch: countOccurrences(res1Wire, 'Scratchpad directory:') }))
      check('openai-key: resuming s2 sends # Lineage and Scratchpad directory exactly once with s2 id (not s1)', r2.sessionId !== r1.sessionId && countOccurrences(res2Wire, '# Lineage') === 1 && countOccurrences(res2Wire, 'Scratchpad directory:') === 1 && res2Wire.includes(r2.sessionId) && !res2Wire.includes(`scratchpad/${r1.sessionId}`), JSON.stringify({ s1: r1.sessionId, s2: r2.sessionId, lineage: countOccurrences(res2Wire, '# Lineage'), scratch: countOccurrences(res2Wire, 'Scratchpad directory:') }))
    }
  }

  {
    const model = 'gpt-6.3-astra'
    const home = join(root, 'openai-lean')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const env = { MERCURY_BARE: '1', OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
    const first = await runCli('openai-lean', 'start', home, model, [], env, 0)
    const resumed = await runCli('openai-lean', 'resume', home, model, ['--resume', first.sessionId], env, 60_000)
    const [start, next] = captured.filter(row => row.road === 'openai-lean')
    const head = (body?: Record<string, unknown>) => (body?.input as ResponsesItem[] | undefined)?.[0]
    const prefix = head(start?.body)
    check('Astra on a lean key run keeps the base in developer input, not in uncached instructions, across resume',
      first.status === 0 && resumed.status === 0 && start?.body.instructions === undefined && next?.body.instructions === undefined &&
      prefix?.role === 'developer' && Boolean(prefix.content?.[0]?.text) && sha(prefix) === sha(head(next?.body)) &&
      typeof start?.body.prompt_cache_key === 'string' && start.body.prompt_cache_key === next?.body.prompt_cache_key && (next?.cacheRead ?? 0) > 0,
      JSON.stringify({ first, resumed, role: prefix?.role, instructions: Boolean(start?.body.instructions), read: next?.cacheRead }))
  }

  console.log('\n4. Gemini API key (gemini-4-neon, Interactions): two sessions 1 minute apart and resume')
  {
    const home = join(root, 'gemini-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const env = { GEMINI_API_KEY: 'fixture-gemini-key-not-real', MERCURY_GEMINI_API_BASE: `http://127.0.0.1:${server.port}/v1beta` }
    const r1 = await runCli('gemini-key', 's1', home, 'gemini-4-neon', [], env, 0)
    makeCommit('between-gemini')
    const r2 = await runCli('gemini-key', 's2', home, 'gemini-4-neon', [], env, 60_000)
    const rRes = await runCli('gemini-key', 'resume', home, 'gemini-4-neon', ['--resume', r1.sessionId], env, 120_000)
    check('gemini-key: s1, s2, and resume exit 0', r1.status === 0 && r2.status === 0 && rRes.status === 0, JSON.stringify({ r1, r2, rRes }))
    const rows = captured.filter(r => r.road === 'gemini-key')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    const res = rows.find(r => r.tag === 'resume')
    if (s1 && s2 && res) {
      const i1 = String(s1.body.system_instruction ?? '')
      const i2 = String(s2.body.system_instruction ?? '')
      check('gemini-key: tools and system_instruction are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && i1 === i2 && i1.length > 0, JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), i1Hash: sha(i1), i2Hash: sha(i2) }))
      check('gemini-key: system_instruction carries product + project rules (estate, Memory, Environment, Runtime posture, gitRules, Working directory)', i2.includes('# The project estate') && i2.includes('# Memory') && i2.includes('# Environment') && i2.includes('# Runtime posture') && i2.includes('gitRules:') && i2.indexOf('Working directory:') > 0, JSON.stringify({ len: i2.length, hasPosture: i2.includes('# Runtime posture'), hasGitRules: i2.includes('gitRules:') }))
      check('gemini-key: second session first request reads the cached prefix (total_cached_tokens > 0)', s2.cacheRead > 0 && s2.cacheWrite === 0, JSON.stringify({ cacheRead: s2.cacheRead, cacheWrite: s2.cacheWrite }))
      const leaks = [...prefixLeaks(i1, s1.sessionId), ...prefixLeaks(i2, s2.sessionId)]
      check('gemini-key: system_instruction carries no session-scoped facts', leaks.length === 0, JSON.stringify(leaks))
      const resWire = JSON.stringify(res.body)
      check('gemini-key: resumed session sends # Lineage and Scratchpad directory exactly once', countOccurrences(resWire, '# Lineage') === 1 && countOccurrences(resWire, 'Scratchpad directory:') === 1, JSON.stringify({ lineage: countOccurrences(resWire, '# Lineage'), scratch: countOccurrences(resWire, 'Scratchpad directory:') }))
    }
  }

  console.log('\n5. OpenRouter chat completions (openrouter/deepseek/deepseek-v3.2): second system message slot')
  {
    const home = join(root, 'openrouter-key')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const env = { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `http://127.0.0.1:${server.port}/api/v1`, MERCURY_TOOL_SEARCH: 'off' }
    const r1 = await runCli('openrouter', 's1', home, 'openrouter/deepseek/deepseek-v3.2', [], env, 0)
    makeCommit('between-openrouter')
    const r2 = await runCli('openrouter', 's2', home, 'openrouter/deepseek/deepseek-v3.2', [], env, 60_000)
    check('openrouter: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'openrouter')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const m2 = (s2.body.messages as Array<{ role?: string; content?: unknown }>) ?? []
      const sys1Text = typeof m2[1]?.content === 'string' ? m2[1].content : JSON.stringify(m2[1]?.content ?? '')
      check('openrouter: messages[0] is cached system prefix (byte-identical across sessions) and messages[1] is uncached second system message with session facts', s2.cacheRead > 0 && m2[0]?.role === 'system' && m2[1]?.role === 'system' && sys1Text.includes('# Lineage') && sys1Text.includes('Scratchpad directory:') && !JSON.stringify(m2[1]?.content).includes('cache_control'), JSON.stringify({ cacheRead: s2.cacheRead, roles: m2.slice(0, 3).map(m => m.role) }))
    }
  }

  console.log('\n6. Mid-session road switch: Anthropic -> OpenAI -> Gemini in one session')
  {
    const home = join(root, 'road-switch')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    const env = {
      ANTHROPIC_API_KEY: 'sk-ant-fixture-not-real-000000000000',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      OPENAI_API_KEY: 'proof-key-openai-not-real',
      MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1`,
      GEMINI_API_KEY: 'fixture-gemini-key-not-real',
      MERCURY_GEMINI_API_BASE: `http://127.0.0.1:${server.port}/v1beta`,
    }
    const rA = await runCli('switch-anth', 'anth', home, 'claude-fable-5-2', [], env, 0)
    const rO = await runCli('switch-openai', 'oai', home, 'gpt-6-sol', ['--resume', rA.sessionId], env, 30_000)
    const rG = await runCli('switch-gemini', 'gem', home, 'gemini-4-neon', ['--resume', rA.sessionId], env, 60_000)
    check('road-switch: Anthropic -> OpenAI -> Gemini all exit 0', rA.status === 0 && rO.status === 0 && rG.status === 0, JSON.stringify({ rA, rO, rG }))
    const oReq = captured.find(r => r.road === 'switch-openai')?.body
    const gReq = captured.find(r => r.road === 'switch-gemini')?.body
    if (oReq && gReq) {
      const oWire = JSON.stringify(oReq)
      const gWire = JSON.stringify(gReq)
      const oFacts = ((oReq.input as Array<{ role?: string }>) ?? []).find(item => JSON.stringify(item).includes('# Lineage'))
      check('road-switch: OpenAI carries session facts exactly once in developer role after switching from Anthropic', oFacts?.role === 'developer' && countOccurrences(oWire, '# Lineage') === 1 && countOccurrences(oWire, 'Scratchpad directory:') === 1, JSON.stringify({ factsRole: oFacts?.role, lineage: countOccurrences(oWire, '# Lineage'), scratch: countOccurrences(oWire, 'Scratchpad directory:') }))
      check('road-switch: Gemini carries session facts exactly once after switching from OpenAI', countOccurrences(gWire, '# Lineage') === 1 && countOccurrences(gWire, 'Scratchpad directory:') === 1, JSON.stringify({ lineage: countOccurrences(gWire, '# Lineage'), scratch: countOccurrences(gWire, 'Scratchpad directory:') }))
    }
  }

  console.log('\n7. Compaction (fold) on OpenAI (gpt-6-sol): session block present exactly once after fold')
  {
    const home = join(root, 'openai-fold')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`openai:127.0.0.1:${server.port}`]: { verdict: 'openai-native', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))
    currentRoad = 'openai-fold'
    currentTag = 'fold'
    const runner = hostRunner({
      dist: builtDist(),
      node: nodeBinPath(),
      cwd: project,
      home,
      argv: ['--model', 'gpt-6-sol', '--allowed-tools', 'ContextLeft', 'Read'],
      env: {
        HOME: root,
        TERM: 'dumb',
        MERCURY_CONFIG_DIR: home,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        MERCURY_STRICT_PREFIX_CHECK: '1',
        MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7',
        MERCURY_COMPACT_KEEP_TAIL: '0',
        OPENAI_API_KEY: 'proof-key-openai-not-real',
        MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1`,
        TMPDIR: tmpdir(),
      },
      report: () => {},
    })
    try {
      await runner.initialize()
      await runner.prompt('Check the remaining context, then read README.md and fold.')
      const turn1 = (await runner.waitFor('openai fold turn 1', row => row.type === 'outcome' && row.turn === 1, 90_000)) as { status?: string }
      check('openai-fold: turn with compaction completes', turn1.status === 'completed', JSON.stringify(turn1))
    } finally {
      await runner.stop()
    }
    const foldReqs = captured.filter(r => r.road === 'openai-fold' && !JSON.stringify(r.body).includes('Produce the summary now.'))
    const [first, afterCall, afterFold] = foldReqs
    check('openai-fold: a direct ContextLeft call reuses the prompt prefix written on the first request',
      foldReqs.length === 3 && first !== undefined && afterCall !== undefined && first.cacheWrite > 0 && afterCall.cacheRead > 0 &&
      (first.body.tools as { name?: string }[]).some(tool => tool.name === 'ContextLeft') && JSON.stringify(afterCall.body.input).includes('Context:') &&
      foldReqs.every(r => r.body.prompt_cache_key === first.body.prompt_cache_key && sha(r.body.tools) === sha(first.body.tools) && sha((r.body.input as ResponsesItem[])[0]) === sha((first.body.input as ResponsesItem[])[0])),
      JSON.stringify(foldReqs.map(r => [r.body.prompt_cache_key, r.cacheRead, r.cacheWrite])))
    const postFold = afterFold?.body
    if (afterFold && postFold) {
      const wire = JSON.stringify(postFold)
      const input = (postFold.input as Array<{ role?: string; content?: Array<{ text?: string }> }>) ?? []
      const facts = input.find(item => JSON.stringify(item).includes('# Lineage'))
      const firstUserText = JSON.stringify(input.find(item => item.role === 'user') ?? {})
      check('openai-fold: after compaction, developer session block appears exactly once and first user message is the fold summary', foldReqs.length >= 2 && facts?.role === 'developer' && countOccurrences(wire, '# Lineage') === 1 && countOccurrences(wire, 'Scratchpad directory:') === 1 && firstUserText.includes('context window turned over'), JSON.stringify({ reqs: foldReqs.length, factsRole: facts?.role, lineage: countOccurrences(wire, '# Lineage'), scratch: countOccurrences(wire, 'Scratchpad directory:'), summary: firstUserText.includes('context window turned over') }))
      check('openai-fold: the first request after the compaction reads the shared prefix where its breakpoint ends it', foldReqs.length >= 2 && afterFold.cacheRead > 0 && afterFold.readAt === 'explicit breakpoint', JSON.stringify({ reqs: foldReqs.length, cacheRead: afterFold.cacheRead, readAt: afterFold.readAt }))
    }
  }

  console.log('\n8. OpenAI API key (gpt-6-sol) with routing.openai.promptCacheTtl 12h: two sessions 1 minute apart')
  {
    const home = join(root, 'openai-key-12h')
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ routing: { openai: { promptCacheTtl: '12h' } } }))
    const env = { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
    const r1 = await runCli('openai-key-12h', 's1', home, 'gpt-6-sol', [], env, 0)
    makeCommit('between-openai-12h')
    const r2 = await runCli('openai-key-12h', 's2', home, 'gpt-6-sol', [], env, 60_000)
    check('openai-key-12h: both sessions exit 0', r1.status === 0 && r2.status === 0, JSON.stringify({ r1, r2 }))
    const rows = captured.filter(r => r.road === 'openai-key-12h')
    const s1 = rows.find(r => r.tag === 's1')
    const s2 = rows.find(r => r.tag === 's2')
    if (s1 && s2) {
      const first = (row: Captured): ResponsesItem | undefined => (row.body.input as ResponsesItem[] | undefined)?.[0]
      const mark = JSON.stringify(first(s2)?.content?.[0]?.prompt_cache_breakpoint ?? null)
      check('openai-key-12h: tools and the first developer message, marked { mode: explicit, ttl: 12h }, are byte-identical across sessions', sha(s1.body.tools) === sha(s2.body.tools) && sha(first(s1)) === sha(first(s2)) && first(s2)?.role === 'developer' && mark === '{"mode":"explicit","ttl":"12h"}', JSON.stringify({ toolsEq: sha(s1.body.tools) === sha(s2.body.tools), d1: sha(first(s1)), d2: sha(first(s2)), mark }))
      check('openai-key-12h: the first session writes the prefix for 12 hours and the second reads it where its breakpoint ends it', (s1.cacheWrite12h ?? 0) > 0 && s2.cacheRead === s1.cacheWrite12h && s2.readAt === 'explicit breakpoint' && s2.cacheWrite12h === 0, JSON.stringify({ wrote12h: s1.cacheWrite12h, read: s2.cacheRead, readAt: s2.readAt, wroteAgain12h: s2.cacheWrite12h }))
    }
  }
} finally {
  server.stop(true)
  removeScratch(root)
}

console.log(`\nprove-slow-shared-prefix-across-sessions: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
