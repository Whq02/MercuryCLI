import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PACKAGE_LICENCES, type PackageLicence } from './sourceAttributions.ts'

export const BUNDLED_PACKAGES_FILE = 'bundled-packages.json'

export type BuildMetafile = { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }
export type BundledPackage = { name: string; version: string; licence: string; homepage: string | null; dir: string; bundles: string[] }
export type LicenceText = { from: 'file'; file: string; text: string } | { from: 'hand'; entry: PackageLicence; text: string }

const LICENCE_FILE = /^(?:LICEN[CS]E|COPYING|COPYRIGHT)(?:[.-].*)?$/i
const NOTICE_FILE = /^NOTICE(?:\.(?:txt|md))?$/i

type PackageMeta = { name?: unknown; version?: unknown; license?: unknown; licenses?: unknown; homepage?: unknown; repository?: unknown }

function packageRootOf(root: string, input: string): { abs: string; dir: string } | null {
  const parts = resolve(root, input).split(/[\\/]/)
  const first = parts.indexOf('node_modules')
  const last = parts.lastIndexOf('node_modules')
  if (first === -1 || last + 1 >= parts.length) return null
  const end = last + (parts[last + 1]!.startsWith('@') ? 3 : 2)
  if (end > parts.length - 1) return null
  return { abs: parts.slice(0, end).join('/'), dir: parts.slice(first, end).join('/') }
}

function licenceIdOf(meta: PackageMeta): string {
  if (typeof meta.license === 'string') return meta.license
  const typed = (value: unknown): string | null => (value !== null && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string' ? (value as { type: string }).type : null)
  if (typed(meta.license) !== null) return typed(meta.license)!
  if (Array.isArray(meta.licenses)) return meta.licenses.map(entry => (typeof entry === 'string' ? entry : (typed(entry) ?? 'UNKNOWN'))).join(' OR ')
  return 'UNKNOWN'
}

function homepageOf(meta: PackageMeta): string | null {
  if (typeof meta.homepage === 'string') return meta.homepage
  if (typeof meta.repository === 'string') return meta.repository
  const url = (meta.repository as { url?: unknown } | undefined)?.url
  return typeof url === 'string' ? url : null
}

export function shippedModulesOf(metafile: BuildMetafile): string[] {
  const modules = new Set<string>()
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, use] of Object.entries(output.inputs)) {
      if (use.bytesInOutput > 0) modules.add(input)
    }
  }
  return [...modules].sort()
}

export function bundledPackages(root: string, builds: ReadonlyArray<{ bundle: string; modules: readonly string[] }>): BundledPackage[] {
  const found = new Map<string, BundledPackage>()
  for (const { bundle, modules } of builds) {
    for (const input of modules) {
      const at = packageRootOf(root, input)
      if (at === null) continue
      const meta = JSON.parse(readFileSync(join(at.abs, 'package.json'), 'utf8')) as PackageMeta
      if (typeof meta.name !== 'string' || typeof meta.version !== 'string') throw new Error(`${at.dir}/package.json names no package and version, yet ${bundle} carries ${input} from it`)
      const key = `${meta.name}@${meta.version}`
      const known = found.get(key)
      if (known === undefined) {
        found.set(key, { name: meta.name, version: meta.version, licence: licenceIdOf(meta), homepage: homepageOf(meta), dir: at.dir, bundles: [bundle] })
        continue
      }
      if (!known.bundles.includes(bundle)) known.bundles.push(bundle)
      if (at.dir < known.dir) known.dir = at.dir
    }
  }
  return [...found.values()]
    .map(pkg => ({ ...pkg, bundles: [...pkg.bundles].sort() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0))
}

export function normalizeLicenceText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/`{3}/g, '` ` `').trimEnd()
}

export function licenceFileOf(root: string, pkg: Pick<BundledPackage, 'dir'>): string | null {
  const dir = resolve(root, pkg.dir)
  if (!existsSync(dir)) return null
  return readdirSync(dir).filter(name => LICENCE_FILE.test(name) && statSync(join(dir, name)).isFile()).sort()[0] ?? null
}

export function noticeFilesOf(root: string, pkg: Pick<BundledPackage, 'dir'>): Array<{ file: string; text: string }> {
  const dir = resolve(root, pkg.dir)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => NOTICE_FILE.test(name) && statSync(join(dir, name)).isFile())
    .sort()
    .map(file => ({ file, text: readFileSync(join(dir, file), 'utf8') }))
}

export function handLicenceOf(pkg: Pick<BundledPackage, 'name' | 'version'>): PackageLicence | null {
  return PACKAGE_LICENCES.find(entry => entry.name === pkg.name && entry.version === pkg.version) ?? null
}

export function licenceTextOf(root: string, pkg: BundledPackage): LicenceText | null {
  const file = licenceFileOf(root, pkg)
  if (file !== null) return { from: 'file', file, text: readFileSync(join(resolve(root, pkg.dir), file), 'utf8') }
  const entry = handLicenceOf(pkg)
  return entry === null ? null : { from: 'hand', entry, text: entry.text }
}

export type BundledInventory = { builds: string[]; packages: BundledPackage[] }

export function bundledInventoryText(builds: readonly string[], packages: readonly BundledPackage[]): string {
  return `${JSON.stringify({ builds: [...builds].sort(), packages }, null, 1)}\n`
}

export function readBundledPackages(outDir: string): BundledInventory {
  const path = join(outDir, BUNDLED_PACKAGES_FILE)
  if (!existsSync(path)) throw new Error(`${path} is missing: bun run build.ts writes it from the module list of the bundles it builds, so build first`)
  return JSON.parse(readFileSync(path, 'utf8')) as BundledInventory
}
