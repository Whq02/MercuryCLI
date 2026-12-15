import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import type { voice } from '../../platform/native/bindings.js'
import { loadNativePack, NATIVE_PACK_DIR_FLAG, resolveNativePack } from '../../platform/native/loader.js'
import { nativeCheckoutRoot } from '../../platform/native/pack.js'
import { encodeWav, pcmDurationMs, pcmIsSilent, pcmSamples, VOICE_SAMPLE_RATE } from './wav.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { killSignalForChild } from '../../platform/host-os/processes.js'
import { executableSuffixes } from '../../platform/host-os/programs.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

export const CAPTURE_BOUND_MS = 5 * 60_000

const NO_BACKEND_RECEIPT =
  'no microphone backend — the voice pack is absent on this install; run `bun run setup` (needs cargo) or put sox/ffmpeg on PATH'

function recorderInstallHint(platform: string = process.platform): string {
  if (platform === 'darwin') return 'brew install ffmpeg'
  if (platform === 'win32') return 'winget install ffmpeg'
  return 'apt install ffmpeg, or your package manager'
}

const NO_BACKEND_RECEIPT_RELEASE =
  'no microphone backend — this install carries no voice pack; put ffmpeg or sox on PATH'

function noBackendReceipt(checkoutRoot: string | null = nativeCheckoutRoot(), platform: string = process.platform): string {
  return checkoutRoot !== null ? NO_BACKEND_RECEIPT : `${NO_BACKEND_RECEIPT_RELEASE} (${recorderInstallHint(platform)})`
}

export type CaptureBackendKind = 'vendored' | 'sox' | 'arecord' | 'ffmpeg'

const CAPTURE_BACKEND_KINDS: readonly CaptureBackendKind[] = ['vendored', 'sox', 'arecord', 'ffmpeg']

export type CaptureBackendResolution =
  | { state: 'ok'; kind: CaptureBackendKind; detail: string; pinned: boolean }
  | { state: 'none'; note: string; tried: string[] }

function findOnPath(name: string, env: NodeJS.ProcessEnv = hostEnv()): string | null {
  const dirs = (env.PATH ?? '').split(delimiter).filter(d => d !== '')
  const suffixes = executableSuffixes(['.exe', '.cmd', '.bat', ''])
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = join(dir, name + suffix)
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch (error) {
        passedOver(error)
      }
    }
  }
  return null
}

function vendoredResolution(): CaptureBackendResolution {
  const pack = resolveNativePack('voice')
  if (pack.state === 'ok') {
    return { state: 'ok', kind: 'vendored', detail: `vendored pack ${pack.record.version} ${pack.manifest.platform} (${pack.source === 'workspace' ? 'the checkout' : pack.source === 'override' ? NATIVE_PACK_DIR_FLAG : 'beside the bundle'})`, pinned: false }
  }
  return { state: 'none', note: pack.note, tried: ['vendored'] }
}

function pathToolResolution(kind: 'sox' | 'arecord' | 'ffmpeg', env: NodeJS.ProcessEnv): CaptureBackendResolution {
  if (kind === 'arecord' && process.platform !== 'linux') {
    return { state: 'none', note: 'arecord captures through ALSA — Linux only', tried: [kind] }
  }
  const found = findOnPath(kind, env)
  if (found === null) return { state: 'none', note: `${kind} is not on PATH`, tried: [kind] }
  return { state: 'ok', kind, detail: `${kind} on PATH (${found})`, pinned: false }
}

export function resolveCaptureBackend(env: NodeJS.ProcessEnv = hostEnv()): CaptureBackendResolution {
  const pin = (flagEnv('MERCURY_VOICE_BACKEND') ?? '').trim().toLowerCase()
  if (pin !== '') {
    if (!isOneOf(CAPTURE_BACKEND_KINDS, pin)) {
      return { state: 'none', note: `MERCURY_VOICE_BACKEND=${pin} is not one of ${CAPTURE_BACKEND_KINDS.join(' · ')}`, tried: [pin] }
    }
    const kind = pin
    const resolved = kind === 'vendored' ? vendoredResolution() : pathToolResolution(kind, env)
    if (resolved.state === 'ok') return { ...resolved, pinned: true }
    return { state: 'none', note: `MERCURY_VOICE_BACKEND=${kind} — ${resolved.note}`, tried: [kind] }
  }
  const tried: string[] = []
  const notes: string[] = []
  for (const kind of ['vendored', 'sox', 'arecord', 'ffmpeg'] as const) {
    const resolved = kind === 'vendored' ? vendoredResolution() : pathToolResolution(kind, env)
    if (resolved.state === 'ok') return resolved
    tried.push(kind)
    notes.push(`${kind}: ${resolved.note}`)
  }
  return { state: 'none', note: `${noBackendReceipt()} (${notes.join('; ')})`, tried }
}

