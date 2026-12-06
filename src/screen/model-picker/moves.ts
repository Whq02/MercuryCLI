import type * as React from 'react'
import { focusedOptionSupports1m, stripContext1m, withContext1m } from '../../models/catalogue/modelOptions.js'
import { has1mContext } from '../../engine/compaction-window/contextFill.js'
import {
  composePickerLines,
  firstRowIndex,
  headingIndexOf,
  isCuratedGroup,
  isCursorStop,
  rowKey,
  type FoldState,
  type PickerGroup,
  type PickerLine,
  type ProviderHeading,
} from '../../models/facts/modelPickerGroups.js'
import type { EngineAct } from '../local-engine/engineRows.js'
import { parseGptModelId, withGptServedWindowSuffix } from '../../models/roads/openai/openaiCatalogue.js'
import type { ModelChoice } from './choice.js'

type Setter<T> = React.Dispatch<React.SetStateAction<T>>

type CursorArgs = {
  setI: Setter<number>
  setCtxNotice: Setter<string | null>
  setWindowTyping: Setter<string | null>
  setStopConfirm: Setter<string | null>
  lines: PickerLine<ModelChoice>[]
  setContext1m: Setter<boolean>
  ctxStateOf: (p: string | undefined) => boolean
  groups: PickerGroup<ModelChoice>[]
  folds: Record<string, FoldState>
  setFolds: Setter<Record<string, FoldState>>
  fullRowsOf: (group: string) => ModelChoice[] | undefined
  setFilter: Setter<string>
  focusedModel: ModelChoice | undefined
  currentKey: string | undefined
  filter: string
}

export function pickerCursor({ setI, setCtxNotice, setWindowTyping, setStopConfirm, lines, setContext1m, ctxStateOf, groups, folds, setFolds, fullRowsOf, setFilter, focusedModel, currentKey, filter }: CursorArgs) {
  const selectRow = (n: number): void => {
    setI(n)
    setCtxNotice(null)
    setWindowTyping(null)
    setStopConfirm(null)
    const line = lines[n]
    if (line?.kind === 'row') setContext1m(ctxStateOf(line.row.id))
  }
  const landOn = (next: PickerLine<ModelChoice>[], preferKey: string | undefined, fallbackGroup?: string): void => {
    let at = preferKey === undefined ? -1 : next.findIndex(line => line.kind === 'row' && line.key === preferKey)
    if (at < 0 && fallbackGroup !== undefined) at = headingIndexOf(next, fallbackGroup)
    if (at < 0) at = firstRowIndex(next)
    if (at < 0) at = Math.max(0, next.findIndex(line => isCursorStop(line)))
    setI(at)
    setCtxNotice(null)
    setWindowTyping(null)
    setStopConfirm(null)
    const line = next[at]
    if (line?.kind === 'row') setContext1m(ctxStateOf(line.row.id))
  }
  const setFilterText = (text: string): void => {
    const next = composePickerLines(groups, folds, text, fullRowsOf)
    setFilter(text)
    const keep = focusedModel !== undefined ? rowKey(focusedModel) : undefined
    landOn(next, text.trim() === '' ? (keep ?? currentKey) : keep)
  }
  const setFold = (group: string, fold: FoldState, keep?: string, reveal = false): void => {
    const nextFolds = { ...folds, [group]: fold }
    const next = composePickerLines(groups, nextFolds, filter, fullRowsOf)
    setFolds(nextFolds)
    const own = groups.find(candidate => candidate.group === group)
    const revealed = keep === undefined && fold !== 'folded' && own !== undefined && (reveal || isCuratedGroup(own))
      ? next.find(line => line.kind === 'row' && line.row.group === group && !lines.some(seen => seen.kind === 'row' && seen.key === line.key))
      : undefined
    landOn(next, revealed?.kind === 'row' ? revealed.key : keep, group)
  }
  return { selectRow, setFilterText, setFold }
}

type ActsArgs = Pick<CursorArgs, 'setCtxNotice' | 'setStopConfirm' | 'lines'> &
  Pick<ReturnType<typeof pickerCursor>, 'setFold'> & {
    setEngineWindows: Setter<Record<string, number>>
    onSelect: ((id: string, door?: string) => void) | undefined
    onEngine: ((act: EngineAct) => void) | undefined
    i: number
    filtering: boolean
    context1m: boolean
    focusedGptToggle: boolean
    headings: Record<string, ProviderHeading> | undefined
  }

export function pickerActs({ setEngineWindows, setStopConfirm, onSelect, onEngine, lines, i, filtering, setFold, setCtxNotice, context1m, focusedGptToggle, headings }: ActsArgs) {
  const stepWindow = (window: { rungs: readonly number[]; at: number; repo: string }, step: 1 | -1): void => {
    const at = window.rungs.indexOf(window.at)
    const next = window.rungs[Math.max(0, Math.min(window.rungs.length - 1, (at < 0 ? 0 : at) + step))]
    if (next === undefined || next === window.at) return
    setEngineWindows(prev => ({ ...prev, [window.repo]: next }))
    setStopConfirm(null)
  }
  const engineEnter = (m: ModelChoice): void => {
    const enter = m.engine?.keys.enter
    if (enter === undefined) return
    if (enter.act.kind === 'switch') onSelect?.(enter.act.id)
    else onEngine?.(enter.act)
  }
  const groupHidden = (group: string): boolean => lines.some(line => line.kind === 'more' && line.group === group)
  const commitCurrent = (): void => {
    const line = lines[i]
    if (!line) return
    if (line.kind === 'heading') {
      const act = headings?.[line.group]?.act
      if (act !== undefined) {
        onSelect?.(act.value)
        return
      }
      if (filtering) return
      setFold(line.group, line.fold === 'folded' ? 'top' : 'folded')
      return
    }
    if (line.kind === 'more') {
      setFold(line.group, 'full', undefined, true)
      return
    }
    if (line.kind !== 'row') return
    const m = line.row
    if (m.engine !== undefined) {
      engineEnter(m)
      return
    }
    if (!onSelect) return
    if (m.gated || m.pending) {
      if (m.gatedReason) setCtxNotice(m.pending ? m.gatedReason : `${m.gatedReason} — not selectable`)
      return
    }
    const p = m.id
    if (p && focusedOptionSupports1m(p)) {
      const base = stripContext1m(p)
      onSelect(context1m === has1mContext(p) ? m.id : (context1m ? withContext1m(base) : base), m.door)
    } else if (p && parseGptModelId(p) && focusedGptToggle) {
      onSelect(context1m ? m.id : withGptServedWindowSuffix(m.id), m.door)
    } else {
      onSelect(m.id, m.door)
    }
  }
  return { stepWindow, groupHidden, commitCurrent }
}
