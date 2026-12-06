#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { check, cleanup, finish, loadEval, makeContext, section, setup, within } from './lib.js'

const { work } = setup()

const hintedCheck = (label: string, cond: boolean, detail: string | undefined, hint: string): void =>
  check(label, cond, cond ? detail : `${detail ? `${detail}; ` : ''}${hint}`)

const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
const anthropicSse = (text: string): string =>
  [
    `event: message_start\n${sse({ type: 'message_start', message: { id: 'fx', type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 4, output_tokens: 1 } } })}`,
    `event: content_block_start\n${sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
    `event: content_block_delta\n${sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}`,
    `event: content_block_stop\n${sse({ type: 'content_block_stop', index: 0 })}`,
    `event: message_delta\n${sse({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })}`,
    `event: message_stop\n${sse({ type: 'message_stop' })}`,
  ].join('')
const chatSse = (text: string): string =>
  [
    sse({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }),
    sse({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
    'data: [DONE]\n\n',
  ].join('')

const chatSseTrailingReasoning = (text: string): string =>
  [
    sse({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }),
    sse({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { reasoning_content: 'an afterthought the wire carries after the answer' }, finish_reason: null }] }),
    sse({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
    'data: [DONE]\n\n',
  ].join('')

const captured: Array<{ path: string }> = []
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c as Buffer))
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'POST' && path.endsWith('/v1/messages')) {
      captured.push({ path })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(anthropicSse('settled by the first-party lane'))
      return
    }
    if (req.method === 'POST' && path.endsWith('/chat/completions')) {
      captured.push({ path })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const body = Buffer.concat(chunks).toString('utf8')
      res.end(body.includes('then think') ? chatSseTrailingReasoning('settled by the glm lane') : chatSse('settled by the glm lane'))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0
const base = `http://127.0.0.1:${port}`
Object.assign(process.env, {
  ANTHROPIC_BASE_URL: base,
  ANTHROPIC_AUTH_TOKEN: 'fixture-token',
  MERCURY_ZAI_API_BASE: `${base}/zai/v4`,
  ZAI_API_KEY: 'fixture-zai-key',
  MERCURY_OPENAI_API_BASE: `${base}/openai/v1`,
  MERCURY_OPENAI_CHATGPT_BASE: `${base}/openai/chatgpt`,
  MERCURY_OPENAI_AUTH_BASE: `${base}/openai/auth`,
  MERCURY_MOONSHOT_API_BASE: `${base}/moonshot/v1`,
  MERCURY_DEEPSEEK_API_BASE: `${base}/deepseek`,
  MERCURY_OPENROUTER_API_BASE: `${base}/openrouter/api/v1`,
  MERCURY_GEMINI_API_BASE: `${base}/gemini/v1beta`,
  MERCURY_HUGGINGFACE_API_BASE: `${base}/hf/v1`,
  MERCURY_HUGGINGFACE_HUB_BASE: `${base}/hf/hub`,
  MERCURY_LOCAL_BASE_URL: base,
})

const { enableConfigs } = await import('../../src/platform/config/globalConfig.js')
enableConfigs()
const { evalKernelManager } = await loadEval()
function hinted(label: string, cond: boolean, detail: string, hint: string): void {
  check(label, cond, cond ? detail : `${detail ? `${detail} | ` : ''}${hint}`)
}
const serveSettledBridge = async (frame: any) => frame.kind === 'width' ? { ok: true, value: 2 } : { ok: false, error: 'Permission denied by fixture', errorKind: 'permission' as const }
async function runSettled(language: 'js' | 'py', code: string) {
  return evalKernelManager.runCell({ owner: `settled-${language}`, cwd: work, input: { language, code, timeoutSeconds: 20 }, abortSignal: new AbortController().signal, serveBridge: serveSettledBridge })
}
const { makeEvalBridgeServer, oneShotCompletion } = await import('../../src/tools/engines/eval-kernels/evalBridge.js')
const { buildTool } = await import('../../src/tools/kit/tool.js')

const agentCalls: Array<{ prompt: string }> = []
const AgentDouble = buildTool({
  name: 'Crewmate',
  maxResultSizeChars: 20_000,
  inputSchema: z.object({
    description: z.string(),
    prompt: z.string(),
    crewmate_type: z.string().optional(),
    isolation: z.string().optional(),
  }),
  async description() {
    return 'agent double'
  },
  async prompt() {
    return 'agent double'
  },
  isConcurrencySafe() {
    return true
  },
  async call(input: { prompt: string }) {
    agentCalls.push({ prompt: input.prompt })
    if (input.prompt.includes('JSON Schema')) {
      if (input.prompt.includes('answer-badly')) {
        return { data: '{"count": "not-a-number"}' }
      }
      return { data: '{"count": 3, "label": "from-agent"}' }
    }
    return { data: `agent says: ${input.prompt.slice(0, 24)}` }
  },
  mapToolResultToToolResultBlockParam(output: string, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: output }
  },
})
const probeCalls: string[] = []
const ProbeTool = buildTool({
  name: 'Probe',
  maxResultSizeChars: 20_000,
  inputSchema: z.object({ tag: z.string(), fail: z.boolean().optional() }),
  async description() {
    return 'probe'
  },
  async prompt() {
    return 'probe'
  },
  isConcurrencySafe() {
    return true
  },
  async call(input: { tag: string; fail?: boolean }) {
    probeCalls.push(input.tag)
    if (input.fail) throw new Error(`probe ${input.tag} failed deliberately`)
    return { data: `probe:${input.tag}` }
  },
  mapToolResultToToolResultBlockParam(output: string, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: output }
  },
})

