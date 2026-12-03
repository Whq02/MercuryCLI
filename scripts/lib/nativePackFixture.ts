import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { NATIVE_MANIFEST_FILE, NATIVE_PACKS, nativePackDirFor, nativePackTreeDigest, readNativeManifest, sha256OfFile, type NativeManifest, type NativePack } from '../../src/platform/native/pack.ts'

const ROOT = resolve(import.meta.dir, '..', '..')

export const NATIVE_PACK_DIR_FLAG = 'MERCURY_NATIVE_PACK_DIR'

export function builtNativePackDir(): string {
  return nativePackDirFor(ROOT)
}

export function builtNativeManifest(): NativeManifest | null {
  return readNativeManifest(builtNativePackDir())
}

export function writeNativeManifest(dir: string, manifest: NativeManifest): void {
  const tree = nativePackTreeDigest(dir)
  writeFileSync(join(dir, NATIVE_MANIFEST_FILE), `${JSON.stringify({ ...manifest, fileCount: tree.fileCount, treeDigest: tree.treeDigest }, null, 2)}\n`)
}

export function nativePackWith(packs: readonly NativePack[], into: string): string {
  const built = builtNativeManifest()
  if (built === null) throw new Error(`${builtNativePackDir()} holds no native pack — build it: bun run scripts/vendor/build-native.ts`)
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

export function nativePackOfOneFile(file: string, packs: readonly NativePack[], into: string): string {
  const built = builtNativeManifest()
  if (built === null) throw new Error(`${builtNativePackDir()} holds no native pack — build it: bun run scripts/vendor/build-native.ts`)
  mkdirSync(into, { recursive: true })
  const name = 'mercury_native.fixture.node'
  copyFileSync(file, join(into, name))
  const records: NativeManifest['packs'] = {}
  for (const pack of packs) records[pack] = built.packs[pack] ?? { version: '0.0.0' }
  writeNativeManifest(into, { ...built, files: [{ file: name, sha256: sha256OfFile(join(into, name)), packs: [...packs] }], packs: records })
  return into
}
