#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { checkNativePackDir, nativePackDirFor, nativePlatform } from '../../src/platform/native/pack.ts'
import { WHISPER_MODELS_SEGMENTS, WHISPER_MODELS_VENDOR_PATH, checkWhisperModel, whisperDefaultModel, type WhisperModelPin } from '../../src/integrations/voice/whisperModels.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const VSHOT = join(import.meta.dir, 'vshot.py')
const FIXTURE = join(ROOT, 'scripts', 'voice', 'voice-transcriber-fixture-server.ts')
const SPEECH = join(ROOT, 'scripts', 'voice', 'fixtures', 'on-device-take.wav')
const SPOKEN = /seven ships/i
const CLOUD_TRANSCRIPT = 'the quick brown fox jumps over the lazy dog'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail.slice(0, 400) : ''}`)
}

const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') {
  console.error(`no POSIX pty capture driver on this host (${driver.kind}) — the on-device voice journey cannot run here`)
  process.exit(1)
}
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}
const PLATFORM = nativePlatform()
const packBesideBundle = nativePackDirFor(join(ROOT, 'dist'), PLATFORM)
const packCheck = checkNativePackDir(packBesideBundle, { digest: true })
if (packCheck.state !== 'ok' || packCheck.manifest.packs.whisper === undefined) {
  console.log(`prove-voice-local-journey: SKIPPED — no on-device transcriber pack beside the bundle for ${PLATFORM} (${packCheck.state === 'ok' ? `the native pack at ${packBesideBundle} was built without it` : packCheck.note}); the host that built dist had no cargo or cmake, and the build degraded honestly`)
  process.exit(1)
}
const MODEL = whisperDefaultModel()
const MODEL_PIN: WhisperModelPin = { kind: 'catalogue', row: MODEL, pinned: false }
const MODEL_CANDIDATES = ((): string[] => {
  const dirs = [join(ROOT, WHISPER_MODELS_VENDOR_PATH)]
  const common = spawnSync('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const mainRoot = common.status === 0 ? dirname(common.stdout.trim()) : ''
  if (mainRoot !== '' && mainRoot !== '.' && resolve(mainRoot) !== ROOT) dirs.push(join(mainRoot, WHISPER_MODELS_VENDOR_PATH))
  dirs.push(join(packBesideBundle, 'models'))
  return dirs.map(dir => join(dir, MODEL.file))
})()
const modelSourceNote = (path: string): string => {
  const read = checkWhisperModel(MODEL_PIN, { dir: dirname(path), digest: true })
  return read.state === 'present' ? 'ok' : read.note
}
const MODEL_SOURCE = MODEL_CANDIDATES.find(path => modelSourceNote(path) === 'ok') ?? null
if (MODEL_SOURCE === null) {
  console.log(`prove-voice-local-journey: SKIPPED — no ${MODEL.file} verified against the lock to seed the scratch homes from; looked at ${MODEL_CANDIDATES.map(path => `${path} (${modelSourceNote(path)})`).join('; ')} (bun run scripts/vendor/fetch-whisper-models.ts fetches it into ${WHISPER_MODELS_VENDOR_PATH})`)
  process.exit(1)
}

const scratch = mkdtempSync(join(tmpdir(), 'voice-local-journey-'))
const shimDir = join(scratch, 'bin')
mkdirSync(shimDir, { recursive: true })
for (const exe of ['git', 'ssh']) {
  const path = join(shimDir, exe)
  writeFileSync(path, `#!/bin/sh\nexit 128\n`)
  chmodSync(path, 0o755)
}

