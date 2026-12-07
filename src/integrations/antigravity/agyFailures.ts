import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { randomUUID } from '../../platform/primitives/crypto.js'
import { adoptAgyGeneration, agyExemptGeneration } from '../../platform/environment/agyRunGeneration.js'
import { lock } from '../../platform/storage/lockfile.js'
import { publishAtomicSync, STORE_LOCK_OPTIONS } from '../../platform/substrate/fileStore.js'
import { selfWrittenFlagEnv } from '../../platform/substrate/flagRegistry.js'

export type AgyFailureKind = 'suspended' | 'forbidden' | 'quota' | 'not-signed-in' | 'agy-error'

export interface AgyFailure {
  kind: AgyFailureKind
  text: string
  resetsIn?: string
}

const NOTICE = /^⚠\uFE0F?\s*(\S.*)$/
const SUSPENDED = /This service has been disabled in this account for violation of Terms of Service|\bTOS_VIOLATION\b/
const PERMISSION_DENIED = /\bPERMISSION_DENIED\b/
const FORBIDDEN = /\b403\b/
const QUOTA = /\bRESOURCE_EXHAUSTED\b|\bcode 429\b|\b[Qq]uota reached\b|\b[Uu]sage [Ll]imit [Rr]eached\b/
const SIGNED_OUT = /\bAuthentication required\b/i
const RESETS = /\bResets in (\d+h(?:\d+m)?(?:\d+s)?|\d+m(?:\d+s)?|\d+s)\b/i
const AUTH_REQUIRED_CODE = -32000

const FAILURE_WORDS: Record<AgyFailureKind, string> = {
  suspended: 'Google has disabled Antigravity on this account; Mercury sends agy nothing more this run',
  forbidden: "Google refused agy's request (403)",
  quota: "agy's quota is used up",
  'not-signed-in': "agy is not signed in: in Logins choose Google Gemini → Google's agy, or run agy once in a terminal",
  'agy-error': 'agy reported an error',
}

export function agyFailureLine(failure: AgyFailure): string {
  const head = failure.kind === 'quota' && failure.resetsIn !== undefined
    ? `${FAILURE_WORDS.quota}; it resets in ${failure.resetsIn}`
    : FAILURE_WORDS[failure.kind]
  return failure.text === '' ? head : `${head} — ${failure.text}`
}

export class AgyFailureError extends Error {
  readonly failure: AgyFailure
  constructor(failure: AgyFailure) {
    super(agyFailureLine(failure))
    this.failure = failure
  }
}

function classifyWords(words: string, allowGeneric: boolean): AgyFailure | null {
  if (SUSPENDED.test(words) || (PERMISSION_DENIED.test(words) && FORBIDDEN.test(words))) {
    return { kind: 'suspended', text: words }
  }
  if (FORBIDDEN.test(words)) return { kind: 'forbidden', text: words }
  if (QUOTA.test(words)) {
    const resetsIn = RESETS.exec(words)?.[1]
    return { kind: 'quota', text: words, ...(resetsIn !== undefined ? { resetsIn } : {}) }
  }
  if (SIGNED_OUT.test(words)) return { kind: 'not-signed-in', text: words }
  return allowGeneric ? { kind: 'agy-error', text: words } : null
}

export function classifyAgyText(text: string, stopReason: string | null): AgyFailure | null {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  const notices = lines.map(l => NOTICE.exec(l)?.[1]?.trim() ?? null)
  const suspended = notices.map(n => (n === null ? null : classifyWords(n, false))).find(f => f?.kind === 'suspended')
  if (suspended) return suspended
  const trailing = notices.at(-1) ?? null
  if (stopReason === 'refusal') return classifyWords(trailing ?? lines.join(' '), false)
  return trailing === null ? null : classifyWords(trailing, true)
}

function dataWords(data: unknown): string {
  if (data === undefined || data === null) return ''
  try {
    return typeof data === 'string' ? data : JSON.stringify(data)
  } catch (error) {
    passedOver(error)
    return ''
  }
}

export function classifyAgyRpcError(error: unknown): AgyFailure | null {
  if (!isRecord(error) || typeof error.code !== 'number') return null
  const message = typeof error.message === 'string' ? error.message.trim() : ''
  const all = `${message} ${dataWords(error.data)}`
  const named = classifyWords(all, false)
  if (named !== null) return { ...named, text: message }
  if (error.code === AUTH_REQUIRED_CODE) return { kind: 'not-signed-in', text: message }
  return { kind: 'agy-error', text: message }
}

const suspensionListeners = new Set<(failure: AgyFailure | null) => void>()

function suspensionRecordPath(): string {
  return join(getMercuryHome(), 'antigravity', 'suspension.json')
}

function readStop(): { generation: string; failure: AgyFailure } | null {
  const path = suspensionRecordPath()
  if (!existsSync(path)) return null
  try {
    const record: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (isRecord(record) && record.kind === 'suspended' && typeof record.text === 'string') {
      const generation = typeof record.generation === 'string' ? record.generation : `record:${String(record.at ?? '')}`
      return { generation, failure: { kind: 'suspended', text: record.text } }
    }
  } catch (error) {
    passedOver(error)
  }
  return null
}

export function agySuspension(): AgyFailure | null {
  const stop = readStop()
  return stop !== null && stop.generation !== agyExemptGeneration() ? stop.failure : null
}

export function onAgySuspension(listener: (failure: AgyFailure | null) => void): () => void {
  suspensionListeners.add(listener)
  return () => suspensionListeners.delete(listener)
}

function tellSuspensionListeners(failure: AgyFailure | null): void {
  for (const listener of [...suspensionListeners]) {
    try {
      listener(failure)
    } catch (error) {
      passedOver(error)
    }
  }
}

export async function noteAgyFailure(failure: AgyFailure): Promise<void> {
  if (failure.kind !== 'suspended') return
  const path = suspensionRecordPath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const release = await lock(path, { ...STORE_LOCK_OPTIONS, realpath: false })
  try {
    if (agySuspension() !== null) return
    publishAtomicSync(path, JSON.stringify({ kind: failure.kind, text: failure.text, generation: randomUUID(), at: new Date().toISOString() }), { mode: 0o600 })
  } finally {
    await release()
  }
  tellSuspensionListeners(failure)
}

export function liftAgySuspension(): void {
  adoptAgyGeneration(readStop()?.generation ?? '')
  tellSuspensionListeners(null)
}

export function liftAgySuspensionAtStart(): void {
  if (!selfWrittenFlagEnv().has('MERCURY_ENTRYPOINT')) return
  try {
    liftAgySuspension()
  } catch (error) {
    passedOver(error)
  }
}
