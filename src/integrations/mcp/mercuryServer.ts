import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { serveStdio, type CallToolResult, type Transport } from '../mcp-shapes/sdk.js'
import { z } from 'zod/v4'
import { errorMessage } from '../../platform/errors/errors.js'
import { logMCPDebug } from '../../platform/logs/errorLog.js'
import type { McpServerConfig } from '../mcp-shapes/mcpServerRecords.js'
import { renderTui } from './renderTuiTool.js'
import { getOriginalCwd, getSessionProjectDir } from '../../boot/process-state/processState.js'
import { getStartingCwd } from '../../platform/files/cwd.js'
import { describeProjectLeases, leaseNoticeFor, listProjectLeases, projectLeaseHolder, releaseProjectLeases, takeProjectLeases, transferProjectLeases, workspaceViewOf, type LeaseHolder } from '../../crew/leases/door.js'
import { observedLeaseHandoffs } from '../../crew/payloads/observed.js'
import { renderCrewPayloads } from '../../crew/payloads/contracts.js'

const SESSION_DIRECTOR = 'main'
const ACTING_META_KEY = 'mercury/acting'

interface ActingCall {
  holder: LeaseHolder
  directory: string
}

type CallContext = { mcpReq: { _meta?: Record<string, unknown> } }

export function mercuryCallMeta(agentId: string | undefined): Record<string, unknown> {
  const acting: ActingCall = { holder: projectLeaseHolder(agentId), directory: getStartingCwd() }
  return { [ACTING_META_KEY]: acting }
}

function actingCall(ctx: CallContext): ActingCall {
  const sent = ctx.mcpReq._meta?.[ACTING_META_KEY] as Partial<ActingCall> | undefined
  const holder = sent?.holder
  if (typeof sent?.directory !== 'string' || typeof holder?.sessionId !== 'string' || typeof holder.agentId !== 'string' || typeof holder.pid !== 'number') {
    throw new Error('the call does not say which agent makes it: a lease call goes through Mercury’s own MCP client, which stamps the acting agent and its directory on the request (mercuryCallMeta, src/integrations/mcp/client.ts)')
  }
  return { holder: { ...holder }, directory: sent.directory }
}

async function boardSeatOf(agentOrName: string): Promise<{ agent: string; name: string } | undefined> {
  const { swarmStore } = await import('../../crew/board/seam.js')
  return swarmStore(false)?.seats().find(seat => seat.agent === agentOrName || seat.name === agentOrName)
}

async function seated(holder: LeaseHolder): Promise<LeaseHolder> {
  const named = { ...holder }
  named.seat ??= (await boardSeatOf(named.agentId))?.name
  if (named.seat === undefined) delete named.seat
  return named
}

async function receivingHolder(root: string, to: string, sessionId: string | undefined, actor: LeaseHolder): Promise<LeaseHolder> {
  if (sessionId !== undefined && sessionId !== actor.sessionId) {
    const known = (await listProjectLeases(root, { sessionId, agentId: to }))[0]?.holder
    if (known === undefined) throw new Error(`agent ${to} of session ${sessionId} holds no lease in this repository, so its process is not known here: it takes one lease first (lease_take), then the handoff lands`)
    return known
  }
  const seat = await boardSeatOf(to)
  const holder = projectLeaseHolder(seat?.agent ?? to)
  if (seat !== undefined) holder.seat = seat.name
  return holder
}

async function handoffAnnounced(actor: LeaseHolder, from: LeaseHolder, to: LeaseHolder, paths: readonly string[], payloads: ReturnType<typeof observedLeaseHandoffs>): Promise<boolean> {
  if (to.sessionId !== actor.sessionId || to.pid !== actor.pid) return false
  const { announceObservedPayloads } = await import('../../crew/agent-results/announce.js')
  const giver = (await boardSeatOf(from.agentId))?.name ?? from.agentId
  return announceObservedPayloads({ fromAgent: from.agentId, toAgent: to.agentId, postedBy: actor.agentId, text: `Lease handoff from ${giver} to ${to.seat ?? to.agentId}: ${paths.join(', ')}`, payloads }).board
}

export const MERCURY_SERVER_NAME = 'mercury'

const MERCURY_SERVER_ENV = 'MERCURY_COORDINATION_MCP'

export function isMercuryServerEnabled(): boolean {
  return flagEnabled(MERCURY_SERVER_ENV)
}

export function isMercuryServer(name: string): boolean {
  return name === MERCURY_SERVER_NAME
}

