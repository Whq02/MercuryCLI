#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { connect as netConnect, createServer as createNetServer } from 'node:net'
import { delimiter, dirname, join } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate'
import { ENGINE_ENTRY, FAKE_BIN, FAKE_LLAMA_SCRIPT, FIXTURES, GIB, MACHINE_16, METAL_DEVICES, fakeWorld, machineOf } from './fixtures/world.ts'
import { FAKE_LLAMA_REPLY, FAKE_LLAMA_TIMINGS, fakeLlamaEnv } from './fixtures/fake-llama-server.ts'
import { RETIRED_ENGINE_PROBE_KIND } from '../identity/forbidden-retired-engine.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.6' }
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const identity = await import('../../src/models/local-engine/server/identity.ts')
const pinnedBuild = identity.LLAMACPP_RELEASE.build.slice(1)
const pinnedWords = `llama.cpp ${identity.LLAMACPP_RELEASE.build}`
const models = await import('../../src/models/local-engine/server/models.ts')
const serverMain = await import('../../src/models/local-engine/server/main.ts')
const serverServe = await import('../../src/models/local-engine/server/serve.ts')
const serverPull = await import('../../src/models/local-engine/server/pull.ts')
const serverLlama = await import('../../src/models/local-engine/server/llama.ts')
const hfCache = await import('../../src/models/local-engine/hfCache.ts')
const engine = await import('../../src/models/local-engine/engine.ts')
const serve = await import('../../src/models/local-engine/serve.ts')
const startEngine: typeof serve.startEngine = async (request, io) => {
  const served = await serve.startEngine(request, io)
  startedFronts.add(served.pid)
  return served
}
const refusal = await import('../../src/models/local-engine/refusal.ts')
const inventory = await import('../../src/models/local-engine/inventory.ts')
const fit = await import('../../src/models/local-engine/fit.ts')
const install = await import('../../src/models/local-engine/install.ts')
const facts = await import('../../src/commands/model/engine/facts.ts')
const engineRows = await import('../../src/screen/local-engine/engineRows.ts')
const { probeMercuryEngine, refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
const { localServerKind } = await import('../../src/models/roads/localPromptProfile.ts')
const { readRecord } = await import('../../src/tools/engines/project-services/serviceManager.ts')
const { processStartProbeKind } = await import('../../src/platform/host-os/processes.ts')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const startedFronts = new Set<number>()
process.on('exit', () => {
  for (const pid of startedFronts) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      continue
    }
  }
})
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}
async function until(read: () => Promise<boolean>, ms: number, step = 100): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await read()) return true
    await sleep(step)
  }
  return read()
}
const status = async (url: string): Promise<number> => fetch(url, { signal: AbortSignal.timeout(1_500) }).then(r => r.status, () => 0)
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const ENTRY = engine.engineEntry()
const ROOT = join(FIXTURES, '..', '..', '..')
const CHILD_VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const DIST_ENTRY = join(ROOT, 'dist', identity.ENGINE_BUNDLE)
const { nodePackPlatform, runtimeBinaryFor } = await import('../../src/platform/update-channel/vendoredRuntime.ts')
const NODE_PACK = nodePackPlatform(process.platform, process.arch)
const NODE = [
  NODE_PACK === null ? '' : join(ROOT, 'vendor', 'node', 'extracted', NODE_PACK, ...runtimeBinaryFor(NODE_PACK).split('/')),
  ...(process.env.PATH ?? '').split(delimiter).map(dir => join(dir, process.platform === 'win32' ? 'node.exe' : 'node')),
].find(path => path !== '' && existsSync(path))
if (!existsSync(DIST_ENTRY) || NODE === undefined) {
  console.log(`  [FAIL] ${existsSync(DIST_ENTRY) ? 'no node runtime found (vendor/node or PATH)' : `dist/${identity.ENGINE_BUNDLE} missing — run bun run build.ts first`}; the serve legs run the shipped shape (node + dist/${identity.ENGINE_BUNDLE})`)
  process.exit(1)
}
console.log(`the engine processes run as the shipped shape: ${NODE} ${DIST_ENTRY} ${identity.ENGINE_FLAG} …`)
const QWEN_2B = models.QWEN_2B_GGUF
const QWEN_4B = models.engineCheckpointOf('qwen3.5-4b')!
const SPEAKER = identity.ENGINE_SPEAKER
const VC_RUNTIME_WORDS = 'llama-server.exe needs the Microsoft Visual C++ 2015-2022 x64 runtime (vc_redist.x64.exe from microsoft.com); install it, then /model again'

function worldWithLlama(prefix: string, opts: { pinned?: boolean; gguf?: boolean; env?: Record<string, string> } = {}): ReturnType<typeof fakeWorld> & { runtimeBin: string; llamaLog: string } {
  const world = fakeWorld(prefix, { ggufSeeds: opts.gguf === false ? [] : [QWEN_2B.gguf], env: { FAKE_LLAMA_LOG: '', FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE), ...opts.env } })
  const runtimeBin = serverLlama.llamaRuntimeBin(world.home)
  mkdirSync(runtimeBin, { recursive: true })
  if (opts.pinned !== false) copyFileSync(join(FAKE_BIN, 'llama-server'), join(runtimeBin, 'llama-server'))
  const llamaLog = join(world.root, 'llama.log')
  world.env.FAKE_LLAMA_LOG = llamaLog
  world.serviceEnv.FAKE_LLAMA_LOG = llamaLog
  world.serviceEnv.FAKE_LLAMA_SCRIPT = FAKE_LLAMA_SCRIPT
  world.serviceEnv.FAKE_LLAMA_BUN = NODE!
  return { ...world, runtimeBin, llamaLog }
}

type Child = { pid: number; lines: string[]; exit: Promise<{ code: number | null; signal: string | null }>; kill: (signal?: NodeJS.Signals) => void }
function engineProcess(args: string[], env: NodeJS.ProcessEnv): Child {
  const child = spawn(NODE!, [DIST_ENTRY, identity.ENGINE_FLAG, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const lines: string[] = []
  const take = (chunk: Buffer): void => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim() !== '') lines.push(line.trim())
  }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  return { pid: child.pid!, lines, exit, kill: signal => child.kill(signal) }
}

section('the verbs in-process: --version, models --json; llama.cpp pinned in the runtime folder')
{
  const world = worldWithLlama('engine-verbs')
  const out: string[] = []
  const err: string[] = []
  const io = { env: world.env, home: world.home, stdout: (text: string) => out.push(text), stderr: (text: string) => err.push(text) }
  check("--version names Mercury's engine and Mercury's version", (await serverMain.runLocalEngine(['--version'], io)) === 0 && out[0] === 'Mercury engine 1.0.6\n', JSON.stringify(out))
  const found = await engine.findLocalEngine({ env: world.env, home: world.home, platform: 'darwin' })
  check('the road reads llama.cpp without a process: found in the runtime folder, pinned, its build and words, no GPU listed; the entry is the one the build ships', found.entry === ENTRY && found.llamacpp.found === true && found.llamacpp.pinned === true && found.llamacpp.build === pinnedBuild && found.llamacpp.words === pinnedWords && found.llamacpp.binary === join(world.runtimeBin, 'llama-server') && found.llamacpp.gpu === undefined, JSON.stringify(found))
  out.length = 0
  await serverMain.runLocalEngine(['models', '--json'], io)
  const listed = JSON.parse(out[0] ?? '{}') as { models: Array<{ repo: string; name: string; on_disk: boolean; bytes: number; gguf: { repo: string; sha256: string } }> }
  check('models --json: the table in rank order (4B, 2B, 27B, Lightning), each keyed by its own GGUF repository, the 2B on disk from the GGUF cache, the pinned digest on every row', listed.models.map(row => row.name).join(',') === 'qwen3.5-4b,qwen3.5-2b,qwen3.8-27b,nemotron-lightning' && listed.models.every(row => row.repo === row.gguf.repo) && listed.models[1]!.on_disk && !listed.models[0]!.on_disk && listed.models[0]!.repo === 'unsloth/Qwen3.5-4B-GGUF' && listed.models[0]!.gguf.sha256.length === 64 && listed.models[0]!.bytes === 2_740_937_888, JSON.stringify(listed))
  out.length = 0
  err.length = 0
  check('an unknown verb is a usage error (exit 2)', (await serverMain.runLocalEngine(['frobnicate'], io)) === 2 && err[0]!.startsWith('usage: mercury --local-engine '))
  const bare = worldWithLlama('engine-nollama', { pinned: false, env: { PATH: '/usr/bin:/bin' } })
  const bareEngine = await engine.findLocalEngine({ env: bare.env, home: bare.home, platform: 'win32' })
  check('without llama.cpp anywhere the road finds none and names the runtime folder an install fills', !bareEngine.llamacpp.found && bareEngine.llamacpp.runtime === serverLlama.llamaRuntimeBin(bare.home, 'win32') && bareEngine.llamacpp.words === 'llama.cpp', JSON.stringify(bareEngine.llamacpp))
  const noDrivers = async (): Promise<Record<string, never>> => ({})
  const glibc239 = async (): Promise<string> => '2.39'
  const builds = identity.LLAMACPP_RELEASE_ASSETS
  const winPlan = await install.llamaCppInstallPlan(bareEngine, { platform: 'win32', arch: 'x64', home: bare.home, drivers: noDrivers })
  const macPlan = await install.llamaCppInstallPlan(bareEngine, { platform: 'darwin', arch: 'arm64', home: bare.home })
  const linuxPlan = await install.llamaCppInstallPlan(bareEngine, { platform: 'linux', arch: 'x64', home: bare.home, drivers: noDrivers, glibc: glibc239 })
  const cudaPlan = await install.llamaCppInstallPlan(bareEngine, { platform: 'linux', arch: 'x64', home: bare.home, drivers: async () => ({ nvidia: { driver: '580.65.06', computeCap: 12 } }), glibc: glibc239 })
  const strangePlan = await install.llamaCppInstallPlan(bareEngine, { platform: 'freebsd', arch: 'x64', home: bare.home, drivers: noDrivers })
  check('the install plan: Windows x64, Apple silicon and Linux x64 each fetch their pinned archive through the engine\'s own install verb; a platform llama.cpp publishes nothing for says what it needs; with llama.cpp found there is no plan', winPlan?.kind === 'fetch' && winPlan.commands[0] === 'mercury --local-engine install' && winPlan.archive === builds['win32-x64-cpu'].name && winPlan.commands[1]!.endsWith('into %LOCALAPPDATA%\\Mercury\\host\\runtime\\llama.cpp\\build\\bin') && macPlan?.kind === 'fetch' && macPlan.archive === builds['darwin-arm64-metal'].name && macPlan.commands[1]!.endsWith('into ~/.local/share/mercury-host/runtime/llama.cpp/build/bin') && linuxPlan?.kind === 'fetch' && linuxPlan.archive === builds['linux-x64-cpu'].name && strangePlan?.kind === 'needs-llamacpp' && strangePlan.needs === `a llama-server on PATH, or in ${bare.runtimeBin} · then /model again` && (await install.llamaCppInstallPlan(found)) === null, JSON.stringify({ winPlan, macPlan, linuxPlan, strangePlan }))
  const cuda = builds['linux-x64-cuda-13.5']
  check('on Linux with an NVIDIA R580 driver the plan names the CUDA 13.5 build and the CUDA runtime that is unpacked beside it, both digests and their size together', cudaPlan?.kind === 'fetch' && cudaPlan.archive === cuda.name && cudaPlan.commands[1] === `fetches ${cuda.name} and ${cuda.runtime.name} (${((cuda.bytes + cuda.runtime.bytes) / 1e6).toFixed(0)} MB) from github.com/ggml-org/llama.cpp · sha256 ${cuda.sha256.slice(0, 12)}… and ${cuda.runtime.sha256.slice(0, 12)}… · into ~/.local/share/mercury-host/runtime/llama.cpp/build/bin`, JSON.stringify(cudaPlan))
  const pick = (platform: NodeJS.Platform, arch: string, drivers: { nvidia?: { driver: string; computeCap: number }; vulkanDevice?: string } = {}, glibc = '2.39'): string | undefined => identity.llamaReleasePick(platform, arch, { drivers, glibc }).asset?.name.replace(`llama-${identity.LLAMACPP_RELEASE.build}-bin-`, '')
  const card = (driver: string, computeCap: number): { nvidia: { driver: string; computeCap: number } } => ({ nvidia: { driver, computeCap } })
  const picks = [pick('darwin', 'arm64'), pick('darwin', 'x64'), pick('linux', 'x64', { ...card('580.65.06', 12), vulkanDevice: 'NVIDIA GeForce RTX 5090' }), pick('linux', 'x64', card('550.144.03', 8.6)), pick('linux', 'x64', { ...card('580.65.06', 6.1), vulkanDevice: 'NVIDIA GeForce GTX 1080 Ti' }), pick('linux', 'x64', { ...card('470.256.02', 7.5), vulkanDevice: 'NVIDIA GeForce GTX 1650' }), pick('linux', 'x64', { vulkanDevice: 'AMD Radeon RX 7900 XTX (RADV NAVI31)' }), pick('linux', 'x64', card('470.256.02', 3.5)), pick('linux', 'x64'), pick('linux', 'arm64', card('580.65.06', 12.1)), pick('linux', 'arm64'), pick('win32', 'x64', card('581.29', 8.9)), pick('win32', 'x64', card('560.94', 8.6)), pick('win32', 'x64', { ...card('576.88', 5.2), vulkanDevice: 'NVIDIA GeForce GTX 965M' }), pick('win32', 'x64', { vulkanDevice: 'Intel(R) Arc(TM) B580 Graphics' }), pick('win32', 'x64'), pick('win32', 'arm64'), pick('freebsd', 'x64')]
  check('the build is picked by the machine: Metal on Apple silicon, the CPU build on an Intel Mac; an NVIDIA card takes CUDA 13.5 at driver 580 or newer and compute capability 7.5 or more (the lowest that build is compiled for), CUDA 12.8 on Linux or 12.4 on Windows at driver 525 or newer and capability 5.0 or more (a GTX 1080 Ti on driver 580, a GTX 965M on 576); an older driver or another discrete card takes Vulkan; otherwise the CPU build', picks.join(' | ') === 'macos-arm64.tar.gz | macos-x64.tar.gz | ubuntu-cuda-13.5-x64.tar.gz | ubuntu-cuda-12.8-x64.tar.gz | ubuntu-cuda-12.8-x64.tar.gz | ubuntu-vulkan-x64.tar.gz | ubuntu-vulkan-x64.tar.gz | ubuntu-x64.tar.gz | ubuntu-x64.tar.gz | ubuntu-cuda-13.5-arm64.tar.gz | ubuntu-arm64.tar.gz | win-cuda-13.5-x64.zip | win-cuda-12.4-x64.zip | win-cuda-12.4-x64.zip | win-vulkan-x64.zip | win-cpu-x64.zip | win-cpu-arm64.zip | ', picks.join(' | '))
  const { readGraphicsDrivers } = await import('../../src/models/local-server/acceleratorTruth.ts')
  const tools = (answers: Record<string, string>) => ({ run: async (file: string): Promise<string | undefined> => answers[file] })
  const vulkanSummary = (type: string, name: string): string => `Devices:\n========\nGPU0:\n\tapiVersion         = 1.4.303\n\tdeviceType         = PHYSICAL_DEVICE_TYPE_${type}\n\tdeviceName         = ${name}\n`
  const read = [await readGraphicsDrivers(tools({ 'nvidia-smi': '580.65.06, 12.0\n', vulkaninfo: vulkanSummary('DISCRETE_GPU', 'NVIDIA GeForce RTX 5090') })), await readGraphicsDrivers(tools({ 'nvidia-smi': '576.88, 5.2\n576.88, 8.6\n' })), await readGraphicsDrivers(tools({ vulkaninfo: vulkanSummary('INTEGRATED_GPU', 'Intel(R) Iris(R) Xe Graphics') + vulkanSummary('CPU', 'llvmpipe (LLVM 19.1.7, 256 bits)').replace('GPU0', 'GPU1') })), await readGraphicsDrivers(tools({ vulkaninfo: vulkanSummary('DISCRETE_GPU', 'AMD Radeon RX 7900 XTX (RADV NAVI31)') })), await readGraphicsDrivers(tools({}))]
  check('the machine is read with nvidia-smi and vulkaninfo: the driver and the compute capability as nvidia-smi prints them, the newest card of two, a discrete Vulkan card by name; an integrated GPU and a software rasteriser are no Vulkan device; no answer is no driver', JSON.stringify(read) === JSON.stringify([{ nvidia: { driver: '580.65.06', computeCap: 12 }, vulkanDevice: 'NVIDIA GeForce RTX 5090' }, { nvidia: { driver: '576.88', computeCap: 8.6 } }, {}, { vulkanDevice: 'AMD Radeon RX 7900 XTX (RADV NAVI31)' }, {}]), JSON.stringify(read))
  const old = worldWithLlama('engine-oldllama', { pinned: false })
  const oldBin = join(old.root, 'old-bin')
  mkdirSync(oldBin, { recursive: true })
  writeFileSync(join(oldBin, 'llama-server'), '#!/bin/sh\necho "version: 0.5.0 (build 11146, commit abcdef0)" >&2\n', { mode: 0o755 })
  const NEEDS = serverServe.ENGINE_LINE_NEEDS
  const resolved = await serverLlama.resolveLlamaServer({ env: { ...old.env, PATH: `${oldBin}:/usr/bin:/bin` }, home: old.home, platform: 'darwin', needs: NEEDS })
  check('a llama-server on PATH older than b11829 is refused by name and build; the runtime folder is the pinned road', !resolved.found && resolved.refused === `${join(oldBin, 'llama-server')} is build 11146; Mercury's engine needs llama.cpp b11829 or newer`, JSON.stringify(resolved))
  const onPath = await serverLlama.resolveLlamaServer({ env: { ...old.env, PATH: `${FAKE_BIN}:/usr/bin:/bin` }, home: old.home, platform: 'darwin', needs: NEEDS })
  check('a llama-server on PATH at b11829 or newer is accepted, marked unpinned', onPath.found && !onPath.pinned && onPath.build === pinnedBuild, JSON.stringify(onPath))
  const builtBin = join(old.root, 'built-bin')
  mkdirSync(builtBin, { recursive: true })
  for (const commit of ['184f6536024668e8908ab8c86033d56708e62b40', '184f65360']) {
    writeFileSync(join(builtBin, 'llama-server'), `#!/bin/sh\necho "version: 0.7.0-dev (build 1, commit ${commit})" >&2\n`, { mode: 0o755 })
    const built = await serverLlama.resolveLlamaServer({ env: { ...old.env, PATH: `${builtBin}:/usr/bin:/bin` }, home: old.home, platform: 'darwin', needs: NEEDS })
    check(`a llama-server built from the floor's own commit, whose shallow clone counts build 1 (commit ${commit}), is accepted, marked unpinned`, built.found && !built.pinned && built.build === '1' && built.commit === commit, JSON.stringify(built))
  }
  const help = spawnSync(process.execPath, [FAKE_LLAMA_SCRIPT, '--help'], { encoding: 'utf8', env: { ...process.env, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE) } }).stdout
  const built = async (version: string, helps: string = help): Promise<Awaited<ReturnType<typeof serverLlama.resolveLlamaServer>>> => {
    writeFileSync(join(builtBin, 'help.txt'), helps)
    writeFileSync(join(builtBin, 'llama-server'), `#!/bin/sh\ncase "$1" in\n  --version) echo "${version}" >&2 ;;\n  --help) cat "${join(builtBin, 'help.txt')}" ;;\nesac\n`, { mode: 0o755 })
    return serverLlama.resolveLlamaServer({ env: { ...old.env, PATH: `${builtBin}:/usr/bin:/bin` }, home: old.home, platform: 'darwin', needs: NEEDS })
  }
  const builtAt = join(builtBin, 'llama-server')
  check("the engine's own line is what a build must take: every flag llamaServerArgs passes on either seat, and the three words it passes them", JSON.stringify(NEEDS.map(need => need.flag + (need.word !== undefined ? ' ' + need.word : ''))) === JSON.stringify(['--model', '--alias', '--host', '--port', '--ctx-size', '--parallel', '--jinja', '--flash-attn on', '--cache-type-k', '--cache-type-v', '--device none', '--cache-ram', '--no-webui', '--n-gpu-layers all']), JSON.stringify(NEEDS))
  const atPin = await built(`version: 1.1.1-dev (build 1, commit ${identity.LLAMACPP_RELEASE.commit.slice(0, 7)})`, '')
  check("a shallow clone at the pin's own commit says build 1 and is taken by its commit, with no --help asked of it", atPin.found && !atPin.pinned && identity.llamaCppWords(atPin) === `llama.cpp ${identity.LLAMACPP_RELEASE.commit.slice(0, 7)}`, JSON.stringify(atPin))
  const unstated = ['version: 1.1.1-dev (build 0, commit unknown)', 'version: 1.1.1-dev (build 1, commit abcdef0)', 'version: 1.1.1-dev (build 2, commit c37bd65)']
  const taken = []
  for (const version of unstated) taken.push(await built(version))
  check("a build that cannot say its number (a source archive: build 0; a shallow clone off the pin: build 1; a local commit on one, the owner's patched build: build 2) is never compared with the floor: its --help holds the engine's line, so it is taken, unpinned, and named by its commit with 'build not stated'", taken.every(row => row.found && !row.pinned) && JSON.stringify(taken.map(row => identity.llamaCppWords(row))) === JSON.stringify(['llama.cpp (build not stated)', 'llama.cpp abcdef0 (build not stated)', 'llama.cpp c37bd65 (build not stated)']), JSON.stringify(taken))
  const lacking = []
  for (const version of unstated) lacking.push(await built(version, help.split('\n').filter(line => !line.includes('--cache-ram')).join('\n')))
  const wordless = await built(unstated[2]!, help.replace("or 'all' ", ''))
  check('the same three with a --help that lacks one flag of the line are refused with the flag named, and one whose --n-gpu-layers does not take the word all with the word named; none is told a build number it never claimed', lacking.every(row => !row.found && row.refused === `${builtAt} does not take --cache-ram, which Mercury's engine passes`) && !wordless.found && wordless.refused === `${builtAt} does not take --n-gpu-layers all, which Mercury's engine passes`, JSON.stringify([...lacking, wordless]))
  const stated = await built('version: 0.6.0-dev (build 11000, commit abcdef0)')
  check('a build that states a release number under the floor is refused as before, by its build', !stated.found && stated.refused === `${builtAt} is build 11000; Mercury's engine needs llama.cpp b11829 or newer`, JSON.stringify(stated))
  writeFileSync(builtAt, "#!/bin/sh\necho \"$0: /lib/x86_64-linux-gnu/libc.so.6: version 'GLIBC_2.38' not found\" >&2\nexit 1\n", { mode: 0o755 })
  const unstartable = await serverLlama.resolveLlamaServer({ env: { ...old.env, PATH: `${builtBin}:/usr/bin:/bin` }, home: old.home, platform: 'darwin', needs: NEEDS })
  check('a llama-server that does not start on this machine is refused with what the loader said, not as an old build', !unstartable.found && unstartable.refused === `${builtAt} does not start on this machine (${builtAt}: /lib/x86_64-linux-gnu/libc.so.6: version 'GLIBC_2.38' not found)`, JSON.stringify(unstartable))
  {
    const box = fakeWorld('engine-no-vc-runtime')
    const exe = join(serverLlama.llamaRuntimeBin(box.home), 'llama-server.exe')
    const refusedWith = async (code: number, platform: NodeJS.Platform = 'win32'): Promise<string | undefined> => {
      const resolved = await serverLlama.resolveLlamaServer({ env: { ...box.env, PATH: '' }, home: box.home, platform, needs: NEEDS, exists: path => path === exe || path === exe.slice(0, -4), help: async () => ({ said: '', code }) })
      return resolved.found ? 'found' : resolved.refused
    }
    const runtimeWords = VC_RUNTIME_WORDS.replace('llama-server.exe', exe)
    check("on Windows a llama-server the loader refuses for a missing DLL prints nothing and exits STATUS_DLL_NOT_FOUND: the refusal is the install door's own sentence, the Visual C++ runtime and where it comes from, said of that llama-server by its path, for either spelling of the code; another exit there, and that exit off Windows, keep the exit as it was", (await refusedWith(3221225781)) === runtimeWords && (await refusedWith(-1073741515)) === runtimeWords && serverLlama.llamaServerStartsOutcome({ code: 3221225781 }, 'win32') === VC_RUNTIME_WORDS && (await refusedWith(1)) === `${exe} does not start on this machine (--help exited 1)` && (await refusedWith(3221225781, 'linux')) === `${exe.slice(0, -4)} does not start on this machine (--help exited 3221225781)`, JSON.stringify([await refusedWith(3221225781), await refusedWith(-1073741515), await refusedWith(1), await refusedWith(3221225781, 'linux')]))
  }
  const noLlama = { ...old.env, PATH: '/usr/bin:/bin' }
  const hintOf = async (platform: NodeJS.Platform): Promise<string> => serverServe.runServe(serverServe.parseServeArgs([QWEN_2B.repo]), { env: noLlama, home: old.home, platform }).then(() => '', error => (error as Error).message)
  check("with no llama-server anywhere the hint is true for the platform: '/model installs it' where Mercury has a build to install, and where llama.cpp publishes none for the platform, that and where to put one", (await hintOf('darwin')) === `${SPEAKER}: llama.cpp is not installed on this machine; /model installs it` && (await hintOf('freebsd')) === `${SPEAKER}: llama.cpp is not installed on this machine; llama.cpp publishes no build that Mercury installs on freebsd ${process.arch}; put a llama-server on PATH (build 11829 or newer)`, JSON.stringify([await hintOf('darwin'), await hintOf('freebsd')]))
}

