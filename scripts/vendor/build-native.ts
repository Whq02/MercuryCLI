#!/usr/bin/env bun
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { cpuFloorWords } from '../../src/platform/native/cpuFloor.ts'
import {
  checkNativePackDir,
  NATIVE_MANIFEST_FILE,
  NATIVE_PACK_NAME,
  NATIVE_PACK_PATH,
  NATIVE_PACKS,
  NATIVE_WORKSPACE_PATH,
  nativeCargoTriple,
  nativePackDirFor,
  nativePackTreeDigest,
  nativePlatform,
  nativeSourceTreeDigest,
  readNativeManifest,
  sha256OfFile,
  type NativeCrate,
  type NativeManifest,
  type NativePack,
  type NativePackRecord,
} from '../../src/platform/native/pack.ts'
import { RELEASE_TARGETS, buildPlatformOf, isReleaseTarget } from '../../src/platform/update-channel/releaseTarget.ts'
import {
  isNativeSystem,
  NATIVE_BINDINGS_COMMAND,
  NATIVE_BINDINGS_FILE,
  NATIVE_BINDINGS_SYSTEM,
  NATIVE_EXPORTS_FILE,
  NATIVE_PACK_BINDINGS,
  NATIVE_PACK_EXPORTS,
  nativeExportsOfTypedefs,
  nativeNamesDrift,
  renderNativeBindings,
  renderNativeExports,
  type NativeExportNames,
  type NativeSystem,
} from './nativeBindings.ts'
import { buildNativeFacade, cmakeOffPlan, libclangFound, NATIVE_FACADE_CRATE, NATIVE_WORKSPACE_MANIFEST, nativeFacadeArgs, nativeToolVersion, runInNativeWorkspace, transcriberBuildEnv, transcriberPlanEnv } from './nativeCargo.ts'
import { NATIVE_ENGINE_NAMES, NATIVE_FILES, NATIVE_PACK_CRATES, nativeFileName, nativeGpuFor, type NativeFileSpec } from './nativeFiles.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const WORKSPACE = join(ROOT, NATIVE_WORKSPACE_PATH)
const SELF = 'bun run scripts/vendor/build-native.ts'
const OWN_LICENSE = 'Mercury (see LICENSE.md at the repository root)'
const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)([-._].*)?$/i
const FLAGS = new Set(['--check', '--check-bindings', '--force', '--plan', '--verbose', '--write-bindings'])
const WHISPER_SYS_CRATE = 'whisper-rs-sys'

type Key = 'voice' | 'whisper' | 'desktop' | 'embed'
type Engine = { name: string; version: string; licensePath: string | null; license: string; repository: string | null }
type Package = { id: string; name: string; version: string; license: string | null; license_file: string | null; manifest_path: string; repository: string | null }
type Built = { state: 'built'; file: string; ids: Set<string>; typedefs: string; seconds: number }
type Outcome = Built | { state: 'failed' } | { state: 'skipped' }
type Metadata = { packages: Map<string, Package>; members: Set<string>; targetDirectory: string; host: string }
type Tools = { cargo: string | null; cmake: string | null; targetInstalled: boolean }
type Hindrance = { why: string; remedy: string }

