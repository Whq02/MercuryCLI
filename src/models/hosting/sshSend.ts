import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Writable } from 'node:stream'
import { shQuote } from './boxExecution.js'
import { sshArguments, type HostRunner, type SshTarget } from './ssh.js'

const SMALL_FILE_MAX_BYTES = 64 * 1024
const PRINTF_SLICE_BYTES = 16 * 1024
const LARGE_STREAM_HWM = 256 * 1024
const MKDIR_BATCH_SIZE = 100
const PROBE_TIMEOUT_MS = 300_000

const PRINTF_TABLE: readonly string[] = Array.from({ length: 256 }, (_, byte) => {
  if (byte === 0x25) return '%%'
  if (byte === 0x5c) return '\\\\'
  if (byte >= 0x20 && byte <= 0x7e && byte !== 0x27) return String.fromCharCode(byte)
  return '\\' + byte.toString(8).padStart(3, '0')
})

export interface SshSendProgress {
  transferredBytes: number
  totalBytes: number
  sentBytes: number
  skippedBytes: number
  bytesPerSecond: number
  elapsedMs: number
}

export interface SshSendChecksums {
  text: string
  sums: Map<string, string>
}

export interface SshSendOptions {
  target: SshTarget
  runner: HostRunner
  signal: AbortSignal
  localRoot: string
  remoteRoot: string
  files: string[]
  timeoutMs: number
  checksums?: SshSendChecksums
  onProgress?: (progress: SshSendProgress) => void
  onVerify?: () => void
  onRetry?: (files: string[]) => void
}

export interface SshSendResult {
  totalBytes: number
  sentBytes: number
  skippedBytes: number
  elapsedMs: number
  bytesPerSecond: number
  retriedFiles: string[]
}

interface LocalEntry {
  rel: string
  localPath: string
  size: number
}

interface ProgressTracker {
  startedAt: number
  totalBytes: number
  sentBytes: number
  skippedBytes: number
  transferredBytes: number
}

function validateRemotePath(remotePath: string): string {
  if (!remotePath.startsWith('/') || /[\0\r\n]/.test(remotePath)) {
    throw new Error('Invalid remote path for SSH transfer: ' + JSON.stringify(remotePath))
  }
  return remotePath.length > 1 ? remotePath.replace(/\/+$/, '') : remotePath
}

function validateRelativePath(rel: string): string {
  if (!rel || rel.startsWith('/') || /[\0\r\n\\]/.test(rel)) {
    throw new Error('Invalid relative path for SSH transfer: ' + JSON.stringify(rel))
  }
  const parts = rel.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new Error('Invalid relative path segment for SSH transfer: ' + JSON.stringify(rel))
    }
  }
  return parts.join('/')
}

function encodePrintfFormat(buffer: Uint8Array): string {
  let out = ''
  let literalStart = -1
  for (let i = 0; i < buffer.length; i++) {
    const byte = buffer[i]!
    const isPlain = byte >= 0x20 && byte <= 0x7e && byte !== 0x25 && byte !== 0x27 && byte !== 0x5c
    if (isPlain) {
      if (literalStart === -1) literalStart = i
      continue
    }
    if (literalStart !== -1) {
      out += Buffer.from(buffer.buffer, buffer.byteOffset + literalStart, i - literalStart).toString('ascii')
      literalStart = -1
    }
    out += PRINTF_TABLE[byte]!
  }
  if (literalStart !== -1) {
    out += Buffer.from(buffer.buffer, buffer.byteOffset + literalStart, buffer.length - literalStart).toString('ascii')
  }
  return out
}

