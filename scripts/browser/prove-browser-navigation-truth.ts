#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

process.env.MERCURY_BROWSER ??= '1'

const ROOT = join(import.meta.dir, '..', '..')

let failures = 0
let checks = 0
let hint = ''
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  const said = [detail, hint === '' ? '' : `to fix: ${hint}`].filter(part => part !== '').join(' | ')
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && said ? ` — ${said}` : ''}`)
}

{
  const { spyOn } = await import('bun:test')
  const { PassThrough } = await import('node:stream')
  const { startMetadataProxy } = await import('../../src/integrations/browser/metadataProxy.ts')
  const listen = spyOn(http.Server.prototype, 'listen')
  const proxy = await startMetadataProxy(() => {})
  const server = listen.mock.contexts.at(-1) as http.Server
  listen.mockRestore()
  try {
    for (const event of ['connect', 'upgrade']) {
      const downstream = new PassThrough()
      server.emit(event, { url: event === 'connect' ? '127.0.0.1:443' : 'ws://127.0.0.1/' }, downstream, Buffer.alloc(0))
      check(`${event}: downstream errors are owned before destination lookup settles`, downstream.listenerCount('error') > 0, 'bind downstream errors at the start of the browser proxy handler')
      downstream.destroy()
    }
  } finally { proxy.close() }
  if (failures) process.exit(1)
}

const leakWarnings: string[] = []
process.on('warning', warning => {
  if (warning.name === 'MaxListenersExceededWarning') leakWarnings.push(warning.message)
})

const { resolveBrowser } = await import('../../src/integrations/browser/browserResolver.ts')
const { BrowserTool } = await import('../../src/tools/browser/BrowserTool.ts')
const { activeSession, originApproved } = await import('../../src/integrations/browser/browserSession.ts')
const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
const OWNER = processOwnerForLane(null)
type ToolInput = Parameters<typeof BrowserTool.call>[0]

{
  const first = resolveBrowser()
  if (first.state !== 'ok') {
    const { resolveExecutionProfile } = await import('../lib/executionProfile.ts')
    if (resolveExecutionProfile(ROOT).kind === 'hosted-gate') {
      const { provisionManagedBrowserForTheGate } = await import('../lib/provisionManagedBrowser.ts')
      const provisioned = await provisionManagedBrowserForTheGate(line => console.log(line))
      const again = provisioned.ok ? resolveBrowser() : first
      if (again.state !== 'ok') {
        console.error(`  [FAIL] hosted gate has no drivable browser — ${again.note}`)
        process.exit(1)
      }
    } else {
      console.log(`__SUITE_SKIPPED browser: ${first.note}`)
      console.log('  – no drivable browser on this machine — SKIP (point MERCURY_BROWSER_CACHE_DIR at a managed Chrome-for-Testing cache to run)')
      process.exit(0)
    }
  }
  const r = resolveBrowser()
  console.log(`  driving: ${r.state === 'ok' ? `${r.source} — ${r.executablePath}` : r.note}`)
}

const ctx = {} as Parameters<typeof BrowserTool.call>[1]
async function run(input: ToolInput): Promise<{ result: string; outcome: string }> {
  const { data } = await BrowserTool.call(input, ctx)
  return { result: data.result, outcome: data.outcome }
}
function page() {
  const s = activeSession(OWNER)
  if (!s) throw new Error('no live session where one was expected')
  return s.page
}

type Served = { port: number; server: http.Server }
function serve(port: number, routes: (url: string, res: http.ServerResponse) => void): Promise<Served> {
  const server = http.createServer((req, res) => routes(req.url ?? '/', res))
  return new Promise(resolve => {
    server.listen(port, '127.0.0.1', () => resolve({ port: (server.address() as { port: number }).port, server }))
  })
}
async function kill(served: Served): Promise<void> {
  served.server.closeAllConnections()
  await new Promise<void>(resolve => served.server.close(() => resolve()))
}
const html = (res: http.ServerResponse, status: number, body: string): void => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}
const neverAnswered: http.ServerResponse[] = []
const routes = (url: string, res: http.ServerResponse): void => {
  if (url === '/never') {
    neverAnswered.push(res)
    return
  }
  if (url === '/head-only') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.flushHeaders()
    neverAnswered.push(res)
    return
  }
  if (url === '/sent-on') return html(res, 200, `<title>sent on</title><body><p>before</p><script>addEventListener('load', () => location.replace('/never'))</script></body>`)
  if (url === '/sent-on-late') return html(res, 200, `<title>sent on late</title><body><p>before</p><script>addEventListener('load', () => location.replace('/later-whole'))</script></body>`)
  if (url === '/sent-on-once') return html(res, 200, `<title>sent on once</title><body><p>once</p><script>addEventListener('load', () => { if (sessionStorage.getItem('went') === null) { sessionStorage.setItem('went', '1'); location.replace('/never') } })</script></body>`)
  if (url === '/late-whole' || url === '/later-whole') {
    setTimeout(() => html(res, 200, '<title>late whole</title><body><p>late and whole</p></body>'), url === '/late-whole' ? 600 : 1500)
    return
  }
  if (url === '/form-never') return html(res, 200, '<title>form</title><body><form action="/never"><input id="q" name="q"></form></body>')
  if (url === '/two') return html(res, 200, '<title>truth-two</title><body><p>the second page</p></body>')
  if (url === '/empty-200' || url === '/empty-429' || url === '/empty-503') {
    res.writeHead(Number(url.slice(-3)), { 'content-length': '0' })
    res.end()
    return
  }
  if (url === '/five') return html(res, 500, '<title>truth-five</title><body><p>the server fell over</p></body>')
  if (url === '/redir-load') return html(res, 200, `<title>checking</title><body><p>checking</p><script>addEventListener('load', () => location.replace('/final'))</script></body>`)
  if (url.startsWith('/redir-out?')) return html(res, 200, `<title>checking</title><body><script>addEventListener('load', () => location.replace(${JSON.stringify(decodeURIComponent(url.slice('/redir-out?'.length)))}))</script></body>`)
  if (url === '/links') return html(res, 200, '<title>links</title><body><a id="slow" href="/final">slow</a></body>')
  if (url.startsWith('/kept')) return html(res, 200, '<!doctype html><link rel="icon" href="data:,"><title>kept</title><body><p>kept</p></body>')
  if (url === '/final') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.write('<!doctype html><html><head><meta charset="utf-8">')
    setTimeout(() => res.end('<title>Final</title></head><body><p>ready</p></body></html>'), 300)
    return
  }
  return html(res, 200, '<title>truth-one</title><body><h1>Truth One</h1><p>the first page</p></body>')
}

let a = await serve(0, routes)
const PORT = a.port
const A = `http://127.0.0.1:${PORT}`

