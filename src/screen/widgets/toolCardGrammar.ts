
import type * as React from 'react'
import figures, { fallbackSymbols } from 'figures'
import { FAINT, SECOND } from '../theme/mercuryPalette.js'
import { GLYPH } from '../theme/glyphs.js'
import { useMercuryTokens } from './useMercuryTokens.js'
import { STATE_STYLE, stateStyleOf } from './theme.js'
import type { SnapshotState } from '../cockpit/types.js'
import type { MercuryThemeTokens } from '../theme/mercuryTokens.js'

interface CardTone {
  glyph: string
  tone: string
  marker: boolean
}

const SUCCESS_MARK = figures === fallbackSymbols ? fallbackSymbols.tick : GLYPH.check

const CARD_TO_SPINE: Record<string, SnapshotState> = {
  succeeded: 'ready',
  ok: 'ready',
  ready: 'ready',
  completed: 'ready',
  failed: 'failed',
  error: 'failed',
  absent: 'failed',
  'timed-out': 'failed',
  queued: 'starting',
  starting: 'starting',
  running: 'starting',
  waiting: 'starting',
  stopping: 'starting',
  stopped: 'off',
  cancelled: 'gated',
  busy: 'gated',
  expired: 'stale',
  unavailable: 'unavailable',
}

export function cardTone(state: string | undefined): CardTone {
  if (state === 'indeterminate') return { glyph: '?', tone: SECOND, marker: true }
  const spine = state !== undefined ? CARD_TO_SPINE[state] : undefined
  if (spine === undefined) return { glyph: '·', tone: FAINT, marker: true }
  const s = STATE_STYLE[spine]
  return spine === 'ready' ? { glyph: SUCCESS_MARK, tone: s.color, marker: false } : { glyph: s.glyph, tone: s.color, marker: true }
}

export function cardToneOf(t: MercuryThemeTokens, state: string | undefined): CardTone {
  if (state === 'indeterminate') return { glyph: '?', tone: t.textSecondary, marker: true }
  const spine = state !== undefined ? CARD_TO_SPINE[state] : undefined
  if (spine === undefined) return { glyph: '·', tone: t.textMuted, marker: true }
  const s = stateStyleOf(t, spine)
  return spine === 'ready' ? { glyph: SUCCESS_MARK, tone: s.color, marker: false } : { glyph: s.glyph, tone: s.color, marker: true }
}

export function WithCardTone({
  state,
  children,
}: {
  state: string | undefined
  children: (tone: CardTone) => React.ReactNode
}): React.ReactNode {
  const t = useMercuryTokens()
  return children(cardToneOf(t, state))
}