const WORDS: Record<NativePack, { what: string; without: string; failHint: string }> = {
  tty: { what: 'the terminal hand-back', without: 'the native terminal hand-back and /health says so', failHint: '' },
  embed: { what: 'the on-device embedding pack', without: 'it (degraded: semantic-embedder) and memory runs word match only', failHint: '' },
  desktop: { what: 'the desktop driver pack', without: 'computer use (degraded: desktop-driver) and /health says so', failHint: '' },
  voice: {
    what: 'the voice capture pack',
    without: 'voice input (degraded: voice-input) and /health says so',
    failHint: process.platform === 'linux' ? 'On Linux the audio layer needs the ALSA headers (Debian/Ubuntu: apt-get install libasound2-dev). ' : '',
  },
  whisper: {
    what: 'the on-device transcriber pack',
    without: 'it (degraded: on-device-transcriber) and /health says so',
    failHint: 'whisper.cpp needs a C++ compiler cmake can find (Xcode command-line tools · build-essential · the MSVC toolchain). ',
  },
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
    else fail(`--pack wants voice, whisper, desktop or embed (got ${value || 'nothing'}); name it once for each pack whose failure fails this run, or leave it out for all four`)
  } else if (!FLAGS.has(arg)) {
    fail(`unknown argument ${arg}: ${SELF} [--pack voice|whisper|desktop|embed]… [--target ${RELEASE_TARGETS.join('|')}] [--check] [--check-bindings] [--force] [--plan] [--verbose] [--write-bindings]`)
  }
}
if (TARGET_ARG !== null && !isReleaseTarget(TARGET_ARG)) fail(`--target wants one of ${RELEASE_TARGETS.join(', ')} (got ${TARGET_ARG || 'nothing'})`)
const force = argv.includes('--force')
const verbose = argv.includes('--verbose')
const SHIP = TARGET_ARG === null ? { platform: process.platform, arch: process.arch } : buildPlatformOf(TARGET_ARG)
const PLATFORM = nativePlatform(SHIP.platform, SHIP.arch)
const CROSS = PLATFORM !== nativePlatform()
const TRIPLE = nativeCargoTriple(PLATFORM)
const OUT = nativePackDirFor(ROOT, PLATFORM)
const WHERE = `${NATIVE_PACK_PATH}/${PLATFORM}`
const targetWords = TARGET_ARG === null ? '' : ` --target ${TARGET_ARG}`
const chosen: NativeFileSpec[] = keys.length === 0 ? [...NATIVE_FILES] : NATIVE_FILES.filter(spec => keys.some(key => spec.packs.includes(key)))
const labelOf = (spec: NativeFileSpec): string => spec.packs.join('+')
const commandOf = (spec: NativeFileSpec): string => `${SELF}${spec.packs.filter(pack => pack !== 'tty').map(pack => ` --pack ${pack}`).join('')}${targetWords}`
const cratesOf = (spec: NativeFileSpec): string[] => [...new Set([NATIVE_FACADE_CRATE, ...spec.packs.map(pack => NATIVE_PACK_CRATES[pack])])]
const requestOf = (spec: NativeFileSpec): { features: string[]; platform: string; triple: string | null; verbose: boolean } => ({ features: [...spec.packs], platform: SHIP.platform, triple: CROSS ? TRIPLE : null, verbose })
const whatOf = (spec: NativeFileSpec): string => `${spec.packs.map(pack => WORDS[pack].what).join(' and ')} ${spec.packs.length > 1 ? 'are' : 'is'}`
const planEnv = (spec: NativeFileSpec): Record<string, string> => (spec.packs.includes('whisper') ? transcriberPlanEnv(SHIP.platform, SHIP.arch) : {})

function cmakeRemedy(): string {
  if (process.platform === 'darwin') return 'brew install cmake'
  if (process.platform === 'win32') return 'winget install Kitware.CMake'
  return 'apt-get install cmake (or your package manager)'
}

function hindranceOf(spec: NativeFileSpec, tools: Tools): Hindrance | null {
  const transcriber = spec.packs.includes('whisper')
  if (tools.cargo === null) return { why: 'no cargo on PATH', remedy: `; install a Rust toolchain (https://rustup.rs)${transcriber ? ' and cmake,' : ''} and re-run ${commandOf(spec)}${spec.packs.includes('voice') ? ', or put sox/ffmpeg on PATH for the recorder fallback' : ''}.` }
  if (CROSS && TRIPLE === null) return { why: `no cargo target triple is known for ${PLATFORM}`, remedy: '.' }
  if (CROSS && !tools.targetInstalled) return { why: `the rustup target ${TRIPLE} is not installed on this machine`, remedy: `; install it (rustup target add ${TRIPLE}) and re-run ${commandOf(spec)}.` }
  if (transcriber && tools.cmake === null) return { why: 'no cmake on PATH (whisper.cpp compiles through it)', remedy: `; install cmake (${cmakeRemedy()}) and re-run ${commandOf(spec)}.` }
  if (transcriber && SHIP.platform === 'win32' && libclangFound() === null) return { why: 'no libclang found (on Windows whisper-rs generates its bindings with it; the ones it ships are for Linux)', remedy: `; install LLVM (winget install LLVM.LLVM) or set LIBCLANG_PATH to its bin folder, and re-run ${commandOf(spec)}.` }
  return null
}

