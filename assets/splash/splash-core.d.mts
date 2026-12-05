export interface SplashHintSegment {
  key: string
  label: string
  tone: 'ivory' | 'faint'
}

export interface SplashCardRow {
  label: string
  ctx: string
  dim?: boolean
}

export interface SplashComposeOpts {
  cardRows: SplashCardRow[]
  cardSel: number
  hintSegments: SplashHintSegment[]
  tinyHint: string
  stripLines: (width: number) => string[]
  hintCinematic?: boolean
  glowWord?: GlowPhase | null
}

export interface GlowPhase {
  peakCell: number
  gainLevel: number
  radiusCells: number
}

export interface SplashAccentFamily {
  main: number[]
  deep: number[]
  soft: number[]
  ramp: number[][]
  t256: number
  t256deep: number
  t256mid?: number
  t16?: number
  t16deep?: number
  t16mid?: number
  wordR256?: number[]
  wordD256?: number[]
  key?: string
}

export interface SplashStripChips {
  model: string
  dir: string
}

export interface SplashProjectRow {
  base: string
  ageMs: number
  dirShown: string
}

export interface BootMenuEntry {
  label: string
  detailLabel?: string
  group: string
  groupTitle?: string
  summary: string
  valueLabel: string
  valueIsDefault: boolean
  pinnedVal: string | null
  detail: { controls: string; on: readonly string[]; off: readonly string[] } | null
  detailExtra?: readonly string[]
  inert?: boolean
}

export interface BootMenuSummaryRow {
  key: string
  value: string
  tone?: 'cream' | 'faint' | 'teal' | 'amber' | 'crimson'
}

export interface BootMenuData {
  entries: BootMenuEntry[]
  selIdx: number
  summary?: { profile: string; harness: string }
  environment: { model: string; critter: string; critterHue: string | null; dirBase: string; dirTail: string }
  statusRight: string
  legend: string
  legendClassic?: string
  legendMicro?: string
  asking?: string | null
  detailOverride?: string[]
  glowWord?: GlowPhase | null
  title?: string
  fitLabels?: boolean
  summaryRows?: readonly BootMenuSummaryRow[]
  noticeLine?: string | null
  moreHint?: string
  search?: { text: string; placeholder: string; focused: boolean }
  pointer?: string
  steadyLeft?: boolean
}

export interface BootMenuComposition {
  lines: string[]
  entryLines: Array<{ entry: number; line: number }>
}

export interface SplashComposition {
  lines: string[]
  wordRow: number
  cardShown: boolean
  actionLines: number[]
}

export interface SplashCompactRow {
  label: string
  ctx: string
  dim?: boolean
}

export interface SplashCompactOpts {
  cardRows: SplashCompactRow[]
  cardSel: number
  hintSegments: SplashHintSegment[]
  keyMap?: string
  stripLines?: (width: number) => string[]
  reserveKeyMap?: boolean
  pointer?: string
  glowWord?: GlowPhase | null
}

export interface SplashCompactComposition {
  lines: string[]
  actions: Array<{ line: number; index: number }>
  hero: string[]
  wordRow: number | null
  top: number
  framed: boolean
}

export interface SplashCore {
  R: string
  BOLD: string
  BOLD_UL: string
  DIM: string
  rgbFg(px: number[]): string
  rgbBg(px: number[]): string
  hexFg(hex: string, fb: number): string
  paint(px: number[] | number): string
  paintBg(px: number[] | number): string
  rasterHard(
    grid: string[],
    toneAt?: (ch: string, x: number, W: number) => number[] | number,
  ): { lines: string[]; width: number }
  dividerLine(width: number): string
  wordTone(ch: string, x: number, W: number, phase?: GlowPhase | null): number[] | number
  wordToneGlow(phase: GlowPhase | null): (ch: string, x: number, W: number) => number[] | number
  rampLabel(text: string): string
  rampSample(u: number): number[]
  sampleFace(u: number): number[]
  boxTop(w: number, bc: string): string
  boxBot(w: number, bc: string): string
  boxSep(w: number, bc: string): string
  boxRow(content: string, w: number, bc: string): string
  clipVis(s: string, w: number): string
  composeHint(segments: SplashHintSegment[], withCard: boolean): string
  composeCard(
    rows: SplashCardRow[],
    selIdx: number,
    w: number,
    seps?: boolean,
  ): { lines: string[]; rowLines: number[] }
  composeStrip(chips: SplashStripChips, w: number): string[]
  composeProjects(
    projects: SplashProjectRow[],
    selIdx: number,
    w: number,
  ): { lines: string[]; rowLines: number[] }
  composeBootMenu(cols: number, rowsAvail: number, m: BootMenuData): BootMenuComposition
  composeBootMenuWide(cols: number, rowsAvail: number, m: BootMenuData, withHead?: boolean): BootMenuComposition | null
  composeBootMenuClassic(cols: number, rowsAvail: number, m: BootMenuData): BootMenuComposition
  composeLockup(cols: number, rows: number, opts: SplashComposeOpts): SplashComposition
  composeCompactFace(cols: number, rows: number, opts: SplashCompactOpts): SplashCompactComposition
  placeBlock(block: string[], rows: number): { placed: string[]; top: number }
  vis(s: string): number
  cpWidth(cp: number): number
  MARK_RE: RegExp
  padVis(s: string, w: number): string
  wrapWords(txt: string, w: number): string[]
  zipCols(a: string[], b: string[], aW: number, gap: number): string[]
  mixc(a: number[], b: number[], t: number): number[]
  T256: { cream: number; ivory: number; red: number; faint: number; dim: number; dimred: number; midred: number; dune: number; teal: number; amber: number; crimson: number; dark: number; black: number }
  T16: { cream: number; ivory: number; red: number; faint: number; dim: number; dimred: number; midred: number; dune: number; teal: number; amber: number; crimson: number; dark: number; black: number }
  CREAM: number[]
  RED: number[]
  VOID: number[]
  FAINT: string
  IVORY: string
  MIDCREAM: number[]
  DEEPRED: number[]
  MIDRED: number[]
  DUNE: number[]
  PX: Record<string, number[]>
  TEALC: number[]
  AMBERC: number[]
  CRIMSONC: number[]
  ACCENT: SplashAccentFamily
  ACCENT_HEX: string
  accentFg(): string
}