const allowAll = (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never

async function runCell(language: 'py' | 'js', code: string) {
  const abort = new AbortController()
  const context = await makeContext({ tools: [AgentDouble, ProbeTool], abortController: abort })
  const cellAbort = new AbortController()
  const serveBridge = makeEvalBridgeServer({ context, canUseTool: allowAll, cellAbort })
  try {
    return await within(
      `${language} orchestration cell`,
      90_000,
      evalKernelManager.runCell({
        owner: `orch-${language}`,
        cwd: work,
        input: { language, code, timeoutSeconds: 60 },
        abortSignal: abort.signal,
        serveBridge,
      }),
    )
  } finally {
    cellAbort.abort()
  }
}

try {
  section('completion() — both dialects through routedCallModel')
  const first = await oneShotCompletion({
    model: 'claude-sonnet-5',
    prompt: 'say the word',
    signal: new AbortController().signal,
  })
  hintedCheck('anthropic-lane completion answers', first === 'settled by the first-party lane', first, 'fix oneShotCompletion in src/tools/engines/eval-kernels/evalBridge.ts so a claude model streams its text back from the /v1/messages road')
  const glm = await oneShotCompletion({
    model: 'glm-5.2',
    prompt: 'say the word',
    signal: new AbortController().signal,
  })
  hintedCheck('glm-lane completion answers (multi-auth by construction)', glm === 'settled by the glm lane', glm, 'fix oneShotCompletion in src/tools/engines/eval-kernels/evalBridge.ts so a glm model streams its text back from the zai chat/completions road')
  hintedCheck('the two lanes hit DIFFERENT fixture paths', captured.some(c => c.path.endsWith('/v1/messages')) && captured.some(c => c.path === '/zai/v4/chat/completions'), JSON.stringify(captured), 'oneShotCompletion in src/tools/engines/eval-kernels/evalBridge.ts must route through routedCallModel so each model reaches its own provider base URL')
  const trailing = await oneShotCompletion({
    model: 'glm-5.2',
    prompt: 'say the word, then think',
    signal: new AbortController().signal,
  })
  hintedCheck('a reasoning block minted AFTER the answer never blanks the completion', trailing === 'settled by the glm lane', trailing, 'oneShotCompletion in src/tools/engines/eval-kernels/evalBridge.ts must keep the answer text when a reasoning block arrives after it')

  section('completion() schema failure raises typed into the cell')
  const cs = await runCell(
    'py',
    "try:\n    completion('give me data', schema={'type': 'object'})\n    r = 'ok'\nexcept Exception as e:\n    r = 'raised: ' + str(e)\nr",
  )
  hintedCheck('schema-less reply → typed raise', (cs.resultRepr ?? '').includes('raised:') && (cs.resultRepr ?? '').includes('JSON'), cs.resultRepr, 'applySchemaToReply in src/tools/engines/eval-kernels/evalBridge.ts must return ok:false naming JSON when the reply has none, and completion() in src/tools/engines/eval-kernels/pyRunnerSource.ts must raise it')

  section('agent() — schema parse, strict and permissive surfaces')
  const ag1 = await runCell(
    'py',
    "data = agent('summarize the repo', schema={'type': 'object', 'properties': {'count': {'type': 'number'}, 'label': {'type': 'string'}}, 'required': ['count', 'label']})\nrepr((data['count'], data['label']))",
  )
  hintedCheck('schema agent returns PARSED data', (ag1.resultRepr ?? '').includes("(3, 'from-agent')"), ag1.resultRepr ?? JSON.stringify(ag1.error), 'agent() in src/tools/engines/eval-kernels/pyRunnerSource.ts and applySchemaToReply in src/tools/engines/eval-kernels/evalBridge.ts must hand back the parsed object, not the raw text')
  const ag2 = await runCell(
    'py',
    "try:\n    agent('answer-badly please', schema={'type': 'object', 'properties': {'count': {'type': 'number'}}, 'required': ['count']})\n    r = 'ok'\nexcept Exception as e:\n    r = 'raised: ' + str(e)\nr",
  )
  hintedCheck('strict schema violation raises with the exact path', (ag2.resultRepr ?? '').includes('raised:') && (ag2.resultRepr ?? '').includes('count'), ag2.resultRepr, 'applySchemaToReply in src/tools/engines/eval-kernels/evalBridge.ts must return ok:false with the formatted issue path when strict is true')
  const ag3 = await runCell(
    'py',
    "v = agent('answer-badly please', schema={'type': 'object', 'properties': {'count': {'type': 'number'}}, 'required': ['count']}, strict=False)\nrepr(v)",
  )
  hintedCheck('permissive mode returns the parsed-but-invalid value', (ag3.resultRepr ?? '').includes('not-a-number'), ag3.resultRepr, 'applySchemaToReply in src/tools/engines/eval-kernels/evalBridge.ts must return the parsed value when strict is false')
  const ag4 = await runCell('py', "agent('plain prose request')")
  hintedCheck('plain agent returns final text', ag4.status === 'ok' && (ag4.resultRepr ?? '').includes('agent says:'), ag4.resultRepr, 'agent() in src/tools/engines/eval-kernels/pyRunnerSource.ts and its bridge case in src/tools/engines/eval-kernels/evalBridge.ts must return the Crewmate tool final text')

  section('parallel() — order, width, lowest-index failure (Python)')
  probeCalls.length = 0
  const par1 = await runCell(
    'py',
    "results = parallel([\n    lambda: tool.Probe(tag='a'),\n    lambda: tool.Probe(tag='b'),\n    lambda: tool.Probe(tag='c'),\n])\nrepr(results)",
  )
  hintedCheck('parallel preserves input order', (par1.resultRepr ?? '').includes("['probe:a', 'probe:b', 'probe:c']"), par1.resultRepr ?? JSON.stringify(par1.error), 'parallel() in src/tools/engines/eval-kernels/pyRunnerSource.ts must return results in input order')
  const par2 = await runCell(
    'py',
    "try:\n    parallel([\n        lambda: tool.Probe(tag='x0'),\n        lambda: tool.Probe(tag='x1', fail=True),\n        lambda: tool.Probe(tag='x2', fail=True),\n    ])\n    r = 'ok'\nexcept Exception as e:\n    r = 'raised: ' + str(e)\nr",
  )
  hintedCheck('the LOWEST-index failure propagates', (par2.resultRepr ?? '').includes('x1 failed'), par2.resultRepr, 'parallel() in src/tools/engines/eval-kernels/pyRunnerSource.ts must raise the failure with the lowest index, not the first to finish')

  section('parallel()/pipeline() in the JS kernel')
  const jsPar = await runCell(
    'js',
    "const results = await parallel([\n  () => tool.Probe({ tag: 'ja' }),\n  () => tool.Probe({ tag: 'jb' }),\n])\nresults.join('|')",
  )
  hintedCheck('js parallel ordered', (jsPar.resultRepr ?? '').includes('probe:ja|probe:jb'), jsPar.resultRepr ?? JSON.stringify(jsPar.error), 'parallel() in src/tools/engines/eval-kernels/jsRunnerSource.ts must return results in input order')
  const jsPipe = await runCell(
    'js',
    "const out = await pipeline(['p', 'q'], async item => tool.Probe({ tag: item }), async prev => prev + '!')\nout.join('|')",
  )
  hintedCheck('js pipeline staged waves', (jsPipe.resultRepr ?? '').includes('probe:p!|probe:q!'), jsPipe.resultRepr ?? JSON.stringify(jsPipe.error), 'pipeline() in src/tools/engines/eval-kernels/jsRunnerSource.ts must run each stage over all items before the next stage')

  section('pipeline() staged waves (Python) + live width')
  const pyPipe = await runCell(
    'py',
    "out = pipeline(['m', 'n'], lambda item: tool.Probe(tag=item), lambda prev: prev + '!')\nrepr(out)",
  )
  hintedCheck('py pipeline staged waves', (pyPipe.resultRepr ?? '').includes("['probe:m!', 'probe:n!']"), pyPipe.resultRepr, 'pipeline() in src/tools/engines/eval-kernels/pyRunnerSource.ts must run each stage over all items before the next stage')
  const width = await runCell('py', 'repr(type(parallel([])).__name__)')
  hintedCheck('parallel([]) short-circuits without a width query', width.status === 'ok', undefined, 'parallel() in src/tools/engines/eval-kernels/pyRunnerSource.ts must return an empty list for an empty input before it asks the bridge for a width; cell status was ' + String(width.status))
  section('parallel() settled mode: order, failed indices, later failures, error kinds, the permission bridge (JS and Python)')
  {
    delete process.env.MERCURY_HOME
    const { z } = await import('zod/v4')
    const { buildTool } = await import('../../src/tools/kit/tool.ts')
    const { makeEvalBridgeServer } = await import('../../src/tools/engines/eval-kernels/evalBridge.ts')
    let dispatched = 0
    const refusedTool = buildTool({ name: 'DeniedFixture', inputSchema: z.object({}), maxResultSizeChars: 1000, async description() { return 'fixture' }, async prompt() { return 'fixture' }, async call() { dispatched++; return { data: 'unexpected' } }, mapToolResultToToolResultBlockParam(data: string, tool_use_id: string) { return { type: 'tool_result' as const, tool_use_id, content: data } } })
    const context = await makeContext({ tools: [refusedTool] })
    const actualBridge = makeEvalBridgeServer({ context, cellAbort: new AbortController(), canUseTool: (async () => ({ behavior: 'deny', message: 'Permission denied by fixture' })) as any })
    const permissionResult = await actualBridge({ t: 'bridge', token: 'fixture', id: 'fixture', bridgeId: 'deny', kind: 'tool', payload: { name: 'DeniedFixture', input: {} } }, { askBegin() {}, askEnd() {} } as any)
    hinted('the real permission bridge labels a denial without dispatching it', !permissionResult.ok && permissionResult.errorKind === 'permission' && dispatched === 0, JSON.stringify(permissionResult), 'fix makeEvalBridgeServer in src/tools/engines/eval-kernels/evalBridge.ts so a denied tool call returns errorKind permission and never runs the tool')
    for (const language of ['js', 'py'] as const) {
      const runnerFile = language === 'js' ? 'src/tools/engines/eval-kernels/jsRunnerSource.ts' : 'src/tools/engines/eval-kernels/pyRunnerSource.ts'
      const source = language === 'js'
        ? 'const items = await parallel([() => 11, () => { throw new Error("item failed") }, () => 33], {settled:true, width:2}); items'
        : 'def fail():\n    raise ValueError("item failed")\nitems = parallel([lambda: 11, fail, lambda: 33], width=2, settled=True)\nitems'
      const result = await runSettled(language, source)
      hinted(`${language}: settled batch returns both successes and error in order`, result.status === 'ok' && /11[\s\S]*item failed[\s\S]*33/.test(result.resultRepr ?? ''), result.resultRepr ?? JSON.stringify(result.error), `fix parallel in ${runnerFile} so a settled batch returns every outcome in input order`)
      hinted(`${language}: failed index appears concisely`, /failed indices \(0-based\): 1/.test(result.stdout.text), '', `fix parallel in ${runnerFile} so a settled batch prints the failed indices (0-based) line`)
      if (process.env.PROOF_RESULT_DIR) writeFileSync(join(process.env.PROOF_RESULT_DIR, `eval-${language}.json`), JSON.stringify({ ...result, language, title: 'Settled batch' }))
      const later = await runSettled(language, language === 'js'
        ? 'await parallel([() => "kept", () => {throw new Error("lost")}], {settled:true}); throw new Error("later cell failure")'
        : 'parallel([lambda: "kept", fail], settled=True)\nraise RuntimeError("later cell failure")')
      hinted(`${language}: later cell failure stays an error`, later.status === 'error', '', `fix parallel in ${runnerFile} so a settled batch does not swallow a later error in the same cell`)
      const recovered = await runSettled(language, 'parallel.results')
      hinted(`${language}: settled outcomes survive a later cell failure`, recovered.status === 'ok' && (recovered.resultRepr ?? '').includes('kept'), '', `fix parallel in ${runnerFile} so parallel.results keeps the last settled outcomes across cells`)
      const throwing = await runSettled(language, language === 'js'
        ? 'await parallel([() => {throw new Error("first")}, () => {throw new Error("second")}])'
        : 'def first():\n    raise ValueError("first")\ndef second():\n    raise ValueError("second")\nparallel([first, second])')
      hinted(`${language}: default still throws lowest-index failure`, throwing.status === 'error' && throwing.error?.value === 'first', JSON.stringify(throwing.error), `fix parallel in ${runnerFile} so a batch without settled throws the lowest-index failure`)
      const kinds = await runSettled(language, language === 'js'
        ? 'const outcomes = await parallel([() => tool.Refused({}), () => {throw new DOMException("cancelled", "AbortError")}, () => {throw new Error("ordinary")}], {settled:true}); outcomes.map(r => r.error.kind).join(",")'
        : 'def cancelled():\n    raise KeyboardInterrupt("cancelled")\nimport json\njson.dumps([r["error"]["kind"] for r in parallel([lambda: tool.Refused(), cancelled, fail], settled=True)])')
      hinted(`${language}: permission, cancellation and computation failure remain distinct`, kinds.status === 'ok' && /permission[\s\S]*cancelled[\s\S]*error/.test(kinds.resultRepr ?? ''), kinds.resultRepr ?? JSON.stringify(kinds.error), `fix the settled error kind (permission, cancelled, error) in parallel in ${runnerFile}`)
    }
  }
} finally {
  await evalKernelManager.disposeAll()
  hintedCheck('no kernel left behind', evalKernelManager.kernelCount() === 0, undefined, 'evalKernelManager.disposeAll in src/tools/engines/eval-kernels/kernelManager.ts must close every kernel a cell opened')
  server.close()
  cleanup()
}
finish('BRIDGE-ORCHESTRATION')
