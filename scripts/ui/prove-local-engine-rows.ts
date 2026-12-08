#!/usr/bin/env bun
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { GIB, machineOf, seedGgufCache } from '../local-engine/fixtures/world.ts'
import { RETIRED_ENGINE_SPELLINGS } from '../identity/forbidden-retired-engine.ts'

const home = pinScratchHome('local-engine-rows')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const SOMEONE = join(home, 'someone')
const HUB = join(SOMEONE, '.cache', 'huggingface', 'hub')
mkdirSync(HUB, { recursive: true })

let failures = 0
let checks = 0
const WHERE = "the rows are enginePickerRows and localHeadingWithEngine in src/screen/local-engine/engineRows.ts, their facts enginePickerFactsOf in src/commands/model/engine/facts.ts, the keys engineKeys in src/screen/model-picker/keys.ts, and the picker's placing withEngineRows in src/commands/model/picker/MercuryModelPicker.tsx"
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}

const React = await import('react')
const h = React.createElement
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { Box } = await import('../../src/screen/themedRenderer.ts')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { MercuryModelPicker } = await import('../../src/commands/model/picker/MercuryModelPicker.tsx')
const { ANTHROPIC_MODEL_GROUP } = await import('../../src/models/catalogue/modelOptions.ts')
const { LOCAL_MODEL_GROUP } = await import('../../src/models/roads/local/localCatalogue.ts')
const facts = await import('../../src/commands/model/engine/facts.ts')
const rows = await import('../../src/commands/model/picker/rows.ts')
const models = await import('../../src/models/local-engine/server/models.ts')
const discovery = await import('../../src/models/roads/local/localDiscovery.ts')
type EngineAct = import('../../src/screen/local-engine/engineRows.ts').EngineAct
type EngineFacts = Awaited<ReturnType<typeof facts.readEngineFacts>>
type Served = EngineFacts['served'][number]
type EngineMachine = import('../../src/models/local-engine/fit.ts').EngineMachine

const QWEN_2B = models.QWEN_2B_GGUF
const QWEN_4B = models.engineCheckpointOf('qwen3.5-4b')!
const LIGHTNING = models.engineCheckpointOf('nemotron-lightning')!
seedGgufCache(HUB, [QWEN_2B.gguf])
const RUNTIME = join(SOMEONE, '.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin')
const LLAMA_FOUND = { found: true, binary: join(RUNTIME, 'llama-server'), pinned: true, build: '13024', commit: '2ed8d09', runtime: RUNTIME, release: { build: 'b13024', commit: '2ed8d0971bdc7b488dd58d21fd6ce1a0dc2b5737' }, words: 'llama.cpp b13024' } as const
const LLAMA_ABSENT = { found: false, runtime: RUNTIME, release: LLAMA_FOUND.release, words: 'llama.cpp' } as const
const ENTRY = '/dist/local-engine.mjs'

async function factsFor(next: { ramGib?: number; machine?: EngineMachine; platform?: NodeJS.Platform; arch?: string; card?: { driver: string; computeCap: number }; glibc?: string; llama?: typeof LLAMA_FOUND | (typeof LLAMA_ABSENT & { refused?: string; refusals?: { binary: string; words: string; old: boolean }[] }); served?: Served[]; acts?: Parameters<typeof facts.readEngineFacts>[1]; discovered?: Parameters<typeof facts.readEngineFacts>[0] extends infer Io ? Io extends { localModels?: () => infer R } ? R : never : never } = {}): Promise<EngineFacts> {
  const platform = next.platform ?? 'darwin'
  return facts.readEngineFacts(
    {
      platform,
      arch: next.arch ?? 'arm64',
      engine: { entry: ENTRY, llamacpp: next.llama ?? LLAMA_FOUND },
      machine: next.machine ?? machineOf(next.ramGib ?? 16, platform),
      served: next.served ?? [],
      servedFile: join(home, 'nothing-served.json'),
      localModels: () => next.discovered ?? [],
      diskFreeBytes: () => 412 * 1e9,
      drivers: async () => (next.card !== undefined ? { nvidia: next.card } : {}),
      glibc: async () => next.glibc ?? '2.39',
      home: SOMEONE,
      cacheRoot: HUB,
    },
    next.acts ?? {},
  )
}

const CLOUD = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', tag: '', ctx: '1M ctx', group: ANTHROPIC_MODEL_GROUP },
  { id: 'claude-sonnet-5', name: 'Sonnet 5', tag: '', ctx: '1M ctx', group: ANTHROPIC_MODEL_GROUP },
]
const GGUF_SERVED = { id: 'local/proof-gguf', name: 'Proof GGUF', tag: '', ctx: '32k ctx', group: LOCAL_MODEL_GROUP }
const NO_SERVER = { name: 'LOCAL MODELS', doors: [], reason: 'no local server answered' }
const ONE_SERVER = { name: 'LOCAL MODELS', doors: [{ door: 'llama.cpp b13024' }] }

type Run = { m: Mounted; acts: EngineAct[]; selected: string[] }
const shell = (element: unknown, columns: number, rowsCount: number): unknown =>
  h(AppStateProvider as never, {} as never, h(ThemeProvider as never, {} as never, h(KeybindingSetup as never, null as never, h(Box, { flexDirection: 'column', width: columns, height: rowsCount, justifyContent: 'center' }, element as never))))

const pickerOf = (engine: import('../../src/screen/local-engine/engineRows.ts').EnginePickerFacts | undefined, current: string, run: Pick<Run, 'acts' | 'selected'>, local = false): unknown =>
  h(MercuryModelPicker as never, {
    models: [...CLOUD, ...(local ? [GGUF_SERVED] : [])],
    current,
    ctxPct: 4,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effort: 'high',
    headings: { [ANTHROPIC_MODEL_GROUP]: { name: 'ANTHROPIC', doors: [{ door: 'Claude Max login', active: true }] }, [LOCAL_MODEL_GROUP]: local ? ONE_SERVER : NO_SERVER },
    topGroup: ANTHROPIC_MODEL_GROUP,
    ...(engine !== undefined ? { engine } : {}),
    onEngine: (act: EngineAct) => {
      run.acts.push(act)
    },
    onSelect: (id: string) => {
      run.selected.push(id)
    },
    onClose: () => undefined,
  } as never)

