import type * as React from 'react'
import { elementScreenLeft } from '../themedRenderer.js'
import type { DOMElement } from '../renderer/dom.js'
import type { ScrollBoxHandle } from '../renderer/elements/ScrollBox.js'
import type { MatchPosition } from '../renderer/matchPositions.js'
import type { SearchPositionsState } from '../renderer/bindings/use-search-highlight.js'
import type { useVirtualScroll } from './useVirtualScroll.js'
import type { RenderableMessage } from '../../engine/message-shapes/message.js'
import type { SearchEngineState } from './engine.js'

type HighlightArgs = {
  scrollRef: React.RefObject<ScrollBoxHandle | null>
  vsRef: { current: ReturnType<typeof useVirtualScroll> }
  scanElementRef: { current: ((el: DOMElement) => MatchPosition[]) | undefined }
  setPositionsRef: { current: ((state: SearchPositionsState | null) => void) | undefined }
}

export function highlightMessage({ scrollRef, vsRef, scanElementRef, setPositionsRef }: HighlightArgs, index: number, ordinal: number): void {
  const handle = scrollRef.current
  const el = vsRef.current.getItemElement(index)
  if (!handle || !el) return
  const positions = scanElementRef.current?.(el) ?? []
  if (positions.length === 0) return
  const rowOffset =
    handle.getViewportTop() +
    vsRef.current.getItemTop(index) -
    handle.getScrollTop()
  setPositionsRef.current?.({
    positions,
    rowOffset,
    colOffset: elementScreenLeft(el),
    currentIdx: Math.min(ordinal, positions.length - 1),
  })
}

type AdvanceArgs = {
  engineRef: { current: SearchEngineState }
  messagesRef: { current: readonly RenderableMessage[] }
  clearHighlight: () => void
  seekToMessage: (index: number, ordinal: number) => void
}

export function advanceOf({ engineRef, messagesRef, clearHighlight, seekToMessage }: AdvanceArgs, direction: 1 | -1): void {
  const engine = engineRef.current
  const count = messagesRef.current.length
  if (count === 0 || engine.total === 0) return
  let pointer = engine.messagePointer
  for (let step = 0; step < count; step++) {
    pointer = (pointer + direction + count) % count
    if ((engine.counts[pointer] ?? 0) > 0) {
      seekToMessage(
        pointer,
        direction === -1 ? Math.max(0, (engine.counts[pointer] ?? 1) - 1) : 0,
      )
      return
    }
  }
  clearHighlight()
}
