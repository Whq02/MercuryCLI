#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'local-qwen-template-efforts-proof-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL
delete process.env.MERCURY_EFFORT_LEVEL

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const j = (v: unknown): string => JSON.stringify(v) ?? ''

const QWEN_REPO = 'Qwen/Qwen3.8-27B'
const QWEN_GGUF = 'Qwen3.8-27B-Q4_K_M.gguf'
const QWEN_SERVED_NAME = 'qwen-3.8-27b'
const QWEN_RENAMED_GGUF = 'qwen3_8-27b-q4_k_m.gguf'
const QWEN3_8B_GGUF = 'Qwen3-8B-Q4_K_M.gguf'
const RENAMED_NO_GENERATION = 'my-coder.gguf'
const QWEN_GGUF_STATED = 'Qwen3.8-27B-Q8_0.gguf'
const OLDER_QWEN = 'Qwen/Qwen3.6-27B'
const OTHER = 'google/gemma-4-26b-a4b'
const TEMPLATE_WORDS = ['xhigh', 'medium', 'low']
const QWEN4_REPO = 'Qwen/Qwen4-35B-A3B'
const QWEN4_GGUF = 'Qwen4-35B-A3B-UD-Q4_K_XL'
const QWEN4_ALIAS = 'qwen4-35b-a3b'
const QWEN4_UNSTATED_GGUF = 'Qwen4-35B-A3B-Q8_0.gguf'
const QWEN4_TEMPLATE_WORDS = ['xhigh', 'high', 'low', 'off']
const QWEN4_STEPS = { none: 'low', minimal: 'low', medium: 'high', max: 'xhigh' }
const ASKED = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const SIX = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

