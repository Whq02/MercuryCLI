
import { getSdkBetas } from '../../boot/process-state/processState.js'
import { calculateTokenWarningState, isAutoFoldEnabled } from '../compaction-window/autoFoldWindow.js'
import { knownFoldLine } from '../compaction/windowHold.js'
import type { Message } from '../message-shapes/message.js'
import { contextFillPercent } from '../compaction-window/contextFill.js'
import { type ContextResolution, resolveContextWindow } from '../../models/facts/capabilities.js'
import { contextFill } from './contextTokenCount.js'
import { localContextSourceWords, localRecordFor } from '../../models/roads/local/localCatalogue.js'
import { formatModelWindow } from '../../platform/text/format.js'

export interface ContextFillView {
  usedTokens: number | null
  usedPct: number | null
  fillSource: 'usage' | 'estimate' | null
  window: number
  windowSource: ContextResolution['source']
  windowPinned: boolean
  windowReason?: string
  compactAtPct: number | null
  leftUntilCompactPct: number | null
}

function resolveDisplayedContextWindow(model: string): ContextResolution {
  const resolution = resolveContextWindow(model, getSdkBetas())
  const served = localRecordFor(model)?.contextWindow
  return served?.source === 'served'
    ? { ...resolution, effectiveWindow: served.tokens, source: 'live-current', fallbackReason: `local server context: ${localContextSourceWords(served.source)}` }
    : resolution
}

export function displayedContextWindowOf(model: string): number {
  return resolveDisplayedContextWindow(model).effectiveWindow
}

export function contextFillView(messages: readonly Message[], model: string): ContextFillView {
  const resolution = resolveDisplayedContextWindow(model)
  const window = resolution.effectiveWindow
  const fill = contextFill(messages, model)
  const hasResponse = messages.some(message => message.type === 'assistant')
  const usedTokens = fill.source === 'usage' || hasResponse ? fill.tokens : null
  const { used } = contextFillPercent(usedTokens, window)
  let compactAtPct: number | null = null
  let leftUntilCompactPct: number | null = null
  try {
    const foldLine = isAutoFoldEnabled() && window > 0 ? knownFoldLine(model, usedTokens) : null
    if (foldLine !== null) {
      compactAtPct = Math.min(100, (foldLine / window) * 100)
      if (usedTokens !== null) leftUntilCompactPct = calculateTokenWarningState(usedTokens, model, undefined, foldLine).pctLeft ?? null
    }
  } catch {
    compactAtPct = null
    leftUntilCompactPct = null
  }
  return {
    usedTokens,
    usedPct: used,
    fillSource: usedTokens === null ? null : fill.source,
    window,
    windowSource: resolution.source,
    windowPinned: resolution.source === 'static-pin' && resolution.pinAwaitingLive === true,
    ...(resolution.fallbackReason ? { windowReason: resolution.fallbackReason } : {}),
    compactAtPct,
    leftUntilCompactPct,
  }
}

export function foldLineOfView(view: { compactAtPct: number | null; window: number }): number | null {
  return view.compactAtPct === null ? null : Math.round((view.compactAtPct / 100) * view.window)
}

export function contextWindowLabel(window: number, windowSource: ContextResolution['source'] | null, windowPinned = false, local = false): string {
  if (!(window > 0)) return '—'
  return `${windowSource === 'fallback' ? '~' : ''}${formatModelWindow(window, local)}${windowPinned ? ' pin' : ''}`
}

export function contextPercentLabel(usedPct: number | null, fillSource: 'usage' | 'estimate' | null): string {
  if (usedPct === null) return '—'
  return `${fillSource === 'estimate' ? '≈' : ''}${Math.round(usedPct)}%`
}
