#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DESKTOP_ADDON_FILE, DESKTOP_NATIVE_PATH, DESKTOP_PACK_MANIFEST_FILE, DESKTOP_PACK_NAME, DESKTOP_PACK_PATH, checkDesktopPackDir, desktopPackDirFor, desktopPackTreeDigest, desktopSourceTreeDigest, readDesktopPackManifest } from '../../src/integrations/desktop/pack.ts'
import { VOICE_ADDON_FILE, VOICE_NATIVE_PATH, VOICE_PACK_MANIFEST_FILE, VOICE_PACK_NAME, VOICE_PACK_PATH, checkVoicePackDir, readVoicePackManifest, voiceCargoTriple, voicePackPlatform, voicePackTreeDigest, voiceSourceTreeDigest } from '../../src/integrations/voice-pack/voicePack.ts'
import { WHISPER_ADDON_FILE, WHISPER_ENGINE_NAME, WHISPER_NATIVE_PATH, WHISPER_PACK_MANIFEST_FILE, WHISPER_PACK_NAME, WHISPER_PACK_PATH, checkWhisperPackDir, readWhisperPackManifest, whisperCpuFloorWords, whisperGpuFor, whisperPackDirFor, whisperPackTreeDigest, whisperSourceTreeDigest } from '../../src/integrations/voice/whisperPack.ts'
import { RELEASE_TARGETS, buildPlatformOf, isReleaseTarget } from '../../src/platform/update-channel/releaseTarget.ts'
import { EMBED_ADDON_FILE, EMBED_ENGINE_NAME, EMBED_NATIVE_PATH, EMBED_PACK_MANIFEST_FILE, EMBED_PACK_NAME, EMBED_PACK_PATH, checkEmbedPackDir, embedCpuFloorWords, embedGpuFor, embedPackDirFor, embedPackTreeDigest, embedSourceTreeDigest, readEmbedPackManifest } from '../../src/sessions/mneme/embedPack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const WORKSPACE = join(ROOT, 'native')
const WORKSPACE_MANIFEST = join(ROOT, 'native', 'Cargo.toml')
const SELF = 'bun run scripts/vendor/build-native.ts'
const OWN_LICENSE = 'Mercury (see LICENSE.md at the repository root)'
const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)([-._].*)?$/i
const FLAGS = new Set(['--check', '--force', '--plan', '--verbose'])

type Key = 'voice' | 'whisper' | 'desktop' | 'embed'
type Crate = { name: string; version: string; license: string }
type Stored = { version: string; crates: Crate[]; sourceTreeDigest: string; fileCount: number; treeDigest: string; engine?: { version: string } }
type Check = { state: 'ok'; manifest: Stored } | { state: 'absent' | 'mismatch'; note: string }
type Engine = { name: string; version: string; licensePath: string | null; license: string; repository: string | null }
type Package = { id: string; name: string; version: string; license: string | null; license_file: string | null; manifest_path: string; repository: string | null }
type Run = { status: number | null; stdout: string; stderr: string; error?: Error }

interface Pack {
  key: Key
  crate: string
  name: string
  nativePath: string
  packPath: string
  addonFile: string
  manifestFile: string
  outDir: string
  what: string
  without: string
  check: (dir: string) => Check
  read: (dir: string) => Stored | null
  sourceDigest: (dir: string) => string
  treeDigest: (dir: string) => { fileCount: number; treeDigest: string }
  failHint: string
  dropStaleOnFailure: boolean
  engine: ((graph: Package[]) => Engine) | null
  floors: (() => { cpuFloor: string; gpu: string }) | null
}

const argv = process.argv.slice(2)

function fail(msg: string): never {
  console.error(`build-native: ${msg}`)
  process.exit(1)
}

