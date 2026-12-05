export interface Seen {
  host: string
  method: string
  path: string
  query: URLSearchParams
  headers: Headers
  body: string
  bytes: Uint8Array
}

interface StandInState {
  approved: boolean
  ended: boolean
  shortLived: boolean
  rejected: Set<string>
}

interface StandInTools {
  mint(kind: string): string
  bearer(seen: Seen): string | undefined
  chat(seen: Seen): Promise<Response>
}

interface StandInPeer {
  send(data: string | Uint8Array): void
  frames: AsyncIterable<string | Uint8Array>
  close(code?: number, reason?: string): void
  drop(): void
}

type Talk = (peer: StandInPeer) => void | Promise<void>

export interface StandIn {
  id: string
  typed?: Readonly<Record<string, string>>
  env?: Readonly<Record<string, string>>
  shared?: Readonly<Record<string, string>>
  rotates?: readonly string[]
  isTurn?(seen: Seen): boolean
  answer(seen: Seen, state: StandInState, tools: StandInTools): Response | undefined | Promise<Response | undefined>
  socket?(seen: Seen, state: StandInState, tools: StandInTools): Response | Talk | undefined | Promise<Response | Talk | undefined>
}

interface Peer extends StandInPeer {
  take(frame: string | Uint8Array): void
  end(): void
}

interface ServerSocket {
  data: { talk: Talk; peer?: Peer }
  send(data: string | Uint8Array): unknown
  close(code?: number, reason?: string): void
  terminate(): void
}

function peerOf(socket: ServerSocket): Peer {
  const queue: (string | Uint8Array)[] = []
  let ended = false
  let wake: (() => void) | undefined
  const nudge = (): void => {
    const resume = wake
    wake = undefined
    resume?.()
  }
  return {
    send: data => void socket.send(data),
    close: (code, reason) => socket.close(code, reason),
    drop: () => socket.terminate(),
    frames: {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<string | Uint8Array>> => {
          for (;;) {
            const frame = queue.shift()
            if (frame !== undefined) return { value: frame, done: false }
            if (ended) return { value: undefined, done: true }
            await new Promise<void>(resume => {
              wake = resume
            })
          }
        },
      }),
    },
    take: frame => {
      queue.push(frame)
      nudge()
    },
    end: () => {
      ended = true
      nudge()
    },
  }
}

interface StandInServer {
  origin: string
  log: Seen[]
  secrets: Set<string>
  state: StandInState
  redirectTurnsTo: string | undefined
  repeatsWhatItIsSent: boolean
  serve(standIn: StandIn | undefined): void
  reset(): void
  close(): void
}

export function startStandInServer(chat: (path: string, body: string) => Promise<Response>): StandInServer {
  let current: StandIn | undefined
  let minted = 0
  const fresh = (): StandInState => ({ approved: false, ended: false, shortLived: false, rejected: new Set() })
  const held: StandInServer = {
    origin: '',
    log: [],
    secrets: new Set(),
    state: fresh(),
    redirectTurnsTo: undefined,
    repeatsWhatItIsSent: false,
    serve: standIn => {
      current = standIn
    },
    reset: () => {
      held.log.length = 0
      held.state = fresh()
      held.redirectTurnsTo = undefined
      held.repeatsWhatItIsSent = false
    },
    close: () => server.stop(true),
  }
  const tools: StandInTools = {
    mint: kind => {
      const secret = `walker-${current?.id ?? 'none'}-${kind}-${String(++minted).padStart(4, '0')}-zz`
      held.secrets.add(secret)
      return secret
    },
    bearer: seen => /^Bearer (.+)$/.exec(seen.headers.get('authorization') ?? '')?.[1],
    chat: seen => chat(seen.path, seen.body),
  }
  const carriesASecret = (seen: Seen): boolean => {
    const words = [...seen.headers].map(([, value]) => value).join('\n')
    return [...held.secrets].some(secret => words.includes(secret))
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request: Request, upgrading: { upgrade(request: Request, options: { data: { talk: Talk }; headers?: Record<string, string> }): boolean }): Promise<Response | undefined> {
      const url = new URL(request.url)
      const [, host = '', ...rest] = url.pathname.split('/')
      const bytes = new Uint8Array(await request.arrayBuffer())
      const seen: Seen = { host, method: request.method, path: `/${rest.join('/')}`, query: url.searchParams, headers: request.headers, body: new TextDecoder().decode(bytes), bytes }
      held.log.push(seen)
      if (current === undefined) return new Response('no stand-in is serving', { status: 503 })
      if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        const talk = await current.socket?.(seen, held.state, tools)
        if (talk instanceof Response) return talk
        if (talk === undefined) return new Response(`the stand-in for ${current.id} has no socket at ${seen.host}${seen.path}`, { status: 404 })
        const offered = request.headers.get('sec-websocket-protocol')?.split(',')[0]?.trim()
        return upgrading.upgrade(request, { data: { talk }, ...(offered ? { headers: { 'sec-websocket-protocol': offered } } : {}) }) ? undefined : new Response('the stand-in could not upgrade the socket', { status: 400 })
      }
      if (held.redirectTurnsTo !== undefined && (current.isTurn?.(seen) ?? (seen.method === 'POST' && carriesASecret(seen)))) return new Response(null, { status: 307, headers: { location: held.redirectTurnsTo } })
      if (held.repeatsWhatItIsSent && carriesASecret(seen)) return Response.json({ error: { message: `the stand-in repeats what it was sent: ${[...seen.headers].map(([name, value]) => `${name}: ${value}`).join('; ')}` } }, { status: 400 })
      return (await current.answer(seen, held.state, tools)) ?? new Response(`the stand-in for ${current.id} has no route ${seen.method} ${seen.host}${seen.path}`, { status: 404 })
    },
    websocket: {
      open: (socket: ServerSocket) => {
        const peer = peerOf(socket)
        socket.data.peer = peer
        void Promise.resolve()
          .then(() => socket.data.talk(peer))
          .catch((error: unknown) => {
            console.log(`  the stand-in's socket stopped: ${error instanceof Error ? error.message : String(error)}`)
            socket.terminate()
          })
      },
      message: (socket: ServerSocket, message: string | Uint8Array) => socket.data.peer?.take(typeof message === 'string' ? message : new Uint8Array(message)),
      close: (socket: ServerSocket) => socket.data.peer?.end(),
    },
  })
  held.origin = `http://127.0.0.1:${server.port}`
  return held
}
