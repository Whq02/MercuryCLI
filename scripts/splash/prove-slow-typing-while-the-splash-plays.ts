#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { paintsBootFaceReady } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { recordPty } from '../lib/ptyRecorder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

const ROOT = resolve(import.meta.dir, '..', '..')
const COLS = 120
const ROWS = 40
const SPLASH_FRAME = '\x1b[?1049h'
const SPLASH_LEFT = 'starting…'
const RESTING = ' ready · '
const KEYS = 'abcdefghijklnpqrtuvwxyzABCDEFGHIJKLNPQRTUVWXYZ0123456789'
const FIX =
  'the splash hands what it read to the runtime as it exits (bye() in assets/splash/mercury-splash.mjs writes it on MERCURY_SPLASH_TELL_FD), runSplashBeside in src/platform/substrate/directSplash.ts reads it, and takeTerminalAfter in src/boot/earlyInput.ts puts it in front of what the terminal still holds; the runtime reads the keyboard and writes to the terminal only after the splash has exited (terminalIsOurs in src/screen/renderer/launcherAltHold.ts)'

let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}
const pause = (ms: number): Promise<void> => new Promise(resume => setTimeout(resume, ms))

const driver = posixPtyDriverOrSkip('prove-slow-typing-while-the-splash-plays')
const dist = builtDist()
const node = nodeBinPath()

type Start = {
  send: (keys: string) => void
  bytes: () => string
  screen: () => string
  shows: (test: (text: string) => boolean, ms?: number) => Promise<boolean>
  exited: (ms: number) => Promise<number | 'still running'>
  terminate: () => void
  end: () => Promise<void>
}

function start(label: string, args: string[] = [], env: Record<string, string> = {}): Start {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `splash-typing-${label}-`)))
  const home = join(root, 'home')
  const work = join(root, 'work')
  mkdirSync(work, { recursive: true })
  seedFirstRun(home, [work])
  const pty = recordPty({
    argv: [node, dist, ...args],
    cwd: work,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TMPDIR: tmpdir(),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      ANTHROPIC_API_KEY: 'fixture-key-000',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
      ...env,
    },
    cols: COLS,
    rows: ROWS,
    path: join(root, 'pty.bin'),
  })
  const chunks = (): Buffer[] => pty.records.filter(row => row.direction === 'output').map(row => row.bytes)
  let drawn = -1
  let last = ''
  const screen = (): string => {
    const written = chunks()
    if (written.length === drawn) return last
    drawn = written.length
    const tee = join(root, 'frame.tee')
    writeFileSync(tee, Buffer.concat(written.map((bytes, index) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(index)
      head.writeUInt32BE(bytes.length, 4)
      return Buffer.concat([head, bytes])
    })))
    const read = spawnSync(driver.python, [join(ROOT, 'scripts', 'ui', 'replay-tee-grid.py'), tee, String(COLS), String(ROWS), join(root, 'frame.json')], { encoding: 'utf8' })
    if (read.status !== 0) throw new Error(`scripts/ui/replay-tee-grid.py could not replay the terminal bytes (exit ${read.status}): ${read.stderr.trim()}`)
    last = read.stdout
    return last
  }
  let closed: Promise<void> | undefined
  const close = (): Promise<void> => (closed ??= pty.close())
  return {
    send: keys => { pty.send(keys) },
    bytes: () => Buffer.concat(chunks()).toString('utf8'),
    screen,
    shows: (test, ms = 60_000) => untilAsync(() => test(screen()), vshotBudgetMs(ms), 100),
    exited: async ms => {
      const code = await Promise.race([pty.exited, pause(vshotBudgetMs(ms)).then(() => 'still running' as const)])
      await pause(200)
      return code
    },
    terminate: () => { void close() },
    end: async () => {
      await close()
      reapDaemonFoldersSync([root])
      removeScratch(root)
    },
  }
}

const tail = (text: string): string => text.split('\n').filter(line => line.trim() !== '').slice(-12).join('\n')
const onLaunchMenu = (text: string): boolean => paintsBootFaceReady(text) && text.includes('New Session')
const inComposer = (text: string): boolean => text.includes(RESTING) && !text.includes('New Session')
const draftOf = (text: string): string => /❯ ?(.*?)\s*│?\s*$/m.exec(text)?.[1] ?? '(no composer line)'
const leftOnMainScreen = (bytes: string): boolean => bytes.lastIndexOf('\x1b[?1049l') > bytes.lastIndexOf('\x1b[?1049h') && bytes.lastIndexOf('\x1b[?25h') > bytes.lastIndexOf('\x1b[?25l')
const saidAfterTheSplash = (bytes: string): string => bytes.slice(bytes.lastIndexOf('\x1b[?1049l')).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

