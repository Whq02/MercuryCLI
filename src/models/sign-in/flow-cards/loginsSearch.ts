import { useState } from 'react'
import type { useInput } from '../../../screen/themedRenderer.js'
import { useLayoutClaim } from '../../../screen/effects/effects.js'
import type { SettingsPopupFrame } from '../../../screen/settings/Settings.js'
import { decodeNavKey } from '../../../screen/widgets/navSemantics.js'
import { useOpenEventGate } from '../../../screen/widgets/useOpenEventGate.js'
import { filterKeys, searchKeys } from '../../../screen/model-picker/keys.js'
import { SEARCH_WORDS } from '../../facts/modelPickerFooter.js'
import { MODEL_PICKER_FILTER_PLACEHOLDER, MODEL_PICKER_SEARCH_PLACEHOLDER, matchWords } from '../../facts/modelPickerGroups.js'

type InputArgs = Parameters<Parameters<typeof useInput>[0]>

export type LoginsSearch = {
  filter: string
  filterFocus: boolean
  kept: string | undefined
  placeholder: string
  setFilterFocus: (focus: boolean) => void
  onKey: (input: string, key: InputArgs[1], event: InputArgs[2], rowKey: boolean) => boolean
}

export function useLoginsSearch(focusedValue: () => string | undefined): LoginsSearch {
  const [filter, setFilter] = useState('')
  const [filterFocus, setFilterFocus] = useState(false)
  const [kept, setKept] = useState<string | undefined>(undefined)
  const pastOpenEvent = useOpenEventGate()
  const setFilterText = (text: string): void => {
    setKept(focusedValue())
    setFilter(text)
  }
  const onKey: LoginsSearch['onKey'] = (input, key, event, rowKey) => {
    const keys = { rowAxis: decodeNavKey(input, key, { orientation: 'vertical', tabFocus: true }), filter, setFilterText, filterFocus, setFilterFocus, pastOpenEvent }
    if (searchKeys(event, keys)) return true
    if (rowKey && !filterFocus) return false
    filterKeys(input, key, event, keys)
    return event.didStopImmediatePropagation()
  }
  return { filter, filterFocus, kept, placeholder: loginsSearchPlaceholder(filterFocus), setFilterFocus, onKey }
}

export function loginsSearchPlaceholder(focused: boolean): string {
  return focused ? MODEL_PICKER_SEARCH_PLACEHOLDER : MODEL_PICKER_FILTER_PLACEHOLDER
}

export function loginsSearchCount(search: Pick<LoginsSearch, 'filter'>, shown: number, total: number): string | null {
  return search.filter.trim() === '' ? null : matchWords(shown, total)
}

export function loginsSearchLegend(search: Pick<LoginsSearch, 'filter' | 'filterFocus'>, face: { action: string; keys?: readonly string[]; exit: string; paged?: boolean; width?: number }): string {
  const focused = search.filterFocus
  const parts = [
    { text: 'pgup/pgdn page', show: face.paged !== false, drop: 5 },
    { text: SEARCH_WORDS.typing, show: focused, drop: 0 },
    { text: face.action, show: true, drop: 1 },
    ...(face.keys ?? []).map(text => ({ text, show: !focused, drop: 3 })),
    { text: focused ? SEARCH_WORDS.toRows : SEARCH_WORDS.toSearch, show: true, drop: focused ? 2 : 4 },
  ]
  const tail = search.filter.trim() === '' ? face.exit : SEARCH_WORDS.clears
  const line = (shown: typeof parts): string => [SEARCH_WORDS.select, ...shown.map(part => part.text), tail].join(' · ')
  let shown = parts.filter(part => part.show)
  while (face.width !== undefined && line(shown).length > face.width && shown.length > 0) {
    const victim = shown.reduce((at, part, k) => (part.drop > shown[at]!.drop ? k : at), 0)
    shown = shown.filter((_, k) => k !== victim)
  }
  return line(shown)
}

export function firstRunLoginsLegend(search: Pick<LoginsSearch, 'filter' | 'filterFocus'> = { filter: '', filterFocus: false }): string {
  return loginsSearchLegend(search, { action: '↵ choose', keys: ['s skip'], exit: 'esc back', paged: false })
}

const LOGINS_PICK_HINT = '↑↓ move · pgup/pgdn page · ↵ select · esc back · click outside closes'

export function usePublishLoginsSearch(frame: SettingsPopupFrame | null, onLegend: ((legend: string | null) => void) | undefined, view: { search: LoginsSearch | null; picking: boolean; count: string | null; skip: boolean }): void {
  const { search, picking, count, skip } = view
  const legend = search === null ? null : frame !== null ? loginsSearchLegend(search, { action: '↵ sign in', exit: 'esc back · click outside closes' }) : skip ? firstRunLoginsLegend(search) : loginsSearchLegend(search, { action: '↵ sign in', exit: 'esc back', paged: false })
  useLayoutClaim(() => {
    if (frame === null) return
    frame.setHint(legend ?? (picking ? LOGINS_PICK_HINT : null))
    frame.setSubtitle(count)
    return () => {
      frame.setHint(null)
      frame.setSubtitle(null)
    }
  }, [frame, legend, picking, count])
  const shown = search === null ? null : { focused: search.filterFocus, text: search.filter, placeholder: search.placeholder }
  const focus = search?.setFilterFocus
  const pin = frame?.setSearch
  useLayoutClaim(() => {
    if (pin === undefined || shown === null || focus === undefined) return
    pin({ ...shown, onFocus: () => focus(true) })
    return () => pin(null)
  }, [pin, shown?.focused, shown?.text, shown?.placeholder, focus])
  useLayoutClaim(() => {
    if (frame !== null || onLegend === undefined) return
    onLegend(legend)
    return () => onLegend(null)
  }, [frame, onLegend, legend])
}
