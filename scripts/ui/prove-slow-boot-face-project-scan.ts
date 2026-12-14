#!/usr/bin/env bun
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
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
const FIX =
  'scanBootFaceFacts in src/screen/boot-face/bootCardFacts.ts must paint the same Continue row on frame 1 (for both existing and fresh folders) while BootSplashScreen loads pickerProjects after paint and MercuryHome defers its memory-at-start scan while parked behind the launch menu'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const driver = posixPtyDriverOrSkip('prove-slow-boot-face-project-scan')
const dist = builtDist()
const node = nodeBinPath()
const stripAnsi = (s: string): string => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

function seedManyProjects(root: string): { home: string; existingCwd: string; freshCwd: string } {
  const home = join(root, 'home')
  const projects = join(home, 'projects')
  const repos = join(root, 'repos')
  mkdirSync(projects, { recursive: true })
  mkdirSync(repos, { recursive: true })
  const nowSec = Math.floor(Date.now() / 1000)
  let existingCwd = ''
  for (let i = 0; i < 60; i++) {
    const dir = join(repos, `repo-${String(i).padStart(3, '0')}`)
    mkdirSync(dir, { recursive: true })
    if (i === 0) existingCwd = dir
    const slug = `${dir.replace(/[^a-zA-Z0-9]/g, '-')}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`
    const store = join(projects, slug)
    mkdirSync(store, { recursive: true })
    const tSec = nowSec - (i + 1) * 300
    writeFileSync(join(store, 'project.json'), JSON.stringify({ schema: 1, dir, firstChatAt: tSec * 1000, firstSessionId: randomUUID() }) + '\n')
    for (let j = 0; j < 2; j++) {
      const sid = randomUUID()
      const file = join(store, `${sid}.jsonl`)
      const ts = new Date((tSec - j * 10) * 1000).toISOString()
      const u = JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId: sid, cwd: dir, timestamp: ts, message: { role: 'user', content: `hello ${i} ${j}` } })
      const a = JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: sid, cwd: dir, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } })
      writeFileSync(file, `${u}\n${a}\n`)
      const d = new Date((tSec - j * 10) * 1000)
      utimesSync(file, d, d)
    }
    const dirDate = new Date(tSec * 1000)
    utimesSync(store, dirDate, dirDate)
  }
  const freshCwd = join(repos, 'brand-new-folder')
  mkdirSync(freshCwd, { recursive: true })
  seedFirstRun(home, [existingCwd, freshCwd])
  return { home, existingCwd, freshCwd }
}

function replayScreen(root: string, chunks: Buffer[]): string {
  const tee = join(root, 'frame.tee')
  writeFileSync(
    tee,
    Buffer.concat(
      chunks.map((bytes, index) => {
        const head = Buffer.alloc(8)
        head.writeUInt32BE(index)
        head.writeUInt32BE(bytes.length, 4)
        return Buffer.concat([head, bytes])
      }),
    ),
  )
  const read = spawnSync(driver.python, [join(ROOT, 'scripts', 'ui', 'replay-tee-grid.py'), tee, String(COLS), String(ROWS), join(root, 'frame.json')], { encoding: 'utf8' })
  if (read.status !== 0) throw new Error(`replay-tee-grid.py failed (${read.status}): ${read.stderr.trim()}`)
  return read.stdout
}

async function driveStart(label: string, home: string, cwd: string, root: string): Promise<{ menuScreen: string; composerScreen: string }> {
  const sub = join(root, label)
  mkdirSync(sub, { recursive: true })
  const pty = recordPty({
    argv: [node, dist],
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TMPDIR: tmpdir(),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      MERCURY_SPLASH: 'off',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(sub, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      ANTHROPIC_API_KEY: 'fixture-key-000',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    },
    cols: COLS,
    rows: ROWS,
    path: join(sub, 'pty.bin'),
  })
  const outChunks = (): Buffer[] => pty.records.filter(r => r.direction === 'output').map(r => r.bytes)
  const plain = (): string => stripAnsi(Buffer.concat(outChunks()).toString('utf8'))
  try {
    await untilAsync(() => { const p = plain(); return paintsBootFaceReady(p) && p.includes('New Session') && p.includes('Continue') && p.includes('Dir:') }, vshotBudgetMs(30_000), 30)
    let menuScreen = replayScreen(sub, outChunks())
    if (!menuScreen.includes('Dir:')) {
      await untilAsync(() => { menuScreen = replayScreen(sub, outChunks()); return menuScreen.includes('Dir:') }, vshotBudgetMs(10_000), 100)
    }
    pty.send('\r')
    await untilAsync(() => plain().includes(' ready · '), vshotBudgetMs(30_000), 30)
    const composerScreen = replayScreen(sub, outChunks())
    return { menuScreen, composerScreen }
  } finally {
    await pty.close()
  }
}

console.log('── launch menu project scan: Continue row on frame 1 in a 60-project home ──')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'boot-face-scan-')))
try {
  const { home, existingCwd, freshCwd } = seedManyProjects(root)

  const existing = await driveStart('existing', home, existingCwd, root)
  check('existing project: launch menu renders Continue Last in repo-000', paintsBootFaceReady(existing.menuScreen) && /\bContinue Last\b(?![ \t]+Session)/.test(existing.menuScreen) && existing.menuScreen.includes('Dir: repo-000'), existing.menuScreen.slice(-400))
  check('existing project: Enter opens the chat composer cleanly', existing.composerScreen.includes(' ready · ') && !existing.composerScreen.includes('New Session'), existing.composerScreen.slice(-400))

  const fresh = await driveStart('fresh', home, freshCwd, root)
  check('fresh folder: launch menu renders cross-project Continue for repo-000', paintsBootFaceReady(fresh.menuScreen) && /\bContinue Last\b(?![ \t]+Session)/.test(fresh.menuScreen) && fresh.menuScreen.includes('repo-000'), fresh.menuScreen.slice(-400))
  check('fresh folder: Enter opens the chat composer cleanly', fresh.composerScreen.includes(' ready · ') && !fresh.composerScreen.includes('New Session'), fresh.composerScreen.slice(-400))
} finally {
  reapDaemonFoldersSync([root])
  removeScratch(root)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ launch menu project scan proof passes')
