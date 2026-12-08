#!/usr/bin/env bun

import { createHash } from 'node:crypto'
import { extractTarGz } from './tarExtract.ts'
import { GRAMMAR_ZSTD_LEVEL, grammarWasmNames, prepackGrammars } from './grammarZstd.ts'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const LOCK_PATH = join(ROOT, 'vendor', 'grammars.lock.json')
const CACHE_DIR = join(ROOT, 'vendor', 'grammars')
const TARBALL_DIR = join(CACHE_DIR, 'tarball')
const EXTRACT_DIR = join(CACHE_DIR, 'extracted')
const PACKED_DIR = join(CACHE_DIR, 'packed')
const VSCODE_WASM_DIR = join(ROOT, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')
const VENDOR_MANIFEST = join(EXTRACT_DIR, '.vendor-manifest.json')

interface LockGrammar {
  wasm: string
  sha256: string
  bytes: number
  sourceUrl?: string
  sourceMember?: string
  sourceSha512?: string
  sourceProvenance?: string
  upstream: { package: string; builtFromRange: string; license: string; repository: string }
}

interface Lock {
  name: string
  version: string
  tarball: string
  url: string
  sha512: string
  licenseFiles: string[]
  grammars: LockGrammar[]
}

interface VendorManifest {
  name: string
  version: string
  tarballSha512: string
  fileCount: number
  treeDigest: string
}

const checkOnly = process.argv.includes('--check')
const force = process.argv.includes('--force')

function fail(msg: string): never {
  console.error(`fetch-grammars: ${msg}`)
  process.exit(1)
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const sha512 = (b: Buffer): string => createHash('sha512').update(b).digest('hex')

function readLock(): Lock {
  if (!existsSync(LOCK_PATH)) fail(`lock file missing: ${LOCK_PATH}`)
  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8')) as Lock
  for (const key of ['name', 'version', 'tarball', 'url', 'sha512'] as const) {
    if (!lock[key]) fail(`lock is missing '${key}'`)
  }
  if (!/^[0-9a-f]{128}$/.test(lock.sha512)) fail('lock sha512 is not a 128-hex digest')
  if (!Array.isArray(lock.grammars) || lock.grammars.length === 0) fail('lock names no grammars')
  for (const g of lock.grammars) {
    if (!g.wasm || !/^[0-9a-f]{64}$/.test(g.sha256)) fail(`grammar entry invalid: ${JSON.stringify(g).slice(0, 80)}`)
    if (!g.upstream?.package || !g.upstream?.license) fail(`grammar ${g.wasm} lacks upstream licence metadata`)
    if (g.sourceUrl !== undefined) {
      if (!/^https:\/\//.test(g.sourceUrl)) fail(`grammar ${g.wasm} sourceUrl is not https`)
      if (!g.sourceProvenance) fail(`grammar ${g.wasm} carries a sourceUrl but no sourceProvenance`)
    }
    if (g.sourceMember !== undefined) {
      if (g.sourceUrl === undefined) fail(`grammar ${g.wasm} names a sourceMember but no sourceUrl to take it from`)
      if (!/^[0-9a-f]{128}$/.test(g.sourceSha512 ?? '')) fail(`grammar ${g.wasm} takes a member of a tarball but pins no sourceSha512 for that tarball`)
      if (g.sourceMember.startsWith('/') || g.sourceMember.split(/[\\/]/).includes('..')) fail(`grammar ${g.wasm} sourceMember leaves the tarball: ${g.sourceMember}`)
    } else if (g.sourceSha512 !== undefined) {
      fail(`grammar ${g.wasm} pins a sourceSha512 but names no sourceMember`)
    }
  }
  return lock
}

function sourceTarballPath(g: LockGrammar): string {
  return join(TARBALL_DIR, `${g.sourceSha512!.slice(0, 16)}-${basename(new URL(g.sourceUrl!).pathname)}`)
}

async function ensureSourceTarball(g: LockGrammar): Promise<string> {
  const cachePath = sourceTarballPath(g)
  if (existsSync(cachePath) && !force) {
    if (sha512(readFileSync(cachePath)) === g.sourceSha512) {
      console.log(`fetch-grammars: reusing verified source tarball (${basename(cachePath)})`)
      return cachePath
    }
    console.log(`fetch-grammars: cached source tarball for ${g.wasm} does not match the lock — re-downloading`)
  }
  console.log(`fetch-grammars: downloading ${g.sourceUrl}`)
  const res = await fetch(g.sourceUrl!)
  if (!res.ok) fail(`source tarball download failed for ${g.wasm}: HTTP ${res.status} ${res.statusText}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const digest = sha512(buf)
  if (digest !== g.sourceSha512) {
    fail(`source tarball sha512 mismatch for ${g.wasm}: got ${digest.slice(0, 24)}…, lock pins ${g.sourceSha512!.slice(0, 24)}… — refusing (artifact identity changed)`)
  }
  writeFileSync(cachePath, buf)
  console.log(`fetch-grammars: verified source tarball sha512 ${digest.slice(0, 12)}… (${buf.byteLength} bytes)`)
  return cachePath
}

function readSourceMember(g: LockGrammar, tarballPath: string): Buffer {
  const tmp = `${EXTRACT_DIR}.member-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  const tar = extractTarGz({ tarballPath, destDir: tmp })
  if (!tar.ok) {
    rmSync(tmp, { recursive: true, force: true })
    fail(`tar extraction failed for the source of ${g.wasm}: ${tar.message}`)
  }
  const from = join(tmp, g.sourceMember!)
  if (!existsSync(from)) {
    rmSync(tmp, { recursive: true, force: true })
    fail(`the source tarball of ${g.wasm} has no ${g.sourceMember} — refusing to install`)
  }
  const bytes = readFileSync(from)
  rmSync(tmp, { recursive: true, force: true })
  return bytes
}

async function ensureOverrideArtifacts(lock: Lock): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  for (const g of lock.grammars) {
    if (!g.sourceUrl) continue
    if (g.sourceMember !== undefined) {
      const member = readSourceMember(g, await ensureSourceTarball(g))
      const digest = sha256(member)
      if (digest !== g.sha256) {
        fail(`member sha256 mismatch for ${g.wasm}: ${g.sourceMember} is ${digest.slice(0, 16)}…, lock pins ${g.sha256.slice(0, 16)}… — refusing (artifact identity changed)`)
      }
      out.set(g.wasm, member)
      continue
    }
    const cachePath = join(TARBALL_DIR, g.wasm)
    if (existsSync(cachePath) && !force) {
      const local = readFileSync(cachePath)
      if (sha256(local) === g.sha256) {
        out.set(g.wasm, local)
        console.log(`fetch-grammars: reusing verified override artifact (${g.wasm})`)
        continue
      }
      console.log(`fetch-grammars: cached override ${g.wasm} does not match the lock — re-downloading`)
    }
    console.log(`fetch-grammars: downloading ${g.sourceUrl}`)
    const res = await fetch(g.sourceUrl)
    if (!res.ok) fail(`override download failed for ${g.wasm}: HTTP ${res.status} ${res.statusText}`)
    const buf = Buffer.from(await res.arrayBuffer())
    const digest = sha256(buf)
    if (digest !== g.sha256) {
      fail(`override sha256 mismatch for ${g.wasm}: got ${digest.slice(0, 16)}…, lock pins ${g.sha256.slice(0, 16)}… — refusing (artifact identity changed)`)
    }
    writeFileSync(cachePath, buf)
    out.set(g.wasm, buf)
    console.log(`fetch-grammars: verified override sha256 ${digest.slice(0, 12)}… (${buf.byteLength} bytes)`)
  }
  return out
}

function walkFiles(dir: string, base = dir): Array<{ rel: string; sha256: string }> {
  const out: Array<{ rel: string; sha256: string }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(p, base))
    else if (entry.isFile()) {
      const rel = relative(base, p)
      if (rel === '.vendor-manifest.json') continue
      out.push({ rel, sha256: sha256(readFileSync(p)) })
    }
  }
  return out
}

function computeTreeDigest(files: Array<{ rel: string; sha256: string }>): string {
  return sha256(files.map(f => `${f.rel} ${f.sha256}`).sort().join('\n'))
}

function cacheInvalidReason(lock: Lock): string | null {
  if (!existsSync(VENDOR_MANIFEST)) return 'no extracted cache (vendor/grammars/extracted absent)'
  let manifest: VendorManifest
  try {
    manifest = JSON.parse(readFileSync(VENDOR_MANIFEST, 'utf8')) as VendorManifest
  } catch (e) {
    return `vendor manifest unparseable: ${String(e).slice(0, 80)}`
  }
  if (manifest.version !== lock.version) return `cache is ${manifest.version}, lock wants ${lock.version}`
  if (manifest.tarballSha512 !== lock.sha512) return 'cache tarballSha512 does not match the lock'
  for (const g of lock.grammars) {
    const p = join(EXTRACT_DIR, g.wasm)
    if (!existsSync(p)) return `grammar missing: ${g.wasm}`
    if (sha256(readFileSync(p)) !== g.sha256) return `grammar sha256 drifted: ${g.wasm}`
  }
  for (const lf of lock.licenseFiles ?? []) {
    if (!existsSync(join(EXTRACT_DIR, lf))) return `licence file missing: ${lf}`
  }
  const files = walkFiles(EXTRACT_DIR)
  if (files.length !== manifest.fileCount) {
    return `file count drifted: ${files.length} on disk vs ${manifest.fileCount} in the manifest`
  }
  if (computeTreeDigest(files) !== manifest.treeDigest) return 'treeDigest mismatch (extracted content drifted)'
  return null
}

function extractSelected(lock: Lock, tarballPath: string, overrides: Map<string, Buffer>): void {
  const tmpTar = `${EXTRACT_DIR}.tar-${process.pid}`
  const tmp = `${EXTRACT_DIR}.tmp-${process.pid}`
  rmSync(tmpTar, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmpTar, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  const tar = extractTarGz({ tarballPath, destDir: tmpTar, stripComponents: 1 })
  if (!tar.ok) {
    rmSync(tmpTar, { recursive: true, force: true })
    rmSync(tmp, { recursive: true, force: true })
    fail(`tar extraction failed: ${tar.message}`)
  }
  for (const g of lock.grammars) {
    let bytes: Buffer
    if (g.sourceUrl) {
      const held = overrides.get(g.wasm)
      if (!held) {
        rmSync(tmpTar, { recursive: true, force: true })
        rmSync(tmp, { recursive: true, force: true })
        fail(`override artifact for ${g.wasm} was not secured — refusing to install`)
      }
      bytes = held
    } else {
      const from = join(tmpTar, 'out', g.wasm)
      if (!existsSync(from)) {
        rmSync(tmpTar, { recursive: true, force: true })
        rmSync(tmp, { recursive: true, force: true })
        fail(`tarball has no out/${g.wasm} — refusing to install`)
      }
      bytes = readFileSync(from)
    }
    const digest = sha256(bytes)
    if (digest !== g.sha256) {
      rmSync(tmpTar, { recursive: true, force: true })
      rmSync(tmp, { recursive: true, force: true })
      fail(`per-file sha256 mismatch for ${g.wasm}: got ${digest.slice(0, 16)}…, lock pins ${g.sha256.slice(0, 16)}…`)
    }
    writeFileSync(join(tmp, g.wasm), bytes)
  }
  for (const lf of lock.licenseFiles ?? []) {
    const from = join(tmpTar, lf)
    if (!existsSync(from)) {
      rmSync(tmpTar, { recursive: true, force: true })
      rmSync(tmp, { recursive: true, force: true })
      fail(`tarball has no ${lf} — refusing to install`)
    }
    writeFileSync(join(tmp, lf), readFileSync(from))
  }
  rmSync(tmpTar, { recursive: true, force: true })
  const files = walkFiles(tmp)
  const manifest: VendorManifest = {
    name: lock.name,
    version: lock.version,
    tarballSha512: lock.sha512,
    fileCount: files.length,
    treeDigest: computeTreeDigest(files),
  }
  writeFileSync(join(tmp, '.vendor-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(EXTRACT_DIR, { recursive: true, force: true })
  renameSync(tmp, EXTRACT_DIR)
  console.log(
    `fetch-grammars: installed ${lock.grammars.length} grammar wasms → vendor/grammars/extracted (treeDigest ${manifest.treeDigest.slice(0, 12)}…)`,
  )
}

function prepackForTheBuild(lock: Lock): void {
  const fetched = lock.grammars.map(g => readFileSync(join(EXTRACT_DIR, g.wasm)))
  const vscode = existsSync(VSCODE_WASM_DIR) ? grammarWasmNames(VSCODE_WASM_DIR).map(name => readFileSync(join(VSCODE_WASM_DIR, name))) : []
  const result = prepackGrammars(PACKED_DIR, [...fetched, ...vscode])
  console.log(
    `fetch-grammars: ${fetched.length + vscode.length} grammars prepacked as zstd ${GRAMMAR_ZSTD_LEVEL} for the build in vendor/grammars/packed ` +
      `(${result.packed} packed now, ${result.kept} kept, ${result.dropped} dropped${vscode.length === 0 ? '; no node_modules/@vscode/tree-sitter-wasm, the build packs those grammars itself' : ''})`,
  )
}

async function main(): Promise<void> {
  const lock = readLock()
  const invalid = cacheInvalidReason(lock)

  if (checkOnly) {
    if (invalid === null) {
      console.log(`fetch-grammars --check: OK — ${lock.name} ${lock.version} cache valid against the lock`)
      process.exit(0)
    }
    console.error(`fetch-grammars --check: STALE — ${invalid}`)
    console.error('  remedy: bun run scripts/vendor/fetch-grammars.ts (downloads the pinned tarball, verifies sha512 + per-file sha256, installs)')
    process.exit(2)
  }

  if (invalid === null && !force) {
    console.log(`fetch-grammars: cache already valid for ${lock.name} ${lock.version} (--force re-fetches)`)
    prepackForTheBuild(lock)
    process.exit(0)
  }

  mkdirSync(TARBALL_DIR, { recursive: true })
  const tarballPath = join(TARBALL_DIR, lock.tarball)
  let bytes: Buffer | null = null
  if (existsSync(tarballPath) && !force) {
    const local = readFileSync(tarballPath)
    if (sha512(local) === lock.sha512) {
      bytes = local
      console.log(`fetch-grammars: reusing verified local tarball (${lock.tarball})`)
    } else {
      console.log('fetch-grammars: local tarball does not match the lock — re-downloading')
    }
  }
  if (!bytes) {
    console.log(`fetch-grammars: downloading ${lock.url}`)
    const res = await fetch(lock.url)
    if (!res.ok) fail(`download failed: HTTP ${res.status} ${res.statusText}`)
    const buf = Buffer.from(await res.arrayBuffer())
    const digest = sha512(buf)
    if (digest !== lock.sha512) {
      fail(`sha512 mismatch: got ${digest.slice(0, 24)}…, lock pins ${lock.sha512.slice(0, 24)}… — refusing (artifact identity changed)`)
    }
    writeFileSync(tarballPath, buf)
    bytes = buf
    console.log(`fetch-grammars: verified sha512 ${digest.slice(0, 12)}… (${buf.byteLength} bytes)`)
  }

  const overrides = await ensureOverrideArtifacts(lock)
  extractSelected(lock, tarballPath, overrides)

  const post = cacheInvalidReason(lock)
  if (post !== null) fail(`post-extraction validation failed: ${post}`)
  prepackForTheBuild(lock)
  console.log(`fetch-grammars: DONE — ${lock.grammars.length} grammars ready for the build (bun run build.ts)`)
}

void main()