const preload = join(scratch, 'tripwire.cjs')
writeFileSync(
  preload,
  `'use strict'
const fs = require('node:fs')
const net = require('node:net')
const tls = require('node:tls')
const LOG = process.env.PROOF_NETLOG
const log = line => { try { fs.appendFileSync(LOG, line + '\\n') } catch {} }
const isLocal = host => host === '127.0.0.1' || host === '::1' || host === 'localhost' || host === undefined || host === ''
const origConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] }
  if (opts.path) return origConnect.apply(this, args)
  const host = opts.host || 'localhost'
  if (isLocal(host)) { log('tcp-local ' + host + ':' + opts.port); return origConnect.apply(this, args) }
  log('tcp ' + host + ':' + opts.port)
  throw new Error('tripwire: tcp ' + host + ':' + opts.port)
}
const origTls = tls.connect
tls.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] }
  const host = opts.host || opts.servername || 'localhost'
  if (isLocal(host)) { log('tls-local ' + host + ':' + (opts.port ?? '')); return origTls.apply(this, args) }
  log('tls ' + host + ':' + (opts.port ?? ''))
  throw new Error('tripwire: tls ' + host)
}
try { require('node:module').syncBuiltinESMExports() } catch {}
const origFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const target = typeof input === 'string' ? input : String((input && input.url) || input)
  let host = ''
  try { host = new URL(target).hostname } catch {}
  if (process.env.PROOF_MODEL_URL === target) { log('model-fixture ' + target); return Promise.resolve(new Response(fs.readFileSync(process.env.PROOF_MODEL_FILE))) }
  if (isLocal(host)) { log('fetch-local ' + target); return origFetch(input, init) }
  log('fetch ' + target)
  return Promise.reject(new Error('tripwire: fetch ' + target))
}
`,
)

function voiceWords(screen: string): string {
  const words: string[] = []
  let message = false
  for (const row of screen.split('\n')) {
    const left = row.indexOf('│'), right = row.lastIndexOf('│')
    const text = left >= 0 && right > left ? row.slice(left + 1, right).trim() : ''
    if (text.startsWith('❯ /voice')) message = true
    else if (text === '') message = false
    if (message) words.push(text)
  }
  return words.join(' ')
}

const DEAD = 'http://127.0.0.1:9'
function childEnv(home: string, netlog: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
    PROOF_NETLOG: netlog,
    NODE_OPTIONS: `--require ${preload}`,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_OPERATOR: 'sam',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(scratch, 'daemon'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    ANTHROPIC_BASE_URL: DEAD,
    BROWSER: 'true',
    MERCURY_VOICE_BACKEND: 'fixture',
    MERCURY_VOICE_FIXTURE_WAV: SPEECH,
    MERCURY_UPDATE_NOTICE: '0',
  }
  for (const key of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'OPENROUTER_API_KEY',
    'GOOGLE_API_KEY',
    'GEMINI_API_KEY',
    'HF_TOKEN',
    'ZAI_API_KEY',
    'MOONSHOT_API_KEY',
    'DEEPSEEK_API_KEY',
    'MERCURY_NATIVE_PACK_DIR',
    'MERCURY_VOICE_DEBUG_WAV_DIR',
    'MERCURY_VOICE_BOUND_MS',
    'MERCURY_WHISPER_MODEL',
    'MERCURY_HOME',
    'MERCURY_OPENAI_API_BASE',
    'MERCURY_GEMINI_API_BASE',
    'MERCURY_CONCOURSE',
    'MERCURY_CONCOURSE_FIXTURE',
    'NODE_ENV',
    'CI',
  ]) {
    delete env[key]
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

const netlines = (netlog: string): string[] => (existsSync(netlog) ? readFileSync(netlog, 'utf8').split('\n').filter(l => l.trim() !== '') : [])
const nonLoopback = (lines: string[]): string[] => lines.filter(l => !(l.startsWith('tcp-local') || l.startsWith('tls-local') || l.includes('-local.') || l.startsWith('fetch-local')))
const voiceWires = (lines: string[]): string[] => lines.filter(l => l.includes('/audio/') || l.includes(':generateContent') || l.includes('huggingface'))
const ledgerPosts = (ledger: string): string[] => (existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(l => l.includes(' POST ')) : [])

interface Fixture {
  child: ChildProcess
  port: number
  ledger: string
}
async function startFixture(tag: string, delayMs: number): Promise<Fixture> {
  const ledger = join(scratch, `${tag}-ledger.log`)
  const child = spawn(process.execPath, ['run', FIXTURE, String(delayMs), ledger, CLOUD_TRANSCRIPT], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolvePort, reject) => {
    const killer = setTimeout(() => reject(new Error('fixture never printed PORT')), 15_000)
    child.stdout?.on('data', (chunk: Buffer) => {
      const m = /PORT (\d+)/.exec(chunk.toString())
      if (m) {
        clearTimeout(killer)
        resolvePort(Number(m[1]))
      }
    })
  })
  return { child, port, ledger }
}

