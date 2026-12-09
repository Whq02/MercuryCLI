import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
function check(label: string, ok: boolean, detail = '', hint = ''): void {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}${!ok && hint ? ` — fix: ${hint}` : ''}`)
  if (!ok) failures++
}

const ROOT_FOR_NODE = join(import.meta.dir, '..', '..')

delete process.env.MERCURY_CONNECT_TIMEOUT_MS
delete process.env.MERCURY_CONNECT_TIMEOUT_MS
delete process.env.MERCURY_MAX_CONNECTIONS
delete process.env.MERCURY_MAX_CONNECTIONS
delete process.env.MERCURY_API_TIMEOUT_MS

const proxy = await import('../../src/platform/network/proxy.ts')
const evidence = await import('../../src/engine/request-parts/transportEvidence.ts')
const { apiErrorDetailOf, createSystemAPIErrorMessage } = await import(
  '../../src/engine/message-shapes/systemMessages.ts'
)

console.log('— §1 transport knobs + dispatcher (N-01) —')
{
  const k = proxy.resolveTransportKnobs()
  check('default connect timeout ≥30s (the 10s undici default is dead)', k.connectTimeoutMs >= 30_000, String(k.connectTimeoutMs), 'raise the default connect timeout in resolveTransportKnobs in src/platform/network/proxy.ts')
  check('no connection bound by default: a request never waits in the queue for a socket a streaming reply holds', k.maxConnections === null, String(k.maxConnections), 'resolveTransportKnobs in src/platform/network/proxy.ts must leave maxConnections null unless MERCURY_MAX_CONNECTIONS is set')
  check('headers/body timeouts align with the API budget default (600s)', k.headersTimeoutMs === 600_000 && k.bodyTimeoutMs === 600_000, '', 'resolveTransportKnobs in src/platform/network/proxy.ts must derive headers and body timeouts from the API timeout default')
  check('keep-alive tuned above the undici 4s default', k.keepAliveTimeoutMs >= 10_000, '', 'raise keepAliveTimeoutMs in resolveTransportKnobs in src/platform/network/proxy.ts')

  process.env.MERCURY_CONNECT_TIMEOUT_MS = '45000'
  process.env.MERCURY_MAX_CONNECTIONS = '8'
  process.env.MERCURY_API_TIMEOUT_MS = '120000'
  const o = proxy.resolveTransportKnobs()
  check('MERCURY_CONNECT_TIMEOUT_MS honored', o.connectTimeoutMs === 45_000, '', 'resolveTransportKnobs in src/platform/network/proxy.ts must read MERCURY_CONNECT_TIMEOUT_MS')
  check('MERCURY_MAX_CONNECTIONS honored', o.maxConnections === 8, '', 'resolveTransportKnobs in src/platform/network/proxy.ts must read MERCURY_MAX_CONNECTIONS')
  check('MERCURY_API_TIMEOUT_MS aligns headers/body', o.headersTimeoutMs === 120_000 && o.bodyTimeoutMs === 120_000, '', 'resolveTransportKnobs in src/platform/network/proxy.ts must read MERCURY_API_TIMEOUT_MS for both timeouts')
  delete process.env.MERCURY_CONNECT_TIMEOUT_MS
  delete process.env.MERCURY_MAX_CONNECTIONS
  delete process.env.MERCURY_API_TIMEOUT_MS
}

{
  process.env.MERCURY_CONNECT_TIMEOUT_MS = '400'
  process.env.MERCURY_MAX_CONNECTIONS = '5'
  proxy._resetApiDispatcherForTesting()
  const opts = proxy.buildApiAgentOptions()
  const connect = opts.connect as { timeout?: number }
  check('agent options carry the connect budget', connect.timeout === 400, '', 'buildApiAgentOptions in src/platform/network/proxy.ts must pass the resolved connect timeout')
  check('agent options carry the connection bound', opts.connections === 5, '', 'buildApiAgentOptions in src/platform/network/proxy.ts must pass the resolved maxConnections')
  check(
    'agent options carry aligned headers/body budgets',
    opts.headersTimeout === 600_000 && opts.bodyTimeout === 600_000,
    '',
    'buildApiAgentOptions in src/platform/network/proxy.ts must pass the resolved headers and body timeouts',
  )
  check('getApiDispatcher returns a dispatcher', typeof proxy.getApiDispatcher() === 'object', '', 'getApiDispatcher in src/platform/network/proxy.ts must return the built dispatcher')
  delete process.env.MERCURY_CONNECT_TIMEOUT_MS
  delete process.env.MERCURY_MAX_CONNECTIONS
  proxy._resetApiDispatcherForTesting()
}

function runNodeProbe(script: string): { ok?: boolean; ms?: number; code?: string | null; stderr: string; status: number | null } {
  const res = spawnSync('node', ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 20_000,
  })
  let parsed: { ok?: boolean; ms?: number; code?: string | null } = {}
  try {
    parsed = JSON.parse((res.stdout || '').trim().split('\n').pop() || '{}')
  } catch {
  }
  return { ...parsed, stderr: (res.stderr || '').slice(0, 200), status: res.status }
}
const PROBE_PRELUDE = `
  const { createRequire } = await import('node:module');
  const req = createRequire(${JSON.stringify(join(ROOT_FOR_NODE, 'package.json'))});
  const undici = req('undici');
  const agent = new undici.Agent({ connect: { timeout: 400 } });
  const walk = e => { let n = e, code, hops = 0; while (n && typeof n === 'object' && hops++ < 6) { if (typeof n.code === 'string') code = n.code; n = n.cause; } return code ?? null; };
  const t0 = Date.now();
