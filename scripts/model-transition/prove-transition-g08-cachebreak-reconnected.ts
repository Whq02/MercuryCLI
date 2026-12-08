#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'ctm-g08-config-'))
process.env.MERCURY_HOME = mkdtempSync(join(tmpdir(), 'ctm-g08-home-'))


const det = await import('../../src/engine/requests/promptCacheBreakDetection.ts')
const { buildModelCallReference } = await import('../../src/engine/loop/call-reference.ts')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ' | fix recordPromptState or checkResponseForCacheBreak in src/engine/requests/promptCacheBreakDetection.ts' : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

section('§A the wiring is live on all three lanes (+ the reference carrier)')
{
  const t = await import('../core-runtime/turnScenarios.ts')
  const called = await t.runScripted({ tools: [{ name: 'Alpha' }, { name: 'Beta' }], script: [t.fixtures.yields(t.fixtures.says('done.'))] })
  const handed = called.requests[0]?.options.callReference
  const announced = called.events.find(event => event.kind === 'model_call_started')?.reference
  const owed = buildModelCallReference({ model: t.MODEL, effort: 'high', maxOutputTokensOverride: undefined, tools: [{ name: 'Alpha' }, { name: 'Beta' }] })
  check(
    'the turn machine carries the frozen reference to the lanes (callReference)',
    called.requests.length === 1 && typeof handed === 'object' && handed !== null && Object.isFrozen(handed) && JSON.stringify(handed) === JSON.stringify(owed) && announced === handed,
    `the model call (streamModel, src/engine/loop/turn/streamModel.ts) must hand the lane, as options.callReference, the frozen buildModelCallReference({ model, effort, maxOutputTokensOverride, tools }) of the call it announces; the lane received ${JSON.stringify(handed)}, the call was announced with ${JSON.stringify(announced)}, and the owner builds ${JSON.stringify(owed)}`,
  )
}


type Snap = Parameters<typeof det.recordPromptState>[0]
const SYSTEM = [{ text: 'the system prompt bytes' }]
const TOOLS = (...names: string[]): Array<Record<string, unknown>> =>
  names.map(name => ({ name, description: `${name} tool`, input_schema: { type: 'object' } }))

const baseSnap = (over: Partial<Snap> = {}): Snap =>
  ({
    system: SYSTEM,
    toolSchemas: TOOLS('Alpha', 'Beta'),
    querySource: 'main_thread',
    model: 'claude-opus-5',
    lane: 'anthropic',
    ...over,
  }) as Snap

const oldHistory = [
  {
    type: 'assistant',
    uuid: 'aaaaaaaa-0000-0000-0000-000000000001',
    timestamp: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    message: { role: 'assistant', content: [] },
  },
] as never[]

async function drive(snap: Snap, cacheRead: number, messages: never[] = []): Promise<number> {
  det.recordPromptState(snap)
  await det.checkResponseForCacheBreak(snap.querySource, cacheRead, 1000, messages, snap.agentId, null, snap.ownerKey)
  return det.recentCacheBreakReceipts().length
}

