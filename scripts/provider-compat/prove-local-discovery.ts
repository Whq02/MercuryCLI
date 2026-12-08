#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'local-discovery-proof-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL
delete process.env.MERCURY_DISABLE_1M_CONTEXT

let failures = 0
const localDiscoveryHint = 'fix the behaviour this check names in src/models/roads/local/ (localDiscovery.ts for probing and records, localCatalogue.ts for picker rows, localWindow.ts for the context window and its setting, localCallModel.ts for the lane profile and request-fit refusal, localAccounts.ts), src/models/roads/openaicompat/compatWire.ts (buildLocalExtras), src/models/facts/capabilities.ts (resolveContextWindow, effort support), src/crew/crewmates/engineDispatch.ts (resolveEngineDispatch) or src/screen/cockpit-gauges/modelGauge.ts (modelGauge)'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} · ` : ''}${localDiscoveryHint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}


type Route = (req: IncomingMessage, body: string, res: ServerResponse) => boolean
function serve(route: Route, port = 0): Promise<{ server: Server; root: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', chunk => {
        body += String(chunk)
      })
      req.on('end', () => {
        if (!route(req, body, res)) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'not found' }))
        }
      })
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const bound = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, root: `http://127.0.0.1:${bound}` })
    })
  })
}
function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
  return true
}

const OLLAMA_TAGS = {
  models: [
    { name: 'llama3.2:latest', model: 'llama3.2:latest', modified_at: '2025-05-04T17:37:44.706015396-07:00', size: 2019393189, digest: 'a80c4f17acd5', details: { parent_model: '', format: 'gguf', family: 'llama', families: ['llama'], parameter_size: '3.2B', quantization_level: 'Q4_K_M' } },
    { name: 'qwen3:8b', model: 'qwen3:8b', modified_at: '2025-05-10T08:06:48.639712648-07:00', size: 4683075271, digest: '0a8c26691023', details: { parent_model: '', format: 'gguf', family: 'qwen3', families: ['qwen3'], parameter_size: '8.2B', quantization_level: 'Q4_K_M' } },
    { name: 'llava:latest', model: 'llava:latest', modified_at: '2025-05-01T00:00:00Z', size: 4000000000, digest: '200765e12836', details: { parent_model: '', format: 'gguf', family: 'llama', families: ['llama', 'clip'], parameter_size: '7B', quantization_level: 'Q4_0' } },
  ],
}
const OLLAMA_PS = { models: [{ name: 'qwen3:8b', model: 'qwen3:8b', size: 6000000000, digest: '0a8c26691023', details: OLLAMA_TAGS.models[1]!.details, expires_at: '2026-08-22T05:00:00Z', size_vram: 6000000000, context_length: 32768 }] }
const OLLAMA_SHOW: Record<string, unknown> = {
  'llama3.2:latest': { modelfile: '# Modelfile\nFROM /blobs/sha256:abc\nPARAMETER num_ctx 16384', parameters: 'num_ctx                        16384\nstop                           "<|eot_id|>"', details: OLLAMA_TAGS.models[0]!.details, model_info: { 'general.architecture': 'llama', 'llama.context_length': 131072, 'llama.block_count': 28 }, capabilities: ['completion', 'tools'] },
  'qwen3:8b': { modelfile: '', parameters: 'stop "<|im_end|>"', details: OLLAMA_TAGS.models[1]!.details, model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 }, capabilities: ['completion', 'tools', 'thinking'] },
  'llava:latest': { modelfile: '', parameters: '', details: OLLAMA_TAGS.models[2]!.details, model_info: { 'general.architecture': 'llama', 'llama.context_length': 262144 }, capabilities: ['completion', 'vision'] },
}
const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
const ollamaChatRequests: { body: Record<string, unknown>; headers: IncomingMessage['headers'] }[] = []
const ollama = await serve((req, body, res) => {
  const url = req.url ?? ''
  if (url === '/api/tags') return json(res, 200, OLLAMA_TAGS)
  if (url === '/api/version') return json(res, 200, { version: '0.11.4' })
  if (url === '/api/ps') return json(res, 200, OLLAMA_PS)
  if (url === '/api/show' && req.method === 'POST') {
    const model = String((JSON.parse(body || '{}') as { model?: string }).model ?? '')
    return model in OLLAMA_SHOW ? json(res, 200, OLLAMA_SHOW[model]) : json(res, 404, { error: `model '${model}' not found` })
  }
  if (url === '/v1/chat/completions' && req.method === 'POST') {
    const parsed = JSON.parse(body || '{}') as Record<string, unknown>
    ollamaChatRequests.push({ body: parsed, headers: req.headers })
    if (parsed.model === 'nobody:latest') return json(res, 404, { error: { message: "model 'nobody:latest' not found", type: 'api_error', code: null } })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi ' }, finish_reason: null }] }))
    res.write(sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta: { content: 'there' }, finish_reason: 'stop' }] }))
    res.write(sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } }))
    res.write('data: [DONE]\n\n')
    res.end()
    return true
  }
  return false
})

const LMSTUDIO_V1 = {
  models: [
    { type: 'llm', publisher: 'google', key: 'google/gemma-4-26b-a4b', display_name: 'Gemma 4 26B A4B', architecture: 'gemma4', quantization: { name: 'Q4_K_M', bits_per_weight: 4 }, size_bytes: 17990911801, params_string: '26B-A4B', loaded_instances: [{ id: 'google/gemma-4-26b-a4b', config: { context_length: 8192, eval_batch_size: 512, parallel: 4 } }], max_context_length: 131072, format: 'gguf', capabilities: { vision: true, trained_for_tool_use: true }, reasoning: { allowed_options: ['off', 'on'], default: 'on' } },
    { type: 'llm', publisher: 'lmstudio-community', key: 'meta-llama-3.1-8b-instruct', display_name: 'Llama 3.1 8B Instruct', architecture: 'llama', quantization: { name: 'Q4_K_M', bits_per_weight: 4 }, size_bytes: 4920000000, params_string: '8B', loaded_instances: [], max_context_length: 131072, format: 'gguf', capabilities: { vision: false, trained_for_tool_use: false } },
    { type: 'embedding', publisher: 'nomic-ai', key: 'text-embedding-nomic-embed-text-v1.5', display_name: 'Nomic Embed', quantization: null, size_bytes: 100, params_string: null, loaded_instances: [], max_context_length: 2048, format: 'gguf' },
  ],
}
const lmstudio = await serve((req, _body, res) => {
  if (req.url === '/api/v1/models') return json(res, 200, LMSTUDIO_V1)
  return false
})
const LMSTUDIO_V0 = { object: 'list', data: [{ id: 'qwen2-vl-7b-instruct', object: 'model', type: 'vlm', publisher: 'mlx-community', arch: 'qwen2_vl', compatibility_type: 'mlx', quantization: '4bit', state: 'not-loaded', max_context_length: 32768 }, { id: 'text-embedding-nomic-embed-text-v1.5', object: 'model', type: 'embeddings', publisher: 'nomic-ai', arch: 'nomic-bert', compatibility_type: 'gguf', quantization: 'Q4_0', state: 'not-loaded', max_context_length: 2048 }] }
const lmstudioOld = await serve((req, _body, res) => {
  if (req.url === '/api/v0/models') return json(res, 200, LMSTUDIO_V0)
  return false
})

const vllm = await serve((req, _body, res) => {
  if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'Qwen/Qwen3-32B', object: 'model', created: 1, owned_by: 'vllm', root: '/models/Qwen3-32B', parent: null, max_model_len: 40960, permission: [] }] })
  return false
})

const llamacpp = await serve((req, _body, res) => {
  if (req.url === '/health') return json(res, 200, { status: 'ok' })
  if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', object: 'model', created: 1735142223, owned_by: 'llamacpp', meta: { vocab_type: 2, n_vocab: 128256, n_ctx_train: 131072, n_embd: 4096, n_params: 8030261312, size: 4912898304 } }] })
  if (req.url === '/props') return json(res, 200, { default_generation_settings: { id: 0, n_ctx: 8192, params: {} }, total_slots: 1, model_path: '/models/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', chat_template: '...', modalities: { vision: false }, build_info: 'b6012-abc1234', is_sleeping: false })
  return false
})

