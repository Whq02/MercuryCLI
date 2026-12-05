#!/usr/bin/env bun
import './fixtures/loopbackFetch.ts'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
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
function forwardTo(root: string, request: IncomingMessage, response: ServerResponse): void {
  const forward = httpRequest(`${root}${request.url ?? '/'}`, { method: request.method, headers: request.headers }, answer => {
    response.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(response)
  })
  forward.on('error', () => {
    response.statusCode = 502
    response.end()
  })
  request.pipe(forward)
}
async function redirecting(model: Model, chatPath: string, to: string): Promise<Model> {
  let chats = 0
  const front = createHttpServer((request, response) => {
    if (request.method !== 'POST' || request.url !== chatPath) return forwardTo(model.root, request, response)
    chats++
    request.resume()
    request.on('end', () => {
      response.writeHead(307, { location: to })
      response.end()
    })
  })
  const port = await listen(front, '127.0.0.1')
  return { kind: model.kind, root: `http://127.0.0.1:${port}`, chats: () => chats, close: () => front.close() }
}
type Answer = { status: number; headers?: Record<string, string> }
async function scripted(model: Model, chatPath: string, answers: Answer[], holdMs = 0): Promise<{ root: string; asked: number[]; close: () => void }> {
  const asked: number[] = []
  const host = createHttpServer((request, response) => {
    const chat = request.method === 'POST' && (request.url ?? '/').split('?')[0] === chatPath
    if (chat) asked.push(Date.now())
    const next = chat ? answers.shift() : undefined
    if (next === undefined) {
      setTimeout(() => forwardTo(model.root, request, response), chat ? holdMs : 0)
      return
    }
    request.resume()
    request.on('end', () => {
      response.writeHead(next.status, { 'content-type': 'application/json', ...next.headers })
      response.end(JSON.stringify({ error: { message: `the model host answered ${next.status}` } }))
    })
  })
  const port = await listen(host, '127.0.0.1')
  return { root: `http://127.0.0.1:${port}`, asked, close: () => host.close() }
}
async function loadingFront(model: Model, chatPath: string, to: string): Promise<Model & { loadingProbes: number[]; redirectedAt: () => number }> {
  const loadingProbes: number[] = []
  const ollamaRoad = model.kind === 'ollama'
  let redirectedAt = 0
  let chats = 0
  const front = createHttpServer((request, response) => {
    const path = request.url ?? '/'
    if (request.method === 'POST' && path === chatPath) {
      chats++
      request.resume()
      request.on('end', () => {
        redirectedAt = Date.now()
        response.writeHead(307, { location: to })
        response.end()
      })
      return
    }
    if (ollamaRoad && path === '/api/ps') {
      loadingProbes.push(Date.now())
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ models: [] }))
      return
    }
    if (path !== (ollamaRoad ? '/api/tags' : '/health')) return forwardTo(model.root, request, response)
    if (!ollamaRoad) loadingProbes.push(Date.now())
    setTimeout(() => {
      if (ollamaRoad || chats === 0) return forwardTo(model.root, request, response)
      request.resume()
      response.writeHead(503, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 503, message: 'Loading model', type: 'unavailable_error' } }))
    }, 400)
  })
  const port = await listen(front, '127.0.0.1')
  return { kind: model.kind, root: `http://127.0.0.1:${port}`, chats: () => chats, loadingProbes, redirectedAt: () => redirectedAt, close: () => front.close() }
}
const filesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : [])) : [])
const waitRowsOf = (answer: string): Array<{ state?: string; promise?: boolean }> =>
  answer.split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line) as { type?: string; state?: string; promise?: boolean }
      return row.type === 'wait' ? [row] : []
    } catch {
      return []
    }
  })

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
const replied = (result: { answer: string }, model: Model): boolean => result.answer.includes(model.kind === 'ollama' ? `heard: ${ASKED}` : 'Pong')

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

