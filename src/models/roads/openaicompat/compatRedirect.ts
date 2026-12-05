import { passedOver } from '../../../platform/errors/passedOver.js'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
export const CROSS_ORIGIN_HEADERS: ReadonlySet<string> = new Set(['accept', 'content-type', 'user-agent'])
const BODY_HEADERS = ['content-type', 'content-encoding', 'content-language', 'content-location']
const MAX_REDIRECTS = 20

export function keepHeadersWithinOrigin(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.redirect !== undefined && init.redirect !== 'follow') return fetchImpl(input, init)
    const asked = typeof input === 'string' || input instanceof URL ? undefined : input
    let url = new URL(asked === undefined ? String(input) : asked.url)
    let request: RequestInit = asked === undefined
      ? { ...init, redirect: 'manual' }
      : { method: asked.method, headers: asked.headers, signal: asked.signal, ...(asked.body === null ? {} : { body: await asked.clone().arrayBuffer() }), ...init, redirect: 'manual' }
    for (let hop = 0; ; hop++) {
      const response = await fetchImpl(url.href, request)
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null
      if (location === null) return response
      void response.body?.cancel().catch(passedOver)
      if (hop === MAX_REDIRECTS) throw new TypeError(`fetch failed: ${url.origin} redirected more than ${MAX_REDIRECTS} times`)
      const next = URL.canParse(location, url) ? new URL(location, url) : undefined
      if (next === undefined || (next.protocol !== 'http:' && next.protocol !== 'https:')) throw new TypeError(`fetch failed: ${url.origin} redirected to an address that is not http or https`)
      const headers = new Headers(request.headers)
      const method = (request.method ?? 'GET').toUpperCase()
      const asGet = (response.status === 303 && method !== 'GET' && method !== 'HEAD') || ((response.status === 301 || response.status === 302) && method === 'POST')
      if (asGet) for (const name of BODY_HEADERS) headers.delete(name)
      if (next.origin !== url.origin) for (const name of [...headers.keys()]) if (!CROSS_ORIGIN_HEADERS.has(name.toLowerCase())) headers.delete(name)
      request = { ...request, headers, ...(asGet ? { method: 'GET', body: undefined } : {}) }
      url = next
    }
  }) as typeof fetch
}