class CaptureError extends Error {
  readonly kind: CaptureBackendKind | 'none'
  constructor(kind: CaptureBackendKind | 'none', message: string) {
    super(message)
    this.name = 'CaptureError'
    this.kind = kind
  }
}

interface CaptureResult {
  wav: Buffer
  durationMs: number
  silent: boolean
  autoStopped: boolean
  backend: CaptureBackendKind
  streamErrors: CaptureStreamErrors
}

type AbsentAsNull<T> = { [K in keyof T]-?: undefined extends T[K] ? Exclude<T[K], undefined> | null : T[K] }
export type CaptureStreamErrors = AbsentAsNull<voice.CaptureErrors>

const NO_STREAM_ERRORS: CaptureStreamErrors = { transient: 0, lastTransient: null, fatal: null }

export interface CaptureHandle {
  readonly backend: CaptureBackendKind
  readonly startedAt: number
  stop(): Promise<CaptureResult>
  cancel(): void
  readonly settled: boolean
  streamErrors(): CaptureStreamErrors
}

type PcmSink = (pcm: Buffer) => void

interface StartCaptureOptions {
  env?: NodeJS.ProcessEnv
  backend?: CaptureBackendResolution
  onAutoStop?: () => void
  onPcm?: PcmSink
}

interface RawCapture {
  stop(): Promise<Buffer>
  cancel(): void
  streamErrors?(): CaptureStreamErrors
}

export function microphonePermissionHint(): string {
  const platform = process.platform
  if (platform === 'darwin') {
    return 'if macOS never asked, allow your terminal under System Settings → Privacy & Security → Microphone'
  }
  if (platform === 'win32') {
    return 'if Windows never asked, allow desktop apps under Settings → Privacy & security → Microphone'
  }
  return 'check the operating system microphone permission for your terminal'
}


async function startVendored(onPcm: PcmSink | undefined): Promise<RawCapture> {
  const load = loadNativePack('voice')
  if (load.state === 'unavailable') throw new CaptureError('vendored', load.note)
  let handle: number
  try {
    handle = await load.addon.startCapture(onPcm)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CaptureError('vendored', `the microphone could not be opened (${reason}) — ${microphonePermissionHint()}`)
  }
  let done = false
  const readErrors = (): CaptureStreamErrors => {
    try {
      const errors = done ? load.addon.lastCaptureErrors(handle) : load.addon.captureErrors(handle)
      if (errors === null || errors === undefined) return NO_STREAM_ERRORS
      return { transient: errors.transient ?? 0, lastTransient: errors.lastTransient ?? null, fatal: errors.fatal ?? null }
    } catch {
      return NO_STREAM_ERRORS
    }
  }
  return {
    stop: async () => {
      if (done) return Buffer.alloc(0)
      done = true
      return Buffer.from(await load.addon.stopCapture(handle))
    },
    cancel: () => {
      if (done) return
      load.addon.cancelCapture(handle)
      done = true
    },
    streamErrors: readErrors,
  }
}


