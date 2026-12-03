#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http'
import { createServer, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { startTensorFoldPromptFixture } from '../provider-compat/tensorfoldPromptFixture.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const at = process.argv.indexOf('--dist')
const dist = resolve(at >= 0 ? process.argv[at + 1]! : join(ROOT, 'dist', 'mercury.mjs'))
const node = join(dirname(dist), 'vendor', 'node', ...(process.platform === 'win32' ? ['node.exe'] : ['bin', 'node']))
if (!existsSync(dist) || !existsSync(node)) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}
const ELSEWHERE = 'http://proxy-elsewhere.invalid:3128'
const FIXTURES = join(ROOT, 'scripts', 'provider-compat', 'fixtures', 'llamacpp-single-model')
const MODEL = 'qwen3.5:9b'
const TENSORFOLD_MODEL = 'qwen3.5-2b'
const ASKED = 'what are you'
let failures = 0
const LOCAL_RULE = 'the rule lives in localFetchOptions of src/models/roads/local/localFetch.ts, which a request its road marks localRoad takes in sendCompatRequest of src/models/roads/openaicompat/compatChatClient.ts'
const check = (label: string, ok: boolean, detail = '', where = LOCAL_RULE): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${where}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-model-proxy-')))
const home = join(scratch, 'config')
const cwd = join(scratch, 'work')
mkdirSync(cwd, { recursive: true })
seedFirstRun(home, [cwd])
const freePort = (host: string): Promise<number> => new Promise(done => {
  const probe = createServer()
  probe.listen(0, host, () => {
    const port = (probe.address() as { port: number }).port
    probe.close(() => done(port))
  })
})
const listen = (server: Server, host: string): Promise<number> => new Promise(done => server.listen(0, host, () => done((server.address() as { port: number }).port)))

type Recording = { url: string; seen: string[]; close: () => void }
async function recordingProxy(host: string): Promise<Recording> {
  const seen: string[] = []
  const proxy = createHttpServer((request, response) => {
    seen.push(`${request.method} ${request.url}`)
    const target = new URL(request.url ?? '/')
    const forward = httpRequest({ host: target.hostname, port: Number(target.port), path: target.pathname + target.search, method: request.method, headers: request.headers }, answer => {
      response.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(response)
    })
    forward.on('error', () => {
      response.statusCode = 502
      response.end()
    })
    request.pipe(forward)
  })
  proxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url}`)
    const [target, port] = String(request.url).split(':')
    const upstream = connect(Number(port), target, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
  })
  const port = await listen(proxy, host)
  return { url: `http://${host}:${port}`, seen, close: () => proxy.close() }
}

