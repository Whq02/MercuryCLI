import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { installStandIn, metaOf, readStandInLog, sentBy, type Road, type StandInEntry } from './standIn.ts'

type Row = Record<string, unknown> & { type?: string; status?: string; error?: { message?: string } }
type Asked = { tool: string; input: Record<string, unknown>; forced: { behavior?: string } | undefined }
type Decision = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string; decisionReason: { type: 'other'; reason: string } }
type TurnOptions = { model?: string; effort?: string; deny?: string[]; answer?: (asked: Asked) => Promise<Decision>; interruptOnAsk?: boolean; interruptOnSignIn?: boolean }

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
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
  const { flushSessionStorage } = await import('../../src/sessions/transcripts/sessionStorage.ts')
  const { agySuspension } = await import('../../src/integrations/antigravity/agyFailures.ts')
  const { readAgyOffer } = await import('../../src/models/catalogue/agyModel.ts')
  const { getModelOptions } = await import('../../src/models/catalogue/modelOptions.ts')
  const { resolveHeadlessModel } = await import('../../src/daemon/runner/model.ts')
  const { subprocessEnv } = await import('../../src/platform/processes/subprocessEnv.ts')
  type Message = Parameters<typeof flushSessionStorage> extends never ? never : ReturnType<InstanceType<typeof Conversation>['getMessages']>[number]

  let carried: Message[] = []
  let log = ''
  const fresh = (scenario: string): void => {
    bootstrap.regenerateSessionId()
    carried = []
    log = nextLog(`session-${scenario.replace(/,/g, '+')}`)
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = scenario
  }
  const entries = (): StandInEntry[] => readStandInLog(log)
  const turn = async (prompt: string, options: TurnOptions = {}): Promise<{ rows: Row[]; asked: Asked[]; outcome: Row | undefined }> => {
    const asked: Asked[] = []
    const toolPermissionContext = { ...getEmptyToolPermissionContext(), ...(options.deny !== undefined ? { alwaysDenyRules: { userSettings: options.deny } } : {}) }
    let appState = { ...getDefaultAppState(), toolPermissionContext, ...(options.effort !== undefined ? { effortValue: options.effort } : {}) } as ReturnType<typeof getDefaultAppState>
    const conversation = new Conversation({
      cwd: workspace,
      tools: [],
      commands: [],
      mcpClients: [],
      agents: [],
      canUseTool: (async (tool: { name: string }, input: Record<string, unknown>, _context: unknown, _message: unknown, _id: string, forced?: { behavior?: string }) => {
        const seen = { tool: tool.name, input, forced }
        asked.push(seen)
        if (options.interruptOnAsk === true) {
          conversation.interrupt()
          return new Promise<Decision>(() => {})
        }
        return options.answer !== undefined ? options.answer(seen) : { behavior: 'allow', updatedInput: input }
      }) as never,
      getAppState: () => appState,
      setAppState: update => { appState = update(appState) },
      readFileState: createFileStateCacheWithSizeLimit(100),
      initialMessages: carried,
      userSpecifiedModel: options.model ?? 'agy',
    })
    const rows: Row[] = []
    for await (const row of conversation.turn(prompt)) {
      rows.push(row as Row)
      if (options.interruptOnSignIn && row.type === 'notice' && String(row.text).includes("opening Google's sign-in")) conversation.interrupt()
    }
    carried = [...conversation.getMessages()]
    await flushSessionStorage()
    return { rows, asked, outcome: rows.find(row => row.type === 'outcome') }
  }
  const textOf = (rows: Row[]): string => rows.filter(row => row.type === 'text').map(row => String(row.text)).join('')
  const count = (method: string): number => sentBy(entries(), method).length
  const json = (value: unknown): string => JSON.stringify(value)
  const liftSuspension = (): void => rmSync(join(process.env.MERCURY_CONFIG_DIR ?? '', 'antigravity', 'suspension.json'), { force: true })
  const seam = 'agyTurnEvents in src/engine/loop/agyTurn.ts, entered from the agy branch of turnDoorEvents in src/engine/turnDoor.ts'

  t.section('the session seam: an agy turn enters turnDoorEvents and fits RunEvent')
  const PROMPT = 'Add agy to hello.txt'
  fresh('turn')
  const seamTurn = await turn(PROMPT)
  const reasoning = seamTurn.rows.filter(row => row.type === 'reasoning').map(row => String(row.text)).join('')
  const call = seamTurn.rows.find(row => row.type === 'tool_call')
  const result = seamTurn.rows.find(row => row.type === 'tool_result')
  t.check('an agy turn enters turnDoorEvents and settles as a completed outcome', seamTurn.outcome?.status === 'completed', `${json(seamTurn.outcome)} — the turn must reach ${seam}, not Mercury's model loop`)
  t.check('the reply text reaches the rows', textOf(seamTurn.rows).includes(`Stand-in agy did: ${PROMPT}`), `${json(textOf(seamTurn.rows))} — agent_message_chunk must become stream deltas and a settled assistant message in ${seam}`)
  t.check('the thinking reaches the rows', reasoning.includes('Reading the request.'), `${json(reasoning)} — agent_thought_chunk must become a thinking block in ${seam}`)
  t.check('agy\'s own step shows as a tool call with its title', call?.tool === 'agy_edit' && (call.input as { title?: unknown } | undefined)?.title === 'Edit hello.txt', `${json(call)} — a tool_call update must settle as a tool_use block named agy_<kind> in ${seam}`)
  t.check('the step settles with its diff', result?.status === 'ok' && /-hello\n\+hello agy/.test(String(result.output)), `${json(result)} — a completed tool_call_update must settle as a tool_result holding the diff (stepTextOf in src/engine/loop/agyTurn.ts)`)
  const saved = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? saved(path) : name.endsWith('.jsonl') ? [readFileSync(path, 'utf8')] : []
  })
  t.check('the turn is saved to the session transcript', saved(process.env.MERCURY_CONFIG_DIR ?? '').some(body => body.includes(`Stand-in agy did: ${PROMPT}`)), 'no transcript holds the reply — the settled assistant message must flow through modelTurnRows and be recorded like any reply')

  t.section('what the session sends agy: Mercury\'s name, the bridge, the user\'s words alone')
  const started = metaOf(entries(), 'started').find(entry => entry.argv?.[0] === 'acp')
  t.check('agy runs as `agy acp --process-per-session`, the bridge being an http server', json(started?.argv) === json(['acp', '--process-per-session']), `${json(started?.argv)} — openLink in src/engine/loop/agyTurn.ts passes the bridge entry to startAgy, which picks the argv`)
  const ordinary = new Set([...Object.keys(subprocessEnv()), 'PWD', 'OLDPWD', 'SHLVL', '_'])
  const added = (started?.env ?? []).filter(key => !ordinary.has(key) || /^(AGY_|GOOGLE_|GEMINI_)|^SSH_TTY$/.test(key))
  t.check('agy runs in Mercury\'s ordinary child environment: nothing added, no Google or agy value', started !== undefined && added.length === 0, `${json(added)} — the agy child runs with subprocessEnv() and nothing added`)
  const init = sentBy(entries(), 'initialize')[0]?.msg?.params as { clientInfo?: unknown } | undefined
  t.check('initialize names Mercury with its real version', json(init?.clientInfo) === json({ name: 'mercury', title: 'Mercury', version: road.version }), `${json(init?.clientInfo)} — agyClientInfo in src/integrations/antigravity/agyClient.ts`)
  const opened = sentBy(entries(), 'session/new')[0]?.msg?.params as { mcpServers?: Array<{ type?: string; name?: string; url?: string; headers?: Array<{ name: string; value: string }> }> } | undefined
  const servers = opened?.mcpServers ?? []
  t.check('session/new carries Mercury\'s bridge as its only MCP server', servers.length === 1 && servers[0]?.type === 'http' && servers[0]?.name === 'mercury' && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(servers[0]?.url ?? '') && /^Bearer \S{20,}$/.test(servers[0]?.headers?.find(header => header.name === 'Authorization')?.value ?? ''), `${json(servers)} — startAgyBridge in src/integrations/mcp/agyBridge.ts gives the entry; openLink passes it alone`)
  const prompts = sentBy(entries(), 'session/prompt').map(entry => entry.msg?.params as { prompt?: unknown; _meta?: unknown })
  t.check('session/prompt holds the user\'s words alone', prompts.length === 1 && json(prompts[0]?.prompt) === json([{ type: 'text', text: PROMPT }]), `${json(prompts)} — agyPromptOf in src/engine/loop/agyTurn.ts sends only the operator's own words and attachments`)
  t.check('no system prompt and no identity sentence reach agy', prompts.length === 1 && prompts.every(params => params._meta === undefined) && !entries().some(entry => entry.dir === 'in' && /systemPrompt|You are /i.test(json(entry.msg ?? {}))), `${json(prompts)} — nothing of TurnParams.systemPrompt, userContext or systemContext may be sent by src/engine/loop/agyTurn.ts`)

  t.section('agy\'s permission asks come to the session\'s card; a path deny rule refuses with no card')
  const askAnswer = (): unknown => metaOf(entries(), 'ask-answer')[0]?.outcome
  const door = 'onAsk in src/engine/loop/agyTurn.ts asks through the turn\'s canUseTool with a forced ask and answers agy with its allow_once or reject_once option'
  fresh('ask')
  const allowed = await turn('edit hello', { answer: async seen => ({ behavior: 'allow', updatedInput: seen.input }) })
  t.check('agy\'s ask reaches the card as a forced ask titled with agy\'s words', allowed.asked.length === 1 && allowed.asked[0]?.tool === 'agy' && allowed.asked[0]?.forced?.behavior === 'ask' && allowed.asked[0]?.input.title === 'Edit hello.txt', `${json(allowed.asked)} — ${door}`)
  t.check('allow on the card reaches agy as its allow option id', json(askAnswer()) === json({ outcome: 'selected', optionId: 'allow-once' }) && textOf(allowed.rows).includes('Edited.'), `${json(askAnswer())} — ${door}`)
  fresh('ask')
  await turn('edit hello', { answer: async () => ({ behavior: 'deny', message: 'no', decisionReason: { type: 'other', reason: 'the card was answered no' } }) })
  t.check('deny on the card reaches agy as its deny option id', json(askAnswer()) === json({ outcome: 'selected', optionId: 'reject-once' }), `${json(askAnswer())} — ${door}`)
  fresh('ask')
  const ruled = await turn('edit hello', { deny: ['Edit(hello.txt)'] })
  t.check('a path deny rule refuses agy\'s ask with its deny option and shows no card', ruled.asked.length === 0 && json(askAnswer()) === json({ outcome: 'selected', optionId: 'reject-once' }), `${json({ asked: ruled.asked, answer: askAnswer() })} — agyPermissionVerdict must answer before any card when a path deny rule covers the target`)

  t.section('Esc mid-turn cancels agy\'s turn; the next prompt works on the same session')
  fresh('hold,turn')
  const held = await turn('run the slow step', { interruptOnAsk: true })
  const answers = entries().filter(entry => entry.dir === 'in' && entry.msg?.method === undefined && (entry.msg?.result as { outcome?: { outcome?: string } } | undefined)?.outcome?.outcome === 'cancelled')
  t.check('Esc sends session/cancel and the turn ends interrupted', count('session/cancel') === 1 && held.outcome?.status === 'interrupted', `${json({ cancels: count('session/cancel'), outcome: held.outcome })} — the abort listener in agyTurnBody must call client.cancel`)
  t.check('the open permission ask is answered cancelled', answers.length === 1 || metaOf(entries(), 'ask-abandoned').length === 1, `${json(entries().filter(entry => entry.dir === 'in').map(entry => entry.msg))} — cancel in src/integrations/antigravity/agyClient.ts answers the open ask cancelled`)
  const after = await turn('again')
  const againSent = (sentBy(entries(), 'session/prompt')[1]?.msg?.params as { prompt?: unknown } | undefined)?.prompt
  t.check('the next prompt runs on the same agy session and carries the user\'s words alone, not the interruption line', after.outcome?.status === 'completed' && json(againSent) === json([{ type: 'text', text: 'again' }]) && count('session/new') === 1 && count('session/prompt') === 2, `${json({ againSent, sessions: count('session/new'), prompts: count('session/prompt') })} — the link in src/engine/loop/agyTurn.ts outlives a cancelled turn, and agyPromptOf skips Mercury's turn-cut line`)

  t.section('a suspension: the turn fails with agy\'s words, and nothing more is sent this run')
  for (const scenario of ['suspended-text', 'suspended-rpc']) {
    fresh(`${scenario},turn`)
    const suspended = await turn('hello')
    const message = String(suspended.outcome?.error?.message ?? '')
    t.check(`${scenario}: the turn is failed, not a reply, and shows agy's words`, suspended.outcome?.status === 'failed' && /Google has disabled Antigravity/.test(message) && /(violation of Terms of Service|TOS_VIOLATION)/.test(message) && !textOf(suspended.rows).includes('disabled'), `${json({ outcome: suspended.outcome, text: textOf(suspended.rows) })} — agyTurnBody must end on the failure with agyFailureLine and retract the open reply`)
    t.check(`${scenario}: the run records the suspension for every process`, agySuspension() !== null, 'noteAgyFailure in src/integrations/antigravity/agyFailures.ts')
    const again = await turn('hello again')
    t.check(`${scenario}: a later prompt sends nothing: no prompt, no new session, no restart`, again.outcome?.status === 'failed' && count('session/prompt') === 1 && count('session/new') === 1 && metaOf(entries(), 'started').filter(entry => entry.argv?.[0] === 'acp').length === 1, `${json({ outcome: again.outcome, prompts: count('session/prompt'), sessions: count('session/new') })} — prompt in agyClient.ts refuses once suspended; agyTurn must not reopen agy`)
    liftSuspension()
  }

  t.section('quota: shown with the reset as agy states it, never retried; the session stays')
  fresh('quota-text,turn')
  const quota = await turn('hello')
  t.check('a quota reply fails the turn with agy\'s reset time', quota.outcome?.status === 'failed' && /4h33m33s/.test(String(quota.outcome?.error?.message)) && count('session/prompt') === 1, `${json(quota.outcome)} — agyFailureLine carries resetsIn; nothing retries`)
  const stays = await turn('again')
  t.check('the next prompt goes to the same agy session', stays.outcome?.status === 'completed' && count('session/new') === 1 && count('session/prompt') === 2, `${json(stays.outcome)} — a quota failure must leave the link open`)
  fresh('quota-refusal')
  const refusal = await turn('hello')
  t.check('Usage Limit Reached with refusal fails the turn once, with no retry', refusal.outcome?.status === 'failed' && /Usage Limit Reached/.test(String(refusal.outcome?.error?.message)) && count('session/prompt') === 1, `${json(refusal.outcome)} — classifyAgyText reads the refusal as quota`)

  t.section('sign-in: authenticate only on the user\'s prompt, oauth-personal only; signed out mid-session points to Logins')
  const bridgeStopped = async (): Promise<boolean> => {
    const params = sentBy(entries(), 'session/new')[0]?.msg?.params as { mcpServers?: Array<{ url?: string }> } | undefined
    const address = params?.mcpServers?.[0]?.url
    if (!address) return false
    return fetch(address, { signal: AbortSignal.timeout(2_000) }).then(() => false, () => true)
  }
  fresh('hold,ignore-cancel')
  const ignored = turn('stop the stand-in even if cancel is unanswered', { interruptOnAsk: true })
  const { withDeadline } = await import('../../src/platform/async/deadline.ts')
  const finished = await withDeadline(ignored, 10_000, () => null)
  const standInPid = metaOf(entries(), 'started').find(entry => entry.argv?.[0] === 'acp' && entry.cwd === workspace)?.pid
  let stillRunning = false
  if (standInPid !== undefined) {
    try { process.kill(standInPid, 0); stillRunning = true } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  }
  const listenerGone = await bridgeStopped()
  if (stillRunning && standInPid !== undefined) process.kill(standInPid, 'SIGTERM')
  if (finished === null) await ignored
  t.check('an unanswered cancel interrupts the turn, reaps its stand-in and closes the bridge', finished?.outcome?.status === 'interrupted' && count('session/cancel') === 1 && standInPid !== undefined && !stillRunning && listenerGone, `${json({ status: finished?.outcome?.status, cancels: count('session/cancel'), stillRunning, listenerGone })} — after the cancellation grace close the owned link in src/engine/loop/agyTurn.ts`)
  const { agyTurnEvents } = await import('../../src/engine/loop/agyTurn.ts')
  const { createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
  {
    fresh('hold-version')
    const abortController = new AbortController()
    const { waitUntil } = await import('../engine-durability/harness.ts')
    const events = agyTurnEvents({ messages: [createUserMessage({ content: 'cancel before discovery finishes' })], querySource: 'repl_main_thread', toolUseContext: { abortController, options: { engineModel: 'agy', tools: [] }, getAppState: getDefaultAppState } } as never)
    const consume = (async () => { for await (const event of events) if (event.kind === 'run_terminal') return event.terminal.reason; return undefined })()
    const probe = () => metaOf(entries(), 'started').find(entry => entry.argv?.[0] === '--version')
    await waitUntil(() => probe() !== undefined, { tries: 200, everyMs: 25 })
    const pid = probe()?.pid
    abortController.abort()
    const reason = await withDeadline(consume, 2_000, () => null)
    let reaped = false
    if (pid !== undefined) {
      try { process.kill(pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; reaped = true }
      if (!reaped) process.kill(pid, 'SIGTERM')
    }
    await consume
    t.check('Esc ends a held session version probe before any ACP process starts', reason === 'aborted_streaming' && reaped && metaOf(entries(), 'started').length === 1, `${json({ reason, reaped, started: metaOf(entries(), 'started').map(e => e.argv) })} — openLink must forward the turn signal to findAgy`)
  }
  for (const abortFirst of [false, true]) {
    fresh('hold,ignore-cancel')
    const abortController = new AbortController()
    const events = agyTurnEvents({
      messages: [createUserMessage({ content: 'end the consumer before the held prompt returns' })],
      querySource: 'repl_main_thread',
      toolUseContext: { abortController, options: { engineModel: 'agy', tools: [] }, getAppState: getDefaultAppState },
      canUseTool: () => new Promise(() => {}),
    } as never)
    let sawStream = false
    const consume = async (): Promise<void> => {
      for await (const event of events) {
        if (event.kind !== 'stream_delta') continue
        sawStream = true
        if (abortFirst) abortController.abort()
        break
      }
    }
    const disposed = await withDeadline(consume().then(() => true), 10_000, () => false)
    const pid = metaOf(entries(), 'started').find(entry => entry.argv?.[0] === 'acp' && entry.cwd === workspace)?.pid
    let reaped = false
    if (pid !== undefined) {
      try { process.kill(pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; reaped = true }
      if (!reaped) process.kill(pid, 'SIGTERM')
    }
    const stopped = await bridgeStopped()
    t.check(`an early iterator return ${abortFirst ? 'after Esc' : 'without Esc'} cancels exactly once and finishes bounded cleanup`, sawStream && disposed && reaped && stopped && count('session/cancel') === 1, `${json({ sawStream, disposed, reaped, stopped, cancels: count('session/cancel') })} — agyTurnBody must own the unfinished prompt until it settles or the link closes`)
  }
  fresh('sign-in,turn')
  const cancelledSetup = await turn('do not send after Esc', { interruptOnSignIn: true })
  t.check('Esc at the sign-in notice closes the pending link before authentication or prompt', cancelledSetup.outcome?.status === 'interrupted' && count('authenticate') === 0 && count('session/prompt') === 0 && await bridgeStopped(), `${json({ outcome: cancelledSetup.outcome, auths: count('authenticate'), prompts: count('session/prompt') })} — cancellation covers setup and closes the session bridge`)
  fresh('sign-in,turn')
  const signIn = await turn('hello after sign-in')
  const auths = sentBy(entries(), 'authenticate').map(entry => entry.msg?.params as { methodId?: string })
  t.check('a prompt to a signed-out agy says the browser opens, authenticates once with oauth-personal, then runs', signIn.rows.some(row => row.type === 'notice' && /opening Google's sign-in in your browser/.test(String(row.text))) && json(auths) === json([{ methodId: 'oauth-personal' }]) && signIn.outcome?.status === 'completed', `${json({ auths, outcome: signIn.outcome })} — agyTurnBody signs in through client.authenticate when the link has no session`)
  fresh('turn,signed-out-prompt')
  await turn('first')
  const signedOut = await turn('second')
  t.check('-32000 on a prompt points to the Logins row and retries nothing', signedOut.outcome?.status === 'failed' && /Logins/.test(String(signedOut.outcome?.error?.message)) && count('authenticate') === 0 && count('session/prompt') === 2, `${json(signedOut.outcome)} — a not-signed-in failure mid-session is shown, never retried or signed in`)

  t.section('model and effort: the choice reaches agy as set_config_option; the offer is kept for the picker')
  fresh('turn')
  const chosen = await turn('hello', { model: 'agy/gemini-standin-flash', effort: 'high' })
  const configs = sentBy(entries(), 'session/set_config_option').map(entry => entry.msg?.params as { configId?: string; value?: string })
  const promptAt = entries().findIndex(entry => entry.dir === 'in' && entry.msg?.method === 'session/prompt')
  const configAt = entries().findIndex(entry => entry.dir === 'in' && entry.msg?.method === 'session/set_config_option')
  t.check('agy/<value> and the effort reach agy before the prompt', chosen.outcome?.status === 'completed' && configs.some(params => params.configId === 'model' && params.value === 'gemini-standin-flash') && configs.some(params => params.configId === 'thought_level' && params.value === 'high') && configAt >= 0 && configAt < promptAt, `${json(configs)} — agyTurnBody sets model and thought_level from the session's model and effort`)
  t.check('the models agy offered are kept for the picker', json(readAgyOffer()?.models.map(model => model.value)) === json(['gemini-standin-pro', 'gemini-standin-flash']), `${json(readAgyOffer())} — openSession writes the offer (writeAgyOffer in src/models/catalogue/agyModel.ts)`)
  const listed = getModelOptions().filter(option => option.group === "Google's agy").map(option => `${option.value} = ${option.label}`)
  t.check('the model picker lists Google\'s agy and each model agy offered', json(listed) === json(["agy = Google's agy", "agy/gemini-standin-pro = Google's agy · Gemini Stand-in Pro", "agy/gemini-standin-flash = Google's agy · Gemini Stand-in Flash"]), `${json(listed)} — getModelOptions in src/models/catalogue/modelOptions.ts takes getAgyModelOptions (src/models/catalogue/agyModel.ts)`)
  t.check('the runner takes an agy model where it refuses unknown ids', (await resolveHeadlessModel('agy/gemini-standin-flash')) === 'agy/gemini-standin-flash' && (await resolveHeadlessModel('agy')) === 'agy', 'resolveHeadlessModel in src/daemon/runner/model.ts passes isAgyModel before the provider gate')

  t.section('resume: a saved agy session reopens by its id, without a new session')
  fresh('turn')
  await turn('remember this')
  const firstId = (sentBy(entries(), 'session/new').length === 1 ? (readStandInLog(log).find(entry => entry.dir === 'out' && (entry.msg?.result as { sessionId?: string } | undefined)?.sessionId !== undefined)?.msg?.result as { sessionId?: string } | undefined)?.sessionId : undefined) ?? ''
  bootstrap.regenerateSessionId()
  log = nextLog('session-resume')
  process.env.STANDIN_AGY_LOG = log
  const resumed = await turn('and now')
  const reopenedWith = [...sentBy(entries(), 'session/resume'), ...sentBy(entries(), 'session/load')].map(entry => (entry.msg?.params as { sessionId?: string }).sessionId)
  t.check('the next runner reopens the saved agy session by its id, and opens no new one', firstId !== '' && json(reopenedWith) === json([firstId]) && count('session/new') === 0 && resumed.outcome?.status === 'completed', `${json({ firstId, reopenedWith, sessions: count('session/new'), outcome: resumed.outcome })} — savedAgySessionOf reads the agy session id kept on the reply (requestId); openSession resumes it`)

  t.section('a call that names an agy model asks no provider: agy is the session\'s agent, never a model Mercury asks')
  const { callWithModel } = await import('../../src/models/roads/anthropic/streamCore.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { createServer } = await import('node:http')
  const { FIXTURE_API_KEY } = await import('../lib/firstRunSeed.ts')
  const reached: string[] = []
  const recorder = createServer((req, res) => {
    reached.push(`${req.method} ${req.url}`)
    req.resume()
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise<void>(resolve => recorder.listen(0, '127.0.0.1', () => resolve()))
  const keptEnv = { key: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL }
  process.env.ANTHROPIC_API_KEY = FIXTURE_API_KEY
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`
  const tripsBefore = road.trips.length
  for (const model of ['agy', 'agy/gemini-standin-flash']) {
    const reply = await callWithModel({ systemPrompt: asSystemPrompt([]), userPrompt: PROMPT, signal: new AbortController().signal, options: { model, querySource: 'session_title', isNonInteractiveSession: true, agents: [], mcpTools: [], hasAppendSystemPrompt: false } as never })
    t.check(`a side call naming ${model} is refused before any request, and nothing reaches a provider`, reply.isApiErrorMessage === true && reached.length === 0 && road.trips.length === tripsBefore, `${json({ reached, trips: road.trips.slice(tripsBefore), reply: reply.message.content })} — dispatchRoute in src/models/roads/callModelRouter.ts must refuse an agy id before it is taken for an unrecognised Anthropic id`)
  }
  t.section("the focused agy session owns its transcript, even when the process model is not agy")
  const { call: rename } = await import('../../src/commands/rename/rename.ts')
  const { call: compact } = await import('../../src/commands/compact/compact.ts')
  const { autoFoldIfNeeded } = await import('../../src/engine/compaction/autoFold.ts')
  const { callUtilityModel } = await import('../../src/models/roads/anthropic/streamCore.ts')
  const { NoSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
  const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
  const previousModel = bootstrap.getEngineModelOverride()
  bootstrap.setEngineModelOverride('claude-opus-5')
  const focus = new NoSessionConnector()
  const ambient = focus.modelFacts()
  setFocusedSessionConnector(Object.assign(focus, { modelFacts: () => ({ ...ambient, effective: 'agy', effectiveSource: 'record' as const }) }))
  const state = getDefaultAppState()
  const context = { messages: carried, getAppState: () => state, setAppState() {}, options: { engineModel: ambient.effective, isNonInteractiveSession: true, tools: [], commands: [] }, abortController: new AbortController() }
  try {
    const seen = (before: number): string => json(reached.slice(before))
    let at = reached.length
    let words = ''
    await rename(text => { words = text ?? '' }, context as never, '')
    t.check('bare /rename keeps the transcript on the agy road and points to an explicit name', words === "Use /rename <name> to name this agy session without sending its chat to another model." && reached.length === at, `${words} · recorder ${seen(at)} — the focused session owns the command, not the ambient model`)
    at = reached.length
    await rename(text => { words = text ?? '' }, context as never, 'Fixture name')
    t.check('/rename with an explicit name still works and asks no model', words === 'Renamed this session to Fixture name' && reached.length === at, `${words} · recorder ${seen(at)}`)
    at = reached.length
    const manual = await compact('', context as never).catch(error => ({ type: 'error', value: String(error) }))
    t.check('/compact leaves context with agy and asks no model', manual.type === 'text' && manual.value === "agy manages this session's context, so Mercury did not compact it." && reached.length === at, `${json(manual)} · recorder ${seen(at)}`)
    at = reached.length
    const auto = await autoFoldIfNeeded(carried, { ...context, options: { ...context.options, engineModel: 'agy' } } as never, { toolUseContext: context, forkContextMessages: carried } as never, 'repl_main_thread', undefined, 0, { kind: 'overflow' } as never).catch(() => null)
    t.check('even forced overflow runs no automatic fold for an agy session', auto?.wasFolded === false && auto.refusal === undefined && reached.length === at, `${json(auto)} · recorder ${seen(at)}`)
    at = reached.length
    const utility = await callUtilityModel({ userPrompt: PROMPT, signal: context.abortController.signal, label: true, options: { querySource: 'rename_generate_name', isNonInteractiveSession: true, agents: [], mcpTools: [], hasAppendSystemPrompt: false } })
    t.check('the utility door itself refuses before selecting a helper or ambient provider', utility.isApiErrorMessage === true && json(utility.message.content).includes("nothing was sent to another model") && reached.length === at, `recorder ${seen(at)} — callUtilityModel checks the owning session before resolving the label model`)
  } finally {
    releaseFocusedSessionConnector()
    bootstrap.setEngineModelOverride(previousModel)
  }
  recorder.close()
  if (keptEnv.key === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = keptEnv.key
  if (keptEnv.base === undefined) delete process.env.ANTHROPIC_BASE_URL
  else process.env.ANTHROPIC_BASE_URL = keptEnv.base
}
