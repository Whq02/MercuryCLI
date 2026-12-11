#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { extractTarGz } from './tarExtract.ts'
import { tarFileMembers } from './tarMembers.ts'
import { withRunpath } from './elfRunpath.ts'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, relative, resolve } from 'node:path'
import { NODE_PACK_PLATFORMS, nodePackPlatform, packMembersFor, runtimeBinaryFor, type NodePackPlatform } from '../../src/platform/update-channel/vendoredRuntime.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const LOCK_PATH = join(ROOT, 'vendor', 'node.lock.json')
const CACHE_DIR = join(ROOT, 'vendor', 'node')
const ARCHIVE_DIR = join(CACHE_DIR, 'archive')
const EXTRACT_ROOT = join(CACHE_DIR, 'extracted')

interface LockBinary {
  upstreamSha256: string
  runpath: string
  sha256: string
}

interface LockPlatform {
  archive: string
  url: string
  sha256: string
  binary?: LockBinary
}

interface LockLibraryPlatform {
  urls: string[]
  packageSha256: string
  member: string
  sha256: string
}

interface LockLibrary {
  name: string
  version: string
  license: string
  licenseDir: string
  licenseFiles: Record<string, string>
  source: string
  platforms: Partial<Record<string, LockLibraryPlatform>>
}

interface Lock {
  name: string
  version: string
  license: string
  licenseFiles: string[]
  checksums: string
  platforms: Record<string, LockPlatform>
  libraries: Record<string, LockLibrary>
}

interface CarriedLibrary {
  path: string
  library: LockLibrary
  pinned: LockLibraryPlatform
}

interface VendorManifest {
  name: string
  version: string
  platform: string
  archiveSha256: string
  binary: string
  fileCount: number
  treeDigest: string
}

const argv = process.argv.slice(2)
const checkOnly = argv.includes('--check')
const force = argv.includes('--force')
const all = argv.includes('--all')

function fail(msg: string): never {
  console.error(`fetch-node: ${msg}`)
  process.exit(1)
}

const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

function readLock(): Lock {
  if (!existsSync(LOCK_PATH)) fail(`lock file missing: ${LOCK_PATH}`)
  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8')) as Lock
  for (const key of ['name', 'version', 'license', 'checksums'] as const) {
    if (!lock[key]) fail(`lock is missing '${key}'`)
  }
  if (!Array.isArray(lock.licenseFiles) || lock.licenseFiles.length === 0) fail('lock names no licence files')
  if (typeof lock.platforms !== 'object' || lock.platforms === null) fail('lock names no platforms')
  for (const platform of NODE_PACK_PLATFORMS) {
    const p = lock.platforms[platform]
    if (!p) fail(`lock has no entry for ${platform}`)
    if (!p.archive || !p.url) fail(`lock entry ${platform} lacks archive/url`)
    if (!/^[0-9a-f]{64}$/.test(p.sha256)) fail(`lock entry ${platform} sha256 is not a 64-hex digest`)
    if (!p.url.startsWith('https://nodejs.org/dist/')) fail(`lock entry ${platform} url is not a nodejs.org distribution url`)
  }
  if (typeof lock.libraries !== 'object' || lock.libraries === null) fail('lock names no libraries')
  for (const [path, library] of Object.entries(lock.libraries)) {
    if (!/^lib\/[^/]+$/.test(path)) fail(`lock library ${path} does not sit directly in lib/`)
    for (const [platform, pinned] of Object.entries(library.platforms)) {
      if (!platform.startsWith('linux-') || pinned === undefined) fail(`lock library ${path} names ${platform}; only the Linux packs carry libraries`)
      if (pinned.urls.length === 0 || !pinned.urls.every(url => url.startsWith('https://'))) fail(`lock library ${path} for ${platform} names no https url`)
      if (!/^[0-9a-f]{64}$/.test(pinned.packageSha256) || !/^[0-9a-f]{64}$/.test(pinned.sha256)) fail(`lock library ${path} for ${platform} lacks a 64-hex package or library sha256`)
    }
  }
  for (const platform of NODE_PACK_PLATFORMS) {
    const binary = lock.platforms[platform]!.binary
    const carried = carriedLibraries(lock, platform)
    if (carried.length === 0) {
      if (binary !== undefined) fail(`lock entry ${platform} records an edited binary though its pack carries no library`)
      continue
    }
    if (binary === undefined || !/^[0-9a-f]{64}$/.test(binary.upstreamSha256) || !/^[0-9a-f]{64}$/.test(binary.sha256)) fail(`lock entry ${platform} carries a library and lacks a 64-hex binary.upstreamSha256 or binary.sha256`)
    const reached = binary.runpath.split(':')
    for (const { path } of carried) {
      const folder = `$ORIGIN/${posix.relative(posix.dirname(runtimeBinaryFor(platform)), posix.dirname(path))}`
      if (!reached.includes(folder)) fail(`lock entry ${platform} binary.runpath ${binary.runpath} does not reach ${path} (${folder})`)
    }
  }
  return lock
}

