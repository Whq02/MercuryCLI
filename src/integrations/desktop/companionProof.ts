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
  let clear = 0
  const { data, width, height } = image
  for (let row = 0; row < COMPANION_MARK.rows; row++) {
    const y = Math.floor((at.y - display.originY + (row + 0.5) * cell) * scale)
    if (y < 0 || y >= height) return unclear
    for (let column = 0; column < COMPANION_MARK.columns; column += 2) {
      const x = Math.floor((at.x - display.originX + (column + 0.5) * cell) * scale)
      const next = Math.floor((at.x - display.originX + (column + 1.5) * cell) * scale)
      if (x < 0 || next >= width || next <= x) return unclear
      const a = (y * width + x) * 4
      const b = (y * width + next) * 4
      const sign = row % 2 === 0 ? 1 : -1
      const red = sign * (data[a]! - data[b]!)
      const green = sign * (data[b + 1]! - data[a + 1]!)
      const blue = sign * (data[a + 2]! - data[b + 2]!)
      if (Math.min(red, green, blue) > 0 && red + green + blue >= 3 * COMPANION_MARK.minimum) matched++
      if (Math.max(Math.abs(red), Math.abs(green), Math.abs(blue)) <= 1) clear++
    }
  }
  const pairs = COMPANION_MARK.rows * COMPANION_MARK.columns / 2
  const reading: MarkReading = matched === pairs ? 'seen' : clear === pairs ? 'gone' : 'unclear'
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