async function open(engineFacts: EngineFacts | undefined, current: string, opts: { local?: boolean; columns?: number; rows?: number } = {}): Promise<Run> {
  const acts: EngineAct[] = []
  const selected: string[] = []
  const columns = opts.columns ?? 140
  const rowsCount = opts.rows ?? 44
  const picker = pickerOf(engineFacts !== undefined ? facts.enginePickerFactsOf(engineFacts) : undefined, current, { acts, selected }, opts.local === true)
  const m = await mountOffscreen(shell(picker, columns, rowsCount), columns, rowsCount)
  await waitFor(() => m.screen().includes('Mercury · model'), 8000)
  await settle(250)
  return { m, acts, selected }
}
const body = (m: Mounted): string[] => m.lines().map(line => line.replace(/\s+$/, ''))
const flat = (m: Mounted): string => body(m).map(line => line.replace(/^\s*│\s?/, '').replace(/\s*│$/, '').trim()).filter(line => line !== '').join('\n')
const cursorLine = (m: Mounted): string => body(m).find(line => /│\s*❯ /.test(line)) ?? ''
const footer = (m: Mounted): string => body(m).findLast(line => line.includes('↑↓ select') || line.includes('esc ')) ?? ''
async function walkTo(m: Mounted, words: string): Promise<boolean> {
  for (let step = 0; step < 30; step++) {
    if (cursorLine(m).includes(words)) return true
    m.push(KEY.down)
    await settle(60)
  }
  return cursorLine(m).includes(words)
}
const lineWith = (m: Mounted, words: string): string => body(m).find(line => line.includes(words)) ?? ''
const packed = (text: string): string => text.replace(/\s+/g, '')
const says = (m: Mounted, words: string): boolean => packed(flat(m)).includes(packed(words))

section("§1 nothing served, llama.cpp found, 16 GiB: the engine's checkpoints are rows of LOCAL MODELS, no group and no screen of their own")
{
  const read = await factsFor()
  const run = await open(read, 'claude-opus-5-5')
  const screen = flat(run.m)
  const headings = body(run.m).filter(line => /│ [▸▾] [A-Z]/.test(line)).map(line => line.replace(/^\s*│ [▸▾] /, '').replace(/\s*│$/, ''))
  check('the picker has the groups it had: ANTHROPIC and LOCAL MODELS, and no other heading', headings.length === 2 && headings[0]!.startsWith('ANTHROPIC') && headings[1]!.startsWith('LOCAL MODELS'), JSON.stringify(headings))
  check("the LOCAL MODELS heading says nothing serves and where a server is set up, in the words the picker's own line used", headings[1] === 'LOCAL MODELS · no local server · /localsetup sets one up', headings[1])
  check('the 4B stands first with what it downloads, the 2B after it as on disk; the unqualified 30B is not offered while it is not on disk', screen.indexOf('Qwen3.5 4B') > 0 && screen.indexOf('Qwen3.5 4B') < screen.indexOf('Qwen3.5 2B') && /Qwen3\.5 4B\s+local\/qwen3\.5-4b\s+↓ 2\.7 GB\s+128k ctx\s+9\.6 GiB/.test(lineWith(run.m, 'Qwen3.5 4B')) && /Qwen3\.5 2B\s+local\/qwen3\.5-2b\s+on disk\s+256k ctx\s+7\.2 GiB/.test(lineWith(run.m, 'Qwen3.5 2B')) && !screen.includes('Nemotron'), `${lineWith(run.m, 'Qwen3.5 4B')}\n${lineWith(run.m, 'Qwen3.5 2B')}`)
  check('no install row while llama.cpp is found', !screen.includes('install llama.cpp'))
  check('the cursor opens on the session model, a cloud row', cursorLine(run.m).includes('Opus 5.5'), cursorLine(run.m))
  check('the 4B is reached with ↓', await walkTo(run.m, 'Qwen3.5 4B'), cursorLine(run.m))
  const card = flat(run.m)
  check('its card: the window strip with the chosen window marked, the memory in parts, who serves it, the GGUF it loads, where the pull goes, and the two commands that will run', card.includes('window    32k 64k [128k] 256k · ←→ changes it') && card.includes('memory    weights 2.6 + cache 4 + prompt cache 1 + runtime 2 GiB') && card.includes("engine    served by Mercury's engine on this machine · CPU") && card.includes('weights   unsloth/Qwen3.5-4B-GGUF · Qwen3.5-4B-Q4_K_M.gguf (Q4_K_M)') && card.includes('pull      into ~/.cache/huggingface/hub · 412 GB free on this disk') && card.includes('will run  mercury --local-engine pull unsloth/Qwen3.5-4B-GGUF') && says(run.m, 'mercury --local-engine serve unsloth/Qwen3.5-4B-GGUF --name qwen3.5-4b --context 131072 --prompt-cache-gib 1 --port 8080'), card)
  check('the footer says what ↵ does there, and that ←→ change the window', footer(run.m).includes('↵ pull, serve and switch') && footer(run.m).includes('←→ window'), footer(run.m))
  run.m.push(KEY.left)
  await settle(120)
  check('← steps the window down: the strip marks 64k, the row and the serve line follow', flat(run.m).includes('window    32k [64k] 128k 256k · ←→ changes it') && says(run.m, '--name qwen3.5-4b --context 65536 --prompt-cache-gib 1') && lineWith(run.m, 'Qwen3.5 4B').includes('64k ctx'), flat(run.m))
  run.m.push(KEY.right)
  run.m.push(KEY.right)
  await settle(150)
  check('→ twice reaches the window this machine cannot hold: the row says does not fit, what it needs and the window that fits, and ↵ serves nothing', lineWith(run.m, 'Qwen3.5 4B').includes('does not fit') && flat(run.m).includes('256k needs 13.6 GiB, 11.2 GiB usable · ← 128k fits') && !footer(run.m).includes('↵ pull'), `${lineWith(run.m, 'Qwen3.5 4B')}\n${footer(run.m)}`)
  run.m.push(KEY.enter)
  await settle(100)
  check('↵ on a window that does not fit emits nothing', run.acts.length === 0 && run.selected.length === 0, JSON.stringify(run.acts))
  run.m.push(KEY.left)
  await settle(100)
  run.m.push(KEY.enter)
  await settle(100)
  check('↵ at 128k asks the road to serve that checkpoint at that window, and selects no model by itself', run.acts.length === 1 && run.acts[0]!.kind === 'serve' && run.acts[0]!.row.repo === QWEN_4B.repo && run.acts[0]!.window === 131_072 && run.selected.length === 0, JSON.stringify(run.acts.map(act => [act.kind, 'window' in act ? act.window : null])))
  check('the 2B is reached with ↓: on disk, so ↵ serves without a pull and no pull line stands on its card', (await walkTo(run.m, 'Qwen3.5 2B')) && footer(run.m).includes('↵ serve and switch') && !flat(run.m).includes('pull      into') && says(run.m, 'will run  mercury --local-engine serve unsloth/Qwen3.5-2B-GGUF --name qwen3.5-2b --context 262144'), flat(run.m))
  check('nothing on this screen holds a retired spelling', !RETIRED_ENGINE_SPELLINGS.some(word => body(run.m).join('\n').toLowerCase().includes(word.toLowerCase())))
  run.m.unmount()
}