const keys: Key[] = []
let TARGET_ARG: string | null = null
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!
  if (arg === '--pack' || arg === '--target') {
    const value = argv[++i] ?? ''
    if (arg === '--target') TARGET_ARG = value
    else if (value === 'voice' || value === 'whisper' || value === 'desktop' || value === 'embed') keys.push(value)
    else fail(`--pack wants voice, whisper, desktop or embed (got ${value || 'nothing'}); name it once for each pack, or leave it out for all four`)
  } else if (!FLAGS.has(arg)) {
    fail(`unknown argument ${arg}: ${SELF} [--pack voice|whisper|desktop|embed]… [--target ${RELEASE_TARGETS.join('|')}] [--check] [--force] [--plan] [--verbose]`)
  }
}
if (TARGET_ARG !== null && !isReleaseTarget(TARGET_ARG)) fail(`--target wants one of ${RELEASE_TARGETS.join(', ')} (got ${TARGET_ARG || 'nothing'})`)
const checkOnly = argv.includes('--check')
const force = argv.includes('--force')
const verbose = argv.includes('--verbose')
const SHIP = TARGET_ARG === null ? { platform: process.platform, arch: process.arch } : buildPlatformOf(TARGET_ARG)
const PLATFORM = voicePackPlatform(SHIP.platform, SHIP.arch)
const CROSS = PLATFORM !== voicePackPlatform()
const TRIPLE = voiceCargoTriple(PLATFORM)
const targetWords = TARGET_ARG === null ? '' : ` --target ${TARGET_ARG}`

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const commandOf = (pack: Pack): string => `${SELF} --pack ${pack.key}`

function run(cmd: string, args: string[], opts: { capture?: boolean; env?: Record<string, string> } = {}): Run {
  const res = spawnSync(cmd, args, {
    cwd: WORKSPACE,
    env: { ...process.env, CARGO_TERM_COLOR: 'never', ...(opts.env ?? {}) },
    encoding: 'utf8',
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', ...(res.error ? { error: res.error } : {}) }
}

function toolVersion(cmd: string): string | null {
  const res = run(cmd, ['--version'], { capture: true })
  if (res.error || res.status !== 0) return null
  return res.stdout.trim().split('\n')[0] ?? ''
}

function cargoArtifactName(pack: Pack): string {
  if (SHIP.platform === 'win32') return `${pack.crate}.dll`
  if (SHIP.platform === 'darwin') return `lib${pack.crate}.dylib`
  return `lib${pack.crate}.so`
}

function kernelFloorEnv(): Record<string, string> {
  const base: Record<string, string> = { GGML_NATIVE: 'OFF', GGML_OPENMP: 'OFF' }
  if (SHIP.arch === 'x64') {
    return { ...base, GGML_AVX: 'ON', GGML_AVX2: 'ON', GGML_FMA: 'ON', GGML_F16C: 'ON', GGML_AVX512: 'OFF', GGML_AVX_VNNI: 'OFF', GGML_AMX_TILE: 'OFF' }
  }
  return base
}

function toolchainEnv(): Record<string, string> {
  if (SHIP.platform !== 'win32' || SHIP.arch !== 'arm64') return {}
  return {
    CMAKE_GENERATOR: 'Ninja',
    CC: 'clang-cl', CXX: 'clang-cl',
    CMAKE_C_COMPILER: 'clang-cl', CMAKE_CXX_COMPILER: 'clang-cl',
    CMAKE_C_COMPILER_TARGET: 'aarch64-pc-windows-msvc',
    CMAKE_CXX_COMPILER_TARGET: 'aarch64-pc-windows-msvc',
    CXXFLAGS: [process.env.CXXFLAGS, '/EHsc'].filter(Boolean).join(' '),
  }
}

function libclangFound(): string | null {
  const named = process.env.LIBCLANG_PATH
  if (named !== undefined && named !== '' && existsSync(named)) return named
  const candidates: string[] = []
  if (process.platform === 'darwin') {
    candidates.push('/Library/Developer/CommandLineTools/usr/lib/libclang.dylib', '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/lib/libclang.dylib', '/opt/homebrew/opt/llvm/lib/libclang.dylib', '/usr/local/opt/llvm/lib/libclang.dylib')
  } else if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\LLVM\\bin\\libclang.dll')
  } else {
    for (const dir of ['/usr/lib', '/usr/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu', '/usr/local/lib']) {
      try {
        for (const name of readdirSync(dir)) if (/^libclang(-\d+(\.\d+)*)?\.so(\.\d+)*$/.test(name)) candidates.push(join(dir, name))
      } catch {
      }
    }
    try {
      for (const name of readdirSync('/usr/lib')) {
        if (/^llvm-\d+$/.test(name)) {
          try {
            for (const lib of readdirSync(join('/usr/lib', name, 'lib'))) if (/^libclang.*\.so/.test(lib)) candidates.push(join('/usr/lib', name, 'lib', lib))
          } catch {
          }
        }
      }
    } catch {
    }
  }
  const found = candidates.find(c => existsSync(c))
  return found === undefined ? null : dirname(found)
}

function cmakeRemedy(): string {
  if (process.platform === 'darwin') return 'brew install cmake'
  if (process.platform === 'win32') return 'winget install Kitware.CMake'
  return 'apt-get install cmake (or your package manager)'
}

function whisperEngine(graph: Package[]): Engine {
  const sys = graph.find(c => c.name === 'whisper-rs-sys')
  if (!sys) fail('whisper-rs-sys is not in the whisper pack\'s build graph — native/whisper/Cargo.toml no longer links whisper.cpp')
  const root = join(dirname(sys.manifest_path), 'whisper.cpp')
  const cmake = join(root, 'CMakeLists.txt')
  if (!existsSync(cmake)) fail(`${cmake} is absent — the sys crate carries no whisper.cpp sources`)
  const version = /project\("whisper\.cpp" VERSION ([^)]+)\)/.exec(readFileSync(cmake, 'utf8'))?.[1]?.trim()
  if (!version) fail(`${cmake} declares no whisper.cpp version`)
  const licensePath = join(root, 'LICENSE')
  if (!existsSync(licensePath)) fail(`${licensePath} is absent — the engine's licence must ship beside the addon`)
  return { name: WHISPER_ENGINE_NAME, version, licensePath, license: 'MIT', repository: 'https://github.com/ggml-org/whisper.cpp' }
}