section('§B switch classes mint typed receipts')
{
  det.resetPromptCacheBreakDetection()
  const reference = buildModelCallReference({
    model: 'claude-opus-5',
    effort: 'high',
    maxOutputTokensOverride: undefined,
    tools: [{ name: 'Alpha' }, { name: 'Beta' }],
  })

  await drive(baseSnap({ callReference: reference }), 50_000)
  let n = await drive(baseSnap({ callReference: reference }), 50_000)
  check('stable prompt + stable cache → no receipt', n === 0, `receipts=${n}`)

  n = await drive(
    baseSnap({ model: 'gpt-5.2', lane: 'openai', callReference: reference }),
    10_000,
  )
  const modelBreak = det.recentCacheBreakReceipts().at(-1)
  check('model switch + real drop → ONE receipt', n === 1, `receipts=${n}`)
  check(
    'the receipt types the switch class (modelChanged + previousModel)',
    modelBreak?.classes?.modelChanged === true && modelBreak?.previousModel === 'claude-opus-5',
    JSON.stringify(modelBreak?.classes),
  )
  check(
    'the receipt names the lane + reason',
    modelBreak?.lane === 'openai' && Boolean(modelBreak?.reason.includes('model changed')),
    `${modelBreak?.lane} · ${modelBreak?.reason}`,
  )
  check(
    'the receipt folds the frozen per-call reference digest',
    modelBreak?.callReferenceDigest === reference.digest,
  )

  n = await drive(
    baseSnap({ model: 'gpt-5.2', lane: 'openai', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }),
    4_000,
  )
  const toolBreak = det.recentCacheBreakReceipts().at(-1)
  check('tool addition + drop → receipt with addedTools', n === 2 && toolBreak?.classes?.toolSchemasChanged === true && toolBreak?.classes?.addedTools.join(',') === 'Gamma', JSON.stringify(toolBreak?.classes?.addedTools))

  await drive(baseSnap({ model: 'gpt-5.2', lane: 'openai', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }), 60_000)
  n = await drive(
    baseSnap({ model: 'gpt-5.2', lane: 'openai', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }),
    9_000,
    oldHistory,
  )
  const ttlBreak = det.recentCacheBreakReceipts().at(-1)
  check(
    'unchanged prompt + old history → TTL-classified receipt, no classes',
    n === 3 && ttlBreak?.classes === undefined && Boolean(ttlBreak?.reason.includes('TTL')),
    `${ttlBreak?.reason}`,
  )

  n = await drive(baseSnap({ model: 'gpt-5.2', lane: 'openai', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }), 8_500)
  check('sub-threshold drop → no receipt', n === 3, `receipts=${n}`)

  det.notifyFold('main_thread')
  n = await drive(baseSnap({ model: 'gpt-5.2', lane: 'openai', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }), 1_000)
  check('post-compaction drop → suppressed (baseline reset)', n === 3, `receipts=${n}`)
}

section('§C ring bounds, reset, untracked sources')
{
  det.resetPromptCacheBreakDetection()
  check('reset clears the ring', det.recentCacheBreakReceipts().length === 0)

  await drive(baseSnap(), 100_000)
  for (let i = 0; i < 55; i++) {
    await drive(baseSnap(), 100_000)
    await drive(baseSnap(), 10_000)
  }
  const ring = det.recentCacheBreakReceipts()
  check('the ring is bounded at 50, newest last', ring.length === 50 && ring.at(-1)!.at >= ring[0]!.at, `len=${ring.length}`)

  det.resetPromptCacheBreakDetection()
  const before = det.recentCacheBreakReceipts().length
  det.recordPromptState(baseSnap({ querySource: 'side_question' as never }))
  await det.checkResponseForCacheBreak('side_question' as never, 1_000, 0, [])
  check('untracked sources stay untracked (no state, no receipt)', det.recentCacheBreakReceipts().length === before)
}