section('§1b a search typed, then Tab back to the rows: ←→ change the window there too, as the footer says')
{
  const run = await open(await factsFor(), 'claude-opus-5-5')
  for (const ch of 'qwen3.5-4b') run.m.push(ch)
  await settle(150)
  run.m.push(KEY.tab)
  await settle(120)
  check('the search finds the 4B, Tab puts the cursor on its row, and the footer offers ←→ for the window', cursorLine(run.m).includes('Qwen3.5 4B') && footer(run.m).includes('←→ window') && flat(run.m).includes('window    32k 64k [128k] 256k · ←→ changes it'), `${cursorLine(run.m)} · ${footer(run.m)}`)
  run.m.push(KEY.left)
  await settle(120)
  check('← steps that window down: the strip marks 64k and the serve line follows', flat(run.m).includes('window    32k [64k] 128k 256k · ←→ changes it') && says(run.m, '--name qwen3.5-4b --context 65536 --prompt-cache-gib 1'), `${lineWith(run.m, 'window')} — engineKeys in src/screen/model-picker/keys.ts steps the window only while no search is typed`)
  run.m.unmount()
}

section('§2 a server already answers on the local road: its rows and the engine\'s rows share the one group, and its heading names the server')
{
  const run = await open(await factsFor(), 'claude-opus-5-5', { local: true })
  const lines = body(run.m)
  const headingAt = lines.findIndex(line => line.includes('LOCAL MODELS ·'))
  const servedAt = lines.findIndex(line => line.includes('Proof GGUF'))
  const engineAt = lines.findIndex(line => line.includes('Qwen3.5 4B'))
  check('the heading names the server and counts the one live row; the discovered row stands first, the engine\'s rows after it', lines[headingAt]!.includes('LOCAL MODELS · llama.cpp b13024 · 1 live') && headingAt < servedAt && servedAt < engineAt, lines.slice(headingAt, engineAt + 1).join('\n'))
  run.m.unmount()
}