const PACKS: Pack[] = [
  {
    key: 'voice', crate: 'mercury_voice', name: VOICE_PACK_NAME, nativePath: VOICE_NATIVE_PATH, packPath: VOICE_PACK_PATH, addonFile: VOICE_ADDON_FILE, manifestFile: VOICE_PACK_MANIFEST_FILE,
    outDir: join(ROOT, ...VOICE_PACK_PATH.split('/'), PLATFORM),
    what: 'the voice capture pack', without: 'voice input (degraded: voice-input) and /health says so',
    check: dir => checkVoicePackDir(dir, { digest: true, platform: PLATFORM }), read: readVoicePackManifest, sourceDigest: voiceSourceTreeDigest, treeDigest: voicePackTreeDigest,
    failHint: process.platform === 'linux' ? 'On Linux the audio layer needs the ALSA headers (Debian/Ubuntu: apt-get install libasound2-dev). ' : '',
    dropStaleOnFailure: false, engine: null, floors: null,
  },
  {
    key: 'whisper', crate: 'mercury_whisper', name: WHISPER_PACK_NAME, nativePath: WHISPER_NATIVE_PATH, packPath: WHISPER_PACK_PATH, addonFile: WHISPER_ADDON_FILE, manifestFile: WHISPER_PACK_MANIFEST_FILE,
    outDir: whisperPackDirFor(ROOT, PLATFORM),
    what: 'the on-device transcriber pack', without: 'it (degraded: on-device-transcriber) and /health says so',
    check: dir => checkWhisperPackDir(dir, { digest: true, platform: PLATFORM }), read: readWhisperPackManifest, sourceDigest: whisperSourceTreeDigest, treeDigest: whisperPackTreeDigest,
    failHint: 'whisper.cpp needs a C++ compiler cmake can find (Xcode command-line tools · build-essential · the MSVC toolchain). ',
    dropStaleOnFailure: false, engine: whisperEngine,
    floors: () => ({ cpuFloor: whisperCpuFloorWords(SHIP.arch), gpu: whisperGpuFor(SHIP.platform, SHIP.arch) }),
  },
  {
    key: 'desktop', crate: 'mercury_desktop', name: DESKTOP_PACK_NAME, nativePath: DESKTOP_NATIVE_PATH, packPath: DESKTOP_PACK_PATH, addonFile: DESKTOP_ADDON_FILE, manifestFile: DESKTOP_PACK_MANIFEST_FILE,
    outDir: desktopPackDirFor(ROOT, PLATFORM),
    what: 'the desktop driver pack', without: 'computer use (degraded: desktop-driver) and /health says so',
    check: dir => checkDesktopPackDir(dir, { digest: true, platform: PLATFORM }), read: readDesktopPackManifest, sourceDigest: desktopSourceTreeDigest, treeDigest: desktopPackTreeDigest,
    failHint: '', dropStaleOnFailure: false, engine: null, floors: null,
  },
  {
    key: 'embed', crate: 'mercury_embed', name: EMBED_PACK_NAME, nativePath: EMBED_NATIVE_PATH, packPath: EMBED_PACK_PATH, addonFile: EMBED_ADDON_FILE, manifestFile: EMBED_PACK_MANIFEST_FILE,
    outDir: embedPackDirFor(ROOT, PLATFORM),
    what: 'the on-device embedding pack', without: 'it (degraded: semantic-embedder) and memory runs word match only',
    check: dir => checkEmbedPackDir(dir, { digest: true, platform: PLATFORM }), read: readEmbedPackManifest, sourceDigest: embedSourceTreeDigest, treeDigest: embedPackTreeDigest,
    failHint: '', dropStaleOnFailure: true,
    engine: () => ({ name: EMBED_ENGINE_NAME, version: '1.0.0', licensePath: null, license: 'Mercury (in-tree GGUF BERT/Nomic-BERT encoder)', repository: null }),
    floors: () => ({ cpuFloor: embedCpuFloorWords(SHIP.arch), gpu: embedGpuFor(SHIP.platform, SHIP.arch) }),
  },
]

