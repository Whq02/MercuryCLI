import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtDist } from './builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, vshotBudgetMs } from './captureDriver.ts'
import { seedFirstRun } from './firstRunSeed.ts'
import { nodeBinPath } from './nodeBin.ts'

const ROOT = resolve(import.meta.dir, '../..')
const FRAMES = process.argv.includes('--frames') ? process.argv[process.argv.indexOf('--frames') + 1] : undefined

type Grid = Array<Array<{ c?: string }>>
type Payload = { grid: Grid; marks?: Array<{ label: string; grid: Grid }>; sendReceipts?: Array<{ ts: number }>; endReason?: string }
export type WindowStep = { awaitText: string; awaitPattern?: string; minTick?: number; awaitSettleTicks: number; data: string; mark?: string }
export type WindowHome = { name: string; home: string; cwd: string; env: NodeJS.ProcessEnv }
export type Drove = { reached: boolean; reach: string; sentAt: number[]; last: string; frame: (label: string) => string }

const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
export const flat = (frame: string): string => frame.replace(/\s+/g, ' ')

const homes: string[] = []
export const windowHomes = (): readonly string[] => homes
export function dropWindowHomes(): void {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
}

export function windowHome(name: string, env: NodeJS.ProcessEnv = {}): WindowHome {
  const home = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), `${name}-`)))
  const cwd = join(home, 'work')
  homes.push(home)
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  writeFileSync(join(home, 'settings.json'), '{}')
  return {
    name,
    home,
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: '.',
      VSHOT_SLOTS: process.env.VSHOT_SLOTS,
      MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE,
      TERM: 'xterm-256color', LANG: 'en_US.UTF-8', COLORTERM: 'truecolor',
      MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_HOME: join(home, 'proof-home'),
      MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'), MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0',
      MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
      MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_TERMINAL_TITLE: '0', MERCURY_UPDATE_NOTICE: '0', MERCURY_OPERATOR: 'sam',
      MERCURY_CAP_FAILOVER: '0',
      ...env,
    },
  }
}

export function inHome(at: WindowHome, args: string[]): Promise<string> {
  return new Promise(said => {
    execFile(nodeBinPath(), [builtDist(), ...args], { env: at.env, cwd: at.cwd, timeout: vshotBudgetMs(60_000) }, (error, stdout, stderr) => said(`${error ? `${error} ` : ''}${stdout}${stderr}`))
  })
}

export async function driveWindow(at: WindowHome, argv: string[], steps: WindowStep[], opts: { total?: number; budgetMs?: number } = {}): Promise<Drove> {
  const driver = captureDriverOrExit()
  const out = join(at.home, 'grid.json')
  const cfg = join(at.home, 'cfg.json')
  writeFileSync(cfg, JSON.stringify({ argv: [nodeBinPath(), builtDist(), ...argv], cwd: at.cwd, cols: 120, rows: 40, total: opts.total ?? 450, stableTicks: 4, sends: steps.map(step => ({ requireAwait: true, ...step })), out }))
  const status = await new Promise<number>((captured, reject) => {
    execFile(driver.python, [captureEngineEntry(driver, ROOT), cfg], { env: at.env, cwd: at.cwd, timeout: vshotBudgetMs(opts.budgetMs ?? 180_000) }, (error, _stdout, stderr) => {
      if (error && !existsSync(out)) reject(new Error(`${error}\n${stderr}`))
      else {
        if (error) console.log(stderr)
        captured(error ? Number(error.code) || 1 : 0)
      }
    })
  })
  const payload = JSON.parse(readFileSync(out, 'utf8')) as Payload
  const last = text(payload.grid)
  if (FRAMES !== undefined) {
    mkdirSync(FRAMES, { recursive: true })
    for (const mark of payload.marks ?? []) writeFileSync(join(FRAMES, `${at.name}-${mark.label}.txt`), `${text(mark.grid)}\n`)
    writeFileSync(join(FRAMES, `${at.name}-last.txt`), `${last}\n`)
  }
  return {
    reached: status === 0 && payload.sendReceipts?.length === steps.length,
    reach: `${payload.sendReceipts?.length}/${steps.length}; ${payload.endReason}`,
    sentAt: (payload.sendReceipts ?? []).map(receipt => receipt.ts),
    last,
    frame: label => {
      const mark = payload.marks?.find(candidate => candidate.label === label)
      return mark ? text(mark.grid) : ''
    },
  }
}
