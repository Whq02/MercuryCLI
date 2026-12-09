#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, toolResultOf } from '../crew/crew-world.ts'
import { isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'

const CARRIED = 'ContextLeft'
const CREWMATE_MODEL = 'claude-sonnet-5-5'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const HOLD_MS = 45_000
const TOOL_SEARCH_BETA = 'advanced-tool-use-2025-11-20'
const WHERE = 'a first-turn or later-turn fold (including mercury run and crewmates) must carry its recorded bound_prefix into iter.messagesForRequest (readStream.ts -> modelReply.ts) so carryFoldPrefix preserves the recorded roster and cached prefix across the fold, planToolPayload / readmitAcrossFold carry loaded tools in each request\'s own form, and toolToAPISchema in src/engine/messages/apiSystemAndToolSchema.ts sends a recorded definition\'s defer_loading only on a request that defers the tool'

type Tool = { name?: string; defer_loading?: boolean }
type SystemBlock = { text?: string; cache_control?: unknown }
type Body = { model?: string; system?: SystemBlock[]; tools?: Tool[]; messages?: Array<{ role: string; content: unknown }> }
type World = Awaited<ReturnType<typeof makeWorld>>
type FoldReceipt = { state: string; loadedInFull?: string[] }

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const turn = (name: string, input: Record<string, unknown>, id: string, model = LEAD_MODEL): Extract<ScriptedTurn, { kind: 'tool_use' }> => ({
  kind: 'tool_use',
  name,
  input,
  id,
  thinking: `fixture reasoning ${id}`,
  model,
  ...(model !== LEAD_MODEL ? { whenModel: model } : {}),
})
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

function cachedPrefixDigest(body: Body | undefined): string | null {
  if (body === undefined) return null
  const system = Array.isArray(body.system) ? body.system : []
  let lastCached = -1
  for (let i = 0; i < system.length; i++) {
    if (system[i]?.cache_control !== undefined) lastCached = i
  }
  if (lastCached === -1) return null
  const stripCache = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stripCache)
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (k !== 'cache_control') out[k] = stripCache(v)
      }
      return out
    }
    return value
  }
  return createHash('sha256')
    .update(JSON.stringify(stripCache({ tools: body.tools ?? [], system: system.slice(0, lastCached + 1) })))
    .digest('hex')
    .slice(0, 16)
}

function foldReceipts(dir: string): FoldReceipt[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return foldReceipts(path)
    if (!entry.name.endsWith('.jsonl')) return []
    const out: FoldReceipt[] = []
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.includes('"cacheEpoch"')) continue
      const m = /"cacheEpoch":\{"version":1,"state":"(\w+)"/.exec(line)
      if (m) {
        const loaded = /"loadedInFull":(\[[^\]]*\])/.exec(line)
        out.push({ state: m[1]!, ...(loaded ? { loadedInFull: JSON.parse(loaded[1]!) as string[] } : {}) })
      }
    }
    return out
  })
}

function holdAfterFold(world: World): { started: string; go: string } {
  const started = join(world.dir, 'fold-hook-started')
  const go = join(world.dir, 'fold-hook-go')
  const settingsPath = join(world.config, 'settings.json')
  const settings = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>) : {}
  const hook = { name: 'hold the fold', run: `touch '${started}'; while [ ! -f '${go}' ]; do sleep 0.1; done`, timeout: 120 }
  writeFileSync(settingsPath, JSON.stringify({ ...settings, events: { hooks: { 'compaction.after': [hook] } } }))
  return { started, go }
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

