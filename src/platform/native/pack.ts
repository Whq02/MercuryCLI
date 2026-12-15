import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { passedOver } from '../errors/passedOver.js'

export const NATIVE_PACKS = ['tty', 'embed', 'desktop', 'voice', 'whisper'] as const
export type NativePack = (typeof NATIVE_PACKS)[number]

const NATIVE_PACK_SEGMENTS = ['vendor', 'native'] as const
export const NATIVE_PACK_PATH = NATIVE_PACK_SEGMENTS.join('/')
export const NATIVE_PACK_NAME = 'mercury-native'
export const NATIVE_MANIFEST_FILE = '.vendor-manifest.json'
export const NATIVE_WORKSPACE_PATH = 'native'
export const NATIVE_BUILD_COMMAND = 'bun run scripts/vendor/build-native.ts'

export function nativeBuildCommandFor(pack: NativePack): string {
  return pack === 'tty' ? NATIVE_BUILD_COMMAND : `${NATIVE_BUILD_COMMAND} --pack ${pack}`
}

export function nativePlatform(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`
}

export function nativePackDirFor(root: string, platform: string = nativePlatform()): string {
  return path.join(root, ...NATIVE_PACK_SEGMENTS, platform)
}

export function nativeCargoTriple(packPlatform: string): string | null {
  switch (packPlatform) {
    case 'darwin-arm64':
      return 'aarch64-apple-darwin'
    case 'darwin-x64':
      return 'x86_64-apple-darwin'
    case 'linux-x64':
      return 'x86_64-unknown-linux-gnu'
    case 'linux-arm64':
      return 'aarch64-unknown-linux-gnu'
    case 'win32-x64':
      return 'x86_64-pc-windows-msvc'
    case 'win32-arm64':
      return 'aarch64-pc-windows-msvc'
    default:
      return null
  }
}

export interface NativeCrate {
  name: string
  version: string
  license: string
}

interface NativePackFile {
  file: string
  sha256: string
  packs: NativePack[]
}

export interface NativePackRecord {
  version: string
  engine?: { name: string; version: string }
  cpuFloor?: string
  gpu?: string
}

export interface NativeManifest {
  name: typeof NATIVE_PACK_NAME
  stamp: string
  platform: string
  sourceTreeDigest: string
  cargo: string
  files: NativePackFile[]
  packs: Partial<Record<NativePack, NativePackRecord>>
  crates: NativeCrate[]
  fileCount: number
  treeDigest: string
}

const HEX64 = /^[0-9a-f]{64}$/

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isPack = (value: unknown): value is NativePack => (NATIVE_PACKS as readonly unknown[]).includes(value)

function fileOf(raw: unknown): NativePackFile | null {
  if (!isRecord(raw)) return null
  const { file, sha256, packs } = raw
  if (typeof file !== 'string' || file === '' || path.basename(file) !== file) return null
  if (typeof sha256 !== 'string' || !HEX64.test(sha256)) return null
  if (!Array.isArray(packs) || packs.length === 0 || !packs.every(isPack)) return null
  return { file, sha256, packs: [...packs] }
}

function recordOf(raw: unknown): NativePackRecord | null {
  if (!isRecord(raw) || typeof raw.version !== 'string') return null
  const record: NativePackRecord = { version: raw.version }
  if (raw.engine !== undefined) {
    if (!isRecord(raw.engine) || typeof raw.engine.name !== 'string' || typeof raw.engine.version !== 'string') return null
    record.engine = { name: raw.engine.name, version: raw.engine.version }
  }
  if (raw.cpuFloor !== undefined) {
    if (typeof raw.cpuFloor !== 'string') return null
    record.cpuFloor = raw.cpuFloor
  }
  if (raw.gpu !== undefined) {
    if (typeof raw.gpu !== 'string') return null
    record.gpu = raw.gpu
  }
  return record
}

function crateOf(raw: unknown): NativeCrate | null {
  if (!isRecord(raw)) return null
  const { name, version, license } = raw
  if (typeof name !== 'string' || typeof version !== 'string' || typeof license !== 'string') return null
  return { name, version, license }
}

export function readNativeManifest(dir: string): NativeManifest | null {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path.join(dir, NATIVE_MANIFEST_FILE), 'utf8'))
  } catch (error) {
    passedOver(error)
    return null
  }
  if (!isRecord(raw)) return null
  if (
    raw.name !== NATIVE_PACK_NAME ||
    typeof raw.stamp !== 'string' ||
    typeof raw.platform !== 'string' ||
    typeof raw.sourceTreeDigest !== 'string' ||
    !HEX64.test(raw.sourceTreeDigest) ||
    typeof raw.treeDigest !== 'string' ||
    !HEX64.test(raw.treeDigest) ||
    typeof raw.fileCount !== 'number' ||
    !Array.isArray(raw.files) ||
    !isRecord(raw.packs) ||
    !Array.isArray(raw.crates)
  ) {
    return null
  }
  const files: NativePackFile[] = []
  for (const entry of raw.files) {
    const file = fileOf(entry)
    if (file === null) return null
    files.push(file)
  }
  const packs: Partial<Record<NativePack, NativePackRecord>> = {}
  for (const [pack, entry] of Object.entries(raw.packs)) {
    const record = recordOf(entry)
    if (!isPack(pack) || record === null) return null
    packs[pack] = record
  }
  const crates: NativeCrate[] = []
  for (const entry of raw.crates) {
    const crate = crateOf(entry)
    if (crate === null) return null
    crates.push(crate)
  }
  return {
    name: NATIVE_PACK_NAME,
    stamp: raw.stamp,
    platform: raw.platform,
    sourceTreeDigest: raw.sourceTreeDigest,
    cargo: typeof raw.cargo === 'string' ? raw.cargo : '',
    files,
    packs,
    crates,
    fileCount: raw.fileCount,
    treeDigest: raw.treeDigest,
  }
}

export function sha256OfFile(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function walkDigests(dir: string, base: string, skip: (rel: string, full: string) => boolean): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(base, full).split(path.sep).join('/')
    if (skip(rel, full)) continue
    if (entry.isDirectory()) out.push(...walkDigests(full, base, skip))
    else if (entry.isFile()) out.push(`${rel} ${sha256OfFile(full)}`)
  }
  return out
}

function holdsNoLibrary(dir: string): boolean {
  return existsSync(path.join(dir, 'Cargo.toml')) && !existsSync(path.join(dir, 'src', 'lib.rs'))
}

export function nativeSourceTreeDigest(workspaceDir: string): string {
  const lines = walkDigests(workspaceDir, workspaceDir, (rel, full) => {
    const name = path.posix.basename(rel)
    return name === 'target' || name === '.gitignore' || holdsNoLibrary(full)
  })
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

export function nativePackTreeDigest(dir: string): { fileCount: number; treeDigest: string } {
  const lines = walkDigests(dir, dir, rel => rel === NATIVE_MANIFEST_FILE)
  return { fileCount: lines.length, treeDigest: createHash('sha256').update(lines.join('\n')).digest('hex') }
}

export function nativeFileAbsentNote(dir: string, file: string): string {
  return `the manifest at ${dir} names ${file} but the file is absent`
}

type NativePackCheck = { state: 'ok'; manifest: NativeManifest } | { state: 'absent'; note: string } | { state: 'mismatch'; note: string }

export function checkNativePackDir(dir: string, opts: { digest?: boolean; platform?: string } = {}): NativePackCheck {
  const manifest = readNativeManifest(dir)
  if (manifest === null) {
    return { state: 'absent', note: existsSync(dir) ? `${dir} carries no readable ${NATIVE_MANIFEST_FILE}` : `${dir} is absent` }
  }
  const platform = opts.platform ?? nativePlatform()
  if (manifest.platform !== platform) {
    return { state: 'mismatch', note: `the pack at ${dir} was built for ${manifest.platform}, this host is ${platform}` }
  }
  if (!opts.digest) return { state: 'ok', manifest }
  for (const entry of manifest.files) {
    const file = path.join(dir, entry.file)
    if (!existsSync(file)) return { state: 'mismatch', note: nativeFileAbsentNote(dir, entry.file) }
    const actual = sha256OfFile(file)
    if (actual !== entry.sha256) {
      return { state: 'mismatch', note: `${entry.file} does not match the manifest digest (expected ${entry.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)` }
    }
  }
  return { state: 'ok', manifest }
}

export function nativeCheckoutRoot(): string | null {
  const moduleDir: string = path.dirname(fileURLToPath(import.meta.url))
  let dir = moduleDir
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, 'package.json')) || existsSync(path.join(dir, '.git'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}