section('§D every change is seen, the diff is the whole prompt state, lanes share what they hold')
{
  const { readFileSync } = await import('node:fs')
  const { createTwoFilesPatch } = await import('diff')
  const schema = (words: string): Record<string, unknown> => ({ type: 'object', properties: { path: { type: 'string', description: words } }, required: ['path'] })
  const tool = (name: string, description: string, words = 'a path'): Record<string, unknown> => ({ name, description, input_schema: schema(words) })

  for (const [what, a, b] of [
    ['a tool description', baseSnap({ toolSchemas: [tool('Alpha', 'Aa')] as never }), baseSnap({ toolSchemas: [tool('Alpha', 'B@')] as never })],
    ['the system prompt', baseSnap({ system: [{ text: 'rule Aa' }] }), baseSnap({ system: [{ text: 'rule B@' }] })],
    ['a tool schema', baseSnap({ toolSchemas: [tool('Alpha', 'same', 'Aa')] as never }), baseSnap({ toolSchemas: [tool('Alpha', 'same', 'B@')] as never })],
    ['the extra body', baseSnap({ extraBodyParams: { tag: 'Aa' } }), baseSnap({ extraBodyParams: { tag: 'B@' } })],
  ] as const) {
    det.resetPromptCacheBreakDetection()
    await drive(a, 50_000)
    await drive(b, 5_000)
    const receipt = det.recentCacheBreakReceipts().at(-1)
    check(`${what} that goes from "Aa" to "B@" is a change (the two spellings a 32-bit additive hash cannot tell apart)`, receipt?.classes !== undefined && !receipt.reason.includes('unchanged'), `${receipt?.reason} — the prompt-state digests in recordPromptState are node:crypto hashes of the serialized state`)
  }

  det.resetPromptCacheBreakDetection()
  const beforeTools = [tool('Zulu', 'last by name'), tool('Alpha', 'reads a file')]
  const afterTools = [tool('Zulu', 'last by name'), tool('Alpha', 'reads a file whole'), { name: 'Mike' }]
  await drive(baseSnap({ system: [{ text: 'first block' }, { text: 'second block' }], toolSchemas: beforeTools as never }), 50_000)
  await drive(baseSnap({ system: [{ text: 'first block' }, { text: 'second block, reworded' }], toolSchemas: afterTools as never }), 5_000)
  const rendered = (system: string[], tools: Array<Record<string, unknown>>): string =>
    [
      'model: claude-opus-5',
      '',
      system.join('\n\n'),
      '',
      `## tools (${tools.length})`,
      ...[...tools].sort((x, y) => String(x.name).localeCompare(String(y.name))).flatMap(t => ['', `### ${t.name}`, typeof t.description === 'string' ? t.description : '', t.input_schema !== undefined ? JSON.stringify(t.input_schema) : '']),
    ].join('\n')
  const want = createTwoFilesPatch('prompt-state', 'prompt-state', rendered(['first block', 'second block'], beforeTools), rendered(['first block', 'second block, reworded'], afterTools), 'before', 'after')
  const diffPath = det.recentCacheBreakReceipts().at(-1)?.diffPath
  const wrote = diffPath === undefined ? '' : readFileSync(diffPath, 'utf8')
  check('the diff written at the break is the patch between the two whole prompt states: model, system blocks, tools by name with description and schema', wrote === want && wrote.includes('-reads a file\n+reads a file whole'), `${diffPath ?? 'no diff written'} — renderPrompt builds each side from the parts the lane state holds`)

  det.resetPromptCacheBreakDetection()
  const settle = (): number => {
    Bun.gc(true)
    return process.memoryUsage().heapUsed
  }
  const wide = Array.from({ length: 64 }, (_, at) => tool(`Tool${at}`, `tool ${at}`, `${at} `.repeat(16_000)))
  const serialized = JSON.stringify(wide).length
  const floor = settle()
  for (let lane = 0; lane < 10; lane++) det.recordPromptState(baseSnap({ agentId: `agent-${lane}`, querySource: 'agent:custom', toolSchemas: wide.map(row => ({ ...row })) as never }))
  const held = settle() - floor
  check(`ten lanes that record the same ${Math.round(serialized / 1024)} KiB of tool schemas hold them once (${Math.round(held / 1024)} KiB held)`, held < serialized * 3, 'a lane state holds digests and references to prompt parts shared by every lane (heldParts), not its own serialization of each schema')
}