async function typedAllThrough(): Promise<void> {
  console.log('\nkeys typed from the first moment of a start, while the splash plays')
  const run = start('letters')
  try {
    const typed: string[] = []
    while (!run.bytes().includes(SPLASH_LEFT) && typed.length < KEYS.length) {
      run.send(KEYS[typed.length]!)
      typed.push(KEYS[typed.length]!)
      await pause(40)
    }
    const menu = await run.shows(onLaunchMenu)
    check('the launch menu comes up', menu, tail(run.screen()))
    check('keys were typed while the splash played (the leg is valid)', typed.length >= 5, `${typed.length} keys were sent before the splash left`)
    run.send('\r')
    const composer = menu && (await run.shows(inComposer))
    check('New Session opens the composer', composer, tail(run.screen()))
    check(`each of the ${typed.length} keys is in the composer once, in the order typed`, draftOf(run.screen()) === typed.join(''), `typed ${typed.join('')}; the composer holds ${draftOf(run.screen())}`)
  } finally {
    await run.end()
  }
}

async function enterDuringTheSweep(): Promise<void> {
  console.log('\nEnter typed while the splash plays, with a letter either side of it')
  const run = start('enter')
  try {
    const playing = await untilAsync(() => run.bytes().includes(SPLASH_FRAME), vshotBudgetMs(30_000), 10)
    check('the splash draws its first frame', playing, tail(run.bytes()))
    for (const key of ['x', '\r', 'y']) {
      run.send(key)
      await pause(30)
    }
    const menu = await run.shows(onLaunchMenu)
    await pause(vshotBudgetMs(1500))
    check('that Enter ended the sweep and started no session: the launch menu stands', menu && onLaunchMenu(run.screen()) && !run.screen().includes(RESTING), tail(run.screen()))
    run.send('\r')
    const composer = menu && (await run.shows(inComposer))
    check('the two letters are the draft, once each, with no line break between them', composer && draftOf(run.screen()) === 'xy', `the composer holds ${draftOf(run.screen())}`)
  } finally {
    await run.end()
  }
}

async function cancelDuringTheSweep(): Promise<void> {
  console.log('\nCtrl+C typed while the splash plays')
  const run = start('cancel')
  try {
    await untilAsync(() => run.bytes().includes(SPLASH_FRAME), vshotBudgetMs(30_000), 10)
    await pause(60)
    run.send('\x03')
    const code = await run.exited(20_000)
    check('the start ends with exit 0', code === 0, `exit ${code}`)
    check('the terminal is back on its main screen with the cursor shown, and says the launch was cancelled', leftOnMainScreen(run.bytes()) && saidAfterTheSplash(run.bytes()).includes('launch cancelled'), JSON.stringify(run.bytes().slice(-300)))
  } finally {
    await run.end()
  }
}

async function endedDuringTheSweep(): Promise<void> {
  console.log('\na start that is told to end (SIGTERM) while its splash plays')
  const run = start('ended')
  try {
    await untilAsync(() => run.bytes().includes(SPLASH_FRAME), vshotBudgetMs(30_000), 10)
    await pause(100)
    run.terminate()
    const code = await run.exited(20_000)
    check('the start ends with exit 143', code === 143, `exit ${code}`)
    check('the terminal is back on its main screen with the cursor shown', leftOnMainScreen(run.bytes()), JSON.stringify(run.bytes().slice(-300)))
  } finally {
    await run.end()
  }
}

async function refusalDuringTheSweep(): Promise<void> {
  console.log('\na start the runtime refuses while its splash plays')
  const run = start('refusal', ['--no-such-option'], { MERCURY_SPLASH_DELEGATED: '1' })
  try {
    const code = await run.exited(30_000)
    check('the start ends with exit 2', code === 2, `exit ${code}`)
    check('the refusal is on the main screen, after the splash is gone, and the cursor is shown', leftOnMainScreen(run.bytes()) && saidAfterTheSplash(run.bytes()).includes("unknown option '--no-such-option'"), JSON.stringify(run.bytes().slice(-300)))
  } finally {
    await run.end()
  }
}

console.log('prove-slow-typing-while-the-splash-plays')
await typedAllThrough()
await enterDuringTheSweep()
await cancelDuringTheSweep()
await endedDuringTheSweep()
await refusalDuringTheSweep()
if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ what is typed while the splash plays arrives once and in order')
