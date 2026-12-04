import { spawnSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { CpuFloorProbe } from '../../src/platform/native/cpuFloor.ts'
import { NATIVE_PACK_DIR_FLAG } from '../../src/platform/native/loader.ts'
import { keepProofScratch } from './proofScratch.cjs'
import { removeScratch } from './removeScratch.ts'
import { NATIVE_BUILD_COMMAND, NATIVE_MANIFEST_FILE, NATIVE_PACK_NAME, NATIVE_PACKS, nativePackDirFor, nativePackTreeDigest, nativePlatform, readNativeManifest, sha256OfFile, type NativeManifest, type NativePack, type NativePackRecord } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')

export { NATIVE_PACK_DIR_FLAG }

export function builtNativePackDir(): string {
  return nativePackDirFor(ROOT)
}

export function builtNativeManifest(): NativeManifest | null {
  return readNativeManifest(builtNativePackDir())
}

export function nativePackNotExpected(cargo: boolean): { because: string; then: string } | null {
  if (process.env.MERCURY_GATE_PREBUILT === '1') return { because: 'this run was handed a bundle built without one (MERCURY_GATE_PREBUILT=1)', then: `build the pack where the bundle is built: ${NATIVE_BUILD_COMMAND}` }
  if (!cargo) return { because: 'this host has no cargo to build one', then: `install a Rust toolchain (https://rustup.rs), then ${NATIVE_BUILD_COMMAND}` }
  return null
}

export function writeNativeManifest(dir: string, manifest: NativeManifest): void {
  const tree = nativePackTreeDigest(dir)
  writeFileSync(join(dir, NATIVE_MANIFEST_FILE), `${JSON.stringify({ ...manifest, fileCount: tree.fileCount, treeDigest: tree.treeDigest }, null, 2)}\n`)
}

function builtOrRefuse(): NativeManifest {
  const built = builtNativeManifest()
  if (built === null) throw new Error(`${builtNativePackDir()} holds no native pack — build it: ${NATIVE_BUILD_COMMAND}`)
  return built
}

export function nativePackWith(packs: readonly NativePack[], into: string): string {
  const built = builtOrRefuse()
  mkdirSync(into, { recursive: true })
  const files = built.files.map(entry => ({ ...entry, packs: entry.packs.filter(pack => packs.includes(pack)) })).filter(entry => entry.packs.length > 0)
  for (const entry of files) copyFileSync(join(builtNativePackDir(), entry.file), join(into, entry.file))
  const records: NativeManifest['packs'] = {}
  for (const pack of NATIVE_PACKS) {
    const record = built.packs[pack]
    if (packs.includes(pack) && record !== undefined) records[pack] = record
  }
  writeNativeManifest(into, { ...built, files, packs: records })
  return into
}

export function nativePackWithout(packs: readonly NativePack[], into: string): string {
  return nativePackWith(NATIVE_PACKS.filter(pack => !packs.includes(pack)), into)
}

function bareManifest(): NativeManifest {
  const zeros = '0'.repeat(64)
  return { name: NATIVE_PACK_NAME, stamp: '', platform: nativePlatform(), sourceTreeDigest: zeros, cargo: '', files: [], packs: {}, crates: [], fileCount: 0, treeDigest: zeros }
}

export function nativePackOfOneFile(file: string, packs: readonly NativePack[], into: string): string {
  const built = builtNativeManifest() ?? bareManifest()
  mkdirSync(into, { recursive: true })
  const name = 'mercury_native.fixture.node'
  copyFileSync(file, join(into, name))
  const records: NativeManifest['packs'] = {}
  for (const pack of packs) records[pack] = built.packs[pack] ?? { version: '0.0.0' }
  writeNativeManifest(into, { ...built, files: [{ file: name, sha256: sha256OfFile(join(into, name)), packs: [...packs] }], packs: records })
  return into
}

export function nativeStandInPack(sources: Partial<Record<NativePack, string>>, into: string, records: Partial<Record<NativePack, NativePackRecord>> = {}): string {
  mkdirSync(into, { recursive: true })
  const packs = NATIVE_PACKS.filter(pack => sources[pack] !== undefined)
  for (const pack of packs) writeFileSync(join(into, `${pack}.cjs`), sources[pack] ?? '')
  const name = 'mercury_native.stand-in.cjs'
  writeFileSync(join(into, name), `module.exports = { ${packs.map(pack => `${pack}: require('./${pack}.cjs')`).join(', ')} }\n`)
  const held: NativeManifest['packs'] = {}
  for (const pack of packs) held[pack] = records[pack] ?? { version: '0.0.0' }
  writeNativeManifest(into, { ...bareManifest(), files: [{ file: name, sha256: sha256OfFile(join(into, name)), packs }], packs: held })
  return into
}

export function copyBuiltBundle(dist: string, into: string, withheld: readonly string[] = []): { link(name: string): void; unlink(): boolean } {
  mkdirSync(join(into, 'vendor'), { recursive: true })
  for (const name of readdirSync(dist)) if (statSync(join(dist, name)).isFile()) copyFileSync(join(dist, name), join(into, name))
  const links: string[] = []
  const link = (name: string): void => {
    const at = join(into, 'vendor', name)
    symlinkSync(join(dist, 'vendor', name), at, 'junction')
    links.push(at)
  }
  for (const name of readdirSync(join(dist, 'vendor'))) if (!withheld.includes(name)) link(name)
  const unlink = (): boolean => {
    for (const at of links) {
      try {
        if (process.platform === 'win32') rmdirSync(at)
        else unlinkSync(at)
      } catch {
      }
    }
    return links.every(at => lstatSync(at, { throwIfNoEntry: false }) === undefined)
  }
  return { link, unlink }
}

function keepScratch(made: string, why: string): void {
  keepProofScratch(made)
  console.log(`  [WARN] ${made} ${why}`)
}

export function keepLinkedScratch(made: string): void {
  keepScratch(made, 'holds links into the bundle that could not be taken out, so it is left for the system')
}

export function removeOrKeepScratch(made: string): void {
  try {
    removeScratch(made)
  } catch (error) {
    keepScratch(made, `could not be removed and is left for the system: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const LOADER = join(ROOT, 'src', 'platform', 'native', 'loader.ts')

function inChild<T>(dir: string | null, body: string): T {
  const env = { ...process.env }
  if (dir === null) delete env[NATIVE_PACK_DIR_FLAG]
  else env[NATIVE_PACK_DIR_FLAG] = dir
  const script = `const loader = await import(${JSON.stringify(LOADER)}); process.stdout.write(JSON.stringify((() => { ${body} })()))`
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env, timeout: 120_000 })
  if (child.status !== 0) throw new Error(`the child that loads ${dir ?? 'the built pack'} ended with ${String(child.status ?? child.signal)}: ${(child.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`)
  return JSON.parse(child.stdout) as T
}

interface ChildLoad {
  state: 'ok' | 'unavailable'
  note: string
  file: string
  source: string
  answered: boolean
}

export function loadPacksInChild(dir: string | null, packs: readonly NativePack[]): Record<string, ChildLoad> {
  return inChild(dir, `const out = {}; for (const pack of ${JSON.stringify(packs)}) { const load = loader.loadNativePack(pack); let answered = false; if (load.state === 'ok') { try { answered = (pack === 'tty' ? load.addon.ownProcessGroup() : load.addon.packVersion()) !== undefined } catch { answered = false } } out[pack] = { state: load.state, note: load.note ?? '', file: load.file ?? '', source: load.source ?? '', answered } } return out`)
}

export function cpuFloorInChild(dir: string | null, pack: 'embed' | 'whisper', host: { arch: string; platform: string }): CpuFloorProbe {
  return inChild(dir, `return loader.nativeCpuFloor(${JSON.stringify(pack)}, ${JSON.stringify(host)})`)
}