type Model = { kind: 'ollama' | 'llamacpp' | 'tensorfold'; root: string; chats: () => number; close: () => void }
async function ollama(host: string): Promise<Model> {
  const port = await freePort(host)
  const log = join(scratch, `ollama-${host}-${port}.jsonl`)
  const child = spawn(process.execPath, [join(ROOT, 'scripts', 'local-setup', 'fixtures', 'fake-ollama.ts'), '--host', host, '--port', String(port), '--log', log, '--pulled', MODEL, '--parent-pid', String(process.pid)], { stdio: 'ignore' })
  const root = `http://${host}:${port}`
  for (let tries = 0; tries < 100; tries++) {
    try {
      if ((await fetch(`${root}/api/version`)).ok) break
    } catch {
      void 0
    }
    await new Promise(done => setTimeout(done, 100))
  }
  return { kind: 'ollama', root, chats: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(line => line.includes('/api/chat')).length : 0), close: () => child.kill() }
}
async function llamacpp(host: string): Promise<Model & { heard: string[] }> {
  const bytes = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')
  let chats = 0
  const heard: string[] = []
  const server = createHttpServer((request, response) => {
    heard.push(`${request.method} ${request.url}`)
    let body = ''
    request.on('data', chunk => (body += String(chunk)))
    request.on('end', () => {
      const answer = (type: string, text: string): void => {
        response.writeHead(200, { 'content-type': type })
        response.end(text)
      }
      if (request.method === 'GET' && request.url === '/health') return answer('application/json', bytes('health.json'))
      if (request.method === 'GET' && request.url === '/v1/models') return answer('application/json', bytes('v1-models.json'))
      if (request.method === 'GET' && request.url === '/models') return answer('application/json', bytes('models.json'))
      if (request.method === 'GET' && request.url === '/props') return answer('application/json', bytes('props.json'))
      if (request.method === 'POST' && request.url === '/v1/chat/completions') {
        chats++
        return answer('text/event-stream', bytes('reply.sse'))
      }
      response.writeHead(404)
      response.end()
    })
  })
  const port = await listen(server, host)
  return { kind: 'llamacpp', root: `http://${host}:${port}`, chats: () => chats, heard, close: () => server.close() }
}
function tensorfold(): Model & { background: () => number } {
  const engine = startTensorFoldPromptFixture({ model: TENSORFOLD_MODEL, template: 'after-last-user', capabilities: { prompt_cache: true, warm_turns: false } })
  return { kind: 'tensorfold', root: engine.root, chats: () => engine.requests.filter(request => !request.background).length, background: () => engine.requests.filter(request => request.background).length, close: () => engine.stop() }
}
async function redirecting(model: Model, chatPath: string, to: string): Promise<Model> {
  let chats = 0
  const front = createHttpServer((request, response) => {
    if (request.method === 'POST' && request.url === chatPath) {
      chats++
      request.resume()
      request.on('end', () => {
        response.writeHead(307, { location: to })
        response.end()
      })
      return
    }
    const forward = httpRequest(`${model.root}${request.url ?? '/'}`, { method: request.method, headers: request.headers }, answer => {
      response.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(response)
    })
    forward.on('error', () => {
      response.statusCode = 502
      response.end()
    })
    request.pipe(forward)
  })
  const port = await listen(front, '127.0.0.1')
  return { kind: model.kind, root: `http://127.0.0.1:${port}`, chats: () => chats, close: () => front.close() }
}

type More = { id?: string; env?: NodeJS.ProcessEnv; heldAfterMs?: number; ceilingMs?: number }
async function turn(model: Model, proxy: Recording | string, more: More = {}): Promise<{ answer: string; proxied: string[]; direct: number }> {
  const env: NodeJS.ProcessEnv = { HOME: scratch, PATH: `/usr/bin:/bin:${dirname(node)}`, MERCURY_CONFIG_DIR: home, MERCURY_LOCAL_PROBE_TARGETS: `${model.kind}=${model.root}`, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ...more.env }
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) env[name] = typeof proxy === 'string' ? proxy : proxy.url
  const before = typeof proxy === 'string' ? 0 : proxy.seen.length
  const chatsBefore = model.chats()
  const rows = more.heldAfterMs !== undefined
  const child = spawn(node, [dist, 'run', '--model', more.id ?? `local/${MODEL}`, ...(rows ? ['--input', 'rows', '--format', 'rows'] : [ASKED])], { cwd, env })
  let said = ''
  child.stdout.on('data', chunk => (said += chunk))
  child.stderr.on('data', chunk => (said += chunk))
  const ceiling = setTimeout(() => child.kill('SIGKILL'), more.ceilingMs ?? 120_000)
  if (rows) {
    child.stdin.write(`${JSON.stringify({ type: 'prompt', content: ASKED })}\n`)
    for (let waited = 0; waited < 110_000 && !said.includes('"type":"outcome"'); waited += 100) await new Promise(done => setTimeout(done, 100))
    await new Promise(done => setTimeout(done, more.heldAfterMs))
    child.stdin.end()
  }
  await new Promise(done => child.on('close', done))
  clearTimeout(ceiling)
  return { answer: said.trim(), proxied: typeof proxy === 'string' ? [] : proxy.seen.slice(before), direct: model.chats() - chatsBefore }
}
const answered = (result: { answer: string }, model: Model): boolean => (model.kind === 'ollama' ? result.answer.includes(`heard: ${ASKED}`) : result.answer.length > 0 && !/API Error|no local server/.test(result.answer))

