#!/usr/bin/env bun
import { appendFileSync, existsSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

type PlayedRelease = { build: string; commit: string }
const buildNumber = (release: PlayedRelease): string => release.build.replace(/^b/, '')
const shortCommit = (release: PlayedRelease): string => release.commit.slice(0, 7)
export const fakeLlamaEnv = (release: PlayedRelease): Record<string, string> => ({ FAKE_LLAMA_BUILD: buildNumber(release), FAKE_LLAMA_COMMIT: shortCommit(release) })
export const fakeLlamaVersionLine = (release: PlayedRelease): string => `version: 1.1.1-dev (build ${buildNumber(release)}, commit ${shortCommit(release)})`
export const FAKE_LLAMA_REPLY = 'hello from llama.cpp'
export const FAKE_LLAMA_CPU_DEVICES = 'BLAS: Accelerate (0 MiB, 0 MiB free)'
export const FAKE_LLAMA_TIMINGS = { cache_n: 12, prompt_n: 40, prompt_ms: 210.5, prompt_per_token_ms: 5.26, prompt_per_second: 190.02, predicted_n: 4, predicted_ms: 48.2, predicted_per_token_ms: 12.05, predicted_per_second: 82.99 }

const args = process.argv.slice(2)
const env = process.env

function played(): PlayedRelease {
  const build = env.FAKE_LLAMA_BUILD
  const commit = env.FAKE_LLAMA_COMMIT
  if (build && commit) return { build, commit }
  process.stderr.write('the llama-server stand-in plays the pinned llama.cpp: whoever starts it sets fakeLlamaEnv(LLAMACPP_RELEASE) from src/models/local-engine/server/identity.ts in its environment\n')
  process.exit(2)
}

function flagValue(name: string): string | undefined {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}

function note(text: string): void {
  if (env.FAKE_LLAMA_LOG !== undefined) appendFileSync(env.FAKE_LLAMA_LOG, `${text}\n`)
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise(resolve => {
    let text = ''
    request.on('data', chunk => {
      text += String(chunk)
    })
    request.on('end', () => resolve(text))
  })
}

async function serve(): Promise<void> {
  const port = Number(flagValue('--port') ?? 8080)
  const host = flagValue('--host') ?? '127.0.0.1'
  const alias = flagValue('--alias') ?? 'model'
  const ctx = Number(flagValue('--ctx-size') ?? 4096)
  const loadMs = Number(env.FAKE_LLAMA_LOAD_MS ?? 300)
  const slowMs = Number(env.FAKE_LLAMA_SLOW_MS ?? 0)
  const ingestMs = Number(env.FAKE_LLAMA_INGEST_MS ?? 0)
  const pingMs = Number(env.FAKE_LLAMA_PING_MS ?? 30_000)
  note(`args ${JSON.stringify(args)}`)
  note(`env ${JSON.stringify(Object.keys(env).filter(key => key.startsWith('LLAMA_')).sort())}`)
  const release = played()
  const buildInfo = `b${buildNumber(release)}-${shortCommit(release)}`
  const ready = Date.now() + loadMs
  const usage = { completion_tokens: 4, prompt_tokens: 40, total_tokens: 44, prompt_tokens_details: { cached_tokens: 12 } }
  let broken = false
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${host}:${port}`)
    if (request.method === 'GET' && url.pathname === '/health') {
      if (Date.now() < ready) return json(response, 503, { error: { code: 503, message: 'Loading model', type: 'unavailable_error' } })
      return json(response, 200, { status: 'ok' })
    }
    if (request.method === 'GET' && url.pathname === '/props') return json(response, 200, { default_generation_settings: { n_ctx: ctx, params: {} }, build_info: buildInfo })
    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = await readBody(request)
      note(`request ${body}`)
      if (env.FAKE_LLAMA_BREAK !== undefined && existsSync(env.FAKE_LLAMA_BREAK)) {
        rmSync(env.FAKE_LLAMA_BREAK)
        broken = true
        process.stderr.write('error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)\n')
      }
      if (broken) return json(response, 500, { error: { code: 500, message: 'Compute error.', type: 'server_error' } })
      let parsed: { stream?: boolean } = {}
      try {
        parsed = JSON.parse(body) as { stream?: boolean }
      } catch {
        parsed = {}
      }
      const id = 'chatcmpl-fake-llama'
      const base = { created: 1_700_000_000, id, model: alias, system_fingerprint: buildInfo, object: 'chat.completion.chunk' }
      if (parsed.stream !== true) {
        return json(response, 200, { ...base, object: 'chat.completion', choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: FAKE_LLAMA_REPLY } }], usage, timings: FAKE_LLAMA_TIMINGS })
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      let closed = false
      const gone = (): void => {
        if (!closed && !response.writableEnded) {
          closed = true
          note('client closed before the end')
        }
      }
      response.on('close', gone)
      request.socket.on('close', gone)
      const chunk = (choices: unknown[], extra: Record<string, unknown> = {}): string => `data: ${JSON.stringify({ choices, ...base, ...extra })}\n\n`
      if (ingestMs > 0) {
        response.flushHeaders()
        note(`ingesting ${ingestMs}`)
        const ping = setInterval(() => {
          if (!closed) response.write(':\n\n')
        }, pingMs)
        await new Promise(resolve => setTimeout(resolve, ingestMs))
        clearInterval(ping)
        if (closed) return
        note('ingested')
      }
      response.write(chunk([{ finish_reason: null, index: 0, delta: { role: 'assistant', content: null } }]))
      for (const word of FAKE_LLAMA_REPLY.split(' ')) {
        if (closed || response.destroyed || request.socket.destroyed) {
          gone()
          return
        }
        response.write(chunk([{ finish_reason: null, index: 0, delta: { content: `${word} ` } }]))
        if (env.FAKE_LLAMA_RESET !== undefined && existsSync(env.FAKE_LLAMA_RESET)) {
          rmSync(env.FAKE_LLAMA_RESET)
          await new Promise(resolve => setTimeout(resolve, 50))
          note('reset the stream')
          request.socket.resetAndDestroy()
          return
        }
        if (slowMs > 0) await new Promise(resolve => setTimeout(resolve, slowMs))
      }
      if (closed) return
      response.write(chunk([{ finish_reason: 'stop', index: 0, delta: {} }]))
      response.write(chunk([], { usage, timings: FAKE_LLAMA_TIMINGS }))
      response.write('data: [DONE]\n\n')
      response.end()
      return
    }
    json(response, 404, { error: { code: 404, message: 'File Not Found', type: 'not_found_error' } })
  })
  server.listen(port, host, () => {
    process.stderr.write(`srv  main: server is listening on http://${host}:${port}\n`)
    process.stderr.write(`srv  load_model: loading model '${flagValue('--model') ?? ''}'\n`)
  })
  const stop = (): void => {
    note('stopped')
    server.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

if (!import.meta.main) {
} else if (args[0] === '--version') {
  process.stderr.write(`${fakeLlamaVersionLine(played())}\nbuilt with fake for the proofs\n`)
} else if (args[0] === '--help') {
  const without = (env.FAKE_LLAMA_HELP_WITHOUT ?? '').split(',')
  process.stdout.write(
    [
      '-m,    --model FNAME                    model path to load',
      '-a,    --alias STRING                   set model name aliases',
      '--host HOST                             ip address to listen',
      '--port PORT                             port to listen (default: 8080)',
      '-c,    --ctx-size N                     size of the prompt context',
      '-np,   --parallel N                     number of server slots',
      '--jinja, --no-jinja                     whether to use jinja template engine for chat',
      "-fa,   --flash-attn [on|off|auto]       set Flash Attention use ('on', 'off', or 'auto', default: 'auto')",
      '-ctk,  --cache-type-k TYPE              KV cache data type for K',
      '-ctv,  --cache-type-v TYPE              KV cache data type for V',
      "-dev,  --device <dev1,dev2,..>          comma-separated list of devices to use for offloading (none = don't",
      '                                        offload)',
      '-ngl,  --gpu-layers, --n-gpu-layers N   max. number of layers to store in VRAM, either an exact number,',
      "                                        'auto', or 'all' (default: auto)",
      '-cram, --cache-ram N                    set the maximum cache size in MiB',
      '--ui, --no-ui, --webui, --no-webui      whether to enable the Web UI',
    ]
      .filter(line => !without.some(flag => flag !== '' && line.includes(flag)))
      .map(line => (without.includes('all') ? line.replace("or 'all' ", '') : line))
      .join('\n') + '\n',
  )
} else if (args[0] === '--list-devices') {
  await new Promise(resolve => setTimeout(resolve, Number(env.FAKE_LLAMA_DEVICES_MS ?? 0)))
  process.stdout.write(`Available devices:\n${(env.FAKE_LLAMA_DEVICES ?? FAKE_LLAMA_CPU_DEVICES).split('|').map(device => `  ${device}`).join('\n')}\n`)
} else if (args.includes('-lv')) {
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined)
  note(`asked ${JSON.stringify(args)}`)
  note(`ask pid ${process.pid}`)
  await new Promise(resolve => setTimeout(resolve, Number(env.FAKE_LLAMA_FIT_MS ?? 0)))
  const device = /^(\S+?): (.*) \((\d+) MiB, (\d+) MiB free\)/.exec((env.FAKE_LLAMA_DEVICES ?? '').split('|')[0] ?? '')
  const projected = Number(Object.fromEntries((env.FAKE_LLAMA_PROJECTED ?? '').split(',').map(row => row.split(':')))[flagValue('--cache-type-k') ?? ''])
  if (device === null || !Number.isFinite(projected)) process.stderr.write('0.00.853.155 I load_tensors: loading model tensors, this can take a while... (load_mode = mmap)\n')
  else {
    const [, tag, name, total, free] = device
    const spare = Number(free) - projected
    process.stderr.write(
      [
        '0.00.250.000 I common_memory_breakdown_print: | memory breakdown [MiB] | total   free    self   model   context   compute    unaccounted |',
        `0.00.250.000 I common_memory_breakdown_print: |   - ${tag} (${name}) | ${total} = ${free} + (${projected} = ${projected} + 0 + 0) + ${-projected} |`,
        `0.00.380.000 I common_params_fit_impl: projected to use ${projected} MiB of device memory vs. ${free} MiB of free device memory`,
        spare >= 1024 ? `0.00.380.000 I common_params_fit_impl: will leave ${spare} >= 1024 MiB of free device memory, no changes needed` : `0.00.380.000 I common_params_fit_impl: cannot meet free memory target of 1024 MiB, need to reduce device memory by ${1024 - spare} MiB`,
      ].join('\n') + '\n',
    )
  }
  setInterval(() => undefined, 60_000)
} else if (args.includes('--model')) {
  if (env.FAKE_LLAMA_DIE === '1') {
    await new Promise(resolve => setTimeout(resolve, Number(env.FAKE_LLAMA_DIE_AFTER_MS ?? 0)))
    process.stderr.write('srv  load_model: failed to load model\nerror: failed to allocate the KV cache (fake)\n')
    process.exit(1)
  }
  await serve()
} else {
  process.stderr.write('usage: llama-server --version | --help | --list-devices | --model FILE [flags]\n')
  process.exit(2)
}
