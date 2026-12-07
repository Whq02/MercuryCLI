import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { installStandIn, metaOf, readStandInLog, sentBy, type Road } from './standIn.ts'

type Row = Record<string, unknown> & { type?: string }

export async function sessionRows(road: Road): Promise<void> {
  const { t, binDir, workspace, node, nextLog } = road
  installStandIn(binDir, '1.5.25', node)
  process.chdir(workspace)
  const bootstrap = await import('../../src/boot/process-state/processState.ts')
  bootstrap.setIsInteractive(false)
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  enableConfigs()
  const { Conversation } = await import('../../src/engine/rows/turn.ts')
  const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
  const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
  const { flushSessionStorage } = await import('../../src/sessions/transcripts/sessionStorage.ts')

  const turnOf = async (prompt: string, scenario: string): Promise<{ rows: Row[]; log: string }> => {
    const log = nextLog(`session-${scenario}`)
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = scenario
    let appState = getDefaultAppState()
    const conversation = new Conversation({
      cwd: workspace,
      tools: [],
      commands: [],
      mcpClients: [],
      agents: [],
      canUseTool: (async (_tool: unknown, input: Record<string, unknown>) => ({ behavior: 'allow', updatedInput: input })) as never,
      getAppState: () => appState,
      setAppState: update => { appState = update(appState) },
      readFileState: createFileStateCacheWithSizeLimit(100),
      userSpecifiedModel: 'agy',
    })
    const rows: Row[] = []
    for await (const row of conversation.turn(prompt)) rows.push(row as Row)
    await flushSessionStorage()
    return { rows, log }
  }

  t.section('the session seam: an agy turn enters turnDoorEvents and fits RunEvent')
  const PROMPT = 'Add agy to hello.txt'
  const { rows, log } = await turnOf(PROMPT, 'turn')
  const entries = readStandInLog(log)
  const seam = 'agyTurnEvents in src/engine/loop/agyTurn.ts, entered from the agy branch of turnDoorEvents in src/engine/turnDoor.ts'
  const outcome = rows.find(row => row.type === 'outcome')
  const text = rows.filter(row => row.type === 'text').map(row => String(row.text)).join('')
  const reasoning = rows.filter(row => row.type === 'reasoning').map(row => String(row.text)).join('')
  const call = rows.find(row => row.type === 'tool_call')
  const result = rows.find(row => row.type === 'tool_result')
  t.check('an agy turn enters turnDoorEvents and settles as a completed outcome', outcome?.status === 'completed', `${JSON.stringify(outcome)} — the turn must reach ${seam}, not Mercury's model loop`)
  t.check('the reply text reaches the rows', text.includes(`Stand-in agy did: ${PROMPT}`), `${JSON.stringify(text)} — agent_message_chunk must become stream deltas and a settled assistant message in ${seam}`)
  t.check('the thinking reaches the rows', reasoning.includes('Reading the request.'), `${JSON.stringify(reasoning)} — agent_thought_chunk must become a thinking block in ${seam}`)
  t.check('agy\'s own step shows as a tool call with its title', call?.tool === 'agy_edit' && (call.input as { title?: unknown } | undefined)?.title === 'Edit hello.txt', `${JSON.stringify(call)} — a tool_call update must settle as a tool_use block named agy_<kind> in ${seam}`)
  t.check('the step settles with its diff', result?.status === 'ok' && /-hello\n\+hello agy/.test(String(result.output)), `${JSON.stringify(result)} — a completed tool_call_update must settle as a tool_result holding the diff (stepTextOf in src/engine/loop/agyTurn.ts)`)
  const saved = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? saved(path) : name.endsWith('.jsonl') ? [readFileSync(path, 'utf8')] : []
  })
  t.check('the turn is saved to the session transcript', saved(process.env.MERCURY_CONFIG_DIR ?? '').some(body => body.includes(`Stand-in agy did: ${PROMPT}`)), 'no transcript holds the reply — the settled assistant message must flow through modelTurnRows and be recorded like any reply')

  t.section('what the session sends agy: Mercury\'s name, the bridge, the user\'s words alone')
  const started = metaOf(entries, 'started').find(entry => entry.argv?.[0] === 'acp')
  t.check('agy runs as `agy acp --process-per-session`, the bridge being an http server', JSON.stringify(started?.argv) === JSON.stringify(['acp', '--process-per-session']), `${JSON.stringify(started?.argv)} — openLink in src/engine/loop/agyTurn.ts passes the bridge entry to startAgy, which picks the argv`)
  const leaked = (started?.env ?? []).filter(key => /^(AGY_|GOOGLE_|GEMINI_)|^(SSH_TTY|BROWSER)$/.test(key))
  t.check('Mercury sets no Google or agy environment value', started !== undefined && leaked.length === 0, `${JSON.stringify(leaked)} — the agy child runs with subprocessEnv() and nothing added`)
  const init = sentBy(entries, 'initialize')[0]?.msg?.params as { clientInfo?: unknown } | undefined
  t.check('initialize names Mercury with its real version', JSON.stringify(init?.clientInfo) === JSON.stringify({ name: 'mercury', title: 'Mercury', version: road.version }), `${JSON.stringify(init?.clientInfo)} — agyClientInfo in src/integrations/antigravity/agyClient.ts`)
  const opened = sentBy(entries, 'session/new')[0]?.msg?.params as { mcpServers?: Array<{ type?: string; name?: string; url?: string; headers?: Array<{ name: string; value: string }> }> } | undefined
  const servers = opened?.mcpServers ?? []
  t.check('session/new carries Mercury\'s bridge as its only MCP server', servers.length === 1 && servers[0]?.type === 'http' && servers[0]?.name === 'mercury' && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(servers[0]?.url ?? '') && /^Bearer \S{20,}$/.test(servers[0]?.headers?.find(header => header.name === 'Authorization')?.value ?? ''), `${JSON.stringify(servers)} — startAgyBridge in src/integrations/mcp/agyBridge.ts gives the entry; openLink passes it alone`)
  const prompts = sentBy(entries, 'session/prompt').map(entry => entry.msg?.params as { prompt?: unknown; _meta?: unknown })
  t.check('session/prompt holds the user\'s words alone', prompts.length === 1 && JSON.stringify(prompts[0]?.prompt) === JSON.stringify([{ type: 'text', text: PROMPT }]), `${JSON.stringify(prompts)} — agyPromptOf in src/engine/loop/agyTurn.ts sends only the operator's own words and attachments`)
  t.check('no system prompt and no identity sentence reach agy', prompts.length === 1 && prompts.every(params => params._meta === undefined) && !entries.some(entry => entry.dir === 'in' && /systemPrompt|You are /i.test(JSON.stringify(entry.msg ?? {}))), `${JSON.stringify(prompts)} — nothing of TurnParams.systemPrompt, userContext or systemContext may be sent by src/engine/loop/agyTurn.ts`)
}