function whisperEngine(graph: Package[]): Engine {
  const sys = graph.find(c => c.name === WHISPER_SYS_CRATE)
  if (!sys) fail('whisper-rs-sys is not in the transcriber\'s build graph — native/whisper/Cargo.toml no longer links whisper.cpp')
  const root = join(dirname(sys.manifest_path), 'whisper.cpp')
  const cmake = join(root, 'CMakeLists.txt')
  if (!existsSync(cmake)) fail(`${cmake} is absent — the sys crate carries no whisper.cpp sources`)
  const version = /project\("whisper\.cpp" VERSION ([^)]+)\)/.exec(readFileSync(cmake, 'utf8'))?.[1]?.trim()
  if (!version) fail(`${cmake} declares no whisper.cpp version`)
  const licensePath = join(root, 'LICENSE')
  if (!existsSync(licensePath)) fail(`${licensePath} is absent — the engine's licence must ship beside the library`)
  return { name: NATIVE_ENGINE_NAMES.whisper, version, licensePath, license: 'MIT', repository: 'https://github.com/ggml-org/whisper.cpp' }
}

function unlisted(manifest: NativeManifest, specs: readonly NativeFileSpec[]): NativeFileSpec[] {
  return specs.filter(spec => manifest.files.find(file => file.file === nativeFileName(spec, PLATFORM))?.packs.join() !== spec.packs.join())
}

function packInvalidReason(): string | null {
  const check = checkNativePackDir(OUT, { digest: true, platform: PLATFORM })
  if (check.state !== 'ok') return check.note
  const manifest = check.manifest
  if (!existsSync(WORKSPACE)) return `${NATIVE_WORKSPACE_PATH} is absent — nothing to compare the pack against`
  const sourceDigest = nativeSourceTreeDigest(WORKSPACE)
  if (manifest.sourceTreeDigest !== sourceDigest) return `the pack was built from another source tree (${manifest.sourceTreeDigest.slice(0, 12)}…, sources now ${sourceDigest.slice(0, 12)}…)`
  const tree = nativePackTreeDigest(OUT)
  if (tree.fileCount !== manifest.fileCount) return `file count drifted: ${tree.fileCount} on disk vs ${manifest.fileCount} in the manifest`
  if (tree.treeDigest !== manifest.treeDigest) return 'treeDigest mismatch (pack content drifted)'
  if (!existsSync(join(OUT, 'NOTICES.json'))) return 'NOTICES.json missing'
  const engine = manifest.packs.whisper?.engine
  if (engine && !existsSync(join(OUT, 'licenses', `${engine.name}-${engine.version}`, 'LICENSE'))) return `licence record missing for ${engine.name} ${engine.version}`
  for (const crate of manifest.crates) {
    if (crate.license === OWN_LICENSE) continue
    const stem = join(OUT, 'licenses', `${crate.name}-${crate.version}`)
    if (!existsSync(stem) && !existsSync(`${stem}.txt`)) return `licence record missing for ${crate.name} ${crate.version}`
  }
  return null
}

let metadata: Metadata | null = null
function workspaceMetadata(): Metadata {
  if (metadata !== null) return metadata
  const host = /host:\s*(\S+)/.exec(runInNativeWorkspace('rustc', ['-vV'], { capture: true }).stdout)?.[1] ?? 'host'
  const packages = new Map<string, Package>()
  const members = new Set<string>()
  let targetDirectory = join(WORKSPACE, 'target')
  for (const triple of new Set([TRIPLE ?? host, host])) {
    const res = runInNativeWorkspace('cargo', ['metadata', '--locked', '--format-version', '1', '--manifest-path', NATIVE_WORKSPACE_MANIFEST, '--filter-platform', triple], { capture: true })
    if (res.status !== 0) fail(`cargo metadata failed: ${res.stderr.trim().slice(-400)}`)
    const meta = JSON.parse(res.stdout) as { packages: Package[]; workspace_members: string[]; target_directory: string }
    for (const p of meta.packages) packages.set(p.id, p)
    for (const id of meta.workspace_members) members.add(id)
    targetDirectory = meta.target_directory
  }
  metadata = { packages, members, targetDirectory, host }
  return metadata
}

