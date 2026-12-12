import { decodePng } from '../../platform/images/imageProcessorJs.js'
import { sleep } from '../../platform/async/sleep.js'
import { COMPANION_MARK } from './companionWire.js'
import type { DesktopDisplay, DesktopDriver, DesktopPoint } from './driver.js'

export type MarkReading = 'seen' | 'gone' | 'unclear'

const MARK_CHECK_BOUND_MS = 1500
const MARK_CHECK_GAP_MS = 100

function displayOf(displays: readonly DesktopDisplay[], at: DesktopPoint): DesktopDisplay | null {
  return displays.find(d => at.x >= d.originX && at.x < d.originX + d.width && at.y >= d.originY && at.y < d.originY + d.height) ?? null
}

function cellMatches(pixels: Uint8Array, width: number, x: number, y: number, first: boolean): boolean {
  const at = (Math.round(y) * width + Math.round(x)) * 4
  const red = pixels[at]!
  const green = pixels[at + 1]!
  const blue = pixels[at + 2]!
  return first ? Math.min(red, blue) - green >= COMPANION_MARK.minimum : green - Math.max(red, blue) >= COMPANION_MARK.minimum
}

export interface MarkCheck {
  reading: MarkReading
  display: string | null
}

async function readOnce(driver: DesktopDriver, at: DesktopPoint, signal: AbortSignal): Promise<MarkCheck> {
  const unclear: MarkCheck = { reading: 'unclear', display: null }
  const displays = await driver.displays()
  if (!displays.ok) return unclear
  const display = displayOf(displays.value.displays, at)
  if (display === null) return unclear
  const capture = await driver.capture(display.index, signal)
  if (!capture.ok || capture.value.displayId !== display.id) return unclear
  let image: { width: number; height: number; data: Uint8Array }
  try {
    image = decodePng(capture.value.png)
  } catch {
    return unclear
  }
  const scale = image.width / display.width
  const cell = process.platform === 'win32' ? COMPANION_MARK.cell / scale : COMPANION_MARK.cell
  let matched = 0
  for (let row = 0; row < COMPANION_MARK.rows; row++) {
    for (let column = 0; column < COMPANION_MARK.columns; column++) {
      const x = (at.x - display.originX + (column + 0.5) * cell) * scale
      const y = (at.y - display.originY + (row + 0.5) * cell) * scale
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) return unclear
      if (cellMatches(image.data, image.width, x, y, (row + column) % 2 === 0)) matched++
    }
  }
  const reading: MarkReading = matched === COMPANION_MARK.rows * COMPANION_MARK.columns ? 'seen' : matched <= 1 ? 'gone' : 'unclear'
  return { reading, display: display.id }
}

export async function checkMark(driver: DesktopDriver, at: DesktopPoint, wanted: Exclude<MarkReading, 'unclear'>, signal: AbortSignal): Promise<MarkCheck> {
  const deadline = performance.now() + MARK_CHECK_BOUND_MS
  for (;;) {
    const last = await readOnce(driver, at, signal)
    if (last.reading === wanted || signal.aborted || performance.now() + MARK_CHECK_GAP_MS > deadline) return last
    await sleep(MARK_CHECK_GAP_MS)
  }
}
