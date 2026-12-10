#!/usr/bin/env bun
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, toolResultOf } from '../crew/crew-world.ts'
import { isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'

const CARRIED = 'ContextLeft'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const HOLD_MS = 45_000
const TOOL_SEARCH_BETA = 'advanced-tool-use-2025-11-20'
const WHERE = 'a tool loaded on the block form reaches a later request on the text form in full: toolToAPISchema in src/engine/messages/apiSystemAndToolSchema.ts sends a recorded definition\'s defer_loading only on a request that defers the tool'

type Tool = { name?: string; defer_loading?: boolean }
type Body = { tools?: Tool[]; messages?: Array<{ role: string; content: unknown }> }

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const turn = (name: string, input: Record<string, unknown>, id: string): ScriptedTurn => ({ kind: 'tool_use', name, input, id, thinking: `fixture reasoning ${id}`, model: LEAD_MODEL })
const blockForm = (body: Body): boolean => (body.tools ?? []).some(tool => tool.defer_loading === true)
const sentWithBeta = (beta: string): boolean => beta.split(',').some(value => value.trim() === TOOL_SEARCH_BETA)
const references = (body: Body): string[] =>
  (body.messages ?? [])
    .flatMap(row => (Array.isArray(row.content) ? (row.content as Array<{ type?: string; content?: unknown }>) : []))
    .flatMap(block => (block.type === 'tool_result' && Array.isArray(block.content) ? (block.content as Array<{ type?: string; tool_name?: string }>) : []))
    .filter(item => item.type === 'tool_reference')
    .map(item => String(item.tool_name))

console.log('\na relay whose recorded block form expires mid-conversation, between a call of the loaded tool and the next request')
const world = await makeWorld('form-change-mid-conversation', [
  turn('ToolSearch', { query: `select:${CARRIED}` }, 'discover'),
  turn(CARRIED, {}, 'before-expiry-call'),
  turn(CARRIED, {}, 'after-expiry-call'),
  { kind: 'text', text: 'EXPIRY-DONE', thinking: 'fixture reasoning done', model: LEAD_MODEL },
])
try {
  const verdictAt = Date.now() - (WEEK_MS - HOLD_MS)
  writeFileSync(join(world.config, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [new URL(world.fixture.url).host]: { verdict: 'block', evidence: 'a probe this test records', status: 200, probedAt: new Date(verdictAt).toISOString() } } }))
  const started = join(world.dir, 'call-hook-started')
  const go = join(world.dir, 'call-hook-go')
  const settingsPath = join(world.config, 'settings.json')
  const settings = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>) : {}
  const hook = { name: 'hold the call', match: CARRIED, run: `touch '${started}'; while [ ! -f '${go}' ]; do sleep 0.1; done`, timeout: 120 }
  writeFileSync(settingsPath, JSON.stringify({ ...settings, events: { hooks: { 'tool.after': [hook] } } }))
  Object.assign(world.env, { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_THINKING_BINDING: 'drop_block', TMPDIR: process.env.TMPDIR })
  const session = bootLead(world, ['--sovereign'], ['ToolSearch', CARRIED])
  let heldUntilExpiry = false
  try {
    session.submit(`Load ${CARRIED}, call it, then call it again.`)
    await session.waitFor(`the first ${CARRIED} call reached its after hook`, () => existsSync(started), 90_000)
    const expiry = verdictAt + WEEK_MS
    heldUntilExpiry = statSync(started).mtimeMs < expiry
    await new Promise(wake => setTimeout(wake, Math.max(0, expiry + 1_000 - Date.now())))
    writeFileSync(go, '')
    await session.waitFor('the turn after the expiry finished', () => session.stdout().includes('EXPIRY-DONE'), 90_000)
    check('the run ends', (await session.end()) === 0, session.stderr().slice(-400))
  } finally {
    await session.terminate()
  }
  const requests = world.fixture.messageRequests().filter(request => !isHandoffRequest(request))
  const bodies = requests.map(request => request.body as Body)
  const betas = requests.map(request => request.headers['anthropic-beta'] ?? '')
  const [first, beforeExpiry, afterExpiry] = bodies
  const carried = afterExpiry?.tools?.find(tool => tool.name === CARRIED)
  check('the requests before the expiry are on the block form, with the advanced-tool-use beta, and the second names the tool by a tool_reference', first !== undefined && beforeExpiry !== undefined && blockForm(first) && blockForm(beforeExpiry) && sentWithBeta(betas[0]!) && sentWithBeta(betas[1]!) && references(beforeExpiry).includes(CARRIED), JSON.stringify({ blockForm: bodies.map(blockForm), betas }))
  check(`the first ${CARRIED} call ended while the block form was still recorded`, heldUntilExpiry, 'the call ended after the recorded form had expired, so this run proves nothing; raise HOLD_MS')
  check('the request after the expiry is on the text form, without the advanced-tool-use beta', afterExpiry !== undefined && !sentWithBeta(betas[2]!), JSON.stringify(betas))
  check(`the request after the expiry lists ${CARRIED} in full, without the defer_loading its recorded definition carries, and writes no tool_reference record`, carried !== undefined && carried.defer_loading === undefined && references(afterExpiry!).length === 0, JSON.stringify({ listed: carried !== undefined, defer_loading: carried?.defer_loading ?? null, references: afterExpiry === undefined ? null : references(afterExpiry) }))
  check(`${CARRIED} called after the expiry runs`, toolResultOf(world, 'after-expiry-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-expiry-call')))
} finally {
  await closeWorld(world)
}

console.log(`\nprove-slow-loaded-tool-crosses-form-change: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
