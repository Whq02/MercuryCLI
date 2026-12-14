import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { z } from 'zod/v4'
import type { AssistantMessage } from '../../../engine/message-shapes/message.js'
import { EMPTY_USAGE } from '../../../engine/request-parts/emptyUsage.js'
import { calculateUSDCost, modelPricingBasis } from '../../usage/modelCost.js'
import { addToTotalSessionCost } from '../../usage/sessionCost.js'
import { withOwnerContext, type LocalUsage, type OwnerSpend } from '../../../engine/run-owner/ownerContext.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { imageLimitsForModel } from '../../../platform/images/imageResizer.js'
import { isStoredImageRef } from '../../../platform/images/imageStore.js'
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { getEmptyToolPermissionContext } from '../../../tools/kit/tool.js'
import { MAX_SEARCH_USES, type NativeWebSearchRequest } from '../../../tools/engines/web-search/nativeSearchRequest.js'
import type { RoutedCallModel } from '../../roads/callModelContract.js'
import { geminiKeyRoute } from '../../facts/pins/geminiPins.js'
import { countDocuments } from '../../roads/documentCount.js'
import type { RequestFate, RequestGate } from '../../roads/requestGate.js'
import type { CloudDoor } from '../../../crew/board/contracts.js'
import { asAgentId } from '../../../sessions/transcripts/ids.js'
import { RELAY_BOARD_POST_PATH, RELAY_BOARD_READ_PATH, RELAY_CALL_PATH, relayHolds, type RelayCall, type RelayCallOptions, type RelayCarriedCallback, type RelayCarriedOptions, type RelayFrame, type RelayRefusal, type RelayYield } from '../relayWire.js'
import { holdWithin, leastUsd, mostInputTokens, promptReadUsd, quoteCall, unreportedUsd, type CallQuote, type DocumentHold, type Hold } from './relayMoney.js'
import { relayedTool } from './relayedTools.js'
import { credentialStrike } from './relayStrike.js'

const BOARD_BODY_LIMIT_BYTES = 65_536

export type RelayPolicy = {
  readonly lease: string
  readonly capability: string
  readonly models: readonly [string, ...string[]]
  readonly maxUsd: number
  readonly maxCalls: number
  readonly maxInFlight: number
  readonly seatAgentId?: string
  readonly boardDoor?: CloudDoor
  running(): boolean
}

type RelayLedger = { readonly calls: number; readonly spentUsd: number }

type RelayWaiting = { readonly calls: number; readonly spentUsd: number; readonly heldUsd: number }

type RelayUsage = LocalUsage & Pick<OwnerSpend, 'model' | 'costUSD'> & { readonly reply: LocalUsage['usage'] }

export type RelayWatch = {
  settled?(ledger: RelayLedger): void
  waiting?(state: RelayWaiting): void
  usage?(report: RelayUsage): void
}

export type RelayDoor = { readonly socket: string } | { readonly accept: (stream: Duplex) => void }

