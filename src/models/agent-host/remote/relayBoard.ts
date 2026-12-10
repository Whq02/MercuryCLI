import { randomUUID } from 'node:crypto'
import { request, type IncomingMessage } from 'node:http'
import { z } from 'zod/v4'
import { BOARD_PACKET_RULE, type CloudBoardEvent, type CloudPostResult, type CloudReadResult } from '../../../crew/board/contracts.js'
import { CREW_FRAMES, crewFrameJson, proseForCaller } from '../../../engine/message-shapes/crewFrames.js'
import { nextReconnect, openReconnectLadder, type OutageCause, type ReconnectLadder } from '../../../engine/requests/reconnectLadder.js'
import { sleep } from '../../../platform/async/sleep.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import type { Tool, ToolDef } from '../../../tools/kit/tool.js'
import { RELAY_BOARD_POST_PATH, RELAY_BOARD_READ_PATH } from '../relayWire.js'
import { armedRelay, type RelayLink } from './relayArm.js'

export type RemoteCloudSeatInfo = {
  readonly name: string
  readonly team?: string
  readonly captain?: string
}

export function remoteCloudSeatInfo(): RemoteCloudSeatInfo | null {
  if (armedRelay() === undefined) return null
  const name = flagEnv('MERCURY_CLOUD_SEAT_NAME')?.trim()
  if (!name) return null
  const team = flagEnv('MERCURY_CLOUD_SEAT_TEAM')?.trim() || undefined
  const captain = flagEnv('MERCURY_CLOUD_SEAT_CAPTAIN')?.trim() || undefined
  return { name, ...(team === undefined ? {} : { team }), ...(captain === undefined ? {} : { captain }) }
}

function tunnelDown(error: unknown): OutageCause | null {
  const code = (error as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'ENOENT':
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'EPIPE':
    case 'ENOTCONN':
      return { code, words: 'the cloud board tunnel is down' }
    default:
      return null
  }
}

function openBoardRequest(link: RelayLink, path: string, body: string, signal?: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      socketPath: link.socketPath,
      path,
      method: 'POST',
      agent: false,
      ...(signal === undefined ? {} : { signal }),
      headers: {
        authorization: `Bearer ${link.capability}`,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    })
    outgoing.once('response', resolve)
    outgoing.once('error', reject)
    outgoing.end(body)
  })
}

async function sendBoardOp<T extends { ok: boolean }>(path: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const link = armedRelay()
  if (link === undefined) return { ok: false, reason: 'This cloud seat has no active board relay.' } as unknown as T
  const body = JSON.stringify(payload)
  let ladder: ReconnectLadder | undefined
  for (;;) {
    let cause: OutageCause = { code: 'ECONNRESET', words: 'the cloud board tunnel is down' }
    let response: IncomingMessage | undefined
    try {
      response = await openBoardRequest(link, path, body, signal)
    } catch (error) {
      if (signal?.aborted) return { ok: false, reason: 'The board request was cancelled.' } as unknown as T
      const down = tunnelDown(error)
      if (down === null) return { ok: false, reason: error instanceof Error ? error.message : String(error) } as unknown as T
      cause = down
    }
    if (response !== undefined) {
      const chunks: Buffer[] = []
      try {
        for await (const chunk of response) chunks.push(chunk as Buffer)
      } catch (error) {
        if (signal?.aborted) return { ok: false, reason: 'The board request was cancelled.' } as unknown as T
        const down = tunnelDown(error)
        if (down === null) return { ok: false, reason: error instanceof Error ? error.message : String(error) } as unknown as T
        cause = down
        response = undefined
      }
      if (response !== undefined) {
        const text = Buffer.concat(chunks).toString('utf8')
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>
          if (typeof parsed.ok === 'boolean') return parsed as unknown as T
          if (typeof parsed.refused === 'string') return { ok: false, reason: parsed.refused } as unknown as T
        } catch (error) {
          passedOver(error)
        }
        return { ok: false, reason: `The cloud board relay answered ${response.statusCode ?? 'with no status'}.` } as unknown as T
      }
    }
    ladder ??= openReconnectLadder(Date.now(), cause)
    const wait = nextReconnect(ladder, cause, Date.now())
    if (wait.waitMs <= 0) return { ok: false, reason: 'The cloud board tunnel did not come back in time.' } as unknown as T
    await sleep(wait.waitMs, signal)
    if (signal?.aborted) return { ok: false, reason: 'The board request was cancelled.' } as unknown as T
  }
}

export function remoteBoardPost(op: Record<string, unknown>, signal?: AbortSignal): Promise<CloudPostResult> {
  return sendBoardOp<CloudPostResult>(RELAY_BOARD_POST_PATH, op, signal)
}

export function remoteBoardRead(acknowledge?: readonly string[], signal?: AbortSignal): Promise<CloudReadResult> {
  return sendBoardOp<CloudReadResult>(
    RELAY_BOARD_READ_PATH,
    acknowledge && acknowledge.length > 0 ? { acknowledge: [...acknowledge] } : {},
    signal,
  )
}

function sanitizeKey(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
  return cleaned.length > 0 ? cleaned : randomUUID().replace(/-/g, '')
}

function formatRemoteEvent(event: CloudBoardEvent): string {
  const envelope = crewFrameJson({
    eventId: event.eventId,
    who: event.from,
    when: event.at,
    kind: event.kind,
    authorRole: event.role,
    thread: event.thread,
    ...(event.replyTo === undefined ? {} : { replyTo: event.replyTo }),
    ...(event.about === undefined ? {} : { about: event.about }),
  })
  if (event.role === 'owner') return `${CREW_FRAMES.heads.event}${event.eventId}\n${envelope}\n${CREW_FRAMES.heads.owner}: ${proseForCaller(event.text)}`
  return `${CREW_FRAMES.heads.event}${event.eventId}\n${envelope}\n${proseForCaller(`[${event.from}] [${event.kind}]: ${event.text}`)}`
}

