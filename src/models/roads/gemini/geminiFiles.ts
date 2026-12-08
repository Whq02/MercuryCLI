import { createHash } from 'node:crypto'
import { LRUCache } from 'lru-cache'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { sleep } from '../../../platform/async/sleep.js'
import { withDeadline } from '../../../platform/async/deadline.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { getUserAgent } from '../requestHeaders.js'
import type { GeminiInteractionsContent, GeminiInteractionsInline, GeminiInteractionsRequest } from './geminiInteractionsCodec.js'

const GEMINI_FILE_PIN_BYTES = 1024 * 1024
const PINNED_MS = 46 * 60 * 60_000
const REFUSED_MS = 10 * 60_000
const PIN_BUDGET_MS = 120_000
const PROCESSING_POLL_MS = 1_000

type FilePin = { kind: 'pinned'; uri: string } | { kind: 'inline'; why: string }

type Pinning = { kind: 'pinning'; pin: Promise<FilePin>; waiters: number; stop: AbortController }

const filePins = new LRUCache<string, FilePin | Pinning>({ max: 256 })

export interface GeminiFilesRoad {
  interactionsUrl: string
  apiKey: string
  signal: AbortSignal
  fetchImpl?: typeof fetch
}

type FilesAt = { origin: string; upload: string; api: string }

function filesAt(interactionsUrl: string): FilesAt | undefined {
  const url = URL.parse(interactionsUrl)
  const root = url?.pathname.match(/^(\/.*)\/interactions$/)?.[1]
  return url && root !== undefined ? { origin: url.origin, upload: `${url.origin}/upload${root}/files`, api: `${url.origin}${root}` } : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function pinnable(item: GeminiInteractionsContent): item is GeminiInteractionsInline {
  return item.type !== 'text' && 'data' in item && Buffer.byteLength(item.data, 'base64') >= GEMINI_FILE_PIN_BYTES
}

async function upload(bytes: Uint8Array<ArrayBuffer>, mime: string, sha: string, at: FilesAt, road: GeminiFilesRoad, signal: AbortSignal): Promise<FilePin> {
  const fetchOf = road.fetchImpl ?? getApiFetch()
  const proxy = road.fetchImpl ? {} : getProxyFetchOptions()
  const agent = getUserAgent()
  const started = await fetchOf(at.upload, {
    method: 'POST', redirect: 'manual', signal, ...proxy,
    headers: {
      'x-goog-api-key': road.apiKey, 'x-goog-upload-protocol': 'resumable', 'x-goog-upload-command': 'start',
      'x-goog-upload-header-content-length': String(bytes.length), 'x-goog-upload-header-content-type': mime, 'content-type': 'application/json', 'user-agent': agent,
    },
    body: JSON.stringify({ file: { display_name: `mercury-${sha.slice(0, 16)}` } }),
  })
  await started.arrayBuffer()
  if (!started.ok) return { kind: 'inline', why: `the upload start answered HTTP ${started.status}` }
  const session = URL.parse(started.headers.get('x-goog-upload-url') ?? '')
  if (session?.origin !== at.origin) return { kind: 'inline', why: 'the upload session is not on the API origin' }
  const finished = await fetchOf(session, {
    method: 'POST', redirect: 'manual', signal, ...proxy,
    headers: { 'x-goog-upload-offset': '0', 'x-goog-upload-command': 'upload, finalize', 'user-agent': agent },
    body: bytes,
  })
  if (!finished.ok) {
    await finished.arrayBuffer()
    return { kind: 'inline', why: `the upload answered HTTP ${finished.status}` }
  }
  let file = record(record(await finished.json())?.file)
  while (file?.state === 'PROCESSING') {
    const name = typeof file.name === 'string' && /^files\/[\w-]+$/.test(file.name) ? file.name : undefined
    if (name === undefined) return { kind: 'inline', why: 'the upload receipt names no file' }
    await sleep(PROCESSING_POLL_MS, signal, { throwOnAbort: true })
    const polled = await fetchOf(`${at.api}/${name}`, { method: 'GET', redirect: 'manual', signal, ...proxy, headers: { 'x-goog-api-key': road.apiKey, 'user-agent': agent } })
    if (!polled.ok) {
      await polled.arrayBuffer()
      return { kind: 'inline', why: `the file state answered HTTP ${polled.status}` }
    }
    file = record(await polled.json())
  }
  return file?.state === 'ACTIVE' && typeof file.uri === 'string' && file.uri !== '' ? { kind: 'pinned', uri: file.uri } : { kind: 'inline', why: `the file is ${String(file?.state)}` }
}

function startPinning(key: string, bytes: Uint8Array<ArrayBuffer>, mime: string, sha: string, at: FilesAt, road: GeminiFilesRoad): Pinning {
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(PIN_BUDGET_MS)])
  const settle = (pin: FilePin): FilePin => {
    if (stop.signal.aborted) {
      if (filePins.get(key) === pinning) filePins.delete(key)
      return pin
    }
    if (pin.kind === 'inline') logForDebugging(`[gemini files] ${mime} of ${bytes.length} bytes rides inline: ${pin.why}`)
    filePins.set(key, pin, { ttl: pin.kind === 'pinned' ? PINNED_MS : REFUSED_MS })
    return pin
  }
  const pin = upload(bytes, mime, sha, at, road, signal).catch((error: unknown): FilePin => ({
    kind: 'inline',
    why: signal.aborted ? `the Files API did not finish within ${PIN_BUDGET_MS / 1000}s` : `the Files API could not be reached (${error instanceof Error ? error.name : typeof error})`,
  })).then(settle)
  const pinning: Pinning = { kind: 'pinning', pin, waiters: 0, stop }
  filePins.set(key, pinning)
  return pinning
}

