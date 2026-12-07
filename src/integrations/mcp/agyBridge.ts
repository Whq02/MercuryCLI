import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { McpServerHttp } from '@agentclientprotocol/sdk'
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type CallToolResult, type Tool as McpTool } from '../mcp-shapes/sdk.js'
import type { CanUseToolFn, Tool, ToolUseContext } from '../../tools/kit/tool.js'
import { getTools } from '../../tools/kit/toolList.js'
import { isToolKilled } from '../../permissions/rules/capabilityGate.js'
import { runToolUse } from '../../engine/tool-dispatch/toolExecution.js'
import { toolResultBlockOf } from '../../engine/tool-dispatch/loopGuard.js'
import { createAssistantMessage } from '../../engine/message-shapes/factories.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { buildServePermissionContext, describeServedTool, describeToolError } from './mcpServer.js'

export const AGY_LENT_TOOLS = ['Recall', 'LspRead', 'LspRename'] as const
export const AGY_LENT_BYTES = 12 * 1024
export const AGY_CALL_LIMIT_MS = 170_000

const NO_TURN_WORDS = 'No Mercury turn is running, so the tool was not run.'
const LIMIT_WORDS = 'Mercury stopped this call at agy’s three-minute limit for a tool call.'
const TURN_ENDED_WORDS = 'The Mercury turn ended, so the call was stopped.'
const CLOSED_WORDS = 'The Mercury session closed, so the call was stopped.'

export type AgyBridgeEntry = McpServerHttp & { type: 'http' }

export type AgyBridgeTurn = { toolUseContext: ToolUseContext; canUseTool: CanUseToolFn }

export type AgyBridge = {
  entry: AgyBridgeEntry
  lend: (turn: AgyBridgeTurn) => () => void
  close: () => Promise<void>
}

export async function lentTools(): Promise<{ tools: Tool[]; listing: McpTool[] }> {
  const context = await buildServePermissionContext()
  const pool = getTools(context)
  const tools: Tool[] = []
  const listing: McpTool[] = []
  let bytes = 2
  for (const name of AGY_LENT_TOOLS) {
    const tool = pool.find(item => item.name === name)
    if (tool === undefined || isToolKilled(tool)) continue
    const described = await describeServedTool(tool, pool, context)
    const size = Buffer.byteLength(JSON.stringify(described)) + (listing.length > 0 ? 1 : 0)
    if (bytes + size > AGY_LENT_BYTES) continue
    bytes += size
    tools.push(tool)
    listing.push(described)
  }
  return { tools, listing }
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

function resultOf(block: ToolResultBlockParam | undefined): CallToolResult {
  const content = block?.content
  const parts: CallToolResult['content'] = typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []).map(part => {
    if (part.type === 'text') return { type: 'text' as const, text: part.text }
    if (part.type === 'image' && part.source.type === 'base64') return { type: 'image' as const, data: part.source.data, mimeType: part.source.media_type }
    return { type: 'text' as const, text: JSON.stringify(part) }
  })
  return { ...(block?.is_error === true ? { isError: true } : {}), content: parts }
}

async function runLent(tool: Tool, input: Record<string, unknown>, turn: AgyBridgeTurn, abortController: AbortController): Promise<CallToolResult> {
  const toolUse = { type: 'tool_use' as const, id: `agy-${randomUUID()}`, name: tool.name, input }
  const assistantMessage = createAssistantMessage({ content: [toolUse] })
  let block: ToolResultBlockParam | undefined
  for await (const update of runToolUse(toolUse, assistantMessage, turn.canUseTool, { ...turn.toolUseContext, abortController })) {
    block = toolResultBlockOf(update.message, toolUse.id) ?? block
  }
  return resultOf(block)
}

