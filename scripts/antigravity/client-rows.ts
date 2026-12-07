import { jest } from 'bun:test'
import { withDeadline } from '../../src/platform/async/deadline.ts'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { realNdjsonChild, type NdjsonChildLike } from '../../src/crew/crewmates/adapters/ndjsonChild.ts'
import { waitUntil } from '../engine-durability/harness.ts'
import { findAgy, runAgyUpdate } from '../../src/integrations/antigravity/agyBinary.ts'
import { startAgy } from '../../src/integrations/antigravity/agyClient.ts'
import {
  AgyFailureError,
  agyFailureLine,
  agySuspension,
  classifyAgyText,
  liftAgySuspension,
} from '../../src/integrations/antigravity/agyFailures.ts'
import { agyPermissionVerdict } from '../../src/integrations/antigravity/agyPermission.ts'
import { permissionRuleValueFromString } from '../../src/permissions/rules/permissionRuleParser.ts'
import { applyPermissionRulesToPermissionContext } from '../../src/permissions/rules/permissionDoor.ts'
import { getEmptyToolPermissionContext, type ToolPermissionContext } from '../../src/tools/kit/tool.ts'
import { startOnStandIn, type AskAnswer } from './agyHarness.ts'
import { agyIn, installStandIn, metaOf, readStandInLog, sentBy, shimVersion, type Road } from './standIn.ts'

const json = (value: unknown): string => JSON.stringify(value)
const until = (pred: () => boolean, ms = 5000): Promise<boolean> => waitUntil(pred, { tries: Math.ceil(ms / 25), everyMs: 25 })
const SUSPENSION_WORDS = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.'
const QUOTA_WORDS = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h33m33s.'

function rulesContext(deny: string[]): ToolPermissionContext {
  return applyPermissionRulesToPermissionContext(
    { ...getEmptyToolPermissionContext(), mode: 'default' },
    deny.map(raw => ({ source: 'session' as const, ruleBehavior: 'deny' as const, ruleValue: permissionRuleValueFromString(raw) })),
  )
}

async function rejected(work: Promise<unknown>): Promise<unknown> {
  try {
    await work
    return null
  } catch (error) {
    return error
  }
}

