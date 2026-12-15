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
  NATIVE_PACK_TYPEDEFS,
  nativeExportsOfTypedefs,
  renderNativeBindings,
  renderNativeExports,
  type NativeExportNames,
  type NativeSystem,
} from './nativeBindings.ts'
import { buildNativeFacade, NATIVE_FACADE_CRATE, NATIVE_WORKSPACE_MANIFEST, nativeHindrance, nativeToolVersion, runInNativeWorkspace, sourcePathMaps, transcriberBuildEnv, transcriberPlanEnv } from './nativeCargo.ts'
import { NATIVE_ENGINE_NAMES, NATIVE_FILES, NATIVE_PACK_CRATES, nativeFileName, nativeGpuFor, type NativeFileSpec } from './nativeFiles.ts'
import { layRustStd, rustcRelease } from './rustStd.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const WORKSPACE = join(ROOT, NATIVE_WORKSPACE_PATH)
const SELF = 'bun run scripts/vendor/build-native.ts'
const OWN_LICENSE = 'Mercury (see LICENSE.md at the repository root)'
const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)([-._].*)?$/i
const FLAGS = new Set(['--force', '--verbose', '--vulkan', '--write-bindings'])
const WHISPER_BUILD_CRATE = 'mercury_whisper'
const SILERO_VAD = { name: 'Silero VAD', version: '6.2.0', sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987', license: 'MIT', repository: 'https://github.com/snakers4/silero-vad', licenseFiles: ['LICENSE'] }

type Key = 'voice' | 'whisper' | 'desktop' | 'embed'
type Engine = { name: string; version: string; licensePath: string | null; license: string; repository: string | null }
type Package = { id: string; name: string; version: string; license: string | null; license_file: string | null; manifest_path: string; repository: string | null }
type Built = { state: 'built'; file: string; ids: Set<string>; typedefs: string; seconds: number }
type Outcome = Built | { state: 'failed' } | { state: 'skipped' }
type Metadata = { packages: Map<string, Package>; members: Set<string>; targetDirectory: string; host: string; rustc: string }
type Tools = { cargo: string | null; cmake: string | null; targetInstalled: boolean }
type Hindrance = { why: string; remedy: string }
type Notice = { name: string; version: string; license: string; repository: string | null; licenseFiles: string[] }
type EngineNotice = { pack: NativePack; name: string; version: string; license: string; repository?: string; licenseFiles?: string[]; modifications?: string[]; sha256?: string }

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
    fail(`unknown argument ${arg}: ${SELF} [--pack voice|whisper|desktop|embed]… [--target ${RELEASE_TARGETS.join('|')}] [--force] [--verbose] [--vulkan] [--write-bindings]`)
  }
}
if (TARGET_ARG !== null && !isReleaseTarget(TARGET_ARG)) fail(`--target wants one of ${RELEASE_TARGETS.join(', ')} (got ${TARGET_ARG || 'nothing'})`)
const force = argv.includes('--force')
const verbose = argv.includes('--verbose')
const SHIP = TARGET_ARG === null ? { platform: process.platform, arch: process.arch } : buildPlatformOf(TARGET_ARG)
const PLATFORM = nativePlatform(SHIP.platform, SHIP.arch)
const vulkan = argv.includes('--vulkan')
if (vulkan && PLATFORM !== 'win32-x64') fail('--vulkan is the Windows x64 Whisper backend; use --target windows-x64')
const CROSS = PLATFORM !== nativePlatform()
const TRIPLE = nativeCargoTriple(PLATFORM)
const OUT = nativePackDirFor(ROOT, PLATFORM)
const WHERE = `${NATIVE_PACK_PATH}/${PLATFORM}`
const targetWords = TARGET_ARG === null ? '' : ` --target ${TARGET_ARG}`
const chosen: NativeFileSpec[] = keys.length === 0 ? [...NATIVE_FILES] : NATIVE_FILES.filter(spec => keys.some(key => spec.packs.includes(key)))
const labelOf = (spec: NativeFileSpec): string => spec.packs.join('+')
const commandOf = (spec: NativeFileSpec): string => `${SELF}${spec.packs.filter(pack => pack !== 'tty').map(pack => ` --pack ${pack}`).join('')}${targetWords}`
const requestOf = (spec: NativeFileSpec): { features: string[]; platform: string; triple: string | null; verbose: boolean } => ({ features: [...spec.packs, ...(vulkan && spec.packs.includes('whisper') ? ['vulkan'] : [])], platform: SHIP.platform, triple: CROSS ? TRIPLE : null, verbose })
const whatOf = (spec: NativeFileSpec): string => `${spec.packs.map(pack => WORDS[pack].what).join(' and ')} ${spec.packs.length > 1 ? 'are' : 'is'}`
const planEnv = (spec: NativeFileSpec): Record<string, string> => (spec.packs.includes('whisper') ? { ...transcriberPlanEnv(SHIP.platform, SHIP.arch), ...(vulkan ? { GGML_VULKAN: 'ON' } : {}) } : {})

