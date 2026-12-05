#!/usr/bin/env node
import http from 'node:http'
import net from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import axios from 'axios'
import * as undici from 'undici'

const bundlePath = process.argv[2]
if (!bundlePath) {
  console.error('usage: node node-transport-lane.mjs <proxy-bundle.mjs>')
  process.exit(2)
}
if (typeof Bun !== 'undefined') {
  console.error('this battery must run under node, not bun')
  process.exit(2)
}

let failures = 0
let skipped = 0
const check = (label, cond, detail = '') => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}
const skip = (label, why) => {
  skipped++
  console.log(`  [SKIP] ${label} — ${why}`)
}
const section = title => console.log(`\n── ${title} ──`)

const target = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end(`ok:${req.url}`)
})
await new Promise(resolve => target.listen(0, '127.0.0.1', resolve))
const targetPort = target.address().port
const targetUrl = `http://127.0.0.1:${targetPort}`

const seen = []
const proxy = http.createServer((req, res) => {
  seen.push({ kind: 'request', url: req.url })
  let upstream
  try {
    upstream = new URL(req.url)
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  const forward = http.request(
    { host: upstream.hostname, port: upstream.port, path: `${upstream.pathname}${upstream.search}`, method: req.method, headers: req.headers },
    r2 => {
      res.writeHead(r2.statusCode ?? 502, r2.headers)
      r2.pipe(res)
    },
  )
  forward.on('error', () => {
    res.writeHead(502)
    res.end()
  })
  req.pipe(forward)
})
proxy.on('connect', (req, clientSocket, head) => {
  seen.push({ kind: 'connect', target: req.url })
  const [host, port] = req.url.split(':')
  const socket = net.connect(Number(port), host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) socket.write(head)
    socket.pipe(clientSocket)
    clientSocket.pipe(socket)
  })
  socket.on('error', () => clientSocket.destroy())
  clientSocket.on('error', () => socket.destroy())
})
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
const proxyPort = proxy.address().port
const proxyUrl = `http://127.0.0.1:${proxyPort}`
const sawTarget = () => seen.some(s => (s.kind === 'connect' && s.target === `127.0.0.1:${targetPort}`) || (s.kind === 'request' && s.url.startsWith(targetUrl)))

const clearProxyEnv = () => {
  for (const name of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'no_proxy', 'NO_PROXY']) delete process.env[name]
}
clearProxyEnv()
delete process.env.MERCURY_CLIENT_CERT
delete process.env.MERCURY_CLIENT_KEY
delete process.env.MERCURY_CLIENT_KEY_PASSPHRASE
delete process.env.MERCURY_PROXY_RESOLVES_HOSTS
delete process.env.NODE_EXTRA_CA_CERTS

const mod = await import(pathToFileURL(bundlePath).href)
const {
  getProxyFetchOptions,
  getApiDispatcher,
  getProxyAgent,
  getWebSocketProxyAgent,
  getWebSocketProxyUrl,
  configureGlobalAgents,
  getAddressFamily,
  clearProxyCache,
  getMTLSAgent,
  clearMTLSCache,
  localFetchOptions,
} = mod

const fetchText = async (url, init) => {
  const response = await undici.fetch(url, init)
  return response.text()
}

section('§0 the direct Node path (no proxy)')
{
  const direct = getProxyFetchOptions({ forAnthropicAPI: true })
  check('no proxy → the explicit API dispatcher (an undici Agent)', direct.dispatcher === getApiDispatcher() && direct.dispatcher?.constructor?.name === 'Agent')
  const before = seen.length
  const body = await fetchText(`${targetUrl}/direct`, { dispatcher: direct.dispatcher })
  check('a direct fetch reaches the target without the fixture', body === 'ok:/direct' && seen.length === before)
}

section('§1 HTTPS_PROXY set → getProxyFetchOptions returns the PROXY dispatcher and traffic traverses the fixture')
{
  process.env.HTTPS_PROXY = proxyUrl
  clearProxyCache()
  const opts = getProxyFetchOptions({ forAnthropicAPI: true })
  check('the dispatcher is the environment-aware proxy dispatcher (EnvHttpProxyAgent)', opts.dispatcher?.constructor?.name === 'EnvHttpProxyAgent', String(opts.dispatcher?.constructor?.name))
  check('…and NOT the direct API dispatcher', opts.dispatcher !== getApiDispatcher())
  check('memoized per URI', getProxyAgent(proxyUrl) === opts.dispatcher)
  const before = seen.length
  const body = await fetchText(`${targetUrl}/via-proxy`, { dispatcher: opts.dispatcher })
  check('the fetch through it reaches the target', body === 'ok:/via-proxy', body)
  check('the fixture saw the request (CONNECT tunnel or absolute-URI request)', seen.length > before && sawTarget(), JSON.stringify(seen.slice(before)))
}