function buildFile(spec: NativeFileSpec, cargo: string, cmake: string | null, standing: boolean): Outcome {
  const label = labelOf(spec)
  const { targetDirectory, host } = workspaceMetadata()
  const kept = join(targetDirectory, 'mercury-native', CROSS && TRIPLE ? TRIPLE : host, spec.stem)
  const typedefs = join(kept, 'typedefs')
  mkdirSync(typedefs, { recursive: true })
  const env = spec.packs.includes('whisper') ? transcriberBuildEnv(SHIP.platform, SHIP.arch) : {}
  if ('WHISPER_DONT_GENERATE_BINDINGS' in env) console.log('build-native whisper: no libclang found — whisper-rs uses its bundled bindings')
  const floor = Object.entries(planEnv(spec)).filter(([name]) => name.startsWith('GGML_')).map(([name, value]) => `${name}=${value}`).join(' ')
  console.log(`build-native ${label}: ${cargo}${cmake ? ` · ${cmake}` : ''} — cargo build --release -p ${NATIVE_FACADE_CRATE} --features ${spec.packs.join(',')} (${PLATFORM}${CROSS ? `, --target ${TRIPLE}` : ''}${floor ? `; ${floor}` : ''})`)
  const request = { ...requestOf(spec), env, typedefDir: typedefs }
  const unwritten = (): string[] => cratesOf(spec).filter(crate => !existsSync(join(typedefs, crate)))
  const clean = (crates: string[]): void => {
    runInNativeWorkspace('cargo', ['clean', '--release', '--manifest-path', NATIVE_WORKSPACE_MANIFEST, ...(CROSS && TRIPLE ? ['--target', TRIPLE] : []), ...crates.flatMap(crate => ['-p', crate])], { capture: true })
  }
  const offPlan = (outDirs: Map<string, string>): string[] => {
    const outDir = [...outDirs].find(([id]) => id.includes(WHISPER_SYS_CRATE))?.[1]
    const cache = outDir === undefined ? '' : join(outDir, 'build', 'CMakeCache.txt')
    return cache !== '' && existsSync(cache) ? cmakeOffPlan(readFileSync(cache, 'utf8'), planEnv(spec)) : []
  }
  let build = buildNativeFacade(request)
  if (build.ok && offPlan(build.outDirs).length > 0) {
    console.log(`build-native ${label}: whisper.cpp in this target was compiled with ${offPlan(build.outDirs).join(', ')} — cleaning it and building it once more`)
    clean([WHISPER_SYS_CRATE])
    build = buildNativeFacade(request)
    if (build.ok && offPlan(build.outDirs).length > 0) build = { ok: false, why: `whisper.cpp is still compiled with ${offPlan(build.outDirs).join(', ')} after a clean build`, stderr: '' }
  }
  if (build.ok && unwritten().length > 0) {
    clean(unwritten())
    build = buildNativeFacade(request)
  }
  if (build.ok && unwritten().length === 0) {
    const file = join(kept, nativeFileName(spec, PLATFORM))
    copyFileSync(build.file, file)
    return { state: 'built', file, ids: build.ids, typedefs, seconds: build.seconds }
  }
  const why = build.ok ? `cargo wrote no type records for ${unwritten().join(', ')}` : build.why
  const without = spec.packs.map(pack => WORDS[pack].without.replace(' and /health says so', '')).join(', and without ')
  const left = standing ? `${nativeFileName(spec, PLATFORM)} is not rebuilt and the one built earlier from these sources stays in the pack` : `${whatOf(spec)} not installed; the build ships without ${without}`
  console.error(`build-native ${label}: ${why} — ${left}. ${spec.packs.map(pack => WORDS[pack].failHint).join('')}Fix the reported error and re-run ${commandOf(spec)}`)
  return { state: 'failed' }
}

function skip(spec: NativeFileSpec, why: string, remedy: string): Outcome {
  console.log(`build-native ${labelOf(spec)}: SKIPPED — ${why}, so ${whatOf(spec)} not built for ${PLATFORM}. The build ships without ${spec.packs.map(pack => WORDS[pack].without).join(', and without ')}${remedy}`)
  return { state: 'skipped' }
}

