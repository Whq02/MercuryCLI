import type { HTTPRequest, HTTPResponse, Page } from 'puppeteer-core'
import { isBrowserErrorPage } from '../../../../browser/browserSession.js'
import { sleep } from '../../../../../platform/async/sleep.js'
import { passedOver, passedOverAs } from '../../../../../platform/errors/passedOver.js'
import {
  CHANGED_SHAPE_SENTENCE,
  HUMAN_CHECK_SENTENCE,
  NO_CONNECTION_SENTENCE,
  REFUSAL_PATTERN_SOURCES,
  REFUSED_SENTENCE,
  abortReason,
  isConnectionError,
  isWidgetHost,
  matchesRefusal,
} from './errors.js'
import { wordCount } from './split.js'

export type ParaphraseReply = { ok: true; text: string } | { ok: false; sentence: string }

const POLL_MS = 60
const SETTLE_MS = 150

interface WidgetInspectResult {
  refused: boolean
  ready: boolean
}

interface WatchPollResult {
  missingControls: boolean
  missingOutput: boolean
  refused: boolean
  done: boolean
  outputText: string
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

async function inspectWidget(page: Page): Promise<WidgetInspectResult> {
  return page.evaluate(patterns => {
    const regexes = patterns.map(src => new RegExp(src, 'i'))
    const isRefusal = (text: string): boolean => regexes.some(r => r.test(text))
    const host = document.querySelector('paraphraser-embed')
    const root = host?.shadowRoot ?? null
    if (!root) {
      const pageText = `${document.title}\n${(document.body?.innerText ?? '').slice(0, 2000)}`
      return { refused: isRefusal(pageText), ready: false }
    }
    const alerts = Array.from(root.querySelectorAll('[role="alert"]'))
      .filter(el => !(el as HTMLElement).hidden && (el.textContent ?? '').trim() !== '')
      .map(el => el.textContent ?? '')
      .join('\n')
    const boxes = [root.querySelector('#paraphraser-input-box') ?? root.querySelector('[contenteditable="true"]'), root.querySelector('#paraphraser-output-box')]
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let notices = ''
    for (let node = walker.nextNode(); node !== null && notices.length < 4000; node = walker.nextNode()) if (!boxes.some(box => box?.contains(node))) notices += node.textContent ?? ''
    if (isRefusal(alerts) || isRefusal(notices)) return { refused: true, ready: false }
    const fluency =
      root.querySelector('[data-testid="pphr/header/modes/fluency"]') ??
      Array.from(root.querySelectorAll('[role="tab"], button')).find(el =>
        /\bfluency\b/i.test(`${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`),
      )
    const input = root.querySelector('#paraphraser-input-box') ?? root.querySelector('[contenteditable="true"]')
    const submit =
      root.querySelector('[data-testid="pphr/input_footer/paraphrase_button"]') ??
      Array.from(root.querySelectorAll('button')).find(btn => /^(paraphrase|rephrase)$/i.test((btn.textContent ?? '').trim()))
    return { refused: false, ready: Boolean(fluency && input && submit) }
  }, [...REFUSAL_PATTERN_SOURCES])
}

async function humanCheckShown(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const widgetRoot = document.querySelector('paraphraser-embed')?.shadowRoot
    const frames = [document, ...(widgetRoot ? [widgetRoot] : [])].flatMap(scope => Array.from(scope.querySelectorAll('iframe')))
    return frames.some(frame => {
      const challenge = /\/recaptcha\/(?:api2|enterprise)\/bframe/.test(frame.src)
      const checkbox = /\/recaptcha\/(?:api2|enterprise)\/anchor/.test(frame.src) && !/[?&]size=invisible/.test(frame.src)
      if (!challenge && !checkbox) return false
      const box = frame.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth && getComputedStyle(frame).visibility !== 'hidden'
    })
  })
}

