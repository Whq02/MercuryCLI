import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startTimeout, stopTimeout } from '../async/timers.js'

const PINNED_DOWNLOAD_DEADLINE_MS = 15 * 60_000

interface PinnedFile {
  file: string
  url: string
  bytes: number
  sha256: string
}

interface PinnedDownload {
  path: string
  bytes: number
  sha256: string
  ms: number
  reused: boolean
}

export async function downloadPinnedFile(
  row: PinnedFile,
  dir: string,
  opts: { fetchImpl?: typeof fetch; deadlineMs?: number; onProgress?: (receivedBytes: number, totalBytes: number) => void; force?: boolean } = {},
): Promise<PinnedDownload> {
  const started = Date.now()
  const path = join(dir, row.file)
  if (!opts.force && existsSync(path)) {
    const local = readFileSync(path)
    if (local.byteLength === row.bytes && createHash('sha256').update(local).digest('hex') === row.sha256) {
      return { path, bytes: row.bytes, sha256: row.sha256, ms: Date.now() - started, reused: true }
    }
  }
  mkdirSync(dir, { recursive: true })
  const part = `${path}.part`
  rmSync(part, { force: true })
  const fetchImpl = opts.fetchImpl ?? fetch
  const controller = new AbortController()
  const deadline = startTimeout(() => controller.abort(), opts.deadlineMs ?? PINNED_DOWNLOAD_DEADLINE_MS)
  deadline.unref?.()
  try {
    let res: Response
    try {
      res = await fetchImpl(row.url, { signal: controller.signal, redirect: 'follow' })
    } catch (error) {
      throw new Error(controller.signal.aborted ? `the download of ${row.file} passed its deadline` : `the download of ${row.file} could not start: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!res.ok || res.body === null) throw new Error(`the download of ${row.file} failed: HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`)
    const hash = createHash('sha256')
    let received = 0
    const out = createWriteStream(part)
    const done = new Promise<void>((resolveDone, rejectDone) => {
      out.on('error', rejectDone)
      out.on('close', () => resolveDone())
    })
    try {
      for await (const chunk of res.body) {
        received += chunk.byteLength
        if (received > row.bytes) throw new Error(`the download of ${row.file} grew past the ${row.bytes} bytes the lock pins — the file changed upstream`)
        hash.update(chunk)
        if (!out.write(chunk)) await new Promise<void>(r => out.once('drain', r))
        opts.onProgress?.(received, row.bytes)
      }
    } catch (error) {
      out.destroy()
      throw controller.signal.aborted ? new Error(`the download of ${row.file} passed its deadline at ${received} of ${row.bytes} bytes`) : error
    }
    out.end()
    await done
    const digest = hash.digest('hex')
    if (received !== row.bytes) throw new Error(`the download of ${row.file} ended at ${received} of ${row.bytes} bytes`)
    if (digest !== row.sha256) throw new Error(`the download of ${row.file} does not match the lock digest (expected ${row.sha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…) — refusing it`)
    rmSync(path, { force: true })
    renameSync(part, path)
    return { path, bytes: received, sha256: digest, ms: Date.now() - started, reused: false }
  } finally {
    stopTimeout(deadline)
    rmSync(part, { force: true })
  }
}
