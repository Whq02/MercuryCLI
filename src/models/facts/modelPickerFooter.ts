import { MODEL_PICKER_CONTEXT_WORDS } from './modelPickerGroups.js'

type ModelPickerFooterHeading = { fold: 'folded' | 'open' }

export type ModelPickerFooterKeys = { action?: string; window: boolean; stop?: string; share?: string; terminate?: string; support: boolean; legend?: readonly string[] }

export const SEARCH_WORDS = { select: '↑↓ select', typing: 'type to search', toSearch: 'tab to search', toRows: 'tab back to the rows', clears: 'esc clears the search' } as const

export function framedPickerLegend(opts: {
  words: { open: string; exit: string }
  enter?: string
  heading?: { fold: 'folded' | 'open'; act?: string }
  more?: boolean
  filterFocus: boolean
  filtering: boolean
  chords: readonly string[]
}): string {
  const fold = opts.heading?.fold === 'folded' ? 'unfold' : 'fold'
  const enter = opts.heading !== undefined ? opts.heading.act ?? (opts.filtering ? undefined : fold) : opts.more === true ? 'unfold' : opts.enter ?? opts.words.open
  return [
    SEARCH_WORDS.select,
    ...(opts.filterFocus ? [SEARCH_WORDS.typing] : []),
    ...(enter !== undefined ? ['↵ ' + enter] : []),
    ...(opts.filtering ? [] : ['→ ← fold']),
    opts.filterFocus ? SEARCH_WORDS.toRows : SEARCH_WORDS.toSearch,
    ...opts.chords,
    opts.filtering ? SEARCH_WORDS.clears : opts.words.exit,
    'pgup/pgdn page',
  ].join(' · ')
}

export const MODEL_PICKER_EXIT_WORDS = 'esc or click outside closes'
const MODEL_PICKER_SHORT_EXIT_WORDS = 'esc closes'
const MODEL_PICKER_WINDOW_WORDS = '←→ window'
const MODEL_PICKER_SUPPORT_WORDS = 'c copies the support line'

export function modelPickerFooter(
  opts: {
    gated: boolean
    pending?: boolean
    enableFlag?: string
    heading?: ModelPickerFooterHeading
    more?: boolean
    filterFocus?: boolean
    filtering?: boolean
    keys?: ModelPickerFooterKeys
  },
  innerWidth: number,
): string {
  const keys = opts.heading === undefined && opts.filterFocus !== true ? opts.keys : undefined
  if (keys?.legend !== undefined) return keys.legend.join(' · ')
  const head = SEARCH_WORDS.select
  const tail = opts.filtering ? SEARCH_WORDS.clears : MODEL_PICKER_EXIT_WORDS
  const action = opts.heading !== undefined
    ? opts.heading.fold === 'folded' ? '↵ unfold' : '↵ fold'
    : opts.more === true
      ? '↵ unfold'
      : opts.gated
        ? `gated${opts.enableFlag ? ` (${opts.enableFlag})` : ''}`
        : '↵ switch'
  const middle = keys !== undefined
    ? [
        { text: keys.action ?? '', show: keys.action !== undefined, drop: 0 },
        { text: MODEL_PICKER_WINDOW_WORDS, show: keys.window, drop: 1 },
        { text: keys.stop ?? '', show: keys.stop !== undefined, drop: 2 },
        { text: keys.share ?? '', show: keys.share !== undefined, drop: 3 },
        { text: keys.terminate ?? '', show: keys.terminate !== undefined, drop: 2.2 },
        { text: MODEL_PICKER_SUPPORT_WORDS, show: keys.support, drop: 2.5 },
        { text: SEARCH_WORDS.toSearch, show: true, drop: 4 },
      ]
    : [
        { text: SEARCH_WORDS.typing, show: opts.filterFocus === true, drop: 0 },
        { text: action, show: opts.pending !== true, drop: 1 },
        { text: MODEL_PICKER_CONTEXT_WORDS, show: opts.filterFocus !== true && opts.more !== true, drop: 3 },
        { text: '→ ← fold', show: opts.filterFocus !== true, drop: 2 },
        { text: SEARCH_WORDS.toSearch, show: opts.filterFocus !== true, drop: 4 },
        { text: SEARCH_WORDS.toRows, show: opts.filterFocus === true, drop: 2 },
      ]
  const shortenBelow = keys !== undefined && tail === MODEL_PICKER_EXIT_WORDS ? 4 : -1
  const join = (parts: string[]): string => parts.join(' · ')
  let shown = middle.filter(s => s.show)
  let exit = tail
  const fits = (): boolean => join([head, ...shown.map(s => s.text), exit]).length <= innerWidth
  while (!fits() && shown.length > 0) {
    let victim = 0
    for (let k = 1; k < shown.length; k++) if (shown[k]!.drop > shown[victim]!.drop) victim = k
    if (shown[victim]!.drop < shortenBelow && exit === MODEL_PICKER_EXIT_WORDS) {
      exit = MODEL_PICKER_SHORT_EXIT_WORDS
      continue
    }
    shown = shown.filter((_, k) => k !== victim)
  }
  const line = join([head, ...shown.map(s => s.text), exit])
  return line.length <= innerWidth || opts.filterFocus ? line : join([head, ...shown.map(s => s.text), MODEL_PICKER_SHORT_EXIT_WORDS])
}
