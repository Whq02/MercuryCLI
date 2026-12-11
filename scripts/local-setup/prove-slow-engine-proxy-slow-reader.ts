#!/usr/bin/env bun
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const at = process.argv.indexOf('--dist')
const DIST = resolve(at >= 0 ? process.argv[at + 1]! : (process.env.MERCURY_DIST ?? 'dist/mercury.mjs'))
const RULE = "the streaming branch of the chat proxy in runServe (src/models/local-engine/server/serve.ts) pauses llama.cpp's reply while the client's response is full"
const MIB = 1024 ** 2
const STREAM_BYTES = 64 * MIB
const HELD_BOUND = 16 * MIB
const WAIT_MS = 120_000

const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${RULE}`}`)
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolvePort(typeof address === 'object' && address !== null ? address.port : 18899))
    })
  })
}

function seedCache(root: string): void {
  const base = join(root, `models--${QWEN2B.repo.replace('/', '--')}`)
  for (const target of [join(base, 'blobs', QWEN2B.sha256), join(base, 'snapshots', QWEN2B.revision, QWEN2B.file)]) {
    mkdirSync(dirname(target), { recursive: true })
    const fd = openSync(target, 'w')
    ftruncateSync(fd, QWEN2B.bytes)
    closeSync(fd)
  }
}

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = flag => args[args.indexOf(flag) + 1]
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --fit on --fit-target --fit-ctx --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  console.log('Available devices:')
  console.log('  MTL0: Apple M1 (5461 MiB, 5461 MiB free)')
  process.exit(0)
}
if (args.includes('-lv')) process.exit(1)
const total = Number(process.env.STAND_IN_STREAM_BYTES)
const note = row => appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(row) + '\\n')
const line = n => 'data: ' + JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: { content: String(n).padStart(8, '0') + 'x'.repeat(900) }, finish_reason: null }] }) + '\\n\\n'
const server = createServer((request, response) => {
  if (request.method === 'GET') {
    response.setHeader('content-type', 'application/json')
    response.end(request.url === '/props' ? JSON.stringify({ default_generation_settings: { n_ctx: Number(after('--ctx-size')) } }) : '{"status":"ok"}')
    return
  }
  request.resume()
  request.on('end', () => {
    let sent = 0
    let n = 0
    let over = false
    let stalled
    response.on('close', () => {
      clearTimeout(stalled)
      if (!over) note({ event: 'cut', sent })
    })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const pump = () => {
      while (sent < total) {
        const text = line(n++)
        sent += Buffer.byteLength(text)
        if (response.write(text)) continue
        stalled = setTimeout(() => note({ event: 'held', sent }), 1000)
        response.once('drain', () => {
          clearTimeout(stalled)
          pump()
        })
        return
      }
      over = true
      note({ event: 'sent-all', sent, lines: n })
      response.write('data: ' + JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [], usage: { prompt_tokens: 12, completion_tokens: n, total_tokens: n + 12 }, timings: { cache_n: 7 } }) + '\\n\\n')
      response.end('data: [DONE]\\n\\n')
    }
    pump()
  })
})
server.listen(Number(after('--port')), '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
`

type Row = { event: 'held' | 'sent-all' | 'cut'; sent: number; lines?: number }
type Engine = { child: ChildProcess; port: number; said: () => string; rows: () => Row[]; stop: () => Promise<void> }

async function startEngine(dir: string, root: string): Promise<Engine> {
  const home = join(dir, 'home')
  const cfg = join(dir, 'cfg')
  const bin = join(dir, 'bin')
  const capture = join(dir, 'upstream.jsonl')
  for (const made of [home, cfg, bin]) mkdirSync(made, { recursive: true })
  const script = join(bin, 'stand-in.mjs')
  writeFileSync(script, STAND_IN)
  writeLlamaServerStandIn(bin, script)
  const port = await freePort()
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    MERCURY_CONFIG_DIR: cfg,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    HF_HUB_CACHE: root,
    HF_ENDPOINT: 'http://127.0.0.1:1',
    STAND_IN_CAPTURE: capture,
    STAND_IN_STREAM_BYTES: String(STREAM_BYTES),
    PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
    ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1' }),
  }
  const child = spawn(nodeBinPath(), [DIST, '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(port), '--drain-seconds', '1'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  child.stdout!.on('data', chunk => (said += String(chunk)))
  child.stderr!.on('data', chunk => (said += String(chunk)))
  const deadline = Date.now() + WAIT_MS
  while (!said.includes('serving ') && child.exitCode === null && Date.now() < deadline) await new Promise(done => setTimeout(done, 50))
  return {
    child,
    port,
    said: () => said,
    rows: () => (existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(text => JSON.parse(text) as Row) : []),
    stop: async () => {
      if (child.exitCode !== null) return
      const gone = new Promise(done => child.once('exit', done))
      child.kill('SIGTERM')
      const hard = setTimeout(() => child.kill('SIGKILL'), 10_000)
      await gone
      clearTimeout(hard)
    },
  }
}

function unchunked(raw: Buffer): string {
  const parts: Buffer[] = []
  let at = raw.indexOf('\r\n\r\n') + 4
  for (;;) {
    const lineEnd = raw.indexOf('\r\n', at)
    const size = lineEnd < 0 ? 0 : Number.parseInt(raw.subarray(at, lineEnd).toString('latin1'), 16)
    if (!(size > 0)) return Buffer.concat(parts).toString('utf8')
    parts.push(raw.subarray(lineEnd + 2, lineEnd + 2 + size))
    at = lineEnd + 2 + size + 2
  }
}

function ask(port: number): { socket: Socket; got: () => number; body: () => string; stopped: Promise<void>; ended: Promise<void> } {
  const body = JSON.stringify({ model: 'fixture', stream: true, messages: [{ role: 'user', content: 'hello' }] })
  const socket = connect(port, '127.0.0.1')
  let got = 0
  const parts: Buffer[] = []
  let stop: () => void = () => undefined
  const stopped = new Promise<void>(done => (stop = done))
  socket.on('data', chunk => {
    if (got === 0) {
      socket.pause()
      stop()
    }
    got += chunk.length
    parts.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  })
  const ended = new Promise<void>(done => {
    socket.once('close', () => done())
    socket.once('error', () => done())
  })
  socket.write(`POST /v1/chat/completions HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncontent-type: application/json\r\naccept: text/event-stream\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  return { socket, got: () => got, body: () => unchunked(Buffer.concat(parts)), stopped, ended }
}

