import { mock } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mountOffscreen, pinScratchHome, pinSourceRef, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

pinSourceRef()

type ProofRpcRequest = { op: string; action?: string; prompt?: string; targetSessionId?: string; clientMessageId?: string }
type ProofHooks = { controlRpc: (request: ProofRpcRequest) => Promise<Record<string, unknown>> }
const hooks: ProofHooks = { controlRpc: async () => ({ ok: true, outcome: 'applied' }) }
const HOME = pinScratchHome('enter-draws-the-spinner')
for (const name of ['TYPESAFE_API_KEY', 'MERCURY_HOME', 'MERCURY_SEATS', 'MERCURY_CRITTER', 'MERCURY_EFFORT_LEVEL']) delete process.env[name]
process.env.MERCURY_TMPDIR = join(HOME, 'tmp')
process.env.MERCURY_DAEMON_DIR = join(HOME, 'daemon')
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.MERCURY_JEV_BASE = 'http://127.0.0.1:9'
process.env.MERCURY_FULLSCREEN = '1'
process.env.MERCURY_HELM_HOME = '1'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_REDUCED_MOTION = '1'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_BOOT_PREFLIGHT = '0'
process.env.BROWSER = '/usr/bin/true'
const WORK = join(HOME, 'work')
mkdirSync(process.env.MERCURY_TMPDIR, { recursive: true })
mkdirSync(process.env.MERCURY_DAEMON_DIR, { recursive: true })
mkdirSync(WORK, { recursive: true })
process.chdir(WORK)

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${[detail, 'change: src/engine/connector/daemonConnector.ts, src/engine/connector/daemon/{live,sends,delivery,carrier}.ts, and src/screen/chat/{useChatStatus.tsx,useChatFocusedSeat.ts}'].filter(Boolean).join(' | ')}`}`)
}

