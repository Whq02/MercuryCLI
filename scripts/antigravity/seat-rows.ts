import { existsSync, rmSync } from 'node:fs'
import React from 'react'
import { waitUntil } from '../engine-durability/harness.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'
import { KEY, mountOffscreen, settle, type Mounted } from '../lib/settingsPopupHarness.ts'
import { App } from '../../src/boot/App.tsx'
import { setCwdState } from '../../src/boot/process-state/processState.ts'
import crew from '../../src/commands/crew/index.ts'
import * as bridge from '../../src/crew/crewmates/seatBridge.ts'
import { capabilityStateOf } from '../../src/crew/crewmates/capabilities.ts'
import { agyInstallCommand } from '../../src/integrations/antigravity/agyBinary.ts'
import { agyFailureLine, agySuspension, liftAgySuspension } from '../../src/integrations/antigravity/agyFailures.ts'
import { permissionRuleValueFromString } from '../../src/permissions/rules/permissionRuleParser.ts'
import { applyPermissionRulesToPermissionContext } from '../../src/permissions/rules/permissionDoor.ts'
import { createFileStateCacheWithSizeLimit, READ_FILE_STATE_CACHE_SIZE } from '../../src/platform/files/fileStateCache.ts'
import { enableConfigs } from '../../src/platform/settings/config.ts'
import { useAppStateStore } from '../../src/screen/app-state/AppState.tsx'
import { getDefaultAppState } from '../../src/screen/app-state/AppStateStore.ts'
import { useChatAsks, useChatAsksCard } from '../../src/screen/chat/useChatAsks.tsx'
import { KeybindingSetup } from '../../src/screen/keys/KeybindingProviderSetup.tsx'
import { getEmptyToolPermissionContext, type ToolPermissionContext } from '../../src/tools/kit/tool.ts'
import { getAllBaseTools } from '../../src/tools/kit/toolList.ts'
import { agyDefaultDir, agyIn, installStandIn, metaOf, readStandInLog, sentBy, type Road } from './standIn.ts'

type LocalJSXCommandContext = import('../../src/commands/catalogue/command.ts').LocalJSXCommandContext
type SeatTurnSettlement = import('../../src/crew/crewmates/seatBridge.ts').SeatTurnSettlement

const json = (value: unknown): string => JSON.stringify(value)
const until = (pred: () => boolean, ms = 5000): Promise<boolean> => waitUntil(pred, { tries: Math.ceil(ms / 25), everyMs: 25 })

function permissionContext(deny: string[] = []): ToolPermissionContext {
  return applyPermissionRulesToPermissionContext(
    { ...getEmptyToolPermissionContext(), mode: 'default' },
    deny.map(raw => ({ source: 'session' as const, ruleBehavior: 'deny' as const, ruleValue: permissionRuleValueFromString(raw) })),
  )
}

function commandContext(getCtx: () => ToolPermissionContext): LocalJSXCommandContext {
  return {
    options: {
      commands: [],
      debug: false,
      verbose: false,
      engineModel: 'claude-sonnet-4-6',
      tools: getAllBaseTools(),
      mcpClients: [],
      isNonInteractiveSession: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
      theme: 'dark',
    },
    startTurn: () => {
      throw new Error('no turn loop in crew command context')
    },
    abortController: new AbortController(),
    readFileState: createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE),
    getAppState: () => ({ ...getDefaultAppState(), toolPermissionContext: getCtx() }),
    setAppState: () => {},
    messages: [],
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    setMessages: () => {},
    onChangeAPIKey: () => {},
  }
}

async function mountCards(): Promise<{ view: Mounted; screen: () => string }> {
  const h = React.createElement
  function CardHost(): React.ReactNode {
    const store = useAppStateStore()
    const asks = useChatAsks({ setAppState: updater => store.setState(updater), addNotification: () => {} })
    const card = useChatAsksCard({
      focusedInputDialog: asks.toolUseConfirmQueue.length + asks.externalSeatAsks.length > 0 ? 'tool-permission' : undefined,
      repinToBottom: () => {},
      toolUseConfirmQueue: asks.toolUseConfirmQueue,
      externalSeatAsks: asks.externalSeatAsks,
      resolvedConsentCount: asks.resolvedConsentCount,
      resolveHeadPermission: asks.resolveHeadPermission,
      chatSurfaceCovered: false,
      verbose: false,
    })
    return h(React.Fragment, null, card.permissionOverlay)
  }
  const view = await mountOffscreen(
    h(App, { initialState: getDefaultAppState(), getFpsMetrics: () => undefined, children: h(KeybindingSetup, null, h(CardHost)) }),
    110,
    28,
  )
  await settle(150)
  return { view, screen: () => view.lines().join('\n') }
}

