#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'voice-pack-')))
process.env.MERCURY_CONFIG_DIR = join(SCRATCH, 'home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.NODE_ENV = 'test'
for (const key of ['MERCURY_VOICE_BACKEND', 'MERCURY_VOICE_FIXTURE_WAV', 'MERCURY_NATIVE_PACK_DIR', 'MERCURY_VOICE_DEBUG_WAV_DIR']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.chdir(ROOT)
const { removeScratch } = await import('../lib/removeScratch.ts')
const removeOwnScratch = (): void => {
  try {
    removeScratch(SCRATCH)
  } catch (error) {
    console.log(`  [WARN] ${SCRATCH} could not be removed and is left for the system: ${error instanceof Error ? error.message : String(error)}`)
  }
}

let failures = 0
const VOICE_FIX_HINT = 'to fix, change the vendor build scripts/vendor/build-native.ts, the addon sources in native/voice, the loader src/platform/native/loader.ts, or the capture owner src/integrations/voice/capture.ts (wav shape in src/integrations/voice/wav.ts), whichever this check names'
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail ? `${detail.slice(0, 400)} — ` : ''}${VOICE_FIX_HINT}`}`)
  if (!cond) failures++
}
const warn = (line: string): void => console.log(`  [WARN] ${line}`)
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const pack = await import('../../src/platform/native/pack.js')
const loader = await import('../../src/platform/native/loader.js')
const { NATIVE_EXPORTS } = await import('../../src/platform/native/exports.js')
const capture = await import('../../src/integrations/voice/capture.js')
const wav = await import('../../src/integrations/voice/wav.js')

const PLATFORM = pack.nativePlatform()
const PACK_DIR = pack.nativePackDirFor(ROOT)
const BUN = process.execPath

const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8', env: process.env })
const hasCargo = !cargo.error && cargo.status === 0
console.log(`cargo: ${hasCargo ? cargo.stdout.trim() : 'absent'} · platform ${PLATFORM}`)

console.log('\n[1] the vendor build')
const build = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'voice'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 540_000, maxBuffer: 64 * 1024 * 1024 })
const buildOut = `${build.stdout ?? ''}\n${build.stderr ?? ''}`

async function healthRowSaysNone(): Promise<boolean> {
  const report = await import('../../src/platform/health/healthReport.js')
  const cert = await report.runHealthReport({ depth: 'fast' })
  const row = cert.sections.flatMap(s => s.checks).find(c => c.id === 'iface-voice')
  return row !== undefined && String(row.evidence).includes('backend: none')
}

if (!hasCargo) {
  const held = loader.resolveNativePack('voice')
  if (held.state === 'ok') {
    warn(`the voice file is present at ${held.dir} from an earlier build — the skip and absence legs do not apply`)
    check('no cargo and a voice file built earlier ⇒ the build leaves it and exits 0', build.status === 0 && buildOut.includes('already valid') && !buildOut.includes('degraded: voice-input'), buildOut.slice(-400))
  } else {
    check('no cargo ⇒ the build skips LOUDLY: exit 0 and the remedy named', build.status === 0 && /SKIPPED/.test(buildOut) && /rustup/.test(buildOut), buildOut.slice(-400))
    check('no pack ⇒ the loader answers unavailable, naming the platform', held.note.includes(PLATFORM), held.note)
    process.env.PATH = join(SCRATCH, 'empty-bin')
    check('…and the health row says none', await healthRowSaysNone())
  }
  removeOwnScratch()
  console.log(failures > 0 ? `\nprove-capture-pack: RED (${failures})` : '\nprove-capture-pack: green (no cargo — the loud skip)')
  process.exit(failures > 0 ? 1 : 0)
}

if (build.status !== 0) {
  const headerFailure = process.platform === 'linux' && /alsa|libasound/i.test(buildOut)
  if (headerFailure) {
    warn('cargo could not build the addon on this Linux host (no ALSA headers) — the honest absence leg')
    check('the failure names the remedy (libasound2-dev) and the degraded arm', /libasound2-dev/.test(buildOut) && /degraded: voice-input/.test(buildOut), buildOut.slice(-400))
    check('no voice file is installed after a failed build', loader.resolveNativePack('voice').state === 'unavailable')
    check('…and the health row says none', await healthRowSaysNone())
    removeOwnScratch()
    console.log(failures > 0 ? `\nprove-capture-pack: RED (${failures})` : '\nprove-capture-pack: green (cargo present, the audio headers absent — named)')
    process.exit(failures > 0 ? 1 : 0)
  }
  check('cargo builds the addon on this host', false, buildOut.slice(-600))
  removeOwnScratch()
  console.log(`\nprove-capture-pack: RED (${failures})`)
  process.exit(1)
}
check('the vendor build ends green (a valid pack is installed or already valid)', /DONE|already valid/.test(buildOut), buildOut.slice(-300))