section('§2a configureGlobalAgents() with a proxy installs the global dispatcher + the axios interceptor')
{
  process.env.HTTPS_PROXY = proxyUrl
  clearProxyCache()
  configureGlobalAgents()
  check('undici global dispatcher === the memoized proxy dispatcher', undici.getGlobalDispatcher() === getProxyAgent(proxyUrl))
  check("axios' own proxy support is disabled", axios.defaults.proxy === false)
  let before = seen.length
  const bareBody = await fetchText(`${targetUrl}/bare-undici`)
  check('bare undici fetch() (no dispatcher option) traverses the fixture', bareBody === 'ok:/bare-undici' && seen.length > before, JSON.stringify(seen.slice(before)))
  before = seen.length
  try {
    const platformBody = await (await fetch(`${targetUrl}/bare-platform`)).text()
    check('bare PLATFORM global fetch() traverses the fixture too', platformBody === 'ok:/bare-platform' && seen.length > before, JSON.stringify(seen.slice(before)))
  } catch (err) {
    check('bare PLATFORM global fetch() traverses the fixture too', false, `rejected: ${err?.cause?.code ?? err?.code ?? err?.message}`)
  }
  before = seen.length
  const axiosBody = (await axios.get(`${targetUrl}/axios-global`)).data
  check('a global axios request routes through the tunnelling agent (fixture saw it)', axiosBody === 'ok:/axios-global' && seen.length > before, JSON.stringify(seen.slice(before)))
  configureGlobalAgents()
  const handlers = axios.interceptors.request.handlers.filter(h => h !== null)
  check('re-configuring leaves exactly ONE request interceptor installed', handlers.length === 1, `${handlers.length} handlers`)
}

section('§2b configureGlobalAgents() with mTLS only installs the mTLS dispatcher and the mTLS axios agent')
{
  clearProxyEnv()
  clearProxyCache()
  const dir = mkdtempSync(join(tmpdir(), 'node-lane-mtls-'))
  const certPath = join(dir, 'client.crt')
  const keyPath = join(dir, 'client.key')
  writeFileSync(certPath, '-----BEGIN CERTIFICATE-----\nMIIBfixture\n-----END CERTIFICATE-----\n')
  writeFileSync(keyPath, '-----BEGIN PRIVATE KEY-----\nMIIBfixture\n-----END PRIVATE KEY-----\n')
  process.env.MERCURY_CLIENT_CERT = certPath
  process.env.MERCURY_CLIENT_KEY = keyPath
  clearMTLSCache()
  configureGlobalAgents()
  const global = undici.getGlobalDispatcher()
  check('the global dispatcher is a plain undici Agent (the mTLS dispatcher), not the proxy agent', global?.constructor?.name === 'Agent' && global !== getApiDispatcher(), String(global?.constructor?.name))
  const mtlsAgent = getMTLSAgent()
  check('axios default httpsAgent === the mTLS agent', mtlsAgent !== undefined && axios.defaults.httpsAgent === mtlsAgent)
  check('axios proxy default was reset (not false) on the mTLS-only path', axios.defaults.proxy === undefined)
  const handlers = axios.interceptors.request.handlers.filter(h => h !== null)
  check('the proxy interceptor was ejected', handlers.length === 0, `${handlers.length} handlers`)
  const direct = getProxyFetchOptions({ forAnthropicAPI: true })
  check('fetch options: no proxy → the API dispatcher (which carries the TLS material)', direct.dispatcher === getApiDispatcher())
  delete process.env.MERCURY_CLIENT_CERT
  delete process.env.MERCURY_CLIENT_KEY
  clearMTLSCache()
}