console.log(`local model proxy drive — bundle ${dist} · the proxy on another host is ${ELSEWHERE}, a name that cannot resolve`)
const near = await recordingProxy('127.0.0.1')
const loopOllama = await ollama('127.0.0.1')
const loopLlama = await llamacpp('127.0.0.1')

const offOllama = await turn(loopOllama, ELSEWHERE)
check('a proxy on another host, no NO_PROXY: the Ollama road\'s turn reaches the loopback model direct and answers', offOllama.direct === 1 && answered(offOllama, loopOllama), JSON.stringify({ direct: offOllama.direct, answer: offOllama.answer.slice(-300) }))
const offLlama = await turn(loopLlama, ELSEWHERE)
check('the same on the OpenAI-compatible road (llama.cpp): the turn reaches the loopback model direct and answers', offLlama.direct === 1 && answered(offLlama, loopLlama), JSON.stringify({ direct: offLlama.direct, answer: offLlama.answer.slice(-300) }))
const onLoop = await turn(loopOllama, near)
check('a proxy that is itself on loopback still sees the turn, its chat request included, and the turn answers, as before', onLoop.proxied.some(line => line.includes('/api/chat')) && answered(onLoop, loopOllama), JSON.stringify({ proxied: onLoop.proxied, answer: onLoop.answer.slice(-300) }))

const engine = tensorfold()
const offEngine = await turn(engine, ELSEWHERE, { id: `local/${TENSORFOLD_MODEL}`, heldAfterMs: 4_000 })
check('a proxy on another host: a turn on a TensorFold engine that ends is followed by its read-ahead, and both reach the engine direct', offEngine.direct === 1 && engine.background() >= 1, JSON.stringify({ direct: offEngine.direct, readAhead: engine.background(), answer: offEngine.answer.slice(-300) }), `the read-ahead's options are built by readAhead in src/models/roads/local/tensorfoldPrefill.ts and must carry localRoad; ${LOCAL_RULE}`)