section('§3 pulling, starting, refused: the row says where the act stands')
{
  const total = QWEN_4B.downloadBytes
  const pulling = await open(await factsFor({ acts: { [QWEN_4B.repo]: facts.pullActOf(Math.ceil(total * 0.41), total, { bytesPerSecond: 2_100_000, secondsLeft: (total * 0.59) / 2_100_000 }) } }), 'claude-opus-5-5')
  await walkTo(pulling.m, 'Qwen3.5 4B')
  check('a pull shows its percent on the row, a bar on the card, and s stops it', lineWith(pulling.m, 'Qwen3.5 4B').includes('pulling 41%') && flat(pulling.m).includes('then serves at 128k and switches') && footer(pulling.m).includes('s stops, the download resumes next time'), flat(pulling.m))
  check('under the bar the card says what is on disk of the total, the rate and the time left, as 1.1.4 said them', flat(pulling.m).includes('1.1 GB of 2.7 GB · 2 MB/s · about 13 min'), flat(pulling.m))
  const nearly = await open(await factsFor({ acts: { [QWEN_4B.repo]: facts.pullActOf(total - 100_000_000, total, { bytesPerSecond: 2_100_000, secondsLeft: 48 }) } }), 'claude-opus-5-5')
  await walkTo(nearly.m, 'Qwen3.5 4B')
  check('under ninety seconds it says under 2 min', flat(nearly.m).includes('2.6 GB of 2.7 GB · 2 MB/s · under 2 min'), flat(nearly.m))
  nearly.m.unmount()
  const first = await open(await factsFor({ acts: { [QWEN_4B.repo]: facts.pullActOf(0, total) } }), 'claude-opus-5-5')
  await walkTo(first.m, 'Qwen3.5 4B')
  check('before a rate is known it says the bytes alone, and no rate or time is made up', flat(first.m).includes('0.0 GB of 2.7 GB') && !flat(first.m).includes('MB/s') && !flat(first.m).includes(' min'), flat(first.m))
  first.m.unmount()
  pulling.m.push('s')
  await settle(100)
  check('s on a pull asks the road to stop it', pulling.acts.length === 1 && pulling.acts[0]!.kind === 'stop' && pulling.acts[0]!.row.repo === QWEN_4B.repo, JSON.stringify(pulling.acts.map(act => act.kind)))
  pulling.m.unmount()
  const starting = await open(await factsFor({ acts: { [QWEN_2B.repo]: { kind: 'starting', name: 'qwen3.5-2b', port: 8080, seconds: 3 } } }), 'claude-opus-5-5')
  await walkTo(starting.m, 'Qwen3.5 2B')
  check('a start shows starting and the one command that runs', lineWith(starting.m, 'Qwen3.5 2B').includes('starting') && flat(starting.m).includes('◐ mercury --local-engine serve unsloth/Qwen3.5-2B-GGUF') && footer(starting.m).includes('esc closes, it keeps starting'), flat(starting.m))
  starting.m.unmount()
  const refusal = { kind: 'memory' as const, line: 'qwen3_5: one stream at a 262144-token window takes 8.00 GiB, more than the 5.65 GiB left under the load limit; lower --context', needGib: 8, leftGib: 5.65, window: 262_144, nextWindow: 131_072, cacheGibAt: 4 }
  const refused = await open(await factsFor({ acts: { [QWEN_4B.repo]: { kind: 'refused', window: 262_144, refusal } } }), 'claude-opus-5-5')
  await walkTo(refused.m, 'Qwen3.5 4B')
  check("a refusal shows the engine's own line, moves the strip to the window that fits what is left, and ↵ serves there", lineWith(refused.m, 'Qwen3.5 4B').includes('refused') && flat(refused.m).includes('refused   qwen3_5: one stream at a 262144-token window takes 8.00 GiB') && flat(refused.m).includes('[128k] 256k · 128k takes 4.0 GiB of cache · 5.65 GiB left') && footer(refused.m).includes('↵ serve at 128k and switch'), flat(refused.m))
  refused.m.unmount()
  const tight = await open(await factsFor({ acts: { [QWEN_2B.repo]: { kind: 'tight', window: 32_768, needBytes: 4.6 * GIB, freeBytes: 1 * GIB, offers: ['ollama stop frees its model'] } } }), 'claude-opus-5-5')
  await walkTo(tight.m, 'Qwen3.5 2B')
  check('too little free memory is a refusal in bytes, with what would free some', flat(tight.m).includes('refused   4.6 GiB needed · 1.0 GiB free on this Mac · ollama stop frees its model'), flat(tight.m))
  tight.m.unmount()
  const named = await open(await factsFor({ platform: 'win32', arch: 'x64', acts: { [QWEN_2B.repo]: { kind: 'tight', window: 262_144, needBytes: 7.2 * GIB, freeBytes: 3 * GIB, offers: [], holds: 65_536 } } }), 'claude-opus-5-5')
  await walkTo(named.m, 'Qwen3.5 2B')
  check('where a smaller window starts with what is free the refusal names it, the row stands on it, and ↵ serves there', flat(named.m).includes('refused   7.2 GiB needed · 3.0 GiB free on this machine · 64k starts with what is free') && flat(named.m).includes('32k [64k] 128k 256k') && footer(named.m).includes('↵ serve at 64k and switch'), flat(named.m))
  named.m.unmount()
  const none = await open(await factsFor({ platform: 'win32', arch: 'x64', acts: { [QWEN_2B.repo]: { kind: 'tight', window: 32_768, needBytes: 4.6 * GIB, freeBytes: 1.6 * GIB, offers: [] } } }), 'claude-opus-5-5')
  await walkTo(none.m, 'Qwen3.5 2B')
  check('where no window starts with what is free it names none', flat(none.m).includes('refused   4.6 GiB needed · 1.6 GiB free on this machine') && !flat(none.m).includes('starts with what is free') && footer(none.m).includes('↵ serve at 32k and switch'), flat(none.m))
  none.m.unmount()
}

section('§3b an 8 GB Mac with 1.1 GiB free: a window whose start would be refused for free memory says so before its pull, and the row still offers it')
{
  const MIB = 1024 ** 2
  const air: EngineMachine = { ...machineOf(8, 'darwin', 'Apple M1'), gpu: { backend: 'metal', name: 'Apple M1', totalBytes: 5461 * MIB, usableBytes: 5461 * MIB, freeBytes: 5460 * MIB }, freeBytes: Math.round(1.1 * GIB) }
  const short = await open(await factsFor({ machine: air }), 'claude-opus-5-5')
  await walkTo(short.m, 'more · ↵ unfolds the rest')
  short.m.push(KEY.enter)
  await settle(150)
  check('the 4B is reached with ↓ once the fold under the 2B is unfolded', await walkTo(short.m, 'Qwen3.5 4B'), cursorLine(short.m))
  check('its row still offers the 32k window that fits Metal: ↓ 2.7 GB, 5.8 GiB', /Qwen3\.5 4B\s+local\/qwen3\.5-4b\s+↓ 2\.7 GB\s+32k ctx\s+5\.8 GiB/.test(lineWith(short.m, 'Qwen3.5 4B')), lineWith(short.m, 'Qwen3.5 4B'))
  check('its card says, before the pull, what the start needs and what is free, in the words of the refusal', says(short.m, 'now 5.8 GiB needed · 1.1 GiB free on this Mac · the start is refused until that much is free'), flat(short.m))
  check('↵ still pulls, serves and switches', footer(short.m).includes('↵ pull, serve and switch'), footer(short.m))
  short.m.unmount()
  const roomy = await open(await factsFor({ machine: { ...air, freeBytes: 6 * GIB } }), 'claude-opus-5-5')
  await walkTo(roomy.m, 'more · ↵ unfolds the rest')
  roomy.m.push(KEY.enter)
  await settle(150)
  check('with enough free, the 4B is reached the same way', await walkTo(roomy.m, 'Qwen3.5 4B'), cursorLine(roomy.m))
  check('with enough free, the card says nothing of free memory', !says(roomy.m, 'free on this Mac'), flat(roomy.m))
  roomy.m.unmount()
}