section('the admission and the refusal lines, read by refusal.ts')
{
  const admitted = serverServe.admission(QWEN_4B, 262_144, 1, 16 * GIB)
  check('the 4B at 256k on 16 GiB: 13.6 GiB needed past the 11.2 GiB limit; the line names the KV at the window and what is left under the load limit', admitted.line === 'qwen3_5: one stream at a 262144-token window takes 8.00 GiB, more than the 5.65 GiB left under the load limit; lower --context' && (admitted.needBytes / GIB).toFixed(1) === '13.6', JSON.stringify(admitted))
  const ladder = fit.engineLadder(QWEN_4B, MACHINE_16)
  check("the road's ladder agrees with the server's admission at every rung: the same bytes, the same verdict, on 70% of the machine's memory", ladder.every(rung => { const server = serverServe.admission(QWEN_4B, rung.window, 1, MACHINE_16.ramBytes); return (rung.fit.verdict === 'fits') === (server.line === undefined) && Math.abs(rung.fit.neededGib * GIB - server.needBytes) < 1 }) && fit.chosenEngineWindow(ladder) === 131_072 && fit.reachesAgentFloor(ladder), JSON.stringify(ladder.map(rung => [rung.window, rung.fit.verdict])))
  const read = refusal.readEngineRefusal(`${SPEAKER}: ${admitted.line}`, { window: 262_144, ladder })
  check("refusal.ts: kind memory, the GiB figures, the next window 128k whose cache fits what is left, the engine's prefix stripped", read.kind === 'memory' && read.needGib === 8 && read.leftGib === 5.65 && read.nextWindow === 131_072 && read.line === admitted.line, JSON.stringify(read))
  check('the 4B at 128k fits on 16 GiB (9.6 GiB)', serverServe.admission(QWEN_4B, 131_072, 1, 16 * GIB).line === undefined && (serverServe.admission(QWEN_4B, 131_072, 1, 16 * GIB).needBytes / GIB).toFixed(1) === '9.6')
  const port = refusal.readEngineRefusal(`${SPEAKER}: cannot listen on 127.0.0.1:8080 (AddressInUse)`, {})
  const notPulled = refusal.readEngineRefusal(`${SPEAKER}: ${QWEN_4B.repo} is not in the Hugging Face cache; the engine does not download: run mercury --local-engine pull ${QWEN_4B.repo} first`, {})
  const family = refusal.readEngineRefusal(`${SPEAKER}: no backend for someone/Other on Mercury's engine; it serves a, b`, {})
  check('port in use → kind port with the port; not pulled → kind not-pulled; an unknown model → kind family', port.kind === 'port' && port.port === 8080 && notPulled.kind === 'not-pulled' && family.kind === 'family', JSON.stringify([port, notPulled, family]))
  const died = refusal.readEngineRefusal(`${SPEAKER}: llama.cpp exited 1 · failed\n[llama.cpp] srv  main: bye\n[${SPEAKER}] an aside\n`, { exit: { code: 1, signal: null } })
  const silent = refusal.readEngineRefusal('[llama.cpp] srv  main: bye\n', { exit: { code: null, signal: 'SIGKILL' } })
  check("child lines and the engine's own asides are noise the last-line reader skips; an exit without a word is named by its signal", died.kind === 'other' && died.line === 'llama.cpp exited 1 · failed' && silent.kind === 'exited' && silent.line === 'signal 9 (killed)', JSON.stringify([died, silent]))
  const translated = serverServe.translateRequest({ model: 'x', messages: [], reasoning_effort: 'low', thinking_budget: 512, chat_template_kwargs: { keep: true }, stream_options: { include_usage: true } })
  check("Mercury's wire to the child: reasoning_effort low stays, thinking_budget becomes thinking_budget_tokens, enable_thinking true merged into the client's chat_template_kwargs", translated.reasoning_effort === 'low' && translated.thinking_budget_tokens === 512 && translated.thinking_budget === undefined && JSON.stringify(translated.chat_template_kwargs) === '{"keep":true,"enable_thinking":true}', JSON.stringify(translated))
  const off = serverServe.translateRequest({ reasoning_effort: 'none', thinking_budget: 64 })
  check('reasoning_effort none: enable_thinking false, no reasoning_effort and no budget sent', JSON.stringify(off) === '{"chat_template_kwargs":{"enable_thinking":false}}', JSON.stringify(off))
  const chunk = serverServe.translateReply({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 4, total_tokens: 44 }, timings: FAKE_LLAMA_TIMINGS })
  check("the usage chunk: cached_tokens from llama.cpp's cache_n, llama.cpp's own timings passed through untouched, no block of another engine's name", (chunk.usage as { prompt_tokens_details: { cached_tokens: number } }).prompt_tokens_details.cached_tokens === 12 && JSON.stringify(chunk.timings) === JSON.stringify(FAKE_LLAMA_TIMINGS) && JSON.stringify(Object.keys(chunk)) === '["choices","usage","timings"]', JSON.stringify(chunk))
  const sse = new serverServe.SseTransformer()
  const delta = 'data: {"choices":[{"finish_reason":null,"index":0,"delta":{"content":"caf\\u00e9 says \\"usage\\""}}],  "object":"chat.completion.chunk"}'
  const usageLine = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 4, total_tokens: 44 }, timings: FAKE_LLAMA_TIMINGS })}`
  const usageSent = `data: ${JSON.stringify(serverServe.translateReply(JSON.parse(usageLine.slice(6)) as Record<string, unknown>))}`
  const parseJson = JSON.parse
  let parses = 0
  JSON.parse = ((text: string) => {
    parses++
    return parseJson(text)
  }) as typeof JSON.parse
  const proxied = sse.push(`${delta}\n\n${delta.slice(0, 20)}`) + sse.push(`${delta.slice(20)}\n\n${usageLine}\n\ndata: [DONE]\n`) + sse.push('\ndata: tail') + sse.flush()
  JSON.parse = parseJson
  check('a streamed chunk with no usage key reaches the client byte for byte and unparsed (its own spacing and escapes, a line split across two reads, a content that says "usage" in quotes); only the usage chunk is parsed, once, and gains cached_tokens; [DONE] and an unterminated tail pass as they came', proxied === `${delta}\n\n${delta}\n\n${usageSent}\n\ndata: [DONE]\n\ndata: tail\n` && usageSent.includes('"cached_tokens":12') && parses === 1, JSON.stringify({ parses, proxied }))
  const env = serverServe.childEnv({ PATH: '/x', LLAMA_ARG_API_KEY: 'secret', LLAMA_API_KEY: 'secret', LLAMA_ARG_CTX_SIZE: '1' })
  check('the child never inherits LLAMA_ARG_* or LLAMA_API_KEY; colours off', env.LLAMA_ARG_API_KEY === undefined && env.LLAMA_API_KEY === undefined && env.LLAMA_ARG_CTX_SIZE === undefined && env.PATH === '/x' && env.LLAMA_LOG_COLORS === '0')
  check('the llama-server line: the GGUF, the alias, loopback, the window, one slot, jinja, flash attention, f16 KV, no GPU device, --cache-ram from the prompt cache in MiB, no web UI', serverServe.llamaServerArgs({ model: '/m.gguf', name: 'qwen3.5-4b', window: 131_072, port: 40001, promptCacheGib: 1, backend: 'cpu', kv: 'f16' }).join(' ') === '--model /m.gguf --alias qwen3.5-4b --host 127.0.0.1 --port 40001 --ctx-size 131072 --parallel 1 --jinja --flash-attn on --cache-type-k f16 --cache-type-v f16 --device none --cache-ram 1024 --no-webui')
  const usageError = (args: string[]): boolean => { try { serverServe.parseServeArgs(args); return false } catch (error) { return (error as { code: number }).code === 2 } }
  check("parseServeArgs reads the road's serve line with its drain; a flag the engine does not have (--parallel, --bogus) is a usage error", JSON.stringify(serverServe.parseServeArgs([QWEN_2B.repo, '--name', 'qwen3.5-2b', '--context', '262144', '--prompt-cache-gib', '1', '--port', '8080', '--drain-seconds', '4'])) === JSON.stringify({ repo: QWEN_2B.repo, window: 262_144, port: 8080, host: '127.0.0.1', promptCacheGib: 1, drainSeconds: 4, backend: 'auto', name: 'qwen3.5-2b' }) && usageError([QWEN_2B.repo, '--bogus', '1']) && usageError([QWEN_2B.repo, '--parallel', '2']) && usageError([QWEN_2B.repo, '--host', '0.0.0.0']))
  const keyed = join(fakeWorld('engine-key').home, 'api-key')
  writeFileSync(keyed, '# a comment\nmercury[inference]: KEY-ONE\nbare-key\n')
  check('a key file in the name[scope]: KEY form reads its keys; comments skipped', JSON.stringify(serverServe.readKeyFile(keyed)) === '["KEY-ONE","bare-key"]')
  check('STATUS_DLL_NOT_FOUND after an install names the Visual C++ runtime; exit 0 is fine; another exit is named, of the file by its name on that platform', serverLlama.llamaServerStartsOutcome({ code: 3221225781 }, 'win32') === VC_RUNTIME_WORDS && serverLlama.llamaServerStartsOutcome({ code: 0 }, 'win32') === undefined && serverLlama.llamaServerStartsOutcome({ code: 1 }, 'darwin') === 'llama-server does not start on this machine (--version exited 1)' && serverLlama.llamaServerStartsOutcome({ code: 1 }, 'win32') === 'llama-server.exe does not start on this machine (--version exited 1)')
  const kib = 1234567 * 1024
  check("tasklist's quoted CSV memory cell is read whatever the locale: en-US 1,234,567 K · de-DE 1.234.567 K · fr-FR 1\u202f234\u202f567 Ko · a trailing newline", serverServe.tasklistMemoryBytes('"llama-server.exe","1234","Console","1","1,234,567 K"\r\n') === kib && serverServe.tasklistMemoryBytes('"llama-server.exe","1234","Console","1","1.234.567 K"') === kib && serverServe.tasklistMemoryBytes('"llama-server.exe","1234","Console","1","1\u202f234\u202f567 Ko"\n') === kib && serverServe.tasklistMemoryBytes('INFO: No tasks are running which match the specified criteria.') === undefined, String(serverServe.tasklistMemoryBytes('"llama-server.exe","1234","Console","1","1,234,567 K"')))
  const who = facts.FEED
  check("the feed's lines name Mercury's engine and send the reader to /model", who.exited('qwen3.5-4b', 8080) === "▲ Mercury's engine exited · qwen3.5-4b on 127.0.0.1:8080 · /model starts it again" && who.portBusy(8080) === "▲ Mercury's engine could not listen on 127.0.0.1:8080 · /model takes the next free port" && who.pullFailed('Qwen3.5 4B', 'x') === "▲ Mercury's engine could not pull Qwen3.5 4B · x · /model tries again" && who.tight(2 * GIB, GIB, []) === "▲ Mercury's engine needs 2.0 GiB · 1.0 GiB free" && who.refused('qwen3.5-4b', 131_072, { kind: 'memory', line: 'l', needGib: 8, leftGib: 5.65 }) === "▲ Mercury's engine refused qwen3.5-4b at 128k (needs 8.0 GiB, 5.7 GiB left) · /model" && who.stopped('qwen3.5-2b') === "◌ Mercury's engine stopped qwen3.5-2b · /model serves it again", who.refused('qwen3.5-4b', 131_072, { kind: 'memory', line: 'l', needGib: 8, leftGib: 5.65 }))
}

section("serve against the fake llama-server: 503 while loading, the engine's own API, the stream and the usage chunk, the keyed mode, the client abort, the stop")
{
  const world = worldWithLlama('engine-serve', { env: { FAKE_LLAMA_LOAD_MS: '1500' } })
  const port = await freePort()
  const child = engineProcess(['serve', QWEN_2B.repo, '--name', 'qwen3.5-2b', '--context', '32768', '--prompt-cache-gib', '1', '--port', String(port), '--drain-seconds', '2'], { ...world.env, HOME: world.home })
  const root = `http://127.0.0.1:${port}`
  const loading = await until(async () => (await status(`${root}/health`)) !== 0, 8_000, 50)
  const health503 = await fetch(`${root}/health`).then(r => r.json() as Promise<{ status: string; served_by: string }>)
  const models503 = await status(`${root}/v1/models`)
  check('the port opens at once and answers 503 loading on /health (readiness waits for 200) and on /v1/models (discovery never lists an unready model)', loading && health503.status === 'loading' && health503.served_by === 'mercury-llamacpp' && models503 === 503, JSON.stringify({ health503, models503 }))
  const ready = await until(async () => (await status(`${root}/health`)) === 200, 15_000)
  check('ready when the child answers', ready, child.lines.join(' | '))
  const healthBody = await fetch(`${root}/health`).then(r => r.json() as Promise<Record<string, unknown>>)
  const engineFacts = healthBody.engine as Record<string, unknown>
  check("/health: the model, memory.active from the child's RSS, Mercury's version, backend cpu, the device, served_by, the front end's own pid and llama.cpp's name, build, words and binary; nothing else", JSON.stringify(Object.keys(healthBody)) === '["status","model","memory","version","backend","device","served_by","pid","engine"]' && healthBody.pid === child.pid && healthBody.status === 'ok' && healthBody.model === 'qwen3.5-2b' && (healthBody.memory as { active: number }).active > 0 && healthBody.backend === 'cpu' && typeof healthBody.device === 'string' && healthBody.version === CHILD_VERSION && healthBody.served_by === 'mercury-llamacpp' && engineFacts.name === 'llama.cpp' && engineFacts.build === pinnedBuild && engineFacts.words === pinnedWords && engineFacts.binary === join(world.runtimeBin, 'llama-server'), JSON.stringify(healthBody))
  const list = await fetch(`${root}/v1/models`).then(r => r.json() as Promise<{ data: Array<Record<string, unknown>> }>)
  check("/v1/models: owned_by mercury, served_by mercury-llamacpp, the served window from the child's /props, the reasoning block with the efforts", list.data.length === 1 && list.data[0]!.id === 'qwen3.5-2b' && list.data[0]!.owned_by === 'mercury' && list.data[0]!.served_by === 'mercury-llamacpp' && list.data[0]!.context_length === 32_768 && JSON.stringify((list.data[0]!.reasoning as { supported_efforts: string[] }).supported_efforts) === '["max","xhigh","high","medium","low","minimal","none"]' && (list.data[0]!.reasoning as { default_enabled: boolean }).default_enabled === true, JSON.stringify(list))
  const serverHeader = await fetch(`${root}/health`).then(r => r.headers.get('server'))
  check("the Server header names Mercury's engine", serverHeader === `Mercury-engine/${CHILD_VERSION}`, String(serverHeader))
  const streamed = await fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.5-2b', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'low', thinking_budget: 256, chat_template_kwargs: { keep: 1 } }) }).then(r => r.text())
  const chunks = streamed.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: [DONE]').map(line => JSON.parse(line.slice(6)) as Record<string, unknown>)
  const usageChunks = chunks.filter(chunk => chunk.usage !== undefined)
  const finish = chunks.find(chunk => (chunk.choices as Array<{ finish_reason: string | null }>)[0]?.finish_reason === 'stop')
  check("a streamed turn: the content deltas and the finish chunk pass through, ONE choices: [] usage chunk carrying cached_tokens and llama.cpp's own timings, then [DONE]", streamed.trimEnd().endsWith('data: [DONE]') && finish !== undefined && usageChunks.length === 1 && JSON.stringify(usageChunks[0]!.choices) === '[]' && (usageChunks[0]!.usage as { prompt_tokens_details: { cached_tokens: number } }).prompt_tokens_details.cached_tokens === 12 && (usageChunks[0]!.timings as typeof FAKE_LLAMA_TIMINGS).predicted_per_second === FAKE_LLAMA_TIMINGS.predicted_per_second && chunks.map(chunk => ((chunk.choices as Array<{ delta?: { content?: string } }>)[0]?.delta?.content ?? '')).join('').trim() === FAKE_LLAMA_REPLY, streamed.slice(0, 600))
  const seen = readFileSync(world.llamaLog, 'utf8')
  const request = seen.split('\n').filter(line => line.startsWith('request ')).map(line => JSON.parse(line.slice(8)) as Record<string, unknown>)
  check("the child saw the translated request: enable_thinking true merged beside the client's kwargs, thinking_budget_tokens 256, reasoning_effort low, no thinking_budget", request.length === 1 && JSON.stringify(request[0]!.chat_template_kwargs) === '{"keep":1,"enable_thinking":true}' && request[0]!.thinking_budget_tokens === 256 && request[0]!.reasoning_effort === 'low' && request[0]!.thinking_budget === undefined, JSON.stringify(request))
  check('the child was spawned with the pinned flags and without LLAMA_ARG_* in its environment (only the colour switch)', seen.includes('"--device","none"') && seen.includes('"--cache-ram","1024"') && seen.includes('"--ctx-size","32768"') && seen.includes('env ["LLAMA_LOG_COLORS"]'), seen.split('\n').slice(0, 2).join(' | '))
  const plain = await fetch(`${root}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.5-2b', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'none' }) }).then(r => r.json() as Promise<Record<string, unknown>>)
  check('a non-streamed turn gets the same usage details', (plain.choices as Array<{ message: { content: string } }>)[0]!.message.content === FAKE_LLAMA_REPLY && (plain.usage as { prompt_tokens_details: { cached_tokens: number } }).prompt_tokens_details.cached_tokens === 12, JSON.stringify(plain))
  const unexposed = await Promise.all(['/props', '/memory', '/api/tags'].map(path => status(`${root}${path}`)))
  check("/props, /memory and /api/tags are not exposed (probeLlamaCpp and probeOllama never claim the engine's port)", unexposed.every(code => code === 404), JSON.stringify(unexposed))
  const probe = await probeMercuryEngine(root, { timeoutMs: 2_000 })
  check("Mercury's probe reads it as its own engine: kind mercury, the label Mercury's engine with its version, the model's window and bytes in use", probe?.kind === 'mercury' && probe.label === `Mercury's engine ${CHILD_VERSION}` && probe.version === CHILD_VERSION && probe.models[0]?.server === 'mercury' && probe.models[0].contextWindow?.tokens === 32_768 && (probe.models[0].servedBytes ?? 0) > 0 && probe.models[0].thinkingDeclared === true, JSON.stringify(probe))
  const snapshot = await refreshLocalDiscovery({ force: true, env: { ...process.env, MERCURY_LOCAL_PROBE_TARGETS: `ollama=${root},llamacpp=${root},openai-compatible=${root},mercury=${root}` } })
  check("whatever kind a probe target names for that port, discovery lists the server once per target as Mercury's engine, never as llama.cpp or Ollama", snapshot.servers.length > 0 && snapshot.servers.every(server => server.kind === 'mercury'), JSON.stringify(snapshot.servers.map(server => server.kind)))
  check("the prompt profile sees the engine underneath: localServerKind is llamacpp for the engine's model (one call per message; declared tools only)", localServerKind('local/qwen3.5-2b') === 'llamacpp', String(localServerKind('local/qwen3.5-2b')))
  const retired = await refreshLocalDiscovery({ force: true, env: { ...process.env, MERCURY_LOCAL_PROBE_TARGETS: `${RETIRED_ENGINE_PROBE_KIND}=${root}` } })
  check('a probe target written for the retired engine kind is unknown input: it names no target and nothing is probed', retired.targetCount === 0 && retired.servers.length === 0, JSON.stringify(retired))
  const slow = worldWithLlama('engine-slow', { env: { FAKE_LLAMA_SLOW_MS: '400', FAKE_LLAMA_LOAD_MS: '0' } })
  const slowPort = await freePort()
  slow.env.FAKE_LLAMA_RESET = join(slow.root, 'reset')
  const slowTools = join(slow.root, 'tools')
  mkdirSync(slowTools)
  const tokenRead = join(slow.root, 'token-read')
  writeFileSync(join(slowTools, 'ps'), `#!/bin/sh\ncase "$*" in *"lstart= -p $PPID") ;; *lstart=*) while [ ! -e '${tokenRead}' ]; do sleep 0.05; done ;; esac\nexec /bin/ps "$@"\n`, { mode: 0o755 })
  slow.env.PATH = `${slowTools}${delimiter}${slow.env.PATH}`
  const slowChild = engineProcess(['serve', QWEN_2B.repo, '--name', 'qwen3.5-2b', '--context', '4096', '--port', String(slowPort), '--drain-seconds', '1'], { ...slow.env, HOME: slow.home })
  const frontReady = async (): Promise<boolean> => (await status(`http://127.0.0.1:${slowPort}/health`)) === 200
  const childReady = await until(async () => {
    const inner = /"--port","(\d+)"/.exec(existsSync(slow.llamaLog) ? readFileSync(slow.llamaLog, 'utf8') : '')?.[1]
    return inner !== undefined && (await status(`http://127.0.0.1:${inner}/health`)) === 200
  }, 15_000, 20)
  const tokenByPs = processStartProbeKind() === 'posix-ps'
  const readyUnrecorded = tokenByPs && (await until(frontReady, 600, 20))
  writeFileSync(tokenRead, '')
  await until(frontReady, 15_000, 20)
  const atReady = serverServe.readChildPidFile(slowPort)
  if (tokenByPs) check("where ps reads the start token, the front answers ready only once its llama-server is on the port's record: while the child's start token is still being read (a ps that has not answered) a healthy llama-server leaves /health at 503", childReady && !readyUnrecorded, JSON.stringify({ childReady, readyUnrecorded }))
  check("the first 200 finds the llama-server's pid and its start token on the port's record", childReady && atReady !== undefined && alive(atReady.pid) && atReady.token !== '', JSON.stringify({ childReady, atReady }))
  const controller = new AbortController()
  const aborted = fetch(`http://127.0.0.1:${slowPort}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.5-2b', stream: true, messages: [{ role: 'user', content: 'hi' }] }), signal: controller.signal }).then(async r => { await r.body?.getReader().read(); controller.abort() }).catch(() => undefined)
  await aborted
  const cutSeen = await until(async () => slowChild.lines.some(line => line === `[${SPEAKER}] the client dropped the reply; the request to llama.cpp was cut`), 5_000)
  const closedSeen = await until(async () => readFileSync(slow.llamaLog, 'utf8').includes('client closed before the end'), 3_000)
  check("a client that drops the stream (Esc, an interrupt) drops the child's generation too: the engine cut the request to llama.cpp and said so; the fake llama-server saw the close before its end", cutSeen && closedSeen, JSON.stringify({ cutSeen, closedSeen, lines: slowChild.lines.slice(-3), log: readFileSync(slow.llamaLog, 'utf8').slice(-200) }))
  writeFileSync(slow.env.FAKE_LLAMA_RESET, '')
  const resetReply = await fetch(`http://127.0.0.1:${slowPort}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.5-2b', stream: true, messages: [{ role: 'user', content: 'hi' }] }) }).then(r => r.text(), () => '')
  const resetSeen = await until(async () => readFileSync(slow.llamaLog, 'utf8').includes('reset the stream'), 3_000)
  const MIB = 1024 ** 2
  const rawPost = (headers: string, send: (socket: ReturnType<typeof netConnect>) => void): Promise<string> =>
    new Promise(resolve => {
      let reply = ''
      const socket = netConnect(slowPort, '127.0.0.1', () => {
        socket.write(`POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n${headers}\r\n\r\n`)
        send(socket)
      })
      socket.on('data', chunk => { reply += String(chunk) })
      socket.on('error', () => undefined)
      socket.on('close', () => resolve(reply))
      setTimeout(() => socket.destroy(), 30_000).unref()
    })
  const piece = Buffer.concat([Buffer.from(`${MIB.toString(16)}\r\n`), Buffer.alloc(MIB, 0x61), Buffer.from('\r\n')])
  const atCap = await rawPost('Transfer-Encoding: chunked\r\nConnection: close', socket => {
    for (let sent = 0; sent < 64; sent++) socket.write(piece)
    socket.write('0\r\n\r\n')
  })
  const overDeclared = await rawPost(`Content-Length: ${64 * MIB + 1}`, () => undefined)
  const overStreamed = await rawPost('Transfer-Encoding: chunked', socket => {
    for (let sent = 0; sent < 64; sent++) socket.write(piece)
    socket.write('1\r\na\r\n')
  })
  const afterTooLarge = await status(`http://127.0.0.1:${slowPort}/health`)
  check('a request body past 64 MiB is refused with 413 and never held: a body of exactly 64 MiB is read (and refused only as not JSON); one that declares 64 MiB + 1 byte is answered before a byte of it is read; one streamed without a length is answered at the byte that passes the cap with its body still open; each 413 closes its connection, and the front still answers', atCap.startsWith('HTTP/1.1 400 ') && atCap.includes('"code":"invalid_json"') && [overDeclared, overStreamed].every(reply => reply.startsWith('HTTP/1.1 413 ') && /\r\nconnection: close\r\n/i.test(reply) && reply.includes('"code":"request_too_large"')) && afterTooLarge === 200, JSON.stringify({ atCap: atCap.slice(0, 40), declared: overDeclared.slice(0, 160), streamed: overStreamed.slice(0, 160), afterTooLarge }))
  await sleep(200)
  slowChild.kill('SIGTERM')
  await slowChild.exit
  const slowDraining = slowChild.lines.find(line => line.startsWith('shutting down (SIGTERM): draining')) ?? ''
  check('a stream the client dropped and a stream llama.cpp reset part-way each left the count of requests in progress once: the stop counts 0 and drains without waiting', resetSeen && !resetReply.includes('[DONE]') && slowDraining.includes('; 0 request(s) in progress ') && slowChild.lines.includes('shutting down: drained'), JSON.stringify({ resetSeen, resetReply: resetReply.slice(-120), slowDraining }))
  const keyWorld = worldWithLlama('engine-keyed')
  const keyFile = join(keyWorld.home, 'api-key')
  writeFileSync(keyFile, 'mercury[inference]: SECRET-KEY\n')
  const keyPort = await freePort()
  const keyChild = engineProcess(['serve', QWEN_2B.repo, '--name', 'qwen3.5-2b', '--context', '4096', '--host', '127.0.0.1', '--api-key-file', keyFile, '--port', String(keyPort), '--drain-seconds', '1'], { ...keyWorld.env, HOME: keyWorld.home })
  await until(async () => (await status(`http://127.0.0.1:${keyPort}/health`)) === 200, 15_000)
  const keyedHealth = await fetch(`http://127.0.0.1:${keyPort}/health`).then(r => r.json() as Promise<Record<string, unknown>>)
  const keyedModels = await status(`http://127.0.0.1:${keyPort}/v1/models`)
  const withKey = await fetch(`http://127.0.0.1:${keyPort}/v1/models`, { headers: { authorization: 'Bearer SECRET-KEY' } }).then(r => r.status)
  check('keyed: /health shows the status and who serves only; /v1/models answers 401 without the key and 200 with it', JSON.stringify(keyedHealth) === '{"status":"ok","served_by":"mercury-llamacpp"}' && keyedModels === 401 && withKey === 200, JSON.stringify({ keyedHealth, keyedModels, withKey }))
  keyChild.kill('SIGTERM')
  await keyChild.exit
  const pidFile = identity.engineChildPidFile(port)
  const remembered = serverServe.readChildPidFile(port)
  const childPid = remembered?.pid ?? 0
  check("the llama-server child's pid and its start token are remembered beside the front port while serving, under the engine's own temp folder", remembered !== undefined && alive(childPid) && remembered.token !== '' && pidFile.endsWith(join('mercury-engine', `port-${port}.pid`)), JSON.stringify({ remembered, pidFile }))
  child.kill('SIGTERM')
  const exit = await child.exit
  await sleep(200)
  check('SIGTERM: the draining words name the 2.0 s the serve line asked for, the child stopped (its stop logged), the pid file gone, exit 0, the port free', exit.code === 0 && child.lines.some(line => line.startsWith('shutting down (SIGTERM): draining') && line.endsWith('may finish within 2.0 s')) && child.lines.includes('shutting down: drained') && readFileSync(world.llamaLog, 'utf8').includes('stopped') && !existsSync(pidFile) && !alive(childPid) && (await status(`${root}/health`)) === 0, JSON.stringify({ exit, lines: child.lines.slice(-4) }))
  check('the serving line named the engine, the window and the prompt cache', child.lines.some(line => line.startsWith(`serving qwen3.5-2b at http://127.0.0.1:${port}/v1 (Mercury's engine: ${pinnedWords} on the CPU; context: 32768; prompt cache: 1 GiB; loaded in`)), child.lines.join(' | '))
}

section('the refusals from the serve verb: not pulled, port in use, an unknown model, llama.cpp missing, the child dying')
{
  const world = worldWithLlama('engine-refuse', { gguf: false })
  const run = async (args: string[], env: NodeJS.ProcessEnv = { ...world.env, HOME: world.home }): Promise<{ code: number | null; last: string }> => {
    const child = engineProcess(args, env)
    const exit = await child.exit
    return { code: exit.code, last: child.lines[child.lines.length - 1] ?? '' }
  }
  const notPulled = await run(['serve', QWEN_4B.repo, '--port', '1'])
  check('a model not in the cache refuses before any spawn and names the pull verb (the road reads not-pulled)', notPulled.code === 1 && notPulled.last === `${SPEAKER}: ${QWEN_4B.repo} is not in the Hugging Face cache; the engine does not download: run mercury --local-engine pull ${QWEN_4B.repo} first`, notPulled.last)
  const parallel = await run(['serve', QWEN_2B.repo, '--parallel', '2', '--port', '1'])
  check('--parallel is not a flag of this engine: a usage error, exit 2', parallel.code === 2 && parallel.last === `${SPEAKER}: unknown flag --parallel`, parallel.last)
  const unknown = await run(['serve', 'someone/Other-MLX-4bit', '--port', '1'])
  check("an unknown model: no backend for it on Mercury's engine, the table named by its GGUF repositories (the road reads family)", unknown.code === 1 && unknown.last === `${SPEAKER}: no backend for someone/Other-MLX-4bit on Mercury's engine; it serves unsloth/Qwen3.5-4B-GGUF, unsloth/Qwen3.5-2B-GGUF, unsloth/Qwen3.8-27B-GGUF, unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF`, unknown.last)
  const byName = await run(['serve', 'qwen3.5-4b', '--port', '1'])
  check('a checkpoint is also named by its short name: the same not-pulled refusal for its repository', byName.code === 1 && byName.last.startsWith(`${SPEAKER}: ${QWEN_4B.repo} is not in the Hugging Face cache`), byName.last)
  const pulled = worldWithLlama('engine-refuse-port')
  const holder = createNetServer()
  const busyPort = await freePort()
  await new Promise<void>(resolve => holder.listen(busyPort, '127.0.0.1', resolve))
  const busy = await run(['serve', QWEN_2B.repo, '--port', String(busyPort)], { ...pulled.env, HOME: pulled.home })
  holder.close()
  check('a port in use: cannot listen … (AddressInUse), nothing spawned', busy.code === 1 && busy.last === `${SPEAKER}: cannot listen on 127.0.0.1:${busyPort} (AddressInUse)` && !existsSync(pulled.llamaLog), busy.last)
  const noLlama = worldWithLlama('engine-refuse-nollama', { pinned: false, env: { PATH: '/usr/bin:/bin' } })
  const missing = await run(['serve', QWEN_2B.repo, '--port', String(await freePort())], { ...noLlama.env, HOME: noLlama.home })
  const here = await serverLlama.pickLlamaRelease()
  check("llama.cpp missing: the refusal says what this machine's own install would do, '/model installs it' wherever a pinned build can start on it", missing.code === 1 && missing.last === `${SPEAKER}: llama.cpp is not installed on this machine; ${here.asset !== undefined ? '/model installs it' : serverLlama.llamaNoFetchWords(here, process.platform, process.arch)}`, missing.last)
  const dying = worldWithLlama('engine-refuse-die', { env: { FAKE_LLAMA_DIE: '1' } })
  const died = await run(['serve', QWEN_2B.repo, '--port', String(await freePort())], { ...dying.env, HOME: dying.home })
  check("the child dying before ready: the engine exits with its code and speaks the child's last line (the road's exited reader)", died.code === 1 && died.last === `${SPEAKER}: llama.cpp exited 1 · error: failed to allocate the KV cache (fake)`, died.last)
}

section('the stale-child reaper: a remembered pid is killed only when its start token matches and the image is a llama-server; an empty or stale token never kills')
{
  const reapPort = await freePort()
  const stray = spawn('sleep', ['60'], { stdio: 'ignore' })
  const strayExit = new Promise<string | null>(resolve => stray.once('exit', (_code, signal) => resolve(signal)))
  await serverServe.rememberChild(reapPort, stray.pid!, async () => 'T1')
  const stored = serverServe.readChildPidFile(reapPort)
  check('the pid file holds the pid and the token', stored?.pid === stray.pid && stored.token === 'T1', JSON.stringify(stored))
  const said: string[] = []
  const notMine = await serverServe.reapStaleChild(reapPort, 'darwin', line => said.push(line), { startToken: async () => 'T2', isLlamaServer: async () => true })
  check('a pid whose live start token differs (reused since) is left alone and the file is dropped', !notMine && alive(stray.pid!) && serverServe.readChildPidFile(reapPort) === undefined && said.length === 0)
  await serverServe.rememberChild(reapPort, stray.pid!, async () => null)
  const noToken = await serverServe.reapStaleChild(reapPort, 'darwin', line => said.push(line), { startToken: async () => 'T1', isLlamaServer: async () => true })
  check('a pid remembered without a token (the reader failed at start) is never killed', !noToken && alive(stray.pid!))
  await serverServe.rememberChild(reapPort, stray.pid!, async () => 'T1')
  const notLlama = await serverServe.reapStaleChild(reapPort, 'darwin', line => said.push(line), { startToken: async () => 'T1', isLlamaServer: async () => false })
  check('a matching token on a process that is not a llama-server is left alone', !notLlama && alive(stray.pid!))
  const unread = await serverServe.reapStaleChild(reapPort, 'darwin', line => said.push(line), { startToken: async () => null, isLlamaServer: async () => true })
  check("a pid whose start token cannot be read just now is left alone and stays on the port's record, as the one whose image could not be read did", !unread && alive(stray.pid!) && serverServe.readChildPidFile(reapPort)?.pid === stray.pid && said.length === 0, JSON.stringify(serverServe.readChildPidFile(reapPort)))
  const next = spawn('sleep', ['60'], { stdio: 'ignore' })
  await serverServe.rememberChild(reapPort, next.pid!, async () => 'T7')
  const onRecord = (): string => (existsSync(identity.engineChildPidFile(reapPort)) ? readFileSync(identity.engineChildPidFile(reapPort), 'utf8') : '')
  const both = onRecord()
  check("the next serve's child goes on the record first and the stray it could not read stays under it", serverServe.readChildPidFile(reapPort)?.pid === next.pid && both === `${next.pid}\nT7\n${stray.pid}\nT1\n`, JSON.stringify(both))
  const reaped = await serverServe.reapStaleChild(reapPort, 'darwin', line => said.push(line), { startToken: async pid => (pid === stray.pid ? 'T1' : null), isLlamaServer: async () => true })
  const signal = await strayExit
  const kept = onRecord()
  check('pid, token and image all matching: the stray is stopped and the engine says so, once; the child beside it on the record stays there', reaped && signal === 'SIGTERM' && said.length === 1 && said[0] === `[${SPEAKER}] stopped a llama-server left behind by an earlier serve on port ${reapPort} (pid ${stray.pid})` && alive(next.pid!) && kept === `${next.pid}\nT7\n`, JSON.stringify({ reaped, signal, said, kept }))
  next.kill('SIGKILL')
  rmSync(identity.engineChildPidFile(reapPort), { force: true })
}

section('pull: the HF-hub layout under the GGUF repository, Range resume, the pinned sha256, a hard link into the snapshot')
{
  const world = worldWithLlama('engine-pull', { gguf: false })
  const bytes = Buffer.alloc(300_000)
  for (let at = 0; at < bytes.length; at += 1) bytes[at] = (at * 31 + 7) & 0xff
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const ranges: string[] = []
  const agents: string[] = []
  const hub: Server = createServer((request, response) => {
    const range = request.headers.range
    ranges.push(range ?? 'none')
    agents.push(String(request.headers['user-agent']))
    const from = range !== undefined ? Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0) : 0
    const body = bytes.subarray(from)
    response.writeHead(range !== undefined ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length), ...(range !== undefined ? { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` } : {}) })
    response.end(body)
  })
  const hubPort = await freePort()
  await new Promise<void>(resolve => hub.listen(hubPort, '127.0.0.1', resolve))
  const gguf = { repo: 'fixture/Small-GGUF', file: 'Small-Q4_K_M.gguf', quant: 'Q4_K_M', revision: 'abc1234567890abcdef1234567890abcdef123456', sha256, bytes: bytes.length }
  const env = { ...world.env, HF_ENDPOINT: `http://127.0.0.1:${hubPort}` }
  const paths = hfCache.ggufPaths(world.cache, gguf)
  mkdirSync(join(paths.base, 'blobs'), { recursive: true })
  writeFileSync(paths.incomplete, bytes.subarray(0, 100_000))
  const progress: number[] = []
  const outcome = await serverPull.pullGguf(world.cache, gguf, { env, onBytes: have => progress.push(have) })
  check("a partial blob resumes with Range: bytes=100000- under the engine's own user-agent, the whole file is re-hashed and matches, the blob is named by its sha256 and hard-linked into snapshots/<revision>/<file>", ranges[0] === 'bytes=100000-' && agents[0] === `mercury-engine/1.0.6` && outcome.downloaded && outcome.bytes === bytes.length && existsSync(paths.blob) && statSync(paths.blob).nlink === 2 && readFileSync(paths.snapshotFile).equals(bytes) && !existsSync(paths.incomplete) && progress[progress.length - 1] === bytes.length && hfCache.ggufOnDisk(world.cache, gguf).complete, JSON.stringify({ ranges, agents, outcome, progress: progress.slice(-2) }))
  check('no refs/main is written (huggingface_hub owns that file)', !existsSync(join(paths.base, 'refs', 'main')))
  const again = await serverPull.pullGguf(world.cache, gguf, { env })
  check('pulling again downloads nothing', !again.downloaded && ranges.length === 1)
  const wrong = { ...gguf, sha256: 'f'.repeat(64) }
  const wrongPaths = hfCache.ggufPaths(world.cache, wrong)
  const refused = await serverPull.pullGguf(world.cache, wrong, { env }).then(() => undefined, error => error as Error)
  check('a download whose sha256 is not the pinned one is discarded with the refusal, the .incomplete removed', refused instanceof serverPull.GgufPullError && refused.message.includes('did not match its pinned sha256') && !existsSync(wrongPaths.incomplete) && !existsSync(wrongPaths.blob), String(refused))
  const out: string[] = []
  const err: string[] = []
  const cli = await serverMain.runLocalEngine(['pull', QWEN_2B.repo], { env, home: world.home, stdout: text => out.push(text), stderr: text => err.push(text) })
  check('the pull verb takes the GGUF repository and names the pinned revision and file; against the fixture hub the bytes are not the pinned file, so the pull refuses and leaves no blob', cli === 1 && out[0] === `[${SPEAKER}] downloading unsloth/Qwen3.5-2B-GGUF@f6d5376 Qwen3.5-2B-Q4_K_M.gguf (1.28 GB) from Hugging Face\n` && (err[0]!.includes('did not match its pinned sha256') || err[0]!.includes('ended at')) && !existsSync(hfCache.ggufPaths(world.cache, QWEN_2B.gguf).blob), JSON.stringify({ cli, out, err }))
  err.length = 0
  const retiredName = await serverMain.runLocalEngine(['pull', 'mlx-community/Qwen3.5-2B-MLX-4bit'], { env, home: world.home, stdout: text => out.push(text), stderr: text => err.push(text) })
  check('the repository of another engine is no name of a checkpoint here: the pull refuses with the table', retiredName === 1 && err[0]!.startsWith(`${SPEAKER}: no backend for mlx-community/Qwen3.5-2B-MLX-4bit on Mercury's engine; it serves unsloth/Qwen3.5-4B-GGUF, `), JSON.stringify(err))
  const named = `${QWEN_2B.repo}@${QWEN_2B.gguf.revision.slice(0, 7)} ${QWEN_2B.gguf.file}`
  const gb = (bytes: number): string => (bytes / 1e9).toFixed(2)
  const verb = async (at: ReturnType<typeof fakeWorld>): Promise<{ code: number; out: string[]; err: string[] }> => {
    const said = { out: [] as string[], err: [] as string[] }
    const code = await serverMain.runLocalEngine(['pull', QWEN_2B.repo], { env: { ...at.env, HF_ENDPOINT: env.HF_ENDPOINT }, home: at.home, stdout: text => said.out.push(text), stderr: text => said.err.push(text) })
    return { code, ...said }
  }
  const before = ranges.length
  const cached = await verb(fakeWorld('engine-pull-cached', { ggufSeeds: [QWEN_2B.gguf] }))
  check('a checkpoint already in the cache says so in one line: the hub is not asked and the word downloading is not said', cached.code === 0 && cached.out.join('') === `[${SPEAKER}] ${QWEN_2B.repo}: ${QWEN_2B.gguf.bytes} bytes on disk · sha256 verified · already in the cache\n` && cached.err.length === 0 && ranges.length === before, JSON.stringify(cached))
  const kept = 151_573_428
  const resumed = await verb(fakeWorld('engine-pull-resumed', { ggufSeeds: [{ ...QWEN_2B.gguf, partialBytes: kept }] }))
  check('a pull that goes on from bytes kept by a stopped one says how much is on disk and how much is left, and asks the hub for the rest only', resumed.out[0] === `[${SPEAKER}] resuming ${named} from Hugging Face · ${gb(kept)} of ${gb(QWEN_2B.gguf.bytes)} GB on disk, ${gb(QWEN_2B.gguf.bytes - kept)} GB left\n` && resumed.out[0]!.includes('0.15 of 1.28 GB on disk, 1.13 GB left') && ranges.at(-1) === `bytes=${kept}-`, JSON.stringify({ resumed, asked: ranges.at(-1) }))
  hub.close()
  if (process.platform !== 'win32') {
    const stalled: Server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(QWEN_2B.gguf.bytes) })
      response.write(Buffer.alloc(65_536, 7))
    })
    const stalledPort = await freePort()
    await new Promise<void>(resolve => stalled.listen(stalledPort, '127.0.0.1', resolve))
    const fresh = fakeWorld('engine-pull-stopped')
    const child = spawn(process.execPath, [ENGINE_ENTRY, identity.ENGINE_FLAG, 'pull', QWEN_2B.repo], { env: { ...fresh.env, HOME: fresh.home, HF_ENDPOINT: `http://127.0.0.1:${stalledPort}`, FAKE_ENGINE_RAM_BYTES: String(16 * GIB) }, stdio: ['ignore', 'pipe', 'pipe'] })
    const said = { out: '', err: '' }
    child.stdout.on('data', chunk => { said.out += String(chunk) })
    child.stderr.on('data', chunk => { said.err += String(chunk) })
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
    const incomplete = hfCache.ggufPaths(fresh.cache, QWEN_2B.gguf).incomplete
    await until(async () => child.exitCode !== null || (existsSync(incomplete) && statSync(incomplete).size > 0), 20_000)
    child.kill('SIGTERM')
    const exit = await exited
    stalled.closeAllConnections()
    stalled.close()
    check('a pull stopped by a signal prints the stop sentence, exits 143 and keeps its bytes for the next pull', exit.code === 143 && said.out === `[${SPEAKER}] downloading ${named} (${gb(QWEN_2B.gguf.bytes)} GB) from Hugging Face\n` && said.err === `${SPEAKER}: the download stopped; it resumes next time\n` && statSync(incomplete).size > 0, JSON.stringify({ exit, said }))
  }
}

