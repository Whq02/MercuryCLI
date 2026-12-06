import { createServer } from 'node:http'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
const has = key => args.includes(key)
const capture = has('--capture') ? value('--capture') : undefined
const build = has('--stand-in-build') ? value('--stand-in-build') : '12977'
const newFlags = ['--sleep-idle-seconds', '--override-tensor', '--load-mode', '--lazy-mode', '--temp', '--top-p', '--top-k', '--min-p', '--spec-type']
if (has('--version')) {
  console.error(`version: 1.1.1-dev (build ${build}, commit 1579b0254)`)
  process.exit(0)
}
if (has('--help')) {
  const flags = ['--model', '--mmproj', '--alias', '--host', '--port', '--jinja', '--chat-template-file', '--n-gpu-layers', '--ctx-size', '--parallel', '--flash-attn', '--cache-type-k', '--cache-type-v', ...(has('--stand-in-old') ? [] : newFlags)]
  console.log(flags.map(flag => `${flag} N    stand-in`).join('\n'))
  process.exit(0)
}
if (!existsSync(value('--model')) || has('--mmproj') && !existsSync(value('--mmproj'))) process.exit(2)
if (has('-lv')) {
  if (capture) appendFileSync(capture, JSON.stringify({ asked: args }) + '\n')
  const projection = has('--stand-in-projection') ? value('--stand-in-projection') : 'none'
  if (projection === 'exits') process.exit(1)
  const cases = JSON.parse(readFileSync(new URL('./llama-projections.json', import.meta.url), 'utf8')).cases
  const lines = projection === 'silent' ? [] : cases.find(row => row.name === projection)?.lines ?? ['0.00.853.155 I load_tensors: loading model tensors, this can take a while... (load_mode = mmap)']
  for (const line of lines) console.error(line)
  setInterval(() => {}, 60_000)
  await new Promise(() => {})
}
if (capture) appendFileSync(capture, JSON.stringify({ args }) + '\n')
if (has('--fail')) process.exit(3)
const brokenFile = has('--stand-in-broken') ? value('--stand-in-broken') : undefined
const brokenLives = brokenFile && existsSync(brokenFile) ? Number(readFileSync(brokenFile, 'utf8')) : 0
let broken = brokenLives > 0
if (broken) {
  writeFileSync(brokenFile, String(brokenLives - 1))
  console.error('ggml_metal_synchronize: error: command buffer 0 failed with status 5')
  console.error('error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)')
}
const model = value('--alias')
const window = Number(value('--ctx-size'))
const idleMs = has('--sleep-idle-seconds') ? Number(value('--sleep-idle-seconds')) * 1000 : undefined
const wakeMs = has('--stand-in-wake-ms') ? Number(value('--stand-in-wake-ms')) : 0
const sleepAfterMs = has('--stand-in-sleep-after-ms') ? Number(value('--stand-in-sleep-after-ms')) : idleMs
const loadedAt = Date.now() + (has('--stand-in-load-ms') ? Number(value('--stand-in-load-ms')) : 0)
let lastRequestAt = Date.now()
const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ id: 'stand-in', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
const server = createServer(async (req, res) => {
  const json = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
  if (req.url === '/health') return Date.now() < loadedAt ? json({ error: { code: 503, message: 'Loading model', type: 'unavailable_error' } }, 503) : json({ status: 'ok' })
  if (req.url === '/v1/models') return json({ data: [{ id: model, meta: { n_ctx_train: 131072, size: 512 } }] })
  if (req.url === '/props') return json({ default_generation_settings: { n_ctx: window }, modalities: { vision: true } })
  if (req.url === '/models') return json({ data: [] })
  if (req.url === '/v1/chat/completions') {
    let body = ''
    for await (const part of req) body += part
    const request = JSON.parse(body)
    if (brokenFile && existsSync(brokenFile + '.now')) {
      rmSync(brokenFile + '.now')
      broken = true
    }
    const asleep = sleepAfterMs !== undefined && Date.now() - lastRequestAt > sleepAfterMs
    if (capture) appendFileSync(capture, JSON.stringify({ request, asleep, broken }) + '\n')
    if (broken) return json({ error: { code: 500, message: 'Compute error.', type: 'server_error' } }, 500)
    if (asleep) await new Promise(resolve => setTimeout(resolve, wakeMs))
    lastRequestAt = Date.now()
    if (request.stream !== true) return json({ id: 'stand-in', choices: [{ index: 0, message: { role: 'assistant', content: 'ready' }, finish_reason: 'stop' }] })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const last = request.messages.at(-1)
    const tooled = !has('--stand-in-no-tools') && Array.isArray(request.tools) && request.tools.some(tool => tool.function?.name === 'read_file')
    if (tooled && last.role === 'user') {
      res.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n')
      return
    }
    const answer = last.role === 'tool' ? String(last.content).split(/\s+/)[0] : 'ready'
    res.end(chunk({ role: 'assistant', content: answer }) + chunk({}, 'stop') + 'data: [DONE]\n\n')
    return
  }
  res.writeHead(404).end()
})
server.listen(Number(value('--port')), '127.0.0.1')
process.on('SIGTERM', () => { server.close(); process.exit(0) })