console.log('\n[2] the pack on disk')
const checkRun = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'voice', '--check'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 120_000 })
check('--check certifies the pack without cargo (exit 0, OK)', checkRun.status === 0 && /--check: OK/.test(checkRun.stdout ?? ''), `${checkRun.status}: ${(checkRun.stdout ?? '') + (checkRun.stderr ?? '')}`.slice(0, 300))
const manifest = pack.readNativeManifest(PACK_DIR)
const voiceFile = manifest?.files.find(file => file.packs.includes('voice'))
check('the manifest is whole: name · platform · the voice file and its sha256 · the voice version · source-tree digest · tree digest', manifest !== null && manifest.name === pack.NATIVE_PACK_NAME && manifest.platform === PLATFORM && voiceFile !== undefined && voiceFile.packs.join() === 'voice' && typeof manifest.packs.voice?.version === 'string' && manifest.crates.length > 0, JSON.stringify(manifest).slice(0, 400))
const onDisk = pack.checkNativePackDir(PACK_DIR, { digest: true })
check('every file\'s bytes match the manifest digest', onDisk.state === 'ok', onDisk.state === 'ok' ? '' : onDisk.note)
check('the manifest records the Rust sources the addon was built from', manifest !== null && manifest.sourceTreeDigest === pack.nativeSourceTreeDigest(join(ROOT, pack.NATIVE_WORKSPACE_PATH)))
const licenses = existsSync(join(PACK_DIR, 'licenses')) ? readdirSync(join(PACK_DIR, 'licenses')) : []
check('the licence records ride beside the addon: cpal and napi among them', licenses.some(l => l.startsWith('cpal-')) && licenses.some(l => l.startsWith('napi-')), licenses.join(','))
const notices = existsSync(join(PACK_DIR, 'NOTICES.json')) ? (JSON.parse(readFileSync(join(PACK_DIR, 'NOTICES.json'), 'utf8')) as { crates?: Array<{ name: string; license: string }> }) : null
check('NOTICES.json inventories every crate with its licence', notices !== null && (notices.crates ?? []).length === (manifest?.crates.length ?? -1) && (notices.crates ?? []).some(c => c.name === 'cpal' && /MIT|Apache/.test(c.license)), JSON.stringify(notices?.crates?.slice(0, 3)))
check('a pack built for another platform reads as a mismatch, never ok', pack.checkNativePackDir(PACK_DIR, { platform: 'fixture-os-fixture-arch' }).state === 'mismatch')

