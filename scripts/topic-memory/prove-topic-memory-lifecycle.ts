#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const { appendObservation, readBuffer } = await import('../../src/sessions/mneme/mnemeBuffer.ts')
const { listTopicDocs, maybeConsolidate, readLibraryMeta } = await import('../../src/sessions/mneme/mnemeConsolidate.ts')
const { catalogDocs, grepDoc, grepLibrary, readDocLines } = await import('../../src/sessions/mneme/mnemeRetrieval.ts')
const { parseTopicDoc, serializeTopicDoc } = await import('../../src/sessions/mneme/mnemeTopicDocs.ts')
import type { MnemeRewriter } from '../../src/sessions/mneme/mnemeConsolidate.ts'

let failures = 0
let hint = ''
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}${!cond && hint ? ' — to fix: ' + hint : ''}`)
  if (!cond) failures++
}
const section = (t: string, h = ''): void => {
  hint = h
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

const dir = mkdtempSync(join(tmpdir(), 'mneme-life-'))

section('§1 multi-topic stream → consolidation (deterministic rewriter)', 'in src/sessions/mneme/mnemeConsolidate.ts maybeConsolidate must create one topic doc per topicHint with signed entries, the update_log line, an emptied buffer and the persisted seq counter (readLibraryMeta)')
{
  appendObservation({ text: 'the build uses bun, not npm', source: 'BUILD-NOTES.md', topicHint: 'build system' }, dir)
  appendObservation({ text: 'dist bundles to a single mjs file', source: 'build output', topicHint: 'build system' }, dir)
  appendObservation({ text: 'the operator prefers warn posture interactively', source: 'operator', topicHint: 'wards posture' }, dir)
  check('3 rows staged', readBuffer(dir).length === 3)
  const r = maybeConsolidate({ force: true, dir })
  check('consolidated', r.consolidated, r.reason)
  check('two topic docs created', r.docsTouched.length === 2, r.docsTouched.join(','))
  const docs = listTopicDocs(dir)
  check('library lists both', docs.length === 2)
  const build = docs.find(d => d.slug === 'build-system')!
  check('build doc has 2 signed entries', build.sections[0]!.entries.length === 2)
  const e1 = build.sections[0]!.entries[0]!
  check('signature seq assigned from the library counter', e1.seq === 1, `seq=${e1.seq}`)
  check('signature source = the captured provenance', e1.source === 'BUILD-NOTES.md')
  check('update_log records the batch', build.updateLog.length === 1 && build.updateLog[0]!.includes('seq'))
  check('CURRENT cleared after consolidation', readBuffer(dir).length === 0)
  check('seq counter persisted', readLibraryMeta(dir).seqCounter === 3)

  appendObservation({ text: 'render-verify at 80 and 120 cols', source: 'MERCURY.md', topicHint: 'build system' }, dir)
  const r2 = maybeConsolidate({ force: true, dir })
  check('second batch consolidates into the SAME doc', r2.consolidated && r2.docsTouched.includes('build-system'))
  const build2 = listTopicDocs(dir).find(d => d.slug === 'build-system')!
  check('seq monotonic ACROSS consolidations', build2.sections[0]!.entries.some(e => e.seq === 4))
}

section('§2 serialize → parse round-trip (the signature invariant)', 'in src/sessions/mneme/mnemeTopicDocs.ts serializeTopicDoc and parseTopicDoc must round-trip id, summary, sections and update_log unchanged')
{
  const doc = listTopicDocs(dir).find(d => d.slug === 'build-system')!
  const reparsed = parseTopicDoc(serializeTopicDoc(doc))!
  check('round-trip preserves id/summary', reparsed.id === doc.id && reparsed.summary === doc.summary)
  check('round-trip preserves every entry signature', JSON.stringify(reparsed.sections) === JSON.stringify(doc.sections))
  check('round-trip preserves update_log', JSON.stringify(reparsed.updateLog) === JSON.stringify(doc.updateLog))
}

section('§3 fact revision: supersede retains evidence under history', 'in src/sessions/mneme/mnemeConsolidate.ts maybeConsolidate must move a superseded entry into the doc history with its original signature and supersededBy')
{
  appendObservation({ text: 'the build uses bun 1.2 specifically', source: 'BUILD-NOTES.md', topicHint: 'build system' }, dir)
  const revising: MnemeRewriter = ({ rows }) => ({
    blocks: [{
      topicSlug: 'build-system',
      heading: 'notes',
      entries: rows.map(r => ({ text: r.text, seq: r.seq, time: r.ts, source: r.source, supersedes: '1' })),
    }],
  })
  const r = maybeConsolidate({ force: true, dir, rewriter: revising })
  check('revision consolidated', r.consolidated, r.reason)
  const doc = listTopicDocs(dir).find(d => d.slug === 'build-system')!
  const live = doc.sections.flatMap(s => s.entries)
  check('old fact no longer live', !live.some(e => e.seq === 1))
  const hist = doc.history.find(e => e.seq === 1)
  check('old fact RETAINED under history', hist !== undefined)
  check('history keeps the ORIGINAL signature', hist?.text === 'the build uses bun, not npm' && hist?.source === 'BUILD-NOTES.md')
  check('history stamped superseded-by', hist?.supersededBy === 5)
  const revised = live.find(e => e.seq === 5)
  check('revision live with supersedes marker', revised?.supersedes === '1')
}

section('§4 retrieval: catalog → grep → heading-expanded read (+ recent fold)', 'in src/sessions/mneme/mnemeRetrieval.ts catalogDocs, grepLibrary, grepDoc and readDocLines')
{
  const cat = catalogDocs(dir)
  check('catalog lists both docs with summaries', cat.length === 2 && cat.every(c => c.summary.length > 0))
  const hits = grepLibrary('render-verify', { dir })
  check('library grep routes to build-system', hits.length >= 1 && hits[0]!.slug === 'build-system')
  const dhits = grepDoc('build-system', 'bun 1.2', { dir })
  check('doc grep finds the revised fact', dhits.length === 1)
  const read = readDocLines('build-system', { from: dhits[0]!.line, to: dhits[0]!.line, dir })!
  check('read expands to the enclosing heading block', read.content.startsWith('## notes'), read.content.split('\n')[0])
  appendObservation({ text: 'fresh unconsolidated fact', source: 'proof', topicHint: 'build system' }, dir)
  const read2 = readDocLines('build-system', { dir })!
  check('just-observed fact visible via recent (no retrievability gap)', read2.recent.some(x => x.text === 'fresh unconsolidated fact'))

  const byLine = (pattern: string, limit: number): Array<[string, number, string]> => {
    let re: RegExp
    try {
      re = new RegExp(pattern, 'i')
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    }
    const hits: Array<[string, number, string]> = []
    for (const name of readdirSync(dir).filter(file => /^topic-.*\.md$/.test(file)).sort()) {
      readFileSync(join(dir, name), 'utf8').split('\n').forEach((line, at) => {
        if (hits.length < limit && re.test(line)) hits.push([name.slice('topic-'.length, -'.md'.length), at + 1, line.slice(0, 240)])
      })
    }
    return hits
  }
  for (const [pattern, limit] of [['bun', Infinity], ['B[uU]N|warn', Infinity], ['^- .*<seq=\\d+', Infinity], ['(unclosed', Infinity], ['seq=', 2], ['nothing here matches', Infinity]] as const) {
    const live = grepLibrary(pattern, { dir, maxHits: limit })
    const want = byLine(pattern, limit)
    const same = JSON.stringify(live.map(hit => [hit.slug, hit.line, hit.text])) === JSON.stringify(want) && live.every(hit => !/<seq=/.test(hit.text) || hit.entry !== undefined)
    check(`library grep for ${JSON.stringify(pattern)} is every line the pattern matches, page by page, up to the limit (${want.length} lines)`, same, same ? '' : JSON.stringify(live).slice(0, 300))
  }

  const hostile = mkdtempSync(join(tmpdir(), 'mneme-grep-'))
  const stamp = '2026-11-02T00:00:00.000Z'
  writeFileSync(join(hostile, 'topic-patterns.md'), serializeTopicDoc({ id: 'topic-patterns', slug: 'patterns', summary: 'patterns', tokenCount: 0, created: stamp, updated: stamp, updateLog: [], history: [], sections: [{ heading: 'notes', entries: [
    { seq: 1, time: stamp, source: 'proof', text: 'the pattern (a+)+$ hangs an engine that backtracks' },
    { seq: 2, time: stamp, source: 'proof', text: `${'a'.repeat(40)}!` },
    { seq: 3, time: stamp, source: 'proof', text: 'an ordinary row about a banana' },
  ] }] }))
  const built = await Bun.build({
    entrypoints: [join(process.cwd(), 'src/sessions/mneme/mnemeRetrieval.ts')],
    target: 'node',
    format: 'esm',
    outdir: hostile,
    naming: 'retrieval.node.mjs',
    plugins: [{ name: 'jsonc-parser-esm-as-dist', setup(b) { b.onResolve({ filter: /^jsonc-parser$/ }, () => ({ path: join(process.cwd(), 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js') })) } }],
  })
  check('the retrieval module bundles for node, the runtime the product ships on', built.success, built.logs.map(String).join('\n').slice(0, 400))
  const lane = join(hostile, 'lane.mjs')
  writeFileSync(lane, [
    "const { grepLibrary } = await import(process.argv[2])",
    "const started = performance.now()",
    "const hung = grepLibrary('(a+)+$', { dir: process.argv[3], maxHits: Infinity }).map(hit => hit.entry?.seq)",
    "const ms = Math.round(performance.now() - started)",
    "const after = grepLibrary('banana|(a+)!', { dir: process.argv[3], maxHits: Infinity }).map(hit => hit.entry?.seq)",
    "console.log(JSON.stringify({ ms, hung, after }))",
  ].join('\n'))
  const ran = built.success ? spawnSync(nodeBinPath(), [lane, join(hostile, 'retrieval.node.mjs'), hostile], { encoding: 'utf8', timeout: 45_000, env: { ...process.env, MERCURY_CONFIG_DIR: hostile } }) : null
  const said = (ran?.stdout ?? '').trim().split('\n').at(-1) ?? ''
  const answer = said.startsWith('{') ? JSON.parse(said) as { ms: number; hung: unknown[]; after: unknown[] } : null
  check(
    `a pattern that backtracks without end is cut at the grep budget and read as the text it spells (${answer === null ? `no answer: status ${String(ran?.status)} signal ${String(ran?.signal)}` : `${answer.ms} ms`})`,
    answer !== null && answer.ms < 20_000 && JSON.stringify(answer.hung) === '[1]',
    answer !== null && answer.ms < 20_000 && JSON.stringify(answer.hung) === '[1]' ? '' : `${said.slice(0, 200)} ${(ran?.stderr ?? '').trim().split('\n').at(-1) ?? ''}; matchingLines in src/sessions/mneme/mnemeRetrieval.ts runs the scan under GREP_BUDGET_MS and falls back to the literal`,
  )
  check('and the next pattern in the same process is still read as a pattern', answer !== null && JSON.stringify(answer.after) === '[2,3]', answer !== null && JSON.stringify(answer.after) === '[2,3]' ? '' : said.slice(0, 200))
}

section('§5 memory off ⇒ zero writes (runtime probe)', 'in src/sessions/mneme/mnemeBuffer.ts appendObservation and src/sessions/mneme/mnemeConsolidate.ts maybeConsolidate must write nothing and return "memory off" while MERCURY_BARE is set')
{
  process.env.MERCURY_BARE = '1'
  const offDir = join(mkdtempSync(join(tmpdir(), 'mneme-off-')), 'library')
  const wrote = appendObservation({ text: 'should not land', source: 'proof' }, offDir)
  check('appendObservation returns false', wrote === false)
  check('no library dir created', !existsSync(offDir))
  const r = maybeConsolidate({ force: true, dir: offDir })
  check('consolidate refuses while off', !r.consolidated && r.reason === 'memory off')
  delete process.env.MERCURY_BARE
  check('ON dir still intact (the switch is live)', readFileSync(join(dir, 'library.json'), 'utf8').includes('seqCounter'))
}

section('§6 hostile content cannot make entries unparsable (signature hygiene)', 'in src/sessions/mneme/mnemeConsolidate.ts maybeConsolidate must flatten newlines in entry text (oneLine) and replace , < > in the source (sigSafe); readDocLines in src/sessions/mneme/mnemeRetrieval.ts must clamp an out-of-range from')
{
  const d6 = mkdtempSync(join(tmpdir(), 'mneme-hygiene-'))
  appendObservation({ text: 'line one\nline two, with commas', source: 'agent<x>, weird', topicHint: 'hygiene' }, d6)
  const r = maybeConsolidate({ force: true, dir: d6 })
  check('poisoned batch consolidates', r.consolidated, r.reason)
  const docs = listTopicDocs(d6)
  const live = docs.flatMap(dd => dd.sections.flatMap(s => s.entries))
  check('the observation survives as a LIVE, parsable entry', live.length === 1 && live[0]!.text.includes('line one line two'), JSON.stringify(live))
  check('source signature-safe after sanitize', live.length === 1 && live[0]!.source.length > 0 && !/[,<>]/.test(live[0]!.source), live[0]?.source ?? '')
  const rd = readDocLines(docs[0]!.slug, { from: 1e9, dir: d6 })
  check('readDocLines clamps a hostile from (no hang, sane range)', rd !== null && rd.from >= 1 && rd.to >= rd.from, JSON.stringify(rd ? { from: rd.from, to: rd.to } : null))
}

section('§7 reserved heading renamed · cross-doc supersede completed', 'in src/sessions/mneme/mnemeConsolidate.ts maybeConsolidate must rename a block headed History to notes and retire a superseded entry of another doc into the history of its own doc')
{
  const d7 = mkdtempSync(join(tmpdir(), 'mneme-xdoc-'))
  appendObservation({ text: 'fact alpha v1', source: 'src-a', topicHint: 'alpha' }, d7)
  check('seed consolidates', maybeConsolidate({ force: true, dir: d7 }).consolidated)
  const seedSeq = listTopicDocs(d7)[0]!.sections[0]!.entries[0]!.seq
  appendObservation({ text: 'fact alpha v2, now owned by beta', source: 'src-b', topicHint: 'beta' }, d7)
  const xdoc: MnemeRewriter = ({ rows }) => ({
    blocks: [{ topicSlug: 'beta', summary: 'beta facts', heading: 'History', entries: rows.map(row => ({ text: row.text, seq: row.seq, time: row.ts, source: row.source, supersedes: String(seedSeq) })) }],
  })
  const r = maybeConsolidate({ force: true, dir: d7, rewriter: xdoc })
  check('revision consolidates', r.consolidated, r.reason)
  const docs = listTopicDocs(d7)
  const alpha = docs.find(dd => dd.slug === 'alpha')
  const beta = docs.find(dd => dd.slug === 'beta')
  check('reserved heading renamed — the revision stays LIVE', !!beta && beta.sections.some(s => s.heading === 'notes' && s.entries.length === 1), JSON.stringify(beta?.sections.map(s => s.heading) ?? []))
  check(
    'cross-doc target retired into ITS OWN doc history with supersededBy',
    !!alpha && alpha.sections.every(s => s.entries.every(e => e.seq !== seedSeq)) && alpha.history.some(e => e.seq === seedSeq && e.supersededBy !== undefined),
    JSON.stringify(alpha?.history ?? []),
  )
}

console.log('\n' + '═'.repeat(76))
if (failures) {
  console.log(`❌ ${failures} MNEME LIFECYCLE PROOF FAILURE(S)`)
  process.exit(1)
}
console.log('✅ ALL MNEME LIFECYCLE PROOFS PASS')
