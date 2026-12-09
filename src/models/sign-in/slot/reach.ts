import { getOwnerContext } from '../../../engine/run-owner/ownerContext.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { getWebSocketTLSOptions } from '../../../platform/network/mtls.js'
import { getApiFetch, getProxyFetchOptions, getWebSocketProxyAgent } from '../../../platform/network/proxy.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { getUserAgent } from '../../roads/requestHeaders.js'
import { SignInSocketRefused, type SignIn, type SignInEnv, type SignInRequest, type SignInSocket } from './signIn.js'

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost'])
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])
const REDIRECT_CEILING = 5
const CARRIED_TO_ANOTHER_ORIGIN: ReadonlySet<string> = new Set(['accept', 'accept-language', 'user-agent'])
const BODY_HEADERS = ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']
const SOCKET_CEILING_BYTES = 16 * 1024 * 1024

type Fields = Readonly<Record<string, string>>
type Guarded = Pick<SignIn, 'label' | 'hosts'>

export function signInStandIn(env: SignInEnv = hostEnv()): { origin: string; host: string } | { refused: string } | undefined {
  const raw = flagEnv('MERCURY_SIGN_IN_STAND_IN', env)?.trim()
  if (!raw) return undefined
  const url = URL.canParse(raw) ? new URL(raw) : undefined
  if (url === undefined || url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return { refused: 'MERCURY_SIGN_IN_STAND_IN is set to an address that is not http on 127.0.0.1, [::1] or localhost with no path, so it is not used: every sign-in reaches its provider. Unset it, or set it to a loopback address such as http://127.0.0.1:4010.' }
  }
  return { origin: url.origin, host: url.host }
}

export function standInWords(env: SignInEnv = hostEnv()): string | undefined {
  const standIn = signInStandIn(env)
  return standIn !== undefined && 'host' in standIn ? `stand-in at ${standIn.host}` : undefined
}

export function rooted(address: string, env: SignInEnv = hostEnv()): string {
  const standIn = signInStandIn(env)
  if (standIn === undefined || 'refused' in standIn) return address
  const url = new URL(address)
  return `${standIn.origin}/${url.host}${url.pathname}${url.search}`
}

const HOST_PATTERN = /^(?:\*\.(?=[^.]+\.))?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/

function hostMatches(host: string, pattern: string): boolean {
  const wanted = pattern.toLowerCase()
  if (!HOST_PATTERN.test(wanted)) return false
  return wanted.startsWith('*.') ? host.endsWith(wanted.slice(1)) : host === wanted
}

export function addressRefusal(signIn: Guarded, fields: Fields, address: string, scheme: 'https:' | 'wss:' = 'https:'): string | undefined {
  const url = URL.canParse(address) ? new URL(address) : undefined
  const hosts = signIn.hosts(fields)
  if (url !== undefined && url.protocol === scheme && url.username === '' && url.password === '' && hosts.some(pattern => hostMatches(url.hostname.toLowerCase(), pattern))) return undefined
  const named = url === undefined ? 'an address that is not a URL' : url.protocol !== scheme ? `${url.protocol}//${url.host}, which is not ${scheme.slice(0, -1)}` : url.username !== '' || url.password !== '' ? `${url.host} with a user name in the address` : url.host
  return `${signIn.label} would have been sent to ${named}, which is not one of its addresses (${hosts.join(', ')}); nothing was sent there.`
}

