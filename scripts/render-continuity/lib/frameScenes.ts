import type { ReactNode } from 'react'
import type { Deck, Engine } from './frameDeck.ts'

export async function loadScenery(the: Engine) {
  const { default: Box } = await import('../../../src/screen/renderer/elements/Box.tsx')
  const { default: Text } = await import('../../../src/screen/renderer/elements/Text.tsx')
  const { default: Link } = await import('../../../src/screen/renderer/elements/Link.tsx')
  const { default: ScrollBox } = await import('../../../src/screen/renderer/elements/ScrollBox.tsx')
  const { AlternateScreen } = await import('../../../src/screen/renderer/elements/AlternateScreen.tsx')
  const { AppStateProvider } = await import('../../../src/screen/app-state/AppState.tsx')
  const { getDefaultAppState } = await import('../../../src/screen/app-state/AppStateStore.ts')
  const { Markdown } = await import('../../../src/screen/messages/Markdown.tsx')
  const { StructuredDiff } = await import('../../../src/screen/structured-diff/StructuredDiff.tsx')
  const { getCliHighlightPromise } = await import('../../../src/screen/highlighted-code/cliHighlight.ts')
  const { renderSceneLine } = await import('../../../src/screen/widgets/SceneCanvas.tsx')
  const { splashCoreFor, useSplashCoreAccent } = await import('../../../src/screen/widgets/useSplashCoreAccent.ts')
  await getCliHighlightPromise()
  const h = the.h as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactNode
  const app = (child: ReactNode): ReactNode => h(AppStateProvider, { initialState: getDefaultAppState() }, child)
  const alt = (child: ReactNode): ReactNode => h(AlternateScreen, { mouseTracking: false }, child)
  return { h, Box, Text, Link, ScrollBox, app, alt, Markdown, StructuredDiff, renderSceneLine, splashCoreFor, useSplashCoreAccent }
}

type Scenery = Awaited<ReturnType<typeof loadScenery>>

export type Scene = { name: string; size: [number, number]; play: (deck: Deck, s: Scenery) => Promise<void> }

const CARD_ROWS = [
  { label: 'New Session in harbour', ctx: '' },
  { label: 'Continue Last Session', ctx: 'in harbour' },
  { label: 'Boot Menu', ctx: '' },
  { label: 'Logins', ctx: '' },
  { label: 'Sessions', ctx: '' },
]

function bootFace(s: Scenery, cols: number, rows: number, sel: number): ReactNode {
  function Face(): ReactNode {
    const { accent } = s.useSplashCoreAccent()
    const core = s.splashCoreFor(accent)
    const stripLines = (width: number): string[] => core.composeStrip({ model: 'Opus 5.5', dir: 'harbour' }, width)
    const compact = cols < 100 || rows < 26
    const lines = compact
      ? core.composeCompactFace(cols, rows, { cardRows: CARD_ROWS, cardSel: sel, hintSegments: [{ key: '↵', label: ' start', tone: 'ivory' }, { key: '↑↓', label: ' choose', tone: 'faint' }], keyMap: 'esc sessions', stripLines }).lines
      : core.placeBlock(core.composeLockup(cols, rows, { cardRows: CARD_ROWS, cardSel: sel, hintSegments: [{ key: '↵', label: '', tone: 'ivory' }, { key: 'm', label: ' menu', tone: 'faint' }], tinyHint: '↵', stripLines }).lines, rows).placed
    return s.h(s.Box, { flexDirection: 'column', width: cols, height: rows }, ...Array.from({ length: rows }, (_, y) => s.h(s.Box, { key: y, height: 1, flexShrink: 0 }, lines[y] ? s.renderSceneLine(lines[y]!) : null)))
  }
  return s.app(s.alt(s.h(Face)))
}

const TRANSCRIPT = [
  '## Plan for the fold',
  '',
  'The **lead** folds a *cleared* tip; the `dev` branch moves only then. See [the checklist](https://example.com/fold-checklist) for the order.',
  '',
  '- one owner per file',
  '- a seat never polls',
  '- the board carries asks, answers and results',
  '',
  '| seat | lane | state |',
  '| --- | --- | --- |',
  '| b-cargo | workspace | cleared |',
  '| b-vt | harness | building |',
  '',
  '```ts',
  'export function seal(cells: string[]): string {',
  "  return cells.join('\\u001f')",
  '}',
  '```',
]