const realEnsure = { ...(await import('../../src/daemon/switchboard/ensureDaemon.ts')) }
mock.module('../../src/daemon/switchboard/ensureDaemon.ts', () => ({ ...realEnsure, ensureOwnedDaemon: async () => true }))
const realControl = { ...(await import('../../src/daemon/control/controlSocket.ts')) }
mock.module('../../src/daemon/control/controlSocket.ts', () => ({ ...realControl, daemonControlRpc: (request: ProofRpcRequest) => hooks.controlRpc(request) }))
const React = await import('react')
const h = React.createElement
const { App } = await import('../../src/boot/App.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { SurfaceRouter } = await import('../../src/screen/routes/SurfaceRouter.tsx')
const { Chat } = await import('../../src/screen/chat/Chat.tsx')
const route = await import('../../src/screen/routes/surfaceRoute.ts')
const { resetChromeModeLatchForTests, layoutChromeLive } = await import('../../src/screen/fullscreen-layout/useLayoutTier.ts')
const { resetOverlayStackForTests } = await import('../../src/screen/overlays/overlayStack.ts')
const { enableConfigs, saveGlobalConfig, saveCurrentProjectConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
saveCurrentProjectConfig(config => ({ ...config, hasCompletedProjectOnboarding: true, hasTrustDialogAccepted: true }))
saveGlobalConfig(config => ({ ...config, prStatusFooterEnabled: false, hasCompletedOnboarding: true, theme: 'dark' }))
const pending = await import('../../src/screen/composer/input-core/pending-input.ts')
const { getCommands } = await import('../../src/commands/catalogue/commands.ts')
const { getProjectDir } = await import('../../src/sessions/transcripts/paths.ts')
const { sessionFactsPath, publishSessionTail } = await import('../../src/engine/connector/seatProjections.ts')
const { daemonStatePath } = realControl
const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
const { getFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { focusResumedSession } = await import('../../src/daemon/switchboard/hopIntoSession.ts')
const { SESSION_VERBS } = await import('../../src/daemon/runner-wire/sessionVerbs.ts')
type SessionLiveV1 = import('../../src/engine/connector/seatLive.ts').SessionLiveV1
type SendReceiptV1 = import('../../src/engine/connector/types.ts').SendReceiptV1
type SendWordsFn = (words: string, opts?: { metaFrom?: { command: string } }) => Promise<SendReceiptV1>
type Focused = ReturnType<typeof getFocusedSessionConnector> & {
  live: () => SessionLiveV1
  status: () => { interrupting?: boolean; quietMs: number | null; stuck: boolean; watchdogMs: number | null }
  sendingSinceMs?: () => number | null
  sendWords: SendWordsFn
}
const focused = (): Focused => getFocusedSessionConnector() as Focused
const commands = await getCommands(WORK)
const project = getProjectDir(WORK)
mkdirSync(project, { recursive: true })
const STATUS_ROW = /[✶✸✹✺✷✻·●✢✳✽]\s+([^…]+)…\s*(?:·\s+\d+s|\((?:\d+s|↓))/
const CLOCK_SEC = /(?:\(|·\s+)(\d+)s\b/
const workingRowOf = (m: Mounted): string => m.lines().find(line => STATUS_ROW.test(line) && !line.includes('Mercury')) ?? ''
const verbOf = (row: string): string | null => STATUS_ROW.exec(row)?.[1]?.trim() ?? null
const secondsOf = (row: string): number | null => {
  const m = CLOCK_SEC.exec(row)
  return m === null ? null : Number(m[1])
}
const SEND = SESSION_VERBS.sendWords.daemon.op
const CONTROL = SESSION_VERBS.sessionControl.daemon.op

const writeDaemonState = (pid: number): void => {
  writeFileSync(
    daemonStatePath(),
    JSON.stringify({ pid, version: '1.0.0', origin: 'transient', startedAt: Date.now(), dir: process.env.MERCURY_DAEMON_DIR, controlSock: join(process.env.MERCURY_DAEMON_DIR!, 'control.sock') }),
  )
}

const seedSession = (
  sid: string,
  index: number,
  interruptedPromptAtMs?: number,
): {
  transcript: string
  appendUser: (uuid: string, text: string, atMs: number) => void
  facts: (atMs: number, busy: boolean, turnStartedAt?: number, streamIdleTimeoutMs?: number, turnOpenedAt?: number) => void
} => {
  const transcript = join(project, `${sid}.jsonl`)
  const u1 = `00000000-0000-4000-8000-00000000031${String(index).padStart(1, '0')}`.slice(0, 36)
  const a1 = `00000000-0000-4000-8000-00000000032${String(index).padStart(1, '0')}`.slice(0, 36)
  const u2 = `00000000-0000-4000-8000-00000000033${String(index).padStart(1, '0')}`.slice(0, 36)
  const transcriptRows: Array<Record<string, unknown>> = [
    { type: 'user', uuid: u1, parentUuid: null, sessionId: sid, cwd: WORK, timestamp: '2026-06-19T12:00:00.000Z', message: { role: 'user', content: 'saved conversation' } },
    { type: 'assistant', uuid: a1, parentUuid: u1, sessionId: sid, cwd: WORK, timestamp: '2026-06-19T12:00:01.000Z', message: { id: 'saved-reply', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text: 'saved answer' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ...(interruptedPromptAtMs !== undefined ? [{ type: 'user', uuid: u2, parentUuid: a1, sessionId: sid, cwd: WORK, timestamp: new Date(interruptedPromptAtMs).toISOString(), message: { role: 'user', content: 'interrupted prompt before any reply' } }] : []),
  ]
  writeFileSync(transcript, encodeSeedTranscript(transcriptRows, sid))
  const appendUser = (uuid: string, text: string, atMs: number): void => {
    const parentUuid = String(transcriptRows[transcriptRows.length - 1]!.uuid)
    transcriptRows.push({ type: 'user', uuid, parentUuid, sessionId: sid, cwd: WORK, timestamp: new Date(atMs).toISOString(), message: { role: 'user', content: text } })
    writeFileSync(transcript, encodeSeedTranscript(transcriptRows, sid))
  }
  const factsFile = sessionFactsPath(sid)
  mkdirSync(dirname(factsFile), { recursive: true })
  const facts = (atMs: number, busy: boolean, turnStartedAt?: number, streamIdleTimeoutMs?: number, turnOpenedAt?: number): void =>
    writeFileSync(
      factsFile,
      JSON.stringify({ schema: 1, sessionId: sid, atMs, model: { effective: 'claude-sonnet-5', setting: 'claude-sonnet-5' }, pendingModel: null, busy, ...(turnStartedAt !== undefined ? { turnStartedAt } : {}), ...(turnOpenedAt !== undefined ? { turnOpenedAt } : turnStartedAt !== undefined ? { turnOpenedAt: turnStartedAt } : {}), ...(streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs } : {}), queueReady: true, usage: noSessionConnector().usage(), identity: { firstPartyApi: false, consoleBilling: false, claudeAiBilling: false, accountEmail: null }, skills: [], mcp: [], workspace: { cwd: WORK, originalCwd: WORK, projectRoot: WORK }, queue: [] }),
    )
  writeFileSync(join(process.env.MERCURY_DAEMON_DIR!, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: { 'concourse-w1': { schema: 1, runnerId: 'concourse-w1', sessionId: sid, workspaceId: WORK, isolation: 'shared', modelKey: 'claude-sonnet-5', spawnedAt: Date.now() - 5_000, lastLiveAt: Date.now() - 1_000 } } }))
  return { transcript, appendUser, facts }
}

const sampleWindow = async (m: Mounted, durationMs: number, stepMs = 20): Promise<string[]> => {
  const rows: string[] = []
  const end = Date.now() + durationMs
  while (Date.now() < end) {
    rows.push(workingRowOf(m))
    await settle(stepMs)
  }
  rows.push(workingRowOf(m))
  return rows
}

const mountChat = (cols: number, rows: number): Promise<Mounted> => {
  releaseFocusedSessionConnector()
  route.initializeSurfaceRoute(route.ROOT_CHAT_ROUTE)
  resetChromeModeLatchForTests()
  resetOverlayStackForTests()
  layoutChromeLive(cols, rows)
  pending.edit('')
  pending.setMode('prompt')
  pending.setPastedContents({})
  return mountOffscreen(h(App, { initialState: getDefaultAppState(), getFpsMetrics: () => undefined } as never, h(SurfaceRouter, null, h(Chat, { commands, initialTools: [] }))), cols, rows)
}

for (const [index, [cols, rows]] of ([[80, 24], [120, 40]] as const).entries()) {
  const tag = `${cols}x${rows}`
  const sid = `00000000-0000-4000-8000-00000000030${index + 1}`
  writeDaemonState(process.pid)
  const { transcript, facts } = seedSession(sid, index + 1)
  facts(Date.now(), false)

  let answer!: (reply: Record<string, unknown>) => void
  let held = new Promise<Record<string, unknown>>(resolve => { answer = resolve })
  const holdNext = (): void => {
    held = new Promise<Record<string, unknown>>(resolve => { answer = resolve })
  }
  let interruptOutcome: 'applied' | 'noop' = 'applied'
  const sent: ProofRpcRequest[] = []
  const interrupts: ProofRpcRequest[] = []
  hooks.controlRpc = async request => {
    if (request.op === CONTROL && request.action === 'interrupt') {
      interrupts.push(request)
      return { ok: true, outcome: interruptOutcome }
    }
    if (request.op !== SEND) return { ok: true, outcome: 'applied', liveHop: true }
    sent.push(request)
    return held
  }

  const m = await mountChat(cols, rows)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    await waitFor(() => m.screen().includes('saved answer'), 5000)
    await settle(150)
    check(`${tag}: at rest no working row is drawn`, workingRowOf(m) === '' && focused().live().inFlight === false, `row ${JSON.stringify(workingRowOf(m))}`)

    const enterAt = Date.now()
    const first = focused().sendWords('the first line')
    const asked = await waitFor(() => sent.length === 1, 5000)
    const drawn = await waitFor(() => workingRowOf(m) !== '', 3000)
    const firstRow = workingRowOf(m)
    const firstVerb = verbOf(firstRow)
    check(`${tag}: the line is on its way and the session has not answered`, asked && focused().live().inFlight === false, `the send reached the control plane: ${asked}; inFlight ${focused().live().inFlight}`)
    check(`${tag}: the working row is drawn while the line is on its way`, drawn && firstVerb !== null, `row ${JSON.stringify(firstRow)}`)
    const initialSec = secondsOf(firstRow)
    check(`${tag}: its clock counts from the Enter`, drawn && (initialSec === null || initialSec <= 2), `row ${JSON.stringify(firstRow)}, ${Date.now() - enterAt} ms after the Enter`)
    const since = focused().sendingSinceMs?.() ?? null
    check(`${tag}: the connector says since when a line is on its way`, since !== null && since >= enterAt && since <= Date.now(), `sendingSinceMs ${since}, Enter at ${enterAt}`)
    await waitFor(() => (secondsOf(workingRowOf(m)) ?? -1) >= 1, 4000)
    const before = secondsOf(workingRowOf(m)) ?? -1

    answer({ ok: true })
    await first
    const gapRows = await sampleWindow(m, 160)
    const liveInGap = focused().live()
    const gapKept = gapRows.every(r => r !== '' && verbOf(r) === firstVerb)
    const gapClockKept = gapRows.every(r => {
      const sec = secondsOf(r)
      return sec !== null && sec >= before
    })
    check(
      `${tag}: between delivered and first facts the row never vanishes, its first verb stands, and live reads inFlight/thinking`,
      liveInGap.inFlight === true && liveInGap.phase === 'thinking' && (focused().sendingSinceMs?.() ?? null) === null && gapKept && gapClockKept,
      `live=${JSON.stringify(liveInGap)} firstVerb=${JSON.stringify(firstVerb)} before=${before}s gapRows=${JSON.stringify([...new Set(gapRows)])}`,
    )

    const daemonStart = Date.now()
    facts(daemonStart, true, daemonStart)
    const afterRows = await sampleWindow(m, 180)
    const afterRow = workingRowOf(m)
    const after = secondsOf(afterRow) ?? -1
    const afterKept = afterRows.every(r => r !== '' && verbOf(r) === firstVerb)
    const afterClockKept = afterRows.every(r => {
      const sec = secondsOf(r)
      return sec !== null && sec >= before
    })
    check(
      `${tag}: when daemon facts arrive with a later turnStartedAt the row stays mounted, the first verb stands, and the clock never steps back`,
      focused().live().inFlight && before >= 1 && after >= before && afterKept && afterClockKept,
      `firstVerb=${JSON.stringify(firstVerb)} before=${before}s after=${after}s rows=${JSON.stringify([...new Set(afterRows)])}`,
    )

    facts(Date.now() + 2, false)
    const settledIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 15_000)
    check(`${tag}: once the turn finishes the working row leaves`, settledIdle, `inFlight=${focused().live().inFlight} row=${JSON.stringify(workingRowOf(m))}`)

    holdNext()
    const refusedSend = focused().sendWords('the refused line')
    await waitFor(() => sent.length === 2 && workingRowOf(m) !== '', 3000)
    answer({ ok: false, error: 'the session did not take it' })
    const refusedReceipt = await refusedSend
    const refusedGone = await waitFor(() => workingRowOf(m) === '', 3000)
    check(`${tag}: a line the session refuses takes the working row away again`, refusedReceipt.state === 'refused' && refusedGone && (focused().sendingSinceMs?.() ?? null) === null && focused().live().inFlight === false, `receipt ${JSON.stringify(refusedReceipt)} row ${JSON.stringify(workingRowOf(m))}`)

    const busyStart = Date.now()
    facts(busyStart, true, busyStart)
    await waitFor(() => focused().live().inFlight, 3000)
    holdNext()
    const queuedSend = focused().sendWords('queued behind running turn')
    await waitFor(() => sent.length === 3, 3000)
    answer({ ok: true })
    const queuedReceipt = await queuedSend
    facts(Date.now() + 5, false)
    const queuedIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
    check(`${tag}: a send queued behind a running turn settles idle when that turn ends`, queuedReceipt.state === 'accepted' && queuedIdle, `receipt=${JSON.stringify(queuedReceipt)} inFlight=${focused().live().inFlight}`)

    holdNext()
    const pausedSend = focused().sendWords('line to a paused session')
    await waitFor(() => sent.length === 4, 3000)
    answer({ ok: false, heldReason: 'session-paused', error: 'session-paused: paused on provider limit' })
    const pausedReceipt = await pausedSend
    const pausedIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 3000)
    check(`${tag}: a send to a session paused on a provider limit settles idle with no stuck row`, pausedReceipt.state === 'refused' && pausedIdle, `receipt=${JSON.stringify(pausedReceipt)} inFlight=${focused().live().inFlight}`)

    if (cols === 80) {
      interruptOutcome = 'noop'
      holdNext()
      const noopTurn = focused().sendWords('turn for non-applied esc')
      await waitFor(() => sent.length === 5, 3000)
      answer({ ok: true })
      await noopTurn
      const escNoopSent = focused().interrupt()
      await waitFor(() => interrupts.length === 1, 3000)
      await settle(80)
      const latchUndone = focused().status().interrupting === false
      facts(Date.now() + 10, false)
      const noopIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
      holdNext()
      const nextAfterNoop = focused().sendWords('turn after non-applied esc')
      await waitFor(() => sent.length === 6, 3000)
      answer({ ok: true })
      await nextAfterNoop
      const nextBusy = focused().live().inFlight === true && interrupts.length === 1
      facts(Date.now() + 15, false)
      await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
      check(`${tag}: Esc in delivered->facts whose interrupt is not applied undoes cleanly with no stuck row and no double interrupt of the turn after`, escNoopSent && latchUndone && noopIdle && nextBusy, JSON.stringify({ escNoopSent, latchUndone, noopIdle, nextBusy, interrupts: interrupts.length }))

      interruptOutcome = 'applied'
      holdNext()
      const appliedTurn = focused().sendWords('turn for applied esc')
      await waitFor(() => sent.length === 7, 3000)
      answer({ ok: true })
      await appliedTurn
      const escApplied = focused().interrupt()
      await waitFor(() => interrupts.length === 2, 3000)
      facts(Date.now() + 20, false)
      const appliedIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
      check(`${tag}: Esc in delivered->facts interrupts the delivered turn and returns to idle`, escApplied && appliedIdle, JSON.stringify({ escApplied, appliedIdle, interrupts: interrupts.length }))

      holdNext()
      const firstOfTwo = focused().sendWords('first of two in gap')
      await waitFor(() => sent.length === 8, 3000)
      answer({ ok: true })
      await firstOfTwo
      holdNext()
      const secondOfTwo = focused().sendWords('second of two in gap')
      await waitFor(() => sent.length === 9, 3000)
      answer({ ok: true })
      const secondReceipt = await secondOfTwo
      facts(Date.now() + 25, false)
      const bothIdle = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
      check(`${tag}: a second Enter in delivered->facts sends to the daemon and settles idle when the turn ends`, secondReceipt.state === 'accepted' && bothIdle, JSON.stringify({ secondReceipt, bothIdle }))
    }
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}

for (const mode of ['dead-pid', 'clean-stop'] as const) {
  const sid = mode === 'dead-pid' ? '00000000-0000-4000-8000-000000000308' : '00000000-0000-4000-8000-000000000309'
  const idx = mode === 'dead-pid' ? 8 : 9
  writeDaemonState(process.pid)
  const { transcript, facts } = seedSession(sid, idx)
  facts(Date.now() - 1000, false)
  hooks.controlRpc = async () => ({ ok: true, outcome: 'applied', liveHop: true })
  const m = await mountChat(80, 24)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    await waitFor(() => m.screen().includes('saved answer'), 5000)
    await focused().sendWords(`send before ${mode}`)
    const wentBusy = focused().live().inFlight === true
    if (mode === 'dead-pid') writeDaemonState(999999)
    else rmSync(daemonStatePath(), { force: true })
    const cleared = await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 12_000)
    check(`80x24: daemon ${mode} between delivered and first facts clears busy and removes the working row`, wentBusy && cleared, `wentBusy=${wentBusy} inFlight=${focused().live().inFlight} row=${JSON.stringify(workingRowOf(m))}`)
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}

{
  const sid = '00000000-0000-4000-8000-000000000307'
  writeDaemonState(process.pid)
  const { transcript, facts } = seedSession(sid, 7)
  const startedAt = Date.now() - 8_000
  facts(Date.now(), true, startedAt, 360_000)
  publishSessionTail({ schema: 1, sessionId: sid, atMs: Date.now(), text: null, lastEventAtMs: Date.now() - 375_000 }, process.env.MERCURY_DAEMON_DIR!)
  hooks.controlRpc = async () => ({ ok: true, outcome: 'applied', liveHop: true })
  const m = await mountChat(80, 24)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    const painted = await waitFor(() => (secondsOf(workingRowOf(m)) ?? -1) >= 7, 5000)
    await settle(120)
    const attachedStatus = focused().status()
    check('80x24: a session attached to a turn already running (no Enter of its own) reads the daemon turn start', painted, `row=${JSON.stringify(workingRowOf(m))} screen=${JSON.stringify(m.lines().slice(-10))}`)
    check(
      '80x24: an attached session with a six-minute-old prior lastEventAtMs counts quiet time from the daemon turn start and never says stuck',
      attachedStatus.stuck === false && attachedStatus.quietMs !== null && attachedStatus.quietMs < 15_000 && !m.screen().includes('the session may be stuck'),
      JSON.stringify({ attachedStatus, row: workingRowOf(m) }),
    )
    const retryNow = Date.now()
    publishSessionTail({ schema: 1, sessionId: sid, atMs: retryNow + 50, text: null, lastEventAtMs: retryNow - 375_000, wait: { kind: 'retry', attempt: 1, of: 6, reason: 'a 503', delayMs: 2_000, sinceMs: retryNow - 2_000 } }, process.env.MERCURY_DAEMON_DIR!)
    await settle(150)
    const retryStatus = focused().status()
    const resumeNow = Date.now()
    publishSessionTail({ schema: 1, sessionId: sid, atMs: resumeNow + 100, text: null, lastEventAtMs: resumeNow - 500 }, process.env.MERCURY_DAEMON_DIR!)
    await settle(150)
    const resumedStatus = focused().status()
    check(
      '80x24: a turn that waits on a retry and resumes never reads the old idle gap as silence or stuck',
      retryStatus.stuck === false && retryStatus.quietMs !== null && retryStatus.quietMs < 15_000 && resumedStatus.stuck === false && resumedStatus.quietMs !== null && resumedStatus.quietMs < 5_000 && !m.screen().includes('the session may be stuck'),
      JSON.stringify({ retryStatus, resumedStatus }),
    )
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}

for (const [idx, [cols, rows]] of ([[80, 24], [120, 40]] as const).entries()) {
  const tag = `${cols}x${rows}`
  const sid = `00000000-0000-4000-8000-00000000031${idx + 1}`
  writeDaemonState(process.pid)
  const { transcript, facts } = seedSession(sid, idx + 11)
  const WATCHDOG = 360_000
  facts(Date.now() - 2_000, false, undefined, WATCHDOG)
  publishSessionTail({ schema: 1, sessionId: sid, atMs: Date.now() - 1_000, text: null, lastEventAtMs: Date.now() - 375_000 }, process.env.MERCURY_DAEMON_DIR!)
  hooks.controlRpc = async () => ({ ok: true, outcome: 'applied', liveHop: true })
  const m = await mountChat(cols, rows)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    await waitFor(() => m.screen().includes('saved answer'), 5000)
    await settle(150)

    await focused().sendWords('after a six minute idle gap')
    await waitFor(() => workingRowOf(m) !== '' || m.screen().includes('the session may be stuck'), 3000)
    const preFactsScreens: string[] = []
    const preFactsStatuses: Array<{ quietMs: number | null; stuck: boolean }> = []
    for (let k = 0; k < 8; k++) {
      preFactsScreens.push(m.screen())
      const st = focused().status()
      preFactsStatuses.push({ quietMs: st.quietMs, stuck: st.stuck })
      await settle(20)
    }
    const preFactsClean = preFactsScreens.every(s => !s.includes('the session may be stuck')) && preFactsStatuses.every(st => st.stuck === false && st.quietMs !== null && st.quietMs < 10_000) && workingRowOf(m) !== ''
    check(
      `${tag}: after a six-minute idle gap, delivered send before facts never says stuck and counts quiet time from this turn`,
      preFactsClean,
      JSON.stringify({ statuses: preFactsStatuses.slice(0, 2), row: workingRowOf(m), stuckShown: preFactsScreens.some(s => s.includes('the session may be stuck')) }),
    )

    const daemonStart = Date.now()
    facts(daemonStart, true, daemonStart, WATCHDOG)
    const postFactsScreens: string[] = []
    const postFactsStatuses: Array<{ quietMs: number | null; stuck: boolean }> = []
    for (let k = 0; k < 8; k++) {
      postFactsScreens.push(m.screen())
      const st = focused().status()
      postFactsStatuses.push({ quietMs: st.quietMs, stuck: st.stuck })
      await settle(20)
    }
    const postFactsClean = postFactsScreens.every(s => !s.includes('the session may be stuck')) && postFactsStatuses.every(st => st.stuck === false && st.quietMs !== null && st.quietMs < 10_000) && workingRowOf(m) !== ''
    check(
      `${tag}: after a six-minute idle gap, after facts and before the first stream event the row never says stuck`,
      postFactsClean,
      JSON.stringify({ statuses: postFactsStatuses.slice(0, 2), row: workingRowOf(m), stuckShown: postFactsScreens.some(s => s.includes('the session may be stuck')) }),
    )

    const longNow = Date.now()
    const silentOpened = longNow - 375_000
    facts(longNow + 50, true, silentOpened, WATCHDOG, silentOpened)
    publishSessionTail({ schema: 1, sessionId: sid, atMs: longNow + 50, text: null, lastEventAtMs: longNow - 310_000 }, process.env.MERCURY_DAEMON_DIR!)
    const realStuck = await waitFor(() => focused().status().stuck === true && m.screen().includes('the session may be stuck'), 4000)
    check(
      `${tag}: a turn genuinely silent past the warning time after its own start still says the session may be stuck`,
      realStuck,
      JSON.stringify({ status: focused().status(), screenTail: m.lines().slice(-6) }),
    )

    const queuedAt = Date.now()
    facts(queuedAt + 100, true, queuedAt - 20_000, WATCHDOG, silentOpened)
    await settle(250)
    const queuedStuckStatus = focused().status()
    check(
      `${tag}: a prompt delivered into a silent turn (restating turnStartedAt) still warns at five minutes of silence`,
      queuedStuckStatus.stuck === true && queuedStuckStatus.quietMs !== null && queuedStuckStatus.quietMs >= 300_000 && m.screen().includes('the session may be stuck'),
      JSON.stringify({ queuedStuckStatus, screenTail: m.lines().slice(-6) }),
    )
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}

for (const [idx, [cols, rows]] of ([[80, 24], [120, 40]] as const).entries()) {
  const tag = `${cols}x${rows}`
  const sid = `00000000-0000-4000-8000-00000000032${idx + 1}`
  writeDaemonState(process.pid)
  const { transcript, appendUser, facts } = seedSession(sid, idx + 21)
  facts(Date.now() - 1_000, false)
  let answer!: (reply: Record<string, unknown>) => void
  let held = new Promise<Record<string, unknown>>(resolve => { answer = resolve })
  const holdNext = (): void => {
    held = new Promise<Record<string, unknown>>(resolve => { answer = resolve })
  }
  const sent: ProofRpcRequest[] = []
  hooks.controlRpc = async request => {
    if (request.op !== SEND) return { ok: true, outcome: 'applied', liveHop: true }
    sent.push(request)
    return held
  }
  const m = await mountChat(cols, rows)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    await waitFor(() => m.screen().includes('saved answer'), 5000)
    await settle(150)

    const t1 = Date.now()
    const s1 = focused().sendWords('echo lands after delivered before facts')
    await waitFor(() => sent.length === 1 && workingRowOf(m) !== '', 3000)
    const v1 = verbOf(workingRowOf(m))
    answer({ ok: true })
    await s1
    appendUser(String(sent[0]!.clientMessageId), 'echo lands after delivered before facts', t1)
    const landedRows1: string[] = []
    const landedInFlight1: boolean[] = []
    for (let k = 0; k < 18; k++) {
      landedRows1.push(workingRowOf(m))
      landedInFlight1.push(focused().live().inFlight)
      await settle(40)
    }
    facts(Date.now(), true, Date.now())
    await settle(180)
    const afterV1 = verbOf(workingRowOf(m))
    check(
      `${tag}: when the echo row lands after delivered and before busy facts, the session never reads ready and the verb does not change`,
      v1 !== null && landedInFlight1.every(Boolean) && landedRows1.every(r => r !== '' && verbOf(r) === v1) && afterV1 === v1,
      JSON.stringify({ v1, afterV1, inFlight: [...new Set(landedInFlight1)], rows: [...new Set(landedRows1)] }),
    )
    facts(Date.now() + 5, false)
    await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)

    holdNext()
    const t2 = Date.now()
    const s2 = focused().sendWords('echo lands before delivered before facts')
    await waitFor(() => sent.length === 2 && workingRowOf(m) !== '', 3000)
    const v2 = verbOf(workingRowOf(m))
    appendUser(String(sent[1]!.clientMessageId), 'echo lands before delivered before facts', t2)
    const preDelivRows: string[] = []
    for (let k = 0; k < 14; k++) {
      preDelivRows.push(workingRowOf(m))
      await settle(40)
    }
    const stillPending = (focused().sendingSinceMs?.() ?? null) !== null
    answer({ ok: true })
    await s2
    const postDelivRows = await sampleWindow(m, 160)
    const postDelivBusy = focused().live().inFlight === true
    facts(Date.now(), true, Date.now())
    await settle(180)
    const afterV2 = verbOf(workingRowOf(m))
    const secV2 = secondsOf(workingRowOf(m))
    check(
      `${tag}: when the echo row lands before delivered and before busy facts, the session never reads ready, one verb stands, and the clock runs from Enter`,
      v2 !== null && stillPending && postDelivBusy && preDelivRows.every(r => r !== '' && verbOf(r) === v2) && postDelivRows.every(r => r !== '' && verbOf(r) === v2) && afterV2 === v2 && (secV2 === null || secV2 <= 5),
      JSON.stringify({ v2, afterV2, stillPending, postDelivBusy, secV2, pre: [...new Set(preDelivRows)], post: [...new Set(postDelivRows)] }),
    )
    facts(Date.now() + 5, false)
    await waitFor(() => !focused().live().inFlight && workingRowOf(m) === '', 5000)
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}

for (const [idx, [cols, rows]] of ([[80, 24], [120, 40]] as const).entries()) {
  const tag = `${cols}x${rows}`
  const sid = `00000000-0000-4000-8000-00000000033${idx + 1}`
  writeDaemonState(process.pid)
  const WATCHDOG = 360_000
  const { transcript, facts } = seedSession(sid, idx + 31, Date.now() - 400_000)
  facts(Date.now() - 1_000, false, undefined, WATCHDOG)
  publishSessionTail({ schema: 1, sessionId: sid, atMs: Date.now() - 1_000, text: null, lastEventAtMs: Date.now() - 375_000 }, process.env.MERCURY_DAEMON_DIR!)
  hooks.controlRpc = async () => ({ ok: true, outcome: 'applied', liveHop: true })
  const m = await mountChat(cols, rows)
  try {
    const opened = await focusResumedSession(sid, transcript, { firstPaintMs: 10 })
    await opened.admitted
    await waitFor(() => m.screen().includes('saved answer'), 5000)
    await settle(150)

    await focused().sendWords('new turn after an interrupted one')
    await waitFor(() => workingRowOf(m) !== '' || m.screen().includes('the session may be stuck'), 3000)
    const firstVerb = verbOf(workingRowOf(m))
    const preRows: string[] = []
    const preStuck: boolean[] = []
    const preStarts: Array<number | null> = []
    for (let k = 0; k < 8; k++) {
      preRows.push(workingRowOf(m))
      preStuck.push(focused().status().stuck || m.screen().includes('the session may be stuck'))
      preStarts.push(focused().live().turnStartedAtMs)
      await settle(20)
    }
    const nowStart = Date.now()
    facts(nowStart, true, nowStart, WATCHDOG, nowStart)
    const postRows: string[] = []
    const postStuck: boolean[] = []
    for (let k = 0; k < 8; k++) {
      postRows.push(workingRowOf(m))
      postStuck.push(focused().status().stuck || m.screen().includes('the session may be stuck'))
      await settle(20)
    }
    const allRows = [...preRows, ...postRows]
    const allSecs = allRows.map(secondsOf).filter((s): s is number => s !== null)
    const ok =
      firstVerb !== null &&
      preStarts.every(s => s === null) &&
      preStuck.every(s => s === false) &&
      postStuck.every(s => s === false) &&
      allRows.every(r => r !== '' && verbOf(r) === firstVerb && !/\d+m/.test(r)) &&
      allSecs.every(s => s <= 3)
    check(
      `${tag}: a turn sent after an interrupted one keeps one verb, counts from this turn's Enter, and shows no stuck line after five idle minutes`,
      ok,
      JSON.stringify({ firstVerb, preStarts: [...new Set(preStarts)], preStuck: preStuck.some(Boolean), postStuck: postStuck.some(Boolean), rows: [...new Set(allRows)] }),
    )
  } finally {
    m.unmount()
    releaseFocusedSessionConnector()
  }
}
await releaseScratchHome(HOME)
console.log(failures === 0 ? `\nprove-enter-draws-the-spinner: ${checks} checks, 0 failures` : `\nprove-enter-draws-the-spinner: ${checks} checks, ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
