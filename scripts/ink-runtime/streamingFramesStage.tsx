import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import React, { memo, useMemo, useRef, useSyncExternalStore } from 'react'
import { cellAtIndex } from '../../src/screen/renderer/cell-grid.js'
import type { DOMElement } from '../../src/screen/renderer/dom.js'
import Box from '../../src/screen/renderer/elements/Box.js'
import ScrollBox, { type ScrollBoxHandle } from '../../src/screen/renderer/elements/ScrollBox.js'
import Text from '../../src/screen/renderer/elements/Text.js'
import { flushPendingSyncWork } from '../../src/screen/renderer/reconciler.js'
import ScreenInstance from '../../src/screen/renderer/screenInstance.js'
import { useVirtualScroll } from '../../src/screen/virtual-message-list/useVirtualScroll.js'

export type StreamingScene = { name: string; columns: number; rows: number; history: number; frames: number; commitsPerFrame: number; runs?: number; styles?: number }

export const STREAMING_SCENES: StreamingScene[] = [
  { name: 'stream-120x40', columns: 120, rows: 40, history: 2400, frames: 240, commitsPerFrame: 3 },
  { name: 'stream-80x24', columns: 80, rows: 24, history: 600, frames: 160, commitsPerFrame: 1 },
  { name: 'stream-200x60', columns: 200, rows: 60, history: 6000, frames: 160, commitsPerFrame: 4 },
  { name: 'runs-100x30', columns: 100, rows: 30, history: 0, frames: 24, commitsPerFrame: 1, runs: 1536 },
  { name: 'styles-100x30', columns: 100, rows: 30, history: 0, frames: 64, commitsPerFrame: 1, styles: 160 },
]

export type SceneReading = {
  name: string
  frames: number
  commits: number
  cells: string
  bytes: string
  wire: number
  msPerFrame: number
  p95Ms: number
  heapPerFrame: number
}

class Out extends EventEmitter {
  isTTY = true
  hash = createHash('sha256')
  wire = 0
  constructor(public columns: number, public rows: number) {
    super()
  }
  write(chunk: string): boolean {
    this.hash.update(chunk)
    this.wire += chunk.length
    return true
  }
}

class In extends EventEmitter {
  isTTY = true
  isRaw = false
  setEncoding(): this { return this }
  setRawMode(on: boolean): this { this.isRaw = on; return this }
  ref(): this { return this }
  unref(): this { return this }
  pause(): this { return this }
  resume(): this { return this }
  read(): null { return null }
}

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = 'the renderer walks every dirty node and writes its cells into a packed grid while the scheduler coalesces paints so a streaming answer never tears across frames layout wrap measure cache virtual scroll offset prefix sum style pool hyperlink width cluster grapheme terminal diff patch cursor region'.split(' ')
const WIDE = ['日本語のテキスト', '한국어 문장', '终端渲染器', 'ｆｕｌｌｗｉｄｔｈ', 'e\u0301te\u0301 cafe\u0301', '👩‍💻 ✅ 🚀 ❤️', 'naïve façade', 'αβγ δεζ']
const TINTS = ['rgb(215,119,87)', 'rgb(87,166,215)', 'rgb(120,200,120)', 'rgb(200,180,90)', 'ansi:cyan', 'ansi:magenta', 'ansi256(208)', 'rgb(160,160,170)'] as const
const KEYWORDS = ['const', 'function', 'return', 'await', 'import', 'export', 'if', 'for']

function sentence(rand: () => number, words: number): string {
  let out = ''
  for (let at = 0; at < words; at++) out += (at === 0 ? '' : ' ') + WORDS[Math.floor(rand() * WORDS.length)]!
  return out
}

const h = React.createElement

function codeLine(rand: () => number, key: number): React.ReactNode {
  const indent = '  '.repeat(Math.floor(rand() * 4))
  const parts: React.ReactNode[] = [indent]
  const tokens = 3 + Math.floor(rand() * 7)
  for (let at = 0; at < tokens; at++) {
    const kind = rand()
    const word = kind < 0.25 ? KEYWORDS[Math.floor(rand() * KEYWORDS.length)]! : WORDS[Math.floor(rand() * WORDS.length)]!
    const tint = kind < 0.25 ? TINTS[1] : kind < 0.5 ? TINTS[2] : kind < 0.7 ? TINTS[3] : undefined
    parts.push(tint === undefined ? `${word} ` : h(Text, { key: at, color: tint }, `${word} `))
  }
  return h(Text, { key, wrap: 'truncate-end' }, ...parts)
}