console.log('§1 a reload after the server died is a failure in words, not a page')
hint = 'reloadOp in src/tools/browser/ops/navigateOps.ts must fail with failedNavigationWords (src/tools/browser/ops/page.ts), and info, extract, screenshot and click must name the error page through errorPageWords and pageWhere in the same file'
{
  const opened = await run({ op: 'open', url: `${A}/` })
  check('the page opens while the server is up', opened.outcome === 'succeeded' && opened.result.includes('truth-one'), opened.result)
  await kill(a)
  const reload = await run({ op: 'reload' })
  check('reload FAILS (outcome failed) when the server is gone', reload.outcome === 'failed', `${reload.outcome} · ${reload.result}`)
  check('the reload names the network error', /ERR_CONNECTION_REFUSED/.test(reload.result), reload.result)
  check('the reload names the page it tried to reload', reload.result.includes(`${A}/`), reload.result)
  check("the reload says the browser shows its own error page, not the site", /own error page/.test(reload.result) && /not the site/.test(reload.result), reload.result)
  check('the reload never reads as a success line', !/^reload: /.test(reload.result), reload.result)

  const info = await run({ op: 'info' })
  check('info on the error page says what it is and why', /own error page/.test(info.result) && /ERR_CONNECTION_REFUSED/.test(info.result) && info.result.includes(`${A}/`), info.result)
  const extract = await run({ op: 'extract', mode: 'text' })
  check('extract on the error page names it in the header', /own error page/.test(extract.result.split('\n')[0] ?? ''), extract.result.split('\n')[0] ?? '')
  const shot = await run({ op: 'screenshot', label: 'truth-error-page' })
  check('a screenshot of the error page names it', shot.outcome === 'succeeded' && /own error page/.test(shot.result), shot.result)
  const click = await run({ op: 'click', selector: 'text/Reload', timeoutMs: 3000 })
  check("a click on the error page's own Reload button says where it landed", /own error page/.test(click.result), click.result)
  await run({ op: 'waitFor', timeoutMs: 3000 })
}

console.log('§2 the server comes back: reload is the ordinary success again')
hint = 'reloadOp in src/tools/browser/ops/navigateOps.ts must return the ordinary success line once the server answers, and pageWhere in src/tools/browser/ops/page.ts must stop naming the error page'
{
  a = await serve(PORT, routes)
  const reload = await run({ op: 'reload' })
  check('reload succeeds once the server answers again', reload.outcome === 'succeeded' && reload.result.startsWith('reload: ') && reload.result.includes('[200]') && reload.result.includes('truth-one'), reload.result)
  const info = await run({ op: 'info' })
  check('info is back to the plain origin line', !/own error page/.test(info.result) && info.result.includes('(approved this session)'), info.result)
  check('the page title is the site again', (await page().title()) === 'truth-one')
}

console.log('§3 a 5xx stays a page with its status in words')
hint = 'openOp and reloadOp in src/tools/browser/ops/navigateOps.ts must name the status as "HTTP <code>" for a 4xx or 5xx response'
{
  const five = await run({ op: 'open', url: `${A}/five` })
  check('open names HTTP 500 in words', five.result.includes('HTTP 500'), five.result)
  const reload = await run({ op: 'reload' })
  check('reload names HTTP 500 in words', reload.result.includes('HTTP 500') && reload.result.includes('truth-five'), reload.result)
  check('[B3] and a 500 that sends a page is still that page: open succeeded on it', five.outcome === 'succeeded' && five.result.startsWith(`open: ${A}/five — HTTP 500`) && five.result.includes('truth-five'), `${five.outcome} · ${five.result}`)
}