function packInvalidReason(pack: Pack): string | null {
  const check = pack.check(pack.outDir)
  if (check.state !== 'ok') return check.note
  const manifest = check.manifest
  const nativeDir = join(ROOT, ...pack.nativePath.split('/'))
  if (!existsSync(nativeDir)) return `${pack.nativePath} is absent — nothing to compare the pack against`
  const sourceDigest = pack.sourceDigest(nativeDir)
  if (manifest.sourceTreeDigest !== sourceDigest) return `the pack was built from another source tree (${manifest.sourceTreeDigest.slice(0, 12)}…, sources now ${sourceDigest.slice(0, 12)}…)`
  const tree = pack.treeDigest(pack.outDir)
  if (tree.fileCount !== manifest.fileCount) return `file count drifted: ${tree.fileCount} on disk vs ${manifest.fileCount} in the manifest`
  if (tree.treeDigest !== manifest.treeDigest) return 'treeDigest mismatch (pack content drifted)'
  if (!existsSync(join(pack.outDir, 'NOTICES.json'))) return 'NOTICES.json missing'
  if (manifest.engine && pack.key === 'whisper' && !existsSync(join(pack.outDir, 'licenses', `${WHISPER_ENGINE_NAME}-${manifest.engine.version}`, 'LICENSE'))) return `licence record missing for ${WHISPER_ENGINE_NAME} ${manifest.engine.version}`
  for (const crate of manifest.crates) {
    if (crate.license === OWN_LICENSE) continue
    const stem = join(pack.outDir, 'licenses', `${crate.name}-${crate.version}`)
    if (!existsSync(stem) && !existsSync(`${stem}.txt`)) return `licence record missing for ${crate.name} ${crate.version}`
  }
  return null
}

let metadata: { packages: Map<string, Package>; members: Set<string> } | null = null

