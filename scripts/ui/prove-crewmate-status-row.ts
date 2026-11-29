import { mock } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}
const frameDir = arg('--frames')
if (frameDir !== undefined) mkdirSync(frameDir, { recursive: true })

const HOME = pinScratchHome('crewmate-status-row')
const WORK = join(HOME, 'work')
mkdirSync(WORK, { recursive: true })
mkdirSync(join(HOME, 'tmp'), { recursive: true })
mkdirSync(join(HOME, 'daemon'), { recursive: true })
process.chdir(WORK)

for (const name of [
  'MERCURY_HOME', 'MERCURY_SEATS', 'MERCURY_CRITTER', 'MERCURY_EFFORT_LEVEL',
  'MERCURY_MODEL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY',
  'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'HF_TOKEN',
  'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'NODE_ENV',
]) delete process.env[name]

process.env.MERCURY_TMPDIR = join(HOME, 'tmp')
process.env.MERCURY_DAEMON_DIR = join(HOME, 'daemon')
process.env.MERCURY_FULLSCREEN = '1'
process.env.MERCURY_HELM_HOME = '1'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_BOOT_PREFLIGHT = '0'
process.env.MERCURY_REDUCED_MOTION = '1'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_OPERATOR = 'op'
process.env.BROWSER = '/usr/bin/true'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
for (const base of [
  'ANTHROPIC_BASE_URL', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE',
  'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_OPENROUTER_API_BASE', 'MERCURY_GEMINI_API_BASE',
  'MERCURY_MOONSHOT_API_BASE', 'MERCURY_MOONSHOT_CODING_BASE', 'MERCURY_DEEPSEEK_API_BASE',
  'MERCURY_HUGGINGFACE_HUB_BASE', 'MERCURY_HUGGINGFACE_API_BASE', 'MERCURY_ZAI_API_BASE',
  'MERCURY_JEV_BASE',
]) process.env[base] = 'http://127.0.0.1:9'

writeFileSync(
  join(HOME, 'settings.json'),
  JSON.stringify({ activity: { verbs: { mode: 'replace', verbs: ['All signal, no theater'] }, tips: { enabled: false } } }),
)

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}`}`)
}

const realFocusedWork = { ...(await import('../../src/screen/tasks/useFocusedWork.ts')) }
mock.module('../../src/screen/tasks/useFocusedWork.ts', () => ({
  ...realFocusedWork,
  focusedRunnerPresence: () => 'live',
}))

