import assert from 'node:assert/strict'
import { candidates, lookupTerms, lookupTokens, rankCandidates, scoreCandidates, RECENCY_TAU_MS, type LookupCandidate } from '../../src/sessions/mneme/mnemeLookup.js'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const now = Date.parse('2026-10-13T00:00:00.000Z')
const row = (id: number, extra: Partial<LookupCandidate> = {}): LookupCandidate => ({
  id: `seq:${id}`, seq: id, text: 'quartz deployed', signature: '', slug: 'facts', pagePath: 'facts', pending: false, ...extra,
})
const pool = [
  row(1, { text: 'amber certificates', useCount: 99 }),
  row(2, { time: '2026-10-06T00:00:00.000Z', useCount: 4 }),
  row(3, { time: '2025-10-13T00:00:00.000Z', pinned: true }),
  row(4, { time: '2025-10-13T00:00:00.000Z', kind: 'ruling' }),
  row(5, { id: 'pending:2026-10-13T00:00:00.000Z', seq: undefined, pending: true, time: '2026-10-13T00:00:00.000Z' }),
  row(6, { id: 'ledger:6', kind: 'handoff', useCount: 2 }),
  row(7, { id: 'ledger:7', kind: 'session', useCount: -8 }),
  row(8, { time: 'unknown', useCount: NaN }),
  row(9, { time: '2026-10-14T00:00:00.000Z', useCount: Infinity }),
]
const original = structuredClone(pool)
pool.forEach(Object.freeze)
Object.freeze(pool)
const scores = scoreCandidates('deploying', pool, now)
assert.deepEqual(scores.map(score => score.id), pool.map(candidate => candidate.id))
assert.equal(scores[0]!.score, 0)
assert.deepEqual(scores[0]!.matched, [])
assert.equal(scores[0]!.features.bm25, 0)
assert.equal(scores[0]!.features.discriminating, false)
assert.equal(scores[1]!.features.useCount, 4)
assert.ok(Math.abs(scores[1]!.features.recency - Math.exp(-7 * 86400000 / RECENCY_TAU_MS)) < 1e-12, `scoreCandidates recency in src/sessions/mneme/mnemeLookup.ts for 7d row expected ${Math.exp(-7 * 86400000 / RECENCY_TAU_MS)}, got ${scores[1]!.features.recency}`)
assert.equal(scores[1]!.score, scores[1]!.features.bm25 * scores[1]!.features.recency)
assert.equal(scores[2]!.features.pinned, true)
assert.equal(scores[2]!.features.kind, 'ruling')
assert.equal(scores[2]!.features.recency, 1)
assert.equal(scores[3]!.features.pinned, true)
assert.equal(scores[3]!.features.recency, 1)
assert.equal(scores[4]!.features.kind, 'pending')
assert.equal(scores[4]!.features.recency, 1)
assert.equal(scores[5]!.features.kind, 'handoff')
assert.equal(scores[5]!.features.useCount, 2)
assert.equal(scores[6]!.features.kind, 'session')
for (const result of scores.slice(6)) {
  assert.equal(result.features.useCount, 0)
  assert.equal(result.features.recency, 1)
  assert.ok(Number.isFinite(result.score), `scoreCandidates in src/sessions/mneme/mnemeLookup.ts must produce finite score for ${result.id} (got ${result.score})`)
}
assert.deepEqual(pool, original)
assert.deepEqual(scoreCandidates('deploying', pool, now), scores)
assert.deepEqual(scoreCandidates('deploying', [], now), [])
for (const query of ['', 'the and run', 'absentterm']) {
  const empty = scoreCandidates(query, pool, now)
  assert.equal(empty.length, pool.length)
  assert.ok(empty.every(result => result.score === 0 && !result.features.discriminating), `scoreCandidates(${JSON.stringify(query)}) in src/sessions/mneme/mnemeLookup.ts must return zero non-discriminating scores`)
}
const universal = scoreCandidates('quartz', [row(20), row(21)], now)
assert.ok(universal.every(result => result.features.bm25 > 0 && !result.features.discriminating && result.score === 0), 'scoreCandidates in src/sessions/mneme/mnemeLookup.ts must zero out universal non-discriminating terms while keeping bm25 > 0')
const keyFields = ['id', 'matched', 'pagePath', 'pending', 'score', 'seq', 'signature', 'slug', 'text']
assert.ok(rankCandidates('deploying', pool, { now, limit: 20 }).every(hit => JSON.stringify(Object.keys(hit).sort()) === JSON.stringify(keyFields)), 'rankCandidates in src/sessions/mneme/mnemeLookup.ts must omit internal features and keep exact output fields')

