import { DEFAULT_MAX_RESULTS, filterHitsByDomain, normaliseHits, searchFailure, type SearchHit, type SearchOutcome, type SearchRequest } from './searchContract.js'
import { liveSearchClock, noteRateLimited, secondsLeftLabel, serverSearchWaitMs, withSearchTurn, type SearchClock } from './searchPacing.js'
import { signInDoor } from '../../../models/sign-in/slot/words.js'

export interface PerplexityFeed {
  login: { accessToken: string }
  source: 'env' | 'stored'
  fetch: typeof fetch
  clean(words: string): string
}

export interface PerplexitySearchIo {
  feed?: (signal: AbortSignal) => Promise<PerplexityFeed | undefined>
  clock?: SearchClock
}

interface Snapshot {
  status?: string
  final?: boolean
  text?: string
  blocks?: Block[]
  sources_list?: { title?: string; url?: string; snippet?: string }[]
  error_code?: string
  error_message?: string
}

interface Block {
  intended_usage?: string
  markdown_block?: { answer?: string; chunks?: string[]; chunk_starting_offset?: number }
  web_result_block?: { web_results?: { name?: string; url?: string; snippet?: string }[] }
}

const ASK_URL = 'https://www.perplexity.ai/rest/sse/perplexity_ask'
const SEARCH_URL = 'https://api.perplexity.ai/search'
const APP_VERSION = '2.18'
const APP_USER_AGENT = 'Perplexity/641 CFNetwork/1568 Darwin/25.2.0'
const SEARCH_MAX_RESULTS = 20
const SEARCH_DEADLINE_MS = 15_000
const ASK_DEADLINE_MS = 90_000
const PACING = { intervalMs: 20, why: 'https://docs.perplexity.ai/docs/search/overview — "The rate limit is 50 query units per second at every usage tier"; the signed-in ask publishes no rate, so it keeps the same pace.' }

function deadline(signal: AbortSignal | undefined, ms: number): AbortSignal {
  return signal === undefined ? AbortSignal.timeout(ms) : AbortSignal.any([signal, AbortSignal.timeout(ms)])
}

function mergeBlocks(existing: readonly Block[], incoming: readonly Block[]): Block[] {
  const byUse = new Map<string, Block>(existing.flatMap(block => (block.intended_usage ? [[block.intended_usage, block] as const] : [])))
  for (const block of incoming) {
    if (!block.intended_usage) continue
    const prev = byUse.get(block.intended_usage)
    if (block.markdown_block !== undefined) {
      const before = prev?.markdown_block
      const merged = { ...before, ...block.markdown_block }
      if (block.markdown_block.chunks?.length) {
        const offset = block.markdown_block.chunk_starting_offset ?? 0
        merged.chunks = offset === 0 ? [...block.markdown_block.chunks] : [...(before?.chunks ?? []).slice(0, offset), ...block.markdown_block.chunks]
      }
      byUse.set(block.intended_usage, { ...prev, ...block, markdown_block: merged })
    } else byUse.set(block.intended_usage, { ...prev, ...block })
  }
  return [...byUse.values()]
}

function merged(existing: Snapshot, incoming: Snapshot): Snapshot {
  const next: Snapshot = { ...existing, ...incoming, blocks: incoming.blocks?.length ? mergeBlocks(existing.blocks ?? [], incoming.blocks) : existing.blocks ?? [] }
  if (next.sources_list === undefined && existing.sources_list !== undefined) next.sources_list = existing.sources_list
  return next
}

function answerOf(snapshot: Snapshot): string {
  const markdown = snapshot.blocks?.find(block => block.intended_usage?.includes('markdown') && block.markdown_block)?.markdown_block ?? snapshot.blocks?.find(block => block.intended_usage === 'ask_text' && block.markdown_block)?.markdown_block
  if (markdown?.chunks?.length) return markdown.chunks.join('')
  if (markdown?.answer) return markdown.answer
  return ''
}