const REDIRECT_RULE = 'a local road\'s hop that leaves this machine is sent through the proxy by stayingHere in src/models/roads/local/localFetch.ts, which marks its failure LeftThisMachine; fetchFailureEvent in src/models/roads/openaicompat/compatChatClient.ts and streamOllamaChat in src/models/roads/local/ollamaChatTransport.ts turn that into the one sentence, not retried'
const NOWHERE = 'http://model-elsewhere.invalid:8099'
const asAway = (url: string): string => url.replace('://127.0.0.1:', '://0.0.0.0:')
const away = await recordingProxy('127.0.0.1')
const awayProxy: Recording = { ...away, url: asAway(away.url) }
const fronts: Model[] = []
for (const model of [loopOllama, loopLlama]) {
  const road = model.kind === 'ollama' ? 'the Ollama road' : 'the OpenAI-compatible road'
  const chatPath = model.kind === 'ollama' ? '/api/chat' : '/v1/chat/completions'
  const lost = `${NOWHERE}${chatPath}`
  const sentence = `redirected this request off this machine to ${lost}`
  if (process.platform === 'win32') console.log(`  [SKIP] ${road}: the rows that stand 0.0.0.0 in for another host; Windows reaches no server at 0.0.0.0`)
  else {
    const there = `${asAway(model.root)}${chatPath}`
    const sender = await redirecting(model, chatPath, there)
    fronts.push(sender)
    const arrivedBefore = model.chats()
    const sent = await turn(sender, awayProxy)
    const arrived = model.chats() - arrivedBefore
    check(`behind a proxy on another host, ${road}: a loopback server whose chat redirects to another host sends nothing there by the direct road; that hop goes by the proxy, as any request to that host does, and the turn answers`, sent.proxied.includes(`POST ${there}`) && arrived === 1 && answered(sent, model), JSON.stringify({ proxied: sent.proxied, arrived, answer: sent.answer.slice(-300) }), REDIRECT_RULE)
    const refused = await redirecting(model, chatPath, lost)
    fronts.push(refused)
    const askedAt = Date.now()
    const answeredNot = await turn(refused, awayProxy, { ceilingMs: 45_000 })
    const tookMs = Date.now() - askedAt
    check(`behind a proxy on another host that answers 502 for a name it cannot resolve, ${road}: a redirect to that name ends the turn at once with one sentence that names the server and that address, and the server is asked once`, refused.chats() === 1 && tookMs < 30_000 && answeredNot.answer.includes(sentence) && answeredNot.proxied.includes(`POST ${lost}`), JSON.stringify({ asked: refused.chats(), tookMs, proxied: answeredNot.proxied, answer: answeredNot.answer.slice(-400) }), REDIRECT_RULE)
  }
  const nowhere = await redirecting(model, chatPath, lost)
  fronts.push(nowhere)
  const askedAt = Date.now()
  const unresolved = await turn(nowhere, ELSEWHERE, { ceilingMs: 45_000 })
  const tookMs = Date.now() - askedAt
  check(`behind a proxy on another host that cannot be reached, ${road}: a redirect to a name that does not resolve ends the turn at once with one sentence that names the server and that address, and the server is asked once`, nowhere.chats() === 1 && tookMs < 30_000 && unresolved.answer.includes(sentence), JSON.stringify({ asked: nowhere.chats(), tookMs, answer: unresolved.answer.slice(-400) }), REDIRECT_RULE)
  const hop = await redirecting(model, chatPath, `${model.root}${chatPath}`)
  fronts.push(hop)
  const hoppedBefore = model.chats()
  const hopped = await turn(hop, ELSEWHERE)
  check(`behind a proxy on another host, ${road}: a loopback server whose chat redirects to another port on this machine is still followed direct, and the turn answers, as before`, model.chats() - hoppedBefore === 1 && answered(hopped, model), JSON.stringify({ arrived: model.chats() - hoppedBefore, answer: hopped.answer.slice(-300) }), REDIRECT_RULE)
}
const endpoint = await llamacpp('127.0.0.1')
writeFileSync(join(home, 'settings.json'), JSON.stringify({ compatProvider: { baseUrl: `${endpoint.root}/v1`, dialect: 'llamacpp' } }))
const asEndpoint: More = { id: `compat/default/${MODEL}`, env: { MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_COMPAT_API_KEY: 'fixture-endpoint-key' } }
await turn(endpoint, ELSEWHERE, asEndpoint)
const ENDPOINT_RULE = "a configured endpoint's probes are sent by src/models/roads/openaicompat/compatProbe.ts and compatPrefill.ts, with getApiFetch and getProxyFetchOptions as every provider's requests are; its chat takes no localRoad"
check('a configured llama.cpp endpoint on this machine follows the proxy whole, as in 1.1.2: behind a proxy on another host it hears nothing, neither its slot read nor its chat', endpoint.heard.length === 0, JSON.stringify(endpoint.heard), ENDPOINT_RULE)
const nearEndpoint = await turn(endpoint, near, asEndpoint)
check('a proxy on this machine sees that endpoint\'s slot read and its chat, as before', nearEndpoint.proxied.some(line => line.includes('/props')) && nearEndpoint.proxied.some(line => line.includes('/v1/chat/completions')), JSON.stringify(nearEndpoint.proxied), ENDPOINT_RULE)

for (const each of [loopOllama, loopLlama, engine, endpoint, ...fronts]) each.close()
near.close()
away.close()
console.log(`\n${failures === 0 ? 'OK' : 'FAIL'} prove-local-model-proxy-drive: ${failures} failure(s)`)
if (failures === 0) rmSync(scratch, { recursive: true, force: true })
else console.log(`world kept for reading: ${scratch}`)
process.exit(failures === 0 ? 0 : 1)
