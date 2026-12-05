#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { withProofAccountHome } from '../lib/proofAccountHome.ts'
import { KEY, pinScratchHome, releaseScratchHome } from '../lib/settingsPopupHarness.ts'
import * as panelFixture from './fixtures/panelCard.ts'
import * as worldFixture from './fixtures/world.ts'
import { fakeLlamaEnv, fakeLlamaVersionLine } from './fixtures/fake-llama-server.ts'

withProofAccountHome('tensorfold-fixture-')
const home = pinScratchHome('tensorfold-fixture')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const inventory = await import('../../src/models/tensorfold/inventory.ts')
const engine = await import('../../src/models/tensorfold/engine.ts')
const install = await import('../../src/models/tensorfold/install.ts')
const llama = await import('../../src/models/tensorfold/adapter/llama.ts')
const identity = await import('../../src/models/tensorfold/adapter/identity.ts')
const models = await import('../../src/models/tensorfold/adapter/models.ts')
const adapterServe = await import('../../src/models/tensorfold/adapter/serve.ts')
const road = await import('../../src/commands/tensorfold/road.ts')
const serve = await import('../../src/models/tensorfold/serve.ts')
const receipts = await import('../../src/models/facts/seatReceipts.ts')

type World = ReturnType<typeof worldFixture.fakeWorld>
type Panel = Awaited<ReturnType<typeof panelFixture.openPanelCard>>
const fixtures = worldFixture as unknown as Record<string, unknown>
const panels = panelFixture as unknown as Record<string, unknown>
const { GIB, QWEN_2B_CONFIG, QWEN_2B_PIN, QWEN_2B_REPO, FAKE_BIN } = worldFixture
const has = (name: string): boolean => typeof fixtures[name] === 'function'
const SCRATCH = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tf-fixture-proof-'))

