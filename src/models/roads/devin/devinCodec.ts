import { createHash, randomUUID } from 'node:crypto'
import type { CompatChatRequest, CompatUsage } from '../openaicompat/compatChatClient.js'
import { codeAssistSchema } from '../gemini/geminiCodec.js'
import { devinWireCredential } from './devinAccounts.js'
import { protoBool, protoDouble, protoFields, protoMessage, protoPackedVarints, protoString, protoVarint, type ProtoField } from './devinProto.js'

const DEVIN_CLI_VERSION = '3000.15.14'
const DEVIN_CATALOGUE_VERSION = '0.0.0-dev'
const DEVIN_CLIENT = 'chisel'
const DEVIN_CATALOGUE_DISPLAYS = [3, 4, 6, 7, 8]
const DEVIN_HIDDEN_DISPLAYS: ReadonlySet<number> = new Set([4, 6])
const DEVIN_ROUTER_DISPLAY = 3
const DEVIN_IMAGE_BLIND_UIDS: ReadonlySet<string> = new Set(['swe-1-6', 'swe-1-6-fast'])
const TOOL_CALL_ID_LIMIT = 40

const SOURCE_USER = 1
const SOURCE_ASSISTANT = 2
const SOURCE_TOOL = 4
const REQUEST_TYPE_CASCADE = 5
const PLANNER_MODE_DEFAULT = 1
const CACHE_CONTROL_EPHEMERAL = 1
const STOP_MAX_TOKENS = 3
const STOP_CONTENT_FILTER = 11

function devinOs(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : 'linux'
}