type Hit = { server: string; body: Record<string, unknown> }
const hits: Hit[] = []
function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
function templateRaise(kind: 'vllm' | 'llamacpp', body: Record<string, unknown>): string | undefined {
  if (/qwen4/i.test(String(body.model))) {
    const asked = body.reasoning_effort
    if (asked === undefined || QWEN4_TEMPLATE_WORDS.includes(String(asked)) || (kind === 'llamacpp' && asked === 'none')) return undefined
    return kind === 'llamacpp' ? `reasoning_effort "${String(asked)}" is not supported by the chat template, supported levels: low, high, xhigh` : `Unexpected reasoning effort ${String(asked)}. Supported efforts are xhigh, high, low and off.`
  }
  if (!/qwen3\.8/i.test(String(body.model)) && body.model !== QWEN_SERVED_NAME && body.model !== QWEN_RENAMED_GGUF && body.model !== RENAMED_NO_GENERATION) return undefined
  const kwargs = (body.chat_template_kwargs ?? {}) as Record<string, unknown>
  if (kwargs.enable_thinking === false) return undefined
  const word = body.reasoning_effort ?? kwargs.reasoning_effort
  return word === undefined || TEMPLATE_WORDS.includes(String(word)) ? undefined : `Unexpected reasoning effort ${String(word)}. Supported types are xhigh (default), medium, and low.`
}
function serve(kind: 'vllm' | 'llamacpp', stated?: { ids: string[]; levels: unknown }): Promise<{ server: Server; root: string }> {
  return new Promise(resolve => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = ''
      req.on('data', chunk => {
        raw += String(chunk)
      })
      req.on('end', () => {
        const url = req.url ?? ''
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
        if (kind === 'vllm' && url === '/v1/models') return json(res, 200, { object: 'list', data: [QWEN_REPO, QWEN_SERVED_NAME, OLDER_QWEN, OTHER, QWEN4_REPO].map(id => ({ id, object: 'model', owned_by: 'vllm', max_model_len: 262144 })) })
        if (kind === 'llamacpp' && url === '/v1/models') return json(res, 200, { object: 'list', data: (stated?.ids ?? [QWEN_GGUF, QWEN_RENAMED_GGUF, QWEN3_8B_GGUF, QWEN4_UNSTATED_GGUF]).map(id => ({ id, object: 'model', owned_by: 'llamacpp', meta: { n_ctx_train: 262144, n_params: 27320697856, size: 17741872134 } })) })
        if (kind === 'llamacpp' && url === '/props') return json(res, 200, { default_generation_settings: { n_ctx: 65536 }, build_info: 'b7000', total_slots: 1, ...(stated !== undefined ? { chat_template_caps: { reasoning_effort_levels: stated.levels } } : {}) })
        if (url === '/v1/chat/completions' && req.method === 'POST') {
          hits.push({ server: kind, body })
          const raised = templateRaise(kind, body)
          const refusal = kind === 'vllm' || /qwen4/i.test(String(body.model)) ? 400 : 500
          if (raised !== undefined) return json(res, refusal, { error: { message: raised, type: kind === 'vllm' ? 'BadRequestError' : refusal === 400 ? 'invalid_request_error' : 'server_error', code: refusal } })
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'pong' }, finish_reason: null }] })}\n\n`)
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 } })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        json(res, 404, { error: 'not found' })
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({ server, root: `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}` })
    })
  })
}

const vllm = await serve('vllm')
const llamacpp = await serve('llamacpp')
const llamacppStated = await serve('llamacpp', { ids: [RENAMED_NO_GENERATION, QWEN_GGUF_STATED], levels: ['low', 'medium', 'xhigh'] })
const llamacppQwen4 = await serve('llamacpp', { ids: [QWEN4_GGUF, QWEN4_ALIAS], levels: ['low', 'high', 'xhigh'] })
process.env.MERCURY_LOCAL_PROBE_TARGETS = `vllm=${vllm.root},llamacpp=${llamacpp.root},llamacpp=${llamacppStated.root},llamacpp=${llamacppQwen4.root}`

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const template = await import('../../src/models/facts/pins/qwenTemplate.ts')
const readsEffort = (id: string): boolean => template.qwenTemplateEfforts(id) !== undefined
const { effortVocabularyFor } = await import('../../src/models/facts/capabilities.ts')
const { resolveEffortTruth } = await import('../../src/models/effort/effort.ts')
const { refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
const { localRecordFor } = await import('../../src/models/roads/local/localCatalogue.ts')
const local = await import('../../src/models/roads/local/localCallModel.ts')
const { LOCAL_SERVER_EFFORTS } = await import('../../src/models/roads/openaicompat/compatWire.ts')
const { HOST_RECIPES } = await import('../../src/models/hosting/recipes.ts')
await refreshLocalDiscovery({ force: true })

async function ask(id: string, effortValue: string | undefined): Promise<{ sent: unknown; chats: number; error: string | undefined; text: string }> {
  const before = hits.length
  let error: string | undefined
  let text = ''
  for await (const item of local.localCallModel({
    messages: [{ type: 'user', message: { role: 'user', content: 'ping' }, uuid: '00000000-0000-4000-8000-000000000001', timestamp: new Date().toISOString() }] as never,
    systemPrompt: ['You are a proof seat.'] as never,
    thinkingConfig: { type: 'enabled', budget_tokens: 1024 } as never,
    tools: [] as never,
    signal: new AbortController().signal,
    options: { model: `local/${id}`, querySource: 'main_thread', ...(effortValue !== undefined ? { effortValue } : {}), getToolPermissionContext: async () => ({ mode: 'default' }) as never } as never,
  })) {
    const row = item as { type?: string; isApiErrorMessage?: boolean; message?: { content?: Array<{ text?: string }> } }
    const words = (row.message?.content ?? []).map(block => block.text ?? '').join('')
    if (row.type === 'assistant' && row.isApiErrorMessage === true) error = words
    else if (row.type === 'assistant') text += words
  }
  const sent = hits.slice(before)
  return { sent: sent.at(-1)?.body.reasoning_effort, chats: sent.length, error, text }
}

section("1 · the rule: which ids name a model whose template reads reasoning_effort and refuses the words it lacks (Qwen 3.8 onward; Qwen 3.8 takes xhigh, medium and low, read from the vendor's chat_template.jinja)")
{
  const reads = ['Qwen/Qwen3.8-27B', 'Qwen3.8-27B-Q4_K_M.gguf', 'qwen3.8:27b', 'Qwen/Qwen3.8-Flash-Next', 'Qwen/Qwen3.8-2.4T-A95B-FP8', '/models/Qwen3.8-27B', 'qwen4-27b', 'Qwen/Qwen4-27B', 'qwen4.gguf']
  const spelled = ['qwen-3.8-27b', 'Qwen-3.8-27B', 'qwen_3.8_27b', 'qwen 3.8 27b.gguf', 'qwen3_8-27b-q4_k_m.gguf', 'Qwen_Qwen3.8-27B-Q4_K_M.gguf', 'qwen-4-27b']
  const sized = ['Qwen3-8B-Q4_K_M.gguf', 'qwen3_8b.gguf', 'qwen-3-8b.gguf', 'qwen3-8-27b.gguf', 'qwen-2.5-coder-7b.gguf', 'qwen3_6-27b.gguf', 'qwen-72b-chat', 'qwen-max', 'qwen-vl-max-2025-08-13']
  const others = ['qwen40', 'qwen45-turbo', 'Qwen/Qwen3.6-27B', 'Qwen/Qwen3.5-9B', 'qwen2.5-coder:3b', 'Qwen/Qwen3-Coder-Next', 'Qwen/Qwen-AgentWorld-35B-A3B', OTHER, 'kimi-k3']
  check('Qwen 3.8 and Qwen 4 ids read it, by repo id, GGUF name, tag or path', reads.every(id => readsEffort(id)), j(reads.filter(id => !readsEffort(id))) + ' | ids listed must be read by qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts')
  check('the same generation spelled with a mark after the family word or an underscore for the point (qwen-3.8-27b, qwen_3.8_27b, qwen3_8-27b…) reads it too', spelled.every(id => readsEffort(id)), j(spelled.filter(id => !readsEffort(id))) + ' | make qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts accept these spellings')
  check('a parameter count is not a generation (Qwen3-8B, qwen3_8b, qwen-3-8b), nor an older generation in either spelling, nor a hosted name with no generation', sized.every(id => !readsEffort(id)), j(sized.filter(id => readsEffort(id))) + ' | qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts must not read these ids')
  check('a generation glued to more digits (qwen40, qwen45-turbo), the older open weights (3.5, 3.6: no reasoning_effort in their template) and other families do not', others.every(id => !readsEffort(id)), j(others.filter(id => readsEffort(id))) + ' | qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts must not read these ids')
  check("the words and the map: low · medium · xhigh; none and minimal step to low, high and max to xhigh; a word outside Mercury's ladder maps to nothing", j(template.QWEN_TEMPLATE_EFFORTS) === j(['low', 'medium', 'xhigh']) && j(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(word => template.qwenTemplateEffort(word))) === j(['low', 'low', 'low', 'medium', 'xhigh', 'xhigh', 'xhigh', undefined]), j(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(word => template.qwenTemplateEffort(word))) + ' | fix QWEN_TEMPLATE_EFFORTS or qwenTemplateEffort in src/models/facts/pins/qwenTemplate.ts')
  const qwenRecipes = HOST_RECIPES.filter(row => row.model.startsWith('Qwen/Qwen3.8') && row.efforts !== undefined)
  check("the hosting recipes' verified Qwen 3.8 rows state the same three words", qwenRecipes.length >= 3 && qwenRecipes.every(row => j([...row.efforts!.levels].sort()) === j([...template.QWEN_TEMPLATE_EFFORTS].sort())), j(qwenRecipes.map(row => [row.id, row.efforts?.levels])) + ' | align the Qwen/Qwen3.8 rows (efforts.levels) in HOST_RECIPES in src/models/hosting/recipes.ts with QWEN_TEMPLATE_EFFORTS')
}

section('2 · the view: a vLLM or llama.cpp row serving Qwen 3.8 offers low · medium · xhigh (red on the base: the six server words); every other row keeps what it had')
{
  const expected = { kind: 'provider', source: 'local', vocabulary: ['low', 'medium', 'xhigh'], thinkingGated: false, steps: template.QWEN_TEMPLATE_EFFORT_STEPS }
  check('discovery: the two Qwen 3.8 rows, an older Qwen and another family on vLLM and llama.cpp', localRecordFor(`local/${QWEN_REPO}`)?.server === 'vllm' && localRecordFor(`local/${QWEN_GGUF}`)?.server === 'llamacpp' && localRecordFor(`local/${OLDER_QWEN}`)?.server === 'vllm' && localRecordFor(`local/${OTHER}`)?.server === 'vllm', 'refreshLocalDiscovery in src/models/roads/local/localDiscovery.ts did not record the fixture models with the expected server kind')
  check('the vLLM row: low · medium · xhigh with the word map', j(effortVocabularyFor(`local/${QWEN_REPO}`)) === j(expected), j(effortVocabularyFor(`local/${QWEN_REPO}`)) + ' | effortVocabularyFor in src/models/facts/capabilities.ts must give a vLLM Qwen 3.8 row the three words and QWEN_TEMPLATE_EFFORT_STEPS')
  check('the llama.cpp row: the same words and map, its view gated by thinking with none as the off word (its server reads reasoning_effort none as thinking off)', j(effortVocabularyFor(`local/${QWEN_GGUF}`)) === j({ kind: 'provider', source: 'local', vocabulary: ['low', 'medium', 'xhigh'], thinkingGated: true, thinkingOffWire: 'none', steps: template.QWEN_TEMPLATE_EFFORT_STEPS }), j(effortVocabularyFor(`local/${QWEN_GGUF}`)) + ' | effortVocabularyFor in src/models/facts/capabilities.ts must give a llama.cpp Qwen 3.8 row the three words, the steps, thinkingGated and thinkingOffWire none')
  for (const id of [OLDER_QWEN, OTHER]) {
    check(`${id} keeps the six server words and no map`, j(effortVocabularyFor(`local/${id}`)) === j({ kind: 'provider', source: 'local', vocabulary: SIX, thinkingGated: false }), j(effortVocabularyFor(`local/${id}`)) + ' | effortVocabularyFor in src/models/facts/capabilities.ts must keep the six server words for rows qwenTemplateEfforts does not read')
  }
  const servedEfforts = (local as Partial<typeof local>).localServedEfforts
  check('an Ollama row is not this rule\'s: its words come from the server\'s own statement', servedEfforts !== undefined && j(servedEfforts({ id: 'qwen3.8:27b', server: 'ollama', baseUrl: 'x' })) === j({ vocabulary: LOCAL_SERVER_EFFORTS.ollama }), servedEfforts === undefined ? 'localServedEfforts is not exported by this tree' : 'localServedEfforts in src/models/roads/local/localCallModel.ts must return LOCAL_SERVER_EFFORTS.ollama for an Ollama row')
  const high = resolveEffortTruth(`local/${QWEN_REPO}`, 'high', { thinkingEnabled: true })
  check('the truth for a saved high: wire and label xhigh, adjusted from high; the selectable rungs are the three', high.wire === 'xhigh' && high.label === 'xhigh' && high.adjustedFrom === 'high' && j(high.selectable) === j(['low', 'medium', 'xhigh']), j({ wire: high.wire, label: high.label, adjustedFrom: high.adjustedFrom, selectable: high.selectable }) + ' | resolveEffortTruth in src/models/effort/effort.ts must report xhigh, adjusted from high, with the three selectable rungs')
}

section("3 · the wire: whatever word is asked, the request carries one the template accepts and the turn settles (red on the base: minimal, high and max ride as they stand and the template's refusal ends the turn)")
{
  for (const id of [QWEN_REPO, QWEN_GGUF, QWEN_SERVED_NAME, QWEN_RENAMED_GGUF]) {
    const server = `${localRecordFor(`local/${id}`)!.server} ${id}`
    const outcomes: Array<{ word: string; sent: unknown; chats: number; error: string | undefined; text: string }> = []
    for (const word of ASKED) outcomes.push({ word, ...(await ask(id, word)) })
    check(`${server}: every one of the six asked words settles in one request with no refusal`, outcomes.every(row => row.error === undefined && row.text === 'pong' && row.chats === 1), j(outcomes.filter(row => row.error !== undefined || row.chats !== 1).map(row => [row.word, row.sent, row.chats, row.error?.slice(0, 160)])) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send a word the template accepts (qwenTemplateEffort) for a Qwen 3.8 row')
    check(`${server}: minimal → low · low → low · medium → medium · high → xhigh · xhigh → xhigh · max → xhigh`, j(outcomes.map(row => row.sent)) === j(['low', 'low', 'medium', 'xhigh', 'xhigh', 'xhigh']), j(outcomes.map(row => [row.word, row.sent])) + ' | the word map is qwenTemplateEffort in src/models/facts/pins/qwenTemplate.ts, applied in localCallModel')
    const bare = await ask(id, undefined)
    check(`${server}: with no word asked no reasoning_effort rides (the template's own default stands)`, bare.sent === undefined && bare.error === undefined && bare.chats === 1, j(bare) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send no reasoning_effort when no effort is asked')
  }
  const other = await ask(OTHER, 'high')
  check('another family on the same vLLM still carries the asked word unchanged (high)', other.sent === 'high' && other.error === undefined, j(other) + ' | localCallModel in src/models/roads/local/localCallModel.ts must leave the word alone for a row qwenTemplateEfforts does not read')
  const eightB = await ask(QWEN3_8B_GGUF, 'high')
  check('a Qwen3 of eight billion parameters on the same llama.cpp carries the asked word unchanged (high)', eightB.sent === 'high' && eightB.error === undefined, j(eightB) + ' | qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts must not read Qwen3-8B, and localCallModel must leave the word alone')
  const older = await ask(OLDER_QWEN, 'max')
  check('an older Qwen whose template does not read the word still carries it unchanged (max)', older.sent === 'max' && older.error === undefined, j(older) + ' | qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts must not read Qwen3.6, and localCallModel must leave the word alone')
}