export type SplashTier = 'plain' | '16' | '256' | 'truecolor'

export function createSplashCore(caps?: {
  nocolor?: boolean
  truecolor?: boolean
  ansi16?: boolean
  accent?: string | SplashAccentFamily
}): SplashCore

export const HEADSTD: string[]
export const WORD: string[]
export const MENU: unknown[]
export const MODEL_NAMES: Record<string, string>
export const RAMP: number[][]
export const RAMP_FIXTURE: number[][]
export const CAPABILITY_TRUTH: Array<Array<string | null>>
export const TRUECOLOR_QUERY: string
export const TRUECOLOR_ECHO_TRUTH: Array<[string, boolean]>
export function truecolorFingerprintOf(env: Record<string, string | undefined>): string | null
export function truecolorEchoOf(setting: string): boolean
export function truecolorAskableOf(env: Record<string, string | undefined>, platform?: string): boolean
export function splashTierOf(env: Record<string, string | undefined>, platform?: string, echoed?: boolean): SplashTier
export const ACCENT_FAMILIES: Record<string, SplashAccentFamily>
export const DEFAULT_CRITTER: string
export function accentFamilyKeyOf(raw: unknown): string
export function glowPhaseAt(elapsedMs: number, spanCells: number): GlowPhase | null
export function glowBoostAt(cellCenter: number, phase: GlowPhase | null): number
export function glowSettled(elapsedMs: number): boolean
export const GLOW_TICK_MS: number
export const WORD_W: number
export function vis(s: string): number
export function cpWidth(cp: number): number
export const MARK_RE: RegExp
export function padVis(s: string, w: number): string
export function wrapWords(txt: string, w: number): string[]
export function zipCols(a: string[], b: string[], aW: number, gap: number): string[]
export function placeBlock(block: string[], rows: number): { placed: string[]; top: number }
export interface SplashCell {
  x: number
  y: number
  sgr: string
  ch: string
}
export function emitCells(cells: readonly SplashCell[]): string
export function mixc(a: number[], b: number[], t: number): number[]
export function rampSample(u: number): number[]
export function fmtAge(ms: number): string
export interface CardFacts {
  cwdBase: string
  continueTarget: { base: string; ageMs: number; cross: boolean; dim?: boolean } | null
  menuAvailable: boolean
  concourse: { ctx: string; dim?: boolean } | null
  kitArmedPreset?: string
  saturnCtx?: string
  loginsCtx?: string
  agentsCtx?: string
  sessionsCtx?: string
}
export function assembleCardRows(facts: CardFacts): Array<SplashCardRow & { key: string }>
export function isSessionFileName(name: string): boolean
export function isHuskTranscript(text: string): boolean
export function bootMenuMicro(cols: number, rowsAvail: number): boolean
export function bootMenuAsks(cols: number, rowsAvail: number, asking: string): boolean
export function withProfilesRow(rows: Array<SplashCardRow & { key: string }>, boxed: (rows: Array<SplashCardRow & { key: string }>) => boolean): Array<SplashCardRow & { key: string }>
export declare const GROUND: number[];
export declare const GROUND_FAMILIES: { dark: number[]; 'true-black': number[] };
export declare function adoptGroundFamily(name: string): void;