function uuidOf(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex')
  const variant = ((parseInt(hex.charAt(16), 16) & 3) | 8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function devinMetadata(token: string, identity: 'cli' | 'catalogue', platform: NodeJS.Platform = process.platform): Buffer {
  const cli = identity === 'cli'
  const version = cli ? DEVIN_CLI_VERSION : DEVIN_CATALOGUE_VERSION
  return Buffer.concat([
    protoString(1, cli ? 'devin-cli' : DEVIN_CLIENT),
    protoString(2, version),
    protoString(3, devinWireCredential(token)),
    protoString(4, 'en'),
    protoString(5, devinOs(platform)),
    protoString(7, version),
    protoString(12, DEVIN_CLIENT),
    cli ? protoString(28, DEVIN_CLIENT) : protoPackedVarints(30, DEVIN_CATALOGUE_DISPLAYS),
  ])
}

export function devinUnaryRequest(token: string, identity: 'cli' | 'catalogue'): Buffer {
  return protoMessage(1, devinMetadata(token, identity))
}

export function devinToolCallId(id: string): string {
  return id.length <= TOOL_CALL_ID_LIMIT && /^[A-Za-z0-9_-]+$/.test(id) ? id : `call_${createHash('sha256').update(id).digest('hex').slice(0, 32)}`
}

interface DevinPrompt {
  source: number
  text: string
  images: Buffer[]
  toolCalls: Buffer[]
  toolCallId: string
}

function imageOf(url: string): Buffer {
  const data = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  if (!data) throw new Error('Devin takes an image as inline base64 data; this one is an address')
  return Buffer.concat([protoString(1, data[2]!), protoString(2, data[1]!)])
}

function promptOf(row: Extract<CompatChatRequest['messages'][number], { content: unknown }>): DevinPrompt {
  const texts: string[] = []
  const images: Buffer[] = []
  for (const part of typeof row.content === 'string' ? [{ type: 'text' as const, text: row.content }] : row.content ?? []) {
    if (part.type === 'text') texts.push(part.text)
    else if (part.type === 'image_url') images.push(imageOf(part.image_url.url))
    else throw new Error(`Devin's wire carries no ${part.type} part`)
  }
  return {
    source: row.role === 'assistant' ? SOURCE_ASSISTANT : row.role === 'tool' ? SOURCE_TOOL : SOURCE_USER,
    text: texts.join('\n'),
    images,
    toolCalls: (row.tool_calls ?? []).map(call => Buffer.concat([protoString(1, devinToolCallId(call.id)), protoString(2, call.function.name), protoString(3, call.function.arguments)])),
    toolCallId: row.role === 'tool' && row.tool_call_id !== undefined ? devinToolCallId(row.tool_call_id) : '',
  }
}

function joinsPrevious(previous: DevinPrompt | undefined, next: DevinPrompt): previous is DevinPrompt {
  return previous !== undefined && previous.source === next.source && next.source !== SOURCE_TOOL && previous.toolCalls.length === 0 && next.toolCalls.length === 0
}

export interface DevinTurn {
  token: string
  cascadeId: string
  modelUid: string
  maxOutputTokens: number
  disableParallelToolCalls: boolean
}

export function encodeDevinChatRequest(request: CompatChatRequest, turn: DevinTurn): Buffer {
  const system: string[] = []
  const prompts: DevinPrompt[] = []
  for (const row of request.messages) {
    if (!('content' in row)) continue
    const prompt = promptOf(row)
    if (row.role === 'system') {
      if (prompt.text !== '') system.push(prompt.text)
      continue
    }
    const previous = prompts.at(-1)
    if (joinsPrevious(previous, prompt)) {
      previous.text = [previous.text, prompt.text].filter(text => text !== '').join('\n\n')
      previous.images.push(...prompt.images)
    } else if (prompt.text !== '' || prompt.images.length > 0 || prompt.toolCalls.length > 0 || prompt.toolCallId !== '') prompts.push(prompt)
  }
  const cascadeId = uuidOf(turn.cascadeId)
  const schemaOf = (parameters: unknown): unknown => (/gemini/i.test(turn.modelUid) ? codeAssistSchema(parameters) : parameters)
  return Buffer.concat([
    protoMessage(1, devinMetadata(turn.token, 'cli')),
    protoString(2, system.join('\n\n')),
    ...prompts.map((prompt, index) => protoMessage(3, Buffer.concat([
      protoString(1, uuidOf(`${cascadeId}\0${index}\0${prompt.source}\0${prompt.toolCallId}`)),
      protoVarint(2, prompt.source),
      protoString(3, prompt.text),
      ...prompt.toolCalls.map(call => protoMessage(6, call)),
      protoString(7, prompt.toolCallId),
      ...prompt.images.map(image => protoMessage(10, image)),
    ]))),
    protoVarint(7, REQUEST_TYPE_CASCADE),
    protoMessage(8, Buffer.concat([
      protoVarint(1, 1),
      protoVarint(2, turn.maxOutputTokens),
      protoVarint(3, 400),
      protoDouble(5, 1),
      protoVarint(7, 40),
      protoDouble(8, Math.fround(0.95)),
    ])),
    ...(request.tools ?? []).map(tool => protoMessage(10, Buffer.concat([
      protoString(1, tool.function.name),
      protoString(2, tool.function.description ?? ''),
      protoString(3, JSON.stringify(schemaOf(tool.function.parameters))),
    ]))),
    protoBool(11, turn.disableParallelToolCalls),
    protoMessage(12, protoString(1, 'auto')),
    protoMessage(13, protoVarint(1, CACHE_CONTROL_EPHEMERAL)),
    protoString(16, cascadeId),
    protoVarint(20, PLANNER_MODE_DEFAULT),
    protoString(21, turn.modelUid),
    protoString(22, randomUUID()),
  ])
}

const text = (field: ProtoField): string => field.wire === 'bytes' ? field.value.toString('utf8') : ''
const count = (field: ProtoField): number => field.wire === 'varint' ? field.value : 0

export interface DevinToolCallDelta {
  id: string
  name: string
  argumentsJson: string
}

export interface DevinChatDelta {
  text: string
  thinking: string
  toolCalls: DevinToolCallDelta[]
  finish?: 'length' | 'content_filter'
  usage?: CompatUsage
  servedModel?: string
}

function decodeUsage(payload: Buffer): CompatUsage {
  let input = 0
  let output = 0
  let cacheWrite = 0
  let cacheRead = 0
  for (const field of protoFields(payload)) {
    if (field.field === 2) input = count(field)
    else if (field.field === 3) output = count(field)
    else if (field.field === 4) cacheWrite = count(field)
    else if (field.field === 5) cacheRead = count(field)
  }
  return { inputTokens: input + cacheRead + cacheWrite, outputTokens: output, cachedInputTokens: cacheRead, cacheWriteInputTokens: cacheWrite }
}

export function decodeDevinChatResponse(payload: Uint8Array): DevinChatDelta {
  const delta: DevinChatDelta = { text: '', thinking: '', toolCalls: [] }
  for (const field of protoFields(payload)) {
    if (field.field === 3) delta.text += text(field)
    else if (field.field === 9) delta.thinking += text(field)
    else if (field.field === 6 && field.wire === 'bytes') {
      const call: DevinToolCallDelta = { id: '', name: '', argumentsJson: '' }
      for (const inner of protoFields(field.value)) {
        if (inner.field === 1) call.id = text(inner)
        else if (inner.field === 2) call.name = text(inner)
        else if (inner.field === 3) call.argumentsJson = text(inner)
      }
      delta.toolCalls.push(call)
    } else if (field.field === 5) {
      const reason = count(field)
      if (reason === STOP_MAX_TOKENS) delta.finish = 'length'
      else if (reason === STOP_CONTENT_FILTER) delta.finish = 'content_filter'
    } else if (field.field === 7 && field.wire === 'bytes') delta.usage = decodeUsage(field.value)
    else if (field.field === 23 && text(field) !== '') delta.servedModel = text(field)
  }
  return delta
}

export interface DevinModelConfig {
  uid: string
  label: string
  contextWindow: number
  maxOutputTokens: number
  images: boolean
  tools: boolean
  parallelToolCalls: boolean
  accountDefault: boolean
}

function decodeModelConfig(payload: Buffer): (DevinModelConfig & { shown: boolean }) | undefined {
  const config = { uid: '', label: '', contextWindow: 0, maxOutputTokens: 0, images: false, tools: true, parallelToolCalls: false, accountDefault: false }
  let disabled = false
  let display = 0
  let harnesses = 0
  let routes = false
  for (const field of protoFields(payload)) {
    if (field.field === 1) config.label = text(field).trim()
    else if (field.field === 4) disabled = count(field) !== 0
    else if (field.field === 5) config.images = count(field) !== 0
    else if (field.field === 18) config.contextWindow = count(field)
    else if (field.field === 22) config.uid = text(field).trim()
    else if (field.field === 23 && field.wire === 'bytes') {
      let window = 0
      for (const info of protoFields(field.value)) {
        if (info.field === 4) window = count(info)
        else if (info.field === 13) config.maxOutputTokens = count(info)
        else if (info.field === 20) harnesses += 1
        else if (info.field === 22) display = count(info)
        else if (info.field === 25) routes = count(info) !== 0
        else if (info.field === 6 && info.wire === 'bytes') {
          const features = { images: false, tools: false, parallel: false }
          for (const feature of protoFields(info.value)) {
            if (feature.field === 11) features.images = count(feature) !== 0
            else if (feature.field === 12) features.tools = count(feature) !== 0
            else if (feature.field === 21) features.parallel = count(feature) !== 0
          }
          config.images = features.images
          config.tools = features.tools
          config.parallelToolCalls = features.parallel
        }
      }
      if (config.contextWindow === 0) config.contextWindow = window
    }
  }
  if (config.uid === '') return undefined
  const pairing = config.uid.startsWith('fusion-') && config.uid.indexOf('-sidekick-') > 'fusion-'.length
  return {
    ...config,
    label: config.label || config.uid,
    images: config.images && !DEVIN_IMAGE_BLIND_UIDS.has(config.uid),
    shown: !disabled && !DEVIN_HIDDEN_DISPLAYS.has(display) && !pairing && !((display === DEVIN_ROUTER_DISPLAY || routes) && harnesses === 0),
  }
}

export function decodeDevinModelConfigs(payload: Uint8Array): DevinModelConfig[] {
  const seen = new Set<string>()
  const configs: DevinModelConfig[] = []
  let accountDefault = ''
  for (const field of protoFields(payload)) {
    if (field.wire !== 'bytes') continue
    if (field.field === 3) {
      for (const inner of protoFields(field.value)) if (inner.field === 3) accountDefault = text(inner).trim()
      continue
    }
    if (field.field !== 1) continue
    const decoded = decodeModelConfig(field.value)
    if (decoded === undefined || !decoded.shown || seen.has(decoded.uid)) continue
    seen.add(decoded.uid)
    const { shown: _shown, ...config } = decoded
    configs.push(config)
  }
  return configs.map(config => (config.uid === accountDefault ? { ...config, accountDefault: true } : config))
}

export interface DevinQuotaWindow {
  remainingPercent: number
  resetsAtMs: number
}

export interface DevinUserStatus {
  email: string
  planName: string
  daily?: DevinQuotaWindow
  weekly?: DevinQuotaWindow
}

function decodePlanStatus(payload: Buffer): Pick<DevinUserStatus, 'daily' | 'weekly'> {
  const seen = { dailyPercent: 0, weeklyPercent: 0, dailyReset: 0, weeklyReset: 0 }
  for (const field of protoFields(payload)) {
    if (field.field === 14) seen.dailyPercent = count(field)
    else if (field.field === 15) seen.weeklyPercent = count(field)
    else if (field.field === 17) seen.dailyReset = count(field)
    else if (field.field === 18) seen.weeklyReset = count(field)
  }
  return {
    ...(seen.dailyReset > 0 ? { daily: { remainingPercent: seen.dailyPercent, resetsAtMs: seen.dailyReset * 1000 } } : {}),
    ...(seen.weeklyReset > 0 ? { weekly: { remainingPercent: seen.weeklyPercent, resetsAtMs: seen.weeklyReset * 1000 } } : {}),
  }
}

export function decodeDevinUserStatus(payload: Uint8Array): DevinUserStatus {
  let status: DevinUserStatus = { email: '', planName: '' }
  for (const field of protoFields(payload)) {
    if (field.wire !== 'bytes') continue
    if (field.field === 1) {
      for (const inner of protoFields(field.value)) {
        if (inner.field === 7) status.email = text(inner)
        else if (inner.field === 13 && inner.wire === 'bytes') status = { ...status, ...decodePlanStatus(inner.value) }
      }
    } else if (field.field === 2) {
      for (const inner of protoFields(field.value)) if (inner.field === 2) status.planName = text(inner)
    }
  }
  return status
}