section("the pull as the road runs it: the engine's pull verb as a child, its progress read from the cache, its exit and its stop")
{
  const pull = await import('../../src/models/local-engine/pull.ts')
  const world = fakeWorld('engine-pull-road')
  const standIn = join(world.root, 'pull-stand-in.js')
  writeFileSync(standIn, [
    "const fs = require('node:fs'); const path = require('node:path')",
    'const repo = process.argv[4]',
    "fs.writeFileSync(path.join(process.env.STAND_IN_OUT, 'argv.json'), JSON.stringify(process.argv.slice(2)))",
    "const blobs = path.join(process.env.HF_HUB_CACHE, 'models--' + repo.replace('/', '--'), 'blobs')",
    'fs.mkdirSync(blobs, { recursive: true })',
    "fs.writeFileSync(path.join(blobs, 'part.incomplete'), Buffer.alloc(Number(process.env.STAND_IN_BYTES)))",
    "console.log('downloading ' + repo)",
    "if (process.env.STAND_IN_MODE === 'hang') setInterval(() => {}, 1000)",
    "else if (process.env.STAND_IN_MODE === 'grow') { let ticks = 0; setInterval(() => { fs.appendFileSync(path.join(blobs, 'part.incomplete'), Buffer.alloc(4_000_000)); if (++ticks === 12) process.exit(Number(process.env.STAND_IN_EXIT)) }, 100) }",
    'else setTimeout(() => process.exit(Number(process.env.STAND_IN_EXIT)), 200)',
  ].join('\n'))
  const run = (mode: string, exit: number, signal?: AbortSignal): { progress: Array<{ repo: string; bytes: number; totalBytes?: number }>; done: Promise<unknown> } => {
    const progress: Array<{ repo: string; bytes: number; totalBytes?: number }> = []
    const done = pull.pullCheckpoint(QWEN_2B.repo, row => progress.push(row), { entry: standIn, env: { ...world.env, STAND_IN_OUT: world.root, STAND_IN_BYTES: '640000', STAND_IN_MODE: mode, STAND_IN_EXIT: String(exit) }, cacheRoot: world.cache, pollMs: 25, logDir: join(world.home, 'logs'), ...(signal !== undefined ? { signal } : {}) }).then(() => 'pulled', error => error)
    return { progress, done }
  }
  const whole = run('exit', 0)
  const pulled = await whole.done
  check("the child is the engine's own pull verb for that repository, its output goes to the pull log, and the progress is the bytes in the cache over the checkpoint's download size", pulled === 'pulled' && readFileSync(join(world.root, 'argv.json'), 'utf8') === JSON.stringify([identity.ENGINE_FLAG, 'pull', QWEN_2B.repo]) && readFileSync(join(world.home, 'logs', `pull-${hfCache.cacheDirOfRepo(QWEN_2B.repo)}.log`), 'utf8').includes(`downloading ${QWEN_2B.repo}`) && whole.progress[0]?.repo === QWEN_2B.repo && whole.progress.at(-1)?.bytes === 640_000 && whole.progress.every(row => row.totalBytes === QWEN_2B.downloadBytes), JSON.stringify({ pulled: String(pulled), last: whole.progress.at(-1) }))
  const failed = await run('exit', 3).done
  check('a pull that exits with a code says so and is not a stop', failed instanceof pull.EnginePullError && failed.message === 'the pull exited 3' && failed.stopped === false && failed.repo === QWEN_2B.repo, String(failed))
  const hanging = run('hang', 0)
  await until(async () => hanging.progress.some(row => row.bytes === 640_000), 10_000)
  const stopped = pull.stopEnginePull(QWEN_2B.repo)
  const ended = await hanging.done
  check('stopping a pull ends its child and says the download resumes next time; a second stop finds nothing to stop', stopped && ended instanceof pull.EnginePullError && ended.stopped === true && ended.message === 'the download stopped · it resumes next time' && pull.stopEnginePull(QWEN_2B.repo) === false, String(ended))
  const unknown = await pull.pullCheckpoint('someone/Another-GGUF', () => undefined, { entry: standIn, env: world.env, cacheRoot: world.cache, logDir: join(world.home, 'logs') }).then(() => 'pulled', error => error)
  check("a repository that is no checkpoint of the engine is refused before any child", unknown instanceof pull.EnginePullError && unknown.message === "Mercury's engine has no checkpoint named someone/Another-GGUF", String(unknown))
  check('the percent never reads 100 before the pull ends, and reads nothing without a size; the line the card shows is the verb', pull.pullPercent(0, 1000) === 0 && pull.pullPercent(500, 1000) === 50 && pull.pullPercent(1000, 1000) === 99 && pull.pullPercent(5, undefined) === undefined && pull.pullCommandLine(QWEN_2B.repo) === `mercury --local-engine pull ${QWEN_2B.repo}`)
  const paceOf = (samples: readonly { at: number; bytes: number }[], total = 1_280_835_840): ReturnType<typeof pull.pullPace> => pull.pullPace(samples, total)
  const steady = paceOf([{ at: 0, bytes: 100_000_000 }, { at: 10_000, bytes: 121_000_000 }])
  check("the pull's pace is the bytes gained between the oldest and the newest reading it holds, and the time left is what remains at that rate; one reading, or none gained, is no pace, and no rate or time is made up", steady.bytesPerSecond === 2_100_000 && Math.round(steady.secondsLeft ?? 0) === 552 && JSON.stringify(paceOf([{ at: 0, bytes: 5 }])) === '{}' && JSON.stringify(paceOf([{ at: 0, bytes: 5 }, { at: 9_000, bytes: 5 }])) === '{}' && JSON.stringify(paceOf([])) === '{}' && pull.pullPace([{ at: 0, bytes: 0 }, { at: 1_000, bytes: 10 }], undefined).secondsLeft === undefined, JSON.stringify(steady))
  check("the row's words as 1.1.4 said them: what is on disk of the total, the rate, the time left", facts.pullWords(121_000_000, 1_280_835_840, steady) === '0.1 GB of 1.3 GB · 2 MB/s · about 9 min' && facts.pullWords(1_200_000_000, 1_280_835_840, { bytesPerSecond: 2_100_000, secondsLeft: 38 }) === '1.2 GB of 1.3 GB · 2 MB/s · under 2 min' && facts.pullWords(0, 1_280_835_840, {}) === '0.0 GB of 1.3 GB' && facts.pullWords(5, undefined, {}) === '0.0 GB', facts.pullWords(121_000_000, 1_280_835_840, steady))
  check("the feed's line after a pull says the file was verified: the pull verb exits 0 only once its sha256 matched", facts.FEED.pulled('Qwen3.5 2B', 1_280_835_840) === "Mercury's engine pulled Qwen3.5 2B · 1.3 GB · sha256 verified · starting it", facts.FEED.pulled('Qwen3.5 2B', 1_280_835_840))
  {
    const road = await import('../../src/commands/model/engine/road.ts')
    const fresh = worldWithLlama('engine-pull-paced', { gguf: false })
    const found = await engine.findLocalEngine({ env: fresh.env, home: fresh.home, platform: 'darwin' })
    const read = (): ReturnType<typeof facts.readEngineFacts> => facts.readEngineFacts({ cacheRoot: fresh.cache, machine: MACHINE_16, engine: found, env: fresh.env, home: fresh.home, served: [], servedFile: join(fresh.home, 'served.json'), localModels: () => [], diskFreeBytes: () => 200 * GIB })
    const row = (await read()).rows.find(candidate => candidate.repo === QWEN_2B.repo)!
    const seen: string[] = []
    road.__resetEngineRoadForTest()
    const unsubscribe = road.subscribeEngineRoad(() => {
      const act = road.engineRoadActs()[QWEN_2B.repo]
      if (act?.kind === 'pulling' && seen.at(-1) !== act.words) seen.push(act.words)
    })
    await road.onEngineAct({ kind: 'serve', row, window: 32_768 }, read, { pull: { entry: standIn, env: { ...fresh.env, STAND_IN_OUT: fresh.root, STAND_IN_BYTES: '0', STAND_IN_MODE: 'grow', STAND_IN_EXIT: '3' }, cacheRoot: fresh.cache, pollMs: 50, logDir: join(fresh.home, 'logs') } })
    unsubscribe()
    road.__resetEngineRoadForTest()
    const paced = seen.filter(words => / · \d+ MB\/s · (about \d+ min|under 2 min)$/.test(words))
    check("as the road runs a pull its row carries those words from the bytes the cache really holds: the first reading has no rate, later ones a rate in the tens of MB a second and a time left, read from a child that grows its file by 4 MB every tenth of a second", row.state === 'not-pulled' && seen[0] === '0.0 GB of 1.3 GB' && paced.length > 0 && paced.every(words => /^0\.0 GB of 1\.3 GB · \d{2} MB\/s · under 2 min$/.test(words)), JSON.stringify(seen.slice(0, 8)))
  }
}

