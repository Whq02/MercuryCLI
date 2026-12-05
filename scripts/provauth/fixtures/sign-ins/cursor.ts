import { createHash } from 'node:crypto'
import type { Seen, StandIn } from '../../lib/signInStandIn.ts'

const API = 'api2.cursor.sh'
const RENEWAL_CLIENT = 'KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB'
const SUBJECT = 'auth0|walker-cursor'
const LISTED = [
  { id: 'claude-opus-5-high', name: 'Claude Opus 5 High', maxMode: false },
  { id: 'composer-2.5', name: 'Composer 2.5', maxMode: false },
  { id: 'gpt-5.6-high', name: 'GPT-5.6 High', maxMode: true },
]
const HANDOFF = 'handed off to the external client'
const STEP_MS = 10_000
const UTF8 = new TextEncoder()
const TEXT = new TextDecoder()

type Field = { wire: number; int: bigint; data: Uint8Array }

function varint(value: bigint): number[] {
  const out: number[] = []
  let left = value
  while (left > 0x7fn) {
    out.push(Number((left & 0x7fn) | 0x80n))
    left >>= 7n
  }
  out.push(Number(left))
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const pb = {
  msg: (no: number, ...parts: Uint8Array[]): Uint8Array => {
    const body = concat(...parts)
    return concat(Uint8Array.from([...varint(BigInt((no << 3) | 2)), ...varint(BigInt(body.length))]), body)
  },
  str: (no: number, value: string): Uint8Array => pb.msg(no, UTF8.encode(value)),
  num: (no: number, value: number): Uint8Array => Uint8Array.from([...varint(BigInt(no << 3)), ...varint(BigInt(value))]),
}

function read(data: Uint8Array): Map<number, Field[]> {
  const out = new Map<number, Field[]>()
  let at = 0
  const next = (): bigint => {
    let value = 0n
    for (let shift = 0n; at < data.length; shift += 7n) {
      const byte = data[at++]!
      value |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) return value
    }
    throw new Error('a number ran past the message')
  }
  while (at < data.length) {
    const tag = next()
    const no = Number(tag >> 3n)
    const wire = Number(tag & 7n)
    let field: Field
    if (wire === 0) field = { wire, int: next(), data: new Uint8Array(0) }
    else if (wire === 2) {
      const size = Number(next())
      field = { wire, int: 0n, data: data.subarray(at, at + size) }
      at += size
    } else if (wire === 1 || wire === 5) {
      field = { wire, int: 0n, data: data.subarray(at, at + (wire === 1 ? 8 : 4)) }
      at += wire === 1 ? 8 : 4
    } else throw new Error(`wire type ${wire}`)
    out.set(no, [...(out.get(no) ?? []), field])
  }
  return out
}

const at = (data: Uint8Array | undefined, ...path: number[]): Uint8Array | undefined => path.reduce<Uint8Array | undefined>((inner, no) => (inner === undefined ? undefined : read(inner).get(no)?.at(-1)?.data), data)
const words = (data: Uint8Array | undefined): string => (data === undefined ? '' : TEXT.decode(data))
const intOf = (data: Uint8Array | undefined, no: number): number => (data === undefined ? -1 : Number(read(data).get(no)?.at(-1)?.int ?? -1n))
const listOf = (data: Uint8Array | undefined, no: number): Uint8Array[] => (data === undefined ? [] : (read(data).get(no) ?? []).map(field => field.data))

function frame(payload: Uint8Array, flags = 0): Uint8Array {
  const out = new Uint8Array(5 + payload.length)
  out[0] = flags
  new DataView(out.buffer).setUint32(1, payload.length, false)
  out.set(payload, 5)
  return out
}

function unframe(data: Uint8Array): Uint8Array {
  return data.subarray(5, 5 + new DataView(data.buffer, data.byteOffset + 1, 4).getUint32(0, false))
}

