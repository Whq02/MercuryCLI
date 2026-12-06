#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import type http from 'node:http'
import { Connection } from 'puppeteer-core/internal/cdp/Connection.js'
import { check, finish, lead, pageOf, requireBrowser, run, section, serve } from './harness.ts'

await requireBrowser()
process.env.MERCURY_MODEL = 'claude-opus-4-8'

const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  const url = new URL(req.url ?? '/', 'http://fixture')
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  if (url.pathname === '/noise') {
    res.end(
      `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>noise</title><body style="margin:0"><canvas id="c"></canvas><button id="hit" style="position:fixed;left:600px;top:380px;width:80px;height:40px" onclick="document.title='hit'">hit</button><script>const c=document.getElementById('c');c.width=innerWidth*devicePixelRatio;c.height=innerHeight*devicePixelRatio;c.style.width=innerWidth+'px';c.style.height=innerHeight+'px';const g=c.getContext('2d');const d=g.createImageData(c.width,c.height);for(let i=0;i<d.data.length;i++)d.data[i]=i%4===3?255:(i*2654435761>>>((i%13)+3))&255;g.putImageData(d,0,0)</script>`,
    )
    return
  }
  res.end(
    '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>scale</title><body style="margin:0"><div id="box" style="width:100px;height:50px;background:#246"></div><div style="height:1950px"></div>',
  )
}
const A = await serve(27285, handler)

const size = (file: string): [number, number] => {
  if (!existsSync(file)) return [0, 0]
  const bytes = readFileSync(file)
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  for (let at = 2; at + 9 < bytes.length; ) {
    const marker = bytes[at + 1]!
    if (bytes[at] === 0xff && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)]
    at += 2 + bytes.readUInt16BE(at + 2)
  }
  return [0, 0]
}
const fileOf = (result: string): string => /screenshot: (\S+\.png)/.exec(result)?.[1] ?? ''
const noteOf = (result: string): string => / — the image is .*$/.exec(result.split('\n')[0] ?? '')?.[0] ?? ''

section('S0 control: where image pixels are CSS pixels the answer is today’s (holds on the parent too)')
{
  const opened = await run({ op: 'open', url: `${A.origin}/` })
  check('the fixture opens', opened.outcome === 'succeeded', opened.result)
  const shot = await run({ op: 'screenshot', label: 'plain' })
  const file = fileOf(shot.result)
  check('a 1280x800 page at scale 1 answers in today’s words', shot.outcome === 'succeeded' && shot.result === `screenshot: ${file} (${A.origin}/, viewport 1280x800)` && JSON.stringify(size(file)) === '[1280,800]', shot.result)
}

section('S1 a plain scale: the saved image has more pixels than the page has CSS pixels')
{
  await run({ op: 'viewport', width: 600, height: 400, deviceScaleFactor: 2 })
  const shot = await run({ op: 'screenshot', label: 'scale2' })
  check('[E6] the answer says the factor', JSON.stringify(size(fileOf(shot.result))) === '[1200,800]' && noteOf(shot.result) === ' — the image is 1200x800 px for 600x400 CSS px: 1 image px = 0.5 CSS px', shot.result)
  await run({ op: 'viewport', width: 1280, height: 800 })
  const back = await run({ op: 'screenshot', label: 'scale1' })
  check('[E6] and says nothing once they are equal again', noteOf(back.result) === '', back.result)
}

section('S2 a device: the viewport, an element and the full page')
{
  await run({ op: 'viewport', emulation: { device: 'Pixel 5' } })
  const view = await run({ op: 'screenshot', label: 'device' })
  check('[E6][B03] the viewport image of a 3x device', JSON.stringify(size(fileOf(view.result))) === '[1179,2553]' && noteOf(view.result) === ' — the image is 1179x2553 px for 393x851 CSS px: 1 image px = 0.333333 CSS px', view.result)
  const element = await run({ op: 'screenshot', selector: '#box', label: 'element' })
  check('[B03] an element image', JSON.stringify(size(fileOf(element.result))) === '[300,150]' && noteOf(element.result) === ' — the image is 300x150 px for 100x50 CSS px: 1 image px = 0.333333 CSS px', element.result)
  const full = await run({ op: 'screenshot', fullPage: true, label: 'full' })
  const [fullWidth, fullHeight] = size(fileOf(full.result))
  const [seenWidth, seenHeight] = existsSync(`${fileOf(full.result)}.inline`) ? size(`${fileOf(full.result)}.inline`) : [fullWidth, fullHeight]
  check('[B03] the full page image: the saved file is the whole page at 3x, and the factor is that of the copy that is shown', fullWidth === 1179 && fullHeight === 6000 && noteOf(full.result) === ` — the image is ${seenWidth}x${seenHeight} px for 393x2000 CSS px: 1 image px = ${Number((393 / seenWidth).toPrecision(6))} CSS px horizontally, ${Number((2000 / seenHeight).toPrecision(6))} vertically`, `${full.result} ${fullWidth}x${fullHeight} ${seenWidth}x${seenHeight}`)
  check('the 3x full-page inline copy keeps the existing dimension budget and downscale words', Math.max(seenWidth, seenHeight) <= 3000 && full.result.includes('inlined copy downscaled to the image budget') && seenWidth < fullWidth && seenHeight < fullHeight)
  await run({ op: 'viewport', emulation: { reset: true } })
}