function carriedLibraries(lock: Lock, platform: NodePackPlatform): CarriedLibrary[] {
  return Object.entries(lock.libraries).flatMap(([path, library]) => {
    const pinned = library.platforms[platform]
    return pinned === undefined ? [] : [{ path, library, pinned }]
  })
}

const licenceDirOf = (library: LockLibrary): string => `licenses/${library.name}`

function selectPlatforms(): NodePackPlatform[] {
  if (all) return [...NODE_PACK_PLATFORMS]
  const named: NodePackPlatform[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--platform') continue
    const value = argv[i + 1]
    if (!value || !(NODE_PACK_PLATFORMS as readonly string[]).includes(value)) {
      fail(`--platform wants one of ${NODE_PACK_PLATFORMS.join(', ')} (got ${value ?? 'nothing'})`)
    }
    named.push(value as NodePackPlatform)
    i++
  }
  if (named.length > 0) return [...new Set(named)]
  const host = nodePackPlatform(process.platform, process.arch)
  if (host === null) {
    console.log(
      `fetch-node: nodejs.org publishes no runtime archive Mercury vendors for ${process.platform}/${process.arch} — nothing to prepare here; the build ships without a vendored runtime and says so (the launchers fall back to MERCURY_NODE or a PATH node)`,
    )
    process.exit(0)
  }
  return [host]
}

function walkFiles(dir: string, base = dir): Array<{ rel: string; sha256: string }> {
  const out: Array<{ rel: string; sha256: string }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(p, base))
    else if (entry.isFile()) {
      const rel = relative(base, p).split('\\').join('/')
      if (rel === '.vendor-manifest.json') continue
      out.push({ rel, sha256: sha256(readFileSync(p)) })
    }
  }
  return out
}

function computeTreeDigest(files: Array<{ rel: string; sha256: string }>): string {
  return sha256(files.map(f => `${f.rel} ${f.sha256}`).sort().join('\n'))
}

function cacheInvalidReason(lock: Lock, platform: NodePackPlatform): string | null {
  const extractDir = join(EXTRACT_ROOT, platform)
  const manifestPath = join(extractDir, '.vendor-manifest.json')
  if (!existsSync(manifestPath)) return `no extracted cache (vendor/node/extracted/${platform} absent)`
  let manifest: VendorManifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as VendorManifest
  } catch (e) {
    return `vendor manifest unparseable: ${String(e).slice(0, 80)}`
  }
  const pinned = lock.platforms[platform]!
  if (manifest.version !== lock.version) return `cache is ${manifest.version}, lock wants ${lock.version}`
  if (manifest.platform !== platform) return `cache is ${manifest.platform}, lock entry is ${platform}`
  if (manifest.archiveSha256 !== pinned.sha256) return 'cache archiveSha256 does not match the lock'
  const binary = runtimeBinaryFor(platform)
  if (manifest.binary !== binary) return `cache binary is ${manifest.binary}, the pack law wants ${binary}`
  if (!existsSync(join(extractDir, ...binary.split('/')))) return `runtime binary missing: ${binary}`
  for (const lf of lock.licenseFiles) {
    if (!existsSync(join(extractDir, lf))) return `licence file missing: ${lf}`
  }
  for (const carried of carriedLibraries(lock, platform)) {
    const at = join(extractDir, ...carried.path.split('/'))
    if (!existsSync(at)) return `carried library missing: ${carried.path}`
    if (sha256(readFileSync(at)) !== carried.pinned.sha256) return `carried library ${carried.path} does not match the lock`
  }
  const files = walkFiles(extractDir)
  if (pinned.binary !== undefined && files.find(file => file.rel === binary)?.sha256 !== pinned.binary.sha256) {
    return `${binary} is not the program the lock's binary.sha256 names (its loader path is not set, or the file changed)`
  }
  if (files.length !== manifest.fileCount) {
    return `file count drifted: ${files.length} on disk vs ${manifest.fileCount} in the manifest`
  }
  if (computeTreeDigest(files) !== manifest.treeDigest) return 'treeDigest mismatch (extracted content drifted)'
  return null
}