interface DriveResult {
  status: number | null
  gridText: string
  marks: Record<string, string>
  stderr: string
  endReason: string
}
function drive(tag: string, home: string, netlog: string, sends: unknown[], total: number, extraEnv: Record<string, string | undefined>): DriveResult {
  const grid = join(scratch, `${tag}-grid.json`)
  const cfgPath = join(scratch, `${tag}-vshot.json`)
  writeFileSync(cfgPath, JSON.stringify({ argv: ['node', DIST, '--chat'], sends, total, cols: 120, rows: 40, out: grid, title: tag }))
  const res = spawnSync(driver.python, [VSHOT, cfgPath], {
    encoding: 'utf-8',
    env: childEnv(home, netlog, extraEnv),
    cwd: ROOT,
    timeout: vshotBudgetMs(150_000),
  })
  let gridText = ''
  let endReason = ''
  const marks: Record<string, string> = {}
  if (existsSync(grid)) {
    const payload = JSON.parse(readFileSync(grid, 'utf8')) as {
      grid?: Array<Array<{ c: string }>>
      marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }>
      endReason?: string
    }
    const text = (g: Array<Array<{ c: string }>>): string => g.map(row => row.map(c => c.c).join('')).join('\n')
    for (const m of payload.marks ?? []) marks[m.label] = text(m.grid)
    gridText = [...Object.values(marks), payload.grid ? text(payload.grid) : ''].join('\n')
    endReason = payload.endReason ?? ''
  }
  return { status: res.status, gridText, marks, stderr: (res.stderr ?? '').trim(), endReason }
}
const seededHome = (name: string, withModel = true): string => {
  const home = join(scratch, name)
  seedFirstRun(home, [ROOT])
  if (!withModel) {
    console.log(`  · ${name}: seeded WITHOUT the model on purpose (the download-door leg)`)
    return home
  }
  const dir = join(home, ...WHISPER_MODELS_SEGMENTS)
  mkdirSync(dir, { recursive: true })
  copyFileSync(MODEL_SOURCE, join(dir, MODEL.file))
  const read = checkWhisperModel(MODEL_PIN, { home })
  check(`${name}: ${MODEL.file} copied from ${MODEL_SOURCE} into ${dir} reads as present before the boot`, read.state === 'present', read.state === 'present' ? '' : 'the seeded model failed checkWhisperModel in src/integrations/voice/whisperModels.ts; refetch it with bun run scripts/vendor/fetch-whisper-models.ts — ' + read.note)
  return home
}

