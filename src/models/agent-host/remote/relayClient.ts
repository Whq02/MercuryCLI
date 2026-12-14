import { request, type IncomingMessage } from 'node:http'
import { createInterface } from 'node:readline'
import { createAssistantAPIErrorMessage } from '../../../engine/message-shapes/factories.js'
import { EMPTY_USAGE } from '../../../engine/request-parts/emptyUsage.js'
import type { OwnerSpend } from '../../../engine/run-owner/ownerContext.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorPrefix.js'
import { outageSpentLine } from '../../../engine/requests/recoveryBudget.js'
import { nextReconnect, openReconnectLadder, outageCauseWords, type OutageCause, type ReconnectLadder } from '../../../engine/requests/reconnectLadder.js'
import { sleep } from '../../../platform/async/sleep.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { readStoredImageRefsForRequest } from '../../../platform/images/imageStore.js'
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { resolveEffortTruth } from '../../effort/effort.js'
import type { CallModelRequest, CallModelStream } from '../../roads/callModelContract.js'
import { settleTranscriptMessage } from '../../../sessions/transcripts/writer.js'
import { addToTotalSessionCost } from '../../usage/sessionCost.js'
import { RELAY_CALL_PATH, relayHolds, type NoFunctions, type RelayCall, type RelayCarriedCallback, type RelayFrame, type RelayRefusal, type RelayYield } from '../relayWire.js'
import type { RelayLink } from './relayArm.js'
import { relayToolRow } from './relayToolRows.js'

async function relayCallOf(params: CallModelRequest): Promise<RelayCall> {
  const {
    getToolPermissionContext,
    agents,
    mcpTools,
    fetchOverride: _fetchOverride,
    addNotification: _addNotification,
    fallbackModel: _fallbackModel,
    waitClock: _waitClock,
    onWait,
    onStreamActivity,
    onStreamingFallback,
    onToolChoiceSettled,
    ...rest
  } = params.options
  const carried: NoFunctions<typeof rest> = rest
  const listened: Record<RelayCarriedCallback, unknown> = { onWait, onStreamActivity, onStreamingFallback, onToolChoiceSettled }
  const [messages, tools] = await Promise.all([
    readStoredImageRefsForRequest(params.messages),
    Promise.all(params.tools.map(tool => relayToolRow(tool, {
      getToolPermissionContext,
      tools: params.tools,
      agents,
      allowedAgentTypes: carried.allowedAgentTypes,
      model: carried.model,
    }))),
  ])
  return {
    build: runningBuildTree(),
    messages,
    systemPrompt: [...params.systemPrompt],
    thinkingConfig: params.thinkingConfig,
    tools,
    options: {
      ...carried,
      effortValue: resolveEffortTruth(carried.model, carried.effortValue, { agentId: carried.agentId, pinned: carried.effortPinned === true }).requested,
      mcpToolNames: mcpTools.map(tool => tool.name),
      listens: (Object.keys(listened) as RelayCarriedCallback[]).filter(name => listened[name] !== undefined),
    },
  }
}

function open(link: RelayLink, body: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      socketPath: link.socketPath,
      path: RELAY_CALL_PATH,
      method: 'POST',
      agent: false,
      signal,
      headers: { authorization: `Bearer ${link.capability}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    })
    outgoing.once('response', resolve)
    outgoing.once('error', reject)
    outgoing.end(body)
  })
}

function tunnelDown(error: unknown): OutageCause | null {
  const code = (error as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'ENOENT':
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'EPIPE':
    case 'ENOTCONN':
      return { code, words: 'the model relay tunnel is down' }
    default:
      return null
  }
}

function refusalWords(status: number | undefined, body: string): string {
  try {
    const refusal = JSON.parse(body) as Partial<RelayRefusal> | null
    if (typeof refusal?.refused === 'string') return refusal.refused
  } catch (error) {
    passedOver(error)
  }
  return `the model relay answered ${status ?? 'with no status'} without its words: ${body.slice(0, 200)}`
}

function refusalRow(words: string): RelayYield {
  return createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${words}`, error: 'invalid_request' })
}