function historyRow(index: number): React.ReactNode {
  const rand = seeded(index * 7919 + 13)
  const kind = index % 5
  if (kind === 0) {
    return h(Box, { key: index, flexDirection: 'row', marginTop: 1, flexShrink: 0 },
      h(Text, { color: TINTS[7], dim: true }, '> '),
      h(Text, { bold: true }, sentence(rand, 6 + Math.floor(rand() * 18))),
    )
  }
  if (kind === 1 || kind === 3) {
    const pieces: React.ReactNode[] = []
    const runs = 4 + Math.floor(rand() * 8)
    for (let at = 0; at < runs; at++) {
      const pick = rand()
      const words = `${sentence(rand, 3 + Math.floor(rand() * 9))} `
      if (pick < 0.15) pieces.push(h(Text, { key: at, bold: true }, words))
      else if (pick < 0.3) pieces.push(h(Text, { key: at, italic: true, color: TINTS[at % TINTS.length] }, words))
      else if (pick < 0.4) pieces.push(h(Text, { key: at, backgroundColor: 'rgb(40,40,48)', color: TINTS[0] }, `\`${WORDS[at % WORDS.length]}\` `))
      else if (pick < 0.5) pieces.push(h('ink-link', { key: at, href: `https://example.test/doc/${index}/${at}` }, h(Text, { underline: true, color: TINTS[1] }, `link-${index}-${at} `)))
      else if (pick < 0.58) pieces.push(h(Text, { key: at }, `${WIDE[(index + at) % WIDE.length]} `))
      else pieces.push(words)
    }
    return h(Box, { key: index, flexDirection: 'column', marginTop: 1, paddingLeft: 2, flexShrink: 0 }, h(Text, null, ...pieces))
  }
  if (kind === 2) {
    const lines = 3 + Math.floor(rand() * 9)
    return h(Box, { key: index, flexDirection: 'column', marginTop: 1, borderStyle: 'round', borderColor: TINTS[7], paddingX: 1, flexShrink: 0 },
      h(Text, { dim: true }, `Bash(${sentence(rand, 3)})`),
      ...Array.from({ length: lines }, (_, at) => codeLine(rand, at)),
    )
  }
  return h(Box, { key: index, flexDirection: 'column', marginTop: 1, paddingLeft: 2, flexShrink: 0 },
    h(Text, { wrap: 'wrap-trim' }, `${sentence(rand, 30 + Math.floor(rand() * 60))}\n\n${WIDE[index % WIDE.length]} — ${sentence(rand, 12)}`),
    h(Text, { color: TINTS[2] }, `  ✓ ${sentence(rand, 5)}`),
  )
}

const RUN_PIECES = ['cafe\u0301 ', 'e\u0301te\u0301 ', 'line\r\nfeed ', 'plain words ', '\ud55c\u1100\u1161\u11a8 ', 'a\u0323\u0301b ', 'tail\r', '\nhead ', 'smile \ud83d', '\ude00 after ', '\u0301 mark first ', 'K\u212a ']

function runsTree(scene: StreamingScene, count: Store<number>): React.ReactNode {
  function Runs(): React.ReactNode {
    const shown = useSyncExternalStore(count.subscribe, count.get)
    const rand = seeded(977)
    const runs: React.ReactNode[] = []
    for (let at = 0; at < shown; at++) {
      const piece = RUN_PIECES[Math.floor(rand() * RUN_PIECES.length)]!
      runs.push(h(Text, { key: at, color: TINTS[at % TINTS.length], bold: at % 7 === 0 }, piece))
    }
    return h(Text, { wrap: scene.name.endsWith('trim') ? 'wrap-trim' : 'wrap' }, ...runs)
  }
  return h(Box, { flexDirection: 'column', width: scene.columns, height: scene.rows }, h(Runs))
}