section('§3 the WebSocket path under Node carries a real agent (the tunnelling factory)')
{
  process.env.HTTPS_PROXY = proxyUrl
  clearProxyCache()
  const agent = getWebSocketProxyAgent('wss://example.invalid/socket')
  check('getWebSocketProxyAgent returns an HttpsProxyAgent (tunnelling), not the dispatcher', agent?.constructor?.name === 'HttpsProxyAgent', String(agent?.constructor?.name))
  check('the tunnel connects to the configured proxy', agent?.connectOpts?.host === '127.0.0.1' && agent?.connectOpts?.port === proxyPort)
  check('getWebSocketProxyUrl returns the plain URL (the alternative runtime form)', getWebSocketProxyUrl('wss://example.invalid/socket') === proxyUrl)
  process.env.NO_PROXY = 'example.invalid'
  check('a bypassed host gets NO ws agent and NO ws url', getWebSocketProxyAgent('wss://example.invalid/socket') === undefined && getWebSocketProxyUrl('wss://example.invalid/socket') === undefined)
  delete process.env.NO_PROXY
  process.env.MERCURY_PROXY_RESOLVES_HOSTS = '1'
  clearProxyCache()
  const resolving = getWebSocketProxyAgent('wss://example.invalid/socket')
  const lookup = resolving?.connectOpts?.lookup
  check('under MERCURY_PROXY_RESOLVES_HOSTS the tunnel agent carries a lookup override', typeof lookup === 'function')
  if (typeof lookup === 'function') {
    let got
    lookup('resolve-me.invalid', { family: 'IPv6' }, (err, address, family) => { got = { err, address, family } })
    check('…that hands the hostname back verbatim with the family mapped (IPv6 → 6)', got?.err === null && got?.address === 'resolve-me.invalid' && got?.family === 6, JSON.stringify(got))
  }
  {
    const before = seen.length
    const agentForRequest = getWebSocketProxyAgent('ws://l2c-never-resolves.invalid/x')
    await new Promise(resolve => {
      const req = http.request(
        { host: 'l2c-never-resolves.invalid', port: 80, path: '/x', agent: agentForRequest, timeout: 5000 },
        res => { res.resume(); resolve(undefined) },
      )
      req.on('error', () => resolve(undefined))
      req.on('timeout', () => { req.destroy(); resolve(undefined) })
      req.end()
    })
    const tunnelled = seen.slice(before).some(s2 => s2.kind === 'connect' && s2.target === 'l2c-never-resolves.invalid:80')
    check('resolves-hosts: an unresolvable hostname reaches the proxy VERBATIM (no local DNS)', tunnelled, JSON.stringify(seen.slice(before)))
  }
  delete process.env.MERCURY_PROXY_RESOLVES_HOSTS
  clearProxyCache()
  const plain = getWebSocketProxyAgent('wss://example.invalid/socket')
  check('without the flag no lookup override rides the tunnel agent', plain?.connectOpts?.lookup === undefined)
}

section('§4 the retired AWS proxy binding stays retired')
{
  check('getAWSClientProxyConfig is gone from the proxy surface', mod.getAWSClientProxyConfig === undefined)
}

section('§5 NO_PROXY bypass: a bypassed host does NOT traverse the fixture')
{
  process.env.HTTPS_PROXY = proxyUrl
  process.env.NO_PROXY = '127.0.0.1'
  clearProxyCache()
  const opts = getProxyFetchOptions({ forAnthropicAPI: true })
  check('still the proxy dispatcher (bypass is per request, inside it)', opts.dispatcher?.constructor?.name === 'EnvHttpProxyAgent')
  const before = seen.length
  const body = await fetchText(`${targetUrl}/bypassed`, { dispatcher: opts.dispatcher })
  check('the request still succeeds (direct)', body === 'ok:/bypassed', body)
  check('the fixture did NOT see it', seen.length === before, JSON.stringify(seen.slice(before)))
  if (process.platform === 'win32') {
    skip('NO_PROXY (uppercase) wins over no_proxy for the dispatcher (uppercase-first)', 'on Windows NO_PROXY and no_proxy are one variable (environment names are case-insensitive), so they cannot disagree')
  } else {
    process.env.no_proxy = 'nothing.invalid'
    clearProxyCache()
    const asym = getProxyFetchOptions({ forAnthropicAPI: true })
    const before2 = seen.length
    const body2 = await fetchText(`${targetUrl}/bypassed-upper`, { dispatcher: asym.dispatcher })
    check('NO_PROXY (uppercase) wins over no_proxy for the dispatcher (uppercase-first)', body2 === 'ok:/bypassed-upper' && seen.length === before2, JSON.stringify(seen.slice(before2)))
    delete process.env.no_proxy
  }
  delete process.env.NO_PROXY
}


