#!/usr/bin/env bun
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const GEMINI_MODEL = 'gemini-4-neon'
const ANTHROPIC_MODEL = 'claude-fable-5-2'
const CARRIED = 'ContextLeft'
const WHERE =
  'on gemini-native, extractDiscoveredToolNames (src/engine/messages/toolSearch.ts) must read geminiProviderTurn tool_search steps, toolEconomy.ts/cacheEpoch.ts must keep loaded tools deferred across fold, and buildGeminiInteractionsRequest (src/models/roads/gemini/geminiInteractionsCodec.ts) must add one post-fold line naming them and saying each must be searched again (gated strictly to gemini-native when loaded tools exist)'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 12)

type GeminiTool = { type?: string; name?: string; defer_loading?: boolean }
type GeminiBody = { model?: string; system_instruction?: string; tools?: GeminiTool[]; input?: Array<Record<string, unknown>> }

function geminiSse(
  model: string,
  steps: Array<
    | { kind: 'text'; text: string }
    | { kind: 'search'; names: string[] }
    | { kind: 'call'; id: string; name: string; args: Record<string, unknown> }
  >,
  inputTokens = 180,
): Response {
  const id = `int_${randomUUID()}`
  const events: Array<[string, unknown]> = []
  let index = 0
  for (const step of steps) {
    if (step.kind === 'search') {
      const callId = `ts_${randomUUID().slice(0, 8)}`
      events.push(['step.start', { event_type: 'step.start', index, step: { type: 'tool_search_call', id: callId, arguments: { function_names: step.names } } }])
      events.push(['step.stop', { event_type: 'step.stop', index }])
      index++
      events.push(['step.start', { event_type: 'step.start', index, step: { type: 'tool_search_result', call_id: callId, result: step.names.map(name => ({ type: 'function', name })) } }])
      events.push(['step.stop', { event_type: 'step.stop', index }])
      index++
    } else if (step.kind === 'call') {
      events.push(['step.start', { event_type: 'step.start', index, step: { type: 'function_call', id: step.id, name: step.name, arguments: step.args } }])
      events.push(['step.stop', { event_type: 'step.stop', index }])
      index++
    } else {
      events.push(['step.start', { event_type: 'step.start', index, step: { type: 'model_output', content: [] } }])
      events.push(['step.delta', { event_type: 'step.delta', index, delta: { type: 'text', text: step.text } }])
      events.push(['step.stop', { event_type: 'step.stop', index }])
      index++
    }
  }
  events.push(['interaction.completed', { event_type: 'interaction.completed', interaction: { id, model, status: 'completed', usage: { initial_input_tokens: inputTokens, total_input_tokens: inputTokens, total_output_tokens: 20, total_cached_tokens: 0 } } }])
  return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

const isSummaryRequest = (raw: string): boolean => raw.includes('Produce the summary now.')

const NOTE_RE = /deferred again after compaction|search for each.*before calling it/i

async function driveGemini(loadDeferredTool: boolean): Promise<{ main: GeminiBody[]; summarySeen: number }> {
  const main: GeminiBody[] = []
  let summarySeen = 0
  let step = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      if (request.method === 'GET') {
        if (path.includes('/models')) return Response.json({ models: [{ name: `models/${GEMINI_MODEL}`, inputTokenLimit: 1_000_000, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }] })
        return Response.json({})
      }
      const raw = await request.text()
      if (path.includes('countTokens')) return Response.json({ totalTokens: 100 })
      if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
      const body = JSON.parse(raw) as GeminiBody
      if (isSummaryRequest(raw)) {
        summarySeen++
        return geminiSse(GEMINI_MODEL, [{ kind: 'text', text: 'Where Work Stands: earlier work folded cleanly.' }])
      }
      main.push(body)
      step++
      if (loadDeferredTool) {
        if (step === 1) {
          return geminiSse(GEMINI_MODEL, [
            { kind: 'search', names: [CARRIED] },
            { kind: 'call', id: 'call_ctx_before', name: CARRIED, args: {} },
          ])
        }
        if (step === 2) {
          return geminiSse(GEMINI_MODEL, [{ kind: 'call', id: 'call_read_note', name: 'Read', args: { file_path: 'note.txt' } }], 150_000)
        }
        if (step === 3) return geminiSse(GEMINI_MODEL, [{ kind: 'text', text: 'POST-FOLD-ONE' }])
        return geminiSse(GEMINI_MODEL, [{ kind: 'text', text: 'POST-FOLD-TWO' }])
      }
      if (step === 1) {
        return geminiSse(GEMINI_MODEL, [{ kind: 'call', id: 'call_read_only', name: 'Read', args: { file_path: 'note.txt' } }], 150_000)
      }
      return geminiSse(GEMINI_MODEL, [{ kind: 'text', text: 'POST-FOLD-NO-TOOLS' }])
    },
  })

  const root = mkdtempSync(join(tmpdir(), `gemini-fold-note-${loadDeferredTool ? 'with' : 'none'}-`))
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  writeFileSync(join(cwd, 'note.txt'), 'synthetic note for gemini fold\n')

  const runner = hostRunner({
    dist: builtDist(),
    node: nodeBinPath(),
    cwd,
    home,
    argv: ['--model', GEMINI_MODEL, '--allowed-tools', 'Read', CARRIED],
    env: {
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7',
      MERCURY_COMPACT_KEEP_TAIL: '0',
      GEMINI_API_KEY: 'fixture-gemini-key-not-real',
      MERCURY_GEMINI_API_BASE: `http://127.0.0.1:${server.port}/v1beta`,
      TMPDIR: tmpdir(),
    },
    report: () => {},
  })
  try {
    await runner.initialize()
    await runner.prompt('Run turn 1 and fold.')
    const turn1 = (await runner.waitFor('gemini turn 1 ends', row => row.type === 'outcome' && row.turn === 1, 90_000)) as { status?: string }
    check(`gemini-native (${loadDeferredTool ? 'with tool' : 'no tool'}): turn 1 completes`, turn1.status === 'completed', JSON.stringify(turn1))
    if (loadDeferredTool) {
      await runner.prompt('Second turn after fold.')
      const turn2 = (await runner.waitFor('gemini post-fold turn 2 ends', row => row.type === 'outcome' && row.turn === 2, 90_000)) as { status?: string }
      check('gemini-native (with tool): post-fold turn 2 completes', turn2.status === 'completed', JSON.stringify(turn2))
    }
  } finally {
    await runner.stop()
    server.stop(true)
    removeScratch(root)
  }
  return { main, summarySeen }
}

