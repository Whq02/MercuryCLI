import { logForDebugging } from '../../platform/logs/debugLog.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const MODELS_ENDPOINT_NOT_JSON = 'the models endpoint answered a body that is not JSON'

export async function catalogueBodyJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new Error(MODELS_ENDPOINT_NOT_JSON)
  }
}

export async function quietBodyJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

const SERVICE_WORDS_MAX = 240

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export interface ServiceWords {
  code?: string
  message?: string
}

export function serviceWordsOf(body: unknown): ServiceWords {
  if (typeof body !== 'object' || body === null) return {}
  const row = body as Record<string, unknown>
  const error = typeof row.error === 'object' && row.error !== null ? (row.error as Record<string, unknown>) : undefined
  const base = typeof row.base_resp === 'object' && row.base_resp !== null ? (row.base_resp as Record<string, unknown>) : undefined
  const codeValue = error?.code ?? error?.type ?? row.code ?? base?.status_code
  const code = str(codeValue) ?? (typeof codeValue === 'number' ? String(codeValue) : undefined)
  const message =
    str(error?.message) ?? str(row.message) ?? str(row.error) ?? str(row.msg) ?? str(row.detail) ?? str(row.error_description) ?? str(base?.status_msg)
  return {
    ...(code ? { code } : {}),
    ...(message ? { message: message.length > SERVICE_WORDS_MAX ? `${message.slice(0, SERVICE_WORDS_MAX)}…` : message } : {}),
  }
}

const KEY_WORDS = /api[ _-]?key|access token|token expired|credential|unauthori[sz]ed|authentication|login fail|secret key/i

export function wordsNameTheKey(words: ServiceWords): boolean {
  return KEY_WORDS.test(`${words.code ?? ''} ${words.message ?? ''}`)
}

function nextCause(node: Error): unknown {
  const inner = (node as { errors?: unknown[] }).errors
  return inner && inner.length > 0 ? inner[0] : (node as { cause?: unknown }).cause
}

function causeCode(error: unknown): string | undefined {
  let node: unknown = error
  for (let depth = 0; node instanceof Error && depth < 6; depth++) {
    const code = (node as { code?: unknown }).code
    if (typeof code === 'string' && code.trim() !== '') return code
    node = nextCause(node)
  }
  return undefined
}

function deepestMessage(error: unknown): string {
  let node: unknown = error
  let last = ''
  for (let depth = 0; node instanceof Error && depth < 6; depth++) {
    if (node.message.trim() !== '') last = node.message
    node = nextCause(node)
  }
  return last || String(error)
}

export function modelsEndpointUnreachable(error: unknown): Error | undefined {
  const code = causeCode(error)
  if (!(error instanceof TypeError) && code === undefined) return undefined
  return new Error(`the models endpoint could not be reached (${code ?? deepestMessage(error)})`)
}

type CatalogueReading = { fetchedAtMs: number; models: readonly unknown[]; lastError?: string }
type CatalogueSummary = { kind: 'live'; count: number } | { kind: 'pin' | 'unread' }

export function catalogueState(reading: CatalogueReading | CatalogueSummary | null): 'unread' | 'pins' | 'live' | 'empty' {
  if (!reading) return 'unread'
  if ('kind' in reading) {
    if (reading.kind !== 'live') return reading.kind === 'pin' ? 'pins' : 'unread'
    return reading.count === 0 ? 'empty' : 'live'
  }
  if (reading.fetchedAtMs > 0) return reading.models.length === 0 ? 'empty' : 'live'
  return reading.lastError && !reading.lastError.includes('refused the credential') ? 'pins' : 'unread'
}

export const EMPTY_CATALOGUE = "This account's model list is empty. Use /model to refresh it."

export function checkCatalogueRows(family: string, raw: unknown, decoded: readonly unknown[]): void {
  if (Array.isArray(raw) && (raw.length === 0 || decoded.length > 0)) return
  const problem = Array.isArray(raw) ? 'no listed row could be read' : 'no model array was returned'
  const words = `${family} model list could not be read: ${problem}`
  logForDebugging(words, { level: 'warn' })
  throw new Error(words)
}