section('install: the pinned archive fetched, its size and sha256 verified before anything is unpacked, unpacked into the runtime folder ggufServer.ts reads, the llama-server that stood there kept, llama-server --version run after; a wrong digest or an escaping entry is refused')
{
  const world = worldWithLlama('engine-install', { pinned: false, gguf: false })
  const exe = Buffer.from('MZ fake llama-server.exe')
  const zip = Buffer.from(zipSync({ 'llama-server.exe': new Uint8Array(exe), 'ggml-cpu-haswell.dll': new Uint8Array(Buffer.from('dll')), 'LICENSE-LLVM-OpenMP': new Uint8Array(Buffer.from('licence')) }))
  const pinnedZip = identity.LLAMACPP_RELEASE_ASSETS['win32-x64-cpu']
  const pinnedTar = identity.LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal']
  const pinnedCuda = identity.LLAMACPP_RELEASE_ASSETS['linux-x64-cuda-13.5']
  const noDrivers = async (): Promise<Record<string, never>> => ({})
  const glibc239 = async (): Promise<string> => '2.39'
  const fileOf = (name: string, url: string, bytes: Buffer): { name: string; url: string; bytes: number; sha256: string } => ({ name, url, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  const asset = fileOf(pinnedZip.name, 'http://fixture/llama.zip', zip)
  const fetchImpl = (async (url: string | URL | Request) => new Response(String(url) === asset.url ? zip : 'nope', { status: String(url) === asset.url ? 200 : 404 })) as typeof fetch
  const lines: string[] = []
  const found = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: world.home, env: world.env, fetchImpl, asset, onLine: line => lines.push(line), startCheck: async () => ({ code: 0 }), exists: path => existsSync(path) })
  const winBin = serverLlama.llamaRuntimeBin(world.home, 'win32')
  check("on Windows the install unpacks the zip flat into Mercury\\host\\runtime\\llama.cpp\\build\\bin under the home's AppData\\Local (the folder ggufServer.ts checks first), puts nothing in ~\\.local\\share, names the download, its bytes, the digest and the count, and returns the binary", winBin === join(world.home, 'AppData', 'Local', 'Mercury', 'host', 'runtime', 'llama.cpp', 'build', 'bin') && found.binary === join(winBin, 'llama-server.exe') && readFileSync(found.binary).equals(exe) && existsSync(join(winBin, 'ggml-cpu-haswell.dll')) && readdirSync(world.runtimeBin).length === 0 && lines.join('\n') === [`downloading ${pinnedZip.name} (${(zip.length / 1e6).toFixed(1)} MB) from ${asset.url}`, `downloading ${(zip.length / 1e6).toFixed(1)} of ${(zip.length / 1e6).toFixed(1)} MB`, `sha256 verified · ${asset.sha256.slice(0, 12)}…`, `unpacked 3 files into ${winBin}`].join('\n'), JSON.stringify({ found, lines }))
  const ownLocal = join(homedir(), 'AppData', 'Elsewhere')
  check("the engine's Windows folder is read from %LOCALAPPDATA%, where the launcher's own Mercury folder stands, for this user's home alone: a home that is another's is given its own AppData\\Local, and off Windows the folder stays ~/.local/share/mercury-host", serverLlama.llamaRuntimeBin(homedir(), 'win32', { LOCALAPPDATA: ownLocal }) === join(ownLocal, 'Mercury', 'host', 'runtime', 'llama.cpp', 'build', 'bin') && serverLlama.llamaRuntimeBin(homedir(), 'win32', {}) === join(homedir(), 'AppData', 'Local', 'Mercury', 'host', 'runtime', 'llama.cpp', 'build', 'bin') && serverLlama.llamaRuntimeBin(world.home, 'win32', { LOCALAPPDATA: ownLocal }) === winBin && serverLlama.llamaRuntimeBin(world.home, 'linux', { LOCALAPPDATA: ownLocal }) === world.runtimeBin, serverLlama.llamaRuntimeBin(homedir(), 'win32', { LOCALAPPDATA: ownLocal }))
  const badHome = fakeWorld('engine-install-bad').home
  const bad = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: badHome, fetchImpl, asset: { ...asset, sha256: 'a'.repeat(64) }, startCheck: async () => ({ code: 0 }) }).then(() => undefined, error => error as Error)
  check('a zip whose sha256 is not the pinned one installs nothing, and says both digests', bad instanceof serverLlama.LlamaInstallError && bad.message === `${asset.name} does not match its published sha256 (${asset.sha256.slice(0, 12)}… for aaaaaaaaaaaa…); nothing was installed` && !existsSync(join(serverLlama.llamaRuntimeBin(badHome, 'win32'), '..', '..')) && !existsSync(join(badHome, '.local')), String(bad))
  const short = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: badHome, fetchImpl, asset: { ...asset, bytes: asset.bytes + 1 }, startCheck: async () => ({ code: 0 }) }).then(() => undefined, error => error as Error)
  check('a zip of another size than the release publishes installs nothing', short instanceof serverLlama.LlamaInstallError && short.message === `${asset.name} is ${asset.bytes} bytes, not the ${asset.bytes + 1} its release publishes; nothing was installed`, String(short))
  const escaping = Buffer.from(zipSync({ '../escape.exe': new Uint8Array(exe) }))
  const escapeAsset = fileOf(asset.name, asset.url, escaping)
  const escaped = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: fakeWorld('engine-install-escape').home, fetchImpl: (async () => new Response(escaping)) as typeof fetch, asset: escapeAsset, startCheck: async () => ({ code: 0 }) }).then(() => undefined, error => error as Error)
  check('a zip entry that escapes its folder is refused by the hardened reader', escaped instanceof Error && /unsafe path|traversal/i.test(escaped.message), String(escaped))
  const declaredAs = (bytes: Buffer, name: string, size: number): Buffer => {
    const out = Buffer.from(bytes)
    const central = Buffer.from('PK\x01\x02', 'latin1')
    for (let at = out.lastIndexOf(central); at >= 0; at = out.lastIndexOf(central, at - 1)) {
      if (out.toString('utf8', at + 46, at + 46 + out.readUInt16LE(at + 28)) === name) {
        out.writeUInt32LE(size, at + 24)
        return out
      }
    }
    throw new Error(`the fixture zip holds no ${name}`)
  }
  const MIB = 1024 ** 2
  const { unzipFile } = await import('../../src/platform/archive/zip.ts')
  const unzipped = (zipped: Buffer): Promise<string> => unzipFile(zipped).then(files => `unpacked ${Object.values(files).map(file => file.byteLength).join(' + ')} bytes`, error => (error as Error).message)
  const letters = Buffer.alloc(64 * 1024, 0x61)
  const noise = randomBytes(64 * 1024)
  const zipOf = (bytes: Buffer, level: 0 | 6): Buffer => Buffer.from(zipSync({ 'a.bin': new Uint8Array(bytes) }, { level }))
  const sizeLies = [await unzipped(declaredAs(zipOf(noise, 0), 'a.bin', 1)), await unzipped(declaredAs(zipOf(letters, 6), 'a.bin', 100)), await unzipped(declaredAs(zipOf(noise, 6), 'a.bin', 2 * noise.length))]
  check('the zip reader holds an entry to the size its header gives: a stored entry said to unpack to 1 byte of the 65,536 it holds, a deflated one cut to 100 bytes of its 65,536 and one said to unpack to twice what it holds are each refused, none handed back', sizeLies.join('\n') === ['Zip entry a.bin is stored uncompressed, yet its header gives 65536 bytes in the archive and 1 unpacked', 'Zip entry a.bin does not match its CRC-32: the archive is damaged, or the entry holds more than its header gives', 'Zip entry a.bin unpacked to 65536 bytes, not the 131072 its header gives'].join('\n'), JSON.stringify(sizeLies))
  const damaged = zipOf(letters, 0)
  damaged[damaged.indexOf(letters.subarray(0, 64)) + 9]! ^= 1
  check('an entry whose bytes are not the ones its CRC-32 was taken of is refused, and the archive it was made from still unpacks', (await unzipped(damaged)) === 'Zip entry a.bin does not match its CRC-32: the archive is damaged, or the entry holds more than its header gives' && (await unzipped(zipOf(letters, 0))) === 'unpacked 65536 bytes' && (await unzipped(zipOf(noise, 6))) === 'unpacked 65536 bytes', await unzipped(damaged))
  const cudaSizedParts: Uint8Array[] = []
  const cudaSizedZip = new Zip((_error, part) => cudaSizedParts.push(part))
  const packed = (name: string, bytes: Uint8Array, times = 1): void => {
    const entry = times === 1 ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 1 })
    cudaSizedZip.add(entry)
    for (let pushed = 1; pushed <= times; pushed++) entry.push(bytes, pushed === times)
  }
  packed('llama-server.exe', new Uint8Array(exe))
  packed('pad.bin', new Uint8Array(randomBytes(12 * MIB)))
  packed('ggml-cuda.dll', new Uint8Array(MIB), 513)
  cudaSizedZip.end()
  const cudaSized = Buffer.concat(cudaSizedParts)
  const cudaSizedAsset = fileOf(asset.name, asset.url, cudaSized)
  const largeWorld = fakeWorld('engine-install-large-entry')
  const largeEntry = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: largeWorld.home, fetchImpl: (async () => new Response(cudaSized)) as typeof fetch, asset: cudaSizedAsset, startCheck: async () => ({ code: 0 }), exists: path => existsSync(path) }).then(installed => statSync(join(dirname(installed.binary), 'ggml-cuda.dll')).size, error => error as Error)
  rmSync(largeWorld.root, { recursive: true, force: true })
  const unpinned = await unzipped(cudaSized)
  check('a pinned archive with an entry over 512 MiB is unpacked whole, as the Windows CUDA release must be (its ggml-cuda.dll is 772 MiB): the entry here is 513 MiB of real bytes, and the 512 MiB cap refuses the same archive when nobody pinned it', largeEntry === 513 * MIB && unpinned === 'Zip entry ggml-cuda.dll is too large (513MB > 512MB)', JSON.stringify({ largeEntry: String(largeEntry), unpinned }))
  const staged = (bin: string, name: string): string => join(`${join(bin, '..', '..')}.fetch-${process.pid}`, name)
  const sha12 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  const otherZip = Buffer.from(zipSync({ 'llama-server.exe': new Uint8Array(Buffer.from('MZ another llama-server.exe')) }))
  const swapHome = fakeWorld('engine-install-swapped').home
  const swapBin = serverLlama.llamaRuntimeBin(swapHome, 'win32')
  const swapped = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: swapHome, fetchImpl, asset, onLine: line => { if (line.startsWith('sha256 verified')) writeFileSync(staged(swapBin, asset.name), otherZip) }, startCheck: async () => ({ code: 0 }), exists: path => existsSync(path) }).then(installed => readFileSync(installed.binary, 'utf8'), error => error as Error)
  check('a zip that changes on disk between its sha256 check and the unpack is refused: the bytes unpacked are the bytes hashed as they are read back, and nothing of the other archive is placed', swapped instanceof serverLlama.LlamaInstallError && swapped.message === `${asset.name} changed on disk after its sha256 was verified (${sha12(otherZip)}… for ${asset.sha256.slice(0, 12)}…); nothing was installed` && !existsSync(join(swapBin, 'llama-server.exe')), String(swapped))
  const dll = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: fakeWorld('engine-install-dll').home, fetchImpl, asset, startCheck: async () => ({ code: 3221225781 }), exists: path => existsSync(path) }).then(() => undefined, error => error as Error)
  check('llama-server.exe dying with STATUS_DLL_NOT_FOUND after the unpack names the Visual C++ runtime as the fix', dll instanceof serverLlama.LlamaInstallError && dll.message === VC_RUNTIME_WORDS, String(dll))
  const tarballOf = (root: string, top: string, files: Record<string, string>): Buffer => {
    const stage = join(root, 'stage', top)
    mkdirSync(stage, { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(stage, name), text, { mode: 0o755 })
    const tarball = join(root, `${top}.tar.gz`)
    const packed = spawnSync('tar', ['-czf', tarball, '-C', join(root, 'stage'), top], { encoding: 'utf8' })
    if (packed.status !== 0) throw new Error(`tar could not pack ${top}: ${packed.stderr}`)
    return readFileSync(tarball)
  }
  const versionScript = (build: string, commit: string): string => `#!/bin/sh\necho "version: 1.1.1-dev (build ${build}, commit ${commit})" >&2\n`
  const pinnedScript = versionScript(pinnedBuild, identity.LLAMACPP_RELEASE.commit.slice(0, 7))
  const macWorld = worldWithLlama('engine-install-mac', { pinned: false, gguf: false })
  writeFileSync(join(macWorld.runtimeBin, 'llama-server'), versionScript('1', '184f653'), { mode: 0o755 })
  const tarBytes = tarballOf(macWorld.root, `llama-${identity.LLAMACPP_RELEASE.build}`, { 'llama-server': pinnedScript, 'libllama.dylib': 'dylib' })
  const tarAsset = fileOf(pinnedTar.name, 'http://fixture/llama.tar.gz', tarBytes)
  const macLines: string[] = []
  const mac = await serverLlama.installLlamaServer({ platform: 'darwin', arch: 'arm64', home: macWorld.home, env: macWorld.env, fetchImpl: (async () => new Response(tarBytes)) as typeof fetch, asset: tarAsset, onLine: line => macLines.push(line) })
  check('on Apple silicon the same verb unpacks the pinned tar.gz into the same folder, strips its top folder, leaves no archive behind, keeps the llama-server that stood there under its build and commit, runs llama-server --version and reads its build', mac.binary === join(macWorld.runtimeBin, 'llama-server') && mac.build === pinnedBuild && existsSync(join(macWorld.runtimeBin, 'libllama.dylib')) && !existsSync(join(macWorld.runtimeBin, pinnedTar.name)) && readFileSync(join(macWorld.runtimeBin, 'llama-server.b1-184f653'), 'utf8') === versionScript('1', '184f653') && macLines.at(-1) === `unpacked into ${macWorld.runtimeBin}`, JSON.stringify({ mac, macLines }))
  const macSwapWorld = worldWithLlama('engine-install-mac-swapped', { pinned: false, gguf: false })
  const otherTar = tarballOf(macSwapWorld.root, `llama-${identity.LLAMACPP_RELEASE.build}`, { 'llama-server': versionScript('2', 'fffffff') })
  const macSwapped = await serverLlama.installLlamaServer({ platform: 'darwin', arch: 'arm64', home: macSwapWorld.home, env: macSwapWorld.env, fetchImpl: (async () => new Response(tarBytes)) as typeof fetch, asset: tarAsset, onLine: line => { if (line.startsWith('sha256 verified')) writeFileSync(staged(macSwapWorld.runtimeBin, tarAsset.name), otherTar) } }).then(installed => installed.binary, error => error as Error)
  check('a tar.gz that changes on disk after its sha256 check is hashed again before tar reads it, and refused', macSwapped instanceof serverLlama.LlamaInstallError && macSwapped.message === `${tarAsset.name} changed on disk after its sha256 was verified (${sha12(otherTar)}… for ${tarAsset.sha256.slice(0, 12)}…); nothing was installed` && !existsSync(join(macSwapWorld.runtimeBin, 'llama-server')), String(macSwapped))
  const legacyWorld = worldWithLlama('engine-install-legacy', { pinned: false, gguf: false, env: { PATH: '/usr/bin:/bin' } })
  const legacyExe = join(legacyWorld.runtimeBin, 'llama-server.exe')
  writeFileSync(legacyExe, pinnedScript, { mode: 0o755 })
  const resolveOnWindows = (): ReturnType<typeof serverLlama.resolveLlamaServer> => serverLlama.resolveLlamaServer({ platform: 'win32', home: legacyWorld.home, env: legacyWorld.env, needs: [] })
  const fromLegacy = await resolveOnWindows()
  const landedExe = join(serverLlama.llamaRuntimeBin(legacyWorld.home, 'win32'), 'llama-server.exe')
  mkdirSync(join(landedExe, '..'), { recursive: true })
  writeFileSync(landedExe, pinnedScript, { mode: 0o755 })
  const fromLanded = await resolveOnWindows()
  check("on Windows a llama-server.exe an earlier Mercury left in ~\\.local\\share\\mercury-host is still found and read as Mercury's own pinned one; once one stands in the folder under %LOCALAPPDATA% that one is found first", fromLegacy.found && fromLegacy.binary === legacyExe && fromLegacy.pinned && fromLanded.found && fromLanded.binary === landedExe && fromLanded.pinned, JSON.stringify({ fromLegacy, fromLanded }))
  {
    const oldWorld = worldWithLlama('engine-install-old', { pinned: false, gguf: false, env: { PATH: '/usr/bin:/bin' } })
    const oldServer = join(oldWorld.runtimeBin, 'llama-server')
    const elsewhere = join(oldWorld.root, 'elsewhere')
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, 'llama-server'), versionScript('11700', '1234567'), { mode: 0o755 })
    const planOf = async (path: string): Promise<Awaited<ReturnType<typeof install.llamaCppInstallPlan>>> => install.llamaCppInstallPlan(await engine.findLocalEngine({ env: { ...oldWorld.env, PATH: path }, home: oldWorld.home, platform: 'darwin' }), { platform: 'darwin', arch: 'arm64', home: oldWorld.home, env: { ...oldWorld.env, PATH: path } })
    const overNothing = await planOf('/usr/bin:/bin')
    writeFileSync(oldServer, versionScript('11800', 'abcdef0'), { mode: 0o755 })
    const overOld = await planOf('/usr/bin:/bin')
    const said = `${oldServer} is build 11800; Mercury's engine needs llama.cpp b11829 or newer · ↵ replaces it · its llama-server alone is kept, as llama-server.b11800-abcdef0`
    check("with an older llama-server in Mercury's own folder the install row says what is there, in the refusal's own words, that ↵ replaces it, and what is kept of it: the llama-server alone, under its build and commit", overOld?.kind === 'fetch' && overOld.replaces === said, JSON.stringify(overOld))
    rmSync(oldServer)
    const onPathOnly = await planOf(`${elsewhere}:/usr/bin:/bin`)
    check("an older llama-server that is only on PATH is not in the folder the install writes, so the row claims to replace nothing; and an empty folder says nothing of the kind", onPathOnly?.kind === 'fetch' && onPathOnly.replaces === undefined && overNothing?.kind === 'fetch' && overNothing.replaces === undefined, JSON.stringify({ onPathOnly, overNothing }))
    writeFileSync(oldServer, versionScript('11800', 'abcdef0'), { mode: 0o755 })
    const oldBytes = tarballOf(oldWorld.root, `llama-${identity.LLAMACPP_RELEASE.build}`, { 'llama-server': pinnedScript, 'libllama.dylib': 'dylib' })
    await serverLlama.installLlamaServer({ platform: 'darwin', arch: 'arm64', home: oldWorld.home, env: oldWorld.env, fetchImpl: (async () => new Response(oldBytes)) as typeof fetch, asset: fileOf(pinnedTar.name, 'http://fixture/llama-old.tar.gz', oldBytes) })
    check('and ↵ keeps exactly what the row said: that one file, under that name, with its own bytes', readFileSync(join(oldWorld.runtimeBin, 'llama-server.b11800-abcdef0'), 'utf8') === versionScript('11800', 'abcdef0') && readFileSync(oldServer, 'utf8') === pinnedScript, readdirSync(oldWorld.runtimeBin).join(' '))
  }
  const gompWorld = worldWithLlama('engine-install-gomp', { pinned: false, gguf: false })
  const loaderLine = 'llama-server: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory'
  const gompBytes = tarballOf(gompWorld.root, `llama-${identity.LLAMACPP_RELEASE.build}`, { 'llama-server': `#!/bin/sh\necho "${loaderLine}" >&2\nexit 127\n` })
  const gomp = await serverLlama.installLlamaServer({ platform: 'linux', arch: 'arm64', home: gompWorld.home, env: gompWorld.env, fetchImpl: (async () => new Response(gompBytes)) as typeof fetch, asset: fileOf(identity.LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu'].name, 'http://fixture/llama-arm64.tar.gz', gompBytes) }).then(() => undefined, error => error as Error)
  const gompFound = await serverLlama.resolveLlamaServer({ env: { ...gompWorld.env, PATH: '/usr/bin:/bin' }, home: gompWorld.home, platform: 'linux', needs: serverServe.ENGINE_LINE_NEEDS })
  check("an installed llama-server that the loader refuses (Ubuntu 24.04 as pulled has no libgomp.so.1) fails the install in the loader's own first line, the library's name whole, and the engine says the same of it afterwards", gomp instanceof serverLlama.LlamaInstallError && gomp.message === `llama-server does not start on this machine (${loaderLine})` && !gompFound.found && gompFound.refused === `${join(gompWorld.runtimeBin, 'llama-server')} does not start on this machine (${loaderLine})`, JSON.stringify({ gomp: String(gomp), gompFound }))
  const cudaWorld = worldWithLlama('engine-install-cuda', { pinned: false, gguf: false })
  const cudaBytes = tarballOf(cudaWorld.root, `llama-${identity.LLAMACPP_RELEASE.build}`, { 'llama-server': pinnedScript, 'libggml-cuda.so': 'cuda' })
  const runtimeBytes = tarballOf(cudaWorld.root, pinnedCuda.runtime.name.replace('.tar.gz', ''), { 'libcudart.so.13': 'cudart', 'libcublas.so.13': 'cublas' })
  const cudaAsset = { ...fileOf(pinnedCuda.name, 'http://fixture/cuda.tar.gz', cudaBytes), runtime: fileOf(pinnedCuda.runtime.name, 'http://fixture/cudart.tar.gz', runtimeBytes) }
  const served: Record<string, Buffer> = { [cudaAsset.url]: cudaBytes, [cudaAsset.runtime.url]: runtimeBytes }
  const cudaFetch = (async (url: string | URL | Request) => (served[String(url)] !== undefined ? new Response(served[String(url)]) : new Response('gone', { status: 404 }))) as typeof fetch
  const r580 = async (): Promise<{ nvidia: { driver: string; computeCap: number } }> => ({ nvidia: { driver: '580.65.06', computeCap: 12 } })
  const cudaLines: string[] = []
  const cuda = await serverLlama.installLlamaServer({ platform: 'linux', arch: 'x64', home: cudaWorld.home, env: cudaWorld.env, drivers: r580, fetchImpl: cudaFetch, asset: cudaAsset, onLine: line => cudaLines.push(line) })
  const megabytes = (bytes: number): string => (bytes / 1e6).toFixed(1)
  check(`on Linux with an NVIDIA R580 card the verb fetches the CUDA 13.5 build and its CUDA runtime, verifies both before either is unpacked, unpacks the runtime beside llama-server, and its --version says build ${pinnedBuild}`, cuda.binary === join(cudaWorld.runtimeBin, 'llama-server') && cuda.build === pinnedBuild && ['libggml-cuda.so', 'libcudart.so.13', 'libcublas.so.13'].every(name => existsSync(join(cudaWorld.runtimeBin, name))) && cudaLines.filter(line => !/^downloading [\d.]+ of /.test(line)).join('\n') === [`downloading ${cudaAsset.name} (${megabytes(cudaAsset.bytes)} MB) from ${cudaAsset.url}`, `sha256 verified · ${cudaAsset.sha256.slice(0, 12)}…`, `downloading ${cudaAsset.runtime.name} (${megabytes(cudaAsset.runtime.bytes)} MB) from ${cudaAsset.runtime.url}`, `sha256 verified · ${cudaAsset.runtime.sha256.slice(0, 12)}…`, `unpacked into ${cudaWorld.runtimeBin}`].join('\n') && (await serverLlama.pickLlamaRelease({ platform: 'linux', arch: 'x64', drivers: r580, glibc: glibc239 })).asset === pinnedCuda, JSON.stringify({ cuda, cudaLines }))
  const halfWorld = worldWithLlama('engine-install-half', { pinned: false, gguf: false })
  const half = await serverLlama.installLlamaServer({ platform: 'linux', arch: 'x64', home: halfWorld.home, env: halfWorld.env, drivers: r580, fetchImpl: cudaFetch, asset: { ...cudaAsset, runtime: { ...cudaAsset.runtime, sha256: 'b'.repeat(64) } } }).then(() => undefined, error => error as Error)
  check('a CUDA runtime whose sha256 is not the pinned one installs nothing: the build that was verified before it is not unpacked either', half instanceof serverLlama.LlamaInstallError && half.message.startsWith(`${cudaAsset.runtime.name} does not match its published sha256`) && !existsSync(join(halfWorld.runtimeBin, 'llama-server')) && !existsSync(join(halfWorld.runtimeBin, 'libggml-cuda.so')), String(half))
  const asked: string[] = []
  const said: string[] = []
  const gone = (async (url: string | URL | Request) => { asked.push(String(url)); return new Response('gone', { status: 404 }) }) as typeof fetch
  const unanswered = await serverLlama.installLlamaServer({ platform: 'win32', arch: 'x64', home: fakeWorld('engine-install-pinned').home, drivers: noDrivers, fetchImpl: gone, onLine: line => said.push(line), startCheck: async () => ({ code: 0 }) }).then(() => undefined, error => error as Error)
  check(`given no asset, the install verb fetches release ${identity.LLAMACPP_RELEASE.build}'s pinned win-cpu-x64 zip and says its size and address`, unanswered instanceof serverLlama.LlamaInstallError && unanswered.message === `${pinnedZip.url} answered 404; nothing was installed` && asked.join(' ') === pinnedZip.url && said[0] === `downloading ${pinnedZip.name} (${megabytes(pinnedZip.bytes)} MB) from ${pinnedZip.url}`, JSON.stringify({ asked, said, error: String(unanswered) }))
  asked.length = 0
  await serverLlama.installLlamaServer({ platform: 'darwin', arch: 'x64', home: fakeWorld('engine-install-intel').home, fetchImpl: gone }).catch(() => undefined)
  await serverLlama.installLlamaServer({ platform: 'linux', arch: 'x64', home: fakeWorld('engine-install-linux').home, drivers: r580, glibc: glibc239, fetchImpl: gone }).catch(() => undefined)
  await serverLlama.installLlamaServer({ platform: 'linux', arch: 'arm64', home: fakeWorld('engine-install-arm').home, drivers: noDrivers, glibc: glibc239, fetchImpl: gone }).catch(() => undefined)
  check('the same verb installs on an Intel Mac, on Linux with an NVIDIA card and on Linux on ARM: each asks for its own pinned build', asked.join(' ') === [identity.LLAMACPP_RELEASE_ASSETS['darwin-x64-cpu'].url, pinnedCuda.url, identity.LLAMACPP_RELEASE_ASSETS['linux-arm64-cpu'].url].join(' '), asked.join(' '))
  const strange = await serverLlama.installLlamaServer({ platform: 'freebsd', arch: 'x64', home: world.home, drivers: noDrivers, fetchImpl }).then(() => undefined, error => error as Error)
  check('where llama.cpp publishes no build the verb says so and what the machine needs instead', strange instanceof serverLlama.LlamaInstallError && strange.message === 'llama.cpp publishes no build that Mercury installs on freebsd x64; put a llama-server on PATH (build 11829 or newer)', String(strange))
}

section("a Linux build is fetched only where the machine's glibc meets what its files need: the need is on each pinned row, the machine's is read with getconf, and under it nothing is downloaded")
{
  const { readGlibcVersion } = await import('../../src/models/local-server/acceleratorTruth.ts')
  const builds: Record<string, { name: string; url: string; glibc?: string }> = identity.LLAMACPP_RELEASE_ASSETS
  const tag = identity.LLAMACPP_RELEASE.build
  const world = worldWithLlama('engine-glibc', { pinned: false, env: { PATH: '/usr/bin:/bin' } })
  const absent = await engine.findLocalEngine({ env: world.env, home: world.home, platform: 'linux' })
  const noCard = async (): Promise<Record<string, never>> => ({})
  const has = (version: string | undefined) => async (): Promise<string | undefined> => version
  const asked: string[] = []
  const gone = (async (url: string | URL | Request) => { asked.push(String(url)); return new Response('gone', { status: 404 }) }) as typeof fetch
  const planAt = (arch: string, version: string | undefined, drivers: () => Promise<{ nvidia?: { driver: string; computeCap: number }; vulkanDevice?: string }> = noCard) => install.llamaCppInstallPlan(absent, { platform: 'linux', arch, home: world.home, drivers, glibc: has(version) })
  const verbAt = (arch: string, version: string | undefined): Promise<string> => serverLlama.installLlamaServer({ platform: 'linux', arch, home: world.home, env: world.env, drivers: noCard, glibc: has(version), fetchImpl: gone }).then(() => 'installed', error => (error instanceof serverLlama.LlamaInstallError ? error.message : `threw ${String(error)}`))
  const armNeeds = builds['linux-arm64-cpu']!.glibc!
  const x64Needs = builds['linux-x64-cpu']!.glibc!
  const linux = Object.entries(builds).filter(([key]) => key.startsWith('linux-'))
  check('every Linux build Mercury pins carries the glibc its files need, and no macOS or Windows build carries one', linux.length === 6 && linux.every(([, row]) => /^2\.\d+$/.test(row.glibc ?? '')) && Object.entries(builds).every(([key, row]) => key.startsWith('linux-') || row.glibc === undefined), JSON.stringify(Object.entries(builds).map(([key, row]) => [key, row.glibc])))
  check("the machine's glibc is what getconf GNU_LIBC_VERSION prints, and no answer is no glibc", (await readGlibcVersion({ run: async (file, args) => (file === 'getconf' && args.join(' ') === 'GNU_LIBC_VERSION' ? 'glibc 2.36\n' : undefined) })) === '2.36' && (await readGlibcVersion({ run: async () => undefined })) === undefined && (await readGlibcVersion({ run: async () => 'getconf: GNU_LIBC_VERSION: unknown variable\n' })) === undefined)
  let read = 0
  const counted = async (): Promise<string> => { read += 1; return '2.39' }
  await serverLlama.pickLlamaRelease({ platform: 'darwin', arch: 'arm64', glibc: counted })
  await serverLlama.pickLlamaRelease({ platform: 'win32', arch: 'x64', drivers: noCard, glibc: counted })
  check('it is read on Linux only', read === 0 && (await serverLlama.pickLlamaRelease({ platform: 'linux', arch: 'arm64', drivers: noCard, glibc: counted })).asset === builds['linux-arm64-cpu'] && read === 1, String(read))
  const debian = await planAt('arm64', '2.36')
  const debianVerb = await verbAt('arm64', '2.36')
  const armWords = `llama.cpp ${tag} needs glibc ${armNeeds} on linux arm64 and this machine has glibc 2.36`
  check(`Debian 12 on ARM (glibc 2.36, where the release's build was seen not to start) is offered no fetch: the row says what the release needs, what the machine has and the road that works, and the install verb says the same and downloads nothing`, debian?.kind === 'needs-llamacpp' && debian.needs === `a llama-server built from the tag ${tag} on PATH, or in ${world.runtimeBin} · ${armWords} · then /model again` && debianVerb === `${armWords}; build llama-server from the tag ${tag} and put it on PATH` && asked.length === 0, JSON.stringify({ debian, debianVerb, asked }))
  const hint = await serverServe.runServe(serverServe.parseServeArgs([QWEN_2B.repo]), { env: world.env, home: world.home, platform: 'linux', glibc: has('2.31') }).then(() => '', error => (error as Error).message)
  const newHint = await serverServe.runServe(serverServe.parseServeArgs([QWEN_2B.repo]), { env: world.env, home: world.home, platform: 'linux', glibc: has('2.39') }).then(() => '', error => (error as Error).message)
  const hintNeeds = identity.llamaReleasePick('linux', process.arch, {}).short?.needs
  check("serve's hint is true on the machine the proof runs on, x64 or ARM: under every build's need (glibc 2.31) it names the need and the road, and at 2.39 it says '/model installs it'", hint === `${SPEAKER}: llama.cpp is not installed on this machine; llama.cpp ${tag} needs glibc ${hintNeeds} on linux ${process.arch} and this machine has glibc 2.31; build llama-server from the tag ${tag} and put it on PATH` && newHint === `${SPEAKER}: llama.cpp is not installed on this machine; /model installs it`, JSON.stringify([hint, newHint]))
  const atNeed = await planAt('arm64', armNeeds)
  const ubuntu = await planAt('arm64', '2.39')
  await verbAt('arm64', '2.39')
  check(`at the build's own need (${armNeeds}) and on Ubuntu 24.04 (2.39) the install is offered as before, and the verb asks for the pinned build`, atNeed?.kind === 'fetch' && ubuntu?.kind === 'fetch' && ubuntu.archive === builds['linux-arm64-cpu']!.name && asked.join(' ') === builds['linux-arm64-cpu']!.url, JSON.stringify({ atNeed, ubuntu, asked }))
  const r580 = async (): Promise<{ nvidia: { driver: string; computeCap: number }; vulkanDevice?: string }> => ({ nvidia: { driver: '580.65.06', computeCap: 12 } })
  const r580Vulkan = async (): Promise<{ nvidia: { driver: string; computeCap: number }; vulkanDevice: string }> => ({ nvidia: { driver: '580.65.06', computeCap: 12 }, vulkanDevice: 'NVIDIA GeForce RTX 5090' })
  const archives = [await planAt('x64', '2.36'), await planAt('x64', '2.36', r580Vulkan), await planAt('x64', '2.36', r580), await planAt('x64', '2.39', r580Vulkan)].map(plan => (plan?.kind === 'fetch' ? plan.archive : plan?.needs))
  check(`a machine is offered the first build in the order that it can start: Debian 12 on x64 takes the CPU build (it needs ${x64Needs}); beside an R580 card it takes the Vulkan build where there is a Vulkan device and the CPU build where there is none, the CUDA build needing ${builds['linux-x64-cuda-13.5']!.glibc}; at 2.39 the same card takes CUDA`, JSON.stringify(archives) === JSON.stringify([builds['linux-x64-cpu']!.name, builds['linux-x64-vulkan']!.name, builds['linux-x64-cpu']!.name, builds['linux-x64-cuda-13.5']!.name]), JSON.stringify(archives))
  asked.length = 0
  const old = await verbAt('x64', '2.31')
  const musl = await verbAt('x64', undefined)
  check('where no build can start the least need is the one named (Ubuntu 20.04, glibc 2.31), and a machine whose getconf names no glibc reads that; neither downloads a byte', old === `llama.cpp ${tag} needs glibc ${x64Needs} on linux x64 and this machine has glibc 2.31; build llama-server from the tag ${tag} and put it on PATH` && musl === `llama.cpp ${tag} needs glibc ${x64Needs} on linux x64 and this machine has none that getconf GNU_LIBC_VERSION names; build llama-server from the tag ${tag} and put it on PATH` && asked.length === 0, JSON.stringify({ old, musl, asked }))
  const under = (version: string): string => `2.${Number(version.split('.')[1]) - 1}`
  const cards = { cpu: {}, vulkan: { vulkanDevice: 'a device' }, 'cuda-13.5': { nvidia: { driver: '580.65.06', computeCap: 12 } }, 'cuda-12.8': { nvidia: { driver: '550.144.03', computeCap: 8.6 } } } as const
  const held = linux.map(([key, row]) => {
    const [, arch, ...build] = key.split('-') as [string, string, ...string[]]
    const drivers = cards[build.join('-') as keyof typeof cards]
    return [key, identity.llamaReleasePick('linux', arch, { drivers, glibc: row.glibc! }).asset === row, identity.llamaReleasePick('linux', arch, { drivers, glibc: under(row.glibc!) }).asset === row]
  })
  check('row by row, read from the rows: each Linux build is picked at its own need and never one version under it', held.every(([, at, below]) => at === true && below === false), JSON.stringify(held))
}

section("the road end to end: the inventory → startEngine (a mercury-engine project service running the entry under process.execPath) → the probe → the picker's facts → stopEngine")
{
  const world = worldWithLlama('engine-road')
  const servedFile = join(world.home, 'served.json')
  const rows = inventory.readEngineInventory({ cacheRoot: world.cache, machine: MACHINE_16, served: [], env: world.env, home: world.home })
  check('the inventory is the table: the 4B first (best fit at 128k), the 2B on disk from the GGUF cache, the 27B and unqualified Lightning past this machine', rows.map(row => `${row.shortName}:${row.state}:${row.window}:${row.qualified}:${row.fit.verdict}`).join(',') === 'qwen3.5-4b:not-pulled:131072:true:fits,qwen3.5-2b:on-disk:262144:true:fits,qwen3.8-27b:not-pulled:32768:true:too-big,nemotron-lightning:not-pulled:32768:false:too-big' && rows[1]!.bytesOnDisk === QWEN_2B.gguf.bytes && rows[1]!.quantisation === 'Q4_K_M' && rows[0]!.downloadBytes === QWEN_4B.downloadBytes && inventory.bestEngineFit(rows)?.repo === QWEN_4B.repo, rows.map(row => [row.shortName, row.state, row.window, row.qualified, row.fit.verdict]).join(' | '))
  check("the card's will-run lines name the engine's own verbs and GGUF repositories", serve.engineWillRun(rows[0]!, 131_072).join('\n') === `mercury --local-engine pull ${QWEN_4B.repo}\nmercury --local-engine serve ${QWEN_4B.repo} --name qwen3.5-4b --context 131072 --prompt-cache-gib 1 --port 8080` && serve.engineWillRun(rows[1]!, 262_144)[0] === `mercury --local-engine serve ${QWEN_2B.repo} --name qwen3.5-2b --context 262144 --prompt-cache-gib 1 --port 8080`, serve.engineWillRun(rows[0]!, 131_072).join(' / '))
  const port = await freePort()
  process.env.PATH = world.env.PATH!
  const remembered: string[] = []
  const io = { entry: ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile, machine: MACHINE_16, freeMemoryBytes: async () => 12 * GIB, rememberPort: (kept: number) => void remembered.push(`port ${kept}`), rememberWindow: (repo: string, window: number) => void remembered.push(`${repo} ${window}`), forgetPort: (kept: number) => void remembered.push(`forgot ${kept}`) }
  const tight = await startEngine({ repo: QWEN_2B.repo, window: 32_768, port }, { ...io, freeMemoryBytes: async () => GIB }).then(() => undefined, error => error as InstanceType<typeof serve.EngineStartError>)
  check('too little free memory refuses before anything starts, with the bytes needed and free', tight instanceof serve.EngineStartError && tight.tight !== null && tight.message === '4.6 GiB needed · 1.0 GiB free' && readRecord(world.cwd, 'mercury-engine') === null, String(tight))
  const stranger = await startEngine({ repo: 'mlx-community/Qwen3.5-2B-MLX-4bit', window: 32_768, port }, io).then(() => undefined, error => error as Error)
  check('a repository that is no checkpoint of the engine starts nothing', stranger instanceof serve.EngineStartError && stranger.message === "Mercury's engine has no checkpoint named mlx-community/Qwen3.5-2B-MLX-4bit" && readRecord(world.cwd, 'mercury-engine') === null, String(stranger))
  const tailWorld = worldWithLlama('engine-tail')
  const tailIo = { ...io, cwd: tailWorld.cwd, env: { ...tailWorld.env, HOME: tailWorld.home }, serviceEnv: { ...tailWorld.serviceEnv, HOME: tailWorld.home }, servedFile: join(tailWorld.home, 'served.json') }
  const unpulled = (): Promise<InstanceType<typeof serve.EngineStartError> | undefined> => startEngine({ repo: QWEN_4B.repo, window: 32_768, port }, tailIo).then(() => undefined, error => error as InstanceType<typeof serve.EngineStartError>)
  const firstRefusal = await unpulled()
  const earlier = '模型加载中：载入张量 …\n'.repeat(4096)
  appendFileSync(readRecord(tailWorld.cwd, 'mercury-engine')!.logFile, earlier)
  const laterRefusal = await unpulled()
  check(`a refusal is read from the bytes this start wrote to the service's log: with ${Buffer.byteLength(earlier)} bytes of an earlier start's lines before it that are not ASCII (${earlier.length} characters), the second start reads the same not-pulled line as the first`, firstRefusal?.refusal?.kind === 'not-pulled' && laterRefusal?.refusal?.kind === 'not-pulled' && laterRefusal.message === firstRefusal.message, JSON.stringify([firstRefusal?.message, laterRefusal?.message]))
  const served = await startEngine({ repo: QWEN_2B.repo, window: 32_768, promptCacheGib: 1, port }, io)
  const record = readRecord(world.cwd, 'mercury-engine')
  check('the service record: named mercury-engine, the command is process.execPath, the args the entry, --local-engine, then the serve line with its drain; readiness on /health; the port and the window are remembered', record?.spec.command === process.execPath && record.spec.args.join(' ') === `${ENTRY} --local-engine serve ${QWEN_2B.repo} --name qwen3.5-2b --context 32768 --prompt-cache-gib 1 --port ${port} --drain-seconds 4` && record.spec.readiness[0]?.kind === 'http' && JSON.stringify(record.spec.env) === JSON.stringify({ ...world.serviceEnv, HOME: world.home }) && served.repo === QWEN_2B.repo && serve.servedByEngine({ servedFile })[0]?.port === port && remembered.join(',') === `port ${port},${QWEN_2B.repo} 32768`, JSON.stringify({ command: record?.spec.command, args: record?.spec.args, served, remembered }))
  const probe = await probeMercuryEngine(`http://127.0.0.1:${port}`, { timeoutMs: 2_000 })
  check("the road's server probes as Mercury's engine", probe?.kind === 'mercury' && probe.models[0]?.id === 'qwen3.5-2b', JSON.stringify(probe))
  const found = await engine.findLocalEngine({ env: world.env, home: world.home, platform: 'darwin' })
  const panel = await facts.readEngineFacts({ cacheRoot: world.cache, machine: MACHINE_16, engine: found, env: world.env, home: world.home, servedFile, platform: 'win32', localModels: () => probe!.models, diskFreeBytes: () => 200 * GIB })
  const picker = facts.enginePickerFactsOf(panel)
  check("the picker's facts: the served 2B first with its port, no install row while llama.cpp is found, the engine's port owned (its discovered row is not listed twice), the cache folder and its free bytes for the pull line, the served row the best fit so no second row is pinned beside it", panel.rows[0]?.repo === QWEN_2B.repo && panel.rows[0].state === 'serving' && panel.rows[0].port === port && panel.install === null && panel.ownPorts.includes(port) && panel.port.next === port && panel.port.busy === undefined && picker.install === undefined && picker.engineWords === pinnedWords && picker.disk?.into === '~/.cache/huggingface/hub' && picker.disk.freeBytes === 200 * GIB && picker.best === QWEN_2B.repo, JSON.stringify({ rows: panel.rows.map(row => [row.shortName, row.state, row.port]), port: panel.port, own: panel.ownPorts, disk: picker.disk }))
  check("the feed line names Mercury's engine", facts.FEED.serves('qwen3.5-2b', 32_768, port, true) === `Mercury's engine serves qwen3.5-2b · 32k on 127.0.0.1:${port} · this session's model` && facts.FEED.serves('qwen3.5-2b', 32_768, port, false).endsWith('· your default model'))
  const { readEngineHealth } = await import('../../src/models/roads/local/helperModel.ts')
  const healthIo = { env: world.env, home: world.home, platform: 'darwin' as const, servedFile, helperFile: join(world.home, 'no-helper.json') }
  const servingRow = await readEngineHealth(healthIo)
  check("while it serves, the engine's /health row is read from the served record itself: the model, its address and window, the llama.cpp found and the seat it runs on", servingRow.status === 'ok' && servingRow.evidence === `qwen3.5-2b on 127.0.0.1:${port} · 32k · llama.cpp ${identity.LLAMACPP_RELEASE.build} · CPU` && servingRow.fix === undefined, JSON.stringify(servingRow))
  const childPid = serverServe.readChildPidFile(port)?.pid ?? 0
  const busyFacts = await facts.readEngineFacts({ cacheRoot: world.cache, machine: MACHINE_16, engine: found, env: world.env, home: world.home, servedFile: join(world.home, 'nothing-served.json'), platform: 'win32', localModels: () => [{ id: 'qwen3.5-2b', server: 'mercury', baseUrl: `http://127.0.0.1:${serve.ENGINE_DEFAULT_PORT}/v1`, contextWindow: { tokens: 32_768, source: 'served' } }, { id: 'other', server: 'llamacpp', baseUrl: 'http://127.0.0.1:9999/v1' }] })
  check("a server holding the preferred port is named in the port note by what it answers as, and the next port is offered; when it is Mercury's engine serving one of its own checkpoints with no record of ours, that checkpoint's row is the live one and its discovered row is left out", busyFacts.port.busy?.port === serve.ENGINE_DEFAULT_PORT && busyFacts.port.busy.answersAs === "Mercury's engine" && busyFacts.port.next === serve.ENGINE_DEFAULT_PORT + 1 && facts.enginePickerFactsOf(busyFacts).port?.by === "Mercury's engine" && busyFacts.ownPorts.join(',') === String(serve.ENGINE_DEFAULT_PORT) && busyFacts.served.length === 0 && busyFacts.rows.find(row => row.repo === QWEN_2B.repo)?.outside === true, JSON.stringify({ port: busyFacts.port, ownPorts: busyFacts.ownPorts }))
  await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: io.forgetPort })
  await sleep(300)
  const stoppedRow = await readEngineHealth(healthIo)
  check('and once it is stopped the same row says nothing is served, with /model as the way to serve', stoppedRow.status === 'info' && stoppedRow.evidence === `llama.cpp ${identity.LLAMACPP_RELEASE.build} · CPU · nothing served` && stoppedRow.fix === '/model', JSON.stringify(stoppedRow))
  check('stopEngine through stopService ends the engine and its llama-server child; the port is free and forgotten; the pid file is gone', serve.servedByEngine({ servedFile }).length === 0 && !alive(served.pid) && !alive(childPid) && (await status(`http://127.0.0.1:${port}/health`)) === 0 && !existsSync(identity.engineChildPidFile(port)) && remembered[remembered.length - 1] === `forgot ${port}`, JSON.stringify({ engine: alive(served.pid), child: alive(childPid), pidFile: existsSync(identity.engineChildPidFile(port)), remembered }))
}

