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
  shownBefore?: FileState
}

export const READ_FILE_STATE_CACHE_SIZE = 100

type Snapshot = [string, LRUCache.Entry<FileState>][]

function cacheKey(path: string): string {
  return isRemotePath(path) ? path : normalize(path)
}

function shownState(held: FileState | undefined): FileState | undefined {
  return held?.unseenByModel === true ? held.shownBefore : held
}

function sameRead(shown: FileState | undefined, read: FileState): boolean {
  return (
    shown !== undefined &&
    shown.timestamp === read.timestamp &&
    shown.offset === read.offset &&
    shown.limit === read.limit &&
    shown.isPartialView === read.isPartialView &&
    shown.content === read.content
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
        sizeCalculation: state => Math.max(1, Buffer.byteLength(state.content, 'utf8') + Buffer.byteLength(state.shownBefore?.content ?? '', 'utf8')),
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

  shown(path: string): FileState | undefined {
    return shownState(this.store.get(cacheKey(path)))
  }

  shownEntries(): [string, FileState][] {
    return [...this.store.entries()].flatMap(([path, held]): [string, FileState][] => {
      const shown = shownState(held)
      return shown === undefined ? [] : [[path, shown]]
    })
  }

  set(path: string, state: FileState): this {
    const key = cacheKey(path)
    const shown = this.program ? shownState(this.store.peek(key)) : undefined
    this.store.set(key, !this.program || sameRead(shown, state) ? state : { ...state, unseenByModel: true, shownBefore: shown?.timestamp === state.timestamp ? shown : undefined })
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
