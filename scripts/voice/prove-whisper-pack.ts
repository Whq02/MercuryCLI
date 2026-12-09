#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const MADE = mkdtempSync(join(tmpdir(), 'whisper-pack-'))
const SCRATCH = realpathSync(MADE)
const HOME = join(SCRATCH, 'home')
mkdirSync(HOME, { recursive: true })
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.NODE_ENV = 'test'
for (const key of ['MERCURY_VOICE_BACKEND', 'MERCURY_VOICE_FIXTURE_WAV', 'MERCURY_NATIVE_PACK_DIR', 'MERCURY_VOICE_DEBUG_WAV_DIR', 'MERCURY_WHISPER_MODEL', 'MERCURY_HOME']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.chdir(ROOT)
const { nativePackOfOneFile, removeOrKeepScratch } = await import('../lib/nativePackFixture.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail.slice(0, 400) : ''}`)
  if (!cond) failures++
}
const warn = (line: string): void => console.log(`  [WARN] ${line}`)
const finish = (note: string): never => {
  removeOrKeepScratch(MADE)
  console.log(failures > 0 ? `\nprove-whisper-pack: RED (${failures})` : `\nprove-whisper-pack: green${note ? ` (${note})` : ''}`)
  process.exit(failures > 0 ? 1 : 0)
}

const pack = await import('../../src/platform/native/pack.js')
const { nodePackPlatform, runtimeBinaryFor } = await import('../../src/platform/update-channel/vendoredRuntime.js')
const loader = await import('../../src/platform/native/loader.js')
const floors = await import('../../src/platform/native/cpuFloor.js')
const { NATIVE_EXPORTS } = await import('../../src/platform/native/exports.js')
const { nativeGpuFor } = await import('../vendor/nativeFiles.ts')
const { cmakeOffPlan, nativeHindrance } = await import('../vendor/nativeCargo.ts')
const models = await import('../../src/integrations/voice/whisperModels.js')
const transcribe = await import('../../src/integrations/voice/transcribe.js')
const wav = await import('../../src/integrations/voice/wav.js')
const capture = await import('../../src/integrations/voice/capture.js')
const voiceSession = await import('../../src/integrations/voice/voiceSession.js')
const speak = await import('../../src/commands/voice/voice.js')

const PLATFORM = pack.nativePlatform()
const PACK_DIR = pack.nativePackDirFor(ROOT, PLATFORM)
const pin = (dir: string | null): void => {
  if (dir === null) delete process.env[loader.NATIVE_PACK_DIR_FLAG]
  else process.env[loader.NATIVE_PACK_DIR_FLAG] = dir
}
const CACHE_DIR = join(ROOT, 'vendor', 'whisper-models')
const BUN = process.execPath
const tool = (name: string): string | null => {
  const res = spawnSync(name, ['--version'], { encoding: 'utf8', env: process.env })
  return !res.error && res.status === 0 ? (res.stdout.trim().split('\n')[0] ?? '') : null
}
const cargo = tool('cargo')
const cmake = tool('cmake')
console.log(`cargo: ${cargo ?? 'absent'} · cmake: ${cmake ?? 'absent'} · platform ${PLATFORM}`)

console.log('\n[M] the model road — the lock, the three states, the pin, the download law')
{
  const lockRaw = JSON.parse(readFileSync(join(ROOT, models.WHISPER_MODELS_LOCK_PATH), 'utf8')) as unknown
  const catalogue = models.decodeWhisperModelsLock(lockRaw)
  const WHISPER_SOURCE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/'
  const PARAKEET_SOURCE = /^https:\/\/huggingface\.co\/ggml-org\/parakeet-GGUF\/resolve\/[0-9a-f]{40}\//
  const whisperRows = catalogue.models.filter(r => !r.name.startsWith('parakeet-'))
  const parakeetRows = catalogue.models.filter(r => r.name.startsWith('parakeet-'))
  check('the lock is well-formed: a licence, a source, a default that names a row, every row whole', whisperRows.length >= 4 && catalogue.defaultName === 'base.en-q5_1' && catalogue.license === 'MIT' && whisperRows.every(r => r.url.startsWith(WHISPER_SOURCE) && r.license === 'MIT') && catalogue.models.every(r => r.url.endsWith(r.file) && /^[0-9a-f]{64}$/.test(r.sha256) && r.bytes > 1_000_000), 'fix the rows or the default in the models lock file (models.WHISPER_MODELS_LOCK_PATH) read by decodeWhisperModelsLock in src/integrations/voice/whisperModels.ts; rows: ' + catalogue.models.map(r => r.name).join(','))
  check('the Parakeet rows are the two quantizations, each under its own licence and pinned to one revision of its repository', parakeetRows.map(r => r.name).join(',') === 'parakeet-tdt-0.6b-v3-q4_0,parakeet-tdt-0.6b-v3-q8_0' && parakeetRows.every(r => r.license === 'CC-BY-4.0' && PARAKEET_SOURCE.test(r.url) && r.language === 'multilingual' && r.words.startsWith('NVIDIA Parakeet TDT 0.6B v3')), 'the parakeet- rows of the models lock file must name license CC-BY-4.0 and a ggml-org/parakeet-GGUF resolve URL that carries a 40-hex revision; rows: ' + JSON.stringify(parakeetRows))
  const parakeetDoor = models.whisperDownloadDoor(parakeetRows[0])
  check('a Parakeet row\'s download door names its size and its own licence, never the Whisper one', parakeetDoor.startsWith('on-device transcription needs a one-time 356 MB download — NVIDIA Parakeet TDT 0.6B v3') && parakeetDoor.includes('(CC-BY-4.0)') && !parakeetDoor.includes('(MIT)'), 'whisperDownloadDoor in src/integrations/voice/whisperModels.ts must print the row\'s license; got: ' + parakeetDoor)
  const minutes = (name: string): number => models.whisperDownloadDeadlineMs(models.whisperModelByName(name) ?? models.whisperDefaultModel()) / 60_000
  check('a download is bounded at the rate the default model is held to: 15 minutes for it, 90 and 180 for the Parakeet rows', minutes('base.en-q5_1') === 15 && minutes('tiny.en-q5_1') === 15 && minutes('parakeet-tdt-0.6b-v3-q4_0') === 90 && minutes('parakeet-tdt-0.6b-v3-q8_0') === 180, 'whisperDownloadDeadlineMs in src/integrations/voice/whisperModels.ts must scale the 15-minute bound by the row\'s size over the default row\'s, rounded up; got minutes: ' + ['base.en-q5_1', 'tiny.en-q5_1', 'parakeet-tdt-0.6b-v3-q4_0', 'parakeet-tdt-0.6b-v3-q8_0'].map(minutes).join(' · '))
  let unlicensed = ''
  try {
    models.decodeWhisperModelsLock({ ...(lockRaw as object), models: [{ ...catalogue.models[0], license: 7 }] })
  } catch (error) {
    unlicensed = error instanceof Error ? error.message : String(error)
  }
  check('a row whose license is not a word is refused, naming the row', unlicensed.includes('names a license that is not a word') && unlicensed.includes('"base.en-q5_1"'), 'decodeWhisperModelsLock in src/integrations/voice/whisperModels.ts must refuse a row license that is not a non-empty string; got: ' + unlicensed)
  check('the compiled catalogue is the lock', models.WHISPER_DEFAULT_MODEL === catalogue.defaultName && models.WHISPER_MODELS.length === catalogue.models.length && models.WHISPER_MODELS.every((r, i) => r.sha256 === catalogue.models[i]?.sha256), 'WHISPER_MODELS and WHISPER_DEFAULT_MODEL in src/integrations/voice/whisperModels.ts must carry the same rows as the models lock file')
  check('the default is English-only and about 60 MB; a multilingual row exists for other speech', models.whisperDefaultModel().language === 'en' && models.mbWords(models.whisperDefaultModel().bytes) === '60 MB' && models.WHISPER_MODELS.some(r => r.language === 'multilingual'), 'check the default row (language en, about 60 MB) and the multilingual row in the models lock file read by src/integrations/voice/whisperModels.ts')
  let bad = ''
  try {
    models.decodeWhisperModelsLock({ ...(lockRaw as object), models: [{ name: 'x', file: 'ggml-x.bin', url: 'https://example.invalid/x', bytes: 1, sha256: 'nope', language: 'en', words: 'x' }] })
  } catch (error) {
    bad = error instanceof Error ? error.message : String(error)
  }
  check('a row with half a claim is refused, naming the row', bad.includes('not whole') && bad.includes('"x"'), 'decodeWhisperModelsLock in src/integrations/voice/whisperModels.ts must throw an error saying the row is not whole and quoting its name; got: ' + bad)
  const home = join(SCRATCH, 'model-home')
  mkdirSync(home, { recursive: true })
  const row = models.whisperDefaultModel()
  let state = models.checkWhisperModel({ kind: 'catalogue', row, pinned: false }, { home })
  check('absent ⇒ the note names the download door, the file and the size', state.state === 'absent' && state.note === `pack present, model missing — /voice on fetches ${row.file} (60 MB)` && state.path === join(home, 'models', 'whisper', row.file), 'checkWhisperModel in src/integrations/voice/whisperModels.ts must answer absent with the /voice on note, the file and the size; got: ' + JSON.stringify(state))
  const dir = models.whisperModelsDir(home)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, row.file), Buffer.alloc(1234))
  state = models.checkWhisperModel({ kind: 'catalogue', row, pinned: false }, { home })
  check('a file of the wrong size ⇒ mismatch naming both byte counts and the door', state.state === 'mismatch' && state.note.includes('1234 bytes on disk') && state.note.includes(String(row.bytes)) && state.note.includes('/voice on'), 'checkWhisperModel in src/integrations/voice/whisperModels.ts must answer mismatch naming both byte counts and /voice on; got: ' + JSON.stringify(state))
  const cached = join(CACHE_DIR, row.file)
  const tiny = models.whisperModelByName('tiny.en-q5_1')
  const cachedTiny = tiny ? join(CACHE_DIR, tiny.file) : ''
  const cacheHasDefault = existsSync(cached)
  if (cacheHasDefault) {
    rmSync(join(dir, row.file))
    try {
      symlinkSync(cached, join(dir, row.file))
    } catch {
      copyFileSync(cached, join(dir, row.file))
    }
    state = models.checkWhisperModel({ kind: 'catalogue', row, pinned: false }, { home })
    check('present ⇒ the name, the language, the byte count', state.state === 'present' && state.name === row.name && state.language === 'en' && state.bytes === row.bytes, JSON.stringify(state))
    state = models.checkWhisperModel({ kind: 'catalogue', row, pinned: false }, { home, digest: true })
    check('…and the digest agrees with the lock when asked', state.state === 'present', JSON.stringify(state))
  } else {
    warn(`${models.WHISPER_MODELS_VENDOR_PATH}/${row.file} is absent — the present leg is skipped (bun run scripts/vendor/fetch-whisper-models.ts fetches it)`)
  }
  process.env.MERCURY_WHISPER_MODEL = 'tiny.en-q5_1'
  let pin = models.resolveWhisperModelPin()
  check('the pin resolves a catalogue name', pin.kind === 'catalogue' && pin.row.name === 'tiny.en-q5_1' && pin.pinned)
  process.env.MERCURY_WHISPER_MODEL = 'ggml-base-q5_1.bin'
  pin = models.resolveWhisperModelPin()
  check('…or a catalogue file name', pin.kind === 'catalogue' && pin.row.name === 'base-q5_1')
  const own = join(SCRATCH, 'ggml-own-model.bin')
  writeFileSync(own, Buffer.alloc(4096, 1))
  process.env.MERCURY_WHISPER_MODEL = own
  pin = models.resolveWhisperModelPin()
  check('…or the path of a ggml file on disk (its stem is the name)', pin.kind === 'path' && pin.path === own && pin.name === 'own-model')
  process.env.MERCURY_WHISPER_MODEL = join(SCRATCH, 'missing.bin')
  pin = models.resolveWhisperModelPin()
  check('a path that is absent names itself', pin.kind === 'broken' && pin.note.includes('MERCURY_WHISPER_MODEL is set to') && pin.note.includes('which does not exist'))
  process.env.MERCURY_WHISPER_MODEL = 'bogus'
  pin = models.resolveWhisperModelPin()
  check('a name outside the catalogue names itself and the catalogue', pin.kind === 'broken' && pin.note.startsWith('MERCURY_WHISPER_MODEL=bogus is not a catalogue name (base.en-q5_1'), 'resolveWhisperModelPin in src/integrations/voice/whisperModels.ts must answer broken naming the bad value and the catalogue; got: ' + (pin.kind === 'broken' ? pin.note : pin.kind))
  delete process.env.MERCURY_WHISPER_MODEL
  check('unset ⇒ the default, unpinned', models.resolveWhisperModelPin().kind === 'catalogue' && !(models.resolveWhisperModelPin() as { pinned: boolean }).pinned)
  const fake = (bytes: Buffer | null, status = 200): typeof fetch =>
    (async () => new Response(bytes === null ? null : new Blob([new Uint8Array(bytes)]), { status })) as unknown as typeof fetch
  const target = join(SCRATCH, 'downloads')
  const small: import('../../src/integrations/voice/whisperModels.js').WhisperModelRow = { name: 'fixture', file: 'ggml-fixture.bin', url: 'https://127.0.0.1:9/ggml-fixture.bin', bytes: 4096, sha256: '', language: 'en', license: 'MIT', words: 'a fixture' }
  const good = Buffer.alloc(4096, 7)
  small.sha256 = createHash('sha256').update(good).digest('hex')
  let refusal = ''
  try {
    await models.downloadWhisperModel(small, target, { fetchImpl: fake(Buffer.alloc(4096, 8)) })
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }
  check('a body that does not match the lock digest is refused, and nothing is left behind', refusal.includes('does not match the lock digest') && !existsSync(join(target, small.file)) && !existsSync(join(target, `${small.file}.part`)), 'downloadWhisperModel in src/integrations/voice/whisperModels.ts must refuse a body that fails the lock digest and remove the .part file; got: ' + `${refusal} · ${existsSync(target) ? readdirSync(target).join(',') : 'no dir'}`)
  refusal = ''
  try {
    await models.downloadWhisperModel(small, target, { fetchImpl: fake(good.subarray(0, 100)) })
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }
  check('a short body is refused naming the counts, nothing left behind', refusal.includes('ended at 100 of 4096 bytes') && !existsSync(join(target, small.file)) && !existsSync(join(target, `${small.file}.part`)), 'downloadWhisperModel in src/integrations/voice/whisperModels.ts must refuse a short body naming the counts and leave no file; got: ' + refusal)
  refusal = ''
  try {
    await models.downloadWhisperModel(small, target, { fetchImpl: fake(null, 503) })
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }
  check('an HTTP refusal is named', refusal.includes('HTTP 503'), 'downloadWhisperModel in src/integrations/voice/whisperModels.ts must name the HTTP status of a refused request; got: ' + refusal)
  let calls = 0
  const counting: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls++
    return fake(good)(input, init)
  }) as typeof fetch
  const got = await models.downloadWhisperModel(small, target, { fetchImpl: counting })
  check('the right bytes land under their name, verified, through a .part file that is gone after', got.bytes === 4096 && got.sha256 === small.sha256 && !got.reused && existsSync(join(target, small.file)) && !existsSync(join(target, `${small.file}.part`)) && calls === 1, 'downloadWhisperModel in src/integrations/voice/whisperModels.ts must verify the bytes, rename the .part file into place and make one request; got: ' + JSON.stringify(got))
  const again = await models.downloadWhisperModel(small, target, { fetchImpl: counting })
  check('a whole file already there is reused without a request', again.reused && calls === 1)
  const offline = spawnSync(BUN, ['run', 'scripts/vendor/fetch-whisper-models.ts', '--check'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, https_proxy: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9' }, timeout: 120_000 })
  const offlineOut = `${offline.stdout ?? ''}${offline.stderr ?? ''}`
  check('the vendor fetch --check is offline: no download line, exit 0 (cache valid) or 2 (absent, the remedy named)', !offlineOut.includes('downloading') && ((offline.status === 0 && offlineOut.includes('--check: OK')) || (offline.status === 2 && offlineOut.includes('remedy: bun run scripts/vendor/fetch-whisper-models.ts'))), 'scripts/vendor/fetch-whisper-models.ts --check must stay offline and exit 0 (OK) or 2 (naming its remedy); got: ' + `${String(offline.status)}: ${offlineOut.slice(0, 300)}`)
  if (offline.status === 2) warn('the provers\' model cache is absent on this host — the decode legs below are skipped')
  void cachedTiny
}

console.log('\n[F] the CPU floor — the helper-process probe, the decision per platform, the loader\'s rule')
{
  const fixtures = join(SCRATCH, 'floor-fixtures')
  mkdirSync(fixtures, { recursive: true })
  const meets = join(fixtures, 'meets.js')
  writeFileSync(meets, "module.exports = { whisper: { cpuFloor: () => ({ arch: 'x86_64', floor: 'AVX2, FMA and F16C', met: true, missing: [] }) } }\n")
  const answers = join(fixtures, 'answers.js')
  writeFileSync(answers, "module.exports = { whisper: { cpuFloor: () => ({ arch: 'x86_64', floor: 'AVX2, FMA and F16C', met: false, missing: ['avx2', 'fma'] }) } }\n")
  const faults = join(fixtures, 'faults.js')
  writeFileSync(faults, "if (process.platform === 'win32') process.exit(3221225501); else process.kill(process.pid, 'SIGILL')\n")
  const throws = join(fixtures, 'throws.js')
  writeFileSync(throws, "throw new Error('not an addon')\n")
  const hangs = join(fixtures, 'hangs.js')
  writeFileSync(hangs, 'try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0) } catch { for (;;) {} }\n')
  const absent = join(fixtures, 'absent.js')
  const noFloor = join(fixtures, 'no-floor.js')
  writeFileSync(noFloor, 'module.exports = { whisper: {} }\n')
  const noRuntime = join(fixtures, 'no-such-runtime')
  const floorProbeHint = 'probeCpuFloorByLoad in src/platform/native/cpuFloor.ts runs the addon in a helper process and must answer met, unmet or unknown as the check says; got: '
  const floorDecisionHint = 'probeCpuFloor in src/platform/native/cpuFloor.ts must decide per platform and architecture as the check says; got: '

  const hosts: Array<[string, string | null]> = [
    ['this prover\'s runtime', BUN],
    ['a PATH node', capture.findOnPath('node')],
  ]
  for (const [label, exe] of hosts) {
    if (exe === null) {
      warn(`${label} is absent on this host — that helper leg is skipped`)
      continue
    }
    const helper = { exe }
    let p = floors.probeCpuFloorByLoad(meets, 'whisper', helper)
    check(`${label}: an addon that answers met ⇒ met, read by the helper`, p.state === 'met' && p.via === 'helper', floorProbeHint + JSON.stringify(p))
    p = floors.probeCpuFloorByLoad(answers, 'whisper', helper)
    check(`${label}: an addon that answers unmet ⇒ unmet naming the missing sets, no fault`, p.state === 'unmet' && p.missing.join(',') === 'avx2,fma' && p.faulted === undefined, floorProbeHint + JSON.stringify(p))
    const t0 = Date.now()
    p = floors.probeCpuFloorByLoad(faults, 'whisper', helper)
    check(`${label}: an addon that faults at load ⇒ unmet, faulted — the fault stayed in the helper (this prover is still running)`, p.state === 'unmet' && p.faulted === true, floorProbeHint + JSON.stringify(p))
    console.log(`  · ${label}: the faulting helper answered in ${Date.now() - t0} ms`)
    p = floors.probeCpuFloorByLoad(throws, 'whisper', helper)
    check(`${label}: an addon that throws at load ⇒ unknown, the load's own words named`, p.state === 'unknown' && p.note.includes('could not load the addon') && p.note.includes('not an addon'), floorProbeHint + JSON.stringify(p))
    p = floors.probeCpuFloorByLoad(absent, 'whisper', helper)
    check(`${label}: an absent addon ⇒ unknown, the path named`, p.state === 'unknown' && p.note.includes('could not load the addon') && p.note.includes('absent.js'), floorProbeHint + JSON.stringify(p))
    p = floors.probeCpuFloorByLoad(noFloor, 'whisper', helper)
    check(`${label}: an addon without cpuFloor() ⇒ unknown, saying so`, p.state === 'unknown' && p.note.includes('exports no cpuFloor()'), floorProbeHint + JSON.stringify(p))
    p = floors.probeCpuFloorByLoad(hangs, 'whisper', { exe, timeoutMs: 1_000 })
    check(`${label}: a helper that never answers ⇒ unknown at the bound, naming it`, p.state === 'unknown' && p.note.includes('gave no answer within 1s'), floorProbeHint + JSON.stringify(p))
  }
  let p = floors.probeCpuFloorByLoad(meets, 'whisper', { exe: noRuntime })
  check('a runtime that cannot start ⇒ unknown, named', p.state === 'unknown' && p.note.includes('could not start'), floorProbeHint + JSON.stringify(p))
  const ILLEGAL = 0xc000001d
  const ends: Array<[string, { status: number | null; signal: string | null; stderr: string }, { platform: string; bun: boolean }, boolean]> = [
    ['SIGILL on any parent', { status: null, signal: 'SIGILL', stderr: '' }, { platform: 'linux', bun: false }, true],
    ['the whole Windows status from a Node parent', { status: ILLEGAL, signal: null, stderr: '' }, { platform: 'win32', bun: false }, true],
    ['the same status read as a signed number', { status: ILLEGAL - 2 ** 32, signal: null, stderr: '' }, { platform: 'win32', bun: false }, true],
    ['its low byte, 29, from a Bun parent on Windows', { status: 29, signal: null, stderr: '' }, { platform: 'win32', bun: true }, true],
    ['an exit 29 from a Node parent on Windows', { status: 29, signal: null, stderr: '' }, { platform: 'win32', bun: false }, false],
    ['an exit 29 from a Bun parent off Windows', { status: 29, signal: null, stderr: '' }, { platform: 'linux', bun: true }, false],
    ['an ordinary exit 2', { status: 2, signal: null, stderr: '' }, { platform: 'win32', bun: true }, false],
  ]
  const misread = ends.filter(([, end, parent, faulted]) => floors.helperFaulted(end, parent) !== faulted).map(([label]) => label)
  check('the helper\'s end is read as an illegal-instruction fault exactly where it is one, a Bun parent on Windows included', misread.length === 0, 'helperFaulted in src/platform/native/cpuFloor.ts misreads: ' + misread.join(' · '))
  check('the helper\'s bound is well under the 20 s the old probe could freeze the screen for', floors.CPU_FLOOR_HELPER_TIMEOUT_MS <= 10_000, 'lower CPU_FLOOR_HELPER_TIMEOUT_MS in src/platform/native/cpuFloor.ts to 10000 or less; got ' + String(floors.CPU_FLOOR_HELPER_TIMEOUT_MS))

  const nowhere = { exe: noRuntime }
  let d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: answers, pack: 'whisper' })
  check('Windows x64: the helper is the probe — an unmet answer holds the road back, naming the sets', d.state === 'unmet' && d.via === 'helper' && d.missing.join(',') === 'avx2,fma', floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: meets, pack: 'whisper' })
  check('Windows x64: a met answer opens the road', d.state === 'met' && d.via === 'helper', floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: faults, pack: 'whisper' })
  check('Windows x64: a fault in the helper is unmet (faulted) — never a fault in Mercury', d.state === 'unmet' && d.faulted === true, floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: hangs, pack: 'whisper', helper: { timeoutMs: 1_000 } })
  check('Windows x64: a helper that never answers leaves the floor unknown at the bound', d.state === 'unknown' && d.note.includes('gave no answer'), floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: throws, pack: 'whisper' })
  check('Windows x64: a helper that cannot answer leaves the floor unknown', d.state === 'unknown' && d.via === 'helper', floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: null })
  check('Windows x64 with nothing to load: unknown, saying Windows keeps no list', d.state === 'unknown' && d.note.includes('Windows keeps no instruction-set list'), floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'linux', arch: 'x64', file: answers, pack: 'whisper' })
  check('Linux x64 with no flag list: the helper is the probe (a host with /proc/cpuinfo reads the flags instead)', (d.via === 'helper' && d.state === 'unmet') || (existsSync('/proc/cpuinfo') && d.via === 'flags'), floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'win32', arch: 'arm64', file: answers, pack: 'whisper', helper: nowhere })
  check('Windows arm64: met by the architecture, no helper spawned', d.state === 'met' && d.via === 'architecture', floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'darwin', arch: 'arm64', file: answers, pack: 'whisper', helper: nowhere })
  check('darwin arm64: met by the architecture, no helper spawned', d.state === 'met' && d.via === 'architecture', floorDecisionHint + JSON.stringify(d))
  d = floors.probeCpuFloor({ platform: 'linux', arch: 'arm64', file: faults, pack: 'whisper', helper: nowhere })
  check('Linux arm64: met by the architecture, no helper spawned', d.state === 'met' && d.via === 'architecture', floorDecisionHint + JSON.stringify(d))

  const unread = floors.cpuFloorRefusal({ state: 'unknown', via: 'helper', note: 'fixture: nothing reported' }, 'x64')
  check('the refusal for an unread floor names the floor, the reason and that it could not be read', unread.includes('x86-64 with AVX2, FMA and F16C') && unread.includes('fixture: nothing reported') && unread.includes('could not be read'), unread)
  const faulted = floors.cpuFloorRefusal({ state: 'unmet', via: 'helper', missing: [], faulted: true }, 'x64')
  check('…for a fault, that loading it in a helper process faulted', faulted.includes('loading it in a helper process faulted') && faulted.includes('x86-64 with AVX2, FMA and F16C'), faulted)
  check('…for a CPU below the floor, the missing sets (the words unchanged)', floors.cpuFloorRefusal({ state: 'unmet', via: 'flags', missing: ['avx2', 'fma'] }, 'x64') === 'this CPU lacks AVX2, FMA — the on-device transcriber needs x86-64 with AVX2, FMA and F16C')
  check('the road words: the architecture, the flag list, the helper (the first read paid a moment), the library', floors.cpuFloorRoadWords({ state: 'met', via: 'architecture' }, 'arm64') === 'arm64 (NEON) — met by the architecture' && floors.cpuFloorRoadWords({ state: 'met', via: 'flags' }, 'x64').includes("operating system's flag list") && floors.cpuFloorRoadWords({ state: 'met', via: 'helper' }, 'x64').includes('helper process') && floors.cpuFloorRoadWords({ state: 'met', via: 'library' }, 'x64').includes('read from the CPU by the native library'))

  const junk = join(SCRATCH, 'not-an-addon.node')
  writeFileSync(junk, 'not an addon')
  const fake = nativePackOfOneFile(junk, ['whisper'], join(SCRATCH, 'fake-pack'))
  pin(fake)
  check('the synthesised pack resolves through the pin', loader.resolveNativePack('whisper').state === 'ok')
  const unknownProbe = { state: 'unknown' as const, via: 'helper' as const, note: 'fixture: nothing reported' }
  floors.seedCpuFloorProbeForTest(unknownProbe)
  let l = loader.loadNativePack('whisper')
  check('an unknown floor never reaches the require: unavailable with the reason, no other transcriber offered, the junk file never loaded', l.state === 'unavailable' && l.note.includes('could not be read') && l.note.includes(floors.cpuFloorWords()) && l.note.includes('fixture: nothing reported') && !l.note.includes('failed to load') && !l.note.includes('cloud'), l.state === 'unavailable' ? l.note : 'ok')
  let r = transcribe.localTranscriberRead()
  check('the on-device read says so in one row, the same sentence', r.state === 'absent' && r.reason === 'cpu' && r.short === 'on-device CPU check inconclusive' && r.note === floors.cpuFloorRefusal(unknownProbe), JSON.stringify(r))
  const status = voiceSession.describeVoiceStatus()
  check('/voice says why', status.includes('on-device transcriber: the on-device transcriber is held back: fixture: nothing reported') && status.includes('could not be read'), status)
  const readiness = voiceSession.describeVoiceReadiness()
  check('the health row says why', readiness.detail.includes('fixture: nothing reported') && readiness.detail.includes('could not be read'), readiness.detail)
  const door = await speak.call('on', {} as never)
  check('/voice on refuses: nothing to download while the on-device transcriber cannot run here', door.type === 'text' && door.value.includes('could not be read') && door.value.startsWith('/voice on:') && !voiceSession.voiceInputEnabled(), door.type === 'text' ? door.value : door.type)
  floors.seedCpuFloorProbeForTest({ state: 'unmet', via: 'helper', missing: [], faulted: true })
  l = loader.loadNativePack('whisper')
  check('a fault in the helper: unavailable naming the fault, the junk file never loaded', l.state === 'unavailable' && l.note.includes('loading it in a helper process faulted') && !l.note.includes('failed to load'), l.state === 'unavailable' ? l.note : 'ok')
  r = transcribe.localTranscriberRead()
  check('…and the on-device read is CPU below the on-device floor', r.state === 'absent' && r.reason === 'cpu' && r.short === 'CPU below the on-device floor', JSON.stringify(r))
  floors.seedCpuFloorProbeForTest({ state: 'met', via: 'flags' })
  l = loader.loadNativePack('whisper')
  check('only met reaches the require: the junk file fails to load, with the rebuild remedy', l.state === 'unavailable' && l.note.includes('failed to load') && l.note.includes('build-native.ts --pack whisper'), l.state === 'unavailable' ? l.note : 'ok')
  pin(null)
  floors.seedCpuFloorProbeForTest(null)
  check('the seed is lifted when it is taken back', floors.probeCpuFloor({ platform: 'win32', arch: 'x64', file: meets, pack: 'whisper' }).via === 'helper')
}