function nextHop(from: URL, to: URL, status: number, asked: RequestInit): { address: string; init: RequestInit } | { refused: string } {
  const method = (asked.method ?? 'GET').toUpperCase()
  const headers = new Headers(asked.headers)
  const crosses = to.origin !== from.origin
  if (crosses) for (const name of [...headers.keys()]) if (!CARRIED_TO_ANOTHER_ORIGIN.has(name)) headers.delete(name)
  if ((status === 303 && method !== 'GET' && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
    for (const name of BODY_HEADERS) headers.delete(name)
    const { body: _notCarried, ...kept } = asked
    return { address: to.href, init: { ...kept, method: 'GET', headers: Object.fromEntries(headers) } }
  }
  const body = asked.body ?? undefined
  if (body !== undefined && (crosses || body instanceof ReadableStream)) return { refused: `${to.host}, which would have been sent the request's body again` }
  return { address: to.href, init: { ...asked, headers: Object.fromEntries(headers) } }
}

export function signInFetch(signIn: Guarded, fields: () => Fields, send?: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    if (input instanceof Request) throw new TypeError(`${signIn.label} sends by address and options; a Request object would lose its body at a redirect.`)
    const carrier = send ?? getApiFetch()
    let address = String(input)
    let asked = init
    for (let hop = 0; ; hop++) {
      const refusal = addressRefusal(signIn, fields(), address)
      if (refusal !== undefined) throw new Error(refusal)
      const headers = new Headers(asked.headers)
      if (!headers.has('user-agent')) headers.set('user-agent', getUserAgent())
      const response = await carrier(rooted(address), { ...(send === undefined ? getProxyFetchOptions() : {}), ...asked, headers: Object.fromEntries(headers), redirect: 'manual' } as RequestInit)
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null
      if (location === null || init.redirect === 'manual') return response
      await response.body?.cancel()
      if (init.redirect === 'error') throw new Error(`${signIn.label} answered HTTP ${response.status} with a redirect where none is followed; nothing more was sent.`)
      const to = URL.canParse(location, address) ? new URL(location, address) : undefined
      const elsewhere = to === undefined ? undefined : addressRefusal(signIn, fields(), to.href)
      if (elsewhere !== undefined) throw new Error(elsewhere)
      const next = to === undefined ? { refused: 'an address that could not be read' } : hop < REDIRECT_CEILING ? nextHop(new URL(address), to, response.status, asked) : { refused: 'one address after another without end' }
      if ('refused' in next) throw new Error(`${signIn.label} answered HTTP ${response.status} with a redirect to ${next.refused}; nothing more was sent.`)
      address = next.address
      asked = next.init
    }
  }) as typeof fetch
}

function stopped(signal: AbortSignal, label: string, host: string): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error ? reason : new Error(`${label}'s socket to ${host} ended with its run.`)
}