section("§4 serving: the engine's own row is the served model; a second, discovered row for the same server is not listed")
{
  const served: Served = { repo: QWEN_2B.repo, name: 'qwen3.5-2b', port: 8123, window: 65_536, pid: 4242, startedAt: '2026-12-06T10:00:00.000Z', promptCacheGib: 1 }
  const discovered = [{ id: 'qwen3.5-2b', server: 'mercury' as const, baseUrl: 'http://127.0.0.1:8123/v1', contextWindow: { tokens: 65_536, source: 'served' as const } }]
  const read = await factsFor({ served: [served], discovered })
  check("the engine's own port is the one its discovered record is hidden for", read.ownPorts.join(',') === '8123', read.ownPorts.join(','))
  const own = { id: 'local/qwen3.5-2b', group: LOCAL_MODEL_GROUP }
  await discovery.refreshLocalDiscovery({ force: true })
  check('with nothing discovered a local id is never taken for an engine row', !rows.listedAsEngineRow(own, read.ownPorts))
  const answering = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url === '/health' ? { status: 'ok', model: 'qwen3.5-2b', version: '1.1.4', backend: 'cpu', served_by: 'mercury-llamacpp' } : { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 65_536 }] }))
  })
  await new Promise<void>(resolve => answering.listen(0, '127.0.0.1', resolve))
  const answeringPort = (answering.address() as AddressInfo).port
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=http://127.0.0.1:${answeringPort}`
  await discovery.refreshLocalDiscovery({ force: true })
  check("once discovery lists the engine's server, its discovered row is taken for the engine's own row on that port and on no other", rows.listedAsEngineRow(own, [answeringPort]) && !rows.listedAsEngineRow(own, [answeringPort + 1]) && !rows.listedAsEngineRow({ id: 'local/qwen3.5-2b', group: ANTHROPIC_MODEL_GROUP }, [answeringPort]), JSON.stringify(discovery.cachedLocalModels().map(model => [model.id, model.server, model.baseUrl])))
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  answering.close()
  await discovery.refreshLocalDiscovery({ force: true })
  const run = await open(read, 'local/qwen3.5-2b')
  check('the session opens on the served row, marked current, listed once', cursorLine(run.m).includes('Qwen3.5 2B') && cursorLine(run.m).includes('current') && body(run.m).filter(line => line.includes('local/qwen3.5-2b')).length === 1, cursorLine(run.m))
  const card = flat(run.m)
  check('its card: where it serves, the strip that restarts it, the service with llama.cpp\'s build and the prompt cache, who serves it and the GGUF', card.includes('serving   on 127.0.0.1:8123') && card.includes('window    32k [64k] 128k 256k · ←→ restarts it at another window') && card.includes("service   Mercury's engine · llama.cpp b13024 · started by Mercury · prompt cache 1 GiB") && card.includes("engine    served by Mercury's engine on this machine · CPU") && card.includes('weights   unsloth/Qwen3.5-2B-GGUF · Qwen3.5-2B-Q4_K_M.gguf (Q4_K_M)'), card)
  check('the heading counts the served row as live', lineWith(run.m, 'LOCAL MODELS ·').includes('· 1 live'), lineWith(run.m, 'LOCAL MODELS ·'))
  run.m.push('s')
  await settle(120)
  check('s on the row this session uses asks first', run.acts.length === 0 && flat(run.m).includes('stop      s again stops it · this session uses it') && footer(run.m).includes('s again stops'), flat(run.m))
  run.m.push('s')
  await settle(120)
  check('s again asks the road to stop it', run.acts.length === 1 && run.acts[0]!.kind === 'stop' && run.acts[0]!.row.repo === QWEN_2B.repo, JSON.stringify(run.acts.map(act => act.kind)))
  run.m.push(KEY.right)
  await settle(120)
  check('→ on the served row offers a restart at the next window, with the stop of the old one in what will run', flat(run.m).includes('[128k] 256k · ↵ restarts it at 128k') && flat(run.m).includes('will run  stop qwen3.5-2b on 127.0.0.1:8123') && footer(run.m).includes('↵ restart at 128k'), flat(run.m))
  run.m.unmount()
  const elsewhere = await open(read, 'claude-opus-5-5')
  await walkTo(elsewhere.m, 'Qwen3.5 2B')
  check('from another model the served row reads serving and ↵ switches to it through the picker\'s own select', lineWith(elsewhere.m, 'Qwen3.5 2B').includes('serving') && footer(elsewhere.m).includes('↵ switch'), footer(elsewhere.m))
  elsewhere.m.push(KEY.enter)
  await settle(100)
  check('↵ selects local/qwen3.5-2b and asks the road for nothing', elsewhere.selected.join(',') === 'local/qwen3.5-2b' && elsewhere.acts.length === 0, JSON.stringify({ selected: elsewhere.selected, acts: elsewhere.acts.map(act => act.kind) }))
  elsewhere.m.unmount()
}


section("§4b an engine started outside Mercury (from the command line: no record of ours) is the recipe's one row and carries the live state; a refusal an earlier ↵ left does not stand over it")
{
  const answering = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url === '/health' ? { status: 'ok', model: 'qwen3.5-2b', version: '1.1.4', backend: 'cpu', served_by: 'mercury-llamacpp' } : { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 32_768 }] }))
  })
  await new Promise<void>(resolve => answering.listen(0, '127.0.0.1', resolve))
  const port = (answering.address() as AddressInfo).port
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=http://127.0.0.1:${port}`
  await discovery.refreshLocalDiscovery({ force: true })
  const refusedBefore = { [QWEN_2B.repo]: { kind: 'tight' as const, window: 32_768, needBytes: Math.round(4.6 * 1024 ** 3), freeBytes: Math.round(2.3 * 1024 ** 3), offers: [] } }
  const read = await factsFor({ ramGib: 8, served: [], discovered: discovery.cachedLocalModels(), acts: refusedBefore })
  const row = read.rows.find(candidate => candidate.repo === QWEN_2B.repo)!
  const own = { id: 'local/qwen3.5-2b', group: LOCAL_MODEL_GROUP }
  check("the recipe's row is the live one: serving at the server's own port and window, first in the list, and the discovered row for that port is the one /model leaves out", read.rows[0]!.repo === QWEN_2B.repo && row.state === 'serving' && row.port === port && row.window === 32_768 && row.outside === true && read.served.length === 0 && rows.listedAsEngineRow(own, read.ownPorts), JSON.stringify({ first: read.rows[0]!.repo, state: row.state, port: row.port, window: row.window, outside: row.outside, ownPorts: read.ownPorts }))
  const run = await open(read, 'local/qwen3.5-2b')
  await walkTo(run.m, 'Qwen3.5 2B')
  const card = flat(run.m)
  check('it reads current, not refused, and its card says where it serves and that Mercury did not start it', lineWith(run.m, 'Qwen3.5 2B').includes('current') && !lineWith(run.m, 'Qwen3.5 2B').includes('refused') && !card.includes('refused') && card.includes(`serving   on 127.0.0.1:${port}`) && card.includes("service   Mercury's engine · started outside Mercury") && body(run.m).filter(line => line.includes('local/qwen3.5-2b')).length === 1, card)
  check('Mercury offers no stop and no restart of a server it did not start', !footer(run.m).includes('s stops') && !footer(run.m).includes('↵ restart') && !card.includes('restarts it'), footer(run.m))
  run.m.unmount()
  const other = await open(read, 'claude-opus-5-5')
  await walkTo(other.m, 'Qwen3.5 2B')
  check('from another model ↵ switches to it', lineWith(other.m, 'Qwen3.5 2B').includes('serving') && footer(other.m).includes('↵ switch'), footer(other.m))
  other.m.unmount()
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  answering.close()
  await discovery.refreshLocalDiscovery({ force: true })
}

