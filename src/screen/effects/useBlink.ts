
import type { DOMElement } from '../themedRenderer.js'
import { useAnimationValue } from '../renderer/bindings/use-animation-value.js'

const BLINK_INTERVAL_MS = 600

export function useBlink(enabled: boolean): [(element: DOMElement | null) => void, boolean] {
  const [ref, visible] = useAnimationValue(
    enabled ? BLINK_INTERVAL_MS : null,
    time => Math.floor(time / BLINK_INTERVAL_MS) % 2 === 0,
  )
  return [ref, enabled ? (visible ?? true) : true]
}