const listing = (devices: string): string => `Available devices:\n${devices.split('|').map(device => `  ${device}`).join('\n')}\n`
type Served = { argv: string; asked: string[]; backend: unknown; device: unknown; ready: string; lines: string[]; exit: number | null }
async function servedOn(label: string, devices: string | undefined, ramGib: number, points: readonly { repo: string; gguf: (typeof QWEN_2B)['gguf'] }[], window: number, extra: string[] = [], release: { build: string; commit: string } = identity.LLAMACPP_RELEASE, projected?: string, world?: ReturnType<typeof fakeWorld>): Promise<Served> {
  const at = world ?? fakeWorld(`engine-gpu-${label}`, { ggufSeeds: points.map(point => point.gguf), env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(release), ...(devices !== undefined ? { FAKE_LLAMA_DEVICES: devices } : {}), ...(projected !== undefined ? { FAKE_LLAMA_PROJECTED: projected } : {}), FAKE_ENGINE_RAM_BYTES: String(ramGib * GIB) } })
  const log = join(at.root, `llama-${label}.log`)
  const port = await freePort()
  const child = spawn(process.execPath, [ENGINE_ENTRY, identity.ENGINE_FLAG, 'serve', points[0]!.repo, '--context', String(window), '--port', String(port), '--drain-seconds', '0', ...extra], { env: { ...at.env, HOME: at.home, FAKE_LLAMA_LOG: log }, stdio: ['ignore', 'pipe', 'pipe'] })
  const lines: string[] = []
  const take = (chunk: Buffer): void => void lines.push(...String(chunk).split(/\r?\n/).filter(line => line.trim() !== ''))
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  try {
    await until(async () => child.exitCode !== null || (await status(`http://127.0.0.1:${port}/health`)) === 200, 20_000)
    const asked = (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('asked ')).map(line => (JSON.parse(line.slice(6)) as string[]).join(' ')) : [])
    if (child.exitCode !== null) return { argv: '', asked: asked(), backend: undefined, device: undefined, ready: '', lines, exit: child.exitCode }
    const health = await fetch(`http://127.0.0.1:${port}/health`).then(r => r.json() as Promise<Record<string, unknown>>, () => ({} as Record<string, unknown>))
    await until(async () => lines.some(line => line.startsWith('serving ')), 3_000)
    const argv = existsSync(log) ? (JSON.parse(readFileSync(log, 'utf8').split('\n').find(line => line.startsWith('args '))!.slice(5)) as string[]).join(' ') : ''
    return { argv, asked: asked(), backend: health.backend, device: health.device, ready: lines.find(line => line.startsWith('serving ')) ?? lines.join(' | '), lines, exit: null }
  } finally {
    child.kill('SIGTERM')
    await exited
  }
}