console.log('§3a an error status with no page: the browser shows its own error page, and open says so as reload and back do')
hint = 'openOp in src/tools/browser/ops/navigateOps.ts must fail with failedNavigationWords (src/tools/browser/ops/page.ts) when the tab ends on the browser’s own error page, and failedNavigationWords must say the server answered with an HTTP status and no page body when the failure is net::ERR_HTTP_RESPONSE_CODE_FAILURE'
{
  const e = await serve(0, routes)
  const E = `http://127.0.0.1:${e.port}`
  const opened = await run({ op: 'open', url: `${E}/empty-429` })
  check('[B3] open of an address that answers 429 with no body FAILS, in the words reload and back use', opened.outcome === 'failed' && opened.result === `open failed: net::ERR_HTTP_RESPONSE_CODE_FAILURE at ${E}/empty-429 — the browser shows its own error page (chrome-error://chromewebdata/), not the site; the server answered HTTP 429 with no page body`, `${opened.outcome} · ${opened.result}`)
  check('[B3] the origin it was sent to is approved all the same, as 1.1.1 left it: the retry asks nothing more', originApproved(OWNER, E), `approved ${originApproved(OWNER, E)}`)
  const reloaded = await run({ op: 'reload' })
  check('[B3] a reload of it says what the server answered, not that the server is down', reloaded.outcome === 'failed' && reloaded.result === `reload failed: net::ERR_HTTP_RESPONSE_CODE_FAILURE at ${E}/empty-429 — the browser shows its own error page (chrome-error://chromewebdata/), not the site; the server answered HTTP 429 with no page body`, reloaded.result)
  const other = await run({ op: 'open', url: `${E}/empty-503` })
  check('[B3] a 503 with no body the same, by its own number', other.outcome === 'failed' && other.result.endsWith('the server answered HTTP 503 with no page body') && other.result.includes(`${E}/empty-503`), other.result)
  const blankOk = await run({ op: 'open', url: `${E}/empty-200` })
  check('[B3] a 200 with no body is not an error page and stays a success', blankOk.outcome === 'succeeded' && blankOk.result.startsWith(`open: ${E}/empty-200 [200]`), `${blankOk.outcome} · ${blankOk.result}`)
  await run({ op: 'open', url: `${E}/two` })
  await run({ op: 'open', url: `${E}/empty-429` })
  await run({ op: 'open', url: `${E}/two` })
  const back = await run({ op: 'back' })
  check('[B3] back onto it fails in the same words', back.outcome === 'failed' && back.result.startsWith(`back failed: net::ERR_HTTP_RESPONSE_CODE_FAILURE at ${E}/empty-429 — the browser shows its own error page`) && /the server answered (HTTP 429|an HTTP error status) with no page body$/.test(back.result), back.result)
  const dead = await serve(0, routes)
  const deadUrl = `http://127.0.0.1:${dead.port}/gone`
  await kill(dead)
  const sentOn = await run({ op: 'open', url: `${E}/redir-out?${encodeURIComponent(deadUrl)}` })
  check('[B3] a page that loads and sends the browser on to an address nothing answers at: open FAILS, naming that address and the error page', sentOn.outcome === 'failed' && sentOn.result === `open failed: net::ERR_CONNECTION_REFUSED at ${deadUrl} — the browser shows its own error page (chrome-error://chromewebdata/), not the site; the server is down or refusing connections`, `${sentOn.outcome} · ${sentOn.result}`)
  const dropper = net.createServer(socket => socket.destroy())
  await new Promise<void>(resolve => dropper.listen(0, '127.0.0.1', () => resolve()))
  const dropUrl = `http://127.0.0.1:${(dropper.address() as { port: number }).port}/drop`
  try {
    const dropped = await run({ op: 'open', url: `${E}/redir-out?${encodeURIComponent(dropUrl)}` })
    check('[B3-clause] a server that accepts and closes the connection ends at not the site, with no down-server clause', dropped.outcome === 'failed' && dropped.result === `open failed: net::ERR_CONNECTION_RESET at ${dropUrl} — the browser shows its own error page (chrome-error://chromewebdata/), not the site`, `${dropped.outcome} · ${dropped.result}`)
  } finally {
    await new Promise<void>(resolve => dropper.close(() => resolve()))
  }
  const tlsDir = mkdtempSync(join(tmpdir(), 'browser-nav-tls-'))
  try {
    const minted = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tlsDir, 'key.pem'), '-out', join(tlsDir, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1'], { encoding: 'utf8' })
    if (minted.status === 0 && existsSync(join(tlsDir, 'cert.pem')) && existsSync(join(tlsDir, 'key.pem'))) {
      const tlsServer = https.createServer({ key: readFileSync(join(tlsDir, 'key.pem')), cert: readFileSync(join(tlsDir, 'cert.pem')) }, (_req, res) => html(res, 200, '<title>tls</title><body><p>tls</p></body>'))
      await new Promise<void>(resolve => tlsServer.listen(0, '127.0.0.1', () => resolve()))
      const S = `https://127.0.0.1:${(tlsServer.address() as { port: number }).port}`
      try {
        const badCert = await run({ op: 'open', url: `${E}/redir-out?${encodeURIComponent(`${S}/`)}` })
        check('[B3-clause] a load sent on to an untrusted certificate ends at not the site, with no down-server clause', badCert.outcome === 'failed' && badCert.result === `open failed: net::ERR_CERT_AUTHORITY_INVALID at ${S}/ — the browser shows its own error page (chrome-error://chromewebdata/), not the site`, `${badCert.outcome} · ${badCert.result}`)
        const badCertReload = await run({ op: 'reload' })
        check('[B3-clause] reload on that untrusted certificate ends at not the site too', badCertReload.outcome === 'failed' && badCertReload.result === `reload failed: net::ERR_CERT_AUTHORITY_INVALID at ${S}/ — the browser shows its own error page (chrome-error://chromewebdata/), not the site`, `${badCertReload.outcome} · ${badCertReload.result}`)
        await run({ op: 'open', url: `${E}/two` })
        const badCertBack = await run({ op: 'back' })
        check('[B3-clause] back onto that untrusted certificate ends at not the site too', badCertBack.outcome === 'failed' && badCertBack.result === `back failed: net::ERR_CERT_AUTHORITY_INVALID at ${S}/ — the browser shows its own error page (chrome-error://chromewebdata/), not the site`, `${badCertBack.outcome} · ${badCertBack.result}`)
      } finally {
        tlsServer.closeAllConnections()
        await new Promise<void>(resolve => tlsServer.close(() => resolve()))
      }
    } else {
      const why = (minted.error?.message ?? minted.stderr ?? '').trim().split('\n').pop()?.slice(0, 160) ?? ''
      console.log(`  [SKIP] untrusted certificate error page (three checks) — openssl minted no certificate here (${why || `exit ${minted.status}`})`)
    }
  } finally {
    rmSync(tlsDir, { recursive: true, force: true })
  }
  const plain = await run({ op: 'open', url: `${E}/two` })
  check('and the next open of a page that is there is the ordinary success', plain.outcome === 'succeeded' && plain.result.startsWith(`open: ${E}/two [200] — truth-two (`), plain.result)
  await kill(e)
}

console.log('§3b a page that sends the browser on as it loads: open answers for the page it came to rest on, and a read waits for a body that is on its way')
hint = 'openOp in src/tools/browser/ops/navigateOps.ts must wait for a navigation the page started as it loaded (navigationLanded in src/tools/browser/ops/settle.ts) before it reads the title and the body, and extractOp in src/tools/browser/ops/readOps.ts must read the body again once the page has landed when its first read fails'
{
  const opened = await run({ op: 'open', url: `${A}/redir-load` })
  const read = await run({ op: 'extract', mode: 'text' })
  check('[B2] open names the page the redirect landed on, with its title and its count of body text', opened.outcome === 'succeeded' && opened.result.startsWith(`open: ${A}/final [200] — Final (`) && opened.result.includes('\n  page: 5 chars of body text'), opened.result)
  check('[B2] and the extract right behind it reads that page', read.outcome !== 'failed' && read.result === `extract text (body) at ${A}/final — 5 chars\nready`, read.result)
  await run({ op: 'open', url: `${A}/links` })
  const clicked = await run({ op: 'click', selector: '#slow' })
  const behind = await run({ op: 'extract', mode: 'text' })
  check('[B2] an extract of a page whose body has not arrived yet waits for it', clicked.result.includes(`navigated to ${A}/final`) && behind.outcome !== 'failed' && behind.result.endsWith('\nready'), `${clicked.result} | ${behind.result}`)
  const b = await serve(0, routes)
  const B = `http://127.0.0.1:${b.port}`
  const crossed = await run({ op: 'open', url: `${A}/redir-out?${encodeURIComponent(`${B}/final`)}` })
  check('[B2] a page that sends the browser on to another origin: open names that page and says the redirect crossed origins', crossed.outcome === 'succeeded' && crossed.result.startsWith(`open: ${B}/final [200] — Final (`) && crossed.result.includes(`\n  note: landed on ${B} (a redirect crossed origins — acts there will ask)`) && crossed.result.includes('\n  page: 5 chars of body text'), crossed.result)
  await kill(b)
}