let failures = 0
let checks = 0
const sectionPointers: Record<string, string> = {
  '1': 'fix seedHfCache in scripts/tensorfold/fixtures/world.ts, or readHfSnapshot in src/models/tensorfold/inventory.ts if the product misreads the cache',
  '2': 'fix openPanelCard in scripts/tensorfold/fixtures/panelCard.ts or the sealed environment in scripts/tensorfold/fixtures/world.ts, or installTensorFoldThen in src/commands/tensorfold/road.ts and adapterEntry in src/models/tensorfold/engine.ts if the product ran an install or a download',
  '3': 'fix placeStandIn or fakeWorld in scripts/tensorfold/fixtures/world.ts, or resolveLlamaServer in src/models/tensorfold/adapter/llama.ts and findTensorFoldEngine in src/models/tensorfold/engine.ts',
  '4': 'fix ADAPTER_ENTRY in scripts/tensorfold/fixtures/world.ts, or admission in src/models/tensorfold/adapter/serve.ts if the engine line changed',
}
let pointerSection = ''
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  const where = !cond && sectionPointers[pointerSection] ? ` — to change: ${sectionPointers[pointerSection]}` : ''
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 900)}` : ''}${where}`)
}
function section(title: string): void {
  pointerSection = title.slice(0, 1)
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}
const refusing = (code: string) => (): never => {
  throw Object.assign(new Error(`${code}: operation not permitted`), { code })
}
const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
const versionOf = (binary: string, env: NodeJS.ProcessEnv): string => {
  const ran = spawnSync(binary, ['--version'], { encoding: 'utf8', env, timeout: 20_000 })
  return `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim().split('\n')[0] ?? ''
}

section('1 · the weights of a seeded checkpoint: a symbolic link, a hard link where that is refused, a copy where both are')
{
  const seeds = [{ repo: QWEN_2B_REPO, config: QWEN_2B_CONFIG, weightsBytes: 4096, sha: QWEN_2B_PIN }]
  const seeded = (name: string, io?: Record<string, unknown>): { root: string; blob: string; file: string; error?: string } => {
    const root = join(SCRATCH, name)
    mkdirSync(root, { recursive: true })
    const base = join(root, `models--${QWEN_2B_REPO.replace('/', '--')}`)
    const made = { root, blob: join(base, 'blobs', 'weightsblob'), file: join(base, 'snapshots', QWEN_2B_PIN, 'model.safetensors') }
    try {
      ;(worldFixture.seedHfCache as unknown as (root: string, seeds: unknown, io?: unknown) => void)(root, seeds, io)
      return made
    } catch (error) {
      return { ...made, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const linked = seeded('linked')
  const linkedSeen = linked.error === undefined ? lstatSync(linked.file) : undefined
  check('a seed made as this host allows holds its weights: the symbolic link it held, or a hard link where this account may make none', linkedSeen !== undefined && statSync(linked.file).size === 4096 && (linkedSeen.isSymbolicLink() || linkedSeen.ino === statSync(linked.blob).ino), linked.error ?? '')
  const hard = seeded('hard', { symlink: refusing('EPERM') })
  const hardSeen = hard.error === undefined && existsSync(hard.file) ? lstatSync(hard.file) : undefined
  check('[CHECKPOINT 104] where the symbolic link is refused (EPERM, as on the Windows box) the weights are a hard link to the blob', hardSeen !== undefined && !hardSeen.isSymbolicLink() && hardSeen.isFile() && hardSeen.ino === statSync(hard.blob).ino && statSync(hard.blob).nlink === 2, hard.error ?? (hardSeen === undefined ? 'no file' : `symlink ${hardSeen.isSymbolicLink()} links ${statSync(hard.blob).nlink}`))
  const copied = seeded('copied', { symlink: refusing('EPERM'), link: refusing('EPERM') })
  const copySeen = copied.error === undefined && existsSync(copied.file) ? lstatSync(copied.file) : undefined
  check('where the hard link is refused too they are a copy of the blob', copySeen !== undefined && !copySeen.isSymbolicLink() && copySeen.isFile() && copySeen.ino !== statSync(copied.blob).ino && copySeen.size === 4096 && statSync(copied.blob).nlink === 1, copied.error ?? (copySeen === undefined ? 'no file' : `symlink ${copySeen.isSymbolicLink()} size ${copySeen.size}`))
  const read = [linked, hard, copied].map(made => inventory.readHfSnapshot(made.root, QWEN_2B_REPO))
  check('the product reads the three caches alike: the checkpoint, its weights of 4,096 bytes, nothing half fetched', hardSeen !== undefined && !hardSeen.isSymbolicLink() && copySeen !== undefined && !copySeen.isSymbolicLink() && read.every(snapshot => snapshot !== undefined && snapshot.weightsBytes === 4096 && snapshot.incompleteBytes === 0 && snapshot.config.model_type === 'qwen3_5'), JSON.stringify(read.map(snapshot => snapshot?.weightsBytes)))
  const twice = seeded('linked')
  check('weights already standing where a seed would put its own are still an error, never a second file laid over them (holds on the parent too)', twice.error !== undefined && twice.error.includes('EEXIST'), String(twice.error))
}

section('2 · the road the panel fixture gives its panel cannot fetch: no install runs, a download can reach only a closed address, no key goes to a card that offers either')
{
  const open = panelFixture.openPanelCard as unknown as (opts: Record<string, unknown>) => Promise<Panel & { offer?: string; road?: Record<string, unknown> }>
  const p = await open({ road: 'adapter', label: 'Qwen3.5 4B', prefix: 'tf-fixture-missing', free: () => 40 * GIB, engine: 'missing' })
  try {
    check('[CHECKPOINT 104] a world whose stand-in engine is not taken as installed: the fixture says, before any key, what the card offers', typeof p.offer === 'string' && p.offer.includes(`mercury ${identity.ADAPTER_FLAG} install`) && p.offer.includes('llama.cpp not installed'), String(p.offer))
    const pressed = p.offer === undefined ? 'not tried: this fixture names no offer, and a key here could start an install' : await p.press(KEY.enter).then(() => 'sent', error => (error instanceof Error ? error.message : String(error)))
    check('the fixture sends no key to that card: ↵ is refused with the offer in its words', pressed.startsWith('the fixture sends no key to a card that offers an install or a download: ') && Object.keys(road.tensorFoldRoadState().acts).length === 0, `${pressed} ${JSON.stringify(road.tensorFoldRoadState().acts)}`)
    const said: string[] = []
    const stop = receipts.subscribeSeatReceipts(receipt => {
      said.push(receipt.text)
    })
    const plan = install.llamaCppInstallPlan({ binary: engine.adapterEntry() }, 'win32', { home: p.world.home })
    const installed = typeof p.road?.install === 'function' ? await road.installTensorFoldThen(plan, p.road as never) : 'not tried: this fixture gives its road no install of its own, and the product\'s would run'
    stop()
    check('the road\'s own install, reached all the same, starts nothing and says so', installed === false && said.some(text => text === `▲ llama.cpp did not install · ${String(panels.PROOF_INSTALLS_NOTHING)} · /tensorfold tries again`), `${String(installed)} ${JSON.stringify(said)}`)
    const pull = p.road?.pull as { binary?: string; env?: NodeJS.ProcessEnv; cacheRoot?: string; home?: string } | undefined
    check('a download from that road would run the world\'s own engine on the world\'s cache, under an environment whose hub is the closed address', pull !== undefined && pull.binary === engine.adapterEntry() && pull.cacheRoot === p.world.cache && pull.home === p.world.home && pull.env?.HF_ENDPOINT === String(fixtures.CLOSED_ADDRESS) && pull.env?.HF_HUB_CACHE === p.world.cache, JSON.stringify({ binary: pull?.binary, cache: pull?.cacheRoot, hub: pull?.env?.HF_ENDPOINT }))
    const sealedEnv = fixtures.SEALED_ENV as Record<string, string> | undefined
    const emptyCache = join(SCRATCH, 'empty-cache')
    mkdirSync(emptyCache, { recursive: true })
    const began = Date.now()
    const pulled = sealedEnv === undefined ? undefined : spawnSync(process.execPath, [engine.adapterEntry(), identity.ADAPTER_FLAG, 'pull', 'mlx-community/Qwen3.5-2B-MLX-4bit'], { encoding: 'utf8', env: { ...p.world.env, HOME: p.world.home, HF_HUB_CACHE: emptyCache }, timeout: 60_000 })
    check('the adapter\'s own pull under the world\'s environment asks the closed address, is refused there and leaves no checkpoint', pulled !== undefined && pulled.status === 1 && `${pulled.stdout}${pulled.stderr}`.includes('from Hugging Face') && /did not answer|Unable to connect|ECONNREFUSED|ConnectionRefused/.test(`${pulled.stderr}`) && filesUnder(emptyCache).every(file => statSync(file).size === 0) && Date.now() - began < 45_000, pulled === undefined ? 'this fixture seals no environment: not tried, the pull would ask Hugging Face itself' : `exit ${pulled.status} after ${Date.now() - began} ms: ${`${pulled.stdout}${pulled.stderr}`.trim().slice(-300)}`)
    const answering = (host: string): Promise<{ port: number; close(): Promise<void> }> =>
      new Promise(listening => {
        const listener = createServer((_request, response) => {
          response.writeHead(200, { 'content-type': 'text/plain' })
          response.end('answered')
        })
        listener.listen(0, host, () => {
          const address = listener.address()
          listening({ port: typeof address === 'object' && address !== null ? address.port : 0, close: () => new Promise<void>(closed => listener.close(() => closed())) })
        })
      })
    const named = await answering('localhost')
    const numbered = await answering('127.0.0.1')
    const ask = (url: string, env: NodeJS.ProcessEnv): Promise<string> =>
      new Promise(answered => {
        const asking = spawn(process.execPath, ['-e', `fetch(${JSON.stringify(url)}, { signal: AbortSignal.timeout(8000) }).then(reply => reply.text()).then(text => console.log(text), error => console.log('refused ' + (error.code ?? error.name)))`], { env, stdio: ['ignore', 'pipe', 'ignore'] })
        let said = ''
        asking.stdout.on('data', chunk => {
          said += String(chunk)
        })
        asking.once('exit', () => answered(said.trim()))
      })
    const unsealed = sealedEnv === undefined ? { ...p.world.env } : Object.fromEntries(Object.entries(p.world.env).filter(([key]) => !(key in sealedEnv)))
    const byName = await ask(`http://localhost:${named.port}/`, p.world.env)
    const byNameUnsealed = await ask(`http://localhost:${named.port}/`, unsealed)
    check('a child given the world\'s environment that asks for a NAME is sent to the closed address and refused there, where the same child without the seal is answered', sealedEnv !== undefined && byName.startsWith('refused') && byNameUnsealed === 'answered', `sealed: ${byName} · unsealed: ${byNameUnsealed}`)
    const byAddress = await ask(`http://127.0.0.1:${numbered.port}/`, p.world.env)
    check('the loopback address itself stays direct under the seal (the adapter reaches its own llama-server by it; holds on the parent too)', byAddress === 'answered', byAddress)
    await named.close()
    await numbered.close()
  } finally {
    await p.close()
  }
  const q = await open({ road: 'tensorfold', label: 'Qwen3.5 2B', prefix: 'tf-fixture-missing-mac', free: () => 40 * GIB, engine: 'missing' })
  try {
    const pressed = q.offer === undefined ? 'not tried' : await q.press(KEY.enter).then(() => 'sent', error => (error instanceof Error ? error.message : String(error)))
    check('the same on TensorFold\'s own road with no engine: the offer is named (Homebrew, not found) and no key is sent', typeof q.offer === 'string' && q.offer.includes('Homebrew') && pressed.startsWith('the fixture sends no key'), `${String(q.offer)} · ${pressed}`)
  } finally {
    await q.close()
  }
  const r = await open({ road: 'adapter', label: 'Qwen3.5 4B', prefix: 'tf-fixture-present', free: () => 40 * GIB })
  try {
    check('a world whose stand-in engine is taken as installed names no offer, and its card runs the serve alone (holds on the parent too, where no offer is ever named)', r.offer === undefined && r.card().run.startsWith(`will run mercury ${identity.ADAPTER_FLAG} serve `) && r.card().legend.includes('↵ serve and switch'), `${String(r.offer)} · ${r.card().run} · ${r.card().legend}`)
  } finally {
    await r.close()
  }
}

