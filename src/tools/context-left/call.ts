import type { ToolCall } from '../kit/tool.js'
import { type ContextFillView, contextFillView } from '../../engine/context-window/contextFill.js'
import type { ContextLeftOutput } from './ContextLeftTool.js'

const CONTEXT_LEFT_UNKNOWN_LINE = 'Context: unknown until the model has answered once; the reply that made this call is the first on record, so call again now for a measured figure.'
const CONTEXT_LEFT_NO_FOLD_LINE = 'No early fold line: autocompact is off; emergency folding can still recover an overflow unless compaction is disabled.'

const WINDOW_SOURCE_WORDS: Record<ContextFillView['windowSource'], string> = {
  operator: 'the window stated in settings',
  'live-current': "the provider's live catalogue",
  'static-pin': 'the pinned window for this model',
  capability: "the model's capability record",
  'suffix-1m': 'the [1m] suffix on the model id',
  'beta-header': 'the 1M context beta header',
  fallback: 'a conservative default, not a figure the provider stated',
}

const FILL_SOURCE_WORDS: Record<'usage' | 'estimate', string> = {
  usage: 'measured on the wire',
  estimate: 'estimated from characters',
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

function windowFigure(view: ContextFillView): string {
  return `${view.windowSource === 'fallback' ? '~' : ''}${count(view.window)}`
}

function windowWords(view: ContextFillView): string {
  const source =
    view.windowSource === 'static-pin' && view.windowPinned
      ? `${WINDOW_SOURCE_WORDS['static-pin']}, awaiting the live figure`
      : WINDOW_SOURCE_WORDS[view.windowSource]
  const reason = view.windowReason ? ` (${view.windowReason})` : ''
  return `${windowFigure(view)} tokens, ${source}${reason}`
}

function leftUntilFoldTokens(view: ContextFillView): number | null {
  if (view.usedTokens === null || view.compactAtPct === null || view.leftUntilCompactPct === null) return null
  return Math.max(0, Math.round((view.compactAtPct / 100) * view.window) - view.usedTokens)
}

function contextLeftText(view: ContextFillView): string {
  if (view.usedTokens === null || view.fillSource === null) {
    return `${CONTEXT_LEFT_UNKNOWN_LINE}\nWindow: ${windowWords(view)}.`
  }
  const source = FILL_SOURCE_WORDS[view.fillSource]
  const pct = view.usedPct === null ? '' : ` (${view.usedPct}%)`
  const lines = [
    `Context: ${count(view.usedTokens)} of ${windowFigure(view)} tokens used${pct}, ${source}.`,
    `Window: ${windowWords(view)}.`,
  ]
  const left = leftUntilFoldTokens(view)
  if (left === null || view.leftUntilCompactPct === null) {
    lines.push(CONTEXT_LEFT_NO_FOLD_LINE)
  } else {
    lines.push(`Left until the fold (autocompact): ${count(left)} tokens (${view.leftUntilCompactPct}% of the window), ${source} — the fold runs by itself at that line and the turn goes on after it.`)
  }
  return lines.join('\n')
}

function contextLeftOutput(view: ContextFillView): ContextLeftOutput {
  return {
    usedTokens: view.usedTokens,
    usedPct: view.usedPct,
    fillSource: view.fillSource,
    window: view.window,
    windowSource: view.windowSource,
    windowPinned: view.windowPinned,
    ...(view.windowReason !== undefined ? { windowReason: view.windowReason } : {}),
    compactAtPct: view.compactAtPct,
    leftUntilCompactPct: view.leftUntilCompactPct,
    leftUntilCompactTokens: leftUntilFoldTokens(view),
    text: contextLeftText(view),
  }
}

export const contextLeftCall: ToolCall<unknown, ContextLeftOutput> = async (_input, context) => {
  return { data: contextLeftOutput(contextFillView(context.messages, context.options.engineModel)) }
}