export async function seatRows(road: Road): Promise<void> {
  const { t } = road
  pinRecorderTerminal()
  process.env.MERCURY_FULLSCREEN = '1'
  process.env.MERCURY_REDUCED_MOTION = '1'
  process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  enableConfigs()
  setCwdState(road.workspace)
  const { call } = await crew.load()
  let rules: string[] = []
  const ctx = commandContext(() => permissionContext(rules))
  const text = async (args: string): Promise<string> => {
    const res = await call(args, ctx)
    return res.type === 'text' ? res.value : ''
  }
  for (const shim of [agyIn(road.binDir), agyIn(agyDefaultDir(road.home))]) {
    if (existsSync(shim)) rmSync(shim)
  }
  bridge._resetSeatBridgeForTesting()

  t.section('The seat: /crew attach antigravity, /crew send, /crew cancel')
  {
    const refused = await text('attach antigravity')
    t.check(
      'with no agy installed, /crew attach antigravity says so, gives Google’s install command and attaches nothing',
      refused === `· attach refused — Google's agy is not installed. Google's install command: ${agyInstallCommand()}` &&
        bridge.listAttachedSeats().length === 0,
      refused,
    )

    installStandIn(road.binDir, '1.5.25', road.node)
    const log = road.nextLog('seat')
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = 'turn,hold,turn'
    const attached = await text('attach antigravity')
    const seat = bridge.listAttachedSeats().find(s => s.adapterKind === 'antigravity')
    const acp = metaOf(readStandInLog(log), 'started').find(e => e.argv?.[0] === 'acp')
    const init = sentBy(readStandInLog(log), 'initialize')[0]?.msg?.params
    t.check(
      '/crew attach antigravity attaches the user’s agy as a seat over ACP, named by what agy reports',
      seat !== undefined &&
        attached.startsWith(`· attached Google's agy — seat ${seat.seatId} · agent ${seat.agentId} · acp@1 · Antigravity ACP Server/1.5.25`) &&
        attached.includes("Google's agy runs its own tools and permissions"),
      attached,
    )
    t.check(
      'the seat runs agy acp alone (no tools lent) and names Mercury honestly',
      json(acp?.argv) === json(['acp']) && json(init?.clientInfo) === json({ name: 'mercury', title: 'Mercury', version: road.version }),
      json({ argv: acp?.argv, clientInfo: init?.clientInfo }),
    )
    if (seat === undefined) return
    t.check(
      'the seat declares start-turn, cancel-turn and resume as agy states them',
      capabilityStateOf(seat.seatId, 'start-turn').state === 'supported' &&
        capabilityStateOf(seat.seatId, 'cancel-turn').state === 'supported' &&
        capabilityStateOf(seat.seatId, 'resume-session').state === 'supported',
    )

    const settled: SeatTurnSettlement[] = []
    const unsub = bridge.onSeatTurnSettled(seat.seatId, s => settled.push(s))
    const sent = await text(`send ${seat.seatId} Make hello.txt say hello agy`)
    await until(() => settled.length === 1)
    const seats = await text('seats')
    t.check(
      '/crew send delivers the prompt; the turn settles end_turn and /crew seats shows agy’s reply',
      sent.startsWith(`· dispatched to Google's agy (${seat.seatId})`) &&
        settled[0]?.status === 'completed' &&
        settled[0]?.stopReason === 'end_turn' &&
        seats.includes('reply: Stand-in agy did: Make hello.txt say hello agy'),
      json({ sent, settled, seats: seats.slice(0, 400) }),
    )
    t.check(
      'the prompt agy received is the user’s words alone',
      json(sentBy(readStandInLog(log), 'session/prompt')[0]?.msg?.params?.prompt) === json([{ type: 'text', text: 'Make hello.txt say hello agy' }]),
      json(sentBy(readStandInLog(log), 'session/prompt')[0]?.msg?.params),
    )

    const cards = await mountCards()
    try {
      await text(`send ${seat.seatId} take the slow step`)
      const asked = await until(() => cards.screen().includes('Run the slow step'))
      t.check('agy’s permission ask opens Mercury’s card, naming agy', asked && cards.screen().includes("Google's agy (antigravity)"), cards.screen().slice(0, 600))
      const cancelled = await text(`cancel ${seat.seatId}`)
      await until(() => settled.length === 2)
      const gone = await until(() => !cards.screen().includes('Run the slow step'))
      const entries = readStandInLog(log)
      const reply = entries.find(e => e.dir === 'in' && e.msg?.method === undefined && e.msg?.result !== undefined && 'outcome' in e.msg.result)?.msg?.result
      t.check(
        '/crew cancel sends session/cancel, answers the open ask cancelled, withdraws the card, and the turn settles cancelled',
        cancelled === `· cancel accepted by ${seat.seatId} (acp:session/cancel)` &&
          sentBy(entries, 'session/cancel').length === 1 &&
          json(reply) === json({ outcome: { outcome: 'cancelled' } }) &&
          gone &&
          settled[1]?.status === 'cancelled' &&
          settled[1]?.stopReason === 'cancelled',
        json({ cancelled, reply, gone, settled: settled[1], cancels: sentBy(entries, 'session/cancel').length }),
      )
      await text(`send ${seat.seatId} once more`)
      await until(() => settled.length === 3)
      t.check(
        'the next prompt works on the same agy session',
        settled[2]?.status === 'completed' && sentBy(readStandInLog(log), 'session/new').length === 1,
        json({ settled: settled[2], news: sentBy(readStandInLog(log), 'session/new').length }),
      )
    } finally {
      cards.view.unmount()
    }
    unsub()
    const pid = acp?.pid
    await text(`detach ${seat.seatId}`)
    let alive = true
    await until(() => {
      try {
        process.kill(pid ?? 0, 0)
        return false
      } catch {
        alive = false
        return true
      }
    })
    t.check('/crew detach stops the agy process', !alive, `pid ${String(pid)}`)
  }

  t.section('The seat’s model and thinking level: agy’s own options, chosen from what agy advertises')
  {
    const attachWith = async (label: string, words: string, scenario = 'turn') => {
      const log = road.nextLog(label)
      process.env.STANDIN_AGY_LOG = log
      process.env.STANDIN_AGY_SCENARIO = scenario
      const line = await text(`attach antigravity${words}`)
      const seat = bridge.listAttachedSeats().find(s => s.adapterKind === 'antigravity')
      const entries = () => readStandInLog(log)
      const sets = () => sentBy(entries(), 'session/set_config_option').map(e => e.msg?.params)
      return { line, seat, entries, sets }
    }
    const head = (seatId: string, agentId: string) => `· attached Google's agy — seat ${seatId} · agent ${agentId} · acp@1 · Antigravity ACP Server/1.5.25`
    const firstLine = (line: string) => line.split('\n')[0]
    const stopped = async (entries: () => ReturnType<typeof readStandInLog>) => {
      const pid = metaOf(entries(), 'started').find(e => e.argv?.[0] === 'acp')?.pid
      return until(() => {
        try {
          process.kill(pid ?? 0, 0)
          return false
        } catch {
          return true
        }
      })
    }

    const plain = await attachWith('seat-plain', '')
    t.check(
      'with no words nothing is set: agy’s own default runs and the attach line names it as agy does',
      plain.seat !== undefined && firstLine(plain.line) === `${head(plain.seat.seatId, plain.seat.agentId)} · model Gemini Stand-in Pro · thinking Medium` && plain.sets().length === 0,
      json({ line: plain.line, sets: plain.sets() }),
    )
    if (plain.seat) await text(`detach ${plain.seat.seatId}`)

    const flash = await attachWith('seat-flash', ' flash')
    if (flash.seat) {
      const settled: SeatTurnSettlement[] = []
      const unsub = bridge.onSeatTurnSettled(flash.seat.seatId, s => settled.push(s))
      await text(`send ${flash.seat.seatId} hello on flash`)
      await until(() => settled.length === 1)
      unsub()
      const methods = sentBy(flash.entries()).map(e => e.msg?.method)
      t.check(
        'a short word unambiguous against the advertised models picks that one: one session/set_config_option before any prompt, and the line names it',
        firstLine(flash.line) === `${head(flash.seat.seatId, flash.seat.agentId)} · model Gemini Stand-in Flash · thinking Medium` &&
          json(flash.sets()) === json([{ sessionId: flash.seat.externalSessionId, configId: 'model', value: 'gemini-standin-flash' }]) &&
          methods.indexOf('session/set_config_option') < methods.indexOf('session/prompt') &&
          settled[0]?.status === 'completed',
        json({ line: flash.line, sets: flash.sets(), methods }),
      )
      await text(`detach ${flash.seat.seatId}`)
    } else {
      t.check('a short word unambiguous against the advertised models picks that one', false, flash.line)
    }

    const both = await attachWith('seat-flash-high', ' flash high')
    t.check(
      'a model and a thinking level: both set from agy’s values, and the line names both',
      both.seat !== undefined &&
        firstLine(both.line) === `${head(both.seat.seatId, both.seat.agentId)} · model Gemini Stand-in Flash · thinking High` &&
        json(both.sets().map(p => [p?.configId, p?.value])) === json([['model', 'gemini-standin-flash'], ['thought_level', 'high']]),
      json({ line: both.line, sets: both.sets() }),
    )
    if (both.seat) await text(`detach ${both.seat.seatId}`)

    const refusals: Array<[string, string, string]> = [
      ['seat-unknown', ' neon', "· attach refused — agy offers no model matching 'neon'; it offers: gemini-standin-pro, gemini-standin-flash"],
      ['seat-ambiguous', ' gemini', "· attach refused — 'gemini' matches more than one model agy offers: gemini-standin-pro, gemini-standin-flash"],
      ['seat-level', ' flash ultra', "· attach refused — agy offers no thinking level matching 'ultra'; it offers: low, medium, high, extra, max"],
    ]
    for (const [label, words, expected] of refusals) {
      const refused = await attachWith(label, words)
      t.check(
        `/crew attach antigravity${words} is refused with what agy offers; nothing is set, no prompt goes, no seat stays and agy is stopped`,
        refused.line === expected &&
          refused.seat === undefined &&
          refused.sets().length === 0 &&
          sentBy(refused.entries(), 'session/prompt').length === 0 &&
          (await stopped(refused.entries)),
        json({ line: refused.line, sets: refused.sets() }),
      )
    }

    const signedOut = await attachWith('seat-signed-out', ' flash', 'sign-in')
    t.check(
      'a signed-out agy refuses the attach with the not-signed-in line; Mercury sends no authenticate',
      signedOut.line === "· attach refused — agy is not signed in: in Logins choose Google Gemini → Google's agy, or run agy once in a terminal — Authentication required" &&
        signedOut.seat === undefined &&
        sentBy(signedOut.entries(), 'authenticate').length === 0 &&
        (await stopped(signedOut.entries)),
      signedOut.line,
    )
  }

  {
    const log = road.nextLog('seat-ignores-cancel')
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = 'hold,ignore-cancel'
    await text('attach antigravity')
    const seat = bridge.listAttachedSeats().find(s => s.adapterKind === 'antigravity')!
    const settled: SeatTurnSettlement[] = []
    const unsub = bridge.onSeatTurnSettled(seat.seatId, s => settled.push(s))
    try {
      await text(`send ${seat.seatId} hold`)
      await until(() => sentBy(readStandInLog(log), 'session/prompt').length === 1)
      await text(`cancel ${seat.seatId}`)
      const done = await until(() => settled.length > 0, 6000)
      const pid = metaOf(readStandInLog(log), 'started').find(e => e.argv?.[0] === 'acp')!.pid
      let alive = true
      try { process.kill(pid, 0) } catch { alive = false }
      t.check('a seat that ignores session/cancel is reaped after the grace and reports one cancelled turn',
        done && !alive && settled.length === 1 && settled[0]?.status === 'cancelled' && sentBy(readStandInLog(log), 'session/cancel').length === 1,
        json({ done, alive, settled }))
    } finally {
      unsub()
      await text(`detach ${seat.seatId}`)
    }
  }

  t.section('The seat’s permission door: allow and deny reach agy as option ids; a path deny rule refuses with no card')
  {
    const cards = await mountCards()
    try {
      const runAsk = async (label: string, act: () => Promise<void>): Promise<{ outcome: unknown; carded: boolean }> => {
        const log = road.nextLog(label)
        process.env.STANDIN_AGY_LOG = log
        process.env.STANDIN_AGY_SCENARIO = 'ask'
        await text('attach antigravity')
        const seat = bridge.listAttachedSeats().find(s => s.adapterKind === 'antigravity')!
        const settled: SeatTurnSettlement[] = []
        const unsub = bridge.onSeatTurnSettled(seat.seatId, s => settled.push(s))
        let carded = false
        const unsubAsks = bridge.subscribeExternalSeatAsks(() => {
          if (bridge.listExternalSeatAsks().length > 0) carded = true
        })
        await text(`send ${seat.seatId} edit hello`)
        await act()
        await until(() => settled.length === 1)
        unsub()
        unsubAsks()
        await text(`detach ${seat.seatId}`)
        return { outcome: metaOf(readStandInLog(log), 'ask-answer')[0]?.outcome, carded }
      }
      const allowed = await runAsk('seat-allow', async () => {
        await until(() => cards.screen().includes('Edit hello.txt'))
        await settle(150)
        cards.view.push(KEY.enter)
      })
      t.check('Enter on the card allows: agy receives its allow option id', json(allowed.outcome) === json({ outcome: 'selected', optionId: 'allow-once' }), json(allowed))
      const denied = await runAsk('seat-deny', async () => {
        await until(() => cards.screen().includes('Edit hello.txt'))
        await settle(150)
        cards.view.push(KEY.down)
        await settle(80)
        cards.view.push(KEY.enter)
      })
      t.check('Down and Enter on the card denies: agy receives its deny option id', json(denied.outcome) === json({ outcome: 'selected', optionId: 'reject-once' }), json(denied))
      rules = ['Edit(hello.txt)']
      const ruled = await runAsk('seat-rule', async () => {})
      rules = []
      t.check(
        'a path deny rule on the file refuses agy’s ask with its deny option and shows no card',
        json(ruled.outcome) === json({ outcome: 'selected', optionId: 'reject-once' }) && !ruled.carded,
        json(ruled),
      )
    } finally {
      cards.view.unmount()
    }
  }

  t.section('The seat on a suspended account: the turn fails, nothing more is sent')
  {
    const log = road.nextLog('seat-suspended')
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = 'suspended-text,turn'
    await text('attach antigravity')
    const seat = bridge.listAttachedSeats().find(s => s.adapterKind === 'antigravity')!
    const settled: SeatTurnSettlement[] = []
    const unsub = bridge.onSeatTurnSettled(seat.seatId, s => settled.push(s))
    await text(`send ${seat.seatId} hello`)
    await until(() => settled.length === 1)
    const words = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.'
    const line = agyFailureLine({ kind: 'suspended', text: words })
    t.check(
      'agy’s suspension text ends the turn as failed with Mercury’s line and agy’s words as they came',
      settled[0]?.status === 'failed' && settled[0]?.reason === line && agySuspension()?.text === words,
      json(settled[0]),
    )
    const again = await text(`send ${seat.seatId} hello again`)
    t.check(
      'a later /crew send is refused before anything reaches agy',
      again.includes(line) && sentBy(readStandInLog(log), 'session/prompt').length === 1 && sentBy(readStandInLog(log), 'session/new').length === 1,
      json({ again, prompts: sentBy(readStandInLog(log), 'session/prompt').length }),
    )
    unsub()
    await text(`detach ${seat.seatId}`)
    const reattach = await text('attach antigravity')
    t.check(
      'a new attach in the same run is refused without running agy at all',
      reattach === `· attach refused — ${line}` && metaOf(readStandInLog(log), 'started').length === 2,
      json({ reattach, runs: metaOf(readStandInLog(log), 'started').map(e => e.argv) }),
    )
    liftAgySuspension()
  }
}