const React = await import('react')
const h = React.createElement
const { App } = await import('../../src/boot/App.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { useAppStateStore } = await import('../../src/screen/app-state/AppState.tsx')
const { SurfaceRouter } = await import('../../src/screen/routes/SurfaceRouter.tsx')
const { Chat } = await import('../../src/screen/chat/Chat.tsx')
const route = await import('../../src/screen/routes/surfaceRoute.ts')
const { resetChromeModeLatchForTests, layoutChromeLive } = await import('../../src/screen/fullscreen-layout/useLayoutTier.ts')
const { resetOverlayStackForTests } = await import('../../src/screen/overlays/overlayStack.ts')
const { resetHelmFocusForTest } = await import('../../src/screen/cockpit/helmFocus.ts')
const { enableConfigs, saveGlobalConfig, saveCurrentProjectConfig } = await import('../../src/platform/settings/config.ts')
const pending = await import('../../src/screen/composer/input-core/pending-input.ts')
const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { IDLE_LIVE } = await import('../../src/engine/connector/seatLive.ts')
const { createStreamingTailStore } = await import('../../src/engine/message-shapes/streamingTailStore.ts')
const { getProjectDir } = await import('../../src/sessions/transcripts/sessionStoragePortable.ts')
const { enterCrewmateView, exitCrewmateView } = await import('../../src/crew/crewmates/crewmateView.ts')
const { CREW_INTERRUPTED_BY_OPERATOR_WORDS } = await import('../../src/engine/connector/crewFacts.ts')

type AppState = ReturnType<typeof getDefaultAppState>
type SetState = (updater: (prev: AppState) => AppState) => void

enableConfigs()
saveCurrentProjectConfig(config => ({ ...config, hasCompletedProjectOnboarding: true, hasTrustDialogAccepted: true }))
saveGlobalConfig(config => ({ ...config, prStatusFooterEnabled: false, hasCompletedOnboarding: true, theme: 'dark' }))

const NOW = Date.now()
const SESSION_ID = '00000000-0000-4000-8000-000000000999'

const rosterRows = [
  {
    id: 'a-atlas',
    agentId: 'a-atlas',
    kind: 'agent' as const,
    name: 'atlas',
    status: 'running',
    startTime: NOW - 152_000,
    model: 'claude-opus-5-5',
    effort: 'high',
    agentType: 'mercury-crew',
    inputTokens: 48_000,
    outputTokens: 3_400,
    totalTokens: 51_400,
    contextTokens: 48_000,
    activity: 'Reading src/screen/spinner/Spinner.tsx',
    phase: { phase: 'streaming' as const, sinceMs: NOW - 12_000, streamedChars: 800 },
  },
  {
    id: 'a-delta',
    agentId: 'a-delta',
    kind: 'agent' as const,
    name: 'delta',
    status: 'running',
    startTime: NOW - 42_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 12_000,
    outputTokens: 600,
    totalTokens: 12_600,
    contextTokens: 12_000,
    phase: { phase: 'reasoning' as const, sinceMs: NOW - 5_000 },
  },
  {
    id: 'a-birch',
    agentId: 'a-birch',
    kind: 'agent' as const,
    name: 'birch',
    status: 'failed',
    startTime: NOW - 245_000,
    endTime: NOW - 45_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 31_000,
    outputTokens: 1_900,
    totalTokens: 32_900,
    contextTokens: 31_000,
    paused: { why: 'usage limit' as const, words: '5-hour limit reached', resumesAtMs: NOW + 1_230_000 },
  },
  {
    id: 'a-elm',
    agentId: 'a-elm',
    kind: 'agent' as const,
    name: 'elm',
    status: 'running',
    startTime: NOW - 105_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 15_000,
    outputTokens: 900,
    totalTokens: 15_900,
    contextTokens: 15_000,
    wait: 'paused by the operator · at a model call — p resumes it',
  },
  {
    id: 'a-cedar',
    agentId: 'a-cedar',
    kind: 'agent' as const,
    name: 'cedar',
    status: 'completed',
    startTime: NOW - 210_000,
    endTime: NOW - 35_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 22_000,
    outputTokens: 1_850,
    totalTokens: 23_850,
    contextTokens: 22_000,
  },
  {
    id: 'a-flint',
    agentId: 'a-flint',
    kind: 'agent' as const,
    name: 'flint',
    status: 'failed',
    startTime: NOW - 120_000,
    endTime: NOW - 45_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 9_000,
    outputTokens: 500,
    totalTokens: 9_500,
    contextTokens: 9_000,
    error: 'tool failed',
  },
  {
    id: 'a-grove',
    agentId: 'a-grove',
    kind: 'agent' as const,
    name: 'grove',
    status: 'killed',
    startTime: NOW - 100_000,
    endTime: NOW - 50_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 6_000,
    outputTokens: 300,
    totalTokens: 6_300,
    contextTokens: 6_000,
    stopReason: 'stopped by operator',
  },
  {
    id: 'a-heron',
    agentId: 'a-heron',
    kind: 'agent' as const,
    name: 'heron',
    status: 'killed',
    startTime: NOW - 98_000,
    endTime: NOW - 60_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 4_000,
    outputTokens: 200,
    totalTokens: 4_200,
    contextTokens: 4_000,
    stopReason: CREW_INTERRUPTED_BY_OPERATOR_WORDS,
  },
  {
    id: 'a-ivy',
    agentId: 'a-ivy',
    kind: 'agent' as const,
    name: 'ivy',
    status: 'running',
    startTime: NOW - 300_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 8_000,
    outputTokens: 700,
    totalTokens: 8_700,
    contextTokens: 8_000,
    wait: 'waiting for your answer',
    pendingAsks: 1,
  },
  {
    id: 'a-jade',
    agentId: 'a-jade',
    kind: 'agent' as const,
    name: 'jade',
    status: 'running',
    idle: true,
    startTime: NOW - 900_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 5_000,
    outputTokens: 400,
    totalTokens: 5_400,
    contextTokens: 5_000,
  },
  {
    id: 'a-kite',
    agentId: 'a-kite',
    kind: 'agent' as const,
    name: 'kite',
    status: 'running',
    startTime: NOW - 200_000,
    model: 'claude-sonnet-5',
    effort: 'medium',
    agentType: 'mercury-crew',
    inputTokens: 7_000,
    outputTokens: 350,
    totalTokens: 7_350,
    contextTokens: 7_000,
    phase: { phase: 'retry' as const, sinceMs: NOW - 4_000, budgetMs: 30_000, reason: 'the provider busy (HTTP 429)', attempt: 2, of: 5 },
  },
]

function seedCrewmate(name: string, text: string): void {
  const file = join(getProjectDir(WORK), SESSION_ID, 'subagents', `agent-a-${name}.jsonl`)
  mkdirSync(dirname(file), { recursive: true })
  const uuid = (n: number): string =>
    `00000000-0000-4000-8000-${name.charCodeAt(0).toString(16).padStart(2, '0')}${name.charCodeAt(1).toString(16).padStart(2, '0')}${String(n).padStart(8, '0')}`
  writeFileSync(
    file,
    encodeSeedTranscript(
      [
        { isSidechain: true, agentId: `a-${name}`, entrypoint: 'cli', cwd: WORK, sessionId: SESSION_ID, version: '1.1.2', gitBranch: 'main', parentUuid: null, uuid: uuid(0), timestamp: new Date(NOW - 180_000).toISOString(), type: 'user', message: { role: 'user', content: `Task for ${name}` } },
        { isSidechain: true, agentId: `a-${name}`, entrypoint: 'cli', cwd: WORK, sessionId: SESSION_ID, version: '1.1.2', gitBranch: 'main', parentUuid: uuid(0), uuid: uuid(1), timestamp: new Date(NOW - 60_000).toISOString(), type: 'assistant', message: { id: `msg_${name}_1`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } } },
      ],
      SESSION_ID,
    ),
  )
}

