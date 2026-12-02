import { randomUUID } from 'node:crypto'
import type { Page } from 'puppeteer-core'
import { makeOwnerKey } from '../../../../engine/run-owner/ownerKey.js'
import { driverNodeGate, resolveBrowser } from '../../../../integrations/browser/browserResolver.js'
import { beginBrowserActivity, closeBrowserSession, ensureBrowserSession, originOf } from '../../../../integrations/browser/browserSession.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { flagEnabled } from '../../../../platform/substrate/flagRegistry.js'
import type { CopyeditEngine, CopyeditReply, CopyeditRequest, CopyeditWebRow } from '../../engine.js'
import {
  BROKEN_PIN_SENTENCE,
  BROWSER_DISABLED_SENTENCE,
  NODE_GATE_SENTENCE,
  NO_BROWSER_SENTENCE,
  SESSION_REFUSED_SENTENCE,
  abortReason,
} from './errors.js'
import { DEFAULT_MAX_WORDS, splitForScribbr } from './split.js'
import { loadScribbrWidget, paraphraseChunk } from './widget.js'

const SCRIBBR_URL = 'https://www.scribbr.co.uk/paraphrasing-tool/'
const DEFAULT_LOAD_TIMEOUT_MS = 30_000
const DEFAULT_REWRITE_TIMEOUT_MS = 45_000

export interface ScribbrEngineOptions {
  url?: string
  maxWords?: number
  loadTimeoutMs?: number
  rewriteTimeoutMs?: number
}

function scribbrUnavailable(): string | undefined {
  if (!flagEnabled('MERCURY_BROWSER')) return BROWSER_DISABLED_SENTENCE
  if (!driverNodeGate().ok) return NODE_GATE_SENTENCE
  const resolved = resolveBrowser()
  if (resolved.state === 'ok') return undefined
  if (resolved.note.includes('MERCURY_BROWSER_PATH')) return BROKEN_PIN_SENTENCE
  return NO_BROWSER_SENTENCE
}

export function createScribbrEngine(options: ScribbrEngineOptions = {}): CopyeditEngine {
  const url = options.url ?? SCRIBBR_URL
  const targetOrigin = originOf(url)
  const maxWords = options.maxWords ?? DEFAULT_MAX_WORDS
  const loadTimeoutMs = options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS
  const rewriteTimeoutMs = options.rewriteTimeoutMs ?? DEFAULT_REWRITE_TIMEOUT_MS
  const owner = makeOwnerKey({ workspace: 'copyedit-web', sessionId: randomUUID(), lane: 'copyedit-web' })

  let started = false
  let loaded = false
  let page: Page | undefined

  async function ensurePage(signal: AbortSignal): Promise<{ ok: true; page: Page } | { ok: false; sentence: string }> {
    const unavailable = scribbrUnavailable()
    if (unavailable !== undefined) return { ok: false, sentence: unavailable }
    if (started && page && !page.isClosed()) return { ok: true, page }
    const session = await ensureBrowserSession(owner, { headless: true, signal })
    if (signal.aborted) throw abortReason(signal)
    if (!('page' in session)) return { ok: false, sentence: SESSION_REFUSED_SENTENCE }
    started = true
    loaded = false
    page = session.page
    return { ok: true, page }
  }

  return {
    async rewrite(request: CopyeditRequest): Promise<CopyeditReply> {
      const { text, signal } = request
      if (signal.aborted) throw abortReason(signal)
      if (text.trim() === '') return { ok: true, text }
      const ready = await ensurePage(signal)
      if (!ready.ok) return ready
      const endActivity = beginBrowserActivity(owner)
      try {
        if (!loaded || ready.page.isClosed()) {
          const loadResult = await loadScribbrWidget(ready.page, url, loadTimeoutMs, signal)
          if (!loadResult.ok) return loadResult
          loaded = true
        }
        const parts = splitForScribbr(text, maxWords)
        let joined = ''
        for (const part of parts) {
          if (signal.aborted) throw abortReason(signal)
          const reply = await paraphraseChunk(ready.page, part.text, targetOrigin, rewriteTimeoutMs, signal)
          if (!reply.ok) {
            loaded = false
            return reply
          }
          joined += reply.text + part.gap
        }
        return { ok: true, text: joined }
      } catch (error) {
        loaded = false
        if (signal.aborted) throw abortReason(signal)
        throw error
      } finally {
        endActivity()
      }
    },

    async close(): Promise<void> {
      const wasStarted = started
      started = false
      loaded = false
      page = undefined
      if (!wasStarted) return
      try {
        await closeBrowserSession(owner)
      } catch (error) {
        passedOver(error)
      }
    },
  }
}

export const scribbrFluencyRow: CopyeditWebRow = {
  kind: 'web',
  id: 'scribbr-fluency',
  label: 'Scribbr Fluency',
  sentTo: 'scribbr.co.uk, run with QuillBot',
  unavailable: scribbrUnavailable,
  open: () => createScribbrEngine(),
}