console.log('§3c twelve navigations of one site leave the proxy’s socket to it with the close listeners it had')
hint = 'track in src/integrations/browser/metadataProxy.ts must add its close listener once a socket; a request that is handed a socket it already tracks adds none'
{
  const toSite = () => [http.globalAgent.sockets, http.globalAgent.freeSockets].flatMap(held => Object.entries(held).flatMap(([name, sockets]) => (name.includes(`:${PORT}:`) ? (sockets ?? []) : [])))
  await run({ op: 'open', url: `${A}/kept` })
  const before = new Map(toSite().map(socket => [socket, socket.listenerCount('close')]))
  for (let i = 1; i <= 12; i++) await run({ op: 'open', url: `${A}/kept?${i}` })
  const after = toSite()
  const grew = after.map(socket => socket.listenerCount('close') - (before.get(socket) ?? 0))
  check('the scene: the twelve rode the sockets the proxy already held to the site, and opened no other', before.size > 0 && after.length > 0 && after.every(socket => before.has(socket)), `${before.size} before, ${after.length} after, ${after.filter(socket => !before.has(socket)).length} new`)
  check('[leak] no socket gained a close listener over the twelve navigations', grew.every(more => more === 0), `close listeners before ${[...before.values()].join(',')}; gained over the twelve ${grew.join(',')}`)
}

