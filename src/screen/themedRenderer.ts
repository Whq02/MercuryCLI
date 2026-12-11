import { createElement, type ReactNode } from 'react'
import { ThemeProvider } from './theme/ThemeProvider.js'
import renderBare, { createRoot as createBareRoot, type Instance, type RenderOptions, type Root } from './renderer/root.js'

function themed(node: ReactNode): ReactNode {
  return createElement(ThemeProvider, null, node)
}

export function render(
  node: ReactNode,
  options?: NodeJS.WriteStream | RenderOptions,
): Promise<Instance> {
  return renderBare(themed(node), options)
}

export async function createRoot(options?: RenderOptions): Promise<Root> {
  const root = await createBareRoot(options)
  return {
    ...root,
    render: (node: ReactNode) => root.render(themed(node)),
    renderCard: (node: ReactNode) => root.renderCard(themed(node)),
  }
}

export type { Instance, RenderOptions, Root }
export { flushPendingSyncWork } from './renderer/reconciler.js'

export {
  ThemeProvider,
  usePreviewTheme,
  useTheme,
  useThemeSetting,
} from './theme/ThemeProvider.js'
export { default as Box } from './theme/ThemedBox.js'
export { default as Text } from './theme/ThemedText.js'
export type { Props as TextProps } from './theme/ThemedText.js'
export { Ansi } from './renderer/Ansi.js'
export { MotionParkContext } from './renderer/elements/MotionParkContext.js'
export { NoSelect } from './renderer/elements/NoSelect.js'
export { RawAnsi } from './renderer/elements/RawAnsi.js'
export { ClickEvent } from './renderer/events/click-event.js'
export { InputEvent } from './renderer/events/input-event.js'
export type { Key } from './renderer/events/input-event.js'
export { paletteCollapsed, truecolorActive } from './renderer/colorize.js'
export { default as measureElement, elementScreenLeft, elementScreenTop } from './renderer/measure-element.js'
export { default as wrapText } from './renderer/wrap-text.js'
export type { DOMElement } from './renderer/dom.js'
export { useAnimationFrame } from './renderer/bindings/use-animation-frame.js'
export { useAnimationValue } from './renderer/bindings/use-animation-value.js'
export { default as useApp } from './renderer/bindings/use-app.js'
export { default as useInput } from './renderer/bindings/use-input.js'
export { useSelection } from './renderer/bindings/use-selection.js'
export { default as useStdin } from './renderer/bindings/use-stdin.js'
export { useTerminalFocus } from './renderer/bindings/use-terminal-focus.js'
export { useTerminalViewport } from './renderer/bindings/use-terminal-viewport.js'