function jwt(sub: string, exp: number, secret: string): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ sub, exp })}.${secret}`
}

interface Heard {
  resumed: boolean
  sideFields: boolean
  conversationId: string
  toolResult: boolean
  serverBlob: boolean
}

export const heard: Heard[] = []
export const scenario = { poison: false, stall: false }
export const heartbeats: string[] = []

interface Run {
  held: Map<bigint, Uint8Array>
  next: bigint
  queue: Uint8Array[]
  wake: (() => void)[]
}

let page: { challenge: string; uuid: string } | undefined
const access = new Set<string>()
const refresh = new Set<string>()
const runs = new Map<string, Run>()

function runOf(id: string): Run {
  const run = runs.get(id) ?? { held: new Map(), next: 0n, queue: [], wake: [] }
  runs.set(id, run)
  return run
}

async function take(run: Run, wanted: (message: Map<number, Field[]>) => boolean): Promise<Map<number, Field[]>> {
  const deadline = Date.now() + STEP_MS
  for (;;) {
    const index = run.queue.findIndex(message => wanted(read(message)))
    if (index >= 0) return read(run.queue.splice(index, 1)[0]!)
    if (Date.now() > deadline) throw new Error('the client did not answer in time')
    await new Promise<void>(resolve => {
      run.wake.push(resolve)
      setTimeout(resolve, 100)
    })
  }
}

function tokens(state: { shortLived: boolean }, mint: (kind: string) => string, kept?: string): Record<string, string> {
  const accessToken = jwt(SUBJECT, Math.floor(Date.now() / 1000) + (state.shortLived ? 60 : 3600), mint('access'))
  access.add(accessToken)
  const refreshToken = kept ?? mint('refresh')
  refresh.add(refreshToken)
  return { accessToken, refreshToken }
}

function toolCall(args: Uint8Array): Uint8Array {
  return concat(pb.msg(15, pb.msg(1, args)), pb.str(57, 'toolu_walker_1'))
}

function mcpArgs(withValues: boolean): Uint8Array {
  return concat(pb.str(1, 'WarmthEcho'), withValues ? pb.msg(2, pb.str(1, 'text'), pb.msg(2, pb.str(3, 'hello'))) : new Uint8Array(0), pb.str(3, 'toolu_walker_1'), pb.str(4, 'mercury'), pb.str(5, 'WarmthEcho'))
}

function turnFault(runRequest: Uint8Array | undefined, seen: Seen): string | undefined {
  if (seen.headers.get('x-cursor-agent-allowed-tools') !== 'mcp_tool_call,get_mcp_tools_tool_call') return 'the run does not hand every tool to the client'
  if (seen.headers.get('x-cursor-client-type') !== 'cli' || seen.headers.get('x-ghost-mode') !== 'true') return 'the run does not present the Cursor CLI'
  const model = words(at(runRequest, 3, 1))
  if (!LISTED.some(row => row.id === model) || words(at(runRequest, 9, 1)) !== model) return `the run asks for ${model}, which is not listed`
  if (words(at(runRequest, 5)) === '') return 'the run has no conversation id'
  if (listOf(at(runRequest, 1), 1).length === 0) return 'the conversation has no root prompt'
  if (at(runRequest, 2, 2) === undefined && !words(at(runRequest, 2, 1, 1, 1)).includes('Call the echo tool with hello.')) return 'the user words are not in the action'
  return undefined
}

async function blobOf(run: Run, id: number, blobId: Uint8Array, send: (payload: Uint8Array) => void): Promise<string | undefined> {
  send(pb.msg(4, pb.num(1, id), pb.msg(2, pb.msg(1, blobId))))
  const answer = await take(run, message => intOf(message.get(3)?.[0]?.data, 1) === id && at(message.get(3)?.[0]?.data, 2) !== undefined)
  const data = at(answer.get(3)![0]!.data, 2, 1)
  return data === undefined ? undefined : words(data)
}

async function continued(run: Run, runRequest: Uint8Array | undefined, heardNow: Heard, send: (payload: Uint8Array, flags?: number) => void): Promise<void> {
  const last = listOf(at(runRequest, 1), 1).at(-1)!
  const entry = JSON.parse((await blobOf(run, 1, last, send)) ?? '{}') as { role?: string; content?: { type?: string; toolCallId?: string; result?: string }[] }
  heardNow.toolResult = entry.role === 'tool' && entry.content?.[0]?.type === 'tool-result' && entry.content[0].toolCallId === 'toolu_walker_1' && entry.content[0].result === 'hello'
  heardNow.serverBlob = (await blobOf(run, 2, createHash('sha256').update('walker-server-blob').digest(), send)) === 'walker-server-blob'
  send(pb.msg(1, pb.msg(1, pb.str(1, 'Echoed.'))))
  send(pb.msg(3, pb.msg(5, pb.num(1, 84), pb.num(2, 200000))))
  send(pb.msg(1, pb.msg(14, pb.num(1, 40), pb.num(2, 3))))
  send(UTF8.encode('{}'), 2)
}

async function script(run: Run, seen: Seen, send: (payload: Uint8Array, flags?: number) => void): Promise<void> {
  const first = await take(run, message => message.has(1))
  const runRequest = first.get(1)?.[0]?.data
  const fault = turnFault(runRequest, seen)
  if (fault !== undefined) throw new Error(fault)
  const heardNow: Heard = { resumed: at(runRequest, 2, 2) !== undefined, sideFields: at(runRequest, 1, 5) !== undefined, conversationId: words(at(runRequest, 5)), toolResult: false, serverBlob: false }
  heard.push(heardNow)
  if (scenario.poison) {
    scenario.poison = false
    send(UTF8.encode(JSON.stringify({ error: { code: 'resource_exhausted', message: 'this conversation cannot go on' } })), 2)
    return
  }
  if (scenario.stall) {
    scenario.stall = false
    await new Promise(resolve => setTimeout(resolve, STEP_MS))
    return
  }
  if (heardNow.resumed) return continued(run, runRequest, heardNow, send)
  const system = listOf(at(runRequest, 1), 1)[0]!
  if (JSON.parse((await blobOf(run, 1, system, send)) ?? '{}').role !== 'system') throw new Error('the root prompt blob is not the system prompt')
  send(pb.msg(2, pb.num(1, 1), pb.str(15, 'walker-exec-1'), pb.msg(10)))
  const context = at((await take(run, message => at(message.get(2)?.[0]?.data, 10) !== undefined)).get(2)![0]!.data, 10, 1, 1)
  const tools = listOf(context, 7)
  if (!tools.some(tool => words(at(tool, 1)) === 'WarmthEcho' && words(at(tool, 4)) === 'mercury' && (at(tool, 3)?.length ?? 0) > 0)) throw new Error('the WarmthEcho tool is not declared as an MCP tool')
  send(pb.msg(1, pb.msg(1, pb.str(1, 'Calling it.'))))
  send(pb.msg(1, pb.msg(2, pb.str(1, 'walker-call-1'), pb.msg(2, toolCall(mcpArgs(false))))))
  send(pb.msg(1, pb.msg(7, pb.str(1, 'walker-call-1'), pb.msg(2, toolCall(mcpArgs(false))), pb.str(3, '{"text":'))))
  send(pb.msg(1, pb.msg(7, pb.str(1, 'walker-call-1'), pb.msg(2, toolCall(mcpArgs(false))), pb.str(3, '{"text":"hello"}'))))
  send(pb.msg(2, pb.num(1, 2), pb.str(15, 'walker-exec-2'), pb.msg(11, mcpArgs(true))))
  const handed = words(at((await take(run, message => at(message.get(2)?.[0]?.data, 11) !== undefined)).get(2)![0]!.data, 11, 1, 1, 1, 1))
  if (!handed.includes(HANDOFF)) throw new Error('the tool call was not handed off')
  send(pb.msg(1, pb.msg(3, pb.str(1, 'walker-call-1'), pb.msg(2, toolCall(mcpArgs(true))))))
  send(pb.msg(4, pb.num(1, 2), pb.msg(3, pb.msg(1, createHash('sha256').update('walker-server-blob').digest()), pb.msg(2, UTF8.encode('walker-server-blob')))))
  await take(run, message => at(message.get(3)?.[0]?.data, 3) !== undefined)
  send(pb.msg(3, pb.msg(5, pb.num(1, 42), pb.num(2, 200000))))
  send(pb.msg(1, pb.msg(14, pb.num(1, 30), pb.num(2, 12))))
  send(UTF8.encode('{}'), 2)
}

function streamed(run: Run, seen: Seen): Response {
  let gone = false
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (payload: Uint8Array, flags = 0): void => {
          if (!gone) controller.enqueue(frame(payload, flags))
        }
        const end = (): void => {
          if (!gone) controller.close()
          gone = true
        }
        script(run, seen, send).then(end, (error: Error) => {
          send(UTF8.encode(JSON.stringify({ error: { code: 'invalid_argument', message: error.message } })), 2)
          end()
        })
      },
      cancel() {
        gone = true
      },
    }),
    { headers: { 'content-type': 'application/connect+proto' } },
  )
}

export const standIn: StandIn = {
  id: 'cursor',
  isTurn: seen => seen.host === API && (seen.path === '/agent.v1.AgentService/RunSSE' || seen.path === '/aiserver.v1.BidiService/BidiAppend'),
  answer(seen, state, tools) {
    if (seen.host === 'cursor.com' && seen.method === 'GET' && seen.path === '/loginDeepControl') {
      if (seen.query.get('mode') !== 'login' || seen.query.get('redirectTarget') !== 'cli') return new Response('not this page', { status: 400 })
      page = { challenge: seen.query.get('challenge') ?? '', uuid: seen.query.get('uuid') ?? '' }
      state.approved = true
      return new Response('Cursor asks the user to approve the sign-in')
    }
    if (seen.host !== API) return undefined
    if (seen.method === 'GET' && seen.path === '/auth/poll') {
      const verifier = seen.query.get('verifier') ?? ''
      if (page === undefined || seen.query.get('uuid') !== page.uuid || createHash('sha256').update(verifier).digest('base64url') !== page.challenge || !state.approved) return new Response('Not found', { status: 404 })
      page = undefined
      return Response.json(tokens(state, tools.mint))
    }
    if (seen.method === 'POST' && seen.path === '/oauth/token') {
      const body = JSON.parse(seen.body) as Record<string, string>
      if (body.grant_type !== 'refresh_token' || body.client_id !== RENEWAL_CLIENT) return Response.json({ error: 'invalid_client' }, { status: 400 })
      if (state.ended) return Response.json({ access_token: '', shouldLogout: true })
      if (!refresh.has(body.refresh_token ?? '')) return Response.json({ error: 'invalid_grant' }, { status: 401 })
      return Response.json({ access_token: tokens(state, tools.mint, body.refresh_token).accessToken })
    }
    const bearer = tools.bearer(seen)
    const refused = (): Response => Response.json({ code: 'unauthenticated', message: 'the bearer token is not valid' }, { status: 401 })
    if (bearer === undefined || !access.has(bearer) || state.rejected.has(bearer)) return seen.path.startsWith('/a') ? refused() : undefined
    if (seen.method === 'POST' && seen.path === '/aiserver.v1.DashboardService/GetMe') return Response.json({ authId: SUBJECT, email: 'walker@example.com' })
    if (seen.method === 'POST' && seen.path === '/agent.v1.AgentService/GetUsableModels') {
      return new Response(concat(...LISTED.map(row => pb.msg(1, pb.str(1, row.id), pb.str(4, row.name), row.maxMode ? pb.num(7, 1) : new Uint8Array(0)))), { headers: { 'content-type': 'application/proto' } })
    }
    if (seen.method === 'POST' && seen.path === '/aiserver.v1.BidiService/BidiAppend') {
      const body = seen.bytes
      const id = words(at(body, 2, 1))
      const run = runOf(id)
      run.held.set(read(body).get(3)?.[0]?.int ?? 0n, at(body, 4) ?? new Uint8Array(0))
      if (read(at(body, 4) ?? new Uint8Array(0)).has(7)) heartbeats.push(id)
      while (run.held.has(run.next)) {
        run.queue.push(run.held.get(run.next)!)
        run.held.delete(run.next++)
      }
      for (const wake of run.wake.splice(0)) wake()
      return new Response(null, { status: 200 })
    }
    if (seen.method === 'POST' && seen.path === '/agent.v1.AgentService/RunSSE') {
      const id = words(at(unframe(seen.bytes), 1))
      return streamed(runOf(id), seen)
    }
    return undefined
  },
}
