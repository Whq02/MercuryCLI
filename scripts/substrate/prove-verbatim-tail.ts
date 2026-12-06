#!/usr/bin/env bun

(globalThis as Record<string, unknown>)['MACRO'] = { VERSION: '1.0.0' }

const {
  computeVerbatimRecentTail,
  isMercuryFoldKeepTailEnabled,
  MIN_HEAD_ROUNDS,
} = await import('../../src/engine/compaction/verbatimTail.js')
const { roughTokenCountEstimationForMessages } = await import('../../src/models/facts/tokenEstimation.js')

const TAIL_HINT = 'change computeVerbatimRecentTail, isMercuryFoldKeepTailEnabled or MIN_HEAD_ROUNDS in src/engine/compaction/verbatimTail.ts so the kept tail matches this label'

let fail = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) fail++
  const shown = cond ? detail : (detail ? detail + ' — ' : '') + TAIL_HINT
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ' — ' + shown : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

const TS = '2026-01-01T00:00:00.000Z'
let seq = 0
const uid = (): string => `u-${seq++}`
type M = Record<string, unknown>

function mkAssistant(round: number, toolUseId: string, text = 'work'): M {
  return {
    type: 'assistant',
    uuid: uid(),
    timestamp: TS,
    message: {
      id: `asst-${round}`,
      role: 'assistant',
      type: 'message',
      content: [
        { type: 'text', text },
        { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'echo hi' } },
      ],
    },
  }
}
function mkToolResult(toolUseId: string, out: string): M {
  return {
    type: 'user',
    uuid: uid(),
    timestamp: TS,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: out }] },
  }
}
function mkRound(i: number, out = 'ok'): M[] {
  const tid = `tu-${i}`
  return [mkAssistant(i, tid), mkToolResult(tid, out)]
}
function rounds(n: number, out = 'ok'): M[] {
  const a: M[] = []
  for (let i = 0; i < n; i++) a.push(...mkRound(i, out))
  return a
}
const ROOMY = 10_000_000
const tokensOf = (msgs: M[]): number => roughTokenCountEstimationForMessages(msgs as never)
const call = (msgs: M[], opts: { tokenBudget?: number; maxRounds?: number; fits?: (keep: unknown[]) => boolean } = {}) => computeVerbatimRecentTail(msgs as never, { tokenBudget: ROOMY, ...opts } as never)

console.log('============================================================')
console.log(' verbatim recent-tail preservation for autocompact')
console.log('============================================================')

section('(a) gate — default-ON (substrate), MERCURY_COMPACT_KEEP_TAIL=0 opt-out')
{
  delete process.env.MERCURY_COMPACT_KEEP_TAIL
  delete process.env.MERCURY_CTX_COMPACTION
  delete process.env.MERCURY_SUBSTRATE
  check('default (substrate on) ⇒ enabled', isMercuryFoldKeepTailEnabled() === true)

  process.env.MERCURY_COMPACT_KEEP_TAIL = '0'
  check('MERCURY_COMPACT_KEEP_TAIL=0 ⇒ disabled (opt-out wins)', isMercuryFoldKeepTailEnabled() === false)
  process.env.MERCURY_COMPACT_KEEP_TAIL = 'false'
  check('MERCURY_COMPACT_KEEP_TAIL=false ⇒ disabled', isMercuryFoldKeepTailEnabled() === false)
  delete process.env.MERCURY_COMPACT_KEEP_TAIL

  process.env.MERCURY_SUBSTRATE = '0'
  check('MERCURY_SUBSTRATE=0 (no opt-in) ⇒ disabled (byte-identical)', isMercuryFoldKeepTailEnabled() === false)
  process.env.MERCURY_COMPACT_KEEP_TAIL = '1'
  check('explicit MERCURY_COMPACT_KEEP_TAIL=1 overrides substrate-off', isMercuryFoldKeepTailEnabled() === true)
  delete process.env.MERCURY_COMPACT_KEEP_TAIL
  process.env.MERCURY_CTX_COMPACTION = '1'
  check('explicit MERCURY_CTX_COMPACTION=1 also enables', isMercuryFoldKeepTailEnabled() === true)
  delete process.env.MERCURY_CTX_COMPACTION
  delete process.env.MERCURY_SUBSTRATE

  ;(globalThis as Record<string, unknown>)['MACRO'] = { VERSION: '0.0.0-src' }
  check('bare stamp ⇒ STILL enabled (stamp-independence)', isMercuryFoldKeepTailEnabled() === true)
  ;(globalThis as Record<string, unknown>)['MACRO'] = { VERSION: '1.0.0' }
}

