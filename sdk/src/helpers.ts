/// <reference lib="esnext.disposable" preserve="true" />
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { EFFORT_LEVELS, PERMISSION_MODES, type EffortLevel, type PermissionMode } from './door.js'
import { MercuryError } from './errors.js'
import type { InputBlock } from './rows.js'
import type { RunOptions } from './client.js'
import { schemaProblem } from './structured.js'
import type { ResultOf } from './wire.js'
import { clipped, quoted, validate, type AnyJsonSchema, type Issue } from './validate.js'
import { VERSION } from './version.js'

export type AgentDefinition = { description: string; prompt: string; model?: string; effort?: EffortLevel | number; tools?: string[]; disallowedTools?: string[]; permissionMode?: PermissionMode; instructionProfile?: 'auto' | 'native'; mcpServers?: unknown[]; hooks?: unknown; maxTurns?: number; skills?: string[]; initialPrompt?: string; standingRule?: string; memory?: 'user' | 'project' | 'local'; background?: boolean; isolation?: 'worktree'; outputSchema?: AnyJsonSchema | string; schemaMode?: 'permissive' | 'strict' }

const AGENT_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    prompt: { type: 'string' },
    model: { type: 'string' },
    effort: { type: ['string', 'integer'] },
    tools: { type: 'array', items: { type: 'string' } },
    disallowedTools: { type: 'array', items: { type: 'string' } },
    permissionMode: { type: 'string', enum: PERMISSION_MODES },
    instructionProfile: { type: 'string', enum: ['auto', 'native'] },
    mcpServers: { type: 'array', items: { type: ['string', 'object'] } },
    maxTurns: { type: 'integer', minimum: 1 },
    skills: { type: 'array', items: { type: 'string' } },
    initialPrompt: { type: 'string' },
    standingRule: { type: 'string' },
    memory: { type: 'string', enum: ['user', 'project', 'local'] },
    background: { type: 'boolean' },
    isolation: { type: 'string', enum: ['worktree'] },
    outputSchema: { type: ['object', 'string'] },
    schemaMode: { type: 'string', enum: ['permissive', 'strict'] },
    hooks: {},
  },
}
const AGENT_KEYS = Object.keys(AGENT_SCHEMA.properties)
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const spelt = (key: string): string => key.replace(/[_-]/g, '').toLowerCase()

function agentProblems(given: unknown, at: string): Issue[] {
  let definition: unknown
  try { definition = JSON.parse(JSON.stringify(given) ?? 'null') }
  catch (error) { return [{ path: at, message: `cannot be written as JSON (${clipped(error instanceof Error ? error.message : String(error))})` }] }
  const issues = validate(AGENT_SCHEMA, definition, at)
  if (!isObject(definition)) return issues
  const place = (key: string): string => (at === '' ? key : `${at}.${key}`)
  const keys = Object.keys(definition)
  for (const key of ['description', 'prompt']) if (definition[key] === undefined) issues.push({ path: place(key), message: `required (the definition has ${keys.length > 0 ? `the keys ${clipped(keys.join(', '))}` : 'no keys'})` })
  for (const key of ['description', 'prompt']) if (definition[key] === '') issues.push({ path: place(key), message: 'expected text, found an empty string' })
  if (typeof definition.model === 'string' && definition.model.trim() === '') issues.push({ path: place('model'), message: 'expected text, found a blank string' })
  for (const key of keys) {
    const known = AGENT_KEYS.includes(key) || /^[_-]|[_-]$/.test(key) ? undefined : AGENT_KEYS.find(name => spelt(name) === spelt(key))
    if (known !== undefined) issues.push({ path: place(key), message: `the key is ${known}` })
  }
  const effort = definition.effort
  if (typeof effort === 'string' && !(EFFORT_LEVELS as readonly string[]).includes(effort)) issues.push({ path: place('effort'), message: `expected one of ${EFFORT_LEVELS.map(level => JSON.stringify(level)).join(', ')} or a whole number, found ${quoted(effort)}` })
  const output = definition.outputSchema
  if (typeof output === 'string' || isObject(output)) {
    let schema: unknown = output
    let problem: string | undefined
    if (typeof output === 'string') {
      try { schema = JSON.parse(output) }
      catch (error) { problem = `expected a JSON Schema object or one written as JSON text, and the text given does not parse (${clipped(error instanceof Error ? error.message : String(error))})` }
    }
    problem ??= schemaProblem(schema)
    if (problem !== undefined) issues.push({ path: place('outputSchema'), message: problem })
  }
  return issues
}

function agentRefusal(issues: readonly Issue[]): string | undefined {
  if (issues.length === 0) return undefined
  return `an agent definition is not valid: ${issues.slice(0, 3).map(issue => `${issue.path || 'the definition'}: ${issue.message}`).join('; ')}${issues.length > 3 ? `; and ${issues.length - 3} more` : ''}`
}

