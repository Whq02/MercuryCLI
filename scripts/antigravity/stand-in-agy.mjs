import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import tls from 'node:tls'

const [shimPath = '', version = '0.0.0', ...args] = process.argv.slice(2)
const logFile = process.env.STANDIN_AGY_LOG
const MCP_TOOL_BUDGET_BYTES = 16 * 1024
const MCP_CALL_LIMIT_MS = Number(process.env.STANDIN_AGY_CALL_LIMIT_MS || 180_000)
const TURN_MS = Number(process.env.STANDIN_AGY_TURN_MS || 0)

function record(entry) {
  if (!logFile) return
  appendFileSync(logFile, JSON.stringify({ ...entry, pid: process.pid, version, at: Date.now() }) + '\n')
}

const isLoopback = host => host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === 'localhost'
const trip = (how, host) => {
  record({ dir: 'meta', event: 'tripwire', how, host })
  return new Error(`stand-in agy tripwire: ${how} ${host}`)
}
const originalConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...callArgs) {
  const opts = typeof callArgs[0] === 'object' && callArgs[0] !== null ? callArgs[0] : { port: callArgs[0], host: callArgs[1] }
  if (opts.path || isLoopback(opts.host || 'localhost')) return originalConnect.apply(this, callArgs)
  throw trip('tcp', opts.host)
}
const originalTls = tls.connect
tls.connect = function (...callArgs) {
  const opts = typeof callArgs[0] === 'object' && callArgs[0] !== null ? callArgs[0] : { port: callArgs[0], host: callArgs[1] }
  const host = opts.host || opts.servername || 'localhost'
  if (isLoopback(host)) return originalTls.apply(this, callArgs)
  throw trip('tls', host)
}
syncBuiltinESMExports()
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const target = typeof input === 'string' ? input : String(input?.url ?? input)
  let host = ''
  try {
    host = new URL(target).hostname
  } catch {}
  if (!isLoopback(host)) return Promise.reject(trip('fetch', host || target))
  return originalFetch(input, init)
}

record({ dir: 'meta', event: 'started', argv: args, cwd: process.cwd(), env: Object.keys(process.env).sort() })

function nextPatch(v) {
  const parts = v.split('.')
  parts[2] = String(Number(parts[2] ?? 0) + 1)
  return parts.join('.')
}

if (args[0] === '--version') {
  if (process.env.STANDIN_AGY_SCENARIO === 'hold-version') await new Promise(resolve => setTimeout(resolve, 60_000))
  process.stdout.write(`${version}\n`)
  process.exit(0)
}

if (args[0] === 'update') {
  const next = nextPatch(version)
  const body = readFileSync(shimPath, 'utf8')
  const replaced = body.split(`"${version}"`).join(`"${next}"`)
  const temp = `${shimPath}.update-${process.pid}`
  writeFileSync(temp, replaced)
  chmodSync(temp, 0o755)
  renameSync(temp, shimPath)
  record({ dir: 'meta', event: 'update', from: version, to: next })
  process.stdout.write(`Updated agy from ${version} to ${next}\n`)
  process.exit(0)
}

if (args[0] !== 'acp') {
  process.stderr.write(`agy stand-in: unknown command ${JSON.stringify(args)}\n`)
  process.exit(2)
}

const processPerSession = args.includes('--process-per-session')
const scenarios = (process.env.STANDIN_AGY_SCENARIO || 'turn').split(',').map(s => s.trim()).filter(Boolean)
let signedIn = !scenarios.includes('sign-in')
const promptScenarios = scenarios.filter(s => s !== 'sign-in')
if (promptScenarios.length === 0) promptScenarios.push('turn')
let promptCount = 0
const sessionDir = join(homedir(), '.gemini', 'antigravity-cli', 'standin-sessions')
const sessions = new Map()
let active = null
let pending = null
const abandoned = new Set()
let nextOutboundId = 900

function send(msg) {
  record({ dir: 'out', msg })
  process.stdout.write(JSON.stringify(msg) + '\n')
}
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } })
const update = (sessionId, body) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } })
const chunk = (sessionId, text) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

const MODELS = [
  { value: 'gemini-standin-pro', name: 'Gemini Stand-in Pro' },
  { value: 'gemini-standin-flash', name: 'Gemini Stand-in Flash' },
]
const THOUGHT_LEVELS = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'extra', name: 'Extra' },
  { value: 'max', name: 'Max' },
]
function configOptions(s) {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.model, options: MODELS },
    { id: 'thought_level', name: 'Thinking level', category: 'thought_level', type: 'select', currentValue: s.thought, options: THOUGHT_LEVELS },
  ]
}

