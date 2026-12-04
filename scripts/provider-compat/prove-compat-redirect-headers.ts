#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { configure, prepare, root, startWarmthEngine, turn } from './compatWarmthFixture.ts'

let failures = 0
function check(label: string, cond: boolean, remedy = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && remedy ? ` — ${remedy}` : ''}`)
}

const api = await prepare()
const engine = startWarmthEngine()
type Seen = { path: string; method: string; headers: Record<string, string>; model?: unknown }
const record = async (req: Request, into: Seen[]): Promise<string> => {
  const headers: Record<string, string> = {}
  req.headers.forEach((value, name) => { headers[name.toLowerCase()] = value })
  const body = req.method === 'POST' ? await req.text() : ''
  let model: unknown
  try { model = JSON.parse(body).model } catch { model = undefined }
  into.push({ path: new URL(req.url).pathname, method: req.method, headers, model })
  return body
}
const elsewhere: Seen[] = []
const other = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const body = await record(req, elsewhere)
  return fetch(`${engine.base}${new URL(req.url).pathname}`, { method: req.method, headers: { 'content-type': 'application/json' }, ...(body ? { body } : {}) })
} })
const here: Seen[] = []
const first = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const body = await record(req, here)
  const path = new URL(req.url).pathname
  if (path === '/away/v1/chat/completions' || path === '/away/v1/responses') return new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${other.port}${path}` } })
  if (path === '/near/v1/chat/completions') return new Response(null, { status: 308, headers: { location: '/moved/v1/chat/completions' } })
  return fetch(`${engine.base}${path}`, { method: req.method, headers: { 'content-type': 'application/json' }, ...(body ? { body } : {}) })
} })
const base = `http://127.0.0.1:${first.port}`
const secret = 'walker-header-secret'
const key = 'walker-endpoint-key'
const rule = 'keepHeadersWithinOrigin in src/models/roads/openaicompat/compatRedirect.ts follows a redirect and keeps the key and the endpoint\'s headers on the origin they were set for'

try {
  await configure(api, {
    away: { baseUrl: `${base}/away/v1`, models: ['m'], headers: { 'x-endpoint-secret': secret }, sessionAffinityHeader: 'x-endpoint-session' },
    'away-responses': { baseUrl: `${base}/away/v1`, models: ['m'], dialect: 'responses', headers: { 'x-endpoint-secret': secret } },
    near: { baseUrl: `${base}/near/v1`, models: ['m'], headers: { 'x-endpoint-secret': secret } },
  })
  process.env.MERCURY_COMPAT_AWAY_API_KEY = key
  process.env.MERCURY_COMPAT_AWAY_RESPONSES_API_KEY = key
  process.env.MERCURY_COMPAT_NEAR_API_KEY = key
  const carries = (row: Seen | undefined): boolean => row?.headers['x-endpoint-secret'] === secret && row.headers.authorization === `Bearer ${key}`
  const bare = (row: Seen | undefined): boolean => row !== undefined && row.headers['x-endpoint-secret'] === undefined && row.headers.authorization === undefined && row.headers['x-endpoint-session'] === undefined

  console.log('\na redirect to another origin is followed, without the key and without the endpoint\'s headers')
  for (const [name, route] of [['away', '/chat/completions'], ['away-responses', '/responses']] as const) {
    here.length = 0
    elsewhere.length = 0
    api.switchSession(randomUUID())
    const rows = await turn(api, `compat/${name}/m`, [api.createUserMessage({ content: 'Say WARM.' })], { owner: `redirect-${name}` })
    const sent = here.find(row => row.path === `/away/v1${route}`)
    const arrived = elsewhere.find(row => row.path === `/away/v1${route}`)
    check(`${name}: the first request carries the key and the endpoint's header`, carries(sent), `saw ${JSON.stringify(here.map(row => [row.method, row.path]))}`)
    check(`${name}: the redirect is followed as the same POST with the same body`, arrived?.method === 'POST' && arrived.model === 'm' && arrived.headers['content-type']?.startsWith('application/json') === true, `the other origin saw ${JSON.stringify(elsewhere.map(row => [row.method, row.path, row.model]))}; ${rule}`)
    check(`${name}: the other origin is sent no key, no endpoint header and no session header`, bare(arrived), `it was sent ${JSON.stringify(Object.keys(arrived?.headers ?? {}))}; ${rule}`)
    check(`${name}: the turn ends with the reply the other origin streamed`, rows.length > 0 && rows.every(row => !row.isApiErrorMessage), `rows ${JSON.stringify(rows.map(row => row.message.content)).slice(0, 240)}`)
  }

  console.log('\na redirect within the origin keeps them')
  here.length = 0
  elsewhere.length = 0
  api.switchSession(randomUUID())
  const rows = await turn(api, 'compat/near/m', [api.createUserMessage({ content: 'Say WARM.' })], { owner: 'redirect-near' })
  const moved = here.find(row => row.path === '/moved/v1/chat/completions')
  check('near: the moved address is asked with the same POST, the key and the endpoint\'s header', moved?.method === 'POST' && moved.model === 'm' && carries(moved), `saw ${JSON.stringify(here.map(row => [row.method, row.path, Object.keys(row.headers).filter(name => name.startsWith('x-') || name === 'authorization')]))}; ${rule}`)
  check('near: nothing went to the other origin, and the turn ends with a reply', elsewhere.length === 0 && rows.length > 0 && rows.every(row => !row.isApiErrorMessage))
} finally {
  first.stop(true)
  other.stop(true)
  engine.close()
}

