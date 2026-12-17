import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PinnedFile } from '../../src/platform/network/pinnedDownload.ts'
import { buildPlatformOf, RELEASE_TARGETS } from '../../src/platform/update-channel/releaseTarget.ts'
import { lockedPackage, platformPackagesFor, registryTarballUrl } from './platformPackages.ts'

export interface PinnedInput extends PinnedFile {
  lock: string
}

interface Download {
  url: string
  sha256: string
}

interface BashLock {
  tarball: Download & { file: string }
  patches: (Download & { file: string })[]
  linuxBuilder: { libc: { tarball: Download & { file: string } } }
  msys2: { repository: string; sources: string; packages: { file: string; bytes: number; sha256: string; source: { file: string; bytes: number; sha256: string } }[] }
}

type BrushPlatform = (Download & { archive: string }) | { crate: string; crateVersion: string; crateSha256: string }

interface AdapterLock {
  platforms: Record<string, Download & { archive: string; bytes: number }>
}

interface NodeLock {
  platforms: Record<string, Download & { archive: string }>
  libraries: Record<string, { platforms: Record<string, { urls: string[]; packageSha256: string }> }>
}

interface GrammarsLock {
  tarball: string
  url: string
  sha512: string
  grammars: { sourceUrl?: string; sourceSha512?: string; sha256: string; bytes: number }[]
}

export function brushCrateUrl(crate: string, version: string): string {
  return `https://static.crates.io/crates/${crate}/${crate}-${version}.crate`
}

const leafOf = (url: string): string => decodeURIComponent(new URL(url).pathname.split('/').pop()!)

const READERS: Record<string, (lock: never) => PinnedFile[]> = {
  'bash.lock.json': (lock: BashLock) => [
    lock.tarball,
    ...lock.patches,
    lock.linuxBuilder.libc.tarball,
    ...lock.msys2.packages.flatMap(entry => [
      { file: entry.file, url: `${lock.msys2.repository}/${entry.file}`, bytes: entry.bytes, sha256: entry.sha256 },
      { file: entry.source.file, url: `${lock.msys2.sources}/${entry.source.file}`, bytes: entry.source.bytes, sha256: entry.source.sha256 },
    ]),
  ],
  'brush.lock.json': (lock: { platforms: Record<string, BrushPlatform> }) =>
    Object.values(lock.platforms).map(entry =>
      'crate' in entry
        ? { file: `${entry.crate}-${entry.crateVersion}.crate`, url: brushCrateUrl(entry.crate, entry.crateVersion), sha256: entry.crateSha256 }
        : { file: entry.archive, url: entry.url, sha256: entry.sha256 },
    ),
  'dap-adapters.lock.json': (lock: Record<string, AdapterLock>) =>
    Object.values(lock).flatMap(adapter => Object.values(adapter.platforms).map(entry => ({ file: entry.archive, url: entry.url, bytes: entry.bytes, sha256: entry.sha256 }))),
  'debugpy.lock.json': (lock: Download & { wheel: string; sizeBytes: number }) => [{ file: lock.wheel, url: lock.url, bytes: lock.sizeBytes, sha256: lock.sha256 }],
  'document-libs.lock.json': (lock: { packages: (Download & { integrity: string; archiveBytes?: number })[] }) =>
    lock.packages.map(entry => ({ file: leafOf(entry.url), url: entry.url, sha256: entry.sha256, integrity: entry.integrity, ...(entry.archiveBytes === undefined ? {} : { bytes: entry.archiveBytes }) })),
  'embed-models.lock.json': (lock: { models: (Download & { file: string; bytes: number })[] }) => lock.models,
  'grammars.lock.json': (lock: GrammarsLock) => [
    { file: lock.tarball, url: lock.url, sha512: lock.sha512 },
    ...lock.grammars.flatMap(entry => {
      if (entry.sourceUrl === undefined) return []
      const file = leafOf(entry.sourceUrl)
      return [entry.sourceSha512 === undefined ? { file, url: entry.sourceUrl, bytes: entry.bytes, sha256: entry.sha256 } : { file, url: entry.sourceUrl, sha512: entry.sourceSha512 }]
    }),
  ],
  'js-debug.lock.json': (lock: { tarball: string; url: string; sha512: string }) => [{ file: lock.tarball, url: lock.url, sha512: lock.sha512 }],
  'json-query.lock.json': (lock: { archives: Record<string, Download & { integrity?: string }> }) =>
    Object.values(lock.archives).map(entry => ({ file: leafOf(entry.url), url: entry.url, sha256: entry.sha256, ...(entry.integrity === undefined ? {} : { integrity: entry.integrity }) })),
  'node.lock.json': (lock: NodeLock) => [
    ...Object.values(lock.platforms).map(entry => ({ file: entry.archive, url: entry.url, sha256: entry.sha256 })),
    ...Object.values(lock.libraries).flatMap(library => Object.values(library.platforms).map(entry => ({ file: leafOf(entry.urls[0]!), url: entry.urls, sha256: entry.packageSha256 }))),
  ],
  'pdfjs.lock.json': (lock: Download & { integrity: string }) => [{ file: leafOf(lock.url), url: lock.url, sha256: lock.sha256, integrity: lock.integrity }],
  'pyright.lock.json': (lock: { tarball: string; url: string; sha512: string; integrity: string }) => [{ file: lock.tarball, url: lock.url, sha512: lock.sha512, integrity: lock.integrity }],
  'python.lock.json': (lock: { platforms: Record<string, Download & { archive: string; sizeBytes: number }> }) =>
    Object.values(lock.platforms).map(entry => ({ file: entry.archive, url: entry.url, bytes: entry.sizeBytes, sha256: entry.sha256 })),
  'rope.lock.json': (lock: { wheels: (Download & { file: string })[]; gpl: Download & { file: string } }) => [...lock.wheels, lock.gpl],
  'whisper-models.lock.json': (lock: { models: (Download & { file: string; bytes: number })[] }) => lock.models,
}

function platformPackageInputs(root: string): PinnedInput[] {
  const lockText = readFileSync(join(root, 'bun.lock'), 'utf8')
  const names = new Set(RELEASE_TARGETS.flatMap(target => {
    const { platform, arch } = buildPlatformOf(target)
    return platformPackagesFor(platform, arch)
  }))
  return [...names].map(name => {
    const pkg = lockedPackage(lockText, name)
    if (pkg === null) throw new Error(`bun.lock pins no version for ${name}`)
    const url = registryTarballUrl(pkg)
    return { lock: 'bun.lock', file: leafOf(url), url, integrity: pkg.integrity }
  })
}

export function pinnedInputs(root: string): PinnedInput[] {
  const vendor = join(root, 'vendor')
  const locks = readdirSync(vendor).filter(name => name.endsWith('.lock.json')).sort()
  const unread = locks.filter(name => READERS[name] === undefined)
  if (unread.length > 0) throw new Error(`no reader in scripts/vendor/pinnedInputs.ts knows ${unread.join(', ')}: add one, so its pinned files reach the store`)
  return [
    ...locks.flatMap(name => READERS[name]!(JSON.parse(readFileSync(join(vendor, name), 'utf8')) as never).map(row => ({ lock: name, file: row.file, url: row.url, bytes: row.bytes, sha256: row.sha256, sha512: row.sha512, integrity: row.integrity }))),
    ...platformPackageInputs(root),
  ]
}
