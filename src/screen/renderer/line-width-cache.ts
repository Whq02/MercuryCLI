import { RecentCache } from './recent-cache.js'
import { stringWidth } from './stringWidth.js'

const CACHE_LINES = 4096
const CACHE_UNITS = 1 << 20
const JOINER_RE = /[\u200C\u200D]/
const cache = new RecentCache<number>(CACHE_LINES, CACHE_UNITS)

export function lineWidth(line: string): number {
  const known = cache.get(line)
  if (known !== undefined) return known
  const width = stringWidth(line)
  if (!JOINER_RE.test(line)) cache.set(line, width)
  return width
}