async function selectFluency(page: Page): Promise<{ ok: boolean; changed: boolean }> {
  return page.evaluate(() => {
    const root = document.querySelector('paraphraser-embed')?.shadowRoot
    if (!root) return { ok: false, changed: false }
    const fluency = (root.querySelector('[data-testid="pphr/header/modes/fluency"]') ??
      Array.from(root.querySelectorAll('[role="tab"], button')).find(el =>
        /\bfluency\b/i.test(`${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`),
      )) as HTMLElement | null
    if (!fluency) return { ok: false, changed: false }
    const already = fluency.getAttribute('aria-selected') === 'true'
    if (!already) fluency.click()
    return { ok: true, changed: !already }
  })
}

export async function loadScribbrWidget(
  page: Page,
  url: string,
  loadTimeoutMs: number,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; sentence: string }> {
  let response: HTTPResponse | null
  try {
    response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: loadTimeoutMs, signal })
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    passedOver(error)
    return { ok: false, sentence: isConnectionError(error) ? NO_CONNECTION_SENTENCE : REFUSED_SENTENCE }
  }
  if (signal.aborted) throw abortReason(signal)
  if (isBrowserErrorPage(page.url())) return { ok: false, sentence: NO_CONNECTION_SENTENCE }
  const status = response?.status() ?? 200
  if (status === 403 || status === 429 || status >= 500) return { ok: false, sentence: REFUSED_SENTENCE }
  if (status === 404 || status === 410) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }

  const deadline = Date.now() + loadTimeoutMs
  while (Date.now() < deadline) {
    if (signal.aborted) throw abortReason(signal)
    if (await humanCheckShown(page)) return { ok: false, sentence: HUMAN_CHECK_SENTENCE }
    const state = await inspectWidget(page)
    if (state.refused) return { ok: false, sentence: REFUSED_SENTENCE }
    if (state.ready) {
      const selected = await selectFluency(page)
      if (!selected.ok) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
      if (selected.changed) {
        await sleep(SETTLE_MS, signal)
        if (signal.aborted) throw abortReason(signal)
      }
      return { ok: true }
    }
    await sleep(POLL_MS, signal)
    if (signal.aborted) throw abortReason(signal)
  }
  if (await humanCheckShown(page)) return { ok: false, sentence: HUMAN_CHECK_SENTENCE }
  const finalState = await inspectWidget(page)
  if (finalState.refused) return { ok: false, sentence: REFUSED_SENTENCE }
  const title = await page.title().catch(passedOverAs(''))
  if (matchesRefusal(title)) return { ok: false, sentence: REFUSED_SENTENCE }
  return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
}

async function clearAndFocusInput(page: Page, signal: AbortSignal): Promise<boolean> {
  const status = await page.evaluate(() => {
    const root = document.querySelector('paraphraser-embed')?.shadowRoot
    const input = (root?.querySelector('#paraphraser-input-box') ?? root?.querySelector('[contenteditable="true"]')) as HTMLElement | null
    if (!input) return 'missing'
    const clearBtn = root?.querySelector('[data-testid="pphr/input_editor/delete_text_icon_button"]') as HTMLButtonElement | null
    if (clearBtn && !clearBtn.disabled) clearBtn.click()
    input.focus()
    const existing = (input.innerText ?? input.textContent ?? '').trim()
    if (existing.length > 0) {
      document.execCommand('selectAll', false)
      const selection = document.getSelection()
      if (selection && selection.toString() === '') {
        const range = document.createRange()
        range.selectNodeContents(input)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      return 'selected'
    }
    return 'empty'
  })
  if (status === 'missing') return false
  if (status === 'selected') {
    if (signal.aborted) throw abortReason(signal)
    await page.keyboard.press('Backspace')
  }
  return true
}

async function readInputText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector('paraphraser-embed')?.shadowRoot
    const input = (root?.querySelector('#paraphraser-input-box') ?? root?.querySelector('[contenteditable="true"]')) as HTMLElement | null
    return (input?.innerText ?? input?.textContent ?? '').trim()
  })
}

