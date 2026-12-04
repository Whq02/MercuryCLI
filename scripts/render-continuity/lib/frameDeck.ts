import type { ReactNode } from 'react'
import type { AnsiCode } from '@alcalzone/ansi-tokenize'
import { CellWidth, cellAtIndex, setCellAt, StylePool } from '../../../src/screen/renderer/cell-grid.ts'
import type { Diff, Frame } from '../../../src/screen/renderer/frame.ts'
import { FrameWriter } from '../../../src/screen/renderer/frame-writer.ts'
import { optimizePatches } from '../../../src/screen/renderer/patch-stream.ts'
import type InkClass from '../../../src/screen/renderer/screenInstance.tsx'
import type { Terminal } from '../../../src/screen/renderer/terminal-session/frameDelivery.ts'
import { advance, StageKeys, StageScreen } from '../../ink-runtime/inkRecordingStage.ts'
import { type CallCode, type Chunk, FrameDecoder, FrameEncoder, type Plant, type Step, type Take } from './frameCodec.ts'

export type Deliver = (terminal: Terminal, diff: Diff, skipSyncMarkers?: boolean) => boolean

export async function loadEngine(deliver: Deliver) {
  const React = await import('react')
  const { default: Ink } = await import('../../../src/screen/renderer/screenInstance.tsx')
  const { default: instances } = await import('../../../src/screen/renderer/instances.ts')
  return { h: React.createElement, Ink, instances, deliver }
}

export type Engine = Awaited<ReturnType<typeof loadEngine>>

type EngineMethod = 'render' | 'overwriteAlt' | 'holdingClipPaint'

const OPTIMIZED: Record<EngineMethod, boolean> = { render: true, overwriteAlt: true, holdingClipPaint: false }

const RED: AnsiCode = { type: 'ansi', code: '\x1b[31m', endCode: '\x1b[39m' }

const caretCode = (caret: unknown): [number, number] | null => {
  const at = caret as { x: number; y: number } | null | undefined
  return at ? [at.x, at.y] : null
}

function sliceAt(diff: Diff, part: Diff): number {
  if (part.length === 0) return 0
  const want = part.map(patch => JSON.stringify(patch))
  const found: number[] = []
  for (let at = 0; at + part.length <= diff.length; at++) {
    if (want.every((text, i) => JSON.stringify(diff[at + i]) === text)) found.push(at)
  }
  return found.length === 1 ? found[0]! : -1
}

export class Deck {
  ink!: InkClass
  out!: StageScreen
  readonly faults: string[] = []
  private readonly steps: Step[] = []
  private readonly chunks: Chunk[] = []
  private bytes = ''
  private nextSize: [number, number] | undefined
  private encoder: FrameEncoder | null = null
  private pendingCall: { method: EngineMethod; call: CallCode; patches: Diff } | null = null
  private inDelivery = false
  private open = false

  constructor(readonly the: Engine, readonly scene: string, private readonly record: boolean) {}

  mount(cols: number, rows: number): void {
    this.out = new StageScreen('out', cols, rows, true)
    const err = new StageScreen('err', cols, rows, false)
    this.ink = new this.the.Ink({ stdout: this.out as never, stdin: new StageKeys(true) as never, stderr: err as never, exitOnCtrlC: false, patchConsole: false })
    this.the.instances.set(this.out as never, this.ink)
    this.out.onWrite = bytes => this.wrote(bytes)
    this.open = true
    if (this.record) this.watchEngine()
  }

  private watchEngine(): void {
    this.encoder = new FrameEncoder(this.ink.stylePool)
    const writer = this.ink.writer as unknown as Record<EngineMethod, (...args: unknown[]) => Diff>
    for (const method of Object.keys(OPTIMIZED) as EngineMethod[]) {
      const original = writer[method].bind(writer)
      writer[method] = (...args: unknown[]): Diff => {
        const call = this.callCode(method, args)
        const patches = original(...args)
        if (this.open) this.pendingCall = { method, call, patches }
        return patches
      }
    }
  }

  private callCode(method: EngineMethod, args: unknown[]): CallCode {
    const encoder = this.encoder!
    const frame = (at: number) => encoder.frame(args[at] as Frame)
    if (method === 'render') return { m: method, prev: frame(0), next: frame(1), alt: Boolean(args[2]), decstbm: args[3] !== false, caret: caretCode(args[4]) }
    if (method === 'overwriteAlt') return { m: method, next: frame(0), caret: caretCode(args[1]) }
    return { m: method, frame: frame(0), cols: args[1] as number, rows: args[2] as number }
  }

