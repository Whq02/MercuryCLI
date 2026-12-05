import { isIP } from 'node:net'

export const LOOPBACK_REFUSAL = 'a local-setup proof sends nothing off this machine; not sent:'

const sent = globalThis.fetch
const planted = new Set<string>()
const reached: string[] = []
const member = (process.argv[1] ?? 'this proof').replace(/^.*[\\/]scripts[\\/]/, 'scripts/').replaceAll('\\', '/')

export function plantOutsideFetch(url: string): void {
  planted.add(url)
}

function endsRed(): void {
  const exit = process.exit.bind(process)
  process.exit = ((code?: number | string | null) => exit(code ? code : 1)) as typeof process.exit
  process.exitCode = 1
}

export const loopbackFetch = Object.assign(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input : undefined
  const url = new URL(request ? request.url : String(input))
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'))) return sent(input, init)
  const line = `${(init?.method ?? request?.method ?? 'GET').toUpperCase()} ${url.origin}${url.pathname}`
  if (!planted.delete(url.href)) {
    if (reached.length === 0) endsRed()
    reached.push(line)
  }
  throw new Error(`${LOOPBACK_REFUSAL} ${line}`)
}, sent) as typeof fetch

globalThis.fetch = loopbackFetch

process.on('exit', () => {
  if (reached.length > 0) console.error(`\nFAIL ${member} asked a host that is not loopback: ${[...new Set(reached)].join(', ')} — answer that ask in the proof, or serve it from a loopback stand-in`)
})
