import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtDist } from './builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs, vshotBudgetScale } from './captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from './firstRunSeed.ts'
import { nodeBinPath } from './nodeBin.ts'

const ROOT = resolve(import.meta.dir, '../..')
const FRAMES = process.argv.includes('--frames') ? process.argv[process.argv.indexOf('--frames') + 1] : undefined

type Grid = Array<Array<{ c?: string }>>
type Payload = { grid: Grid; program?: { pid: number; exitStatus: number | null }; marks?: Array<{ label: string; grid: Grid }>; sendReceipts?: Array<{ ts: number }>; endReason?: string }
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

const POSIX_EXIT_KEEPER = [
  "const { spawnSync } = require('node:child_process')",
  'const [exitFile, program, ...argv] = process.argv.slice(2)',
  "const ran = spawnSync(program, argv, { stdio: 'inherit' })",
  "require('node:fs').writeFileSync(exitFile, String(ran.status))",
  '',
].join('\n')

export type Place = { dir: string; home: string; work: string }
export type KeptSend = { awaitText?: string; awaitPattern?: string; requireAwait?: boolean; awaitSettleTicks?: number; afterPrevTicks?: number; data: string; mark?: string }
export type Kept = { programPid?: number; endReason: string | undefined; frame: (label?: string) => string; seen: (words: string) => boolean; code: number | null; text: string; exit: string }

export function place(scratch: string, name: string, seeded = true): Place {
  const dir = join(scratch, name)
  const home = join(dir, 'home')
  const work = join(dir, 'work')
  for (const d of [dir, home, work]) mkdirSync(d, { recursive: true })
  if (seeded) seedFirstRun(home, [work])
  return { dir, home, work }
}

export function personEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY(?:_|$)|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$|^WT_SESSION$|^WT_PROFILE_ID$|^TERM_PROGRAM|^MSYSTEM$|^ConEmuANSI$|^AGENT$|^AI_AGENT$/.test(key)) delete env[key]
  }
  return {
    ...env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_VSHOT_BUDGET_SCALE: String(vshotBudgetScale()),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    TERM: 'xterm-256color',
    ...extra,
  }
}

export async function driveKept(at: Place, name: string, sends: KeptSend[], opts: { argv?: string[]; env?: Record<string, string>; hostProfile?: string; command?: string; total: number; budgetMs: number }): Promise<Kept> {
  const driver = captureDriverOrExit()
  const node = resolveCaptureArgv0(nodeBinPath(), driver)
  const out = join(at.dir, `${name}-capture.json`)
  const config = join(at.dir, `${name}-config.json`)
  const argv = [...(opts.command === undefined ? [node, builtDist()] : [opts.command]), ...(opts.argv ?? [])]
  let exitFile: string | undefined
  if (driver.kind === 'posix-pty') {
    const keeper = join(at.dir, 'exit-keeper.cjs')
    exitFile = join(at.dir, `${name}-exit.txt`)
    writeFileSync(keeper, POSIX_EXIT_KEEPER)
    argv.unshift(node, keeper, exitFile)
  }
  writeFileSync(config, JSON.stringify({ argv, cwd: at.work, cols: 120, rows: 40, out, total: opts.total, ...(opts.hostProfile === undefined ? {} : { hostProfile: opts.hostProfile }), sends }))
  const ran = await new Promise<{ code: number | null; text: string }>(done => {
    const child = spawn(driver.python, [captureEngineEntry(driver, ROOT), config], { cwd: ROOT, env: personEnv(at.home, opts.env), windowsHide: true })
    let said = ''
    child.stdout.on('data', chunk => (said += String(chunk)))
    child.stderr.on('data', chunk => (said += String(chunk)))
    const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(opts.budgetMs))
    child.on('close', code => {
      clearTimeout(timer)
      done({ code, text: said })
    })
  })
  const capture = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Partial<Payload>) : {}
  const last = text(capture.grid ?? [])
  const marks = new Map((capture.marks ?? []).map(mark => [mark.label, text(mark.grid)] as const))
  return {
    endReason: capture.endReason,
    frame: label => (label === undefined ? last : (marks.get(label) ?? '')),
    seen: words => [...marks.values(), last].some(shown => shown.includes(words)),
    ...(exitFile !== undefined
      ? { exit: existsSync(exitFile) ? readFileSync(exitFile, 'utf8') : 'still running' }
      : { programPid: capture.program?.pid, exit: capture.program?.exitStatus == null ? 'exit not observed' : String(capture.program.exitStatus) }),
    ...ran,
  }
}