function firstDshowAudioDevice(ffmpeg: string, env: NodeJS.ProcessEnv): string | null {
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8', env, timeout: 10_000, windowsHide: true })
  const text = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`
  for (const line of text.split('\n')) {
    const m = /"([^"]+)"\s*\((audio)\)/.exec(line)
    if (m) return m[1] as string
  }
  return null
}

function recorderArgv(kind: 'sox' | 'arecord' | 'ffmpeg', exe: string, env: NodeJS.ProcessEnv): string[] {
  switch (kind) {
    case 'sox':
      return ['-q', '-d', '-t', 'raw', '-r', String(VOICE_SAMPLE_RATE), '-c', '1', '-b', '16', '-e', 'signed-integer', '-']
    case 'arecord':
      return ['-q', '-f', 'S16_LE', '-r', String(VOICE_SAMPLE_RATE), '-c', '1', '-t', 'raw', '-']
    case 'ffmpeg': {
      const input =
        process.platform === 'darwin'
          ? ['-f', 'avfoundation', '-i', ':0']
          : process.platform === 'win32'
            ? ['-f', 'dshow', '-i', `audio=${firstDshowAudioDevice(exe, env) ?? 'default'}`]
            : ['-f', 'alsa', '-i', 'default']
      return ['-hide_banner', '-loglevel', 'error', '-nostats', ...input, '-ar', String(VOICE_SAMPLE_RATE), '-ac', '1', '-f', 's16le', '-']
    }
  }
}

function startPathRecorder(kind: 'sox' | 'arecord' | 'ffmpeg', env: NodeJS.ProcessEnv, onPcm: PcmSink | undefined): RawCapture {
  const exe = findOnPath(kind, env)
  if (exe === null) throw new CaptureError(kind, `${kind} left PATH between the resolution and the capture`)
  const chunks: Buffer[] = []
  let stderr = ''
  let child: ChildProcess
  try {
    child = spawn(exe, recorderArgv(kind, exe, env), { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch (error) {
    throw new CaptureError(kind, `${kind} could not be started: ${error instanceof Error ? error.message : String(error)}`)
  }
  let halfSample: Buffer | null = null
  child.stdout?.on('data', (chunk: Buffer) => {
    chunks.push(chunk)
    if (onPcm === undefined) return
    const bytes = halfSample === null ? chunk : Buffer.concat([halfSample, chunk])
    const whole = bytes.byteLength - (bytes.byteLength % 2)
    halfSample = whole === bytes.byteLength ? null : bytes.subarray(whole)
    if (whole > 0) onPcm(bytes.subarray(0, whole))
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2000)
  })
  let spawnError: Error | null = null
  child.on('error', error => {
    spawnError = error
  })
  const exited = new Promise<number | null>(resolve => {
    child.on('close', code => resolve(code))
  })
  const end = async (): Promise<void> => {
    if (child.exitCode !== null) return
    try {
      child.stdin?.write('q\n')
      child.stdin?.end()
    } catch (error) {
      passedOver(error)
    }
    const sig = killSignalForChild('SIGINT')
    if (sig !== undefined) child.kill(sig)
    await withDeadline(exited, 3_000, () => {})
    if (child.exitCode === null) child.kill('SIGKILL')
    await exited
  }
  let done = false
  return {
    stop: async () => {
      if (done) return Buffer.alloc(0)
      done = true
      await end()
      if (spawnError !== null) throw new CaptureError(kind, `${kind} failed: ${(spawnError as Error).message}`)
      const bytes = Buffer.concat(chunks)
      if (bytes.length === 0) {
        throw new CaptureError(kind, `${kind} produced no audio${stderr.trim() !== '' ? ` (${stderr.trim().split('\n').slice(-1)[0]})` : ''} — ${microphonePermissionHint()}`)
      }
      return bytes
    },
    cancel: () => {
      if (done) return
      done = true
      void end()
    },
  }
}


export async function startCapture(opts: StartCaptureOptions = {}): Promise<CaptureHandle> {
  const env = opts.env ?? hostEnv()
  const backend = opts.backend ?? resolveCaptureBackend(env)
  if (backend.state === 'none') throw new CaptureError('none', backend.note)
  const raw: RawCapture =
    backend.kind === 'vendored' ? await startVendored(opts.onPcm) : startPathRecorder(backend.kind, env, opts.onPcm)
  const startedAt = Date.now()
  let settled = false
  let cancelled = false
  let autoStopped = false
  let result: Promise<CaptureResult> | null = null
  const bound = startTimeout(() => {
    if (settled) return
    autoStopped = true
    opts.onAutoStop?.()
  }, CAPTURE_BOUND_MS)
  bound.unref?.()
  const handle: CaptureHandle = {
    backend: backend.kind,
    startedAt,
    get settled() {
      return settled
    },
    stop: () => {
      if (result !== null) return result
      if (cancelled) return Promise.reject(new CaptureError(backend.kind, 'the take was cancelled — nothing to stop'))
      settled = true
      stopTimeout(bound)
      result = (async (): Promise<CaptureResult> => {
        const pcm = await raw.stop()
        return {
          wav: encodeWav(pcm),
          durationMs: pcmDurationMs(pcm),
          silent: pcmIsSilent(pcmSamples(pcm)),
          autoStopped,
          backend: backend.kind,
          streamErrors: raw.streamErrors?.() ?? NO_STREAM_ERRORS,
        }
      })()
      return result
    },
    cancel: () => {
      if (settled) return
      stopTimeout(bound)
      raw.cancel()
      settled = true
      cancelled = true
    },
    streamErrors: () => raw.streamErrors?.() ?? NO_STREAM_ERRORS,
  }
  return handle
}