const dead = await serve(() => false)
const deadRoot = dead.root
await new Promise<void>(resolve => dead.server.close(() => resolve()))

process.env.MERCURY_LOCAL_PROBE_TARGETS = [
  `ollama=${ollama.root}`,
  `lmstudio=${lmstudio.root}`,
  `lmstudio=${lmstudioOld.root}`,
  `vllm=${vllm.root}`,
  `llamacpp=${llamacpp.root}`,
  `ollama=${deadRoot}`,
].join(',')

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const discovery = await import('../../src/models/roads/local/localDiscovery.ts')
const { refreshLocalDiscovery, getCachedLocalDiscovery, localModelRecord, localProbeTargets, cachedLocalModels, __resetLocalDiscoveryForTest } = discovery
const catalogue = await import('../../src/models/roads/local/localCatalogue.ts')
const { getLocalModelOptions, localRecordFor, localWireId, LOCAL_MODEL_GROUP } = catalogue
const localWindowWords: (record: import('../../src/models/roads/local/localDiscovery.ts').LocalModelRecord) => string = catalogue.localWindowWords ?? (() => '(localWindowWords is not exported on this tree)')
const { localLaneProfileFor, localModelAcceptsEffort } = await import('../../src/models/roads/local/localCallModel.ts')
const { resolveLocalAccount } = await import('../../src/models/roads/local/localAccounts.ts')
const { resolveContextWindow, modelSupportsEffort, modelSupportsMaxEffort, modelSupportsXHighEffort } = await import('../../src/models/facts/capabilities.ts')
const { buildLocalExtras } = await import('../../src/models/roads/openaicompat/compatWire.ts')
const { streamCompatChat, mapCompatHttpFailure } = await import('../../src/models/roads/openaicompat/compatChatClient.ts')
type CompatStreamEvent = import('../../src/models/roads/openaicompat/compatChatClient.ts').CompatStreamEvent
const { activeSourceUsage } = await import('../../src/models/roads/providerUsage.ts')
const { resolveEngineDispatch } = await import('../../src/crew/crewmates/engineDispatch.ts')

section('1 · the probe set + one bounded discovery pass')
{
  const targets = localProbeTargets()
  check('the pinned probe set parses kind=root pairs', targets.length === 6 && targets[0]?.kind === 'ollama' && targets[0].root === ollama.root)
  const started = Date.now()
  const snapshot = await refreshLocalDiscovery({ force: true })
  const elapsed = Date.now() - started
  check('discovery answers within the bounded window (parallel probes)', elapsed < 5_000, `${elapsed}ms`)
  check('five servers answered, the dead port is ABSENT (no phantom)', snapshot.servers.length === 5 && snapshot.targetCount === 6 && !snapshot.servers.some(s => s.root === deadRoot))
  check('the cache serves the same snapshot synchronously', getCachedLocalDiscovery() === snapshot)
}

section('2 · Ollama truth')
{
  const server = getCachedLocalDiscovery()!.servers.find(s => s.kind === 'ollama')!
  check('the server label carries the version', server.label === 'Ollama 0.11.4' && server.baseUrl === `${ollama.root}/v1`)
  const llama = localModelRecord('llama3.2:latest')!
  const qwen = localModelRecord('qwen3:8b')!
  const llava = localModelRecord('llava:latest')!
  check('a LOADED model states its served context (/api/ps) and the measured size beside it (the fit trusts that figure over the formula)', qwen.contextWindow?.tokens === 32768 && qwen.contextWindow.source === 'served' && qwen.loaded === true && qwen.servedBytes === 6000000000, JSON.stringify({ window: qwen.contextWindow, bytes: qwen.servedBytes }))
  check('a Modelfile num_ctx states the window when not loaded, with no measured size', llama.contextWindow?.tokens === 16384 && llama.contextWindow.source === 'modelfile' && llama.modelMaxContext === 131072 && llama.servedBytes === undefined)
  check('unloaded, no num_ctx ⇒ window ABSENT (never an invented default), modelMaxContext 262144 (the fixture\'s stated max), loaded false', llava.contextWindow === undefined && llava.modelMaxContext === 262144 && llava.loaded === false && llava.servedBytes === undefined, JSON.stringify(llava.contextWindow))
  check('the record\'s own words name the state: not loaded · trained maximum · how Ollama chooses · read at first send', localWindowWords(llava).includes('not loaded') && localWindowWords(llava).includes('trained maximum 256k') && localWindowWords(llava).includes('4k/32k/256k') && localWindowWords(llava).includes('read at first send'), localWindowWords(llava))
  check('capabilities decide tools/thinking/vision', llama.toolsDeclared === true && llama.thinkingDeclared === false && qwen.thinkingDeclared === true && llava.toolsDeclared === false && llava.visionDeclared === true)
  check('details ride along (family · size · quantization)', llama.family === 'llama' && llama.parameterSize === '3.2B' && llama.quantization === 'Q4_K_M')
}

section('3 · LM Studio · vLLM · llama.cpp truth')
{
  const gemma = localModelRecord('google/gemma-4-26b-a4b')!
  const llama31 = localModelRecord('meta-llama-3.1-8b-instruct')!
  check('LM Studio v1: the loaded instance states the SERVED context; display name kept', gemma.contextWindow?.tokens === 8192 && gemma.contextWindow.source === 'served' && gemma.displayName === 'Gemma 4 26B A4B' && gemma.loaded === true)
  check('LM Studio v1: an unloaded model states its model max, labelled as such', llama31.contextWindow?.tokens === 131072 && llama31.contextWindow.source === 'model-max' && llama31.loaded === false)
  check('LM Studio v1: trained_for_tool_use decides tools; reasoning marks thinking', gemma.toolsDeclared === true && gemma.thinkingDeclared === true && llama31.toolsDeclared === false)
  check('LM Studio v1: embedding rows are excluded', localModelRecord('text-embedding-nomic-embed-text-v1.5') === undefined)
  const vl = localModelRecord('qwen2-vl-7b-instruct')!
  check('LM Studio v0 fallback: max_context_length as model max, state as load', vl.contextWindow?.source === 'model-max' && vl.contextWindow.tokens === 32768 && vl.loaded === false && vl.server === 'lmstudio')
  const qwen32 = localModelRecord('Qwen/Qwen3-32B')!
  check('vLLM: max_model_len is the served window', qwen32.server === 'vllm' && qwen32.contextWindow?.tokens === 40960 && qwen32.contextWindow.source === 'served' && qwen32.toolsDeclared === undefined)
  const gguf = localModelRecord('Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf')!
  check('llama.cpp: /props n_ctx is the served window; meta.n_ctx_train the model max', gguf.server === 'llamacpp' && gguf.contextWindow?.tokens === 8192 && gguf.contextWindow.source === 'served' && gguf.modelMaxContext === 131072 && gguf.visionDeclared === false)
  check('llama.cpp: the build rides the label', getCachedLocalDiscovery()!.servers.find(s => s.kind === 'llamacpp')?.label === 'llama.cpp b6012-abc1234')
  const account = resolveLocalAccount()
  check('the family account view is keyless with the server roll-up', account?.kind === 'keyless' && account.serverCount === 5 && account.modelCount === cachedLocalModels().length && account.label.includes('Ollama 0.11.4 (3)'))
}

