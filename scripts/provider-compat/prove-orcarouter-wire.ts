#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtRun } from '../lib/builtProduct.ts'
import { answerOf, frameLines, lastOutcome } from '../lib/rows.ts'

const WHERE = 'the OrcaRouter request headers are set by extraHeaders in src/models/roads/orcarouter/orcarouterCallModel.ts and the body key by buildOrcarouterExtras beside it; rebuild with bun run build.ts after a change'
const DOCUMENTED = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'orcarouter-documented.json'), 'utf8')) as { catalogue: unknown; usage: Record<string, unknown> }
const LOWER_SESSION_HEADERS = ['x-conversation-id', 'session-id', 'thread-id', 'x-codex-parent-thread-id', 'x-session-id']

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

type Seen = { headers: Record<string, string>; body: { model?: string; prompt_cache_key?: unknown; messages?: Array<{ role?: string }> } }
const seen: Seen[] = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })

const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const path = new URL(req.url).pathname
  if (req.method !== 'POST') return path === '/v1/models' ? Response.json(DOCUMENTED.catalogue) : Response.json({}, { status: 404 })
  const body = await req.json() as Seen['body']
  seen.push({ headers: Object.fromEntries(req.headers.entries()), body })
  const toolTurn = body.model === 'anthropic/claude-sonnet-4.6' && !body.messages?.some(message => message.role === 'tool')
  const delta = toolTurn ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-glob', type: 'function', function: { name: 'Glob', arguments: '{"pattern":"*"}' } }] } : { role: 'assistant', content: `ANSWERED ${body.model}` }
  return sse([{ id: 'chat', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }, { id: 'chat', choices: [{ index: 0, delta: {}, finish_reason: toolTurn ? 'tool_calls' : 'stop' }], usage: DOCUMENTED.usage }])
} })

const ask = (model: string, words: string) => builtRun(['run', '--model', model, '--allowed-tools', 'Glob', '--format', 'rows', words], {
  env: { ORCAROUTER_API_KEY: 'proof-key-orcarouter-not-real', MERCURY_ORCAROUTER_API_BASE: `http://127.0.0.1:${server.port}/v1` },
  timeoutMs: 60_000,
})

try {
  const [named, auto] = await Promise.all([ask('orcarouter/anthropic/claude-sonnet-4.6', 'ORCA-NAMED-ASK'), ask('orcarouter/orcarouter/auto', 'ORCA-AUTO-ASK')])
  check('both runs settle with the stand-in\'s answer', answerOf(lastOutcome(frameLines(named.stdout))).includes('ANSWERED anthropic/claude-sonnet-4.6') && answerOf(lastOutcome(frameLines(auto.stdout))).includes('ANSWERED orcarouter/auto'), `exits ${String(named.status)}/${String(auto.status)} ${named.stderr.slice(-300)} ${auto.stderr.slice(-300)}`)
  const conversation = seen.filter(row => row.body.model === 'anthropic/claude-sonnet-4.6')
  const other = seen.filter(row => row.body.model === 'orcarouter/auto')
  const ids = (rows: Seen[]): string[] => rows.map(row => row.headers['x-orcarouter-session-id'] ?? '(absent)')

  console.log('\n── X-OrcaRouter-Session-Id: one conversation, one session ──')
  check('the two requests of one conversation both carry X-OrcaRouter-Session-Id, the same value', conversation.length === 2 && new Set(ids(conversation)).size === 1 && ids(conversation)[0] !== '(absent)', `headers ${JSON.stringify(ids(conversation))}`)
  check('another conversation carries its own value', other.length === 1 && ids(other)[0] !== '(absent)' && ids(other)[0] !== ids(conversation)[0], `named ${ids(conversation)[0]}, auto ${ids(other)[0]}`)
  check('the header is the opaque key the body already sends as prompt_cache_key, never a second identifier', seen.every(row => row.headers['x-orcarouter-session-id'] === row.body.prompt_cache_key), JSON.stringify(seen.map(row => [row.headers['x-orcarouter-session-id'], row.body.prompt_cache_key])))
  check('it fits the Sessions run key: at most 64 characters of a-z 0-9 - _ . :', seen.every(row => /^[a-z0-9\-_.:]{1,64}$/.test(row.headers['x-orcarouter-session-id'] ?? '')), JSON.stringify(ids(seen)))
  check('no lower-priority session header is sent beside it', seen.every(row => LOWER_SESSION_HEADERS.every(name => row.headers[name] === undefined)), JSON.stringify(seen.map(row => LOWER_SESSION_HEADERS.filter(name => row.headers[name] !== undefined))))
  check('the cost opt-in still rides every request', seen.every(row => row.headers['x-orcarouter-include-cost'] === 'true'), JSON.stringify(seen.map(row => row.headers['x-orcarouter-include-cost'])))
} catch (error) {
  check('both runs ended', false, String(error))
} finally {
  server.stop(true)
}
console.log(failures ? `\nFAIL orcarouter-wire: ${failures} failed` : '\nPASS orcarouter-wire')
process.exit(failures ? 1 : 0)