console.log('§3d a tab on its way to an address that does not arrive: open and a bare extract answer at their own deadlines and say what they waited for')
hint = 'a call on a tab that is still navigating must give its read up at its own deadline (unlessNavigating in src/tools/browser/ops/settle.ts) and answer with navigatingWords from src/tools/browser/ops/page.ts: openOp, reloadOp and the bare waitFor in src/tools/browser/ops/navigateOps.ts, extractOp and infoOp in readOps.ts, scrollOp in pointerOps.ts, typeOp in typeOp.ts; openOp must also bound the driver’s goto, which waits without end for the response of a navigation the page started as it loaded'
{
  const inside = async (input: ToolInput, bound: number): Promise<{ result: string; outcome: string; ms: number }> => {
    const began = Date.now()
    const answer = await Promise.race([run(input), new Promise<null>(done => setTimeout(() => done(null), bound))])
    return answer === null ? { result: `no answer within ${bound} ms`, outcome: 'none', ms: bound } : { ...answer, ms: Date.now() - began }
  }
  const sentOn = await inside({ op: 'open', tab: 'onward', url: `${A}/sent-on`, timeoutMs: 1500 }, 9000)
  check('[deadline] open of a page that sends itself on, as it loads, to an address that never answers: it answers at its own 1500 ms, failed, naming the address it waited for', sentOn.outcome === 'failed' && sentOn.ms < 4000 && sentOn.result.startsWith(`[onward] open failed: ${A}/sent-on loaded and is now navigating to ${A}/never, which had not arrived when the 1500ms deadline passed`), `${sentOn.ms}ms ${sentOn.result}`)
  await inside({ op: 'open', tab: 'late', url: `${A}/two` }, 9000)
  const leave = (to: string): Promise<void> | undefined => activeSession(OWNER, 'late')?.page.evaluate(target => { setTimeout(() => { location.href = target }, 0) }, to)
  await leave('/head-only')
  await new Promise(done => setTimeout(done, 400))
  const text = await inside({ op: 'extract', tab: 'late', mode: 'text', timeoutMs: 1000 }, 8000)
  check('[deadline] a bare extract of a tab whose next page has sent its headers and no body: it answers at its own 1000 ms, failed, naming the address it waited for', text.outcome === 'failed' && text.ms < 3000 && text.result.startsWith(`[late] extract failed: the page is navigating to ${A}/head-only, which had not arrived when the 1000ms deadline passed`), `${text.ms}ms ${text.result}`)
  const tree = await inside({ op: 'extract', tab: 'late', mode: 'tree', timeoutMs: 1000 }, 8000)
  check('[deadline] and so does a bare extract of its tree', tree.outcome === 'failed' && tree.ms < 3000 && tree.result.startsWith(`[late] extract failed: the page is navigating to ${A}/head-only`), `${tree.ms}ms ${tree.result}`)
  const reloaded = await inside({ op: 'reload', tab: 'late' }, 8000)
  const reread = await inside({ op: 'extract', tab: 'late', mode: 'text' }, 8000)
  check('the answer says what a reload does there, and it is true: the page the tab was on is loaded again and reads', text.result.includes(`op:"reload" loads ${A}/two again, and a page that sends itself on each time it loads will do so again)`) && reloaded.outcome === 'succeeded' && reread.result.endsWith('the second page'), `${text.result} | ${reloaded.result} | ${reread.result}`)
  await leave('/late-whole')
  await new Promise(done => setTimeout(done, 150))
  const landing = await inside({ op: 'extract', tab: 'late', mode: 'text', timeoutMs: 5000 }, 9000)
  check('a bare extract made while the tab is on its way to a page that does arrive, inside the deadline, returns that page under its own address', landing.outcome !== 'failed' && landing.result === `[late] extract text (body) at ${A}/late-whole — 14 chars\nlate and whole`, `${landing.ms}ms ${landing.result}`)
  await inside({ op: 'open', tab: 'late', url: `${A}/two` }, 9000)
  await leave('/later-whole')
  await new Promise(done => setTimeout(done, 100))
  const tooSoon = await inside({ op: 'extract', tab: 'late', mode: 'text', timeoutMs: 1000 }, 8000)
  const longer = await inside({ op: 'extract', tab: 'late', mode: 'text', timeoutMs: 2000 }, 8000)
  check('[deadline-2] a bare extract of a tab whose next page arrives at one and a half deadlines fails at its deadline, says how to wait, and the same call given twice the time returns that page', tooSoon.outcome === 'failed' && tooSoon.ms < 2500 && tooSoon.result.includes('(the same call with a longer timeoutMs waits for it; op:"open" elsewhere leaves it for sure; op:"reload" loads ') && longer.outcome !== 'failed' && longer.result.endsWith('\nlate and whole'), `${tooSoon.ms}ms ${tooSoon.result} | ${longer.ms}ms ${longer.result}`)
  const openSoon = await inside({ op: 'open', tab: 'onward', url: `${A}/sent-on-late`, timeoutMs: 1000 }, 9000)
  const reloadSoon = await inside({ op: 'reload', tab: 'onward', timeoutMs: 1000 }, 9000)
  const reloadLanded = await inside({ op: 'waitFor', tab: 'onward', timeoutMs: 3000 }, 9000)
  check('[deadline-2] a reload of that page fails at its own deadline in the tool’s own words, says how to wait, and the waitFor it names lands on the page', reloadSoon.outcome === 'failed' && reloadSoon.ms < 2500 && reloadSoon.result.startsWith(`[onward] reload failed: ${A}/sent-on-late loaded and is now navigating to ${A}/later-whole, which had not arrived when the 1000ms deadline passed`) && reloadSoon.result.includes('(op:"waitFor" with a timeoutMs waits for it to land; op:"open" elsewhere leaves it for sure; op:"reload" loads ') && reloadLanded.outcome === 'succeeded' && reloadLanded.result.startsWith(`[onward] waitFor navigation: landed ${A}/later-whole after `), `${reloadSoon.ms}ms ${reloadSoon.result} | ${reloadLanded.ms}ms ${reloadLanded.result}`)
  const openLonger = await inside({ op: 'open', tab: 'onward', url: `${A}/sent-on-late`, timeoutMs: 2000 }, 9000)
  check('[deadline-2] open of a page that sends itself on to an address that arrives at one and a half deadlines fails at its deadline, says how to wait, and the same call given twice the time returns the page it lands on', openSoon.outcome === 'failed' && openSoon.ms < 2500 && openSoon.result.startsWith(`[onward] open failed: ${A}/sent-on-late loaded and is now navigating to ${A}/later-whole, which had not arrived when the 1000ms deadline passed`) && openSoon.result.includes('(the same call with a longer timeoutMs waits for it; op:"open" elsewhere leaves it for sure; op:"reload" loads ') && openLonger.outcome === 'succeeded' && openLonger.result.startsWith(`[onward] open: ${A}/later-whole [200] — late whole (`) && openLonger.result.includes('\n  page: 14 chars of body text'), `${openSoon.ms}ms ${openSoon.result} | ${openLonger.ms}ms ${openLonger.result}`)
  await inside({ op: 'open', tab: 'onward', url: `${A}/sent-on`, timeoutMs: 1000 }, 9000)
  const reloadedOn = await inside({ op: 'reload', tab: 'onward', timeoutMs: 1000 }, 9000)
  check('[deadline-2] a reload of a page that sends itself on at every load to an address that never answers: the same, at its own deadline, and it says such a page will do so again', reloadedOn.outcome === 'failed' && reloadedOn.ms < 2500 && reloadedOn.result.startsWith(`[onward] reload failed: ${A}/sent-on loaded and is now navigating to ${A}/never, which had not arrived when the 1000ms deadline passed`) && reloadedOn.result.endsWith(`op:"reload" loads ${A}/sent-on again, and a page that sends itself on each time it loads will do so again)`) && !reloadedOn.result.includes('Navigation timeout'), `${reloadedOn.ms}ms ${reloadedOn.result}`)
  const elsewhere = await inside({ op: 'open', tab: 'onward', url: `${A}/two` }, 9000)
  check('[deadline-2] and open elsewhere leaves it for sure, as the answer says', elsewhere.outcome === 'succeeded' && elsewhere.ms < 3000 && elsewhere.result.startsWith(`[onward] open: ${A}/two [200] — truth-two (`), `${elsewhere.ms}ms ${elsewhere.result}`)
  const once = await inside({ op: 'open', tab: 'onward', url: `${A}/sent-on-once`, timeoutMs: 1000 }, 9000)
  const reloadedOnce = await inside({ op: 'reload', tab: 'onward', timeoutMs: 1000 }, 9000)
  check('a reload of a page that sent itself on at its first load only is the first page at once, as before', once.outcome === 'failed' && reloadedOnce.outcome === 'succeeded' && reloadedOnce.ms < 900 && reloadedOnce.result === `[onward] reload: ${A}/sent-on-once [200] — sent on once`, `${once.result} | ${reloadedOnce.ms}ms ${reloadedOnce.result}`)
  await inside({ op: 'open', tab: 'late', url: `${A}/two` }, 9000)
  await leave('/never')
  await new Promise(done => setTimeout(done, 300))
  const info = await inside({ op: 'info', tab: 'late' }, 6000)
  check('[deadline-2] info of a tab that is leaving answers with what it has: its address, and why the title is not read', info.outcome !== 'failed' && info.ms < 3000 && info.result.startsWith(`[late] url: ${A}/two\ntitle: not read — the page is navigating to ${A}/never, and a page answers no read until its navigation ends\norigin: `), `${info.ms}ms ${info.result}`)
  const scrolled = await inside({ op: 'scroll', tab: 'late', dy: 40, timeoutMs: 1000 }, 6000)
  check('[deadline-2] a scroll there answers at its own deadline, failed, naming the address', scrolled.outcome === 'failed' && scrolled.ms < 3000 && scrolled.result.startsWith(`[late] scroll failed: the page is navigating to ${A}/never, which had not arrived when the 1000ms deadline passed`), `${scrolled.ms}ms ${scrolled.result}`)
  const typed = await inside({ op: 'type', tab: 'late', text: 'x', timeoutMs: 1000 }, 6000)
  check('[deadline-2] typing into whatever holds the focus there answers at its own deadline, failed, with nothing typed', typed.outcome === 'failed' && typed.ms < 3000 && typed.result.startsWith(`[late] type failed: the page is navigating to ${A}/never`) && typed.result.endsWith('; nothing typed'), `${typed.ms}ms ${typed.result}`)
  const waited = await inside({ op: 'waitFor', tab: 'late', timeoutMs: 1000 }, 6000)
  check('[deadline-2] waitFor with neither selector nor text there says the page has not landed, not that it already had', waited.outcome === 'failed' && waited.ms < 3000 && waited.result.startsWith(`[late] waitFor navigation failed: the page is navigating to ${A}/never, which had not arrived when the 1000ms deadline passed`) && !waited.result.includes('already landed'), `${waited.ms}ms ${waited.result}`)
  await inside({ op: 'open', tab: 'late', url: `${A}/two` }, 9000)
  await leave('/late-whole')
  await new Promise(done => setTimeout(done, 100))
  const arrived = await inside({ op: 'waitFor', tab: 'late', timeoutMs: 4000 }, 9000)
  check('[deadline-2] and where the page does arrive, that waitFor waits for it and says where it landed', arrived.outcome === 'succeeded' && arrived.result.startsWith(`[late] waitFor navigation: landed ${A}/late-whole after `), `${arrived.ms}ms ${arrived.result}`)
  await inside({ op: 'open', tab: 'late', url: `${A}/form-never` }, 9000)
  const submitted = await inside({ op: 'type', tab: 'late', selector: '#q', text: 'sent', enter: true, timeoutMs: 1000 }, 8000)
  check('[deadline-2] text typed with Enter that sends the page to an address that never answers: the answer comes, and says what was typed', submitted.outcome === 'succeeded' && submitted.ms < 6000 && submitted.result.startsWith('[late] type: 4 chars into input#q + Enter'), `${submitted.ms}ms ${submitted.result}`)
  for (const waiting of neverAnswered.splice(0)) waiting.destroy()
  await inside({ op: 'close', tab: 'onward' }, 8000)
  await inside({ op: 'close', tab: 'late' }, 8000)
}