async function fillInput(page: Page, chunk: string, signal: AbortSignal): Promise<boolean> {
  const want = normalizeWhitespace(chunk)
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await clearAndFocusInput(page, signal))) return false
    if (signal.aborted) throw abortReason(signal)
    await page.evaluate(text => {
      const root = document.querySelector('paraphraser-embed')?.shadowRoot
      const input = (root?.querySelector('#paraphraser-input-box') ?? root?.querySelector('[contenteditable="true"]')) as HTMLElement | null
      if (!input) return
      input.focus()
      const data = new DataTransfer()
      data.setData('text/plain', text)
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, chunk)
    await sleep(SETTLE_MS, signal)
    if (signal.aborted) throw abortReason(signal)
    if (normalizeWhitespace(await readInputText(page)) === want) return true
    if (!(await clearAndFocusInput(page, signal))) return false
    await sleep(SETTLE_MS, signal)
    if (signal.aborted) throw abortReason(signal)
    await page.keyboard.type(chunk)
    await sleep(SETTLE_MS, signal)
    if (signal.aborted) throw abortReason(signal)
    if (normalizeWhitespace(await readInputText(page)) === want) return true
  }
  return wordCount(await readInputText(page)) === wordCount(chunk)
}

async function armAndSubmit(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const host = document.querySelector('paraphraser-embed') as (Element & Record<string, unknown>) | null
    const root = host?.shadowRoot
    if (!host || !root) return false
    const submit = (root.querySelector('[data-testid="pphr/input_footer/paraphrase_button"]') ??
      Array.from(root.querySelectorAll('button')).find(btn => /^(paraphrase|rephrase)$/i.test((btn.textContent ?? '').trim()))) as HTMLButtonElement | null
    if (!submit) return false
    const output = root.querySelector('#paraphraser-output-box') as HTMLElement | null
    const prev = host.__mercuryCopyeditObserver as { disconnect(): void } | undefined
    prev?.disconnect()
    const state = { beforeOutput: (output?.innerText ?? '').trim(), sawBusy: false }
    const noticesOf = (): string => {
      const boxes = [root.querySelector('#paraphraser-input-box') ?? root.querySelector('[contenteditable="true"]'), root.querySelector('#paraphraser-output-box')]
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let notices = ''
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (!boxes.some(box => box?.contains(node))) notices += node.textContent ?? ''
      return notices
    }
    const observer = new MutationObserver(() => {
      const btnNow = (root.querySelector('[data-testid="pphr/input_footer/paraphrase_button"]') ??
        Array.from(root.querySelectorAll('button')).find(btn => /^(paraphrase|rephrase)$/i.test((btn.textContent ?? '').trim()))) as HTMLButtonElement | null
      if (btnNow?.disabled) state.sawBusy = true
      if (/\b\d+\s*\/\s*\d+\s+Paraphrased\b/i.test(noticesOf())) state.sawBusy = true
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
    host.__mercuryCopyeditObserver = observer
    host.__mercuryCopyeditState = state
    submit.click()
    if (submit.disabled) state.sawBusy = true
    return true
  })
}

async function pollSubmission(page: Page): Promise<WatchPollResult> {
  return page.evaluate(patterns => {
    const regexes = patterns.map(src => new RegExp(src, 'i'))
    const isRefusal = (text: string): boolean => regexes.some(r => r.test(text))
    const host = document.querySelector('paraphraser-embed') as (Element & Record<string, unknown>) | null
    const root = host?.shadowRoot
    if (!host || !root) return { missingControls: true, missingOutput: true, refused: false, done: false, outputText: '' }
    const alerts = Array.from(root.querySelectorAll('[role="alert"]'))
      .filter(el => !(el as HTMLElement).hidden && (el.textContent ?? '').trim() !== '')
      .map(el => el.textContent ?? '')
      .join('\n')
    const boxes = [root.querySelector('#paraphraser-input-box') ?? root.querySelector('[contenteditable="true"]'), root.querySelector('#paraphraser-output-box')]
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let notices = ''
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (!boxes.some(box => box?.contains(node))) notices += node.textContent ?? ''
    if (isRefusal(alerts) || isRefusal(notices)) return { missingControls: false, missingOutput: false, refused: true, done: false, outputText: '' }
    const submit = (root.querySelector('[data-testid="pphr/input_footer/paraphrase_button"]') ??
      Array.from(root.querySelectorAll('button')).find(btn => /^(paraphrase|rephrase)$/i.test((btn.textContent ?? '').trim()))) as HTMLButtonElement | null
    if (!submit) return { missingControls: true, missingOutput: false, refused: false, done: false, outputText: '' }
    const output = root.querySelector('#paraphraser-output-box') as HTMLElement | null
    const state = (host.__mercuryCopyeditState as { beforeOutput: string; sawBusy: boolean } | undefined) ?? { beforeOutput: '', sawBusy: false }
    const loadingText = /\b\d+\s*\/\s*\d+\s+Paraphrased\b/i.test(notices)
    if (submit.disabled || loadingText) state.sawBusy = true
    const isBusy = submit.disabled || loadingText
    const outputText = (output?.innerText ?? '').trim()
    if (!isBusy && state.sawBusy && !output) return { missingControls: false, missingOutput: true, refused: false, done: false, outputText: '' }
    if (!isBusy && output && outputText !== '' && outputText !== state.beforeOutput) return { missingControls: false, missingOutput: false, refused: false, done: true, outputText }
    return { missingControls: false, missingOutput: !output, refused: false, done: false, outputText }
  }, [...REFUSAL_PATTERN_SOURCES])
}

