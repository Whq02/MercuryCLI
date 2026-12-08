import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, constants, copyFileSync, cpSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import { passedOver } from '../errors/passedOver.js'

export const BLOB_MIN_BYTES = 64 * 1024

export type BlobRoad = 'clone' | 'link'

export function blobStoreDir(): string {
  return join(getMercuryHome(), 'store', 'blobs', 'sha256')
}

const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

function ingestBlob(source: string, blob: string, readOnly: number): void {
  mkdirSync(dirname(blob), { recursive: true })
  const fresh = `${blob}.${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    copyFileSync(source, fresh, constants.COPYFILE_FICLONE)
    chmodSync(fresh, readOnly)
    renameSync(fresh, blob)
  } finally {
    rmSync(fresh, { force: true })
  }
}

function shareBlob(blob: string, dest: string, mode: number, roads: BlobRoad[]): BlobRoad | null {
  for (const road of [...roads]) {
    try {
      if (road === 'clone') {
        copyFileSync(blob, dest, constants.COPYFILE_FICLONE_FORCE)
        chmodSync(dest, mode)
      } else {
        if ((statSync(blob).mode & 0o777) !== (mode & 0o555)) return null
        linkSync(blob, dest)
      }
      return road
    } catch (error) {
      passedOver(error)
      rmSync(dest, { force: true })
      roads.splice(roads.indexOf(road), 1)
    }
  }
  return null
}

export function stageThroughBlobStore(payloadDir: string, staging: string, storeDir: string, roads: BlobRoad[]): Set<string> {
  const heavy: string[] = []
  cpSync(payloadDir, staging, {
    recursive: true,
    filter: source => {
      const entry = lstatSync(source)
      if (!entry.isFile() || entry.size < BLOB_MIN_BYTES) return true
      heavy.push(relative(payloadDir, source))
      return false
    },
  })
  const shared = new Set<string>()
  for (const rel of heavy) {
    const source = join(payloadDir, rel)
    const dest = join(staging, rel)
    const mode = statSync(source).mode & 0o777
    const hash = sha256Of(source)
    const blob = join(storeDir, hash.slice(0, 2), hash)
    let held = false
    try {
      held = lstatSync(blob, { throwIfNoEntry: false })?.isFile() === true
      if (!held && roads.length > 0) ingestBlob(source, blob, mode & 0o555)
    } catch (error) {
      passedOver(error)
    }
    const road = roads.length > 0 ? shareBlob(blob, dest, mode, roads) : null
    if (road !== null && (!held || sha256Of(dest) === hash)) {
      shared.add(hash)
      continue
    }
    rmSync(dest, { force: true })
    if (road !== null || !held) rmSync(blob, { force: true })
    copyFileSync(source, dest)
  }
  return shared
}

export function dropBlobStore(): void {
  try {
    rmSync(dirname(blobStoreDir()), { recursive: true, force: true })
  } catch (error) {
    passedOver(error)
  }
}

export function keepOnlyBlobs(storeDir: string, keep: ReadonlySet<string>): void {
  let shards: string[]
  try {
    shards = readdirSync(storeDir)
  } catch (error) {
    passedOver(error)
    return
  }
  for (const shard of shards) {
    const dir = join(storeDir, shard)
    try {
      for (const name of readdirSync(dir)) if (!keep.has(name)) rmSync(join(dir, name), { force: true })
      if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}
