import * as React from 'react'
import { useState } from 'react'
import { Box, Text } from '../themedRenderer.js'
import { MenuFilterLine } from '../widgets/menuFold.js'
import { FAINT, IVORY } from '../theme/mercuryPalette.js'
import { truncateStartToWidth, truncateToWidth } from '../../platform/text/truncate.js'
import { stringWidth } from '../renderer/stringWidth.js'
import { wrapPlain } from '../boot-face/BootHealthScreen.js'
import { useLayoutPublish } from '../effects/effects.js'
import type { PaneWindow } from '../widgets/geometry.js'
import { framedPickerLegend } from '../../models/facts/modelPickerFooter.js'
import { headingWords, moreLineWords, type FoldState, type PickerLine, type ProviderHeading } from '../../models/facts/modelPickerGroups.js'
import type { ModelChoice, PickerFrame } from './choice.js'

type Folds = Record<string, FoldState>

function fitClauses(text: string, width: number): string {
  if (stringWidth(text) <= width) return text
  const clauses = text.split(' · ')
  for (let count = clauses.length - 1; count > 0; count--) {
    const kept = clauses.slice(0, count).join(' · ') + ' …'
    if (stringWidth(kept) <= width) return kept
  }
  return truncateToWidth(text, width)
}

export function useFramedFolds(frame: PickerFrame | undefined): Folds | undefined {
  const groups = frame?.groups.join('\n')
  const folded = frame?.folded?.join('\n')
  return React.useMemo(
    () => (frame === undefined ? undefined : Object.fromEntries(frame.groups.map(group => [group, frame.folded?.includes(group) === true ? 'folded' : 'top'] as const))),
    [groups, folded],
  )
}

export function useFramedFoldSync(framedFolds: Folds | undefined, setFolds: React.Dispatch<React.SetStateAction<Folds>>): void {
  const [seen, setSeen] = useState(framedFolds)
  if (framedFolds === seen) return
  setSeen(framedFolds)
  setFolds(current => ({ ...current, ...Object.fromEntries(Object.entries(framedFolds ?? {}).filter(([group, fold]) => seen?.[group] !== fold)) }))
}

export function useFramePublish({ frame, focusedLine, headings, filterFocus, filtering, filter }: {
  frame: PickerFrame | undefined
  focusedLine: PickerLine<ModelChoice> | undefined
  headings: Record<string, ProviderHeading> | undefined
  filterFocus: boolean
  filtering: boolean
  filter: string
}): void {
  const heading = focusedLine?.kind === 'heading' ? focusedLine : undefined
  const act = heading === undefined ? undefined : headings?.[heading.group]?.act
  const legend = frame === undefined ? '' : framedPickerLegend({
    words: frame.words,
    ...(focusedLine?.kind === 'row' && focusedLine.row.enter !== undefined ? { enter: focusedLine.row.enter } : {}),
    ...(heading !== undefined ? { heading: { fold: heading.fold === 'folded' ? 'folded' : 'open', ...(act !== undefined ? { act: act.words } : {}) } } : {}),
    ...(focusedLine?.kind === 'more' ? { more: true } : {}),
    filterFocus,
    filtering,
    chords: Object.entries(frame.chords ?? {}).map(([letter, chord]) => `ctrl+${letter} ${chord.words}`),
  })
  const line = frame === undefined || focusedLine === undefined
    ? ''
    : focusedLine.kind === 'row'
      ? (focusedLine.row.tag !== '' ? focusedLine.row.tag : focusedLine.row.name)
      : focusedLine.kind === 'heading'
        ? headingWords(headings?.[focusedLine.group], focusedLine.group, { live: focusedLine.live, ...(focusedLine.matched !== undefined ? { matched: focusedLine.matched, total: focusedLine.total ?? 0 } : {}) })
        : focusedLine.kind === 'more' ? moreLineWords(focusedLine.hidden, focusedLine.reach) : ''
  useLayoutPublish(() => { frame?.onLegend(legend) }, [legend, frame?.onLegend])
  const fitted = frame === undefined ? '' : fitClauses(line, frame.width)
  useLayoutPublish(() => { frame?.onLine?.(fitted) }, [fitted, frame?.onLine])
  useLayoutPublish(() => { frame?.onFilter?.(filter) }, [filter, frame?.onFilter])
}

export function FramedPickerBody({ frame, inner, filter, filterFocus, onFocus, accent, compact, markersOn, win, pinnedHeading, slack, lines, renderLine }: {
  frame: PickerFrame
  inner: number
  filter: string
  filterFocus: boolean
  onFocus: () => void
  accent: string
  compact: boolean
  markersOn: boolean
  win: PaneWindow
  pinnedHeading: number
  slack: number
  lines: readonly PickerLine<ModelChoice>[]
  renderLine: (line: PickerLine<ModelChoice>, idx: number) => React.ReactNode
}): React.ReactNode {
  return (
    <Box flexDirection="column" width={inner} flexShrink={0}>
      <MenuFilterLine focused={filterFocus} text={truncateStartToWidth(filter, inner - 2)} placeholder={filterFocus ? frame.words.searching : frame.words.search} accent={accent} muted={FAINT} primary={IVORY} id="model:filter" onFocus={onFocus} />
      {compact ? null : <Box height={1} />}
      {frame.note !== undefined ? wrapPlain(frame.note, inner).map((line, at) => <Text key={at} color={FAINT}>{line}</Text>) : null}
      {markersOn && win.above > 0 ? <Text color={FAINT}>  ↑ {win.above} more</Text> : null}
      {pinnedHeading >= 0 ? renderLine(lines[pinnedHeading]!, pinnedHeading) : null}
      {lines.map((line, idx) => (idx < win.start || idx >= win.end ? null : renderLine(line, idx)))}
      {slack > 0 ? <Box height={slack} flexShrink={0} /> : null}
      {markersOn && win.below > 0 ? <Text color={FAINT}>  ↓ {win.below} more</Text> : null}
    </Box>
  )
}