section('(b) keeps the newest whole rounds that fit the token budget, a contiguous suffix behind the head')
{
  const msgs = rounds(12, 'x'.repeat(4_000))
  const one = tokensOf(mkRound(0, 'x'.repeat(4_000)))
  const r = call(msgs, { tokenBudget: one * 5 + 1 })
  check('result is non-null with a substantial head', r !== null)
  check('a budget worth five rounds keeps exactly five', r!.roundsKept === 5, `kept=${r?.roundsKept}`)
  check('the receipt names the budget and that the budget made the cut', r!.tokenBudget === one * 5 + 1 && r!.reason === 'tail-budget', `budget=${r?.tokenBudget} reason=${r?.reason}`)
  check('the receipt carries the canonical estimate of the kept rows, inside the budget', r!.estimatedTokens === tokensOf(r!.keep as M[]) && r!.estimatedTokens <= one * 5 + 1, `tokens=${r?.estimatedTokens}`)
  check('one more round would not have fit', r!.estimatedTokens + one > one * 5 + 1)
  const firstKeptUuid = (r!.keep[0] as M).uuid
  const firstIdx = msgs.findIndex(m => (m as M).uuid === firstKeptUuid)
  const suffix = msgs.slice(firstIdx)
  check('keep == contiguous suffix from keep[0]', JSON.stringify(r!.keep) === JSON.stringify(suffix))
  check('keep[0] is a round-start (assistant) ⇒ no leading orphaned tool_result', (r!.keep[0] as M).type === 'assistant')
  check('precedingUuid == msgs[firstIdx-1].uuid', r!.precedingUuid === (msgs[firstIdx - 1] as M).uuid)
  const wider = call(msgs, { tokenBudget: one * 8 + 1 })
  const narrower = call(msgs, { tokenBudget: one * 2 + 1 })
  check('a larger budget keeps more rounds and a smaller one fewer', wider!.roundsKept === 8 && narrower!.roundsKept === 2, `wider=${wider?.roundsKept} narrower=${narrower?.roundsKept}`)
}

section('(c) every tool_result in the kept tail has its tool_use in the kept tail')
{
  const msgs = rounds(12, 'x'.repeat(4_000))
  const one = tokensOf(mkRound(0, 'x'.repeat(4_000)))
  for (const budget of [one * 3 + 1, one * 3 + Math.floor(one / 2), one * 7 - 1]) {
    const r = call(msgs, { tokenBudget: budget })
    const useIds = new Set<string>()
    const resultIds: string[] = []
    for (const m of r!.keep as M[]) {
      const content = (m as { message?: { content?: unknown[] } }).message?.content ?? []
      for (const b of content as Array<Record<string, unknown>>) {
        if (b.type === 'tool_use') useIds.add(b.id as string)
        if (b.type === 'tool_result') resultIds.push(b.tool_use_id as string)
      }
    }
    check(`budget ${budget}: every kept call has its result and every kept result its call`, resultIds.length > 0 && resultIds.length === useIds.size && resultIds.every(id => useIds.has(id)), `calls=${useIds.size} results=${resultIds.length}`)
  }
}

