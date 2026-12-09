import { createHash, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod/v4'
import type { AssistantMessage } from '../../../engine/message-shapes/message.js'
import { EMPTY_USAGE } from '../../../engine/request-parts/emptyUsage.js'
import { calculateUSDCost } from '../../usage/modelCost.js'
import { addToTotalSessionCost } from '../../usage/sessionCost.js'
import { withOwnerContext, type OwnerSpend } from '../../../engine/run-owner/ownerContext.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { imageLimitsForModel } from '../../../platform/images/imageResizer.js'
import { isStoredImageRef } from '../../../platform/images/imageStore.js'
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { getEmptyToolPermissionContext } from '../../../tools/kit/tool.js'
import { MAX_SEARCH_USES, type NativeWebSearchRequest } from '../../../tools/engines/web-search/nativeSearchRequest.js'
import type { CallModel } from '../../roads/callModelContract.js'
import { RELAY_CALL_PATH, relayHolds, type RelayCall, type RelayCallOptions, type RelayCarriedCallback, type RelayCarriedOptions, type RelayFrame, type RelayRefusal } from '../relayWire.js'
import { relayedTool } from './relayedTools.js'

export type RelayPolicy = {
  readonly lease: string
  readonly capability: string
  readonly models: readonly [string, ...string[]]
  readonly maxUsd: number
  readonly maxCalls: number
  readonly maxInFlight: number
}

type RelayLedger = { readonly calls: number; readonly spentUsd: number }

type ModelRelay = {
  readonly port: number
  readonly bodyLimitBytes: number
  spentUsd(): number
  calls(): number
  close(): Promise<void>
}

class Refusal extends Error {
  constructor(readonly status: number, words: string) {
    super(words)
  }
}

const IMAGE_SCAN_DEPTH = 64

const digestOf = (value: string): Buffer => createHash('sha256').update(value).digest()

function holdsStoredImageRef(value: unknown, depth = 0): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (depth > IMAGE_SCAN_DEPTH) throw new Refusal(400, `The request nests deeper than ${IMAGE_SCAN_DEPTH} levels; this relay reads no deeper.`)
  if (isStoredImageRef(value)) return true
  for (const item of Array.isArray(value) ? value : Object.values(value)) if (holdsStoredImageRef(item, depth + 1)) return true
  return false
}