section('the engine on the GPU: the backend read from the llama-server found, the fit against what the device holds, the CPU kept where the device does not hold the model')
{
  const MIB = 1024 ** 2
  const metal = serverLlama.llamaGpuOf(listing(METAL_DEVICES))!
  const smallCard = serverLlama.llamaGpuOf(listing('Vulkan0: NVIDIA GeForce GTX 965M (2048 MiB, 1707 MiB free)'))!
  const twoCards = serverLlama.llamaGpuOf(listing('CUDA0: NVIDIA GeForce RTX 5090 (32607 MiB, 31000 MiB free)|CUDA1: NVIDIA GeForce RTX 3060 (12288 MiB, 12000 MiB free)'))!
  check("llama-server --list-devices is read: Metal's device is its working set whole, a card keeps a tenth of itself back and at most 1 GiB (the 2,048 MiB GTX 965M: 1,843 usable), two cards of one backend add up, and BLAS alone is no GPU", JSON.stringify(metal) === JSON.stringify({ backend: 'metal', name: 'Apple M5 Pro', totalBytes: 38_338 * MIB, usableBytes: 38_338 * MIB, freeBytes: 38_338 * MIB }) && JSON.stringify(smallCard) === JSON.stringify({ backend: 'vulkan', name: 'NVIDIA GeForce GTX 965M', totalBytes: 2048 * MIB, usableBytes: 2048 * MIB - Math.round((2048 * MIB) / 10), freeBytes: 1707 * MIB }) && twoCards.backend === 'cuda' && twoCards.totalBytes === (32_607 + 12_288) * MIB && twoCards.usableBytes === (32_607 - 1024 + 12_288 - 1024) * MIB && twoCards.freeBytes === 43_000 * MIB && serverLlama.llamaGpuOf(listing('BLAS: Accelerate (0 MiB, 0 MiB free)')) === undefined, JSON.stringify({ metal, smallCard, twoCards }))
  const world = worldWithLlama('engine-metal', { env: { FAKE_LLAMA_DEVICES: METAL_DEVICES } })
  const plain = worldWithLlama('engine-nogpu')
  const seen = (await engine.findLocalEngine({ env: world.env, home: world.home })).llamacpp
  const unseen = (await engine.findLocalEngine({ env: plain.env, home: plain.home })).llamacpp
  check('the road reads the backend of the llama-server it found: metal where it lists MTL0, with what the device holds; none where it lists no GPU', seen.gpu?.backend === 'metal' && seen.gpu.usableBytes === 38_338 * MIB && seen.gpu.name === 'Apple M5 Pro' && unseen.found && unseen.gpu === undefined, JSON.stringify({ seen: seen.gpu, unseen: unseen.gpu }))
  const cold = worldWithLlama('engine-metal-cold', { env: { FAKE_LLAMA_DEVICES: 'MTL0: Apple M1 (5461 MiB, 5460 MiB free)', FAKE_LLAMA_DEVICES_MS: '16000' } })
  const coldSeen = (await engine.findLocalEngine({ env: cold.env, home: cold.home })).llamacpp
  check("a cold Metal start that lists its device only after 16 s (an 8 GB M1's first --list-devices of llama.cpp b13024 took 15.4 s) still reads as metal, not as no GPU", coldSeen.gpu?.backend === 'metal' && coldSeen.gpu.name === 'Apple M1' && coldSeen.gpu.usableBytes === 5461 * MIB, JSON.stringify(coldSeen.gpu ?? null))
  check('the llama-server line on a GPU: every layer on the device and no --device; on the CPU, --device none as before', serverServe.llamaServerArgs({ model: '/m.gguf', name: 'qwen3.5-4b', window: 131_072, port: 40001, promptCacheGib: 1, backend: 'metal', kv: 'f16' }).join(' ') === '--model /m.gguf --alias qwen3.5-4b --host 127.0.0.1 --port 40001 --ctx-size 131072 --parallel 1 --jinja --flash-attn on --cache-type-k f16 --cache-type-v f16 --n-gpu-layers all --cache-ram 1024 --no-webui' && serverServe.llamaServerArgs({ model: '/m.gguf', name: 'qwen3.5-4b', window: 131_072, port: 40001, promptCacheGib: 1, backend: 'cpu', kv: 'f16' }).includes('--device'))
  const lightning = models.engineCheckpointOf('nemotron-lightning')!
  const heavy = { ...lightning, weightsBytes: 31 * GIB, onGpu: { ...lightning.onGpu, weightsBytes: 31 * GIB } }
  const onMetal = serverServe.admission(heavy, 262_144, 1, 48 * GIB, metal)
  const onCpu = serverServe.admission(heavy, 262_144, 1, 48 * GIB)
  check("admission on a 48 GiB Mac whose Metal working set is 37.44 GiB: the limit is the working set and a load that sets 34.1 GiB against it (35.1 of the machine with the host's prompt cache) is admitted on Metal; with the CPU asked the limit is 70% of memory and the same load is refused with 'lower --context'", onMetal.line === undefined && onMetal.backend === 'metal' && onMetal.limitBytes === 38_338 * MIB && (onMetal.needBytes / GIB).toFixed(1) === '34.1' && (onMetal.memoryBytes / GIB).toFixed(1) === '35.1' && onCpu.backend === 'cpu' && (onCpu.limitBytes / GIB).toFixed(1) === '33.6' && onCpu.line === 'nemotron_h: one stream at a 262144-token window takes 1.50 GiB, more than the 0.00 GiB left under the load limit; lower --context', JSON.stringify({ onMetal, onCpu }))
  const past = serverServe.admission({ ...heavy, weightsBytes: 35 * GIB, onGpu: { ...heavy.onGpu, weightsBytes: 35 * GIB } }, 262_144, 1, 48 * GIB, metal)
  check('a load past the working set is refused against the working set, the larger of the two limits', past.line !== undefined && past.backend === 'metal' && past.limitBytes === 38_338 * MIB, JSON.stringify(past))
  const today = serverServe.admission(QWEN_4B, 65_536, 1, 16 * GIB)
  const beside2Gb = serverServe.admission(QWEN_4B, 65_536, 1, 16 * GIB, smallCard)
  const card12 = serverLlama.llamaGpuOf(listing('CUDA0: NVIDIA GeForce RTX 3060 (12288 MiB, 12000 MiB free)'))!
  const beside12Gb = serverServe.admission(QWEN_4B, 65_536, 1, 16 * GIB, card12)
  check('a card that does not hold the model never turns a load the CPU serves into a refusal: the 4B at 64k beside a 2 GiB card is admitted on the CPU with the bytes and the limit it has without the card; a 12 GiB card takes it at 5,092 MiB (llama-server projects 5,091), with no prompt cache on the card and nothing kept beyond the card\'s own tenth', JSON.stringify(beside2Gb) === JSON.stringify(today) && today.backend === 'cpu' && today.line === undefined && beside12Gb.backend === 'cuda' && beside12Gb.line === undefined && beside12Gb.needBytes === 5_092 * MIB && beside12Gb.limitBytes === 11_264 * MIB, JSON.stringify({ today, beside2Gb, beside12Gb }))
  const mac = { ...machineOf(48), gpu: metal }
  const ladder = fit.engineLadder(heavy, mac)
  check("the road's ladder on a Metal machine agrees with the server's admission at every rung: the same bytes, limit, verdict and backend", ladder.length > 0 && ladder.every(rung => { const server = serverServe.admission(heavy, rung.window, 1, mac.ramBytes, metal); return (rung.fit.verdict === 'fits') === (server.line === undefined) && rung.fit.backend === server.backend && Math.abs(rung.fit.neededGib * GIB - server.needBytes) < 1 && Math.abs(rung.fit.availableGib * GIB - server.limitBytes) < 1 }) && ladder.at(-1)!.fit.backend === 'metal' && fit.engineLadder(QWEN_4B, { ...MACHINE_16, gpu: smallCard }).every(rung => rung.fit.backend === 'cpu'), JSON.stringify(ladder.map(rung => [rung.window, rung.fit.verdict, rung.fit.backend])))
  const usage = (args: string[]): boolean => { try { serverServe.parseServeArgs(args); return false } catch (error) { return (error as { code: number }).code === 2 } }
  check('the serve verb takes --backend auto or cpu, auto when none is given; another value is a usage error', serverServe.parseServeArgs([QWEN_2B.repo]).backend === 'auto' && serverServe.parseServeArgs([QWEN_2B.repo, '--backend', 'cpu']).backend === 'cpu' && usage([QWEN_2B.repo, '--backend', 'metal']))
  const metalServed = await servedOn('metal', METAL_DEVICES, 48, [QWEN_2B], 32_768)
  check("in a world whose llama-server lists MTL0 the child gets --n-gpu-layers all and no --device, /health says backend metal and the device's name, and the ready line says on Metal", metalServed.argv.includes('--n-gpu-layers all') && !metalServed.argv.includes('--device') && metalServed.backend === 'metal' && metalServed.device === 'Apple M5 Pro' && metalServed.ready.includes(`(Mercury's engine: ${pinnedWords} on Metal; context: 32768;`), JSON.stringify(metalServed))
  const cpuAsked = await servedOn('metal-cpu', METAL_DEVICES, 48, [QWEN_2B], 32_768, ['--backend', 'cpu'])
  const noGpu = await servedOn('none', undefined, 48, [QWEN_2B], 32_768)
  check('--backend cpu in that world, and a world that lists no GPU, keep the CPU: --device none, backend cpu, on the CPU', [cpuAsked, noGpu].every(row => row.argv.includes('--device none') && !row.argv.includes('--n-gpu-layers') && row.backend === 'cpu' && row.ready.includes('on the CPU;')), JSON.stringify({ cpuAsked, noGpu }))
  const smallServed = await servedOn('small-card', 'Vulkan0: NVIDIA GeForce GTX 965M (2048 MiB, 1707 MiB free)', 16, [QWEN_4B], 65_536)
  const cardServed = await servedOn('card', 'CUDA0: NVIDIA GeForce RTX 3060 (12288 MiB, 12000 MiB free)', 16, [QWEN_4B], 65_536)
  check("16 GiB of memory and a 2 GiB card: the 4B at 64k is served on the CPU with the argv it has today; with a 12 GiB card it is served on the card, and each ready line says which it took", smallServed.argv.endsWith('--ctx-size 65536 --parallel 1 --jinja --flash-attn on --cache-type-k f16 --cache-type-v f16 --device none --cache-ram 1024 --no-webui') && smallServed.backend === 'cpu' && smallServed.ready.includes('on the CPU;') && cardServed.argv.endsWith('--cache-type-k f16 --cache-type-v f16 --n-gpu-layers all --cache-ram 1024 --no-webui') && cardServed.backend === 'cuda' && cardServed.device === 'NVIDIA GeForce RTX 3060' && cardServed.ready.includes('on CUDA;'), JSON.stringify({ smallServed, cardServed }))
  const m4 = 'MTL0: Apple M4 (16384 MiB, 16384 MiB free)'
  const small = { ...machineOf(24, 'darwin', 'Apple M4'), gpu: serverLlama.llamaGpuOf(listing(m4))! }
  const road = fakeWorld('engine-gpu-road', { ggufSeeds: [QWEN_2B.gguf, QWEN_4B.gguf], env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE), FAKE_LLAMA_DEVICES: m4, FAKE_ENGINE_RAM_BYTES: String(24 * GIB) } })
  const roadLog = join(road.root, 'llama.log')
  const servedFile = join(road.home, 'served.json')
  const roadIo = { entry: ENGINE_ENTRY, cwd: road.cwd, sessionId: 'proof', env: { ...road.env, HOME: road.home }, serviceEnv: { ...road.serviceEnv, HOME: road.home, FAKE_LLAMA_LOG: roadLog }, servedFile, machine: small, freeMemoryBytes: async () => 20 * GIB, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  const rows = inventory.readEngineInventory({ cacheRoot: road.cache, machine: small, served: [], env: road.env, home: road.home })
  const cardOf = (repo: string, facts: Parameters<typeof engineRows.enginePickerRows>[0]): string => engineRows.enginePickerRows(facts, {}).find(choice => choice.id === `local/${models.engineCheckpointOf(repo)!.shortName}`)!.engine!.card(100).map(line => line.map(cell => cell.text).join('')).join('\n')
  const picker = { rows, served: [], acts: {}, engineWords: pinnedWords }
  const cpuPicker = { ...picker, rows: inventory.readEngineInventory({ cacheRoot: road.cache, machine: machineOf(24, 'darwin', 'Apple M4'), served: [], env: road.env, home: road.home }) }
  check("the card says which backend a start would take: the engine line ends in Metal on a machine whose llama-server lists MTL0 and in CPU where it lists no GPU, and the row's limit is the device's", cardOf(QWEN_4B.repo, picker).includes("engine    served by Mercury's engine on this machine · Metal\n") && cardOf(QWEN_4B.repo, cpuPicker).includes("engine    served by Mercury's engine on this machine · CPU\n") && rows.find(row => row.repo === QWEN_4B.repo)!.fit.availableGib === 16 && rows.find(row => row.repo === QWEN_4B.repo)!.fit.backend === 'metal', cardOf(QWEN_4B.repo, picker))
  const [helperPort, sessionPort] = [await freePort(), await freePort()]
  const helper = await startEngine({ repo: QWEN_2B.repo, window: 65_536, port: helperPort, role: 'helper' }, roadIo)
  const session = await startEngine({ repo: QWEN_4B.repo, window: 262_144, port: sessionPort }, roadIo)
  const argvOf = (alias: string): string => readFileSync(roadLog, 'utf8').split('\n').filter(line => line.startsWith('args ')).map(line => (JSON.parse(line.slice(5)) as string[]).join(' ')).find(line => line.includes(`--alias ${alias} `)) ?? ''
  const sessionHealth = await fetch(`http://127.0.0.1:${sessionPort}/health`).then(r => r.json() as Promise<Record<string, unknown>>)
  const sessionArgs = readRecord(road.cwd, 'mercury-engine')?.spec.args.join(' ') ?? ''
  const helperArgs = readRecord(road.cwd, 'mercury-engine-helper')?.spec.args.join(' ') ?? ''
  check('a helper and a session model are fitted together: on a 16 GiB working set the 2B helper at 64k starts on Metal with no backend named (3.2 GiB of the device); the 4B at 256k (12.9 GiB of it) fits the device alone but not beside the helper, so it is started with --backend cpu and served on the CPU, and each served record says what it took', helper.backend === 'metal' && !helperArgs.includes('--backend') && argvOf('qwen3.5-2b').includes('--n-gpu-layers all') && session.backend === 'cpu' && sessionArgs.endsWith(`--context 262144 --prompt-cache-gib 1 --port ${sessionPort} --backend cpu --drain-seconds 4`) && argvOf('qwen3.5-4b').includes('--device none') && sessionHealth.backend === 'cpu' && serve.servedByEngine({ servedFile })[0]?.backend === 'cpu' && serve.servedByEngine({ servedFile, role: 'helper' })[0]?.backend === 'metal', JSON.stringify({ helper: helper.backend, helperArgs, session: session.backend, sessionArgs, argv: argvOf('qwen3.5-4b'), health: sessionHealth.backend }))
  const servedRows = inventory.readEngineInventory({ cacheRoot: road.cache, machine: small, served: serve.servedByEngine({ servedFile }), env: road.env, home: road.home })
  check('the served row says the backend it was started on, not the one a start alone would take', cardOf(QWEN_4B.repo, { ...picker, rows: servedRows, served: serve.servedByEngine({ servedFile }) }).includes("engine    served by Mercury's engine on this machine · CPU\n"), cardOf(QWEN_4B.repo, { ...picker, rows: servedRows, served: serve.servedByEngine({ servedFile }) }))
  await serve.stopEngine('qwen3.5-4b', { servedFile, forgetPort: () => undefined })
  await serve.stopEngine('qwen3.5-2b', { servedFile, role: 'helper', forgetPort: () => undefined })
  const busyCard = { ...small, gpu: serverLlama.llamaGpuOf(listing('CUDA0: NVIDIA GeForce RTX 3060 (12288 MiB, 512 MiB free)'))! }
  const desktopCard = { ...small, gpu: serverLlama.llamaGpuOf(listing('CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)'))! }
  const onDesktopCard = await startEngine({ repo: QWEN_2B.repo, window: 32_768, port: await freePort() }, { ...roadIo, machine: desktopCard, serviceEnv: { ...roadIo.serviceEnv, FAKE_LLAMA_DEVICES: 'CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)' } })
  check('what a desktop holds of a card gives way: on the 2,047 MiB GTX 965M with 1,660 free the 2B at 32k (1,748 MiB) is started on the card, the line the Windows box measured at 25 tok/s', onDesktopCard.backend === 'cuda' && !(readRecord(road.cwd, 'mercury-engine')?.spec.args.join(' ') ?? '').includes('--backend cpu'), JSON.stringify(onDesktopCard))
  const laptop = { ...machineOf(15.9, 'win32', 'Intel Core i7'), gpu: desktopCard.gpu }
  const laptopRow = (free?: number): ReturnType<typeof inventory.readEngineInventory>[number] => inventory.readEngineInventory({ cacheRoot: road.cache, machine: { ...laptop, ...(free !== undefined ? { freeBytes: Math.round(free * GIB) } : {}) }, served: [], env: road.env, home: road.home, lastWindow: () => undefined }).find(row => row.repo === QWEN_2B.repo)!
  check('the row opens where the GPU holds it: beside 15.9 GiB and that 965M the 2B opens at 32k on CUDA (25 tok/s), with 4.5 GiB free or no reading of it, not at the 128k or 256k only the CPU holds (11–12 tok/s); 64k to 256k stay on its ladder on the CPU, a pick away', [laptopRow(4.5), laptopRow()].every(row => row.window === 32_768 && row.fit.backend === 'cuda' && row.ladder.filter(rung => rung.window > 32_768).every(rung => rung.fit.verdict === 'fits' && rung.fit.backend === 'cpu')), JSON.stringify([laptopRow(4.5), laptopRow()].map(row => [row.window, row.fit.backend])))
  await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: () => undefined })
  const busy = await startEngine({ repo: QWEN_2B.repo, window: 32_768, port: await freePort() }, { ...roadIo, machine: busyCard, serviceEnv: { ...roadIo.serviceEnv, FAKE_LLAMA_DEVICES: 'CUDA0: NVIDIA GeForce RTX 3060 (12288 MiB, 512 MiB free)' } })
  check('a card that holds the model but has it not free now, beyond the tenth that gives way, is passed over: the start goes to the CPU', busy.backend === 'cpu' && (readRecord(road.cwd, 'mercury-engine')?.spec.args.join(' ') ?? '').includes('--backend cpu'), JSON.stringify(busy))
  await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: () => undefined })
}