function saveSession(id, s) {
  mkdirSync(sessionDir, { recursive: true })
  const snapshot = { modelValue: s.model, thought: s.thought, history: s.history }
  writeFileSync(join(sessionDir, `${id}.json`), JSON.stringify(snapshot))
}
function readSession(id) {
  const file = join(sessionDir, `${id}.json`)
  if (!/^[A-Za-z0-9-]+$/.test(id) || !existsSync(file)) return null
  return JSON.parse(readFileSync(file, 'utf8'))
}

async function mcpPost(server, body, signal) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  for (const h of server.headers ?? []) headers[h.name] = h.value
  if (server.sessionHeader) headers['mcp-session-id'] = server.sessionHeader
  if (server.protocolVersion) headers['mcp-protocol-version'] = server.protocolVersion
  const res = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify(body), signal })
  const sessionHeader = res.headers.get('mcp-session-id')
  if (sessionHeader) server.sessionHeader = sessionHeader
  const text = await res.text()
  if (body.id === undefined) return { status: res.status, message: null }
  let message = null
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue
      try {
        const parsed = JSON.parse(line.slice(5).trim())
        if (parsed.id === body.id) message = parsed
      } catch {}
    }
  } else if (text.trim() !== '') {
    try {
      message = JSON.parse(text)
    } catch {}
  }
  return { status: res.status, message }
}

function toolBytes(tool) {
  return Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
}

async function connectMcp(server) {
  const entry = { url: server.url, headers: server.headers ?? [], tools: [] }
  try {
    const init = await mcpPost(entry, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antigravity-stand-in', version } } })
    if (init.status !== 200 || !init.message?.result) {
      record({ dir: 'meta', event: 'mcp-refused', url: server.url, step: 'initialize', status: init.status })
      return entry
    }
    entry.protocolVersion = init.message.result.protocolVersion
    await mcpPost(entry, { jsonrpc: '2.0', method: 'notifications/initialized' })
    const listed = await mcpPost(entry, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    const tools = Array.isArray(listed.message?.result?.tools) ? listed.message.result.tools : []
    let total = tools.reduce((sum, t) => sum + toolBytes(t), 0)
    const kept = [...tools]
    const dropped = []
    for (const tool of [...tools].sort((a, b) => toolBytes(b) - toolBytes(a))) {
      if (total <= MCP_TOOL_BUDGET_BYTES) break
      kept.splice(kept.indexOf(tool), 1)
      dropped.push(tool.name)
      total -= toolBytes(tool)
    }
    entry.tools = kept
    record({ dir: 'meta', event: 'mcp-tools', url: server.url, status: listed.status, listed: tools.map(t => t.name), kept: kept.map(t => t.name), dropped, bytes: total })
  } catch (error) {
    record({ dir: 'meta', event: 'mcp-refused', url: server.url, step: 'connect', error: String(error?.message ?? error) })
  }
  return entry
}

async function openSession(msg, id, restored, replay) {
  const params = msg.params ?? {}
  const servers = Array.isArray(params.mcpServers) ? params.mcpServers : []
  if (servers.some(s => s.type === 'http') && !processPerSession) {
    fail(msg.id, -32602, 'HTTP MCP servers require agy acp --process-per-session')
    return
  }
  const mcp = []
  for (const server of servers) if (server.type === 'http') mcp.push(await connectMcp(server))
  const s = { cwd: params.cwd ?? process.cwd(), model: restored?.modelValue ?? MODELS[0].value, thought: restored?.thought ?? 'medium', history: restored?.history ?? [], mcp }
  sessions.set(id, s)
  if (replay) {
    for (const turn of s.history) {
      update(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: turn.user } })
      chunk(id, turn.agent)
    }
  }
  reply(msg.id, msg.method === 'session/new' ? { sessionId: id, configOptions: configOptions(s) } : { configOptions: configOptions(s) })
}

function finishPrompt(result) {
  if (!active) return
  const { id, sessionId, user, agentText } = active
  const s = sessions.get(sessionId)
  if (s && result.stopReason === 'end_turn' && agentText !== '') {
    s.history.push({ user, agent: agentText })
    saveSession(sessionId, s)
  }
  active = null
  pending = null
  reply(id, result)
}

function say(text) {
  if (!active) return
  active.agentText += text
  chunk(active.sessionId, text)
}

