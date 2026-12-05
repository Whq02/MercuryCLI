#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'proof', PACKAGE_URL: 'https://example.invalid' }

const ENGINE = 'src/tools/engines/web-search/perplexity.ts'
let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

let engine: typeof import('../../src/tools/engines/web-search/perplexity.ts')
try {
  engine = await import('../../src/tools/engines/web-search/perplexity.ts')
} catch (error) {
  console.log(`PERPLEXITY SEARCH RED — ${ENGINE} did not load (${error instanceof Error ? error.message : String(error)}): the engine fed by the perplexity sign-in answers WebSearch's keyed door`)
  process.exit(1)
}
const door = await import('../../src/tools/engines/web-search/searchDoor.ts')
const pacing = await import('../../src/tools/engines/web-search/searchPacing.ts')

const KEY = 'walker-pplx-key-0001-zz'
const SESSION = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ3YWxrZXIifQ.walker-pplx-session-zz'
type Sent = { url: string; method: string; headers: Headers; body: Record<string, any> }
let now = 1_000_000
const clock = { now: () => now, random: () => 0.5, sleep: async (ms: number) => void (now += ms) }
function feedOf(source: 'env' | 'stored', answer: (sent: Sent, attempt: number) => Response | Promise<Response>) {
  const sent: Sent[] = []
  const token = source === 'env' ? KEY : SESSION
  const feed = {
    login: { accessToken: token },
    source,
    clean: (words: string) => words.split(token).join('[redacted]'),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const one: Sent = { url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) }
      sent.push(one)
      return answer(one, sent.length)
    }) as typeof fetch,
  }
  return { sent, io: { feed: async () => feed, clock } }
}
const sse = (...snapshots: unknown[]): Response => new Response(snapshots.map(snapshot => `event: message\ndata: ${JSON.stringify(snapshot)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

console.log('\nthe door: Perplexity is the last keyed door, and nobody else\'s walk moves')
const mixes = []
for (const braveKey of [undefined, 'env', 'stored'] as const)
  for (const tavilyKey of [undefined, 'env', 'stored'] as const)
    for (const keylessAllowed of [true, false])
      for (const metasearchInstances of [0, 2])
        for (const backendOverride of [undefined, 'auto', 'brave', 'tavily', 'duckduckgo', 'bing'])
          for (const mainModel of [undefined, 'gpt-6-astra'])
            mixes.push({ ...(braveKey ? { braveKey } : {}), ...(tavilyKey ? { tavilyKey } : {}), keylessAllowed, metasearchInstances, ...(backendOverride ? { backendOverride } : {}), ...(mainModel ? { mainModel } : {}) })
const moved = mixes.filter(reads => {
  for (const perplexity of ['env', 'stored'] as const) {
    const without = door.resolveSearchDoorPlan(reads, 'npm typescript')
    const withIt = door.resolveSearchDoorPlan({ ...reads, perplexity }, 'npm typescript')
    const others = withIt.doors.filter(d => !(d.kind === 'keyed' && d.backend === 'perplexity'))
    const at = withIt.doors.findIndex(d => d.kind === 'keyed' && d.backend === 'perplexity')
    const lastKeyed = withIt.doors.map(d => d.kind).lastIndexOf('keyed')
    const forced = reads.backendOverride !== undefined && reads.backendOverride !== 'auto'
    if (JSON.stringify(others) !== JSON.stringify(without.doors) || JSON.stringify(withIt.closed) !== JSON.stringify(without.closed)) return true
    if (!forced && at !== lastKeyed) return true
    if (forced && at !== -1) return true
  }
  return false
})
check(`over ${mixes.length} mixes of reads, a Perplexity credential adds one door after Brave and Tavily and changes no other door or closed line`, moved.length === 0, `resolveSearchDoorPlan in src/tools/engines/web-search/searchDoor.ts · first mix that moved: ${JSON.stringify(moved[0])}`)
const forced = door.resolveSearchDoorPlan({ keylessAllowed: true, braveKey: 'env', perplexity: 'stored', backendOverride: 'perplexity' })
const forcedNone = door.resolveSearchDoorPlan({ keylessAllowed: true, braveKey: 'env', backendOverride: 'perplexity' })
check('MERCURY_SEARCH_BACKEND=perplexity names that one door, and with nothing standing says how to get one', forced.doors.length === 1 && forced.doors[0]!.kind === 'keyed' && forcedNone.doors.length === 0 && forcedNone.closed[0] === 'MERCURY_SEARCH_BACKEND=perplexity, but no Perplexity sign-in or key is present (/logins compat/perplexity signs in, or set PERPLEXITY_API_KEY)', JSON.stringify([forced, forcedNone]))
check('the door says what it holds: a session is "signed in", the variable is an env key', door.searchDoorLabel({ kind: 'keyed', backend: 'perplexity', keySource: 'stored' }) === 'Perplexity (signed in)' && door.searchDoorLabel({ kind: 'keyed', backend: 'perplexity', keySource: 'env' }) === 'Perplexity (keyed, env key)' && door.searchDoorLabel({ kind: 'keyed', backend: 'tavily', keySource: 'stored' }) === 'Tavily (keyed, stored key)', 'searchDoorLabel in src/tools/engines/web-search/searchDoor.ts')

console.log('\nthe key: Perplexity\'s documented Search API')
pacing.resetSearchPacing()
{
  const { sent, io } = feedOf('env', () => Response.json({ id: 'r1', results: [{ title: 'TypeScript', url: 'https://www.typescriptlang.org/', snippet: 'Typed JavaScript', date: '2026-11-30' }, { title: 'Blocked', url: 'https://blocked.example/a', snippet: '' }, { title: 'No URL' }] }))
  const outcome = await engine.perplexitySearch({ query: '  typescript  ', maxResults: 40, blockedDomains: ['blocked.example'] }, io)
  const asked = sent[0]
  check('it POSTs the query to api.perplexity.ai/search with the key as the bearer, at most 20 results and the blocked domains prefixed', asked?.url === 'https://api.perplexity.ai/search' && asked.method === 'POST' && asked.headers.get('authorization') === `Bearer ${KEY}` && asked.body.query === 'typescript' && asked.body.max_results === 20 && JSON.stringify(asked.body.search_domain_filter) === '["-blocked.example"]', JSON.stringify(asked?.body))
  check('its results come back as Perplexity hits, filtered and normalised', outcome.ok && outcome.via === 'perplexity' && outcome.tier === 'keyed' && outcome.hits.length === 1 && outcome.hits[0]!.url === 'https://www.typescriptlang.org/' && outcome.hits[0]!.source_type === 'perplexity', JSON.stringify(outcome))
}
for (const [status, kind, words] of [[401, 'key-refused', 'PERPLEXITY_API_KEY'], [429, 'rate-limited', 'past its rate'], [503, 'network', 'HTTP 503']] as const) {
  pacing.resetSearchPacing()
  const { io } = feedOf('env', () => Response.json({ error: { message: `refused ${KEY}`, type: 'invalid_api_key' } }, { status }))
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check(`HTTP ${status} is ${kind}, said without the key`, !outcome.ok && outcome.kind === kind && outcome.message.includes(words) && !outcome.message.includes(KEY), JSON.stringify(outcome))
}
pacing.resetSearchPacing()
{
  const { io } = feedOf('env', () => new Response('<html>', { status: 200 }))
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check('a body that is not JSON is parse-failed', !outcome.ok && outcome.kind === 'parse-failed', JSON.stringify(outcome))
}

console.log('\nthe session: the signed-in ask, as Perplexity\'s Mac app makes it')
pacing.resetSearchPacing()
{
  const { sent, io } = feedOf('stored', () =>
    sse(
      { status: 'PENDING', blocks: [{ intended_usage: 'ask_text_0_markdown', markdown_block: { chunks: ['TypeScript is ', 'typed'] } }] },
      { blocks: [{ intended_usage: 'ask_text_0_markdown', markdown_block: { chunks: [' JavaScript.'], chunk_starting_offset: 2 } }, { intended_usage: 'web_results', web_result_block: { web_results: [{ name: 'TypeScript', url: 'https://www.typescriptlang.org/', snippet: 'Typed JavaScript' }] } }] },
      { status: 'COMPLETED', final: true },
      { blocks: [{ intended_usage: 'web_results', web_result_block: { web_results: [{ name: 'After the end', url: 'https://late.example/' }] } }] },
    ),
  )
  const outcome = await engine.perplexitySearch({ query: 'what is typescript', allowedDomains: ['typescriptlang.org'] }, io)
  const asked = sent[0]
  const params = asked?.body.params ?? {}
  check('it POSTs to www.perplexity.ai/rest/sse/perplexity_ask with the session as the cookie, never as a bearer', asked?.url === 'https://www.perplexity.ai/rest/sse/perplexity_ask' && asked.headers.get('cookie') === `__Secure-next-auth.session-token=${SESSION}` && asked.headers.get('authorization') === null && asked.headers.get('accept') === 'text/event-stream', JSON.stringify([...(asked?.headers ?? [])]))
  check('it presents the Mac app and always searches', asked?.headers.get('user-agent') === 'Perplexity/641 CFNetwork/1568 Darwin/25.2.0' && asked.headers.get('x-app-apiversion') === '2.18' && params.skip_search_enabled === false && params.always_search_override === true && params.is_incognito === true && asked.body.query_str === 'what is typescript' && JSON.stringify(params.search_domain_filter) === '["typescriptlang.org"]', JSON.stringify(params))
  check('the snapshots merge, chunks by their offset, and reading stops at the final one', outcome.ok && outcome.hits.length === 1 && outcome.hits[0]!.url === 'https://www.typescriptlang.org/' && JSON.stringify(outcome.commentary) === '["TypeScript is typed JavaScript."]', JSON.stringify(outcome))
}
pacing.resetSearchPacing()
{
  const { io } = feedOf('stored', () => sse({ blocks: [{ intended_usage: 'ask_text_0_markdown', markdown_block: { answer: 'Sign up and repeat your request.' } }], final: true }))
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check('an answer with no sources is read as a signed-out session, with the door named', !outcome.ok && outcome.kind === 'key-refused' && outcome.message.includes('/logins compat/perplexity signs in again'), JSON.stringify(outcome))
}
pacing.resetSearchPacing()
{
  const { io } = feedOf('stored', () => sse({ error_code: 'RATE', error_message: `slow down ${SESSION}` }))
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check('an error in the stream is the provider\'s refusal, said without the session', !outcome.ok && outcome.kind === 'provider-refused' && outcome.message.includes('slow down') && !outcome.message.includes(SESSION), JSON.stringify(outcome))
}
pacing.resetSearchPacing()
{
  const { sent, io } = feedOf('stored', (_sent, attempt) => {
    if (attempt === 1) throw new TypeError('socket hang up')
    return sse({ blocks: [{ intended_usage: 'web_results', web_result_block: { web_results: [{ name: 'A', url: 'https://a.example/' }] } }], final: true })
  })
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check('a socket that drops before any answer is tried once more, and only once', outcome.ok && sent.length === 2, `${sent.length} requests · ${JSON.stringify(outcome)}`)
}
pacing.resetSearchPacing()
{
  const { io } = feedOf('stored', () => new Response('nope', { status: 401 }))
  const outcome = await engine.perplexitySearch({ query: 'x' }, io)
  check('a refused session names the door', !outcome.ok && outcome.kind === 'key-refused' && outcome.message.includes('/logins compat/perplexity signs in again'), JSON.stringify(outcome))
}
pacing.resetSearchPacing()
{
  const outcome = await engine.perplexitySearch({ query: 'x' }, { feed: async () => undefined, clock })
  check('with nothing standing it is no door at all, and says how to get one', !outcome.ok && outcome.kind === 'no-backend' && outcome.message.includes('/logins compat/perplexity') && outcome.message.includes('PERPLEXITY_API_KEY'), JSON.stringify(outcome))
}

console.log('\nthrough the walk')
pacing.resetSearchPacing()
{
  const context = { options: { engineModel: 'glm-5.2' }, abortController: new AbortController() } as any
  const hit = { title: 'TypeScript', url: 'https://www.typescriptlang.org/', snippet: '', source_type: 'perplexity' as const }
  const order: string[] = []
  const run = await door.performWebSearch({ query: 'what is typescript' }, {
    context,
    clock,
    reads: { tavilyKey: 'env', perplexity: 'stored', keylessAllowed: false },
    backends: {
      tavily: async () => { order.push('tavily'); return { ok: false as const, kind: 'key-refused' as const, via: 'tavily' as const, message: 'fixture refusal' } },
      perplexity: async () => { order.push('perplexity'); return { ok: true as const, via: 'perplexity' as const, tier: 'keyed' as const, hits: [hit], commentary: ['TypeScript is typed JavaScript.'] } },
    },
  })
  check('the walk opens Tavily, then Perplexity, and carries Perplexity\'s answer beside its sources', JSON.stringify(order) === '["tavily","perplexity"]' && run.via === 'perplexity' && run.sequence.includes('TypeScript is typed JavaScript.'), JSON.stringify(run))
  pacing.resetSearchPacing()
  const tavilyRun = await door.performWebSearch({ query: 'typescript handbook' }, {
    context,
    clock,
    reads: { tavilyKey: 'env', keylessAllowed: false },
    backends: { tavily: async () => ({ ok: true as const, via: 'tavily' as const, tier: 'keyed' as const, hits: [{ ...hit, source_type: 'tavily' as const }], commentary: ['not carried'] }) },
  })
  check("another keyed door's commentary is still not carried", !tavilyRun.sequence.includes('not carried'), JSON.stringify(tavilyRun.sequence))
}

console.log('\nthrough the slot: the email code, the door, a search on each road, and the sign-out')
pacing.resetSearchPacing()
{
  const { standIn } = await import('../provauth/fixtures/sign-ins/perplexity.ts')
  const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
  const { forgetSignIn } = await import('../../src/models/sign-in/slot/store.ts')
  const all = await import('../../src/models/sign-in/slot/all.ts')
  const signIn = (all as Record<string, import('../../src/models/sign-in/slot/signIn.ts').SignIn | undefined>).perplexity
  const state = { approved: false, ended: false, shortLived: false, rejected: new Set<string>() }
  const reached: { host: string; path: string; headers: Headers; body: string }[] = []
  const tools = { mint: (kind: string) => `walker-perplexity-${kind}-0001-zz`, bearer: () => undefined, chat: async () => new Response('', { status: 404 }) }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url)
      const [, host = '', ...rest] = url.pathname.split('/')
      const seen = { host, method: request.method, path: `/${rest.join('/')}`, query: url.searchParams, headers: request.headers, body: await request.text() }
      reached.push(seen)
      if (host === 'www.perplexity.ai' && seen.path === '/rest/sse/perplexity_ask') return sse({ blocks: [{ intended_usage: 'ask_text_0_markdown', markdown_block: { chunks: ['Typed JavaScript.'] } }, { intended_usage: 'web_results', web_result_block: { web_results: [{ name: 'TypeScript', url: 'https://www.typescriptlang.org/' }] } }], final: true })
      if (host === 'api.perplexity.ai' && seen.path === '/search') return Response.json({ results: [{ title: 'TypeScript', url: 'https://www.typescriptlang.org/', snippet: 'Typed JavaScript' }] })
      return (await standIn.answer(seen, state, tools)) ?? new Response('no route', { status: 404 })
    },
  })
  process.env.MERCURY_SIGN_IN_STAND_IN = `http://127.0.0.1:${server.port}`
  delete process.env.PERPLEXITY_API_KEY
  try {
    const typed: Record<string, string> = { email: 'walker@example.com', code: '424242', authenticator: '135790' }
    const signedIn = signIn === undefined ? { ok: false, words: 'no perplexity line in all.ts' } : await runSignIn(signIn, { signal: new AbortController().signal, say: () => {}, open: () => {}, ask: async field => typed[field.name] ?? '' })
    check('the email code, then the authenticator code, sign in through the slot, and the door stands as signed in', signedIn.ok && door.liveSearchDoorReads({}).perplexity === 'stored', signedIn.words)
    const session = await engine.perplexitySearch({ query: 'what is typescript' }, { clock })
    const asked = reached.at(-1)
    check('a search rides the stored session as the cookie on the ask, through the slot\'s guard', session.ok && session.hits[0]?.url === 'https://www.typescriptlang.org/' && asked?.host === 'www.perplexity.ai' && asked.headers.get('cookie') === '__Secure-next-auth.session-token=walker-perplexity-session-0001-zz' && asked.headers.get('authorization') === null, JSON.stringify(session))
    process.env.PERPLEXITY_API_KEY = KEY
    pacing.resetSearchPacing()
    const keyed = await engine.perplexitySearch({ query: 'typescript' }, { clock })
    const searched = reached.at(-1)
    check('PERPLEXITY_API_KEY stands ahead of the session and rides the Search API as the bearer', door.liveSearchDoorReads({}).perplexity === 'env' && keyed.ok && searched?.host === 'api.perplexity.ai' && searched.headers.get('authorization') === `Bearer ${KEY}` && searched.headers.get('cookie') === null, JSON.stringify(keyed))
    delete process.env.PERPLEXITY_API_KEY
    forgetSignIn('perplexity')
    pacing.resetSearchPacing()
    const gone = await engine.perplexitySearch({ query: 'typescript' }, { clock })
    check('signed out, the door is gone and a forced search says how to sign in, with nothing sent', door.liveSearchDoorReads({}).perplexity === undefined && !gone.ok && gone.kind === 'no-backend' && reached.at(-1) === searched, JSON.stringify(gone))
  } finally {
    delete process.env.MERCURY_SIGN_IN_STAND_IN
    delete process.env.PERPLEXITY_API_KEY
    server.stop(true)
  }
}

console.log(`\n${failures} FAIL of ${passes + failures}`)
console.log(failures === 0 ? '✅ PERPLEXITY SEARCH: the last keyed door, the key on the Search API, the session on the ask, the walk unchanged for everyone else' : '❌ PERPLEXITY SEARCH: red')
process.exit(failures === 0 ? 0 : 1)
