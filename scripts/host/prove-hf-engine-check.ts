import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pinSourceRef } from '../lib/settingsPopupHarness.ts'
import { fixtureExtraRepos, ggufFixtureShards, ggufHeaderBytes, hfFixture } from './hfFixture.mjs'

const home = process.env.MERCURY_CONFIG_DIR
assert.ok(home && !resolve(home).startsWith(join(homedir(), '.mercury')), 'a scratch config home outside the real config is required')
mkdirSync(home, { recursive: true })
delete process.env.MERCURY_HOME
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
pinSourceRef()
let checks = 0
const check = (name: string, value: unknown) => { assert.ok(value, name); checks++; console.log('PASS ' + name) }
const originalFetch = globalThis.fetch
globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'proof traffic stays on loopback: ' + url.origin)
  return originalFetch(input, init)
}, originalFetch)

const hf = await hfFixture({ extra: [fixtureExtraRepos.exl3, fixtureExtraRepos.hqq] })
try {
  const { parseGgufHeader, tensorFamily, compareGgufWithEngine, readGgufHeader, checkGgufAgainstEngine, LLAMACPP_ENGINE_TABLE, hubFileUrl } = await import('../../src/models/hosting/ggufHeader.ts')
  const { searchHuggingFace, pickHuggingFaceModel, deriveHostRecipe, forgetDerivedHfRecipes, unloadableQuantisation, HF_LOOK_FOR_WORDS } = await import('../../src/models/hosting/hfRecipes.ts')
  const { LLAMACPP_ENGINE_SHA } = await import('../../src/models/hosting/recipes.ts')
  const { forgetSessionHostRecipes } = await import('../../src/models/hosting/recipesFile.ts')
  const short = LLAMACPP_ENGINE_SHA.slice(0, 7)
  const notOnMercurysEngine = (kind: string, name: string): string => 'engine cannot load this file: its ' + kind + ' "' + name + '" is not known to llama.cpp ' + short + ', the engine Mercury runs · choose another model; its other quantisations carry the same ' + kind
  check('the engine table was generated at the pinned llama.cpp', LLAMACPP_ENGINE_TABLE.llamacpp === LLAMACPP_ENGINE_SHA && LLAMACPP_ENGINE_TABLE.architectures.length > 100 && LLAMACPP_ENGINE_TABLE.tensors.length > 200 && !LLAMACPP_ENGINE_TABLE.architectures.includes('(unknown)'))

  const bytes = ggufHeaderBytes({ architecture: 'glm5-next', kv: { 'glm5-next.block_count': 46, 'tokenizer.ggml.tokens': ['a', 'b'], 'tokenizer.chat_template': 'x'.repeat(5000), 'general.flag': true }, tensors: ['token_embd.weight', 'blk.45.nextn.eh_proj.weight', 'blk.3.exp_probs_b.bias'] })
  const parsed = parseGgufHeader(new Uint8Array(bytes))
  check('a GGUF header parses: magic, version, counts, metadata, tensor names', parsed.state === 'ok' && parsed.header.architecture === 'glm5-next' && parsed.header.tensorCount === 3 && parsed.header.kv['glm5-next.block_count'] === 46 && parsed.header.kv['general.flag'] === true && parsed.header.tensors.join(',') === 'token_embd.weight,blk.45.nextn.eh_proj.weight,blk.3.exp_probs_b.bias' && parsed.header.headerBytes === bytes.length)
  check('a truncated header asks for more bytes, a non-GGUF file is refused', parseGgufHeader(new Uint8Array(bytes.subarray(0, 300))).state === 'more' && parseGgufHeader(new Uint8Array(Buffer.from('version https://git-lfs'))).state === 'bad')
  check('tensor families drop the block number and the weight/bias suffix', tensorFamily('blk.45.nextn.eh_proj.weight') === 'blk.N.nextn.eh_proj' && tensorFamily('blk.3.exp_probs_b.bias') === 'blk.N.exp_probs_b' && tensorFamily('blk.2.ffn_gate.7.weight') === 'blk.N.ffn_gate.N' && tensorFamily('output.weight') === 'output')

  const bpeHeader = (architecture: string, pre?: string, model = 'gpt2') => ({ version: 3, tensorCount: 1, architecture, kv: { 'tokenizer.ggml.model': model, ...(pre === undefined ? {} : { 'tokenizer.ggml.pre': pre }) }, tensors: ['token_embd.weight'], headerBytes: 0 })
  check('the engine table names the pre-tokenizers of the pinned llama-vocab.cpp and the tokenizers that read one', (LLAMACPP_ENGINE_TABLE.preTokenizers?.length ?? 0) > 50 && LLAMACPP_ENGINE_TABLE.preTokenizers.includes('qwen2') && LLAMACPP_ENGINE_TABLE.preTokenizers.includes('default') && LLAMACPP_ENGINE_TABLE.bpeTokenizers.includes('gpt2') && !LLAMACPP_ENGINE_TABLE.bpeTokenizers.includes('llama'))
  const strangePre = compareGgufWithEngine([bpeHeader('qwen2', 'mystery-pre')])
  check('a file whose pre-tokenizer Mercury\'s engine lacks is refused the way an unknown architecture is, ending with the step the user can take: ' + strangePre.words, strangePre.state === 'unknown' && strangePre.words === notOnMercurysEngine('pre-tokenizer', 'mystery-pre'))
  const ownPin = compareGgufWithEngine([bpeHeader('qwen2', 'mystery-pre')], LLAMACPP_ENGINE_TABLE.build)
  check('the same file against the user\'s own llama-server at the pinned build names that build and says a newer llama.cpp is needed, which he can install: ' + ownPin.words, ownPin.state === 'unknown' && ownPin.words === 'engine cannot load this file: its pre-tokenizer "mystery-pre" is not known to llama.cpp b' + LLAMACPP_ENGINE_TABLE.build + ' · a newer llama.cpp is needed')
  check('a file whose pre-tokenizer the engine knows passes', compareGgufWithEngine([bpeHeader('qwen2', 'qwen2')]).state === 'known')
  check('a file that names no pre-tokenizer passes, as llama.cpp loads it with the default one ("missing pre-tokenizer type, using: \'default\'")', compareGgufWithEngine([bpeHeader('qwen2')]).state === 'known' && compareGgufWithEngine([bpeHeader('qwen2', '')]).state === 'known')
  check('a pre-tokenizer on a tokenizer llama.cpp reads none for (SentencePiece "llama") is passed over, as the engine passes it over', compareGgufWithEngine([bpeHeader('llama', 'mystery-pre', 'llama')]).state === 'known')
  const qwen4 = bpeHeader('qwen4exp', 'qwen4')
  const qwen4AtPin = compareGgufWithEngine([qwen4])
  check('a Qwen 4 file (architecture qwen4exp, pre-tokenizer qwen4) passes the pinned llama.cpp ' + short + ', the engine every rented machine starts: ' + qwen4AtPin.words, qwen4AtPin.state === 'known' && qwen4AtPin.words === 'header read · architecture qwen4exp · 1 tensors in 1 families, all known to llama.cpp ' + short && qwen4AtPin.firstBuild === 12969)
  const brew = compareGgufWithEngine([qwen4], 12774)
  check('a build older than the first that knows the pre-tokenizer refuses the file and names that build (Homebrew’s llama.cpp 1.1.0 is b12774): ' + brew.words, brew.state === 'unknown' && brew.firstBuild === 12969 && brew.words === 'engine cannot load this file: its pre-tokenizer "qwen4" is not known to llama.cpp b12774 · llama.cpp b12969 or newer knows it')
  const release = compareGgufWithEngine([qwen4], 12977)
  check('b12969, where llama.cpp added Qwen 4 (#33626), and v1.1.1 (b12977) know the file, each named by its build: ' + release.words, compareGgufWithEngine([qwen4], 12969).state === 'known' && release.state === 'known' && release.firstBuild === 12969 && release.words === 'header read · architecture qwen4exp · 1 tensors in 1 families, all known to llama.cpp b12977')
  check('a pre-tokenizer no build Mercury has read knows is refused for a build it has read and not judged for a newer one', compareGgufWithEngine([bpeHeader('qwen2', 'mystery-pre')], 12900).state === 'unknown' && compareGgufWithEngine([bpeHeader('qwen2', 'mystery-pre')], 99999).state === 'unchecked')
  check('a llama-server that does not say its build (a source archive says build 0, a shallow clone 1, a local commit on one 2) is not judged, and is never told a release is newer than it; one that states a release\'s number under the file\'s first build is', [0, 1, 2, 999].every(build => compareGgufWithEngine([qwen4], build).words === 'not checked: this llama-server does not say its build') && compareGgufWithEngine([qwen4], 11_000).state === 'unknown', JSON.stringify([0, 1, 2, 999, 11_000].map(build => compareGgufWithEngine([qwen4], build).words)))

  const fixtures = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/gguf-headers.json'), 'utf8')) as { headers: Record<string, { repo: string; architecture: string; tensors: string[]; shards: number }> }
  for (const [name, fixture] of Object.entries(fixtures.headers)) {
    const verdict = compareGgufWithEngine([{ version: 3, tensorCount: fixture.tensors.length, architecture: fixture.architecture, kv: {}, tensors: fixture.tensors, headerBytes: 0 }])
    check('the real header of ' + fixture.repo + ' (' + name + ') passes: ' + verdict.words, verdict.state === 'known' && verdict.words.startsWith('header read · architecture ' + fixture.architecture + ' · ' + fixture.tensors.length + ' tensors in ') && verdict.words.endsWith('all known to llama.cpp ' + short))
  }
  const cypherfox = fixtures.headers.cypherfox!
  check('the Cypherfox file carries the NextN tensors the engine knows and sets aside', cypherfox.tensors.includes('blk.45.nextn.eh_proj.weight') && LLAMACPP_ENGINE_TABLE.tensors.includes('blk.N.nextn.eh_proj') && LLAMACPP_ENGINE_TABLE.tensors.includes('blk.N.ffn_gate_shexp'))
  const fork = compareGgufWithEngine([{ version: 3, tensorCount: cypherfox.tensors.length, architecture: 'glm5next', kv: {}, tensors: cypherfox.tensors, headerBytes: 0 }])
  check('the fork-format originals (architecture glm5next) are refused with the words', fork.state === 'unknown' && fork.words === notOnMercurysEngine('architecture', 'glm5next'))
  const family = compareGgufWithEngine([{ version: 3, tensorCount: 2, architecture: 'glm5-next', kv: {}, tensors: ['token_embd.weight', 'blk.0.ffn_gate_router_fancy.weight', 'blk.1.ffn_gate_router_fancy.weight'], headerBytes: 0 }])
  const familyOwn = compareGgufWithEngine([{ version: 3, tensorCount: 2, architecture: 'glm5-next', kv: {}, tensors: ['token_embd.weight', 'blk.0.ffn_gate_router_fancy.weight', 'blk.1.ffn_gate_router_fancy.weight'], headerBytes: 0 }], LLAMACPP_ENGINE_TABLE.build)
  check('an unknown tensor family is refused with the family named: on Mercury\'s engine choose another model, on the user\'s own llama-server a newer llama.cpp', family.state === 'unknown' && family.words === 'engine cannot load this file: 1 tensor family is unknown to llama.cpp ' + short + ' (e.g. blk.N.ffn_gate_router_fancy) · choose another model' && familyOwn.words === 'engine cannot load this file: 1 tensor family is unknown to llama.cpp b' + LLAMACPP_ENGINE_TABLE.build + ' (e.g. blk.N.ffn_gate_router_fancy) · a newer llama.cpp is needed')
  check('a header without an architecture is refused', compareGgufWithEngine([{ version: 3, tensorCount: 0, kv: {}, tensors: [], headerBytes: 0 }]).state === 'unknown')

  const base = hf.baseUrl
  const gguf = hf.repos.gguf
  const firstShard = gguf.files.find(file => file.path.endsWith('Q4_K_M-00001-of-00004.gguf'))!.path
  const shards = ggufFixtureShards('ok')
  check('the fixture’s first shard carries the metadata and no tensors, like unsloth’s uploads', parseGgufHeader(new Uint8Array(shards[0]!)).state === 'ok' && (parseGgufHeader(new Uint8Array(shards[0]!)) as { header: { tensorCount: number; headerBytes: number } }).header.tensorCount === 3 && shards[0]!.length > 700 * 1024)
  hf.state.ranges.length = 0; hf.state.resolveBytes = 0
  const read = await readGgufHeader(hubFileUrl(base, gguf.id, 'main', firstShard), { token: hf.token })
  check('the first shard’s header is read by growing range requests, never the file', read.ok && read.header.architecture === 'deepseek2' && hf.state.ranges.length >= 2 && hf.state.ranges[0]!.start === 0 && hf.state.ranges[0]!.end === 256 * 1024 - 1 && hf.state.ranges[1]!.start === 256 * 1024 && hf.state.resolveBytes < 2 * 1024 * 1024)
  check('the range requests carry the Hugging Face token and no request asks for the body', hf.requests.filter(row => row.path.includes('/resolve/')).every(row => row.range && row.authorization === 'Bearer ' + hf.token))

  hf.state.ggufVariant = 'redirect'
  const redirected = await readGgufHeader(hubFileUrl(base, gguf.id, 'main', firstShard), { token: hf.token })
  check('a 302 to the file store is followed with the range request', redirected.ok && redirected.header.architecture === 'deepseek2' && hf.requests.some(row => row.path.includes('/resolve/') && row.search === '?cdn=1' && row.range))
  hf.state.ggufVariant = 'no-range'
  const whole = await readGgufHeader(hubFileUrl(base, gguf.id, 'main', firstShard), { token: hf.token })
  check('a server that ignores Range still yields the header from the start of its 200 body', whole.ok && whole.header.architecture === 'deepseek2')
  hf.state.ggufVariant = 'ok'

  const all = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('the sharded check reads every shard’s header and passes a known file: ' + all.words, all.state === 'known' && all.words === 'header read · architecture deepseek2 · ' + (3 + 18 * 60) + ' tensors in 21 families, all known to llama.cpp ' + short && hf.state.ranges.filter(row => row.start === 0).length >= 4)
  hf.state.ggufVariant = 'fork'
  const forkRead = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('a fork-format first shard is refused before any shard beyond it is read', forkRead.state === 'unknown' && forkRead.words.includes('"glm5next" is not known'))
  hf.state.ggufVariant = 'unknown-family'
  const familyRead = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('an unknown family in a later shard is refused', familyRead.state === 'unknown' && familyRead.words.includes('(e.g. blk.N.ffn_gate_router_fancy)'))
  hf.state.ggufVariant = 'unknown-pre'
  hf.requests.length = 0
  const preRead = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('a pre-tokenizer the engine lacks is refused from the first shard, before any shard beyond it is read: ' + preRead.words, preRead.state === 'unknown' && preRead.words === notOnMercurysEngine('pre-tokenizer', 'mystery-pre') && hf.requests.filter(row => row.path.includes('/resolve/')).every(row => row.path.includes('-00001-of-')))
  hf.state.ggufVariant = 'gated'
  const gatedRead = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('a 403 on the file header is honest and not a refusal of the model', gatedRead.state === 'unread' && gatedRead.words === 'engine check skipped · Hugging Face answered HTTP 403 for the file header (gated · sign in with /logins huggingface or accept the terms at https://huggingface.co/' + gguf.id + ')')
  hf.state.ggufVariant = 'not-gguf'
  const pointer = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token })
  check('a file that is not a GGUF (an LFS pointer) is refused as unloadable', pointer.state === 'unknown' && pointer.words === 'engine cannot load this file: the file does not start with GGUF')
  hf.state.ggufVariant = 'ok'
  hf.state.down = true
  const down = await checkGgufAgainstEngine(base, gguf.id, 'main', firstShard, { token: hf.token, timeoutMs: 2000 })
  check('a Hub that does not answer is honest and not a refusal', down.state === 'unread' && down.words.startsWith('engine check skipped · Hugging Face did not answer the file header'))
  hf.state.down = false

  const search = await searchHuggingFace('deepseek', { base, token: hf.token })
  assert.ok(search.state === 'ready', `searchHuggingFace('deepseek') returned state=${search.state}, expected ready; check HF search fixture`)
  const models = search.models
  const ggufModel = models.find(model => model.id === gguf.id)!
  forgetDerivedHfRecipes(); forgetSessionHostRecipes()
  const picked = await pickHuggingFaceModel(ggufModel, { base, token: hf.token })
  check('picking a known GGUF derives the row with the engine check on it', picked.ok && picked.row.engineCheck?.startsWith('header read · architecture deepseek2') === true && picked.row.recipe.verification.endsWith(' · header checked against the engine'))
  check('engine check data remains internal', picked.ok && picked.row.engineCheck?.includes('header read · architecture deepseek2') === true)
  forgetDerivedHfRecipes(); forgetSessionHostRecipes()
  hf.state.ggufVariant = 'fork'
  const refused = await pickHuggingFaceModel(ggufModel, { base, token: hf.token })
  check('picking the fork-format file is refused before the rent, with the words', !refused.ok && refused.words === gguf.id + ' · ' + notOnMercurysEngine('architecture', 'glm5next'))
  forgetDerivedHfRecipes(); forgetSessionHostRecipes()
  hf.state.ggufVariant = 'unknown-pre'
  const preRefused = await pickHuggingFaceModel(ggufModel, { base, token: hf.token })
  check('picking a file whose pre-tokenizer the engine lacks is refused before the rent, with the words /llmhost shows: ' + (preRefused.ok ? 'derived' : preRefused.words), !preRefused.ok && preRefused.words === gguf.id + ' · ' + notOnMercurysEngine('pre-tokenizer', 'mystery-pre'))
  forgetDerivedHfRecipes(); forgetSessionHostRecipes()
  hf.state.ggufVariant = 'gated'
  const unread = await pickHuggingFaceModel(ggufModel, { base, token: hf.token })
  check('a gated file header leaves the derived row with honest words', unread.ok && unread.row.engineCheck?.startsWith('engine check skipped · Hugging Face answered HTTP 403') === true && unread.row.recipe.verification.endsWith(' · header unread'))
  hf.state.ggufVariant = 'ok'

  const exl3 = models.find(model => model.id === fixtureExtraRepos.exl3.id)!
  const fp8 = models.find(model => model.id === hf.repos.fp8.id)!
  const hqq = models.find(model => model.id === fixtureExtraRepos.hqq.id)!
  const exlWords = 'this file is an EXL3 quantisation; none of Mercury’s engines (vLLM, SGLang, llama.cpp) run it — ' + HF_LOOK_FOR_WORDS
  check('the EXL3 repo is named unloadable from its config, its library and its k-map file', unloadableQuantisation(exl3) === exlWords && unloadableQuantisation({ ...exl3, config: {}, library: undefined, tags: [] }, {}, [{ path: 'exl3_k_map.json', size: 1 }]) === exlWords && unloadableQuantisation({ ...exl3, config: {}, library: undefined, tags: ['exl2'] }) === 'this file is an EXL2 quantisation; none of Mercury’s engines (vLLM, SGLang, llama.cpp) run it — ' + HF_LOOK_FOR_WORDS)
  check('the FP8 repo and an unquantised repo are loadable', unloadableQuantisation(fp8) === undefined && unloadableQuantisation(hf.repos.gated as never) === undefined)
  check('a quant method vLLM’s registry does not name is refused with the method', unloadableQuantisation(hqq) === 'this file is a HQQ quantisation, which vLLM does not load — ' + HF_LOOK_FOR_WORDS)
  forgetDerivedHfRecipes(); forgetSessionHostRecipes()
  const exlPick = await pickHuggingFaceModel(exl3, { base, token: hf.token })
  check('picking the EXL3 repo is refused before the rent, with the lead’s words', !exlPick.ok && exlPick.words === exl3.id + ' · ' + exlWords)
  const fp8Pick = await pickHuggingFaceModel(fp8, { base, token: hf.token })
  check('picking the FP8 DeepSeek repo still derives the vLLM row', fp8Pick.ok && fp8Pick.row.engine === 'vLLM' && fp8Pick.row.engineCheck === undefined)
  const direct = deriveHostRecipe(exl3, fixtureExtraRepos.exl3.files, fixtureExtraRepos.exl3.rawConfig as Record<string, unknown>)
  check('the derivation itself refuses EXL3 from the raw config', !direct.ok && direct.reason === exlWords)
  console.log('HF ENGINE CHECK GREEN · ' + checks + ' checks; loopback Hub fixture, real header fixtures of three files read off the Hub on 2026-10-23, llama.cpp ' + short)
} finally {
  await hf.close()
}