section('§4c an engine started outside Mercury that listens away from 127.0.0.1: its card names the address discovery found it on')
{
  const away = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url === '/health' ? { status: 'ok', model: 'qwen3.5-2b', version: '1.1.5', backend: 'metal', served_by: 'mercury-llamacpp' } : { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 32_768 }] }))
  })
  const bound = (host: string): Promise<boolean> =>
    new Promise(resolve => {
      away.once('error', () => resolve(false))
      away.listen(0, host, () => resolve(true))
    })
  const host = (await bound('::1')) ? '::1' : (await bound('127.0.0.2')) ? '127.0.0.2' : undefined
  if (host === undefined) console.log('  [SKIP] this box binds neither ::1 nor 127.0.0.2: an engine away from 127.0.0.1 is not drawn here')
  else {
    const port = (away.address() as AddressInfo).port
    const shown = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
    process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=http://${shown}`
    await discovery.refreshLocalDiscovery({ force: true })
    const read = await factsFor({ ramGib: 8, served: [], discovered: discovery.cachedLocalModels() })
    const run = await open(read, 'claude-opus-5-5')
    await walkTo(run.m, 'Qwen3.5 2B')
    const card = flat(run.m)
    check(`its card says it serves on ${shown}, where discovery found it, not on 127.0.0.1`, card.includes(`serving   on ${shown}`) && !card.includes(`127.0.0.1:${port}`), `${card.split('\n').find(line => line.startsWith('serving')) ?? card} — the serving line is written in src/screen/local-engine/engineRows.ts`)
    run.m.unmount()
    process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
    await discovery.refreshLocalDiscovery({ force: true })
  }
  away.close()
}

