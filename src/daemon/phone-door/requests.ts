import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, sep } from 'node:path'
import type { Duplex } from 'node:stream'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { Admitted } from './fence.ts'
import { APP_PAGE } from './record.ts'
import { type Admission, type Answer, type Asked, type Forwarder, type Gate, OPEN_ON_PHONE, type PhoneIdentity, type Route, type Via } from './seam.ts'
import { PAIRING_PATH, type Pairing } from './wire/pairing.ts'

export const DOOR_PATH = '/door'
export const VOUCH_PATH = '/phone/vouch'
export const UNPAIR_PATH = '/phone/unpair'

const DOORS_OWN_PATHS = '/phone/'
const BODY_CAP_BYTES = 64 * 1024

type BuiltFile = { readonly path: string; readonly size: number; readonly tag: string; readonly bytes?: Buffer }

const FILE_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
}

const EVERY_ANSWER = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } as const

type RouteMethod = 'GET' | 'POST' | 'DELETE'

type RequestsNeeds = {
  readonly appDir: string | null
  readonly localOrigin: string
  readonly machines: (asked: Asked) => Pairing['machines'] | Promise<Pairing['machines']>
}

export type Requests = {
  setGate(gate: Gate): void
  route(method: RouteMethod, path: string, route: Route): void
  onApproach(look: (host: string) => Promise<void>): void
  ownOrigin(origin: string, admits?: (peer: Forwarder) => boolean): () => void
  serve(request: IncomingMessage, response: ServerResponse, admitted: Admitted): void
  admitUpgrade(request: IncomingMessage, socket: Duplex, admitted: Admitted): Promise<PhoneIdentity | null>
}

function one(request: IncomingMessage, name: string): string | null {
  const sent = request.headersDistinct[name]
  return sent !== undefined && sent.length === 1 ? sent[0]! : null
}

function isNavigation(request: IncomingMessage): boolean {
  if (request.method !== 'GET') return false
  if (Object.keys(request.headersDistinct).some(name => name.startsWith('sec-fetch-'))) return one(request, 'sec-fetch-mode') === 'navigate'
  return request.headersDistinct.accept?.some(value => value.split(',').some(item => item.split(';', 1)[0]?.trim().toLowerCase() === 'text/html')) ?? false
}

function askedOf(request: IncomingMessage, via: Via, serving: string, admitted: Admitted): Asked {
  const origin = one(request, 'origin')
  const cookies = origin === serving || (request.headersDistinct.origin === undefined && (request.method === 'GET' || request.method === 'HEAD'))
  const header = (name: string) => {
    const key = name.toLowerCase()
    if (key === 'cookie' && !cookies) return null
    return one(request, key)
  }
  return {
    via,
    ...(typeof admitted.forwarder === 'object' ? { device: admitted.forwarder } : {}),
    method: request.method ?? 'GET',
    path: new URL(request.url ?? '/', serving).pathname,
    host: one(request, 'host') ?? '',
    origin,
    header,
    cookie: name => {
      const sent = header('cookie')
      if (sent === null) return null
      const found = sent.split(';').flatMap(pair => (pair.trim().startsWith(`${name}=`) ? [pair.trim().slice(name.length + 1)] : []))
      return found.length === 1 ? found[0]! : null
    },
  }
}

function namedPeer(asked: Asked): boolean {
  return asked.via === 'serve' && asked.device !== undefined && asked.device.login !== null
}

function siblingSocket(asked: Asked): boolean {
  if (!namedPeer(asked) || asked.method !== 'GET' || asked.header('upgrade')?.toLowerCase() !== 'websocket' || asked.origin === null) return false
  const page = URL.parse(asked.origin)
  return page?.protocol === 'https:' && page.origin === asked.origin
}

type Part = { readonly start: number; readonly end: number } | 'whole' | 'unmet'

function partOf(range: string | null, size: number): Part {
  const asked = range === null ? null : /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (asked === null || (asked[1] === '' && asked[2] === '')) return 'whole'
  if (asked[1] === '') {
    const last = Number(asked[2])
    return last === 0 || size === 0 ? 'unmet' : { start: Math.max(0, size - last), end: size - 1 }
  }
  const start = Number(asked[1])
  const end = asked[2] === '' ? size - 1 : Math.min(Number(asked[2]), size - 1)
  return start >= size || start > end ? 'unmet' : { start, end }
}

function headOf(status: number, headers: Readonly<Record<string, string | number>>): string {
  const lines = Object.entries({ ...EVERY_ANSWER, 'Cache-Control': 'no-store', Connection: 'close', ...headers }).map(([name, value]) => `${name}: ${value}`)
  return `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\n${lines.join('\r\n')}\r\n\r\n`
}