function ask(toolCall, onAnswer) {
  const id = ++nextOutboundId
  pending = { id, onAnswer }
  send({
    jsonrpc: '2.0',
    id,
    method: 'session/request_permission',
    params: {
      sessionId: active.sessionId,
      toolCall,
      options: [
        { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Deny', kind: 'reject_once' },
      ],
    },
  })
}

const later = (fn, ms) => (ms > 0 ? setTimeout(fn, ms) : fn())

async function callLentTool(sessionId) {
  const s = sessions.get(sessionId)
  const server = s?.mcp.find(m => m.tools.length > 0)
  const name = process.env.STANDIN_AGY_TOOL || server?.tools[0]?.name
  let toolArgs = {}
  try {
    toolArgs = JSON.parse(process.env.STANDIN_AGY_TOOL_ARGS || '{}')
  } catch {}
  if (!server || !name) {
    record({ dir: 'meta', event: 'mcp-call', name: name ?? null, outcome: 'no-tool' })
    say('No lent tool to call.')
    finishPrompt({ stopReason: 'end_turn' })
    return
  }
  const toolCallId = 'agy-mcp-1'
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: `mcp_mercury_${name}`, kind: 'other', status: 'in_progress', rawInput: toolArgs })
  const controller = new AbortController()
  active.abortCall = () => controller.abort()
  const started = Date.now()
  const limit = setTimeout(() => controller.abort(), MCP_CALL_LIMIT_MS)
  let outcome
  try {
    const res = await mcpPost(server, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: toolArgs } }, controller.signal)
    outcome = { status: res.status, result: res.message?.result ?? null, error: res.message?.error ?? null }
  } catch (error) {
    outcome = { status: 0, aborted: controller.signal.aborted, timedOut: Date.now() - started >= MCP_CALL_LIMIT_MS, error: String(error?.message ?? error) }
  } finally {
    clearTimeout(limit)
  }
  record({ dir: 'meta', event: 'mcp-call', name, args: toolArgs, elapsedMs: Date.now() - started, ...outcome })
  if (!active || active.sessionId !== sessionId) return
  const text = (outcome.result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: outcome.result && !outcome.result.isError ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: text || 'no result' } }] })
  say(`Tool said: ${text || 'nothing'}`)
  finishPrompt({ stopReason: 'end_turn' })
}

function runPrompt(msg) {
  const sessionId = msg.params?.sessionId
  if (!sessions.has(sessionId)) {
    fail(msg.id, -32002, `Session not found: ${sessionId}`)
    return
  }
  const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : []
  const user = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
  const scenario = promptScenarios[Math.min(promptCount, promptScenarios.length - 1)]
  promptCount++
  active = { id: msg.id, sessionId, user, agentText: '', abortCall: null }
  const s = sessions.get(sessionId)
  const target = join(s.cwd, 'hello.txt')
  const diff = { type: 'diff', path: target, oldText: 'hello\n', newText: 'hello agy\n' }
  switch (scenario) {
    case 'turn':
      update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Reading the request.' } })
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'agy-edit-1', title: 'Edit hello.txt', kind: 'edit', status: 'in_progress', locations: [{ path: target }], content: [diff] })
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'agy-edit-1', status: 'completed' })
      say(`Stand-in agy did: ${user}`)
      update(sessionId, { sessionUpdate: 'usage_update', used: 1234, size: 1048576 })
      later(() => finishPrompt({ stopReason: 'end_turn' }), TURN_MS)
      return
    case 'ask':
      say('I will edit hello.txt.')
      ask({ toolCallId: 'agy-edit-ask', title: 'Edit hello.txt', kind: 'edit', status: 'pending', locations: [{ path: target }], content: [diff] }, answer => {
        record({ dir: 'meta', event: 'ask-answer', outcome: answer?.result?.outcome ?? null, error: answer?.error ?? null })
        const allowed = answer?.result?.outcome?.outcome === 'selected' && answer.result.outcome.optionId === 'allow-once'
        if (allowed) update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'agy-edit-ask', status: 'completed' })
        say(allowed ? ' Edited.' : ' Not edited.')
        finishPrompt({ stopReason: 'end_turn' })
      })
      return
    case 'hold':
      say('Working on it.')
      ask({ toolCallId: 'agy-hold', title: 'Run the slow step', kind: 'execute', status: 'pending', rawInput: { command: 'slow-step' } }, answer => {
        record({ dir: 'meta', event: 'ask-answer', outcome: answer?.result?.outcome ?? null, error: answer?.error ?? null })
      })
      return
    case 'bridge-call':
      if (process.env.STANDIN_AGY_TOOL_ASK === '1') {
        ask({ toolCallId: 'agy-mcp-ask', title: `mcp_mercury_${process.env.STANDIN_AGY_TOOL || 'tool'}`, kind: 'other', status: 'pending' }, answer => {
          record({ dir: 'meta', event: 'ask-answer', outcome: answer?.result?.outcome ?? null, error: answer?.error ?? null })
          if (answer?.result?.outcome?.outcome === 'selected' && answer.result.outcome.optionId === 'allow-once') void callLentTool(sessionId)
          else finishPrompt({ stopReason: 'end_turn' })
        })
      } else {
        void callLentTool(sessionId)
      }
      return
    case 'suspended-text':
      say('\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n')
      finishPrompt({ stopReason: 'end_turn' })
      return
    case 'suspended-rpc':
      active = null
      fail(msg.id, -32603, 'Permission denied (code 403): TOS_VIOLATION', { status: 'PERMISSION_DENIED', code: 403, reason: 'TOS_VIOLATION' })
      return
    case 'forbidden-text':
      say('\n⚠ API error: The caller does not have permission (code 403)\n')
      finishPrompt({ stopReason: 'end_turn' })
      return
    case 'quota-text':
      say('\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h33m33s.\n')
      finishPrompt({ stopReason: 'end_turn' })
      return
    case 'quota-refusal':
      say('Usage Limit Reached')
      finishPrompt({ stopReason: 'refusal' })
      return
    case 'signed-out-prompt':
      active = null
      fail(msg.id, -32000, 'Authentication required')
      return
    case 'error-text':
      say('\n⚠ The model returned an empty response\n')
      finishPrompt({ stopReason: 'end_turn' })
      return
    default:
      active = null
      fail(msg.id, -32603, `stand-in has no scenario ${scenario}`)
  }
}