type ModelRelay = {
  readonly door: RelayDoor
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

const SCAN_DEPTH = 64
const SOCKET_PATH_BYTES = 103

const digestOf = (value: string): Buffer => createHash('sha256').update(value).digest()

function found<Item extends object>(value: unknown, wanted: (item: unknown) => item is Item, into: Item[] = [], depth = 0): Item[] {
  if (typeof value !== 'object' || value === null) return into
  if (depth > SCAN_DEPTH) throw new Refusal(400, `The request nests deeper than ${SCAN_DEPTH} levels; this relay reads no deeper.`)
  if (wanted(value)) into.push(value)
  else for (const item of Array.isArray(value) ? value : Object.values(value)) found(item, wanted, into, depth + 1)
  return into
}

type DocumentBlock = { type: 'document'; cache_control?: unknown }

const isDocument = (item: unknown): item is DocumentBlock => (item as { type?: unknown }).type === 'document'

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
  if (found(call.data.messages, isStoredImageRef).length > 0) throw new Refusal(400, 'The request names an image in this computer’s image store; a cloud runner sends its images inline.')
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

export async function startModelRelay(policy: RelayPolicy, callModel: RoutedCallModel, opening: RelayLedger = { calls: 0, spentUsd: 0 }, watch: RelayWatch = {}): Promise<ModelRelay> {
  if (!Number.isInteger(policy.maxInFlight) || policy.maxInFlight < 1) throw new Error('A model relay needs room for one call in flight.')
  const wanted = digestOf(`Bearer ${policy.capability}`)
  const bodyLimitBytes = Math.max(...policy.models.map(model => imageLimitsForModel(model).maxRequestBytes))
  const waiting: (() => void)[] = []
  const roomWaiters: (() => void)[] = []
  let inFlight = 0
  let calls = opening.calls
  let spentUsd = opening.spentUsd
  let callsWaiting = 0
  const credentials = credentialStrike()
  const counted = new Map<string, number>()
  const holds = new Map<RelayCall, number>()
  const heldUsd = (): number => [...holds.values()].reduce((total, usd) => total + usd, 0)
  const committedUsd = (): number => spentUsd + heldUsd()
  const checkpoint = (): void => watch.settled?.({ calls, spentUsd: committedUsd() })
  const release = (call: RelayCall): void => {
    if (!holds.delete(call)) return
    checkpoint()
    for (const wake of roomWaiters.splice(0)) wake()
  }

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

  const roomFrees = (signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    const woken = (): void => {
      signal.removeEventListener('abort', left)
      resolve()
    }
    const left = (): void => {
      const at = roomWaiters.indexOf(woken)
      if (at >= 0) roomWaiters.splice(at, 1)
      reject(new Refusal(499, 'The runner left while its call waited for room in the model budget.'))
    }
    if (signal.aborted) return left()
    roomWaiters.push(woken)
    signal.addEventListener('abort', left, { once: true })
  })
  const toldWaiting = (): void => watch.waiting?.({ calls: callsWaiting, spentUsd, heldUsd: heldUsd() })
  const place = async (call: RelayCall, quote: CallQuote, signal: AbortSignal): Promise<Hold> => {
    let waited = false
    try {
      for (;;) {
        const hold = holdWithin(quote, policy.maxUsd - committedUsd())
        if (hold !== undefined) {
          holds.set(call, hold.usd)
          return hold
        }
        if (leastUsd(quote) > policy.maxUsd - spentUsd || holds.size === 0) throw overBudget(quote)
        if (!waited) {
          waited = true
          callsWaiting += 1
          toldWaiting()
        }
        await roomFrees(signal)
      }
    } finally {
      if (waited) {
        callsWaiting -= 1
        toldWaiting()
      }
    }
  }

  const overBudget = (quote: CallQuote, counting = false): Refusal => {
    const document = counting ? ', before its document is counted,' : quote.document === undefined ? '' : quote.document.wholeWindow === undefined
      ? `, with its document held at ${quote.document.tokens} tokens by the provider’s count,`
      : `, held as the model’s whole ${quote.document.tokens}-token window because it carries a document and ${quote.document.wholeWindow},`
    return new Refusal(402, `This input${document}${quote.searches > 0 ? ` with its ${quote.searches} web searches` : ''} and at least ${quote.floorTokens} tokens of reply are estimated at $${leastUsd(quote).toFixed(4)}; $${spentUsd.toFixed(4)} is spent and $${heldUsd().toFixed(4)} is held for other calls, against a $${policy.maxUsd.toFixed(2)} model budget. No model call was started. Start it again with a larger --model-budget.`)
  }

  const quoted = async (call: RelayCall, bodyBytes: number, signal: AbortSignal, asking: () => void): Promise<CallQuote> => {
    const model = call.options.model
    const quote = (document?: DocumentHold): CallQuote => quoteCall(model, bodyBytes, document, call.options.maxOutputTokensOverride, searchOf(call.options.nativeWebSearch) !== undefined)
    const documents = modelPricingBasis(model) === 'unpriced' ? [] : found(call.messages, isDocument).map(({ cache_control: _breakpoint, ...block }) => block)
    if (documents.length === 0) return quote()
    const texts = documents.map(document => JSON.stringify(document))
    const bytes = texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0)
    const digests = texts.map(text => createHash('sha256').update(text).digest('hex'))
    const keyOf = (group: readonly string[]): string => createHash('sha256').update(`${model}\n${[...group].sort().join('\n')}`).digest('hex')
    const fresh = digests.flatMap((digest, at) => counted.has(keyOf([digest])) ? [] : [at])
    const kept = digests.reduce((sum, digest) => sum + (counted.get(keyOf([digest])) ?? 0), 0)
    if (fresh.length === 0) return quote({ tokens: kept, bytes })
    const group = keyOf(fresh.map(at => digests[at]!))
    if (!counted.has(group)) {
      const before = quote({ tokens: kept, bytes })
      if (leastUsd(before) > policy.maxUsd - spentUsd) throw overBudget(before, true)
      const count = await countDocuments(model, fresh.map(at => documents[at]!), signal, asking)
      if ('uncounted' in count) {
        const window = mostInputTokens(model)
        if (window === undefined) throw new Refusal(402, `This input carries a document, which a provider bills by the page; ${count.uncounted}, and Mercury has no context window on record for ${model} to hold it against. No model call was started.`)
        return quote({ tokens: window, bytes: 0, wholeWindow: count.uncounted })
      }
      counted.set(group, count.tokens)
    }
    return quote({ tokens: kept + counted.get(group)!, bytes })
  }

  const admitted = async (request: IncomingMessage, signal: AbortSignal) => {
    if (!policy.running()) throw new Refusal(410, `Runner ${policy.lease} was taken down; no model call was started.`)
    if (calls >= policy.maxCalls) throw new Refusal(402, `This cloud runner has made its ${policy.maxCalls} model calls; start it again with a larger --max-calls to go on.`)
    if (spentUsd >= policy.maxUsd) throw new Refusal(402, `This cloud runner has spent $${spentUsd.toFixed(2)} of its $${policy.maxUsd.toFixed(2)} model budget; start it again with a larger --model-budget to go on.`)
    calls += 1
    let asked = false
    try {
      const body = await bodyOf(request, bodyLimitBytes)
      let call = callOf(body)
      const build = runningBuildTree()
      if (call.build !== build) throw new Refusal(409, `The cloud runner runs Mercury build ${call.build ?? 'from source'} and this computer runs ${build ?? 'from source'}; mercury cloud agent installs this computer’s build on the runner.`)
      if (!policy.models.includes(call.options.model)) throw new Refusal(403, `${call.options.model} is outside this cloud runner’s models (${policy.models.join(', ')}); name it with --model or --also-model when starting the runner.`)
      const route = geminiKeyRoute(call.options.model)
      if (route) {
        const { activeGeminiSource } = await import('../../roads/gemini/geminiAccounts.js')
        if (activeGeminiSource()?.kind === 'api-key') call = { ...call, options: { ...call.options, model: route.id } }
      }
      const quote = await quoted(call, Buffer.byteLength(body), signal, () => { asked = true })
      return { call, quote, hold: await place(call, quote, signal) }
    } catch (error) {
      if (asked) checkpoint()
      else calls -= 1
      throw error
    }
  }

  const serve = async (call: RelayCall, quote: CallQuote, first: Hold, response: ServerResponse, signal: AbortSignal): Promise<void> => {
    let written: Promise<void> = Promise.resolve()
    const write = (frame: RelayFrame): Promise<void> => {
      const line = JSON.stringify(frame, (_key, value: unknown) => (typeof value === 'string' ? credentials.clean(value) : value))
      written = written.then(async () => {
        if (signal.aborted || response.writableEnded) return
        if (!response.write(line + '\n')) await once(response, 'drain', { signal })
      })
      return written
    }
    const tell = (frame: RelayFrame): void => { write(frame).catch(passedOver) }
    const tools = call.tools.map(relayedTool)
    const listens = new Set<RelayCarriedCallback>(call.options.listens)
    const spend: OwnerSpend[] = []
    const minted: AssistantMessage[] = []
    let streamedBytes = 0
    let hold: Hold | undefined = first
    let fate: RequestFate | 'pending' = 'pending'
    let sent = false
    let charged = 0
    let charging = false
    let reportedUsd = 0
    let estimatedSeen = false
    const charge = (usd: number): void => {
      if (usd <= 0) return
      charged += usd
      const messageBytes = minted.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.message.content)), 0)
      const usage = { ...EMPTY_USAGE, usage_source: 'estimated' as const, input_tokens: quote.inputTokens, output_tokens: Math.ceil(Math.max(streamedBytes, messageBytes) / 3) }
      charging = true
      try {
        addToTotalSessionCost(usd, usage, call.options.model)
      } finally {
        charging = false
      }
    }
    const atAskedPrice = (row: OwnerSpend): OwnerSpend => {
      if (charging) return row
      const asked = calculateUSDCost(call.options.model, { ...EMPTY_USAGE, input_tokens: row.inputTokens, output_tokens: row.outputTokens, cache_read_input_tokens: row.cacheReadInputTokens, cache_creation_input_tokens: row.cacheCreationInputTokens, server_tool_use: { ...EMPTY_USAGE.server_tool_use, web_search_requests: row.webSearchRequests } })
      return asked > row.costUSD ? { ...row, costUSD: asked } : row
    }
    const gate: RequestGate = {
      sent: () => { sent = true },
      ended: next => {
        if (hold === undefined || fate !== 'pending') return
        fate = next
        if (next !== 'read') return
        if (sent) charge(promptReadUsd(quote, hold))
        hold = undefined
        release(call)
      },
      another: async () => {
        if (!policy.running()) return false
        if (fate === 'unread' && hold !== undefined) {
          fate = 'pending'
          sent = false
          hold.openedAt = performance.now()
          return true
        }
        if (fate !== 'read' || calls >= policy.maxCalls) return false
        calls += 1
        try {
          hold = await place(call, { ...quote, askedTokens: first.allowance, floorTokens: first.allowance }, signal)
        } catch (error) {
          passedOver(error)
          calls -= 1
          return false
        }
        fate = 'pending'
        sent = false
        checkpoint()
        return true
      },
    }
    const held: { row: RelayYield; sent: string }[] = []
    const revise = async (): Promise<void> => {
      for (const [index, entry] of held.entries()) {
        const now = JSON.stringify(entry.row)
        if (now === entry.sent) continue
        entry.sent = now
        await write({ revised: index, row: entry.row })
      }
    }
    try {
      await withOwnerContext({
        relay: { requestHeaders: credentials.hear },
        spendSink: (row, local) => {
          const kept = atAskedPrice(row)
          spend.push(kept)
          spentUsd += kept.costUSD
          if (charging) return
          if (kept.estimated === true) estimatedSeen = true
          else {
            reportedUsd += kept.costUSD
            const reply = row.basis === 'same-attempt' ? minted.at(-1)?.message.usage ?? local.usage : local.usage
            watch.usage?.({ ...local, model: row.model, costUSD: row.costUSD, reply })
          }
        },
      }, async () => {
        const stream = callModel({
          messages: call.messages,
          systemPrompt: asSystemPrompt(call.systemPrompt),
          thinkingConfig: call.thinkingConfig,
          tools,
          signal,
          options: {
            ...carriedOptions(call.options),
            ...(policy.seatAgentId === undefined ? {} : { querySource: 'agent:builtin:cloud-seat' as const, agentId: asAgentId(policy.seatAgentId) }),
            outputAllowance: first.allowance,
            requestGate: gate,
            ownerKey: `agenthost:${policy.lease}:${policy.seatAgentId ?? call.options.ownerKey ?? call.options.agentId ?? 'main'}`,
            agents: [],
            mcpTools: tools.filter(tool => call.options.mcpToolNames.includes(tool.name)),
            getToolPermissionContext: async () => getEmptyToolPermissionContext(),
            ...(listens.has('onWait') ? { onWait: (...args) => tell({ callback: 'onWait', args }) } : {}),
            ...(listens.has('onStreamActivity') ? { onStreamActivity: (...args) => tell({ callback: 'onStreamActivity', args }) } : {}),
            ...(listens.has('onStreamingFallback') ? { onStreamingFallback: (...args) => tell({ callback: 'onStreamingFallback', args }) } : {}),
            ...(listens.has('onToolChoiceSettled') ? { onToolChoiceSettled: (...args) => tell({ callback: 'onToolChoiceSettled', args }) } : {}),
          },
        })
        let finished = false
        try {
          for await (const row of stream) {
            if (row.type === 'assistant') minted.push(row)
            if (row.type === 'stream_event' && row.event.type === 'content_block_delta') {
              const delta = row.event.delta
              if (delta.type === 'text_delta') streamedBytes += Buffer.byteLength(delta.text)
              if (delta.type === 'thinking_delta') streamedBytes += Buffer.byteLength(delta.thinking)
              if (delta.type === 'input_json_delta') streamedBytes += Buffer.byteLength(delta.partial_json)
            }
            if (relayHolds(row)) {
              await revise()
              held.push({ row, sent: JSON.stringify(row) })
            }
            await write({ yield: row })
          }
          finished = true
        } finally {
          if (hold !== undefined && sent && fate !== 'unread') {
            const cut = !finished || signal.aborted || fate === 'streamed'
            if (cut || reportedUsd <= 0 || estimatedSeen) charge(Math.max(0, unreportedUsd(quote, hold) - (spend.reduce((sum, row) => sum + row.costUSD, 0) - charged)))
          }
          hold = undefined
          release(call)
        }
      })
      await revise()
      await write({ end: true, spend })
    } catch (error) {
      if (!signal.aborted) await write({ failed: errorMessage(error) }).catch(passedOver)
    } finally {
      release(call)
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
    if (policy.boardDoor !== undefined && request.method === 'POST' && (request.url === RELAY_BOARD_POST_PATH || request.url === RELAY_BOARD_READ_PATH)) {
      const body = await bodyOf(request, BOARD_BODY_LIMIT_BYTES)
      const outcome = request.url === RELAY_BOARD_POST_PATH ? policy.boardDoor.post(body) : policy.boardDoor.read(body)
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(outcome))
      return
    }
    if (request.method !== 'POST' || request.url !== RELAY_CALL_PATH) throw new Refusal(404, 'This relay answers model calls only.')
    await slot(signal)
    try {
      const { call, quote, hold } = await admitted(request, signal)
      try {
        checkpoint()
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
        if (response.socket instanceof Socket) response.socket.setNoDelay(true)
        await serve(call, quote, hold, response, signal)
      } finally {
        release(call)
      }
    } finally {
      free()
    }
  }

  const answering = new Set<Promise<void>>()
  const inStartScope = AsyncLocalStorage.snapshot()
  const server = createServer((request, response) => inStartScope(() => {
    const stopped = new AbortController()
    response.on('close', () => { if (!response.writableEnded) stopped.abort() })
    const answered = answer(request, response, stopped.signal).catch((error: unknown) => {
      if (response.headersSent) response.destroy()
      else refuse(response, error)
    })
    answering.add(answered)
    void answered.finally(() => answering.delete(answered))
  }))
  const folder = process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'mercury-relay-'))
  const accepted = new Set<Duplex>()
  let door: RelayDoor = {
    accept: stream => {
      accepted.add(stream)
      stream.once('close', () => accepted.delete(stream))
      server.emit('connection', stream)
    },
  }
  if (folder !== undefined) {
    const socket = join(folder, 'relay.sock')
    try {
      if (Buffer.byteLength(socket) > SOCKET_PATH_BYTES) throw new Error(`The model relay’s socket would be ${socket}, a longer path than a socket can have. Set TMPDIR to a shorter folder and start again.`)
      server.listen(socket)
      await once(server, 'listening')
    } catch (error) {
      rmSync(folder, { recursive: true, force: true })
      throw error
    }
    door = { socket }
  }
  return {
    door,
    bodyLimitBytes,
    spentUsd: () => spentUsd,
    calls: () => calls,
    close: async () => {
      server.closeAllConnections()
      for (const stream of accepted) stream.destroy()
      if (server.listening) {
        server.close()
        await once(server, 'close')
      }
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
      await Promise.allSettled(answering)
    },
  }
}