function bodyOf(request: IncomingMessage): Promise<string | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= BODY_CAP_BYTES) chunks.push(chunk)
    })
    request.on('end', () => resolve(size > BODY_CAP_BYTES ? null : Buffer.concat(chunks).toString('utf8')))
    request.on('error', () => resolve(null))
  })
}

const retryPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mercury</title><style>html{color-scheme:light dark;font:1.1rem system-ui}body{margin:12vh 8vw}button{font:inherit;padding:.6em 1.2em}</style><p>Mercury didn't answer in time.</p><button onclick="location.reload()">Try again</button>`
const retryHeaders = { 'Retry-After': '1', Connection: 'close', 'Cache-Control': 'no-store' }

function tryAgain(request: IncomingMessage, response: ServerResponse): void {
  const document = request.method === 'GET' && (one(request, 'sec-fetch-dest') === 'document' || (one(request, 'sec-fetch-dest') === null && one(request, 'accept')?.includes('text/html')))
  const body = document ? retryPage : ''
  response.writeHead(503, { ...EVERY_ANSWER, ...retryHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  response.end(body)
}

export function doorRequests(needs: RequestsNeeds): Requests {
  const origins = new Map<string, (peer: Forwarder) => boolean>([[needs.localOrigin, peer => peer === undefined || peer === 'web']])
  const routes = new Map<string, Route>()
  let gate: Gate | null = null

  const admit = async (asked: Asked): Promise<Admission> => (gate === null ? { admit: true, paired: null } : gate(asked))

  const localHost = new URL(needs.localOrigin).host
  const elsewhere = `The phone’s door answers only at ${needs.localOrigin}.`

  let approach: ((host: string) => Promise<void>) | undefined
  const unnamed = 'The computer’s Tailscale did not tell Mercury which device is calling. Tailscale before 1.106 cannot: update Tailscale on the computer, then open this address again.'
  const refusedRoad = (peer: Forwarder, host: string | null) => {
    if (peer === 'self') return OPEN_ON_PHONE
    if (peer === 'refused' || typeof peer === 'object') return 'This address is for the computer owner’s devices. Sign this device in to the same Tailscale account as the computer, then open the address again.'
    if (peer === undefined && host !== null && host !== localHost && [...origins.keys()].some(origin => new URL(origin).host === host)) return unnamed
    return elsewhere
  }
  const wrongPage = 'Open the phone app from one of your Mercury computers.'
  const roadOf = async (request: IncomingMessage, admitted: Admitted): Promise<{ asked: Asked; own: boolean } | { refused: string }> => {
    const host = one(request, 'host')
    const peer = admitted.forwarder
    if (host === null || peer === 'self') return { refused: refusedRoad(peer, host) }
    if (host !== localHost && (request.method === 'GET' || typeof peer === 'object')) await approach?.(host)
    const serving = [...origins].find(([origin, admits]) => new URL(origin).host === host && admits(peer))?.[0]
    if (!serving) return { refused: refusedRoad(peer, host) }
    const via = serving === needs.localOrigin ? 'local' : 'serve'
    if (via === 'local' && admitted.unnamed !== null) return { refused: admitted.unnamed }
    const asked = askedOf(request, via, serving, admitted)
    return { asked, own: asked.origin === serving }
  }

  const words = (response: ServerResponse, status: number, said: string, headers: Readonly<Record<string, string>> = {}): void => {
    response.writeHead(status, { ...EVERY_ANSWER, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    response.end(`${said}\n`)
  }

  const send = (response: ServerResponse, answer: Answer): void => {
    response.writeHead(answer.status, { ...EVERY_ANSWER, 'Cache-Control': 'no-store', ...(answer.json === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...answer.headers })
    response.end(answer.json === undefined ? '' : JSON.stringify(answer.json))
  }

  const builtFile = async (path: string): Promise<BuiltFile | null> => {
    try {
      const wanted = decodeURIComponent(path)
      if (wanted.includes('\0')) return null
      const name = wanted.endsWith('/') ? `${wanted}${APP_PAGE}` : wanted
      const dir = needs.appDir
      if (dir === null) return (await import('./phoneApp.js')).bundledPhoneFile(name)
      const root = await realpath(dir)
      const real = await realpath(join(root, name))
      if (!real.startsWith(root + sep)) return null
      const read = await stat(real)
      return read.isFile() ? { path: real, size: read.size, tag: `W/"${read.size.toString(16)}-${Math.round(read.mtimeMs).toString(16)}"` } : null
    } catch {
      return null
    }
  }

  const file = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
    const doorsOwn = path === DOOR_PATH || path.startsWith(DOORS_OWN_PATHS)
    if (doorsOwn) return words(response, 404, 'The phone’s door has nothing at this path.')
    const found = (await builtFile(path)) ?? (isNavigation(request) ? await builtFile('/') : null)
    if (found === null) return words(response, 404, 'This file is not in the phone app. Reload the app to get the current files.')
    const { tag } = found
    const headers = { ...EVERY_ANSWER, 'Content-Type': FILE_TYPES[extname(found.path).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes', ETag: tag }
    if (one(request, 'if-none-match') === tag) {
      response.writeHead(304, headers)
      response.end()
      return
    }
    const part = partOf(one(request, 'range'), found.size)
    if (part === 'unmet') {
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${found.size}` })
      response.end()
      return
    }
    const span = part === 'whole' ? { start: 0, end: found.size - 1 } : part
    response.writeHead(part === 'whole' ? 200 : 206, { ...headers, 'Content-Length': span.end - span.start + 1, ...(part === 'whole' ? {} : { 'Content-Range': `bytes ${span.start}-${span.end}/${found.size}` }) })
    if (request.method === 'HEAD' || found.size === 0) {
      response.end()
      return
    }
    if (found.bytes) {
      response.end(found.bytes.subarray(span.start, span.end + 1))
      return
    }
    createReadStream(found.path, span)
      .on('error', () => response.destroy())
      .pipe(response)
  }

  const answer = async (request: IncomingMessage, response: ServerResponse, admitted: Admitted): Promise<void> => {
    if (admitted.forwarder === 'retry') return tryAgain(request, response)
    const road = await roadOf(request, admitted)
    if ('refused' in road) return words(response, 403, road.refused)
    const { asked, own } = road
    const reads = asked.method === 'GET' || asked.method === 'HEAD'
    const noOrigin = request.headersDistinct.origin === undefined
    if (asked.method === 'POST' && (asked.path === VOUCH_PATH || asked.path === UNPAIR_PATH)) {
      if (!noOrigin || !namedPeer(asked)) return words(response, 403, wrongPage)
      if (asked.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return words(response, 415, 'The phone’s door takes JSON here.')
    } else if (!own && !(reads && noOrigin)) return words(response, 403, wrongPage)
    const route = routes.get(`${asked.method} ${asked.path}`)
    if (route !== undefined) {
      const body = reads ? '' : await bodyOf(request)
      if (body === null) return words(response, 413, `The phone’s door takes at most ${BODY_CAP_BYTES / 1024} KB in a request.`, { Connection: 'close' })
      return send(response, await route(asked, body))
    }
    if (!reads) return words(response, 405, 'The phone’s door has nothing to do with this request.', { Allow: 'GET, HEAD' })
    if (asked.path === PAIRING_PATH) {
      const admission = await admit(asked)
      return send(response, admission.admit ? { status: 200, json: { device: admission.paired, machines: await needs.machines(asked) } satisfies Pairing } : admission.answer)
    }
    return file(request, response, asked.path)
  }

  return {
    setGate(next) {
      gate = next
    },
    route(method, path, route) {
      routes.set(`${method} ${path}`, route)
    },
    onApproach(look) {
      approach = look
    },
    ownOrigin(origin, admits = () => true) {
      const own = new URL(origin).origin
      origins.set(own, admits)
      return () => {
        if (own !== needs.localOrigin) origins.delete(own)
      }
    },
    serve(request, response, admitted) {
      answer(request, response, admitted).catch(error => {
        logForDebugging(`[phone-door] a request failed: ${errorMessage(error)}`, { level: 'warn' })
        if (response.headersSent) response.destroy()
        else words(response, 500, 'The phone’s door failed on this request.')
      })
    },
    async admitUpgrade(request, socket, admitted) {
      const refuse = (status: number, said: string): null => {
        const body = `${said}\n`
        socket.end(`${headOf(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })}${body}`)
        return null
      }
      try {
        if (admitted.forwarder === 'retry') {
          socket.end(headOf(503, { ...retryHeaders, 'Content-Length': 0 }))
          return null
        }
        const road = await roadOf(request, admitted)
        if ('refused' in road) return refuse(403, road.refused)
        const { asked, own } = road
        if (asked.path !== DOOR_PATH) return refuse(404, `The phone’s door has its socket at ${DOOR_PATH}.`)
        if (!own && !siblingSocket(asked)) return refuse(403, wrongPage)
        const admission = await admit(asked)
        if (admission.admit) {
          if (!own && (admission.paired === null || admission.helloDevice === undefined)) return refuse(403, wrongPage)
          return admission
        }
        const body = admission.answer.json === undefined ? '' : JSON.stringify(admission.answer.json)
        socket.end(`${headOf(admission.answer.status, { ...(admission.answer.json === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...admission.answer.headers, 'Content-Length': Buffer.byteLength(body) })}${body}`)
        return null
      } catch (error) {
        logForDebugging(`[phone-door] an upgrade failed: ${errorMessage(error)}`, { level: 'warn' })
        return refuse(500, 'The phone’s door failed on this request.')
      }
    },
  }
}