section('§5 llama.cpp absent: the install row stands first where Mercury installs it in place, and says what the machine needs where it does not')
{
  const mac = await open(await factsFor({ llama: LLAMA_ABSENT }), 'claude-opus-5-5')
  const lines = body(mac.m)
  check('on Apple silicon the first row of the group installs the pinned release', lines.findIndex(line => line.includes('install llama.cpp — llama.cpp release b13024 · checksum verified')) > 0 && lines.findIndex(line => line.includes('install llama.cpp')) < lines.findIndex(line => line.includes('Qwen3.5 4B')), flat(mac.m))
  await walkTo(mac.m, 'install llama.cpp')
  check('its card names the verb and the archive, its size, its digest and the folder', flat(mac.m).includes('will run  mercury --local-engine install') && says(mac.m, 'fetches llama-b13024-bin-macos-arm64.tar.gz (17 MB) from github.com/ggml-org/llama.cpp · sha256 275b536fe986… · into ~/.local/share/mercury-host/runtime/llama.cpp/build/bin') && footer(mac.m).includes('↵ install'), flat(mac.m))
  mac.m.push(KEY.enter)
  await settle(100)
  check('↵ asks the road to install', mac.acts.length === 1 && mac.acts[0]!.kind === 'install')
  check('with nothing in the folder the card names nothing to replace', !flat(mac.m).includes('replaces'), flat(mac.m))
  mkdirSync(RUNTIME, { recursive: true })
  const oldServer = join(RUNTIME, 'llama-server')
  writeFileSync(oldServer, '#!/bin/sh\necho "version: 1.0.0 (build 11800, commit abcdef0)" >&2\n', { mode: 0o755 })
  const refusals = [{ binary: oldServer, words: `${oldServer} is build 11800`, old: true }]
  const over = await open(await factsFor({ llama: { ...LLAMA_ABSENT, refused: `${oldServer} is build 11800; Mercury's engine needs llama.cpp b11829 or newer`, refusals } }), 'claude-opus-5-5')
  rmSync(oldServer)
  await walkTo(over.m, 'install llama.cpp')
  check("over an older llama-server in Mercury's folder the card says what is there, that ↵ replaces it, and that the llama-server alone is kept under its build and commit", says(over.m, `replaces  ${oldServer} is build 11800; Mercury's engine needs llama.cpp b11829 or newer · ↵ replaces it · its llama-server alone is kept, as llama-server.b11800-abcdef0`) && flat(over.m).includes('will run  mercury --local-engine install') && footer(over.m).includes('↵ install'), flat(over.m))
  over.m.unmount()
  await walkTo(mac.m, 'Qwen3.5 4B')
  check('a model row then says ↵ installs first, and lists the install before the pull', footer(mac.m).includes('↵ install, pull, serve and switch') && flat(mac.m).indexOf('mercury --local-engine install') < flat(mac.m).indexOf('mercury --local-engine pull'), footer(mac.m))
  mac.m.unmount()
  const installing = await open(await factsFor({ llama: LLAMA_ABSENT, acts: { install: { kind: 'installing', line: 'sha256 verified · 3eca6041c3a4…' } } }), 'claude-opus-5-5')
  await walkTo(installing.m, 'install llama.cpp')
  check('while it installs the row says so with the last line of the fetch', lineWith(installing.m, 'install llama.cpp').includes('◐ installing') && flat(installing.m).includes('fetch     sha256 verified · 3eca6041c3a4…') && footer(installing.m).includes('esc closes, it keeps installing'), flat(installing.m))
  installing.m.unmount()
  const win = await factsFor({ llama: LLAMA_ABSENT, platform: 'win32', arch: 'x64' })
  check("on Windows x64 the plan fetches the zip into Mercury's folder under %LOCALAPPDATA%, written the Windows way", win.install?.kind === 'fetch' && win.install.archive === 'llama-b13024-bin-win-cpu-x64.zip' && win.install.commands[1]!.endsWith('into %LOCALAPPDATA%\\Mercury\\host\\runtime\\llama.cpp\\build\\bin'), JSON.stringify(win.install))
  const linux = await factsFor({ llama: LLAMA_ABSENT, platform: 'linux', arch: 'x64' })
  const cuda = await open(await factsFor({ llama: LLAMA_ABSENT, platform: 'linux', arch: 'x64', card: { driver: '580.65.06', computeCap: 12 } }), 'claude-opus-5-5')
  await walkTo(cuda.m, 'install llama.cpp')
  check('on Linux the plan fetches the CPU build, and beside an NVIDIA card with driver 580 the row names the CUDA build and the CUDA runtime it unpacks with it', linux.install?.kind === 'fetch' && linux.install.archive === 'llama-b13024-bin-ubuntu-x64.tar.gz' && lineWith(cuda.m, 'install llama.cpp').includes('llama.cpp release b13024 · checksum verified') && flat(cuda.m).replace(/\s+/g, ' ').includes('fetches llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz and cudart-llama-b13024-bin-ubuntu-cuda-13.5-x64.tar.gz (678 MB) from github.com/ggml-org/llama.cpp') && footer(cuda.m).includes('↵ install'), flat(cuda.m))
  cuda.m.unmount()
  const debian = await open(await factsFor({ llama: LLAMA_ABSENT, platform: 'linux', arch: 'arm64', glibc: '2.36' }), 'claude-opus-5-5')
  await walkTo(debian.m, 'install llama.cpp')
  check("on Linux where the machine's glibc is under what the release's build needs the row is unavailable, says the need, what the machine has and the road that works, and ↵ fetches nothing", lineWith(debian.m, 'install llama.cpp').includes("Mercury's engine needs it") && lineWith(debian.m, 'install llama.cpp').includes('unavailable') && says(debian.m, `needs     a llama-server built from the tag b13024 on PATH, or in ${RUNTIME} · llama.cpp b13024 needs glibc 2.38 on linux arm64 and this machine has glibc 2.36 · then /model again`) && !footer(debian.m).includes('↵ install'), flat(debian.m))
  debian.m.unmount()
  const strange = await open(await factsFor({ llama: LLAMA_ABSENT, platform: 'freebsd', arch: 'x64' }), 'claude-opus-5-5')
  await walkTo(strange.m, 'install llama.cpp')
  check('where llama.cpp publishes no build the row is unavailable and says what to put where; ↵ installs nothing', lineWith(strange.m, 'install llama.cpp').includes("Mercury's engine needs it") && lineWith(strange.m, 'install llama.cpp').includes('unavailable') && says(strange.m, `needs     a llama-server on PATH, or in ${RUNTIME} · then /model again`) && !footer(strange.m).includes('↵ install'), flat(strange.m))
  strange.m.push(KEY.enter)
  await settle(100)
  await walkTo(strange.m, 'Qwen3.5 4B')
  check('and there a model row offers no ↵ until llama.cpp is on the machine', strange.acts.length === 0 && !footer(strange.m).includes('↵ '), footer(strange.m))
  strange.m.unmount()
}

section('§6 the 30B once its GGUF is on disk, and a machine it does not fit')
{
  seedGgufCache(HUB, [LIGHTNING.gguf])
  const big = await open(await factsFor({ ramGib: 64 }), 'claude-opus-5-5')
  check('on disk the unqualified checkpoint is listed and says so', (await walkTo(big.m, 'Nemotron Lightning')) && lineWith(big.m, 'Nemotron Lightning').includes('unqualified') && flat(big.m).includes("note      unqualified on Mercury's engine"), flat(big.m))
  big.m.unmount()
}

section('§7 without engine facts (probing off) the picker is as it was')
{
  const run = await open(undefined, 'claude-opus-5-5')
  check('no engine row, and the one line that offers /localsetup stands under the list', !flat(run.m).includes('Qwen3.5') && flat(run.m).includes('LOCAL MODELS · no local server · /localsetup sets one up'), flat(run.m))
  run.m.unmount()
}