function keep(spec: NativeFileSpec, hindrance: Hindrance): void {
  console.log(`build-native ${labelOf(spec)}: KEPT — ${hindrance.why}, so ${nativeFileName(spec, PLATFORM)} is not rebuilt and the one built earlier from these sources stays in the pack${hindrance.remedy}`)
}

function refreshPack(held: NativeManifest, built: Array<{ spec: NativeFileSpec; outcome: Built }>, cargo: string): void {
  const tmp = `${OUT}.tmp-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  cpSync(OUT, tmp, { recursive: true })
  const rebuilt = new Map(built.map(({ spec, outcome }) => [nativeFileName(spec, PLATFORM), outcome.file]))
  const files = held.files.map(entry => {
    const fresh = rebuilt.get(entry.file)
    if (fresh === undefined) return entry
    copyFileSync(fresh, join(tmp, entry.file))
    return { ...entry, sha256: sha256OfFile(join(tmp, entry.file)) }
  })
  const tree = nativePackTreeDigest(tmp)
  writeFileSync(join(tmp, NATIVE_MANIFEST_FILE), JSON.stringify({ ...held, cargo, files, fileCount: tree.fileCount, treeDigest: tree.treeDigest }, null, 2) + '\n')
  rmSync(OUT, { recursive: true, force: true })
  renameSync(tmp, OUT)
  console.log(`build-native: rebuilt ${[...rebuilt.keys()].join(', ')} in ${WHERE}; ${files.filter(entry => !rebuilt.has(entry.file)).map(entry => entry.file).join(', ')} kept as built earlier (treeDigest ${tree.treeDigest.slice(0, 12)}…)`)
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

function packRecords(packs: ReadonlySet<NativePack>, versionOf: (crate: string) => string, engine: Engine | null, licenses: string): { records: Partial<Record<NativePack, NativePackRecord>>; engines: object[] } {
  const records: Partial<Record<NativePack, NativePackRecord>> = {}
  const engines: object[] = []
  for (const pack of NATIVE_PACKS) {
    if (!packs.has(pack)) continue
    const record: NativePackRecord = { version: versionOf(NATIVE_PACK_CRATES[pack]) }
    if (pack === 'embed') {
      record.engine = { name: NATIVE_ENGINE_NAMES.embed, version: '1.0.0' }
      engines.push({ pack, ...record.engine, license: 'Mercury (in-tree GGUF BERT/Nomic-BERT encoder)' })
    }
    if (pack === 'whisper' && engine !== null) {
      record.engine = { name: engine.name, version: engine.version }
      engines.push({ pack, ...record.engine, license: engine.license, ...(engine.repository ? { repository: engine.repository, licenseFiles: ['LICENSE'] } : {}) })
      if (engine.licensePath) {
        mkdirSync(join(licenses, `${engine.name}-${engine.version}`), { recursive: true })
        copyFileSync(engine.licensePath, join(licenses, `${engine.name}-${engine.version}`, 'LICENSE'))
      }
    }
    if (pack === 'embed' || pack === 'whisper') {
      record.cpuFloor = cpuFloorWords(SHIP.arch)
      record.gpu = nativeGpuFor(pack, SHIP.platform, SHIP.arch)
    }
    records[pack] = record
  }
  return { records, engines }
}

async function installPack(built: Array<{ spec: NativeFileSpec; outcome: Built }>, cargo: string): Promise<void> {
  const { packages, members } = workspaceMetadata()
  const ids = new Set(built.flatMap(({ outcome }) => [...outcome.ids]))
  const graph = [...ids].map(id => packages.get(id) ?? fail(`cargo built ${id}, which cargo metadata does not list`)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const packs = new Set(built.flatMap(({ spec }) => [...spec.packs]))
  const engine = packs.has('whisper') ? whisperEngine(graph) : null
  const tmp = `${OUT}.tmp-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(tmp, 'licenses'), { recursive: true })
  const files = built.map(({ spec, outcome }) => {
    const name = nativeFileName(spec, PLATFORM)
    copyFileSync(outcome.file, join(tmp, name))
    return { file: name, sha256: sha256OfFile(join(tmp, name)), packs: [...spec.packs] }
  })
  const crates: NativeCrate[] = []
  const notices: Array<{ name: string; version: string; license: string; repository: string | null; licenseFiles: string[] }> = []
  for (const pkg of graph) {
    const own = members.has(pkg.id)
    const license = own ? OWN_LICENSE : (pkg.license ?? (pkg.license_file ? `see ${pkg.license_file}` : 'UNKNOWN'))
    crates.push({ name: pkg.name, version: pkg.version, license })
    notices.push({ name: pkg.name, version: pkg.version, license, repository: pkg.repository, licenseFiles: own ? [] : licenceRecords(pkg, license, join(tmp, 'licenses')) })
  }
  const { records, engines } = packRecords(packs, crate => graph.find(p => p.name === crate && members.has(p.id))?.version ?? '0.0.0', engine, join(tmp, 'licenses'))
  writeFileSync(join(tmp, 'NOTICES.json'), JSON.stringify({ pack: NATIVE_PACK_NAME, platform: PLATFORM, engines, crates: notices }, null, 2) + '\n')
  const typedefs = built.map(({ outcome }) => outcome.typedefs)
  writeFileSync(join(tmp, NATIVE_PACK_BINDINGS), await renderNativeBindings(typedefs))
  writeFileSync(join(tmp, NATIVE_PACK_EXPORTS), JSON.stringify({ system: SHIP.platform, exports: nativeExportsOfTypedefs(typedefs, [...packs]) }, null, 2) + '\n')
  const tree = nativePackTreeDigest(tmp)
  const manifest: NativeManifest = {
    name: NATIVE_PACK_NAME, stamp: '', platform: PLATFORM, sourceTreeDigest: nativeSourceTreeDigest(WORKSPACE), cargo,
    files, packs: records, crates, fileCount: tree.fileCount, treeDigest: tree.treeDigest,
  }
  writeFileSync(join(tmp, NATIVE_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(dirname(OUT), { recursive: true })
  renameSync(tmp, OUT)
  console.log(`build-native: installed ${files.map(f => f.file).join(', ')} + ${crates.length} crate licences${engine?.licensePath ? ` + ${engine.name} ${engine.version}` : ''} → ${WHERE} (treeDigest ${manifest.treeDigest.slice(0, 12)}…)`)
}

function checkPack(buildable: readonly NativeFileSpec[]): boolean {
  const invalid = packInvalidReason()
  const manifest = invalid === null ? readNativeManifest(OUT) : null
  const missing = manifest === null ? [] : unlisted(manifest, keys.length === 0 ? buildable : chosen)
  if (manifest !== null && missing.length === 0) {
    const engines = NATIVE_PACKS.flatMap(pack => manifest.packs[pack]?.engine ?? []).map(engine => `${engine.name} ${engine.version}`)
    console.log(`build-native --check: OK — ${NATIVE_PACK_NAME} ${PLATFORM} pack valid against ${NATIVE_WORKSPACE_PATH}: ${manifest.files.map(f => f.packs.join('+')).join(', ')}${engines.length > 0 ? ` (${engines.join(', ')})` : ''}`)
    return true
  }
  console.error(`build-native --check: STALE — ${PLATFORM}: ${invalid ?? `the pack lists no file for ${missing.map(labelOf).join(', ')}`}`)
  console.error(`  remedy: ${SELF}${targetWords} (cargo build --release, then the pack install)`)
  return false
}

type Generated = { system: NativeSystem; held: NativeExportNames; built: Partial<NativeExportNames>; table: Record<NativeSystem, NativeExportNames>; whole: boolean; bindingsPath: string }

async function generatedBindings(): Promise<Generated> {
  const exportsPath = join(OUT, NATIVE_PACK_EXPORTS)
  const bindingsPath = join(OUT, NATIVE_PACK_BINDINGS)
  if (!existsSync(exportsPath) || !existsSync(bindingsPath)) fail(`${WHERE} holds no generated bindings — build the pack first: ${SELF}${targetWords}`)
  const pack = JSON.parse(readFileSync(exportsPath, 'utf8')) as { system: string; exports: Partial<NativeExportNames> }
  const system = pack.system
  if (!isNativeSystem(system)) fail(`${exportsPath} names the system ${system}, which ${NATIVE_EXPORTS_FILE} has no block for`)
  const { NATIVE_EXPORTS } = (await import(join(ROOT, NATIVE_EXPORTS_FILE))) as { NATIVE_EXPORTS: Record<NativeSystem, Record<NativePack, readonly string[]>> }
  const table = Object.fromEntries(Object.entries(NATIVE_EXPORTS).map(([name, names]) => [name, Object.fromEntries(NATIVE_PACKS.map(key => [key, [...names[key]]]))])) as Record<NativeSystem, NativeExportNames>
  const held = table[system]
  table[system] = Object.fromEntries(NATIVE_PACKS.map(key => [key, pack.exports[key] ?? held[key]])) as NativeExportNames
  const undeclared = NATIVE_PACKS.flatMap(key => table[system][key].filter(name => !table[NATIVE_BINDINGS_SYSTEM][key].includes(name)).map(name => `${key}.${name}`))
  if (undeclared.length > 0) fail(`${undeclared.join(', ')}: built on ${system} and not on ${NATIVE_BINDINGS_SYSTEM}. ${NATIVE_BINDINGS_FILE} is written from a ${NATIVE_BINDINGS_SYSTEM} build, so ${NATIVE_EXPORTS_FILE} cannot name it until renderNativeBindings in scripts/vendor/nativeBindings.ts merges the declarations ${system} generates`)
  return { system, held, built: pack.exports, table, whole: system === NATIVE_BINDINGS_SYSTEM && NATIVE_PACKS.every(key => pack.exports[key] !== undefined), bindingsPath }
}

async function writeBindings(): Promise<void> {
  const { system, table, whole, bindingsPath } = await generatedBindings()
  writeFileSync(join(ROOT, NATIVE_EXPORTS_FILE), renderNativeExports(table))
  if (whole) copyFileSync(bindingsPath, join(ROOT, NATIVE_BINDINGS_FILE))
  console.log(`build-native --write-bindings: ${NATIVE_EXPORTS_FILE} holds this build's ${system} names${whole ? `, and ${NATIVE_BINDINGS_FILE} its declarations` : ` (${NATIVE_BINDINGS_FILE} is written from a ${NATIVE_BINDINGS_SYSTEM} build of all five packs: ${NATIVE_BINDINGS_COMMAND} there)`}`)
}

async function checkBindings(): Promise<boolean> {
  const invalid = packInvalidReason()
  if (invalid !== null) {
    console.error(`build-native --check-bindings: STALE — ${PLATFORM}: ${invalid}`)
    console.error(`  remedy: ${SELF}${targetWords}, then this check again`)
    return false
  }
  const { system, held, built, whole, bindingsPath } = await generatedBindings()
  const moved = nativeNamesDrift(held, built)
  console.log(`build-native --check-bindings: ${moved.length === 0 ? 'SAME' : 'DRIFT'} ${NATIVE_EXPORTS_FILE} — its ${system} names ${moved.length === 0 ? 'are the names this build exports' : `are not this build's (${moved.join('; ')})`}`)
  const drifted = whole && sha256OfFile(bindingsPath) !== sha256OfFile(join(ROOT, NATIVE_BINDINGS_FILE))
  if (whole) console.log(`build-native --check-bindings: ${drifted ? 'DRIFT' : 'SAME'} ${NATIVE_BINDINGS_FILE} — it is ${drifted ? 'not ' : ''}this build's declarations, byte for byte`)
  else console.log(`build-native --check-bindings: ${NATIVE_BINDINGS_FILE} is not compared here — it is written from a ${NATIVE_BINDINGS_SYSTEM} build of all five packs`)
  if (moved.length > 0 || drifted) console.error(`  remedy: ${NATIVE_BINDINGS_COMMAND}`)
  return moved.length === 0 && !drifted
}

async function buildAll(tools: Tools): Promise<void> {
  const hindered = new Map(NATIVE_FILES.flatMap(spec => { const hindrance = hindranceOf(spec, tools); return hindrance === null ? [] : [[spec, hindrance] as const] }))
  const buildable = NATIVE_FILES.filter(spec => !hindered.has(spec))
  const invalid = packInvalidReason()
  const held = invalid === null ? readNativeManifest(OUT) : null
  const kept = held !== null && unlisted(held, buildable).length === 0 && !force
  const standing = (spec: NativeFileSpec): boolean => held !== null && unlisted(held, [spec]).length === 0
  const outcomes = new Map<NativeFileSpec, Outcome>()
  for (const [spec, hindrance] of hindered) {
    if (!standing(spec)) outcomes.set(spec, skip(spec, hindrance.why, hindrance.remedy))
    else if (!kept) keep(spec, hindrance)
  }
  if (kept) {
    console.log(`build-native: pack already valid for ${PLATFORM} (${held.files.map(f => f.packs.join('+')).join(', ')}) — nothing to do (--force rebuilds)`)
    return
  }
  if (invalid !== null && existsSync(OUT)) console.log(`build-native: rebuilding — ${invalid}`)
  for (const spec of buildable) outcomes.set(spec, buildFile(spec, tools.cargo ?? '', spec.packs.includes('whisper') ? tools.cmake : null, standing(spec)))
  const built = [...outcomes].flatMap(([spec, outcome]) => (outcome.state === 'built' ? [{ spec, outcome }] : []))
  if (built.length > 0) {
    if (held !== null && NATIVE_FILES.some(spec => standing(spec) && outcomes.get(spec)?.state !== 'built')) refreshPack(held, built, tools.cargo ?? '')
    else await installPack(NATIVE_FILES.flatMap(spec => built.filter(entry => entry.spec === spec)), tools.cargo ?? '')
    const post = packInvalidReason()
    if (post !== null) fail(`post-install validation failed for ${PLATFORM}: ${post}`)
    for (const { spec, outcome } of built) console.log(`build-native ${labelOf(spec)}: DONE — ${nativeFileName(spec, PLATFORM)} ready for the build (${statSync(join(OUT, nativeFileName(spec, PLATFORM))).size} bytes; cargo ${outcome.seconds.toFixed(1)} s; bun run build.ts)`)
  } else if (held === null && existsSync(OUT)) {
    rmSync(OUT, { recursive: true, force: true })
    console.log(`build-native: removed the stale pack at ${WHERE} (${invalid ?? 'no file could be built'}) — it cannot be rebuilt here`)
  }
  const failed = chosen.filter(spec => outcomes.get(spec)?.state === 'failed')
  if (failed.length > 0) {
    console.error(`build-native: ${failed.map(labelOf).join(', ')} failed — the rest are as reported above`)
    process.exit(1)
  }
}

async function main(): Promise<void> {
  if (argv.includes('--plan')) {
    for (const spec of chosen) console.log(JSON.stringify({ file: nativeFileName(spec, PLATFORM), packs: spec.packs, target: TARGET_ARG, platform: PLATFORM, triple: TRIPLE, env: planEnv(spec), cargoArgs: nativeFacadeArgs(requestOf(spec)) }))
    return
  }
  const cargo = existsSync(NATIVE_WORKSPACE_MANIFEST) ? nativeToolVersion('cargo') : null
  const cmake = cargo === null ? null : nativeToolVersion('cmake')
  const installed = cargo !== null && CROSS && TRIPLE !== null ? runInNativeWorkspace('rustup', ['target', 'list', '--installed'], { capture: true }) : null
  const targetInstalled = installed !== null && installed.status === 0 && installed.stdout.split('\n').map(l => l.trim()).includes(TRIPLE ?? '')
  const tools: Tools = { cargo, cmake, targetInstalled }
  if (argv.includes('--check')) process.exit(checkPack(NATIVE_FILES.filter(spec => hindranceOf(spec, tools) === null)) ? 0 : 2)
  if (argv.includes('--check-bindings')) process.exit((await checkBindings()) ? 0 : 1)
  if (!existsSync(NATIVE_WORKSPACE_MANIFEST)) fail(`${NATIVE_WORKSPACE_PATH}/Cargo.toml is absent — nothing to build`)
  await buildAll(tools)
  if (argv.includes('--write-bindings')) await writeBindings()
}

await main()
