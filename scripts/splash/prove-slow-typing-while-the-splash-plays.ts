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
const CHORD_NOTICE = 'press ctrl+c again to close Mercury'
const KEYS = 'abcdefghijklnpqrtuvwxyzABCDEFGHIJKLNPQRTUVWXYZ0123456789'
const FIX =
  'the splash keeps raw mode across the hand-off (runSplashBeside in src/platform/substrate/directSplash.ts arms raw mode before spawning and cancels on any signal that raced past the splash; assets/splash/mercury-splash.mjs forwards keys read during exit on MERCURY_SPLASH_TELL_FD), takeTerminalAfter in src/boot/earlyInput.ts hands typed keys into early input before the terminal is read, and useInput in src/screen/renderer/bindings/use-input.ts attaches its input listener in useLayoutClaim before setRawMode stops early input'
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

function start(label: string, args: string[] = [], env: Record<string, string> = {}, opts: { parentDir?: string; exitSettleMs?: number } = {}): Start {
  const root = realpathSync(mkdtempSync(join(opts.parentDir ?? tmpdir(), `splash-typing-${label}-`)))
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
  const exitSettleMs = opts.exitSettleMs ?? 200
  return {
    send: keys => { pty.send(keys) },
    bytes: () => Buffer.concat(chunks()).toString('utf8'),
    screen,
    shows: (test, ms = 60_000) => untilAsync(() => test(screen()), vshotBudgetMs(ms), 100),
    exited: async ms => {
      const code = await Promise.race([pty.exited, pause(vshotBudgetMs(ms)).then(() => 'still running' as const)])
      if (exitSettleMs > 0) await pause(exitSettleMs)
      return code
    },
    terminate: () => { void close() },
    end: async () => {
      await close()
      if (opts.parentDir === undefined) {
        reapDaemonFoldersSync([root])
        removeScratch(root)
      }
    },
  }
}

const tail = (text: string): string => text.split('\n').filter(line => line.trim() !== '').slice(-12).join('\n')
const stripAnsi = (bytes: string): string => bytes.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
const onLaunchMenu = (text: string): boolean => paintsBootFaceReady(text) && text.includes('New Session')
const onSettingsScreen = (text: string): boolean => !text.includes('New Session') && (text.includes('esc back') || text.includes('What it controls') || text.includes('Boot Menu') || text.includes('Settings'))
const inComposer = (text: string): boolean => text.includes(RESTING) && !text.includes('New Session')
const draftOf = (text: string): string => /❯ ?(.*?)\s*│?\s*$/m.exec(text)?.[1] ?? '(no composer line)'
const leftOnMainScreen = (bytes: string): boolean => bytes.lastIndexOf('\x1b[?1049l') > bytes.lastIndexOf('\x1b[?1049h') && bytes.lastIndexOf('\x1b[?25h') > bytes.lastIndexOf('\x1b[?25l')
const mainScreenClean = (bytes: string): boolean => (!bytes.includes('\x1b[?1049h') || bytes.lastIndexOf('\x1b[?1049l') > bytes.lastIndexOf('\x1b[?1049h')) && (!bytes.includes('\x1b[?25l') || bytes.lastIndexOf('\x1b[?25h') > bytes.lastIndexOf('\x1b[?25l'))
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

async function measureWarmStart(cacheDir: string): Promise<{ holdMs: number; menuMs: number }> {
  const warm = start('warm', [], { NODE_COMPILE_CACHE: cacheDir })
  try {
    await warm.shows(onLaunchMenu)
  } finally {
    await warm.end()
  }
  const probe = start('measure', [], { NODE_COMPILE_CACHE: cacheDir })
  try {
    const t0 = performance.now()
    let holdMs = 0
    const seen = await untilAsync(() => {
      const plain = stripAnsi(probe.bytes())
      if (holdMs === 0 && plain.includes(SPLASH_LEFT)) holdMs = Math.round(performance.now() - t0)
      return plain.includes('New Session')
    }, vshotBudgetMs(30_000), 10)
    const menuMs = seen ? Math.round(performance.now() - t0) : 900
    return { holdMs: holdMs || Math.round(menuMs * 0.6), menuMs }
  } finally {
    await probe.end()
  }
}

async function runPool<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}