export async function clientRows(road: Road): Promise<void> {
  const { t } = road
  const user = (text: string) => [{ type: 'text' as const, text }]
  installStandIn(road.binDir, '1.5.25', road.node)

  {
    const first = installStandIn(join(road.scratch, 'slow-version'), '1.5.24', road.node)
    const next = installStandIn(join(road.scratch, 'next-version'), '1.5.25', road.node)
    const log = road.nextLog('abort-discovery')
    const controller = new AbortController()
    const previousScenario = process.env.STANDIN_AGY_SCENARIO
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = 'hold-version'
    const work = rejected(findAgy([first, next], controller.signal))
    let pid: number | undefined
    try {
      await until(() => metaOf(readStandInLog(log), 'started').length > 0)
      pid = metaOf(readStandInLog(log), 'started')[0]?.pid
      process.env.STANDIN_AGY_SCENARIO = 'turn'
      controller.abort()
      const outcome = await withDeadline(work, 2000, () => null)
      let gone = false
      if (pid !== undefined) {
        try { process.kill(pid, 0) } catch { gone = true }
      }
      t.check('Esc stops a slow agy --version and discovery never probes the next candidate',
        gone && outcome instanceof Error && outcome.name === 'AbortError' && metaOf(readStandInLog(log), 'started').length === 1,
        json({ pid, gone, outcome: String(outcome), probes: metaOf(readStandInLog(log), 'started').length }))
      if (gone) pid = undefined
    } finally {
      if (pid !== undefined) { try { process.kill(pid, 'SIGKILL') } catch {} }
      await work
      if (previousScenario === undefined) delete process.env.STANDIN_AGY_SCENARIO
      else process.env.STANDIN_AGY_SCENARIO = previousScenario
    }
  }

  for (const before of [true, false]) {
    const controller = new AbortController()
    let child: NdjsonChildLike | undefined
    let exited = false
    if (before) controller.abort()
    const work = rejected(startOnStandIn(road, 'initialize-abort', 'init-wait', {
      signal: controller.signal,
      spawnImpl: (cmd, args, opts) => child = realNdjsonChild(cmd, args, opts),
      onExit: () => { exited = true },
    }))
    if (!before) {
      await until(() => sentBy(readStandInLog(process.env.STANDIN_AGY_LOG!), 'initialize').length === 1)
      controller.abort()
    }
    const reason = await withDeadline(work, 1500, () => null)
    t.check(before ? 'an already-aborted start spawns no agy' : 'aborting during initialize stops the pending child',
      reason instanceof Error && reason.name === 'AbortError' && (before ? child === undefined : exited), json({ reason: String(reason), exited }))
    await child?.killAndWait?.()
    await work
  }

  t.section('Sign-in: agy’s own; Mercury sends authenticate only when asked, and only oauth-personal')
  {
    const run = await startOnStandIn(road, 'sign-in', 'sign-in,turn')
    const first = await rejected(run.client.newSession())
    const before = sentBy(run.entries()).map(e => e.msg?.method)
    t.check(
      'session/new answers -32000 while agy is signed out; Mercury reads it as not signed in and sends nothing more',
      first instanceof AgyFailureError && first.failure.kind === 'not-signed-in' && first.failure.text === 'Authentication required' && json(before) === json(['initialize', 'session/new']),
      json({ first: String(first), before }),
    )
    await run.client.authenticate()
    const opened = await run.client.newSession()
    const end = await run.client.prompt(opened.sessionId, user('hello after sign-in'))
    const auth = sentBy(run.entries(), 'authenticate')
    t.check(
      'authenticate goes once, when called, with methodId oauth-personal; then the session opens and a turn runs',
      auth.length === 1 && json(auth[0]?.msg?.params) === json({ methodId: 'oauth-personal' }) && end.stopReason === 'end_turn' && end.failure === null,
      json({ auth: auth.map(a => a.msg?.params), end }),
    )
    await run.client.close()
  }

  for (const cut of ['before', 'during', 'deadline'] as const) {
    let exited = false
    const run = await startOnStandIn(road, `auth-${cut}`, 'auth-wait', { onExit: () => { exited = true } })
    const controller = new AbortController()
    try {
      if (cut === 'before') controller.abort()
      if (cut === 'deadline') jest.useFakeTimers()
      const outcome = rejected(run.client.authenticate(controller.signal))
      if (cut === 'during') {
        await until(() => sentBy(run.entries(), 'authenticate').length === 1)
        controller.abort()
      }
      if (cut === 'deadline') {
        jest.advanceTimersByTime(300_000)
        jest.useRealTimers()
      }
      const reason = await withDeadline(outcome, 2000, () => null)
      const requests = sentBy(run.entries(), 'authenticate').length
      t.check(`an authentication ${cut === 'deadline' ? 'timeout' : `aborted ${cut} dispatch`} stops its child without sending a prompt`,
        reason instanceof Error && (cut === 'deadline' ? reason.message.includes('authenticate within 300s') : reason.name === 'AbortError') && exited &&
          (cut === 'before' ? requests === 0 : cut === 'during' ? requests === 1 : requests <= 1) && sentBy(run.entries(), 'session/prompt').length === 0,
        json({ reason: String(reason), exited, requests }))
    } finally {
      if (cut === 'deadline') jest.useRealTimers()
      await run.client.close()
    }
  }

  t.section('Account errors: recognised, shown with agy’s words, never retried')
  {
    const run = await startOnStandIn(road, 'suspended-text', 'suspended-text,turn')
    const opened = await run.client.newSession()
    const end = await run.client.prompt(opened.sessionId, user('hello'))
    const record = join(process.env.MERCURY_CONFIG_DIR ?? '', 'antigravity', 'suspension.json')
    t.check(
      'the suspension text ends the turn as a failure with agy’s words, and the run records it (0600) for every process',
      end.stopReason === 'end_turn' &&
        json(end.failure) === json({ kind: 'suspended', text: SUSPENSION_WORDS }) &&
        agySuspension()?.text === SUSPENSION_WORDS &&
        (process.platform === 'win32' || (statSync(record).mode & 0o777) === 0o600),
      json({ end, held: agySuspension() }),
    )
    const again = await run.client.prompt(opened.sessionId, user('hello again'))
    const reopened = await rejected(run.client.newSession())
    t.check(
      'after it, no further prompt and no new session reach agy',
      again.failure?.kind === 'suspended' &&
        again.stopReason === null &&
        reopened instanceof AgyFailureError &&
        reopened.failure.kind === 'suspended' &&
        sentBy(run.entries(), 'session/prompt').length === 1 &&
        sentBy(run.entries(), 'session/new').length === 1,
      json({ again, reopened: String(reopened), prompts: sentBy(run.entries(), 'session/prompt').length }),
    )
    await run.client.close()
    const restartLog = road.nextLog('suspended-restart')
    process.env.STANDIN_AGY_LOG = restartLog
    const restart = await rejected(startAgy({ path: agyIn(road.binDir), cwd: road.workspace, mcpServers: [], onUpdate: () => {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }))
    t.check(
      'agy is not started again in the same run',
      restart instanceof AgyFailureError && restart.failure.kind === 'suspended' && readStandInLog(restartLog).length === 0,
      String(restart),
    )
    liftAgySuspension()
    t.check('lifting the record (what a new start does) clears the state', agySuspension() === null)

    const rpc = await startOnStandIn(road, 'suspended-rpc', 'suspended-rpc')
    const rpcSession = await rpc.client.newSession()
    const rpcEnd = await rpc.client.prompt(rpcSession.sessionId, user('hello'))
    t.check(
      'a JSON-RPC error with 403 and TOS_VIOLATION is the same suspension',
      rpcEnd.failure?.kind === 'suspended' && rpcEnd.failure.text === 'Permission denied (code 403): TOS_VIOLATION' && agySuspension() !== null,
      json(rpcEnd),
    )
    await rpc.client.close()
    liftAgySuspension()

    const cases: Array<[string, string, (end: Awaited<ReturnType<typeof run.client.prompt>>) => boolean]> = [
      ['forbidden-text', 'another 403 is shown as it came, not as a suspension', end => end.failure?.kind === 'forbidden' && end.failure.text === 'API error: The caller does not have permission (code 403)'],
      ['quota-refusal', 'Usage Limit Reached with refusal is quota', end => end.stopReason === 'refusal' && end.failure?.kind === 'quota' && end.failure.text === 'Usage Limit Reached'],
      ['signed-out-prompt', '-32000 on a prompt is not signed in', end => end.failure?.kind === 'not-signed-in' && end.failure.text === 'Authentication required'],
      ['error-text', 'any other ⚠ line is an error of agy’s', end => end.failure?.kind === 'agy-error' && end.failure.text === 'The model returned an empty response'],
    ]
    for (const [scenario, label, holds] of cases) {
      const one = await startOnStandIn(road, scenario, scenario)
      const sid = (await one.client.newSession()).sessionId
      const end = await one.client.prompt(sid, user('hello'))
      const sent = sentBy(one.entries()).map(e => e.msg?.method)
      t.check(`${label}; one prompt, no retry, no authenticate`, holds(end) && json(sent) === json(['initialize', 'session/new', 'session/prompt']) && agySuspension() === null, json({ end, sent }))
      await one.client.close()
    }

    const quota = await startOnStandIn(road, 'quota-text', 'quota-text,turn')
    const qSession = await quota.client.newSession()
    const qEnd = await quota.client.prompt(qSession.sessionId, user('hello'))
    const qNext = await quota.client.prompt(qSession.sessionId, user('later'))
    t.check(
      'the quota line is shown with the reset as agy states it; nothing is retried and the session stays on agy',
      json(qEnd.failure) === json({ kind: 'quota', text: QUOTA_WORDS, resetsIn: '4h33m33s' }) &&
        qNext.stopReason === 'end_turn' &&
        qNext.failure === null &&
        sentBy(quota.entries(), 'session/prompt').length === 2 &&
        sentBy(quota.entries(), 'session/new').length === 1,
      json({ qEnd, qNext }),
    )
    await quota.client.close()

    t.check(
      'a reply that only mentions TOS_VIOLATION, a passing ⚠ notice the turn went on from, and a plain refusal are not failures',
      classifyAgyText('The docs list TOS_VIOLATION as an error code.', 'end_turn') === null &&
        classifyAgyText('⚠ API error (attempt 1): RESOURCE_EXHAUSTED (code 429)\nRetried; here is the answer.', 'end_turn') === null &&
        classifyAgyText('I will not help with that.', 'refusal') === null,
    )
    t.check(
      'Mercury’s own words before agy’s, one sentence for each class',
      agyFailureLine({ kind: 'suspended', text: SUSPENSION_WORDS }) === `Google has disabled Antigravity on this account; Mercury sends agy nothing more this run — ${SUSPENSION_WORDS}` &&
        agyFailureLine({ kind: 'forbidden', text: 'x' }) === "Google refused agy's request (403) — x" &&
        agyFailureLine({ kind: 'quota', text: QUOTA_WORDS, resetsIn: '4h33m33s' }) === `agy's quota is used up; it resets in 4h33m33s — ${QUOTA_WORDS}` &&
        agyFailureLine({ kind: 'not-signed-in', text: 'Authentication required' }) === "agy is not signed in: in Logins choose Google Gemini → Google's agy, or run agy once in a terminal — Authentication required" &&
        agyFailureLine({ kind: 'agy-error', text: 'x' }) === 'agy reported an error — x',
      agyFailureLine({ kind: 'quota', text: QUOTA_WORDS, resetsIn: '4h33m33s' }),
    )
  }

  t.section('Permission asks at the client: the door answers with option ids; a path deny rule refuses unasked')
  {
    let rules: string[] = []
    const shown: string[] = []
    const door: AskAnswer = async (req: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
      const verdict = agyPermissionVerdict(req, road.workspace, () => rulesContext(rules))
      if ('answer' in verdict) return verdict.answer
      shown.push(verdict.ask.title)
      return verdict.ask.choose('allow-once')
    }
    const allow = await startOnStandIn(road, 'door-allow', 'ask', {}, door)
    await allow.client.prompt((await allow.client.newSession()).sessionId, user('edit hello'))
    t.check(
      'an ask with no rule against it is shown and the chosen option id reaches agy',
      json(shown) === json(['Edit hello.txt']) && json(metaOf(allow.entries(), 'ask-answer')[0]?.outcome) === json({ outcome: 'selected', optionId: 'allow-once' }),
      json({ shown, answer: metaOf(allow.entries(), 'ask-answer')[0] }),
    )
    await allow.client.close()
    rules = ['Edit(hello.txt)']
    const ruled = await startOnStandIn(road, 'door-rule', 'ask', {}, door)
    await ruled.client.prompt((await ruled.client.newSession()).sessionId, user('edit hello'))
    t.check(
      'a path deny rule answers agy’s own deny option and nothing is shown',
      shown.length === 1 && json(metaOf(ruled.entries(), 'ask-answer')[0]?.outcome) === json({ outcome: 'selected', optionId: 'reject-once' }),
      json({ shown, answer: metaOf(ruled.entries(), 'ask-answer')[0] }),
    )
    await ruled.client.close()
  }

  t.section('A cancel: session/cancel, the open ask answered cancelled, the next prompt on the same session')
  {
    const hold: AskAnswer = (_req, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ outcome: { outcome: 'selected', optionId: 'allow-once' } }), { once: true }))
    const run = await startOnStandIn(road, 'cancel', 'hold,turn', {}, hold)
    const sid = (await run.client.newSession()).sessionId
    const turn = run.client.prompt(sid, user('slow'))
    await until(() => run.asks.length === 1)
    await run.client.cancel(sid)
    const end = await turn
    await until(() => metaOf(run.entries(), 'ask-answer').length === 1)
    const next = await run.client.prompt(sid, user('again'))
    t.check(
      'cancel sends session/cancel; the open ask is answered cancelled whatever the card was doing; the turn ends cancelled',
      sentBy(run.entries(), 'session/cancel').length === 1 &&
        json(metaOf(run.entries(), 'ask-answer')[0]?.outcome) === json({ outcome: 'cancelled' }) &&
        end.stopReason === 'cancelled' &&
        end.failure === null,
      json({ end, answer: metaOf(run.entries(), 'ask-answer') }),
    )
    t.check('the next prompt works on the same session', next.stopReason === 'end_turn' && sentBy(run.entries(), 'session/new').length === 1, json(next))
    await run.client.close()
  }

  t.section('Model and effort: the values agy advertises, set with session/set_config_option')
  {
    const run = await startOnStandIn(road, 'config', 'turn')
    const opened = await run.client.newSession()
    const model = await run.client.setConfig(opened.sessionId, 'model', 'gemini-standin-flash')
    const effort = await run.client.setConfig(opened.sessionId, 'thought_level', 'high')
    const sent = sentBy(run.entries(), 'session/set_config_option').map(e => e.msg?.params)
    t.check(
      'a model and a thinking level go as session/set_config_option and agy’s answer is the new state',
      model.model === 'gemini-standin-flash' &&
        effort.thoughtLevel === 'high' &&
        json(sent) === json([
          { sessionId: opened.sessionId, configId: 'model', value: 'gemini-standin-flash' },
          { sessionId: opened.sessionId, configId: 'thought_level', value: 'high' },
        ]),
      json({ model, effort, sent }),
    )
    const wrong = await rejected(run.client.setConfig(opened.sessionId, 'model', 'not-advertised'))
    t.check('a value agy does not advertise is refused by agy, shown as its error', wrong instanceof AgyFailureError && wrong.failure.kind === 'agy-error', String(wrong))
    await run.client.close()
  }

  t.section('Resume: a saved agy session reopens by its id, without replaying history; load replays it')
  {
    const first = await startOnStandIn(road, 'resume-first', 'turn')
    const sid = (await first.client.newSession()).sessionId
    await first.client.prompt(sid, user('remember the word teal'))
    await first.client.close()

    const second = await startOnStandIn(road, 'resume-second', 'turn')
    const resumed = await second.client.resumeSession(sid)
    const replayed = second.updates.length
    const end = await second.client.prompt(sid, user('what was the word'))
    t.check(
      'session/resume reopens the id with nothing replayed, and the next prompt runs on it',
      second.client.canResume &&
        resumed.sessionId === sid &&
        replayed === 0 &&
        json(sentBy(second.entries(), 'session/resume')[0]?.msg?.params) === json({ sessionId: sid, cwd: road.workspace, mcpServers: [] }) &&
        sentBy(second.entries(), 'session/new').length === 0 &&
        end.stopReason === 'end_turn',
      json({ resumed, replayed, end }),
    )
    await second.client.close()

    const third = await startOnStandIn(road, 'resume-load', 'turn')
    await third.client.loadSession(sid)
    const kinds = third.updates.map(u => u.update.sessionUpdate)
    t.check(
      'session/load replays the saved turns as agy sends them',
      third.client.canLoad && kinds[0] === 'user_message_chunk' && kinds.includes('agent_message_chunk') && third.updates.every(u => u.sessionId === sid),
      json(kinds),
    )
    await third.client.close()
  }

  t.section('An update of the binary: agy replaces itself during a turn; the turn finishes; the next start reads the new version')
  {
    const shim = installStandIn(road.binDir, '1.5.23', road.node)
    process.env.STANDIN_AGY_TURN_MS = '600'
    const run = await startOnStandIn(road, 'update-turn', 'turn')
    delete process.env.STANDIN_AGY_TURN_MS
    const sid = (await run.client.newSession()).sessionId
    const turn = run.client.prompt(sid, user('long turn'))
    const updateLog = road.nextLog('update')
    process.env.STANDIN_AGY_LOG = updateLog
    const updated = await runAgyUpdate(shim)
    const end = await turn
    const found = await findAgy()
    await run.client.close()
    const next = await startOnStandIn(road, 'update-next', 'turn')
    t.check(
      'the user’s update runs agy update once; the file on PATH is replaced while the turn runs, and the turn ends end_turn',
      updated.ok && updated.output === 'Updated agy from 1.5.23 to 1.5.24' && metaOf(readStandInLog(updateLog), 'update').length === 1 && shimVersion(shim) === '1.5.24' && end.stopReason === 'end_turn',
      json({ updated, end, shim: shimVersion(shim) }),
    )
    t.check('the row’s version and the next session’s initialize both read 1.5.24', found?.version === '1.5.24' && next.client.agent.version === '1.5.24', json({ found, agent: next.client.agent }))
    const envs = [...run.entries(), ...next.entries(), ...readStandInLog(updateLog)].filter(e => e.event === 'started').flatMap(e => e.env ?? [])
    t.check('AGY_CLI_DISABLE_AUTO_UPDATE is never set', !envs.includes('AGY_CLI_DISABLE_AUTO_UPDATE'))
    await next.client.close()
    installStandIn(road.binDir, '1.5.25', road.node)
  }
}