function stylesTree(scene: StreamingScene, tick: Store<number>): React.ReactNode {
  const perFrame = scene.styles!
  function Styles(): React.ReactNode {
    const now = useSyncExternalStore(tick.subscribe, tick.get)
    const spans: React.ReactNode[] = []
    for (let at = 0; at < perFrame; at++) {
      const shade = now * perFrame + at
      spans.push(h(Text, { key: at, color: `rgb(${shade & 255},${(shade >> 8) & 255},${(shade * 7) & 255})`, underline: at % 5 === 0 }, 'ab '))
    }
    return h(Text, { wrap: 'wrap' }, ...spans)
  }
  return h(Box, { flexDirection: 'column', width: scene.columns, height: scene.rows },
    h(Text, { color: TINTS[1], inverse: true }, ' a heading that every frame keeps '),
    h(Styles),
    h(Text, { color: TINTS[2], backgroundColor: 'rgb(40,40,48)' }, 'a footer that every frame keeps'),
  )
}

type Store<T> = { get: () => T; set: (next: T) => void; subscribe: (listener: () => void) => () => void }

function store<T>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: next => {
      value = next
      for (const listener of [...listeners]) listener()
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

type Streamed = { prose: string; code: string[] }

function world(scene: StreamingScene) {
  const streamed = store<Streamed>({ prose: '', code: [] })
  const spinner = store(0)
  const status = store(0)

  function Streaming(): React.ReactNode {
    const now = useSyncExternalStore(streamed.subscribe, streamed.get)
    return h(Box, { flexDirection: 'column', marginTop: 1, paddingLeft: 2, flexShrink: 0 },
      h(Text, null, h(Text, { bold: true, color: TINTS[0] }, '● '), now.prose),
      now.code.length === 0
        ? null
        : h(Box, { flexDirection: 'column', marginTop: 1, paddingX: 1, borderStyle: 'single', borderColor: TINTS[7] },
            ...now.code.map((line, at) => h(Text, { key: at, wrap: 'truncate-end', color: TINTS[at % 4] }, line)),
          ),
    )
  }

  function Spinner(): React.ReactNode {
    const tick = useSyncExternalStore(spinner.subscribe, spinner.get)
    return h(Box, { flexDirection: 'row', flexShrink: 0, marginTop: 1 },
      h(Text, { color: TINTS[0] }, '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[tick % 10]),
      h(Text, { dim: true }, ` Working… (${Math.floor(tick / 12)}s · esc to interrupt)`),
    )
  }

  function Status(): React.ReactNode {
    const tokens = useSyncExternalStore(status.subscribe, status.get)
    return h(Box, { flexDirection: 'row', flexShrink: 0, justifyContent: 'space-between' },
      h(Text, { dim: true, wrap: 'truncate-end' }, '  ? for shortcuts · model on the default road'),
      h(Text, { color: TINTS[3], wrap: 'truncate-end' }, `↑ ${tokens} tokens `),
    )
  }

  const Row = memo(function Row({ index, measureRef }: { index: number; measureRef: (el: DOMElement | null) => void }): React.ReactNode {
    return h(Box, { ref: measureRef, flexDirection: 'column', flexShrink: 0 }, index === scene.history ? h(Streaming) : historyRow(index))
  })

  function Transcript(): React.ReactNode {
    const scrollRef = useRef<ScrollBoxHandle | null>(null)
    const keys = useMemo(() => Array.from({ length: scene.history + 1 }, (_, index) => `row-${index}`), [])
    const list = useVirtualScroll(scrollRef, keys, scene.columns)
    const [first, last] = list.range
    const rows: React.ReactNode[] = []
    for (let index = first; index < last; index++) rows.push(h(Row, { key: keys[index], index, measureRef: list.measureRef(keys[index]!) }))
    return h(ScrollBox, { ref: scrollRef, stickyScroll: true, flexDirection: 'column', flexGrow: 1 },
      h(Box, { ref: list.spacerRef, height: list.topSpacer, flexShrink: 0 }),
      ...rows,
      list.bottomSpacer > 0 ? h(Box, { height: list.bottomSpacer, flexShrink: 0 }) : null,
    )
  }

  const tree = h(Box, { flexDirection: 'column', width: scene.columns, height: scene.rows },
    h(Transcript),
    h(Spinner),
    h(Box, { borderStyle: 'round', borderColor: TINTS[1], paddingX: 1, flexShrink: 0 }, h(Text, null, '> ', h(Text, { inverse: true }, ' '))),
    h(Status),
  )
  return { tree, streamed, spinner, status }
}

function cellsDigest(ink: ScreenInstance, into: ReturnType<typeof createHash>): void {
  const screen = ink.frontFrame.screen
  const count = screen.width * screen.height
  let text = `${screen.width}x${screen.height}\n`
  for (let index = 0; index < count; index++) {
    const cell = cellAtIndex(screen, index)
    text += `${cell.char}\u0001${cell.width}\u0001${cell.hyperlink ?? ''}\u0001${ink.stylePool.get(cell.styleId).map(code => code.code).join('')}\u0002`
  }
  into.update(text)
}

export function playScene(scene: StreamingScene, gc: (() => void) | undefined): SceneReading {
  const stdout = new Out(scene.columns, scene.rows)
  const ink = new ScreenInstance({ stdout: stdout as never, stdin: new In() as never, stderr: new Out(scene.columns, scene.rows) as never, exitOnCtrlC: false, patchConsole: false })
  ink.setAltScreenActive(true, false)
  const runs = store(scene.runs ?? 0)
  const { tree, streamed, spinner, status } = scene.runs !== undefined ? { ...world(scene), tree: runsTree(scene, runs) } : scene.styles !== undefined ? { ...world(scene), tree: stylesTree(scene, runs) } : world(scene)
  ink.render(tree)
  ink.onRender()

  const rand = seeded(scene.columns * 31 + scene.rows)
  const cells = createHash('sha256')
  const times: number[] = []
  let prose = ''
  const code: string[] = []
  let commits = 0
  gc?.()
  let allocated = 0
  for (let frame = 0; frame < scene.frames; frame++) {
    const heapBefore = process.memoryUsage().heapUsed
    const started = performance.now()
    for (let commit = 0; commit < scene.commitsPerFrame; commit++) {
      const turn = commit % 4
      if (scene.runs !== undefined || scene.styles !== undefined) {
        runs.set(runs.get() + 1)
      } else if (turn === 0) {
        if (frame % 40 === 39) {
          prose = ''
          code.length = 0
        } else if (frame % 40 > 24) {
          code.push(`${'  '.repeat(frame % 3)}${sentence(rand, 4 + (frame % 9))};`)
        } else {
          prose += `${prose === '' ? '' : ' '}${frame % 11 === 5 ? WIDE[frame % WIDE.length] : sentence(rand, 3 + (frame % 5))}${frame % 13 === 12 ? '\n\n' : ''}`
        }
        streamed.set({ prose, code: [...code] })
      } else if (turn === 1) {
        spinner.set(spinner.get() + 1)
      } else if (turn === 2) {
        status.set(status.get() + 37)
      } else {
        spinner.set(spinner.get() + 1)
      }
      flushPendingSyncWork()
      commits++
    }
    ink.onRender()
    times.push(performance.now() - started)
    allocated += Math.max(0, process.memoryUsage().heapUsed - heapBefore)
    cellsDigest(ink, cells)
  }
  const heapPerFrame = Math.round(allocated / scene.frames)
  ink.unmount()
  const sorted = [...times].sort((a, b) => a - b)
  const settled = times.slice(Math.floor(times.length / 5))
  return {
    name: scene.name,
    frames: scene.frames,
    commits,
    cells: cells.digest('hex').slice(0, 16),
    bytes: stdout.hash.digest('hex').slice(0, 16),
    wire: stdout.wire,
    msPerFrame: settled.reduce((sum, ms) => sum + ms, 0) / settled.length,
    p95Ms: sorted[Math.floor(sorted.length * 0.95)]!,
    heapPerFrame,
  }
}

const asked = process.argv.indexOf('--play')
if (asked !== -1) {
  const rounds = Number(process.argv[asked + 1] ?? '1')
  const gc = (globalThis as { gc?: () => void }).gc
  let last: SceneReading[] = []
  const best = new Map<string, SceneReading>()
  for (let round = 0; round < rounds; round++) {
    last = STREAMING_SCENES.map(scene => playScene(scene, gc))
    for (const reading of last) {
      const held = best.get(reading.name)
      if (held === undefined || reading.msPerFrame < held.msPerFrame) best.set(reading.name, reading)
    }
  }
  const into = process.argv[process.argv.indexOf('--out') + 1]!
  writeFileSync(into, JSON.stringify(last.map(reading => ({ ...reading, msPerFrame: best.get(reading.name)!.msPerFrame, p95Ms: best.get(reading.name)!.p95Ms }))))
  process.exit(0)
}
