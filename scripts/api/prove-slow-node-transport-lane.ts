#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from 'node:http2'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtRun } from '../lib/builtProduct.ts'
import { renderTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
const section = (title: string): void => console.log(`\n${title}`)

const tlsDir = mkdtempSync(join(tmpdir(), 'transport-lane-'))
const minted = spawnSync(
  'openssl',
  ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(tlsDir, 'key.pem'), '-out', join(tlsDir, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:edge.invalid'],
  { encoding: 'utf8' },
)
if (minted.status !== 0 || !existsSync(join(tlsDir, 'cert.pem'))) {
  console.error(`❌ TRANSPORT LANE — openssl minted no certificate: ${(minted.error?.message ?? minted.stderr ?? '').trim().slice(0, 200)}`)
  process.exit(1)
}

type EdgeRow = { leg: string; path: string; protocol: string; connection: number }
const edgeRows: EdgeRow[] = []
let connections = 0
const connectionOf = new WeakMap<object, number>()
const ANSWER = 'The edge answered.'
let answered = 0
const edge = createSecureServer({ key: readFileSync(join(tlsDir, 'key.pem')), cert: readFileSync(join(tlsDir, 'cert.pem')), allowHTTP1: true }, (req: Http2ServerRequest, res: Http2ServerResponse) => {
  const socket = req.socket as object
  if (!connectionOf.has(socket)) connectionOf.set(socket, ++connections)
  const path = req.url ?? ''
  edgeRows.push({ leg: path.split('/')[1] ?? '', path, protocol: req.httpVersion === '2.0' ? 'h2' : 'http/1.1', connection: connectionOf.get(socket)! })
  req.resume()
  req.on('end', () => {
    if (path.includes('/v1/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ input_tokens: 10 }))
    } else if (path.includes('/v1/messages')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(renderTurn({ kind: 'text', text: ANSWER }, ++answered))
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    }
  })
})
await new Promise<void>(resolve => edge.listen(0, '127.0.0.1', resolve))
const EDGE = (edge.address() as AddressInfo).port

type Proxy = { url: string; tunnels: string[]; close: () => void }
async function startProxy(): Promise<Proxy> {
  const tunnels: string[] = []
  const open = new Set<Socket>()
  const server = createServer((_req, res) => {
    res.writeHead(502)
    res.end()
  })
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    const target = req.url ?? ''
    tunnels.push(target)
    const port = Number(target.split(':').pop())
    const upstream = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    for (const socket of [client, upstream]) {
      open.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => open.delete(socket))
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    tunnels,
    close: () => {
      for (const socket of open) socket.destroy()
      server.close()
    },
  }
}

async function run(leg: string, env: Record<string, string>): Promise<{ status: number | null; answered: boolean; rows: EdgeRow[]; detail: string }> {
  const ran = await builtRun(['run', 'say it'], { env: { ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: `https://127.0.0.1:${EDGE}/${leg}`, NODE_EXTRA_CA_CERTS: join(tlsDir, 'cert.pem'), ...env }, timeoutMs: 120_000 })
  return { status: ran.status, answered: ran.status === 0 && ran.stdout.includes(ANSWER), rows: edgeRows.filter(row => row.leg === leg), detail: `exit ${ran.status} · ${ran.stderr.trim().slice(-300)}` }
}

const bareFetch = join(tlsDir, 'bare-fetch.cjs')
writeFileSync(bareFetch, `let ran = false
process.on('beforeExit', () => {
  if (ran) return
  ran = true
  ;(async () => {
    for (const method of ['PUT', 'DELETE']) await (await fetch(process.env.BARE_FETCH_URL, { method, headers: { connection: 'close' } })).text()
  })().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
})
`)
type ShortRun = { status: number | null; rows: EdgeRow[]; tunnels: string[]; detail: string }
async function shortPath(leg: string, args: string[], proxy?: { by: 'env' | 'settings'; through: Proxy }): Promise<ShortRun> {
  const env: Record<string, string> = { NODE_OPTIONS: `--require ${bareFetch}`, NODE_EXTRA_CA_CERTS: join(tlsDir, 'cert.pem'), BARE_FETCH_URL: `https://127.0.0.1:${EDGE}/${leg}/fresh` }
  if (proxy?.by === 'env') env.HTTPS_PROXY = proxy.through.url
  if (proxy?.by === 'settings') {
    const home = mkdtempSync(join(tlsDir, `${leg}-`))
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ environment: { values: { HTTPS_PROXY: proxy.through.url } } }))
    env.MERCURY_CONFIG_DIR = home
  }
  const ran = await builtRun(args, { env, timeoutMs: 60_000 })
  const rows = edgeRows.filter(row => row.leg === leg)
  return { status: ran.status, rows, tunnels: proxy?.through.tunnels ?? [], detail: `exit ${ran.status} · ${JSON.stringify(rows)} · tunnels ${JSON.stringify(proxy?.through.tunnels ?? [])} · ${ran.stderr.trim().slice(-300)}` }
}
const SHORT_PATHS: [string, string[]][] = [
  ['job', ['--mercury-host-job', 'no-such-job', '0']],
  ['host', ['host', 'recipes']],
  ['cloud', ['cloud', 'mode']],
  ['daemon', ['daemon', 'status']],
  ['acp', ['acp']],
]

