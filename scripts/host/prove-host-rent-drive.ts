import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { ownerOnlyFile } from '../lib/ownerOnly.ts'
import { join, resolve } from 'node:path'
import { KEY, mountOffscreen, pinSourceRef, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, fakeSshRunner } from './runpodFixture.mjs'
import { gridToPng } from '../ui/gridToPng.ts'
import { childChecks } from './fixtures/childChecks.ts'
import { hostListAction, hostListShown } from './hostList.ts'

pinSourceRef()
if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const option = (name: string): string | undefined => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const frames = option('--frames')
if (frames) mkdirSync(frames, { recursive: true })
let checks = 0
const check = (name: string, truth: unknown): void => { assert.ok(truth, name); checks++; console.log('PASS ' + name) }
const bundle = option('--bundle') ?? join(import.meta.dir, '../../dist/mercury.mjs')
if (bundle) {
  const { runArtifactArena } = await import('../streaming/artifactArena.ts')
  const arena = await runArtifactArena({ distPath: resolve(bundle), turns: [], sends: [
    { awaitText: 'Type a prompt', text: '/llmhost' },
    { awaitText: '❯ /llmhost', text: '\r' },
    { awaitText: ['MODELS · attach a key to see stock and prices', 'GLM-5.3-Flash', 'pgup/pgdn'], text: '\x1b[6~' },
    { awaitText: ['MY COMPUTERS', 'MORE ·'], text: '' },
  ], seconds: 14, cols: 120, rows: 44, keep: true })
  try {
    const steps = arena.sendLog.filter(row => row.step !== undefined)
    if (frames) {
      steps.forEach((step, index) => writeFileSync(join(frames, 'bundle-' + index + '.txt'), (step.screen ?? []).join('\n')))
      writeFileSync(join(frames, 'bundle-marks.json'), JSON.stringify({ outcome: arena.outcome, steps, driver: arena.driverOut }))
    }
    assert.ok(arena.outcome.complete && steps.length === 4, JSON.stringify({ outcome: arena.outcome, steps }))
    const first = steps[2]!.screen!.join(' '), second = steps[3]!.screen!.join(' ')
    check('built /llmhost opens the model-first popup', first.includes('MODELS · attach a key to see stock and prices') && first.includes('type to search a model or a Hugging Face repository'))
    check('built popup includes model choices and, a page down, the existing roads link', first.includes('GLM-5.3-Flash') && second.includes('MY COMPUTERS') && second.includes('MORE · vendor keys · rent with a budget · a GPU box over SSH · a server already running'))
  } finally { arena.cleanup() }
}
const f = await llmhostFixture()
const rp = await runpodFixture()
let mounted: Mounted | undefined
let ssh: ReturnType<typeof fakeSshRunner> | undefined
try {
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { hostRunner } = await import('../../src/models/hosting/ssh.ts')
  const { namedCompatModelOptions } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  const { RunpodClient } = await import('../../src/models/hosting/runpod.ts')
  f.state.dialect = 'sglang'; f.state.window = 524288
  ssh = fakeSshRunner(f.baseUrl, hostRunner)
  const { runHostJob } = await import('../../src/models/hosting/worker.ts')
  const { readHostRecord } = await import('../../src/models/hosting/store.ts')
  const road = createHostRoad({ apiBaseUrl: rp.baseUrl, runner: ssh.runner, pauseMs: 5, readyTimeoutMs: 2000, startJob: record => { void runHostJob(record.id, record.generation!, { runner: ssh!.runner, pauseMs: 20, timeoutMs: 5000, keepAlive: false }) } })
  const open = () => popup.openSettingsPopup(llmHostPopupRequest(road))
  open()
  mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width: 120, height: 44 }, React.createElement(SettingsPopupSlot)))), 120, 44)
  const m = mounted
  const until = async (needle: string) => assert.ok(await waitFor(() => m.screen().includes(needle), 15_000), 'screen reaches ' + needle + '\n' + m.screen())
  const heading = async (needle: string) => {
    if (needle === 'Where should the model run?') { assert.ok(await hostListShown(m), 'the grouped list opens\n' + m.screen()); assert.ok(await hostListAction(m, 'MORE', 'More options →'), 'MORE offers More options →\n' + m.screen()) }
    assert.ok(await waitFor(() => m.lines().slice(0, 4).join(' ').includes(needle), 15000), 'active question reaches ' + needle + '\n' + m.screen())
  }
  const images: Promise<unknown>[] = []
  const capture = (name: string) => {
    check(name + ' paints without errors or a key', !m.screen().includes('RENDER ERROR') && !m.screen().includes(rp.key))
    if (frames) {
      writeFileSync(join(frames, name + '.txt'), m.screen())
      const grid = m.lines().map((line, y) => Array.from(line.padEnd(120)).map((c, x) => { const style = m.styleAt(x, y); return { c, bg: style?.bg ?? 'default', fg: style?.fg ?? 'default', bold: style?.bold ?? false, rev: style?.inverse ?? false } }))
      const path = join(frames, name + '.json')
      writeFileSync(path, JSON.stringify({ grid, cols: 120, rows: 44 }))
      images.push(gridToPng(path, join(frames, name + '.png')))
    }
  }
  const choose = async (needle: string) => {
    assert.ok(await waitFor(() => {
      const selected = m.lines().find(line => line.includes('› ')) ?? ''
      if (selected.includes(needle)) return true
      m.push(KEY.down)
      return false
    }, 5000), 'selection reaches ' + needle + '\n' + m.screen())
    m.push(KEY.enter)
    if (needle === 'Rent a GPU') {
      await heading('Rent from which vendor?')
      check('where-first rental offers all three vendors before the key', ['Runpod', 'Vast.ai', 'Lambda'].every(label => m.screen().includes(label)))
      await choose('Runpod')
    }
  }
  const text = async (title: string, value = '') => { await until(title); if (value) { m.push(value); await until(value) } m.push(KEY.enter) }
  const close = async () => { m.push(KEY.esc); if (!await waitFor(() => !popup.isSettingsPopupOpen(), 1000)) m.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'SettingsPopupSlot did not close within 5000ms after Esc in src/commands/llmhost/llmhost.tsx') }
  const tail = async (name?: string) => {
    await heading('5 · name the provider'); await until('524,288 tokens')
    check('the single served model is selected without a question', m.screen().includes(f.model))
    if (name) { m.push('\u0015'); m.push(name); await until(name) }
    m.push(KEY.enter)
    await heading('5 · register and check a reply'); await choose('register and check')
    await until('LLMHOST-READY')
  }
  await heading('Where should the model run?'); capture('01-three-doors')
  await choose('Rent a GPU')
  await until('Runpod API key'); m.push(rp.key); await until('********'); capture('02-masked-runpod-key'); m.push(KEY.enter)
  await text('Optional spending budget', '70')
  await until('live Runpod stock'); await until('$2.49/hr'); capture('03-live-offers')
  check('live offers do not include unavailable GB300', !m.screen().includes('GB300'))
  check('listing offers creates nothing', rp.state.creates === 0)
  await choose('Qwen3.8-27B')
  await heading('Confirm the hourly price'); await until('1× RTX PRO 6000'); await until('Confirm $2.49/hr'); capture('04-price-confirm')
  check('the confirmation names the model, GPU shape and hourly price without a verification stamp', m.screen().includes('Qwen3.8-27B · FP8 · 1× RTX PRO 6000 · $2.49/hr') && !/\b(measured|documented|community|unverified|verified)\b/i.test(m.screen()))
  check('separate confirmation precedes all paid work', rp.state.creates === 0 && ssh.commands.length === 0)
  await choose('Confirm $2.49/hr')
  assert.ok(await waitFor(() => readHostRecord('fixture-pod-1')?.jobState === 'ready', 15000), `fixture-pod-1 jobState did not reach ready within 15000ms (got ${readHostRecord('fixture-pod-1')?.jobState}) in src/models/hosting/worker.ts`)
  await heading('Machine controls'); await until('so far'); capture('05-provider-and-meter')
  check('the model picker catalogue contains the registered provider', namedCompatModelOptions().some(row => row.value === 'compat/pod-fixture-pod-1/' + f.model))
  const settingsRaw = readFileSync(join(f.home, 'settings.json'), 'utf8')
  const settings = JSON.parse(settingsRaw)
  check('registration retains SGLang dialect and affinity', settings.compatProvider['pod-fixture-pod-1'].dialect === 'sglang' && settings.compatProvider['pod-fixture-pod-1'].sessionAffinityHeader === 'x-session-id')
  check('Runpod key never reaches settings, URL, or SSH commands', !settingsRaw.includes(rp.key) && !JSON.stringify(rp.requests).includes(rp.key) && !JSON.stringify(ssh.commands).includes(rp.key))
  check('account keys are not replaced; public key injected into pod', rp.state.keys.length === 0 && rp.state.createBodies[0].env.PUBLIC_KEY.startsWith('ssh-ed25519 '))
  check('private key exists with owner-only permissions', existsSync(join(f.home, 'host/keys/id_ed25519')) && ownerOnlyFile(join(f.home, 'host/keys/id_ed25519')))
  check('remote engine starts detached on loopback with the documented model', ssh.commands.some((c: any) => c.command === 'ssh' && c.args.at(-1).includes('nohup setsid') && c.args.at(-1).includes('Qwen/Qwen3.8-27B-FP8') && c.args.at(-1).includes('127.0.0.1')))
  check('local tunnel is a real child forwarder', ssh.commands.some((c: any) => c.command === 'tunnel'))
  const firstBase = settings.compatProvider['pod-fixture-pod-1'].baseUrl
  await until('Resume setup'); await choose('Resume setup'); await heading('Machine controls')
  check('resume refreshes the saved provider address without another rental', await waitFor(() => readHostRecord('fixture-pod-1')?.jobState === 'ready' && JSON.parse(readFileSync(join(f.home, 'settings.json'), 'utf8')).compatProvider['pod-fixture-pod-1'].baseUrl !== firstBase, 15000) && rp.state.creates === 1)
  await choose('Terminate'); await until('Confirm terminate'); capture('06-terminate-confirm')
  check('selecting terminate alone cannot delete', rp.state.deletes === 0)
  await choose('Confirm terminate'); await until('Machine terminated'); capture('07-deleted')
  check('termination verified against live pod list', rp.state.pods.size === 0 && rp.state.deletes === 1)
  check('termination removes the registered provider as well as the pod record', !namedCompatModelOptions().some(row => row.value.startsWith('compat/pod-fixture-pod-1/')) && !readHostRecord('fixture-pod-1'))
  await close()

  open(); await heading('Where should the model run?'); await choose('reach by SSH')
  await text('SSH host or config alias', 'fixture-box')
  await text('SSH user', 'root'); await text('SSH port', '2222'); await text('Private key path')
  await heading('Models for this SSH box'); capture('08-ssh-fit'); await choose('NVFP4 · 4× B200')
  await text('Local model bank folder'); await heading('Start this model'); capture('09-ssh-confirm'); await choose('Start the model')
  await tail('sshbox'); capture('10-ssh-ready')
  check('SSH box registers a second provider without rental', namedCompatModelOptions().some(row => row.value === 'compat/sshbox/' + f.model) && rp.state.creates === 1)
  await close()

  open(); await heading('Where should the model run?'); await choose('Rent a GPU'); await text('Optional spending budget', '70')
  await until('live Runpod stock'); await choose('Qwen3.8-27B'); await heading('Confirm the hourly price'); await choose('Cancel')
  await until('Cancelled'); capture('11-no-confirm')
  check('no confirmation means no pod', rp.state.creates === 1)
  await close()

  open(); await heading('Where should the model run?'); await choose('Rent a GPU'); await text('Optional spending budget', '70')
  await until('live Runpod stock'); await choose('Qwen3.8-27B'); await heading('Confirm the hourly price'); ssh.state.holdHealth = true; await choose('Confirm $2.49/hr')
  await heading('Machine controls'); await until('downloading weights on the machine'); await until('so far'); capture('12-popup-close-keeps-pod')
  check('Machine controls shows the running setup step while the engine loads', readHostRecord('fixture-pod-2')?.jobState === 'running' && m.screen().includes('downloading weights on the machine'))
  ssh.state.holdHealth = false; await close()
  assert.ok(await waitFor(() => readHostRecord('fixture-pod-2')?.jobState === 'ready', 15000), `fixture-pod-2 jobState did not reach ready within 15000ms after popup close (got ${readHostRecord('fixture-pod-2')?.jobState}) in src/models/hosting/worker.ts`)
  check('closing popup never silently deletes a pod', rp.state.pods.has('fixture-pod-2') && rp.state.deletes === 1)
  check('pod identity survives on disk outside settings', readFileSync(join(f.home, 'host/pods/fixture-pod-2.json'), 'utf8').includes('fixture-pod-2'))
  open(); await heading('Where should the model run?'); await until('fixture-pod-2'); capture('13-paid-pod-on-return'); await choose('fixture-pod-2')
  await heading('Machine controls'); await choose('Stop ·'); await until('Confirm stop')
  check('stop needs its own confirm keystroke', rp.state.stops === 0)
  await choose('Confirm stop'); await heading('Machine controls'); await until('Stopped · compute ended'); capture('14-stopped-disk-bills')
  check('stopped pod remains listed and its disk retained', rp.state.pods.has('fixture-pod-2') && rp.state.stops === 1)
  await choose('Terminate'); await until('Confirm terminate'); await choose('Confirm terminate'); await until('Machine terminated')
  check('final fixture account has no leftover pods', rp.state.pods.size === 0)
  await close()
  f.state.dialect = 'llamacpp'; f.state.window = 131072; f.state.slots = 4
  open(); await heading('Where should the model run?'); await choose('Rent a GPU'); await text('Optional spending budget', '70')
  await until('live Runpod stock'); await choose('UD-Q3_K_XL'); await heading('Choose a GPU shape'); await choose('UD-Q3_K_XL'); await heading('Confirm the hourly price'); await until('1× RTX PRO 6000'); await until('Tune: 4 × 128k · UD-Q3_K_XL'); capture('15-gguf-one-gpu-confirm'); await choose('Confirm $2.49/hr')
  assert.ok(await waitFor(() => readHostRecord('fixture-pod-3')?.jobState === 'ready', 15000), `fixture-pod-3 GGUF jobState did not reach ready within 15000ms (got ${readHostRecord('fixture-pod-3')?.jobState}) in src/models/hosting/worker.ts`); await heading('Machine controls'); capture('16-gguf-ready')
  const { startHostEngine } = await import('../../src/models/hosting/ssh.ts')
  const { HOST_RECIPES, LLAMACPP_ENGINE_SHA } = await import('../../src/models/hosting/recipes.ts')
  const { getContextWindowForModel } = await import('../../src/models/facts/capabilities.ts')
  await startHostEngine({ host: '127.0.0.1' }, HOST_RECIPES.find(row => row.id === 'glm53-flash-gguf-b300')!, ssh.runner, new AbortController().signal, false, true)
  check('GGUF registration uses llama.cpp dialect and per-slot context window', JSON.parse(readFileSync(join(f.home, 'settings.json'), 'utf8')).compatProvider['pod-fixture-pod-3'].dialect === 'llamacpp' && getContextWindowForModel('compat/pod-fixture-pod-3/' + f.model) === 131072)
  check('GGUF launch builds upstream llama.cpp with nvcc, compute_cap architecture, 4-slot 524k context and max thinking', ssh.commands.some((c: any) => c.command === 'ssh' && ['llama-server', 'https://github.com/ggml-org/llama.cpp', LLAMACPP_ENGINE_SHA, 'PATH=/usr/local/cuda/bin:$PATH CUDACXX=/usr/local/cuda/bin/nvcc', '-DCMAKE_CUDA_COMPILER=/usr/local/cuda/bin/nvcc', 'nvidia-smi --query-gpu=compute_cap', '--ctx-size', '524288', '--parallel', '--flash-attn', '--cache-type-k', '--cache-type-v', 'q8_0', 'reasoning_effort'].every(part => c.args.at(-1).includes(part))))
  f.state.mode = 'tools'
  const messages: any[] = [f.createUserMessage({ content: 'GGUF tool continuation fixture' })]
  const replies = await f.run('compat/pod-fixture-pod-3/' + f.model, messages)
  messages.push(...replies, f.createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'fixture-call-0', content: 'done' }] }))
  await f.run('compat/pod-fixture-pod-3/' + f.model, messages)
  check('llama.cpp keeps reasoning on a tool continuation', f.captures.at(-1)!.body.messages.some((message: any) => message.reasoning_content?.includes('reasoning-0')))
  f.state.mode = 'reply'
  await choose('Terminate'); await until('Confirm terminate'); await choose('Confirm terminate'); await until('Machine terminated'); await close()
  rp.state.noStock = true
  const empty = await new RunpodClient(rp.key, rp.baseUrl).offers(new AbortController().signal)
  check('stock loss offers no unplaceable shape', empty.length === 0)
  rp.state.noStock = false
  rp.state.customGpus = [{ id: 'NVIDIA RTX PRO 6000 Blackwell Server Edition', name: 'RTX PRO 6000', memory: 96, secure: true, price: { secure: 2.49 }, maxCount: { secure: 8 }, availability: 'HIGH', dataCenters: [{ id: 'US-WA-1', availability: 'LOW' }, { id: 'EU-RO-1', availability: 'HIGH' }, { id: 'US-KS-2', availability: 'MEDIUM' }, { id: 'CA-MTL-1', availability: 'NONE' }] }]
  const dcOffers = await new RunpodClient(rp.key, rp.baseUrl).offers(new AbortController().signal)
  open(); await heading('Where should the model run?'); await choose('Rent a GPU'); await text('Optional spending budget', '70')
  await until('live Runpod stock'); await choose('Qwen3.8-27B')
  await until('EU-RO-1'); await until('US-KS-2'); await until('US-WA-1')
  check('offers emit one row per stocked data centre ordered HIGH > MEDIUM > LOW, then price, naming the centre', dcOffers.filter(row => row.recipe.id === 'qwen38-27b-rtx-pro-6000').map(row => row.dataCenter).join(',') === 'EU-RO-1,US-KS-2,US-WA-1' && m.screen().indexOf('EU-RO-1') < m.screen().indexOf('US-KS-2') && m.screen().indexOf('US-KS-2') < m.screen().indexOf('US-WA-1'))
  await close()
  rp.state.customGpus = null
  check('all live stock reads include GPU count and CUDA floor', rp.requests.filter((r: any) => r.path.endsWith('/catalog/gpus')).every((r: any) => r.search.includes('count=') && r.search.includes('minCudaVersion=13.0')))
  await Promise.all(images)
  console.log('HOST RENT DRIVE GREEN — ' + checks + ' checks; real popup, REST fixture, SSH process shim and compatible reply server; zero billable calls')
} finally { mounted?.unmount(); ssh?.close(); await rp.close(); f.close() }
assert.deepEqual(['cloud-ci/driveChecks.ts', 'agent-host/driveChecks.ts'].filter(file => !childChecks(file)), [])
