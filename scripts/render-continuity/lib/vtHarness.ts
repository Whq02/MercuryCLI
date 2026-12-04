import { spawnSync } from 'node:child_process'

export type Built = { state: 'absent'; words: string } | { state: 'failed'; words: string } | { state: 'built'; path: string; ms: number }

export type Shown = { step: number | null; row: number | null; col: number | null; what: string; golden: string; now: string; goldenRow: string; nowRow: string }

export type Replayed = { cells: number; differences: number; shown: Shown[]; open: number[] }

export type TapeAnswer = { name: string; steps: number; seals: string[]; open: number[]; drift?: Array<{ step: number; recorded: string; read: string }>; replays?: Record<string, Replayed> }

export type HarnessTape = { name: string; size: [number, number]; golden: unknown[]; seals?: string[]; replays?: Record<string, unknown[]> }

type CargoMessage = { reason?: string; target?: { name?: string }; executable?: string | null }

export function buildHarness(manifest: string, cwd: string): Built {
  const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8' })
  if (cargo.error !== undefined || cargo.status !== 0) return { state: 'absent', words: (cargo.error?.message ?? cargo.stderr ?? '').trim() }
  const started = performance.now()
  const build = spawnSync('cargo', ['build', '--locked', '--manifest-path', manifest, '-p', 'mercury_vt_harness', '--message-format=json-render-diagnostics'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const ms = performance.now() - started
  const artifact = (build.stdout ?? '')
    .split('\n')
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line) as CargoMessage)
    .find(message => message.reason === 'compiler-artifact' && message.target?.name === 'mercury_vt_harness' && typeof message.executable === 'string')
  if (build.status !== 0 || artifact === undefined) return { state: 'failed', words: `cargo build exit ${build.status}: ${(build.stderr ?? '').trim().slice(-1500)}` }
  return { state: 'built', path: artifact.executable!, ms }
}

export function askHarness(path: string, tapes: HarnessTape[], limit: number): { answer: TapeAnswer[] | null; ms: number; words: string } {
  const started = performance.now()
  const run = spawnSync(path, [], { input: JSON.stringify({ limit, tapes }), encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })
  const ms = performance.now() - started
  if (run.status !== 0 && run.status !== 1) return { answer: null, ms, words: `the harness exit ${run.status}: ${(run.stderr ?? run.error?.message ?? '').trim().slice(-1500)}` }
  return { answer: (JSON.parse(run.stdout) as { tapes: TapeAnswer[] }).tapes, ms, words: '' }
}