section('§E a fold is diagnosed against the conversation it folds')
{
  const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
  det.resetPromptCacheBreakDetection()
  const strict = (on: boolean): Array<Record<string, unknown>> => [...TOOLS('Alpha'), { name: 'StructuredOutput', description: 'the yield', input_schema: { type: 'object' }, ...(on ? { strict: true } : {}) }]
  const lead = baseSnap({ system: [{ text: 'the lead system prompt' }] })
  const seatOf = (agentId: string): Snap => baseSnap({ querySource: 'agent:custom', agentId, system: [{ text: `the system prompt of ${agentId}` }], toolSchemas: strict(true) as never })
  const foldOf = (snap: Snap, over: Partial<Snap> = {}): Snap => ({ ...snap, querySource: 'compact', ownerKey: String(processOwnerForLane(snap.agentId)), ...over }) as Snap
  const seat = seatOf('afoldseat0001')
  await drive(lead, 50_000)
  await drive(seat, 40_000)
  await drive(seat, 40_000)
  let n = await drive(foldOf(seat), 40_500)
  check('a seat\'s fold that sends the seat\'s own prompt and reads its cache mints no receipt', n === 0, `receipts=${n}: ${det.recentCacheBreakReceipts().at(-1)?.reason}`)
  n = await drive(foldOf(seat, { toolSchemas: strict(false) as never }), 9_000)
  const seatBreak = det.recentCacheBreakReceipts().at(-1)
  check('a seat\'s fold that drops the strict flag from its tools is read against the seat\'s prompt: tools changed, system unchanged, the seat named', n === 1 && seatBreak?.agentId === 'afoldseat0001' && seatBreak.classes?.toolSchemasChanged === true && seatBreak.classes.systemPromptChanged === false && seatBreak.cacheReadPrev === 40_500, JSON.stringify(seatBreak))
  n = await drive(lead, 9_000, oldHistory)
  const leadBreak = det.recentCacheBreakReceipts().at(-1)
  check('the lead\'s lane keeps the lead\'s own prompt through a seat\'s fold: the lead\'s next drop reads as unchanged, not as the seat\'s prompt', n === 2 && leadBreak !== undefined && leadBreak.agentId === undefined && leadBreak.classes === undefined && leadBreak.cacheReadPrev === 50_000, JSON.stringify(leadBreak))
  await drive(lead, 50_000)
  n = await drive(foldOf(lead, { agentId: 'aforkminted0001' }), 50_500)
  check('the lead\'s fork fold, whose fork-minted agentId names no lane, is read against the lead\'s lane', n === 2, `receipts=${n}: ${det.recentCacheBreakReceipts().at(-1)?.reason}`)
  n = await drive(foldOf(lead, { agentId: 'aforkminted0002', toolSchemas: TOOLS('Alpha', 'Beta', 'Gamma') as never }), 5_000)
  const leadFoldBreak = det.recentCacheBreakReceipts().at(-1)
  check('and a lead fold that changed the lead\'s tools is diagnosed as that change', n === 3 && leadFoldBreak?.classes?.addedTools.join(',') === 'Gamma' && leadFoldBreak.classes.systemPromptChanged === false, JSON.stringify(leadFoldBreak?.classes))

  det.resetPromptCacheBreakDetection()
  const evicted = seatOf('aevictedseat01')
  await drive(evicted, 50_000)
  await drive(lead, 50_000)
  for (let other = 0; other < 9; other++) await drive(seatOf(`aotherseat000${other}`), 50_000)
  n = await drive(foldOf(evicted), 8_000)
  check('a seat whose lane nine later seats evicted folds with its own prompt and is not read against the lead\'s: no receipt', n === 0, `receipts=${n}: ${det.recentCacheBreakReceipts().at(-1)?.reason}`)

  det.resetPromptCacheBreakDetection()
  await drive(lead, 50_000)
  await drive(lead, 50_000)
  const coldFold = await drive(foldOf(seatOf('aresumedseat01')), 8_000)
  n = await drive(lead, 9_000, oldHistory)
  const coldLead = det.recentCacheBreakReceipts().at(-1)
  check('a resumed seat that has no lane yet folds without reading or writing the lead\'s: no receipt for its fold, and the lead\'s next drop reads as unchanged against the lead\'s own 50k', coldFold === 0 && n === 1 && coldLead !== undefined && coldLead.querySource === 'main_thread' && coldLead.classes === undefined && coldLead.cacheReadPrev === 50_000, JSON.stringify(det.recentCacheBreakReceipts()))
}

console.log(
  failures === 0
    ? '\n ✅ CACHE-BREAK DETECTOR RECONNECTED (three lanes, Mercury-native receipts)'
    : `\n ❌ ${failures} FAILED`,
)
process.exit(failures === 0 ? 0 : 1)