console.log('\na relay whose recorded block form expires between a first-turn fold and the next request')
{
  const { world, main, betas, heldUntilExpiry } = await crossFold('fold-form-moves', WEEK_MS - HOLD_MS, true, 'first')
  try {
    const [first, , beforeFold, afterFold] = main
    const receipts = foldReceipts(join(world.config, 'projects'))
    check('the requests before the fold are on the block form and name the tool by a tool_reference', first !== undefined && blockForm(first) && beforeFold !== undefined && references(beforeFold).includes(CARRIED), JSON.stringify(main.map(blockForm)))
    check('the fold landed while the block form was still recorded', heldUntilExpiry, 'the fold came after the recorded form had expired, so this leg proves nothing; raise HOLD_MS')
    check('the first-turn fold carried the roster that turn recorded (its cache epoch says preserved)', receipts.length > 0 && receipts.every(r => r.state === 'preserved'), JSON.stringify(receipts))
    check('the request after the fold is on the text form, without the advanced-tool-use beta', afterFold !== undefined && !blockForm(afterFold) && !sentWithBeta(betas[3]!), JSON.stringify({ forms: main.map(blockForm), betas }))
    check(`the request after the fold lists ${CARRIED} in full and writes no tool_reference record`, afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), defer_loading: afterFold?.tools?.find(tool => tool.name === CARRIED)?.defer_loading ?? null, references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\nthe same, the fold landing in the second turn')
{
  const { world, main, betas, heldUntilExpiry } = await crossFold('fold-form-moves-later-turn', WEEK_MS - HOLD_MS, true, 'second')
  try {
    const [first, , , beforeFold, afterFold] = main
    const receipts = foldReceipts(join(world.config, 'projects'))
    check('the requests before the fold are on the block form and name the tool by a tool_reference', first !== undefined && blockForm(first) && beforeFold !== undefined && blockForm(beforeFold) && references(beforeFold).includes(CARRIED), JSON.stringify(main.map(blockForm)))
    check('the fold landed while the block form was still recorded', heldUntilExpiry, 'the fold came after the recorded form had expired, so this leg proves nothing; raise HOLD_MS')
    check('the fold carried the roster the first turn recorded (its cache epoch says preserved)', receipts.length > 0 && receipts.every(r => r.state === 'preserved'), JSON.stringify(receipts))
    check('the request after the fold is on the text form, without the advanced-tool-use beta', afterFold !== undefined && !sentWithBeta(betas[4]!), JSON.stringify(betas))
    check(`the request after the fold lists ${CARRIED} in full and writes no tool_reference record`, afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), defer_loading: afterFold?.tools?.find(tool => tool.name === CARRIED)?.defer_loading ?? null, references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\na relay never probed: the text form throughout (first-turn fold)')
{
  const { world, main } = await crossFold('fold-text-form', null, false)
  try {
    const [, , beforeFold, afterFold] = main
    const receipts = foldReceipts(join(world.config, 'projects'))
    const preDigest = cachedPrefixDigest(beforeFold)
    const postDigest = cachedPrefixDigest(afterFold)
    check('every request is on the text form', main.length >= 4 && main.every(body => !blockForm(body)), JSON.stringify(main.map(blockForm)))
    check('the first-turn fold carried the roster that turn recorded on text form (cacheEpoch state is preserved, not unavailable)', receipts.length > 0 && receipts.every(r => r.state === 'preserved'), JSON.stringify(receipts))
    check(`the request after the fold keeps tools and cached system prefix byte for byte, listing ${CARRIED} in full with no tool_reference record`, preDigest !== null && preDigest === postDigest && JSON.stringify(afterFold?.tools) === JSON.stringify(beforeFold?.tools) && afterFold !== undefined && listedInFull(afterFold, CARRIED) && references(afterFold).length === 0, JSON.stringify({ preDigest, postDigest, sameTools: JSON.stringify(afterFold?.tools) === JSON.stringify(beforeFold?.tools), listed: afterFold !== undefined && listedInFull(afterFold, CARRIED), references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\na relay recorded on the block form throughout (first-turn fold)')
{
  const { world, main } = await crossFold('fold-block-form', 0, false)
  try {
    const [, , beforeFold, afterFold] = main
    const receipts = foldReceipts(join(world.config, 'projects'))
    const preDigest = cachedPrefixDigest(beforeFold)
    const postDigest = cachedPrefixDigest(afterFold)
    check('every request is on the block form', main.length >= 4 && main.every(blockForm), JSON.stringify(main.map(blockForm)))
    check('the first-turn fold carried the roster that turn recorded (cacheEpoch state is preserved, not unavailable)', receipts.length > 0 && receipts.every(r => r.state === 'preserved'), JSON.stringify(receipts))
    check(`the request after the fold keeps tools and cached system prefix byte for byte, ${CARRIED} still deferred and named by a tool_reference`, preDigest !== null && preDigest === postDigest && JSON.stringify(afterFold?.tools) === JSON.stringify(beforeFold?.tools) && afterFold !== undefined && deferred(afterFold, CARRIED) && references(afterFold).includes(CARRIED), JSON.stringify({ preDigest, postDigest, sameTools: JSON.stringify(afterFold?.tools) === JSON.stringify(beforeFold?.tools), references: afterFold === undefined ? null : references(afterFold) }))
    check(`${CARRIED} called after the fold runs`, toolResultOf(world, 'after-fold-call')?.isError === false, JSON.stringify(toolResultOf(world, 'after-fold-call')))
  } finally {
    await closeWorld(world)
  }
}

console.log('\na crewmate (whose whole run is turn 1) folding on the block form')
{
  const world = await makeWorld('fold-crewmate-first-turn', [
    {
      kind: 'tool_use',
      name: 'Crewmate',
      id: 'spawn-worker',
      input: { name: 'folder', description: 'Crewmate that folds in turn 1', prompt: `Load ${CARRIED}, call it, read note.txt, then call ${CARRIED} again.`, model: CREWMATE_MODEL },
      thinking: 'fixture reasoning spawn',
      model: LEAD_MODEL,
      whenModel: LEAD_MODEL,
    },
    { kind: 'text', text: 'LEAD-CREWMATE-DONE', thinking: 'fixture reasoning lead done', model: LEAD_MODEL, whenModel: LEAD_MODEL },
    turn('ToolSearch', { query: `select:${CARRIED}` }, 'crew-discover', CREWMATE_MODEL),
    turn(CARRIED, {}, 'crew-before-fold', CREWMATE_MODEL),
    { ...turn('Read', { file_path: 'note.txt' }, 'crew-read-note', CREWMATE_MODEL), usage: { input_tokens: 150_000 } },
    { kind: 'text', text: 'Where Work Stands: Crewmate loaded ContextLeft and read note.txt.', stopReason: 'end_turn', model: CREWMATE_MODEL, whenModel: CREWMATE_MODEL, whenBody: 'Produce the summary now.' },
    turn(CARRIED, {}, 'crew-after-fold', CREWMATE_MODEL),
    { kind: 'text', text: 'CREWMATE-FOLD-DONE', thinking: 'fixture reasoning crew done', model: CREWMATE_MODEL, whenModel: CREWMATE_MODEL },
  ])
  writeFileSync(join(world.project, 'note.txt'), 'synthetic crewmate note\n')
  writeFileSync(join(world.config, 'tool-deferral-probe.json'), JSON.stringify({ version: 1, hosts: { [new URL(world.fixture.url).host]: { verdict: 'block', evidence: 'a probe this test records', status: 200, probedAt: new Date().toISOString() } } }))
  Object.assign(world.env, { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_THINKING_BINDING: 'drop_block', MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7', MERCURY_COMPACT_KEEP_TAIL: '0', TMPDIR: process.env.TMPDIR })
  const session = bootLead(world, ['--sovereign'], ['Crewmate', 'ToolSearch', 'Read', CARRIED])
  try {
    session.submit('Spawn the folder crewmate and wait for its result.')
    await session.waitFor('lead finished after crewmate folded', () => session.stdout().includes('LEAD-CREWMATE-DONE'), 90_000)
    check('fold-crewmate-first-turn: the run ends', (await session.end()) === 0, session.stderr().slice(-400))
    const crewRequests = world.fixture
      .messageRequests()
      .filter(request => !isHandoffRequest(request) && !request.raw.includes('Produce the summary now.') && (request.body as Body).model === CREWMATE_MODEL)
      .map(request => request.body as Body)
    const [, , crewBeforeFold, crewAfterFold] = crewRequests
    const receipts = foldReceipts(join(world.config, 'projects'))
    const preDigest = cachedPrefixDigest(crewBeforeFold)
    const postDigest = cachedPrefixDigest(crewAfterFold)
    check('crewmate: requests before and after fold are on the block form', crewRequests.length >= 4 && crewRequests.every(blockForm), JSON.stringify({ count: crewRequests.length, forms: crewRequests.map(blockForm) }))
    check('crewmate: first-turn fold carried the roster that turn recorded (cacheEpoch state is preserved, not unavailable)', receipts.length > 0 && receipts.every(r => r.state === 'preserved'), JSON.stringify(receipts))
    check(`crewmate: request after fold keeps tools and cached system prefix byte for byte, ${CARRIED} still deferred and named by a tool_reference`, preDigest !== null && preDigest === postDigest && JSON.stringify(crewAfterFold?.tools) === JSON.stringify(crewBeforeFold?.tools) && crewAfterFold !== undefined && deferred(crewAfterFold, CARRIED) && references(crewAfterFold).includes(CARRIED), JSON.stringify({ preDigest, postDigest, sameTools: JSON.stringify(crewAfterFold?.tools) === JSON.stringify(crewBeforeFold?.tools), references: crewAfterFold === undefined ? null : references(crewAfterFold) }))
    const crewAfterResult = crewRequests
      .flatMap(b => b.messages ?? [])
      .flatMap(m => (Array.isArray(m.content) ? (m.content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean }>) : []))
      .find(block => block.type === 'tool_result' && block.tool_use_id === 'crew-after-fold')
    check(`crewmate: ${CARRIED} called after the fold runs`, crewAfterResult !== undefined && crewAfterResult.is_error !== true, JSON.stringify(crewAfterResult))
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}

console.log(`\nprove-slow-loaded-tool-crosses-fold: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