async function until<T>(read: () => T | undefined, ms = WAIT_MS): Promise<T | undefined> {
  const deadline = Date.now() + ms
  for (;;) {
    const found = read()
    if (found !== undefined || Date.now() >= deadline) return found
    await new Promise(done => setTimeout(done, 50))
  }
}

if (!existsSync(DIST)) {
  console.error(`x built bundle absent: ${DIST}; run bun run build.ts first`)
  process.exit(2)
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'engine-proxy-')))
const engines: Engine[] = []
try {
  const root = join(scratch, 'hf')
  seedCache(root)
  const mib = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`

  const slow = await startEngine(join(scratch, 'slow'), root)
  engines.push(slow)
  check('the engine serves the stand-in model', slow.said().includes('serving '), slow.said().slice(-400))
  const reader = ask(slow.port)
  await reader.stopped
  const taken = reader.got()
  const first = await until(() => slow.rows().find(row => row.event === 'held' || row.event === 'sent-all'))
  check(`while the reader has stopped, llama.cpp is held back within ${mib(HELD_BOUND)} of a ${mib(STREAM_BYTES)} reply${first?.event === 'held' ? ` (after ${mib(first.sent)})` : ''}`, first?.event === 'held' && first.sent - taken <= HELD_BOUND, first === undefined ? 'the upstream reported nothing' : `the reader had taken ${mib(taken)}; llama.cpp ${first.event === 'sent-all' ? 'had sent the whole reply, which the proxy was holding' : `was held after ${mib(first.sent)}`}`)
  reader.socket.resume()
  await reader.ended
  const body = reader.body()
  const lines = body.split('\n').filter(row => row.startsWith('data: {"id"'))
  const sentAll = slow.rows().find(row => row.event === 'sent-all')
  check('when the reader takes it up again every line arrives whole and in order', sentAll !== undefined && lines.length === sentAll.lines! + 1 && lines.slice(0, -1).every((row, n) => row.includes(`"content":"${String(n).padStart(8, '0')}x`)) && body.trimEnd().endsWith('data: [DONE]'), `${lines.length} lines for ${sentAll?.lines} sent · the reply ends ${JSON.stringify(body.slice(-40))}`)
  check('the usage line still carries the cached token count the engine adds', lines.at(-1)?.includes('"prompt_tokens_details":{"cached_tokens":7}') === true, `the usage line: ${lines.at(-1)?.slice(0, 300)}`)
  await slow.stop()

  const left = await startEngine(join(scratch, 'left'), root)
  engines.push(left)
  const leaver = ask(left.port)
  await leaver.stopped
  const before = await until(() => left.rows().find(row => row.event === 'held' || row.event === 'sent-all'))
  leaver.socket.destroy()
  const cut = await until(() => left.rows().find(row => row.event === 'cut'), before?.event === 'held' ? WAIT_MS : 3_000)
  check('a reader that stops and then leaves has its request to llama.cpp cut, and the engine says so', before?.event === 'held' && cut !== undefined && (await until(() => (left.said().includes('the client dropped the reply; the request to llama.cpp was cut') ? true : undefined))) === true, `before the reader left llama.cpp ${before?.event === 'held' ? 'was held' : 'had sent the whole reply'} · ${cut === undefined ? 'the request was not cut' : `cut after ${mib(cut.sent)}`} · ${left.said().split('\n').filter(row => row.includes('client')).join(' | ')}`)
  await left.stop()
} finally {
  for (const engine of engines) await engine.stop()
  removeScratch(scratch)
}

console.log(`engine proxy slow reader: ${failures} failed`)
process.exit(failures ? 1 : 0)