section('(d) engage guard — the head keeps MIN_HEAD_ROUNDS; when every round beyond it fits, all of them are kept and named')
{
  const short = call(rounds(10))
  check(
    `10 rounds under a roomy budget ⇒ keeps ${10 - MIN_HEAD_ROUNDS} and says they were all there were`,
    short !== null && short.roundsKept === 10 - MIN_HEAD_ROUNDS && short.reason === 'available-rounds',
    `kept=${short?.roundsKept} reason=${short?.reason}`,
  )
  const many = call(rounds(40))
  check('40 rounds under a roomy budget ⇒ 38 kept: no count of rounds caps the tail', many !== null && many.roundsKept === 38 && many.reason === 'available-rounds', `kept=${many?.roundsKept}`)
  const one = call(rounds(MIN_HEAD_ROUNDS + 1))
  check(`MIN_HEAD_ROUNDS + 1 (=${MIN_HEAD_ROUNDS + 1}) rounds ⇒ one round kept behind a two-round head`, one !== null && one.roundsKept === 1 && one.reason === 'available-rounds')
  check(`MIN_HEAD_ROUNDS (=${MIN_HEAD_ROUNDS}) rounds ⇒ null (nothing beyond the head)`, call(rounds(MIN_HEAD_ROUNDS)) === null)
  check('1 round ⇒ null', call(rounds(1)) === null)
  check('0 messages ⇒ null', call([]) === null)
  const capped = call(rounds(12), { maxRounds: 4 })
  check('a cap of four rounds under a roomy budget ⇒ four', capped !== null && capped.roundsKept === 4, `kept=${capped?.roundsKept}`)
  const open = rounds(12)
  open.push(mkAssistant(500, 'tu-open'))
  let refusal = ''
  try { call(open) } catch (error) { refusal = String((error as Error).message) }
  check('an unresolved most-recent round is refused, the original context kept', /incomplete/.test(refusal) && /original context is kept/.test(refusal), refusal)
}

section('(e) the newest round always stays — kept whole and named when it alone is over the budget')
{
  const msgs = rounds(10, 'ok')
  const giant = mkRound(99, 'y'.repeat(80_000))
  msgs.push(...giant)
  const giantTokens = tokensOf(giant)
  const exact = call(msgs, { tokenBudget: giantTokens })
  check('a budget that admits only the most-recent round ⇒ keep exactly 1 round', exact!.roundsKept === 1 && exact!.reason === 'tail-budget', `kept=${exact!.roundsKept} reason=${exact!.reason}`)
  check('the kept round is the most-recent (giant) one', JSON.stringify(exact!.keep) === JSON.stringify(giant))
  const over = call(msgs, { tokenBudget: Math.floor(giantTokens / 4) })
  check('a budget a quarter of the newest round ⇒ that round is still kept whole', over !== null && over.roundsKept === 1 && JSON.stringify(over.keep) === JSON.stringify(giant), `kept=${over?.roundsKept}`)
  check('…and the receipt says it is over the budget, with its true size', over !== null && over.reason === 'over-budget' && over.estimatedTokens === giantTokens && over.estimatedTokens > over.tokenBudget, `reason=${over?.reason} tokens=${over?.estimatedTokens}`)
  const none = call(msgs, { tokenBudget: 0 })
  check('a budget of nothing ⇒ the newest round alone', none !== null && none.roundsKept === 1 && none.reason === 'over-budget', `kept=${none?.roundsKept}`)
}

section('(f) non-preservable messages (progress / boundary / summary) are filtered')
{
  const msgs = rounds(10)
  msgs.push({ type: 'progress', uuid: uid(), timestamp: TS, data: { type: 'tool_progress' } } as M)
  msgs.push({ type: 'system', subtype: 'compact_boundary', uuid: uid(), timestamp: TS, content: 'x', level: 'info', compactMetadata: { trigger: 'auto', preTokens: 0 } } as M)
  msgs.push({ type: 'user', uuid: uid(), timestamp: TS, isCompactSummary: true, message: { role: 'user', content: 'old summary' } } as M)
  msgs.push(...mkRound(100))
  const r = call(msgs)
  check('result non-null', r !== null)
  const kept = r!.keep as M[]
  check('no progress message in keep', !kept.some(m => m.type === 'progress'))
  check('no compact_boundary in keep', !kept.some(m => m.type === 'system' && (m as { subtype?: string }).subtype === 'compact_boundary'))
  check('no isCompactSummary user message in keep', !kept.some(m => m.type === 'user' && (m as { isCompactSummary?: boolean }).isCompactSummary === true))
  check('the real most-recent round IS preserved', kept.some(m => (m as { message?: { id?: string } }).message?.id === 'asst-100'))
}