function hindranceOf(spec: NativeFileSpec, tools: Tools): Hindrance | null {
  return nativeHindrance({
    packs: spec.packs, command: commandOf(spec), target: PLATFORM, system: SHIP.platform, host: process.platform, cross: CROSS, triple: TRIPLE,
    cargo: tools.cargo !== null, cmake: tools.cmake !== null, targetInstalled: tools.targetInstalled,
  })
}

function whisperEngine(graph: Package[]): Engine {
  const crate = graph.find(c => c.name === WHISPER_BUILD_CRATE)
  if (!crate) fail(`${WHISPER_BUILD_CRATE} is not in the transcriber's build graph`)
  const root = join(dirname(crate.manifest_path), 'engine')
  const { version } = JSON.parse(readFileSync(join(root, 'source.json'), 'utf8')) as { version: string }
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
  if (vulkan && manifest.packs.whisper?.gpu !== 'vulkan') return 'the requested Vulkan Whisper pack has not been built'
  if (!existsSync(WORKSPACE)) return `${NATIVE_WORKSPACE_PATH} is absent — nothing to compare the pack against`
  const sourceDigest = nativeSourceTreeDigest(WORKSPACE)
  if (manifest.sourceTreeDigest !== sourceDigest) return `the pack was built from another source tree (${manifest.sourceTreeDigest.slice(0, 12)}…, sources now ${sourceDigest.slice(0, 12)}…)`
  const tree = nativePackTreeDigest(OUT)
  if (tree.fileCount !== manifest.fileCount) return `file count drifted: ${tree.fileCount} on disk vs ${manifest.fileCount} in the manifest`
  if (tree.treeDigest !== manifest.treeDigest) return 'treeDigest mismatch (pack content drifted)'
  return null
}

let metadata: Metadata | null = null
function workspaceMetadata(): Metadata {
  if (metadata !== null) return metadata
  const rustcWords = runInNativeWorkspace('rustc', ['-vV'], { capture: true }).stdout
  const host = /host:\s*(\S+)/.exec(rustcWords)?.[1] ?? 'host'
  const rustc = rustcRelease(rustcWords) ?? fail(`rustc -vV names no release, so the pack cannot name the Rust standard library it links: ${rustcWords.trim().slice(0, 200)}`)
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
  metadata = { packages, members, targetDirectory, host, rustc }
  return metadata
}

