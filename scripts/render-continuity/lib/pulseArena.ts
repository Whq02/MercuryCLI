
import { spawn } from 'node:child_process'
import { ptyDriverPython, vshotBudgetMs } from '../../lib/captureDriver.ts'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../../lib/fixtureApi.ts'
import { arenaBootFacePass, sendsByAuthor, type SendAuthor } from '../../lib/bootFace.ts'
import { nodeBinPath } from '../../lib/nodeBin.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')
export const DIST = join(ROOT, 'dist', 'mercury.mjs')
const PTYDRIVE = join(ROOT, 'scripts', 'streaming', 'ptydrive.py')

const API_KEY = 'fixture-key-000'

interface TeeWrite {
  ts: number
  len?: number
  content?: string
}

interface SendRecord {
  sent: number
  atMs: number
  b64: string
  after?: string
  by: SendAuthor
  step?: number
  awaitText?: string | string[]
  targetText?: string
  screen?: string[]
}

interface ObservedSend {
  awaitText: string | string[]
  awaitAbsent?: string | string[]
  afterPrevMs?: number
  settleMs?: number
  text?: string
  targetText?: string
  targetHeader?: string
  arrivedText?: string | string[]
  arrivedAbsent?: string
}

interface PulseRun {
  fixture: FixtureApi
  teeLines: TeeWrite[]
  sends: SendRecord[]
  sendLog: SendRecord[]
  sent: { drive: number; arena: number }
  driverOut: string
  anchorShiftMs: number
  paths: { home: string; cwd: string; drive: string; tee: string }
  cleanup: () => void
}

const COMPOSER_READY_NEEDLE = 'Type a prompt'
const COMPOSER_NOMINAL_MS = 4000

export function anchoredOffset(run: { anchorShiftMs: number }, ms: number): number {
  return ms < 0 || ms < COMPOSER_NOMINAL_MS ? ms : Math.round(ms + run.anchorShiftMs)
}

export function restoreOffsets<T extends { atMs: number }>(run: { anchorShiftMs: number }, screens: T[]): T[] {
  for (const s of screens) {
    if (s.atMs >= 0 && s.atMs >= COMPOSER_NOMINAL_MS + Math.min(0, run.anchorShiftMs)) s.atMs = Math.round(s.atMs - run.anchorShiftMs)
  }
  return screens
}

interface PulseArenaOpts {
  turns: ScriptedTurn[] | ((cwd: string) => ScriptedTurn[])
  sends: (string | ObservedSend)[]
  seconds: number
  cols?: number
  rows?: number
  keep?: boolean
  resizes?: string[]
  seedCwd?: Record<string, string>
  seedConfig?: Record<string, string>
  extraEnv?: Record<string, string>
  endText?: string
}

function requireDist(): void {
  if (!existsSync(DIST)) {
    console.error('dist/mercury.mjs missing — run `bun run build.ts` first')
    process.exit(2)
  }
}

