import React, {
  useContext,
  useRef,
  useSyncExternalStore,
} from 'react'
import { useClaim } from '../effects/effects.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { Box, Text } from '../themedRenderer.js'
import { stringWidth } from '../renderer/stringWidth.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { useAppState } from '../app-state/AppState.js'
import { activityManager } from '../../platform/observability/activityManager.js'
import { getEffortSuffix } from '../../models/effort/effort.js'
import { truncateKeepingTail } from '../../platform/text/truncate.js'
import {
  getFocusedSessionConnector,
  subscribeThroughFocused,
} from '../../engine/connector/focusedConnector.js'
import type { Theme } from '../theme/theme.js'
import { isEnvTruthy } from '../../platform/environment/envUtils.js'
import { GLYPH, truncateToWidth } from '../theme/glyphs.js'
import { sampleSpinnerVerb, spinnerVerbTags } from './spinnerVerbs.js'
import { WAITING_VERB, type ToolKind } from '../cockpit/toolVerb.js'
import { WorkCapsuleContext } from '../widgets/WorkCapsule.js'
import { cycleSessionCritter, useCritterShown } from '../widgets/sessionAccent.js'
import { useNowTick } from '../widgets/components.js'
import { SpinnerAnimationRow } from './SpinnerAnimationRow.js'
import { liveCounterLine, liveCounterPhaseOf, liveCounterWords, turnFactsOfRefs } from './liveCounterWords.js'
import { useOutputRate } from './useOutputRate.js'
import type { LiveTurnFactsV1 } from '../../engine/connector/seatLive.js'
import { TaskList } from '../tasks/TaskList.js'
import type { SpinnerMode } from './spinnerMode.js'
import { useFocusedMission } from '../tasks/useFocusedWork.js'
const WHIMSY_ROTATE_MS = 15_000
const LONG_TURN_TIP_MS = 30 * 60 * 1000
const LONG_TURN_TIP =
  'This turn has been running a while — esc interrupts it, not its crewmates.'

const subscribeFocusedSpinnerModel = subscribeThroughFocused((connector, listener) => connector.subscribeModel(listener))
const getFocusedSpinnerModel = (): string => getFocusedSessionConnector().modelFacts().main

type ThemeKey = keyof Theme

export type SpinnerWithVerbProps = {
  mode: SpinnerMode
  loadingStartTimeRef: React.RefObject<number>
  totalPausedMsRef: React.RefObject<number>
  pauseStartTimeRef: React.RefObject<number | null>
  responseLengthRef: React.RefObject<number>
  outputTokensRef?: React.RefObject<number | null>
  liveTurnFactsRef?: React.RefObject<LiveTurnFactsV1>
  spinnerTip?: string | null
  overrideColor?: ThemeKey | null
  overrideShimmerColor?: ThemeKey | null
  overrideMessage?: string | null
  still?: boolean
  spinnerSuffix?: string | null
  hookWaitKeys?: readonly string[]
  verbose: boolean
  hasActiveTools: boolean
  activeToolCount: number
  activeToolLabel?: string | null
  waitingOnCrewmates?: boolean
  lastToolKind?: ToolKind
  leaderIsIdle?: boolean
  compact?: boolean
  compactWarning?: boolean
  hideTail?: boolean
}

function nextPendingTask<T extends { id: string; status: string; blockedBy?: readonly string[] }>(tasks: readonly T[]): T | undefined {
  const pending = tasks.filter(task => task.status === 'pending')
  const byId = new Map(tasks.map(task => [task.id, task]))
  const unblocked = pending.find(task =>
    (task.blockedBy ?? []).every(blocker => {
      const other = byId.get(blocker)
      return other === undefined || other.status === 'completed'
    }),
  )
  return unblocked ?? pending[0]
}

