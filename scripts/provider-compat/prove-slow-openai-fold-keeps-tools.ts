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
const WHERE =
  'on the OpenAI Responses road with hosted tool_search, carryFoldPrefix in src/engine/compaction/cacheEpoch.ts and planToolPayload in src/models/roads/toolEconomy.ts must keep loaded deferred tools deferred in tools, and prepareTurn.ts / responsesBridge.ts must carry them across the fold as a developer additional_tools input item after the leading messages openaiSystemText.ts decides'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Tool = { type?: string; name?: string; defer_loading?: boolean; description?: string; parameters?: unknown; strict?: boolean }
type InputItem = { type?: string; role?: string; call_id?: string; output?: unknown; tools?: Tool[]; content?: unknown }
type Body = { model?: string; tools?: Tool[]; input?: InputItem[] }

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 12)
const sse = (events: unknown[]): Response =>
  new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

function responseEvents(
  model: string,
  items: Array<
    | { kind: 'text'; text: string }
    | { kind: 'tool_search'; paths: string[]; loaded: Tool[] }
    | { kind: 'call'; id: string; name: string; args: Record<string, unknown> }
  >,
  inputTokens = 120,
): unknown[] {
  const responseId = `resp_${randomUUID()}`
  const events: unknown[] = [{ type: 'response.created', response: { id: responseId, model } }]
  for (const item of items) {
    if (item.kind === 'tool_search') {
      events.push({
        type: 'response.output_item.done',
        item: {
          type: 'tool_search_call',
          execution: 'server',
          call_id: null,
          status: 'completed',
          arguments: { paths: item.paths },
        },
      })
      events.push({
        type: 'response.output_item.done',
        item: {
          type: 'tool_search_output',
          execution: 'server',
          call_id: null,
          status: 'completed',
          tools: item.loaded,
        },
      })
    } else if (item.kind === 'call') {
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

function additionalToolsOf(body: Body | undefined): Array<{ index: number; item: InputItem }> {
  const out: Array<{ index: number; item: InputItem }> = []
  for (const [index, item] of (body?.input ?? []).entries()) {
    if (item.type === 'additional_tools') out.push({ index, item })
  }
  return out
}

const isDeferredOnWire = (body: Body | undefined, name: string): boolean =>
  (body?.tools ?? []).some(tool => tool.type === 'function' && tool.name === name && tool.defer_loading === true)
const isListedFullOnWire = (body: Body | undefined, name: string): boolean =>
  (body?.tools ?? []).some(tool => tool.type === 'function' && tool.name === name && tool.defer_loading !== true)
const hasHostedSearch = (body: Body | undefined): boolean =>
  (body?.tools ?? []).some(tool => tool.type === 'tool_search')

async function drive(mode: 'openai-native' | 'text', live?: { current: number; maximum?: number; served?: boolean }): Promise<{ main: Body[]; summarySeen: number }> {
  const MODEL = live ? 'gpt-6.3-astra' : 'gpt-6-sol'
  const main: Body[] = []
  let summarySeen = 0
  let step = 0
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
      if (raw.includes(HANDOFF_ASK_MARK)) {
        return Response.json({ error: { message: 'no handoff note in fixture' } }, { status: 400 })
      }
      if (raw.includes('Produce the summary now.')) {
        summarySeen += 1
        return sse(responseEvents(MODEL, [{ kind: 'text', text: 'Where Work Stands: ContextLeft was loaded and note.txt was read.' }]))
      }
      main.push(body)
      step += 1
      if (mode === 'openai-native') {
        if (step === 1) {
          const toolDef = (body.tools ?? []).find(tool => tool.type === 'function' && tool.name === CARRIED)
          return sse(
            responseEvents(MODEL, [
              ...(toolDef ? [{ kind: 'tool_search' as const, paths: [CARRIED], loaded: [toolDef] }] : []),
              { kind: 'call', id: 'call_before_fold', name: CARRIED, args: {} },
            ]),
          )
        }
        if (live) return sse(responseEvents(MODEL, step === 2 ? [{ kind: 'call', id: 'measure', name: CARRIED, args: {} }] : [{ kind: 'text', text: 'READ' }]))
        if (step === 2) {
          return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_read_note', name: 'Read', args: { file_path: 'note.txt' } }], 150_000))
        }
        if (step === 3) {
          return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_after_fold', name: CARRIED, args: {} }]))
        }
        if (step === 4) {
          return sse(responseEvents(MODEL, [{ kind: 'text', text: 'FOLD-ONE-DONE' }]))
        }
        return sse(responseEvents(MODEL, [{ kind: 'text', text: 'TURN-TWO-DONE' }]))
      }
      if (step === 1) {
        return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_search_text', name: 'ToolSearch', args: { query: `select:${CARRIED}` } }]))
      }
      if (step === 2) {
        return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_before_fold', name: CARRIED, args: {} }]))
      }
      if (step === 3) {
        return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_read_note', name: 'Read', args: { file_path: 'note.txt' } }], 150_000))
      }
      if (step === 4) {
        return sse(responseEvents(MODEL, [{ kind: 'call', id: 'call_after_fold', name: CARRIED, args: {} }]))
      }
      if (step === 5) {
        return sse(responseEvents(MODEL, [{ kind: 'text', text: 'FOLD-ONE-DONE' }]))
      }
      return sse(responseEvents(MODEL, [{ kind: 'text', text: 'TURN-TWO-DONE' }]))
    },
  })

  const root = mkdtempSync(join(tmpdir(), `openai-fold-${mode}-`))
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  writeFileSync(join(cwd, 'note.txt'), 'synthetic note for openai fold\n')
  if (mode === 'openai-native') {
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

  const runner = hostRunner({
    dist: builtDist(),
    node: nodeBinPath(),
    cwd,
    home,
    argv: ['--model', live?.served ? `${MODEL}[served]` : MODEL, '--allowed-tools', 'ToolSearch', 'Read', CARRIED],
    env: {
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      ...(live ? { MERCURY_UPDATE_NOTICE: '0', MERCURY_UPDATE_API_BASE_URL: 'http://127.0.0.1:1' } : { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7' }),
      MERCURY_COMPACT_KEEP_TAIL: '0',
      OPENAI_API_KEY: 'proof-key-openai-not-real',
      MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1`,
      TMPDIR: tmpdir(),
    },
    report: () => {},
  })

  try {
    await runner.initialize().catch(error => { throw new Error(runner.stderr() || String(error)) })
    await runner.prompt(`Load ${CARRIED}, call it, read note.txt, then call ${CARRIED} again.`)
    const turn1 = (await runner.waitFor(`${mode} turn 1 ends`, row => row.type === 'outcome' && row.turn === 1, 90_000)) as { status?: string }
    if (live) return { main, summarySeen }
    check(`${mode}: turn 1 (with fold) completes`, turn1.status === 'completed', JSON.stringify(turn1))
    await runner.prompt('And now?')
    const turn2 = (await runner.waitFor(`${mode} turn 2 ends`, row => row.type === 'outcome' && row.turn === 2, 90_000)) as { status?: string }
    check(`${mode}: turn 2 after fold completes`, turn2.status === 'completed', JSON.stringify(turn2))
  } finally {
    await runner.stop()
    server.stop(true)
    removeScratch(root)
  }
  return { main, summarySeen }
}

for (const [live, window, line] of [
  [{ current: 1_050_000 }, 1_050_000, 879_000],
  [{ current: 272_000, maximum: 872_000 }, 872_000, 829_000],
  [{ current: 272_000, maximum: 872_000, served: true }, 272_000, 229_000],
] as const) {
  const { main } = await drive('openai-native', live)
  const output = callOutputOf(main[2], 'measure') ?? ''
  const count = (n?: string) => Number(n?.replaceAll(',', ''))
  const context = /Context: ([\d,]+) of ([\d,]+)/.exec(output)
  const left = /Left until the fold \(autocompact\): ([\d,]+)/.exec(output)
  check(`Astra: the ${window} window folds at ${line} with room for a reply`, count(context?.[2]) === window && count(context?.[1]) + count(left?.[1]) === line, output)
}

console.log('\nopenai-native: hosted tool_search across a compaction')
{
  const { main, summarySeen } = await drive('openai-native')
  check('openai-native: compaction ran once and 5 main requests were captured', summarySeen === 1 && main.length === 5, JSON.stringify({ summarySeen, main: main.length }))
  if (main.length === 5) {
    const [req1, req2, postFold1, postFold2, turn2] = main as [Body, Body, Body, Body, Body]
    check('openai-native: before the fold, tools carry hosted tool_search and ContextLeft is deferred', hasHostedSearch(req1) && isDeferredOnWire(req1, CARRIED) && isDeferredOnWire(req2, CARRIED), JSON.stringify({ hosted: hasHostedSearch(req1), deferred1: isDeferredOnWire(req1, CARRIED), deferred2: isDeferredOnWire(req2, CARRIED) }))
    check('openai-native: across the fold, tools stay byte-for-byte identical with ContextLeft still deferred', hash(postFold1.tools) === hash(req2.tools) && isDeferredOnWire(postFold1, CARRIED), JSON.stringify({ beforeHash: hash(req2.tools), afterHash: hash(postFold1.tools), deferredAfter: isDeferredOnWire(postFold1, CARRIED), fullAfter: isListedFullOnWire(postFold1, CARRIED) }))
    check(
      'openai-native: across the fold, the first developer message stays byte-for-byte identical, its prompt_cache_breakpoint with it',
      postFold1.input?.[0]?.role === 'developer' && JSON.stringify(postFold1.input[0]).includes('"prompt_cache_breakpoint":{"mode":"explicit"}') && hash(postFold1.input[0]) === hash(req2.input?.[0]),
      JSON.stringify({ role0: postFold1.input?.[0]?.role, before: hash(req2.input?.[0]), after: hash(postFold1.input?.[0]) }),
    )
    const added1 = additionalToolsOf(postFold1)
    const carriedDef = added1[0]?.item.tools?.find(tool => tool.type === 'function' && tool.name === CARRIED)
    check(
      'openai-native: first request after the fold carries one developer additional_tools item with ContextLeft immediately callable',
      added1.length === 1 && added1[0]!.item.role === 'developer' && carriedDef !== undefined && carriedDef.defer_loading !== true && added1[0]!.item.tools?.length === 1,
      JSON.stringify(added1),
    )
    const at = added1[0]?.index ?? -1
    const leadingAfter = (postFold1.input ?? []).slice(0, Math.max(at, 0))
    const leadingBefore = (req2.input ?? []).slice(0, Math.max(at, 0))
    check(
      'openai-native: the item follows the leading messages, which are byte-for-byte those sent before the fold, and is exactly type, role and tools, with no prompt_cache_breakpoint',
      at > 0 &&
        leadingAfter.every(item => item.type === 'message') &&
        hash(leadingAfter) === hash(leadingBefore) &&
        Object.keys(added1[0]?.item ?? {}).sort().join(',') === 'role,tools,type',
      JSON.stringify({ at, before: hash(leadingBefore), after: hash(leadingAfter), keys: Object.keys(added1[0]?.item ?? {}) }),
    )
    const afterCallResult = callOutputOf(postFold2, 'call_after_fold')
    check('openai-native: ContextLeft called after the fold runs without error', afterCallResult !== null && !afterCallResult.includes('is_error'), String(afterCallResult))
    const added2 = additionalToolsOf(postFold2)
    const added3 = additionalToolsOf(turn2)
    check(
      'openai-native: tools and additional_tools stay at the same position and bytes across later post-fold turns',
      hash(postFold2.tools) === hash(postFold1.tools) &&
        hash(turn2.tools) === hash(postFold1.tools) &&
        added2.length === 1 &&
        added3.length === 1 &&
        added2[0]!.index === added1[0]?.index &&
        added3[0]!.index === added1[0]?.index &&
        hash(added2[0]!.item) === hash(added1[0]?.item) &&
        hash(added3[0]!.item) === hash(added1[0]?.item),
      JSON.stringify({ idx: [added1[0]?.index, added2[0]?.index, added3[0]?.index], hashes: [hash(added1[0]?.item), hash(added2[0]?.item), hash(added3[0]?.item)] }),
    )
  }
}

console.log('\ntext form: unprobed OpenAI gateway across a compaction')
{
  const { main, summarySeen } = await drive('text')
  check('text: compaction ran once and 6 main requests were captured', summarySeen === 1 && main.length === 6, JSON.stringify({ summarySeen, main: main.length }))
  if (main.length === 6) {
    const postFold1 = main[3]!
    const postFold2 = main[4]!
    check('text: first request after the fold lists ContextLeft in full with no hosted tool_search and no additional_tools item', !hasHostedSearch(postFold1) && isListedFullOnWire(postFold1, CARRIED) && additionalToolsOf(postFold1).length === 0, JSON.stringify({ hosted: hasHostedSearch(postFold1), listed: isListedFullOnWire(postFold1, CARRIED), added: additionalToolsOf(postFold1).length }))
    const afterCallResult = callOutputOf(postFold2, 'call_after_fold')
    check('text: ContextLeft called after the fold runs without error', afterCallResult !== null && !afterCallResult.includes('is_error'), String(afterCallResult))
  }
}

console.log(`\nprove-slow-openai-fold-keeps-tools: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