export async function remoteBoardBoundary(
  seen: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<{ text: string; eventIds: string[]; named: boolean; lead: boolean; from: string[] } | null> {
  const packet = await remoteBoardRead(undefined, signal)
  if (!packet.ok || packet.events.length === 0) return null
  const fresh = packet.events.filter(event => !seen.has(event.eventId))
  if (fresh.length === 0) return null
  const parts = fresh.map(formatRemoteEvent)
  const eventIds = fresh.map(event => event.eventId)
  const from = fresh.filter(event => event.role !== 'owner').map(event => event.from)
  return {
    text: `${BOARD_PACKET_RULE}\n${parts.join('\n')}`,
    eventIds,
    named: true,
    lead: fresh.some(event => event.role === 'lead' || event.from === 'main'),
    from,
  }
}

export function remoteBoardAcknowledge(ids: readonly string[]): void {
  const unique = [...new Set(ids)].filter(id => id.length > 0 && id.length <= 160)
  if (unique.length === 0) return
  void remoteBoardRead(unique.slice(0, 32)).catch(passedOver)
}

export function remoteCloudSeatBrief(info: RemoteCloudSeatInfo): string {
  return [
    `You are ${info.name}${info.team ? `, team ${info.team},` : ''} on this session's live crew board as a cloud seat, with the lead (main)${info.captain ? ` and captain ${info.captain}` : ''}.`,
    'Use CrewBoard to read posts delivered to you and post replies or results.',
    'You may post to main, your captain, your team, or the author of a post sent to you; address recipients in mentions (never @all).',
    'Plain output reaches no other seat: your words reach a seat only as a CrewBoard post or in your final result.',
  ].join(' ')
}

const remoteBoardInputSchema = z.object({
  op: z.enum(['read', 'post']).describe('read fetches unacknowledged posts sent to this seat; post sends a board post.'),
  clientOpId: z.string().min(1).max(64).optional().describe('Optional idempotency key for post (letters, digits, dashes, underscores).'),
  kind: z.enum(['ask', 'answer', 'blocker', 'result', 'correction']).optional().describe('Kind of post.'),
  text: z.string().min(1).optional().describe('Post body (at most 8 KB).'),
  mentions: z.array(z.string()).max(8).optional().describe('Addressed seats or your team (main, your captain, your team, or author of a post sent to you).'),
  about: z.string().max(200).optional().describe('Short subject (at most 200 characters).'),
  replyTo: z.string().max(160).optional().describe('Event id of a post sent to this seat.'),
  corrects: z.string().max(160).optional().describe('Event id of one of your own earlier posts.'),
  acknowledge: z.array(z.string().max(160)).max(32).optional().describe('Event ids delivered to this seat to acknowledge on read.'),
}).strict()

export function remoteBoardTool(buildTool: typeof import('../../../tools/kit/tool.js').buildTool): Tool {
  return buildTool({
    name: 'CrewBoard',
    searchHint: 'read and post on the session crew board from this cloud seat',
    searchKeywords: ['swarm', 'board', 'posts', 'messages', 'crew'],
    shouldDefer: false,
    alwaysLoad: true,
    loadInFullOnCloud: true,
    maxResultSizeChars: 100_000,
    inputSchema: remoteBoardInputSchema,
    isReadOnly: input => input.op === 'read' && !input.acknowledge?.length,
    isConcurrencySafe: () => false,
    async description() { return 'Read posts delivered to this cloud seat and post to the session crew board.' },
    async prompt() { return 'Read or post on the session crew board. You receive only posts naming you, naming your team, or replying to your own posts. Address recipients in mentions (main, your captain, your team, or the author of a post sent to you; never @all). Plain output reaches no other seat.' },
    async checkPermissions(input) { return { behavior: 'allow' as const, updatedInput: input } },
    async call(input, context) {
      if (input.op === 'read') {
        const result = await remoteBoardRead(input.acknowledge, context.abortController?.signal)
        return { data: result }
      }
      if (!input.kind || !input.text) {
        return { data: { ok: false, reason: 'A post needs kind and text; nothing was posted.' } }
      }
      const key = sanitizeKey(input.clientOpId ?? context.toolUseId ?? randomUUID().replace(/-/g, ''))
      const payload: Record<string, unknown> = {
        key,
        kind: input.kind,
        text: input.text,
        ...(input.mentions !== undefined ? { mentions: input.mentions } : {}),
        ...(input.about !== undefined ? { about: input.about } : {}),
        ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
        ...(input.corrects !== undefined ? { corrects: input.corrects } : {}),
      }
      const result = await remoteBoardPost(payload, context.abortController?.signal)
      return { data: result }
    },
    mapToolResultToToolResultBlockParam(result, toolUseId) {
      return { type: 'tool_result', tool_use_id: toolUseId, content: crewFrameJson(result) }
    },
    renderToolUseMessage(input) { return input.op },
    renderToolResultMessage(result) {
      if (!result || typeof result !== 'object') return 'Done'
      if ('reason' in result && typeof result.reason === 'string') return result.reason
      if ('events' in result && Array.isArray(result.events)) return `${result.events.length} posts`
      return 'Posted'
    },
  } satisfies ToolDef<typeof remoteBoardInputSchema>)
}
