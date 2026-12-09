import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ptyDriverPython, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'

type HostStep = Record<string, unknown>

type HostMark = { label: string; ms: number; teeOffset: number; grid: string }
export type HostSample = {
  ms: number
  label: string
  stat: string | null
  pgid: number | null
  tpgid: number | null
  foreground: boolean | null
  tree: Array<{ pid: number; ppid: number; pgid: number; tpgid: number; stat: string; cmd: string }>
}
type HostModeEvent = { ms: number; mode: string; offset: number }
export type HostReport = {
  endReason: string
  bundlePid: number | null
  marks: HostMark[]
  samples: HostSample[]
  modeEvents: HostModeEvent[]
  shellLines: string[]
  finalGrid: string
  log: string[]
  rawBytes: number
  budgetSeconds?: number
  elapsedMs?: number
  lastStep?: string
}

type HostRun = {
  report: HostReport | null
  tee: Buffer
  status: number | null
  stderr: string
}

export function runJobControlHost(opts: {
  tag: string
  argv: string[]
  cwd: string
  cols: number
  rows: number
  steps: HostStep[]
  env: NodeJS.ProcessEnv
  budgetSeconds?: number
  bundleMarker?: string
  bundleTitle?: string
  hostTimeoutSeconds?: number
}): HostRun {
  const base = join(tmpdir(), `jobcontrol-${opts.tag}-${process.pid}`)
  const cfgPath = `${base}.cfg.json`
  const reportPath = `${base}.report.json`
  const teePath = `${base}.tee`
  for (const p of [cfgPath, reportPath, teePath]) rmSync(p, { force: true })
  const command = opts.argv.map(a => `'${a.replace(/'/g, `'\\''`)}'`).join(' ')
  const scale = vshotBudgetScale()
  const stretched = opts.steps.map(step => (typeof step.timeout === 'number' ? { ...step, timeout: step.timeout * scale } : step))
  writeFileSync(
    cfgPath,
    JSON.stringify({
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      command,
      steps: stretched,
      tee: teePath,
      budgetSeconds: (opts.budgetSeconds ?? 150) * scale,
      ...(opts.bundleMarker ? { bundleMarker: opts.bundleMarker } : {}),
      ...(opts.bundleTitle ? { bundleTitle: opts.bundleTitle } : {}),
    }),
  )
  const res = spawnSync(ptyDriverPython('jobcontrol-host'), [join(import.meta.dir, 'jobcontrol-host.py'), cfgPath, reportPath], {
    encoding: 'utf8',
    timeout: opts.hostTimeoutSeconds !== undefined ? opts.hostTimeoutSeconds * 1000 : vshotBudgetMs(((opts.budgetSeconds ?? 150) + 30) * 1000),
    env: opts.env,
  })
  const report = existsSync(reportPath) ? (JSON.parse(readFileSync(reportPath, 'utf8')) as HostReport) : null
  const tee = existsSync(teePath) ? readFileSync(teePath) : Buffer.alloc(0)
  for (const p of [cfgPath, reportPath, teePath]) rmSync(p, { force: true })
  return { report, tee, status: res.status, stderr: res.stderr ?? '' }
}

export const mark = (r: HostReport, label: string): HostMark | undefined => r.marks.find(m => m.label === label)

export function journeyTail(run: HostRun): string {
  const r = run.report
  if (r === null) return `status=${run.status} no report ${run.stderr.slice(-200)}`
  const rows = r.finalGrid.split('\n').filter(row => row.trim() !== '').slice(-4).map(row => row.trimEnd())
  return `status=${run.status} end=${r.endReason} at ${r.elapsedMs ?? '?'} ms of ${r.budgetSeconds ?? '?'} s (${r.lastStep ?? '?'}) · ${r.log.slice(-6).join(' | ')} · last frame: ${JSON.stringify(rows)}`
}

export function modeEventsBetween(r: HostReport, from: number, to: number | null): HostModeEvent[] {
  return r.modeEvents.filter(e => e.offset >= from && (to === null || e.offset < to))
}

export function lastStateOf(events: HostModeEvent[], family: string): 'on' | 'off' | null {
  let last: 'on' | 'off' | null = null
  for (const e of events) {
    const [fam, state] = e.mode.split(':')
    if (fam === family) last = state as 'on' | 'off'
  }
  return last
}

export const MOUSE_FAMILIES = ['mouse-normal', 'mouse-button', 'mouse-any', 'mouse-sgr'] as const

export function samplesBetween(r: HostReport, fromMs: number, toMs: number | null): HostSample[] {
  return r.samples.filter(s => s.ms >= fromMs && (toMs === null || s.ms < toMs))
}
