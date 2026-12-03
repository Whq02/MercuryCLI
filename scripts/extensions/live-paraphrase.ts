#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import type { Browser, HTTPRequest, Page } from 'puppeteer-core'
import { SAMPLE_PARAGRAPH } from './paraphraseFixture.ts'

if (!process.argv.includes('--send')) {
  console.error('live-paraphrase sends the proof sample paragraph to scribbr.co.uk once and prints what the page did; run it again with --send to do that.')
  process.exit(2)
}
process.env.MERCURY_BROWSER = '1'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const { setCwdState, setOriginalCwd, setProjectRoot } = await import('../../src/boot/process-state/processState.ts')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
const { setBrowserLaunchDriverForProof } = await import('../../src/integrations/browser/browserSession.ts')
const { createParaphraseTools } = await import('../../src/integrations/extensions/bundled/paraphrase/tools.ts')
const { bundledMetadata } = await import('../../src/integrations/extensions/bundled/content.generated.ts')
setCwdState(proofHome)
setOriginalCwd(proofHome)
setProjectRoot(proofHome)
enableConfigs()

const started = Date.now()
const at = (): number => Date.now() - started
const MARKS = ['handoff note', 'handoff%20note', 'handoff+note']
const carries = (text: string): boolean => MARKS.some(mark => text.includes(mark))
type Seen = { at: number; method: string; host: string; path: string; type: string; carriesText: boolean; status?: number; failed?: string }
const requests: Seen[] = []
const seenOf = new Map<HTTPRequest, Seen>()
const timeline: Array<Record<string, unknown>> = []
let finished = false

const READ = (): Record<string, unknown> => {
  const root = document.querySelector('paraphraser-embed')?.shadowRoot ?? null
  const input = (root?.querySelector('#paraphraser-input-box') ?? root?.querySelector('[contenteditable="true"]') ?? null) as HTMLElement | null
  const output = (root?.querySelector('#paraphraser-output-box') ?? null) as HTMLElement | null
  const submit = (root?.querySelector('[data-testid="pphr/input_footer/paraphrase_button"]') ??
    Array.from(root?.querySelectorAll('button') ?? []).find(btn => /^(paraphrase|rephrase)$/i.test((btn.textContent ?? '').trim())) ??
    null) as HTMLButtonElement | null
  const words = (text: string): number => (text.trim() === '' ? 0 : text.trim().split(/\s+/).length)
  let notices = ''
  if (root !== null) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (![input, output].some(box => box?.contains(node))) notices += `${node.textContent ?? ''} `
  }
  const frames = [document, ...(root === null ? [] : [root])].flatMap(scope => Array.from(scope.querySelectorAll('iframe'))).map(frame => {
    const box = frame.getBoundingClientRect()
    const style = getComputedStyle(frame)
    return { src: `${frame.src.replace(/[?#].*$/, '')}${/[?&]size=[a-z]+/.exec(frame.src)?.[0] ?? ''}`, w: Math.round(box.width), h: Math.round(box.height), x: Math.round(box.left), y: Math.round(box.top), visibility: style.visibility, opacity: style.opacity }
  })
  const outputText = (output?.innerText ?? '').trim()
  return {
    url: location.href.replace(/[?#].*$/, ''),
    widget: root !== null,
    fluency: root?.querySelector('[data-testid="pphr/header/modes/fluency"]')?.getAttribute('aria-selected') ?? null,
    inputWords: words(input?.innerText ?? ''),
    outputWords: words(outputText),
    outputHead: outputText.slice(0, 70),
    submit: submit === null ? null : `${(submit.textContent ?? '').trim()}${submit.disabled ? ' (disabled)' : ''}`,
    alerts: Array.from(root?.querySelectorAll('[role="alert"]') ?? []).filter(el => !(el as HTMLElement).hidden && (el.textContent ?? '').trim() !== '').map(el => (el.textContent ?? '').trim()),
    notices: notices.replace(/\s+/g, ' ').trim().slice(0, 400),
    frames,
  }
}

async function sample(page: Page): Promise<void> {
  let last = ''
  while (!finished && !page.isClosed()) {
    const state = await page.evaluate(READ).catch(() => null)
    const key = JSON.stringify(state)
    if (state !== null && key !== last) {
      last = key
      timeline.push({ at: at(), ...state })
    }
    await Bun.sleep(150)
  }
}

function watch(page: Page): void {
  page.on('request', request => {
    let url: URL
    try {
      url = new URL(request.url())
    } catch {
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    const seen: Seen = { at: at(), method: request.method(), host: url.host, path: url.pathname, type: request.resourceType(), carriesText: carries(request.url()) || carries(request.postData() ?? '') }
    requests.push(seen)
    seenOf.set(request, seen)
  })
  page.on('response', response => {
    const seen = seenOf.get(response.request())
    if (seen !== undefined) seen.status = response.status()
  })
  page.on('requestfailed', request => {
    const seen = seenOf.get(request)
    if (seen !== undefined) seen.failed = request.failure()?.errorText ?? 'failed'
  })
  void sample(page)
}

setBrowserLaunchDriverForProof(async options => {
  const browser: Browser = await (await import('puppeteer-core')).default.launch(options)
  for (const page of await browser.pages()) watch(page)
  browser.on('targetcreated', target => {
    void target.page().then(page => {
      if (page !== null) watch(page)
    }, () => undefined)
  })
  return browser
})

const { paraphraseTool } = createParaphraseTools()
let result: Record<string, unknown>
try {
  const out = await paraphraseTool.call({ text: SAMPLE_PARAGRAPH }, { abortController: new AbortController() } as never)
  result = { ok: true, prose: out.data[0].text, check: out.data[1].text }
} catch (error) {
  result = { ok: false, said: error instanceof Error ? error.message : String(error) }
}
finished = true
const hosts: Record<string, number> = {}
for (const seen of requests) hosts[seen.host] = (hosts[seen.host] ?? 0) + 1
const textWentTo = [...new Set(requests.filter(seen => seen.carriesText).map(seen => seen.host))]
const cardNetwork = bundledMetadata.paraphrase?.manifest.needs?.network ?? []
const offTheCard = textWentTo.filter(host => !cardNetwork.includes(host))
console.log(JSON.stringify({
  elapsedMs: at(),
  sentWords: SAMPLE_PARAGRAPH.trim().split(/\s+/).length,
  result,
  hosts,
  textWentTo,
  cardNetwork,
  calls: requests.filter(seen => seen.type === 'xhr' || seen.type === 'fetch' || seen.method !== 'GET'),
  failed: requests.filter(seen => seen.failed !== undefined),
  timeline,
}, null, 1))
if (offTheCard.length > 0) {
  console.error(`The text went to ${offTheCard.join(', ')}, which needs.network in src/integrations/extensions/bundled/paraphrase/mercury-extension.json does not name; add it there and run bun scripts/extensions/gen-bundled.ts.`)
  process.exit(1)
}
process.exit(result.ok === true ? 0 : 1)