section('S3 the copy a model is shown, downscaled to the image budget')
{
  await run({ op: 'viewport', width: 1280, height: 800, deviceScaleFactor: 2 })
  await run({ op: 'open', url: `${A.origin}/noise` })
  const shot = await run({ op: 'screenshot', label: 'noise' })
  const file = fileOf(shot.result)
  const inline = `${file}.inline`
  const [shownWidth, shownHeight] = existsSync(inline) ? size(inline) : [0, 0]
  const factor = Number((1280 / shownWidth).toPrecision(6))
  check('the saved image is the full one and a downscaled copy is shown', JSON.stringify(size(file)) === '[2560,1600]' && shot.result.includes('inlined copy downscaled to the image budget') && shownWidth > 0 && shownWidth < 2560, `${shot.result} ${shownWidth}x${shownHeight}`)
  check('[E6][B03] the factor is that of the copy the model sees, not of the file', noteOf(shot.result) === ` — the image is ${shownWidth}x${shownHeight} px for 1280x800 CSS px: 1 image px = ${factor} CSS px`, shot.result)
  const centre = { x: 640 * shownWidth / 1280, y: 400 * shownHeight / 800 }
  const clicked = await run({ op: 'click', x: Math.round(centre.x * factor), y: Math.round(centre.y * factor) })
  check('[B03] a point read off that image and multiplied by the factor lands on the control it shows', clicked.outcome === 'succeeded' && (await pageOf().title()) === 'hit', clicked.result)
  process.env.MERCURY_MODEL = 'local/never-listed'
  const textOnly = await run({ op: 'screenshot', label: 'text-only' })
  check('[M12] for a model that takes no image the factor is that of the saved file', !existsSync(`${fileOf(textOnly.result)}.inline`) && noteOf(textOnly.result) === ' — the image is 2560x1600 px for 1280x800 CSS px: 1 image px = 0.5 CSS px', textOnly.result)
}

section('S4 a capture on its own tab: the command it sends, six significant digits, a scale the page never recorded, the full page')
{
  process.env.MERCURY_MODEL = 'claude-opus-4-8'
  const geometryFixture = await serve(27292, (_req, res) => { res.end('<meta name="viewport" content="width=device-width, initial-scale=1"><title>geometry</title><div style="height:2001px"></div>') })
  await run({ op: 'open', tab: 'geometry', url: geometryFixture.origin })
  const commands: string[] = []
  const rawSend = Connection.prototype._rawSend
  Connection.prototype._rawSend = function (this: Connection, ...args: Parameters<typeof rawSend>) { commands.push(args[1]); return rawSend.apply(this, args) } as typeof rawSend
  const plain = await run({ op: 'screenshot', tab: 'geometry', label: 'geometry-plain' })
  check('a default capture sends only the capture command, as before emulation', JSON.stringify(commands.filter(method => !method.startsWith('Target.'))) === '["Page.captureScreenshot"]', JSON.stringify(commands))
  check('a default capture has no factor clause', !plain.result.includes('1 image px'), plain.result)
  for (const scale of [2, 3]) {
    await run({ op: 'viewport', tab: 'geometry', width: 600, height: 400, deviceScaleFactor: scale })
    const answer = await run({ op: 'screenshot', tab: 'geometry', label: `geometry-${scale}` })
    check(`scale ${scale} uses six significant digits`, answer.result.endsWith(`1 image px = ${Number((1 / scale).toPrecision(6))} CSS px`), answer.result)
  }
  await run({ op: 'viewport', tab: 'geometry', width: 601, height: 401, deviceScaleFactor: 3 })
  const realViewport = pageOf(lead, 'geometry').viewport.bind(pageOf(lead, 'geometry'))
  pageOf(lead, 'geometry').viewport = () => { const held = realViewport()!; return { width: held.width, height: held.height } }
  const unrecorded = await run({ op: 'screenshot', tab: 'geometry', label: 'geometry-unrecorded' })
  check('when scale is unrecorded the capture supplies it without assuming one', size(fileOf(unrecorded.result))[0] === 1803 && unrecorded.result.endsWith('1 image px = 0.333333 CSS px'), unrecorded.result)
  pageOf(lead, 'geometry').viewport = realViewport
  const full = await run({ op: 'screenshot', tab: 'geometry', fullPage: true, label: 'geometry-full' })
  check('the full page retains its scale', full.outcome === 'succeeded' && full.result.includes('CSS px: 1 image px = 0.333333 CSS px'), full.result)
  Connection.prototype._rawSend = rawSend
}

await finish('prove-browser-screenshot-scale')
