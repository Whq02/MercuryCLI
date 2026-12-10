import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { constants, zstdCompressSync } from 'node:zlib'
import { VENDOR_PACK_LAUNCHER, VENDOR_PACK_MAGIC, vendorPackFile, type VendorPackEntry } from '../../src/platform/archive/vendorPack.ts'
import { shippedModulesOf, type BuildMetafile } from '../distribution/bundledPackages.ts'

const PACK_LEVEL = 12
const KEPT_PLAIN = /(?:^|\/)(?:LICEN[CS]E|COPYING|NOTICE|ThirdPartyNotices)[^/]*$|^\.vendor-manifest\.json$/i

export function encodeVendorPack(version: string, entries: VendorPackEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const index = Buffer.from(JSON.stringify(sorted.map(entry => [entry.path, entry.bytes.length, entry.mode & 0o777])))
  const indexLength = Buffer.alloc(4)
  indexLength.writeUInt32LE(index.length)
  const tree = Buffer.concat([indexLength, index, ...sorted.map(entry => entry.bytes)])
  const body = zstdCompressSync(tree, { params: { [constants.ZSTD_c_compressionLevel]: PACK_LEVEL, [constants.ZSTD_c_checksumFlag]: 1 } })
  const header = Buffer.from(JSON.stringify({ version, rawBytes: tree.length, sha256: createHash('sha256').update(body).digest('hex') }))
  const headerLength = Buffer.alloc(4)
  headerLength.writeUInt32LE(header.length)
  return Buffer.concat([Buffer.from(VENDOR_PACK_MAGIC, 'latin1'), headerLength, header, body])
}

function treeEntries(dir: string, base = ''): VendorPackEntry[] {
  const out: VendorPackEntry[] = []
  for (const name of readdirSync(dir)) {
    const path = base === '' ? name : `${base}/${name}`
    const entry = lstatSync(join(dir, name))
    if (entry.isDirectory()) out.push(...treeEntries(join(dir, name), path))
    else if (entry.isFile()) out.push({ path, mode: entry.mode & 0o777, bytes: readFileSync(join(dir, name)) })
    else throw new Error(`${join(dir, name)} is neither a file nor a folder, and a vendor pack holds only those`)
  }
  return out
}

async function buildLauncher(): Promise<{ text: string; modules: string[] }> {
  const built = await Bun.build({ entrypoints: [fileURLToPath(new URL('./packedServerLaunch.ts', import.meta.url))], target: 'node', format: 'cjs', minify: true, metafile: true })
  if (!built.success || built.outputs.length !== 1) throw new Error(`the vendor pack launcher did not build: ${built.logs.map(String).join('; ')}`)
  return { text: await built.outputs[0]!.text(), modules: shippedModulesOf(built.metafile as BuildMetafile) }
}

export async function packVendorTree(dir: string, name: string, opts: { launcher?: boolean } = {}): Promise<{ files: number; rawBytes: number; packedBytes: number; launcherModules: string[] }> {
  const entries = treeEntries(dir)
  const version = (JSON.parse(readFileSync(join(dir, '.vendor-manifest.json'), 'utf8')) as { version: string }).version
  const pack = encodeVendorPack(version, entries)
  const launcher = opts.launcher === true ? await buildLauncher() : null
  for (const top of readdirSync(dir)) rmSync(join(dir, top), { recursive: true, force: true })
  for (const entry of entries) {
    if (!KEPT_PLAIN.test(entry.path)) continue
    const file = join(dir, ...entry.path.split('/'))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, entry.bytes, { mode: entry.mode })
  }
  writeFileSync(join(dir, vendorPackFile(name)), pack)
  if (launcher !== null) writeFileSync(join(dir, VENDOR_PACK_LAUNCHER), launcher.text)
  return { files: entries.length, rawBytes: entries.reduce((sum, entry) => sum + entry.bytes.length, 0), packedBytes: pack.length, launcherModules: launcher?.modules ?? [] }
}