const SCRIPT_ROWS = [
  'Latin: naïve café, façade, Ångström; e\u0301 and n\u0303 composed by marks',
  'CJK: 日本語の文章と中文的句子，全角の句読点。',
  'Hangul: 한국어 텍스트가 두 칸씩 차지합니다',
  'Emoji: 🙂 ❤️ 👍🏽 👨‍👩‍👧 🇬🇧 🏳️‍🌈 then text',
  'Arabic: مرحبا بالعالم، كيف حالك؟',
  'Hebrew: שלום עולם — with niqqud שָׁלוֹם',
  'Mixed: the word تفلسف sits beside Latin and 漢字',
  'Box: ┌─┬─┐ │ ├─┼─┤ └─┴─┘ ░▒▓█ ▀▄',
]

const PARAGRAPH = 'A resize repaints the whole frame: the border follows the window, the words wrap again, and nothing of the old frame is left behind on any row.'

export const SCENES: readonly Scene[] = [
  {
    name: 'boot-face',
    size: [100, 30],
    play: async (deck, s) => {
      await deck.paint(bootFace(s, 100, 30, 0))
      await deck.paint(bootFace(s, 100, 30, 1))
      await deck.resize(80, 24, bootFace(s, 80, 24, 1))
    },
  },
  {
    name: 'transcript',
    size: [80, 24],
    play: async (deck, s) => {
      const text = (rows: string[]): ReactNode => s.app(s.h(s.Box, { flexDirection: 'column', width: 78 }, s.h(s.Markdown, null, rows.join('\n'))))
      await deck.paint(text(TRANSCRIPT.slice(0, 8)))
      await deck.paint(text([...TRANSCRIPT, '', ...TRANSCRIPT.slice(2, 8)]))
    },
  },
  {
    name: 'scripts',
    size: [80, 24],
    play: async (deck, s) => {
      const page = (shift: number): ReactNode => s.alt(s.h(s.Box, { flexDirection: 'column', borderStyle: 'round', width: 80, height: 24, paddingLeft: shift }, ...SCRIPT_ROWS.map((row, y) => s.h(s.Text, { key: y }, row))))
      await deck.paint(page(1))
      await deck.paint(page(2))
    },
  },
  {
    name: 'palette',
    size: [80, 24],
    play: async (deck, s) => {
      const named = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'blackBright', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright']
      const swatch = (color: string, key: number, back = false): ReactNode => s.h(s.Text, { key, ...(back ? { backgroundColor: color } : { color }) }, back ? '  ' : '■ ')
      const ramp = Array.from({ length: 32 }, (_, i) => `#${(i * 8).toString(16).padStart(2, '0')}${(255 - i * 8).toString(16).padStart(2, '0')}80`)
      const row = (...children: ReactNode[]): ReactNode => s.h(s.Box, { flexDirection: 'row' }, ...children)
      await deck.paint(
        s.alt(
          s.h(
            s.Box,
            { flexDirection: 'column', width: 80, height: 24 },
            row(...named.map((name, i) => swatch(`ansi:${name}`, i))),
            row(...named.map((name, i) => swatch(`ansi:${name}`, i, true))),
            row(...Array.from({ length: 36 }, (_, i) => swatch(`ansi256(${16 + i * 6})`, i, true))),
            row(...ramp.map((hex, i) => swatch(hex, i, true))),
            row(...ramp.map((hex, i) => s.h(s.Text, { key: i, color: hex, backgroundColor: ramp[ramp.length - 1 - i] }, '▀'))),
            s.h(s.Text, null, s.h(s.Text, { bold: true }, 'bold '), s.h(s.Text, { dimColor: true }, 'dim '), s.h(s.Text, { italic: true }, 'italic '), s.h(s.Text, { underline: true }, 'underline '), s.h(s.Text, { strikethrough: true }, 'strike '), s.h(s.Text, { inverse: true }, 'inverse')),
            s.h(s.Text, { color: 'rgb(217,119,87)', backgroundColor: 'ansi256(236)' }, 'truecolor ink on a 256 ground'),
          ),
        ),
      )
    },
  },
  {
    name: 'links',
    size: [80, 24],
    play: async (deck, s) => {
      const page = (second: string): ReactNode =>
        s.alt(
          s.h(
            s.Box,
            { flexDirection: 'column', width: 80, height: 24 },
            s.h(s.Text, null, 'Read ', s.h(s.Link, { url: 'https://example.com/a' }, 'the first page'), ' and ', s.h(s.Link, { url: second }, 'the second'), '.'),
            s.h(s.Text, { wrap: 'wrap' }, s.h(s.Link, { url: 'https://example.com/a/very/long/path/that/keeps/going/past/the/edge/of/the/frame?with=query' }, 'https://example.com/a/very/long/path/that/keeps/going/past/the/edge/of/the/frame?with=query')),
            s.h(s.Text, null, s.h(s.Link, { url: 'https://example.com/漢字' }, '漢字のリンク'), ' beside plain text'),
          ),
        )
      await deck.paint(page('https://example.com/b'))
      await deck.paint(page('https://example.com/c'))
    },
  },
  {
    name: 'overlay',
    size: [80, 24],
    play: async (deck, s) => {
      const ground = Array.from({ length: 22 }, (_, y) => s.h(s.Text, { key: y, color: y % 2 === 0 ? 'ansi:cyan' : 'ansi:white' }, `${String(y).padStart(2, '0')} the ground row under the modal keeps its own words and colours`))
      const page = (modal: boolean): ReactNode =>
        s.alt(
          s.h(
            s.Box,
            { flexDirection: 'column', width: 80, height: 24 },
            ...ground,
            modal ? s.h(s.Box, { position: 'absolute', marginLeft: 14, marginTop: 6, width: 50, height: 9, borderStyle: 'round', borderColor: 'ansi:yellow', backgroundColor: 'ansi256(236)', flexDirection: 'column', paddingX: 1 }, s.h(s.Text, { bold: true }, 'A modal over the ground'), s.h(s.Text, null, 'Its cells cover the rows below it.'), s.h(s.Text, { color: 'ansi:green' }, '❯ Yes, go on'), s.h(s.Text, null, '  No, stay')) : null,
          ),
        )
      await deck.paint(page(false))
      await deck.paint(page(true))
      await deck.paint(page(false))
    },
  },
  {
    name: 'selection',
    size: [80, 24],
    play: async (deck, s) => {
      const page = s.alt(s.h(s.Box, { flexDirection: 'column', width: 80, height: 24 }, ...Array.from({ length: 20 }, (_, y) => s.h(s.Text, { key: y }, `row ${y}: the needle is here, and another needle sits after it`))))
      await deck.paint(page)
      await deck.act(() => {
        deck.ink.handleSelectionStart(4, 3)
        deck.ink.handleSelectionDrag(30, 6)
      })
      await deck.act(() => deck.ink.setSearchHighlight('needle'))
      await deck.act(() => {
        deck.ink.clearTextSelection()
        deck.ink.setSearchHighlight('')
      })
    },
  },
  {
    name: 'scroll',
    size: [80, 24],
    play: async (deck, s) => {
      const page = (count: number): ReactNode => s.alt(s.h(s.Box, { flexDirection: 'column', width: 80, height: 24 }, s.h(s.Text, { bold: true }, 'a pinned header'), s.h(s.ScrollBox, { height: 22, stickyScroll: true, flexDirection: 'column' }, ...Array.from({ length: count }, (_, y) => s.h(s.Text, { key: y, color: y % 3 === 0 ? 'ansi:magenta' : undefined }, `streamed line ${y} of the transcript`))), s.h(s.Text, { dimColor: true }, 'a pinned footer')))
      await deck.paint(page(10))
      await deck.paint(page(30))
      await deck.paint(page(33))
      await deck.paint(page(60))
    },
  },
  {
    name: 'resize',
    size: [80, 24],
    play: async (deck, s) => {
      const frame = (cols: number, rows: number): ReactNode => s.alt(s.h(s.Box, { width: cols, height: rows, borderStyle: 'single', borderColor: 'ansi:blue', flexDirection: 'column', paddingX: 1 }, s.h(s.Text, { wrap: 'wrap' }, PARAGRAPH), s.h(s.Text, { color: 'ansi:yellow' }, `${cols}x${rows}`)))
      await deck.paint(frame(80, 24))
      await deck.resize(70, 20, frame(70, 20), 5)
      await deck.resize(96, 30, frame(96, 30), 5)
      await deck.resize(60, 18, frame(60, 18), 5)
      await deck.resize(80, 24, frame(80, 24), 400)
    },
  },
  {
    name: 'diff',
    size: [80, 24],
    play: async (deck, s) => {
      const patch = { oldStart: 1, oldLines: 3, newStart: 1, newLines: 5, lines: [' export function seal(rows: string[]): string {', "-  return rows.join('\\n')", "+  const kept = rows.filter(row => row !== '')", "+  return kept.join('\\n')", ' }', '+'] }
      await deck.paint(s.app(s.alt(s.h(s.Box, { flexDirection: 'column', width: 80 }, s.h(s.StructuredDiff, { patch, dim: false, width: 78, filePath: 'seal.ts' })))))
    },
  },
]