async function bodyOf(request: IncomingMessage, limit: number): Promise<string> {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new Refusal(413, `The request is ${declared} bytes; this relay takes at most ${limit}, the most a provider of this runner’s models accepts.`)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Refusal(413, `The request passed ${limit} bytes, the most a provider of this runner’s models accepts.`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function callOf(text: string): RelayCall {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Refusal(400, 'The request is not JSON.')
  }
  const schema = z.object({
    build: z.string().nullable(),
    messages: z.array(z.looseObject({ type: z.string() })),
    systemPrompt: z.array(z.string()),
    thinkingConfig: z.looseObject({ type: z.string() }),
    tools: z.array(z.object({
      name: z.string().min(1).max(256),
      prompt: z.string(),
      wireDescription: z.string().optional(),
      schema: z.union([z.strictObject({ zod: z.record(z.string(), z.unknown()) }), z.strictObject({ explicit: z.record(z.string(), z.unknown()) })]),
      facts: z.object({
        aliases: z.array(z.string()).optional(),
        isMcp: z.boolean().optional(),
        isLsp: z.boolean().optional(),
        mcpInfo: z.object({ serverName: z.string(), toolName: z.string() }).optional(),
        strict: z.boolean().optional(),
        shouldDefer: z.boolean().optional(),
        alwaysLoad: z.boolean().optional(),
        loadInFullOnCloud: z.boolean().optional(),
        searchHint: z.string().optional(),
        searchKeywords: z.array(z.string()).optional(),
        keepEmptyInputs: z.array(z.string()).optional(),
        straightQuoteInputs: z.array(z.string()).optional(),
      }),
    })),
    options: z.looseObject({
      model: z.string().min(1),
      mcpToolNames: z.array(z.string()),
      listens: z.array(z.enum(['onWait', 'onStreamActivity', 'onStreamingFallback', 'onToolChoiceSettled'])),
    }),
  })
  const call = schema.safeParse(parsed)
  if (!call.success) throw new Refusal(400, `The request is not a model call this relay knows (${call.error.issues[0]?.path.join('.') ?? 'body'}).`)
  if (holdsStoredImageRef(call.data.messages)) throw new Refusal(400, 'The request names an image in this computer’s image store; a cloud runner sends its images inline.')
  return { ...(parsed as RelayCall), tools: call.data.tools }
}

function searchOf(asked: unknown): NativeWebSearchRequest | undefined {
  if (typeof asked !== 'object' || asked === null) return undefined
  const domains = (list: unknown): string[] => Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []
  const { allowedDomains, blockedDomains } = asked as Record<string, unknown>
  const allowed = domains(allowedDomains), blocked = domains(blockedDomains)
  return { maxUses: MAX_SEARCH_USES, ...(allowed.length > 0 ? { allowedDomains: allowed } : {}), ...(blocked.length > 0 ? { blockedDomains: blocked } : {}) }
}

function carriedOptions(options: RelayCallOptions): RelayCarriedOptions {
  const named: { [Key in keyof Required<RelayCarriedOptions>]: RelayCarriedOptions[Key] } = {
    querySource: options.querySource,
    isNonInteractiveSession: options.isNonInteractiveSession,
    hasAppendSystemPrompt: options.hasAppendSystemPrompt,
    ownerKey: options.ownerKey,
    agentId: options.agentId,
    callChain: options.callChain,
    allowedAgentTypes: options.allowedAgentTypes,
    hasPendingMcpServers: options.hasPendingMcpServers,
    model: options.model,
    effortValue: options.effortValue,
    effortPinned: options.effortPinned,
    ridesSessionEffort: options.ridesSessionEffort,
    maxOutputTokensOverride: options.maxOutputTokensOverride,
    temperatureOverride: options.temperatureOverride,
    enablePromptCaching: options.enablePromptCaching,
    skipCacheWrite: options.skipCacheWrite,
    outputFormat: options.outputFormat,
    toolChoice: options.toolChoice,
    strictTool: options.strictTool,
    nativeWebSearch: searchOf(options.nativeWebSearch),
    callReference: options.callReference,
  }
  return Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined)) as RelayCarriedOptions
}