console.log('\n[2b] the stream error callback writes nothing to stderr')
const libSource = readFileSync(join(ROOT, pack.NATIVE_WORKSPACE_PATH, 'voice', 'src', 'lib.rs'), 'utf8')
const errorCallback = /\.build_input_stream\([\s\S]*?\)\s*\.map_err/.exec(libSource)?.[0] ?? ''
check('the addon source hands stream errors to a recorder, never to a print', errorCallback !== '' && /record_stream_error\(/.test(errorCallback) && !/eprintln!|println!|stderr/.test(errorCallback), errorCallback.slice(0, 300))
check('the recorder counts transient errors and keeps the last fatal one', /fn record_stream_error/.test(libSource) && /ErrorKind::Xrun/.test(libSource) && /transient\s*=\s*\w+\.transient\.saturating_add\(1\)/.test(libSource) && /fatal\s*=\s*Some\(/.test(libSource))
check('the error surface is in the generated export list of every system', (['captureErrors', 'lastCaptureErrors'] as const).every(fn => Object.values(NATIVE_EXPORTS).every(names => (names.voice as readonly string[]).includes(fn))))

console.log('\n[3] the addon loads and answers')
const load = loader.loadNativePack('voice')
check('the loader resolves the checkout pack and loads the addon', load.state === 'ok' && load.source === 'workspace', load.state === 'ok' ? load.dir : load.note)
if (load.state === 'ok') {
  check('packVersion() is the manifest version', load.addon.packVersion() === load.record.version, `${load.addon.packVersion()} vs ${load.record.version}`)
  const devices = load.addon.listInputDevices()
  const fallback = load.addon.defaultInputDevice()
  check('listInputDevices() answers a list; defaultInputDevice() a name or null', Array.isArray(devices) && (fallback === null || typeof fallback === 'string'), `${devices.length} devices, default ${String(fallback)}`)
  const resolved = capture.resolveCaptureBackend()
  check('the ladder resolves the vendored pack first', resolved.state === 'ok' && resolved.kind === 'vendored', resolved.state === 'ok' ? resolved.detail : resolved.note)

  console.log('\n[4] a one-second take')
  try {
    const handle = await capture.startCapture({ backend: resolved })
    await sleep(1000)
    const running = handle.streamErrors()
    check('the running take answers its stream error record through the handle (the addon read of a live capture)', typeof running.transient === 'number' && running.fatal === null, JSON.stringify(running))
    const take = await handle.stop()
    const read = wav.readWav(take.wav)
    check('the take is a WAV of the capture shape (16 kHz · mono · 16-bit)', read.ok && wav.isVoiceWavShape(read.header), read.ok ? JSON.stringify(read.header) : read.reason)
    check('the take carries about a second of samples (the device rate resampled)', take.durationMs >= 500 && take.durationMs <= 2500, `${take.durationMs}ms`)
    check('the take carries its stream error record (a count, the last transient, a fatal or null) and a transient error never ends the take', typeof take.streamErrors.transient === 'number' && (take.streamErrors.lastTransient === null || typeof take.streamErrors.lastTransient === 'string') && take.streamErrors.fatal === null, JSON.stringify(take.streamErrors))
    console.log(`  · ${take.durationMs}ms on ${fallback ?? 'the default input'}, ${take.silent ? 'silent' : 'not silent'} (content is never pinned), stream errors ${JSON.stringify(take.streamErrors)}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    warn(`no take on this host: ${message}`)
    check('a host that cannot open an input answers the honest refusal with the permission words', message.includes('microphone') || message.includes('input device'), message)
  }

  console.log('\n[5] the addon loads on the vendored Node and a PATH Node alike (Node-API is ABI-stable)')
  const childScript = [
    `const a = ${loader.nativeChildOpen('voice')}`,
    "const fns = ['packVersion', 'listInputDevices', 'defaultInputDevice', 'startCapture', 'captureErrors', 'stopCapture', 'cancelCapture', 'lastCaptureErrors']",
    "const missing = fns.filter(f => typeof a[f] !== 'function')",
    "if (missing.length > 0) { console.log('MISSING ' + missing.join(',')); process.exit(3) }",
    "console.log('LOADED ' + process.version + ' pack ' + a.packVersion() + ' devices=' + a.listInputDevices().length)",
  ].join('; ')
  const addonPath = load.file
  const vendoredNode = (): string | null => {
    const key = `${process.platform}-${process.arch}`
    for (const rel of [join('bin', 'node'), 'node.exe', 'node']) {
      const candidate = join(ROOT, 'vendor', 'node', 'extracted', key, rel)
      if (existsSync(candidate)) return candidate
    }
    return null
  }
  const hosts: Array<[string, string | null]> = [
    ['a PATH node', capture.findOnPath('node')],
    ['the vendored node', vendoredNode()],
  ]
  for (const [label, exe] of hosts) {
    if (exe === null) {
      warn(`${label} is absent on this host — that load leg is skipped`)
      continue
    }
    const res = spawnSync(exe, ['-e', childScript, addonPath], { encoding: 'utf8', env: process.env, timeout: 30_000 })
    const line = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? ''
    check(`${label} loads the addon and answers its whole surface`, res.status === 0 && /^LOADED v\d+/.test(line), `${exe}: ${String(res.status)} ${line}`)
    console.log(`  · ${label}: ${line}`)
  }
}

removeOwnScratch()
if (failures > 0) {
  console.log(`\nprove-capture-pack: RED (${failures})`)
  process.exit(1)
}
console.log('\nprove-capture-pack: green')
process.exit(0)