const dir = mkdtempSync(join(tmpdir(), 'recall-features-'))
try {
  const { appendObservation } = await import('../../src/sessions/mneme/mnemeBuffer.js')
  const page = join(dir, 'topic-facts.md')
  const content = [
    '---', 'id: topic-facts', 'summary: Fixtures', 'token_count: 12', 'created: 2026-10-13T00:00:00.000Z', 'updated: 2026-10-13T00:00:00.000Z', 'update_log:', '---', '## notes',
    '- Quartz deployed. <seq=1, time=2026-10-06T00:00:00.000Z, source=proof>',
    '- Amber certificates. <seq=2, time=2026-10-12T00:00:00.000Z, source=proof>',
  ].join('\n') + '\n'
  writeFileSync(page, content)
  const pinText = JSON.stringify({ version: 1, pins: [{ seq: 1, at: '2026-10-10T00:00:00.000Z', asked: true }] })
  const useText = JSON.stringify({ version: 1, rows: { '1': { last: '2026-10-11T00:00:00.000Z', count: 7 } } })
  writeFileSync(join(dir, 'pins.json'), pinText)
  writeFileSync(join(dir, 'usage.json'), useText)
  appendObservation({ text: 'Quartz deploying soon.', source: 'proof' }, dir)
  const found = candidates(dir)
  const fact = found.find(candidate => candidate.id === 'seq:1')!
  assert.equal(fact.time, '2026-10-06T00:00:00.000Z')
  assert.equal(fact.pinned, true)
  assert.equal(fact.kind, 'ruling')
  assert.equal(fact.useCount, 7)
  const pending = found.find(candidate => candidate.pending)!
  assert.equal(pending.time, pending.id.slice('pending:'.length))
  assert.equal(pending.kind, 'pending')
  assert.equal(pending.useCount, 0)
  scoreCandidates('deploying', found, now)
  assert.equal(readFileSync(page, 'utf8'), content)
  assert.equal(readFileSync(join(dir, 'pins.json'), 'utf8'), pinText)
  assert.equal(readFileSync(join(dir, 'usage.json'), 'utf8'), useText)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
{
  const SCORER = 'scoreCandidates and lexicalIndexOf in src/sessions/mneme/mnemeLookup.ts'
  const byDefinition = (query: string, candidates: readonly LookupCandidate[]): unknown[] => {
    const tokens = lookupTokens(query)
    const documents = candidates.map(candidate => {
      const terms = lookupTerms(candidate.text)
      const frequencies = new Map<string, number>()
      for (const term of terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1)
      return { length: terms.length, frequencies }
    })
    const total = candidates.length
    const averageLength = documents.reduce((n, doc) => n + doc.length, 0) / total || 1
    return candidates.map((candidate, at) => {
      const doc = documents[at]!
      const features = { bm25: 0, matched: [] as string[], discriminating: false, discriminatingStems: 0, rareStems: 0, maxIdf: 0 }
      for (const token of tokens) {
        const frequency = doc.frequencies.get(token) ?? 0
        if (frequency === 0) continue
        const n = documents.filter(other => other.frequencies.has(token)).length
        const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5))
        features.matched.push(token)
        if (idf >= 1.5 || n === 1) features.discriminatingStems++
        if (idf >= 2.2 || n === 1) features.rareStems++
        features.maxIdf = Math.max(features.maxIdf, idf)
        features.bm25 += idf * frequency * 2.2 / (frequency + 1.2 * (0.25 + 0.75 * doc.length / averageLength))
        if (n < total || total === 1) features.discriminating = true
      }
      return { id: candidate.id, ...features }
    })
  }
  const lexical = (query: string, candidates: readonly LookupCandidate[]): unknown[] =>
    scoreCandidates(query, candidates, now).map(hit => ({ id: hit.id, bm25: hit.features.bm25, matched: hit.matched, discriminating: hit.features.discriminating, discriminatingStems: hit.features.discriminatingStems, rareStems: hit.features.rareStems, maxIdf: hit.features.maxIdf }))

  let seed = 20261207
  const rand = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000
  const STEMS = 'quartz harbour ledger deploy render queue cache fold stream decode provider route launch crew board memory recall topic archive merge draft token budget window prompt schema permit guard daemon worker socket lease branch commit release changelog caption voice census proof suite member gate bundle chunk import boot screen frame cursor scroll paint glyph width wrap theme model effort reason catalog price usage limit header retry fault remedy account engine tensor batch sample index vector score rank stem shingle sentence history transcript writer flush drain'.split(' ')
  const words = (count: number): string => Array.from({ length: count }, () => `${STEMS[Math.floor(STEMS.length * rand() ** 2)]}${['', '', 's', 'ed', 'ing', 'ment'][Math.floor(rand() * 6)]}`).join(' ')
  const seeded = (count: number): LookupCandidate[] => Array.from({ length: count }, (_, at) => row(1000 + at, { text: `${words(4 + Math.floor(rand() * 30))}.` }))

  const library = seeded(300)
  for (let at = 0; at < 60; at++) {
    const query = words(1 + Math.floor(rand() * 20))
    assert.deepStrictEqual(lexical(query, library), byDefinition(query, library), `${SCORER} must score ${JSON.stringify(query)} exactly as BM25 over the pool's own term counts does`)
  }
  for (const small of [[], seeded(1), seeded(2)]) assert.deepStrictEqual(lexical('quartz harbour ledger', small), byDefinition('quartz harbour ledger', small), `${SCORER} must hold on a pool of ${small.length}`)

  const edited = seeded(40)
  lexical('quartz harbour ledger', edited)
  edited[3] = { ...edited[3]!, text: 'A quartz ledger nobody else names.' }
  edited.push(row(2000, { text: 'The harbour ledger gained a quartz row.' }))
  assert.deepStrictEqual(lexical('quartz harbour ledger', edited), byDefinition('quartz harbour ledger', edited), `${SCORER} must score the pool as it stands now: a candidate replaced or added after an earlier call is read again`)

  const wide = seeded(1500)
  const queries = Array.from({ length: 12 }, () => words(12))
  const fastest = (pools: () => readonly LookupCandidate[]): number => {
    let best = Infinity
    for (let round = 0; round < 5; round++) {
      const started = performance.now()
      const held = pools()
      for (const query of queries) scoreCandidates(query, held === wide ? wide : wide.slice(), now)
      best = Math.min(best, performance.now() - started)
    }
    return best
  }
  scoreCandidates(queries[0]!, wide, now)
  const onePool = fastest(() => wide)
  const copies = fastest(() => [])
  assert.ok(onePool * 2 < copies, `${SCORER} must read a pool's terms once for every query put to it: 12 queries on one pool of 1500 took ${onePool.toFixed(1)} ms, the same 12 on 12 copies of it ${copies.toFixed(1)} ms`)
}
console.log('PASS: all candidate features are pure, complete, repeatable and absent from lookup output; scores match BM25 by definition; a pool is read once')