const ZIP_EXTRACTORS: ReadonlyArray<{ name: string; argv: (zip: string, dest: string) => string[] }> = [
  { name: 'unzip', argv: (zip, dest) => ['-q', '-o', zip, '-d', dest] },
  { name: 'python3', argv: (zip, dest) => ['-m', 'zipfile', '-e', zip, dest] },
  { name: 'tar.exe', argv: (zip, dest) => ['-x', '-f', zip, '-C', dest] },
  { name: 'tar', argv: (zip, dest) => ['-x', '-f', zip, '-C', dest] },
  { name: 'python', argv: (zip, dest) => ['-m', 'zipfile', '-e', zip, dest] },
  { name: 'py', argv: (zip, dest) => ['-3', '-m', 'zipfile', '-e', zip, dest] },
]

function unpackArchive(archivePath: string, dest: string): void {
  if (archivePath.endsWith('.tar.gz')) {
    const tar = extractTarGz({ tarballPath: archivePath, destDir: dest, stripComponents: 1 })
    if (!tar.ok) fail(`tar extraction failed: ${tar.message}`)
    return
  }
  const raw = `${dest}.zip-${process.pid}`
  rmSync(raw, { recursive: true, force: true })
  mkdirSync(raw, { recursive: true })
  const attempts: string[] = []
  let extracted = false
  for (const candidate of ZIP_EXTRACTORS) {
    const res = spawnSync(candidate.name, candidate.argv(archivePath, raw), { encoding: 'utf8', env: process.env })
    if (res.status === 0) {
      extracted = true
      break
    }
    attempts.push(`${candidate.name}: ${res.error ? String(res.error) : `exit ${String(res.status)}`}`)
    rmSync(raw, { recursive: true, force: true })
    mkdirSync(raw, { recursive: true })
  }
  if (!extracted) {
    rmSync(raw, { recursive: true, force: true })
    fail(`cannot extract the zip — none of the candidate extractors worked (tried, in order: ${ZIP_EXTRACTORS.map(c => `'${c.name}'`).join(', ')}). ${attempts.join('; ')}`)
  }
  const tops = readdirSync(raw, { withFileTypes: true }).filter(e => e.isDirectory())
  if (tops.length !== 1) {
    rmSync(raw, { recursive: true, force: true })
    fail(`the zip does not unpack to exactly one top-level directory (found ${tops.map(t => t.name).join(', ') || 'nothing'}) — refusing to install`)
  }
  rmSync(dest, { recursive: true, force: true })
  renameSync(join(raw, tops[0]!.name), dest)
  rmSync(raw, { recursive: true, force: true })
}

function debMember(deb: Buffer, member: string): Uint8Array | string {
  if (deb.subarray(0, 8).toString('latin1') !== '!<arch>\n') return 'the package is not an ar archive'
  for (let at = 8; at + 60 <= deb.length; ) {
    const name = deb.subarray(at, at + 16).toString('latin1').trim().replace(/\/$/, '')
    const size = Number(deb.subarray(at + 48, at + 58).toString('latin1').trim())
    const body = deb.subarray(at + 60, at + 60 + size)
    if (name === 'data.tar.zst') {
      const found = tarFileMembers(Bun.zstdDecompressSync(body)).find(entry => entry.path === member)
      return found === undefined ? `the package holds no ${member}` : found.body
    }
    at += 60 + size + (size % 2)
  }
  return 'the package holds no data.tar.zst'
}

function sourceNote({ path, library, pinned }: CarriedLibrary): string {
  return [
    `${path} is ${basename(pinned.member)} from ${library.name} ${library.version} (${pinned.urls[0]}, sha256 ${pinned.packageSha256}), licensed ${library.license}.`,
    `Its corresponding source is the source package ${library.source}.`,
    '',
  ].join('\n')
}