function writeChunk(stream: Writable, chunk: Uint8Array | string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('Stopped'))
  if (stream.destroyed) return Promise.reject(Object.assign(new Error('Stream closed'), { code: 'ERR_STREAM_DESTROYED' }))
  if (stream.write(chunk)) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      stream.off('drain', onDrain)
      stream.off('close', onClose)
      stream.off('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onDrain = (): void => { cleanup(); resolve() }
    const onClose = (): void => { cleanup(); reject(Object.assign(new Error('Stream closed'), { code: 'ERR_STREAM_DESTROYED' })) }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onAbort = (): void => { cleanup(); reject(new Error('Stopped')) }
    stream.once('drain', onDrain)
    stream.once('close', onClose)
    stream.once('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function collectLocalBankFiles(localRoot: string): string[] {
  const results: string[] = []
  const walk = (dir: string, prefix: string): void => {
    const names = readdirSync(dir).sort()
    for (const name of names) {
      const full = join(dir, name)
      const rel = prefix ? prefix + '/' + name : name
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) throw new Error('A bank transfer cannot follow a symbolic link: ' + rel)
      if (stat.isDirectory()) walk(full, rel)
      else if (stat.isFile()) results.push(validateRelativePath(rel))
    }
  }
  walk(localRoot, '')
  return results
}

export async function sendSecretOverSsh(
  target: SshTarget,
  remotePath: string,
  secret: string,
  runner: HostRunner,
  signal: AbortSignal,
  timeoutMs = 30_000,
): Promise<void> {
  const cleanRemote = validateRemotePath(remotePath)
  const dir = posix.dirname(cleanRemote)
  const args = sshArguments(target)
  const script =
    'umask 077 && mkdir -p -- ' +
    shQuote(dir) +
    ' && chmod 700 -- ' +
    shQuote(dir) +
    ' && rm -f -- ' +
    shQuote(cleanRemote) +
    ' && cat > ' +
    shQuote(cleanRemote)
  await runner.run('ssh', ['-T', ...args, script], signal, timeoutMs, undefined, undefined, undefined, secret)
}

function buildLocalEntries(localRoot: string, files: string[]): LocalEntry[] {
  const seen = new Set<string>()
  const entries: LocalEntry[] = []
  for (const raw of files) {
    const rel = validateRelativePath(raw)
    if (seen.has(rel)) continue
    seen.add(rel)
    let parent = localRoot
    for (const part of rel.split('/')) {
      parent = join(parent, part)
      if (lstatSync(parent).isSymbolicLink()) throw new Error('A bank transfer cannot follow a symbolic link: ' + rel)
    }
    const stat = lstatSync(parent)
    if (!stat.isFile()) throw new Error('Not a regular bank file: ' + rel)
    entries.push({ rel, localPath: parent, size: stat.size })
  }
  return entries
}

async function probeRemoteSizes(
  args: string[],
  remoteRoot: string,
  entries: LocalEntry[],
  runner: HostRunner,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Map<string, number>> {
  const script = [
    'set -eu',
    'root=' + shQuote(remoteRoot),
    'mkdir -p -- "$root"',
    'while IFS= read -r rel; do',
    '  p="$root/$rel"',
    '  if [ -f "$p" ] && [ ! -L "$p" ]; then',
    '    sz=$(wc -c < "$p")',
    '    printf \'%s\\t%s\\n\' "$((sz + 0))" "$rel"',
    '  fi',
    'done',
  ].join('\n')
  const payload = entries.map(entry => entry.rel).join('\n') + (entries.length > 0 ? '\n' : '')
  const outputChars = Math.max(16_384, payload.length + entries.length * 32)
  const output = await runner.run('ssh', ['-T', ...args, script], signal, timeoutMs, undefined, undefined, outputChars, payload)
  const sizes = new Map<string, number>()
  for (const line of output.split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const size = Number(line.slice(0, tab))
    const rel = line.slice(tab + 1)
    if (Number.isInteger(size) && size >= 0) sizes.set(rel, size)
  }
  return sizes
}

async function verifyRemoteChecksums(
  args: string[],
  remoteRoot: string,
  checksums: SshSendChecksums,
  runner: HostRunner,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ ok: boolean; failed: string[]; output: string }> {
  const script = [
    'set -eu',
    'mkdir -p -- ' + shQuote(remoteRoot),
    'cat > ' + shQuote(remoteRoot + '/SHA256SUMS'),
    'cd -- ' + shQuote(remoteRoot),
    'rc=0',
    'LC_ALL=C sha256sum -c SHA256SUMS || rc=$?',
    'printf \'MERCURY_SHA256_EXIT %s\\n\' "$rc"',
  ].join('\n')
  const outputChars = Math.max(65_536, checksums.text.length * 2 + 8192)
  const output = await runner.run('ssh', ['-T', ...args, script], signal, timeoutMs, undefined, undefined, outputChars, checksums.text)
  const exitMatch = /^MERCURY_SHA256_EXIT (\d+)\r?$/m.exec(output)
  const rc = exitMatch ? Number(exitMatch[1]) : 1
  const failed: string[] = []
  const seen = new Set<string>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.+): FAILED(?: open or read)?$/.exec(line)
    if (!match) continue
    const rel = match[1]!
    if (checksums.sums.has(rel) && !seen.has(rel)) {
      seen.add(rel)
      failed.push(rel)
    }
  }
  return { ok: rc === 0 && failed.length === 0, failed, output }
}

