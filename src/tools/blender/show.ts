import * as path from 'node:path'
import { getCwd } from '../../platform/files/cwd.js'
import type { readImageWithTokenBudget } from '../read/call/image.js'

export const SHOWN_AT_MOST = 4

type Box = readonly [number, number, number, number]
type ReadPicture = Awaited<ReturnType<typeof readImageWithTokenBudget>>

export interface ShowEntry {
  path: string
  crop?: Box
  scale?: number
}

export type ShownPart =
  | { kind: 'picture'; caption: string; base64: string; mediaType: ReadPicture['file']['type'] }
  | { kind: 'note'; text: string }

export const SHOW_SHAPE_RULE =
  'show is a list of pictures the script writes, each a path or {path, crop, scale} with crop and scale as Read takes them'

function isBox(value: unknown): value is Box {
  return Array.isArray(value) && value.length === 4 && !value.some(n => typeof n !== 'number')
}

function entryOf(value: unknown): ShowEntry | null {
  if (typeof value === 'string') return value.length > 0 ? { path: value } : null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (typeof row.path !== 'string' || row.path.length === 0) return null
  if (Object.keys(row).some(key => key !== 'path' && key !== 'crop' && key !== 'scale')) return null
  const entry: ShowEntry = { path: row.path }
  if (row.crop !== undefined) {
    if (!isBox(row.crop)) return null
    entry.crop = row.crop
  }
  if (row.scale !== undefined) {
    if (typeof row.scale !== 'number' || !Number.isFinite(row.scale) || row.scale < 1) return null
    entry.scale = row.scale
  }
  return entry
}

export function parseShowList(value: unknown): { entries: ShowEntry[] } | { problem: string } {
  if (value === undefined) return { entries: [] }
  if (!Array.isArray(value)) return { problem: SHOW_SHAPE_RULE }
  const entries: ShowEntry[] = []
  for (const item of value) {
    const entry = entryOf(item)
    if (entry === null) return { problem: SHOW_SHAPE_RULE }
    entries.push(entry)
  }
  return { entries }
}

export function showTargets(entries: readonly ShowEntry[]): string[] {
  return entries.map(entry => path.resolve(getCwd(), entry.path))
}
