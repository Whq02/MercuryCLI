import { randomUUID } from 'node:crypto'
import type { Page } from 'puppeteer-core'
import { makeOwnerKey } from '../../../../../engine/run-owner/ownerKey.js'
import { driverNodeGate, resolveBrowser } from '../../../../browser/browserResolver.js'
import { beginBrowserActivity, disposeBrowserOwner, ensureBrowserSession, originOf } from '../../../../browser/browserSession.js'
import { passedOver } from '../../../../../platform/errors/passedOver.js'
import { flagEnabled } from '../../../../../platform/substrate/flagRegistry.js'
import {
  BROKEN_PIN_SENTENCE,
  BROWSER_DISABLED_SENTENCE,
  CHANGED_SHAPE_SENTENCE,
  NODE_GATE_SENTENCE,
  NO_BROWSER_SENTENCE,
  NO_CONNECTION_SENTENCE,
  REFUSED_SENTENCE,
  SESSION_REFUSED_SENTENCE,
  abortReason,
} from './errors.js'
import { DEFAULT_MAX_WORDS, splitForScribbr } from './split.js'
import { loadScribbrWidget, paraphraseChunk, type ParaphraseReply } from './widget.js'

const SCRIBBR_URL = 'https://www.scribbr.co.uk/paraphrasing-tool/'
const DEFAULT_LOAD_TIMEOUT_MS = 30_000
const DEFAULT_REWRITE_TIMEOUT_MS = 45_000
const DEFAULT_STATUS_TIMEOUT_MS = 5_000

export interface ParaphraseEngineOptions {
  url?: string
  maxWords?: number
  loadTimeoutMs?: number
  rewriteTimeoutMs?: number
}

export interface ParaphraseStatusResult {
  canDrive: boolean
  pageReachable: boolean | null
  summary: string
}

function browserUnavailable(): string | undefined {
  if (!flagEnabled('MERCURY_BROWSER')) return BROWSER_DISABLED_SENTENCE
  if (!driverNodeGate().ok) return NODE_GATE_SENTENCE
  const resolved = resolveBrowser()
  if (resolved.state === 'ok') return undefined
  if (resolved.note.includes('MERCURY_BROWSER_PATH')) return BROKEN_PIN_SENTENCE
  return NO_BROWSER_SENTENCE
}

export async function checkParaphraseStatus(
  options: ParaphraseEngineOptions & { offline?: boolean },
  signal: AbortSignal,
): Promise<ParaphraseStatusResult> {
  if (signal.aborted) throw abortReason(signal)
  const unavailable = browserUnavailable()
  if (unavailable !== undefined) {
    return { canDrive: false, pageReachable: null, summary: unavailable }
  }
  if (options.offline === true) {
    return {
      canDrive: true,
      pageReachable: null,
      summary: 'Browser automation is ready for /paraphrase; page reachability was not checked.',
    }
  }
  const url = options.url ?? SCRIBBR_URL
  const timeoutMs = Math.min(options.loadTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS, DEFAULT_STATUS_TIMEOUT_MS)
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  try {
    let response = await fetch(url, { method: 'HEAD', signal: combined })
    if (response.status === 405) {
      response = await fetch(url, { method: 'GET', signal: combined })
      await response.body?.cancel().catch(error => passedOver(error))
    }
    if (response.status === 403 || response.status === 429 || response.status >= 500) {
      return { canDrive: true, pageReachable: false, summary: REFUSED_SENTENCE }
    }
    if (response.status === 404 || response.status === 410) {
      return { canDrive: true, pageReachable: false, summary: CHANGED_SHAPE_SENTENCE }
    }
    return {
      canDrive: true,
      pageReachable: true,
      summary: 'Browser automation is ready and scribbr.co.uk is reachable for /paraphrase.',
    }
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    passedOver(error)
    return { canDrive: true, pageReachable: false, summary: NO_CONNECTION_SENTENCE }
  }
}

export async function runScribbrParaphrase(
  text: string,
  options: ParaphraseEngineOptions,
  signal: AbortSignal,
): Promise<ParaphraseReply> {
  if (signal.aborted) throw abortReason(signal)
  if (text.trim() === '') return { ok: true, text }
  const unavailable = browserUnavailable()
  if (unavailable !== undefined) return { ok: false, sentence: unavailable }

  const url = options.url ?? SCRIBBR_URL
  const targetOrigin = originOf(url)
  const maxWords = options.maxWords ?? DEFAULT_MAX_WORDS
  const loadTimeoutMs = options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS
  const rewriteTimeoutMs = options.rewriteTimeoutMs ?? DEFAULT_REWRITE_TIMEOUT_MS
  const owner = makeOwnerKey({ workspace: 'paraphrase', sessionId: randomUUID(), lane: 'paraphrase' })

  let launchAttempted = false
  let teardown: Promise<void> | null = null
  const onAbort = (): void => {
    if (launchAttempted) teardown ??= disposeBrowserOwner(owner)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    launchAttempted = true
    const session = await ensureBrowserSession(owner, { headless: true, signal })
    if (signal.aborted) throw abortReason(signal)
    if (!('page' in session)) return { ok: false, sentence: SESSION_REFUSED_SENTENCE }
    const page: Page = session.page
    const endActivity = beginBrowserActivity(owner)
    try {
      const loadResult = await loadScribbrWidget(page, url, loadTimeoutMs, signal)
      if (!loadResult.ok) return loadResult
      const parts = splitForScribbr(text, maxWords)
      const rewritten = new Map<string, string>()
      let joined = ''
      for (const part of parts) {
        if (signal.aborted) throw abortReason(signal)
        let rewrite = rewritten.get(part.text)
        if (rewrite === undefined) {
          const reply = await paraphraseChunk(page, part.text, targetOrigin, rewriteTimeoutMs, signal)
          if (!reply.ok) return reply
          rewrite = reply.text
          rewritten.set(part.text, rewrite)
        }
        joined += rewrite + part.gap
      }
      return { ok: true, text: joined }
    } finally {
      endActivity()
    }
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (launchAttempted) await (teardown ?? disposeBrowserOwner(owner))
  }
}
