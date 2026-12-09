import { python3AtFloor, reachesPython3Floor } from './python3.ts'

export const DEBUGPY_FLOOR = '3.10'

export function reachesDebugpyFloor(interpreter: string): boolean {
  return reachesPython3Floor(interpreter, DEBUGPY_FLOOR)
}

export function debugFixturePython(root: string): string | null {
  return python3AtFloor(root, DEBUGPY_FLOOR)
}