console.log('§4 back onto a dead server is the same failure')
hint = 'backOp and openOp in src/tools/browser/ops/navigateOps.ts must fail with failedNavigationWords (src/tools/browser/ops/page.ts) when the page cannot load'
{
  await run({ op: 'open', url: `${A}/` })
  await run({ op: 'open', url: `${A}/two` })
  await kill(a)
  const back = await run({ op: 'back' })
  check('back FAILS (outcome failed) when the earlier page cannot load', back.outcome === 'failed', `${back.outcome} · ${back.result}`)
  check('the back names the network error and the page', /ERR_CONNECTION_REFUSED/.test(back.result) && back.result.includes(`${A}/`), back.result)
  check('the back says the browser shows its own error page', /own error page/.test(back.result), back.result)
  const open = await run({ op: 'open', url: `${A}/two` })
  check('open on the dead server is the failure it always was', open.outcome === 'failed' && /ERR_CONNECTION_REFUSED/.test(open.result), open.result)
}

console.log("§4b a back onto a page the browser kept (no no-store header) is a success that says where the page came from")
hint = 'backOp in src/tools/browser/ops/navigateOps.ts must succeed with the cache words ("the server was not asked") when the page came from the browser cache, and reloadOp must still fail against the dead server'
{
  const plain = (res: http.ServerResponse, body: string): void => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body)
  }
  const c = await serve(0, (url, res) => (url === '/b.html' ? plain(res, '<!doctype html><title>Page B</title><h1>Page B</h1>') : plain(res, '<!doctype html><title>Page A</title><h1>Page A</h1>')))
  const C = `http://127.0.0.1:${c.port}`
  const first = await run({ op: 'open', url: `${C}/a.html` })
  check('the cacheable page opens while its server is up', first.outcome === 'succeeded' && first.result.includes('Page A'), first.result)
  await run({ op: 'open', url: `${C}/b.html` })
  await kill(c)
  const back = await run({ op: 'back' })
  check('back succeeds — the page IS on screen', back.outcome === 'succeeded', `${back.outcome} · ${back.result}`)
  check("the line names the page and says it came from the browser's cache without asking the server", back.result.startsWith(`back: ${C}/a.html`) && back.result.includes('— Page A') && /the browser's cache; the server was not asked/.test(back.result), back.result)
  check('a status appears only when a response was read, and then the cache words still say the server was not asked', !/\[\d{3}\]/.test(back.result) || /served from the browser's cache/.test(back.result), back.result)
  check("the browser's own copy is the page", (await page().title()) === 'Page A' && page().url() === `${C}/a.html`)
  const reload = await run({ op: 'reload' })
  check('the control: a reload of that page asks the server and fails honestly (the server really is gone)', reload.outcome === 'failed' && /ERR_CONNECTION_REFUSED/.test(reload.result), reload.result)
}

console.log('§5 a link that is a download is named and saved: type, size, filename, and where it lies')
hint = 'the download words in src/tools/browser/ops/downloads.ts (transferWords, downloadSought) must name type, size, suggested name and saved path once, in the click answer or the next answer of the tab; the console line comes from src/integrations/browser/session/wiring.ts'
const d = await serve(0, (url, res) => {
  if (url === '/dl.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '13' })
    return res.end('payload-bytes')
  }
  if (url === '/attach.txt') {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '11', 'content-disposition': 'attachment; filename="notes.txt"' })
    return res.end('hello notes')
  }
  if (url === '/chunked.txt') {
    res.writeHead(200, { 'content-type': 'text/plain', 'transfer-encoding': 'chunked', 'content-disposition': 'attachment; filename="streamed.txt"' })
    res.flushHeaders()
    return res.end('streamed notes')
  }
  if (url === '/slow.bin') {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end('slow-bytes')
    }, 600)
    return
  }
  if (url === '/two') return html(res, 200, '<title>download-two</title><body><p>the second page</p></body>')
  if (url === '/pop') return html(res, 200, '<title>popped</title><body><p>the popped page</p></body>')
  return html(
    res,
    200,
    `<title>download-fixture</title><body><h1>Downloads</h1>
<a id="dl" href="/dl.bin">Get data.bin (octet-stream)</a>
<a id="att" href="/attach.txt">attachment header</a>
<a id="chunked" href="/chunked.txt">attachment without a declared size</a>
<a id="dla" href="/dl.bin" download="named.bin">download attribute</a>
<a id="slow" href="/slow.bin">slow download</a>
<a id="two" href="/two">an ordinary link</a>
<button id="js" onclick="location.href='/dl.bin'">Script download</button>
<button id="later" onclick="setTimeout(() => { location.href = '/attach.txt' }, 400)">a download a moment later</button>
<button id="pop" onclick="window.open('/pop', '_blank')">new tab</button>
<button id="alert-now" onclick="alert('ALERT-MARKER-77')">alert</button>
<button id="confirm-now" onclick="document.getElementById('seen').textContent = confirm('Delete it?') ? 'yes' : 'no'">confirm</button>
<p id="seen"></p>
</body>`,
  )
})
const D = `http://127.0.0.1:${d.port}`
const SAVED = /saved to \S+ \(/
const NAMED = /is a download — |the page started a download — |a download began after the last act — /
const names = (text: string, file: string): number => text.split(`suggested name ${file}`).length - 1
async function clicked(selector: string, brings: 'a download' | 'nothing'): Promise<{ own: string; next: string; note: string }> {
  const s = activeSession(OWNER)
  if (!s) throw new Error('no live session where one was expected')
  const before = s.downloads.count
  const own = (await run({ op: 'click', selector })).result
  if (brings === 'a download' && !NAMED.test(own)) {
    if (s.downloads.count === before) {
      await new Promise<void>(began => {
        const never = setTimeout(began, 20_000)
        s.downloads.waiters.push(() => {
          clearTimeout(never)
          began()
        })
      })
    }
    const last = s.downloads.last
    if (last !== null && s.downloads.count > before) await (last.transfer?.done ?? last.done)
  }
  const next = (await run({ op: 'info' })).result
  return { own, next, note: NAMED.test(own) ? own : next }
}
{
  const opened = await run({ op: 'open', url: `${D}/` })
  check('the download fixture opens', opened.outcome === 'succeeded' && opened.result.includes('download-fixture'), opened.result)
  const link = await clicked('aria/Get data.bin (octet-stream)[role="link"]', 'a download')
  check('a click on a link the server serves as a download is told as one, once: in the click’s own answer, or in the tab’s next answer where the click came back first', NAMED.test(link.note) && names(`${link.own}${link.next}`, 'dl.bin') === 1, `${link.own} || ${link.next}`)
  check('…naming the type, the size and the filename', link.note.includes('application/octet-stream') && link.note.includes('13 bytes') && link.note.includes('suggested name dl.bin'), link.note)
  check('…and where it was saved', SAVED.test(link.note) && link.note.includes('in the session scratchpad'), link.note)
  check('the page itself did not move', (await page().url()) === `${D}/`, await page().url())
  const attach = await clicked('#att', 'a download')
  check('a Content-Disposition attachment is named with its filename, once', NAMED.test(attach.note) && attach.note.includes('text/plain') && attach.note.includes('11 bytes') && names(`${attach.own}${attach.next}`, 'notes.txt') === 1, `${attach.own} || ${attach.next}`)
  const attr = await clicked('#dla', 'a download')
  check('a download-attribute link (no network request of its own) is named too, once', NAMED.test(attr.note) && SAVED.test(attr.note) && names(`${attr.own}${attr.next}`, 'named.bin') === 1, `${attr.own} || ${attr.next}`)
  const script = await clicked('#js', 'a download')
  check('a script-started download is named, once', NAMED.test(script.note) && names(`${script.own}${script.next}`, 'dl.bin') === 1, `${script.own} || ${script.next}`)
  const slow = await clicked('#slow', 'a download')
  check('a slow download (the server answers 600ms later) is still named, once: by the click that saw its navigation start and followed it, or by the tab’s next answer', NAMED.test(slow.note) && names(`${slow.own}${slow.next}`, 'slow.bin') === 1, `${slow.own} || ${slow.next}`)
  const later = await clicked('#later', 'a download')
  check('a download the page starts 400 ms after the click is saved and named once all the same, type, size and file, in whichever answer is the first after it began', NAMED.test(later.note) && SAVED.test(later.note) && later.note.includes('text/plain') && later.note.includes('11 bytes') && names(`${later.own}${later.next}`, 'notes.txt') === 1, `${later.own} || ${later.next}`)
  const direct = await run({ op: 'open', url: `${D}/dl.bin` })
  check('open on a download URL names the download it saved, not a bare protocol error', direct.outcome === 'succeeded' && direct.result.includes(`open: ${D}/dl.bin is a download — saved to`) && direct.result.includes('application/octet-stream') && direct.result.includes('13 bytes') && direct.result.includes(`note: the tab stays at ${D}/`), direct.result)
  const ring = await run({ op: 'console', limit: 60 })
  check('the console ring carries the download by name', /download: download d\d+: dl\.bin \(\S+\) is being saved in the session scratchpad/.test(ring.result), ring.result.split('\n').slice(-6).join(' | '))
  const two = await clicked('#two', 'nothing')
  check('an ordinary link click reports the navigation it caused, with no download note', two.own.includes(`navigated to ${D}/two`) && !two.own.includes('download'), two.own)
  check('the control: asked of that ordinary link, neither the click’s own answer nor the tab’s next one names a download', !NAMED.test(two.own) && two.next !== '' && !NAMED.test(two.next) && !two.next.includes('suggested name') && two.next.includes(`url: ${D}/two`), `${two.own} || ${two.next}`)
  await run({ op: 'open', url: `${D}/` })
  const chunked = await clicked('#chunked', 'a download')
  check('an attachment with no declared size names the download with the size the saved file has, once', NAMED.test(chunked.note) && chunked.note.includes('text/plain') && chunked.note.includes('(14 bytes,') && names(`${chunked.own}${chunked.next}`, 'streamed.txt') === 1, `${chunked.own} || ${chunked.next}`)
}

console.log('§6 a click that opens a tab or a dialog says so in its own result')
hint = 'popupWords in src/tools/browser/ops/settle.ts must append the new-tab and dialog notes to the click result'
{
  await run({ op: 'open', url: `${D}/` })
  const pop = await run({ op: 'click', selector: '#pop' })
  check('a window.open click names the new tab in the click result', pop.result.includes('note: the page opened a new tab') && pop.result.includes(`${D}/pop`), pop.result)
  const alertNow = await run({ op: 'click', selector: '#alert-now' })
  check('an alert raised by the click is named in the click result', alertNow.result.includes('note: the page opened a dialog') && alertNow.result.includes('alert("ALERT-MARKER-77") auto-dismissed'), alertNow.result)
  const confirmNow = await run({ op: 'click', selector: '#confirm-now' })
  check('a confirm raised by the click is named with the answer the page received', confirmNow.result.includes('confirm("Delete it?") auto-dismissed (the page received false)'), confirmNow.result)
  check('…and the page did receive false', (await page().$eval('#seen', el => el.textContent)) === 'no')
}

await kill(d)
await run({ op: 'close' })

console.log("§7 a process that leaves with the browser open takes the browser's temp profile with it")
hint = 'the exit-time temp profile removal in src/integrations/browser/session/owners.ts (clearTempProfilesAtExit and TEMP_PROFILE_EXIT_BOUND_MS) must remove the profile folder and retry for two seconds at most'
{
  const { execFileSync } = await import('node:child_process')
  const { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const scratch = mkdtempSync(join(tmpdir(), 'browser-exit-drill-'))
  let drills = 0
  const drill = (leave: string[]): { profile: string; out: string; exitMs: number } => {
    const file = join(scratch, `drill-${++drills}.ts`)
    writeFileSync(
      file,
      [
        `process.env.MERCURY_BROWSER ??= '1'`,
        `const { ensureBrowserSession, disposeBrowserOwner, firstNavigation } = await import(${JSON.stringify(join(ROOT, 'src/integrations/browser/browserSession.ts'))})`,
        `const { processOwnerForLane } = await import(${JSON.stringify(join(ROOT, 'src/engine/run-owner/resolveOwner.ts'))})`,
        `const owner = processOwnerForLane(null)`,
        `const s = await ensureBrowserSession(owner)`,
        `if ('state' in s) { console.log('NO-SESSION ' + s.note); process.exit(3) }`,
        `await firstNavigation(s, ${JSON.stringify(`${A}/`)}, () => s.page.goto(${JSON.stringify(`${A}/`)})).catch(() => undefined)`,
        `const dirArg = (s.browser.process()?.spawnargs ?? []).find(a => a.startsWith('--user-data-dir='))`,
        `const dir = dirArg ? dirArg.slice('--user-data-dir='.length) : '(none)'`,
        `console.log('PROFILE ' + dir)`,
        `let leftAt = 0`,
        `process.on('exit', () => console.log('EXIT-MS ' + (Date.now() - leftAt)))`,
        ...leave,
        `leftAt = Date.now()`,
        `process.exit(0)`,
      ].join('\n'),
    )
    let out = ''
    try {
      out = execFileSync(process.execPath, [file], { encoding: 'utf8', env: process.env, timeout: 90_000 })
    } catch (err) {
      out = `${(err as { stdout?: string }).stdout ?? ''}\nDRILL FAILED: ${(err as Error).message}`
    }
    return { profile: (/PROFILE (.+)/.exec(out)?.[1] ?? '').trim(), out, exitMs: Number(/EXIT-MS (\d+)/.exec(out)?.[1] ?? -1) }
  }
  const gone = async (profile: string): Promise<boolean> => {
    const t0 = Date.now()
    while (existsSync(profile) && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 50))
    return !existsSync(profile)
  }
  const left = (profile: string): string => {
    try {
      const entries = readdirSync(profile, { recursive: true }) as string[]
      return `${profile} still exists, holding ${entries.length} entries: ${entries.slice(0, 12).join(', ')}`
    } catch (error) {
      return `${profile} still exists (${(error as NodeJS.ErrnoException).code ?? 'not readable'})`
    }
  }

  const plain = drill([])
  check('the drill opened a session on a temp profile of its own', isAbsolute(plain.profile) && /puppeteer_dev_[a-z]+_profile-/.test(plain.profile), plain.out.trim().slice(-300))
  if (isAbsolute(plain.profile)) {
    check('the temp profile folder is gone after the process exit (no Local State left behind)', await gone(plain.profile), left(plain.profile))
    console.log(`    the exit took ${plain.exitMs} ms`)
  }

  console.log('§7b and so does a process that leaves while its browser’s close is under way')
  const flying = drill([`void disposeBrowserOwner(owner)`])
  check('the temp profile folder is gone when the process left with the owner’s disposal under way', isAbsolute(flying.profile) && (await gone(flying.profile)), isAbsolute(flying.profile) ? left(flying.profile) : flying.out.trim().slice(-300))
  console.log(`    the exit took ${flying.exitMs} ms`)

  console.log('§7c a folder the process cannot empty at its first try is tried again, for two seconds and no longer')
  if (process.platform === 'win32') {
    console.log('  [SKIP] a folder that cannot be emptied for 400 ms is gone, and one never let go is left after two seconds (three checks) — not staged on win32: the leg refuses the removal with a POSIX permission; there a file a browser just ended still holds is the real refusal, and the check of §7 reads it')
  } else {
    const held = (seconds: number): string[] => [
      `const { chmodSync } = await import('node:fs')`,
      `const { spawn } = await import('node:child_process')`,
      `chmodSync(dir + '/Default', 0o500)`,
      `spawn('/bin/sh', ['-c', 'sleep ${seconds}; chmod 700 "$0"', dir + '/Default'], { detached: true, stdio: 'ignore' }).unref()`,
    ]
    const briefly = drill(held(0.4))
    const brieflyGone = isAbsolute(briefly.profile) && (await gone(briefly.profile))
    check('a folder that cannot be emptied for 400 ms is gone all the same, and the exit did not wait out its two seconds', brieflyGone && briefly.exitMs >= 300 && briefly.exitMs < 1500, `${brieflyGone ? 'gone' : isAbsolute(briefly.profile) ? left(briefly.profile) : briefly.out.trim().slice(-300)}; the exit took ${briefly.exitMs} ms`)
    const never = drill(held(4))
    check('a folder that is not let go is left where it is (holds on the parent too)', isAbsolute(never.profile) && existsSync(never.profile), never.out.trim().slice(-300))
    check('and the exit waited two seconds for it and no longer', never.exitMs >= 1900 && never.exitMs < 3500, `the exit took ${never.exitMs} ms`)
    console.log(`    the exits took ${briefly.exitMs} ms and ${never.exitMs} ms`)
    for (const profile of [briefly.profile, never.profile]) {
      for (let tries = 0; tries < 120 && isAbsolute(profile) && existsSync(profile); tries++) {
        try {
          rmSync(profile, { recursive: true, force: true })
        } catch {
          await new Promise(r => setTimeout(r, 50))
        }
      }
    }
  }
}

hint = 'track in src/integrations/browser/metadataProxy.ts must add its close listener once a socket; a request that is handed a socket it already tracks adds none'
check('[leak] in all of the above no emitter of this process was warned of a listener leak', leakWarnings.length === 0, leakWarnings.join(' | '))

console.log(`\n${checks} checks, ${failures} failures`)
if (failures > 0) {
  console.error(`browser navigation truth: ${failures} FAILURES`)
  process.exit(1)
}
console.log('prove-browser-navigation-truth: ALL LAWS HOLD')