section('§8 an open picker follows the engine: once the engine it shows serving is gone, the same picker reads the row on disk')
{
  const manager = await import('../../src/tools/engines/project-services/serviceManager.ts')
  const serve = await import('../../src/models/local-engine/serve.ts')
  const { useModelEngineFacts } = await import('../../src/screen/local-engine/engineModelFacts.ts')
  const project = join(home, 'project')
  mkdirSync(project, { recursive: true })
  mkdirSync(join(home, 'local-engine'), { recursive: true })
  const outer = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PATH: process.env.PATH, HF_HUB_CACHE: process.env.HF_HUB_CACHE }
  Object.assign(process.env, { HOME: SOMEONE, USERPROFILE: SOMEONE, HF_HUB_CACHE: HUB, MERCURY_LOCAL_PROBE_TARGETS: 'mercury=http://127.0.0.1:1', ...(process.platform === 'win32' ? {} : { PATH: '/usr/bin:/bin' }) })
  const started = await manager.startService({ spec: { name: serve.ENGINE_SERVICES.session, command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: project, readiness: [], readinessMode: 'all', restart: 'never', lifecycle: 'project' }, sessionId: 'proof' })
  const pid = 'record' in started ? (started.record.pid ?? 0) : 0
  writeFileSync(join(home, 'local-engine', 'served.json'), JSON.stringify({ repo: QWEN_2B.repo, name: 'qwen3.5-2b', port: 8123, window: 65_536, pid, startedAt: '2026-12-06T10:00:00.000Z', promptCacheGib: 1, project }))
  const fixtureServes = pid > 0 && serve.servedByEngine().some(row => row.port === 8123 && row.pid === pid)
  check('the fixture engine is one the product reads as served', fixtureServes, JSON.stringify(started).slice(0, 400))
  if (fixtureServes) {
    const Live = (): unknown => pickerOf(useModelEngineFacts(() => undefined)?.picker, 'claude-opus-5-5', { acts: [], selected: [] })
    const m = await mountOffscreen(shell(h(Live as never), 140, 44), 140, 44)
    const serving = await waitFor(() => lineWith(m, 'Qwen3.5 2B').includes('serving'), 20_000)
    check('with the engine up, the open picker reads its row as serving', serving, flat(m))
    process.kill(pid, 'SIGKILL')
    const onDisk = await waitFor(() => lineWith(m, 'Qwen3.5 2B').includes('on disk'), 12_000)
    check('the engine is killed with the picker still open: that picker reads the row on disk, and no row says serving', onDisk && !flat(m).includes('serving'), flat(m))
    m.unmount()
  } else if (pid > 0) process.kill(pid, 'SIGKILL')
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  for (const [name, value] of Object.entries(outer)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

section('§9 an open picker follows an engine started outside Mercury: once its server stops answering, the same picker reads the row on disk')
{
  const { useModelEngineFacts } = await import('../../src/screen/local-engine/engineModelFacts.ts')
  rmSync(join(home, 'local-engine', 'served.json'), { force: true })
  const outer = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PATH: process.env.PATH, HF_HUB_CACHE: process.env.HF_HUB_CACHE }
  const answering = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url === '/health' ? { status: 'ok', model: 'qwen3.5-2b', version: '1.1.5', backend: 'metal', served_by: 'mercury-llamacpp' } : { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 8_192 }] }))
  })
  await new Promise<void>(resolve => answering.listen(0, '127.0.0.1', resolve))
  const port = (answering.address() as AddressInfo).port
  Object.assign(process.env, { HOME: SOMEONE, USERPROFILE: SOMEONE, HF_HUB_CACHE: HUB, MERCURY_LOCAL_PROBE_TARGETS: `mercury=http://127.0.0.1:${port}`, ...(process.platform === 'win32' ? {} : { PATH: '/usr/bin:/bin' }) })
  await discovery.refreshLocalDiscovery({ force: true })
  const Live = (): unknown => pickerOf(useModelEngineFacts(() => undefined)?.picker, 'claude-opus-5-5', { acts: [], selected: [] })
  const m = await mountOffscreen(shell(h(Live as never), 140, 44), 140, 44)
  const serving = await waitFor(() => lineWith(m, 'Qwen3.5 2B').includes('serving'), 20_000)
  check('with the engine started outside Mercury up, the open picker reads its row as serving', serving, flat(m))
  answering.close()
  answering.closeAllConnections()
  const onDisk = await waitFor(() => lineWith(m, 'Qwen3.5 2B').includes('on disk'), 12_000)
  check("its server stops with the picker still open: that picker reads the row on disk within 12 s, not when discovery's minute runs out, and no row says serving", onDisk && !flat(m).includes('serving'), lineWith(m, 'Qwen3.5 2B'))
  m.unmount()

  let lists = 0
  const bound = (host: string, at: number): Promise<ReturnType<typeof createServer> | undefined> =>
    new Promise(resolve => {
      const server = createServer((req, res) => {
        if (req.url === '/v1/models') lists++
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(req.url === '/health' ? { status: 'ok', model: 'qwen3.5-2b', version: '1.1.5', backend: 'metal', served_by: 'mercury-llamacpp' } : { object: 'list', data: [{ id: 'qwen3.5-2b', object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: 8_192 }] }))
      })
      server.once('error', () => resolve(undefined))
      server.listen(at, host, () => resolve(server))
    })
  const away = (await bound('::1', 0)) ?? (await bound('127.0.0.2', 0))
  if (away === undefined) console.log('  [SKIP] this box binds neither ::1 nor 127.0.0.2: an engine away from 127.0.0.1 is not driven here')
  else {
    const at = away.address() as AddressInfo
    process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=http://${at.family === 'IPv6' ? `[${at.address}]` : at.address}:${at.port}`
    await discovery.refreshLocalDiscovery({ force: true })
    const other = await mountOffscreen(shell(h(Live as never), 140, 44), 140, 44)
    const up = await waitFor(() => lineWith(other, 'Qwen3.5 2B').includes('serving'), 20_000)
    const before = lists
    await settle(3_500)
    check(`an engine that listens on ${at.address} only: the open picker reads its row as serving and asks discovery nothing more while it answers`, up && lists === before, `${lists - before} more model lists in 3.5 s — the liveness check in src/screen/local-engine/engineModelFacts.ts dials the address EngineFacts.outsideAt holds (src/commands/model/engine/facts.ts) · ${lineWith(other, 'Qwen3.5 2B')}`)
    const squatter = await bound('127.0.0.1', at.port)
    away.close()
    away.closeAllConnections()
    const gone = await waitFor(() => lineWith(other, 'Qwen3.5 2B').includes('on disk'), 12_000)
    check('it stops while another server holds 127.0.0.1 on the same port: the picker still reads the row on disk within 12 s', squatter !== undefined && gone && !flat(other).includes('serving'), `${lineWith(other, 'Qwen3.5 2B')} — the liveness check must dial the engine's own address, not 127.0.0.1`)
    other.unmount()
    squatter?.close()
    squatter?.closeAllConnections()
  }
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  for (const [name, value] of Object.entries(outer)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await discovery.refreshLocalDiscovery({ force: true })
}

await releaseScratchHome(home)
console.log(`\nprove-local-engine-rows: ${failures === 0 ? `ALL PASS (${checks} checks)` : `${failures} of ${checks} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
