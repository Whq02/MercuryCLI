#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, toolResultOf } from '../crew/crew-world.ts'
import { isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'

const CARRIED = 'ContextLeft'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const HOLD_MS = 45_000
const TOOL_SEARCH_BETA = 'advanced-tool-use-2025-11-20'
const WHERE = 'a tool loaded before a fold reaches the request after it by that request\'s own form, whatever the fold judged: planToolPayload in src/models/roads/toolEconomy.ts lists every tool a compact boundary carried in full on the text form, readmitAcrossFold beside it names the carried tools by a tool_reference on the block form, and toolToAPISchema in src/engine/messages/apiSystemAndToolSchema.ts sends a recorded definition\'s defer_loading only on a request that defers the tool'

type Tool = { name?: string; defer_loading?: boolean }
type Body = { tools?: Tool[]; messages?: Array<{ role: string; content: unknown }> }
type World = Awaited<ReturnType<typeof makeWorld>>

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const turn = (name: string, input: Record<string, unknown>, id: string): ScriptedTurn => ({ kind: 'tool_use', name, input, id, thinking: `fixture reasoning ${id}`, model: LEAD_MODEL })
const blockForm = (body: Body): boolean => (body.tools ?? []).some(tool => tool.defer_loading === true)
const listedInFull = (body: Body, name: string): boolean => (body.tools ?? []).some(tool => tool.name === name && tool.defer_loading !== true)
const deferred = (body: Body, name: string): boolean => (body.tools ?? []).some(tool => tool.name === name && tool.defer_loading === true)
const sentWithBeta = (beta: string): boolean => beta.split(',').some(value => value.trim() === TOOL_SEARCH_BETA)
const references = (body: Body): string[] =>
  (body.messages ?? [])
    .flatMap(row => (Array.isArray(row.content) ? (row.content as Array<{ type?: string; content?: unknown }>) : []))
    .flatMap(block => (block.type === 'tool_result' && Array.isArray(block.content) ? (block.content as Array<{ type?: string; tool_name?: string }>) : []))
    .filter(item => item.type === 'tool_reference')
    .map(item => String(item.tool_name))

function holdAfterFold(world: World): { started: string; go: string } {
  const started = join(world.dir, 'fold-hook-started')
  const go = join(world.dir, 'fold-hook-go')
  const settingsPath = join(world.config, 'settings.json')
  const settings = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>) : {}
  const hook = { name: 'hold the fold', run: `touch '${started}'; while [ ! -f '${go}' ]; do sleep 0.1; done`, timeout: 120 }
  writeFileSync(settingsPath, JSON.stringify({ ...settings, events: { hooks: { 'compaction.after': [hook] } } }))
  return { started, go }
}

function foldReceipts(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return foldReceipts(path)
    return entry.name.endsWith('.jsonl') ? [...readFileSync(path, 'utf8').matchAll(/"cacheEpoch":\{"version":1,"state":"(\w+)"/g)].map(match => match[1]!) : []
  })
}

