import { passedOver } from '../../../platform/errors/passedOver.js'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const CROSS_ORIGIN_HEADERS = new Set(['accept', 'content-type', 'user-agent'])
const BODY_HEADERS = ['content-type', 'content-encoding', 'content-language', 'content-location']
const MAX_REDIRECTS = 20

export function keepHeadersWithinOrigin(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
    let request: RequestInit = { ...init, redirect: 'manual' }
    for (let hop = 0; ; hop++) {
      const response = await fetchImpl(url.href, request)
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null
      if (location === null) return response
      void response.body?.cancel().catch(passedOver)
      if (hop === MAX_REDIRECTS) throw new TypeError(`fetch failed: ${url.origin} redirected more than ${MAX_REDIRECTS} times`)
      const next = new URL(location, url)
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