function hitsOf(snapshot: Snapshot): SearchHit[] {
  const results = snapshot.blocks?.find(block => block.intended_usage === 'web_results')?.web_result_block?.web_results ?? []
  const listed = results.length > 0 ? results.map(result => ({ title: result.name ?? '', url: result.url ?? '', snippet: result.snippet ?? '' })) : (snapshot.sources_list ?? []).map(source => ({ title: source.title ?? '', url: source.url ?? '', snippet: source.snippet ?? '' }))
  return listed.filter(hit => hit.url !== '').map(hit => ({ ...hit, source_type: 'perplexity' as const }))
}

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Snapshot> {
  const decoder = new TextDecoder()
  let pending = ''
  const parsed = (frame: string): Snapshot | undefined => {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
    if (data === '' || data === '[DONE]') return undefined
    try {
      const value: unknown = JSON.parse(data)
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Snapshot) : undefined
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return undefined
    }
  }
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true })
    const frames = pending.split(/\r?\n\r?\n/)
    pending = frames.pop() ?? ''
    for (const frame of frames) {
      const snapshot = parsed(frame)
      if (snapshot !== undefined) yield snapshot
    }
  }
  const last = parsed(pending + decoder.decode())
  if (last !== undefined) yield last
}

function domainFilter(request: SearchRequest): string[] | undefined {
  const allowed = (request.allowedDomains ?? []).map(domain => domain.trim()).filter(Boolean)
  const blocked = (request.blockedDomains ?? []).map(domain => domain.trim()).filter(Boolean)
  const filter = allowed.length > 0 ? allowed : blocked.map(domain => `-${domain}`)
  return filter.length > 0 ? filter.slice(0, 200) : undefined
}

