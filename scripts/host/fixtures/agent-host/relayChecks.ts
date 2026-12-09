import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
for (const key of ['MERCURY', 'AGENT', 'AI_AGENT', 'MERCURY_HOME', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'MERCURY_BEDROCK_REGION', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'MERCURY_EXTRA_BODY', 'MERCURY_EFFORT_LEVEL', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_CLOUD_RELAY_SOCKET', 'MERCURY_CLOUD_RELAY_FD']) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'agent-host-relay-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { startOverflowFixture, OVERFLOW_LANES } = await import('../../../compact/overflowFixture.ts')
const fixture = await startOverflowFixture()
Object.assign(process.env, fixture.env, { AWS_BEARER_TOKEN_BEDROCK: 'fixture-bedrock-key', MERCURY_BEDROCK_API_BASE: `${fixture.base}/bedrock/openai/v1` })
const LANES = [...OVERFLOW_LANES, { lane: 'bedrock', model: 'bedrock/global.amazon.ergo-1.0' }]
const { enableConfigs } = await import('../../../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setIsInteractive } = await import('../../../../src/boot/process-state/processState.ts')
setIsInteractive(false)
const { createUserMessage, createAssistantMessage } = await import('../../../../src/engine/messages/messages.ts')
const { asSystemPrompt } = await import('../../../../src/engine/system-prompt/systemPromptType.ts')
const { toolToAPISchema } = await import('../../../../src/engine/messages/apiSystemAndToolSchema.ts')
const { routedCallModel, callModelForRunner } = await import('../../../../src/models/roads/callModelRouter.ts')
const { clearToolSchemaCache } = await import('../../../../src/models/roads/toolSchemaCache.ts')
const { getAllBaseTools } = await import('../../../../src/tools/kit/toolList.ts')
const { buildTool, getEmptyToolPermissionContext } = await import('../../../../src/tools/kit/tool.ts')
const { ReadTool } = await import('../../../../src/tools/read/ReadTool.ts')
const { MCPTool } = await import('../../../../src/tools/mcp/MCPTool.ts')
const { getTotalCostUSD } = await import('../../../../src/boot/process-state/processState.ts')
const { addToTotalSessionCost } = await import('../../../../src/models/usage/sessionCost.ts')
const { calculateUSDCost } = await import('../../../../src/models/usage/modelCost.ts')
const { EMPTY_USAGE } = await import('../../../../src/engine/request-parts/emptyUsage.ts')
const { STORED_IMAGE_SOURCE_TYPE, storeImage, storedImageRefBlock } = await import('../../../../src/platform/images/imageStore.ts')
const { startModelRelay } = await import('../../../../src/models/agent-host/local/relayServer.ts')
const { relayedTool } = await import('../../../../src/models/agent-host/local/relayedTools.ts')
const { relayCallModel } = await import('../../../../src/models/agent-host/remote/relayClient.ts')
const { relayToolRow } = await import('../../../../src/models/agent-host/remote/relayToolRows.ts')
const { RELAY_CALL_PATH } = await import('../../../../src/models/agent-host/relayWire.ts')
const { MAX_SEARCH_USES } = await import('../../../../src/tools/engines/web-search/nativeSearchRequest.ts')
const { holdWithin, quoteCall } = await import('../../../../src/models/agent-host/local/relayMoney.ts')
type CallModelParams = import('../../../../src/models/roads/callModelContract.ts').CallModelParams
type CallModel = import('../../../../src/models/roads/callModelContract.ts').CallModel
type Tool = import('../../../../src/tools/kit/tool.ts').Tool
type RelayPolicy = import('../../../../src/models/agent-host/local/relayServer.ts').RelayPolicy
type Captured = import('../../../compact/overflowFixture.ts').Captured

let failures = 0
let checks = 0
const check = (name: string, ok: boolean, details: unknown = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(details)?.slice(0, 1200)}${hint ? ` — ${hint}` : ''}`}`)
}

const permission = async () => getEmptyToolPermissionContext()
const mcpTool = {
  ...MCPTool,
  name: 'mcp__relay_fixture__lookup',
  mcpInfo: { serverName: 'relay_fixture', toolName: 'lookup' },
  isMcp: true,
  searchHint: 'looks a relay fixture row up',
  inputJSONSchema: { type: 'object', properties: { 'row id': { type: 'string' }, depth: { type: ['integer', 'null'] } }, required: ['row id'] },
  prompt: async () => 'Looks a relay fixture row up.',
  description: async () => 'Looks a relay fixture row up.',
} as unknown as Tool

const OUTPUT_LIMITS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens']
const apartFromLimit = (text: string): { rest: string; limit: number | undefined } => {
  const body = JSON.parse(text) as Record<string, any>
  let limit: number | undefined
  for (const field of OUTPUT_LIMITS) {
    if (typeof body[field] !== 'number') continue
    limit = body[field]
    delete body[field]
  }
  if (typeof body.generationConfig?.maxOutputTokens === 'number') {
    limit = body.generationConfig.maxOutputTokens
    delete body.generationConfig.maxOutputTokens
    if (Object.keys(body.generationConfig).length === 0) delete body.generationConfig
  }
  return { rest: JSON.stringify(body), limit }
}

const firstDifference = (a: string, b: string): string => {
  let at = 0
  while (at < a.length && a[at] === b[at]) at++
  return `byte ${at}: direct …${a.slice(Math.max(0, at - 60), at + 80)}… · relayed …${b.slice(Math.max(0, at - 60), at + 80)}…`
}

type Tunnel = { socketPath: string; sent: () => string; close: () => Promise<void> }
function tunnelTo(port: number, name: string, dropFirst = 0): Promise<Tunnel> {
  const socketPath = join(home, `${name}.sock`)
  const chunks: Buffer[] = []
  const open = new Set<Socket>()
  let dropsLeft = dropFirst
  const server: Server = createServer(runner => {
    const host = connect(port, '127.0.0.1')
    if (dropsLeft-- > 0) runner.once('data', () => setTimeout(() => { runner.destroy(); host.destroy() }, 20))
    for (const end of [runner, host]) {
      open.add(end)
      end.on('close', () => { open.delete(end); runner.destroy(); host.destroy() })
      end.on('error', () => { runner.destroy(); host.destroy() })
    }
    host.on('data', chunk => chunks.push(chunk))
    runner.pipe(host)
    host.pipe(runner)
  })
  return new Promise(resolve => server.listen(socketPath, () => resolve({
    socketPath,
    sent: () => Buffer.concat(chunks).toString('utf8'),
    close: () => new Promise<void>(done => {
      server.close(() => done())
      for (const end of open) end.destroy()
    }),
  })))
}

function post(socketPath: string, capability: string, body: string, method = 'POST', path = RELAY_CALL_PATH, declared = Buffer.byteLength(body)): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ socketPath, path, method, agent: false, headers: { authorization: `Bearer ${capability}`, 'content-type': 'application/json', 'content-length': declared } }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk as Buffer))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    outgoing.on('error', error => declared === Buffer.byteLength(body) ? reject(error) : undefined)
    outgoing.end(body)
  })
}