console.log('\n[K] whisper.cpp is compiled at the floor the build plans, or the build knows it is not')
{
  const plan = { GGML_NATIVE: 'OFF', GGML_OPENMP: 'OFF' }
  const cmakeHint = 'cmakeOffPlan in scripts/vendor/nativeCargo.ts reads the transcriber\'s CMakeCache.txt against every variable of the plan that native/whisper/build.rs hands to cmake; got: '
  let off = cmakeOffPlan('GGML_NATIVE:BOOL=OFF\nGGML_OPENMP:BOOL=OFF\n', plan)
  check('a cmake cache at the plan names nothing', off.length === 0, cmakeHint + off.join(' · '))
  off = cmakeOffPlan('GGML_NATIVE:BOOL=ON\nGGML_OPENMP:BOOL=OFF\n', plan)
  check('a cache compiled for the build machine names the variable, what it holds and what the plan says', off.join(' · ') === 'GGML_NATIVE=ON where the plan says OFF', cmakeHint + off.join(' · '))
  off = cmakeOffPlan('GGML_NATIVE:BOOL=OFF\n', { GGML_NATIVE: 'OFF', GGML_AVX2: 'ON' })
  check('a planned variable the cache does not hold is named unset', off.join(' · ') === 'GGML_AVX2=unset where the plan says ON', cmakeHint + off.join(' · '))
  off = cmakeOffPlan('GGML_NATIVE:BOOL=OFF\r\nGGML_OPENMP:BOOL=OFF\r\n', plan)
  check('a cache written with Windows line ends reads the same', off.length === 0, cmakeHint + off.join(' · '))
  const toolchain = { CMAKE_GENERATOR: 'Ninja', CMAKE_C_COMPILER: 'clang-cl', CMAKE_C_COMPILER_TARGET: 'aarch64-pc-windows-msvc', CC: 'clang-cl', CXXFLAGS: '/EHsc' }
  off = cmakeOffPlan('CMAKE_GENERATOR:INTERNAL=Ninja\nCMAKE_C_COMPILER:FILEPATH=C:/Program Files/LLVM/bin/clang-cl.exe\nCMAKE_C_COMPILER_TARGET:UNINITIALIZED=aarch64-pc-windows-msvc\n', toolchain)
  check('a planned compiler is matched by the program cmake resolved it to, and a variable cmake is not handed is not asked for', off.length === 0, cmakeHint + off.join(' · '))
  off = cmakeOffPlan('CMAKE_GENERATOR:INTERNAL=Visual Studio 17 2022\nCMAKE_C_COMPILER:FILEPATH=C:/VS/bin/Hostarm64/arm64/cl.exe\nCMAKE_C_COMPILER_TARGET:UNINITIALIZED=aarch64-pc-windows-msvc\n', toolchain)
  check('a cache from another generator and compiler names both', off.join(' · ') === 'CMAKE_GENERATOR=Visual Studio 17 2022 where the plan says Ninja · CMAKE_C_COMPILER=C:/VS/bin/Hostarm64/arm64/cl.exe where the plan says clang-cl', cmakeHint + off.join(' · '))
  const maps = ['-ffile-prefix-map=/srv/checkout=.', '-ffile-prefix-map=/srv/target=target']
  off = cmakeOffPlan('GGML_NATIVE:BOOL=OFF\nGGML_OPENMP:BOOL=OFF\nCMAKE_C_FLAGS:STRING= -fPIC -ffile-prefix-map=/srv/checkout=. -ffile-prefix-map=/srv/target=target -w\nCMAKE_CXX_FLAGS:STRING= -fPIC -ffile-prefix-map=/srv/checkout=. -w\n', plan, maps)
  check('a cache whose compiler flags lack a planned path map names the flags and the map', off.join(' · ') === 'CMAKE_CXX_FLAGS without -ffile-prefix-map=/srv/target=target', cmakeHint + off.join(' · '))
  const released = (c: string, cxx: string): string => `GGML_NATIVE:BOOL=OFF\nGGML_OPENMP:BOOL=OFF\nCMAKE_C_FLAGS_RELEASE:STRING=${c}\nCMAKE_CXX_FLAGS_RELEASE:STRING=${cxx}\n`
  const releaseHint = 'cmakeOffPlan in scripts/vendor/nativeCargo.ts must hold a win32 cache to /O2 /Ob2 /DNDEBUG in both release-flag variables, the last such option deciding; got: '
  off = cmakeOffPlan(released('/MD /O2 /Ob2 /DNDEBUG', '/MD /O2 /Ob2 /DNDEBUG /EHsc'), plan, [], 'win32')
  check('a Windows cache whose release flags optimise names nothing, with the dynamic runtime…', off.length === 0, releaseHint + off.join(' · '))
  off = cmakeOffPlan(released('/MT /O2 /Ob2 /DNDEBUG', '/MT /O2 /Ob2 /DNDEBUG /EHsc'), plan, [], 'win32')
  check('…and with the static one', off.length === 0, releaseHint + off.join(' · '))
  off = cmakeOffPlan(released(' -nologo -MD -Brepro', ' -nologo -MD -Brepro'), plan, [], 'win32')
  check('the cache the cmake crate leaves on MSVC when no release flags are defined, the one 1.1.5 shipped from, names both variables and what they lack', off.length === 2 && (off[0] ?? '').startsWith('CMAKE_C_FLAGS_RELEASE without effective /O2 /Ob2 /DNDEBUG') && (off[1] ?? '').startsWith('CMAKE_CXX_FLAGS_RELEASE without effective /O2 /Ob2 /DNDEBUG'), releaseHint + off.join(' · '))
  off = cmakeOffPlan(released('/MD /O2 /Ob2 /DNDEBUG /Od', '/MD /O2 /Ob2 /DNDEBUG /EHsc'), plan, [], 'win32')
  check('a later /Od that undoes /O2 is named', off.length === 1 && (off[0] ?? '').startsWith('CMAKE_C_FLAGS_RELEASE without effective /O2'), releaseHint + off.join(' · '))
  off = cmakeOffPlan(released(' -nologo -MD -Brepro', ''), plan, [], 'linux')
  check('off Windows the release flags are not asked for', off.length === 0, releaseHint + off.join(' · '))
}

