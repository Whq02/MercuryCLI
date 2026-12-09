import { terminalGround } from '../cockpit/oasisBg.js'

export function groundRgb(): readonly [number, number, number] | null {
  const ground = terminalGround()
  if (ground.state === 'unknown') return null
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(ground.color)
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null
}