function installSelected(lock: Lock, platform: NodePackPlatform, archivePath: string, libraries: Array<{ carried: CarriedLibrary; body: Uint8Array }>): void {
  const extractDir = join(EXTRACT_ROOT, platform)
  const tmpUnpack = `${extractDir}.unpack-${process.pid}`
  const tmp = `${extractDir}.tmp-${process.pid}`
  rmSync(tmpUnpack, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmpUnpack, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  unpackArchive(archivePath, tmpUnpack)
  const binary = runtimeBinaryFor(platform)
  for (const member of packMembersFor(platform)) {
    const from = join(tmpUnpack, ...member.split('/'))
    if (!existsSync(from)) {
      rmSync(tmpUnpack, { recursive: true, force: true })
      rmSync(tmp, { recursive: true, force: true })
      fail(`archive has no ${member} — refusing to install`)
    }
    const to = join(tmp, ...member.split('/'))
    mkdirSync(join(to, '..'), { recursive: true })
    copyFileSync(from, to)
  }
  for (const lf of lock.licenseFiles) {
    if (!existsSync(join(tmp, lf))) {
      rmSync(tmpUnpack, { recursive: true, force: true })
      rmSync(tmp, { recursive: true, force: true })
      fail(`extracted tree is missing the licence file ${lf} — refusing to install`)
    }
  }
  rmSync(tmpUnpack, { recursive: true, force: true })
  const pinnedBinary = lock.platforms[platform]!.binary
  if (pinnedBinary !== undefined) {
    const at = join(tmp, ...binary.split('/'))
    const upstream = readFileSync(at)
    let refusal = sha256(upstream) === pinnedBinary.upstreamSha256 ? null : `${binary} in ${basename(archivePath)} hashes to ${sha256(upstream)}; the lock's binary.upstreamSha256 is ${pinnedBinary.upstreamSha256}`
    if (refusal === null) {
      try {
        const edited = withRunpath(upstream, pinnedBinary.runpath)
        if (sha256(edited) === pinnedBinary.sha256) writeFileSync(at, edited)
        else refusal = `${binary} with the runpath ${pinnedBinary.runpath} hashes to ${sha256(edited)}; the lock's binary.sha256 is ${pinnedBinary.sha256}`
      } catch (error) {
        refusal = `${binary}: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (refusal !== null) {
      rmSync(tmp, { recursive: true, force: true })
      fail(`${refusal} — refusing to install`)
    }
  }
  for (const { carried, body } of libraries) {
    const to = join(tmp, ...carried.path.split('/'))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, body, { mode: 0o644 })
    const licences = join(tmp, ...licenceDirOf(carried.library).split('/'))
    mkdirSync(licences, { recursive: true })
    for (const [file, digest] of Object.entries(carried.library.licenseFiles)) {
      const text = readFileSync(join(ROOT, ...carried.library.licenseDir.split('/'), file))
      if (sha256(text) !== digest) {
        rmSync(tmp, { recursive: true, force: true })
        fail(`${carried.library.licenseDir}/${file} does not match its sha256 in the lock — refusing to install`)
      }
      writeFileSync(join(licences, file), text)
    }
    writeFileSync(join(licences, 'SOURCE'), sourceNote(carried))
  }
  if (process.platform !== 'win32' && !binary.endsWith('.exe')) chmodSync(join(tmp, ...binary.split('/')), 0o755)
  const files = walkFiles(tmp)
  const manifest: VendorManifest = {
    name: lock.name,
    version: lock.version,
    platform,
    archiveSha256: lock.platforms[platform]!.sha256,
    binary,
    fileCount: files.length,
    treeDigest: computeTreeDigest(files),
  }
  writeFileSync(join(tmp, '.vendor-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(extractDir, { recursive: true, force: true })
  mkdirSync(EXTRACT_ROOT, { recursive: true })
  renameSync(tmp, extractDir)
  console.log(`fetch-node: installed ${[pinnedBinary === undefined ? binary : `${binary} (runpath ${pinnedBinary.runpath})`, ...lock.licenseFiles, ...libraries.map(({ carried }) => carried.path)].join(' + ')} → vendor/node/extracted/${platform} (treeDigest ${manifest.treeDigest.slice(0, 12)}…)`)
}

async function secureArchive(lock: Lock, platform: NodePackPlatform): Promise<string> {
  const pinned = lock.platforms[platform]!
  mkdirSync(ARCHIVE_DIR, { recursive: true })
  const archivePath = join(ARCHIVE_DIR, pinned.archive)
  if (existsSync(archivePath) && !force) {
    const local = readFileSync(archivePath)
    if (sha256(local) === pinned.sha256) {
      console.log(`fetch-node: reusing verified local archive (${pinned.archive})`)
      return archivePath
    }
    console.log(`fetch-node: local archive ${pinned.archive} does not match the lock — re-downloading`)
  }
  console.log(`fetch-node: downloading ${pinned.url}`)
  const res = await fetch(pinned.url)
  if (!res.ok) fail(`download failed for ${platform}: HTTP ${res.status} ${res.statusText}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const digest = sha256(buf)
  if (digest !== pinned.sha256) {
    fail(`sha256 mismatch for ${pinned.archive}: got ${digest.slice(0, 24)}…, lock pins ${pinned.sha256.slice(0, 24)}… — refusing (artifact identity changed)`)
  }
  writeFileSync(archivePath, buf)
  console.log(`fetch-node: verified sha256 ${digest.slice(0, 12)}… (${buf.byteLength} bytes)`)
  return archivePath
}

async function secureLibrary(carried: CarriedLibrary): Promise<Uint8Array> {
  const { pinned, path } = carried
  mkdirSync(ARCHIVE_DIR, { recursive: true })
  const packagePath = join(ARCHIVE_DIR, decodeURIComponent(basename(new URL(pinned.urls[0]!).pathname)))
  let deb: Buffer | null = existsSync(packagePath) && !force ? readFileSync(packagePath) : null
  if (deb !== null && sha256(deb) !== pinned.packageSha256) deb = null
  const refused: string[] = []
  for (const url of pinned.urls) {
    if (deb !== null) break
    console.log(`fetch-node: downloading ${url}`)
    const res = await fetch(url).catch((error: unknown) => error as Error)
    if (res instanceof Error || !res.ok) {
      refused.push(`${url}: ${res instanceof Error ? res.message : `HTTP ${res.status}`}`)
      continue
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (sha256(buf) !== pinned.packageSha256) {
      refused.push(`${url}: sha256 ${sha256(buf).slice(0, 24)}… is not the lock's ${pinned.packageSha256.slice(0, 24)}…`)
      continue
    }
    writeFileSync(packagePath, buf)
    deb = buf
  }
  if (deb === null) fail(`no address gave the pinned package for ${path}: ${refused.join('; ')}`)
  const body = debMember(deb, pinned.member)
  if (typeof body === 'string') fail(`${basename(packagePath)}: ${body}`)
  if (sha256(body) !== pinned.sha256) fail(`${pinned.member} in ${basename(packagePath)} does not match the lock's sha256 for ${path}`)
  return body
}

async function main(): Promise<void> {
  const lock = readLock()
  const platforms = selectPlatforms()

  if (checkOnly) {
    let stale = 0
    for (const platform of platforms) {
      const invalid = cacheInvalidReason(lock, platform)
      if (invalid === null) {
        console.log(`fetch-node --check: OK — node ${lock.version} ${platform} cache valid against the lock`)
      } else {
        stale++
        console.error(`fetch-node --check: STALE — ${platform}: ${invalid}`)
      }
    }
    if (stale > 0) {
      console.error('  remedy: bun run scripts/vendor/fetch-node.ts (downloads the pinned archive, verifies sha256, installs the runtime binary + licence)')
      process.exit(2)
    }
    process.exit(0)
  }

  for (const platform of platforms) {
    const invalid = cacheInvalidReason(lock, platform)
    if (invalid === null && !force) {
      console.log(`fetch-node: cache already valid for node ${lock.version} ${platform} — nothing to do (--force re-fetches)`)
      continue
    }
    const archivePath = await secureArchive(lock, platform)
    const libraries = await Promise.all(carriedLibraries(lock, platform).map(async carried => ({ carried, body: await secureLibrary(carried) })))
    installSelected(lock, platform, archivePath, libraries)
    const post = cacheInvalidReason(lock, platform)
    if (post !== null) fail(`post-extraction validation failed for ${platform}: ${post}`)
    const size = statSync(join(EXTRACT_ROOT, platform, ...runtimeBinaryFor(platform).split('/'))).size
    console.log(`fetch-node: DONE — node ${lock.version} ${platform} ready for the build (${size} bytes; bun run build.ts)`)
  }
}

void main()