console.log('\n[E] a checkout that turns line ends writes every file under native/ as committed')
{
  const git = (args: string[]): Buffer | null => {
    const res = spawnSync('git', args, { cwd: ROOT, env: process.env, maxBuffer: 64 * 1024 * 1024 })
    return res.status === 0 ? res.stdout : null
  }
  const tree = (autocrlf: boolean): Buffer | null => git(['-c', `core.autocrlf=${autocrlf}`, 'archive', '--format=tar', 'HEAD', 'native'])
  const committed = tree(false)
  const written = tree(true)
  const same = committed !== null && written !== null && committed.equals(written)
  const turned = same
    ? []
    : (git(['ls-tree', '-r', '-z', '--name-only', 'HEAD', 'native'])?.toString('utf8') ?? '').split('\0').filter(file => {
        if (file === '') return false
        const held = git(['cat-file', 'blob', `HEAD:${file}`])
        const out = git(['-c', 'core.autocrlf=true', 'cat-file', '--filters', `HEAD:${file}`])
        return held === null || out === null || !held.equals(out)
      })
  check(
    'with core.autocrlf on, as Git for Windows sets it, no committed file under native/ changes a byte',
    same,
    `give native/ a line-ending rule in .gitattributes (native/** text=auto eol=lf): a patch that git applies to LF sources is refused when it arrives with CRLF; ${turned.length} change: ${turned.join(' ')}`,
  )
}