export function readAgentDefs(agentDefs: unknown): Record<string, AgentDefinition> {
  const shape = validate({ type: 'object' }, agentDefs, 'agentDefs')
  const words = agentRefusal(shape.length > 0 ? shape : Object.entries(agentDefs as Record<string, unknown>).filter(([, definition]) => definition !== undefined).flatMap(([name, definition]) => agentProblems(definition, `agentDefs.${name}`)))
  if (words !== undefined) throw new MercuryError(words, null)
  return agentDefs as Record<string, AgentDefinition>
}

export function defineAgent(definition: AgentDefinition): AgentDefinition {
  const words = agentRefusal(agentProblems(definition, ''))
  if (words !== undefined) throw new Error(words)
  return { ...definition }
}
export type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
export type ToolContext = { signal: AbortSignal }
export type ToolDefinition<T = Record<string, unknown>> = { name: string; description: string; inputSchema: AnyJsonSchema; execute(input: T, context: ToolContext): ToolResult | string | Promise<ToolResult | string> }
export function defineTool<T = Record<string, unknown>>(definition: ToolDefinition<T>): ToolDefinition<T> {
  if (!definition.name.trim()) throw new Error('a tool needs a name')
  return definition
}

export async function serveTools(tools: readonly ToolDefinition[], name = 'sdk-tools') {
  if (new Set(tools.map(t => t.name)).size !== tools.length) throw new Error('duplicate tool name')
  const token = randomBytes(32).toString('hex')
  const pending = new Map<unknown, AbortController>()
  const cancel = () => { for (const controller of pending.values()) controller.abort(); pending.clear() }
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` || req.headers.origin) { res.writeHead(403).end(); return }
    if (req.method === 'DELETE') { cancel(); res.writeHead(200).end(); return }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let id: unknown = null
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      id = message.id
      if (message.method === 'notifications/cancelled') pending.get(message.params?.requestId)?.abort(message.params?.reason)
      if (id === undefined) { res.writeHead(202).end(); return }
      let result: unknown
      if (message.method === 'initialize') result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: VERSION } }
      else if (message.method === 'ping') result = {}
      else if (message.method === 'tools/list') result = { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
      else if (message.method === 'tools/call') {
        const tool = tools.find(t => t.name === message.params.name)
        if (!tool) throw new Error('unknown tool')
        const issues = validate(tool.inputSchema, message.params.arguments ?? {})
        if (issues.length) throw new Error(JSON.stringify(issues))
        const controller = new AbortController()
        pending.set(id, controller)
        const abort = () => controller.abort()
        res.once('close', abort)
        try {
          const value = await tool.execute(message.params.arguments ?? {}, { signal: controller.signal })
          result = typeof value === 'string' ? { content: [{ type: 'text', text: value }] } : value
        } catch (error) { result = { content: [{ type: 'text', text: String(error) }], isError: true } }
        finally { pending.delete(id); res.off('close', abort) }
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown method' } })); return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    } catch (error) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: String(error) } })) }
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as { port: number }
  const config = { type: 'http' as const, url: `http://127.0.0.1:${address.port}`, headers: { Authorization: `Bearer ${token}` } }
  const close = async () => { cancel(); if (!server.listening) return; await new Promise<void>((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections() }) }
  return { config, mcp: JSON.stringify({ mcpServers: { [name]: config } }), cancel, close, [Symbol.asyncDispose]: close }
}

export type ToolServer = Awaited<ReturnType<typeof serveTools>>
export function withTools<T extends RunOptions>(options: T, server: ToolServer): T {
  const names = (options.tools ?? []).map(tool => `mcp__sdk-tools__${tool.name}`)
  const allowedTools = options.autoAllowTools === false ? options.allowedTools : [...new Set([...(options.allowedTools ?? []), ...names])]
  const agentDefs = options.agentDefs === undefined ? undefined : Object.fromEntries(Object.entries(readAgentDefs(options.agentDefs)).map(([name, agent]) => [name, options.autoAllowTools !== false && agent.tools ? { ...agent, tools: [...new Set([...agent.tools, ...names])] } : agent]))
  return { ...options, mcp: [...(options.mcp ?? []), server.mcp], allowedTools, agentDefs }
}

export function textBlock(text: string): Extract<InputBlock, { type: 'text' }> { return { type: 'text', text } }
export function imageBlock(data: Uint8Array | { path: string } | string, mediaType: string): Extract<InputBlock, { type: 'image' }> {
  return { type: 'image', media_type: mediaType, data: typeof data === 'string' ? data : Buffer.from('path' in data ? readFileSync(data.path) : data).toString('base64') }
}
export type AllowPermissionResult = Extract<ResultOf<'permission/request'>, { outcome: 'allow' }>
export type DenyPermissionResult = Extract<ResultOf<'permission/request'>, { outcome: 'deny' }>
export function allowPermission(options: Omit<AllowPermissionResult, 'outcome'> = {}): AllowPermissionResult {
  return { outcome: 'allow', ...options }
}
export function denyPermission(message?: string | Omit<DenyPermissionResult, 'outcome'>, options: Omit<DenyPermissionResult, 'outcome' | 'message'> = {}): DenyPermissionResult {
  if (typeof message === 'object' && message !== null) return { outcome: 'deny', ...message }
  return { outcome: 'deny', ...(message === undefined ? {} : { message }), ...options }
}
