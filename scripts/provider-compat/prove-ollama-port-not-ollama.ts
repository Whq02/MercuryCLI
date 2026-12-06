#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(process.env.MERCURY_TMPDIR ?? tmpdir(), 'ollama-port-not-ollama-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.MERCURY_HOME
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL

let failures = 0
const FIX = "Ollama is known by what only Ollama answers: ollamaTagRows in src/models/roads/openaicompat/compatWire.ts (a row of /api/tags with a digest or details), read by probeOllama and the ollama arm of probeTarget in src/models/roads/local/localDiscovery.ts and by the dialect detection of inspectCompatServer in src/models/roads/openaicompat/compatProbe.ts"
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail}; ` : ''}${FIX}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}

type Row = Record<string, unknown>
type Asked = { method: string; path: string; body?: Row }
type StandIn = { root: string; asked: Asked[]; stop(): void }
function stand(route: (method: string, path: string, body: Row | undefined) => Response): StandIn {
  const asked: Asked[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      const text = request.method === 'POST' ? await request.text() : ''
      const body = text === '' ? undefined : (JSON.parse(text) as Row)
      asked.push({ method: request.method, path, ...(body !== undefined ? { body } : {}) })
      return route(request.method, path, body)
    },
  })
  return { root: `http://127.0.0.1:${server.port}`, asked, stop: () => server.stop(true) }
}
const paths = (server: StandIn, path: string): number => server.asked.filter(row => row.path === path).length

