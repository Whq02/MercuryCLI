#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configure, prepare, turn } from './compatWarmthFixture.ts'

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const KEY = 'refusal-proof-key-0001-not-a-real-key'
const PASS = 'refusal-proof-team-pass-0002'
const AT = 'withoutSentSecrets in src/models/roads/openaicompat/compatRefusalText.ts cleans a refused answer of what its request carried, and compatCallModel in src/models/roads/openaicompat/compatCallModel.ts wraps every endpoint\'s fetch with it'
const api = await prepare()
const asked: { path: string; carried: boolean }[] = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (path.endsWith('/models')) return Response.json({ data: [{ id: 'echo-chat' }] })
    await request.text()
    if (path.startsWith('/limit/')) return Response.json({ error: { message: 'The API key limit was exceeded for this key.', type: 'insufficient_quota' } }, { status: 401 })
    asked.push({ path, carried: request.headers.get('authorization') === `Bearer ${KEY}` && request.headers.get('x-team-pass') === PASS })
    const repeated = [...request.headers].map(([name, value]) => `${name}: ${value}`).join('; ')
    return Response.json({ error: { message: `the endpoint repeats what it was sent: ${repeated}`, type: 'invalid_request_error', code: 'bad_request' } }, { status: 400 })
  },
})
const base = `http://127.0.0.1:${server.port}`
const said = (rows: { message?: { content?: { type: string; text?: string }[] } }[]): string => rows.flatMap(row => row.message?.content ?? []).flatMap(block => (block.type === 'text' && block.text ? [block.text] : [])).join(' ')
const filesHolding = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return filesHolding(path)
    if (!entry.isFile() || path === join(proofHome, 'settings.json')) return []
    const text = readFileSync(path, 'latin1')
    return text.includes(KEY) || text.includes(PASS) ? [path] : []
  })

try {
  await configure(api, {
    chat: { baseUrl: `${base}/chat/v1`, label: 'Echo chat', models: ['echo-chat'], headers: { 'x-team-pass': PASS } },
    resp: { baseUrl: `${base}/resp/v1`, label: 'Echo responses', models: ['echo-chat'], dialect: 'responses', headers: { 'x-team-pass': PASS } },
    limit: { baseUrl: `${base}/limit/v1`, label: 'Echo limit', models: ['echo-chat'] },
  })
  process.env.MERCURY_COMPAT_CHAT_API_KEY = KEY
  process.env.MERCURY_COMPAT_RESP_API_KEY = KEY
  process.env.MERCURY_COMPAT_LIMIT_API_KEY = KEY
  for (const [name, route] of [['chat', '/chat/v1/chat/completions'], ['resp', '/resp/v1/responses']] as const) {
    console.log(`\nan endpoint on ${route} answers 400 and repeats the request's headers`)
    api.switchSession(randomUUID())
    const before = asked.length
    const rows = await turn(api, `compat/${name}/echo-chat`, [api.createUserMessage({ content: 'Say hello.' })], { owner: `refusal-${name}` })
    const words = said(rows)
    const sent = asked.slice(before)
    check('the request went out with the key and the endpoint\'s own header, and its refusal came back', sent.length > 0 && sent.every(each => each.path === route && each.carried) && words.includes('the endpoint repeats what it was sent'), `${sent.length} requests · ${words.replaceAll(KEY, '<the key>').replaceAll(PASS, '<the header>')}`)
    check('the words shown hold neither the key nor the header\'s value, and say where each stood', !words.includes(KEY) && !words.includes(PASS) && words.includes('authorization: Bearer [redacted]') && words.includes('x-team-pass: [redacted]'), `${words.replaceAll(KEY, '<the key>').replaceAll(PASS, '<the header>')} — ${AT}`)
    const holding = filesHolding(proofHome)
    const captured = / \(request captured: ([^)]+)\)/.exec(words)?.[1]
    check(name === 'resp' ? 'the refused request is still captured, and neither the capture nor any other file under the home holds them' : 'no file under the home holds them', holding.length === 0 && (name !== 'resp' || (captured !== undefined && readFileSync(captured, 'utf8').includes('x-team-pass: [redacted]'))), `${holding.join(', ') || `captured ${String(captured)}`} — ${AT}`)
  }
  console.log("\nan endpoint with a name answers 401 for a key at its limit")
  api.switchSession(randomUUID())
  const wall = said(await turn(api, 'compat/limit/echo-chat', [api.createUserMessage({ content: 'Say hello.' })], { owner: 'refusal-limit' }))
  check("the turn ends on the endpoint's own name and its /logins door, not the unnamed endpoint's variable", wall.includes('Echo limit key limit reached — switch providers (/model) or connect another key (/logins compat/limit)') && !wall.includes('Custom endpoint') && !wall.includes('MERCURY_COMPAT_API_KEY'), `${wall} — the wall branch of src/models/roads/openaicompat/compatChatCallModel.ts hands credentialWallLine (src/models/roads/credentialWall.ts) the label and the reconnectDoor compatCallModel.ts gives a named endpoint`)
} finally {
  delete process.env.MERCURY_COMPAT_CHAT_API_KEY
  delete process.env.MERCURY_COMPAT_RESP_API_KEY
  delete process.env.MERCURY_COMPAT_LIMIT_API_KEY
  server.stop(true)
}

console.log(failures === 0 ? `\nCOMPAT REFUSAL TEXT GREEN — a refused answer is shown and kept without what its request carried, and a refused key names its own endpoint (${passes} checks)` : `\nCOMPAT REFUSAL TEXT RED — ${failures} failing of ${passes + failures}`)
process.exit(failures === 0 ? 0 : 1)
