import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { startTimeout, stopTimeout } from '../async/timers.js'

const PINNED_DOWNLOAD_DEADLINE_MS = 15 * 60_000

export const PINNED_STORE_URL = 'https://github.com/Whq02/mercury-build-inputs/releases/download/inputs'

export interface PinnedFile {
  file: string
  url: string | readonly string[]
  bytes?: number
  sha256?: string
  sha512?: string
  integrity?: string
}

export interface PinnedDownload {
  path: string
  bytes: number
  sha256: string
  ms: number
  from: 'disk' | 'store' | 'origin'
  missed: string[]
}

interface PinnedDownloadOptions {
  deadlineMs?: number
  onProgress?: (receivedBytes: number, totalBytes: number) => void
  force?: boolean
}

type PinnedAlgorithm = 'sha256' | 'sha384' | 'sha512'

interface PinnedDigest {
  algorithm: PinnedAlgorithm
  hex: string
}

const HEX_DIGITS: Record<PinnedAlgorithm, number> = { sha256: 64, sha384: 96, sha512: 128 }

function pinnedDigests(row: PinnedFile): PinnedDigest[] {
  const digests: PinnedDigest[] = []
  if (row.sha256 !== undefined) digests.push({ algorithm: 'sha256', hex: row.sha256 })
  if (row.sha512 !== undefined) digests.push({ algorithm: 'sha512', hex: row.sha512 })
  for (const part of row.integrity?.trim().split(/\s+/) ?? []) {
    const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(part)
    if (match === null) throw new Error(`${row.file} is pinned by an integrity that is not sha256-, sha384- or sha512- base64: ${part.slice(0, 24)}…`)
    digests.push({ algorithm: match[1] as PinnedAlgorithm, hex: Buffer.from(match[2]!, 'base64').toString('hex') })
  }
  if (digests.length === 0) throw new Error(`${row.file} is pinned by no digest: it needs a sha256, a sha512 or an integrity`)
  for (const digest of digests) {
    if (digest.hex.length !== HEX_DIGITS[digest.algorithm] || !/^[0-9a-f]+$/.test(digest.hex)) throw new Error(`${row.file} is pinned by a ${digest.algorithm} that is not ${HEX_DIGITS[digest.algorithm]} lowercase hex digits`)
  }
  return digests
}

export function pinnedStoreName(row: PinnedFile): string {
  const digests = pinnedDigests(row)
  const key = digests.find(digest => digest.algorithm === 'sha256') ?? digests.find(digest => digest.algorithm === 'sha512') ?? digests[0]!
  return `${key.algorithm}-${key.hex}`
}

interface PinnedMeasure {
  bytes: () => number
  update: (chunk: Uint8Array) => void
  overgrown: () => boolean
  finish: () => { sha256: string; mismatch: string | null }
}

function pinnedMeasure(row: PinnedFile, digests: PinnedDigest[]): PinnedMeasure {
  const hashes = new Map<PinnedAlgorithm, Hash>([['sha256', createHash('sha256')]])
  for (const digest of digests) if (!hashes.has(digest.algorithm)) hashes.set(digest.algorithm, createHash(digest.algorithm))
  let bytes = 0
  return {
    bytes: () => bytes,
    update: chunk => {
      bytes += chunk.byteLength
      for (const hash of hashes.values()) hash.update(chunk)
    },
    overgrown: () => row.bytes !== undefined && bytes > row.bytes,
    finish: () => {
      const got = new Map([...hashes].map(([algorithm, hash]) => [algorithm, hash.digest('hex')]))
      const sha256 = got.get('sha256')!
      if (row.bytes !== undefined && bytes !== row.bytes) return { sha256, mismatch: `${bytes} bytes, the pin says ${row.bytes}` }
      const wrong = digests.find(digest => got.get(digest.algorithm) !== digest.hex)
      return { sha256, mismatch: wrong === undefined ? null : `${wrong.algorithm} ${got.get(wrong.algorithm)!.slice(0, 16)}…, the pin says ${wrong.hex.slice(0, 16)}…` }
    },
  }
}

