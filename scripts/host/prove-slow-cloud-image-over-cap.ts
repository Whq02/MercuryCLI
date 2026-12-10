import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { crc32, deflateSync } from 'node:zlib'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const CAP_PX = 3000
const GO = proofMark('go')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

function png(side: number, sound = true): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const framed = Buffer.alloc(body.length + 8)
    framed.writeUInt32BE(data.length, 0)
    body.copy(framed, 4)
    framed.writeUInt32BE(crc32(body) >>> 0, body.length + 4)
    return framed
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  const pixels = sound ? deflateSync(Buffer.alloc((side + 1) * side)) : Buffer.from('not a deflate stream, only bytes under a sound header')
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

type Seen = { images: { data: string; side: number }[]; said: string }
const seen: Seen[] = []
let step = 0
let folder = ''
const large = png(6000)
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const sent = Buffer.concat(chunks).toString('utf8')
    const asked = JSON.parse(sent) as { model: string; stream?: boolean }
    const images = (sent.match(/"data":"[A-Za-z0-9+/=]+"/g) ?? []).map(found => found.slice(8, -1)).map(data => ({ data, side: Buffer.from(data.slice(0, 64), 'base64').readUInt32BE(16) }))
    seen.push({ images, said: sent })
    folder ||= /PWD=(\/[A-Za-z0-9/_.-]+)/.exec(sent)?.[1] ?? ''
    const usage = { input_tokens: 1200, output_tokens: 30 }
    if (/PROOF:in-the-cap/.test(sent)) return anthropicReply(response, asked.stream === true, { model: asked.model, usage, text: 'Seen.' })
    const reply = [{ shell: `printf '%s' '${large.toString('base64')}' | base64 -d > shot.png; echo PWD=$PWD` }, { tool: { name: 'Read', input: { file_path: `${folder}/shot.png` } } }, { shell: holdOpen(GO) }][step++] ?? {}
    anthropicReply(response, asked.stream === true, { model: asked.model, usage, ...reply })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud image over the cap', { ANTHROPIC_API_KEY: 'proof-key-image-cap-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const run = box.agent(['--model-budget', '20', '--model', MODEL], 'Read the image.')
  const runner = await run.runner()
  await until('the agent to read its image and wait in its shell', () => step === 3 && rowsOf(run, 'agent').filter(row => (row.row as { type?: string } | undefined)?.type === 'tool_call').length === 3)
  const own = seen.at(-1)!.images
  check(`the agent’s own Read of a 6000 px PNG on the runner still reaches the provider: the runner sized it itself, to no more than ${CAP_PX} px a side, and this computer passed it on`, own.length === 1 && own[0]!.side > 0 && own[0]!.side <= CAP_PX && !seen.at(-1)!.said.includes('sizes no image'), { images: own.map(image => ({ side: image.side, chars: image.data.length })) })

  const carrying = (image: Buffer, words: string): string => box.call(MODEL, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } }, { type: 'text', text: words }])
  const requests = seen.length
  const spent = box.ledger(runner).spentUsd
  const [sound, corrupt] = await box.asRunner(runner, [carrying(large, 'PROOF:over-the-cap'), carrying(png(6000, false), 'PROOF:over-the-cap')])
  const refused = (text: string | undefined): boolean => text !== undefined && text.includes('an image of 6000x6000 px (image/png)') && text.includes(`${CAP_PX} px a side`) && text.includes('sizes no image for a cloud runner') && text.includes('No model request was sent')
  check('a 6000 px PNG a runner sends inline is refused in words that name its size and the limit: no request reaches the provider and nothing is charged', refused(sound?.text) && seen.length === requests && box.ledger(runner).spentUsd === spent, { status: sound?.status, text: sound?.text.slice(0, 700), requests: seen.length - requests, spent, after: box.ledger(runner).spentUsd })
  check('the same header over bytes that are no image is refused the same way, unread', refused(corrupt?.text) && seen.length === requests, { status: corrupt?.status, text: corrupt?.text.slice(0, 700), requests: seen.length - requests })

  const small = png(1000)
  const [within] = await box.asRunner(runner, [carrying(small, 'PROOF:in-the-cap')])
  check('an image inside the limit is passed to the provider byte for byte', within?.status === 200 && seen.at(-1)!.images.length === 1 && seen.at(-1)!.images[0]!.data === small.toString('base64'), { status: within?.status, images: seen.at(-1)!.images.map(image => ({ side: image.side, chars: image.data.length })), sent: small.toString('base64').length })

  const mapped = process.platform === 'linux' ? readFileSync(`/proc/${run.pid}/maps`, 'utf8') : execFileSync('lsof', ['-p', String(run.pid)], { encoding: 'utf8' })
  const libraries = mapped.split('\n').filter(line => /vips|sharp/i.test(line)).map(line => line.trim().split(/\s+/).at(-1))
  check('the process that holds the key has loaded no image library', libraries.length === 0, { libraries })

  await box.sh(`touch ${GO}`)
  const ended = await run.ended
  check('the agent finishes', ended.code === 0 && ended.stray.length === 0, { code: ended.code, stray: ended.stray, err: ended.err.slice(-600) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud image over the cap: this computer decodes no image a runner sends, an image over the request’s limit is refused in words, and the runner’s own sized images pass' : `❌ cloud image over the cap: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