  delivering(diff: Diff, skipSync: boolean): void {
    if (!this.open) return
    this.inDelivery = true
    if (!this.record) return
    const pending = this.pendingCall
    this.pendingCall = null
    const chunk: Chunk = { step: this.steps.length, before: diff, after: [], sync: !skipSync }
    if (pending !== null) {
      const engine = OPTIMIZED[pending.method] ? optimizePatches(pending.patches) : pending.patches
      const at = sliceAt(diff, engine)
      if (at < 0) {
        this.faults.push(`${this.scene}: the ${pending.method} patches are not one slice of the patches delivered after it; see how src/screen/renderer/instance/frame-loop.ts or resize.ts frames that call, and teach frameDeck.ts (delivering)`)
        return
      }
      Object.assign(chunk, { call: pending.call, before: diff.slice(0, at), after: diff.slice(at + engine.length) })
    }
    this.chunks.push(chunk)
  }

  delivered(): void {
    this.inDelivery = false
  }

  private wrote(bytes: string): void {
    this.bytes += bytes
    if (this.record && !this.inDelivery) this.chunks.push({ step: this.steps.length, raw: bytes })
  }

  private cut(): void {
    this.steps.push({ ...(this.nextSize === undefined ? {} : { size: this.nextSize }), bytes: this.bytes })
    this.bytes = ''
    this.nextSize = undefined
  }

  async paint(node: ReactNode, ms = 120): Promise<void> {
    this.ink.render(node)
    await advance(ms)
    this.cut()
  }

  async act(run: () => void, ms = 120): Promise<void> {
    run()
    await advance(ms)
    this.cut()
  }

  async resize(cols: number, rows: number, node: ReactNode, ms = 120): Promise<void> {
    this.nextSize = [cols, rows]
    this.out.resizes(cols, rows)
    this.ink.render(node)
    await advance(ms)
    this.cut()
  }

  async finish(): Promise<Take> {
    this.open = false
    this.out.onWrite = null
    this.ink.unmount()
    this.the.instances.delete(this.out as never)
    await advance(600)
    return { steps: this.steps, chunks: this.chunks, tables: this.encoder?.tables ?? { styles: [], links: [], screens: [] } }
  }
}

function plantCell(frame: Frame, what: Plant['what'], pool: StylePool): [number, number] | null {
  const screen = frame.screen
  const area = screen.damage ?? { x: 0, y: 0, width: screen.width, height: screen.height }
  for (let y = area.y; y < Math.min(screen.height, area.y + area.height); y++) {
    for (let x = area.x; x < Math.min(screen.width, area.x + area.width); x++) {
      const cell = cellAtIndex(screen, y * screen.width + x)
      if (!/^[A-Za-z]$/.test(cell.char) || cell.width !== CellWidth.Narrow) continue
      if (what === 'fg' && pool.get(cell.styleId).length > 0) continue
      setCellAt(screen, x, y, what === 'glyph' ? { ...cell, char: cell.char === 'X' ? 'Y' : 'X' } : { ...cell, styleId: pool.intern([RED]) })
      return [y, x]
    }
  }
  return null
}

export function replayInput(the: Engine, take: Take, plant?: Plant['what']): { steps: Step[]; at?: { step: number; row: number; col: number } } {
  const stylePool = new StylePool()
  const decoder = new FrameDecoder(take.tables, stylePool)
  const writer = new FrameWriter({ isTTY: true, stylePool })
  const steps: Step[] = take.steps.map(step => ({ ...(step.size === undefined ? {} : { size: step.size }), bytes: '' }))
  const planted = plant === undefined ? -1 : take.chunks.findLastIndex(chunk => 'call' in chunk && chunk.call !== undefined)
  let at: { step: number; row: number; col: number } | undefined
  let text = ''
  const terminal = { stdout: { write: (bytes: string) => ((text += bytes), true) }, stderr: { write: () => true } } as unknown as Terminal
  take.chunks.forEach((chunk, index) => {
    const step = steps[chunk.step]!
    if ('raw' in chunk) {
      step.bytes += chunk.raw
      return
    }
    const frame = (code: Parameters<FrameDecoder['frame']>[0]): Frame => {
      const decoded = decoder.frame(code)
      if (index !== planted) return decoded
      const cell = plantCell(decoded, plant!, stylePool)
      if (cell !== null) at = { step: chunk.step, row: cell[0], col: cell[1] }
      return decoded
    }
    const call = chunk.call
    const caret = call !== undefined && 'caret' in call && call.caret !== null ? { x: call.caret[0], y: call.caret[1] } : null
    const engine =
      call === undefined
        ? []
        : call.m === 'render'
          ? optimizePatches(writer.render(decoder.frame(call.prev), frame(call.next), call.alt, call.decstbm, caret))
          : call.m === 'overwriteAlt'
            ? optimizePatches(writer.overwriteAlt(frame(call.next), caret))
            : writer.holdingClipPaint(frame(call.frame), call.cols, call.rows)
    text = ''
    the.deliver(terminal, [...chunk.before, ...engine, ...chunk.after], !chunk.sync)
    step.bytes += text
  })
  return at === undefined ? { steps } : { steps, at }
}
