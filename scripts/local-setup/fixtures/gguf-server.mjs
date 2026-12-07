import { createServer } from 'node:http'
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
const has = key => args.includes(key)
const capture = has('--capture') ? value('--capture') : undefined
const build = has('--stand-in-build') ? value('--stand-in-build') : '12977'
const newFlags = ['--sleep-idle-seconds', '--override-tensor', '--load-mode', '--lazy-mode', '--temp', '--top-p', '--top-k', '--min-p', '--spec-type', '--no-mmproj-offload', '--ubatch-size', '--list-devices']
const second = has('--stand-in-engine') && value('--stand-in-engine') === 'second' ? JSON.parse(readFileSync(new URL('./llama-projections.json', import.meta.url), 'utf8')).second : undefined
if (has('--version')) {
  console.error(second?.version ?? `version: 1.1.1-dev (build ${build}, commit ${build === '12977' ? '1579b0254' : build.padStart(9, '0')})`)
  process.exit(0)
}
if (has('--help')) {
  const flags = ['--model', '--mmproj', '--alias', '--host', '--port', '--jinja', '--chat-template-file', '--n-gpu-layers', '--ctx-size', '--parallel', '--flash-attn', '--cache-type-k', '--cache-type-v', ...(has('--stand-in-old') ? [] : newFlags)]
  console.log(flags.map(flag => `${flag} N    stand-in`).join('\n'))
  process.exit(0)
}
if (has('--list-devices')) {
  console.log('Available devices:')
  if (has('--stand-in-device')) console.log(`  ${value('--stand-in-device')}: Stand-in (${value('--stand-in-device-mib')} MiB, ${value('--stand-in-device-mib')} MiB free)`)
  process.exit(0)
}
const readMagic = path => {
  const fd = openSync(path, 'r')
  try {
    const head = Buffer.alloc(4)
    return head.subarray(0, readSync(fd, head, 0, 4, 0)).toString('latin1')
  } finally {
    closeSync(fd)
  }
}
if (!existsSync(value('--model')) || has('--mmproj') && !existsSync(value('--mmproj'))) process.exit(2)
if (has('-lv')) {
  if (capture) appendFileSync(capture, JSON.stringify({ asked: args, file: { bytes: statSync(value('--model')).size, blocks: statSync(value('--model')).blocks, magic: readMagic(value('--model')) } }) + '\n')
  const projection = has('--stand-in-projection') ? value('--stand-in-projection') : 'answers'
  if (projection === 'exits') process.exit(1)
  const kept = JSON.parse(readFileSync(new URL('./llama-projections.json', import.meta.url), 'utf8'))
  const device = has('--stand-in-device-mib') ? Number(value('--stand-in-device-mib')) : 38338
  const verdict = (projected, target) => device - projected >= target ? [`0.00.380.000 I common_params_fit_impl: will leave ${device - projected} >= ${target} MiB of free device memory, no changes needed`] : [`0.00.380.000 I common_params_fit_impl: cannot meet free memory target of ${target} MiB, need to reduce device memory by ${target - (device - projected)} MiB`]
  const window = Number(value('--ctx-size'))
  const cache = value('--cache-type-k')
  const head = has('--spec-type')
  const answers = () => {
    if (!value('--model').includes('Qwen4-35B-A3B')) {
      const tag = has('--stand-in-device') ? value('--stand-in-device') : 'MTL0'
      const context = Math.round((window / 1024) * { f16: 25, q8_0: 13, q4_0: 7 }[cache])
      const compute = 64 + Math.round((window / 1024) * 4)
      const projected = 2000 + context + compute + (head ? 100 + Math.round((window / 1024) * 2) : 0)
      return [
        '0.00.250.000 I common_memory_breakdown_print: | memory breakdown [MiB] | total   free    self   model   context   compute    unaccounted |',
        `0.00.250.000 I common_memory_breakdown_print: |   - ${tag} (Stand-in)   | ${device} = ${device} + (${2000 + context + compute} =  2000 + ${context} + ${compute}) + ${-(2000 + context + compute)} |`,
        `0.00.380.000 I common_params_fit_impl: projected to use ${projected} MiB of device memory vs. ${device} MiB of free device memory`,
        ...verdict(projected, has('--mmproj') ? 1124 : 1024),
      ]
    }
    const today = head && !has('--spec-draft-n-max')
    const key = `${window}.${cache}.d${head ? 1 : 0}${has('--no-mmproj-offload') ? '.cpu' : ''}${has('--ubatch-size') ? '.ub' + value('--ubatch-size') : ''}`
    const lines = today ? (second ?? kept).today[window] : (second ?? kept).lines[key]
    if (lines === undefined || device === 38338) return lines ?? []
    const projected = Number(/projected to use (\d+) MiB/.exec(lines.join('\n'))[1])
    const target = Number(/(?:>= |target of )(\d+) MiB/.exec(lines.join('\n'))[1])
    return lines.filter(line => !/will leave|cannot meet|context size set by user|failed to fit|successfully fit/.test(line)).flatMap(line => (/projected to use/.test(line) ? [line.replace('vs. 38338 MiB', `vs. ${device} MiB`), ...verdict(projected, target)] : [line.replace('38338 = 38338 +', `${device} = ${device} +`)]))
  }
  const lines = projection === 'silent' ? [] : projection === 'other' ? ['0.00.853.155 I load_tensors: loading model tensors, this can take a while... (load_mode = mmap)'] : (kept.cards.find(row => row.name === projection)?.lines ?? answers())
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