async function searchWithKey(request: SearchRequest, feed: PerplexityFeed, clock: SearchClock): Promise<SearchOutcome> {
  const filter = domainFilter(request)
  let response: Response
  try {
    response = await feed.fetch(SEARCH_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${feed.login.accessToken}` },
      body: JSON.stringify({ query: request.query.trim(), max_results: Math.min(SEARCH_MAX_RESULTS, Math.max(1, request.maxResults ?? DEFAULT_MAX_RESULTS)), ...(filter !== undefined ? { search_domain_filter: filter } : {}) }),
      signal: deadline(request.signal, SEARCH_DEADLINE_MS),
    })
  } catch (error) {
    if (request.signal?.aborted) return searchFailure('aborted', 'perplexity', 'cancelled')
    return searchFailure('network', 'perplexity', feed.clean(error instanceof Error ? error.message : String(error)))
  }
  const wait = serverSearchWaitMs(response.headers, clock.now())
  if (wait > 0 || response.status === 429) noteRateLimited('perplexity', clock, wait)
  if (response.status === 401 || response.status === 403) return searchFailure('key-refused', 'perplexity', `HTTP ${response.status} — Perplexity refused PERPLEXITY_API_KEY; make a key in Perplexity's API Console and set it again`)
  if (response.status === 429) return searchFailure('rate-limited', 'perplexity', `HTTP 429 — Perplexity's Search API is past its rate`)
  if (response.status >= 500) return searchFailure('network', 'perplexity', `HTTP ${response.status}`)
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    return searchFailure('parse-failed', 'perplexity', `the body is not JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  const record = typeof body === 'object' && body !== null ? (body as { results?: unknown; error?: { message?: unknown } }) : {}
  if (response.status !== 200) return searchFailure('provider-refused', 'perplexity', feed.clean(`HTTP ${response.status}${typeof record.error?.message === 'string' ? ` — ${record.error.message}` : ''}`))
  if (!Array.isArray(record.results)) return searchFailure('parse-failed', 'perplexity', 'no results array in the body')
  const hits = record.results.flatMap((raw): SearchHit[] => {
    const row = typeof raw === 'object' && raw !== null ? (raw as { title?: unknown; url?: unknown; snippet?: unknown }) : {}
    return typeof row.url === 'string' && typeof row.title === 'string' ? [{ title: row.title, url: row.url, snippet: typeof row.snippet === 'string' ? row.snippet : '', source_type: 'perplexity' }] : []
  })
  return { ok: true, via: 'perplexity', tier: 'keyed', hits: normaliseHits(filterHitsByDomain(hits, request.allowedDomains, request.blockedDomains), request.maxResults ?? DEFAULT_MAX_RESULTS) }
}

async function askSignedIn(request: SearchRequest, feed: PerplexityFeed, clock: SearchClock): Promise<SearchOutcome> {
  const filter = domainFilter(request)
  const query = request.query.trim()
  const init = (): RequestInit => ({
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      origin: 'https://www.perplexity.ai',
      referer: 'https://www.perplexity.ai/',
      'user-agent': APP_USER_AGENT,
      'x-request-id': crypto.randomUUID(),
      cookie: `__Secure-next-auth.session-token=${feed.login.accessToken}`,
      'x-app-apiclient': 'default',
      'x-app-apiversion': APP_VERSION,
      'x-perplexity-request-reason': 'submit',
    },
    body: JSON.stringify({
      query_str: query,
      params: {
        query_str: query,
        search_focus: 'internet',
        mode: 'copilot',
        model_preference: 'experimental',
        sources: ['web'],
        attachments: [],
        frontend_uuid: crypto.randomUUID(),
        frontend_context_uuid: crypto.randomUUID(),
        version: APP_VERSION,
        language: 'en-US',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
        search_recency_filter: null,
        is_incognito: true,
        use_schematized_api: true,
        skip_search_enabled: false,
        always_search_override: true,
        prompt_source: 'user',
        source: 'default',
        local_search_enabled: false,
        should_ask_for_mcp_tool_confirmation: false,
        supports_tool_approval_modal: false,
        force_enable_browser_agent: false,
        is_local_browser_available: false,
        is_local_browser_allowed: false,
        ...(filter !== undefined ? { search_domain_filter: filter } : {}),
      },
    }),
    signal: deadline(request.signal, ASK_DEADLINE_MS),
  })
  let response: Response
  try {
    try {
      response = await feed.fetch(ASK_URL, init())
    } catch (error) {
      if (request.signal?.aborted) throw error
      response = await feed.fetch(ASK_URL, init())
    }
  } catch (error) {
    if (request.signal?.aborted) return searchFailure('aborted', 'perplexity', 'cancelled')
    return searchFailure('network', 'perplexity', feed.clean(error instanceof Error ? error.message : String(error)))
  }
  const wait = serverSearchWaitMs(response.headers, clock.now())
  if (wait > 0 || response.status === 429) noteRateLimited('perplexity', clock, wait)
  if (response.status === 401 || response.status === 403) return searchFailure('key-refused', 'perplexity', `HTTP ${response.status} — Perplexity refused the stored sign-in; ${signInDoor('perplexity')} signs in again`)
  if (response.status === 429) return searchFailure('rate-limited', 'perplexity', 'HTTP 429 — Perplexity asked for a pause')
  if (response.status >= 500) return searchFailure('network', 'perplexity', `HTTP ${response.status}`)
  if (response.status !== 200 || response.body === null) return searchFailure('provider-refused', 'perplexity', `HTTP ${response.status}`)
  let snapshot: Snapshot = { blocks: [] }
  try {
    for await (const event of events(response.body)) {
      if (event.error_code !== undefined) return searchFailure('provider-refused', 'perplexity', feed.clean(`Perplexity answered ${event.error_message ?? event.error_code}`))
      snapshot = merged(snapshot, event)
      if (snapshot.final === true || snapshot.status === 'COMPLETED') break
    }
  } catch (error) {
    if (request.signal?.aborted) return searchFailure('aborted', 'perplexity', 'cancelled')
    return searchFailure('network', 'perplexity', feed.clean(error instanceof Error ? error.message : String(error)))
  }
  const hits = hitsOf(snapshot)
  if (hits.length === 0) return searchFailure('key-refused', 'perplexity', `Perplexity answered with no sources, as it does for a signed-out session; ${signInDoor('perplexity')} signs in again`)
  const answer = answerOf(snapshot).trim()
  return {
    ok: true,
    via: 'perplexity',
    tier: 'keyed',
    hits: normaliseHits(filterHitsByDomain(hits, request.allowedDomains, request.blockedDomains), request.maxResults ?? DEFAULT_MAX_RESULTS),
    ...(answer !== '' ? { commentary: [feed.clean(answer)] } : {}),
  }
}

async function liveFeed(signal: AbortSignal): Promise<PerplexityFeed | undefined> {
  const { signInFeed } = await import('../../../models/sign-in/slot/feed.js')
  return signInFeed('perplexity', signal)
}

export async function perplexitySearch(request: SearchRequest, io: PerplexitySearchIo = {}): Promise<SearchOutcome> {
  const clock = io.clock ?? liveSearchClock
  return withSearchTurn('perplexity', PACING, clock, request.signal, async wait => {
    if (request.signal?.aborted) return searchFailure('aborted', 'perplexity', 'cancelled')
    if (wait > 0) return searchFailure('rate-limited', 'perplexity', `wait ${secondsLeftLabel(wait)}; no request made`)
    const feed = await (io.feed ?? liveFeed)(request.signal ?? new AbortController().signal)
    if (feed === undefined) return searchFailure('no-backend', 'perplexity', `not signed in to Perplexity (${signInDoor('perplexity')}, or set PERPLEXITY_API_KEY)`)
    return feed.source === 'env' ? searchWithKey(request, feed, clock) : askSignedIn(request, feed, clock)
  })
}