section('4 · probe-set grammar: none · the operator base URL (kind sniffed)')
{
  __resetLocalDiscoveryForTest()
  const none = await refreshLocalDiscovery({ force: true, env: { ...process.env, MERCURY_LOCAL_PROBE_TARGETS: 'none' } as NodeJS.ProcessEnv })
  check("'none' disables probing (zero targets, zero servers)", none.targetCount === 0 && none.servers.length === 0)
  check('with nothing discovered the picker group is ABSENT and the account undefined', getLocalModelOptions().length === 0 && resolveLocalAccount() === undefined)
  {
    const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
    const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
    const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
    const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
    const targets = process.env.MERCURY_LOCAL_PROBE_TARGETS
    process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
    const refusal = async (model: string): Promise<string> => {
      const said: string[] = []
      for await (const row of routedCallModel({ messages: [createUserMessage({ content: 'hi' })] as never, systemPrompt: asSystemPrompt(['proof']), thinkingConfig: { type: 'disabled' }, tools: [] as never, signal: new AbortController().signal, options: { model, querySource: 'sdk', agents: [], isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false, getToolPermissionContext: async () => getEmptyToolPermissionContext() } as never })) {
        const message = row as { type?: string; message?: { content?: Array<{ text?: string }> } }
        if (message.type === 'assistant') said.push((message.message?.content ?? []).map(block => block.text ?? '').join(''))
      }
      return said.join(' ')
    }
    const enginesOwn = [await refusal('local/qwen3.5-2b'), await refusal('local/Qwen3.5-4B')]
    check('no server up and the session names a model Mercury\'s engine serves (a home an earlier release wrote): the turn\'s refusal is one line, /model serves it, and no other server is named', enginesOwn[0] === "API Error: no local server lists this model — /model serves it on Mercury's engine. Model 'local/qwen3.5-2b' cannot run." && enginesOwn[1] === "API Error: no local server lists this model — /model serves it on Mercury's engine. Model 'local/Qwen3.5-4B' cannot run.", JSON.stringify(enginesOwn))
    const other = await refusal('local/nobody-7b')
    check('no server up and any other name: the sentence that names the servers to start, as before', other.startsWith('API Error: no local server lists this model — start Ollama (:11434), LM Studio (:1234), vLLM (:8000) or llama.cpp-server (:8080), or point MERCURY_LOCAL_BASE_URL at your server, then ollama pull ') && other.endsWith("/model re-probes on open. Model 'local/nobody-7b' cannot run."), other)
    process.env.MERCURY_LOCAL_PROBE_TARGETS = targets
  }
  __resetLocalDiscoveryForTest()
  const sniffed = await refreshLocalDiscovery({ force: true, env: { ...process.env, MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LOCAL_BASE_URL: `${llamacpp.root}/v1` } as NodeJS.ProcessEnv })
  check('MERCURY_LOCAL_BASE_URL (with or without /v1) is probed and its kind sniffed', sniffed.targetCount === 1 && sniffed.servers[0]?.kind === 'llamacpp')
  __resetLocalDiscoveryForTest()
  const sniffedOllama = await refreshLocalDiscovery({ force: true, env: { ...process.env, MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LOCAL_BASE_URL: ollama.root } as NodeJS.ProcessEnv })
  check('an Ollama root under the override sniffs as Ollama', sniffedOllama.servers[0]?.kind === 'ollama')
  __resetLocalDiscoveryForTest()
  await refreshLocalDiscovery({ force: true })
}

