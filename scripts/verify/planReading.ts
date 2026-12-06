import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { runnerLaunches } from '../lib/runnerLaunches.ts'
import { loadImpactManifest } from './impactManifest.ts'
import { DEFAULT_CLEARLY_UNDER_RATIO, DEFAULT_HUB_CEILING, planSlice, type GateClass, type SliceAnchor } from './sliceCore.ts'

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function envFloat(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback
}

export function seedDurations(root: string): Record<string, number> {
  const out: Record<string, number> = {}
  try {
    const seed = readFileSync(join(root, 'scripts/gate/duration-seed.tsv'), 'utf8')
    for (const line of seed.split('\n')) {
      const m = line.match(/^([A-Za-z0-9-]+)\t(\d+)$/)
      if (m) out[m[1]!] = Number.parseInt(m[2]!, 10)
    }
  } catch {
  }
  return out
}

export async function planReading(
  root: string,
  changedPaths: string[],
  anchor: SliceAnchor | null,
  durations: Record<string, number>,
): Promise<ReturnType<typeof planSlice>> {
  const planned = anchor !== null && changedPaths.length > 0
  const manifest = loadImpactManifest(root, planned ? (await import('./watchGraph.ts')).computedWatch(root) : undefined)
  const launches = planned ? runnerLaunches(root) : []
  const runsOneMember = (suite: string): boolean => /^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*drive_members\s/m.test(readFileSync(join(root, 'scripts', suite, 'run-all.sh'), 'utf8'))
  return planSlice({
    changedPaths,
    manifest,
    classes: (manifest.classes ?? {}) as Record<string, GateClass>,
    durations,
    anchor,
    cores: envInt('MERCURY_SLICE_CORES', Math.max(2, cpus().length)),
    ptyMax: envInt('MERCURY_GATE_PTY_MAX', 3),
    hubCeiling: envInt('MERCURY_SLICE_HUB_CEILING', DEFAULT_HUB_CEILING),
    clearlyUnderRatio: envFloat('MERCURY_SLICE_RATIO', DEFAULT_CLEARLY_UNDER_RATIO),
    launched: Object.fromEntries(launches.map(row => [row.suite, row.launched])),
    alone: launches.map(row => row.suite).filter(runsOneMember),
  })
}