seedCrewmate('atlas', 'atlas output: inspecting the spinner status band and token counter.')
seedCrewmate('delta', 'delta output: checking second crewmate independent clock.')
seedCrewmate('birch', 'birch output: partial findings saved before the usage limit paused this seat.')
seedCrewmate('elm', 'elm output: waiting at the operator pause gate.')
seedCrewmate('cedar', 'cedar output: verification complete, all 12 checks passed.')
seedCrewmate('flint', 'flint output: exited with a tool error.')
seedCrewmate('grove', 'grove output: stopped by the operator from the crew panel.')
seedCrewmate('heron', 'heron output: interrupted on its own screen.')
seedCrewmate('ivy', 'ivy output: asked the operator a question.')
seedCrewmate('jade', 'jade output: parked until its next message.')
seedCrewmate('kite', 'kite output: the provider asked it to wait.')

const liveListeners = new Set<() => void>()
let currentLive = {
  ...IDLE_LIVE,
  inFlight: true,
  phase: 'thinking' as 'thinking' | 'waiting' | 'idle',
  agentsWaiting: 0,
  inProgressToolUseIDs: new Set<string>(),
  turnStartedAtMs: NOW - 67_000,
}

const leadRecords = [
  { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', parentUuid: null, sessionId: SESSION_ID, cwd: WORK, timestamp: new Date(NOW - 70_000).toISOString(), message: { role: 'user', content: 'Coordinate atlas, birch, and cedar.' } },
  { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', parentUuid: '00000000-0000-4000-8000-000000000001', sessionId: SESSION_ID, cwd: WORK, timestamp: new Date(NOW - 68_000).toISOString(), message: { id: 'lead_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Lead launched crewmates and is tracking their progress.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200 } } },
]

