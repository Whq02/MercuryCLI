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

const CARRIED = 'ContextLeft'
const CONNECT = 'mcp__app__connect'
const OPEN = 'mcp__app__document_open'
const WHERE = 'deferralWire.ts selects late-only lookup for OpenAI from GPT-5.4. toolEconomy.ts keeps the initial schemas and appends only a newly admitted tool; cacheEpoch.ts carries them through compaction.'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Tool = { type?: string; name?: string; defer_loading?: boolean; description?: string; parameters?: unknown; strict?: boolean }
type InputItem = { type?: string; role?: string; name?: string; call_id?: string; output?: unknown; content?: unknown }
type Body = { model?: string; tools?: Tool[]; input?: InputItem[]; instructions?: string; prompt_cache_key?: string }
type Mode = 'previously-probed' | 'unprobed' | 'inline' | 'older' | 'late'
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '')

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 12)
const sse = (events: unknown[]): Response =>
  new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

function responseEvents(
  model: string,
  items: Array<
    | { kind: 'text'; text: string }
    | { kind: 'call'; id: string; name: string; args: Record<string, unknown> }
  >,
  inputTokens = 120,
): unknown[] {
  const responseId = `resp_${randomUUID()}`
  const events: unknown[] = [{ type: 'response.created', response: { id: responseId, model } }]
  for (const item of items) {
    if (item.kind === 'call') {
      const itemId = `fc_${item.id}`
      const serialized = JSON.stringify(item.args)
      events.push({ type: 'response.output_item.added', item: { type: 'function_call', id: itemId, call_id: item.id, name: item.name, arguments: '' } })
      events.push({ type: 'response.function_call_arguments.delta', item_id: itemId, delta: serialized })
      events.push({ type: 'response.output_item.done', item: { type: 'function_call', id: itemId, call_id: item.id, name: item.name, arguments: serialized } })
    } else {
      events.push({ type: 'response.output_text.delta', delta: item.text })
      events.push({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item.text }] } })
    }
  }
  events.push({ type: 'response.completed', response: { id: responseId, model, usage: { input_tokens: inputTokens, output_tokens: 20 } } })
  return events
}

function callOutputOf(body: Body | undefined, callId: string): string | null {
  for (const item of body?.input ?? []) {
    if (item.type === 'function_call_output' && item.call_id === callId) {
      return typeof item.output === 'string' ? item.output : JSON.stringify(item.output)
    }
  }
  return null
}

function listed(body: Body, name: string): boolean {
  return body.tools?.some(tool => tool.type === 'function' && tool.name === name && tool.parameters !== undefined && tool.defer_loading === undefined) === true
}

function checkAdmission(label: string, first: Body, next: Body, name: string): void {
  const id = `search_${name}`
  const search = next.input?.find(item => item.type === 'function_call' && item.call_id === id)
  const output = callOutputOf(next, id)
  check(`${label}: ToolSearch is callable before ${name} is loaded`, listed(first, 'ToolSearch') && !first.tools?.some(tool => tool.name === name), JSON.stringify(first.tools?.map(tool => tool.name)))
  check(`${label}: the ToolSearch call replays with its text admission for ${name}`, search?.name === 'ToolSearch' && output?.includes(`Tools admitted to this session:\n- ${name}\n`) === true, String(output))
  check(`${label}: only the full definition of ${name} is appended`, listed(next, name) && next.tools?.at(-1)?.name === name && JSON.stringify(next.tools.slice(0, -1)) === JSON.stringify(first.tools), JSON.stringify(next.tools?.map(tool => tool.name)))
  const samePrefix = first.model === 'gpt-5.2'
    ? !!first.instructions && first.instructions === next.instructions
    : first.input?.[0]?.role === 'developer' && JSON.stringify(first.input[0]).includes('"prompt_cache_breakpoint":{"mode":"explicit"}') && hash(first.input[0]) === hash(next.input?.[0])
  check(`${label}: admission changes the cache key but not the leading prompt`, first.prompt_cache_key !== undefined && next.prompt_cache_key !== undefined && first.prompt_cache_key !== next.prompt_cache_key && samePrefix, JSON.stringify([first.prompt_cache_key, next.prompt_cache_key]))
  console.log(`  ${label} +${name} (UTF-8 bytes): tools ${bytes(first.tools)} -> ${bytes(next.tools)}, input ${bytes(first.input)} -> ${bytes(next.input)}, request ${bytes(first)} -> ${bytes(next)}`)
}

