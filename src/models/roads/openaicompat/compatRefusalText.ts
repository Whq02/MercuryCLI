import { CROSS_ORIGIN_HEADERS } from './compatRedirect.js'

const SCHEME = /^(?:Bearer|Basic|Token)[ \t]+/i
const SHORTEST_SECRET = 8
const REDACTED = '[redacted]'

function sentSecrets(input: RequestInfo | URL, init: RequestInit | undefined): string[] {
  const headers = new Headers(init?.headers ?? (typeof input === 'string' || input instanceof URL ? undefined : input.headers))
  const secrets: string[] = []
  headers.forEach((value, name) => {
    const secret = value.replace(SCHEME, '')
    if (!CROSS_ORIGIN_HEADERS.has(name.toLowerCase()) && secret.length >= SHORTEST_SECRET) secrets.push(secret, JSON.stringify(secret).slice(1, -1))
  })
  return secrets.sort((a, b) => b.length - a.length)
}

export function withoutSentSecrets(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await fetchImpl(input, init)
    const secrets = answer.status < 400 ? [] : sentSecrets(input, init)
    if (secrets.length === 0) return answer
    const said = await answer.text()
    const headers = new Headers(answer.headers)
    headers.delete('content-length')
    headers.delete('content-encoding')
    return new Response(said === '' ? null : secrets.reduce((text, secret) => text.split(secret).join(REDACTED), said), { status: answer.status, statusText: answer.statusText, headers })
  }) as typeof fetch
}