async function pinOf(key: string, bytes: Uint8Array<ArrayBuffer>, mime: string, sha: string, at: FilesAt, road: GeminiFilesRoad): Promise<FilePin> {
  const known = filePins.get(key)
  if (known !== undefined && known.kind !== 'pinning') return known
  const pinning = known !== undefined && !known.stop.signal.aborted ? known : startPinning(key, bytes, mime, sha, at, road)
  pinning.waiters++
  try {
    return await withDeadline(pinning.pin, Number.POSITIVE_INFINITY, () => pinning.pin, { signal: road.signal })
  } finally {
    pinning.waiters--
    if (pinning.waiters === 0 && road.signal.aborted) pinning.stop.abort()
  }
}

export async function pinGeminiFiles(request: GeminiInteractionsRequest, road: GeminiFilesRoad): Promise<{ request: GeminiInteractionsRequest; pinnedSources: ReadonlyMap<string, string> }> {
  const at = filesAt(road.interactionsUrl)
  const candidates = request.input.flatMap(step => (step.type === 'user_input' ? step.content.filter(pinnable) : []))
  if (at === undefined || candidates.length === 0) return { request, pinnedSources: new Map() }
  const fingerprint = credentialFingerprint(road.apiKey)
  const keyed = candidates.map(item => {
    const bytes = Buffer.from(item.data, 'base64')
    const sha = createHash('sha256').update(bytes).digest('hex')
    return { item, bytes, sha, key: `${fingerprint} ${at.origin} ${item.mime_type} ${sha}` }
  })
  const pins = new Map<string, Promise<FilePin>>()
  for (const { item, bytes, sha, key } of keyed) if (!pins.has(key)) pins.set(key, pinOf(key, bytes, item.mime_type, sha, at, road))
  const settled = new Map(await Promise.all([...pins].map(async ([key, pin]) => [key, await pin] as const)))
  const keyOf = new Map<GeminiInteractionsContent, string>(keyed.map(({ item, key }) => [item, key]))
  const pinnedSources = new Map<string, string>()
  const input = request.input.map(step => {
    if (step.type !== 'user_input') return step
    const linked: GeminiInteractionsContent[] = []
    const rest: GeminiInteractionsContent[] = []
    for (const item of step.content) {
      const key = keyOf.get(item)
      const pin = key === undefined ? undefined : settled.get(key)
      if (pin?.kind !== 'pinned' || !('data' in item)) {
        rest.push(item)
        continue
      }
      pinnedSources.set(pin.uri, item.data)
      linked.push({ type: item.type, uri: pin.uri, mime_type: item.mime_type })
    }
    return linked.length ? { ...step, content: [...linked, ...rest] } : step
  })
  return { request: { ...request, input }, pinnedSources }
}