section("a GPU fault under Mercury's engine: llama.cpp's Compute error restarts the engine once and the turn is sent again")
{
  const breakNow = join(fakeWorld('engine-fault-break').root, 'break-now')
  const world = fakeWorld('engine-fault', { ggufSeeds: [QWEN_2B.gguf], env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE), FAKE_LLAMA_DEVICES: METAL_DEVICES, FAKE_ENGINE_RAM_BYTES: String(48 * GIB), FAKE_LLAMA_BREAK: breakNow } })
  const log = join(world.root, 'llama.log')
  const port = await freePort()
  const io = { entry: ENGINE_ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home, FAKE_LLAMA_LOG: log }, machine: { ...machineOf(48), gpu: serverLlama.llamaGpuOf(`  ${METAL_DEVICES.split('|')[0]}\n`)! }, freeMemoryBytes: async () => 40 * GIB, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  await startEngine({ repo: QWEN_2B.repo, window: 32_768, port }, io)
  const root = `http://127.0.0.1:${port}`
  const { localCallModel } = await import('../../src/models/roads/local/localCallModel.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { startedServiceOf } = await import('../../src/models/local-setup/ggufRecover.ts')
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${root}`
  try {
    await refreshLocalDiscovery({ force: true })
    writeFileSync(breakNow, '')
    const starts = (): number => readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('args ')).length
    const before = starts()
    const turn: Record<string, any>[] = []
    for await (const row of localCallModel({ messages: [createUserMessage({ content: 'say hello' })] as never, systemPrompt: ['You are a fixture session.'] as never, thinkingConfig: { type: 'disabled' } as never, tools: [] as never, signal: new AbortController().signal, options: { model: 'local/qwen3.5-2b', querySource: 'user', getToolPermissionContext: async () => ({ mode: 'default' }) as never } as never })) turn.push(row as Record<string, any>)
    const said = turn.filter(row => row.type === 'assistant').flatMap(row => (row.message?.content ?? []).map((block: { text?: string }) => block.text ?? '')).join('')
    const notice = turn.find(row => row.type === 'system' && String(row.error?.message ?? '').includes(`llama.cpp could not get its GPU memory · Mercury starts the server it started at ${root} again in 20 s and sends the turn once more`))
    check("the engine's service is known as one Mercury started; the fault is noticed in words, the engine and its llama-server are started again once, and the resent turn answers with no error row", startedServiceOf(root)?.name === 'mercury-engine' && notice !== undefined && starts() === before + 1 && said.includes(FAKE_LLAMA_REPLY) && !turn.some(row => row.isApiErrorMessage === true), JSON.stringify({ rows: turn.map(row => row.type + (row.isApiErrorMessage ? '!' : '')), said, starts: [before, starts()] }))
  } finally {
    process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
    await serve.stopEngine('qwen3.5-2b', { forgetPort: () => undefined })
  }
}

section("the 27B on Mercury's engine: its row, an 8-bit cache for the rung full precision cannot hold, its own draft head from llama.cpp b13024, and a separate drafter by name")
{
  const Q27 = models.engineCheckpointOf('qwen3.8-27b')!
  const DFLASH = 'z-lab/Qwen3.8-27B-DFlash2-GGUF'
  const B13024 = { build: 'b13024', commit: '2ed8d0971bdc7b488dd58d21fd6ce1a0dc2b5737' }
  const world = worldWithLlama('engine-27b')
  const out: string[] = []
  await serverMain.runLocalEngine(['models', '--json'], { env: world.env, home: world.home, stdout: text => out.push(text), stderr: () => undefined })
  const row = (JSON.parse(out[0] ?? '{}') as { models: Array<Record<string, any>> }).models.find(model => model.name === 'qwen3.8-27b')
  check("models --json lists the 27B with its GGUF, size and digest, the cache types it may take, its draft head and the drafter it can be given", row?.repo === 'unsloth/Qwen3.8-27B-GGUF' && row.gguf.file === 'Qwen3.8-27B-UD-Q4_K_M.gguf' && row.gguf.revision === '4af51b3542f775b0a8e4b310bfb3f17e01c306c9' && row.gguf.sha256 === '1bce504dfecd84153666928a41d8a66706f0158d3a317bc5196b72819d7dc529' && row.bytes === 16_564_259_744 && row.qualified === true && JSON.stringify(row.kv_cache) === '["f16","q8_0"]' && JSON.stringify(row.draft) === '{"type":"draft-mtp","depth":3,"since_build":13024}' && row.drafters[0].repo === DFLASH && row.drafters[0].gguf.sha256 === '1a25c56858e1ebe93f2718ac1d49d1151f9323325c1bbfd6209370f4db131ebd' && models.engineGgufOf(DFLASH)?.bytes === 1_143_006_816, JSON.stringify(row))
  const metal30 = serverLlama.llamaGpuOf(listing('MTL0: Apple M4 Pro (30720 MiB, 30720 MiB free)'))!
  const metal37 = serverLlama.llamaGpuOf(listing(METAL_DEVICES))!
  const before = serverServe.admission({ ...Q27, kvCache: ['f16'] }, 262_144, 1, 48 * GIB, metal30, 12_977)
  const tight = serverServe.admission(Q27, 262_144, 1, 48 * GIB, metal30, 12_977)
  const drafted = serverServe.admission(Q27, 262_144, 1, 48 * GIB, metal30, 13_024)
  const roomy = serverServe.admission(Q27, 262_144, 1, 48 * GIB, metal37, 13_024)
  check("at 256k on a 30 GiB working set full precision is refused (32.9 GiB of the device, 34.4 on the CPU); the 8-bit cache admits it at 25.4 GiB, 27.7 with the draft head's own cache and buffer from b13024; on 37.44 GiB the cache stays at full precision with the head (35.7 GiB of the device, 36.7 of the machine with the prompt cache)", before.line !== undefined && (before.needBytes / GIB).toFixed(1) === '34.4' && tight.line === undefined && tight.kv === 'q8_0' && tight.draft === undefined && (tight.needBytes / GIB).toFixed(1) === '25.4' && drafted.line === undefined && drafted.kv === 'q8_0' && drafted.draft?.type === 'draft-mtp' && (drafted.needBytes / GIB).toFixed(1) === '27.7' && roomy.kv === 'f16' && roomy.draft?.type === 'draft-mtp' && roomy.backend === 'metal' && (roomy.needBytes / GIB).toFixed(1) === '35.7' && (roomy.memoryBytes / GIB).toFixed(1) === '36.7', JSON.stringify({ before, tight, drafted, roomy }))
  const onCpu = serverServe.admission(Q27, 65_536, 1, 64 * GIB, undefined, 13_024)
  check('on the CPU the head is left off and full precision is taken where memory holds it', onCpu.backend === 'cpu' && onCpu.kv === 'f16' && onCpu.draft === undefined && onCpu.line === undefined, JSON.stringify(onCpu))
  const mac = { ...machineOf(48), gpu: metal30, llamaBuild: 13_024 }
  const ladder = fit.engineLadder(Q27, mac)
  check("the road's ladder agrees with the server at every rung of the 27B: bytes, limit, verdict, backend and cache type; 32k to 128k at full precision, 256k at 8-bit", ladder.every(rung => { const server = serverServe.admission(Q27, rung.window, 1, mac.ramBytes, metal30, 13_024); return (rung.fit.verdict === 'fits') === (server.line === undefined) && rung.fit.backend === server.backend && rung.fit.kv === server.kv && Math.abs(rung.fit.neededGib * GIB - server.needBytes) < 1 }) && ladder.map(rung => rung.fit.kv).join(',') === 'f16,f16,f16,q8_0', JSON.stringify(ladder.map(rung => [rung.window, rung.fit.verdict, rung.fit.kv, rung.fit.neededGib.toFixed(1)])))
  const macRows = inventory.readEngineInventory({ cacheRoot: world.cache, machine: mac, served: [], env: world.env, home: world.home })
  const winRows = inventory.readEngineInventory({ cacheRoot: world.cache, machine: MACHINE_16, served: [], env: world.env, home: world.home })
  const card = engineRows.enginePickerRows({ rows: macRows, served: [], acts: {}, engineWords: 'llama.cpp b13024', best: inventory.bestEngineFit(macRows)!.repo }, {}).find(choice => choice.id === 'local/qwen3.8-27b')!.engine!.card(100).map(line => line.map(cell => cell.text).join('')).join('\n')
  check("on a Mac whose GPU holds it the 27B is the best fit, offered at 256k, and its card names the parts with the smaller cache; on 16 GiB without a GPU the best fit stays the 4B and the 27B reads as past the machine", inventory.bestEngineFit(macRows)?.repo === Q27.repo && macRows[0]!.repo === Q27.repo && macRows[0]!.window === 262_144 && card.includes('memory    weights 14.8 + cache 9.2 + prompt cache 1 + runtime 3.7 GiB') && card.includes("engine    served by Mercury's engine on this machine · Metal") && card.includes('weights   unsloth/Qwen3.8-27B-GGUF · Qwen3.8-27B-UD-Q4_K_M.gguf (UD-Q4_K_M)') && inventory.bestEngineFit(winRows)?.repo === QWEN_4B.repo && winRows.find(model => model.repo === Q27.repo)!.fit.verdict === 'too-big', card)
  check('the llama-server line for that rung: the 8-bit cache, then the draft head at depth 3 with its own cache at the same type', serverServe.llamaServerArgs({ model: '/m.gguf', name: 'qwen3.8-27b', window: 262_144, port: 40001, promptCacheGib: 1, backend: 'metal', kv: 'q8_0', draft: Q27.draft! }).join(' ') === '--model /m.gguf --alias qwen3.8-27b --host 127.0.0.1 --port 40001 --ctx-size 262144 --parallel 1 --jinja --flash-attn on --cache-type-k q8_0 --cache-type-v q8_0 --spec-type draft-mtp --spec-draft-n-max 3 --spec-draft-type-k q8_0 --spec-draft-type-v q8_0 --n-gpu-layers all --cache-ram 1024 --no-webui')
  const drafter = Q27.drafters![0]!
  const served30 = await servedOn('27b-30', 'MTL0: Apple M4 Pro (30720 MiB, 30720 MiB free)', 48, [Q27], 262_144, [], B13024)
  const served37 = await servedOn('27b-37', METAL_DEVICES, 48, [Q27], 262_144, [], B13024)
  const servedBefore = await servedOn('27b-before', 'MTL0: Apple M4 Pro (30720 MiB, 30720 MiB free)', 48, [Q27], 262_144, [], { build: 'b12977', commit: '1579b02545274244eb159d204218d8dfab37baf0' })
  check("the child's argv for the 27B at 256k: on a 30 GiB working set with llama.cpp b13024 the 8-bit cache and --spec-type draft-mtp --spec-draft-n-max 3; on 37.44 GiB full precision with the head; with b12977, a build from before the head, the 8-bit cache and no draft flag", served30.argv.includes('--cache-type-k q8_0 --cache-type-v q8_0 --spec-type draft-mtp --spec-draft-n-max 3 ') && served30.backend === 'metal' && served37.argv.includes('--cache-type-k f16 --cache-type-v f16 --spec-type draft-mtp --spec-draft-n-max 3 ') && servedBefore.argv.includes('--cache-type-k q8_0 --cache-type-v q8_0 --n-gpu-layers all') && !servedBefore.argv.includes('--spec-'), JSON.stringify({ a: served30.argv, b: served37.argv, c: servedBefore.argv }))
  const withDrafter = await servedOn('27b-dflash', METAL_DEVICES, 48, [Q27, drafter], 262_144, ['--drafter', DFLASH], B13024)
  const drafterFile = hfCache.ggufPaths('', drafter.gguf).snapshotFile
  check('serve --drafter with the 27B and its DFlash2 drafter on disk: -md with the drafter file, draft-dflash2 at depth 7, and no draft head beside it', withDrafter.argv.includes(`${drafterFile} --spec-type draft-dflash2 --spec-draft-n-max 7 --n-gpu-layers all`) && withDrafter.argv.includes(' -md ') && !withDrafter.argv.includes('draft-mtp'), withDrafter.argv)
  const notPulled = await servedOn('27b-nodrafter', METAL_DEVICES, 48, [Q27], 262_144, ['--drafter', DFLASH], B13024)
  const stranger = await servedOn('27b-stranger', METAL_DEVICES, 48, [Q27], 262_144, ['--drafter', 'someone/Else-GGUF'], B13024)
  const onCpuAsked = await servedOn('27b-dflash-cpu', undefined, 64, [Q27, drafter], 65_536, ['--drafter', DFLASH], B13024)
  const noDrafters = await servedOn('2b-drafter', METAL_DEVICES, 48, [QWEN_2B], 32_768, ['--drafter', DFLASH], B13024)
  check('a drafter that is not pulled, one that is not this model\'s, and a start that lands on the CPU are each refused in words and start nothing', notPulled.exit === 1 && notPulled.lines.at(-1) === `${SPEAKER}: ${DFLASH} is not in the Hugging Face cache; the engine does not download: run mercury --local-engine pull ${DFLASH} first` && stranger.exit === 1 && stranger.lines.at(-1) === `${SPEAKER}: someone/Else-GGUF is no drafter of ${Q27.repo} on Mercury's engine; it drafts with ${DFLASH}` && onCpuAsked.exit === 1 && onCpuAsked.lines.at(-1) === `${SPEAKER}: --drafter drafts on a GPU with llama.cpp b12977 or newer; this start is llama.cpp b13024 on the CPU` && noDrafters.exit === 1 && noDrafters.lines.at(-1) === `${SPEAKER}: ${DFLASH} is no drafter of ${QWEN_2B.repo} on Mercury's engine`, JSON.stringify({ notPulled: notPulled.lines.at(-1), stranger: stranger.lines.at(-1), onCpuAsked: onCpuAsked.lines.at(-1) }))
  const shared = fakeWorld('engine-27b-beside', { ggufSeeds: [QWEN_2B.gguf, Q27.gguf], env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(B13024), FAKE_LLAMA_DEVICES: METAL_DEVICES, FAKE_ENGINE_RAM_BYTES: String(48 * GIB) } })
  const sharedLog = join(shared.root, 'llama.log')
  const servedFile = join(shared.home, 'served.json')
  const sharedIo = { entry: ENGINE_ENTRY, cwd: shared.cwd, sessionId: 'proof', env: { ...shared.env, HOME: shared.home }, serviceEnv: { ...shared.serviceEnv, HOME: shared.home, FAKE_LLAMA_LOG: sharedLog }, servedFile, machine: { ...machineOf(48), gpu: metal37, llamaBuild: 13_024 }, freeMemoryBytes: async () => 44 * GIB, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  await startEngine({ repo: QWEN_2B.repo, window: 32_768, port: await freePort(), role: 'helper' }, sharedIo)
  const beside = await startEngine({ repo: Q27.repo, window: 262_144, port: await freePort() }, sharedIo)
  const besideArgs = readRecord(shared.cwd, 'mercury-engine')?.spec.args.join(' ') ?? ''
  const besideArgv = readFileSync(sharedLog, 'utf8').split('\n').filter(line => line.startsWith('args ')).map(line => (JSON.parse(line.slice(5)) as string[]).join(' ')).find(line => line.includes('--alias qwen3.8-27b ')) ?? ''
  check("beside a helper on the same 37.44 GiB working set the 27B at 256k no longer fits at full precision: the road starts it with --kv-cache q8_0, the child gets the 8-bit cache with the head, and the record says so", beside.backend === 'metal' && beside.kv === 'q8_0' && besideArgs.includes('--port ') && besideArgs.endsWith('--kv-cache q8_0 --drain-seconds 4') && besideArgv.includes('--cache-type-k q8_0 --cache-type-v q8_0 --spec-type draft-mtp --spec-draft-n-max 3 ') && besideArgv.includes('--n-gpu-layers all'), JSON.stringify({ beside: [beside.backend, beside.kv], besideArgs, besideArgv }))
  await serve.stopEngine('qwen3.8-27b', { servedFile, forgetPort: () => undefined })
  await serve.stopEngine('qwen3.5-2b', { servedFile, role: 'helper', forgetPort: () => undefined })
  const refusedKv = await servedOn('2b-kv', METAL_DEVICES, 48, [QWEN_2B], 32_768, ['--kv-cache', 'q8_0'])
  check('--kv-cache names a cache type the model is served with: the 2B is refused at q8_0, and a value that is no cache type is a usage error', refusedKv.exit === 1 && refusedKv.lines.at(-1) === `${SPEAKER}: --kv-cache q8_0: ${QWEN_2B.repo} is served with f16` && (() => { try { serverServe.parseServeArgs([Q27.repo, '--kv-cache', 'q2_k']); return false } catch (error) { return (error as { code: number }).code === 2 } })() && serverServe.parseServeArgs([Q27.repo, '--kv-cache', 'q8_0']).kv === 'q8_0', JSON.stringify(refusedKv.lines.at(-1)))
}

section("the table is held to llama-server: every pinned row's GPU seat at every window the engine offers, against the server's own projection at the pinned build")
{
  const MIB = 1024 ** 2
  const projection = await import('../../src/models/local-engine/server/projection.ts')
  const { localWindowRungs } = await import('../../src/models/local-server/localWindowFit.ts')
  const kept: { build: string; engine: Record<string, string[]>; cards: { name: string; lines: string[] }[] } = JSON.parse(readFileSync(join(FIXTURES, '..', '..', 'local-setup', 'fixtures', 'llama-projections.json'), 'utf8'))
  const pinned = `build ${identity.LLAMACPP_RELEASE.build.slice(1)} (${identity.LLAMACPP_RELEASE.commit.slice(0, 9)})`
  const wanted = models.ENGINE_CHECKPOINTS.flatMap(point => localWindowRungs(point.trainedMax).filter(window => window <= point.trainedMax).flatMap(window => point.kvCache.flatMap(kv => ['plain', ...(point.draft !== undefined ? ['head'] : []), ...(point.drafters ?? []).map(() => 'drafter')].map(draft => `${point.shortName}.${window}.${kv}.${draft}`))))
  check(`the fixture holds llama-server's own lines for every row, window, cache type and draft the engine can start (${wanted.length}), each from the pinned build`, kept.build === identity.LLAMACPP_RELEASE.build && JSON.stringify(Object.keys(kept.engine).sort()) === JSON.stringify([...wanted].sort()) && Object.values(kept.engine).every(lines => lines.some(line => line.includes(pinned))), `scripts/local-setup/fixtures/llama-projections.json: when LLAMACPP_RELEASE moves, ask that build's llama-server for each of these lines with -lv 4 (a header-only stub of the pinned file is enough) and keep the lines of its fit: ${kept.build}, missing ${wanted.filter(key => kept.engine[key] === undefined).join(', ') || 'none'}`)
  const over = Object.entries(kept.engine).map(([key, lines]) => {
    const point = models.ENGINE_CHECKPOINTS.find(row => key.startsWith(row.shortName + '.'))!
    const [window, kv, draft] = key.slice(point.shortName.length + 1).split('.') as [string, 'f16' | 'q8_0', string]
    const drafter = draft === 'drafter' ? point.drafters![0]! : undefined
    const seat = { backend: 'metal' as const, kv, ...(draft === 'head' ? { draft: point.draft! } : drafter !== undefined ? { draft: drafter } : {}) }
    const said = projection.parseLlamaProjection(lines.join('\n'))!
    const compared = models.engineDeviceBytes(point, Number(window), seat)
    return { key, mib: Math.round((compared - projection.llamaProjectionNeeds(said).needBytes - (drafter?.weightsBytes ?? 0)) / MIB) }
  })
  const worst = over.reduce((a, b) => (b.mib > a.mib ? b : a))
  const least = over.reduce((a, b) => (b.mib < a.mib ? b : a))
  check("on Metal the figure the table sets against the working set (weights, cache, compute buffers and the 1 GiB the server keeps free; the prompt cache is the host's and is not in it) is never under what llama-server needs for that line and at most 40 MiB over it, at every one of them; a separate drafter's file, which the server's projection leaves out, is counted on top", least.mib >= 0 && worst.mib <= 40, `src/models/local-engine/server/models.ts: mend the row's onGpu figures (and its draft's) to the readings in scripts/local-setup/fixtures/llama-projections.json: nearest ${least.key} ${least.mib} MiB, furthest ${worst.key} ${worst.mib} MiB`)
  const decided = models.ENGINE_CHECKPOINTS.map(point => models.placeEngine(point, 32_768, { cpuBytes: 0, gpu: { backend: 'metal', usableBytes: 64 * GIB } }).needBytes - models.engineDeviceBytes(point, 32_768, { backend: 'metal', kv: point.kvCache[0]! }))
  check('and that figure is the very one a placement is decided on: placeEngine sets engineDeviceBytes of the seat against the GPU, nothing added', decided.every(difference => difference === 0), JSON.stringify(decided))
  const cardOver = kept.cards.map(card => {
    const point = card.name.endsWith('2b') ? QWEN_2B : QWEN_4B
    const said = projection.parseLlamaProjection(card.lines.join('\n'))!
    return Math.round((models.engineDeviceBytes(point, 32_768, { backend: card.name.startsWith('cuda') ? 'cuda' : 'vulkan', kv: 'f16' }) - said.projectedBytes) / MIB)
  })
  check("on a card the table's figure is what the server projects and no margin of its own (the card's tenth is out of its usable bytes already): over the GTX 965M's four readings by 50 and 125 MiB, the compute buffer being smaller on CUDA and Vulkan than on Metal", JSON.stringify(cardOver) === '[50,125,50,125]', JSON.stringify(cardOver))
  const gtx = serverLlama.llamaGpuOf(listing('CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)'))!
  const twoB = serverServe.admission(QWEN_2B, 32_768, 1, 16 * GIB, gtx)
  const fourB = serverServe.admission(QWEN_4B, 32_768, 1, 16 * GIB, gtx)
  check('so the table and the server draw one line on that card: the 2B at 32k (1,748 MiB of the 1,842 usable) is admitted on it, the line the Windows box measured at 25 tok/s; the 4B (3,908) goes to the CPU', twoB.backend === 'cuda' && twoB.needBytes === 1_748 * MIB && twoB.line === undefined && fourB.backend === 'cpu' && fourB.line === undefined, JSON.stringify({ twoB: [twoB.backend, twoB.needBytes / MIB, twoB.limitBytes / MIB], fourB: [fourB.backend] }))
}

section("llama-server is the judge of a GPU seat: the front asks it before it spawns its child; past the rule it takes the next cache type, then the CPU seat, then refuses with the server's two figures")
{
  const Q27 = models.engineCheckpointOf('qwen3.8-27b')!
  const kvOf = (argv: string): string => /--cache-type-k (\S+)/.exec(argv)?.[1] ?? ''
  const CARD = 'CUDA0: NVIDIA GeForce RTX 4070 (12282 MiB, 9000 MiB free)'
  const passed = await servedOn('judge-passes', METAL_DEVICES, 48, [QWEN_2B], 32_768, [], identity.LLAMACPP_RELEASE, 'f16:3000')
  check('a line the server passes starts as before, asked once with the child\'s own line and -lv 4, on a port of its own', passed.backend === 'metal' && passed.asked.length === 1 && passed.asked[0]!.endsWith(' -lv 4') && passed.asked[0]!.replace(/--port \d+/, '').replace(/ -lv 4$/, '') === passed.argv.replace(/--port \d+/, '') && /--port (\d+)/.exec(passed.asked[0]!)![1] !== /--port (\d+)/.exec(passed.argv)![1], JSON.stringify({ asked: passed.asked, argv: passed.argv }))
  const unread = await servedOn('judge-unread', METAL_DEVICES, 48, [QWEN_2B], 32_768)
  check('a server whose projection cannot be read is asked once and the start goes on as before, on the GPU', unread.backend === 'metal' && unread.asked.length === 1 && unread.argv.includes('--n-gpu-layers all'), JSON.stringify({ asked: unread.asked.length, backend: unread.backend }))
  const smaller = await servedOn('judge-kv', METAL_DEVICES, 48, [Q27], 262_144, [], identity.LLAMACPP_RELEASE, 'f16:38000,q8_0:30000')
  check('the 27B at 256k: the table admits full precision (34.4 GiB), the server cannot meet its target with it, and the front takes the 8-bit cache on the GPU without touching the window', smaller.backend === 'metal' && smaller.asked.map(kvOf).join(' ') === 'f16 q8_0' && kvOf(smaller.argv) === 'q8_0' && smaller.argv.includes('--ctx-size 262144') && smaller.argv.includes('--n-gpu-layers all'), JSON.stringify({ asked: smaller.asked.map(kvOf), argv: smaller.argv }))
  const toCpu = await servedOn('judge-cpu', METAL_DEVICES, 48, [QWEN_2B], 32_768, [], identity.LLAMACPP_RELEASE, 'f16:38000')
  check('a line the server refuses on the GPU takes the CPU seat where the table holds it, and says the server\'s two figures', toCpu.backend === 'cpu' && toCpu.argv.includes('--device none') && toCpu.argv.includes('--ctx-size 32768') && toCpu.lines.includes(`[${SPEAKER}] llama.cpp projects that one stream at a 32768-token window needs 38.11 GiB of the 37.44 GiB the GPU has: serving on the CPU`) && toCpu.ready.includes('on the CPU'), JSON.stringify(toCpu.lines.slice(0, 4)))
  const nowhere = await servedOn('judge-refused', METAL_DEVICES, 16, [Q27], 262_144, [], identity.LLAMACPP_RELEASE, 'f16:39000,q8_0:38000')
  check('where the server refuses every cache type on the GPU and the CPU seat does not hold the model, the start is refused with the nearest line\'s need and what the GPU has, and no child is spawned', nowhere.exit === 1 && nowhere.argv === '' && nowhere.asked.length === 2 && nowhere.lines.at(-1) === `${SPEAKER}: ${Q27.family}: llama.cpp projects that one stream at a 262144-token window needs 38.11 GiB of the 37.44 GiB the GPU has; lower --context`, JSON.stringify(nowhere.lines.slice(-2)))
  const onCard = await servedOn('judge-card', CARD, 48, [QWEN_2B], 32_768, [], identity.LLAMACPP_RELEASE, 'f16:10000')
  const pastCard = await servedOn('judge-card-past', CARD, 48, [QWEN_2B], 32_768, [], identity.LLAMACPP_RELEASE, 'f16:11500')
  check('a card is held to its total less a tenth (capped at 1,024 MiB), not to what the server calls free: 10,000 MiB of 12,282 with 9,000 free stays on the card; 11,500 goes to the CPU with the figures', onCard.backend === 'cuda' && onCard.argv.includes('--n-gpu-layers all') && pastCard.backend === 'cpu' && pastCard.lines.includes(`[${SPEAKER}] llama.cpp projects that one stream at a 32768-token window needs 12.23 GiB of the 11.99 GiB the GPU has: serving on the CPU`), JSON.stringify({ onCard: onCard.backend, pastCard: pastCard.lines.slice(0, 3) }))
  const cardWith = (freeMib: number): string => `CUDA0: NVIDIA GeForce RTX 4070 (12282 MiB, ${freeMib} MiB free)`
  const busyCard = await servedOn('judge-card-busy', cardWith(700), 48, [QWEN_2B], 32_768)
  const roomyCard = await servedOn('judge-card-room', cardWith(724), 48, [QWEN_2B], 32_768)
  check("started from the command line, a card another program fills is passed over as /model's start passes it over, by the one rule: the card gives a model what --list-devices calls free and the tenth Mercury keeps of it; the 2B at 32k (1,748 MiB) with 700 MiB free goes to the CPU, asked of nothing, and with 724 MiB free stays on the card", busyCard.backend === 'cpu' && busyCard.argv.includes('--device none') && busyCard.asked.length === 0 && roomyCard.backend === 'cuda' && roomyCard.argv.includes('--n-gpu-layers all') && models.cardRoomBytes({ totalBytes: 12_282 * 2 ** 20, usableBytes: 11_258 * 2 ** 20, freeBytes: 724 * 2 ** 20 }) === 1_748 * 2 ** 20, JSON.stringify({ busy: [busyCard.backend, busyCard.asked.length], roomy: [roomyCard.backend, roomyCard.asked.length] }))
  const judged = (label: string, points: readonly [typeof QWEN_2B, ...(typeof QWEN_2B)[]], ramGib: number, projected: string): ReturnType<typeof fakeWorld> => fakeWorld(`engine-judge-${label}`, { ggufSeeds: points.map(point => point.gguf), env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE), FAKE_LLAMA_DEVICES: METAL_DEVICES, FAKE_LLAMA_PROJECTED: projected, FAKE_ENGINE_RAM_BYTES: String(ramGib * GIB) } })
  const rowsOf = async (world: ReturnType<typeof fakeWorld>, ramGib: number): Promise<ReturnType<typeof inventory.readEngineInventory>> => {
    const io = { env: world.env, home: world.home, ramBytes: ramGib * GIB }
    return inventory.readEngineInventory({ cacheRoot: world.cache, machine: engine.engineMachineOf(io, await serverMain.readLlamaFacts(io)), served: [], env: world.env, home: world.home })
  }
  const rungOf = (rows: ReturnType<typeof inventory.readEngineInventory>, repo: string, window: number) => rows.find(row => row.repo === repo)!.ladder.find(rung => rung.window === window)!.fit
  const past = judged('kept', [Q27], 16, 'f16:39000,q8_0:38000')
  const estimate = rungOf(await rowsOf(past, 16), Q27.repo, 262_144)
  const firstNo = await servedOn('kept-1', undefined, 16, [Q27], 262_144, [], identity.LLAMACPP_RELEASE, undefined, past)
  const secondNo = await servedOn('kept-2', undefined, 16, [Q27], 262_144, [], identity.LLAMACPP_RELEASE, undefined, past)
  check('a second start of the same line asks llama-server nothing: its answers are kept in <config-home>/local-setup/fit-projections.json, and the refusal is word for word the first', firstNo.exit === 1 && firstNo.asked.length === 2 && secondNo.exit === 1 && secondNo.asked.length === 0 && secondNo.lines.at(-1) === firstNo.lines.at(-1) && firstNo.lines.at(-1)!.includes('needs 38.11 GiB of the 37.44 GiB the GPU has'), JSON.stringify({ first: firstNo.asked.length, second: secondNo.asked.length, line: secondNo.lines.at(-1) }))
  const keptRows = await rowsOf(past, 16)
  const refusedRung = rungOf(keptRows, Q27.repo, 262_144)
  check("a kept verdict wins on the row: before any start the 27B's 256k rung reads the table's estimate (fits on Metal at full precision); after the start the server refused, it reads does not fit with the server's need of what the GPU has, the row opens at 128k, and no ask is made to say so", estimate.verdict === 'fits' && estimate.backend === 'metal' && refusedRung.verdict === 'too-big' && refusedRung.neededGib.toFixed(2) === '38.11' && refusedRung.availableGib.toFixed(2) === '37.44' && keptRows.find(row => row.repo === Q27.repo)!.window === 131_072 && rungOf(keptRows, Q27.repo, 131_072).verdict === 'fits' && (await servedOn('kept-3', undefined, 16, [Q27], 262_144, [], identity.LLAMACPP_RELEASE, undefined, past)).asked.length === 0, JSON.stringify({ estimate: [estimate.verdict, estimate.backend], kept: [refusedRung.verdict, refusedRung.neededGib, refusedRung.availableGib], opens: keptRows.find(row => row.repo === Q27.repo)!.window }))
  {
    const ladder27 = keptRows.find(row => row.repo === Q27.repo)!.ladder
    const cacheAt = (window: number): number => ladder27.find(rung => rung.window === window)!.fit.parts.cacheGib
    const said = refusal.readEngineRefusal(firstNo.lines.at(-1)!, { window: 262_144, ladder: ladder27 })
    const room = 37.44 - (38.11 - cacheAt(262_144))
    const under = (gib: number): number | undefined => [...ladder27].reverse().find(rung => rung.window < 262_144 && rung.fit.parts.cacheGib <= gib)?.window
    const farPast = refusal.readEngineRefusal(`${SPEAKER}: qwen3_8: llama.cpp projects that one stream at a 262144-token window needs ${(38.44 + cacheAt(262_144)).toFixed(2)} GiB of the 37.44 GiB the GPU has; lower --context`, { window: 262_144, ladder: ladder27 })
    check("the window named after llama-server's own refusal is one that reading does not rule out: the line gives the whole need and the whole GPU, so the room for the cache is the GPU less what the line's other parts hold (the need less the cache at the window asked), and the figures the row and the feed say are the cache asked and that room; here 128k's cache is under the GPU's whole and over the room, so 64k is named; and where the other parts alone fill the GPU no window is named", said.kind === 'memory' && under(37.44) === 131_072 && under(room) === 65_536 && said.nextWindow === 65_536 && said.cacheGibAt === cacheAt(65_536) && said.needGib === cacheAt(262_144) && Math.abs(said.leftGib! - room) < 0.001 && farPast.kind === 'memory' && farPast.nextWindow === undefined && farPast.leftGib === 0, JSON.stringify({ said, farPast, cache256k: cacheAt(262_144), cache128k: cacheAt(131_072), room }))
    const unread = refusal.readEngineRefusal(firstNo.lines.at(-1)!, { window: 262_144 })
    check('with no ladder to say what the cache takes the line is read for its need alone: no room is claimed and no window named', unread.kind === 'memory' && unread.needGib === 38.11 && unread.leftGib === undefined && unread.nextWindow === undefined, JSON.stringify(unread))
  }
  const moved = judged('seat', [QWEN_2B], 48, 'f16:38000')
  const movedLog = join(moved.root, 'llama.log')
  const movedFile = join(moved.home, 'served.json')
  const movedIo = { entry: ENGINE_ENTRY, cwd: moved.cwd, sessionId: 'proof', env: { ...moved.env, HOME: moved.home }, home: moved.home, ramBytes: 48 * GIB, serviceEnv: { ...moved.serviceEnv, HOME: moved.home, FAKE_LLAMA_LOG: movedLog }, servedFile: movedFile, freeMemoryBytes: async () => 44 * GIB, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  const before = rungOf(await rowsOf(moved, 48), QWEN_2B.repo, 32_768)
  const onCpu = await startEngine({ repo: QWEN_2B.repo, window: 32_768, port: await freePort() }, movedIo)
  const after = rungOf(await rowsOf(moved, 48), QWEN_2B.repo, 32_768)
  check("the seat the front took is the seat the road records and the row shows: the 2B's 32k rung reads Metal by the table; the server refuses it there, the front serves on the CPU, the served record says cpu, and the rung reads CPU from then on", before.backend === 'metal' && onCpu.backend === 'cpu' && serve.servedByEngine({ servedFile: movedFile })[0]?.backend === 'cpu' && after.verdict === 'fits' && after.backend === 'cpu', JSON.stringify({ before: before.backend, served: onCpu.backend, record: serve.servedByEngine({ servedFile: movedFile })[0]?.backend, after: [after.verdict, after.backend] }))
  await serve.stopEngine('qwen3.5-2b', { servedFile: movedFile, forgetPort: () => undefined })
}

section("an 8 GB Apple-silicon Mac with one session open (the Air's reading: 1.9 GiB free, then 2.3): /model serves the 2B there, and its row opens at a window that starts now")
{
  const M1_DEVICES = 'MTL0: Apple M1 (5461 MiB, 5460 MiB free)'
  const world = worldWithLlama('engine-air', { env: { FAKE_LLAMA_DEVICES: M1_DEVICES, FAKE_ENGINE_RAM_BYTES: String(8 * GIB) } })
  const servedFile = join(world.home, 'served.json')
  const air = { ...machineOf(8, 'darwin', 'Apple M1'), gpu: serverLlama.llamaGpuOf(`  ${M1_DEVICES}\n`)! }
  const io = { entry: ENGINE_ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile, machine: air, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  const free = (gib: number) => async (): Promise<number> => Math.round(gib * GIB)
  const rowAt = (gib?: number): ReturnType<typeof inventory.readEngineInventory>[number] => inventory.readEngineInventory({ cacheRoot: world.cache, machine: { ...air, ...(gib !== undefined ? { freeBytes: Math.round(gib * GIB) } : {}) }, served: [], env: world.env, home: world.home, lastWindow: () => undefined }).find(row => row.repo === QWEN_2B.repo)!
  const fitOf = (window: number): ReturnType<typeof rowAt>['fit'] => rowAt().ladder.find(rung => rung.window === window)!.fit
  const takes = (window: number): string => fitOf(window).memoryGib.toFixed(1)
  check("on that Mac the 2B sits on Metal. What is set against the 5.3 GiB working set is llama-server's side of it: 2.7 GiB at 32k (weights, cache, compute buffers and the GiB the server keeps free). With the prompt cache's GiB, which is the host's, it takes 3.7 GiB of the machine at 32k, 4.2 at 64k and 5.1 at 128k, and that is what the row shows and the start asks free memory for", rowAt().fit.backend === 'metal' && fitOf(32_768).neededGib.toFixed(1) === '2.7' && fitOf(32_768).availableGib.toFixed(1) === '5.3' && takes(32_768) === '3.7' && takes(65_536) === '4.2' && takes(131_072) === '5.1', JSON.stringify(rowAt().ladder.map(rung => [rung.window, rung.fit.backend, rung.fit.neededGib, rung.fit.memoryGib, rung.fit.verdict])))
  const fourB = inventory.readEngineInventory({ cacheRoot: world.cache, machine: air, served: [], env: world.env, home: world.home, lastWindow: () => undefined }).find(row => row.repo === QWEN_4B.repo)!
  const fourBAt = (window: number): (typeof fourB)['fit'] => fourB.ladder.find(rung => rung.window === window)!.fit
  const keptLines: { engine: Record<string, string[]> } = JSON.parse(readFileSync(join(FIXTURES, '..', '..', 'local-setup', 'fixtures', 'llama-projections.json'), 'utf8'))
  const { llamaProjectionNeeds, parseLlamaProjection } = await import('../../src/models/local-engine/server/projection.ts')
  const serverNeeds = (key: string): number => llamaProjectionNeeds(parseLlamaProjection(keptLines.engine[key]!.join('\n'))!).needBytes / 1024 ** 2
  const front4b = serverServe.admission(QWEN_4B, 32_768, 1, 8 * GIB, air.gpu)
  check(`the 4B at 32k fits that Mac's GPU: llama-server needs ${serverNeeds('qwen3.5-4b.32768.f16.plain')} MiB of the 5,461, the table sets no more than 40 MiB over that against them, and /model and the engine's front both place it on Metal; at 64k the server needs ${serverNeeds('qwen3.5-4b.65536.f16.plain')} and it does not fit`, serverNeeds('qwen3.5-4b.32768.f16.plain') === 4_930 && fourBAt(32_768).verdict === 'fits' && fourBAt(32_768).backend === 'metal' && fourBAt(32_768).neededGib * 1024 - 4_930 >= 0 && fourBAt(32_768).neededGib * 1024 - 4_930 <= 40 && front4b.backend === 'metal' && front4b.line === undefined && fourBAt(65_536).verdict === 'too-big', JSON.stringify({ at32k: fourBAt(32_768), front: [front4b.backend, front4b.line], at64k: fourBAt(65_536).verdict }))
  const tight4b = await startEngine({ repo: QWEN_4B.repo, window: 32_768, port: await freePort() }, { ...io, freeMemoryBytes: free(1.9) }).then(() => undefined, error => error as InstanceType<typeof serve.EngineStartError>)
  check('and with 1.9 GiB free its start is refused by what is free, not by its size: 5.8 GiB of the machine with the prompt cache', tight4b instanceof serve.EngineStartError && tight4b.message === '5.8 GiB needed · 1.9 GiB free' && fourBAt(32_768).memoryGib.toFixed(1) === '5.8', String(tight4b))
  const tight = await startEngine({ repo: QWEN_2B.repo, window: 65_536, port: await freePort() }, { ...io, freeMemoryBytes: free(1.9) }).then(() => undefined, error => error as InstanceType<typeof serve.EngineStartError>)
  check('64k with 1.9 GiB free is refused with both figures: its weights, cache and buffers are 2.2 GiB at once', tight instanceof serve.EngineStartError && tight.message === '4.2 GiB needed · 1.9 GiB free' && readRecord(world.cwd, 'mercury-engine') === null, String(tight))
  check('so the row opens at the largest window that starts now: 32k with 1.9 GiB free, 64k with 2.3, and with no reading of free memory the largest the machine admits', rowAt(1.9).window === 32_768 && rowAt(2.3).window === 65_536 && rowAt().window === 131_072 && rowAt(1.9).ladder.length === rowAt().ladder.length, JSON.stringify([rowAt(1.9).window, rowAt(2.3).window, rowAt().window]))
  check('where no window starts now it opens at the largest the machine holds, as it did before the lane: a row never rests under that for want of free memory', rowAt(1).window === rowAt(1).ladder.filter(rung => rung.fit.verdict === 'fits').at(-1)!.window && rowAt(1).window > 32_768 && rowAt(1).ladder.every(rung => rung.fit.verdict !== 'fits' || rung.fit.tight === true) && rowAt(1).fit.verdict === 'fits', JSON.stringify([rowAt(1).window, rowAt(1).ladder.map(rung => [rung.window, rung.fit.verdict, rung.fit.tight])]))
  const served = await startEngine({ repo: QWEN_2B.repo, window: rowAt(1.9).window, port: await freePort() }, { ...io, freeMemoryBytes: free(1.9) })
  const answers = await status(`http://127.0.0.1:${served.port}/health`)
  const health = await fetch(`http://127.0.0.1:${served.port}/health`).then(r => r.json() as Promise<Record<string, unknown>>, () => ({} as Record<string, unknown>))
  await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: () => undefined })
  check('↵ on that row serves it, on the GPU: the start the Air was refused at every window', answers === 200 && served.window === 32_768 && health.backend === 'metal', JSON.stringify({ answers, window: served.window, backend: health.backend }))
}

