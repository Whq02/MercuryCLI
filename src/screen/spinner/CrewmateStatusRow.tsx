import React, { useContext, useRef } from 'react'
import { Box, Text } from '../themedRenderer.js'
import { WorkCapsuleContext } from '../widgets/WorkCapsule.js'
import { useNowTick } from '../widgets/components.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { GLYPH } from '../theme/glyphs.js'
import type { CrewmateInView } from '../tasks/useCrewmateView.js'
import {
  CREW_ASK_WAIT_WORDS,
  crewOperatorPauseParts,
  crewPhaseWords,
  crewStateLabel,
  type CrewmateFacts,
} from '../../engine/connector/crewFacts.js'
import { IDLE_TURN_FACTS, type LiveTurnFactsV1 } from '../../engine/connector/seatLive.js'
import { pauseCountdownWords } from '../../engine/tasks/local-agent/crewmatePause.js'
import type { CrewmateWaitV1 } from '../../engine/tasks/local-agent/crewmateWait.js'
import { formatDuration, formatTokens } from '../../platform/text/format.js'
import { SpinnerWithVerb } from './Spinner.js'
import { LIVE_CHARS_PER_TOKEN } from './liveCounterWords.js'
import type { SpinnerMode } from './spinnerMode.js'

const CREWMATE_WORKING_VERB = 'Working'

function crewmateSpinnerMode(phase: CrewmateWaitV1 | null): SpinnerMode {
  if (phase === null || phase.phase === 'reasoning') return 'thinking'
  if (phase.phase === 'streaming') return 'responding'
  if (phase.phase === 'tool') return 'tool-use'
  return 'requesting'
}

function crewmateTurnFacts(facts: CrewmateFacts | null): LiveTurnFactsV1 {
  if (facts === null) return IDLE_TURN_FACTS
  const wire = facts.tokens?.output ?? null
  const streamed = facts.phase?.streamedChars ?? 0
  const hasStreamed = Number.isFinite(streamed) && streamed > 0
  const baseChars = wire !== null && wire > 0 ? wire * LIVE_CHARS_PER_TOKEN : 0
  const totalChars = hasStreamed ? baseChars + streamed : 0
  const reasoning = facts.phase?.phase === 'reasoning'
  return {
    replyChars: reasoning ? 0 : totalChars,
    thinkingChars: reasoning ? totalChars : 0,
    wireOutputTokens: wire,
    firstByteAtMs: (wire !== null && wire > 0) || hasStreamed ? facts.startedAt : null,
    wait: null,
  }
}

function staticRowPresentation(
  facts: CrewmateFacts,
  operatorPaused: boolean,
  nowMs: number,
  tokens: ReturnType<typeof useMercuryTokens>,
): { glyph: string; color: string; label: string } {
  if (operatorPaused) {
    return { glyph: GLYPH.pending, color: tokens.warning, label: 'Paused by operator · p resumes' }
  }
  if (facts.running) {
    if (facts.pendingAsks > 0) {
      return { glyph: GLYPH.pending, color: tokens.warning, label: CREW_ASK_WAIT_WORDS }
    }
    if (facts.state === 'idle') {
      return { glyph: GLYPH.pending, color: tokens.textMuted, label: crewStateLabel(facts) }
    }
    const waitWords = crewPhaseWords(facts, nowMs)
    if (waitWords !== null) {
      return { glyph: GLYPH.pending, color: tokens.warning, label: waitWords }
    }
  }
  if (facts.state === 'paused') {
    const pause = facts.paused
    if (pause === null) return { glyph: GLYPH.pending, color: tokens.warning, label: 'Paused' }
    const retry =
      pause.resumesAtMs === undefined
        ? ''
        : pause.resumesAtMs <= nowMs
          ? ' · resuming now'
          : ` · retries in ${pauseCountdownWords(pause.resumesAtMs - nowMs)}`
    return { glyph: GLYPH.pending, color: tokens.warning, label: `Paused · ${pause.why}${retry}` }
  }
  if (facts.state === 'failed') return { glyph: GLYPH.fail, color: tokens.failure, label: 'Failed' }
  if (facts.state === 'stopped') return { glyph: GLYPH.fail, color: tokens.warning, label: 'Stopped' }
  if (facts.state === 'interrupted') return { glyph: GLYPH.fail, color: tokens.warning, label: 'Interrupted' }
  return { glyph: GLYPH.done, color: tokens.textMuted, label: 'Done' }
}

export function CrewmateStatusRow({
  crewmate,
  compact,
  verbose,
}: {
  crewmate: CrewmateInView
  compact: boolean
  verbose: boolean
}): React.ReactNode {
  const facts = crewmate.facts
  const operatorPaused = facts !== null && crewOperatorPauseParts(facts) !== null
  const waitingOrIdle =
    facts !== null &&
    (operatorPaused ||
      facts.state === 'idle' ||
      facts.pendingAsks > 0 ||
      facts.wait !== null ||
      facts.phase?.phase === 'retry')
  const working = facts === null || (facts.running && !waitingOrIdle)
  const inWorkCapsule = useContext(WorkCapsuleContext)
  const tokens = useMercuryTokens()

  const startTimeRef = useRef(facts !== null && facts.startedAt > 0 ? facts.startedAt : Date.now())
  const totalPausedMsRef = useRef(0)
  const pauseStartTimeRef = useRef<number | null>(null)
  const responseLengthRef = useRef(0)
  const outputTokensRef = useRef<number | null>(null)
  const liveTurnFactsRef = useRef<LiveTurnFactsV1>(IDLE_TURN_FACTS)

  if (facts !== null && facts.startedAt > 0) startTimeRef.current = facts.startedAt
  const liveFacts = crewmateTurnFacts(facts)
  responseLengthRef.current = liveFacts.replyChars + liveFacts.thinkingChars
  outputTokensRef.current = liveFacts.wireOutputTokens
  liveTurnFactsRef.current = liveFacts

  const needsTick =
    !working &&
    facts !== null &&
    (facts.running || (facts.state === 'paused' && facts.paused?.resumesAtMs !== undefined))
  const now = useNowTick(needsTick ? 1000 : null)

  if (working) {
    return (
      <SpinnerWithVerb
        compact={compact}
        mode={crewmateSpinnerMode(facts?.phase ?? null)}
        loadingStartTimeRef={startTimeRef}
        totalPausedMsRef={totalPausedMsRef}
        pauseStartTimeRef={pauseStartTimeRef}
        responseLengthRef={responseLengthRef}
        outputTokensRef={outputTokensRef}
        liveTurnFactsRef={liveTurnFactsRef}
        overrideMessage={CREWMATE_WORKING_VERB}
        spinnerTip={null}
        hideTail
        verbose={verbose}
        hasActiveTools={false}
        activeToolCount={0}
      />
    )
  }

  const { glyph, color, label } = staticRowPresentation(facts, operatorPaused, now, tokens)
  const elapsed = formatDuration(Math.max(0, (facts.endedAt ?? now) - facts.startedAt))
  const out = facts.tokens?.output ?? null
  const tokenText = out !== null && out > 0 ? `↓ ${formatTokens(out)}` : null
  const meta = tokenText !== null ? `${elapsed} · ${tokenText}` : elapsed

  return (
    <Box flexDirection="row" height={1} width="100%" marginTop={compact || inWorkCapsule ? 0 : 1}>
      <Box flexShrink={1} minWidth={0}>
        <Text color={color} wrap="truncate-end">
          {glyph} {label}
        </Text>
      </Box>
      {meta !== '' ? (
        <Box flexShrink={0}>
          <Text dimColor>{compact ? ` · ${meta}` : ` (${meta})`}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