async function crossFold(label: string, verdictAgeMs: number | null, expireBeforeNext: boolean, foldTurn: 'first' | 'second' = 'first'): Promise<{ world: World; main: Body[]; betas: string[]; heldUntilExpiry: boolean }> {
  const world = await makeWorld(label, [
    turn('ToolSearch', { query: `select:${CARRIED}` }, 'discover'),
    turn(CARRIED, {}, 'before-fold-call'),
    ...(foldTurn === 'second' ? [{ kind: 'text', text: 'TURN-1-DONE', thinking: 'fixture reasoning turn 1', model: LEAD_MODEL } satisfies ScriptedTurn] : []),
    { ...turn('Read', { file_path: 'note.txt' }, 'read-note'), usage: { input_tokens: 150_000 } },
    { kind: 'text', text: 'Where Work Stands: Summary: ContextLeft was loaded and called.', model: LEAD_MODEL, whenBody: 'Produce the summary now.' },
    turn(CARRIED, {}, 'after-fold-call'),
    { kind: 'text', text: 'FOLD-DONE', thinking: 'fixture reasoning done', model: LEAD_MODEL },
  ])
  writeFileSync(join(world.project, 'note.txt'), 'synthetic note\n')
  const verdictAt = Date.now() - (verdictAgeMs ?? 0)
  if (verdictAgeMs !== null) {
    writeFileSync(join(world.config, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [new URL(world.fixture.url).host]: { verdict: 'block', evidence: 'a probe this test records', status: 200, probedAt: new Date(verdictAt).toISOString() } } }))
  }
  const { started, go } = holdAfterFold(world)
  Object.assign(world.env, { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_THINKING_BINDING: 'drop_block', MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7', MERCURY_COMPACT_KEEP_TAIL: '0', TMPDIR: process.env.TMPDIR })
  const session = bootLead(world, ['--sovereign'], ['ToolSearch', 'Read', CARRIED])
  let heldUntilExpiry = false
  try {
    if (foldTurn === 'second') {
      session.submit(`Load ${CARRIED} and call it.`)
      await session.waitFor('the first turn finished', () => session.stdout().includes('TURN-1-DONE'), 90_000)
      session.submit(`Read the synthetic note, then call ${CARRIED} again.`)
    } else {
      session.submit(`Load ${CARRIED}, call it, read the synthetic note, then call ${CARRIED} again.`)
    }
    await session.waitFor('the fold reached its after hook', () => existsSync(started), 90_000)
    const foldAt = statSync(started).mtimeMs
    const expiry = verdictAt + WEEK_MS
    heldUntilExpiry = verdictAgeMs !== null && foldAt < expiry
    const releaseAt = expireBeforeNext ? expiry + 1_000 : Date.now()
    await new Promise(wake => setTimeout(wake, Math.max(0, releaseAt - Date.now())))
    writeFileSync(go, '')
    await session.waitFor('the turn after the fold finished', () => session.stdout().includes('FOLD-DONE'), 90_000)
    check(`${label}: the run ends`, (await session.end()) === 0, session.stderr().slice(-400))
  } finally {
    await session.terminate()
  }
  const requests = world.fixture.messageRequests().filter(request => !isHandoffRequest(request) && !request.raw.includes('Produce the summary now.'))
  return { world, main: requests.map(request => request.body as Body), betas: requests.map(request => request.headers['anthropic-beta'] ?? ''), heldUntilExpiry }
}

console.log('\na relay whose recorded block form expires between the fold and the next request')
{
  const { world, main, heldUntilExpiry } = await crossFold('fold-form-moves', WEEK_MS - HOLD_MS, true)
  try {
    const [first, , beforeFold, afterFold] = main
    check('the requests before the fold are on the block form and name the tool by a tool_reference', first !== undefined && blockForm(first) && beforeFold !== undefined && references(beforeFold).includes(CARRIED), JSON.stringify(main.map(blockForm)))
    check('the fold landed while the block form was still recorded', heldUntilExpiry, 'the fold came after the recorded form had expired, so this leg proves nothing; raise HOLD_MS')
    check('the request after the fold is on the text form', afterFold !== undefined && !blockForm(afterFold), JSON.stringify(main.map(blockForm)))
    check(`the request after the fold lists ${CARRIED} in full and writes no tool_reference record`, afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\nthe same, the fold landing in the second turn: the bound-prefix record the first turn wrote is among the messages the fold reads, so the fold carries the roster with the tool still deferred, where a fold inside the first turn finds no record and carries nothing')
{
  const { world, main, betas, heldUntilExpiry } = await crossFold('fold-form-moves-later-turn', WEEK_MS - HOLD_MS, true, 'second')
  try {
    const [first, , , beforeFold, afterFold] = main
    const receipts = foldReceipts(join(world.config, 'projects'))
    check('the requests before the fold are on the block form and name the tool by a tool_reference', first !== undefined && blockForm(first) && beforeFold !== undefined && blockForm(beforeFold) && references(beforeFold).includes(CARRIED), JSON.stringify(main.map(blockForm)))
    check('the fold landed while the block form was still recorded', heldUntilExpiry, 'the fold came after the recorded form had expired, so this leg proves nothing; raise HOLD_MS')
    check('the fold carried the roster the first turn recorded (its cache epoch says preserved)', receipts.length > 0 && receipts.every(state => state === 'preserved'), `${JSON.stringify(receipts)}: the fold carried no recorded roster, so this leg drives nothing the first leg does not`)
    check('the request after the fold is on the text form, without the advanced-tool-use beta', afterFold !== undefined && !sentWithBeta(betas[4]!), JSON.stringify(betas))
    check(`the request after the fold lists ${CARRIED} in full and writes no tool_reference record`, afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), defer_loading: afterFold?.tools?.find(tool => tool.name === CARRIED)?.defer_loading ?? null, references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\na relay never probed: the text form throughout')
{
  const { world, main } = await crossFold('fold-text-form', null, false)
  try {
    const afterFold = main[3]
    check('every request is on the text form', main.length >= 4 && main.every(body => !blockForm(body)), JSON.stringify(main.map(blockForm)))
    check(`the request after the fold lists ${CARRIED} in full and writes no tool_reference record`, afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\na relay recorded on the block form throughout')
{
  const { world, main } = await crossFold('fold-block-form', 0, false)
  try {
    const [, , beforeFold, afterFold] = main
    check('every request is on the block form', main.length >= 4 && main.every(blockForm), JSON.stringify(main.map(blockForm)))
    check(`the request after the fold keeps the tools byte for byte, ${CARRIED} still deferred and named by a tool_reference`, beforeFold !== undefined && afterFold !== undefined && JSON.stringify(afterFold.tools) === JSON.stringify(beforeFold.tools) && deferred(afterFold, CARRIED) && references(afterFold).includes(CARRIED), JSON.stringify({ sameTools: JSON.stringify(afterFold?.tools) === JSON.stringify(beforeFold?.tools), references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log(`\nprove-slow-loaded-tool-crosses-fold: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
