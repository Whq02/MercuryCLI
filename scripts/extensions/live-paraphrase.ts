#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import type { Page } from 'puppeteer-core'
import { SAMPLE_PARAGRAPH, browserRecorder } from './paraphraseFixture.ts'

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
const { readWidget } = await import('../../src/integrations/extensions/bundled/paraphrase/runtime/widget.ts')
const { bundledMetadata } = await import('../../src/integrations/extensions/bundled/content.generated.ts')
setCwdState(proofHome)
setOriginalCwd(proofHome)
setProjectRoot(proofHome)
enableConfigs()

const started = Date.now()
const at = (): number => Date.now() - started
const MARKS = ['handoff note', 'handoff%20note', 'handoff+note']
const timeline: Array<Record<string, unknown>> = []
let finished = false

const FRAMES = (): Array<Record<string, unknown>> => {
  const root = document.querySelector('paraphraser-embed')?.shadowRoot ?? null
  return [document, ...(root === null ? [] : [root])].flatMap(scope => Array.from(scope.querySelectorAll('iframe'))).map(frame => {
    const box = frame.getBoundingClientRect()
    const style = getComputedStyle(frame)
    return { src: `${frame.src.replace(/[?#].*$/, '')}${/[?&]size=[a-z]+/.exec(frame.src)?.[0] ?? ''}`, w: Math.round(box.width), h: Math.round(box.height), x: Math.round(box.left), y: Math.round(box.top), visibility: style.visibility, opacity: style.opacity }
  })
}
const words = (text: string | null): number => (text === null || text.trim() === '' ? 0 : text.trim().split(/\s+/).length)

async function read(page: Page): Promise<Record<string, unknown> | null> {
  const widget = await readWidget(page).catch(() => null)
  if (widget === null) return null
  return {
    url: page.url().replace(/[?#].*$/, ''),
    widget: widget.present,
    fluency: widget.fluency,
    inputWords: words(widget.input),
    outputWords: words(widget.output),
    outputHead: (widget.output ?? '').slice(0, 70),
    submit: widget.submit === null ? null : `${widget.submit.label}${widget.submit.disabled ? ' (disabled)' : ''}`,
    alerts: widget.alerts,
    notices: widget.notices.replace(/\s+/g, ' ').trim().slice(0, 400),
    frames: await page.evaluate(FRAMES).catch(() => []),
  }
}

async function sample(page: Page): Promise<void> {
  let last = ''
  while (!finished && !page.isClosed()) {
    const state = await read(page)
    const key = JSON.stringify(state)
    if (state !== null && key !== last) {
      last = key
      timeline.push({ at: at(), ...state })
    }
    await Bun.sleep(150)
  }
}

const recorder = browserRecorder(MARKS, page => void sample(page))
const { requests } = recorder
setBrowserLaunchDriverForProof(recorder.launch)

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
const unreadBodies: Record<string, number> = {}
for (const seen of requests) if (seen.unreadBody) unreadBodies[seen.host] = (unreadBodies[seen.host] ?? 0) + 1
const cardNetwork = bundledMetadata.paraphrase?.manifest.needs?.network ?? []
const offTheCard = textWentTo.filter(host => !cardNetwork.includes(host))
console.log(JSON.stringify({
  elapsedMs: at(),
  sentWords: SAMPLE_PARAGRAPH.trim().split(/\s+/).length,
  result,
  hosts,
  textWentTo,
  searched: `the URL and the body postData() gives of every page request, and every WebSocket frame a page sent, for ${MARKS.join(', ')}`,
  notSearched: ['bodies postData() does not give, such as a Blob, a stream or a large upload: counted by host in unreadBodies', 'compressed or encoded bodies, searched only as the bytes they were sent in', 'requests a service worker or another process makes'],
  unreadBodies,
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
