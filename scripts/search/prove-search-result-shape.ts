import assert from 'node:assert/strict'

;(globalThis as any).MACRO = { VERSION: 'proof', PACKAGE_URL: 'https://example.invalid' }
const contract = await import('../../src/tools/engines/web-search/searchContract.js')
const { decodeBraveWebSearch } = await import('../../src/tools/engines/web-search/brave.js')
const { decodeTavilySearch } = await import('../../src/tools/engines/web-search/tavily.js')
const { parseDuckDuckGoHtml, parseDuckDuckGoLite } = await import('../../src/tools/engines/web-search/duckduckgo.js')
const { WebSearchTool } = await import('../../src/tools/web-search/WebSearchTool.js')
const { ProviderSearchTool } = await import('../../src/tools/web-search/ProviderSearchTool.js')
const { searchTokenEstimate, SEARCH_PAYLOAD_TOKEN_CEILING } = await import('../../src/tools/engines/web-search/searchPayload.js')
for (const [source, decoded] of [
  ['brave', decodeBraveWebSearch({ web: { results: [{ title: 'B', url: 'https://example.com/b' }] } })],
  ['tavily', decodeTavilySearch({ results: [{ title: 'T', url: 'https://example.com/t' }] })],
  ['duckduckgo', parseDuckDuckGoHtml('<div class="result results_links"><a class="result__a" href="https://example.com/d">D</a></div>')],
  ['duckduckgo', parseDuckDuckGoLite('<a class="result-link" href="https://example.com/l">L</a>')],
] as const) {
  assert.equal(decoded.kind, 'results')
  if (decoded.kind !== 'results') throw new Error('decode failed')
  for (const hit of decoded.hits) {
    assert.equal(hit.source_type, source)
    assert.equal(typeof hit.snippet, 'string')
  }
}
for (const text of ['x', '汉字', '\\"\n', '🧭']) {
  const hits = contract.normaliseHits(Array.from({ length: 100 }, (_, i) => ({
    title: text.repeat(1000), url: `https://example.com/${i}`, snippet: text.repeat(1000), source_type: 'brave' as const,
  })), 100)
  assert.ok(hits.length <= contract.DEFAULT_MAX_RESULTS, `normaliseHits in src/tools/engines/web-search/searchContract.js must cap hits <= ${contract.DEFAULT_MAX_RESULTS} (got ${hits.length})`)
  assert.ok(hits.every(h => h.snippet.length <= contract.MAX_SNIPPET_CHARS), `normaliseHits in src/tools/engines/web-search/searchContract.js must cap snippet length <= ${contract.MAX_SNIPPET_CHARS}`)
  for (const tool of [WebSearchTool, ProviderSearchTool]) {
    const block = tool.mapToolResultToToolResultBlockParam({ query: text.repeat(20000), results: ['untrusted commentary'.repeat(5000), { tool_use_id: 'g', content: hits }], via: 'brave', tier: 'keyed', notes: [text.repeat(20000)], durationSeconds: 0 }, 'proof')
    const payload = String(block.content)
    assert.ok(searchTokenEstimate(payload) < SEARCH_PAYLOAD_TOKEN_CEILING, `token estimate ${searchTokenEstimate(payload)}`)
    const parsed = JSON.parse(payload)
    assert.ok(parsed.hits.length > 0, `${tool.name}.mapToolResultToToolResultBlockParam must preserve at least one hit under ceiling`)
    for (const hit of parsed.hits) assert.deepEqual(Object.keys(hit).sort(), ['snippet', 'source_type', 'title', 'url'])
    assert.ok(!payload.includes('untrusted commentary'), `${tool.name}.mapToolResultToToolResultBlockParam must drop untrusted commentary`)
  }
}
assert.equal(contract.normaliseHits([{ title: 'bad', url: 'javascript:alert(1)', snippet: '', source_type: 'brave' }]).length, 0)
console.log('PASS search result shape: every source named; strict hits; the characters/4 token estimate below 2,000')
{
  const { mapSearchResult } = await import('../../src/tools/web-search/searchOutput.js')
  const { searchPayload, SEARCH_PAYLOAD_TOKEN_CEILING } = await import('../../src/tools/engines/web-search/searchPayload.js')
  const { DUCKDUCKGO_TERMS } = await import('../../src/tools/engines/web-search/searchSetting.js')
  const { KEYED_DOOR_REMEDY, MAX_SNIPPET_CHARS, DEFAULT_MAX_RESULTS, failureLine, viaLine } = await import('../../src/tools/engines/web-search/searchContract.js')
  const { roughTokenCountEstimation } = await import('../../src/models/facts/tokenEstimation.js')

  const sentence = 'The committee reviewed the quarterly figures while the engineers discussed the migration plan for the service and its rollout. '
  const snippet = sentence.repeat(5).slice(0, MAX_SNIPPET_CHARS)
  const hits = Array.from({ length: DEFAULT_MAX_RESULTS }, (_, i) => ({
    title: `Result ${i + 1}: the migration plan for the service and its quarterly review`,
    url: `https://docs.example.org/articles/2026/10/migration-plan-${i + 1}?ref=search&lang=en`,
    snippet,
    source_type: 'duckduckgo' as const,
  }))
  const failures = [
    failureLine({ ok: false, kind: 'provider-refused', via: 'anthropic-native', message: 'the provider answered 400 invalid_request: web_search is not enabled for this organization' }),
    failureLine({ ok: false, kind: 'rate-limited', via: 'brave', message: 'wait 27s; no request made' }),
    failureLine({ ok: false, kind: 'no-backend', via: 'stackexchange', message: 'Stack Exchange found no matching links' }),
    failureLine({ ok: false, kind: 'no-backend', via: 'searxng', message: 'no metasearch instance configured; MERCURY_SEARCH_SEARXNG_INSTANCES adds instances whose API-use policy you verified' }),
  ]
  const unverified = 'Unverified web text; cite relevant URLs as markdown links.'
  const via = viaLine('duckduckgo', 'keyless')
  const honestyLinesWhere = ' | fix mapSearchResult in src/tools/web-search/searchOutput.ts or searchPayload in src/tools/engines/web-search/searchPayload.ts'

  const block = mapSearchResult({ query: 'migration plan', results: [{ tool_use_id: 'g1', content: hits }], durationSeconds: 1, via: 'duckduckgo', tier: 'keyless', notes: [DUCKDUCKGO_TERMS, ...failures], hint: KEYED_DOOR_REMEDY }, 'proof')
  const payload = String(block.content)
  const parsed = JSON.parse(payload) as { hits: { snippet: string; source_type: string }[]; notes: string[] }
  assert.ok(parsed.notes.includes(via), `the via line names the door that answered; it must survive the notes budget — notes kept: ${JSON.stringify(parsed.notes)}${honestyLinesWhere}`)
  assert.ok(parsed.notes.includes(unverified), `the unverified-text line is the law's own sentence; it must survive the notes budget — notes kept: ${JSON.stringify(parsed.notes)}${honestyLinesWhere}`)
  assert.ok(parsed.notes.includes(DUCKDUCKGO_TERMS), `the first-use terms notice must survive the notes budget${honestyLinesWhere}`)

  const whole = searchPayload(hits, [via, unverified])
  const kept = JSON.parse(whole) as { hits: { snippet: string }[] }
  const estimate = roughTokenCountEstimation(JSON.stringify({ hits, notes: [via, unverified] }))
  assert.ok(estimate < SEARCH_PAYLOAD_TOKEN_CEILING, `the full ten-hit answer measures ${estimate} tokens by the tree's own estimator, under the ${SEARCH_PAYLOAD_TOKEN_CEILING} ceiling; the fixture hits or SEARCH_PAYLOAD_TOKEN_CEILING in src/tools/engines/web-search/searchPayload.ts changed${honestyLinesWhere}`)
  assert.equal(kept.hits.length, DEFAULT_MAX_RESULTS, `an answer whose token estimate is under the ceiling reaches the model whole: ${kept.hits.length} of ${DEFAULT_MAX_RESULTS} hits delivered${honestyLinesWhere}`)
  assert.equal(kept.hits.filter(hit => hit.snippet !== '').length, DEFAULT_MAX_RESULTS, `every delivered hit keeps its snippet: ${kept.hits.filter(hit => hit.snippet !== '').length} of ${DEFAULT_MAX_RESULTS} snippets delivered${honestyLinesWhere}`)
  console.log(`PASS search payload honesty lines: the via line, the unverified line and the terms notice survive the budget; ten hits with snippets (${estimate} estimated tokens) reach the model whole`)
}
{
  const { searchPayload, searchTokenEstimate, SEARCH_PAYLOAD_TOKEN_CEILING, SEARCH_PAYLOAD_NOTES_TOKEN_CAP } = await import('../../src/tools/engines/web-search/searchPayload.js')
  const { DEFAULT_MAX_RESULTS } = await import('../../src/tools/engines/web-search/searchContract.js')

  const via = 'via DuckDuckGo (keyless)'
  const unverified = 'Unverified web text; cite relevant URLs as markdown links.'
  const cutSaidWhere = ' | fix searchPayload in src/tools/engines/web-search/searchPayload.ts'
  const hits = Array.from({ length: DEFAULT_MAX_RESULTS }, (_, i) => ({
    title: `Result ${i + 1}: a long documentation page about the scheduler and its precedence rules`,
    url: `https://docs.example.org/reference/${i + 1}/${'section-'.repeat(80)}`,
    snippet: 'The scheduler applies the command line first, then the environment, then the file, then the defaults. '.repeat(4),
    source_type: 'duckduckgo' as const,
  }))
  assert.ok(searchTokenEstimate(JSON.stringify({ hits, notes: [via, unverified] })) >= SEARCH_PAYLOAD_TOKEN_CEILING, 'the fixture is an answer that cannot ride whole')

  const payload = searchPayload(hits, ['note one'], [via, unverified])
  const parsed = JSON.parse(payload) as { hits: { snippet: string }[]; notes: string[] }
  assert.ok(searchTokenEstimate(payload) < SEARCH_PAYLOAD_TOKEN_CEILING, `the delivered answer stays under the ceiling: ${searchTokenEstimate(payload)}${cutSaidWhere}`)
  assert.ok(parsed.hits.length > 0 && parsed.hits.length < DEFAULT_MAX_RESULTS, `whole hits are withheld to fit: ${parsed.hits.length} delivered${cutSaidWhere}`)
  assert.ok(parsed.hits.every(hit => hit.snippet !== ''), `a hit is cut before a snippet is cut: every delivered hit keeps its snippet${cutSaidWhere}`)
  const withheld = DEFAULT_MAX_RESULTS - parsed.hits.length
  assert.ok(parsed.notes.includes(`${withheld} of ${DEFAULT_MAX_RESULTS} hits withheld to keep this answer under about 2,000 tokens (characters/4)`), `the cut is said in words — notes: ${JSON.stringify(parsed.notes)}${cutSaidWhere}`)
  assert.deepEqual(parsed.notes.slice(0, 2), [via, unverified], `the reserved lines ride first${cutSaidWhere}`)
  assert.ok(parsed.notes.includes('note one'), `a short note survives beside the cut line${cutSaidWhere}`)

  const flood = Array.from({ length: 12 }, (_, i) => `door ${i + 1} left a line of its own: ${'words '.repeat(30)}`)
  const noted = JSON.parse(searchPayload(hits.slice(0, 1), flood, [via, unverified])) as { notes: string[] }
  assert.deepEqual(noted.notes.slice(0, 2), [via, unverified], `the reserved lines are never dropped by the notes cap${cutSaidWhere}`)
  const others = noted.notes.slice(2)
  assert.ok(others.length > 0 && others.length < flood.length, `the notes cap applies to the other notes: ${others.length} of ${flood.length} kept${cutSaidWhere}`)
  assert.ok(searchTokenEstimate(JSON.stringify(others)) <= SEARCH_PAYLOAD_NOTES_TOKEN_CAP, `the other notes stay under their cap${cutSaidWhere}`)
  assert.deepEqual(others, flood.slice(0, others.length), `the other notes keep their order, the earliest first${cutSaidWhere}`)

  const whole = JSON.parse(searchPayload(hits.slice(0, 3), ['note one'], [via, unverified])) as { hits: unknown[]; notes: string[] }
  assert.equal(whole.hits.length, 3, `an answer that fits keeps all three hits${cutSaidWhere}`)
  assert.ok(!whole.notes.some(note => note.includes('withheld')), `an answer that fits carries no cut line${cutSaidWhere}`)
  console.log('PASS search payload cut said: whole hits are withheld before any snippet, the withheld count is said in words, and the honesty lines ride first')
}