function checkStable(label: string, rows: Body[]): void {
  const first = rows[0]
  check(`${label}: tools and prompt_cache_key are byte-identical on every request`,
    rows.length > 1 && !!first?.tools?.length && !!first.prompt_cache_key && rows.every(row => JSON.stringify(row.tools) === JSON.stringify(first.tools) && row.prompt_cache_key === first.prompt_cache_key),
    JSON.stringify(rows.map(row => [hash(row.tools), row.prompt_cache_key])))
}

async function drive(mode: Mode, live?: { current: number; maximum?: number; served?: boolean }): Promise<{ main: Body[]; summarySeen: number }> {
  const MODEL = mode === 'older' ? 'gpt-5.2' : live ? 'gpt-6.3-astra' : 'gpt-6-sol'
  const main: Body[] = []
  let summarySeen = 0
  let step = 0
  let probes = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request) {
      if (request.method === 'GET') {
        return Response.json({
          data: [{ id: MODEL, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: live?.current ?? 1_050_000, max_context_window: live?.maximum }],
        })
      }
      const raw = await request.text()
      const body = JSON.parse(raw) as Body
      if (body.tools?.some(tool => tool.name === 'deferral_probe')) {
        probes++
        return sse(responseEvents(MODEL, [{ kind: 'text', text: 'ok' }]))
      }
      if (raw.includes(HANDOFF_ASK_MARK)) {
        return Response.json({ error: { message: 'no handoff note in fixture' } }, { status: 400 })
      }
      if (raw.includes('Produce the summary now.')) {
        summarySeen += 1
        return sse(responseEvents(MODEL, [{ kind: 'text', text: 'Where Work Stands: ContextLeft was loaded and note.txt was read.' }]))
      }
      main.push(body)
      step += 1
      const call = (id: string, name: string, args: Record<string, unknown> = {}, tokens?: number) => sse(responseEvents(MODEL, [{ kind: 'call', id, name, args }], tokens))
      const lookup = (name: string) => call(`search_${name}`, 'ToolSearch', { query: `select:${name}` })
      if (mode === 'late') {
        if (step === 1) return call('connect', CONNECT)
        if (step === 2) return lookup(OPEN)
        if (step === 3) return call('open', OPEN, { path: 'landscape.png' })
      } else if (live) {
        if (mode === 'older') {
          if (step === 1) return lookup('Skill')
          if (step === 2) return lookup(CARRIED)
        } else if (mode !== 'inline') {
          if (step === 1) return call('context', CARRIED)
          if (step === 2) return call('note', 'Read', { file_path: 'note.txt' })
        }
        if (step === (mode === 'inline' ? 1 : 3)) return call('measure', CARRIED)
      } else {
        if (step === 1) return call('call_before_fold', CARRIED)
        if (step === 2) return call('call_read_note', 'Read', { file_path: 'note.txt' }, 150_000)
        if (step === 3) return call('call_after_fold', CARRIED)
      }
      return sse(responseEvents(MODEL, [{ kind: 'text', text: 'DONE' }]))
    },
  })

  const root = mkdtempSync(join(tmpdir(), 'openai-fold-lookup-'))
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  writeFileSync(join(cwd, 'note.txt'), 'synthetic note for openai fold\n')
  if (mode === 'previously-probed') {
    writeFileSync(
      join(home, 'tool-deferral-probe.json'),
      JSON.stringify({
        version: 1,
        hosts: {
          [`openai:127.0.0.1:${server.port}`]: {
            verdict: 'openai-native',
            evidence: 'fixture probe verdict',
            status: 200,
            probedAt: new Date().toISOString(),
          },
        },
      }),
    )
  }
  const mcp = join(home, 'app.mcp.json')
  if (mode === 'late') {
    writeFileSync(mcp, JSON.stringify({ mcpServers: { app: { command: nodeBinPath(), args: [join(import.meta.dir, '../mcp/_fixture-connect-server.mjs')] } } }))
  }
  const runner = hostRunner({
    dist: builtDist(),
    node: nodeBinPath(),
    cwd,
    home,
    argv: ['--model', live?.served ? `${MODEL}[served]` : MODEL, ...(mode === 'late' ? ['--mode', 'sovereign', '--mcp', mcp, '--only-mcp'] : ['--allowed-tools', 'ToolSearch', 'Read', CARRIED])],
    env: {
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      ...(live ? { MERCURY_TOOL_DEFER_PROBE: '1', MERCURY_UPDATE_NOTICE: '0', MERCURY_UPDATE_API_BASE_URL: 'http://127.0.0.1:1' } : { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7' }),
      ...(mode === 'late' ? { MERCURY_DESKTOP_DRIVER: 'none' } : {}),
      ...(mode === 'inline' ? { MERCURY_TOOL_DEFER: '0' } : {}),
      MERCURY_COMPACT_KEEP_TAIL: '0',
      OPENAI_API_KEY: 'proof-key-openai-not-real',
      MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1`,
      TMPDIR: tmpdir(),
    },
    report: () => {},
  })

  try {
    await runner.initialize().catch(error => { throw new Error(runner.stderr() || String(error)) })
    await runner.prompt(mode === 'late' ? 'Connect to the app and open landscape.png.' : mode === 'older' ? 'Look up Skill and ContextLeft, then check the remaining context.' : 'Check context, read note.txt, and check context again.')
    const turn1 = (await runner.waitFor(`${mode} turn 1 ends`, row => row.type === 'outcome' && row.turn === 1, 90_000)) as { status?: string }
    check(`${mode}: turn 1 completes`, turn1.status === 'completed', JSON.stringify(turn1))
    if (!live) {
      await runner.prompt('And now?')
      const turn2 = (await runner.waitFor(`${mode} turn 2 ends`, row => row.type === 'outcome' && row.turn === 2, 90_000)) as { status?: string }
      check(`${mode}: turn 2 completes`, turn2.status === 'completed', JSON.stringify(turn2))
    }
    check(`${mode}: no separate gateway deferral probe`, probes === 0, String(probes))
    check(`${mode}: no hosted lookup declarations, defer marks or hosted items`, main.length > 0 && main.every(body => body.tools?.every(tool => tool.type !== 'tool_search' && tool.defer_loading === undefined) && body.input?.every(item => !['additional_tools', 'tool_search_call', 'tool_search_output'].includes(item.type ?? ''))), JSON.stringify(main.map(body => body.tools?.map(tool => tool.name ?? tool.type))))
  } finally {
    await runner.stop()
    server.stop(true)
    removeScratch(root)
  }
  return { main, summarySeen }
}

const full = await drive('inline', { current: 1_050_000 })
const inline = full.main[0]!
check('Astra: deferral off sends both tools immediately without ToolSearch and keeps the list fixed', full.main.length === 2 && listed(inline, 'Skill') && listed(inline, CARRIED) && !listed(inline, 'ToolSearch') && hash(inline.tools) === hash(full.main[1]?.tools) && inline.prompt_cache_key === full.main[1]?.prompt_cache_key && callOutputOf(full.main[1], 'measure')?.includes('Context:') === true, JSON.stringify(inline?.tools?.map(tool => tool.name)))
console.log(`  Astra in full (UTF-8 bytes): tools ${bytes(inline?.tools)}, input ${bytes(inline?.input)}, request ${bytes(inline)}`)

const older = await drive('older', { current: 400_000 })
check('GPT-5.2: two lookups and a call produce four requests', older.main.length === 4, String(older.main.length))
if (older.main.length === 4) {
  checkAdmission('GPT-5.2', older.main[0]!, older.main[1]!, 'Skill')
  checkAdmission('GPT-5.2', older.main[1]!, older.main[2]!, CARRIED)
  check('GPT-5.2: the selected tool runs', callOutputOf(older.main[3], 'measure')?.includes('Context:') === true)
  checkStable('GPT-5.2 after admission', older.main.slice(2))
}

const late = await drive('late')
check('Late MCP tool: one connect, one lookup, one open and two answers', late.main.length === 5, String(late.main.length))
if (late.main.length === 5) {
  const [first, announced, loaded, called] = late.main as [Body, Body, Body, Body, Body]
  check('The MCP tool known at start is immediately callable', listed(first, CONNECT) && callOutputOf(announced, 'connect')?.includes('connected') === true)
  check('Only the new tool is announced after connect', !JSON.stringify(first.input).includes(OPEN) && JSON.stringify(announced.input).includes(OPEN) && !JSON.stringify(announced.input).includes('held out of your tool list'))
  checkStable('MCP arrival before lookup', [first, announced])
  checkAdmission('MCP arrival', announced, loaded, OPEN)
  check('The late tool runs in the same turn', callOutputOf(called, 'open')?.includes('opened landscape.png') === true, String(callOutputOf(called, 'open')))
  checkStable('MCP tool after lookup and on the next turn', late.main.slice(2))
}

for (const [live, window, line] of [
  [{ current: 1_050_000 }, 1_050_000, 879_000],
  [{ current: 272_000, maximum: 872_000 }, 872_000, 829_000],
  [{ current: 272_000, maximum: 872_000, served: true }, 272_000, 229_000],
] as const) {
  const { main } = await drive(live.current === 1_050_000 ? 'previously-probed' : 'unprobed', live)
  check('Astra: direct calls to ContextLeft, Read, ContextLeft produce four requests', main.length === 4 && callOutputOf(main[1], 'context')?.includes('Context:') === true && callOutputOf(main[2], 'note')?.includes('synthetic note') === true, JSON.stringify(main.map(body => body.input?.at(-1)?.type)))
  const first = main[0]
  check('Astra: the initial roster is the full tool set plus ToolSearch for late arrivals', first !== undefined && listed(first, 'ToolSearch') && !JSON.stringify(first.input).includes('Deferred tools: offered') && JSON.stringify(first.tools?.filter(tool => tool.name !== 'ToolSearch')) === JSON.stringify(inline?.tools), JSON.stringify(first?.tools?.map(tool => tool.name)))
  checkStable('Astra', main)
  console.log(`  Astra (UTF-8 bytes): tools ${bytes(first?.tools)}, input ${bytes(first?.input)}, request ${bytes(first)}`)
  const output = callOutputOf(main[3], 'measure') ?? ''
  const count = (n?: string) => Number(n?.replaceAll(',', ''))
  const context = /Context: ([\d,]+) of ([\d,]+)/.exec(output)
  const left = /Left until the fold \(autocompact\): ([\d,]+)/.exec(output)
  check(`Astra: the ${window} window folds at ${line} with room for a reply`, count(context?.[2]) === window && count(context?.[1]) + count(left?.[1]) === line, output)
}

for (const mode of ['previously-probed', 'unprobed'] as const) {
  console.log(`\nOpenAI: ${mode} gateway across a compaction`)
  const { main, summarySeen } = await drive(mode)
  check(`${mode}: compaction ran once and five direct requests were captured`, summarySeen === 1 && main.length === 5, JSON.stringify({ summarySeen, main: main.length }))
  if (main.length !== 5) continue
  const [first, beforeFold, postFold, afterCall] = main as [Body, Body, Body, Body, Body]
  check(`${mode}: ContextLeft and Skill are in full at the start`, listed(first, CARRIED) && listed(first, 'Skill'))
  check(`${mode}: ${CARRIED} runs before and after the fold`, callOutputOf(beforeFold, 'call_before_fold')?.includes('Context:') === true && callOutputOf(afterCall, 'call_after_fold')?.includes('Context:') === true, String(callOutputOf(afterCall, 'call_after_fold')))
  check(`${mode}: the first request after the fold lists ${CARRIED} in full`, listed(postFold, CARRIED), JSON.stringify(postFold.tools?.map(tool => tool.name)))
  const leading = (body: Body) => body.input?.filter(item => item.role === 'developer')
  check(`${mode}: the leading developer messages and breakpoint stay byte-identical across the fold`, beforeFold.input?.[0]?.role === 'developer' && postFold.input?.[0]?.role === 'developer' && JSON.stringify(postFold.input[0]).includes('"prompt_cache_breakpoint":{"mode":"explicit"}') && hash(leading(beforeFold)) === hash(leading(postFold)), JSON.stringify([hash(leading(beforeFold)), hash(leading(postFold))]))
  checkStable(`${mode} before and after compaction and on the following turn`, main)
}

console.log(`\nprove-slow-openai-fold-keeps-tools: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
