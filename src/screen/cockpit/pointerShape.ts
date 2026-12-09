import { flagEnabled } from '../../platform/substrate/flagRegistry.js'


type PointerShape = 'text' | 'default'

function pointerShapeEnabled(): boolean {
  return flagEnabled('MERCURY_POINTER_SHAPE')
}

let lastShape: PointerShape | null = null

function pointerShapeSeq(shape: PointerShape): string {
  return `\x1b]22;${shape}\x07`
}

const POINTER_SHAPE_RESET = '\x1b]22;\x07'

export function applyPointerShape(
  selectable: boolean,
  write: (s: string) => void,
): void {
  if (!pointerShapeEnabled()) return
  const shape: PointerShape = selectable ? 'text' : 'default'
  if (shape === lastShape) return
  lastShape = shape
  write(pointerShapeSeq(shape))
}

export function resetPointerShape(write: (s: string) => void): void {
  if (lastShape === null) return
  lastShape = null
  if (!pointerShapeEnabled()) return
  write(POINTER_SHAPE_RESET)
}