section("4 · a llama.cpp server that states its template's levels in /props (chat_template_caps.reasoning_effort_levels): a file whose name carries no generation gets the server's own levels on the dial, and every asked word settles")
{
  const record = localRecordFor(`local/${RENAMED_NO_GENERATION}`)
  check('discovery reads the levels the server states for its template, lowest first', record?.server === 'llamacpp' && j(record.efforts) === j(['low', 'medium', 'xhigh']), j(record) + ' | refreshLocalDiscovery in src/models/roads/local/localDiscovery.ts must read chat_template_caps.reasoning_effort_levels from /props into the record efforts, lowest first')
  check('no name rule reads the file', !readsEffort(RENAMED_NO_GENERATION), 'qwenTemplateEfforts in src/models/facts/pins/qwenTemplate.ts must not read a file name with no generation')
  check("the view: the server's three levels and no word map", j(effortVocabularyFor(`local/${RENAMED_NO_GENERATION}`)) === j({ kind: 'provider', source: 'local', vocabulary: ['low', 'medium', 'xhigh'], thinkingGated: true, thinkingOffWire: 'none' }), j(effortVocabularyFor(`local/${RENAMED_NO_GENERATION}`)) + ' | effortVocabularyFor in src/models/facts/capabilities.ts must use the levels the server states, with no word map')
  const outcomes: Array<{ word: string; sent: unknown; chats: number; error: string | undefined; text: string }> = []
  for (const word of ASKED) outcomes.push({ word, ...(await ask(RENAMED_NO_GENERATION, word)) })
  check('every one of the six asked words settles in one request with no refusal', outcomes.every(row => row.error === undefined && row.text === 'pong' && row.chats === 1), j(outcomes.filter(row => row.error !== undefined || row.chats !== 1).map(row => [row.word, row.sent, row.chats, row.error?.slice(0, 160)])) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send one of the levels the server states')
  check('minimal → low · low → low · medium → medium · high → medium · xhigh → xhigh · max → xhigh: a word the server does not state rides as the nearest it does, never above the word asked', j(outcomes.map(row => row.sent)) === j(['low', 'low', 'medium', 'medium', 'xhigh', 'xhigh']), j(outcomes.map(row => [row.word, row.sent])) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send the nearest stated level, never above the word asked')
  const high = resolveEffortTruth(`local/${RENAMED_NO_GENERATION}`, 'high', { thinkingEnabled: true })
  check('the truth for a saved high names what rides: medium, adjusted from high', high.wire === 'medium' && high.label === 'medium' && high.adjustedFrom === 'high', j({ wire: high.wire, label: high.label, adjustedFrom: high.adjustedFrom }) + ' | resolveEffortTruth in src/models/effort/effort.ts must report medium, adjusted from high, for the stated levels')
  const bare = await ask(RENAMED_NO_GENERATION, undefined)
  check("with no word asked no reasoning_effort rides", bare.sent === undefined && bare.error === undefined && bare.chats === 1, j(bare) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send no reasoning_effort when no effort is asked')
  check('a file the Qwen 3.8 rule reads keeps the rule and its word map on the same server', j(effortVocabularyFor(`local/${QWEN_GGUF_STATED}`)) === j({ kind: 'provider', source: 'local', vocabulary: ['low', 'medium', 'xhigh'], thinkingGated: true, thinkingOffWire: 'none', steps: template.QWEN_TEMPLATE_EFFORT_STEPS }) && (await ask(QWEN_GGUF_STATED, 'high')).sent === 'xhigh', 'a Qwen 3.8 file name must keep the name rule: effortVocabularyFor in src/models/facts/capabilities.ts and localCallModel must still apply qwenTemplateEffort when the server states levels')
  check('a llama.cpp server that states nothing keeps the six server words', localRecordFor(`local/${QWEN3_8B_GGUF}`)?.efforts === undefined && j(effortVocabularyFor(`local/${QWEN3_8B_GGUF}`)) === j({ kind: 'provider', source: 'local', vocabulary: SIX, thinkingGated: true, thinkingOffWire: 'none' }), `${j(localRecordFor(`local/${QWEN3_8B_GGUF}`)?.efforts)} ${j(effortVocabularyFor(`local/${QWEN3_8B_GGUF}`))} | a server that states no levels must leave efforts unset in src/models/roads/local/localDiscovery.ts and keep the six words in effortVocabularyFor`)
}

section("5 · Qwen 4: its template takes xhigh, high and low, and refuses medium (read from the chat template inside unsloth's Qwen4-35B-A3B GGUF and from llama.cpp b12977's /props, 2026-12-04; red on the base: medium rides as it stands and the template's refusal ends the turn)")
{
  const stated = { kind: 'provider', source: 'local', vocabulary: ['low', 'high', 'xhigh'], thinkingGated: true, thinkingOffWire: 'none', steps: QWEN4_STEPS }
  check('discovery: the Qwen 4 rows on vLLM and on the two llama.cpp servers, with the levels the one server states', localRecordFor(`local/${QWEN4_REPO}`)?.server === 'vllm' && localRecordFor(`local/${QWEN4_UNSTATED_GGUF}`)?.server === 'llamacpp' && j(localRecordFor(`local/${QWEN4_GGUF}`)?.efforts) === j(['low', 'high', 'xhigh']) && j(localRecordFor(`local/${QWEN4_ALIAS}`)?.efforts) === j(['low', 'high', 'xhigh']), j([QWEN4_REPO, QWEN4_UNSTATED_GGUF, QWEN4_GGUF, QWEN4_ALIAS].map(id => [id, localRecordFor(`local/${id}`)?.server, localRecordFor(`local/${id}`)?.efforts])) + ' | refreshLocalDiscovery in src/models/roads/local/localDiscovery.ts must record the Qwen 4 fixture rows')
  check('the rule gives Qwen 4 its own three words, and its map steps a missing word up: none and minimal to low, medium to high, max to xhigh', j(template.qwenTemplateEfforts(QWEN4_ALIAS)) === j(['low', 'high', 'xhigh']) && j(template.qwenTemplateEfforts(QWEN_GGUF)) === j(['low', 'medium', 'xhigh']) && template.qwenTemplateEfforts(OLDER_QWEN) === undefined && j(template.qwenTemplateSteps(['low', 'high', 'xhigh'])) === j(QWEN4_STEPS) && j(template.qwenTemplateSteps(['low', 'medium', 'xhigh'])) === j(template.QWEN_TEMPLATE_EFFORT_STEPS), j([template.qwenTemplateEfforts(QWEN4_ALIAS), template.qwenTemplateSteps(['low', 'high', 'xhigh'])]) + ' | qwenTemplateEfforts and qwenTemplateSteps in src/models/facts/pins/qwenTemplate.ts must give a Qwen 4 id low · high · xhigh and step a missing word up')
  for (const id of [QWEN4_GGUF, QWEN4_ALIAS, QWEN4_UNSTATED_GGUF]) {
    check(`the llama.cpp view of ${id}: low · high · xhigh with the map, gated by thinking with none as the off word`, j(effortVocabularyFor(`local/${id}`)) === j(stated), j(effortVocabularyFor(`local/${id}`)) + ' | localServedEfforts in src/models/roads/local/localCallModel.ts must give a llama.cpp Qwen 4 row the levels its server states, or the Qwen 4 words of qwenTemplateEfforts when it states none')
  }
  check('the vLLM view: the same words and map', j(effortVocabularyFor(`local/${QWEN4_REPO}`)) === j({ kind: 'provider', source: 'local', vocabulary: ['low', 'high', 'xhigh'], thinkingGated: false, steps: QWEN4_STEPS }), j(effortVocabularyFor(`local/${QWEN4_REPO}`)) + ' | localServedEfforts in src/models/roads/local/localCallModel.ts must give a vLLM Qwen 4 row the Qwen 4 words of qwenTemplateEfforts')
  for (const id of [QWEN4_REPO, QWEN4_GGUF, QWEN4_ALIAS, QWEN4_UNSTATED_GGUF]) {
    const server = `${localRecordFor(`local/${id}`)!.server} ${id}`
    const outcomes: Array<{ word: string; sent: unknown; chats: number; error: string | undefined; text: string }> = []
    for (const word of ASKED) outcomes.push({ word, ...(await ask(id, word)) })
    check(`${server}: every one of the six asked words settles in one request with no refusal`, outcomes.every(row => row.error === undefined && row.text === 'pong' && row.chats === 1), j(outcomes.filter(row => row.error !== undefined || row.chats !== 1).map(row => [row.word, row.sent, row.chats, row.error?.slice(0, 160)])) + ' | localCallModel in src/models/roads/local/localCallModel.ts must send a word the Qwen 4 template accepts (qwenTemplateEffort with the row\'s words)')
    check(`${server}: minimal → low · low → low · medium → high · high → high · xhigh → xhigh · max → xhigh`, j(outcomes.map(row => row.sent)) === j(['low', 'low', 'high', 'high', 'xhigh', 'xhigh']), j(outcomes.map(row => [row.word, row.sent])) + ' | the word map is qwenTemplateSteps in src/models/facts/pins/qwenTemplate.ts over the row\'s words, applied in localCallModel')
  }
  const medium = resolveEffortTruth(`local/${QWEN4_ALIAS}`, 'medium', { thinkingEnabled: true })
  check('the truth for a saved medium: wire and label high, adjusted from medium; the selectable rungs are the three', medium.wire === 'high' && medium.label === 'high' && medium.adjustedFrom === 'medium' && j(medium.selectable) === j(['low', 'high', 'xhigh']), j({ wire: medium.wire, label: medium.label, adjustedFrom: medium.adjustedFrom, selectable: medium.selectable }) + ' | resolveEffortTruth in src/models/effort/effort.ts must report high, adjusted from medium, with the three selectable rungs')
  const high = resolveEffortTruth(`local/${QWEN4_ALIAS}`, 'high', { thinkingEnabled: true })
  check('a saved high rides as high, with no adjustment', high.wire === 'high' && high.label === 'high' && high.adjustedFrom === undefined, j({ wire: high.wire, label: high.label, adjustedFrom: high.adjustedFrom }) + ' | a Qwen 4 row must carry high as it stands')
}

vllm.server.close()
llamacpp.server.close()
llamacppStated.server.close()
llamacppQwen4.server.close()
rmSync(HOME, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`} — ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