function buildFile(spec: NativeFileSpec, cargo: string, cmake: string | null, standing: boolean): Outcome {
  const label = labelOf(spec)
  const { targetDirectory, host } = workspaceMetadata()
  const kept = join(targetDirectory, 'mercury-native', CROSS && TRIPLE ? TRIPLE : host, spec.stem)
  const typedefs = join(kept, 'typedefs')
  mkdirSync(typedefs, { recursive: true })
  const maps = spec.packs.includes('whisper') ? sourcePathMaps(SHIP.platform, targetDirectory) : []
  const env = spec.packs.includes('whisper') ? transcriberBuildEnv(SHIP.platform, SHIP.arch, maps) : {}
  const floor = Object.entries(planEnv(spec)).filter(([name]) => name.startsWith('GGML_')).map(([name, value]) => `${name}=${value}`).join(' ')
  console.log(`build-native ${label}: ${cargo}${cmake ? ` · ${cmake}` : ''} — cargo build --release -p ${NATIVE_FACADE_CRATE} --features ${requestOf(spec).features.join(',')} (${PLATFORM}${CROSS ? `, --target ${TRIPLE}` : ''}${floor ? `; ${floor}` : ''})`)
  const request = { ...requestOf(spec), env, typedefDir: typedefs }
  const build = buildNativeFacade(request)
  if (build.ok) {
    const file = join(kept, nativeFileName(spec, PLATFORM))
    copyFileSync(build.file, file)
    return { state: 'built', file, ids: build.ids, typedefs, seconds: build.seconds }
  }
  const why = build.why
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

function packRecords(packs: ReadonlySet<NativePack>, versionOf: (crate: string) => string, engine: Engine | null, licenses: string): { records: Partial<Record<NativePack, NativePackRecord>>; engines: EngineNotice[] } {
  const records: Partial<Record<NativePack, NativePackRecord>> = {}
  const engines: EngineNotice[] = []
  for (const pack of NATIVE_PACKS) {
    if (!packs.has(pack)) continue
    const record: NativePackRecord = { version: versionOf(NATIVE_PACK_CRATES[pack]) }
    if (pack === 'embed') {
      record.engine = { name: NATIVE_ENGINE_NAMES.embed, version: '1.0.0' }
      engines.push({ pack, ...record.engine, license: 'Mercury (in-tree GGUF BERT/Nomic-BERT encoder)' })
    }
    if (pack === 'whisper' && engine !== null) {
      record.engine = { name: engine.name, version: engine.version }
      engines.push({ pack, ...record.engine, modifications: ['mercury-engine.patch'], license: engine.license, ...(engine.repository ? { repository: engine.repository, licenseFiles: ['LICENSE'] } : {}) })
      engines.push({ pack, ...SILERO_VAD })
      const vadLicenses = join(licenses, `${SILERO_VAD.name}-${SILERO_VAD.version}`)
      mkdirSync(vadLicenses, { recursive: true })
      copyFileSync(join(WORKSPACE, 'whisper', 'engine', 'silero', 'LICENSE'), join(vadLicenses, 'LICENSE'))
      if (engine.licensePath) {
        mkdirSync(join(licenses, `${engine.name}-${engine.version}`), { recursive: true })
        copyFileSync(engine.licensePath, join(licenses, `${engine.name}-${engine.version}`, 'LICENSE'))
        copyFileSync(join(dirname(engine.licensePath), 'mercury-engine.patch'), join(licenses, `${engine.name}-${engine.version}`, 'mercury-engine.patch'))
      }
    }
    if (pack === 'embed' || pack === 'whisper') {
      record.cpuFloor = cpuFloorWords(SHIP.arch)
      record.gpu = pack === 'whisper' && vulkan ? 'vulkan' : nativeGpuFor(pack, SHIP.platform, SHIP.arch)
    }
    records[pack] = record
  }
  return { records, engines }
}

function installPack(built: Array<{ spec: NativeFileSpec; outcome: Built }>, held: NativeManifest | null, cargo: string): void {
  const { packages, members, rustc } = workspaceMetadata()
  const fresh = new Map(built.map(({ spec, outcome }) => [spec, outcome]))
  const carried = held === null ? [] : NATIVE_FILES.filter(spec => !fresh.has(spec) && unlisted(held, [spec]).length === 0)
  const ids = new Set(built.flatMap(({ outcome }) => [...outcome.ids]))
  const graph = [...ids].map(id => packages.get(id) ?? fail(`cargo built ${id}, which cargo metadata does not list`)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const packs = new Set(built.flatMap(({ spec }) => [...spec.packs]))
  const engine = packs.has('whisper') ? whisperEngine(graph) : null
  const tmp = `${OUT}.tmp-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(tmp, 'licenses'), { recursive: true })
  if (carried.length > 0) cpSync(join(OUT, 'licenses'), join(tmp, 'licenses'), { recursive: true })
  const files = NATIVE_FILES.flatMap(spec => {
    const outcome = fresh.get(spec)
    if (outcome === undefined && !carried.includes(spec)) return []
    const name = nativeFileName(spec, PLATFORM)
    copyFileSync(outcome?.file ?? join(OUT, name), join(tmp, name))
    const typedefs = outcome?.typedefs ?? join(OUT, NATIVE_PACK_TYPEDEFS, spec.stem)
    if (existsSync(typedefs)) cpSync(typedefs, join(tmp, NATIVE_PACK_TYPEDEFS, spec.stem), { recursive: true })
    return [{ file: name, sha256: sha256OfFile(join(tmp, name)), packs: [...spec.packs] }]
  })
  const crates: NativeCrate[] = []
  const notices: Notice[] = []
  for (const pkg of graph) {
    const own = members.has(pkg.id)
    const license = own ? OWN_LICENSE : (pkg.license ?? (pkg.license_file ? `see ${pkg.license_file}` : 'UNKNOWN'))
    crates.push({ name: pkg.name, version: pkg.version, license })
    notices.push({ name: pkg.name, version: pkg.version, license, repository: pkg.repository, licenseFiles: own ? [] : licenceRecords(pkg, license, join(tmp, 'licenses')) })
  }
  const std = layRustStd(ROOT, rustc, join(tmp, 'licenses'))
  crates.push({ name: std.name, version: std.version, license: std.license })
  notices.push(std)
  const { records, engines } = packRecords(packs, crate => graph.find(p => p.name === crate && members.has(p.id))?.version ?? '0.0.0', engine, join(tmp, 'licenses'))
  if (held !== null && carried.length > 0) {
    const before = JSON.parse(readFileSync(join(OUT, 'NOTICES.json'), 'utf8')) as { engines: EngineNotice[]; crates: Notice[] }
    const kept = new Set(carried.flatMap(spec => spec.packs))
    const unknown = (list: ReadonlyArray<{ name: string; version: string }>) => (crate: { name: string; version: string }): boolean => !list.some(known => known.name === crate.name && known.version === crate.version)
    crates.push(...held.crates.filter(unknown(crates)))
    notices.push(...before.crates.filter(unknown(notices)))
    engines.push(...before.engines.filter(entry => kept.has(entry.pack)))
    for (const pack of kept) records[pack] = held.packs[pack] ?? records[pack]
  }
  const byName = (a: { name: string; version: string }, b: { name: string; version: string }): number => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  const byPack = (a: EngineNotice, b: EngineNotice): number => NATIVE_PACKS.indexOf(a.pack) - NATIVE_PACKS.indexOf(b.pack)
  writeFileSync(join(tmp, 'NOTICES.json'), JSON.stringify({ pack: NATIVE_PACK_NAME, platform: PLATFORM, engines: engines.sort(byPack), crates: notices.sort(byName) }, null, 2) + '\n')
  const tree = nativePackTreeDigest(tmp)
  const manifest: NativeManifest = {
    name: NATIVE_PACK_NAME, stamp: '', platform: PLATFORM, sourceTreeDigest: nativeSourceTreeDigest(WORKSPACE), cargo,
    files, packs: Object.fromEntries(NATIVE_PACKS.flatMap(pack => (records[pack] === undefined ? [] : [[pack, records[pack]]]))), crates: crates.sort(byName), fileCount: tree.fileCount, treeDigest: tree.treeDigest,
  }
  writeFileSync(join(tmp, NATIVE_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(dirname(OUT), { recursive: true })
  renameSync(tmp, OUT)
  const left = carried.length > 0 ? `; ${carried.map(spec => nativeFileName(spec, PLATFORM)).join(', ')} kept as built earlier` : ''
  console.log(`build-native: installed ${built.map(({ spec }) => nativeFileName(spec, PLATFORM)).join(', ')} + ${crates.length} crate licences${engine?.licensePath ? ` + ${engine.name} ${engine.version}` : ''} → ${WHERE}${left} (treeDigest ${manifest.treeDigest.slice(0, 12)}…)`)
}

type Generated = { system: NativeSystem; table: Record<NativeSystem, NativeExportNames>; declarations: string | null }

async function generatedBindings(): Promise<Generated> {
  const manifest = readNativeManifest(OUT) ?? fail(`${WHERE} holds no native pack — build it first: ${SELF}${targetWords}`)
  const system = manifest.platform.split('-')[0] ?? ''
  if (!isNativeSystem(system)) fail(`the pack at ${WHERE} is for ${manifest.platform}, a system ${NATIVE_EXPORTS_FILE} has no block for`)
  const recorded = NATIVE_FILES.filter(spec => unlisted(manifest, [spec]).length === 0 && existsSync(join(OUT, NATIVE_PACK_TYPEDEFS, spec.stem)))
  if (recorded.length === 0) fail(`${WHERE} holds no type records — rebuild it: ${SELF}${targetWords} --force`)
  const dirs = recorded.map(spec => join(OUT, NATIVE_PACK_TYPEDEFS, spec.stem))
  const built = nativeExportsOfTypedefs(dirs, recorded.flatMap(spec => spec.packs))
  const { NATIVE_EXPORTS } = (await import(join(ROOT, NATIVE_EXPORTS_FILE))) as { NATIVE_EXPORTS: Record<NativeSystem, Record<NativePack, readonly string[]>> }
  const table = Object.fromEntries(Object.entries(NATIVE_EXPORTS).map(([name, names]) => [name, Object.fromEntries(NATIVE_PACKS.map(pack => [pack, [...names[pack]]]))])) as Record<NativeSystem, NativeExportNames>
  const held = table[system]
  table[system] = Object.fromEntries(NATIVE_PACKS.map(pack => [pack, built[pack] ?? held[pack]])) as NativeExportNames
  const whole = system === NATIVE_BINDINGS_SYSTEM && NATIVE_PACKS.every(pack => built[pack] !== undefined)
  return { system, table, declarations: whole ? await renderNativeBindings(dirs) : null }
}

async function writeBindings(): Promise<void> {
  const { system, table, declarations } = await generatedBindings()
  writeFileSync(join(ROOT, NATIVE_EXPORTS_FILE), renderNativeExports(table))
  if (declarations !== null) writeFileSync(join(ROOT, NATIVE_BINDINGS_FILE), declarations)
  console.log(`build-native --write-bindings: ${NATIVE_EXPORTS_FILE} holds this build's ${system} names${declarations !== null ? `, and ${NATIVE_BINDINGS_FILE} its declarations` : ` (${NATIVE_BINDINGS_FILE} is written from a ${NATIVE_BINDINGS_SYSTEM} build of all five packs: ${NATIVE_BINDINGS_COMMAND} there)`}`)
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
    installPack(NATIVE_FILES.flatMap(spec => built.filter(entry => entry.spec === spec)), held, tools.cargo ?? '')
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
  const cargo = existsSync(NATIVE_WORKSPACE_MANIFEST) ? nativeToolVersion('cargo') : null
  const cmake = cargo === null ? null : nativeToolVersion('cmake')
  const installed = cargo !== null && CROSS && TRIPLE !== null ? runInNativeWorkspace('rustup', ['target', 'list', '--installed'], { capture: true }) : null
  const targetInstalled = installed !== null && installed.status === 0 && installed.stdout.split('\n').map(l => l.trim()).includes(TRIPLE ?? '')
  const tools: Tools = { cargo, cmake, targetInstalled }
  if (!existsSync(NATIVE_WORKSPACE_MANIFEST)) fail(`${NATIVE_WORKSPACE_PATH}/Cargo.toml is absent — nothing to build`)
  await buildAll(tools)
  if (argv.includes('--write-bindings')) await writeBindings()
}

await main()