export function mercuryServerConfig(): Record<string, McpServerConfig> {
  if (!isMercuryServerEnabled()) return {}
  return {
    [MERCURY_SERVER_NAME]: {
      type: 'stdio',
      command: process.execPath,
      args: ['--mercury-server-noop'],
    },
  }
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

function jsonResult(value: unknown): CallToolResult {
  return textResult(JSON.stringify(value, null, 2))
}

function structuredJsonResult(value: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  }
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function projectRootOf(acting: ActingCall): string {
  return workspaceViewOf(getSessionProjectDir() ?? getOriginalCwd(), acting.directory)
}

function noticed(root: string, holder: LeaseHolder): { notice?: string } {
  const notice = leaseNoticeFor(root, holder)
  return notice === null ? {} : { notice }
}

export async function createMercuryServer(): Promise<{
  connect: (transport: Transport) => Promise<void>
  close: () => Promise<void>
}> {
  const { McpServer } = await import('@modelcontextprotocol/server')

  const sdkServer = new McpServer(
    {
      name: MERCURY_SERVER_NAME,
      title: 'Mercury',
      version: typeof MACRO !== 'undefined' ? (MACRO.VERSION ?? '0') : '0',
    },
    {
      capabilities: { tools: {} },
      instructions:
        'In-process tools: file and directory leases (take, list, release, transfer) and TUI capture (render_tui). Prefer lease tools over Bash when agents share files. ' +
        'A path another live holder leases is refused in every write tool and in a shell command that shows or names it, naming the holder. ' +
        'A write a program computes while it runs is not stopped, nor is one a Godot or Unity editor or an outside MCP server makes when a tool asks it to, and a lease does not reach a process that was already running when it was taken: an isolated worktree keeps such a write in the lane’s own tree, and the fold refuses a lane that reached outside its leases.',
    },
  )

  const holderShape = z.object({ sessionId: z.string(), agentId: z.string(), pid: z.number(), procStart: z.string().optional(), seat: z.string().optional() })
  const leaseShape = z.object({ path: z.string(), acquiredAt: z.string(), holder: holderShape, epoch: z.number().optional() })
  const holderSummaryShape = z.object({ holder: holderShape, count: z.number(), under: z.string() })

  sdkServer.registerTool(
    'lease_take',
    {
      title: 'Take project file leases',
      description:
        'Take project-relative paths for this session and agent: files, or a directory with a trailing slash, which is one lease covering everything under it. While you hold a path, another agent’s write to it is refused in every write tool and in a shell command that shows or names it. Live holders are named and refused. Released via lease_release, handed over via lease_transfer, or ended with the holder.',
      inputSchema: z.object({ paths: z.array(z.string()).min(1).describe('Project-relative files or "/"-suffixed directories (no globs).') }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ paths }, ctx: CallContext): Promise<CallToolResult> => {
      try {
        const acting = actingCall(ctx)
        const root = projectRootOf(acting)
        return jsonResult({ ...await takeProjectLeases(root, paths, await seated(acting.holder)), ...noticed(root, acting.holder) })
      } catch (e) {
        return errorResult(`lease_take failed: ${errorMessage(e)}`)
      }
    },
  )

  sdkServer.registerTool(
    'lease_release',
    {
      title: 'Release your file leases',
      description: 'Release the current holder’s project leases (named paths, or all held when omitted). Session director may pass agentId or all: true for its session.',
      inputSchema: z.object({
        paths: z.array(z.string()).nullish().describe('Exact project-relative paths (omit/null for all held).'),
        agentId: z.string().min(1).nullish().describe('Director only: target agent in session.'),
        all: z.boolean().nullish().describe('Director only: release every holder in session.'),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        agentId: z.string().optional(),
        released: z.boolean().optional(),
        notice: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ paths, agentId, all }, ctx: CallContext): Promise<CallToolResult> => {
      try {
        const acting = actingCall(ctx)
        const holder = acting.holder
        const root = projectRootOf(acting)
        const result = await releaseProjectLeases(root, holder, paths ?? undefined, { agentId: agentId ?? undefined, all: all ?? undefined })
        return structuredJsonResult({ ok: true, ...(all ? {} : { agentId: agentId ?? holder.agentId }), released: result.released > 0, ...noticed(root, holder) })
      } catch (e) {
        return errorResult(`lease_release failed: ${errorMessage(e)}`)
      }
    },
  )

  sdkServer.registerTool(
    'lease_transfer',
    {
      title: 'Hand file leases to another agent',
      description:
        'Hand leases you hold to another agent in one step: no moment in which the paths are free, and the receiver is told. Paths are spelled as lease_list shows them. Session director may pass fromAgentId to move another agent’s leases.',
      inputSchema: z.object({
        paths: z.array(z.string()).min(1).describe('Leased project-relative paths, as lease_list shows them.'),
        toAgentId: z.string().min(1).describe('The receiving agent: its agent id or its crew board name.'),
        toSessionId: z.string().min(1).nullish().describe('The receiver’s session (default own).'),
        fromAgentId: z.string().min(1).nullish().describe('Director only: the agent whose leases move.'),
        commitSha: z.string().regex(/^[0-9a-f]{7,64}$/).nullish().describe('The commit that carries the work handed over, when there is one.'),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        paths: z.array(z.string()),
        fromAgent: z.string(),
        toAgent: z.string(),
        generation: z.number(),
        receiverTold: z.boolean(),
        payloads: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ paths, toAgentId, toSessionId, fromAgentId, commitSha }, ctx: CallContext): Promise<CallToolResult> => {
      try {
        const acting = actingCall(ctx)
        const actor = acting.holder
        if (fromAgentId != null && fromAgentId !== actor.agentId && actor.agentId !== SESSION_DIRECTOR) throw new Error('only the session director can hand over another agent’s leases')
        const root = projectRootOf(acting)
        const from = fromAgentId == null || fromAgentId === actor.agentId ? actor : projectLeaseHolder((await boardSeatOf(fromAgentId))?.agent ?? fromAgentId)
        const to = await receivingHolder(root, toAgentId, toSessionId ?? undefined, actor)
        const moved = await transferProjectLeases(root, paths, from, to)
        if (!moved.ok) return errorResult(`lease_transfer failed: ${moved.message}`)
        const payloads = observedLeaseHandoffs({ record: `lease generation ${moved.generation}`, paths: moved.paths, fromAgent: from.agentId, toAgent: moved.to.agentId, commitSha: commitSha ?? null })
        const receiverTold = await handoffAnnounced(actor, from, moved.to, moved.paths, payloads)
        const value = { ok: true, paths: moved.paths, fromAgent: from.agentId, toAgent: moved.to.agentId, generation: moved.generation, receiverTold, payloads }
        const relay = receiverTold ? '' : `\n${moved.to.seat ?? moved.to.agentId} was not told: no crew board of this session reaches it. Tell it that it now holds these paths.`
        return { content: [{ type: 'text', text: `${JSON.stringify({ ...value, payloads: undefined }, null, 2)}\n${renderCrewPayloads(payloads)}${relay}` }], structuredContent: value }
      } catch (e) {
        return errorResult(`lease_transfer failed: ${errorMessage(e)}`)
      }
    },
  )

  sdkServer.registerTool(
    'lease_list',
    {
      title: 'List current file leases',
      description: 'List project lease holders (count and common directory per holder, plus lease rows when ≤100 or when agentId is given).',
      inputSchema: z.object({
        agentId: z.string().min(1).nullish().describe('List this agent’s first 100 paths.'),
        sessionId: z.string().min(1).nullish().describe('Agent’s session (default own).'),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        total: z.number(),
        holders: z.array(holderSummaryShape),
        leases: z.array(leaseShape).optional(),
        notice: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ agentId, sessionId }, ctx: CallContext): Promise<CallToolResult> => {
      try {
        const acting = actingCall(ctx)
        const root = projectRootOf(acting)
        return structuredJsonResult({ ok: true, ...await describeProjectLeases(root, { agentId: agentId ?? undefined, sessionId: sessionId ?? undefined }), ...noticed(root, acting.holder) })
      } catch (e) {
        return errorResult(`lease_list failed: ${errorMessage(e)}`)
      }
    },
  )

  sdkServer.registerTool(
    'render_tui',
    {
      title: 'Render the Mercury TUI to a PNG image',
      description:
        'Capture the real Mercury TUI in a PTY as an inline PNG image to verify UI/Ink changes (not shown in mercury run). Defaults: scenario resume-2turn, cols 120, rows 44.',
      inputSchema: z.object({
        scenario: z.string().optional(),
        cols: z.number().optional(),
        rows: z.number().optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ scenario, cols, rows }): Promise<CallToolResult> =>
      renderTui({ scenario, cols, rows }),
  )

  logMCPDebug(MERCURY_SERVER_NAME, 'In-process mercury server constructed')

  let served: { close: () => Promise<void> } | null = null
  return {
    connect: async transport => {
      served = serveStdio(async () => sdkServer, { transport })
    },
    close: async () => {
      if (served !== null) await served.close()
      else await sdkServer.close()
    },
  }
}
