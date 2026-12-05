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

export interface StandIn {
  id: string
  typed?: Readonly<Record<string, string>>
  env?: Readonly<Record<string, string>>
  shared?: Readonly<Record<string, string>>
  rotates?: readonly string[]
  isTurn?(seen: Seen): boolean
  answer(seen: Seen, state: StandInState, tools: StandInTools): Response | undefined | Promise<Response | undefined>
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
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const [, host = '', ...rest] = url.pathname.split('/')
      const bytes = new Uint8Array(await request.arrayBuffer())
      const seen: Seen = { host, method: request.method, path: `/${rest.join('/')}`, query: url.searchParams, headers: request.headers, body: new TextDecoder().decode(bytes), bytes }
      held.log.push(seen)
      if (current === undefined) return new Response('no stand-in is serving', { status: 503 })
      if (held.redirectTurnsTo !== undefined && (current.isTurn?.(seen) ?? (seen.method === 'POST' && carriesASecret(seen)))) return new Response(null, { status: 307, headers: { location: held.redirectTurnsTo } })
      if (held.repeatsWhatItIsSent && carriesASecret(seen)) return Response.json({ error: { message: `the stand-in repeats what it was sent: ${[...seen.headers].map(([name, value]) => `${name}: ${value}`).join('; ')}` } }, { status: 400 })
      return (await current.answer(seen, held.state, tools)) ?? new Response(`the stand-in for ${current.id} has no route ${seen.method} ${seen.host}${seen.path}`, { status: 404 })
    },
  })
  held.origin = `http://127.0.0.1:${server.port}`
  return held
}
