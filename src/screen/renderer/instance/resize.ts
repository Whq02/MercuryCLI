import { refreshConsoleSize } from '../root/console-size.js'
import { resizeReassertBytes } from '../root/screen-session.js'
import { termWrite } from '../terminalOut.js'
import { syncOutputCapabilityNow } from '../terminal-session/capabilities.js'
import { ENTER_ALT_SCREEN } from '../../../platform/terminal/dec.js'
import { liveSize, buildParkPatch, resetFramesForAltScreen } from './frames.js'
import type ScreenInstance from '../screenInstance.js'
import { consoleSizeNeedsPolling } from '../../../platform/host-os/terminal.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

type HandleResizeReads = ResizeScreenReads & Pick<ScreenInstance, 'isRendering'>

export function handleResize(this: HandleResizeReads): void {
  if (this.isRendering || this.fittingConsoleBuffer) return
  const { columns, rows } = liveSize.call(this)
  if (columns === this.cachedColumns && rows === this.cachedRows) return
  resizeScreen.call(this)
}

export function handleWinch(this: Pick<ScreenInstance, 'options' | 'cachedColumns' | 'cachedRows' | 'overwriteScreen'>): void {
  refreshConsoleSize(this.options.stdout)
  const { columns, rows } = liveSize.call(this)
  if (columns === this.cachedColumns && rows === this.cachedRows) this.overwriteScreen()
}

function consoleBufferOutlivesWindow(this: Pick<ScreenInstance, 'isTTY' | 'isPaused' | 'altScreenActive'>): boolean {
  return consoleSizeNeedsPolling() && !syncOutputCapabilityNow() && this.altScreenActive && !this.isPaused && this.isTTY
}

function fitConsoleBufferToWindow(this: Pick<ScreenInstance, 'options' | 'isTTY' | 'isPaused' | 'altScreenActive' | 'fittingConsoleBuffer'>): void {
  if (!consoleBufferOutlivesWindow.call(this)) return
  termWrite(this.options.stdout, ENTER_ALT_SCREEN)
  this.fittingConsoleBuffer = true
  try {
    refreshConsoleSize(this.options.stdout)
  } finally {
    this.fittingConsoleBuffer = false
  }
}

type ResizeScreenReads = Pick<
  ScreenInstance,
  | 'options' | 'isTTY' | 'stylePool' | 'charPool' | 'hyperlinkPool' | 'frontFrame' | 'backFrame' | 'cachedColumns' | 'cachedRows' | 'parkPatch'
  | 'prevFrameContaminated' | 'currentTree' | 'isPaused' | 'altScreenActive' | 'mouseTracking' | 'displayCursor' | 'wholeFrameDue'
  | 'glassOverlay' | 'resizeEraseDue' | 'fittingConsoleBuffer' | 'render'
>

export function resizeScreen(this: ResizeScreenReads): void {
  fitConsoleBufferToWindow.call(this)
  const { columns, rows } = liveSize.call(this)
  applySize.call(this, columns, rows)
  if (this.currentTree !== null) this.render(this.currentTree)
}

type ApplySizeReads = Pick<
  ScreenInstance,
  | 'options' | 'isTTY' | 'stylePool' | 'charPool' | 'hyperlinkPool' | 'frontFrame' | 'backFrame' | 'cachedColumns' | 'cachedRows' | 'parkPatch'
  | 'prevFrameContaminated' | 'isPaused' | 'altScreenActive' | 'mouseTracking' | 'displayCursor' | 'wholeFrameDue' | 'resizeEraseDue' | 'currentTree' | 'glassOverlay'
>

function applySize(this: ApplySizeReads, columns: number, rows: number): void {
  const shrank = columns < this.cachedColumns || rows < this.cachedRows
  this.cachedColumns = columns
  this.cachedRows = rows
  this.parkPatch = buildParkPatch.call(this)
  if (this.altScreenActive && !this.isPaused && this.isTTY) {
    this.resizeEraseDue = shrank && this.currentTree !== null && hostEnv().TERM_PROGRAM === 'Apple_Terminal'
    termWrite(this.options.stdout, resizeReassertBytes(this.mouseTracking))
    resetFramesForAltScreen.call(this)
    this.wholeFrameDue = true
  }
}

export function reconcileSize(this: Pick<ScreenInstance, 'options' | 'handleResize'>): void {
  if (!consoleSizeNeedsPolling()) return;
  if (!refreshConsoleSize(this.options.stdout)) this.handleResize();
}