const ADMITTED = '← back'
const OPENING: unknown[] = [
  { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
  { atTick: 110, data: '\x15/voice on', awaitText: ADMITTED, minTick: 5, awaitStableTicks: 2 },
  { afterPrevTicks: 3, data: '\r' },
]
const gridLines = (text: string, needle: string): string => text.split('\n').filter(l => l.includes(needle)).join(' · ')
const paneFlow = (screen: string): string =>
  screen
    .split('\n')
    .map(row => {
      const left = row.indexOf('│')
      const right = row.lastIndexOf('│')
      return left >= 0 && right > left ? row.slice(left + 1, right) : row
    })
    .map(l => l.trim())
    .filter(l => l !== '')
    .join(' ')
    .replace(/\s+/g, ' ')
const RECORDING_LINE = 'recording · release space to stop · esc cancels'
const TICK_MS = 200
const SCALE = ((): number => {
  const raw = Number(process.env.MERCURY_VSHOT_BUDGET_SCALE ?? '1')
  return Number.isFinite(raw) && raw > 0 ? raw : 1
})()
const { FIRST_REPEAT_WINDOW_MS, RELEASE_GAP_CEILING_MS, RELEASE_GAP_FACTOR, releaseGapMs } = await import('../../src/integrations/voice/holdToTalk.ts')
const REPEAT_GAP_TARGET_MS = Math.min(FIRST_REPEAT_WINDOW_MS - 400, RELEASE_GAP_CEILING_MS / RELEASE_GAP_FACTOR + 100)
const REPEAT_TICKS = Math.max(1, Math.floor(REPEAT_GAP_TARGET_MS / (TICK_MS * SCALE)))
const REPEAT_GAP_MS = REPEAT_TICKS * TICK_MS * SCALE
const REPEAT = { afterPrevTicks: REPEAT_TICKS, data: ' ' }
const repeatsFor = (ms: number): unknown[] => Array.from({ length: Math.max(1, Math.ceil(ms / REPEAT_GAP_MS)) }, () => REPEAT)
const HOLD_PAST_THRESHOLD_MS = 1_200
function hold(press: Record<string, unknown>, opts: { mark?: string; beyondMs?: number } = {}): unknown[] {
  const repeats = repeatsFor(HOLD_PAST_THRESHOLD_MS)
  if (opts.mark === undefined) return [{ ...press, data: ' ' }, ...repeats, REPEAT]
  return [
    { ...press, data: ' ' },
    ...repeats,
    { requireAwait: true, awaitText: RECORDING_LINE, repeatEveryTicks: REPEAT_TICKS, mark: opts.mark, data: ' ' },
    ...(opts.beyondMs === 0 ? [] : repeatsFor(opts.beyondMs ?? 400)),
  ]
}
const stuckWords = (res: { status: number | null; stderr: string }): string => {
  const rows = res.stderr.split('\n').filter(l => l.includes('never settled within the ceiling')).map(l => l.replace(/; saw=.*$/, ''))
  return `vshot ${res.status}: ${rows.length > 0 ? rows.join(' · ') : res.stderr.slice(-300)}`
}
console.log(`  · budget scale ${SCALE}: a held key is one space per ${REPEAT_GAP_MS} ms (the product then allows ${releaseGapMs(REPEAT_GAP_MS)} ms between repeats before it reads a release), ${repeatsFor(HOLD_PAST_THRESHOLD_MS).length} repeats past the ${HOLD_PAST_THRESHOLD_MS} ms mark, then the key keeps repeating every ${REPEAT_GAP_MS} ms while the take opens, until the recording line paints`)

console.log('============================================================')
console.log(` voice input — the on-device road on the bundle (${MODEL.name}, ${PLATFORM})`)
console.log('============================================================')
console.log(`  · the model ${MODEL.file} (${MODEL.bytes} bytes, sha256 against the lock) seeds every scratch home from ${MODEL_SOURCE}`)

console.log('[0] poison control — the tripwire trips on a non-loopback fetch')
{
  const netlog = join(scratch, 'poison-net.log')
  let tripped = false
  try {
    execFileSync('node', ['-e', "fetch('http://203.0.113.9:80/v1/audio/transcriptions').then(() => process.exit(0), () => process.exit(3))"], { env: childEnv(join(scratch, 'poison-home'), netlog), timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    tripped = true
  }
  check('control: a poison-host fetch trips and logs', tripped && netlines(netlog).some(l => l.startsWith('fetch ')), 'the tripwire preload written near the top of this file did not trip or log a non-loopback fetch; fix its fetch patch, or the proof cannot see a leak — netlog: ' + netlines(netlog).join(' · '))
}

console.log('[A] no key at all — /voice on names the on-device road; a hold, its release; the words land; nothing leaves')
{
  const netlog = join(scratch, 'keyless-net.log')
  const res = drive(
    'keyless',
    seededHome('home-a'),
    netlog,
    [
      ...OPENING,
      ...hold({ requireAwait: true, awaitText: 'voice input ON', awaitStableTicks: 2, mark: 'on' }, { mark: 'recording' }),
      { requireAwait: true, awaitText: 'seven ships', awaitStableTicks: 2, mark: 'landed', data: ' z' },
      { afterPrevTicks: 3, mark: 'typed-after', data: '' },
    ],
    170,
    {},
  )
  check('the drive delivered every send (a real boot)', res.status === 0, 'a send never reached its awaited text, so the screen it waits for did not paint; read the saw= and grid files under the scratch dir named at the end — ' + stuckWords(res))
  check('/voice on names the on-device transcriber, the engine, the model and the pack', (res.marks.on ?? '').includes(`transcriber: on-device — whisper.cpp ${MODEL.name} (pack `) && (res.marks.on ?? '').includes('beside the'), 'the status text built by transcriberWords in src/integrations/voice/voiceSession.ts must read transcriber: on-device — whisper.cpp <model> (pack ... beside the ...) — ' + gridLines(res.marks.on ?? '', 'transcriber'))
  check('the hold past the threshold: the footer paints ● recording · release space to stop · esc cancels', (res.marks.recording ?? '').includes(`● ${RECORDING_LINE}`), 'the held space did not open a take that paints RECORDING_FOOTER from src/integrations/voice/voiceSession.ts; check the hold timing in src/integrations/voice/holdToTalk.ts — ' + gridLines(res.marks.recording ?? '', 'recording'))
  check('the fixture\'s words land in the composer, decoded on this machine', SPOKEN.test(res.marks.landed ?? ''), 'the on-device transcript of scripts/voice/fixtures/on-device-take.wav (seven ships) did not reach the composer; check the take path in src/integrations/voice/voiceSession.ts — ' + gridLines(res.marks.landed ?? '', '❯'))
  check('the cursor sat at the END: a typed character lands after the words', /breakfast\.? z/.test(res.marks['typed-after'] ?? ''), 'the transcript landed but the cursor was not left at the end of the composer text; check where src/integrations/voice/voiceSession.ts inserts the words — ' + gridLines(res.marks['typed-after'] ?? '', '❯'))
  check('the receipt says transcribed on this machine, naming the model', (res.marks['typed-after'] ?? res.marks.landed ?? '').includes(`transcribed on this machine (${MODEL.name})`), 'the receipt must read transcribed on this machine (<model name>) as built in src/integrations/voice/voiceSession.ts — ' + gridLines(res.marks['typed-after'] ?? '', 'transcribed'))
  const lines = netlines(netlog)
  check('no voice wire left the child at all, loopback included', voiceWires(lines).length === 0, 'the on-device road must send no audio or transcription request, even to loopback; stop the call that opened the wire named here — ' + voiceWires(lines).join(' · '))
  check('nothing left loopback', nonLoopback(lines).length === 0, 'the on-device journey opened a non-loopback connection; remove that call from the voice path — ' + nonLoopback(lines).join(' · '))
  check('the child made no HTTP request of any kind', !lines.some(l => l.startsWith('fetch')), 'the on-device journey made an HTTP request; remove that call from the voice path — ' + lines.filter(l => l.startsWith('fetch')).join(' · '))
}

console.log('[B] an OpenAI key AND the pack — the order law on the bundle: still zero requests')
{
  const netlog = join(scratch, 'keyed-net.log')
  const fx = await startFixture('keyed', 0)
  const res = drive(
    'keyed',
    seededHome('home-b'),
    netlog,
    [
      ...OPENING,
      ...hold({ requireAwait: true, awaitText: 'voice input ON', awaitStableTicks: 2, mark: 'on' }, { mark: 'recording' }),
      { requireAwait: true, awaitText: 'seven ships', awaitStableTicks: 2, mark: 'landed', data: '' },
      { afterPrevTicks: 3, data: '' },
    ],
    170,
    { OPENAI_API_KEY: 'sk-fixture-voice-000000000000000000000000', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${fx.port}/v1` },
  )
  fx.child.kill('SIGTERM')
  check('the drive delivered', res.status === 0, 'a send never reached its awaited text, so the screen it waits for did not paint; read the saw= and grid files under the scratch dir named at the end — ' + stuckWords(res))
  check('/voice on still names the on-device transcriber beside the signed-in key', (res.marks.on ?? '').includes('transcriber: on-device — whisper.cpp'), 'with a key and the pack both present, transcriberWords in src/integrations/voice/voiceSession.ts must still choose the on-device road — ' + gridLines(res.marks.on ?? '', 'transcriber'))
  check('the words land on this machine', SPOKEN.test(res.marks.landed ?? '') && (res.marks.landed ?? '').includes('transcribed on this machine'), 'with a key present the take must still be transcribed on-device and receipted as such; check the transcriber choice in src/integrations/voice/voiceSession.ts — ' + gridLines(res.marks.landed ?? '', '❯'))
  check('the loopback transcriber served NOTHING', ledgerPosts(fx.ledger).length === 0, 'the cloud transcriber fixture received a POST although the pack is present; the on-device road must win over a key — ' + ledgerPosts(fx.ledger).join(' | '))
  const lines = netlines(netlog)
  check('no voice wire left the child, loopback included', voiceWires(lines).length === 0, 'with a key and the pack, no audio or transcription request may leave; stop the call that opened the wire named here — ' + voiceWires(lines).join(' · '))
  check('nothing left loopback', nonLoopback(lines).length === 0, 'the keyed on-device journey opened a non-loopback connection; remove that call from the voice path — ' + nonLoopback(lines).join(' · '))
}

console.log('[C] first on downloads once, the bare command captures, off persists across restart')
{
  const home = seededHome('home-c', false)
  const netlog = join(scratch, 'setup-net.log')
  const first = drive('setup', home, netlog, [
    ...OPENING,
    { requireAwait: true, awaitText: 'voice input ON', awaitStableTicks: 2, mark: 'downloaded', data: '/voice' },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: RECORDING_LINE, awaitStableTicks: 2, mark: 'recording', data: '/voice' },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: 'seven ships', awaitStableTicks: 2, mark: 'landed', data: '\x15/voice off' },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: 'voice input OFF — space is a space', awaitStableTicks: 2, mark: 'off', data: '' },
  ], 200, { PROOF_MODEL_URL: MODEL.url, PROOF_MODEL_FILE: MODEL_SOURCE })
  check('first boot delivered', first.status === 0, 'a send never reached its awaited text, so the screen it waits for did not paint; read the saw= and grid files under the scratch dir named at the end — ' + stuckWords(first))
  check('first on names the downloaded model, size and verification', paneFlow(first.marks.downloaded ?? '').includes(`${MODEL.file} (60 MB, sha256 verified)`), 'the first /voice on must print downloaded <file> (60 MB, sha256 verified) as built in src/commands/voice/voice.ts — ' + paneFlow(first.marks.downloaded ?? ''))
  check('the downloaded bytes match the lock', checkWhisperModel(MODEL_PIN, { home, digest: true }).state === 'present', 'the model written into the scratch home does not match the lock in src/integrations/voice/whisperModels.ts; check how the download is written and verified')
  check('a bare voice take transcribes on-device', SPOKEN.test(first.marks.landed ?? '') && (first.marks.landed ?? '').includes('transcribed on this machine'), 'after the download a bare /voice take must transcribe on-device and receipt it; check src/integrations/voice/voiceSession.ts — ' + gridLines(first.marks.landed ?? '', '❯'))
  check('one fixture model request, no voice upload', netlines(netlog).filter(l => l.startsWith('model-fixture')).length === 1 && voiceWires(netlines(netlog).filter(l => !l.startsWith('model-fixture'))).length === 0 && nonLoopback(netlines(netlog).filter(l => !l.startsWith('model-fixture'))).length === 0, 'the first on must fetch the model exactly once and send no audio and nothing off loopback; the net log follows — ' + netlines(netlog).join(' · '))
  const secondNet = join(scratch, 'restart-net.log')
  const second = drive('restart', home, secondNet, [
    { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { atTick: 110, data: '/voice', awaitText: ADMITTED, minTick: 5, awaitStableTicks: 2 },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: 'voice input is off', awaitStableTicks: 2, mark: 'off', data: '/voice on' },
    { afterPrevTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: 'voice input ON', awaitStableTicks: 2, mark: 'on', data: '' },
  ], 130, {})
  check('restart delivered; off persisted and on reused the model', second.status === 0 && (second.marks.off ?? '').includes('voice input is off') && (second.marks.on ?? '').includes('voice input ON'), 'after a restart /voice must report off, and /voice on must reuse the stored model; check the off state saved by src/commands/voice/voice.ts and read by src/integrations/voice/voiceSession.ts — ' + stuckWords(second))
  check('restart has no download or upload', !netlines(secondNet).some(l => l.startsWith('fetch')) && voiceWires(netlines(secondNet)).length === 0, 'the restart must reuse the stored model with no fetch and no voice request; the net log follows — ' + netlines(secondNet).join(' · '))
  for (const screen of [first.marks.downloaded, first.marks.off, second.marks.off, second.marks.on]) check('voice screen has no cloud door', voiceWords(screen ?? '').includes('/voice') && !/API key|\/logins|openai|gemini/i.test(voiceWords(screen ?? '')), 'the on-device /voice screen must not mention an API key, /logins, openai or gemini; remove that wording from src/commands/voice/voice.ts or src/integrations/voice/voiceSession.ts — ' + voiceWords(screen ?? ''))
}

if (failures > 0) {
  console.log(`\nprove-voice-local-journey: RED (${failures}) — grids kept under ${scratch}`)
  process.exit(1)
}
rmSync(scratch, { recursive: true, force: true })
console.log('\nprove-voice-local-journey: green')
process.exit(0)