export async function startModelRelay(policy: RelayPolicy, callModel: CallModel, opening: RelayLedger = { calls: 0, spentUsd: 0 }, settled: (ledger: RelayLedger) => void = () => {}): Promise<ModelRelay> {
  if (!Number.isInteger(policy.maxInFlight) || policy.maxInFlight < 1) throw new Error('A model relay needs room for one call in flight.')
  const wanted = digestOf(`Bearer ${policy.capability}`)
  const bodyLimitBytes = Math.max(...policy.models.map(model => imageLimitsForModel(model).maxRequestBytes))
  const waiting: (() => void)[] = []
  let inFlight = 0
  let calls = opening.calls
  let spentUsd = opening.spentUsd
  const heldInput = new Map<RelayCall, number>()
  const committedUsd = (): number => [...heldInput.values()].reduce((total, cost) => total + cost, spentUsd)
  const checkpoint = (): void => settled({ calls, spentUsd: committedUsd() })

  const slot = async (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) throw new Refusal(499, 'The runner left before its call was admitted.')
    if (inFlight < policy.maxInFlight) {
      inFlight += 1
      return
    }
    await new Promise<void>((resolve, reject) => {
      const granted = (): void => {
        signal.removeEventListener('abort', left)
        resolve()
      }
      const left = (): void => {
        const at = waiting.indexOf(granted)
        if (at >= 0) waiting.splice(at, 1)
        reject(new Refusal(499, 'The runner left before its call was admitted.'))
      }
      waiting.push(granted)
      signal.addEventListener('abort', left, { once: true })
    })
  }
  const free = (): void => {
    const next = waiting.shift()
    if (next === undefined) inFlight -= 1
    else next()
  }

  const admitted = async (request: IncomingMessage) => {
    if (calls >= policy.maxCalls) throw new Refusal(402, `This cloud runner has made its ${policy.maxCalls} model calls; start it again with a larger --max-calls to go on.`)
    if (spentUsd >= policy.maxUsd) throw new Refusal(402, `This cloud runner has spent $${spentUsd.toFixed(2)} of its $${policy.maxUsd.toFixed(2)} model budget; start it again with a larger --model-budget to go on.`)
    calls += 1
    try {
      const body = await bodyOf(request, bodyLimitBytes)
      const call = callOf(body)
      const build = runningBuildTree()
      if (call.build !== build) throw new Refusal(409, `The cloud runner runs Mercury build ${call.build ?? 'from source'} and this computer runs ${build ?? 'from source'}; mercury cloud agent installs this computer’s build on the runner.`)
      if (!policy.models.includes(call.options.model)) throw new Refusal(403, `${call.options.model} is outside this cloud runner’s models (${policy.models.join(', ')}); name it with --model or --also-model when starting the runner.`)
      const inputTokens = Math.ceil(Buffer.byteLength(body) / 3)
      const searches = searchOf(call.options.nativeWebSearch) === undefined ? 0 : MAX_SEARCH_USES
      const cost = calculateUSDCost(call.options.model, { ...EMPTY_USAGE, input_tokens: inputTokens, server_tool_use: { ...EMPTY_USAGE.server_tool_use, web_search_requests: searches } })
      const committed = committedUsd()
      if (committed + cost > policy.maxUsd) throw new Refusal(402, `This input${searches > 0 ? ` and its ${searches} web searches are` : ' is'} estimated at $${cost.toFixed(4)}; $${spentUsd.toFixed(4)} is spent and $${(committed - spentUsd).toFixed(4)} is held for other calls, against a $${policy.maxUsd.toFixed(2)} model budget. No model call was started. Start it again with a larger --model-budget.`)
      heldInput.set(call, cost)
      return { call, inputTokens }
    } catch (error) {
      calls -= 1
      throw error
    }
  }

  const serve = async (call: RelayCall, inputTokens: number, response: ServerResponse, signal: AbortSignal): Promise<void> => {
    let written: Promise<void> = Promise.resolve()
    const send = (line: string): Promise<void> => {
      written = written.then(async () => {
        if (signal.aborted || response.writableEnded) return
        if (!response.write(line + '\n')) await once(response, 'drain', { signal })
      })
      return written
    }
    const write = (frame: RelayFrame): Promise<void> => send(JSON.stringify(frame))
    const tell = (frame: RelayFrame): void => { write(frame).catch(passedOver) }
    const tools = call.tools.map(relayedTool)
    const listens = new Set<RelayCarriedCallback>(call.options.listens)
    const spend: OwnerSpend[] = []
    const minted: AssistantMessage[] = []
    let streamedBytes = 0
    const held: { row: unknown; sent: string }[] = []
    const revise = async (): Promise<void> => {
      for (const [index, entry] of held.entries()) {
        const now = JSON.stringify(entry.row)
        if (now === entry.sent) continue
        entry.sent = now
        await send(`{"revised":${index},"row":${now}}`)
      }
    }
    try {
      await withOwnerContext({ spendSink: row => { spend.push(row) } }, async () => {
        const stream = callModel({
          messages: call.messages,
          systemPrompt: asSystemPrompt(call.systemPrompt),
          thinkingConfig: call.thinkingConfig,
          tools,
          signal,
          options: {
            ...carriedOptions(call.options),
            ownerKey: `agenthost:${policy.lease}:${call.options.ownerKey ?? call.options.agentId ?? 'main'}`,
            agents: [],
            mcpTools: tools.filter(tool => call.options.mcpToolNames.includes(tool.name)),
            getToolPermissionContext: async () => getEmptyToolPermissionContext(),
            ...(listens.has('onWait') ? { onWait: (...args) => tell({ callback: 'onWait', args }) } : {}),
            ...(listens.has('onStreamActivity') ? { onStreamActivity: (...args) => tell({ callback: 'onStreamActivity', args }) } : {}),
            ...(listens.has('onStreamingFallback') ? { onStreamingFallback: (...args) => tell({ callback: 'onStreamingFallback', args }) } : {}),
            ...(listens.has('onToolChoiceSettled') ? { onToolChoiceSettled: (...args) => tell({ callback: 'onToolChoiceSettled', args }) } : {}),
          },
        })
        try {
          for await (const row of stream) {
            if (row.type === 'assistant') minted.push(row)
            if (row.type === 'stream_event' && row.event.type === 'content_block_delta') {
              const delta = row.event.delta
              if (delta.type === 'text_delta') streamedBytes += Buffer.byteLength(delta.text)
              if (delta.type === 'thinking_delta') streamedBytes += Buffer.byteLength(delta.thinking)
              if (delta.type === 'input_json_delta') streamedBytes += Buffer.byteLength(delta.partial_json)
            }
            if (!relayHolds(row)) {
              await write({ yield: row })
              continue
            }
            await revise()
            const sent = JSON.stringify(row)
            held.push({ row, sent })
            await send(`{"yield":${sent}}`)
          }
        } finally {
          if (!spend.length) {
            const model = call.options.model
            const messageBytes = minted.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.message.content)), 0)
            const usage = { ...EMPTY_USAGE, usage_source: 'estimated' as const, input_tokens: inputTokens, output_tokens: Math.ceil(Math.max(streamedBytes, messageBytes) / 3) }
            addToTotalSessionCost(calculateUSDCost(model, usage), usage, model)
          }
        }
      })
      await revise()
      await write({ end: true, spend })
    } catch (error) {
      if (!signal.aborted) await write({ failed: errorMessage(error) }).catch(passedOver)
    } finally {
      spentUsd += spend.reduce((sum, row) => sum + row.costUSD, 0)
      heldInput.delete(call)
      checkpoint()
    }
    await written.catch(passedOver)
    response.end()
  }

  const refuse = (response: ServerResponse, error: unknown): void => {
    const refusal: RelayRefusal = { refused: error instanceof Refusal ? error.message : 'This relay could not read the request.' }
    response.writeHead(error instanceof Refusal ? error.status : 400, { 'content-type': 'application/json', connection: 'close' })
    response.end(JSON.stringify(refusal))
  }

  const answer = async (request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> => {
    if (!timingSafeEqual(digestOf(request.headers.authorization ?? ''), wanted)) throw new Refusal(401, 'This relay does not know the caller.')
    if (request.method !== 'POST' || request.url !== RELAY_CALL_PATH) throw new Refusal(404, 'This relay answers model calls only.')
    await slot(signal)
    try {
      const { call, inputTokens } = await admitted(request)
      try {
        checkpoint()
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
        response.socket?.setNoDelay(true)
        await serve(call, inputTokens, response, signal)
      } finally {
        if (heldInput.delete(call)) checkpoint()
      }
    } finally {
      free()
    }
  }

  const server = createServer((request, response) => {
    const stopped = new AbortController()
    response.on('close', () => { if (!response.writableEnded) stopped.abort() })
    answer(request, response, stopped.signal).catch((error: unknown) => {
      if (response.headersSent) response.destroy()
      else refuse(response, error)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    bodyLimitBytes,
    spentUsd: () => spentUsd,
    calls: () => calls,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}