console.log('\n[L] what stops the transcriber\'s build is said before cargo runs, with what to install')
{
  const command = 'bun run scripts/vendor/build-native.ts --pack whisper'
  const windows = { packs: ['whisper'], command, target: 'win32-x64', system: 'win32', host: 'win32', cross: false, triple: 'x86_64-pc-windows-msvc', cargo: true, cmake: true, targetInstalled: true }
  const hindranceHint = 'nativeHindrance in scripts/vendor/nativeCargo.ts; got: '
  let stops = nativeHindrance({ ...windows, cmake: false })
  check('a Windows target with no cmake is not built, and the remedy names the install and the command', stops !== null && stops.why.startsWith('no cmake on PATH') && stops.remedy.includes('winget install Kitware.CMake') && stops.remedy.endsWith(`re-run ${command}.`), hindranceHint + JSON.stringify(stops))
  check('with cmake it is built: the engine binds through its own C shim, so no other tool is asked for on any target', nativeHindrance(windows) === null && nativeHindrance({ ...windows, target: 'linux-x64', system: 'linux', host: 'linux', triple: 'x86_64-unknown-linux-gnu' }) === null, hindranceHint + JSON.stringify(nativeHindrance(windows)))
  stops = nativeHindrance({ ...windows, packs: ['desktop'], cmake: false })
  check('a file that holds no transcriber does not need cmake', stops === null, hindranceHint + JSON.stringify(stops))
  stops = nativeHindrance({ ...windows, cargo: false })
  check('with no cargo nothing is built, and the remedy names the toolchain and cmake', stops !== null && stops.why === 'no cargo on PATH' && stops.remedy.includes('https://rustup.rs') && stops.remedy.includes('cmake'), hindranceHint + JSON.stringify(stops))
}