export function SpinnerWithVerb({
  mode,
  loadingStartTimeRef,
  totalPausedMsRef,
  pauseStartTimeRef,
  responseLengthRef,
  outputTokensRef,
  liveTurnFactsRef,
  spinnerTip,
  overrideColor = null,
  overrideShimmerColor = null,
  overrideMessage = null,
  still = false,
  spinnerSuffix = null,
  hookWaitKeys,
  verbose,
  hasActiveTools,
  activeToolCount,
  activeToolLabel = null,
  waitingOnCrewmates = false,
  lastToolKind,
  compact = false,
  compactWarning = false,
  hideTail = false,
}: SpinnerWithVerbProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const inWorkCapsule = useContext(WorkCapsuleContext)
  const critterShown = useCritterShown()
  const verbClick = critterShown ? undefined : cycleSessionCritter
  const focusedModel = useSyncExternalStore(
    subscribeFocusedSpinnerModel,
    getFocusedSpinnerModel,
    getFocusedSpinnerModel,
  )
  const effortValue = useAppState(state => state.effortValue)
  const expandedView = useAppState(state => state.expandedView)
  const tipsDisabled = useAppState(
    state => state.settings.activity?.tips?.enabled === false,
  )
  const reducedMotion =
    useAppState(state => state.settings.view?.reducedMotion === true) ||
    isEnvTruthy(flagEnv('MERCURY_REDUCED_MOTION'))
  const mission = useFocusedMission()
  const effortSuffix = getEffortSuffix(focusedModel, effortValue)

  useClaim(() => {
    const id = `spinner:${mode}`
    activityManager.startCLIActivity(id)
    return () => {
      activityManager.endCLIActivity(id)
    }
  }, [mode])

  useNowTick(1000)
  const wallNow = Date.now()
  const ongoingPauseMs =
    pauseStartTimeRef.current === null
      ? 0
      : Math.max(0, wallNow - pauseStartTimeRef.current)
  const elapsedMs =
    loadingStartTimeRef.current === 0
      ? 0
      : Math.max(
          0,
          wallNow -
            loadingStartTimeRef.current -
            totalPausedMsRef.current -
            ongoingPauseMs,
        )

  const label =
    overrideMessage && overrideMessage !== ''
      ? overrideMessage
      : hasActiveTools && activeToolLabel
        ? activeToolLabel
        : waitingOnCrewmates
          ? WAITING_VERB
          : null
  const drawn = useRef<{ at: number; verb: string } | null>(null)
  const stood = drawn.current === null ? WHIMSY_ROTATE_MS : elapsedMs - drawn.current.at
  if (label === null && (stood < 0 || stood >= WHIMSY_ROTATE_MS)) drawn.current = { at: elapsedMs, verb: sampleSpinnerVerb(undefined, spinnerVerbTags(mode, elapsedMs, lastToolKind)) }
  const rawMessage = label ?? drawn.current?.verb ?? ''
  const message =
    still || rawMessage.endsWith('…') ? rawMessage : `${rawMessage}…`

  const isWorkMode =
    mode === 'thinking' ||
    mode === 'responding' ||
    mode === 'tool-use' ||
    mode === 'tool-input'
  const messageColor: ThemeKey =
    overrideColor ?? (isWorkMode ? 'brand' : 'info')
  const shimmerColor: ThemeKey =
    overrideShimmerColor ?? (isWorkMode ? 'brandShimmer' : 'infoShimmer')

  const currentResponseLength = responseLengthRef.current ?? 0
  const facts =
    liveTurnFactsRef?.current ??
    turnFactsOfRefs(currentResponseLength, outputTokensRef?.current ?? null)
  const liveWords = liveCounterWords(
    {
      ...facts,
      phase: liveCounterPhaseOf(mode),
      sentAtMs: loadingStartTimeRef.current === 0 ? null : wallNow - elapsedMs,
    },
    wallNow,
  )
  const compactOtps = useOutputRate(
    liveTurnFactsRef?.current.replyChars ?? currentResponseLength,
    compact &&
      !still &&
      !reducedMotion &&
      pauseStartTimeRef.current === null &&
      facts.wait === null &&
      (mode === 'responding' || mode === 'tool-input'),
    wallNow,
  )

  if (compact) {
    if (compactWarning || still) {
      const color = compactWarning ? 'warning' : messageColor
      const text = still
        ? `${GLYPH.spark} ${truncateKeepingTail(message, Math.max(1, columns - 2))}`
        : truncateKeepingTail(message, Math.max(1, columns))
      if (verbClick === undefined || compactWarning) {
        return (
          <Box height={1} width="100%">
            <Text color={color} wrap="truncate-end">
              {text}
            </Text>
          </Box>
        )
      }
      return (
        <Box height={1} width="100%">
          <Box onClick={verbClick}>
            <Text color={color} wrap="truncate-end">
              {text}
            </Text>
          </Box>
        </Box>
      )
    }

    const detail = liveCounterLine(
      liveWords,
      Math.max(0, columns - 5),
      ' · ',
      compactOtps,
    )
    const foldedHead = message.replace(/\s+/g, ' ').trim()
    const headBudget = Math.max(
      0,
      columns - 2 - (detail !== '' ? stringWidth(detail) + 3 : 0),
    )
    const head = headBudget > 0 ? truncateToWidth(foldedHead, headBudget) : ''
    if (verbClick === undefined) {
      return (
        <Box height={1} width="100%">
          <Text wrap="truncate-end">
            <Text color={messageColor}>
              {GLYPH.spark}
              {head !== '' ? ` ${head}` : detail !== '' ? ' ' : ''}
            </Text>
            {detail !== '' ? (
              <Text dimColor>{head !== '' ? ` · ${detail}` : detail}</Text>
            ) : null}
          </Text>
        </Box>
      )
    }
    return (
      <Box flexDirection="row" height={1} width="100%">
        <Box flexShrink={0} onClick={verbClick}>
          <Text color={messageColor}>
            {GLYPH.spark}
            {head !== '' ? ` ${head}` : detail !== '' ? ' ' : ''}
          </Text>
        </Box>
        {detail !== '' ? (
          <Box flexShrink={1} minWidth={0}>
            <Text dimColor wrap="truncate-end">{head !== '' ? ` · ${detail}` : detail}</Text>
          </Box>
        ) : null}
      </Box>
    )
  }

  const row = (
    <SpinnerAnimationRow
      activeToolCount={activeToolCount}
      columns={columns}
      effortSuffix={effortSuffix}
      hookWaitKeys={hookWaitKeys}
      inWorkCapsule={inWorkCapsule}
      liveTurnFactsRef={liveTurnFactsRef}
      loadingStartTimeRef={loadingStartTimeRef}
      message={message}
      messageColor={messageColor}
      mode={mode}
      outputTokensRef={outputTokensRef}
      overrideColor={overrideColor}
      pauseStartTimeRef={pauseStartTimeRef}
      reducedMotion={reducedMotion}
      responseLengthRef={responseLengthRef}
      shimmerColor={shimmerColor}
      spinnerSuffix={spinnerSuffix}
      still={still}
      totalPausedMsRef={totalPausedMsRef}
      verbose={verbose}
    />
  )

  const nextTask = nextPendingTask(mission)
  let tail: React.ReactNode = null
  if (expandedView === 'tasks' && mission.length > 0) {
    tail = <TaskList tasks={mission} />
  } else if (nextTask) {
    tail = (
      <Text dimColor wrap="truncate-end">
        next: {nextTask.subject}
      </Text>
    )
  } else if (!still) {
    const effectiveTip =
      elapsedMs > LONG_TURN_TIP_MS && !tipsDisabled ? LONG_TURN_TIP : spinnerTip
    if (effectiveTip) {
      tail = (
        <Text dimColor wrap="wrap">
          {effectiveTip}
        </Text>
      )
    }
  }

  return (
    <Box flexDirection="column" width="100%">
      {row}
      {hideTail ? null : tail}
    </Box>
  )
}


const STAR_BASE = ['✶', '✸', '✹', '✺', '✹', '✷']
const STAR_FRAMES = [...STAR_BASE, ...[...STAR_BASE].reverse()]
const STAR_TICK_MS = 160

export function Spinner(): React.ReactNode {
  const reducedMotion =
    useAppState(state => state.settings.view?.reducedMotion === true) ||
    isEnvTruthy(flagEnv('MERCURY_REDUCED_MOTION'))
  useNowTick(reducedMotion ? null : STAR_TICK_MS)
  if (reducedMotion) {
    return <Text color="claude">● </Text>
  }
  const frame =
    STAR_FRAMES[Math.floor(Date.now() / STAR_TICK_MS) % STAR_FRAMES.length]
  return <Text color="claude">{frame} </Text>
}
