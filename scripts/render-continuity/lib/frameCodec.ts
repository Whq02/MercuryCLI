import type { AnsiCode } from '@alcalzone/ansi-tokenize'
import {
  CellWidth,
  CharPool,
  HyperlinkPool,
  type Screen,
  type StylePool,
  cellAtIndex,
  createScreen,
  setCellAt,
} from '../../../src/screen/renderer/cell-grid.ts'
import type { Diff, Frame } from '../../../src/screen/renderer/frame.ts'

type Runs = Array<[number, number]>

export type RowCode = { t: string; m?: Runs; s?: Runs; l?: Runs; w?: Runs }

export type ScreenCode = { w: number; h: number; rows: RowCode[]; d?: [number, number, number, number]; f?: Runs }

export type FrameCode = { s: number; v: [number, number]; c: [number, number, boolean]; h?: [number, number, number]; p?: true }

export type CallCode =
  | { m: 'render'; prev: FrameCode; next: FrameCode; alt: boolean; decstbm: boolean; caret: [number, number] | null }
  | { m: 'overwriteAlt'; next: FrameCode; caret: [number, number] | null }
  | { m: 'holdingClipPaint'; frame: FrameCode; cols: number; rows: number }

export type CodeTables = { styles: Array<Array<[string, string]>>; links: string[]; screens: ScreenCode[] }

export type Step = { size?: [number, number]; bytes: string }

export type Chunk = { step: number; raw: string } | { step: number; call?: CallCode; before: Diff; after: Diff; sync: boolean }

export type Take = { steps: Step[]; chunks: Chunk[]; tables: CodeTables }

export type Plant = { scene: string; what: 'glyph' | 'fg'; step: number; row: number; col: number; steps: Step[] }

export type SeatAnswer = { profile: string; takes: Record<string, Take>; rows: Record<string, Record<string, Step[]>>; plants: Plant[]; faults: string[] }

export class FrameEncoder {
  readonly tables: CodeTables = { styles: [[]], links: [], screens: [] }
  private readonly styleAt = new Map<string, number>([['[]', 0]])
  private readonly linkAt = new Map<string, number>()
  private readonly screenAt = new Map<string, number>()

  constructor(private readonly pool: StylePool) {}

  private style(styleId: number): number {
    const codes = this.pool.get(styleId).map((code): [string, string] => [code.code, code.endCode])
    const key = JSON.stringify(codes)
    let at = this.styleAt.get(key)
    if (at === undefined) {
      at = this.tables.styles.push(codes) - 1
      this.styleAt.set(key, at)
    }
    return at
  }

  private link(uri: string | undefined): number {
    if (uri === undefined) return 0
    let at = this.linkAt.get(uri)
    if (at === undefined) {
      at = this.tables.links.push(uri)
      this.linkAt.set(uri, at)
    }
    return at
  }

  private row(screen: Screen, y: number): RowCode {
    const cells = Array.from({ length: screen.width }, (_, x) => cellAtIndex(screen, y * screen.width + x))
    let end = cells.length
    while (end > 0) {
      const cell = cells[end - 1]!
      if (cell.char !== ' ' || cell.hyperlink !== undefined || cell.width !== CellWidth.Narrow || this.style(cell.styleId) !== 0) break
      end--
    }
    const code: RowCode = { t: '' }
    const push = (key: 'm' | 's' | 'l' | 'w', x: number, value: number): void => {
      ;(code[key] ??= []).push([x, value])
    }
    let style = 0
    let link = 0
    for (let x = 0; x < end; x++) {
      const cell = cells[x]!
      code.t += cell.char
      if (cell.char.length !== 1) push('m', x, cell.char.length)
      const cellStyle = this.style(cell.styleId)
      if (cellStyle !== style) push('s', x, (style = cellStyle))
      const cellLink = this.link(cell.hyperlink)
      if (cellLink !== link) push('l', x, (link = cellLink))
      if (cell.width !== CellWidth.Narrow) push('w', x, cell.width)
    }
    return code
  }

  screen(screen: Screen): number {
    const code: ScreenCode = { w: screen.width, h: screen.height, rows: Array.from({ length: screen.height }, (_, y) => this.row(screen, y)) }
    const damage = screen.damage
    if (damage !== undefined) code.d = [damage.x, damage.y, damage.width, damage.height]
    const folds: Runs = []
    for (let y = 0; y < screen.height; y++) if (screen.softWrap[y]) folds.push([y, screen.softWrap[y]!])
    if (folds.length > 0) code.f = folds
    const key = JSON.stringify(code)
    let at = this.screenAt.get(key)
    if (at === undefined) {
      at = this.tables.screens.push(code) - 1
      this.screenAt.set(key, at)
    }
    return at
  }

  frame(frame: Frame): FrameCode {
    const code: FrameCode = { s: this.screen(frame.screen), v: [frame.viewport.width, frame.viewport.height], c: [frame.cursor.x, frame.cursor.y, frame.cursor.visible] }
    if (frame.scrollHint) code.h = [frame.scrollHint.top, frame.scrollHint.bottom, frame.scrollHint.delta]
    if (frame.scrollDrainPending) code.p = true
    return code
  }
}

const runValue = (runs: Runs | undefined, x: number, fallback: number): number => {
  let value = fallback
  for (const [at, held] of runs ?? []) {
    if (at > x) break
    value = held
  }
  return value
}

export class FrameDecoder {
  readonly charPool = new CharPool()
  readonly hyperlinkPool = new HyperlinkPool()
  private readonly styleIds: number[]

  constructor(private readonly tables: CodeTables, readonly stylePool: StylePool) {
    this.styleIds = tables.styles.map(codes => stylePool.intern(codes.map(([code, endCode]): AnsiCode => ({ type: 'ansi', code, endCode }))))
  }

  screen(at: number): Screen {
    const code = this.tables.screens[at]
    if (code === undefined) throw new Error(`the corpus names screen ${at}, which its table does not hold; record the corpus again`)
    const screen = createScreen(code.w, code.h, this.stylePool, this.charPool, this.hyperlinkPool)
    code.rows.forEach((row, y) => {
      const lengths = new Map(row.m ?? [])
      const widths = new Map(row.w ?? [])
      for (let x = 0, offset = 0; offset < row.t.length || widths.has(x); x++) {
        const length = lengths.get(x) ?? 1
        const char = row.t.slice(offset, offset + length)
        offset += length
        const width = (widths.get(x) ?? CellWidth.Narrow) as CellWidth
        if (width === CellWidth.SpacerTail) continue
        const link = runValue(row.l, x, 0)
        setCellAt(screen, x, y, { char, width, styleId: this.styleIds[runValue(row.s, x, 0)]!, hyperlink: link === 0 ? undefined : this.tables.links[link - 1] })
      }
    })
    screen.damage = code.d === undefined ? undefined : { x: code.d[0], y: code.d[1], width: code.d[2], height: code.d[3] }
    for (const [y, value] of code.f ?? []) screen.softWrap[y] = value
    return screen
  }

  frame(code: FrameCode): Frame {
    return {
      screen: this.screen(code.s),
      viewport: { width: code.v[0], height: code.v[1] },
      cursor: { x: code.c[0], y: code.c[1], visible: code.c[2] },
      ...(code.h === undefined ? {} : { scrollHint: { top: code.h[0], bottom: code.h[1], delta: code.h[2] } }),
      ...(code.p === undefined ? {} : { scrollDrainPending: true }),
    }
  }
}