export async function startAgyBridge(): Promise<AgyBridge> {
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  const calls = new Set<AbortController>()
  let current: AgyBridgeTurn | null = null
  let hosts: string[] = []
  let origin = ''

  const answerCall = async (name: string, rawArgs: unknown): Promise<CallToolResult> => {
    const turn = current
    const lent = turn?.toolUseContext.options.tools.find(tool => tool.name === name && (AGY_LENT_TOOLS as readonly string[]).includes(tool.name))
    if (turn === null) return failure(NO_TURN_WORDS)
    if (lent === undefined) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`)
    if (rawArgs !== undefined && !isRecord(rawArgs)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} takes an object of arguments`)
    const controller = new AbortController()
    const turnSignal = turn.toolUseContext.abortController.signal
    const onTurnAbort = (): void => controller.abort(TURN_ENDED_WORDS)
    turnSignal.addEventListener('abort', onTurnAbort, { once: true })
    calls.add(controller)
    const limit = startTimeout(() => controller.abort(LIMIT_WORDS), AGY_CALL_LIMIT_MS)
    const stopped = new Promise<CallToolResult>(resolve => {
      controller.signal.addEventListener('abort', () => resolve(failure(String(controller.signal.reason))), { once: true })
    })
    try {
      if (turnSignal.aborted) return failure(TURN_ENDED_WORDS)
      return await Promise.race([runLent(lent, rawArgs ?? {}, turn, controller), stopped])
    } catch (error) {
      return failure(describeToolError(error))
    } finally {
      stopTimeout(limit)
      calls.delete(controller)
      turnSignal.removeEventListener('abort', onTurnAbort)
    }
  }

  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'mercury', version: MACRO.VERSION }, { capabilities: { tools: {} } })
    server.setRequestHandler('tools/list', async () => ({ tools: (await lentTools()).listing }))
    server.setRequestHandler('tools/call', request => answerCall(request.params.name, request.params.arguments))
    return server
  })

  const shutdown = new AbortController()
  const serve = async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
    const reject = (status: number, text: string): void => { outgoing.writeHead(status, { 'content-type': 'text/plain', ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}) }); outgoing.end(text) }
    if (!hosts.includes(incoming.headers.host ?? '')) { reject(403, 'Host not allowed'); return }
    if (incoming.headers.origin !== undefined) { reject(403, 'Origin not allowed'); return }
    if (incoming.url !== '/mcp') { reject(404, 'Not found'); return }
    const authorization = Buffer.from(incoming.headers.authorization ?? '')
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) { reject(401, 'Bearer token required'); return }
    const controller = new AbortController()
    outgoing.once('close', () => { if (!outgoing.writableEnded) controller.abort() })
    try {
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const part of value) headers.append(key, part)
        else if (value !== undefined) headers.set(key, value)
      }
      const request = new Request(new URL('/mcp', origin), {
        method: incoming.method,
        headers,
        signal: AbortSignal.any([shutdown.signal, controller.signal]),
        ...(incoming.method === 'GET' || incoming.method === 'HEAD' ? {} : { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' }),
      })
      const response = await handler.fetch(request)
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), outgoing)
      else outgoing.end()
    } catch {
      if (!outgoing.headersSent) reject(500, 'MCP request failed')
      else outgoing.destroy()
    }
  }
  const serving = new Set<Promise<void>>()
  const listener = createServer((incoming, outgoing) => {
    const served = serve(incoming, outgoing)
    serving.add(served)
    void served.finally(() => serving.delete(served))
  })
  await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', () => { listener.removeListener('error', reject); resolve() }) })
  const address = listener.address()
  if (address === null || typeof address === 'string') throw new Error('the agy bridge has no TCP address')
  hosts = [`127.0.0.1:${address.port}`, `localhost:${address.port}`]
  origin = `http://127.0.0.1:${address.port}`
  let closing: Promise<void> | null = null
  return {
    entry: { type: 'http', name: 'mercury', url: `${origin}/mcp`, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] },
    lend: turn => {
      current = turn
      return () => {
        if (current !== turn) return
        current = null
        for (const call of calls) call.abort(TURN_ENDED_WORDS)
      }
    },
    close: () => {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
        current = null
        for (const call of calls) call.abort(CLOSED_WORDS)
        const drained = Promise.allSettled([...serving])
        await withDeadline(drained, 250, () => undefined)
        shutdown.abort()
        listener.closeAllConnections()
        await withDeadline(Promise.all([closed, handler.close(), drained]), 1_000, () => undefined)
      })()
      return closing
    },
  }
}