const MODEL = 'compatible-9b'
const WINDOW = 65536
const TAG = 'qwen3.5:9b'
let READ = 'Read'
function replyTo(rows: Row[]): { reasoning: string; text?: string; call?: Row } {
  return rows.at(-1)?.role === 'tool' ? { reasoning: 'Line 41 states the number.', text: 'The number is 42.' } : { reasoning: 'I should read the file first.', call: { file_path: '/work/alpha.txt' } }
}
function compatible(): StandIn {
  const refuse = (message: string): Response => Response.json({ error: { message, type: 'invalid_request_error', param: 'messages', code: null } }, { status: 400 })
  return stand((method, path, body) => {
    if (method === 'GET' && (path === '/api/tags' || path === '/api/ps')) return Response.json({ models: [{ name: MODEL, model: MODEL }] })
    if (path === '/api/show') return Response.json({ modelfile: '', parameters: '', template: '' })
    if (method === 'GET' && path === '/api/version') return Response.json({ version: '1.2.9' })
    if (method === 'GET' && path === '/v1/models') return Response.json({ object: 'list', data: [{ id: MODEL, object: 'model', created: 1794700000, owned_by: 'a-compatible-server', context_length: WINDOW }] })
    if (method === 'POST' && path === '/api/chat') return refuse(`option ${Object.keys((body?.options ?? {}) as Row).find(name => name !== 'num_ctx') ?? 'num_ctx'} is not supported by this engine`)
    if (method === 'POST' && path === '/v1/chat/completions') {
      const rows = (body?.messages ?? []) as Row[]
      const reply = replyTo(rows)
      const chunk = (delta: Row, finish: string | null = null): string => `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const stream = [
        chunk({ role: 'assistant' }),
        chunk({ reasoning_content: reply.reasoning }),
        ...(reply.text !== undefined ? [chunk({ content: reply.text })] : []),
        ...(reply.call !== undefined ? [chunk({ tool_calls: [{ index: 0, id: 'call_000000000000000000000001', type: 'function', function: { name: READ, arguments: JSON.stringify(reply.call) } }] })] : []),
        chunk({}, reply.call !== undefined ? 'tool_calls' : 'stop'),
        `data: ${JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: MODEL, choices: [], usage: { prompt_tokens: rows.length * 10, completion_tokens: 5, total_tokens: rows.length * 10 + 5 } })}\n\n`,
        'data: [DONE]\n\n',
      ]
      return new Response(stream.join(''), { headers: { 'content-type': 'text/event-stream' } })
    }
    return Response.json({ error: { message: `unknown path ${path}` } }, { status: 404 })
  })
}
function ollama(rows: Row[]): StandIn {
  return stand((method, path) => {
    if (method === 'GET' && path === '/api/tags') return Response.json({ models: rows })
    if (method === 'GET' && path === '/api/version') return Response.json({ version: '0.12.6' })
    if (method === 'GET' && path === '/api/ps') return Response.json({ models: rows.map(row => ({ name: row.name, model: row.name, context_length: 32768, size: 7000000000 })) })
    if (method === 'POST' && path === '/api/show') return Response.json({ capabilities: ['completion', 'tools', 'thinking'], parameters: '', model_info: { 'general.architecture': 'qwen35', 'qwen35.context_length': 262144 } })
    if (method === 'GET' && path === '/v1/models') return Response.json({ object: 'list', data: rows.map(row => ({ id: row.name, object: 'model', created: 1, owned_by: 'library' })) })
    return Response.json({ error: 'not found' }, { status: 404 })
  })
}

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { refreshLocalDiscovery, __resetLocalDiscoveryForTest } = await import('../../src/models/roads/local/localDiscovery.ts')
const { localRecordFor } = await import('../../src/models/roads/local/localCatalogue.ts')
const { localCallModel } = await import('../../src/models/roads/local/localCallModel.ts')
const { inspectCompatServer } = await import('../../src/models/roads/openaicompat/compatProbe.ts')
const { connectSetupAddress } = await import('../../src/models/local-setup/setupList.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { setEngineModelOverride } = await import('../../src/boot/process-state/processState.ts')
type AssistantMessage = import('../../src/engine/message-shapes/message.ts').AssistantMessage
type Block = { type: string; id?: string; name?: string; text?: string; input?: Row }
READ = ReadTool.name

async function ask(messages: unknown[]): Promise<{ minted: AssistantMessage[]; errors: string[] }> {
  const minted: AssistantMessage[] = []
  const errors: string[] = []
  for await (const item of localCallModel({
    messages: messages as never,
    systemPrompt: ['You are a careful assistant in a terminal. A file is read before it is described.'] as never,
    thinkingConfig: { type: 'enabled', budget_tokens: 1024 } as never,
    tools: [ReadTool] as never,
    signal: new AbortController().signal,
    options: { getToolPermissionContext: async () => getEmptyToolPermissionContext(), model: `local/${MODEL}`, isNonInteractiveSession: true, querySource: 'sdk', agents: [], hasAppendSystemPrompt: false, mcpTools: [], effortValue: 'high' } as never,
  })) {
    const row = item as AssistantMessage & { isApiErrorMessage?: boolean }
    if (row.type !== 'assistant') continue
    if (row.isApiErrorMessage === true) errors.push(JSON.stringify(row.message.content))
    else minted.push(row)
  }
  return { minted, errors }
}
const blocks = (rows: AssistantMessage[]): Block[] => rows.flatMap(row => row.message.content as Block[])

section("1 · a compatible server that answers Ollama's routes beside its own, on the ollama target: listed once, as a compatible server")
const server = compatible()
process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${server.root}`
__resetLocalDiscoveryForTest()
{
  const snapshot = await refreshLocalDiscovery({ force: true, timeoutMs: 3000 })
  const found = snapshot.servers.find(row => row.root === server.root)
  check('it answers /api/tags with rows that hold neither a digest nor details, and is not taken for Ollama', paths(server, '/api/tags') >= 1 && found !== undefined && found.kind !== 'ollama', `${found?.kind} · ${found?.label}`)
  check('it is listed once as an OpenAI-compatible server with its model', snapshot.servers.length === 1 && found?.kind === 'openai-compatible' && found.label === 'OpenAI-compatible server' && found.models.map(model => model.id).join(',') === MODEL && found.models[0]!.server === 'openai-compatible', JSON.stringify(snapshot.servers.map(row => [row.kind, row.label, row.models.map(model => model.id)])))
}

section("2 · a conversation on it runs on its own chat route: the tool call arrives, its result goes back, and nothing is sent to Ollama's")
{
  setEngineModelOverride(`local/${MODEL}`)
  check('the model resolves to the discovered record', localRecordFor(`local/${MODEL}`)?.id === MODEL, JSON.stringify(localRecordFor(`local/${MODEL}`)))
  let history: unknown[] = [createUserMessage({ content: 'Read /work/alpha.txt and tell me the number it holds.' })]
  const first = await ask(history)
  const call = blocks(first.minted).find(block => block.type === 'tool_use')
  check('the turn is refused by nothing', first.errors.length === 0, first.errors.join(' | '))
  check('the turn goes to /v1/chat/completions and not to /api/chat', paths(server, '/v1/chat/completions') === 1 && paths(server, '/api/chat') === 0, JSON.stringify(server.asked.filter(asked => asked.method === 'POST').map(asked => asked.path)))
  check('the tool call arrives', call?.name === READ && call.input?.file_path === '/work/alpha.txt', JSON.stringify(blocks(first.minted)))
  history = [...history, ...first.minted, createUserMessage({ content: [{ type: 'tool_result', tool_use_id: call?.id, content: '41\tThe number is 42.' }] as never })]
  const second = call === undefined ? { minted: [], errors: ['no call to answer'] } : await ask(history)
  check('the result goes back and the answer arrives', second.errors.length === 0 && blocks(second.minted).some(block => block.type === 'text' && block.text === 'The number is 42.'), second.errors.join(' | ') || JSON.stringify(blocks(second.minted)))
  setEngineModelOverride(undefined)
}

section('3 · the same server named in MERCURY_LOCAL_BASE_URL, typed as an address in /localsetup, and read by /llmhost')
{
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  process.env.MERCURY_LOCAL_BASE_URL = `${server.root}/v1`
  __resetLocalDiscoveryForTest()
  const named = await refreshLocalDiscovery({ force: true, timeoutMs: 3000 })
  check('MERCURY_LOCAL_BASE_URL: an OpenAI-compatible server', named.servers.length === 1 && named.servers[0]!.kind === 'openai-compatible', JSON.stringify(named.servers.map(row => [row.kind, row.label])))
  delete process.env.MERCURY_LOCAL_BASE_URL
  const typed = await connectSetupAddress(server.root)
  check('a typed address in /localsetup: remembered as an OpenAI-compatible server with its one model', typed === `OpenAI-compatible server at ${server.root} · 1 model · remembered`, typed)
  const read = await inspectCompatServer({ baseUrl: `${server.root}/v1` }, { detect: true })
  check("/llmhost's reading of it names no Ollama dialect", read.dialect !== 'ollama' && read.models.includes(MODEL), JSON.stringify({ dialect: read.dialect, models: read.models }))
}

section('4 · Ollama is still Ollama: by a digest, by details, and with nothing pulled')
{
  for (const [words, rows] of [
    ['a row with details', [{ name: TAG, model: TAG, size: 6600000000, details: { family: 'qwen35', parameter_size: '9.7B', quantization_level: 'Q4_K_M' } }]],
    ['a row with a digest', [{ name: TAG, model: TAG, size: 6600000000, digest: 'f'.repeat(64) }]],
    ['an empty list', []],
  ] as const) {
    const real = ollama(rows as unknown as Row[])
    process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${real.root}`
    __resetLocalDiscoveryForTest()
    const snapshot = await refreshLocalDiscovery({ force: true, timeoutMs: 3000 })
    const found = snapshot.servers[0]
    const read = await inspectCompatServer({ baseUrl: `${real.root}/v1` }, { detect: true }).then(reading => reading.dialect, () => undefined)
    check(`${words}: discovery lists Ollama 0.12.6${rows.length > 0 ? ' and /llmhost reads the Ollama dialect' : ''}`, snapshot.servers.length === 1 && found?.kind === 'ollama' && found.label === 'Ollama 0.12.6' && found.models.length === rows.length && (rows.length === 0 || read === 'ollama'), JSON.stringify({ servers: snapshot.servers.map(row => [row.kind, row.label, row.models.length]), read }))
    real.stop()
  }
}

server.stop()
rmSync(HOME, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-ollama-port-not-ollama: ALL GREEN' : `\nprove-ollama-port-not-ollama: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