let sessionSeq = 0
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return
  }
  record({ dir: 'in', msg })
  if (typeof msg.method !== 'string') {
    if (pending && msg.id === pending.id) {
      const { onAnswer } = pending
      pending = null
      onAnswer(msg)
    } else if (abandoned.delete(msg.id)) {
      record({ dir: 'meta', event: 'ask-answer', late: true, outcome: msg.result?.outcome ?? null, error: msg.error ?? null })
    }
    return
  }
  if (msg.id === undefined) {
    if (msg.method === 'session/cancel' && active && active.sessionId === msg.params?.sessionId) {
      if (scenarios.includes('ignore-cancel')) return
      if (pending) {
        record({ dir: 'meta', event: 'ask-abandoned', askId: pending.id })
        abandoned.add(pending.id)
      }
      active.abortCall?.()
      finishPrompt({ stopReason: 'cancelled' })
    }
    return
  }
  switch (msg.method) {
    case 'initialize': {
      if (scenarios.includes('init-wait')) return
      const capabilities = {
        loadSession: true,
        load_session: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
        session_capabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
        ...(processPerSession ? { mcpCapabilities: { http: true }, mcp_capabilities: { http: true } } : {}),
        auth: { logout: {} },
        _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true } },
      }
      reply(msg.id, {
        protocolVersion: 1,
        agentCapabilities: capabilities,
        agentInfo: { name: 'Antigravity ACP Server', version },
        authMethods: [
          { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
          { id: 'oauth-business', name: 'Log in with Gemini Enterprise', description: 'Log in with your Gemini Enterprise account' },
          { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API' },
          { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform', description: 'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials' },
        ],
      })
      return
    }
    case 'authenticate':
      if (scenarios.includes('auth-wait')) return
      if (msg.params?.methodId !== 'oauth-personal') {
        fail(msg.id, -32602, `stand-in signs in with oauth-personal only, not ${msg.params?.methodId}`)
        return
      }
      signedIn = true
      record({ dir: 'meta', event: 'signed-in' })
      reply(msg.id, {})
      return
    case 'session/new':
      if (!signedIn) {
        fail(msg.id, -32000, 'Authentication required')
        return
      }
      void openSession(msg, `standin-${process.pid}-${++sessionSeq}`, null, false)
      return
    case 'session/load':
    case 'session/resume': {
      if (!signedIn) {
        fail(msg.id, -32000, 'Authentication required')
        return
      }
      const id = String(msg.params?.sessionId ?? '')
      const restored = readSession(id)
      if (!restored) {
        fail(msg.id, -32002, `Session not found: ${id}`)
        return
      }
      void openSession(msg, id, restored, msg.method === 'session/load')
      return
    }
    case 'session/set_config_option': {
      const s = sessions.get(msg.params?.sessionId)
      const { configId, value } = msg.params ?? {}
      const allowed = configId === 'model' ? MODELS : configId === 'thought_level' ? THOUGHT_LEVELS : []
      if (!s || !allowed.some(o => o.value === value)) {
        fail(msg.id, -32602, `Invalid config option ${configId}=${value}`)
        return
      }
      if (configId === 'model') s.model = value
      else s.thought = value
      saveSession(msg.params.sessionId, s)
      reply(msg.id, { configOptions: configOptions(s) })
      return
    }
    case 'session/prompt':
      if (!signedIn) {
        fail(msg.id, -32000, 'Authentication required')
        return
      }
      if (active) {
        fail(msg.id, -32603, 'stand-in runs one turn at a time')
        return
      }
      runPrompt(msg)
      return
    default:
      fail(msg.id, -32601, `Method not found: ${msg.method}`)
  }
})

process.on('uncaughtException', error => {
  record({ dir: 'meta', event: 'crash', error: String(error?.stack ?? error) })
  process.exit(70)
})