const workspaceObj = { cwd: WORK, originalCwd: WORK, projectRoot: WORK }
const rosterObj = {
  rows: rosterRows,
  mission: [{ id: 'm1', subject: 'lead private mission step', status: 'pending' }],
  samples: [],
  reported: true,
}
const modelFactsObj = { main: 'claude-opus-5-5', effective: 'claude-opus-5-5', setting: 'claude-opus-5-5', sessionPin: null, served: 'claude-opus-5-5', sentEffort: 'high', servedEffort: 'high', bornEffort: 'high' }
const statusObj = { title: 'lead', projectLabel: 'work', interrupting: false, hardStopping: false, wait: null, quietMs: null, watchdogMs: null, phaseMs: null, toolBudgetMs: null, stuck: false }
const turnFactsObj = { replyChars: 0, thinkingChars: 0, wireOutputTokens: 1_240, firstByteAtMs: NOW - 65_000, wait: null }
const tailStore = createStreamingTailStore()

const resting = noSessionConnector()
const connector: ReturnType<typeof noSessionConnector> = Object.assign(
  Object.create(resting),
  resting,
  {
    sessionId: () => SESSION_ID,
    workspace: () => workspaceObj,
    records: () => leadRecords,
    subscribeRecords: () => () => {},
    workRoster: () => rosterObj,
    subscribeWork: () => () => {},
    modelFacts: () => modelFactsObj,
    subscribeModel: () => () => {},
    live: () => currentLive,
    subscribeLive: (listener: () => void) => {
      liveListeners.add(listener)
      return () => {
        liveListeners.delete(listener)
      }
    },
    status: () => statusObj,
    tail: () => tailStore,
    turnChars: () => 0,
    turnOutputTokens: () => 1_240,
    turnFacts: () => turnFactsObj,
    sendingSinceMs: () => null,
  },
)

function setLeadPhase(phase: 'thinking' | 'waiting' | 'idle'): void {
  currentLive = {
    ...IDLE_LIVE,
    inFlight: phase !== 'idle',
    phase,
    agentsWaiting: phase === 'waiting' ? 2 : 0,
    inProgressToolUseIDs: new Set<string>(),
    turnStartedAtMs: phase === 'idle' ? null : NOW - 67_000,
  }
  for (const listener of liveListeners) listener()
}

function bandText(m: Mounted, cols: number): string {
  const lines = m.lines()
  if (cols >= 100) {
    const centreBand = lines.slice(1, 5).map(line => {
      const idx = line.indexOf('│')
      return idx >= 0 ? line.slice(idx + 1, -1) : line
    })
    return centreBand.join('\n')
  }
  const composerTop = lines.findIndex(line => line.startsWith('╭'))
  return composerTop > 0 ? (lines[composerTop - 1] ?? '') : ''
}

function compactHeader(m: Mounted): string {
  return m.lines()[0] ?? ''
}

function saveFrame(name: string, m: Mounted): void {
  if (frameDir === undefined) return
  writeFileSync(join(frameDir, `${name}.txt`), `${m.lines().join('\n')}\n`)
}

function maskClock(frame: string): string {
  return frame.replace(/\b\d+m \d+s\b/g, '<clock>')
}