const throughProxy = await startProxy()
const bypassed = await startProxy()
const upperWins = await startProxy()
const resolving = await startProxy()
const shortProxies = await Promise.all(SHORT_PATHS.map(() => startProxy()))
const settingsProxy = await startProxy()
try {
  const [direct, proxied, noProxy, upper, verbatim, job, fromSettings, ...shortProxied] = await Promise.all([
    run('direct', {}),
    run('proxied', { HTTPS_PROXY: throughProxy.url }),
    run('no-proxy', { HTTPS_PROXY: bypassed.url, NO_PROXY: '127.0.0.1' }),
    run('upper', { HTTPS_PROXY: upperWins.url, NO_PROXY: '127.0.0.1', no_proxy: 'elsewhere.invalid' }),
    run('verbatim', { HTTPS_PROXY: resolving.url, MERCURY_PROXY_RESOLVES_HOSTS: '1', ANTHROPIC_BASE_URL: `https://edge.invalid:${EDGE}/verbatim` }),
    shortPath('host-job', SHORT_PATHS[0]![1]),
    shortPath('job-settings', SHORT_PATHS[0]![1], { by: 'settings', through: settingsProxy }),
    ...SHORT_PATHS.map(([leg, args], index) => shortPath(`${leg}-proxied`, args, { by: 'env', through: shortProxies[index]! })),
  ])
  const messages = (rows: EdgeRow[]): EdgeRow[] => rows.filter(row => row.path.includes('/v1/messages'))
  const onlyHttp1 = (rows: EdgeRow[]): boolean => rows.length > 0 && rows.every(row => row.protocol === 'http/1.1')
  const tunnelledHttp1 = (ran: ShortRun): boolean => ran.status === 0 && ran.rows.length === 2 && onlyHttp1(ran.rows) && ran.tunnels.length === 2 && ran.tunnels.every(target => target === `127.0.0.1:${EDGE}`)

  section('§1 the direct road: an edge that offers HTTP/2 is spoken to in HTTP/1.1')
  check('a turn against a TLS edge on loopback is answered', direct.answered && messages(direct.rows).length > 0, direct.detail)
  check('every request of the turn negotiated HTTP/1.1, never h2 (no session to share, so no ERR_HTTP2_STREAM_ERROR)', onlyHttp1(direct.rows), JSON.stringify(direct.rows))

  section('§2 HTTPS_PROXY set: the model traffic traverses the proxy, and the tunnel keeps HTTP/1.1')
  check('the turn is answered through the proxy', proxied.answered && messages(proxied.rows).length > 0, proxied.detail)
  check('the proxy saw a CONNECT tunnel to the edge', throughProxy.tunnels.includes(`127.0.0.1:${EDGE}`), JSON.stringify(throughProxy.tunnels))
  check('tunnelled requests negotiate HTTP/1.1 with the edge', onlyHttp1(proxied.rows), JSON.stringify(proxied.rows))

  section('§3 NO_PROXY: a bypassed host goes direct')
  check('NO_PROXY naming the host: the turn is answered and the proxy saw nothing', noProxy.answered && bypassed.tunnels.length === 0, `${noProxy.detail} · tunnels ${JSON.stringify(bypassed.tunnels)}`)
  check('NO_PROXY (uppercase) wins over no_proxy: the turn is answered and the proxy saw nothing', upper.answered && upperWins.tunnels.length === 0, `${upper.detail} · tunnels ${JSON.stringify(upperWins.tunnels)}`)

  section('§4 MERCURY_PROXY_RESOLVES_HOSTS: a hostname this machine cannot resolve reaches the proxy verbatim')
  check('the proxy saw CONNECT edge.invalid, not an address resolved here', resolving.tunnels.includes(`edge.invalid:${EDGE}`), JSON.stringify(resolving.tunnels))
  check('and the turn is answered through it', verbatim.answered && messages(verbatim.rows).length > 0, verbatim.detail)

  section('§5 the hosting job, which starts on the short path: a bare fetch in it speaks HTTP/1.1 to an edge that offers h2')
  check('the job process ends cleanly after both requests reached the edge', job.status === 0 && job.rows.length === 2, job.detail)
  check('both negotiated HTTP/1.1, each on its own connection', onlyHttp1(job.rows) && job.rows[0]?.connection !== job.rows[1]?.connection, job.detail)

  section('§6 HTTPS_PROXY set: each command that starts on the short path sends its bare fetch through the proxy, in HTTP/1.1')
  SHORT_PATHS.forEach(([, args], index) => check(`mercury ${args.join(' ')}: both requests tunnelled through the proxy and negotiated HTTP/1.1`, tunnelledHttp1(shortProxied[index]!), shortProxied[index]!.detail))

  section('§7 a proxy in the user settings is honoured on the short path as on the session road')
  check('the hosting job with HTTPS_PROXY in settings.json: both requests tunnelled through that proxy and negotiated HTTP/1.1', tunnelledHttp1(fromSettings), fromSettings.detail)
} finally {
  for (const proxy of [throughProxy, bypassed, upperWins, resolving, settingsProxy, ...shortProxies]) proxy.close()
  edge.close()
  removeScratch(tlsDir)
}

console.log(failures === 0 ? '\n✅ NODE TRANSPORT LANE GREEN' : `\n❌ NODE TRANSPORT LANE RED — ${failures} failing check(s); the road is set up in src/platform/network/proxy.ts`)
process.exit(failures === 0 ? 0 : 1)
