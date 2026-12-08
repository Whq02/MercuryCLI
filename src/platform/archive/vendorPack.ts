import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { passedOver } from '../errors/passedOver.js'

export const VENDOR_PACK_MAGIC = 'MVPK'
const VENDOR_PACK_READY = '.vendor-pack'
export const VENDOR_PACK_LAUNCHER = 'launch.cjs'

export const vendorPackFile = (name: string): string => `${name}.pack`

interface VendorPackHeader {
  version: string
  rawBytes: number
  sha256: string
  bodyOffset: number
}

export interface VendorPackEntry {
  path: string
  mode: number
  bytes: Uint8Array
}

const CONTROL = /[\u0000-\u001f\u007f\\]/

function parseHeader(head: Buffer, packPath: string): VendorPackHeader {
  if (head.length < 8 || head.toString('latin1', 0, 4) !== VENDOR_PACK_MAGIC) throw new Error(`${packPath} is not a Mercury vendor pack`)
  const length = head.readUInt32LE(4)
  if (head.length < 8 + length) throw new Error(`${packPath} ends inside its header`)
  const header = JSON.parse(head.toString('utf8', 8, 8 + length)) as Partial<VendorPackHeader>
  if (typeof header.version !== 'string' || !Number.isSafeInteger(header.rawBytes) || (header.rawBytes ?? -1) < 4 || typeof header.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(header.sha256)) {
    throw new Error(`${packPath} carries a malformed header`)
  }
  return { version: header.version, rawBytes: header.rawBytes!, sha256: header.sha256, bodyOffset: 8 + length }
}

export function readVendorPackHeader(packPath: string): VendorPackHeader {
  const fd = openSync(packPath, 'r')
  try {
    const prefix = Buffer.alloc(8)
    readSync(fd, prefix, 0, 8, 0)
    const head = Buffer.alloc(8 + (prefix.toString('latin1', 0, 4) === VENDOR_PACK_MAGIC ? prefix.readUInt32LE(4) : 0))
    readSync(fd, head, 0, head.length, 0)
    return parseHeader(head, packPath)
  } finally {
    closeSync(fd)
  }
}

export function vendorPackKey(name: string, header: VendorPackHeader): string {
  return `${name}-${header.version}-${header.sha256.slice(0, 16)}`
}

function entryPathRefusal(path: unknown): string | null {
  if (typeof path !== 'string' || path === '') return 'an empty name'
  if (CONTROL.test(path)) return `a name with a control character or a backslash: ${JSON.stringify(path)}`
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return `an absolute name: ${JSON.stringify(path)}`
  if (path.split('/').some(part => part === '' || part === '.' || part === '..')) return `a name that leaves its folder: ${JSON.stringify(path)}`
  return null
}

function readVendorPack(packPath: string): { header: VendorPackHeader; entries: VendorPackEntry[] } {
  const raw = readFileSync(packPath)
  const header = parseHeader(raw, packPath)
  const body = raw.subarray(header.bodyOffset)
  if (createHash('sha256').update(body).digest('hex') !== header.sha256) throw new Error(`${packPath} does not match the sha256 its header records`)
  const tree = zstdDecompressSync(body, { maxOutputLength: header.rawBytes })
  if (tree.length !== header.rawBytes) throw new Error(`${packPath} unpacks to ${tree.length} bytes, not the ${header.rawBytes} its header records`)
  const indexLength = tree.readUInt32LE(0)
  const index = JSON.parse(tree.toString('utf8', 4, 4 + indexLength)) as unknown
  if (!Array.isArray(index)) throw new Error(`${packPath} carries no file index`)
  const seen = new Set<string>()
  const entries: VendorPackEntry[] = []
  let offset = 4 + indexLength
  for (const row of index) {
    const [path, size, mode] = Array.isArray(row) ? (row as unknown[]) : []
    const refusal = entryPathRefusal(path)
    if (refusal !== null) throw new Error(`${packPath} holds ${refusal}`)
    if (!Number.isSafeInteger(size) || (size as number) < 0 || !Number.isSafeInteger(mode)) throw new Error(`${packPath} gives ${JSON.stringify(path)} a malformed size or mode`)
    const identity = (path as string).normalize('NFC').toLowerCase()
    if (seen.has(identity)) throw new Error(`${packPath} holds ${JSON.stringify(path)} twice`)
    seen.add(identity)
    if (offset + (size as number) > tree.length) throw new Error(`${packPath} ends inside ${JSON.stringify(path)}`)
    entries.push({ path: path as string, mode: (mode as number) & 0o777, bytes: tree.subarray(offset, offset + (size as number)) })
    offset += size as number
  }
  if (offset !== tree.length) throw new Error(`${packPath} carries ${tree.length - offset} bytes its index does not name`)
  return { header, entries }
}

function publish(stage: string, target: string): void {
  try {
    renameSync(stage, target)
  } catch (error) {
    if (existsSync(join(target, VENDOR_PACK_READY)) || !existsSync(target)) throw error
    passedOver(error)
    const broken = `${target}.broken-${process.pid}-${randomBytes(4).toString('hex')}`
    renameSync(target, broken)
    rmSync(broken, { recursive: true, force: true })
    renameSync(stage, target)
  }
}

export function ensureUnpackedVendorPack(packPath: string, target: string): string {
  if (existsSync(join(target, VENDOR_PACK_READY))) return target
  const { header, entries } = readVendorPack(packPath)
  const stage = `${target}.stage-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    mkdirSync(stage, { recursive: true })
    const made = new Set<string>([stage])
    for (const entry of entries) {
      const file = join(stage, ...entry.path.split('/'))
      const folder = dirname(file)
      if (!made.has(folder)) {
        mkdirSync(folder, { recursive: true })
        made.add(folder)
      }
      writeFileSync(file, entry.bytes, { mode: entry.mode })
    }
    writeFileSync(join(stage, VENDOR_PACK_READY), `${header.sha256}\n`)
    publish(stage, target)
  } catch (error) {
    if (!existsSync(join(target, VENDOR_PACK_READY))) throw error
    passedOver(error)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  return target
}