function workspaceMetadata(): { packages: Map<string, Package>; members: Set<string> } {
  if (metadata !== null) return metadata
  const host = /host:\s*(\S+)/.exec(run('rustc', ['-vV'], { capture: true }).stdout)?.[1]
  const packages = new Map<string, Package>()
  const members = new Set<string>()
  for (const triple of new Set([TRIPLE ?? host, host].filter((t): t is string => t !== undefined))) {
    const res = run('cargo', ['metadata', '--locked', '--format-version', '1', '--manifest-path', WORKSPACE_MANIFEST, '--filter-platform', triple], { capture: true })
    if (res.status !== 0) fail(`cargo metadata failed: ${res.stderr.trim().slice(-400)}`)
    const meta = JSON.parse(res.stdout) as { packages: Package[]; workspace_members: string[] }
    for (const p of meta.packages) packages.set(p.id, p)
    for (const id of meta.workspace_members) members.add(id)
  }
  metadata = { packages, members }
  return metadata
}

function cargoBuildArgs(pack: Pack): string[] {
  return ['build', '--release', '--locked', '-p', pack.crate, '--message-format=json-render-diagnostics', ...(verbose ? ['-vv'] : []), '--manifest-path', WORKSPACE_MANIFEST, ...(CROSS && TRIPLE ? ['--target', TRIPLE] : [])]
}

function planEnv(pack: Pack): Record<string, string> {
  return pack.key === 'whisper' ? { ...kernelFloorEnv(), ...toolchainEnv() } : {}
}

function buildEnv(pack: Pack): Record<string, string> {
  if (pack.key !== 'whisper') return {}
  const libclang = libclangFound()
  return { ...planEnv(pack), ...(libclang === null ? { WHISPER_DONT_GENERATE_BINDINGS: '1' } : { LIBCLANG_PATH: libclang }) }
}

function builtUnits(pack: Pack, stdout: string): { addon: string | null; ids: Set<string> } {
  const ids = new Set<string>()
  let addon: string | null = null
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{"reason":"compiler-artifact"')) continue
    const message = JSON.parse(line) as { reason?: string; package_id?: string; target?: { name: string; kind: string[] }; filenames?: string[] }
    if (message.reason !== 'compiler-artifact' || message.package_id === undefined) continue
    ids.add(message.package_id)
    if (message.target?.name === pack.crate && message.target.kind.includes('cdylib')) addon = message.filenames?.find(f => basename(f) === cargoArtifactName(pack)) ?? addon
  }
  return { addon, ids }
}

function licenceRecords(pkg: Package, license: string, licenses: string): string[] {
  const files: string[] = []
  const crateDir = dirname(pkg.manifest_path)
  const dest = join(licenses, `${pkg.name}-${pkg.version}`)
  mkdirSync(dest, { recursive: true })
  for (const name of readdirSync(crateDir)) {
    if (!LICENSE_FILE.test(name)) continue
    const full = join(crateDir, name)
    if (!statSync(full).isFile()) continue
    copyFileSync(full, join(dest, name))
    files.push(name)
  }
  if (files.length === 0) {
    rmSync(dest, { recursive: true, force: true })
    writeFileSync(join(licenses, `${pkg.name}-${pkg.version}.txt`), `${pkg.name} ${pkg.version}: ${license} (no licence file in the crate; see ${pkg.repository ?? 'the crate registry'})\n`)
  }
  return files
}