function seedFiles(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(base, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
}

export async function runPulseArena(opts: PulseArenaOpts): Promise<PulseRun> {
  requireDist()
  const nodeBin = nodeBinPath()

  const home = mkdtempSync(join(tmpdir(), 'pulse-arena-home-'))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pulse-arena-cwd-')))
  seedFiles(cwd, opts.seedCwd ?? {})
  const scripted = (typeof opts.turns === 'function' ? opts.turns(cwd) : opts.turns).map(
    (turn): ScriptedTurn => (turn.whenModel === undefined ? { ...turn, whenModel: 'opus' } : turn),
  )
  const fixture = await startFixtureApi(
    scripted,
  )
  const configDir = join(home, '.mercury')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    join(configDir, '.config.json'),
    JSON.stringify({
      theme: 'dark',
      hasCompletedOnboarding: true,
      customApiKeyResponses: { approved: [API_KEY.slice(-20)] },
      projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }),
  )
  seedFiles(configDir, opts.seedConfig ?? {})
  const tee = join(home, 'tee.jsonl')
  const drive = join(home, 'drive.jsonl')

  const sendArgs: string[] = []
  sendArgs.push(...arenaBootFacePass())
  for (const s of opts.sends) if (typeof s === 'string') sendArgs.push('--send', s)
  const observed = opts.sends.filter((s): s is ObservedSend => typeof s !== 'string')
  if (observed.length > 0) {
    const walkFile = join(home, 'walk.json')
    writeFileSync(walkFile, JSON.stringify(observed))
    sendArgs.push('--send-file', walkFile)
  }
  sendArgs.push('--anchor', `${COMPOSER_READY_NEEDLE}:${COMPOSER_NOMINAL_MS}`)
  for (const r of opts.resizes ?? []) sendArgs.push('--resize', r)
  if (opts.endText !== undefined) sendArgs.push('--end-text', opts.endText)

  const child = spawn(
    ptyDriverPython('the pulse arena'),
    [
      PTYDRIVE,
      '--cols', String(opts.cols ?? 120),
      '--rows', String(opts.rows ?? 40),
      '--seconds', String(opts.seconds),
      '--out', drive,
      ...sendArgs,
      '--', nodeBin, DIST,
    ],
    {
      cwd,
      env: {
        ...(process.env.MERCURY_VSHOT_BUDGET_SCALE ? { MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE } : {}),
        HOME: home,
        PATH: `/usr/bin:/bin:${dirname(nodeBin)}`,
        TERM: 'xterm-256color',
        MERCURY_CONFIG_DIR: configDir,
        ANTHROPIC_BASE_URL: fixture.url,
        ANTHROPIC_API_KEY: API_KEY,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        INK_WRITE_TEE: tee,
        INK_WRITE_TEE_FULL: '1',
        MERCURY_TERMINAL_TITLE: '0',
        MERCURY_CRITTER_IDLE: '0',
        MERCURY_CRITTER_GAZE: '0',
        MERCURY_CRITTER_SLEEP: '0',
        MERCURY_LIVE_CLOCK: '0',
        MERCURY_LIVE_GLYPHS: '0',
        MERCURY_TURN_RECEIPT: '0',
        MERCURY_OASIS_BG: '0',
        MERCURY_CREDENTIAL_STORE: 'file',
        ...opts.extraEnv,
      },
    },
  )
  let driverOut = ''
  child.stdout.on('data', d => (driverOut += d))
  child.stderr.on('data', d => (driverOut += d))
  const killer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(opts.seconds * 1000) + 22_000)
  await new Promise<void>(resolve => child.on('exit', () => resolve()))
  clearTimeout(killer)

  await fixture.close()

  const readJsonl = <T,>(path: string, filter: (row: unknown) => T | null): T[] =>
    existsSync(path)
      ? readFileSync(path, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(l => {
            try {
              return filter(JSON.parse(l))
            } catch {
              return null
            }
          })
          .filter((x): x is T => x !== null)
      : []

  const teeLines = readJsonl<TeeWrite>(tee, row =>
    row && typeof row === 'object' && typeof (row as TeeWrite).ts === 'number'
      ? (row as TeeWrite)
      : null,
  )
  const { sends, sendLog, sent } = sendsByAuthor(
    readJsonl<Omit<SendRecord, 'by'> & { by?: string }>(drive, row =>
      row && typeof row === 'object' && typeof (row as SendRecord).sent === 'number' ? (row as Omit<SendRecord, 'by'> & { by?: string }) : null,
    ),
  )
  const anchorShiftMs =
    readJsonl<{ shiftMs: number }>(drive, row =>
      row && typeof row === 'object' && typeof (row as { anchor?: unknown }).anchor === 'number'
        ? (row as { shiftMs: number })
        : null,
    )[0]?.shiftMs ?? 0

  const cleanup = (): void => {
    rmSync(home, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
  if (process.env.PULSE_ARENA_KEEP) console.log(`kept arena: home=${home} cwd=${cwd}`)
  else if (!opts.keep) cleanup()

  return {
    fixture,
    teeLines,
    sends,
    sendLog,
    sent,
    driverOut,
    anchorShiftMs,
    paths: { home, cwd, drive, tee },
    cleanup,
  }
}


const ESC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<=>]*[A-Za-z@`~]|\x1b[()][0-9A-Za-z]|\x1b[A-Za-z=><]/g

function visibleText(s: string): string {
  return s.replace(ESC_RE, '').replace(/[\s─-╿]+/g, '')
}

function pct(xs: number[], p: number): number {
  if (xs.length === 0) return -1
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!
}

function enterSends(run: PulseRun): SendRecord[] {
  return run.sendLog.filter(s => Buffer.from(s.b64, 'base64').toString('utf8') === '\r')
}