const REDIRECT_RULE = 'a local road\'s hop that leaves this machine is sent through the proxy by stayingHere in src/models/roads/local/localFetch.ts, and its hop.onLeave drops the local road\'s patience in streamCompatChatRaw (compatChatClient.ts) and streamOllamaChat (ollamaChatTransport.ts); its fault is retried by openTurnRetries in src/engine/requests/withRetry.ts as any hosted fault is, and compatChatCallModel ends the turn with the sentence offMachineFault wrote'
const NOWHERE = 'http://model-elsewhere.invalid:8099'
const asAway = (url: string): string => url.replace('://127.0.0.1:', '://0.0.0.0:')
const RECONNECT_QUICKLY = { MERCURY_RECONNECT_SCALE: '0.01', MERCURY_RECONNECT_BUDGET_MINUTES: '0.05' }
const SIGNATURE = 'sig-5e3f9a71c2'
const SENTENCE_RULE = 'the sentence names the address stayingHere in src/models/roads/local/localFetch.ts records in hop.left, which must be the origin and the path of that hop and never its query or fragment'
const WATCH_RULE = 'both local roads watch a local first byte with startLocalIngestWatch in src/models/roads/openaicompat/compatChatClient.ts; hop.onLeave stops it, and its coroutine must read that stop after each await, so a probe that answers after the hop left paints nothing and starts nothing'
const away = await recordingProxy('127.0.0.1')
const awayProxy: Recording = { ...away, url: asAway(away.url) }
const fronts: Array<{ close: () => void }> = []
for (const model of [loopOllama, loopLlama]) {
  const road = model.kind === 'ollama' ? 'the Ollama road' : 'the OpenAI-compatible road'
  const chatPath = model.kind === 'ollama' ? '/api/chat' : '/v1/chat/completions'
  const lost = `${NOWHERE}${chatPath}`
  const sentence = `redirected this request off this machine to ${lost}, where it failed: `
  if (process.platform === 'win32') console.log(`  [SKIP] ${road}: the rows that stand 0.0.0.0 in for another host; Windows reaches no server at 0.0.0.0`)
  else {
    const there = `${asAway(model.root)}${chatPath}`
    const sender = await redirecting(model, chatPath, there)
    fronts.push(sender)
    const arrivedBefore = model.chats()
    const sent = await turn(sender, awayProxy)
    const arrived = model.chats() - arrivedBefore
    check(`behind a proxy on another host, ${road}: a loopback server whose chat redirects to another host sends nothing there by the direct road; that hop goes by the proxy, as any request to that host does, and the turn answers`, sent.proxied.includes(`POST ${there}`) && arrived === 1 && answered(sent, model), JSON.stringify({ proxied: sent.proxied, arrived, answer: sent.answer.slice(-300) }), REDIRECT_RULE)
    const behind = async (answers: Answer[]) => {
      const host = await scripted(model, chatPath, answers)
      const sender = await redirecting(model, chatPath, `${asAway(host.root)}${chatPath}`)
      fronts.push(host, sender)
      const startedAt = Date.now()
      const result = await turn(sender, awayProxy, { ceilingMs: 90_000 })
      return { host, sender, result, tookMs: Date.now() - startedAt, at: `${asAway(host.root)}${chatPath}` }
    }
    const busy = await behind([{ status: 503 }, { status: 503 }])
    check(`behind a proxy on another host, ${road}: a model host there that answers 503 twice and then 200 is retried as a hosted provider's busy answer is, and the turn answers`, busy.host.asked.length === 3 && replied(busy.result, model), JSON.stringify({ hostAsked: busy.host.asked.length, answer: busy.result.answer.slice(-400) }), REDIRECT_RULE)
    const limited = await behind([{ status: 429, headers: { 'retry-after': '1' } }])
    const waitedMs = (limited.host.asked[1] ?? 0) - (limited.host.asked[0] ?? 0)
    check(`behind a proxy on another host, ${road}: a 429 there that asks for one second, then 200: the turn waits that second and answers`, limited.host.asked.length === 2 && waitedMs >= 900 && replied(limited.result, model), JSON.stringify({ hostAsked: limited.host.asked.length, waitedMs, answer: limited.result.answer.slice(-400) }), REDIRECT_RULE)
    const missing = await behind([{ status: 404 }])
    check(`behind a proxy on another host, ${road}: a 404 there ends the turn at once with one sentence that names the server, that address and the 404`, missing.sender.chats() === 1 && missing.host.asked.length === 1 && missing.tookMs < 30_000 && missing.result.answer.includes(`redirected this request off this machine to ${missing.at}, where it failed: HTTP 404`), JSON.stringify({ asked: missing.sender.chats(), tookMs: missing.tookMs, answer: missing.result.answer.slice(-400) }), REDIRECT_RULE)
    const refused = await redirecting(model, chatPath, lost)
    fronts.push(refused)
    const answeredNot = await turn(refused, awayProxy, { ceilingMs: 90_000 })
    check(`behind a proxy on another host that answers 502 for a name it cannot resolve, ${road}: the redirect to that name is retried as a hosted provider's 502 is, and when the retries end the turn ends with one sentence that names the server, that address and the 502`, refused.chats() >= 2 && answeredNot.proxied.filter(line => line === `POST ${lost}`).length === refused.chats() && answeredNot.answer.includes(`${sentence}HTTP 502`), JSON.stringify({ asked: refused.chats(), proxied: answeredNot.proxied, answer: answeredNot.answer.slice(-400) }), REDIRECT_RULE)
    const signed = await scripted(model, chatPath, [{ status: 404 }])
    const signedAt = `${asAway(signed.root)}${chatPath}`
    const signer = await redirecting(model, chatPath, `${signedAt}?${SIGNATURE}=1&exp=1`)
    fronts.push(signed, signer)
    const signedTurn = await turn(signer, awayProxy, { ceilingMs: 90_000 })
    const holding = [home, cwd].flatMap(filesUnder).filter(file => readFileSync(file, 'utf8').includes(SIGNATURE))
    check(`behind a proxy on another host, ${road}: a redirect to a signed address is named in the sentence by its origin and path alone, and neither the output nor any transcript holds the signature`, signedTurn.answer.includes(`redirected this request off this machine to ${signedAt}, where it failed: HTTP 404`) && !signedTurn.answer.includes(SIGNATURE) && holding.length === 0, JSON.stringify({ holding, answer: signedTurn.answer.slice(-400) }), SENTENCE_RULE)
    const slow = await scripted(model, chatPath, [], 7_000)
    const loading = await loadingFront(model, chatPath, `${asAway(slow.root)}${chatPath}`)
    fronts.push(slow, loading)
    const held = await turn(loading, awayProxy, { heldAfterMs: 0, ceilingMs: 90_000 })
    const waits = waitRowsOf(held.answer)
    const hosted = waits.findIndex(row => row.state === 'first_byte' && row.promise !== true)
    const localAfter = hosted < 0 ? [] : waits.slice(hosted + 1).filter(row => row.state === 'loading' || row.promise === true)
    const answeredAt = (slow.asked[0] ?? Infinity) + 7_000
    const probesAfter = loading.loadingProbes.filter(at => at > loading.redirectedAt() + 1_000 && at < answeredAt).length
    check(`behind a proxy on another host, ${road}: a local server whose model is still loading, its loading probe in flight as the chat's hop leaves this machine, paints no local wait after that, is asked no loading probe while the hop is out, and the turn finishes on the hosted budgets`, hosted >= 0 && localAfter.length === 0 && probesAfter === 0 && replied(held, model), JSON.stringify({ waits: waits.map(row => `${row.state}${row.promise === true ? '+promise' : ''}`), probesAfter, probesSinceTheHopLeftMs: loading.loadingProbes.map(at => at - loading.redirectedAt()), answer: held.answer.slice(-300) }), WATCH_RULE)
  }
  const nowhere = await redirecting(model, chatPath, lost)
  fronts.push(nowhere)
  const unresolved = await turn(nowhere, ELSEWHERE, { ceilingMs: 90_000, env: RECONNECT_QUICKLY })
  check(`behind a proxy on another host that cannot be reached, ${road}: the failed connection on the hop to that name is retried as a hosted provider's is (its reconnect ladder, here at MERCURY_RECONNECT_SCALE 0.01 within MERCURY_RECONNECT_BUDGET_MINUTES 0.05), and when the ladder is spent the turn ends with the sentence`, nowhere.chats() >= 2 && unresolved.answer.includes(sentence), JSON.stringify({ asked: nowhere.chats(), answer: unresolved.answer.slice(-400) }), REDIRECT_RULE)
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
