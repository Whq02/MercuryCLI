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
const projector = Buffer.concat([ggufHeaderBytes({ architecture: 'clip', kv: {}, tensors: ['v.patch_embd.weight'] }), Buffer.alloc(16, 3)])
const files = [
  { path: 'Any-Q6_K.gguf', data: bytes, size: bytes.length },
  { path: 'Any-BF16.gguf', data: bytes, size: 200e9 },
  { path: 'mmproj-BF16.gguf', data: projector, size: projector.length },
  { path: 'Any-Q8_0.gguf', data: bytes, size: 3e9 },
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
  assert.equal(listing.models.length, 3)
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
  type Asked = { asked?: string[]; file?: { bytes: number; blocks: number; magic: string } }
  const askedRows = (): Asked[] => readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Asked).filter(row => row.asked !== undefined)
  const stubs = join(proofHome, 'local-setup', 'stubs')
  const modelOf = (row: Asked): string => row.asked![row.asked!.indexOf('--model') + 1]!
  assert.ok(askedRows().length > 0 && askedRows().every(row => modelOf(row).startsWith(join(stubs, selected.recipe.id)) && row.file!.magic === 'GGUF' && row.file!.bytes === bytes.length), `src/models/local-setup/ggufSizing.ts stubGgufModel: before the pull is asked for, llama-server is asked about a stub of the file under <config-home>/local-setup/stubs: ${JSON.stringify(askedRows().slice(0, 2))}`)
  const { hostRecipeSchema } = await import('../../src/models/hosting/recipesFile.ts')
  assert.ok(/^local-[0-9a-f]{20}$/.test(selected.recipe.id) && hostRecipeSchema.safeParse(selected.recipe).success && ['a/b', '../a', '..', '.a', 'a\\b', ''].every(id => !hostRecipeSchema.safeParse({ ...selected.recipe, id }).success), `src/models/local-setup/ggufSizing.ts stubGgufModel names its folder by the recipe's id: a Hugging Face pick's id is "local-" and 20 hex digits (ggufLocalRecipe in src/models/local-setup/ggufModels.ts), and hostRecipeSchema in src/models/hosting/recipesFile.ts lets no id through that holds a path separator or starts with a dot: ${selected.recipe.id}`)
  const holed = listing.models.find(model => model.recipe.weightFile === 'Any-Q8_0.gguf')!
  const beforeHoled = askedRows().length
  const sparse = await run({ ...pick, model: holed }, () => 'stop')
  const holedRows = askedRows().slice(beforeHoled)
  assert.equal(sparse.done.reason, 'stopped')
  assert.ok(holedRows.length > 0 && holedRows.every(row => row.file!.magic === 'GGUF' && row.file!.bytes === 3e9 && row.file!.blocks * 512 < 2 * 1024 ** 2), `src/models/local-setup/ggufSizing.ts stubGgufModel: the stub is the file's own header at the file's full length with a hole where the weights are: a 3 GB file takes under 2 MiB on the drive: ${JSON.stringify(holedRows[0]?.file)}`)
  assert.ok(!existsSync(join(stubs, holed.recipe.id)) && !existsSync(join(stubs, selected.recipe.id)), 'src/models/local-setup/ggufRoad.ts runGgufChecklist: a stub is removed once llama-server has been asked about it')
  const small = { machine: { limitBytes: 3000 * 1024 ** 2, source: 'the proof' }, serverArgs: [...io.serverArgs!, '--stand-in-device-mib', '3000'] }
  const refusedFirst = await run(pick, () => 'stop', small)
  assert.deepEqual([refusedFirst.done.reason, refusedFirst.lines.model?.state, refusedFirst.asks.length, downloads], ['ended', 'failed', 0, 0], `src/models/local-setup/ggufRoad.ts runGgufChecklist: a file llama-server passes at no window is refused before its pull is asked for: ${refusedFirst.done.words}`)
  assert.ok(refusedFirst.done.words.endsWith(' · does not fit · needs 3.5 GiB of 2.9 GiB. Choose a smaller file, or free memory.'), `src/models/local-setup/ggufRoad.ts runGgufChecklist: the refusal says what the smallest line needs of what the device has: ${refusedFirst.done.words}`)
  const { resolveSetupIo } = await import('../../src/models/local-setup/setupIo.ts')
  const exec = resolveSetupIo({}).exec
  const beforeUnholed = askedRows().length
  const unholed = await run({ ...pick, model: holed }, () => 'stop', { platform: 'win32', exec: async (file, args, opts) => (file === 'fsutil' ? { rc: 1, stdout: '', stderr: 'fsutil said no' } : exec(file, args, opts)) })
  assert.deepEqual([unholed.done.reason, unholed.asks.some(ask => ask.choices.some(choice => choice.value === 'pull')), askedRows().length - beforeUnholed, existsSync(join(stubs, holed.recipe.id))], ['stopped', true, 0, false], 'src/models/local-setup/ggufSizing.ts stubGgufModel: where a hole cannot be had for nothing (here Windows will not mark the file sparse) no stub is written, llama-server is not asked, and the pull is offered by the fit of before')
  console.log('PASS consent and memory fit precede download and launch: llama-server is asked about a header-only stub before the pull')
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
  const deviceOf = (gib: number, tag = 'MTL0'): Partial<GgufSetupIo> => ({ machine: { limitBytes: gib * GiB, source: 'the proof' }, serverArgs: [...io.serverArgs!, '--stand-in-device-mib', String(Math.round(gib * 1024)), '--stand-in-device', tag] })
  const flagsOf = (argv: string[]): string => argv.filter((arg, index) => /^--(ctx-size|cache-type-[kv]|spec-)/.test(arg) || /^--(ctx-size|cache-type-[kv]|spec-)/.test(argv[index - 1] ?? '')).join(' ')
  const rows = (): { args?: string[]; asked?: string[] }[] => readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const startedWith = (): string => flagsOf(rows().findLast(row => row.args)!.args!)
  const lineOf = (argv: string[]): string => `${argv[argv.indexOf('--ctx-size') + 1]} ${argv[argv.indexOf('--cache-type-k') + 1]}${argv.includes('--ubatch-size') ? ' head, projector on the CPU, batch ' + argv[argv.indexOf('--ubatch-size') + 1] : argv.includes('--spec-draft-n-max') ? ' head' : argv.includes('--spec-type') ? ' as before' : ''}`
  const askedSince = (before: number): string[] => rows().slice(before).flatMap(row => (row.asked ? [lineOf(row.asked)] : [])).sort()
  const { LLAMACPP_RELEASE } = await import('../../src/models/local-engine/server/identity.ts')
  const { askLlamaProjection, llamaProjectionRefuses, parseLlamaProjection } = await import('../../src/models/local-engine/server/projection.ts')
  const { readSetupBank, readSetupMachine } = await import('../../src/models/local-setup/setupList.ts')
  const kept: { build: string; lines: Record<string, string[]>; today: Record<string, string[]>; second: { version: string; lines: Record<string, string[]>; today: Record<string, string[]> }; cards: { name: string; lines: string[] }[] } = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/llama-projections.json'), 'utf8'))
  const pinned = `build ${LLAMACPP_RELEASE.build.slice(1)} (${LLAMACPP_RELEASE.commit.slice(0, 9)})`
  const captures = [...Object.entries(kept.lines), ...Object.entries(kept.today)]
  assert.ok(kept.build === LLAMACPP_RELEASE.build && captures.length === 59 && captures.every(([, lines]) => lines.some(line => line.includes(pinned))), `scripts/local-setup/fixtures/llama-projections.json: every Metal line is llama-server's own from the pinned build, with its "${pinned}" line; when LLAMACPP_RELEASE moves in src/models/local-engine/server/identity.ts, start that build's llama-server with each key's flags and -lv 4 and keep the lines of its fit: ${kept.build}, ${captures.filter(([, lines]) => !lines.some(line => line.includes(pinned))).map(([key]) => key).join(', ')}`)
  const MIB_OF = (bytes: number): number => Math.round(bytes / 1024 ** 2)
  const read = (text: string): string => { const row = parseLlamaProjection(text)!; return [row.device, row.memory, MIB_OF(row.totalBytes), MIB_OF(row.freeBytes), MIB_OF(row.projectedBytes), MIB_OF(row.targetBytes), row.meetsTarget, llamaProjectionRefuses(row) ? 'refused' : 'passes'].join(' ') }
  const card = (name: string): string => kept.cards.find(row => row.name === name)!.lines.join('\n')
  assert.deepEqual(['1048576.q4_0.d0', '1048576.q4_0.d1', '1048576.q4_0.d1.cpu', '1048576.q4_0.d1.cpu.ub352'].map(key => read(kept.lines[key]!.join('\n'))), [
    'Apple M5 Pro shared 38338 38338 34472 2129 true passes',
    'Apple M5 Pro shared 38338 38338 38013 2129 false refused',
    'Apple M5 Pro shared 38338 38338 38013 1024 false refused',
    'Apple M5 Pro shared 38338 38338 37076 1024 true passes',
  ], 'src/models/local-engine/server/projection.ts llamaProjectionRefuses: memory shared with the system (an MTL row) is held to the server\'s own verdict: the trained window passes; with the head at the default batch it is refused (at depth 1 it ran the GPU out of memory at 38.05 GiB wired), and so is the line 325 MiB under the device (at depth 1, 326 under, it ran at 4 tok/s); the head with the projector on the CPU and a batch of 352 passes')
  assert.deepEqual([card('cuda-2b'), card('cuda-4b'), card('vulkan-2b'), card('vulkan-4b'), card('cuda-2b').replaceAll('1698', '1842'), card('cuda-2b').replaceAll('1698', '1854'), card('cuda-2b').replaceAll('1698', '1906')].map(read), [
    'GTX 965M own 2047 1660 1698 1024 false passes',
    'GTX 965M own 2047 1660 3783 1024 false refused',
    'GTX 965M own 2211 1910 1698 1024 false passes',
    'GTX 965M own 2211 1910 3783 1024 false refused',
    'GTX 965M own 2047 1660 1842 1024 false passes',
    'GTX 965M own 2047 1660 1854 1024 false refused',
    'GTX 965M own 2047 1660 1906 1024 false refused',
  ], 'src/models/local-engine/server/projection.ts llamaProjectionRefuses: a card with its own memory (a CUDA or Vulkan row) passes up to its total less a tenth of it (the tenth capped at 1,024 MiB), whatever the server says of its free memory; one card\'s reading: on the 2,047 MiB GTX 965M 1,698 runs at 25 tok/s and 1,906 pays 20 s before each first token (1,854 still works and is refused by 12 MiB)')
  const otherDevice = card('cuda-4b').replace('CUDA0', 'SYCL0')
  assert.ok(parseLlamaProjection(otherDevice)?.memory === undefined && !llamaProjectionRefuses(parseLlamaProjection(otherDevice)!), 'src/models/local-engine/server/projection.ts llamaProjectionRefuses: a device row of a kind it does not know refuses nothing')
  const headLine = kept.lines['1048576.q4_0.d1']!.join('\n')
  for (const [words, text] of [['no verdict line', headLine.replace(/^.*cannot meet.*$/m, '')], ['no projected line', headLine.replace(/^.*projected to use.*$/m, '')], ['no device row', headLine.replace(/^.*MTL0 \(.*$/gm, '')], ['other lines', 'load_tensors: loading model tensors, this can take a while... (load_mode = mmap)'], ['nothing', '']] as const) assert.equal(parseLlamaProjection(text), undefined, `src/models/local-engine/server/projection.ts parseLlamaProjection: ${words} is no projection`)
  assert.equal(await askLlamaProjection(join(proofHome, 'no-such-llama-server'), ['--model', 'x']), undefined, 'src/models/local-engine/server/projection.ts askLlamaProjection: a llama-server that cannot be spawned gives no projection and throws nothing')
  console.log('PASS the pinned build\'s own lines are read: shared memory is held to the server\'s verdict, a card to its total less a tenth, and anything else is no projection')
  const listed = async (more: Partial<GgufSetupIo> = {}): Promise<{ state: string; ctx: string; dim: boolean }> => {
    const seam = { ...io, ...metal, ...more }
    return (await readSetupBank(await readSetupMachine(seam), seam)).rows.find(row => row.name.startsWith('Qwen4'))!
  }
  const beforeList = rows().length
  const unsized = await listed()
  assert.deepEqual([unsized.state, unsized.ctx, unsized.dim, askedSince(beforeList)], ['↵ works out what fits', '', false, []], 'src/models/local-setup/setupList.ts ggufRow: a file no ladder is kept for says what ↵ does, is not dimmed, and the list asks llama-server nothing')
  const beforeLadder = rows().length
  const largest = await run({ kind: 'found', found: qwen }, keep, metal)
  assert.equal(largest.done.reason, 'finished', largest.done.words)
  const offered = largest.asks.find(ask => ask.line === 'window')!.choices
  assert.deepEqual(offered.map(choice => choice.words), ['1,048,576 tokens with a 4-bit cache', '1,048,576 tokens with a 4-bit cache and the draft head, pictures on the CPU, batch 352', '524,288 tokens with an 8-bit cache and the draft head', '262,144 tokens at full precision with the draft head', '524,288 tokens with an 8-bit cache', '262,144 tokens at full precision', '131,072 tokens at full precision with the draft head, as before'], 'src/models/local-setup/ggufFit.ts ggufProjectedFit and ggufChoices in src/models/local-setup/ggufModels.ts: Qwen 4 is offered the largest window llama-server passes at each cache type, each again with its draft head where the server passes that, and the window of before; on a 38,338 MiB working set the server refuses the head as it stands at the trained window and passes it with the projector on the CPU and a main batch of 352 (GGUF_ROOM), so that line is offered there')
  assert.deepEqual(askedSince(beforeLadder), ['1048576 f16', '1048576 f16 head', '1048576 f16 head, projector on the CPU, batch 352', '1048576 q4_0', '1048576 q4_0 head', '1048576 q4_0 head, projector on the CPU, batch 352', '1048576 q8_0', '1048576 q8_0 head', '1048576 q8_0 head, projector on the CPU, batch 352', '131072 f16 as before', '262144 f16', '262144 f16 head', '524288 f16', '524288 f16 head', '524288 q4_0 head', '524288 q8_0', '524288 q8_0 head'], 'src/models/local-setup/ggufFit.ts ggufProjectedFit: each cache type is asked from the trained window down and no further than the first line the server passes; the head is asked as it stands first, and with room made for it only at windows above the largest it passes as it stands: 17 asks for Qwen 4 here')
  assert.equal(largest.lines.window?.words, '1,048,576 tokens with a 4-bit cache')
  assert.equal(startedWith(), '--ctx-size 1048576 --cache-type-k q4_0 --cache-type-v q4_0', 'src/models/local-setup/ggufServer.ts ggufServerPlan: the largest window without the head stays the default')
  const takes = (choice: { note?: string }): number => Number(/about ([\d.]+) GiB of the 37\.4 GiB/.exec(choice.note ?? '')?.[1])
  assert.deepEqual(offered.map(takes), [34.7, 36.2, 34.2, 31.9, 32.2, 30.6, 28.5], 'src/models/local-setup/ggufFit.ts ggufOptionOf: a line takes what llama-server projects for it and what the server keeps for the projector (34,472 + 1,105 MiB at the trained window; it read 34.86 GiB wired)')
  assert.equal(offered[1]!.note, 'It takes about 36.2 GiB of the 37.4 GiB for models while it works, and gives the memory back when it sleeps. The draft head fits at this window because pictures are read on the CPU and a prompt is read 352 tokens at a time: both are slower.', 'ggufRoomWords in src/models/local-setup/ggufFit.ts: a line that made room for the head says what it gave up for it')
  await stopService(proofHome, 'local-gguf')
  const beforeDrafted = rows().length
  const roomy = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? { value: ask.choices[1]!.value } : keep(ask)), metal)
  const roomyArgs = rows().findLast(row => row.args)!.args!
  assert.equal(roomy.done.reason, 'finished', roomy.done.words)
  assert.deepEqual([roomy.lines.window?.words, startedWith(), roomyArgs.includes('--no-mmproj-offload'), roomyArgs[roomyArgs.indexOf('--ubatch-size') + 1], roomyArgs.includes('--mmproj')], ['1,048,576 tokens with a 4-bit cache and the draft head, pictures on the CPU, batch 352', '--spec-type draft-mtp --ctx-size 1048576 --cache-type-k q4_0 --cache-type-v q4_0 --spec-draft-n-max 1 --spec-draft-type-k q4_0 --spec-draft-type-v q4_0 --spec-draft-n-ubatch 64', true, '352', true], 'src/models/local-setup/ggufServer.ts ggufServerArgs: the line that made room for the head starts with --no-mmproj-offload, --ubatch-size 352 and the head at depth 1, the projector still loaded')
  await stopService(proofHome, 'local-gguf')
  const drafted = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? { value: ask.choices[2]!.value } : keep(ask)), metal)
  assert.equal(drafted.done.reason, 'finished', drafted.done.words)
  assert.equal(drafted.lines.window?.words, '524,288 tokens with an 8-bit cache and the draft head')
  assert.equal(startedWith(), '--spec-type draft-mtp --ctx-size 524288 --cache-type-k q8_0 --cache-type-v q8_0 --spec-draft-n-max 2 --spec-draft-type-k q4_0 --spec-draft-type-v q4_0 --spec-draft-n-ubatch 64', 'src/models/local-setup/ggufServer.ts ggufServerPlan: a drafted choice starts the draft head at depth 2 (GGUF_DRAFT in src/models/local-setup/ggufFit.ts) with a 4-bit draft cache and a draft batch of 64')
  assert.equal(drafted.done.ready?.model, 'local/Qwen4-35B-A3B-UD-Q4_K_XL')
  assert.deepEqual(askedSince(beforeDrafted), [], 'src/models/local-setup/ggufSizing.ts sizeGgufModel: a second pick of the same files on the same llama-server and device asks nothing: every line is kept in <config-home>/local-setup/fit-projections.json, and the start reuses the answer for the line picked')
  await stopService(proofHome, 'local-gguf')
  const beforeSized = rows().length
  const sized = await listed()
  assert.deepEqual([sized.state, sized.ctx, sized.dim, askedSince(beforeSized)], ['fits · 1M ctx with a 4-bit cache', '1M ctx', false, []], 'src/models/local-setup/setupList.ts readSetupBank: once a file was picked its row says what the kept ladder holds, and still asks nothing')
  const shortsAt = async (gib: number): Promise<(string | undefined)[]> => (await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), deviceOf(gib))).asks.find(ask => ask.line === 'window')!.choices.slice(0, -1).map(choice => choice.short)
  assert.deepEqual(await shortsAt(40), ['1,048,576 with a 4-bit cache', '1,048,576 with a 4-bit cache and the draft head', '524,288 with an 8-bit cache and the draft head', '262,144 at full precision with the draft head', '524,288 at full precision'], 'src/models/local-setup/ggufFit.ts ggufProjectedFit: on a 40 GiB working set the server passes the trained window with the head (38,013 MiB and its 2,129 kept), so it is offered beside the default')
  assert.deepEqual(await shortsAt(34), ['524,288 with an 8-bit cache', '524,288 with a 4-bit cache and the draft head', '262,144 at full precision with the draft head', '262,144 at full precision'], 'src/models/local-setup/ggufFit.ts ggufProjectedFit: where the server refuses the 8-bit cache with the head at 524,288, the drafted window takes the 4-bit cache')
  const lives = join(proofHome, 'broken-starts')
  writeFileSync(lives, '4')
  const starved = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'window' ? { value: ask.choices[2]!.value } : keep(ask)), { ...metal, serverArgs: [...io.serverArgs!, '--stand-in-broken', lives], sleep: async () => {} })
  assert.equal(starved.done.reason, 'ended')
  assert.ok(starved.done.words.startsWith('524,288 tokens with an 8-bit cache and the draft head needs 35.2 GiB') && starved.done.words.includes(', or choose 524,288 tokens with an 8-bit cache in /localsetup'), `src/models/local-setup/ggufRoad.ts runGgufChecklist: a drafted window that cannot get its GPU memory names the same window without the head: ${starved.done.words}`)
  console.log('PASS Qwen 4 is offered the windows llama-server passes, with the head where it passes that and with room made for it at the trained window; the list asks nothing, a second pick asks nothing, and the pick starts with its flags')
  await stopService(proofHome, 'local-gguf')
  assert.ok(kept.second.version === 'version: 1.1.1-dev (build 2, commit c37bd65)' && [...Object.values(kept.second.lines), ...Object.values(kept.second.today)].every(lines => lines.some(line => line.includes('build 2 (c37bd65)'))), `scripts/local-setup/fixtures/llama-projections.json: the second engine's lines are that llama-server's own, each with its build line: ${kept.second.version}`)
  const beforeSecond = rows().length
  const onSecond = await run({ kind: 'found', found: qwen }, ask => (ask.line === 'engine' ? { value: ask.choices.find(choice => choice.value.startsWith('use:'))!.value } : ask.line === 'window' ? { value: ask.choices[1]!.value } : keep(ask)), { ...metal, serverArgs: [...io.serverArgs!, '--stand-in-engine', 'second'] })
  assert.equal(onSecond.done.reason, 'finished', onSecond.done.words)
  assert.ok(onSecond.asks.find(ask => ask.line === 'engine')!.words.includes('not checked: this llama-server does not say its build'), `buildVerdict in src/models/hosting/ggufHeader.ts: a llama-server whose version line says build 2 is asked about, not told it is older than the file's first build: ${onSecond.asks.find(ask => ask.line === 'engine')!.words}`)
  assert.deepEqual(onSecond.asks.find(ask => ask.line === 'window')!.choices.map(choice => choice.words), ['1,048,576 tokens with a 4-bit cache', '1,048,576 tokens with a 4-bit cache and the draft head', '524,288 tokens with an 8-bit cache and the draft head', '262,144 tokens at full precision with the draft head', '524,288 tokens with an 8-bit cache', '262,144 tokens at full precision', '131,072 tokens at full precision with the draft head, as before'], 'src/models/local-setup/ggufFit.ts ggufProjectedFit: the server\'s answer picks. A llama-server that projects 34,383 MiB for the head as it stands at the trained window (the pin projects 38,013) is offered that line, the projector on the GPU and the default batch, and nothing in Mercury names that build')
  assert.ok(startedWith() === '--spec-type draft-mtp --ctx-size 1048576 --cache-type-k q4_0 --cache-type-v q4_0 --spec-draft-n-max 2 --spec-draft-type-k q4_0 --spec-draft-type-v q4_0 --spec-draft-n-ubatch 64' && !rows().findLast(row => row.args)!.args!.includes('--no-mmproj-offload') && !rows().findLast(row => row.args)!.args!.includes('--ubatch-size') && !askedSince(beforeSecond).some(line => line.includes('projector on the CPU')), `src/models/local-setup/ggufFit.ts ggufProjectedFit: where the head passes as it stands no room is asked for or made: ${rows().findLast(row => row.args)!.args!.join(' ')}`)
  console.log('PASS on a llama-server that passes the head as it stands at the trained window, that line is offered and started, with no room made')
  for (const projection of ['other', 'silent', 'exits']) {
    await stopService(proofHome, 'local-gguf')
    const before = rows().length
    const unread = await run({ kind: 'found', found: qwen }, keep, { ...metal, serverArgs: [...io.serverArgs!, '--stand-in-projection', projection], projectionWaitMs: 300 })
    const words = projection === 'other' ? 'prints other lines' : projection === 'silent' ? 'says nothing in time' : 'ends before it speaks'
    assert.equal(unread.done.reason, 'finished', `src/models/local-setup/ggufSizing.ts sizeGgufModel: a llama-server that ${words} leaves the file as it was read, and the start goes on: ${unread.done.words}`)
    assert.deepEqual([unread.asks.some(ask => ask.line === 'window'), unread.lines.window?.words, startedWith(), askedSince(before)], [false, '131,072 tokens at full precision with the draft head, as before', '--spec-type draft-mtp --ctx-size 131072 --cache-type-k f16 --cache-type-v f16', ['1048576 q4_0']], `src/models/local-setup/ggufSizing.ts sizeGgufModel: a llama-server that ${words} is asked one line and no more, and the file is offered the one window of before`)
  }
  console.log('PASS a llama-server whose projection cannot be read is asked once and the file starts at the window of before')
  const wideDir = join(folder, 'fixture--Wide-GGUF')
  mkdirSync(wideDir, { recursive: true })
  writeFileSync(join(wideDir, 'Wide-Q4_K_M.gguf'), Buffer.concat([ggufHeaderBytes({ architecture: 'qwen35moe', kv: { 'qwen35moe.block_count': 40, 'qwen35moe.context_length': 1048576, 'qwen35moe.attention.head_count': 16, 'qwen35moe.attention.head_count_kv': 2, 'qwen35moe.embedding_length': 2048, 'qwen35moe.full_attention_interval': 4 }, tensors: ['blk.0.attn_norm.weight'] }), Buffer.alloc(64, 7)]))
  const wide = foundGgufs(folder).find(row => row.directory === wideDir)
  assert.ok(wide, `src/models/local-setup/ggufFound.ts foundGgufs did not find the file planted in ${wideDir}`)
  await stopService(proofHome, 'local-gguf')
  const other = await run({ kind: 'found', found: wide }, keep, deviceOf(20))
  assert.equal(other.done.reason, 'finished', other.done.words)
  assert.deepEqual(other.asks.find(ask => ask.line === 'window')?.choices.map(choice => choice.words), ['131,072 tokens at full precision', '1,048,576 tokens with a 4-bit cache', '524,288 tokens at full precision'], 'ggufChoices in src/models/local-setup/ggufModels.ts: a file that is not Qwen 4 keeps the line it had first, at full precision, and the larger windows llama-server passes are offered beneath it, each naming its cache type')
  assert.ok(startedWith() === '--ctx-size 131072 --cache-type-k f16 --cache-type-v f16' && rows().findLast(row => row.args)!.args!.includes('--sleep-idle-seconds'), `src/models/local-setup/ggufServer.ts ggufServerArgs: kept, it starts as it did before: ${rows().findLast(row => row.args)!.args!.join(' ')}`)
  const onCard = async (mib: number): Promise<Run> => { await stopService(proofHome, 'local-gguf'); return run({ kind: 'found', found: wide }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), deviceOf(mib / 1024, 'CUDA0')) }
  assert.deepEqual((await onCard(8192)).asks.find(ask => ask.line === 'window')?.choices.map(choice => choice.words), ['131,072 tokens at full precision', '262,144 tokens with an 8-bit cache'], 'src/models/local-engine/server/projection.ts llamaProjectionRefuses: on an 8,192 MiB card a line passes up to 7,372 MiB projected (the card less its tenth)')
  const smallCard = await onCard(2047)
  assert.deepEqual([smallCard.done.reason, smallCard.lines.window?.state, smallCard.done.words], ['ended', 'failed', 'Wide · Q4_K_M does not fit this machine: 0.5 KB · does not fit · needs 2.6 GiB of 2.0 GiB. Choose a smaller file, or free memory.'], 'src/models/local-setup/ggufRoad.ts runGgufChecklist: where llama-server passes no line on the card, the window line says what the smallest needs (its projection and the tenth kept) of what the card holds')
  console.log('PASS a file that is not Qwen 4 keeps its line of before first and is offered the larger windows beneath it; a card is held to its total less a tenth')
  assert.deepEqual(engineAsked, [], `src/models/local-setup/ggufRoad.ts asked the engine line here, which this proof never answers: ${engineAsked.join(' | ')}`)
  console.log('PASS no run asked the engine line, so no download was answered')
} finally {
  await stopService(proofHome, 'local-gguf')
  await new Promise<void>(resolve => hub.close(() => resolve()))
  rmSync(proofHome, { recursive: true, force: true })
}