export async function sendFilesOverSsh(options: SshSendOptions): Promise<SshSendResult> {
  const { target, runner, signal, localRoot, files, timeoutMs, checksums, onProgress, onVerify, onRetry } = options
  const remoteRoot = validateRemotePath(options.remoteRoot)
  const entries = buildLocalEntries(localRoot, files)
  const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  const args = sshArguments(target)
  const deadline = Date.now() + timeoutMs
  const remainingMs = (): number => {
    const left = deadline - Date.now()
    if (left <= 0) throw new Error('ssh timed out.')
    return left
  }

  const tracker: ProgressTracker = {
    startedAt: Date.now(),
    totalBytes,
    sentBytes: 0,
    skippedBytes: 0,
    transferredBytes: 0,
  }
  const emitProgress = (): void => {
    if (!onProgress) return
    const elapsedMs = Math.max(1, Date.now() - tracker.startedAt)
    onProgress({
      transferredBytes: Math.min(tracker.totalBytes, tracker.transferredBytes),
      totalBytes: tracker.totalBytes,
      sentBytes: tracker.sentBytes,
      skippedBytes: tracker.skippedBytes,
      bytesPerSecond: tracker.sentBytes * 1000 / elapsedMs,
      elapsedMs,
    })
  }

  const transferPass = async (passEntries: LocalEntry[], forceFull: Set<string>, countSkip: boolean): Promise<void> => {
    const probeEntries = passEntries.filter(entry => !forceFull.has(entry.rel) && checksums?.sums.has(entry.rel) === true)
    const remoteSizes = probeEntries.length > 0
      ? await probeRemoteSizes(args, remoteRoot, probeEntries, runner, signal, Math.min(remainingMs(), PROBE_TIMEOUT_MS))
      : new Map<string, number>()

    const small: LocalEntry[] = []
    const large: { entry: LocalEntry; offset: number }[] = []

    for (const entry of passEntries) {
      const remoteSize = remoteSizes.get(entry.rel)
      if (remoteSize === entry.size) {
        if (countSkip) {
          tracker.skippedBytes += entry.size
          tracker.transferredBytes += entry.size
        }
        continue
      }
      const resumeOffset = remoteSize !== undefined && remoteSize > 0 && remoteSize < entry.size ? remoteSize : 0
      if (resumeOffset > 0) {
        if (countSkip) {
          tracker.skippedBytes += resumeOffset
          tracker.transferredBytes += resumeOffset
        }
        large.push({ entry, offset: resumeOffset })
      } else if (entry.size <= SMALL_FILE_MAX_BYTES) {
        small.push(entry)
      } else {
        large.push({ entry, offset: 0 })
      }
    }
    emitProgress()

    if (small.length > 0) {
      const dirSet = new Set<string>([remoteRoot])
      for (const entry of small) dirSet.add(posix.dirname(remoteRoot + '/' + entry.rel))
      const dirs = [...dirSet].sort()
      await runner.run('ssh', ['-T', ...args, 'sh -eu'], signal, remainingMs(), undefined, undefined, undefined, async (stdin, feedSignal) => {
        for (let i = 0; i < dirs.length; i += MKDIR_BATCH_SIZE) {
          const batch = dirs.slice(i, i + MKDIR_BATCH_SIZE).map(shQuote).join(' ')
          await writeChunk(stdin, 'mkdir -p -- ' + batch + '\n', feedSignal)
        }
        for (const entry of small) {
          if (feedSignal.aborted) throw new Error('Stopped')
          const remotePath = remoteRoot + '/' + entry.rel
          const quoted = shQuote(remotePath)
          if (entry.size === 0) {
            await writeChunk(stdin, '{ [ ! -L ' + quoted + ' ] || rm -f -- ' + quoted + '; } && : > ' + quoted + '\n', feedSignal)
            continue
          }
          const data = readFileSync(entry.localPath)
          for (let offset = 0; offset < data.length; offset += PRINTF_SLICE_BYTES) {
            const slice = data.subarray(offset, Math.min(data.length, offset + PRINTF_SLICE_BYTES))
            const encoded = encodePrintfFormat(slice)
            const cmd = offset === 0
              ? '{ [ ! -L ' + quoted + ' ] || rm -f -- ' + quoted + "; } && printf -- '" + encoded + "' > " + quoted + '\n'
              : "printf -- '" + encoded + "' >> " + quoted + '\n'
            await writeChunk(stdin, cmd, feedSignal)
            tracker.sentBytes += slice.length
            tracker.transferredBytes += slice.length
            emitProgress()
          }
        }
      })
    }

    for (const item of large) {
      signal.throwIfAborted()
      const remotePath = remoteRoot + '/' + item.entry.rel
      const parentDir = posix.dirname(remotePath)
      const cmd = item.offset > 0
        ? 'mkdir -p -- ' + shQuote(parentDir) + ' && cat >> ' + shQuote(remotePath)
        : 'mkdir -p -- ' + shQuote(parentDir) + ' && rm -f -- ' + shQuote(remotePath) + ' && cat > ' + shQuote(remotePath)
      await runner.run('ssh', ['-T', ...args, cmd], signal, remainingMs(), undefined, undefined, undefined, async (stdin, feedSignal) => {
        const stream = createReadStream(item.entry.localPath, { start: item.offset, highWaterMark: LARGE_STREAM_HWM, signal: feedSignal })
        for await (const chunk of stream) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
          await writeChunk(stdin, buf, feedSignal)
          tracker.sentBytes += buf.length
          tracker.transferredBytes += buf.length
          emitProgress()
        }
      })
    }
  }

  let transferMs = 0
  const t0 = Date.now()
  await transferPass(entries, new Set(), true)
  transferMs += Math.max(1, Date.now() - t0)

  let retriedFiles: string[] = []
  if (checksums) {
    onVerify?.()
    const firstCheck = await verifyRemoteChecksums(args, remoteRoot, checksums, runner, signal, remainingMs())
    if (!firstCheck.ok) {
      if (firstCheck.failed.length === 0) {
        throw new Error('The files in ' + remoteRoot + ' on the machine could not be checked against SHA256SUMS: ' + firstCheck.output.trim().slice(-500))
      }
      retriedFiles = firstCheck.failed
      onRetry?.(retriedFiles)
      const byRel = new Map(entries.map(entry => [entry.rel, entry]))
      const retryEntries = retriedFiles.map(rel => byRel.get(rel)).filter((entry): entry is LocalEntry => entry !== undefined)
      const tRetry = Date.now()
      await transferPass(retryEntries, new Set(retriedFiles), false)
      transferMs += Math.max(1, Date.now() - tRetry)
      onVerify?.()
      const secondCheck = await verifyRemoteChecksums(args, remoteRoot, checksums, runner, signal, remainingMs())
      if (!secondCheck.ok) {
        throw new Error('Sent again and still not the bytes SHA256SUMS names: ' + (secondCheck.failed.length > 0 ? secondCheck.failed.join(', ') : secondCheck.output.trim().slice(-500)) + ' · check the bank on this computer (v in Bank)')
      }
    }
  }

  const bytesPerSecond = tracker.sentBytes > 0 ? tracker.sentBytes * 1000 / Math.max(1, transferMs) : 0
  return {
    totalBytes,
    sentBytes: tracker.sentBytes,
    skippedBytes: tracker.skippedBytes,
    elapsedMs: transferMs,
    bytesPerSecond,
    retriedFiles,
  }
}