async function driveAnthropic(): Promise<{ main: Array<Record<string, unknown>>; summarySeen: number }> {
  const main: Array<Record<string, unknown>> = []
  let summarySeen = 0
  let step = 0
  const anthSse = (content: Array<Record<string, unknown>>, inputTokens = 100): Response => {
    const events: Array<[string, unknown]> = [
      ['message_start', { type: 'message_start', message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: ANTHROPIC_MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 10 } } }],
    ]
    let stopReason = 'end_turn'
    content.forEach((block, index) => {
      if (block.type === 'tool_use') {
        stopReason = 'tool_use'
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }])
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) } }])
        events.push(['content_block_stop', { type: 'content_block_stop', index }])
      } else {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }])
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: String(block.text ?? '') } }])
        events.push(['content_block_stop', { type: 'content_block_stop', index }])
      }
    })
    events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 10 } }])
    events.push(['message_stop', { type: 'message_stop' }])
    return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      if (request.method === 'GET') return Response.json({})
      const raw = await request.text()
      if (path.includes('count_tokens')) return Response.json({ input_tokens: 100 })
      if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
      const body = JSON.parse(raw) as Record<string, unknown>
      if (isSummaryRequest(raw)) {
        summarySeen++
        return anthSse([{ type: 'text', text: '<summary>Folded earlier Anthropic work.</summary>' }])
      }
      main.push(body)
      step++
      if (step === 1) return anthSse([{ type: 'tool_use', id: 'tu_search', name: 'ToolSearch', input: { query: `select:${CARRIED}` } }])
      if (step === 2) return anthSse([{ type: 'tool_use', id: 'tu_ctx', name: CARRIED, input: {} }])
      if (step === 3) return anthSse([{ type: 'tool_use', id: 'tu_read', name: 'Read', input: { file_path: 'note.txt' } }], 150_000)
      return anthSse([{ type: 'text', text: 'ANTH-POST-FOLD' }])
    },
  })

  const root = mkdtempSync(join(tmpdir(), 'anth-fold-check-'))
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  writeFileSync(join(cwd, 'note.txt'), 'synthetic note for anthropic fold\n')
  writeFileSync(join(home, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [`127.0.0.1:${server.port}`]: { verdict: 'block', evidence: 'fixture', status: 200, probedAt: new Date().toISOString() } } }))

  const runner = hostRunner({
    dist: builtDist(),
    node: nodeBinPath(),
    cwd,
    home,
    argv: ['--model', ANTHROPIC_MODEL, '--allowed-tools', 'ToolSearch', 'Read', CARRIED],
    env: {
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7',
      MERCURY_COMPACT_KEEP_TAIL: '0',
      ANTHROPIC_API_KEY: 'sk-ant-fixture-not-real-000000000000',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      TMPDIR: tmpdir(),
    },
    report: () => {},
  })
  try {
    await runner.initialize()
    await runner.prompt('Search ContextLeft, read note.txt, fold.')
    const turn1 = (await runner.waitFor('anthropic turn 1 ends', row => row.type === 'outcome' && row.turn === 1, 90_000)) as { status?: string }
    check('anthropic: turn 1 completes', turn1.status === 'completed', JSON.stringify(turn1))
  } finally {
    await runner.stop()
    server.stop(true)
    removeScratch(root)
  }
  return { main, summarySeen }
}