section('3 · the stand-ins as programs: the branch of the fixture a Windows host takes, driven on this host')
{
  const place = fixtures.placeStandIn as ((name: string, dir: string, kind?: string) => string) | undefined
  const world = worldFixture.fakeWorld as unknown as (prefix: string, opts?: Record<string, unknown>) => World & { standIn?: string; bin?: string; tensorfold?: string; exists?: (path: string) => boolean }
  const asScript = world('tf-fixture-script', { standIn: 'script' })
  const scriptRuntime = llama.llamaRuntimeBin(asScript.home)
  mkdirSync(scriptRuntime, { recursive: true })
  writeFileSync(join(scriptRuntime, 'llama-server'), readFileSync(join(FAKE_BIN, 'llama-server')), { mode: 0o755 })
  const asWindowsAsks = await llama.resolveLlamaServer({ platform: 'win32', home: asScript.home, env: { ...asScript.env, PATH: '' } })
  check('what the Windows box read, through the product\'s own finder: a runtime folder holding the script stand-in, asked as a Windows host asks, holds no llama.cpp (the name asked for is llama-server.exe; holds on the parent too)', asWindowsAsks.found === false, JSON.stringify(asWindowsAsks))
  const asProgram = world('tf-fixture-program', { standIn: 'program', env: fakeLlamaEnv(identity.LLAMACPP_RELEASE) })
  const runtime = llama.llamaRuntimeBin(asProgram.home)
  const placed = has('placeStandIn') ? place!('llama-server', runtime, 'program') : ''
  const found = placed === '' ? { found: false as const } : await llama.resolveLlamaServer({ platform: 'win32', home: asProgram.home, env: { ...asProgram.env, PATH: '' } })
  check(`[CHECKPOINT 104] placed as a program the stand-in is llama-server.exe in the runtime folder, and the same question finds it: build ${identity.LLAMACPP_RELEASE.build.slice(1)}, the pinned release`, placed === join(runtime, 'llama-server.exe') && existsSync(placed) && found.found === true && found.build === identity.LLAMACPP_RELEASE.build.slice(1) && found.pinned === true && found.binary === placed, `${placed} ${JSON.stringify(found)}`)
  check('the program answers for its version in the stand-in\'s own words', placed !== '' && versionOf(placed, asProgram.env) === fakeLlamaVersionLine(identity.LLAMACPP_RELEASE), placed === '' ? 'the fixture places no program' : versionOf(placed, asProgram.env))
  check('a world built that way carries its own engine: a folder of its own with both stand-ins under both names, first on its PATH, its home also the home a Windows process reads, and nothing outside that folder counts as there', asProgram.standIn === 'program' && asProgram.bin === join(asProgram.root, 'bin') && ['tensorfold', 'tensorfold.exe', 'llama-server', 'llama-server.exe'].every(name => existsSync(join(asProgram.bin!, name))) && asProgram.tensorfold === join(asProgram.bin, 'tensorfold.exe') && (asProgram.env.PATH ?? '').startsWith(asProgram.bin) && asProgram.env.USERPROFILE === asProgram.home && asProgram.serviceEnv.USERPROFILE === asProgram.home && asProgram.exists!(join(asProgram.bin, 'tensorfold')) && !asProgram.exists!(join(FAKE_BIN, 'tensorfold')), JSON.stringify({ standIn: asProgram.standIn, bin: asProgram.bin, tensorfold: asProgram.tensorfold }))
  check('a world on a host that runs scripts is the world it was: the tree\'s own stand-ins, the PATH it had, no second home (holds on the parent too)', asScript.env.PATH === `${FAKE_BIN}:/usr/bin:/bin` && asScript.serviceEnv.USERPROFILE === undefined && !existsSync(join(asScript.root, 'bin')) && (asScript.tensorfold === undefined || asScript.tensorfold === `${FAKE_BIN}/tensorfold`), `${asScript.env.PATH} ${String(asScript.tensorfold)}`)
  const viaProgram = asProgram.exists === undefined ? null : await engine.findTensorFoldEngine({ env: asProgram.env, home: asProgram.home, platform: 'darwin', exists: asProgram.exists })
  check('the product\'s finder, pinned to a Mac as the proofs pin it, finds TensorFold\'s stand-in in that folder by its plain name', viaProgram !== null && viaProgram.version === '1.2.2' && viaProgram.binary === join(asProgram.bin!, 'tensorfold'), JSON.stringify(viaProgram === null ? null : { version: viaProgram.version, binary: viaProgram.binary }))
  rmSync(asScript.root, { recursive: true, force: true })
  rmSync(asProgram.root, { recursive: true, force: true })

  const open = panelFixture.openPanelCard as unknown as (opts: Record<string, unknown>) => Promise<Panel & { offer?: string }>
  const log = join(SCRATCH, 'llama.log')
  const a = await open({ road: 'adapter', label: 'Qwen3.5 4B', prefix: 'tf-fixture-adapter-program', free: () => 40 * GIB, standIn: 'program', serviceEnv: { FAKE_LLAMA_LOG: log } })
  try {
    const world4 = a.world as World & { standIn?: string }
    check('the panel on Mercury\'s engine with the stand-in a program: no offer, the 4B on disk, ↵ would serve', world4.standIn === 'program' && a.offer === undefined && a.card().row.startsWith('Qwen3.5 4B local/qwen3.5-4b on disk') && a.card().legend.includes('↵ serve and switch'), `${String(world4.standIn)} · ${String(a.offer)} · ${a.card().all}`)
    if (world4.standIn === 'program' && a.offer === undefined) {
      await a.press(KEY.enter)
      const up = await a.until((_card, lines) => lines.some(line => line.includes('serving qwen3.5-4b on 127.0.0.1:')), 40_000)
      const record = serve.servedTensorFold({ servedFile: a.servedFile })
      const ran = existsSync(log) ? readFileSync(log, 'utf8') : ''
      check('↵ serves it through llama-server.exe: the row reads current, one record is kept, and the program logged the start it was given', up && a.card().row.startsWith('Qwen3.5 4B local/qwen3.5-4b current ') && record.length === 1 && record[0]!.name === 'qwen3.5-4b' && ran.includes('"--model"') && existsSync(join(llama.llamaRuntimeBin(a.world.home), 'llama-server.exe')), `${a.card().all} · ${record.length} · ${ran.slice(0, 200)}`)
    } else {
      check('↵ serves it through llama-server.exe: the row reads current, one record is kept, and the program logged the start it was given', false, 'the fixture builds no program here: not tried')
    }
  } finally {
    await a.close()
  }
  const t = await open({ road: 'tensorfold', label: 'Qwen3.5 2B', prefix: 'tf-fixture-tensorfold-program', free: () => 40 * GIB, standIn: 'program' })
  try {
    const world2 = t.world as World & { standIn?: string; bin?: string }
    check('the panel on TensorFold\'s own engine with the stand-in a program: no offer, the 2B on disk', world2.standIn === 'program' && t.offer === undefined && t.card().row.startsWith('Qwen3.5 2B local/qwen3.5-2b on disk'), `${String(world2.standIn)} · ${String(t.offer)} · ${t.card().all}`)
    if (world2.standIn === 'program' && t.offer === undefined) {
      await t.press(KEY.enter)
      const up = await t.until((_card, lines) => lines.some(line => line.includes('serving qwen3.5-2b on 127.0.0.1:')), 40_000)
      const record = serve.servedTensorFold({ servedFile: t.servedFile })
      check('↵ serves it through tensorfold.exe in the world\'s own folder', up && t.card().row.startsWith('Qwen3.5 2B local/qwen3.5-2b current ') && record.length === 1 && record[0]!.name === 'qwen3.5-2b', `${t.card().all} · ${record.length}`)
    } else {
      check('↵ serves it through tensorfold.exe in the world\'s own folder', false, 'the fixture builds no program here: not tried')
    }
  } finally {
    await t.close()
  }
}

