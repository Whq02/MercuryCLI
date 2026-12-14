#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { builtDist, builtRun, builtWorld } from '../lib/builtProduct.ts'
import { standInMachineEnv, writeLlamaServerStandIn, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WAIT_MS = 90_000
const MIB = 1024 ** 2
const STREAM_BYTES = 64 * MIB
const BACKLOG_BOUND = MIB
const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}
const MAC_8GB = { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1' } as const
const STAND_IN = `import { appendFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = flag => args[args.indexOf(flag) + 1]
const note = row => appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(row) + '\\n')
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --fit on --fit-target --fit-ctx --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  note({ asked: 'list-devices' })
  if (process.env.STAND_IN_DEVICES === 'never') setInterval(() => undefined, 1000)
  else {
    console.log('Available devices:')
    console.log('  MTL0: Apple M1 (5461 MiB, 5461 MiB free)')
    process.exit(0)
  }
} else if (args.includes('-lv')) process.exit(1)
else if (process.env.STAND_IN_STREAM_BYTES !== undefined) {
  const total = Number(process.env.STAND_IN_STREAM_BYTES)
  const line = n => 'data: ' + JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: { content: String(n).padStart(8, '0') + 'x'.repeat(900) }, finish_reason: null }] }) + '\\n\\n'
  const server = createServer((request, response) => {
    if (request.method === 'GET') {
      response.setHeader('content-type', 'application/json')
      response.end(request.url === '/props' ? JSON.stringify({ default_generation_settings: { n_ctx: Number(after('--ctx-size')) }, build_info: 'b13082-fixture', chat_template_caps: { supports_tools: true, supports_tool_calls: true }, chat_template: '<|im_start|>system<tools>{{ tool | tojson }}</tools><tool_call>{"name": <function-name>, "arguments": <args-json-object>}</tool_call><tool_response>{{ message.content }}</tool_response>' }) : '{"status":"ok"}')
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
} else {
  const model = after('--model')
  const found = statSync(model, { throwIfNoEntry: false })
  note({ asked: 'start', args, model, bytes: found?.size ?? null, ino: found?.ino ?? null })
  if (found === undefined) {
    console.error("error: failed to load model '" + model + "'")
    process.exit(1)
  }
  process.exit(42)
}
`
const BACKLOG_PROBE = `const { appendFileSync } = require('node:fs')
const { ServerResponse } = require('node:http')
const write = ServerResponse.prototype.write
let most = 0
ServerResponse.prototype.write = function (...args) {
  const taken = write.apply(this, args)
  if (this.writableLength > most) {
    most = this.writableLength
    appendFileSync(process.env.ENGINE_BACKLOG_CAPTURE, JSON.stringify({ bytes: most }) + '\\n')
  }
  return taken
}
`

type World = ReturnType<typeof builtWorld>
type Start = { asked: 'start'; args: string[]; model: string; bytes: number | null; ino: number | null }
type Row = { asked: 'list-devices' } | Start
type Ran = { status: number | null; out: string; rows: Row[]; starts: Start[] }
type Sent = { event: 'held' | 'sent-all' | 'cut'; sent: number; lines?: number }
type Engine = { port: number; said: () => string; rows: () => Sent[]; backlog: () => number; stop: () => Promise<void> }

let failures = 0
const claim = (rule: string) => (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${rule}`}`)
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

function sparse(path: string, bytes: number): void {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
}

function cacheOf(dir: string, bytes: number): { root: string; blob: string; snapshot: string } {
  const root = join(dir, 'hf')
  const base = join(root, `models--${QWEN2B.repo.replace('/', '--')}`)
  const blob = join(base, 'blobs', QWEN2B.sha256)
  sparse(blob, bytes)
  return { root, blob, snapshot: join(base, 'snapshots', QWEN2B.revision, QWEN2B.file) }
}

function standIn(root: string, machine: StandInMachineSpec = MAC_8GB, more: Record<string, string> = {}): { world: World; capture: string; env: Record<string, string> } {
  const made = builtWorld()
  const bin = join(made.home, 'bin')
  const capture = join(made.home, 'asked.jsonl')
  mkdirSync(bin, { recursive: true })
  const script = join(bin, 'stand-in.mjs')
  writeFileSync(script, STAND_IN)
  writeLlamaServerStandIn(bin, script)
  return {
    world: made,
    capture,
    env: {
      USERPROFILE: made.home,
      HF_HUB_CACHE: root,
      HF_ENDPOINT: 'http://127.0.0.1:1',
      STAND_IN_CAPTURE: capture,
      STAND_IN_DEVICES: 'answer',
      PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
      ...standInMachineEnv(machine),
      ...more,
    },
  }
}

function asked<T>(capture: string): T[] {
  return existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as T) : []
}

