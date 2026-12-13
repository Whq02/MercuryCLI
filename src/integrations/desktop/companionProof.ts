import { decodePng } from '../../platform/images/imageProcessorJs.js'
import { sleep } from '../../platform/async/sleep.js'
import { COMPANION_MARK } from './companionWire.js'
import type { DesktopDriver, DesktopPoint } from './driver.js'

const MARK_CHECK_BOUND_MS = 1500
const MARK_CHECK_GAP_MS = 100

export interface MarkSample {
  at: DesktopPoint
  display: string
  geometry: string
  pixels: number[]
}

export async function sampleMark(driver: DesktopDriver, at: DesktopPoint, signal: AbortSignal): Promise<MarkSample | null> {
  const displays = await driver.displays()
  if (!displays.ok || signal.aborted) return null
  const display = displays.value.displays.find(d => at.x >= d.originX && at.x < d.originX + d.width && at.y >= d.originY && at.y < d.originY + d.height)
  if (display === undefined) return null
  const capture = await driver.capture(display.index, signal)
  if (!capture.ok || signal.aborted || capture.value.displayId !== display.id) return null
  const { width, height, data } = decodePng(capture.value.png)
  const scale = width / display.width
  if (!Number.isFinite(scale) || scale < 1 || Math.abs(display.height * scale - height) > 1) return null
  const cell = COMPANION_MARK.cell * (process.platform === 'win32' ? 1 : scale)
  const geometry = [display.originX, display.originY, display.width, display.height, display.scale, width, height].join(':')
  const pixels: number[] = []
  for (let row = 0; row < COMPANION_MARK.rows; row++) {
    const y = Math.floor((at.y - display.originY) * scale + (row + 0.5) * cell)
    for (let column = 0; column < COMPANION_MARK.columns; column++) {
      const x = Math.floor((at.x - display.originX) * scale + (column + 0.5) * cell)
      if (!(x >= 0 && y >= 0 && x < width && y < height)) return null
      const index = (y * width + x) * 4
      pixels.push(data[index]!, data[index + 1]!, data[index + 2]!)
    }
  }
  return { at, display: display.id, geometry, pixels }
}

type Reading = 'seen' | 'gone' | 'unclear'

export function readMark(before: MarkSample, current: MarkSample): Reading {
  if (current.display !== before.display || current.geometry !== before.geometry || current.at.x !== before.at.x || current.at.y !== before.at.y) return 'unclear'
  const { columns, rows, minimum } = COMPANION_MARK
  const { pixels } = current
  if (pixels.length !== columns * rows * 3 || pixels.length !== before.pixels.length) return 'unclear'
  let seen = true
  let gone = true
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col += 2) {
      const start = (row * columns + col) * 3
      let changed = false
      for (let c = 0; c < 3; c++) {
        const a = start + c
        const b = a + 3
        const sign = (row + c) % 2 === 0 ? 1 : -1
        if (sign * (pixels[a]! - pixels[b]!) < minimum) seen = false
        const delta = Math.max(Math.abs(pixels[a]! - before.pixels[a]!), Math.abs(pixels[b]! - before.pixels[b]!))
        if (delta > 1) gone = false
        if (delta >= minimum) changed = true
      }
      if (!changed) seen = false
    }
  }
  return seen ? 'seen' : gone ? 'gone' : 'unclear'
}

export async function checkMark(driver: DesktopDriver, before: MarkSample, wanted: Exclude<Reading, 'unclear'>, signal: AbortSignal): Promise<{ reading: Reading; sample: MarkSample | null }> {
  const deadline = performance.now() + MARK_CHECK_BOUND_MS
  for (;;) {
    const sample = await sampleMark(driver, before.at, signal)
    if (sample === null || signal.aborted || sample.display !== before.display || sample.geometry !== before.geometry) return { reading: 'unclear', sample }
    const reading = readMark(before, sample)
    if (wanted === 'gone' || reading === wanted || performance.now() + MARK_CHECK_GAP_MS > deadline) return { reading, sample }
    await sleep(MARK_CHECK_GAP_MS)
  }
}
