import type { CatalogueDoorFacet, PickerColumns } from '../../models/facts/modelPickerGroups.js'
import type { EngineChoice } from '../local-engine/engineRows.js'
import type { CardTone } from './RowCard.js'

export type PickerCell = { text: string; tone?: CardTone }
type PickerCells = { id: PickerCell; state: PickerCell; tail: PickerCell; dim?: boolean }
export type PickerAct = { value: string; words: string }
export type PickerFrame = {
  width: number
  rows: number
  words: { search: string; searching: string; open: string; exit: string }
  columns: (rowWidth: number) => PickerColumns
  groups: readonly string[]
  folded?: readonly string[]
  landing?: string
  note?: string
  chords?: Readonly<Record<string, PickerAct>>
  onLegend: (legend: string) => void
  onLine?: (line: string) => void
  onFilter?: (text: string) => void
}

export const fmtCtx = (n: number, local = false): string =>
  local && n > 0 && n % 1_048_576 === 0
    ? `${n / 1_048_576}M`
    : local && n > 0 && n % 1024 === 0
      ? `${n / 1024}k`
      : n >= 1_000_000
        ? `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
        : `${Math.round(n / 1000)}k`
export type ModelChoice = {
  id: string
  name: string
  tag: string
  ctx: string
  ctxBase?: string
  ctx1m?: string
  group: string
  door?: string
  gated?: boolean
  pending?: boolean
  enableFlag?: string
  gatedReason?: string
  action?: boolean
  searchableAction?: boolean
  expand?: CatalogueDoorFacet
  choice?: string
  rest?: boolean
  key?: string
  foundBy?: string
  engine?: EngineChoice
  cells?: PickerCells
  enter?: string
}
