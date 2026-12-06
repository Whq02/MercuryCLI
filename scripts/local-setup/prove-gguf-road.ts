import { loopbackFetch } from './fixtures/loopbackFetch.ts'
import { proofHome } from '../lib/hermetic.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ggufHeaderBytes } from '../host/hfFixture.mjs'
import { boxScriptText } from '../host/bankDownloadFixture.ts'
import { ggufBytes, qwen4Header } from './fixtures/ggufFixture.mjs'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
delete process.env.MERCURY_LOCAL_BASE_URL
const { runGgufChecklist } = await import('../../src/models/local-setup/ggufRoad.ts')
const { listGgufModels } = await import('../../src/models/local-setup/ggufModels.ts')
const { bankState, bankedHostRecipes, rememberBankFolder } = await import('../../src/models/hosting/bank.ts')
const { reconcileRecord, stopService } = await import('../../src/tools/engines/project-services/serviceManager.ts')
const { discoverLocalServers } = await import('../../src/models/roads/local/localDiscovery.ts')
const { ggufServerRoots } = await import('../../src/models/local-setup/ggufServers.ts')
const { foundGgufs } = await import('../../src/models/local-setup/ggufFound.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
type GgufSetupIo = import('../../src/models/local-setup/ggufRoad.ts').GgufSetupIo
type GgufPick = import('../../src/models/local-setup/ggufRoad.ts').GgufPick
type SetupAsk = import('../../src/models/local-setup/ggufRoad.ts').SetupAsk
type SetupAnswer = import('../../src/models/local-setup/ggufRoad.ts').SetupAnswer
type ChecklistEvent = import('../../src/models/local-setup/ggufRoad.ts').ChecklistEvent
const GiB = 1024 ** 3
const METAL = 38_338 * 1024 ** 2
const repo = 'fixture/Any-GGUF'
const revision = 'b'.repeat(40)
const bytes = Buffer.concat([ggufHeaderBytes({ architecture: 'qwen35moe', kv: { 'qwen35moe.block_count': 41, 'qwen35moe.nextn_predict_layers': 1, 'qwen35moe.context_length': 131072, 'qwen35moe.attention.head_count': 16, 'qwen35moe.attention.head_count_kv': 2, 'qwen35moe.embedding_length': 2048, 'qwen35moe.full_attention_interval': 4 }, tensors: ['blk.0.attn_norm.weight', 'blk.40.nextn.eh_proj.weight'] }), Buffer.alloc(64, 7)])
const projector = Buffer.from('projector fixture')
const files = [
  { path: 'Any-Q6_K.gguf', data: bytes, size: bytes.length },
  { path: 'Any-BF16.gguf', data: bytes, size: 200e9 },
  { path: 'mmproj-BF16.gguf', data: projector, size: projector.length },
]
const hits: string[] = []
let gated = false
let hostilePage = false
const hub = createServer((req, res) => {
  hits.push(req.url!)
  const url = new URL(req.url!, 'http://127.0.0.1')
  const json = (data: unknown): void => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)) }
  if (gated) { res.writeHead(403).end(); return }
  if (url.pathname === '/api/models/' + repo) { json({ sha: revision }); return }
  if (url.pathname === '/api/models/' + repo + '/tree/' + revision) {
    if (hostilePage) res.setHeader('link', '<http://example.invalid/escape>; rel="next"')
    json(files.map(file => ({ type: 'file', path: file.path, size: file.size, lfs: { size: file.size, oid: createHash('sha256').update(file.data).digest('hex') } })))
    return
  }
  const file = files.find(file => url.pathname === '/' + repo + '/resolve/' + revision + '/' + file.path)
  if (file) { res.writeHead(206); res.end(file.data); return }
  res.writeHead(404).end()
})
await new Promise<void>(resolve => hub.listen(0, '127.0.0.1', resolve))
const hubBase = 'http://127.0.0.1:' + (hub.address() as { port: number }).port
const probe = createServer()
await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
const port = (probe.address() as { port: number }).port
await new Promise<void>(resolve => probe.close(() => resolve()))
const folder = rememberBankFolder(join(proofHome, 'bank'))
const destination = join(folder, repo.replaceAll('/', '--'))
const capture = join(proofHome, 'server.jsonl')
let downloads = 0
let interrupt = true
let switched = ''
const bankRunner: GgufSetupIo['bankRunner'] = {
  tunnel() { throw new Error('no tunnel') },
  async run(command, args) {
    downloads++
    const script = boxScriptText(command, args)
    assert.ok(script.includes('--revision') && script.includes(revision), `src/models/local-setup/ggufRoad.ts download command missing --revision ${revision}: ${script.slice(0, 140)}`)
    assert.ok(script.includes('Any-Q6_K.gguf') && script.includes('mmproj-BF16.gguf'), `src/models/local-setup/ggufRoad.ts download command missing selected gguf/mmproj: ${script.slice(0, 140)}`)
    assert.ok(!script.includes('Any-BF16.gguf'), `src/models/local-setup/ggufRoad.ts download command unexpectedly requested unselected Any-BF16.gguf: ${script.slice(0, 140)}`)
    mkdirSync(destination, { recursive: true })
    const partial = join(destination, '.partial')
    if (interrupt) { writeFileSync(partial, bytes.subarray(0, 32)); interrupt = false; throw new Error('fixture connection closed') }
    assert.equal(readFileSync(partial).length, 32)
    writeFileSync(join(destination, files[0]!.path), bytes)
    writeFileSync(join(destination, files[2]!.path), projector)
    return ''
  },
}
const io: GgufSetupIo = { fetchImpl: loopbackFetch, hubBase, bankRunner, home: proofHome, configHome: proofHome, cwd: proofHome, platform: 'darwin', totalMemoryBytes: 48 * GiB, machine: { limitBytes: 36 * GiB, source: 'the proof' }, availableMemory: async () => 40 * GiB, serverCommand: process.execPath, serverArgs: [join(import.meta.dir, 'fixtures/gguf-server.mjs'), '--capture', capture], port, startWaitMs: 5000, currentModel: () => 'local/old', focusedConnector: () => ({ carrier: 'daemon', setModel: async setting => { switched = setting!; return { state: 'applied' } } }), persist: () => ({ sentence: 'saved' }), writeWindow: () => {} }
interface Run { done: Extract<ChecklistEvent, { type: 'done' }>; lines: Record<string, { state: string; words: string }>; asks: SetupAsk[] }
const engineAsked: string[] = []
const keep = (ask: SetupAsk): SetupAnswer => {
  if (ask.line !== 'engine') return { value: ask.choices[0]!.value }
  engineAsked.push(ask.words)
  return 'stop'
}
async function run(pick: GgufPick, answer: (ask: SetupAsk) => SetupAnswer = keep, overrides: Partial<GgufSetupIo> = {}, abortAt?: (event: ChecklistEvent) => boolean): Promise<Run> {
  const controller = new AbortController()
  const lines: Run['lines'] = {}
  const asks: SetupAsk[] = []
  let done: Run['done'] | undefined
  for await (const event of runGgufChecklist(pick, async ask => { asks.push(ask); return answer(ask) }, { ...io, ...overrides, signal: controller.signal })) {
    if (event.type === 'line') lines[event.line] = { state: event.state, words: event.words }
    if (event.type === 'done') done = event
    if (abortAt?.(event) === true) controller.abort()
  }
  assert.ok(done, 'src/models/local-setup/ggufRoad.ts runGgufChecklist ended without a done event')
  return { done, lines, asks }
}
const finalStates = (row: Run): string => ['model', 'engine', 'window', 'start', 'prove'].map(line => `${line}:${row.lines[line]?.state}`).join(' ')
try {
  const listing = await listGgufModels(repo, { base: hubBase, machineBytes: io.totalMemoryBytes!, platform: 'darwin' })
  assert.equal(listing.models.length, 2)
  assert.equal(listing.revision, revision)
  const selected = listing.models.find(model => model.recipe.weightFile === 'Any-Q6_K.gguf')!
  const tooBig = listing.models.find(model => model.recipe.weightFile === 'Any-BF16.gguf')!
  assert.equal(selected.recipe.mmproj, 'mmproj-BF16.gguf')
  assert.equal(selected.recipe.weightManifest!.files.length, 2)
  assert.ok(selected.fit?.fits, `src/models/local-setup/ggufModels.ts expected Any-Q6_K.gguf to fit 48GB, got ${JSON.stringify(selected.fit)}`)
  assert.equal(tooBig.fit?.fits, false)
  assert.ok(hits.every(hit => !hit.includes('/resolve/main/')), `src/models/local-setup/ggufModels.ts hit unpinned /resolve/main/: ${hits.join(', ')}`)
  console.log('PASS pinned repository tree, all GGUF sizes, fit and projector')
  const pick: GgufPick = { kind: 'hub', repo, revision: listing.revision, model: selected, projectors: listing.projectors }
  const denied = await run(pick, () => 'stop')
  assert.equal(denied.done.reason, 'stopped')
  assert.ok(denied.asks.some(ask => ask.line === 'model' && ask.choices.some(choice => choice.value === 'pull')), `src/models/local-setup/ggufRoad.ts asked no consent before the pull: ${JSON.stringify(denied.asks)}`)
  assert.equal(downloads, 0)
  assert.equal(switched, '')
  const notFit = await run({ ...pick, model: tooBig })
  assert.equal(notFit.done.reason, 'ended')
  assert.equal(notFit.lines.model?.state, 'failed', `src/models/local-setup/ggufRoad.ts let a file that does not fit past the model line: ${finalStates(notFit)}`)
  assert.equal(notFit.asks.length, 0, `src/models/local-setup/ggufRoad.ts asked before saying the file does not fit: ${JSON.stringify(notFit.asks)}`)
  assert.equal(downloads, 0)
  console.log('PASS consent and memory fit precede download and launch')
  const broken = await run(pick)
  assert.equal(broken.done.reason, 'ended')
  assert.equal(broken.lines.model?.state, 'failed')
  assert.ok(existsSync(join(destination, '.partial')), `src/models/local-setup/ggufRoad.ts interrupted pull did not retain ${join(destination, '.partial')}`)
  assert.equal(bankState(selected.recipe, folder).banked, false)
  assert.equal(switched, '')
  const ready = await run(pick)
  assert.equal(ready.done.reason, 'finished', ready.done.words)
  assert.equal(finalStates(ready), 'model:done engine:done window:done start:done prove:done')
  assert.equal(ready.done.ready?.model, 'local/Any-Q6_K')
  assert.equal(switched, ready.done.ready?.model)
  assert.equal(downloads, 2)
  assert.equal(bankState(selected.recipe, folder).check, 'manifest')
  const bankedRecipes = bankedHostRecipes(folder)
  assert.ok(bankedRecipes.some(recipe => recipe.weightFile === 'Any-Q6_K.gguf'), `src/models/hosting/bank.ts bankedHostRecipes missing Any-Q6_K.gguf: ${bankedRecipes.map(r => r.weightFile).join(', ')}`)
  const captured = readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const args: string[] = captured.find(row => row.args)!.args
  assert.ok(args.includes('--mmproj'), `src/models/local-setup/ggufServer.ts server args missing --mmproj: ${JSON.stringify(args).slice(0, 140)}`)
  assert.ok(args.includes('draft-mtp'), `src/models/local-setup/ggufServer.ts server args missing draft-mtp: ${JSON.stringify(args).slice(0, 140)}`)
  assert.equal(selected.fit!.geometry.attentionLayers, 11)
  assert.equal(selected.fit!.geometry.kvHeads, 22)
  assert.ok(args.includes('131072'), `src/models/local-setup/ggufServer.ts server args missing context 131072: ${JSON.stringify(args).slice(0, 140)}`)
  const proving = captured.find(row => row.request?.tools?.length > 0)?.request
  assert.equal(proving?.model, 'Any-Q6_K')
  assert.equal(proving?.tools[0].function.name, 'read_file')
  const serverRoots = ggufServerRoots()
  assert.ok(serverRoots.includes('http://127.0.0.1:' + port), `src/models/local-setup/ggufServers.ts ggufServerRoots missing http://127.0.0.1:${port}: ${serverRoots.join(', ')}`)
  const found = await discoverLocalServers({ env: { MERCURY_LOCAL_PROBE_TARGETS: 'llamacpp=http://127.0.0.1:' + port } })
  assert.equal(found.servers[0]!.models[0]!.id, 'Any-Q6_K')
  console.log('PASS interrupted pull retained, retry sealed, real fixture server served selected context and local model')
  const occupied = await run(pick)
  assert.equal(occupied.done.reason, 'ended')
  assert.ok(occupied.done.words.includes('in use'), `src/models/local-setup/ggufServer.ts occupied port message missing 'in use': ${occupied.done.words.slice(0, 140)}`)
  const occupiedState = reconcileRecord(proofHome, 'local-gguf')!.state
  assert.ok(['ready', 'running'].includes(occupiedState), `src/tools/engines/project-services/serviceManager.ts expected local-gguf ready/running while occupied, got ${occupiedState}`)
  console.log('PASS existing server untouched')
  await stopService(proofHome, 'local-gguf')
  const cancelled = await run(pick, keep, {}, event => event.type === 'line' && event.line === 'start' && event.state === 'done')
  assert.equal(cancelled.done.reason, 'stopped', `src/models/local-setup/ggufRoad.ts ended a run stopped during the proof as ${JSON.stringify(cancelled.done)}`)
  assert.equal(reconcileRecord(proofHome, 'local-gguf')!.state, 'stopped')
  console.log('PASS owned-server cleanup on stop')
  const banked = bankedRecipes.find(recipe => recipe.weightFile === 'Any-Q6_K.gguf')!
  const fromBank = await run({ kind: 'bank', recipe: banked }, keep, {}, event => event.type === 'line' && event.line === 'model' && event.state === 'done')
  assert.equal(fromBank.done.reason, 'stopped')
  assert.ok(!fromBank.asks.some(ask => ask.choices.some(choice => choice.value === 'pull')), `src/models/local-setup/ggufRoad.ts asked to pull a banked model: ${JSON.stringify(fromBank.asks)}`)
  assert.equal(downloads, 2)
  const original = Buffer.from(readFileSync(join(destination, 'Any-Q6_K.gguf')))
  const corrupt = Buffer.from(original); corrupt[corrupt.length - 1] ^= 1
  writeFileSync(join(destination, 'Any-Q6_K.gguf'), corrupt)
  const mismatched = await run({ kind: 'bank', recipe: banked })
  assert.equal(mismatched.done.reason, 'ended')
  assert.ok(mismatched.done.words.includes('hash differs'), `src/models/local-setup/ggufRoad.ts corrupt weight message missing 'hash differs': ${mismatched.done.words.slice(0, 140)}`)
  assert.equal(reconcileRecord(proofHome, 'local-gguf')!.state, 'stopped')
  writeFileSync(join(destination, 'Any-Q6_K.gguf'), original)
  console.log('PASS Bank selection needs no download; changed bytes never reach server')
  const failed = await run(pick, keep, { serverArgs: [...io.serverArgs!, '--fail'] })
  assert.equal(failed.done.reason, 'ended')
  const failedState = reconcileRecord(proofHome, 'local-gguf')!.state
  assert.ok(['failed', 'stopped'].includes(failedState), `src/tools/engines/project-services/serviceManager.ts expected local-gguf failed/stopped after --fail server, got ${failedState}`)
  gated = true
  await assert.rejects(listGgufModels(repo, { base: hubBase, machineBytes: io.totalMemoryBytes!, platform: 'darwin' }), /no access/)
  gated = false; hostilePage = true
  await assert.rejects(listGgufModels(repo, { base: hubBase, machineBytes: io.totalMemoryBytes!, platform: 'darwin' }))
  await assert.rejects(listGgufModels('../escape', { base: hubBase, machineBytes: io.totalMemoryBytes!, platform: 'darwin' }), /repository id/)
  console.log('PASS failed server, gated repository, unsafe pagination and invalid repository refuse')
  const qwenDir = join(folder, 'unsloth--Qwen4-35B-A3B-GGUF')
  const qwenShards = [1, 2].map(part => `UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-0000${part}-of-00002.gguf`)
  mkdirSync(join(qwenDir, 'UD-Q4_K_XL'), { recursive: true })
  for (const [index, shard] of qwenShards.entries()) writeFileSync(join(qwenDir, shard), ggufBytes(qwen4Header.shards[index]))
  writeFileSync(join(qwenDir, 'mmproj-F16.gguf'), ggufBytes(qwen4Header.projector))
  const qwen = foundGgufs(folder).find(row => row.directory === qwenDir)
  assert.ok(qwen, `src/models/local-setup/ggufFound.ts foundGgufs did not find the Qwen 4 files planted in ${qwenDir}`)
  const metal = { machine: { limitBytes: METAL, source: "Metal's working set" } }
  const flagsOf = (argv: string[]): string => argv.filter((arg, index) => /^--(ctx-size|cache-type-[kv]|spec-)/.test(arg) || /^--(ctx-size|cache-type-[kv]|spec-)/.test(argv[index - 1] ?? '')).join(' ')
  const startedWith = (): string => flagsOf(readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line)).findLast(row => row.args)!.args)
  const largest = await run({ kind: 'found', found: qwen }, keep, metal)
  assert.equal(largest.done.reason, 'finished', largest.done.words)
  const offered = largest.asks.find(ask => ask.line === 'window')!.choices
  assert.deepEqual(offered.slice(0, -1).map(choice => choice.words), ['1,048,576 tokens with a 4-bit cache', '524,288 tokens with an 8-bit cache and the draft head', '262,144 tokens at full precision with the draft head', '524,288 tokens with an 8-bit cache', '262,144 tokens at full precision'], 'src/models/local-setup/ggufFit.ts ggufDerivedFit and ggufChoices in src/models/local-setup/ggufModels.ts: a qwen4exp file that carries a draft head offers each worked-out window the head fits beside, straight after the largest window; on a 37.44 GiB working set that is not the trained window, where the head ran the GPU out of memory')
  assert.equal(largest.lines.window?.words, '1,048,576 tokens with a 4-bit cache')
  assert.equal(startedWith(), '--ctx-size 1048576 --cache-type-k q4_0 --cache-type-v q4_0', 'src/models/local-setup/ggufServer.ts ggufServerPlan: the largest window without the head stays the default')
  const takes = (choice: { note?: string }): number => Number(/about ([\d.]+) GiB of the 37\.4 GiB/.exec(choice.note ?? '')?.[1])
  assert.deepEqual(offered.slice(0, -1).map(takes), [34.5, 34.5, 32.4, 32.2, 30.9], 'src/models/local-setup/ggufFit.ts ggufDerivedFit: the draft head adds its block, one more layer of cache at full precision and its buffer to what the window takes (1.5 GiB at 262,144 and 2.2 at 524,288; the readings were 29.4 GiB wired at 262,144 with an 8-bit cache and 38.05 at the trained window)')
  await stopService(proofHome, 'local-gguf')
  const drafted = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? { value: ask.choices[1]!.value } : keep(ask)), metal)
  assert.equal(drafted.done.reason, 'finished', drafted.done.words)
  assert.equal(drafted.lines.window?.words, '524,288 tokens with an 8-bit cache and the draft head')
  assert.equal(startedWith(), '--spec-type draft-mtp --ctx-size 524288 --cache-type-k q8_0 --cache-type-v q8_0 --spec-draft-n-max 1 --spec-draft-type-k q4_0 --spec-draft-type-v q4_0 --spec-draft-n-ubatch 64', 'src/models/local-setup/ggufServer.ts ggufServerPlan: a drafted choice starts the draft head at depth 1 (GGUF_DRAFT in src/models/local-setup/ggufFit.ts) with a 4-bit draft cache and a draft batch of 64')
  assert.equal(drafted.done.ready?.model, 'local/Qwen4-35B-A3B-UD-Q4_K_XL')
  await stopService(proofHome, 'local-gguf')
  const shortsAt = async (limitGib: number): Promise<(string | undefined)[]> => (await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), { machine: { limitBytes: limitGib * GiB, source: 'the proof' } })).asks.find(ask => ask.line === 'window')!.choices.slice(0, -1).map(choice => choice.short)
  assert.deepEqual(await shortsAt(40), ['1,048,576 with a 4-bit cache', '1,048,576 with a 4-bit cache and the draft head', '524,288 with an 8-bit cache and the draft head', '262,144 at full precision with the draft head', '524,288 at full precision'], 'src/models/local-setup/ggufFit.ts ggufDerivedFit: where the trained window and the draft head fit together (39.2 GiB), the trained window is offered with the head beside the default')
  assert.deepEqual(await shortsAt(34), ['524,288 with an 8-bit cache', '524,288 with a 4-bit cache and the draft head', '262,144 at full precision with the draft head', '262,144 at full precision'], 'src/models/local-setup/ggufFit.ts ggufDerivedFit: where the 8-bit cache and the draft head do not fit together, the drafted window takes the 4-bit cache')
  const lives = join(proofHome, 'broken-starts')
  writeFileSync(lives, '4')
  const starved = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? { value: ask.choices[1]!.value } : keep(ask)), { ...metal, serverArgs: [...io.serverArgs!, '--stand-in-broken', lives], sleep: async () => {} })
  assert.equal(starved.done.reason, 'ended')
  assert.ok(starved.done.words.startsWith('524,288 tokens with an 8-bit cache and the draft head needs 35.5 GiB') && starved.done.words.includes(', or choose 524,288 tokens with an 8-bit cache in /localsetup'), `src/models/local-setup/ggufRoad.ts runGgufChecklist: a drafted window that cannot get its GPU memory names the same window without the head: ${starved.done.words}`)
  console.log('PASS a qwen4exp file with a draft head offers its worked-out windows drafted where the head fits, sized with the head, and starts the one picked with the draft flags')
  assert.deepEqual(engineAsked, [], `src/models/local-setup/ggufRoad.ts asked the engine line here, which this proof never answers: ${engineAsked.join(' | ')}`)
  console.log('PASS no run asked the engine line, so no download was answered')
} finally {
  await stopService(proofHome, 'local-gguf')
  await new Promise<void>(resolve => hub.close(() => resolve()))
  rmSync(proofHome, { recursive: true, force: true })
}