section('(f2) the request fit has the last word — a narrower tail when the request needs it, refused with the old context when no round fits')
{
  const msgs: M[] = []
  for (let i = 0; i < 9; i++) msgs.push(...mkRound(i, 'ok'))
  msgs.push(...mkRound(99, 'X'.repeat(200_000 * 4)))
  const r = call(msgs)
  check('a byte-huge most-recent round under a roomy budget ⇒ kept verbatim with the rounds before it', r !== null && r!.roundsKept === 10 - MIN_HEAD_ROUNDS, `kept=${r?.roundsKept}`)
  check('the huge round is in the kept tail', r !== null && (r!.keep as M[]).some(m => (m as { message?: { id?: string } }).message?.id === 'asst-99'))
  const narrowed = call(msgs, { fits: keep => keep.length <= 6 })
  check('a request fit that holds three rounds ⇒ exactly three, named request-budget', narrowed !== null && narrowed.roundsKept === 3 && narrowed.reason === 'request-budget', `kept=${narrowed?.roundsKept}`)
  let refusal = ''
  try { call(msgs, { fits: () => false }) } catch (error) { refusal = String((error as Error).message) }
  check('a request fit that holds no complete round ⇒ typed refusal, the original context kept (no silent summary-only fold)', /original context is kept/.test(refusal), refusal)
}

section('(f3) the budget counts what is carried — an image at the flat rate, and no thinking')
{
  const bigImageData = 'A'.repeat(200_000)
  const tid = `tu-img`
  const image: M[] = [
    mkAssistant(77, tid, 'reading the screenshot'),
    {
      type: 'user',
      uuid: uid(),
      timestamp: TS,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: bigImageData } }] }] },
    } as M,
  ]
  const msgs: M[] = []
  for (let i = 0; i < 9; i++) msgs.push(...mkRound(i, 'ok'))
  msgs.push(...image)
  const imageTokens = tokensOf(image)
  const small = tokensOf(mkRound(0, 'ok'))
  check('the image round is counted at the flat media rate, not its ~50K base64 chars/4', imageTokens < 3_000 && imageTokens >= 2_000, `tokens=${imageTokens}`)
  const r = call(msgs, { tokenBudget: imageTokens + small * 2 })
  check('a budget of the flat rate and two small rounds keeps the image round and the two before it (a base64-blind count would have kept the image alone)', r !== null && r!.roundsKept === 3 && r!.reason === 'tail-budget', `kept=${r?.roundsKept}`)
  const thought = rounds(8, 'ok')
  for (const m of thought) {
    const content = (m as { message?: { content?: unknown[] } }).message?.content
    if (m.type === 'assistant' && Array.isArray(content)) content.unshift({ type: 'thinking', thinking: 't'.repeat(40_000), signature: 'sig' })
  }
  const plain = tokensOf(rounds(1, 'ok'))
  const kept = call(thought, { tokenBudget: plain * 4 })
  check('thinking leaves the kept tail, so it does not spend the budget: four plain rounds fit a four-round budget', kept !== null && kept.roundsKept === 4 && kept.estimatedTokens <= plain * 4, `kept=${kept?.roundsKept} tokens=${kept?.estimatedTokens}`)
}


console.log('\n' + '═'.repeat(76))
if (fail === 0) console.log('✅ ALL VERBATIM-TAIL PROOFS PASS')
else console.log(`❌ ${fail} VERBATIM-TAIL PROOF(S) FAILED`)
console.log('═'.repeat(76))
process.exit(fail === 0 ? 0 : 1)