async function probeCtrlCAt(cacheDir: string, sweepRoot: string, label: string, trigger: { kind: 'ms'; at: number } | { kind: 'afterHold'; ms: number }): Promise<{ kind: 'exit0' | 'exit130' | 'chord' | 'fail'; detail: string }> {
  const run = start(label, [], { NODE_COMPILE_CACHE: cacheDir }, { parentDir: sweepRoot, exitSettleMs: 20 })
  try {
    const t0 = performance.now()
    let sentAt: number | null = null
    let sendError = false
    const fire = (): void => {
      if (sentAt !== null) return
      sentAt = performance.now() - t0
      try { run.send('\x03') } catch { sendError = true }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let holdPoll: ReturnType<typeof setInterval> | undefined
    if (trigger.kind === 'ms') {
      if (trigger.at === 0) fire()
      else timer = setTimeout(fire, trigger.at)
    } else {
      holdPoll = setInterval(() => {
        if (!run.bytes().includes(SPLASH_LEFT)) return
        clearInterval(holdPoll)
        holdPoll = undefined
        if (trigger.ms === 0) fire()
        else timer = setTimeout(fire, trigger.ms)
      }, 2)
    }
    const maxWait = trigger.kind === 'ms' ? Math.max(trigger.at + 6000, 8000) : 8000
    let menuSeenAt: number | null = null
    const outcome = await Promise.race([
      run.exited(maxWait).then(code => ({ type: 'exited' as const, code })),
      untilAsync(
        () => {
          if (menuSeenAt === null && stripAnsi(run.bytes()).includes('New Session')) menuSeenAt = performance.now() - t0
          return sentAt !== null && menuSeenAt !== null && performance.now() - t0 >= Math.max(sentAt, menuSeenAt) + 400
        },
        vshotBudgetMs(maxWait),
        25,
      ).then(() => ({ type: 'stayed' as const })),
    ])
    if (timer) clearTimeout(timer)
    if (holdPoll) clearInterval(holdPoll)
    if (outcome.type === 'exited' && outcome.code !== 'still running') {
      if (outcome.code !== 0 && outcome.code !== 130) return { kind: 'fail', detail: `unexpected exit ${outcome.code}` }
      if (!mainScreenClean(run.bytes())) return { kind: 'fail', detail: `exit ${outcome.code} left alt screen or hidden cursor` }
      return { kind: outcome.code === 0 ? 'exit0' : 'exit130', detail: '' }
    }
    const text = run.screen()
    if (!onLaunchMenu(text)) return { kind: 'fail', detail: `still running without launch menu (${sendError ? 'send failed' : 'stalled'}): ${tail(text)}` }
    if (!text.includes(CHORD_NOTICE)) return { kind: 'fail', detail: `Ctrl+C swallowed: launch menu stayed up without "${CHORD_NOTICE}"` }
    return { kind: 'chord', detail: '' }
  } finally {
    await run.end()
  }
}

async function ctrlCAcrossTheWholeStart(cacheDir: string, sweepRoot: string, menuMs: number): Promise<void> {
  const endMs = Math.ceil((menuMs + 200) / 10) * 10
  console.log(`\nCtrl+C at every 10 ms from spawn to menu + 200 ms (0..${endMs} ms, 2 passes) plus hand-off edge probes`)
  const cases: Array<{ tag: string; label: string; trigger: { kind: 'ms'; at: number } | { kind: 'afterHold'; ms: number } }> = []
  for (let pass = 1; pass <= 2; pass++) {
    for (let at = 0; at <= endMs; at += 10) {
      cases.push({ tag: `pass ${pass} @${at}ms`, label: `c-p${pass}-${at}`, trigger: { kind: 'ms', at } })
    }
  }
  for (let pass = 1; pass <= 2; pass++) {
    for (const ms of [0, 2, 5, 10, 15, 20]) {
      cases.push({ tag: `edge pass ${pass} hold+${ms}ms`, label: `c-edge-p${pass}-${ms}`, trigger: { kind: 'afterHold', ms } })
    }
  }
  const outcomes = await runPool(cases, 2, c => probeCtrlCAt(cacheDir, sweepRoot, c.label, c.trigger).then(r => ({ c, r })))
  let exit0 = 0
  let exit130 = 0
  let chord = 0
  const bad: string[] = []
  for (const { c, r } of outcomes) {
    if (r.kind === 'exit0') exit0++
    else if (r.kind === 'exit130') exit130++
    else if (r.kind === 'chord') chord++
    else bad.push(`${c.tag}: ${r.detail}`)
  }
  check(
    `every Ctrl+C across all ${cases.length} starts acted on the launch (exit 0: ${exit0}, exit 130: ${exit130}, menu chord notice: ${chord})`,
    bad.length === 0,
    `${bad.length} failed: ${bad.slice(0, 6).join(' | ')}`,
  )
  check(
    'the sweep covered splash cancel (exit 0), hand-off cancel (exit 130) and menu exit chord',
    exit0 > 0 && exit130 > 0 && chord > 0,
    `exit0=${exit0}, exit130=${exit130}, chord=${chord}`,
  )
}

async function typedKeyAcrossTheWholeStart(cacheDir: string, sweepRoot: string, holdMs: number, menuMs: number): Promise<void> {
  const endMs = Math.ceil((menuMs + 200) / 10) * 10
  const points = new Set<number>()
  for (let at = 0; at <= endMs; at += 20) points.add(at)
  const seamStart = Math.max(0, Math.floor((holdMs - 60) / 10) * 10)
  const seamEnd = Math.min(endMs, Math.ceil((menuMs + 120) / 10) * 10)
  for (let at = seamStart; at <= seamEnd; at += 10) points.add(at)
  const offsets = [...points].sort((a, b) => a - b)
  console.log(`\ntyped "s" across the whole start (${offsets.length} offsets across 0..${endMs} ms, 10 ms step through ${seamStart}..${seamEnd} ms)`)
  const outcomes = await runPool(offsets, 2, async at => {
    const run = start(`key-${at}`, [], { NODE_COMPILE_CACHE: cacheDir }, { parentDir: sweepRoot, exitSettleMs: 20 })
    try {
      const t0 = performance.now()
      let sentAt: number | null = null
      const fire = (): void => {
        if (sentAt !== null) return
        sentAt = performance.now() - t0
        try { run.send('s') } catch {}
      }
      const plain = (): string => run.bytes().replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      let menuSeenAt: number | null = null
      const timer = at === 0 ? (fire(), undefined) : setTimeout(fire, at)
      await untilAsync(
        () => {
          const p = plain()
          if (p.includes('esc back') || p.includes('What it controls')) return true
          if (menuSeenAt === null && p.includes('New Session')) menuSeenAt = performance.now() - t0
          return sentAt !== null && menuSeenAt !== null && performance.now() - t0 >= Math.max(sentAt, menuSeenAt) + 600
        },
        vshotBudgetMs(15_000),
        30,
      )
      if (timer) clearTimeout(timer)
      const beforeEnter = run.screen()
      if (onSettingsScreen(beforeEnter)) return { kind: 'menu' as const, detail: '' }
      if (!onLaunchMenu(beforeEnter)) return { kind: 'fail' as const, detail: `@${at}ms: neither launch menu nor settings (${tail(beforeEnter).slice(0, 120)})` }
      run.send('\r')
      const sawNext = await untilAsync(() => { const p = plain(); return p.includes(RESTING) || p.includes('What it controls') }, vshotBudgetMs(15_000), 30)
      if (sawNext) await pause(80)
      const afterEnter = run.screen()
      if (onSettingsScreen(afterEnter)) return { kind: 'menu' as const, detail: '' }
      const composer = inComposer(afterEnter) || (await run.shows(inComposer, 5_000))
      const settled = run.screen()
      if (onSettingsScreen(settled)) return { kind: 'menu' as const, detail: '' }
      const draft = draftOf(settled)
      if (composer && draft === 's') return { kind: 'composer' as const, detail: '' }
      return { kind: 'fail' as const, detail: `@${at}ms: composer=${composer} draft=${JSON.stringify(draft)}` }
    } finally {
      await run.end()
    }
  })
  let inDraft = 0
  let inMenu = 0
  const bad: string[] = []
  for (const r of outcomes) {
    if (r.kind === 'composer') inDraft++
    else if (r.kind === 'menu') inMenu++
    else bad.push(r.detail)
  }
  check(
    `every typed "s" across all ${offsets.length} offsets arrived once (composer: ${inDraft}, launch menu: ${inMenu})`,
    bad.length === 0,
    `${bad.length} failed: ${bad.slice(0, 6).join(' | ')}`,
  )
  check(
    'the typed-key sweep covered both pre-menu (composer) and menu arrival',
    inDraft > 0 && inMenu > 0,
    `composer=${inDraft}, menu=${inMenu}`,
  )
}

console.log('prove-slow-typing-while-the-splash-plays')
await typedAllThrough()
await enterDuringTheSweep()
await cancelDuringTheSweep()
await endedDuringTheSweep()
await refusalDuringTheSweep()
const sweepRoot = realpathSync(mkdtempSync(join(tmpdir(), 'splash-sweep-')))
const sweepCache = join(sweepRoot, 'compile-cache')
mkdirSync(sweepCache, { recursive: true })
try {
  const { holdMs, menuMs } = await measureWarmStart(sweepCache)
  await ctrlCAcrossTheWholeStart(sweepCache, sweepRoot, menuMs)
  await typedKeyAcrossTheWholeStart(sweepCache, sweepRoot, holdMs, menuMs)
} finally {
  reapDaemonFoldersSync([sweepRoot])
  removeScratch(sweepRoot)
}
if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ what is typed while the splash plays arrives once and in order')