function recordSpend(rows: readonly OwnerSpend[]): void {
  for (const row of rows) {
    addToTotalSessionCost(row.costUSD, {
      ...EMPTY_USAGE,
      input_tokens: row.inputTokens,
      output_tokens: row.outputTokens,
      cache_read_input_tokens: row.cacheReadInputTokens,
      cache_creation_input_tokens: row.cacheCreationInputTokens,
      server_tool_use: { ...EMPTY_USAGE.server_tool_use, web_search_requests: row.webSearchRequests },
    }, row.model, row.basis === undefined ? undefined : { basis: row.basis })
  }
}

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function settleInPlace(held: unknown, next: unknown): unknown {
  if (Array.isArray(held) && Array.isArray(next)) {
    held.length = Math.min(held.length, next.length)
    for (const [index, item] of next.entries()) held[index] = settleInPlace(held[index], item)
    return held
  }
  if (isPlain(held) && isPlain(next)) {
    for (const key of Object.keys(held)) if (!(key in next)) delete held[key]
    for (const [key, value] of Object.entries(next)) held[key] = settleInPlace(held[key], value)
    return held
  }
  return next
}

function callBack(options: CallModelRequest['options'], frame: Extract<RelayFrame, { callback: RelayCarriedCallback }>): void {
  switch (frame.callback) {
    case 'onWait': return options.onWait?.(...frame.args)
    case 'onStreamActivity': return options.onStreamActivity?.(...frame.args)
    case 'onStreamingFallback': return options.onStreamingFallback?.(...frame.args)
    case 'onToolChoiceSettled': return options.onToolChoiceSettled?.(...frame.args)
  }
}

export async function* relayCallModel(params: CallModelRequest, link: RelayLink): CallModelStream {
  const body = JSON.stringify(await relayCallOf(params))
  let ladder: ReconnectLadder | undefined
  for (;;) {
    let cause: OutageCause = { code: 'ECONNRESET', words: 'the model relay tunnel is down' }
    let response: IncomingMessage | undefined
    try {
      response = await open(link, body, params.signal)
    } catch (error) {
      if (params.signal.aborted) return
      const down = tunnelDown(error)
      if (down === null) throw error
      cause = down
    }
    if (response !== undefined) {
      if (response.statusCode !== 200) {
        const chunks: Buffer[] = []
        for await (const chunk of response) chunks.push(chunk as Buffer)
        yield refusalRow(refusalWords(response.statusCode, Buffer.concat(chunks).toString('utf8')))
        return
      }
      let ended = false
      let delivered = false
      const held: RelayYield[] = []
      try {
        for await (const line of createInterface({ input: response, crlfDelay: Infinity })) {
          if (line === '') continue
          const frame = JSON.parse(line) as RelayFrame
          if ('yield' in frame) {
            delivered = true
            if (relayHolds(frame.yield)) held.push(frame.yield)
            yield frame.yield
          } else if ('revised' in frame) {
            const row = held[frame.revised]
            settleInPlace(row, frame.row)
            if (row !== undefined && row.type === 'assistant') void settleTranscriptMessage(row)
          }
          else if ('callback' in frame) callBack(params.options, frame)
          else if ('failed' in frame) throw new Error(frame.failed)
          else {
            recordSpend(frame.spend)
            ended = true
          }
        }
      } catch (error) {
        if (params.signal.aborted) return
        if (tunnelDown(error) === null) throw error
      }
      if (ended || params.signal.aborted) return
      if (delivered) {
        yield createAssistantAPIErrorMessage({
          content: `${API_ERROR_MESSAGE_PREFIX}: the model relay tunnel dropped before the reply ended; the reply so far is kept, and the next request reconnects.`,
          error: 'unknown',
        })
        return
      }
    }
    ladder ??= openReconnectLadder(Date.now(), cause)
    const wait = nextReconnect(ladder, cause, Date.now())
    if (wait.waitMs <= 0) {
      yield createAssistantAPIErrorMessage({
        content: `${API_ERROR_MESSAGE_PREFIX}: ${outageSpentLine({ cause: outageCauseWords(cause), reconnects: ladder.reconnects, capMs: ladder.capMs, elapsedMs: Date.now() - ladder.startedAtMs }, 'turn')}`,
        error: 'unknown',
      })
      return
    }
    await sleep(wait.waitMs, params.signal)
    if (params.signal.aborted) return
  }
}