export async function signInSocket(
  signIn: Guarded,
  fields: Fields,
  address: string,
  init: { headers?: Readonly<Record<string, string>>; protocols?: readonly string[]; signal?: AbortSignal; handshake?: AbortSignal },
): Promise<SignInSocket> {
  const refusal = addressRefusal(signIn, fields, address, 'wss:')
  if (refusal !== undefined) throw new Error(refusal)
  const host = new URL(address).host
  for (const signal of [init.signal, init.handshake]) if (signal?.aborted) throw stopped(signal, signIn.label, host)
  const target = rooted(address).replace(/^http/, 'ws')
  const headers = new Headers(init.headers)
  getOwnerContext()?.relay?.requestHeaders(headers)
  if (!headers.has('user-agent')) headers.set('user-agent', getUserAgent())
  const { default: WebSocket } = await import('ws')
  const agent = getWebSocketProxyAgent(target)
  const socket = new WebSocket(target, [...(init.protocols ?? [])], { headers: Object.fromEntries(headers), followRedirects: false, maxPayload: SOCKET_CEILING_BYTES, ...getWebSocketTLSOptions(), ...(agent !== undefined ? { agent } : {}) })
  const queue: (string | Uint8Array)[] = []
  let held = 0
  let opened = false
  let ended = false
  let asked: number | undefined
  let failure: Error | undefined
  let wake: (() => void) | undefined
  let settle!: (value: { code: number; reason: string }) => void
  const closed = new Promise<{ code: number; reason: string }>(done => {
    settle = done
  })
  const nudge = (): void => {
    const resume = wake
    wake = undefined
    resume?.()
  }
  const fail = (error: Error): void => {
    failure ??= error
    nudge()
  }
  const frames: AsyncIterable<string | Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<string | Uint8Array>> => {
        for (;;) {
          const frame = queue.shift()
          if (frame !== undefined) {
            held -= typeof frame === 'string' ? Buffer.byteLength(frame) : frame.byteLength
            return { value: frame, done: false }
          }
          if (failure !== undefined) throw failure
          if (ended) return { value: undefined, done: true }
          await new Promise<void>(resume => {
            wake = resume
          })
        }
      },
    }),
  }
  return new Promise<SignInSocket>((resolve, reject) => {
    const stop = (signal: AbortSignal): void => {
      const error = stopped(signal, signIn.label, host)
      if (!opened) {
        socket.terminate()
        reject(error)
        return
      }
      fail(error)
      socket.close(1000, 'the run ended')
    }
    const onRun = (): void => stop(init.signal!)
    const onHandshake = (): void => stop(init.handshake!)
    init.signal?.addEventListener('abort', onRun, { once: true })
    init.handshake?.addEventListener('abort', onHandshake, { once: true })
    socket.on('unexpected-response', (request, response) => {
      const status = response.statusCode ?? 0
      const pointed = response.headers.location
      request.destroy()
      reject(status >= 300 && status < 400 ? new Error(`${signIn.label} answered its socket at ${host} with HTTP ${status} pointing to ${pointed ?? 'no address'}; no redirect is followed, and nothing was sent there.`) : new SignInSocketRefused(`${signIn.label} refused its socket at ${host} (HTTP ${status}); nothing more was sent.`, status))
    })
    socket.on('open', () => {
      opened = true
      init.handshake?.removeEventListener('abort', onHandshake)
      resolve({
        send: data => {
          if (socket.readyState !== WebSocket.OPEN) throw new Error(`${signIn.label}'s socket to ${host} is closed; nothing was sent.`)
          socket.send(data)
        },
        frames,
        close: (code = 1000, reason) => {
          asked = code
          socket.close(code, reason)
        },
        closed,
      })
    })
    socket.on('message', (data, binary) => {
      const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
      held += bytes.byteLength
      queue.push(binary ? new Uint8Array(bytes) : bytes.toString('utf8'))
      if (held > SOCKET_CEILING_BYTES) {
        fail(new Error(`${signIn.label}'s socket to ${host} held more than ${SOCKET_CEILING_BYTES / 1024 / 1024} MiB of frames not yet read, so it was closed.`))
        socket.close(1009, 'frames not read')
      }
      nudge()
    })
    socket.on('error', error => {
      if (!opened) reject(new Error(`${signIn.label} could not open its socket to ${host} (${error.message}).`))
      else fail(new Error(`${signIn.label}'s socket to ${host} failed (${error.message}).`))
    })
    socket.on('close', (code, reason) => {
      init.signal?.removeEventListener('abort', onRun)
      init.handshake?.removeEventListener('abort', onHandshake)
      const words = reason.toString('utf8')
      if (!opened) reject(new Error(`${signIn.label}'s socket to ${host} closed before it opened (${code}).`))
      if (code !== 1000 && code !== asked) fail(new Error(`${signIn.label}'s socket to ${host} closed with ${code}${words !== '' ? ` (${words})` : ''}.`))
      ended = true
      settle({ code, reason: words })
      nudge()
    })
  })
}

export function signedFetch(sign: (request: SignInRequest) => Readonly<Record<string, string>>, send: typeof fetch): typeof fetch {
  return ((input: string | URL | Request, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.delete('authorization')
    const signed = sign({ url: String(input instanceof Request ? input.url : input), method: (init.method ?? 'GET').toUpperCase(), ...(typeof init.body === 'string' ? { body: init.body } : {}) })
    for (const [name, value] of Object.entries(signed)) headers.set(name, value)
    return send(input, { ...init, headers: Object.fromEntries(headers) })
  }) as typeof fetch
}
