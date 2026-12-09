#!/usr/bin/env bun
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skipProof } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const PROOF = 'headless/prove-slow-run-waits-for-loading-engine'
if (process.platform === 'win32') skipProof(PROOF, "the stand-in llama-server is a POSIX shell script, and Mercury's engine looks for llama-server.exe on Windows")

const REPO = join(import.meta.dir, '..', '..')
const DIST = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.log(`  [SKIP] ${DIST} absent — build first`)
  process.exit(0)
}
const VENDORED_NODE = vendoredNodeIn(join(DIST, '..'))
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : nodeBinPath()

const REPO_ID = 'unsloth/Qwen3.5-2B-GGUF'
const MODEL = 'qwen3.5-2b'
const OTHER_MODEL = 'qwen3.5-4b'
const GGUF_SHA256 = 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'
const GGUF_BYTES = 1_280_835_840
const ANSWER = 'Danube, Rhine, Seine.'
const PROMPT = 'Name three rivers in Europe on one line.'
const LIST_MS = 20_000
const LOAD_MS = 2_000
const LISTEN_CAP_MS = 10_000
const RUN_CAP_MS = 90_000

const STAND_IN = `import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = name => args[args.indexOf(name) + 1]
if (args.includes('--version')) {
  console.error('version: 13082 (5c28615)')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  await new Promise(resolve => setTimeout(resolve, ${LIST_MS}))
  console.log('Available devices:')
  process.exit(0)
}
const begun = Date.now()
const chunk = (delta, finish = null) => 'data: ' + JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model: after('--alias'), choices: [{ index: 0, delta, finish_reason: finish }] }) + '\\n\\n'
const usage = 'data: ' + JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model: after('--alias'), choices: [], usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } }) + '\\n\\n'
createServer((req, res) => {
  if (Date.now() - begun < ${LOAD_MS}) {
    res.writeHead(503, { 'content-type': 'application/json' })
    return res.end('{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}')
  }
  if (req.url === '/health') return res.end('{"status":"ok"}')
  if (req.url === '/props') return res.end(JSON.stringify({ default_generation_settings: { n_ctx: Number(after('--ctx-size')) } }))
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(chunk({ role: 'assistant' }) + chunk({ content: ${JSON.stringify(ANSWER)} }) + chunk({}, 'stop') + usage + 'data: [DONE]\\n\\n')
  })
}).listen(Number(after('--port')), '127.0.0.1')
console.error('srv  load_model: loading model ' + after('--model'))
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
`

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : ` — ${detail.slice(0, 900)}`}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'run-waits-for-loading-engine-')))
const home = join(scratch, 'home')
const cfg = join(home, '.mercury')
const cwd = join(scratch, 'project')
const runtimeBin = join(home, '.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin')
const blobs = join(home, '.cache', 'huggingface', 'hub', `models--${REPO_ID.replace('/', '--')}`, 'blobs')
for (const dir of [join(cfg, 'tmp'), cwd, runtimeBin, blobs]) mkdirSync(dir, { recursive: true })
writeFileSync(join(cwd, 'README.md'), '# a project\n')
spawnSync('git', ['init', '-q', cwd])
seedFirstRun(cfg, [cwd])
const weights = openSync(join(blobs, GGUF_SHA256), 'w')
ftruncateSync(weights, GGUF_BYTES)
closeSync(weights)
writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
writeFileSync(join(runtimeBin, 'llama-server'), `#!/bin/sh\nexec '${NODE}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
chmodSync(join(runtimeBin, 'llama-server'), 0o755)

function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

function envFor(port: number): Record<string, string> {
  return {
    HOME: home,
    PATH: '/usr/bin:/bin',
    TERM: 'dumb',
    MERCURY_CONFIG_DIR: cfg,
    MERCURY_TMPDIR: join(cfg, 'tmp'),
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: `llamacpp=http://127.0.0.1:${port}`,
  }
}

type Ran = { code: number | null; ms: number; stdout: string; stderr: string; child: ChildProcess; done: Promise<void> }

function start(args: string[], port: number): Ran {
  const begun = Date.now()
  const child = spawn(NODE, [DIST, ...args], { cwd, env: envFor(port), stdio: ['ignore', 'pipe', 'pipe'] })
  const ran: Ran = { code: null, ms: -1, stdout: '', stderr: '', child, done: Promise.resolve() }
  child.stdout?.on('data', chunk => (ran.stdout += String(chunk)))
  child.stderr?.on('data', chunk => (ran.stderr += String(chunk)))
  ran.done = new Promise(resolve =>
    child.once('exit', code => {
      ran.code = code
      ran.ms = Date.now() - begun
      resolve()
    }),
  )
  return ran
}

async function finished(ran: Ran, capMs = RUN_CAP_MS): Promise<Ran> {
  const killer = setTimeout(() => ran.child.kill('SIGKILL'), capMs)
  await ran.done
  clearTimeout(killer)
  return ran
}

