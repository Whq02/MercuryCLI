import { createHash } from 'node:crypto'
import { LRUCache } from 'lru-cache'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { sleep } from '../../../platform/async/sleep.js'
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

const filePins = new LRUCache<string, FilePin>({ max: 256 })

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

async function pinOf(item: GeminiInteractionsInline, at: FilesAt, road: GeminiFilesRoad, signal: AbortSignal): Promise<FilePin> {
  const bytes = Buffer.from(item.data, 'base64')
  const sha = createHash('sha256').update(bytes).digest('hex')
  const key = `${credentialFingerprint(road.apiKey)} ${at.origin} ${item.mime_type} ${sha}`
  const known = filePins.get(key)
  if (known !== undefined) return known
  let pin: FilePin
  try {
    pin = await upload(bytes, item.mime_type, sha, at, road, signal)
  } catch (error) {
    if (road.signal.aborted) throw error
    pin = { kind: 'inline', why: signal.aborted ? `the Files API did not finish within ${PIN_BUDGET_MS / 1000}s` : `the Files API could not be reached (${error instanceof Error ? error.name : typeof error})` }
  }
  if (pin.kind === 'inline') logForDebugging(`[gemini files] ${item.mime_type} of ${bytes.length} bytes rides inline: ${pin.why}`)
  filePins.set(key, pin, { ttl: pin.kind === 'pinned' ? PINNED_MS : REFUSED_MS })
  return pin
}

export async function pinGeminiFiles(request: GeminiInteractionsRequest, road: GeminiFilesRoad): Promise<{ request: GeminiInteractionsRequest; pinnedSources: ReadonlyMap<string, string> }> {
  const at = filesAt(road.interactionsUrl)
  const candidates = request.input.flatMap(step => (step.type === 'user_input' ? step.content.filter(pinnable) : []))
  if (at === undefined || candidates.length === 0) return { request, pinnedSources: new Map() }
  const signal = AbortSignal.any([road.signal, AbortSignal.timeout(PIN_BUDGET_MS)])
  const pins = new Map<string, Promise<FilePin>>()
  for (const item of candidates) if (!pins.has(item.data)) pins.set(item.data, pinOf(item, at, road, signal))
  const settled = new Map(await Promise.all([...pins].map(async ([data, pin]) => [data, await pin] as const)))
  const pinnedSources = new Map<string, string>()
  const input = request.input.map(step => {
    if (step.type !== 'user_input') return step
    const linked: GeminiInteractionsContent[] = []
    const rest: GeminiInteractionsContent[] = []
    for (const item of step.content) {
      const pin = 'data' in item ? settled.get(item.data) : undefined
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