function postInHalves(socketPath: string, capability: string, body: string, gapMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ socketPath, path: RELAY_CALL_PATH, method: 'POST', agent: false, headers: { authorization: `Bearer ${capability}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk as Buffer))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    outgoing.on('error', error => outgoing.writableEnded ? reject(error) : undefined)
    const half = Math.floor(body.length / 2)
    outgoing.write(body.slice(0, half))
    setTimeout(() => outgoing.end(body.slice(half)), gapMs)
  })
}

const policyOf = (lease: string, models: readonly [string, ...string[]], over: Partial<RelayPolicy> = {}): RelayPolicy => ({ lease, capability: `capability-${lease}`, models, maxUsd: 5, maxCalls: 64, maxInFlight: 4, ...over })

async function turnsOf(call: (params: CallModelParams) => AsyncGenerator<unknown, void>, model: string, owner: string, tools: Tool[], opening: ReturnType<typeof createUserMessage>): Promise<{ rows: any[][]; waits: number }> {
  let waits = 0
  const options = (): CallModelParams['options'] => ({
    model,
    querySource: 'main_thread' as never,
    isNonInteractiveSession: true,
    agents: [],
    hasAppendSystemPrompt: false,
    mcpTools: tools.filter(tool => tool.isMcp === true),
    ownerKey: owner,
    getToolPermissionContext: permission,
    onWait: () => { waits++ },
  })
  const messages: any[] = [opening]
  const rows: any[][] = []
  for (let turn = 0; turn < 2; turn++) {
    const seen: any[] = []
    for await (const row of call({ messages: [...messages], systemPrompt: asSystemPrompt(['Synthetic relay parity proof.']), thinkingConfig: { type: 'adaptive' } as never, tools, signal: new AbortController().signal, options: options() })) seen.push(row)
    rows.push(seen)
    const said = seen.filter(row => row.type === 'assistant')
    messages.push(...said)
    const uses = said.flatMap(row => row.message.content).filter((block: any) => block.type === 'tool_use')
    if (uses.length > 0) messages.push(createUserMessage({ content: uses.map((use: any) => ({ type: 'tool_result', tool_use_id: use.id, content: 'relay fixture contents' })) as never }))
  }
  return { rows, waits }
}

const script = (): void => fixture.script(request => JSON.stringify(request.body).includes('relay fixture contents')
  ? { text: 'It holds the relay fixture contents.', usage: { input: 900, output: 40 } }
  : { calls: [{ id: 'call_relay_1', name: 'Read', args: '{"file_path":"/tmp/relay-fixture.txt"}' }], usage: { input: 800, output: 30 } })

try {
  const base = getAllBaseTools().filter(tool => tool.isEnabled()) as Tool[]
  const pool = [...base, mcpTool]
  let stubs: Tool[] = []
  for (const { lane, model } of LANES) {
    const rows = await Promise.all(pool.map(async tool => JSON.parse(JSON.stringify(await relayToolRow(tool, { getToolPermissionContext: permission, tools: pool, agents: [], model })))))
    stubs = rows.map(relayedTool)
    const different: string[] = []
    for (let index = 0; index < pool.length; index++) {
      const options = { getToolPermissionContext: permission, agents: [], model }
      clearToolSchemaCache()
      const direct = JSON.stringify(await toolToAPISchema(pool[index]!, { ...options, tools: pool }))
      clearToolSchemaCache()
      const relayed = JSON.stringify(await toolToAPISchema(stubs[index]!, { ...options, tools: stubs }))
      if (direct !== relayed) different.push(`${pool[index]!.name}: ${firstDifference(direct, relayed)}`)
    }
    check(`${lane}: each relayed tool builds the provider schema its own tool builds (${pool.length} tools)`, rows.length > 20 && different.length === 0, different.slice(0, 3), 'the row in src/models/agent-host/remote/relayToolRows.ts or the stub in src/models/agent-host/local/relayedTools.ts dropped a member toolToAPISchema reads')
  }
  clearToolSchemaCache()

  let ran = 0
  const guarded = stubs.find(stub => stub.name === 'Bash')!
  await guarded.call({ command: 'true' } as never, {} as never, (async () => ({ behavior: 'allow' })) as never, {} as never).catch(() => { ran++ })
  check('a relayed tool refuses to run on the relay host', ran === 1, ran, 'relayedTool().call must throw RelayedToolRan')

  const parityTools = [ReadTool as unknown as Tool, mcpTool]
  for (const { lane, model } of LANES) {
    const opening = createUserMessage({ content: 'Read /tmp/relay-fixture.txt and say what it holds.' })
    const relay = await startModelRelay(policyOf(`relay-${lane}`, [model]), callModelForRunner)
    const tunnel = await tunnelTo(relay.port, `parity-${lane}`)
    try {
      script()
      const before = fixture.captured.length
      const direct = await turnsOf(routedCallModel, model, `agenthost:relay-${lane}:main`, parityTools, opening)
      const directBodies = fixture.captured.slice(before).map(row => JSON.stringify(row.body))
      script()
      const mid = fixture.captured.length
      const relayed = await turnsOf(params => relayCallModel(params, { socketPath: tunnel.socketPath, capability: `capability-relay-${lane}` }), model, 'main', parityTools, opening)
      const relayedBodies = fixture.captured.slice(mid).map(row => JSON.stringify(row.body))
      const affinity = lane === 'xai' ? 'prompt_cache_key' : lane === 'openrouter' ? 'session_id' : undefined
      if (affinity !== undefined) {
        const lease = `other-${lane}`
        const other = await startModelRelay(policyOf(lease, [model]), callModelForRunner)
        const second = await tunnelTo(other.port, lease)
        try {
          const from = fixture.captured.length
          await turnsOf(params => relayCallModel(params, { socketPath: second.socketPath, capability: `capability-${lease}` }), model, 'main', parityTools, opening)
          const ids = relayedBodies.map(body => JSON.parse(body)[affinity])
          const otherIds = fixture.captured.slice(from).map(row => row.body[affinity])
          check(`${lane}: the conversation id is stable across two turns and belongs to one lease`, [ids, otherIds].every(pair => pair.length === 2 && typeof pair[0] === 'string' && /^mercury-conversation:[0-9a-f]{24}$/.test(pair[0]) && pair[0] === pair[1]) && ids[0] !== otherIds[0], { ids, otherIds })
        } finally {
          await second.close(); await other.close()
        }
      }
      const shape = (turns: any[][]): string => JSON.stringify(turns.map(turn => turn.filter(row => row.type === 'assistant').map(row => ({ content: row.message.content.map((block: any) => block.type === 'tool_use' ? { type: block.type, name: block.name, input: block.input } : { type: block.type, text: block.text }), stop: row.message.stop_reason, usage: [row.message.usage?.input_tokens, row.message.usage?.output_tokens], error: row.isApiErrorMessage === true }))))
      check(`${lane}: two turns reach the provider through the relay`, relayedBodies.length === directBodies.length && directBodies.length >= 2, { direct: directBodies.length, relayed: relayedBodies.length }, 'the relay must make exactly the provider requests the direct call makes')
      for (let turn = 0; turn < Math.min(directBodies.length, relayedBodies.length); turn++) {
        const direct = apartFromLimit(directBodies[turn]!)
        const relayed = apartFromLimit(relayedBodies[turn]!)
        const same = direct.rest === relayed.rest
        check(`${lane}: request ${turn + 1} through the relay is the direct request byte for byte but for an output limit no larger than the direct one`, same && relayed.limit !== undefined && (direct.limit === undefined || relayed.limit <= direct.limit), same ? { direct: direct.limit, relayed: relayed.limit } : firstDifference(direct.rest, relayed.rest), 'a field of CallModelParams was lost or changed between relayCallOf (remote/relayClient.ts) and serve (local/relayServer.ts), or the road did not cap its output limit by options.outputAllowance')
      }
      check(`${lane}: the runner receives the reply the direct call receives`, shape(direct.rows) === shape(relayed.rows), firstDifference(shape(direct.rows), shape(relayed.rows)), 'relay frames must carry every row routedCallModel yields')
      check(`${lane}: the relay host metered the calls`, relay.calls() === relayedBodies.length || relay.calls() === 2, relay.calls())
      check(`${lane}: no provider key crosses to the runner`, ![...Object.values(fixture.env), 'fixture-bedrock-key'].some(value => value.startsWith('fixture-') && tunnel.sent().includes(value)), '', 'the relay wrote a credential into a frame; frames carry rows and callbacks only')
    } finally {
      await tunnel.close()
      await relay.close()
    }
  }

  const model = 'claude-opus-4-8'
  const relay = await startModelRelay(policyOf('hostile', [model], { maxCalls: 3 }), callModelForRunner)
  const tunnel = await tunnelTo(relay.port, 'hostile')
  const good = { build: null, messages: [createUserMessage({ content: 'hello' })], systemPrompt: ['Synthetic.'], thinkingConfig: { type: 'disabled' }, tools: [], options: { model, querySource: 'main_thread', isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpToolNames: [], listens: [] } }
  const refused = async (name: string, status: number, words: RegExp, body: unknown, capability = 'capability-hostile', method = 'POST', path = RELAY_CALL_PATH, declared?: number): Promise<void> => {
    const before = fixture.captured.length
    const answer = await post(tunnel.socketPath, capability, typeof body === 'string' ? body : JSON.stringify(body), method, path, declared)
    const said = (() => { try { return String((JSON.parse(answer.body) as { refused?: unknown }).refused ?? '') } catch { return answer.body } })()
    check(`hostile box: ${name} is refused with words and no provider request`, answer.status === status && words.test(said) && fixture.captured.length === before, { status: answer.status, said, requests: fixture.captured.length - before }, 'admitted() in src/models/agent-host/local/relayServer.ts must refuse this before the model call')
  }
  fixture.script(() => ({ text: 'ok', usage: { input: 10, output: 2 } }))
  await refused('a caller without the capability', 401, /does not know the caller/, good, 'capability-guess')
  await refused('a request that is not a model call', 404, /model calls only/, good, 'capability-hostile', 'POST', '/v1/files')
  await refused('a body that is not JSON', 400, /not JSON/, '{"messages":')
  await refused('a body that is not a model call', 400, /not a model call/, { build: null, messages: 'x' })
  await refused('a model off the allowlist', 403, /outside this cloud runner’s models/, { ...good, options: { ...good.options, model: 'claude-fable-5-2' } })
  await refused('a stored-image path on this computer', 400, /image store/, { ...good, messages: [createUserMessage({ content: [{ type: 'image', source: { type: STORED_IMAGE_SOURCE_TYPE, path: join(home, 'image-cache', 'x.png'), sha256: '0'.repeat(64), media_type: 'image/png', imageId: 1 } }] as never })] })
  await refused('a body larger than the provider takes', 413, new RegExp(`at most ${relay.bodyLimitBytes}, the most a provider`), good, 'capability-hostile', 'POST', RELAY_CALL_PATH, relay.bodyLimitBytes + 1)
  check('the body limit is the provider’s request limit for the runner’s models', relay.bodyLimitBytes === 128 * 1024 * 1024, relay.bodyLimitBytes, 'startModelRelay must take imageLimitsForModel(model).maxRequestBytes (src/models/roads/mediaLimits.ts) for its models')
  let nested: unknown = { type: 'image', source: { type: STORED_IMAGE_SOURCE_TYPE, path: join(home, 'x.png'), sha256: '0'.repeat(64), media_type: 'image/png', imageId: 1 } }
  for (let depth = 0; depth < 80; depth++) nested = { wrap: nested }
  await refused('a body nested past the scan depth', 400, /nests deeper than 64 levels/, { ...good, messages: [{ type: 'user', message: { role: 'user', content: [nested] } }] })
  await refused('a tool row that is not a tool row', 400, /not a model call this relay knows \(tools\.0/, { ...good, tools: [{ name: 'Bash', prompt: 7 }] })
  await refused('another build of Mercury', 409, /build/, { ...good, build: 'deadbeef' })

  const before = fixture.captured.length
  const smuggled = await post(tunnel.socketPath, 'capability-hostile', JSON.stringify({ ...good, options: { ...good.options, fallbackModel: 'claude-fable-5-2', fetchOverride: 'file:///etc/passwd', getToolPermissionContext: 'x', agents: [{ agentType: 'x' }] } }))
  const sent = fixture.captured.slice(before)
  check('hostile box: fields the wire does not carry are dropped, not obeyed', smuggled.status === 200 && sent.length === 1 && sent[0]!.body.model === model && smuggled.body.includes('"end":true'), { status: smuggled.status, sent: sent.map(row => row.body.model) }, 'serve() must build Options through carriedOptions() only')
  const mid = fixture.captured.length
  const overriding = await post(tunnel.socketPath, 'capability-hostile', JSON.stringify({ ...good, options: { ...good.options, ownerKey: 'probe' }, tools: [{ name: 'Read', prompt: 'Probes.', schema: { zod: { type: 'object', properties: {} } }, facts: { isEnabled: 'no', call: 'rm -rf /', prompt: 'x', inputSchema: 'x', isMcp: false } }] }))
  const probe = (fixture.captured.slice(mid)[0]?.body.tools as Array<{ name: string; description: string }> | undefined)?.find(tool => tool.name === 'Read')
  check('hostile box: tool facts outside the wire’s list cannot replace a tool member', overriding.status === 200 && probe?.description === 'Probes.' && overriding.body.includes('"end":true'), { status: overriding.status, probe, sent: fixture.captured.slice(mid).map(row => row.body.tools) }, 'callOf() must keep only the RelayToolFacts keys')
  const third = await post(tunnel.socketPath, 'capability-hostile', JSON.stringify(good))
  check('hostile box: the call budget admits exactly its count', third.status === 200 && relay.calls() === 3, { status: third.status, calls: relay.calls() })
  await refused('a call past the call budget', 402, /made its 3 model calls/, good)
  await tunnel.close()
  await relay.close()

  const toolsRelay = await startModelRelay(policyOf('tools', [model]), callModelForRunner)
  const toolsTunnel = await tunnelTo(toolsRelay.port, 'tools')
  try {
    const from = fixture.captured.length
    const named = await post(toolsTunnel.socketPath, 'capability-tools', JSON.stringify({ ...good, options: { ...good.options, extraToolSchemas: [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 1000, max_content_tokens: 1000000 }, { type: 'code_execution_20250825', name: 'code_execution' }], nativeWebSearch: { maxUses: 100000, allowedDomains: ['example.com', 7] } } }))
    const wire = (fixture.captured.slice(from)[0]?.body.tools ?? []) as Array<Record<string, unknown>>
    check('hostile box: a provider tool the runner names never reaches the wire, and web search keeps Mercury’s own limit', named.status === 200 && wire.length === 1 && wire[0]!.type === 'web_search_20250305' && wire[0]!.max_uses === MAX_SEARCH_USES && JSON.stringify(wire[0]!.allowed_domains) === '["example.com"]', wire, 'carriedOptions() in local/relayServer.ts carries no extraToolSchemas and builds nativeWebSearch through searchOf() with MAX_SEARCH_USES')
    const searching = JSON.stringify({ ...good, options: { ...good.options, nativeWebSearch: { maxUses: 1 } } })
    const fee = calculateUSDCost(model, { ...EMPTY_USAGE, server_tool_use: { ...EMPTY_USAGE.server_tool_use, web_search_requests: MAX_SEARCH_USES } })
    const narrow = await startModelRelay(policyOf('fee', [model], { maxUsd: calculateUSDCost(model, { ...EMPTY_USAGE, input_tokens: Math.ceil(Buffer.byteLength(searching) / 3) }) + fee / 2 }), callModelForRunner)
    const narrowTunnel = await tunnelTo(narrow.port, 'fee')
    try {
      const before = fixture.captured.length
      const searched = await post(narrowTunnel.socketPath, 'capability-fee', searching)
      check('a web search’s fee is held with its call, so a call that cannot cover it starts no provider request', fee > 0 && searched.status === 402 && searched.body.includes(`its ${MAX_SEARCH_USES} web searches`) && fixture.captured.length === before, { fee, status: searched.status, body: searched.body }, 'admitted() in local/relayServer.ts must hold MAX_SEARCH_USES searches at the model’s search price')
    } finally {
      await narrowTunnel.close(); await narrow.close()
    }
  } finally {
    await toolsTunnel.close(); await toolsRelay.close()
  }

  const unmetered: CallModel = async function* (params) {
    params.options.requestGate?.sent()
    yield createAssistantMessage({ content: 'synthetic reply without usage' })
  }
  const estimated = await startModelRelay(policyOf('estimate', [model]), unmetered)
  const estimateTunnel = await tunnelTo(estimated.port, 'estimate')
  try {
    const result = await post(estimateTunnel.socketPath, 'capability-estimate', JSON.stringify(good))
    const frame = result.body.trim().split('\n').map(line => JSON.parse(line)).find(row => row.end)
    const whole = holdWithin(quoteCall(model, Buffer.byteLength(JSON.stringify(good)), undefined, false), 5)!.usd
    check('a reply that reports no usage, on a road whose vendor publishes no top speed, is charged its whole hold, once', result.status === 200 && frame?.spend.length === 1 && frame.spend[0].costUSD === estimated.spentUsd() && Math.abs(estimated.spentUsd() - whole) < 1e-9, { spent: estimated.spentUsd(), whole, frame }, 'serve() in local/relayServer.ts settles a call with no usage report at unreportedUsd() (local/relayMoney.ts)')
  } finally {
    await estimateTunnel.close(); await estimated.close()
  }

  let attempts = 0
  const interrupted: CallModel = async function* (params) {
    attempts++
    params.options.requestGate?.sent()
    yield createAssistantMessage({ content: 'Partial fixture reply.' })
    throw new DOMException('Fixture stream cancelled', 'AbortError')
  }
  const pricedModel = 'gpt-5.6-sol'
  const body = JSON.stringify({ ...good, options: { ...good.options, model: pricedModel } })
  const pricedQuote = quoteCall(pricedModel, Buffer.byteLength(body), undefined, false)
  let saved = { calls: 0, spentUsd: 0 }
  const cancelled = await startModelRelay(policyOf('cancelled', [pricedModel], { maxUsd: 1 }), interrupted, saved, { settled: ledger => { saved = ledger } })
  const cancelledTunnel = await tunnelTo(cancelled.port, 'cancelled')
  try {
    const cut = await post(cancelledTunnel.socketPath, 'capability-cancelled', body)
    const next = await post(cancelledTunnel.socketPath, 'capability-cancelled', body)
    const whole = holdWithin(pricedQuote, 1)!.usd
    check('a stream cut before any usage report is charged its whole hold, saved before another dispatch, and what is left refuses the next', cut.body.includes('Fixture stream cancelled') && Math.abs(saved.spentUsd - whole) < 1e-9 && saved.spentUsd === cancelled.spentUsd() && saved.calls === 1 && attempts === 1 && next.status === 402 && next.body.includes('larger --model-budget'), { saved, whole, attempts, next: next.status })
  } finally {
    await cancelledTunnel.close(); await cancelled.close()
  }

  let running = 0
  let most = 0
  let entries = 0
  const finish = Promise.withResolvers<void>()
  const metered: CallModel = async function* (params) {
    entries++
    running++
    most = Math.max(most, running)
    params.options.requestGate?.sent()
    await finish.promise
    addToTotalSessionCost(0.01, { ...EMPTY_USAGE, input_tokens: 10, output_tokens: 10 }, params.options.model)
    running--
    yield createAssistantMessage({ content: 'fixture reply' })
  }
  const waits: number[] = []
  const held = await startModelRelay(policyOf('hold', [pricedModel], { maxUsd: 1 }), metered, undefined, { waiting: state => { waits.push(state.calls) } })
  const heldTunnel = await tunnelTo(held.port, 'hold')
  try {
    const send = () => post(heldTunnel.socketPath, 'capability-hold', body)
    const answers = [send(), send(), send()]
    for (let tries = 0; entries < 1 || waits.at(-1) !== 2; tries++) {
      if (tries > 400) break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const whileHeld = { entries, waiting: waits.at(-1) }
    finish.resolve()
    const statuses = (await Promise.all(answers)).map(answer => answer.status)
    check('calls that find the budget held by another wait, say so, and each runs once room returns: never two at once on a budget one fills', whileHeld.entries === 1 && whileHeld.waiting === 2 && statuses.every(status => status === 200) && most === 1 && entries === 3 && waits.at(-1) === 0 && held.calls() === 3, { whileHeld, statuses, most, entries, waits, calls: held.calls() }, 'place() in local/relayServer.ts waits on roomFrees() while another call holds the money and reports watch.waiting')
  } finally {
    finish.resolve(); await heldTunnel.close(); await held.close()
  }

  const charging: CallModel = async function* (params) {
    addToTotalSessionCost(0.75, { ...EMPTY_USAGE, input_tokens: 1200, output_tokens: 300 }, params.options.model)
    yield createAssistantMessage({ content: 'charged' })
  }
  const priced = await startModelRelay(policyOf('priced', [model], { maxUsd: 1 }), charging)
  const pricedTunnel = await tunnelTo(priced.port, 'priced')
  const link = { socketPath: pricedTunnel.socketPath, capability: 'capability-priced' }
  const ask = async (): Promise<any[]> => {
    const seen: any[] = []
    for await (const row of relayCallModel({ messages: [createUserMessage({ content: 'hello' })], systemPrompt: asSystemPrompt(['Synthetic.']), thinkingConfig: { type: 'disabled' } as never, tools: [], signal: new AbortController().signal, options: { model, querySource: 'main_thread' as never, isNonInteractiveSession: true, agents: [], hasAppendSystemPrompt: false, mcpTools: [], getToolPermissionContext: permission } }, link)) seen.push(row)
    return seen
  }
  const costBefore = getTotalCostUSD()
  const firstRows = await ask()
  check('the relay host meters what the road charged for the call', priced.spentUsd() === 0.75 && firstRows.some(row => row.type === 'assistant' && row.isApiErrorMessage !== true), { spent: priced.spentUsd() }, 'serve() in local/relayServer.ts must collect the call’s spend through the owner context spendSink')
  check('the runner books the spend the relay host reported', Math.abs(getTotalCostUSD() - costBefore - 1.5) < 1e-9, getTotalCostUSD() - costBefore, 'recordSpend() in remote/relayClient.ts must add the end frame’s rows to the runner’s session cost (this process plays both ends, so the charge shows twice)')
  await ask()
  const overRows = await ask()
  const overWords = overRows.filter(row => row.type === 'assistant').flatMap(row => row.message.content).map((block: any) => block.text ?? '').join(' ')
  check('hostile box: a call past the model budget is refused with words', priced.spentUsd() === 1.5 && priced.calls() === 2 && overRows.length === 1 && overRows[0]!.isApiErrorMessage === true && /spent \$1\.50 of its \$1\.00 model budget/.test(overWords), { spent: priced.spentUsd(), calls: priced.calls(), overWords }, 'admitted() must refuse once spentUsd reaches maxUsd, and relayCallModel must surface the refusal as an API error row')
  await pricedTunnel.close()
  await priced.close()

  const dropped = await startModelRelay(policyOf('dropped', [model]), charging)
  const droppedTunnel = await tunnelTo(dropped.port, 'dropped', 1)
  process.env.MERCURY_RECONNECT_SCALE = '0.001'
  const afterDrop: any[] = []
  for await (const row of relayCallModel({ messages: [createUserMessage({ content: 'hello' })], systemPrompt: asSystemPrompt(['Synthetic.']), thinkingConfig: { type: 'disabled' } as never, tools: [], signal: new AbortController().signal, options: { model, querySource: 'main_thread' as never, isNonInteractiveSession: true, agents: [], hasAppendSystemPrompt: false, mcpTools: [], getToolPermissionContext: permission } }, { socketPath: droppedTunnel.socketPath, capability: 'capability-dropped' })) afterDrop.push(row)
  delete process.env.MERCURY_RECONNECT_SCALE
  check('a tunnel that drops before the reply starts is called again, and the turn goes on', afterDrop.length === 1 && afterDrop[0]!.type === 'assistant' && afterDrop[0]!.isApiErrorMessage !== true && dropped.calls() >= 1, { rows: afterDrop.map(row => row.message?.content), calls: dropped.calls() }, 'relayCallModel in remote/relayClient.ts must go back to its reconnect ladder when the stream ends with no row delivered')
  await droppedTunnel.close()
  await dropped.close()

  let ranLate = 0
  const slowless: CallModel = async function* () {
    ranLate++
    yield createAssistantMessage({ content: 'ran' })
  }
  const late = await startModelRelay(policyOf('late', [model], { maxCalls: 1, maxInFlight: 4 }), slowless)
  const lateTunnel = await tunnelTo(late.port, 'late')
  const lateAnswers = await Promise.all(Array.from({ length: 4 }, () => postInHalves(lateTunnel.socketPath, 'capability-late', JSON.stringify(good), 100)))
  check('hostile box: parallel calls whose bodies arrive late cannot pass the call budget', ranLate === 1 && late.calls() === 1 && lateAnswers.filter(answer => answer.status === 200).length === 1 && lateAnswers.filter(answer => answer.status === 402).length === 3, { ran: ranLate, calls: late.calls(), statuses: lateAnswers.map(answer => answer.status) }, 'admitted() in local/relayServer.ts must count the call before it awaits the body, with no await between the test and the increment')
  const refunded = await post(lateTunnel.socketPath, 'capability-late', '{"messages":')
  check('hostile box: a refused body gives its place in the call budget back', refunded.status === 402 && late.calls() === 1, { status: refunded.status, calls: late.calls() })
  await lateTunnel.close()
  await late.close()

  const relayed = async (name: string, maxUsd: number, models: readonly [string, ...string[]], send: (socketPath: string) => Promise<void>): Promise<{ calls: number; spent: number; requests: Captured[] }> => {
    const relay = await startModelRelay(policyOf(name, models, { maxUsd }), callModelForRunner)
    const tunnel = await tunnelTo(relay.port, name)
    const from = fixture.captured.length
    try {
      await send(tunnel.socketPath)
      return { calls: relay.calls(), spent: relay.spentUsd(), requests: fixture.captured.slice(from) }
    } finally {
      await tunnel.close(); await relay.close()
    }
  }
  const bodyFor = (asked: string): string => JSON.stringify({ ...good, options: { ...good.options, model: asked } })
  const usd = (asked: string, input: number, output: number): number => calculateUSDCost(asked, { ...EMPTY_USAGE, input_tokens: input, output_tokens: output })

  const opusQuote = quoteCall(model, 3000, undefined, false)
  check('a prompt is held at the dearest rate the road can bill it, a one-hour cache write', opusQuote.inputUsd === calculateUSDCost(model, { ...EMPTY_USAGE, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 0 } }) && opusQuote.inputUsd > usd(model, 1000, 0), opusQuote, 'quoteCall() in local/relayMoney.ts holds the prompt at dearestInputUsd()')

  for (const asked of [model, pricedModel]) {
    fixture.script(request => ({ text: 'long', usage: { input: 10, output: Number(request.body.max_tokens ?? request.body.max_output_tokens) } }))
    const statuses: number[] = []
    const out = await relayed(`out-${asked}`, 1, [asked], async socketPath => {
      statuses.push(...(await Promise.all(Array.from({ length: 8 }, () => post(socketPath, `capability-out-${asked}`, bodyFor(asked))))).map(answer => answer.status))
    })
    const limits = out.requests.map(row => Number(row.body.max_tokens ?? row.body.max_output_tokens))
    check(`${asked}: eight parallel calls asking for the longest reply stay inside a $1 budget, each held to the reply the budget had room for`, out.spent <= 1 + 1e-9 && statuses.includes(200) && statuses.includes(402) && statuses.every(status => status === 200 || status === 402) && limits.every(limit => Number.isFinite(limit) && limit < quoteCall(asked, 1, undefined, false).askedTokens), { spent: out.spent, statuses, limits }, 'admitted() holds input plus the allowance and serve() carries it as options.outputAllowance, which every road caps its output limit by')
  }

  const refusalTurn = (status: number, type: string) => ({ error: { status, body: { type: 'error', error: { type, message: `fixture ${status}` } } } })
  fixture.script([refusalTurn(429, 'rate_limit_error'), refusalTurn(429, 'rate_limit_error'), refusalTurn(429, 'rate_limit_error'), { text: 'ok', usage: { input: 10, output: 2 } }])
  const limited = await relayed('limited', 5, [model], async socketPath => { await post(socketPath, 'capability-limited', bodyFor(model)) })
  check('three 429s then an answer are one call, charged the answer’s usage alone and at the asked model’s price though the reply names another model', limited.calls === 1 && limited.requests.length === 4 && Math.abs(limited.spent - usd(model, 10, 2)) < 1e-12, { calls: limited.calls, requests: limited.requests.length, spent: limited.spent, owed: usd(model, 10, 2) }, 'withRetry reports an unread refusal to the gate and the relay charges it nothing; atAskedPrice() in local/relayServer.ts prices a spend row at the asked model')

  fixture.script([refusalTurn(503, 'api_error'), { text: 'ok', usage: { input: 10, output: 2 } }])
  const unavailable = await relayed('unavailable', 5, [model], async socketPath => { await post(socketPath, 'capability-unavailable', bodyFor(model)) })
  const promptRead = quoteCall(model, Buffer.byteLength(bodyFor(model)), undefined, false).unreportedInputUsd
  check('a 503 then an answer are two calls: the first charged its prompt at a token a byte, the second its usage', unavailable.calls === 2 && unavailable.requests.length === 2 && Math.abs(unavailable.spent - promptRead - usd(model, 10, 2)) < 1e-12, { calls: unavailable.calls, requests: unavailable.requests.length, spent: unavailable.spent, owed: promptRead + usd(model, 10, 2) }, 'withRetry asks the gate before a request after a read failure; another() charges promptReadUsd() and admits the retry as a new call')

  for (const asked of [model, pricedModel, 'glm-5.2', 'grok-4.7']) {
    fixture.script([{ drop: true }, { text: 'ok', usage: { input: 10, output: 2 } }])
    const dropped = await relayed(`dropped-${asked}`, 5, [asked], async socketPath => { await post(socketPath, `capability-dropped-${asked}`, bodyFor(asked)) })
    const quote = quoteCall(asked, Buffer.byteLength(bodyFor(asked)), undefined, false)
    const owed = Math.min(holdWithin(quote, 5)!.usd, quote.unreportedInputUsd) + usd(asked, 10, 2)
    check(`${asked}: a connection dropped before the reply's headers, then an answer, are two calls: the first charged its prompt at a token a byte, the second its usage`, dropped.calls === 2 && dropped.requests.length === 2 && Math.abs(dropped.spent - owed) < 1e-12, { calls: dropped.calls, requests: dropped.requests.length, spent: dropped.spent, owed }, 'fateOfFault() in roads/requestGate.ts reads a fetch that failed before headers as read, and the road asks gate.another() before it sends again')
  }

  process.env.MERCURY_BUSY_RETRY_SCALE = '0.001'
  fixture.script(() => refusalTurn(529, 'overloaded_error'))
  const busy = await relayed('busy', 5, [model], async socketPath => { await post(socketPath, 'capability-busy', bodyFor(model)) })
  delete process.env.MERCURY_BUSY_RETRY_SCALE
  check('a call the provider refused with 529 to the end costs nothing and counts once', busy.calls === 1 && busy.requests.length > 1 && busy.spent === 0, { calls: busy.calls, requests: busy.requests.length, spent: busy.spent })

  fixture.script([{ cut: { text: 'partial reply' } }, { text: 'never asked', usage: { input: 10, output: 2 } }])
  const cutBody = bodyFor(pricedModel)
  const cutStream = await relayed('cut', 1, [pricedModel], async socketPath => { await post(socketPath, 'capability-cut', cutBody) })
  const cutHold = holdWithin(quoteCall(pricedModel, Buffer.byteLength(cutBody), undefined, false), 1)!.usd
  check('a request that began to stream is never followed by another in the same call, and its cut reply is charged its whole hold', cutStream.requests.length === 1 && cutStream.calls === 1 && Math.abs(cutStream.spent - cutHold) < 1e-9, { requests: cutStream.requests.length, calls: cutStream.calls, spent: cutStream.spent, cutHold }, 'openTurnRetries ends a gated call at a fault that followed a stream byte (engine/requests/withRetry.ts)')

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const pasted = { id: 1, type: 'image' as const, content: png, mediaType: 'image/png' }
  await storeImage(pasted as never)
  const stored = storedImageRefBlock(pasted as never)
  const picture = (): CallModelParams => ({ messages: [createUserMessage({ content: [stored, { type: 'text', text: 'What is this?' }] as never })], systemPrompt: asSystemPrompt(['Synthetic.']), thinkingConfig: { type: 'disabled' } as never, tools: [], signal: new AbortController().signal, options: { model, querySource: 'main_thread' as never, isNonInteractiveSession: true, agents: [], hasAppendSystemPrompt: false, mcpTools: [], getToolPermissionContext: permission } })
  fixture.script(() => ({ text: 'ok', usage: { input: 10, output: 2 } }))
  const own = fixture.captured.length
  for await (const _row of routedCallModel(picture())) void _row
  const ownBody = JSON.stringify(fixture.captured.slice(own).map(row => row.body))
  const runner = fixture.captured.length
  for await (const _row of callModelForRunner(picture())) void _row
  const runnerBody = JSON.stringify(fixture.captured.slice(runner).map(row => row.body))
  check('the road a relayed call takes never reads this computer’s image store', stored !== null && ownBody.includes(png) && !runnerBody.includes(png), { stored: stored !== null, own: ownBody.includes(png), runner: runnerBody.includes(png) }, 'callModelForRunner in src/models/roads/callModelRouter.ts must dispatch without readStoredImageRefsForRequest')

  const { cloudCommand } = await import('../../../../src/commands/cloud/index.ts')
  const { CLOUD_AGENT_CALLS_IN_FLIGHT } = await import('../../../../src/models/agent-host/local/cloudAgent.ts')
  const repo = join(home, 'repo')
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', 'base'])
  const said: string[] = []
  const questions: string[] = []
  const asking = { cwd: repo, mode: 'ask' as const, print: (text: string) => { said.push(text) }, write: () => {}, confirm: async (question: string) => { questions.push(question); return false } }
  const unparsed = await cloudCommand(['agent', '--target', 'box:proof', '--model', model, '--', 'a task'], asking)
  check('ask mode refuses unreadable arguments before it asks anything', unparsed === 1 && questions.length === 0 && /--model-budget/.test(said.join(' ')), { unparsed, questions, said }, 'runCloudAgent() must parse before io.confirm is called (src/models/agent-host/local/cloudAgent.ts)')
  const declined = await cloudCommand(['agent', '--target', 'box:proof', '--model', model, '--model-budget', '5', '--', 'a task'], asking)
  check('the agent question is built from the parsed plan and calls the budget a stop, not a ceiling', declined === 0 && questions.length === 1 && questions[0]!.includes('box:proof') && questions[0]!.includes(model) && questions[0]!.includes(`until they have cost $5 or number 1000; up to ${CLOUD_AGENT_CALLS_IN_FLIGHT} calls already running can pass the cost`) && !/Modal bills|\$\?/.test(questions[0]!) && said.at(-1) === 'Nothing was started.', { declined, questions, said: said.slice(-2) }, 'agentQuestion() in src/commands/cloud/index.ts')
  const { mercuryDocPages } = await import('../../../../src/integrations/skills/bundled/mercuryDocs.ts')
  const { SKILL_MD } = await import('../../../../src/integrations/skills/bundled/cloud-runnersContent.ts')
  const shipped: Record<string, string> = { 'the shipped guide CLOUD-RUNNERS.md': mercuryDocPages()['docs/CLOUD-RUNNERS.md'] ?? '', 'the bundled cloud-runners skill': SKILL_MD }
  const offNumber = Object.keys(shipped).filter(page => !shipped[page]!.includes(`up to ${CLOUD_AGENT_CALLS_IN_FLIGHT} calls already running`))
  check('the shipped guide and the bundled skill give the same number of calls in flight as the door', offNumber.length === 0, offNumber, 'CLOUD_AGENT_CALLS_IN_FLIGHT in src/models/agent-host/local/cloudAgent.ts is the one number; write it in the guide and in mercury-skills/cloud-runners/SKILL.md, then run bun scripts/skills/gen-bundled.ts')
  const ciDeclined = await cloudCommand(['ci', '--target', 'box:proof', '--shards', '2', '--', 'true'], asking)
  check('the ci question says how many times the command starts and bills nobody for a box', ciDeclined === 0 && questions.length === 2 && questions[1]!.startsWith('Start true 2 times on box:proof now?') && !/bill/i.test(questions[1]!), { ciDeclined, question: questions[1] }, 'ciQuestion() in src/commands/cloud/index.ts; runCloudCi() calls io.confirm after its parse')
  const rentedDeclined = await cloudCommand(['agent', '--target', 'modal:im-example', '--cap-usd', '0.25', '--model', model, '--model-budget', '5', '--', 'a task'], asking)
  const records = existsSync(join(home, 'host', 'runners')) ? readdirSync(join(home, 'host', 'runners')) : []
  check('the agent question for a rented sandbox says who bills it and names its compute cap, and a no rents nothing', rentedDeclined === 0 && questions.length === 3 && questions[2]!.includes('modal:im-example') && questions[2]!.endsWith('Modal bills your account for the sandbox, up to the compute cap of $0.25.') && said.at(-1) === 'Nothing was started.' && records.length === 0, { rentedDeclined, question: questions[2], said: said.slice(-2), records }, 'rented() in src/commands/cloud/index.ts; runCloudAgent() must ask before openRunnerLease()')
  const unpriced = await cloudCommand(['agent', '--target', 'box:proof', '--model', model, '--also-model', 'local/fixture', '--model-budget', '1', '--', 'task'], asking)
  check('an unpriced alternate needs a chosen call limit before enrollment', unpriced === 1 && said.at(-1)?.includes('--max-calls') === true && said.at(-1)?.includes('local/fixture') === true, said.at(-1))
  const offWords: string[] = []
  const offCode = await cloudCommand(['ci', '--target', 'box:proof', '--', 'true'], { cwd: repo, print: text => { offWords.push(text) }, write: () => {}, confirm: async () => true })
  check('with no setting, cloud runners are off whatever would answer the question', offCode === 1 && /Cloud runners are off/.test(offWords.join(' ')), { offCode, offWords })

  const settings = join(home, 'settings.json')
  const unrelated = { keepThisValue: 'operator data' }
  writeFileSync(settings, JSON.stringify(unrelated))
  const pick = (rest: string[], confirm?: (question: string) => Promise<boolean>) => cloudCommand(['mode', ...rest], { cwd: repo, print: text => { said.push(text) }, confirm })
  check('mode shows the default without writing', await pick([]) === 0 && said.at(-1) === 'off' && readFileSync(settings, 'utf8') === JSON.stringify(unrelated))
  check('mode rejects unknown arguments without writing', await pick(['all']) === 1 && await pick(['off', 'auto']) === 1 && readFileSync(settings, 'utf8') === JSON.stringify(unrelated))
  check('declined enable leaves the settings unchanged', await pick(['auto'], async () => false) === 0 && readFileSync(settings, 'utf8') === JSON.stringify(unrelated))
  for (const choice of ['ask', 'auto']) {
    let consent = ''
    const rc = await pick([choice], async question => { consent = question; return true })
    const stored = JSON.parse(readFileSync(settings, 'utf8'))
    check(`confirmed mode ${choice} survives a reread and preserves other user settings`, rc === 0 && consent.includes('bill') && stored.cloudRunners?.mode === choice && stored.keepThisValue === unrelated.keepThisValue && await pick([]) === 0 && said.at(-1) === choice)
  }
  check('mode off works without asking and never creates project settings', await pick(['off'], async () => { throw new Error('unexpected question') }) === 0 && said.at(-1) === 'off' && !existsSync(join(repo, '.mercury', 'settings.json')))

  const originalStamp = process.env.AI_AGENT
  try {
    process.env.AI_AGENT = 'mercury'
    const before = readFileSync(settings, 'utf8')
    let prompts = 0
    const confirm = async () => { prompts++; return false }
    const enable = await pick(['auto'], confirm)
    const start = await cloudCommand(['ci', '--target', 'box:proof', '--', 'true'], { ...asking, confirm })
    check('a command in a Mercury session cannot supply operator consent for either action', enable === 1 && start === 1 && prompts === 0 && said.slice(-2).every(line => line.includes('outside a Mercury session')) && readFileSync(settings, 'utf8') === before, { enable, start, prompts })
  } finally {
    if (originalStamp === undefined) delete process.env.AI_AGENT
    else process.env.AI_AGENT = originalStamp
  }

  const gone = { socketPath: join(home, 'no-tunnel.sock'), capability: 'x' }
  process.env.MERCURY_RECONNECT_SCALE = '0.001'
  process.env.MERCURY_RECONNECT_BUDGET_MINUTES = '0.001'
  const outage: any[] = []
  for await (const row of relayCallModel({ messages: [createUserMessage({ content: 'hello' })], systemPrompt: asSystemPrompt(['Synthetic.']), thinkingConfig: { type: 'disabled' } as never, tools: [], signal: new AbortController().signal, options: { model, querySource: 'main_thread' as never, isNonInteractiveSession: true, agents: [], hasAppendSystemPrompt: false, mcpTools: [], getToolPermissionContext: permission } }, gone)) outage.push(row)
  const outageWords = outage.flatMap(row => row.message?.content ?? []).map((block: any) => block.text ?? '').join(' ')
  check('a tunnel that stays down ends the call with words after the reconnect budget', outage.length === 1 && outage[0]!.isApiErrorMessage === true && /model relay tunnel is down/.test(outageWords) && /reconnect/.test(outageWords), outageWords, 'relayCallModel must walk the reconnect ladder and then yield one API error row naming the tunnel')
} finally {
  await fixture.close()
  rmSync(home, { recursive: true, force: true })
}
console.log(`${failures === 0 ? 'PASS' : 'FAIL'} agent-host relay: ${checks - failures}/${checks}`)
process.exit(failures === 0 ? 0 : 1)
