import { createHash, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { withOwnerContext, type OwnerSpend } from '../../../engine/run-owner/ownerContext.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { isStoredImageRef } from '../../../platform/images/imageStore.js'
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { getEmptyToolPermissionContext } from '../../../tools/kit/tool.js'
import type { CallModel } from '../../roads/callModelContract.js'
import { RELAY_BODY_LIMIT_BYTES, RELAY_CALL_PATH, relayHolds, type RelayCall, type RelayCallOptions, type RelayCarriedCallback, type RelayCarriedOptions, type RelayFrame, type RelayRefusal } from '../relayWire.js'
import { relayedTool } from './relayedTools.js'

export type RelayPolicy = {
  readonly lease: string
  readonly capability: string
  readonly models: readonly string[]
  readonly maxUsd: number
  readonly maxCalls: number
  readonly bodyLimitBytes?: number
}

export type ModelRelay = {
  readonly port: number
  spentUsd(): number
  calls(): number
  close(): Promise<void>
}

class Refusal extends Error {
  constructor(readonly status: number, words: string) {
    super(words)
  }
}

const digestOf = (value: string): Buffer => createHash('sha256').update(value).digest()

function holdsStoredImageRef(value: unknown, depth = 0): boolean {
  if (typeof value !== 'object' || value === null || depth > 64) return false
  if (isStoredImageRef(value)) return true
  for (const item of Array.isArray(value) ? value : Object.values(value)) if (holdsStoredImageRef(item, depth + 1)) return true
  return false
}

async function bodyOf(request: IncomingMessage, limit: number): Promise<string> {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new Refusal(413, `The request is ${declared} bytes; this relay takes at most ${limit}.`)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Refusal(413, `The request passed ${limit} bytes; this relay takes no more.`)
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
  const call = parsed as Partial<RelayCall> | null
  if (typeof call !== 'object' || call === null || !Array.isArray(call.messages) || !Array.isArray(call.systemPrompt) || !Array.isArray(call.tools) || typeof call.options !== 'object' || call.options === null || typeof call.options.model !== 'string' || !Array.isArray(call.options.mcpToolNames) || !Array.isArray(call.options.listens) || typeof call.thinkingConfig !== 'object' || call.thinkingConfig === null) {
    throw new Refusal(400, 'The request is not a model call this relay knows.')
  }
  if (!call.systemPrompt.every(part => typeof part === 'string')) throw new Refusal(400, 'The system prompt must be text.')
  if (holdsStoredImageRef(call.messages)) throw new Refusal(400, 'The request names an image in this computer’s image store; a cloud runner sends its images inline.')
  return call as RelayCall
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
    extraToolSchemas: options.extraToolSchemas,
    nativeWebSearch: options.nativeWebSearch,
    callReference: options.callReference,
  }
  return Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined)) as RelayCarriedOptions
}

export async function startModelRelay(policy: RelayPolicy, callModel: CallModel): Promise<ModelRelay> {
  const wanted = digestOf(`Bearer ${policy.capability}`)
  const limit = policy.bodyLimitBytes ?? RELAY_BODY_LIMIT_BYTES
  let calls = 0
  let spentUsd = 0

  const admitted = async (request: IncomingMessage): Promise<RelayCall> => {
    if (!timingSafeEqual(digestOf(request.headers.authorization ?? ''), wanted)) throw new Refusal(401, 'This relay does not know the caller.')
    if (request.method !== 'POST' || request.url !== RELAY_CALL_PATH) throw new Refusal(404, 'This relay answers model calls only.')
    const call = callOf(await bodyOf(request, limit))
    const build = runningBuildTree()
    if (call.build !== build) throw new Refusal(409, `The cloud runner runs Mercury build ${call.build ?? 'from source'} and this computer runs ${build ?? 'from source'}; mercury cloud agent installs this computer’s build on the runner.`)
    if (!policy.models.includes(call.options.model)) throw new Refusal(403, `${call.options.model} is outside this cloud runner’s models (${policy.models.join(', ')}); name it with --model or --also-model when starting the runner.`)
    if (calls >= policy.maxCalls) throw new Refusal(402, `This cloud runner has made its ${policy.maxCalls} model calls; start it again with a larger --max-calls to go on.`)
    if (spentUsd >= policy.maxUsd) throw new Refusal(402, `This cloud runner has spent $${spentUsd.toFixed(2)} of its $${policy.maxUsd.toFixed(2)} model budget; start it again with a larger --model-budget to go on.`)
    calls += 1
    return call
  }

  const serve = async (call: RelayCall, response: ServerResponse, signal: AbortSignal): Promise<void> => {
    const send = async (line: string): Promise<void> => {
      if (!response.write(line + '\n')) await once(response, 'drain', { signal })
    }
    const write = (frame: RelayFrame): Promise<void> => send(JSON.stringify(frame))
    const tools = call.tools.map(relayedTool)
    const listens = new Set<RelayCarriedCallback>(call.options.listens)
    const spend: OwnerSpend[] = []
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
            ...(listens.has('onWait') ? { onWait: (...args) => void write({ callback: 'onWait', args }) } : {}),
            ...(listens.has('onStreamActivity') ? { onStreamActivity: (...args) => void write({ callback: 'onStreamActivity', args }) } : {}),
            ...(listens.has('onStreamingFallback') ? { onStreamingFallback: (...args) => void write({ callback: 'onStreamingFallback', args }) } : {}),
            ...(listens.has('onToolChoiceSettled') ? { onToolChoiceSettled: (...args) => void write({ callback: 'onToolChoiceSettled', args }) } : {}),
          },
        })
        for await (const row of stream) {
          if (!relayHolds(row)) {
            await write({ yield: row })
            continue
          }
          await revise()
          const sent = JSON.stringify(row)
          held.push({ row, sent })
          await send(`{"yield":${sent}}`)
        }
      })
      await revise()
      await write({ end: true, spend })
    } catch (error) {
      if (!signal.aborted) await write({ failed: errorMessage(error) })
    } finally {
      spentUsd += spend.reduce((sum, row) => sum + row.costUSD, 0)
    }
    response.end()
  }

  const server = createServer((request, response) => {
    const stopped = new AbortController()
    response.on('close', () => { if (!response.writableEnded) stopped.abort() })
    void admitted(request).then(
      call => {
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
        response.socket?.setNoDelay(true)
        return serve(call, response, stopped.signal)
      },
      (error: unknown) => {
        const refusal: RelayRefusal = { refused: error instanceof Refusal ? error.message : 'This relay could not read the request.' }
        response.writeHead(error instanceof Refusal ? error.status : 400, { 'content-type': 'application/json', connection: 'close' })
        response.end(JSON.stringify(refusal))
      },
    ).catch(() => { response.destroy() })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    spentUsd: () => spentUsd,
    calls: () => calls,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}