console.log('\n[1] the vendor build')
const build = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'whisper'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 540_000, maxBuffer: 64 * 1024 * 1024 })
const buildOut = `${build.stdout ?? ''}\n${build.stderr ?? ''}`

if (cargo === null || cmake === null) {
  const missing = cargo === null ? 'rustup' : 'cmake'
  const resolved = loader.resolveNativePack('whisper')
  if (resolved.state === 'ok') {
    warn(`the transcriber's file is present at ${resolved.dir} from an earlier build — the skip and absence legs do not apply`)
    check(`no ${cargo === null ? 'cargo' : 'cmake'} and a transcriber built earlier ⇒ the build leaves it and exits 0`, build.status === 0 && buildOut.includes('already valid') && !buildOut.includes('degraded: on-device-transcriber'), buildOut.slice(-400))
  } else {
    check(`no ${cargo === null ? 'cargo' : 'cmake'} ⇒ the build skips LOUDLY: exit 0, the remedy (${missing}) and the degraded arm named`, build.status === 0 && /SKIPPED/.test(buildOut) && buildOut.includes(missing) && buildOut.includes('degraded: on-device-transcriber'), buildOut.slice(-400))
    check('no pack ⇒ the pack owner answers unavailable, naming the platform', resolved.note.includes(PLATFORM), resolved.note)
    const local = transcribe.localTranscriberRead()
    check('…and the transcriber\'s on-device read says absent with the remedy that fits a checkout', local.state === 'absent' && local.reason === 'pack' && local.note === transcribe.whisperPackAbsentNote() && local.note.includes('build-native.ts --pack whisper') && local.short === 'no on-device pack (bun run setup)', JSON.stringify(local))
    check('a release install\'s words never name the checkout\'s build', transcribe.whisperPackAbsentNote(null).includes('this build carries no on-device transcriber for') && !transcribe.whisperPackAbsentNote(null).includes('bun run'))
  }
  finish(`no ${cargo === null ? 'cargo' : 'cmake'} — the loud skip`)
}