async function cleanupObserver(page: Page): Promise<void> {
  try {
    if (page.isClosed()) return
    await page.evaluate(() => {
      const host = document.querySelector('paraphraser-embed') as (Element & Record<string, unknown>) | null
      const observer = host?.__mercuryCopyeditObserver as { disconnect(): void } | undefined
      observer?.disconnect()
      if (host) {
        delete host.__mercuryCopyeditObserver
        delete host.__mercuryCopyeditState
      }
    })
  } catch (error) {
    passedOver(error)
  }
}

export async function paraphraseChunk(
  page: Page,
  chunk: string,
  targetOrigin: string,
  rewriteTimeoutMs: number,
  signal: AbortSignal,
): Promise<ParaphraseReply> {
  const selected = await selectFluency(page)
  if (!selected.ok) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
  if (selected.changed) {
    await sleep(SETTLE_MS, signal)
    if (signal.aborted) throw abortReason(signal)
  }
  const filled = await fillInput(page, chunk, signal)
  if (!filled) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }

  let httpRefused = false
  let connectionLost = false
  const onResponse = (res: HTTPResponse): void => {
    const status = res.status()
    if ((status === 403 || status === 429 || status >= 500) && isWidgetHost(res.url(), targetOrigin)) httpRefused = true
  }
  const onFailed = (req: HTTPRequest): void => {
    if (isWidgetHost(req.url(), targetOrigin) && isConnectionError(req.failure()?.errorText ?? '')) connectionLost = true
  }
  page.on('response', onResponse)
  page.on('requestfailed', onFailed)
  try {
    const submitted = await armAndSubmit(page)
    if (!submitted) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
    const deadline = Date.now() + rewriteTimeoutMs
    while (Date.now() < deadline) {
      if (signal.aborted) throw abortReason(signal)
      if (connectionLost) return { ok: false, sentence: NO_CONNECTION_SENTENCE }
      if (await humanCheckShown(page)) return { ok: false, sentence: HUMAN_CHECK_SENTENCE }
      if (httpRefused) return { ok: false, sentence: REFUSED_SENTENCE }
      const poll = await pollSubmission(page)
      if (connectionLost) return { ok: false, sentence: NO_CONNECTION_SENTENCE }
      if (poll.refused || httpRefused) return { ok: false, sentence: REFUSED_SENTENCE }
      if (poll.missingControls) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
      if (poll.done) return { ok: true, text: poll.outputText }
      if (poll.missingOutput && Date.now() + 400 >= deadline) return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
      await sleep(POLL_MS, signal)
      if (signal.aborted) throw abortReason(signal)
    }
    if (connectionLost) return { ok: false, sentence: NO_CONNECTION_SENTENCE }
    if (await humanCheckShown(page)) return { ok: false, sentence: HUMAN_CHECK_SENTENCE }
    if (httpRefused) return { ok: false, sentence: REFUSED_SENTENCE }
    return { ok: false, sentence: CHANGED_SHAPE_SENTENCE }
  } finally {
    page.off('response', onResponse)
    page.off('requestfailed', onFailed)
    await cleanupObserver(page)
  }
}