console.log('\n1. Gemini key (gemini-native) fold WITH loaded deferred tool ContextLeft')
{
  const { main, summarySeen } = await driveGemini(true)
  check('gemini-native with tool: fold ran and sent post-fold turns', summarySeen >= 1 && main.length >= 4, JSON.stringify({ summarySeen, count: main.length }))
  const pre = main[0]
  const post1 = main[2]
  const post2 = main[3]
  if (pre && post1 && post2) {
    const preDeferred = (pre.tools ?? []).some(t => t.type === 'function' && t.name === CARRIED && t.defer_loading === true)
    const postDeferred = (post1.tools ?? []).some(t => t.type === 'function' && t.name === CARRIED && t.defer_loading === true)
    check('gemini-native with tool: tools stay byte-identical across the fold (ContextLeft stays deferred)', preDeferred && postDeferred && hash(pre.tools) === hash(post1.tools), JSON.stringify({ preDeferred, postDeferred, preHash: hash(pre.tools), postHash: hash(post1.tools) }))
    const postInputText = JSON.stringify(post1.input ?? [])
    check('gemini-native with tool: post-fold context names ContextLeft and says it must be searched again before calling it', postInputText.includes(CARRIED) && NOTE_RE.test(postInputText), postInputText.slice(0, 500))
    const post1First = (post1.input?.[0] as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? ''
    const post2First = (post2.input?.[0] as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? ''
    check('gemini-native with tool: post-fold tools and reload note stay identical on the following turn', hash(post1.tools) === hash(post2.tools) && post1First === post2First && NOTE_RE.test(post1First), JSON.stringify({ t1: hash(post1.tools), t2: hash(post2.tools), post1First, post2First }))
  }
}

console.log('\n2. Gemini key (gemini-native) fold WITH NO loaded deferred tools')
{
  const { main, summarySeen } = await driveGemini(false)
  check('gemini-native no tool: fold ran and sent post-fold turn', summarySeen >= 1 && main.length >= 2, JSON.stringify({ summarySeen, count: main.length }))
  const post = main[1]
  if (post) {
    const postInputText = JSON.stringify(post.input ?? [])
    check('gemini-native no tool: post-fold context adds no deferred-tools re-search line', !NOTE_RE.test(postInputText), postInputText.slice(0, 500))
  }
}

console.log('\n3. Anthropic key (block) fold WITH loaded deferred tool ContextLeft (untouched)')
{
  const { main, summarySeen } = await driveAnthropic()
  check('anthropic: fold ran and sent post-fold turn', summarySeen >= 1 && main.length >= 4, JSON.stringify({ summarySeen, count: main.length }))
  const post = main[3]
  if (post) {
    const postWire = JSON.stringify(post)
    const tools = (post.tools as Array<{ name?: string; defer_loading?: boolean }>) ?? []
    const carriedDeferred = tools.some(t => t.name === CARRIED && t.defer_loading === true)
    const hasToolReference = postWire.includes('"type":"tool_reference"') && postWire.includes(`"tool_name":"${CARRIED}"`)
    check('anthropic: ContextLeft stays deferred with tool_reference (#161) and no Gemini re-search line appears', carriedDeferred && hasToolReference && !NOTE_RE.test(postWire), JSON.stringify({ carriedDeferred, hasToolReference }))
  }
}

console.log(`\nprove-slow-gemini-fold-note: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
