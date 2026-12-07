import { isAbsolute, normalize } from 'node:path'
import { crc32 } from 'node:zlib'
import { logForDebugging } from '../logs/debugLog.js'
import { containsPathTraversal } from '../files/path.js'

const MAX_FILES = 100_000
const MAX_COMPRESSION_RATIO = 50
const STORED = 0
const MIB = 1024 * 1024

const EOCD_SIGNATURE = 0x06054b50
const EOCD64_SIGNATURE = 0x06064b50
const EOCD64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const EOCD_MIN_LEN = 22
const MAX_ZIP_COMMENT_LEN = 65_535

interface ZipLimits {
  maxEntryBytes: number
  maxTotalBytes: number
}

type ZipRun = {
  count: number
  sum: number
  readonly archiveBytes: number
}

function entryFailure(run: ZipRun, name: string, size: number, limits: ZipLimits): string | undefined {
  run.count += 1
  let reason: string | undefined
  if (run.count > MAX_FILES) {
    reason = `Zip contains too many files (${run.count} > 100000)`
  }
  if (containsPathTraversal(name) || isAbsolute(normalize(name))) {
    reason = `Zip entry has an unsafe path: ${name} (path traversal and absolute paths are not allowed)`
  }
  if (size > limits.maxEntryBytes) {
    reason = `Zip entry ${name} is too large (${Math.round(size / MIB)}MB > ${Math.round(limits.maxEntryBytes / MIB)}MB)`
  }
  run.sum += size
  if (run.sum > limits.maxTotalBytes) {
    reason = `Zip uncompressed total is too large (${Math.round(run.sum / MIB)}MB > ${Math.round(limits.maxTotalBytes / MIB)}MB)`
  }
  if (run.archiveBytes > 0 && run.sum / run.archiveBytes > MAX_COMPRESSION_RATIO) {
    reason = `Zip compression ratio is suspicious (${(run.sum / run.archiveBytes).toFixed(1)}:1 > ${MAX_COMPRESSION_RATIO}:1); this may be a zip bomb`
  }
  return reason
}

export async function unzipFile(zipData: Buffer, limits: ZipLimits = { maxEntryBytes: 512 * MIB, maxTotalBytes: 1024 * MIB }): Promise<Record<string, Uint8Array>> {
  const { unzipSync } = await import('fflate')
  const run: ZipRun = { count: 0, sum: 0, archiveBytes: zipData.byteLength }
  const checksums = [...centralHeaders(zipData)].map(([view, at]) => view.getUint32(at + 16, true))
  const declared = new Map<string, { bytes: number; checksum: number | undefined }>()
  const unzipped = unzipSync(zipData, {
    filter(file) {
      if (file.compression === STORED && file.size !== file.originalSize) {
        throw new Error(`Zip entry ${file.name} is stored uncompressed, yet its header gives ${file.size} bytes in the archive and ${file.originalSize} unpacked`)
      }
      const reason = entryFailure(run, file.name, file.originalSize, limits)
      if (reason !== undefined) throw new Error(reason)
      declared.set(file.name, { bytes: file.originalSize, checksum: checksums[run.count - 1] })
      return true
    },
  })
  for (const [name, bytes] of Object.entries(unzipped)) {
    const header = declared.get(name)
    if (bytes.byteLength !== header?.bytes) throw new Error(`Zip entry ${name} unpacked to ${bytes.byteLength} bytes, not the ${header?.bytes} its header gives`)
    if (crc32(bytes) !== header.checksum) throw new Error(`Zip entry ${name} does not match its CRC-32: the archive is damaged, or the entry holds more than its header gives`)
  }
  logForDebugging(`unzipped ${run.count} files (${Math.round(run.sum / 1024)}KB uncompressed)`)
  return unzipped
}

function* centralHeaders(data: Uint8Array): Generator<[view: DataView, at: number]> {
  if (data.byteLength < EOCD_MIN_LEN) return
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const minPos = Math.max(0, data.byteLength - EOCD_MIN_LEN - MAX_ZIP_COMMENT_LEN)
  let eocdOffset = -1
  for (let pos = data.byteLength - EOCD_MIN_LEN; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      eocdOffset = pos
      break
    }
  }
  if (eocdOffset === -1) return

  let entryCount = view.getUint16(eocdOffset + 10, true)
  let offset = view.getUint32(eocdOffset + 16, true)
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === EOCD64_LOCATOR_SIGNATURE) {
    const eocd64 = view.getUint32(eocdOffset - 12, true)
    if (eocd64 + 56 <= data.byteLength && view.getUint32(eocd64, true) === EOCD64_SIGNATURE) {
      entryCount = view.getUint32(eocd64 + 32, true)
      offset = view.getUint32(eocd64 + 48, true)
    }
  }

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > data.byteLength) return
    if (view.getUint32(offset, true) !== CENTRAL_DIR_SIGNATURE) return
    yield [view, offset]
    offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true)
  }
}

export function parseZipModes(data: Uint8Array): Record<string, number> {
  const modes: Record<string, number> = {}
  const decoder = new TextDecoder('utf-8')

  for (const [view, offset] of centralHeaders(data)) {
    const versionMadeBy = view.getUint16(offset + 4, true)
    const fileNameLen = view.getUint16(offset + 28, true)
    const externalAttrs = view.getUint32(offset + 38, true)
    const nameStart = offset + 46
    const nameEnd = nameStart + fileNameLen
    if (nameEnd > data.byteLength) break

    const creator = versionMadeBy >>> 8
    const mode = externalAttrs >>> 16
    if (creator === 3 && mode !== 0) {
      modes[decoder.decode(data.subarray(nameStart, nameEnd))] = mode
    }
  }

  return modes
}