function installPack(pack: Pack, cargo: string, addon: string, ids: Set<string>): void {
  const { packages, members } = workspaceMetadata()
  const graph = [...ids].map(id => packages.get(id) ?? fail(`cargo built ${id}, which cargo metadata does not list`)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const engine = pack.engine === null ? null : pack.engine(graph)
  const tmp = `${pack.outDir}.tmp-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(tmp, 'licenses'), { recursive: true })
  copyFileSync(addon, join(tmp, pack.addonFile))
  const crates: Crate[] = []
  const notices: Array<{ name: string; version: string; license: string; repository: string | null; licenseFiles: string[] }> = []
  for (const pkg of graph) {
    const own = members.has(pkg.id)
    const license = own ? OWN_LICENSE : (pkg.license ?? (pkg.license_file ? `see ${pkg.license_file}` : 'UNKNOWN'))
    crates.push({ name: pkg.name, version: pkg.version, license })
    notices.push({ name: pkg.name, version: pkg.version, license, repository: pkg.repository, licenseFiles: own ? [] : licenceRecords(pkg, license, join(tmp, 'licenses')) })
  }
  if (engine?.licensePath) {
    mkdirSync(join(tmp, 'licenses', `${engine.name}-${engine.version}`), { recursive: true })
    copyFileSync(engine.licensePath, join(tmp, 'licenses', `${engine.name}-${engine.version}`, 'LICENSE'))
  }
  const floors = pack.floors === null ? {} : pack.floors()
  const engineNotice = engine === null ? {} : { engine: { name: engine.name, version: engine.version, license: engine.license, ...(engine.repository ? { repository: engine.repository, licenseFiles: ['LICENSE'] } : {}) } }
  writeFileSync(join(tmp, 'NOTICES.json'), JSON.stringify({ pack: pack.name, platform: PLATFORM, ...engineNotice, ...floors, crates: notices }, null, 2) + '\n')
  const version = graph.find(p => p.name === pack.crate && members.has(p.id))?.version ?? '0.0.0'
  const tree = pack.treeDigest(tmp)
  const manifest = {
    name: pack.name, version, platform: PLATFORM, addon: pack.addonFile, addonSha256: sha256(readFileSync(join(tmp, pack.addonFile))),
    sourceTreeDigest: pack.sourceDigest(join(ROOT, ...pack.nativePath.split('/'))), cargo, ...(engine === null ? {} : { engine: { name: engine.name, version: engine.version } }), ...floors, crates, fileCount: tree.fileCount, treeDigest: tree.treeDigest,
  }
  writeFileSync(join(tmp, pack.manifestFile), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(pack.outDir, { recursive: true, force: true })
  mkdirSync(dirname(pack.outDir), { recursive: true })
  renameSync(tmp, pack.outDir)
  console.log(`build-native ${pack.key}: installed ${pack.addonFile} + ${crates.length} crate licences${engine?.licensePath ? ` + ${engine.name} ${engine.version}` : ''} → ${pack.packPath}/${PLATFORM} (treeDigest ${manifest.treeDigest.slice(0, 12)}…)`)
}

function skip(pack: Pack, invalid: string | null, why: string, remedy: string): void {
  if (invalid !== null && existsSync(pack.outDir)) {
    rmSync(pack.outDir, { recursive: true, force: true })
    console.log(`build-native ${pack.key}: removed the stale pack at ${pack.packPath}/${PLATFORM} (${invalid}) — it cannot be rebuilt here`)
  }
  console.log(`build-native ${pack.key}: SKIPPED — ${why}, so ${pack.what} is not built for ${PLATFORM}. The build ships without ${pack.without}${remedy}`)
}

function checkPack(pack: Pack): boolean {
  const invalid = packInvalidReason(pack)
  if (invalid === null) {
    const manifest = pack.read(pack.outDir)
    const engine = manifest?.engine ? ` (${pack.key === 'whisper' ? WHISPER_ENGINE_NAME : EMBED_ENGINE_NAME} ${manifest.engine.version})` : ''
    console.log(`build-native ${pack.key} --check: OK — ${pack.name} ${manifest?.version ?? '?'} ${PLATFORM} pack valid against ${pack.nativePath}${engine}`)
    return true
  }
  console.error(`build-native ${pack.key} --check: STALE — ${PLATFORM}: ${invalid}`)
  console.error(`  remedy: ${commandOf(pack)}${targetWords} (cargo build --release, then the pack install)`)
  return false
}

function buildPack(pack: Pack, cargo: string | null, targetInstalled: boolean): boolean {
  const invalid = packInvalidReason(pack)
  if (invalid === null && !force) {
    console.log(`build-native ${pack.key}: pack already valid for ${PLATFORM} — nothing to do (--force rebuilds)`)
    return true
  }
  if (cargo === null) {
    skip(pack, invalid, 'no cargo on PATH', `; install a Rust toolchain (https://rustup.rs)${pack.key === 'whisper' ? ' and cmake,' : ''} and re-run ${commandOf(pack)}${pack.key === 'voice' ? ', or put sox/ffmpeg on PATH for the recorder fallback' : ''}.`)
    return true
  }
  const cmake = pack.key === 'whisper' ? toolVersion('cmake') : ''
  if (cmake === null) {
    skip(pack, invalid, 'no cmake on PATH (whisper.cpp compiles through it)', `; install cmake (${cmakeRemedy()}) and re-run ${commandOf(pack)}.`)
    return true
  }
  if (CROSS && TRIPLE === null) {
    skip(pack, invalid, `no cargo target triple is known for ${PLATFORM}`, '.')
    return true
  }
  if (CROSS && !targetInstalled) {
    skip(pack, invalid, `the rustup target ${TRIPLE} is not installed on this machine`, `; install it (rustup target add ${TRIPLE}) and re-run ${commandOf(pack)}${targetWords}.`)
    return true
  }
  if (invalid !== null && existsSync(pack.outDir)) console.log(`build-native ${pack.key}: rebuilding — ${invalid}`)
  const env = buildEnv(pack)
  if (pack.key === 'whisper' && 'WHISPER_DONT_GENERATE_BINDINGS' in env) console.log('build-native whisper: no libclang found — whisper-rs uses its bundled bindings')
  console.log(`build-native ${pack.key}: ${cargo}${cmake ? ` · ${cmake}` : ''} — cargo build --release -p ${pack.crate} (${PLATFORM}${CROSS ? `, --target ${TRIPLE}` : ''}${pack.key === 'whisper' ? `; ${Object.entries(kernelFloorEnv()).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''})`)
  const started = performance.now()
  const build = run('cargo', cargoBuildArgs(pack), { env })
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  const units = build.status === 0 ? builtUnits(pack, build.stdout) : { addon: null, ids: new Set<string>() }
  if (build.error || build.status !== 0 || units.addon === null || !existsSync(units.addon)) {
    if (pack.dropStaleOnFailure && invalid !== null && existsSync(pack.outDir)) rmSync(pack.outDir, { recursive: true, force: true })
    const why = build.error ? `cargo could not be started: ${build.error.message}` : build.status !== 0 ? `cargo build failed (exit ${String(build.status)})` : `cargo reported success but named no ${cargoArtifactName(pack)}`
    console.error(`build-native ${pack.key}: ${why} — ${pack.what} is not installed; the build ships without ${pack.without.replace(' and /health says so', '')}. ${pack.failHint}Fix the reported error and re-run ${commandOf(pack)}${targetWords}`)
    return false
  }
  installPack(pack, cargo, units.addon, units.ids)
  const post = packInvalidReason(pack)
  if (post !== null) {
    console.error(`build-native ${pack.key}: post-install validation failed for ${PLATFORM}: ${post}`)
    return false
  }
  console.log(`build-native ${pack.key}: DONE — ${pack.name} ${PLATFORM} ready for the build (${statSync(join(pack.outDir, pack.addonFile)).size} bytes; cargo ${seconds} s; bun run build.ts)`)
  return true
}

function main(): void {
  const chosen = PACKS.filter(p => keys.length === 0 || keys.includes(p.key))
  if (argv.includes('--plan')) {
    for (const pack of chosen) console.log(JSON.stringify({ pack: pack.key, target: TARGET_ARG, platform: PLATFORM, triple: TRIPLE, env: planEnv(pack), cargoArgs: cargoBuildArgs(pack) }))
    return
  }
  if (checkOnly) {
    const valid = chosen.map(checkPack).every(Boolean)
    process.exit(valid ? 0 : 2)
  }
  if (!existsSync(WORKSPACE_MANIFEST)) fail('native/Cargo.toml is absent — nothing to build')
  const cargo = toolVersion('cargo')
  const installed = cargo !== null && CROSS && TRIPLE !== null ? run('rustup', ['target', 'list', '--installed'], { capture: true }) : null
  const targetInstalled = installed !== null && installed.status === 0 && installed.stdout.split('\n').map(l => l.trim()).includes(TRIPLE ?? '')
  const failed = chosen.filter(pack => !buildPack(pack, cargo, targetInstalled))
  if (failed.length > 0) {
    console.error(`build-native: ${failed.map(p => p.key).join(', ')} failed — the rest are as reported above`)
    process.exit(1)
  }
}

main()