`
{
  const paired = runNodeProbe(`${PROBE_PRELUDE}
    try {
      await undici.fetch('https://192.0.2.1/unreachable', { dispatcher: agent, signal: AbortSignal.timeout(8000) });
      console.log(JSON.stringify({ ok: true }));
    } catch (e) {
      console.log(JSON.stringify({ ms: Date.now() - t0, code: walk(e) }));
    }
  `)
  check('node child ran the paired live probe', paired.status === 0 && !paired.ok, paired.stderr)
  const NO_ROUTE = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN'])
  if (NO_ROUTE.has(String(paired.code))) {
    console.log(
      `  – [SKIP] connect-budget + transport-class legs — no route to TEST-NET-1 from this box (${paired.code}); both pins need an outbound route`,
    )
  } else {
    check(
      'our connect budget governs under Node (≪ the 10s default)',
      typeof paired.ms === 'number' && paired.ms < 5_000,
      `${paired.ms}ms`,
    )
    check(
      'deepest code names the transport class',
      paired.code === 'UND_ERR_CONNECT_TIMEOUT',
      String(paired.code),
    )
  }

  const tmp = mkdtempSync(join(tmpdir(), 'mercury-transport-truth-'))
  try {
    const entry = join(tmp, 'entry.ts')
    writeFileSync(
      entry,
      [
        `export { configureGlobalAgents, clearProxyCache } from ${JSON.stringify(join(ROOT_FOR_NODE, 'src/platform/network/proxy.ts'))}`,
        `export { clearMTLSCache } from ${JSON.stringify(join(ROOT_FOR_NODE, 'src/platform/network/mtls.ts'))}`,
        '',
      ].join('\n'),
    )
    const built = await Bun.build({
      entrypoints: [entry],
      target: 'node',
      format: 'esm',
      outdir: tmp,
      naming: 'proxy.node.mjs',
      external: ['undici', 'axios', 'https-proxy-agent'],
      plugins: [
        {
          name: 'jsonc-parser-esm-as-dist',
          setup(b) {
            b.onResolve({ filter: /^jsonc-parser$/ }, () => ({
              path: join(ROOT_FOR_NODE, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js'),
            }))
          },
        },
      ],
    })
    const bundlePath = built.outputs[0]?.path ?? ''
    check('bundled proxy.ts for live Node global-dispatcher probe', built.success && bundlePath !== '', built.logs.map(String).join('; ').slice(0, 200))

    const mintCert = (name: string, subj: string, extra: string[] = []): boolean => {
      const r = spawnSync(
        'openssl',
        ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(tmp, `${name}-key.pem`), '-out', join(tmp, `${name}-cert.pem`), '-days', '2', '-subj', subj, ...extra],
        { encoding: 'utf8' },
      )
      return r.status === 0 && existsSync(join(tmp, `${name}-cert.pem`))
    }
    const certsOk =
      mintCert('server', '/CN=127.0.0.1', ['-addext', 'subjectAltName=IP:127.0.0.1']) &&
      mintCert('client', '/CN=mercury-transport-client')
    check('minted fixture server and client certificates', certsOk)

    if (built.success && bundlePath && certsOk) {
      const probeEnv: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: join(tmp, 'server-cert.pem') }
      for (const k of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'no_proxy', 'NO_PROXY', 'MERCURY_CLIENT_CERT', 'MERCURY_CLIENT_KEY', 'MERCURY_CLIENT_KEY_PASSPHRASE']) {
        delete probeEnv[k]
      }
      const probeScript = `
        import http from 'node:http';
        import https from 'node:https';
        import http2 from 'node:http2';
        import net from 'node:net';
        import { readFileSync } from 'node:fs';
        import { pathToFileURL } from 'node:url';
        const { configureGlobalAgents, clearProxyCache, clearMTLSCache } = await import(pathToFileURL(${JSON.stringify(bundlePath)}).href);
        const serverKey = readFileSync(${JSON.stringify(join(tmp, 'server-key.pem'))});
        const serverCert = readFileSync(${JSON.stringify(join(tmp, 'server-cert.pem'))});
        const clientCert = readFileSync(${JSON.stringify(join(tmp, 'client-cert.pem'))});

        const seenDirect = [];
        const h2Server = http2.createSecureServer({ key: serverKey, cert: serverCert, allowHTTP1: true });
        h2Server.on('request', (req, res) => {
          if (req.httpVersion === '2.0') return;
          seenDirect.push({ path: req.url, proto: req.socket.alpnProtocol || 'http/1.1' });
          res.writeHead(200);
          res.end('ok');
        });
        h2Server.on('stream', (stream, headers) => {
          seenDirect.push({ path: headers[':path'], proto: 'h2' });
          stream.respond({ ':status': 200 });
          stream.end('ok');
        });
        await new Promise(r => h2Server.listen(0, '127.0.0.1', r));
        const h2Port = h2Server.address().port;

        let proxyConnects = 0;
        const proxyServer = http.createServer();
        proxyServer.on('connect', (req, clientSocket, head) => {
          proxyConnects++;
          const [host, portStr] = String(req.url).split(':');
          const upstream = net.connect(Number(portStr), host, () => {
            clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
            if (head?.length) upstream.write(head);
            upstream.pipe(clientSocket);
            clientSocket.pipe(upstream);
          });
          upstream.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => upstream.destroy());
        });
        await new Promise(r => proxyServer.listen(0, '127.0.0.1', r));
        const proxyPort = proxyServer.address().port;

        let mtlsSeen = null;
        const mtlsServer = https.createServer({ key: serverKey, cert: serverCert, ca: clientCert, requestCert: true, rejectUnauthorized: true }, (req, res) => {
          const peer = req.socket.getPeerCertificate();
          mtlsSeen = { authorized: req.socket.authorized, cn: peer?.subject?.CN ?? null, httpVersion: req.httpVersion };
          res.writeHead(200);
          res.end('ok');
        });
        await new Promise(r => mtlsServer.listen(0, '127.0.0.1', r));
        const mtlsPort = mtlsServer.address().port;

        try {
          configureGlobalAgents();
          const r1 = await fetch(\`https://127.0.0.1:\${h2Port}/direct\`);
          await r1.text();

          process.env.HTTPS_PROXY = \`http://127.0.0.1:\${proxyPort}\`;
          clearProxyCache();
          configureGlobalAgents();
          const r2 = await fetch(\`https://127.0.0.1:\${h2Port}/via-proxy\`);
          await r2.text();

          delete process.env.HTTPS_PROXY;
          clearProxyCache();
          process.env.MERCURY_CLIENT_CERT = ${JSON.stringify(join(tmp, 'client-cert.pem'))};
          process.env.MERCURY_CLIENT_KEY = ${JSON.stringify(join(tmp, 'client-key.pem'))};
          clearMTLSCache();
          configureGlobalAgents();
          const r3 = await fetch(\`https://127.0.0.1:\${mtlsPort}/mtls\`);
          await r3.text();

          console.log(JSON.stringify({
            direct: seenDirect.find(x => x.path === '/direct') ?? null,
            viaProxy: seenDirect.find(x => x.path === '/via-proxy') ?? null,
            proxyConnects,
            mtls: mtlsSeen,
          }));
        } finally {
          h2Server.close();
          proxyServer.close();
          mtlsServer.close();
        }
      `
      const res = spawnSync('node', ['--input-type=module', '-e', probeScript], {
        cwd: ROOT_FOR_NODE,
        encoding: 'utf8',
        timeout: 20_000,
        env: probeEnv,
      })
      let out: {
        direct?: { proto?: string } | null
        viaProxy?: { proto?: string } | null
        proxyConnects?: number
        mtls?: { authorized?: boolean; cn?: string | null; httpVersion?: string } | null
      } = {}
      try {
        out = JSON.parse((res.stdout || '').trim().split('\n').pop() || '{}')
      } catch {}
      const diag = `rc=${res.status} out=${JSON.stringify(out)} stderr=${(res.stderr || '').trim().slice(0, 200)}`
      check(
        'pinned Node bare fetch honors configureGlobalAgents() direct HTTP/1.1 dispatcher (not h2)',
        res.status === 0 && out.direct?.proto === 'http/1.1',
        diag,
        'configureGlobalAgents in src/platform/network/proxy.ts must install a global dispatcher that Node built-in fetch honors (if a Node security update moved undici global-dispatcher symbols, align undici or the dispatcher install)',
      )
      check(
        'pinned Node bare fetch honors HTTPS_PROXY through the proxy stand-in on HTTP/1.1',
        res.status === 0 && out.proxyConnects === 1 && out.viaProxy?.proto === 'http/1.1',
        diag,
        'configureGlobalAgents in src/platform/network/proxy.ts must install getProxyAgent(proxy) as global dispatcher so bare fetch routes through HTTPS_PROXY',
      )
      check(
        'pinned Node bare fetch presents MERCURY_CLIENT_CERT/KEY to an mTLS server',
        res.status === 0 && out.mtls?.authorized === true && out.mtls?.cn === 'mercury-transport-client' && out.mtls?.httpVersion === '1.1',
        diag,
        'configureGlobalAgents in src/platform/network/proxy.ts must install getTLSFetchOptions().dispatcher as global dispatcher so bare fetch presents client certificates',
      )
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

console.log('— §2 evidence preservation (N-02) —')
{
  const undiciLeaf = Object.assign(new Error('connect ETIMEDOUT'), {
    code: 'UND_ERR_CONNECT_TIMEOUT',
    errno: -60,
    syscall: 'connect',
  })
  const fetchFailed = new TypeError('fetch failed', { cause: undiciLeaf })
  const sdkErr = Object.assign(new Error('Connection error.'), {
    name: 'APIConnectionError',
    cause: fetchFailed,
  })
  const deep = evidence.deepestErrorDetail(sdkErr)
  check('deepestErrorDetail walks two levels', deep.code === 'UND_ERR_CONNECT_TIMEOUT', '', 'deepestErrorDetail in src/engine/request-parts/transportEvidence.ts must follow the cause chain to the leaf')
  check('errno/syscall survive the walk', deep.errno === -60 && deep.syscall === 'connect', '', 'deepestErrorDetail in src/engine/request-parts/transportEvidence.ts must copy errno and syscall from the leaf')

  const detail = apiErrorDetailOf(sdkErr)
  check('apiErrorDetailOf records the deep code (was one-level)', detail.code === 'UND_ERR_CONNECT_TIMEOUT', '', 'apiErrorDetailOf in src/engine/message-shapes/systemMessages.ts must take the deep code from deepestErrorDetail')
  check('transport sub-object carries via cause-chain', detail.transport?.via === 'cause-chain' && detail.transport?.syscall === 'connect', '', 'apiErrorDetailOf in src/engine/message-shapes/systemMessages.ts must set transport.via to cause-chain')

  const a = new Error('a') as Error & { cause?: unknown }
  const b = new Error('b') as Error & { cause?: unknown }
  a.cause = b
  b.cause = a
  const cyc = evidence.deepestErrorDetail(a)
  check('cause cycles are bounded', typeof cyc.message === 'string', '', 'deepestErrorDetail in src/engine/request-parts/transportEvidence.ts must stop on a cause cycle')

  evidence._resetTransportEvidenceForTesting()
  evidence.recordTransportFailure(fetchFailed, 'https://api.anthropic.com/v1/messages')
  const bare = Object.assign(new Error('Request timed out.'), {
    name: 'APIConnectionTimeoutError',
  })
  const timeoutDetail = apiErrorDetailOf(bare)
  check(
    'cause-less SDK timeout is enriched from the recent-failure ring',
    timeoutDetail.transport?.via === 'recent-failure' &&
      timeoutDetail.transport?.code === 'UND_ERR_CONNECT_TIMEOUT',
    JSON.stringify(timeoutDetail.transport ?? null),
    'apiErrorDetailOf in src/engine/message-shapes/systemMessages.ts must enrich a cause-less error from the ring kept by recordTransportFailure in src/engine/request-parts/transportEvidence.ts',
  )
  check('ring enrichment carries its age honestly', typeof timeoutDetail.transport?.ageMs === 'number', '', 'the recent-failure enrichment in src/engine/request-parts/transportEvidence.ts must carry ageMs')

  evidence._resetTransportEvidenceForTesting()
  const dry = apiErrorDetailOf(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }))
  check('empty ring ⇒ no transport claim', dry.transport === undefined, '', 'apiErrorDetailOf in src/engine/message-shapes/systemMessages.ts must not claim a transport when the ring is empty')
}