section('5 · the picker rows')
{
  const rows = getLocalModelOptions()
  check('one row per discovered model, all in the local group', rows.length === cachedLocalModels().length && rows.every(r => r.group === LOCAL_MODEL_GROUP && r.value?.startsWith('local/')))
  const qwenRow = rows.find(r => r.value === 'local/qwen3:8b')!
  check('model rows carry no description (the neutral grammar)', rows.every(r => r.description === ''), JSON.stringify(rows.map(r => [r.value, r.description])))
  check('the served window rides the typed statedContextWindow', qwenRow.statedContextWindow === 32768, String(qwenRow.statedContextWindow))
  const llavaRow = rows.find(r => r.value === 'local/llava:latest')!
  check('an unstated window paints NO column (never a borrowed number)', llavaRow.statedContextWindow === undefined, String(llavaRow.statedContextWindow))
  const llama31Row = rows.find(r => r.value === 'local/meta-llama-3.1-8b-instruct')!
  check('a model-max window rides the typed statedContextWindow', llama31Row.statedContextWindow === 131072, String(llama31Row.statedContextWindow))
  check('every row is selectable (the dispatch refuses typed)', rows.every(r => r.unavailable === undefined))
  const values = rows.map(r => r.value)
  check('an id that names no .gguf file keeps the server\'s own spelling, slashes included; a bare .gguf file name loses the suffix alone, and its old spelling still selects it', values.includes('local/Qwen/Qwen3-32B') && values.includes('local/google/gemma-4-26b-a4b') && values.includes('local/Meta-Llama-3.1-8B-Instruct-Q4_K_M') && ['local/Meta-Llama-3.1-8B-Instruct-Q4_K_M', 'local/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf'].every(spelling => localRecordFor(spelling)?.id === 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf'), JSON.stringify(values))
}

section('6 · the capability edge: the window is the one Mercury will send — under the server-default setting the server\'s stated figure, under auto the decision (the automatic ceiling on an unread machine whose trained max is above it)')
{
  const w = await import('../../src/models/roads/local/localWindow.ts')
  w.__resetLocalWindowsForTest()
  w.writeLocalWindowSetting({ id: 'qwen3:8b' }, 'server')
  const served = resolveContextWindow('local/qwen3:8b')
  check('server default: a served window budgets live-current without a fallback note', served.effectiveWindow === 32768 && served.source === 'live-current' && served.fallbackReason === undefined, JSON.stringify(served))
  w.writeLocalWindowSetting({ id: 'qwen3:8b' }, undefined)
  const auto = resolveContextWindow('local/qwen3:8b')
  check('auto: the budget is the window the first request will send — the trained max 40,960 on an unread machine (the served 32,768 is below it, so the request reloads), the note naming the choice', auto.effectiveWindow === 40960 && auto.source === 'live-current' && (auto.fallbackReason ?? '').includes('chosen by Mercury for this session (auto)'), JSON.stringify(auto))
  w.writeLocalWindowSetting({ id: 'llava:latest' }, 'server')
  const dflt = resolveContextWindow('local/llava:latest')
  check('server default on an unstated window: the LABELLED conservative default, naming the state (not loaded · trained maximum · read at first send)', dflt.effectiveWindow === 200_000 && dflt.source === 'fallback' && (dflt.fallbackReason ?? '').includes('not loaded') && (dflt.fallbackReason ?? '').includes('trained maximum 256k') && (dflt.fallbackReason ?? '').includes('read at first send'), JSON.stringify(dflt))
  w.writeLocalWindowSetting({ id: 'llava:latest' }, undefined)
  const dfltAuto = resolveContextWindow('local/llava:latest')
  check('auto on an unstated window with a trained maximum above the ceiling: the budget is the automatic ceiling (131,072, the trained 262,144 above it), the window Mercury sends on an unread machine', dfltAuto.effectiveWindow === w.LOCAL_WINDOW_AUTO_CEILING && dfltAuto.effectiveWindow === 131072 && dfltAuto.source === 'live-current' && (dfltAuto.fallbackReason ?? '').includes('chosen by Mercury'), JSON.stringify(dfltAuto))
  w.writeLocalWindowSetting({ id: 'meta-llama-3.1-8b-instruct' }, 'server')
  const modelMax = resolveContextWindow('local/meta-llama-3.1-8b-instruct')
  check('server default: a model-max window is labelled as the server-set size', modelMax.effectiveWindow === 131072 && (modelMax.fallbackReason ?? '').includes('model max'), JSON.stringify(modelMax))
  w.writeLocalWindowSetting({ id: 'meta-llama-3.1-8b-instruct' }, undefined)
  check('auto: the same figure, now the window Mercury loads it at', resolveContextWindow('local/meta-llama-3.1-8b-instruct').effectiveWindow === 131072 && (resolveContextWindow('local/meta-llama-3.1-8b-instruct').fallbackReason ?? '').includes('chosen by Mercury'), JSON.stringify(resolveContextWindow('local/meta-llama-3.1-8b-instruct')))
  const unknown = resolveContextWindow('local/nobody:latest')
  check('an undiscovered local id falls to the conservative default, labelled', unknown.effectiveWindow === 200_000 && unknown.source === 'fallback' && (unknown.fallbackReason ?? '').includes('not discovered'))
  check('effort: an Ollama thinking model takes the documented ladder (max yes, xhigh no)', modelSupportsEffort('local/qwen3:8b') && modelSupportsMaxEffort('local/qwen3:8b') && !modelSupportsXHighEffort('local/qwen3:8b'))
  check('effort: a non-thinking Ollama model offers no dial', !modelSupportsEffort('local/llama3.2:latest'))
  check('effort: vLLM takes the knob for any model (xhigh + max documented)', modelSupportsEffort('local/Qwen/Qwen3-32B') && modelSupportsXHighEffort('local/Qwen/Qwen3-32B'))
  check('effort: LM Studio offers no dial on the /v1 surface', !modelSupportsEffort('local/google/gemma-4-26b-a4b'))
  const usage = activeSourceUsage({ model: 'local/qwen3:8b', reads: { localAccount: () => resolveLocalAccount(), spend: () => ({ inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }) } })
  check('usage: keyless source, none shape, the no-metering line', usage.sourceKind === 'keyless' && usage.shape === 'none' && usage.absence === 'local · no metering' && usage.tier === 'local · no metering')
}

section('7 · the wire')
{
  const qwen = localRecordFor('local/qwen3:8b')!
  const profile = localLaneProfileFor(qwen)
  check('the profile is keyless (a present record with no key) and omits tool_choice for Ollama', JSON.stringify(await profile.resolveCredential()) === '{}' && profile.omitsToolChoice === true && profile.requestUrl() === `${ollama.root}/v1/chat/completions`)
  check('a vLLM profile keeps tool_choice', localLaneProfileFor(localRecordFor('local/Qwen/Qwen3-32B')!).omitsToolChoice !== true)
  check('the wire id is the server model name', profile.wireModelId('local/qwen3:8b') === 'qwen3:8b')
  check('reasoning_effort rides for a thinking-capable Ollama model (nearest-below on its ladder)', buildLocalExtras({ wireModel: 'qwen3:8b', effortValue: 'xhigh', thinkingEnabled: true, maxOutputTokensOverride: undefined, server: 'ollama', acceptsEffort: localModelAcceptsEffort(qwen) }).reasoning_effort === 'high')
  check('no reasoning_effort for a non-thinking model', buildLocalExtras({ wireModel: 'llama3.2:latest', effortValue: 'high', thinkingEnabled: true, maxOutputTokensOverride: undefined, server: 'ollama', acceptsEffort: localModelAcceptsEffort(localRecordFor('local/llama3.2:latest')!) }).reasoning_effort === undefined)
  const llavaProfile = localLaneProfileFor(localRecordFor('local/llava:latest')!)
  check('a model declaring no tools takes its tools through the prompt dialect, never a refusal', llavaProfile.toolsInPrompt?.('llava:latest') === true && llavaProfile.toolCapabilityRefusal === undefined)
  check('a tool-capable model keeps its tools on the wire', profile.toolsInPrompt?.('qwen3:8b') === false && profile.toolCapabilityRefusal === undefined)
  const lmProfile = localLaneProfileFor(localRecordFor('local/meta-llama-3.1-8b-instruct')!)
  check('LM Studio trained_for_tool_use:false takes the prompt dialect too', lmProfile.toolsInPrompt?.('meta-llama-3.1-8b-instruct') === true)
  const { localLiveCatalogue } = await import('../../src/models/roads/local/localAdapter.ts')
  const { SPECIALIST_ROLES } = await import('../../src/models/roads/providerAdapter.ts')
  const llavaEntry = localLiveCatalogue().find(entry => entry.id === 'local/llava:latest')
  check('every role is open to a model that declares no tools (its tools ride in the prompt)', llavaEntry !== undefined && llavaEntry.roles.length === SPECIALIST_ROLES.length, JSON.stringify(llavaEntry?.roles))
  const events: CompatStreamEvent[] = []
  for await (const event of streamCompatChat({
    url: profile.requestUrl(),
    request: { model: profile.wireModelId('local/qwen3:8b'), messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'Read', parameters: {} } }], extra: buildLocalExtras({ wireModel: 'qwen3:8b', effortValue: 'high', thinkingEnabled: true, maxOutputTokensOverride: undefined, server: 'ollama', acceptsEffort: true }) },
  })) {
    events.push(event)
  }
  const text = events.filter(e => e.type === 'text-delta').map(e => (e as { text: string }).text).join('')
  const finish = events.find(e => e.type === 'finish') as { reason: string } | undefined
  const usage = events.find(e => e.type === 'usage') as { usage: { inputTokens: number; outputTokens: number } } | undefined
  check('a real loopback stream settles: text, stop, usage before [DONE]', text === 'Hi there' && finish?.reason === 'stop' && usage?.usage.inputTokens === 9 && usage.usage.outputTokens === 3)
  const seen = ollamaChatRequests.at(-1)!
  check('request truth on the wire: no bearer, no tool_choice, tools present, include_usage, reasoning_effort high', seen.headers.authorization === undefined && !('tool_choice' in seen.body) && Array.isArray(seen.body.tools) && (seen.body.stream_options as { include_usage: boolean }).include_usage === true && seen.body.reasoning_effort === 'high' && seen.body.stream === true)
  const fault = mapCompatHttpFailure(404, { error: "model 'nobody:latest' not found" })
  check("the native {\"error\": \"<text>\"} shape maps to its message", fault.message === "model 'nobody:latest' not found" && fault.code === 'http-404')
  const dispatch = await resolveEngineDispatch('local')
  check("the 'local' class alias resolves the first discovered model", dispatch?.backend === 'local' && dispatch.model === 'local/llama3.2:latest')
  const exact = await resolveEngineDispatch('local/qwen3:8b')
  check('an exact local id dispatches by its discovered record', exact?.backend === 'local' && exact.model === 'local/qwen3:8b')
  let refused = ''
  try {
    await resolveEngineDispatch('local/nobody:latest')
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error)
  }
  check('an undiscovered exact id refuses, listing what IS discovered', refused.includes("No local server lists 'local/nobody:latest'") && refused.includes('qwen3:8b'))
}