section('4 · the machine the adapter stands on: the fixture names it, so no host changes what the panel answers, and the product\'s own entry reads the host as before')
{
  const open = panelFixture.openPanelCard as unknown as (opts: Record<string, unknown>) => Promise<Panel & { offer?: string; road?: Record<string, unknown> }>
  const entry = fixtures.ADAPTER_ENTRY as string | undefined
  const QWEN_4B = models.QWEN_4B_GGUF
  const NO_MACHINE = 2 ** 30
  const left = (ramBytes: number): string => `${identity.ADAPTER_SPEAKER}: ${adapterServe.admission(QWEN_4B, NO_MACHINE, 1, ramBytes).line}`
  const said = (ran: { stderr?: string | null } | undefined): string => `${ran?.stderr ?? ''}`.trim().split('\n').pop() ?? ''
  const p = await open({ road: 'adapter', label: 'Qwen3.5 4B', prefix: 'tf-fixture-machine', free: () => 40 * GIB })
  try {
    const asked = (binary: string, env: Record<string, string> = {}) => spawnSync(process.execPath, [binary, identity.ADAPTER_FLAG, 'serve', QWEN_4B.repo, '--context', String(NO_MACHINE), '--port', String(p.port)], { encoding: 'utf8', env: { ...p.world.env, HOME: p.world.home, ...env }, timeout: 60_000 })
    const own = asked(engine.adapterEntry())
    check('the product\'s own entry is given no figure: asked for a window no machine holds, it names what is left under 70% of THIS host\'s memory, as it did (holds on the parent too)', own.status === 1 && said(own) === left(totalmem()), `exit ${own.status}: ${said(own)} · this host: ${left(totalmem())}`)
    const pinned = entry === undefined ? undefined : asked(entry, { FAKE_ADAPTER_RAM_BYTES: String(16 * GIB) })
    check('the same serve through the fixture\'s own entry names what is left of the 16 GiB the fixture gives it, 5.65 GiB, whatever this host holds', pinned !== undefined && pinned.status === 1 && said(pinned) === left(16 * GIB) && said(pinned).includes('more than the 5.65 GiB left under the load limit'), pinned === undefined ? 'this fixture has no adapter entry of its own: the adapter it starts stands on the host' : `exit ${pinned.status}: ${said(pinned)}`)
    const unnamed = entry === undefined ? undefined : asked(entry)
    check('given no machine that entry starts nothing and says so: it never falls back to the host', unnamed !== undefined && unnamed.status === 2 && said(unnamed).includes('FAKE_ADAPTER_RAM_BYTES'), unnamed === undefined ? 'no entry: not tried' : `exit ${unnamed.status}: ${said(unnamed)}`)
    const serveRoad = p.road?.serve as { binary?: string; serviceEnv?: Record<string, string> } | undefined
    check('the panel\'s serve road runs that entry on the machine the panel is pinned to, 16 GiB', entry !== undefined && serveRoad?.binary === entry && serveRoad.serviceEnv?.FAKE_ADAPTER_RAM_BYTES === String(16 * GIB), `${String(serveRoad?.binary)} ${String(serveRoad?.serviceEnv?.FAKE_ADAPTER_RAM_BYTES)}`)
    await p.press(KEY.enter)
    const up = await p.until((_card, lines) => lines.some(line => line.includes('serving qwen3.5-4b on 127.0.0.1:')), 40_000)
    check('on that machine ↵ at 128k serves the 4B (9.6 GiB under the 11.2 GiB limit)', up && p.card().row.startsWith('Qwen3.5 4B local/qwen3.5-4b current '), p.card().all)
  } finally {
    await p.close()
  }
  const small = await open({ road: 'adapter', label: 'Qwen3.5 4B', prefix: 'tf-fixture-small-machine', free: () => 40 * GIB, serviceEnv: { FAKE_ADAPTER_RAM_BYTES: String(4 * GIB) } })
  try {
    await small.press(KEY.enter)
    await small.until(card => card.refused !== undefined, 40_000)
    const answer = small.card().all.replace(/ \| /g, ' ')
    check('on a machine of 4 GiB the same key is refused in the engine\'s own line, the one a hosted runner of 7 GB printed: nothing is left under the load limit', entry !== undefined && small.card().row === 'Qwen3.5 4B local/qwen3.5-4b refused 128k ctx 9.6 GiB' && answer.includes('refused qwen3_5: one stream at a 131072-token window takes 4.00 GiB, more than the 0.00 GiB left under the load limit; lower --context'), small.card().all)
  } finally {
    await small.close()
  }
}

rmSync(SCRATCH, { recursive: true, force: true })
await releaseScratchHome(home)
console.log(`\n${checks - failures} of ${checks} checks hold`)
console.log(`prove-tensorfold-fixture: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
