import { request, Server as HttpServer } from 'node:http'
import { jest } from 'bun:test'
import { z } from 'zod/v4'
import { installStandIn, metaOf, readStandInLog, type Road } from './standIn.ts'

type Rpc = { result?: { tools?: Array<{ name: string }>; isError?: boolean; content?: Array<{ text?: string }> }; error?: unknown }

export async function bridgeRows(road: Road): Promise<void> {
  const { t, binDir, workspace, node, nextLog } = road
  installStandIn(binDir, '1.5.25', node)
  process.chdir(workspace)
  const bootstrap = await import('../../src/boot/process-state/processState.ts')
  bootstrap.setIsInteractive(false)
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  enableConfigs()
  const { AGY_CALL_LIMIT_MS, AGY_LENT_BYTES, AGY_LENT_TOOLS, startAgyBridge } = await import('../../src/integrations/mcp/agyBridge.ts')
  const { buildTool, getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { hasPermissionsToUseTool } = await import('../../src/permissions/rules/permissionDoor.ts')
  const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
  const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
  const { Conversation } = await import('../../src/engine/rows/turn.ts')

  let reached: (() => void) | null = null
  const recall = buildTool({
    name: 'Recall',
    maxResultSizeChars: 10_000,
    inputSchema: z.object({ query: z.string() }),
    async description() { return 'stand-in Recall' },
    async prompt() { return 'stand-in Recall' },
    isReadOnly: () => true,
    async call(input: { query: string }, context: { abortController: AbortController }) {
      if (input.query === 'hold') {
        reached?.()
        await new Promise<void>(resolve => context.abortController.signal.addEventListener('abort', () => resolve(), { once: true }))
        return { data: 'held call ended' }
      }
      return { data: `recalled: ${input.query}` }
    },
    mapToolResultToToolResultBlockParam: (data: string, toolUseId: string) => ({ type: 'tool_result' as const, tool_use_id: toolUseId, content: data }),
  } as never)

  type Bridge = Awaited<ReturnType<typeof startAgyBridge>>
  type Turn = Parameters<Bridge['lend']>[0]
  const turnWith = (deny: boolean): Turn => {
    const toolPermissionContext = { ...getEmptyToolPermissionContext(), ...(deny ? { alwaysDenyRules: { userSettings: ['Recall'] } } : {}) }
    const appState = { ...getDefaultAppState(), toolPermissionContext }
    return {
      canUseTool: (async (tool, input, context, message, id) => {
        const decision = await hasPermissionsToUseTool(tool, input, context, message, id)
        return decision.behavior === 'ask' ? { behavior: 'allow', updatedInput: input } : decision
      }) as Turn['canUseTool'],
      toolUseContext: {
        options: { commands: [], tools: [recall], engineModel: 'agy', mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
        abortController: new AbortController(),
        getAppState: () => appState,
        setAppState: () => {},
        setResponseLength: () => {},
        updateFileHistoryState: () => {},
        messages: [],
        readFileState: createFileStateCacheWithSizeLimit(10),
      } as never,
    }
  }

  t.section('the bridge: loopback, its own token, the Host checked, few tools lent')
  const bridge = await startAgyBridge()
  const url = new URL(bridge.entry.url)
  const token = bridge.entry.headers.find(header => header.name === 'Authorization')?.value ?? ''
  const post = (body: unknown, headers: Record<string, string> = {}, path = '/mcp'): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: url.port, path, method: 'POST', headers: { host: url.host, 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: token, ...headers } }, res => {
        let text = ''
        res.on('data', chunk => { text += String(chunk) })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      })
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  const rpcOf = (body: string): Rpc => {
    const line = body.split('\n').find(part => part.startsWith('data: '))
    try {
      return JSON.parse(line === undefined ? body : line.slice(6)) as Rpc
    } catch {
      return {}
    }
  }
  const textOf = (body: string): string => (rpcOf(body).result?.content ?? []).map(part => part.text ?? '').join('')
  const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'proof', version: '1' } } }
  const call = (query: string) => ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'Recall', arguments: { query } } })
  const door = 'the door in front of the handler in startAgyBridge (src/integrations/mcp/agyBridge.ts)'

  t.check('the bridge listens on 127.0.0.1 with a bearer token of its own', url.hostname === '127.0.0.1' && /^Bearer [A-Za-z0-9_-]{40,}$/.test(token), `${bridge.entry.url} — startAgyBridge must listen on 127.0.0.1 port 0 and mint a random token per bridge`)
  t.check('no token: 401', (await post(initialize, { authorization: '' })).status === 401, door)
  t.check('a wrong token: 401', (await post(initialize, { authorization: 'Bearer wrong' })).status === 401, door)
  t.check('a wrong Host: 403', (await post(initialize, { host: `evil.example:${url.port}` })).status === 403, door)
  t.check('any Origin: 403', (await post(initialize, { origin: 'http://127.0.0.1' })).status === 403, door)
  t.check('a path other than /mcp: 404', (await post(initialize, {}, '/other')).status === 404, door)
  t.check('the right token and Host: initialize answers', (await post(initialize)).status === 200, door)

  const listed = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const tools = rpcOf(listed.body).result?.tools ?? []
  const names = tools.map(tool => tool.name)
  const bytes = Buffer.byteLength(JSON.stringify(tools))
  t.check('only tools agy lacks are lent', names.length > 0 && names.every(name => (AGY_LENT_TOOLS as readonly string[]).includes(name)), `${JSON.stringify(names)} — lentTools in src/integrations/mcp/agyBridge.ts lends only AGY_LENT_TOOLS`)
  t.check('Mercury\'s file and shell tools are never lent', !names.some(name => ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'PowerShell', 'NotebookEdit', 'WebFetch', 'WebSearch'].includes(name)), `${JSON.stringify(names)} — AGY_LENT_TOOLS must not name a tool agy has itself`)
  t.check('the lent list is under 12 KB', bytes < AGY_LENT_BYTES && AGY_LENT_BYTES === 12 * 1024, `${bytes} bytes — lentTools keeps the JSON of the list under AGY_LENT_BYTES`)

  t.section('a lent call: only inside a turn, through the session\'s door, within 170 s')
  const idle = await post(call('x'))
  t.check('a call outside a turn is answered with an error, not run', rpcOf(idle.body).result?.isError === true && /No Mercury turn is running/.test(textOf(idle.body)), `${idle.body} — answerCall must refuse when no turn is lent`)

  let end = bridge.lend(turnWith(false))
  const ran = await post(call('agy'))
  t.check('a lent call runs through the session\'s door and its result comes back', rpcOf(ran.body).result?.isError !== true && textOf(ran.body) === 'recalled: agy', `${ran.body} — answerCall runs the tool with runToolUse and the turn's canUseTool`)
  end()

  end = bridge.lend(turnWith(true))
  const denied = await post(call('agy'))
  t.check('a deny rule refuses the lent call', rpcOf(denied.body).result?.isError === true && !textOf(denied.body).includes('recalled'), `${denied.body} — the turn's permission door (hasPermissionsToUseTool) must refuse a denied tool before it runs`)
  end()

  end = bridge.lend(turnWith(false))
  jest.useFakeTimers()
  const atCall = new Promise<void>(resolve => { reached = resolve })
  const held = post(call('hold'))
  await atCall
  jest.advanceTimersByTime(AGY_CALL_LIMIT_MS)
  const limited = await held
  jest.useRealTimers()
  t.check('a call held to 170 s is answered with the limit error, before agy\'s three minutes', AGY_CALL_LIMIT_MS === 170_000 && rpcOf(limited.body).result?.isError === true && /three-minute limit/.test(textOf(limited.body)), `${limited.body} — answerCall must answer at AGY_CALL_LIMIT_MS`)
  end()

  end = bridge.lend(turnWith(false))
  const cut = new Promise<void>(resolve => { reached = resolve })
  const inFlight = post(call('hold'))
  await cut
  end()
  const ended = await inFlight
  t.check('a call in flight when the turn ends is answered with an error', rpcOf(ended.body).result?.isError === true && /turn ended/.test(textOf(ended.body)), `${ended.body} — the release returned by lend must stop every call in flight`)

  bridge.lend(turnWith(false))
  const closing = new Promise<void>(resolve => { reached = resolve })
  const lastCall = post(call('hold'))
  await closing
  const stopListening = jest.spyOn(HttpServer.prototype, 'close')
  const draining = bridge.close()
  const stoppedBeforeDrain = stopListening.mock.calls.length === 1
  await draining
  stopListening.mockRestore()
  t.check('the listener is closed before waiting for the in-flight reply to drain', stoppedBeforeDrain, 'close the listener first in src/integrations/mcp/agyBridge.ts')
  const closed = await lastCall
  t.check('closing the bridge answers the call in flight', rpcOf(closed.body).result?.isError === true && /session closed/.test(textOf(closed.body)), `${closed.body} — close must stop every call in flight before the listener closes`)
  t.check('a closed bridge takes no connection', await post(initialize).then(() => false, () => true), 'close must close the listener')

  t.section('agy calls a lent tool in a session, through the bridge')
  bootstrap.regenerateSessionId()
  const log = nextLog('bridge-call')
  process.env.STANDIN_AGY_LOG = log
  process.env.STANDIN_AGY_SCENARIO = 'bridge-call'
  process.env.STANDIN_AGY_TOOL = 'Recall'
  process.env.STANDIN_AGY_TOOL_ARGS = JSON.stringify({ query: 'from agy' })
  let appState = getDefaultAppState()
  const conversation = new Conversation({
    cwd: workspace,
    tools: [recall],
    commands: [],
    mcpClients: [],
    agents: [],
    canUseTool: (async (_tool: unknown, input: Record<string, unknown>) => ({ behavior: 'allow', updatedInput: input })) as never,
    getAppState: () => appState,
    setAppState: update => { appState = update(appState) },
    readFileState: createFileStateCacheWithSizeLimit(100),
    userSpecifiedModel: 'agy',
  })
  for await (const row of conversation.turn('Use the lent tool')) void row
  delete process.env.STANDIN_AGY_TOOL
  delete process.env.STANDIN_AGY_TOOL_ARGS
  const entries = readStandInLog(log)
  const listing = metaOf(entries, 'mcp-tools')[0] as { kept?: string[]; dropped?: string[] } | undefined
  const served = metaOf(entries, 'mcp-call')[0] as { name?: string; result?: { content?: Array<{ text?: string }>; isError?: boolean } } | undefined
  t.check('the stand-in lists the lent tools within its budget', listing !== undefined && (listing.dropped ?? []).length === 0 && (listing.kept ?? []).length > 0, `${JSON.stringify(listing)} — the stand-in reads the bridge from session/new; lentTools must stay under its budget`)
  t.check('agy\'s call of a lent tool runs in the session and its result reaches agy', served?.name === 'Recall' && served.result?.isError !== true && served.result?.content?.[0]?.text === 'recalled: from agy', `${JSON.stringify(served)} — agyTurnEvents must lend the bridge to the turn (bridge.lend) while the prompt runs`)
}