console.log('\nthe rule by itself, over a stand-in for fetch')
const { keepHeadersWithinOrigin } = await import(`${root}/src/models/roads/openaicompat/compatRedirect.ts`)
type Call = { url: string; method: string; headers: Record<string, string>; body: string; redirect: RequestRedirect | undefined }
const standIn = (replies: Response[]): { calls: Call[]; send: typeof fetch } => {
  const calls: Call[] = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((value, name) => { headers[name.toLowerCase()] = value })
    const body = init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : typeof init?.body === 'string' ? init.body : ''
    calls.push({ url: String(typeof input === 'string' || input instanceof URL ? input : input.url), method: (init?.method ?? 'GET').toUpperCase(), headers, body, redirect: init?.redirect })
    return replies.shift() ?? new Response('done')
  }) as typeof fetch
  return { calls, send: keepHeadersWithinOrigin(impl) }
}
const movedTo = (location: string): Response => new Response(null, { status: 307, headers: { location } })
const wordsOf = async (run: () => Promise<unknown>): Promise<string> => { try { await run(); return '' } catch (error) { return error instanceof Error ? error.message : String(error) } }
const off = standIn([movedTo('file:///etc/hosts')])
const offWords = await wordsOf(() => off.send('https://one.invalid/v1/chat/completions', { method: 'POST', body: '{}' }))
check('a redirect to an address that is not http or https is refused with the server named, and nothing is asked of it', offWords.includes('https://one.invalid') && offWords.includes('not http or https') && off.calls.length === 1, `it said "${offWords}" after ${off.calls.length} requests; ${rule}`)
const broken = standIn([movedTo('http://[')])
const brokenWords = await wordsOf(() => broken.send('https://one.invalid/v1/chat/completions', { method: 'POST', body: '{}' }))
check('a redirect to an address that cannot be read is refused with the server named', brokenWords.includes('https://one.invalid') && broken.calls.length === 1, `it said "${brokenWords}"; ${rule}`)
const whole = standIn([movedTo('/next')])
await whole.send(new Request('https://one.invalid/first', { method: 'POST', headers: { 'x-own': 'yes' }, body: '{"a":1}' }))
check('a Request keeps its method, headers and body on the first request and after a redirect within the origin', whole.calls.length === 2 && whole.calls[1]!.url === 'https://one.invalid/next' && whole.calls.every(call => call.method === 'POST' && call.headers['x-own'] === 'yes' && call.body === '{"a":1}'), `saw ${JSON.stringify(whole.calls)}; ${rule}`)
const strict = standIn([movedTo('https://two.invalid/v1')])
const held = await strict.send('https://one.invalid/first', { redirect: 'error' })
check('a caller that asks for no redirects is handed to fetch as it asked', strict.calls.length === 1 && strict.calls[0]!.redirect === 'error' && held.status === 307, `saw ${JSON.stringify(strict.calls)}; ${rule}`)

console.log(`\n${failures === 0 ? 'COMPAT REDIRECT HEADERS GREEN — a redirect is followed, and the key and the endpoint\'s headers stay on their origin' : `COMPAT REDIRECT HEADERS RED — ${failures} failing`}`)
process.exit(failures === 0 ? 0 : 1)