if (process.platform !== 'win32') {
  section("no llama-server outlives the front that started it: a stop while llama-server is being asked ends the ask's child, and one a killed front leaves is on the record for the next serve or stop to end")
  const askPidOf = (log: string): number => Number(/^ask pid (\d+)$/m.exec(existsSync(log) ? readFileSync(log, 'utf8') : '')?.[1] ?? 0)
  const frontOf = (world: ReturnType<typeof fakeWorld>, port: number, log: string, fitMs: number): { child: ReturnType<typeof spawn>; lines: string[]; exited: Promise<number | null> } => {
    const child = spawn(process.execPath, [ENGINE_ENTRY, identity.ENGINE_FLAG, 'serve', QWEN_2B.repo, '--context', '32768', '--port', String(port), '--drain-seconds', '0'], { env: { ...world.env, HOME: world.home, FAKE_LLAMA_LOG: log, FAKE_LLAMA_FIT_MS: String(fitMs) }, stdio: ['ignore', 'pipe', 'pipe'] })
    if (child.pid !== undefined) startedFronts.add(child.pid)
    const lines: string[] = []
    const take = (chunk: Buffer): void => void lines.push(...String(chunk).split(/\r?\n/).filter(line => line.trim() !== ''))
    child.stdout!.on('data', take)
    child.stderr!.on('data', take)
    return { child, lines, exited: new Promise(resolve => child.once('exit', code => resolve(code))) }
  }
  const asking = (prefix: string): ReturnType<typeof fakeWorld> => fakeWorld(prefix, { ggufSeeds: [QWEN_2B.gguf], env: { FAKE_LLAMA_BUN: NODE!, ...fakeLlamaEnv(identity.LLAMACPP_RELEASE), FAKE_LLAMA_DEVICES: METAL_DEVICES, FAKE_LLAMA_PROJECTED: 'f16:1746,q8_0:1500', FAKE_ENGINE_RAM_BYTES: String(48 * GIB) } })
  {
    const world = asking('engine-ask-term')
    const log = join(world.root, 'llama.log')
    const front = frontOf(world, await freePort(), log, 4_000)
    await until(async () => askPidOf(log) > 0, 15_000)
    const ask = askPidOf(log)
    front.child.kill('SIGTERM')
    await front.exited
    const gone = await until(async () => !alive(ask), 3_000)
    if (!gone) process.kill(ask, 'SIGKILL')
    check('SIGTERM to the front while it waits for the fit (how /model stops a start on macOS and Linux): the front leaves by its own shutdown and the llama-server it was asking is gone with it', ask > 0 && gone && front.lines.some(line => line.includes('shutting down')), JSON.stringify({ ask, gone, lines: front.lines }))
  }
  {
    const world = asking('engine-ask-kill')
    const log = join(world.root, 'llama.log')
    const port = await freePort()
    const front = frontOf(world, port, log, 4_000)
    await until(async () => askPidOf(log) > 0 && serverServe.readChildPidFile(port) !== undefined, 15_000)
    const ask = askPidOf(log)
    const recorded = serverServe.readChildPidFile(port)?.pid
    front.child.kill('SIGKILL')
    await front.exited
    await sleep(300)
    const left = alive(ask)
    const nextLog = join(world.root, 'llama-next.log')
    const next = frontOf(world, port, nextLog, 0)
    const reaped = await until(async () => !alive(ask), 10_000)
    await until(async () => (await status(`http://127.0.0.1:${port}/health`)) === 200, 15_000)
    next.child.kill('SIGTERM')
    await next.exited
    if (!reaped) process.kill(ask, 'SIGKILL')
    check("a front killed outright (SIGKILL: no handler runs) leaves the llama-server it was asking, and that child's pid is on the port's record: the next serve on the port ends it before it asks anything, and says so", ask > 0 && recorded === ask && left && reaped && next.lines.some(line => line.includes(`stopped a llama-server left behind by an earlier serve on port ${port} (pid ${ask})`)), JSON.stringify({ ask, recorded, left, reaped, lines: next.lines.slice(0, 4) }))
  }
  {
    const world = asking('engine-two-starts')
    const port = await freePort()
    const firstLog = join(world.root, 'llama-first.log')
    const secondLog = join(world.root, 'llama-second.log')
    const first = frontOf(world, port, firstLog, 8_000)
    await until(async () => askPidOf(firstLog) > 0, 15_000)
    const ask = askPidOf(firstLog)
    const whileAsking = await status(`http://127.0.0.1:${port}/health`)
    const second = frontOf(world, port, secondLog, 0)
    const secondExit = await second.exited
    const askLives = alive(ask)
    await until(async () => (await status(`http://127.0.0.1:${port}/health`)) === 200, 30_000)
    const serving = serverServe.readChildPidFile(port)?.pid ?? 0
    first.child.kill('SIGKILL')
    await first.exited
    await sleep(300)
    const left = serving > 0 && alive(serving)
    const third = frontOf(world, port, join(world.root, 'llama-third.log'), 0)
    const reaped = await until(async () => !alive(serving), 10_000)
    await until(async () => (await status(`http://127.0.0.1:${port}/health`)) === 200, 15_000)
    third.child.kill('SIGTERM')
    await third.exited
    if (!reaped && serving > 0) process.kill(serving, 'SIGKILL')
    for (const row of spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n')) if (row.includes(world.root)) process.kill(Number(row.trim().split(' ')[0]), 'SIGKILL')
    check("the port is the front's lock: a front holds it from before it asks llama-server anything, so a second start on that port inside the first one's ask is refused at once (cannot listen, AddressInUse), asks nothing, ends no llama-server and says nothing of one left behind; the first serves, its child on the port's record, and when that front is killed outright the next serve on the port ends the child", whileAsking === 503 && secondExit === 1 && second.lines.at(-1) === `${SPEAKER}: cannot listen on 127.0.0.1:${port} (AddressInUse)` && !second.lines.some(line => line.includes('left behind')) && askPidOf(secondLog) === 0 && askLives && serving > 0 && serving !== ask && left && reaped && third.lines.some(line => line.includes(`stopped a llama-server left behind by an earlier serve on port ${port} (pid ${serving})`)), JSON.stringify({ whileAsking, secondExit, second: second.lines, askLives, serving, left, reaped, third: third.lines.slice(0, 3) }))
  }
  {
    const world = worldWithLlama('engine-stop-reaps', { env: { FAKE_ENGINE_RAM_BYTES: String(16 * GIB) } })
    const servedFile = join(world.home, 'served.json')
    const io = { entry: ENGINE_ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile, machine: MACHINE_16, freeMemoryBytes: async () => 12 * GIB, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
    const served = await startEngine({ repo: QWEN_2B.repo, window: 32_768, port: await freePort() }, io)
    const childPid = serverServe.readChildPidFile(served.port)?.pid ?? 0
    const root = `http://127.0.0.1:${served.port}`
    const whileLive = serve.engineServiceOf(root, { servedFile })
    process.kill(served.pid, 'SIGKILL')
    await until(async () => !alive(served.pid), 3_000)
    const left = alive(childPid)
    const onceDead = serve.engineServiceOf(root, { servedFile })
    check("a record whose process has ended names no service of Mercury's: asked whose server answers at that address, the engine says its own only while its service lives (the record a closed window leaves behind is passed over, whatever listens on that port next)", whileLive?.name === 'mercury-engine' && whileLive.cwd === world.cwd && onceDead === undefined && serve.readServedRecord({ servedFile })?.port === served.port, JSON.stringify({ whileLive, onceDead }))
    const stopped = await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: () => undefined })
    const reaped = await until(async () => !alive(childPid), 3_000)
    if (!reaped) process.kill(childPid, 'SIGKILL')
    check('and a stop of a model whose front was killed ends the llama-server on its record too, and says so', childPid > 0 && left && reaped && stopped.warnings.some(line => line.includes(`stopped a llama-server left behind by an earlier serve on port ${served.port} (pid ${childPid})`)) && !existsSync(identity.engineChildPidFile(served.port)), JSON.stringify({ childPid, left, reaped, warnings: stopped.warnings }))
  }
}

section("a 15.9 GiB machine with no GPU seat and another program holding its memory (Windows' reading: the 2B's row opened at 256k and ↵ said 7.2 GiB needed · 1.6 GiB free): the row opens at a window that starts, and a refusal names the largest that does")
{
  const world = worldWithLlama('engine-busy-box', { env: { FAKE_ENGINE_RAM_BYTES: String(Math.round(15.9 * GIB)) } })
  const box = machineOf(15.9, 'win32', 'Intel Core i7')
  const io = { entry: ENGINE_ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile: join(world.home, 'served.json'), machine: box, rememberPort: () => undefined, rememberWindow: () => undefined, forgetPort: () => undefined }
  const rowAt = (gib: number): ReturnType<typeof inventory.readEngineInventory>[number] => inventory.readEngineInventory({ cacheRoot: world.cache, machine: { ...box, freeBytes: Math.round(gib * GIB) }, served: [], env: world.env, home: world.home, lastWindow: () => undefined }).find(row => row.repo === QWEN_2B.repo)!
  const refusedAt = async (window: number, gib: number): Promise<InstanceType<typeof serve.EngineStartError>> => startEngine({ repo: QWEN_2B.repo, window, port: await freePort() }, { ...io, freeMemoryBytes: async () => Math.round(gib * GIB) }).then(() => { throw new Error(`${window} started with ${gib} GiB free`) }, error => error as InstanceType<typeof serve.EngineStartError>)
  const asWindows = await refusedAt(262_144, 1.6)
  check("with 1.6 or 2.5 GiB free no window starts (32k needs 4.6 GiB): the row opens at 256k, the largest the machine holds, as it did before the lane, and not at 32k; ↵ there is refused with Windows' own figures and names no window, there being none", rowAt(1.6).window === 262_144 && rowAt(2.5).window === 262_144 && asWindows.message === '7.2 GiB needed · 1.6 GiB free' && asWindows.tight?.window === undefined, JSON.stringify({ opens: [rowAt(1.6).window, rowAt(2.5).window], said: asWindows.message, tight: asWindows.tight }))
  const withThree = await refusedAt(262_144, 3)
  const adjacent = await refusedAt(131_072, 3)
  check('with 3.0 GiB free the row opens at 64k, the largest that starts; a start asked at 256k or at 128k is refused and names 64k, by the very rule that refused it', rowAt(3).window === 65_536 && withThree.tight?.window === 65_536 && withThree.message === '7.2 GiB needed · 3.0 GiB free' && adjacent.tight?.window === 65_536, JSON.stringify({ opens: rowAt(3).window, at256k: withThree.tight, at128k: adjacent.tight }))
  check("the feed's line names it too", facts.FEED.tight(withThree.tight!.needBytes, withThree.tight!.freeBytes, [], withThree.tight!.window) === "▲ Mercury's engine needs 7.2 GiB · 3.0 GiB free · 64k starts with what is free" && facts.FEED.tight(asWindows.tight!.needBytes, asWindows.tight!.freeBytes, []) === "▲ Mercury's engine needs 7.2 GiB · 1.6 GiB free", facts.FEED.tight(withThree.tight!.needBytes, withThree.tight!.freeBytes, [], withThree.tight!.window))
  const served = await startEngine({ repo: QWEN_2B.repo, window: withThree.tight!.window!, port: await freePort() }, { ...io, freeMemoryBytes: async () => 3 * GIB })
  const answers = await status(`http://127.0.0.1:${served.port}/health`)
  await serve.stopEngine('qwen3.5-2b', { servedFile: io.servedFile, forgetPort: () => undefined })
  check('and the window it named does start with that much free', answers === 200 && served.window === 65_536, JSON.stringify({ answers, window: served.window }))
}

section('what the road remembers: a stopped model opens at the window it was last served at, and a start whose port is taken moves to the next free one')
{
  const world = worldWithLlama('engine-remembers', { env: { FAKE_ENGINE_RAM_BYTES: String(16 * GIB) } })
  const servedFile = join(world.home, 'served.json')
  const io = { entry: ENGINE_ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile, machine: MACHINE_16, freeMemoryBytes: async () => 12 * GIB }
  const rowOf = (): ReturnType<typeof inventory.readEngineInventory>[number] => inventory.readEngineInventory({ cacheRoot: world.cache, machine: MACHINE_16, served: serve.servedByEngine({ servedFile }), env: world.env, home: world.home }).find(row => row.repo === QWEN_2B.repo)!
  const fresh = rowOf()
  const holder = createNetServer()
  const taken = await new Promise<number>(resolve => holder.listen(0, '127.0.0.1', () => resolve((holder.address() as { port: number }).port)))
  const picks: Array<{ port: number; busy?: { port: number } }> = []
  const served = await startEngine({ repo: QWEN_2B.repo, window: 65_536, port: taken }, { ...io, onPort: pick => picks.push(pick) })
  const answers = await status(`http://127.0.0.1:${served.port}/health`)
  holder.close()
  check('a start whose port another program holds takes the next free port, says which was taken, and serves there', served.port > taken && served.port < taken + 50 && picks.length === 1 && picks[0]!.port === served.port && picks[0]!.busy?.port === taken && answers === 200 && JSON.stringify(await serve.pickEnginePort(8080, async port => port >= 8083)) === '{"port":8083,"busy":{"port":8080}}' && JSON.stringify(await serve.pickEnginePort(8080, async () => true)) === '{"port":8080}', JSON.stringify({ taken, served: served.port, picks }))
  const whileServed = rowOf()
  await serve.stopEngine('qwen3.5-2b', { servedFile })
  const stopped = rowOf()
  const wanted = await freePort()
  const outbidPicks: number[] = []
  let outbidder: ReturnType<typeof createNetServer> | undefined
  const afterOutbid = await startEngine({ repo: QWEN_2B.repo, window: 65_536, port: wanted }, { ...io, onPort: pick => { outbidPicks.push(pick.port); outbidder ??= createNetServer().listen(pick.port, '127.0.0.1') } }).then(served => served, error => error as Error)
  const outbidAnswers = afterOutbid instanceof Error ? 0 : await status(`http://127.0.0.1:${afterOutbid.port}/health`)
  outbidder?.close()
  check('a port another program binds after the engine found it free and before the engine bound it: the start moves to the next free port and serves there', !(afterOutbid instanceof Error) && outbidPicks.length === 2 && outbidPicks[0] === wanted && afterOutbid.port === outbidPicks[1] && afterOutbid.port > wanted && outbidAnswers === 200, afterOutbid instanceof Error ? afterOutbid.message : JSON.stringify({ wanted, outbidPicks, port: afterOutbid.port, outbidAnswers }))
  if (!(afterOutbid instanceof Error)) await serve.stopEngine('qwen3.5-2b', { servedFile })
  check('before any start the 2B opens at the largest window that fits (256k); served at 64k it reads serving at 64k; stopped, its row is on disk again and opens at 64k, the window it was last served at', fresh.state === 'on-disk' && fresh.window === 262_144 && whileServed.state === 'serving' && whileServed.window === 65_536 && stopped.state === 'on-disk' && stopped.window === 65_536 && serve.servedByEngine({ servedFile }).length === 0, JSON.stringify({ fresh: [fresh.state, fresh.window], whileServed: [whileServed.state, whileServed.window], stopped: [stopped.state, stopped.window] }))
  const offLadder = inventory.readEngineInventory({ cacheRoot: world.cache, machine: MACHINE_16, served: [], env: world.env, home: world.home, lastWindow: () => 50_000 }).find(row => row.repo === QWEN_2B.repo)!
  check('a remembered window that is no rung of the ladder is passed over for the largest that fits', offLadder.window === 262_144, String(offLadder.window))
}

console.log(`\n${failures === 0 ? 'GREEN' : `RED (${failures})`}: Mercury's engine — verbs, surfaces, pull, install, the road`)
process.exit(failures === 0 ? 0 : 1)