section('8 · identity collision across servers (the namespace law)')
{
  const vllmTwin = await serve((req, _body, res) => {
    if (req.url === '/v1/models') return json(res, 200, { data: [{ id: 'qwen3:8b', owned_by: 'vllm', max_model_len: 32768, root: 'qwen3:8b' }] })
    return false
  })
  __resetLocalDiscoveryForTest()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root},vllm=${vllmTwin.root}`
  await refreshLocalDiscovery({ force: true })
  const rows = getLocalModelOptions()
  const colliding = rows.filter(r => r.value?.endsWith('qwen3:8b'))
  check('colliding ids persist server-qualified — one row per MODEL, distinct ids', colliding.length === 2 && new Set(colliding.map(r => r.value)).size === 2, JSON.stringify(colliding.map(r => r.value)))
  check('each qualified id resolves to ITS server', localRecordFor('local/ollama/qwen3:8b')?.server === 'ollama' && localRecordFor('local/vllm/qwen3:8b')?.server === 'vllm')
  check('the wire hears the server\'s own bare name (qualifier stripped)', localWireId('local/vllm/qwen3:8b') === 'qwen3:8b')
  check('the qualified profile routes to the qualified server', localLaneProfileFor(localRecordFor('local/vllm/qwen3:8b')!).requestUrl() === `${vllmTwin.root}/v1/chat/completions`)
  check('the legacy bare spelling still resolves (first-listed, no compat break)', localRecordFor('local/qwen3:8b')?.server === 'ollama')
  check('a non-colliding id keeps its bare persisted spelling', rows.some(r => r.value === 'local/llava:latest'))
  await new Promise<void>(resolve => vllmTwin.server.close(() => resolve()))
}

section('9 · the cockpit gauge on a local main (the model line is the served truth)')
{
  const g = await import('../../src/screen/cockpit-gauges/modelGauge.ts')
  __resetLocalDiscoveryForTest()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root}`
  await refreshLocalDiscovery({ force: true })
  const gaugeWindows = await import('../../src/models/roads/local/localWindow.ts')
  gaugeWindows.__resetLocalWindowsForTest()
  gaugeWindows.writeLocalWindowSetting({ id: 'qwen3:8b' }, 'server')
  const live = g.modelGauge('local/qwen3:8b')
  check('a discovered local main paints live', live.state === 'live', live.state)
  if (live.state === 'live') {
    check('server default: the gauge displays the loaded 32768 window with its served reason', live.data.window === 32768 && live.data.windowSource === 'live-current' && live.data.windowReason === 'local server context: served', JSON.stringify(live.data))
    gaugeWindows.writeLocalWindowSetting({ id: 'qwen3:8b' }, undefined)
    const auto = g.modelGauge('local/qwen3:8b')
    check('auto: the gauge keeps the loaded 32768 window until the server confirms a reload', auto.state === 'live' && auto.data.window === 32768 && auto.data.windowSource === 'live-current' && auto.data.windowReason === 'local server context: served', auto.state === 'live' ? JSON.stringify(auto.data) : auto.state)
    const request = resolveContextWindow('local/qwen3:8b')
    check('auto: request budgeting remains the trained 40960 window beside the loaded gauge', request.effectiveWindow === 40960 && (request.fallbackReason ?? '').includes('chosen by Mercury'), JSON.stringify(request))
    OLLAMA_PS.models[0]!.context_length = 40960
    await refreshLocalDiscovery({ force: true })
    const reloaded = g.modelGauge('local/qwen3:8b')
    check('a confirmed reload advances the gauge to the new served 40960 window', reloaded.state === 'live' && reloaded.data.window === 40960 && reloaded.data.windowReason === 'local server context: served', reloaded.state === 'live' ? JSON.stringify(reloaded.data) : reloaded.state)
    OLLAMA_PS.models[0]!.context_length = 32768
    await refreshLocalDiscovery({ force: true })
    check("the provider is routeLaw's 'local'", live.data.provider === 'local', String(live.data.provider))
    check('the provider is USABLE with the keyless credential word (discovery is presence)', live.data.usability?.usable === true && live.data.usability.credential === 'keyless', JSON.stringify(live.data.usability))
  }
  __resetLocalDiscoveryForTest()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  await refreshLocalDiscovery({ force: true })
  const dark = g.modelGauge('local/qwen3:8b')
  check('an undiscovered local main still paints (labelled fallback, never a crash)', dark.state === 'live' && dark.data.window === 200_000 && dark.data.windowSource === 'fallback' && (dark.data.windowReason ?? '').includes('not discovered'), `${dark.state} · ${dark.data.window} · ${dark.data.windowReason ?? ''}`)
  if (dark.state === 'live') {
    const blocker = dark.data.usability?.blockers[0] ?? ''
    check('the blocker is the probe route (start a server / MERCURY_LOCAL_BASE_URL)', blocker.includes('no local server discovered') && blocker.includes('MERCURY_LOCAL_BASE_URL'), blocker)
    check('no borrowed credential words on the account-less family', !blocker.includes('/logins') && !blocker.toLowerCase().includes('sign in'), blocker)
  }
  __resetLocalDiscoveryForTest()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root}`
  await refreshLocalDiscovery({ force: true })
}

section('10 · the cloud-needed census on a local main (named degrades, never silence)')
{
  const { modelSupports1M } = await import('../../src/models/facts/capabilities.ts')
  check('the 1M toggle never lights on a local id', !modelSupports1M('local/qwen3:8b') && !modelSupports1M('local/hf.co/org/model:tag'))
  const { mapMessagesToZai } = await import('../../src/models/roads/zai/zaiCodec.ts')
  const rows = mapMessagesToZai(undefined, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'what is in this picture?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      ],
    } as never,
  ], { imagesSupported: false })
  const userRow = rows.find(r => r.role === 'user')
  check('an image block rides as the loud [image] placeholder when the model takes no images (never dropped silently)', typeof userRow?.content === 'string' && userRow.content.includes('[image]') && !userRow.content.includes('AAAA'), String(userRow?.content))
  const toolRows = mapMessagesToZai(undefined, [
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBBB' } }] },
      ],
    } as never,
  ], { imagesSupported: false })
  const toolRow = toolRows.find(r => r.role === 'tool')
  check('an image tool result degrades loudly too when the model takes no images ([image] in the tool row)', typeof toolRow?.content === 'string' && toolRow.content.includes('[image]'), String(toolRow?.content))
}

section('11 · the silent-truncation guard (proven live: Ollama truncates /v1 prompts to the served window with no signal)')
{
  __resetLocalDiscoveryForTest()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `ollama=${ollama.root}`
  await refreshLocalDiscovery({ force: true })
  const windows = await import('../../src/models/roads/local/localWindow.ts')
  windows.__resetLocalWindowsForTest()
  windows.writeLocalWindowSetting({ id: 'qwen3:8b' }, 'server')
  windows.writeLocalWindowSetting({ id: 'llama3.2:latest' }, 'server')
  const qwen = localRecordFor('local/qwen3:8b')!
  const profile = localLaneProfileFor(qwen)
  const refusal = profile.requestFitRefusal?.({ requestBytes: 240_000, estTokens: 60_000, toolCount: 63, wireModel: 'qwen3:8b' })
  check('fold 46ao: an over-window request refuses with the shared content estimate (60k tokens), not a second byte conversion', (refusal ?? '').includes('60k tokens') && (refusal ?? '').includes('32768'), String(refusal))
  check('the sentence names the silent-truncation reason and the remedy ladder', (refusal ?? '').includes('silently truncate') && (refusal ?? '').includes('OLLAMA_CONTEXT_LENGTH') && (refusal ?? '').includes('--block-tools / --only-mcp'), String(refusal))
  check('the remedy names the in-app road FIRST (/config → Local model window · /model → the row) and the server env after it', (refusal ?? '').includes('/config → Local model window') && (refusal ?? '').indexOf('/config → Local model window') < (refusal ?? '').indexOf('OLLAMA_CONTEXT_LENGTH'), String(refusal))
  check('no borrowed doors (the ladder is windows/catalogs/models, never /logins)', !(refusal ?? '').includes('/logins'), String(refusal))
  check('a fitting request passes silent', profile.requestFitRefusal?.({ requestBytes: 2_000, estTokens: 500, toolCount: 2, wireModel: 'qwen3:8b' }) === undefined)
  check('the window source rides the sentence (served)', (refusal ?? '').includes('tokens — served)'), String(refusal))
  const llama = localRecordFor('local/llama3.2:latest')!
  const numCtxRefusal = localLaneProfileFor(llama).requestFitRefusal?.({ requestBytes: 120_000, estTokens: 30_000, toolCount: 55, wireModel: 'llama3.2:latest' })
  check('a Modelfile num_ctx is a STATED window: a request past it by more than a third (120,000 bytes ≈ 31k on 16384) refuses with its number and source', (numCtxRefusal ?? '').includes('16384') && (numCtxRefusal ?? '').includes('num_ctx'), String(numCtxRefusal))
  check('within a third of the stated window (80,000 bytes ≈ 21k on 16384) the request is SENT — the estimate could be that far off, and the server\'s own answer is the truth', localLaneProfileFor(llama).requestFitRefusal?.({ requestBytes: 80_000, estTokens: 20_000, toolCount: 55, wireModel: 'llama3.2:latest' }) === undefined)
  windows.writeLocalWindowSetting({ id: 'qwen3:8b' }, undefined)
  windows.writeLocalWindowSetting({ id: 'llama3.2:latest' }, undefined)
  const autoRefusal = profile.requestFitRefusal?.({ requestBytes: 240_000, estTokens: 60_000, toolCount: 63, wireModel: 'qwen3:8b' })
  check('under auto the guard reads the window the request will send (the trained max 40,960 on an unread machine) and names the choice', (autoRefusal ?? '').includes('40960 tokens — chosen by Mercury for this session (auto) — /config → Local model window'), String(autoRefusal))
  const autoNumCtxRefusal = localLaneProfileFor(llama).requestFitRefusal?.({ requestBytes: 120_000, estTokens: 30_000, toolCount: 55, wireModel: 'llama3.2:latest' })
  check("under auto a Modelfile num_ctx is the window the request sends (16384, never the trained 131072): the 31k request refuses with its number and source, as under server default", llama.modelfileContext === 16384 && (autoNumCtxRefusal ?? '').includes('16384 tokens — num_ctx)'), String(autoNumCtxRefusal))
  const llava = localRecordFor('local/llava:latest')!
  check('an unstated window (unloaded, no num_ctx) guards only by the window the request will send — the automatic ceiling 131072 under auto: a 100k request is not refused', llava.contextWindow === undefined && localLaneProfileFor(llava).requestFitRefusal?.({ requestBytes: 400_000, estTokens: 100_000, toolCount: 202, wireModel: 'llava:latest' }) === undefined, JSON.stringify(llava.contextWindow))
  const pastCeiling = localLaneProfileFor(llava).requestFitRefusal?.({ requestBytes: 800_000, estTokens: 200_000, toolCount: 202, wireModel: 'llava:latest' })
  check('an unstated window: a 200k request past the ceiling is refused before the send, naming the choice and the setting that lifts it', (pastCeiling ?? '').includes('131072 tokens — chosen by Mercury for this session (auto) — /config → Local model window'), String(pastCeiling))
  const trainedOnly = { ...llava, contextWindow: { tokens: 32768, source: 'model-max' as const } }
  check('a trained maximum the server merely lists (model-max 32768) never guards by itself — only served/modelfile do: a 100k request past that listing is not refused (the guard is the window the request will send, pinned above)', localLaneProfileFor(trainedOnly).requestFitRefusal?.({ requestBytes: 400_000, estTokens: 100_000, toolCount: 202, wireModel: 'llava:latest' }) === undefined)

  windows.writeLocalWindowSetting({ id: 'qwen3:8b' }, 'server')
  const { compatChatCallModel } = await import('../../src/models/roads/openaicompat/compatChatCallModel.ts')
  const chatCountBefore = ollamaChatRequests.length
  const fat = 'x'.repeat(200_000)
  const yielded: Array<{ type?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } }> = []
  for await (const item of compatChatCallModel(profile, {
    messages: [{ type: 'user', message: { role: 'user', content: fat }, uuid: '00000000-0000-4000-8000-000000000001', timestamp: new Date().toISOString() }] as never,
    systemPrompt: [] as never,
    thinkingConfig: { type: 'disabled' } as never,
    tools: [] as never,
    signal: new AbortController().signal,
    options: {
      model: 'local/qwen3:8b',
      querySource: 'user',
      getToolPermissionContext: async () => ({ mode: 'default' }) as never,
    } as never,
  })) {
    yielded.push(item as never)
  }
  const errorMessage = yielded.find(m => m.type === 'assistant' && m.isApiErrorMessage === true) as { message?: { content?: Array<{ text?: string }> | string } } | undefined
  const errorText = ((): string => {
    const content = errorMessage?.message?.content
    if (typeof content === 'string') return content
    return (content ?? []).map(b => b.text ?? '').join('')
  })()
  check('the runtime refuses BEFORE dispatch (one typed api-error yielded)', errorMessage !== undefined && errorText.includes('cannot fit') && errorText.includes('silently truncate'), errorText.slice(0, 160))
  check('NO chat request reached the server', ollamaChatRequests.length === chatCountBefore, `${ollamaChatRequests.length - chatCountBefore} escaped`)
  windows.writeLocalWindowSetting({ id: 'qwen3:8b' }, undefined)
}

section('12 · a llama.cpp server started without --alias lists its model by the file\'s path: Mercury knows it by the file\'s name, and the path still resolves')
{
  const WIN = 'C:\\Users\\sam\\.cache\\huggingface\\hub\\models--unsloth--Qwen3.5-2B-GGUF\\snapshots\\f6d5376be1ed\\Qwen3.5-2B-Q4_K_M.gguf'
  const POSIX = '/Users/sam/models/unsloth/Gemma-4-4B-Q4_K_M.gguf'
  const TWIN = '/Volumes/other/Qwen3.5-2B-Q4_K_M.gguf'
  const heard: string[] = []
  const pathServer = (id: string): ReturnType<typeof serve> => serve((req, body, res) => {
    if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id, aliases: [id], object: 'model', created: 1, owned_by: 'llamacpp', meta: { n_ctx_train: 262144, n_params: 2_000_000_000, size: 1_280_835_840 } }] })
    if (req.url === '/props') return json(res, 200, { default_generation_settings: { n_ctx: 32768 }, total_slots: 1, model_path: id, modalities: { vision: false }, build_info: 'b13024-2ed8d0971' })
    if (req.url !== '/v1/chat/completions') return false
    heard.push(String((JSON.parse(body || '{}') as { model?: unknown }).model))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: id, choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' }] }) + sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: id, choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } }) + 'data: [DONE]\n\n')
    return true
  })
  const many = await serve((req, _body, res) => req.url === '/v1/models' && json(res, 200, { object: 'list', data: Array.from({ length: 30 }, (_, at) => ({ id: `many-${String(at + 1).padStart(2, '0')}`, object: 'model', owned_by: 'vllm', max_model_len: 32768 })) }))
  const [win, posix, twin] = [await pathServer(WIN), await pathServer(POSIX), await pathServer(TWIN)]
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { resolveCurrentRowId } = await import('../../src/commands/model/picker/rows.ts')
  const { readSetupRunning } = await import('../../src/models/local-setup/setupList.ts')
  const { helperModelChoices } = await import('../../src/models/roads/local/helperModel.ts')
  const { localWindowSettingOf } = await import('../../src/models/roads/local/localWindow.ts')
  const { getGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
  const { validateModel } = await import('../../src/models/roads/validateModel.ts')
  const modelDoor = async (model: string): Promise<string> => (await validateModel(model)).error ?? '(accepted)'
  const sameWords = (door: string, said: string): boolean => said.includes(door.charAt(0).toLowerCase() + door.slice(1))
  const turn = async (model: string): Promise<{ said: string; wire: string[] }> => {
    const from = heard.length
    const said: string[] = []
    for await (const row of routedCallModel({ messages: [createUserMessage({ content: 'hi' })] as never, systemPrompt: asSystemPrompt(['proof']), thinkingConfig: { type: 'disabled' }, tools: [] as never, signal: new AbortController().signal, options: { model, querySource: 'sdk', agents: [], isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false, getToolPermissionContext: async () => getEmptyToolPermissionContext() } as never })) {
      const message = row as { type?: string; message?: { content?: Array<{ text?: string }> } }
      if (message.type === 'assistant') said.push((message.message?.content ?? []).map(block => block.text ?? '').join(''))
    }
    return { said: said.join(' '), wire: heard.slice(from) }
  }
  const discover = async (...targets: string[]): Promise<void> => {
    __resetLocalDiscoveryForTest()
    process.env.MERCURY_LOCAL_PROBE_TARGETS = targets.join(',')
    await refreshLocalDiscovery({ force: true })
  }
  const SHORT = 'local/Qwen3.5-2B-Q4_K_M'
  const SHORT_POSIX = 'local/Gemma-4-4B-Q4_K_M'

  await discover(`llamacpp=${win.root}`, `llamacpp=${posix.root}`)
  const rows = getLocalModelOptions()
  check('/model lists each by the file\'s name without .gguf, a Windows path and a POSIX one alike', JSON.stringify(rows.map(r => [r.value, r.label])) === JSON.stringify([[SHORT, 'Qwen3.5-2B-Q4_K_M'], [SHORT_POSIX, 'Gemma-4-4B-Q4_K_M']]), JSON.stringify(rows.map(r => [r.value, r.label])))
  const record = localRecordFor(SHORT)
  check('--model local/<file name> resolves to the server\'s record, bare and server-qualified, and the record keeps the server\'s own id', record?.id === WIN && record.baseUrl === `${win.root}/v1` && localRecordFor('local/llamacpp/Qwen3.5-2B-Q4_K_M') === record && localRecordFor(SHORT_POSIX)?.id === POSIX, JSON.stringify([record?.id, localRecordFor(SHORT_POSIX)?.id]))
  const short = await turn(SHORT)
  check('a turn on the short name is answered, and the wire carries the server\'s own id', short.said.includes('Hi there') && JSON.stringify(short.wire) === JSON.stringify([WIN]), JSON.stringify(short))
  const long = await turn(`local/${WIN}`)
  check('a 1.1.4 home\'s setting, local/<the full path>, selects the same record and sends the same id, for both paths', record !== undefined && localRecordFor(`local/${WIN}`) === record && localRecordFor(`local/${POSIX}`)?.id === POSIX && long.said.includes('Hi there') && JSON.stringify(long.wire) === JSON.stringify([WIN]), JSON.stringify(long))
  check('a window that home stored under the full path still applies, and neither turn wrote a setting under any spelling', record !== undefined && localWindowSettingOf(record, { localModelWindows: { [`local/${WIN}`]: 65536 } }) === 65536 && !JSON.stringify(getGlobalConfig()).includes('Qwen3.5-2B-Q4_K_M'), JSON.stringify(getGlobalConfig().localModelWindows ?? {}))
  check('/model marks the row current for that home: the full-path setting finds the short row', resolveCurrentRowId(rows.map(r => ({ id: r.value!, name: r.label, ctx: '', tag: '', group: r.group! })) as never, `local/${WIN}`) === SHORT, resolveCurrentRowId(rows.map(r => ({ id: r.value!, name: r.label, ctx: '', tag: '', group: r.group! })) as never, `local/${WIN}`))
  const dispatchOf = (id: string): Promise<string> => resolveEngineDispatch(id).then(d => `${d?.backend} ${d?.model} ${d?.displayLabel}`, error => (error instanceof Error ? error.message : String(error)))
  const dispatched = [await dispatchOf(SHORT), await dispatchOf(`local/${WIN}`)]
  check('a crewmate named by either spelling is dispatched on the short name', dispatched.every(d => d === `local ${SHORT} Qwen3.5-2B-Q4_K_M`), JSON.stringify(dispatched))
  const running = (await readSetupRunning()).rows.find(row => row.act.kind === 'gguf' && row.act.pick.kind === 'server' && row.act.pick.wireId === WIN)
  check('/localsetup\'s RUNNING HERE row is named by the file, lands for a session on either spelling, and keeps the server\'s id for the wire', running?.name === 'Qwen3.5-2B-Q4_K_M' && running.selects?.includes(SHORT) === true && running.selects.includes(`local/${WIN}`), JSON.stringify([running?.name, running?.selects]))
  const helper = helperModelChoices({ usable: 64 * 1024 ** 3, session: record ?? null, banked4b: false, twoBOnDisk: false, engine: { found: true } }).find(choice => choice.size === 'session')
  check('the Helper model row names the session\'s model by the file', helper?.label === 'Qwen3.5-2B-Q4_K_M (llama.cpp)', String(helper?.label))
  const unlisted = await turn('local/Nobody-Q4_K_M')
  check('a name no server lists, while these two answer: the refusal names what they list and tells nobody to start a server', unlisted.said.includes(`no local server lists this model (discovered: ${SHORT}, ${SHORT_POSIX}); /model re-probes on open.`) && !unlisted.said.includes('start Ollama') && unlisted.wire.length === 0, unlisted.said)
  const unlistedDoor = await modelDoor('local/Nobody-Q4_K_M')
  check('/model on that name says the same sentence as the turn: what the servers list, and no server to start', unlistedDoor === `No local server lists this model (discovered: ${SHORT}, ${SHORT_POSIX}); /model re-probes on open.` && sameWords(unlistedDoor, unlisted.said), `${unlistedDoor} · the turn: ${unlisted.said}`)

  await discover(`llamacpp=${win.root}`, `llamacpp=${twin.root}`)
  const twins = getLocalModelOptions().map(r => r.value)
  check('two paths ending in the same file: each keeps its full path, as 1.1.4 listed it, and the shared short name selects neither', JSON.stringify(twins) === JSON.stringify([`local/${WIN}`, `local/${TWIN}`]) && localRecordFor(SHORT) === undefined && localRecordFor(`local/${WIN}`)?.baseUrl === `${win.root}/v1` && localRecordFor(`local/${TWIN}`)?.baseUrl === `${twin.root}/v1`, JSON.stringify([twins, localRecordFor(SHORT)?.baseUrl]))
  const shared = await turn(SHORT)
  const SHARED = `2 local models carry this name — the full path selects one (local/${WIN}, local/${TWIN}); /model re-probes on open.`
  check('the shared short name is refused by saying first that two models carry it and that the full path selects one, then both paths, and nothing is sent', shared.said.includes(SHARED) && shared.wire.length === 0, shared.said)
  const sharedDoor = await modelDoor(SHORT)
  check('/model on the shared short name says that sentence, in the turn\'s words, with the fact inside its first sixty characters, which is what the footer\'s one line shows', sharedDoor === SHARED && SHARED.indexOf(' (') <= 60 && sameWords(sharedDoor, shared.said), `${sharedDoor} · the turn: ${shared.said}`)

  await discover(`llamacpp=${win.root}`, `vllm=${many.root}`)
  const crowded = await turn('local/Nobody-Q4_K_M')
  const refusedDispatch = await dispatchOf('local/Nobody-Q4_K_M')
  const bounded = `(discovered: ${SHORT}, ${Array.from({ length: 7 }, (_, at) => `local/many-0${at + 1}`).join(', ')} and 23 more)`
  check('with 31 models discovered the refusal names eight and counts the rest, in a turn and in a crewmate\'s dispatch alike', crowded.said.includes(bounded) && refusedDispatch.includes(bounded), `${crowded.said} · ${refusedDispatch}`)
  const crowdedDoor = await modelDoor('local/Nobody-Q4_K_M')
  check('/model names the same eight and counts the rest', crowdedDoor.includes(bounded) && sameWords(crowdedDoor, crowded.said), crowdedDoor)

  await discover(`ollama=${deadRoot}`)
  const silentDoor = await modelDoor('local/Nobody-Q4_K_M')
  const silent = await turn('local/Nobody-Q4_K_M')
  check('where no server answers, /model and the turn alike still say which servers to start', silentDoor.includes('start Ollama (:11434), LM Studio (:1234), vLLM (:8000) or llama.cpp-server (:8080)') && sameWords(silentDoor, silent.said), `${silentDoor} · the turn: ${silent.said}`)
  for (const s of [win.server, posix.server, twin.server, many.server]) s.close()
}

section("13 · a refused loopback port: the engine Mercury started and that died hands the turn back to discovery at once; a server that may return keeps the reconnect ladder")
{
  const { mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const manager = await import('../../src/tools/engines/project-services/serviceManager.ts')
  const engine = await import('../../src/models/local-engine/serve.ts')
  const { QWEN_2B_GGUF } = await import('../../src/models/local-engine/server/models.ts')
  const { routedCallModel } = await import('../../src/models/roads/callModelRouter.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const RULE = 'the rule is engineHasDied in src/models/roads/local/localCallModel.ts, reading engineDied in src/models/local-engine/serve.ts and the pid probeMercuryEngine reads off /health in src/models/roads/local/localDiscovery.ts'
  const ENGINE_MODEL = 'local/qwen3.5-2b'
  const PLAIN = 'Plain-7B-Q4_K_M.gguf'
  const NEW_SESSION = "API Error: no local server lists this model — /model serves it on Mercury's engine. Model 'local/qwen3.5-2b' cannot run."
  const answered: string[] = []
  const answer = (res: ServerResponse, id: string, by: string): true => {
    answered.push(by)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: id, choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' }] }) + sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: id, choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } }) + 'data: [DONE]\n\n')
    return true
  }
  let frontPid = process.pid
  const engineRoute = (by: string, pid: () => number): Route => (req, _body, res) => {
    if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 8192 }] })
    if (req.url === '/health') return json(res, 200, { status: 'ok', model: 'qwen3.5-2b', version: '1.1.5', backend: 'metal', served_by: 'mercury-llamacpp', pid: pid() })
    return req.url === '/v1/chat/completions' && answer(res, 'qwen3.5-2b', by)
  }
  const plainRoute: Route = (req, _body, res) => {
    if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: PLAIN, object: 'model', created: 1, owned_by: 'llamacpp', meta: { n_ctx_train: 32768 } }] })
    if (req.url === '/props') return json(res, 200, { default_generation_settings: { n_ctx: 32768 }, total_slots: 1, model_path: PLAIN, modalities: { vision: false }, build_info: 'b13024-2ed8d0971' })
    return req.url === '/v1/chat/completions' && answer(res, PLAIN, 'plain')
  }
  const down = (server: Server): Promise<void> => new Promise(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
  const until = async (done: () => boolean): Promise<boolean> => {
    for (let tries = 0; tries < 200 && !done(); tries++) await new Promise(resolve => setTimeout(resolve, 25))
    return done()
  }
  const discover = async (target: string): Promise<void> => {
    __resetLocalDiscoveryForTest()
    process.env.MERCURY_LOCAL_PROBE_TARGETS = target
    await refreshLocalDiscovery({ force: true })
  }
  const turn = async (model: string, onFirstWait?: () => Promise<unknown>): Promise<{ said: string; waits: number; by: string[] }> => {
    const from = answered.length
    const said: string[] = []
    let waits = 0
    for await (const row of routedCallModel({ messages: [createUserMessage({ content: 'hi' })] as never, systemPrompt: asSystemPrompt(['proof']), thinkingConfig: { type: 'disabled' }, tools: [] as never, signal: new AbortController().signal, options: { model, querySource: 'sdk', agents: [], isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false, getToolPermissionContext: async () => getEmptyToolPermissionContext() } as never })) {
      const message = row as { type?: string; subtype?: string; message?: { content?: Array<{ text?: string }> } }
      if (message.type === 'system' && message.subtype === 'api_error') {
        if (waits++ === 0) await onFirstWait?.()
      } else if (message.type === 'assistant') said.push((message.message?.content ?? []).map(block => block.text ?? '').join(''))
    }
    return { said: said.join(' '), waits, by: answered.slice(from) }
  }
  const project = join(HOME, 'engine-project')
  const servedFile = join(HOME, 'local-engine', 'served.json')
  mkdirSync(project, { recursive: true })
  mkdirSync(join(HOME, 'local-engine'), { recursive: true })
  const startedByMercury = async (port: number): Promise<number> => {
    const started = await manager.startService({ spec: { name: engine.ENGINE_SERVICES.session, command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: project, readiness: [], readinessMode: 'all', restart: 'never', lifecycle: 'project' }, sessionId: 'proof' })
    const pid = 'record' in started ? (started.record.pid ?? 0) : 0
    writeFileSync(servedFile, JSON.stringify({ repo: QWEN_2B_GGUF.repo, name: 'qwen3.5-2b', port, window: 8192, pid, startedAt: '2026-12-08T07:00:00.000Z', promptCacheGib: 1, project }))
    frontPid = pid
    return pid
  }
  const outer = { MERCURY_RECONNECT_SCALE: process.env.MERCURY_RECONNECT_SCALE, MERCURY_RECONNECT_BUDGET_MINUTES: process.env.MERCURY_RECONNECT_BUDGET_MINUTES }
  Object.assign(process.env, { MERCURY_RECONNECT_SCALE: '0.01', MERCURY_RECONNECT_BUDGET_MINUTES: '0.02' })
  let up = await serve(engineRoute('front', () => frontPid))
  let plain = await serve(plainRoute)
  const elsewhere = await serve(engineRoute('elsewhere', () => process.pid))
  const root = up.root
  const port = Number(new URL(root).port)
  const plainPort = Number(new URL(plain.root).port)
  const back = async (): Promise<void> => {
    up = await serve(engineRoute('front', () => frontPid), port)
  }
  try {
    let pid = await startedByMercury(port)
    await discover(`mercury=${root}`)
    const served = await turn(ENGINE_MODEL)
    check('the fixture is an engine Mercury started, discovery holds its pid, and a turn on its model is answered with no wait', pid > 0 && engine.engineServiceOf(root) !== undefined && localRecordFor(ENGINE_MODEL)?.server === 'mercury' && localRecordFor(ENGINE_MODEL)?.enginePid === pid && served.said.includes('Hi there') && served.waits === 0, `${JSON.stringify(served)} · ${RULE}`)

    process.kill(pid, 'SIGKILL')
    await down(up.server)
    await until(() => engine.engineServiceOf(root) === undefined)
    const died = await turn(ENGINE_MODEL)
    check('that engine is killed by its pid under the open session: the next turn ends at once in the words a new session reads, with no reconnect line', died.said === NEW_SESSION && died.waits === 0, `${JSON.stringify(died)} · ${RULE}`)
    const after = await turn(ENGINE_MODEL)
    check('the turn after it takes the new-session road and says the same sentence', after.said === NEW_SESSION && after.waits === 0, `${JSON.stringify(after)} · ${RULE}`)

    await back()
    pid = await startedByMercury(port)
    await discover(`mercury=${root}`)
    process.kill(pid, 'SIGKILL')
    await down(up.server)
    await until(() => engine.engineServiceOf(root) === undefined)
    process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${root},mercury=${elsewhere.root}`
    const moved = await turn(ENGINE_MODEL)
    check('killed again while another engine lists the model on another port: the same turn is answered there, with no reconnect line', moved.said.includes('Hi there') && moved.waits === 0 && moved.by.join() === 'elsewhere' && localRecordFor(ENGINE_MODEL)?.baseUrl === `${elsewhere.root}/v1`, `${JSON.stringify(moved)} · ${RULE}`)

    frontPid = process.pid
    await back()
    await discover(`mercury=${root}`)
    await down(up.server)
    const byHand = await turn(ENGINE_MODEL, back)
    check('an engine started by hand on that port, while the dead one\'s record remains, refuses and returns: the turn waits on the reconnect ladder and is answered, as at base', byHand.said.includes('Hi there') && byHand.waits >= 1 && byHand.by.join() === 'front', `${JSON.stringify(byHand)} · ${RULE}`)

    pid = await startedByMercury(port)
    await discover(`mercury=${root}`)
    await down(up.server)
    const starting = await turn(ENGINE_MODEL, back)
    check('an engine Mercury started whose service is alive refuses and returns (a start in flight): the ladder waits and the turn is answered', pid > 0 && engine.engineServiceOf(root) !== undefined && starting.said.includes('Hi there') && starting.waits >= 1, `${JSON.stringify(starting)} · ${RULE}`)

    await discover(`mercury=${root}`)
    await manager.stopService(project, engine.ENGINE_SERVICES.session)
    await down(up.server)
    const restarting = await turn(ENGINE_MODEL, back)
    check('an engine Mercury itself stopped, as it does to start it again, refuses and returns: the ladder waits and the turn is answered', engine.engineServiceOf(root) === undefined && restarting.said.includes('Hi there') && restarting.waits >= 1, `${JSON.stringify(restarting)} · ${RULE}`)

    await discover(`llamacpp=${plain.root}`)
    await down(plain.server)
    const other = await turn('local/Plain-7B-Q4_K_M', async () => {
      plain = await serve(plainRoute, plainPort)
    })
    check('a llama.cpp server Mercury did not start refuses and returns: the ladder waits and the turn is answered, as at base', other.said.includes('Hi there') && other.waits >= 1, `${JSON.stringify(other)} · ${RULE}`)
  } finally {
    await manager.stopService(project, engine.ENGINE_SERVICES.session)
    await down(up.server)
    await down(plain.server)
    await down(elsewhere.server)
    rmSync(servedFile, { force: true })
    for (const [name, value] of Object.entries(outer)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

for (const s of [ollama.server, lmstudio.server, lmstudioOld.server, vllm.server, llamacpp.server]) s.close()
console.log(`\n${failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