try {
  for (const [cols, rows] of [[80, 24], [120, 34]] as const) {
    const tag = `${cols}x${rows}`
    setLeadPhase('thinking')
    releaseFocusedSessionConnector()
    setFocusedSessionConnector(connector)
    route.initializeSurfaceRoute(route.ROOT_CHAT_ROUTE)
    resetChromeModeLatchForTests()
    resetOverlayStackForTests()
    resetHelmFocusForTest()
    layoutChromeLive(cols, rows)
    pending.edit('')
    pending.setMode('prompt')
    pending.setPastedContents({})

    const storeRef: { current: null | { setState: SetState } } = { current: null }
    function Bridge({ children }: { children: React.ReactNode }): React.ReactNode {
      storeRef.current = useAppStateStore()
      return children
    }

    const initialState: AppState = { ...getDefaultAppState(), spinnerTip: 'lead-only tip text' }
    const m = await mountOffscreen(
      h(
        App,
        { initialState, getFpsMetrics: () => undefined },
        h(Bridge, null, h(SurfaceRouter, null, h(Chat, { commands: [], initialTools: [] }))),
      ),
      cols,
      rows,
    )

    try {
      await waitFor(() => m.screen().includes('All signal, no theater'), 6000)
      await settle(200)
      const leadBefore = m.lines().join('\n')
      saveFrame(`${tag}-lead-thinking`, m)
      const leadBand = bandText(m, cols)
      check(`${tag}: lead thinking row shows lead verb, clock, and tokens`, leadBand.includes('All signal, no theater…') && /1m \d+s/.test(leadBand) && leadBand.includes('↓ 1.2k'), leadBand)

      setLeadPhase('waiting')
      await waitFor(() => bandText(m, cols).includes('Waiting…'), 6000)
      await settle(200)
      saveFrame(`${tag}-lead-waiting`, m)
      const leadWaitBand = bandText(m, cols)
      check(`${tag}: lead waiting row keeps Waiting… and lead tokens`, leadWaitBand.includes('Waiting…') && leadWaitBand.includes('↓ 1.2k'), leadWaitBand)

      setLeadPhase('thinking')
      await waitFor(() => bandText(m, cols).includes('All signal, no theater'), 6000)
      await settle(150)

      enterCrewmateView('a-atlas', storeRef.current!.setState)
      await waitFor(() => m.screen().includes('atlas output'), 6000)
      await settle(250)
      saveFrame(`${tag}-working-atlas-lead-thinking`, m)
      const atlasThinking = bandText(m, cols)
      check(
        `${tag}: working crewmate (lead thinking) shows Working… with its own clock & tokens, never lead verb/clock/tokens/next/tip`,
        atlasThinking.includes('Working…') &&
          /2m [34]\ds/.test(atlasThinking) &&
          atlasThinking.includes('↓ ~3.6k') &&
          !atlasThinking.includes('All signal, no theater') &&
          !atlasThinking.includes('Waiting') &&
          !atlasThinking.includes('↓ 1.2k') &&
          !atlasThinking.includes('lead private mission step') &&
          !atlasThinking.includes('lead-only tip text'),
        atlasThinking,
      )

      setLeadPhase('waiting')
      await settle(250)
      saveFrame(`${tag}-working-atlas-lead-waiting`, m)
      const atlasWaiting = bandText(m, cols)
      check(
        `${tag}: working crewmate (lead waiting) keeps Working… and its own counters, never Waiting…`,
        atlasWaiting.includes('Working…') && /2m [34]\ds/.test(atlasWaiting) && atlasWaiting.includes('↓ ~3.6k') && !atlasWaiting.includes('Waiting'),
        atlasWaiting,
      )

      setLeadPhase('idle')
      await settle(250)
      saveFrame(`${tag}-working-atlas-lead-idle`, m)
      const atlasIdle = bandText(m, cols)
      check(
        `${tag}: working crewmate (lead idle) still paints Working… with its own clock & tokens`,
        atlasIdle.includes('Working…') && /2m [34]\ds/.test(atlasIdle) && atlasIdle.includes('↓ ~3.6k'),
        atlasIdle,
      )

      setLeadPhase('thinking')
      await settle(150)
      enterCrewmateView('a-delta', storeRef.current!.setState)
      await waitFor(() => m.screen().includes('delta output'), 6000)
      await settle(250)
      const deltaBand = bandText(m, cols)
      check(
        `${tag}: switching working crewmate from atlas to delta keeps delta's own clock (~42s) and tokens (↓ 600), never atlas's 2m clock`,
        deltaBand.includes('Working…') && /\b[45]\ds\b/.test(deltaBand) && deltaBand.includes('↓ 600') && !deltaBand.includes('2m ') && !deltaBand.includes('3.6k'),
        deltaBand,
      )

      enterCrewmateView('a-birch', storeRef.current!.setState)
      await waitFor(() => m.screen().includes('birch output'), 6000)
      await settle(250)
      saveFrame(`${tag}-paused-birch-lead-thinking`, m)
      const birchBand = bandText(m, cols)
      check(
        `${tag}: provider-paused crewmate shows Paused · usage limit with frozen clock & tokens, never lead's verb`,
        birchBand.includes('○ Paused · usage limit') && birchBand.includes('3m 20s') && birchBand.includes('↓ 1.9k') && !birchBand.includes('All signal, no theater') && !birchBand.includes('↓ 1.2k'),
        birchBand,
      )
      if (cols === 80) {
        check(`${tag}: paused crewmate compact header does not say ready`, !compactHeader(m).includes('ready'), compactHeader(m))
      }

      enterCrewmateView('a-elm', storeRef.current!.setState)
      await waitFor(() => m.screen().includes('elm output'), 6000)
      await settle(250)
      saveFrame(`${tag}-paused-elm-lead-thinking`, m)
      const elmBand = bandText(m, cols)
      check(
        `${tag}: operator-paused crewmate shows Paused by operator · p resumes with its own clock & tokens`,
        elmBand.includes('○ Paused by operator · p resumes') && /1m [45]\ds/.test(elmBand) && elmBand.includes('↓ 900') && !elmBand.includes('All signal, no theater'),
        elmBand,
      )
      if (cols === 80) {
        check(`${tag}: operator-paused crewmate compact header does not say ready`, !compactHeader(m).includes('ready'), compactHeader(m))
      }

      const endedCases: Array<[string, string, string, string, string]> = [
        ['a-cedar', 'cedar output', '● Done', '2m 55s', '↓ 1.9k'],
        ['a-flint', 'flint output', '✕ Failed', '1m 15s', '↓ 500'],
        ['a-grove', 'grove output', '✕ Stopped', '50s', '↓ 300'],
        ['a-heron', 'heron output', '✕ Interrupted', '38s', '↓ 200'],
      ]
      for (const [taskId, needle, expectedHead, expectedClock, expectedTokens] of endedCases) {
        enterCrewmateView(taskId, storeRef.current!.setState)
        await waitFor(() => m.screen().includes(needle), 6000)
        await settle(200)
        if (taskId === 'a-cedar') saveFrame(`${tag}-ended-cedar-lead-thinking`, m)
        const endedBand = bandText(m, cols)
        check(
          `${tag}: ended crewmate ${taskId.slice(2)} shows ${expectedHead} (${expectedClock} · ${expectedTokens}), never lead's verb`,
          endedBand.includes(expectedHead) && endedBand.includes(expectedClock) && endedBand.includes(expectedTokens) && !endedBand.includes('All signal, no theater') && !endedBand.includes('↓ 1.2k'),
          endedBand,
        )
        if (cols === 80) {
          check(`${tag}: ended crewmate ${taskId.slice(2)} compact header does not say ready`, !compactHeader(m).includes('ready'), compactHeader(m))
        }
      }

      const waitAndIdleCases: Array<[string, string, string, string, RegExp, string]> = [
        ['a-ivy', 'ivy output', 'waiting-ivy', '○ waiting for your answer', /5m \d+s/, '↓ 700'],
        ['a-jade', 'jade output', 'idle-jade', '○ idle', /15m \d+s/, '↓ 400'],
        ['a-kite', 'kite output', 'retry-kite', '○ retrying in 30 s', /3m 2\ds|3m 3\ds/, '↓ 350'],
      ]
      for (const [taskId, needle, frameTag, expectedHead, expectedClock, expectedTokens] of waitAndIdleCases) {
        enterCrewmateView(taskId, storeRef.current!.setState)
        await waitFor(() => m.screen().includes(needle), 6000)
        await settle(250)
        saveFrame(`${tag}-${frameTag}-lead-thinking`, m)
        const waitBand = bandText(m, cols)
        check(
          `${tag}: non-working crewmate ${taskId.slice(2)} shows ${expectedHead} with its own clock & tokens, never Working… or lead's verb`,
          waitBand.includes(expectedHead) && expectedClock.test(waitBand) && waitBand.includes(expectedTokens) && !waitBand.includes('Working') && !waitBand.includes('All signal, no theater') && !waitBand.includes('↓ 1.2k'),
          waitBand,
        )
        if (cols === 80) {
          check(`${tag}: non-working crewmate ${taskId.slice(2)} compact header does not say ready`, !compactHeader(m).includes('ready'), compactHeader(m))
        }
      }

      exitCrewmateView(storeRef.current!.setState)
      await waitFor(() => bandText(m, cols).includes('All signal, no theater'), 6000)
      await settle(200)
      const leadAfter = m.lines().join('\n')
      check(`${tag}: returning to the lead restores its view identically (modulo tick)`, maskClock(leadAfter) === maskClock(leadBefore), `before:\n${bandText(m, cols)}`)
    } finally {
      m.unmount()
      releaseFocusedSessionConnector()
    }
  }
} finally {
  await releaseScratchHome(HOME)
}

console.log(`\nprove-crewmate-status-row: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