console.log('— §3 notice semantics (H-01/H-03) —')
{
  const err = new Error('stream broke')
  const row = createSystemAPIErrorMessage(err, 0, 1, 1, { recoveryTimeoutMs: 300_000 })
  check('fallback notice: retryInMs is a REAL delay (0 — proceeding now)', row.retryInMs === 0, '', 'createSystemAPIErrorMessage in src/engine/message-shapes/systemMessages.ts must set retryInMs from its delay argument')
  check('the ceiling rides recoveryTimeoutMs, its own field', row.recoveryTimeoutMs === 300_000, '', 'createSystemAPIErrorMessage in src/engine/message-shapes/systemMessages.ts must carry recoveryTimeoutMs through')
  const plain = createSystemAPIErrorMessage(err, 5_000, 2, 10)
  check('retry notices carry no recovery field', plain.recoveryTimeoutMs === undefined && plain.retryInMs === 5_000, '', 'createSystemAPIErrorMessage in src/engine/message-shapes/systemMessages.ts must leave recoveryTimeoutMs unset on a retry notice')
}

console.log('— §4 wiring anchors —')
const { getFlagSpec } = await import('../../src/platform/substrate/flagRegistry.ts')
check(
  'both transport knobs are registered flags',
  getFlagSpec('MERCURY_CONNECT_TIMEOUT_MS') !== undefined && getFlagSpec('MERCURY_MAX_CONNECTIONS') !== undefined,
  '',
  'register the missing flag in the flag registry (FLAG_REGISTRY)',
)

if (failures > 0) {
  console.error(`\nprove-transport-truth: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-transport-truth: all green')