if (build.status !== 0) {
  check('cargo and cmake build the addon on this host', false, buildOut.slice(-600))
  finish('')
}
check('the vendor build ends green (a valid pack is installed or already valid)', /DONE|already valid/.test(buildOut), buildOut.slice(-300))

console.log('\n[2] the pack on disk')
const checkRun = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'whisper', '--check'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 120_000 })
check('--check certifies the pack without cargo (exit 0, OK, the engine named)', checkRun.status === 0 && /--check: OK/.test(checkRun.stdout ?? '') && /whisper\.cpp \d/.test(checkRun.stdout ?? ''), `${checkRun.status}: ${(checkRun.stdout ?? '') + (checkRun.stderr ?? '')}`.slice(0, 300))
const manifest = pack.readNativeManifest(PACK_DIR)
const whisperFile = manifest?.files.find(file => file.packs.includes('whisper'))
const record = manifest?.packs.whisper
const engineVersion = record?.engine?.version ?? ''
check('the manifest is whole: name · platform · the transcriber\'s file and version · source-tree digest · engine · CPU floor · GPU road · tree digest', manifest !== null && manifest.name === pack.NATIVE_PACK_NAME && manifest.platform === PLATFORM && whisperFile !== undefined && whisperFile.packs.join() === 'whisper' && record !== undefined && record.engine?.name === 'whisper.cpp' && /^\d+\.\d+\.\d+$/.test(engineVersion) && record.cpuFloor === floors.cpuFloorWords() && record.gpu === nativeGpuFor('whisper', process.platform, process.arch) && manifest.crates.length > 0, JSON.stringify(record)?.slice(0, 300))
const onDisk = pack.checkNativePackDir(PACK_DIR, { digest: true })
check('every file\'s bytes match the manifest digest', onDisk.state === 'ok', onDisk.state === 'ok' ? '' : onDisk.note)
check('the manifest records the Rust sources the addon was built from', manifest !== null && manifest.sourceTreeDigest === pack.nativeSourceTreeDigest(join(ROOT, pack.NATIVE_WORKSPACE_PATH)))
const licenses = existsSync(join(PACK_DIR, 'licenses')) ? readdirSync(join(PACK_DIR, 'licenses')) : []
const ENGINE_SOURCE = join(ROOT, pack.NATIVE_WORKSPACE_PATH, 'whisper', 'engine')
const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')
const shippedPatch = join(PACK_DIR, 'licenses', `whisper.cpp-${engineVersion}`, 'mercury-engine.patch')
check('the licence records ride beside the addon: napi, whisper.cpp itself with the patch the build applied to it, and the Silero voice-activity model', licenses.some(l => l.startsWith('napi-')) && manifest !== null && existsSync(join(PACK_DIR, 'licenses', `whisper.cpp-${engineVersion}`, 'LICENSE')) && existsSync(shippedPatch) && sha256Of(shippedPatch) === sha256Of(join(ENGINE_SOURCE, 'mercury-engine.patch')) && existsSync(join(PACK_DIR, 'licenses', 'Silero VAD-6.2.0', 'LICENSE')), licenses.join(','))
const notices = existsSync(join(PACK_DIR, 'NOTICES.json')) ? (JSON.parse(readFileSync(join(PACK_DIR, 'NOTICES.json'), 'utf8')) as { crates?: Array<{ name: string; license: string }>; engines?: Array<{ name: string; version: string; license: string; modifications?: string[]; sha256?: string }> }) : null
const engineNotice = notices?.engines?.find(engine => engine.name === 'whisper.cpp')
const sileroNotice = notices?.engines?.find(engine => engine.name === 'Silero VAD')
check('NOTICES.json inventories every crate with its licence, the engine as modified by its patch, and the embedded Silero model by its digest', notices !== null && (notices.crates ?? []).length === (manifest?.crates.length ?? -1) && (notices.crates ?? []).some(c => c.name === 'napi' && /MIT/.test(c.license)) && engineNotice?.version === engineVersion && engineNotice.license === 'MIT' && (engineNotice.modifications ?? []).join() === 'mercury-engine.patch' && sileroNotice?.version === '6.2.0' && sileroNotice.license === 'MIT' && sileroNotice.sha256 === sha256Of(join(ENGINE_SOURCE, 'silero', 'ggml-silero-v6.2.0.bin')), JSON.stringify(notices?.engines))
check('a pack of another platform reads as a mismatch, never ok', pack.checkNativePackDir(PACK_DIR, { platform: 'fixture-os-fixture-arch' }).state === 'mismatch')

