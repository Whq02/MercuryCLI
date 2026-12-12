import { normalize } from 'node:path'
import { LRUCache } from 'lru-cache'
import { isRemotePath } from '../remote-file-target/target.js'

export type FileState = {
  content: string
  timestamp: number
  offset: number | undefined
  limit: number | undefined
  isPartialView?: boolean
  lineAnchors?: true
  sqliteRowIdentity?: string
  unseenByModel?: true
}

export const READ_FILE_STATE_CACHE_SIZE = 100

type Snapshot = [string, LRUCache.Entry<FileState>][]

function cacheKey(path: string): string {
  return isRemotePath(path) ? path : normalize(path)
}

function shownToModel(held: FileState | undefined, read: FileState): boolean {
  return (
    held !== undefined &&
    held.unseenByModel !== true &&
    held.timestamp === read.timestamp &&
    held.offset === read.offset &&
    held.limit === read.limit &&
    held.isPartialView === read.isPartialView &&
    held.content === read.content
  )
}

export class FileStateCache {
  private readonly store: LRUCache<string, FileState>
  private readonly program: boolean

  private constructor(store: LRUCache<string, FileState>, program: boolean) {
    this.store = store
    this.program = program
  }

  static withLimits(maxEntries: number, maxSizeBytes: number): FileStateCache {
    return new FileStateCache(
      new LRUCache({
        max: maxEntries,
        maxSize: maxSizeBytes,
        sizeCalculation: state => Math.max(1, Buffer.byteLength(state.content, 'utf8')),
      }),
      false,
    )
  }

  forProgram(): FileStateCache {
    return this.program ? this : new FileStateCache(this.store, true)
  }

  get max(): number {
    return this.store.max
  }

  get maxSize(): number {
    return this.store.maxSize
  }

  get size(): number {
    return this.store.size
  }

  get calculatedSize(): number {
    return this.store.calculatedSize
  }

  get(path: string): FileState | undefined {
    return this.store.get(cacheKey(path))
  }

  set(path: string, state: FileState): this {
    const key = cacheKey(path)
    this.store.set(key, this.program && !shownToModel(this.store.peek(key), state) ? { ...state, unseenByModel: true } : state)
    return this
  }

  has(path: string): boolean {
    return this.store.has(cacheKey(path))
  }

  delete(path: string): boolean {
    return this.store.delete(cacheKey(path))
  }

  clear(): void {
    this.store.clear()
  }

  keys(): IterableIterator<string> {
    return this.store.keys()
  }

  entries(): IterableIterator<[string, FileState]> {
    return this.store.entries()
  }

  dump(): Snapshot {
    return this.store.dump()
  }

  load(entries: Snapshot): void {
    this.store.load(entries)
  }
}

export function createFileStateCacheWithSizeLimit(maxEntries: number, maxSizeBytes = 25 * 1024 * 1024): FileStateCache {
  return FileStateCache.withLimits(maxEntries, maxSizeBytes)
}

export function cacheKeys(cache: FileStateCache): string[] {
  return [...cache.keys()]
}

export function cloneFileStateCache(cache: FileStateCache): FileStateCache {
  const copy = FileStateCache.withLimits(cache.max, cache.maxSize)
  copy.load(cache.dump())
  return copy
}