async function standingFile(path: string, row: PinnedFile, digests: PinnedDigest[]): Promise<{ bytes: number; sha256: string } | null> {
  if (!existsSync(path)) return null
  if (row.bytes !== undefined && statSync(path).size !== row.bytes) return null
  const measure = pinnedMeasure(row, digests)
  for await (const chunk of createReadStream(path)) measure.update(chunk as Buffer)
  const { sha256, mismatch } = measure.finish()
  return mismatch === null ? { bytes: measure.bytes(), sha256 } : null
}

async function fetchInto(url: string, part: string, row: PinnedFile, digests: PinnedDigest[], opts: PinnedDownloadOptions): Promise<{ bytes: number; sha256: string } | string> {
  const controller = new AbortController()
  const deadline = startTimeout(() => controller.abort(), opts.deadlineMs ?? PINNED_DOWNLOAD_DEADLINE_MS)
  deadline.unref?.()
  const measure = pinnedMeasure(row, digests)
  try {
    let res: Response
    try {
      res = await fetch(url, { signal: controller.signal, redirect: 'follow' })
    } catch (error) {
      return controller.signal.aborted ? 'no answer before the deadline' : `no answer: ${error instanceof Error ? error.message : String(error)}`
    }
    if (!res.ok || res.body === null) {
      await res.body?.cancel()
      return `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`
    }
    try {
      await pipeline(
        res.body,
        async function* (source: AsyncIterable<Uint8Array>) {
          for await (const chunk of source) {
            measure.update(chunk)
            if (measure.overgrown()) throw new Error(`it grew past the ${row.bytes} bytes the pin says`)
            opts.onProgress?.(measure.bytes(), row.bytes ?? 0)
            yield chunk
          }
        },
        createWriteStream(part),
      )
    } catch (error) {
      return controller.signal.aborted ? `the deadline passed at ${measure.bytes()} bytes` : `broke off at ${measure.bytes()} bytes: ${error instanceof Error ? error.message : String(error)}`
    }
    const { sha256, mismatch } = measure.finish()
    return mismatch === null ? { bytes: measure.bytes(), sha256 } : `does not match the pin: ${mismatch}`
  } finally {
    stopTimeout(deadline)
  }
}

export async function downloadPinnedFile(row: PinnedFile, dir: string, opts: PinnedDownloadOptions = {}): Promise<PinnedDownload> {
  const started = Date.now()
  const digests = pinnedDigests(row)
  const path = join(dir, row.file)
  if (!opts.force) {
    const standing = await standingFile(path, row, digests)
    if (standing !== null) return { path, ...standing, ms: Date.now() - started, from: 'disk', missed: [] }
  }
  mkdirSync(dirname(path), { recursive: true })
  const part = `${path}.part`
  const sources = [
    { from: 'store' as const, url: `${PINNED_STORE_URL}/${pinnedStoreName(row)}` },
    ...(typeof row.url === 'string' ? [row.url] : row.url).map(url => ({ from: 'origin' as const, url })),
  ]
  const missed: string[] = []
  try {
    for (const source of sources) {
      rmSync(part, { force: true })
      const got = await fetchInto(source.url, part, row, digests, opts)
      if (typeof got === 'string') {
        missed.push(`${source.from === 'store' ? 'store' : source.url}: ${got}`)
        continue
      }
      rmSync(path, { force: true })
      renameSync(part, path)
      return { path, ...got, ms: Date.now() - started, from: source.from, missed }
    }
  } finally {
    rmSync(part, { force: true })
  }
  throw new Error(`no source gave ${row.file} as its pin says — ${missed.join('; ')}`)
}

export function pinnedDownloadWords(got: PinnedDownload): string {
  if (got.from === 'disk') return 'on disk'
  if (got.from === 'store') return 'from the store'
  return `from the original address (${got.missed.join('; ')})`
}