async function stopServe(serve: Ran): Promise<void> {
  if (serve.code === null && serve.child.exitCode === null) serve.child.kill('SIGTERM')
  const hard = setTimeout(() => serve.child.kill('SIGKILL'), 10_000)
  await serve.done
  clearTimeout(hard)
}

async function healthAt(port: number): Promise<string> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) })
    return `${response.status} ${(await response.text()).trim()}`
  } catch (error) {
    return `no answer (${(error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name})`
  }
}

async function firstAnswer(port: number, since: number): Promise<{ health: string; ms: number }> {
  let health = await healthAt(port)
  while (health.startsWith('no answer') && Date.now() - since < LISTEN_CAP_MS) {
    await sleep(100)
    health = await healthAt(port)
  }
  return { health, ms: Date.now() - since }
}

const serveArgs = (port: number): string[] => ['--local-engine', 'serve', REPO_ID, '--port', String(port), '--context', '32768']
const loadingLine = (port: number): string => `loading ${MODEL} on Mercury's engine at 127.0.0.1:${port} — gives up after 15m`
const serves: Ran[] = []

try {
  section(`1 · a run that names ${MODEL} once its engine answers, at most ${LISTEN_CAP_MS / 1000} s after its serve, while llama.cpp still starts (${LIST_MS / 1000} s, as a cold Metal start) and loads (${LOAD_MS / 1000} s)`)
  {
    const port = await freePort()
    const since = Date.now()
    const serve = start(serveArgs(port), port)
    serves.push(serve)
    const first = await firstAnswer(port, since)
    console.log(`  /health first answered at ${(first.ms / 1000).toFixed(1)} s: ${first.health}`)
    check(`within ${LISTEN_CAP_MS / 1000} s of its serve command, while llama.cpp still starts, the engine answers /health as loading and names its model`, first.health === `503 {"status":"loading","model":"${MODEL}","served_by":"mercury-llamacpp"}`, `${first.health} at ${first.ms} ms; runServe in src/models/local-engine/server/serve.ts must listen before it resolves llama.cpp and name its model while it loads · the serve said: ${serve.stderr.trim().split('\n').slice(-4).join(' | ')}`)
    const named = start(['run', PROMPT, '--model', `local/${MODEL}`], port)
    const other = start(['run', PROMPT, '--model', `local/${OTHER_MODEL}`], port)
    await Promise.all([finished(named), finished(other)])
    console.log(`  local/${MODEL}: rc ${named.code} after ${(named.ms / 1000).toFixed(1)} s · stdout ${JSON.stringify(named.stdout.trim())} · stderr ${JSON.stringify(named.stderr.trim())}`)
    console.log(`  local/${OTHER_MODEL}: rc ${other.code} after ${(other.ms / 1000).toFixed(1)} s · stderr ${JSON.stringify(other.stderr.trim())}`)
    check(`the run waits for the engine, says on stderr what it waits for and its limit, then answers`, named.code === 0 && named.stdout.trim() === ANSWER && named.stderr.includes(loadingLine(port)), `rc ${named.code} · stdout ${JSON.stringify(named.stdout.trim())} · stderr ${JSON.stringify(named.stderr.trim())}; localCall in src/models/roads/local/localCallModel.ts must wait for an engine whose /health names the model as loading (engineLoading in src/models/roads/local/engineLoading.ts) and a run must print the wait (loadingLineOf in src/daemon/runner/boot/sourceRows.ts)`)
    check(`a run that names another model does not wait for this engine: it is refused as before, without the wait`, other.code === 1 && other.stderr.includes('no local server lists this model') && !other.stderr.includes('loading ') && other.ms < LIST_MS, `rc ${other.code} after ${other.ms} ms · stderr ${JSON.stringify(other.stderr.trim())}`)
    await stopServe(serve)
  }

  section('2 · the same run, and its engine is stopped while it loads')
  {
    const port = await freePort()
    const since = Date.now()
    const serve = start(serveArgs(port), port)
    serves.push(serve)
    await firstAnswer(port, since)
    const named = start(['run', PROMPT, '--model', `local/${MODEL}`], port)
    const toldBy = Date.now() + LIST_MS
    while (!named.stderr.includes(loadingLine(port)) && named.code === null && Date.now() < toldBy) await sleep(100)
    await stopServe(serve)
    await finished(named)
    console.log(`  local/${MODEL}: rc ${named.code} after ${(named.ms / 1000).toFixed(1)} s · stderr ${JSON.stringify(named.stderr.trim())}`)
    check('the run stops waiting when the engine stops and says so', named.code === 1 && named.stderr.includes(loadingLine(port)) && named.stderr.includes(`Mercury's engine at 127.0.0.1:${port} stopped while it was loading ${MODEL}, so the turn was not sent`), `rc ${named.code} · stderr ${JSON.stringify(named.stderr.trim())}; engineLoading in src/models/roads/local/engineLoading.ts must end the wait when /health no longer says the model is loading`)
  }
} finally {
  for (const serve of serves) await stopServe(serve)
  if (failures === 0) removeScratch(scratch)
  else console.log(`\n  [record] the world is kept at ${scratch}`)
}
console.log(`\nprove-run-waits-for-loading-engine: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