section('§6 behind a proxy on another host: a fetch, a WebSocket and axios to loopback follow it as in 1.1.2; the local roads\' options go direct')
{
  const elsewhere = 'http://proxy-elsewhere.invalid:3128'
  const reached = async (url, options) => {
    try {
      return await fetchText(url, options)
    } catch (err) {
      return `rejected: ${err?.cause?.code ?? err?.code ?? err?.message}`
    }
  }
  clearProxyEnv()
  process.env.HTTPS_PROXY = elsewhere
  process.env.HTTP_PROXY = elsewhere
  clearProxyCache()
  const plain = await reached(`${targetUrl}/loopback-plain`, { dispatcher: getProxyFetchOptions().dispatcher })
  check('a plain fetch to 127.0.0.1 follows the proxy, as in 1.1.2: it fails at the proxy that cannot be reached', plain !== 'ok:/loopback-plain', plain)
  const loopbacks = ['ws://localhost:1/x', 'ws://127.0.0.1:1/x', 'ws://[::1]:1/x']
  check('the WebSocket chooser hands the proxy for localhost, 127.0.0.1 and [::1], as in 1.1.2', loopbacks.every(url => getWebSocketProxyUrl(url) === elsewhere), JSON.stringify(loopbacks.map(url => getWebSocketProxyUrl(url) ?? null)))
  configureGlobalAgents()
  let viaAxios
  try {
    viaAxios = (await axios.get(`${targetUrl}/loopback-axios`)).data
  } catch (err) {
    viaAxios = `rejected: ${err?.code ?? err?.message}`
  }
  check('axios to 127.0.0.1 follows the proxy too, as in 1.1.2', viaAxios !== 'ok:/loopback-axios', String(viaAxios))
  const local = await reached(`${targetUrl}/loopback-local`, localFetchOptions(`${targetUrl}/loopback-local`))
  check('the local roads\' options for 127.0.0.1 go direct and reach the target', local === 'ok:/loopback-local', local)
  const anyLoopback = ['http://localhost:1/x', 'http://127.0.0.2:1/x', 'http://[::1]:1/x'].map(url => localFetchOptions(url).dispatcher)
  check('…and so do their options for localhost, any 127.x address and [::1]: not the proxy\'s agent, which takes only a hop that leaves this machine', anyLoopback.every(dispatcher => dispatcher !== undefined && dispatcher !== getProxyAgent(elsewhere)), String(anyLoopback.map(dispatcher => dispatcher === getProxyAgent(elsewhere) ? 'proxy' : dispatcher === undefined ? 'none' : 'local')))
  check('their options for a host that is not loopback still carry the proxy', localFetchOptions('http://away.invalid/x').dispatcher === getProxyAgent(elsewhere))
  configureGlobalAgents()
  clearProxyEnv()
  process.env.HTTPS_PROXY = proxyUrl
  process.env.HTTP_PROXY = proxyUrl
  clearProxyCache()
  configureGlobalAgents()
  let before = seen.length
  const kept = await reached(`${targetUrl}/loopback-proxy`, localFetchOptions(`${targetUrl}/loopback-proxy`))
  check('a proxy that is itself on loopback still sees the local roads\' request to 127.0.0.1, as before', kept === 'ok:/loopback-proxy' && seen.length > before, JSON.stringify(seen.slice(before)))
  const sawAway = from => seen.slice(from).some(entry => (entry.kind === 'connect' && entry.target.startsWith('away.invalid')) || (entry.kind === 'request' && entry.url.includes('away.invalid')))
  const tryAway = async () => {
    try {
      await fetchText('http://away.invalid/x', { dispatcher: getProxyFetchOptions().dispatcher })
    } catch {
      return
    }
  }
  before = seen.length
  await tryAway()
  check('a target that is not loopback still goes through that proxy, as before', sawAway(before), JSON.stringify(seen.slice(before)))
  process.env.NO_PROXY = 'away.invalid'
  clearProxyCache()
  before = seen.length
  await tryAway()
  check('NO_PROXY naming the host still sends it direct, as before', !sawAway(before), JSON.stringify(seen.slice(before)))
  process.env.NO_PROXY = '*'
  clearProxyCache()
  before = seen.length
  await tryAway()
  check('NO_PROXY=* still sends every target direct, as before', !sawAway(before) && getWebSocketProxyUrl('wss://away.invalid/x') === undefined, JSON.stringify(seen.slice(before)))
  clearProxyEnv()
  clearProxyCache()
  configureGlobalAgents()
}

section('§7 getAddressFamily over the DNS lookup-options domain')
{
  check('0/4/6 pass through', getAddressFamily({ family: 0 }) === 0 && getAddressFamily({ family: 4 }) === 4 && getAddressFamily({ family: 6 }) === 6)
  check("'IPv6' → 6", getAddressFamily({ family: 'IPv6' }) === 6)
  check("'IPv4' → 4 and undefined → 4", getAddressFamily({ family: 'IPv4' }) === 4 && getAddressFamily({}) === 4)
  let threw = false
  try { getAddressFamily({ family: 5 }) } catch { threw = true }
  check('anything else throws', threw)
}

clearProxyEnv()
clearProxyCache()
await new Promise(resolve => proxy.close(resolve))
await new Promise(resolve => target.close(resolve))
try { await undici.getGlobalDispatcher().close?.() } catch { }

console.log('')
if (failures > 0) {
  console.log(`❌ NODE TRANSPORT LANE RED — ${failures} failing check(s)${skipped ? `, ${skipped} skipped` : ''}`)
  process.exit(1)
}
console.log(`✅ NODE TRANSPORT LANE GREEN${skipped ? ` (${skipped} skipped)` : ''}`)
process.exit(0)