async function engine({ world, env, capture }: ReturnType<typeof standIn>, argv: string[]): Promise<Ran> {
  const ran = await builtRun(['--local-engine', ...argv], { world, timeoutMs: WAIT_MS, env })
  const rows = asked<Row>(capture)
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, rows, starts: rows.filter((row): row is Start => row.asked === 'start') }
}

async function startEngine(root: string): Promise<Engine> {
  const { world, capture, env } = standIn(root, MAC_8GB, { STAND_IN_STREAM_BYTES: String(STREAM_BYTES) })
  const port = await freePort()
  const probe = join(world.home, 'response-backlog.cjs')
  const backlog = join(world.home, 'response-backlog.jsonl')
  writeFileSync(probe, BACKLOG_PROBE)
  const child: ChildProcess = spawn(nodeBinPath(), ['--require', probe, builtDist(), '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(port), '--drain-seconds', '1.15'], { env: { ...world.env, MERCURY_CREDENTIAL_STORE: 'file', ...env, ENGINE_BACKLOG_CAPTURE: backlog }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  child.stdout!.on('data', chunk => (said += String(chunk)))
  child.stderr!.on('data', chunk => (said += String(chunk)))
  const exited = new Promise<void>(done => child.once('exit', () => done()))
  const deadline = Date.now() + WAIT_MS
  while (!said.includes('serving ') && !childEnded(child) && Date.now() < deadline) await new Promise(done => setTimeout(done, 50))
  return {
    port,
    said: () => said,
    rows: () => asked<Sent>(capture),
    backlog: () => asked<{ bytes: number }>(backlog).at(-1)?.bytes ?? 0,
    stop: async () => {
      if (childEnded(child)) return
      child.kill('SIGTERM')
      const hard = setTimeout(() => child.kill('SIGKILL'), 10_000)
      await exited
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

const serveArgs = async (...more: string[]): Promise<string[]> => ['serve', QWEN2B.repo, '--context', '32768', '--port', String(await freePort()), ...more]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-engine-door-')))
const engines: Engine[] = []
try {
  claim('childEnded in scripts/lib/processGroup.ts checks both ways a child can end')(
    'a child stopped by a signal has ended just as one that returned an exit code has',
    childEnded({ exitCode: null, signalCode: 'SIGTERM' }) && childEnded({ exitCode: 0, signalCode: null }) && !childEnded({ exitCode: null, signalCode: null }),
  )
  const cached = cacheOf(join(scratch, 'cached'), QWEN2B.bytes)
  sparse(cached.snapshot, QWEN2B.bytes)
  {
    const check = claim('admitLocalEngineStart in src/models/local-fit/gate.ts admits or refuses a start before runServe (src/models/local-engine/server/serve.ts) spawns llama.cpp')
    const [short, critical, warning] = await Promise.all([
      engine(standIn(cached.root, { ...MAC_8GB, freeRamGib: 0.8, memoryPressureLevel: 1 }), await serveArgs()),
      engine(standIn(cached.root, { ...MAC_8GB, memoryPressureLevel: 4 }), await serveArgs()),
      engine(standIn(cached.root, { ...MAC_8GB, memoryPressureLevel: 2 }), await serveArgs()),
    ])
    check('on an 8 GB Mac with 0.8 GiB free, mercury --local-engine serve of Qwen3.5 2B at 32k says what is short and that the start is refused, and starts no llama-server', short.status === 1 && short.starts.length === 0 && short.out.includes('free 0.9 GiB more') && short.out.includes('the start is refused until that much is free'), `status=${short.status} starts=${short.starts.length} out=${short.out.slice(0, 300)}`)
    check('with 6.0 GiB free and macOS at critical memory pressure (level 4), it refuses and starts no llama-server', critical.status === 1 && critical.starts.length === 0 && critical.out.includes('macOS reports critical memory pressure right now'), `status=${critical.status} starts=${critical.starts.length} out=${critical.out.slice(0, 300)}`)
    check('with 6.0 GiB free and macOS at warning memory pressure (level 2), it starts llama-server', warning.starts.length === 1, `status=${warning.status} starts=${warning.starts.length} out=${warning.out.slice(0, 300)}`)
  }
  {
    const check = claim('runServe (src/models/local-engine/server/serve.ts) hands its --backend to resolveLlamaServer (src/models/local-engine/server/llama.ts), which reads --list-devices only for a start that may use a GPU')
    const asks = (rows: Row[]): string => rows.map(row => row.asked).join(' → ') || 'nothing'
    const [cpu, auto] = await Promise.all([
      engine(standIn(cached.root, MAC_8GB, { STAND_IN_DEVICES: 'never' }), await serveArgs('--backend', 'cpu')),
      engine(standIn(cached.root), await serveArgs('--backend', 'auto')),
    ])
    const cpuStart = cpu.rows.find(row => row.asked === 'start')
    check('--backend cpu starts llama.cpp on the CPU without asking it for its devices, though that question would never be answered', cpuStart !== undefined && cpuStart.asked === 'start' && cpuStart.args.join(' ').includes('--device none') && !cpu.rows.some(row => row.asked === 'list-devices'), `llama-server was asked: ${asks(cpu.rows)} · ${cpu.out.slice(-200)}`)
    const autoStart = auto.rows.find(row => row.asked === 'start')
    check('--backend auto still asks for the devices first and starts on the GPU they name', auto.rows[0]?.asked === 'list-devices' && autoStart !== undefined && autoStart.asked === 'start' && autoStart.args.join(' ').includes('--n-gpu-layers all'), `llama-server was asked: ${asks(auto.rows)} · ${auto.out.slice(-200)}`)
  }
  {
    const check = claim('runServe in src/models/local-engine/server/serve.ts places the snapshot path through ggufLaunchFile of src/models/local-engine/server/pull.ts before llama.cpp is started')
    const whole = cacheOf(join(scratch, 'whole'), QWEN2B.bytes)
    const installed = standIn(whole.root)
    const listed = await engine(installed, ['models'])
    check('a whole blob with no snapshot folder is listed as on disk', listed.status === 0 && listed.out.includes(`${QWEN2B.repo}:`) && listed.out.split('\n').find(line => line.startsWith(QWEN2B.repo))!.endsWith('on disk'), listed.out.slice(0, 300))
    const blobBefore = statSync(whole.blob)
    const served = await engine(installed, await serveArgs())
    const start = served.starts.at(-1)
    check('serve starts llama.cpp on a model file that is there, with every byte of the blob', start !== undefined && start.model === whole.snapshot && start.bytes === QWEN2B.bytes, `llama.cpp was started ${served.starts.length} time(s)${start !== undefined ? ` on ${start.model} (${start.bytes === null ? 'no such file' : `${start.bytes} bytes`})` : ''} · ${served.out.slice(-300)}`)
    check('nothing was downloaded or rewritten: the blob is the file it was', statSync(whole.blob).ino === blobBefore.ino && statSync(whole.blob).mtimeMs === blobBefore.mtimeMs && statSync(whole.snapshot, { throwIfNoEntry: false })?.size === QWEN2B.bytes, `blob inode ${blobBefore.ino} → ${statSync(whole.blob).ino} · snapshot ${statSync(whole.snapshot, { throwIfNoEntry: false })?.size ?? 'absent'}`)
    if (process.platform !== 'win32') {
      const dangling = cacheOf(join(scratch, 'dangling'), QWEN2B.bytes)
      mkdirSync(dirname(dangling.snapshot), { recursive: true })
      symlinkSync('../../blobs/gone', dangling.snapshot)
      const relinked = await engine(standIn(dangling.root), await serveArgs())
      check('a snapshot link that points at nothing is replaced before llama.cpp is started', relinked.starts.at(-1)?.bytes === QWEN2B.bytes && !existsSync(join(dirname(dangling.blob), 'gone')), `started on ${relinked.starts.at(-1)?.model} (${relinked.starts.at(-1)?.bytes ?? 'no such file'}) · ${relinked.out.slice(-300)}`)
    }
    const part = cacheOf(join(scratch, 'part'), QWEN2B.bytes - 1)
    const refused = await engine(standIn(part.root), await serveArgs())
    check('a blob one byte short is still refused as not in the cache, and llama.cpp is not started', refused.status === 1 && refused.starts.length === 0 && refused.out.includes('is not in the Hugging Face cache'), `status ${refused.status} · starts ${refused.starts.length} · ${refused.out.slice(0, 300)}`)
  }
  {
    const check = claim("the streaming branch of the chat proxy in runServe (src/models/local-engine/server/serve.ts) pauses llama.cpp's reply while the client's response is full")
    const mib = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`

    const slow = await startEngine(cached.root)
    engines.push(slow)
    const left = await startEngine(cached.root)
    engines.push(left)
    const leaver = ask(left.port)
    check('the engine serves the stand-in model', slow.said().includes('serving '), slow.said().slice(-400))
    const listing = await fetch(`http://127.0.0.1:${slow.port}/v1/models`, { signal: AbortSignal.timeout(WAIT_MS) }).then(response => response.json()) as { data?: { separate_tool_template?: boolean }[] }
    check('the engine reports a template that can show new tools at the search result', listing.data?.[0]?.separate_tool_template === true, JSON.stringify(listing))
    const reader = ask(slow.port)
    await reader.stopped
    const taken = reader.got()
    const first = await until(() => slow.rows().find(row => row.event === 'held' || row.event === 'sent-all'))
    const backlog = slow.backlog()
    check(`while the reader has stopped, llama.cpp is held back and the engine's response holds within ${mib(BACKLOG_BOUND)} of a ${mib(STREAM_BYTES)} reply${first?.event === 'held' ? ` (llama.cpp after ${mib(first.sent)}, the response holding ${Math.ceil(backlog / 1024)} KiB)` : ''}`, first?.event === 'held' && backlog <= BACKLOG_BOUND, first === undefined ? 'the upstream reported nothing' : `the reader had taken ${mib(taken)}; llama.cpp ${first.event === 'sent-all' ? 'had sent the whole reply' : `was held after ${mib(first.sent)}`}; the engine's response held ${mib(backlog)}`)
    reader.socket.resume()
    await reader.ended
    const body = reader.body()
    const lines = body.split('\n').filter(row => row.startsWith('data: {"id"'))
    const sentAll = slow.rows().find(row => row.event === 'sent-all')
    check('when the reader takes it up again every line arrives whole and in order', sentAll !== undefined && lines.length === sentAll.lines! + 1 && lines.slice(0, -1).every((row, n) => row.includes(`"content":"${String(n).padStart(8, '0')}x`)) && body.trimEnd().endsWith('data: [DONE]'), `${lines.length} lines for ${sentAll?.lines} sent · the reply ends ${JSON.stringify(body.slice(-40))}`)
    check('the usage line still carries the cached token count the engine adds', lines.at(-1)?.includes('"prompt_tokens_details":{"cached_tokens":7}') === true, `the usage line: ${lines.at(-1)?.slice(0, 300)}`)
    await slow.stop()
    if (process.platform !== 'win32') check('on SIGTERM the engine says the exact drain time set at launch', slow.said().includes('may finish within 1.15 s'), slow.said().slice(-400))

    await leaver.stopped
    const before = await until(() => left.rows().find(row => row.event === 'held' || row.event === 'sent-all'))
    leaver.socket.destroy()
    const cut = await until(() => left.rows().find(row => row.event === 'cut'), before?.event === 'held' ? WAIT_MS : 3_000)
    check('a reader that stops and then leaves has its request to llama.cpp cut, and the engine says so', before?.event === 'held' && cut !== undefined && (await until(() => (left.said().includes('the client dropped the reply; the request to llama.cpp was cut') ? true : undefined))) === true, `before the reader left llama.cpp ${before?.event === 'held' ? 'was held' : 'had sent the whole reply'} · ${cut === undefined ? 'the request was not cut' : `cut after ${mib(cut.sent)}`} · ${left.said().split('\n').filter(row => row.includes('client')).join(' | ')}`)
    await left.stop()
  }
} finally {
  for (const engine of engines) await engine.stop()
  removeScratch(scratch)
}

console.log(`local engine door: ${failures} failed`)
process.exit(failures ? 1 : 0)