console.log('\n[3] the addon loads and answers')
const load = loader.loadNativePack('whisper')
check('the loader resolves the checkout pack and loads the addon', load.state === 'ok' && load.source === 'workspace', load.state === 'ok' ? load.dir : load.note)
if (load.state === 'ok') {
  check('packVersion() is the manifest version', load.addon.packVersion() === load.record.version, `${load.addon.packVersion()} vs ${load.record.version}`)
  check('engineVersion() is the manifest\'s whisper.cpp version', load.addon.engineVersion() === load.record.engine?.version, `${load.addon.engineVersion()} vs ${String(load.record.engine?.version)}`)
  const info = load.addon.systemInfo()
  check('systemInfo() answers ggml\'s feature line', typeof info === 'string' && /CPU|NEON|AVX/.test(info), info.slice(0, 120))
  const floor = load.addon.cpuFloor()
  const realAddon = load.file
  const probe = loader.nativeCpuFloor('whisper')
  check('cpuFloor() answers the floor and whether this CPU has it; the JS probe agrees (met is the only road to this load)', typeof floor.floor === 'string' && Array.isArray(floor.missing) && probe.state === 'met' && floor.met, `${JSON.stringify(floor)} · ${JSON.stringify(probe)}`)
  const t0 = Date.now()
  const byLoad = floors.probeCpuFloorByLoad(realAddon, 'whisper')
  const helperMs = Date.now() - t0
  check('the helper on the real addon agrees with the in-process cpuFloor()', byLoad.state === (floor.met ? 'met' : 'unmet') && byLoad.via === 'helper', JSON.stringify(byLoad))
  console.log(`  · engine ${load.addon.engineVersion()} · floor ${floor.floor} (${floor.met ? 'met' : 'unmet'}) · probe ${probe.state} by ${probe.via} · helper ${byLoad.state} in ${helperMs} ms · ${info.trim()}`)
  const local = transcribe.localTranscriberRead()
  check('with the pack present and no model in the home, the on-device read names the download door', local.state === 'absent' && local.reason === 'model' && local.short === 'on-device model: /voice on' && local.download?.name === models.WHISPER_DEFAULT_MODEL, JSON.stringify(local))
  const door = models.whisperDownloadDoor()
  check('the download door names the size, the model, the licence, the directory and the verb', door.startsWith('on-device transcription needs a one-time 60 MB download — Whisper base.en') && door.includes('(MIT)') && door.includes(models.whisperModelsDir()) && door.includes('/voice on starts it') && !door.includes('cloud'), door)

  const empty = join(SCRATCH, 'no-pack')
  mkdirSync(empty, { recursive: true })
  pin(empty)
  const pinned = loader.resolveNativePack('whisper')
  check('a pack pin at an empty directory names itself, no silent fallback', pinned.state === 'unavailable' && pinned.note.startsWith(`${loader.NATIVE_PACK_DIR_FLAG} is unusable (`), pinned.state === 'unavailable' ? pinned.note : 'ok')
  const pinnedRead = transcribe.localTranscriberRead()
  check('…and the on-device read says so in one row', pinnedRead.state === 'absent' && pinnedRead.reason === 'pin' && pinnedRead.short === 'on-device pack pin broken', JSON.stringify(pinnedRead))
  pin(null)

  console.log('\n[4] a decode — a tone answers a string, the speech fixture answers its words')
  const tiny = models.whisperModelByName('tiny.en-q5_1')
  const cachedTiny = tiny ? join(CACHE_DIR, tiny.file) : ''
  if (tiny && existsSync(cachedTiny)) {
    const modelsDir = models.whisperModelsDir(HOME)
    mkdirSync(modelsDir, { recursive: true })
    try {
      symlinkSync(cachedTiny, join(modelsDir, tiny.file))
    } catch {
      copyFileSync(cachedTiny, join(modelsDir, tiny.file))
    }
    process.env.MERCURY_WHISPER_MODEL = tiny.name
    const ready = transcribe.localTranscriberRead()
    check('with the model in the home the on-device read is ok, naming the model and the pack', ready.state === 'ok' && ready.model === tiny.name && ready.label === `on-device transcriber (${tiny.name})` && ready.pack.engine.startsWith('whisper.cpp ') && ready.pack.where === 'the checkout', JSON.stringify(ready))
    const choice = { kind: 'local' as const, label: `on-device transcriber (${tiny.name})`, model: tiny.name }
    const t0 = Date.now()
    const tone = await transcribe.transcribeWav(wav.synthesizeToneWav({ seconds: 1, hz: 440 }), { choice })
    check('a synthesized tone through the addon answers a string (content never pinned), the on-device kind, the model, its own wall time', typeof tone.text === 'string' && tone.kind === 'local' && tone.family === null && tone.model === tiny.name && typeof tone.ms === 'number', JSON.stringify(tone))
    console.log(`  · tone ⇒ ${JSON.stringify(tone.text)} in ${tone.ms} ms (${Date.now() - t0} ms round trip)`)
    const fixture = readFileSync(join(import.meta.dir, 'fixtures', 'on-device-take.wav'))
    const speech = await transcribe.transcribeWav(fixture, { choice })
    const words = speech.text.toLowerCase()
    check('the synthesized speech fixture answers its words, loosely (lighthouse · seven · ships)', ['lighthouse', 'seven', 'ships'].filter(w => words.includes(w)).length >= 2, speech.text)
    console.log(`  · fixture ⇒ ${JSON.stringify(speech.text)} in ${speech.ms} ms`)
    check('the engine holds no decode before', transcribe.localDecodesInFlight() === 0)
    const first = transcribe.transcribeWav(fixture, { choice, deadlineMs: 1 }).catch((e: unknown) => e)
    check('a decode past its bound still holds the engine', transcribe.localDecodesInFlight() === 1, String(transcribe.localDecodesInFlight()))
    const second = transcribe.transcribeWav(fixture, { choice, deadlineMs: 1 }).catch((e: unknown) => e)
    check('a second take queues behind it, never beside it', transcribe.localDecodesInFlight() === 2, String(transcribe.localDecodesInFlight()))
    const [e1, e2] = await Promise.all([first, second])
    const m1 = e1 instanceof Error ? e1.message : JSON.stringify(e1)
    const m2 = e2 instanceof Error ? e2.message : JSON.stringify(e2)
    check('the first names its bound; the second names the wait behind the previous take', m1.includes('did not answer within') && m1.includes(tiny.name) && m2.includes('still decoding the previous take') && m2.includes(tiny.name), `${m1} · ${m2}`)
    const third = await transcribe.transcribeWav(fixture, { choice })
    check('a third take waits its turn and answers the words, and the engine is free after', ['lighthouse', 'seven', 'ships'].filter(w => third.text.toLowerCase().includes(w)).length >= 2 && transcribe.localDecodesInFlight() === 0, `${third.text} · held ${transcribe.localDecodesInFlight()}`)

    const spoken = wav.readWav(fixture)
    if (!spoken.ok) throw new Error(`the speech fixture is not a PCM WAV: ${spoken.reason}`)
    const boundBytes = Math.ceil(((capture.CAPTURE_BOUND_MS + 1_000) / 1000) * wav.VOICE_SAMPLE_RATE) * 2
    const boundTake = Buffer.concat(Array.from({ length: Math.ceil(boundBytes / spoken.pcm.byteLength) }, () => spoken.pcm)).subarray(0, boundBytes)
    const boundStream = transcribe.openLocalStream({ choice })
    for (let at = 0; at < boundTake.byteLength; at += 1024) boundStream.feed(boundTake.subarray(at, Math.min(boundTake.byteLength, at + 1024)))
    const boundAnswer = await boundStream.finish(capture.CAPTURE_BOUND_MS).catch((e: unknown) => e)
    const boundSaid = boundAnswer instanceof Error ? boundAnswer.message : `${boundAnswer.text.split(/\s+/).length} words, the last ending at ${Math.round(Math.max(0, ...(boundAnswer.segments ?? []).map(segment => segment.endMs)) / 1000)} s`
    check('a take stopped at the capture bound, a second of slack included, is never refused for its length and is transcribed through its last ten seconds', !(boundAnswer instanceof Error) && boundAnswer.text.toLowerCase().includes('seven ships') && Math.max(0, ...(boundAnswer.segments ?? []).map(segment => segment.endMs)) >= capture.CAPTURE_BOUND_MS - 10_000, `openLocalStream (src/integrations/voice/transcribe.ts) and the stream of native/whisper must take ${capture.CAPTURE_BOUND_MS + 1_000} ms of audio and answer timed segments to its end; got: ${boundSaid}`)
    console.log(`  · a ${Math.round(boundBytes / 32_000)} s take ⇒ ${boundSaid}`)

    process.env.MERCURY_VOICE_BACKEND = 'fixture'
    process.env.MERCURY_VOICE_FIXTURE_WAV = join(import.meta.dir, 'fixtures', 'on-device-take.wav')
    voiceSession.setVoiceInputEnabled(true)
    const held = transcribe.transcribeWav(fixture, { choice, deadlineMs: 1 }).catch((e: unknown) => e)
    check('a decode is held', transcribe.localDecodesInFlight() === 1)
    let outcome = await voiceSession.toggleVoiceCapture()
    check('a start refuses a new take while the engine is held, naming the wait, and stays idle', outcome.kind === 'refused' && outcome.text === voiceSession.ENGINE_BUSY_RECEIPT && voiceSession.voiceSnapshot().phase === 'idle', JSON.stringify(outcome))
    await held
    await transcribe.transcribeWav(fixture, { choice })
    check('the engine is free once the held decode ends', transcribe.localDecodesInFlight() === 0)
    outcome = await voiceSession.toggleVoiceCapture()
    check('…and a start opens a take again', outcome.kind === 'started', JSON.stringify(outcome))
    voiceSession.cancelVoiceCapture()
    voiceSession.setVoiceInputEnabled(false)
    delete process.env.MERCURY_VOICE_BACKEND
    delete process.env.MERCURY_VOICE_FIXTURE_WAV
    let shape = ''
    try {
      await transcribe.transcribeWav(wav.encodeWav(new Int16Array(8000), { sampleRate: 8000 }), { choice })
    } catch (error) {
      shape = error instanceof Error ? error.message : String(error)
    }
    check('a take of another shape is refused naming both shapes', shape.includes('8000 Hz') && shape.includes('16000 Hz'), shape)
    transcribe.resetLocalTranscriberForTest()
    delete process.env.MERCURY_WHISPER_MODEL
  } else {
    warn(`${models.WHISPER_MODELS_VENDOR_PATH}/${tiny?.file ?? 'ggml-tiny.en-q5_1.bin'} is absent — the decode legs are skipped (bun run scripts/vendor/fetch-whisper-models.ts fetches it)`)
  }

  console.log('\n[5] the addon loads on the vendored Node and a PATH Node alike (Node-API is ABI-stable)')
  const childScript = [
    `const a = ${loader.nativeChildOpen('whisper')}`,
    `const fns = ${JSON.stringify(NATIVE_EXPORTS.darwin.whisper)}`,
    "const missing = fns.filter(f => typeof a[f] !== 'function')",
    "if (missing.length > 0) { console.log('MISSING ' + missing.join(',')); process.exit(3) }",
    "console.log('LOADED ' + process.version + ' pack ' + a.packVersion() + ' engine ' + a.engineVersion())",
  ].join('; ')
  const addonPath = load.file
  const nodePlatform = nodePackPlatform(process.platform, process.arch)
  const vendoredNode = nodePlatform && join(ROOT, 'vendor', 'node', 'extracted', nodePlatform, runtimeBinaryFor(nodePlatform))
  const hosts: Array<[string, string | null]> = [
    ['a PATH node', capture.findOnPath('node')],
    ['the vendored node', vendoredNode && existsSync(vendoredNode) ? vendoredNode : null],
  ]
  for (const [label, exe] of hosts) {
    if (exe === null) {
      warn(`${label} is absent on this host — that load leg is skipped`)
      continue
    }
    const res = spawnSync(exe, ['-e', childScript, addonPath], { encoding: 'utf8', env: process.env, timeout: 60_000 })
    const line = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? ''
    check(`${label} loads the addon and answers its whole surface`, res.status === 0 && /^LOADED v\d+/.test(line), `${exe}: ${String(res.status)} ${line}`)
    console.log(`  · ${label}: ${line}`)
  }
}

finish('')
