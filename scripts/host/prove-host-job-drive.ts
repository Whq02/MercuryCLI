import './loopbackOnly.ts'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, liveCatalogue } from './runpodFixture.mjs'
import { gridToPng } from '../ui/gridToPng.ts'
import { hostListAction, hostListShown } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const option = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const bundle = resolve(option('--bundle') ?? join(import.meta.dir, '../../dist/mercury.mjs'))
const frames = option('--frames')
if (frames) mkdirSync(frames, { recursive: true })
let checks = 0
const check = (name: string, truth: unknown) => { assert.ok(truth, name + ' — change the host path it exercises under src/models/hosting (ssh.ts startHostEngine, jobs.ts, store.ts, notices.ts); rerun with --frames <dir> to keep the screens and daemon.log'); checks++; console.log('PASS ' + name) }
const { startHostEngine } = await import('../../src/models/hosting/ssh.ts')
const { HOST_RECIPES } = await import('../../src/models/hosting/recipes.ts')
const llamaRecipe = HOST_RECIPES.find(row => row.engine === 'llamacpp')!
check('shipped llama.cpp images are digest-pinned', HOST_RECIPES.filter(row => row.engine === 'llamacpp').every(row => /^ghcr\.io\/whq02\/mercury-llamacpp@sha256:[a-f0-9]{64}$/.test(row.image)))
const imageCommands: string[] = []
const imageRunner = {
  async run(_command: string, args: string[]) { const remote = args.at(-1)!; imageCommands.push(remote); return remote.includes('command -v llama-server') ? 'MERCURY_PREBUILT_ENGINE yes\n' : '' },
  tunnel() { throw new Error('No tunnel in the engine launch check') },
}
await startHostEngine({ host: '127.0.0.1' }, llamaRecipe, imageRunner, new AbortController().signal, false, true)
check('prebuilt engine is detected before launch and sends no compiler command', imageCommands.some(command => command.includes('command -v llama-server')) && imageCommands.every(command => !command.includes('cmake') && !command.includes('git clone')))
check('prebuilt image launches llama-server directly with its downloader and all recipe flags', imageCommands.some(command => command.includes('nohup setsid') && command.includes('llama-server') && command.includes('hf download') && command.includes('524288') && command.includes('reasoning_effort') && !command.includes('/llama.cpp/build/bin/')))
const sourceCommands: string[] = []
await startHostEngine({ host: '127.0.0.1' }, { ...llamaRecipe, image: 'nvidia/cuda:13.0.2-devel-ubuntu24.04' }, { ...imageRunner, async run(_command: string, args: string[]) { sourceCommands.push(args.at(-1)!); return '' } }, new AbortController().signal, false, true)
check('a source image without llama-server still builds the pinned engine', sourceCommands.some(command => command.includes('cmake') && command.includes('b1b770d90d94cad9e9ea5b993bdbc383a522fb28') && command.includes('MERCURY_STEP building llama.cpp') && command.includes('/llama.cpp/build/bin/llama-server')))
const f = await llmhostFixture()
const previousRecipes = process.env.MERCURY_HOST_RECIPES_FILE
const imageRecipes = join(f.home, 'image-recipes.json')
writeFileSync(imageRecipes, JSON.stringify({ version: 1, publishedAt: '2026-10-20', recipes: HOST_RECIPES }))
process.env.MERCURY_HOST_RECIPES_FILE = imageRecipes
f.state.dialect = 'llamacpp'; f.state.window = 131072; f.state.slots = 4
const rp = await runpodFixture()
const { settingsChangeDetector } = await import('../../src/platform/settings/changeDetector.ts')
await settingsChangeDetector.initialize()
let m: Mounted | undefined
let daemon: ChildProcess | undefined
let daemonLog = ''
const workers = new Set<string>()
const config = { modelBaseUrl: f.baseUrl, hold: true, failLaunch: false, log: 'MERCURY_STEP using prebuilt engine\nMERCURY_STEP downloading weights\nfixture weights are downloading\n' }
const save = () => writeFileSync(join(f.home, 'ssh-fixture.json'), JSON.stringify(config))
save()
const bin = join(f.home, 'bin'); mkdirSync(bin)
if (process.platform === 'win32') {
  const built = spawnSync(process.execPath, ['build', '--compile', join(import.meta.dir, 'sshJobFixture.mjs'), '--outfile', join(bin, 'ssh.exe')], { encoding: 'utf8' })
  assert.equal(built.status, 0, 'the ssh.exe stand-in did not build from scripts/host/sshJobFixture.mjs: ' + built.stdout + built.stderr)
} else {
  copyFileSync(join(import.meta.dir, 'sshJobFixture.mjs'), join(bin, 'ssh')); chmodSync(join(bin, 'ssh'), 0o700)
}
const startDaemon = () => {
  daemon = spawn('node', [bundle, 'daemon', 'run', f.home], { cwd: f.home, env: { ...process.env, PATH: bin + delimiter + process.env.PATH, MERCURY_DAEMON_DIR: join(f.home, 'daemon'), MERCURY_SATURN_DISABLE: '1', MERCURY_DAEMON_NO_SELF_WARM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  daemon.stdout?.on('data', chunk => { daemonLog += String(chunk) }); daemon.stderr?.on('data', chunk => { daemonLog += String(chunk) })
}
process.env.MERCURY_DAEMON_DIR = join(f.home, 'daemon')
startDaemon()
const { hostRecords, readHostRecord, patchHostRecord } = await import('../../src/models/hosting/store.ts')
const { stopHostSetup, sweepHostJobs } = await import('../../src/models/hosting/jobs.ts')
const { reconcileRecord } = await import('../../src/tools/engines/project-services/serviceManager.ts')
const { deliverHostNotices } = await import('../../src/models/hosting/notices.ts')
const { getCommandQueue, resetCommandQueue } = await import('../../src/daemon/runner/messageQueueManager.ts')
try {
  check('built daemon owns the control plane', await waitFor(() => daemonLog.includes('control socket up'), 20000))
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { RunpodClient } = await import('../../src/models/hosting/runpod.ts')
  const { namedCompatModelOptions, refreshCompatCatalogues } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  const road = createHostRoad({ apiBaseUrl: rp.baseUrl, sessionId: 'rental-session' })
  const open = () => popup.openSettingsPopup(llmHostPopupRequest(road))
  open()
  m = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width: 120, height: 44 }, React.createElement(SettingsPopupSlot)))), 120, 44)
  const screen = async (text: string) => {
    if (text === 'Where should the model run?') {
      assert.ok(await hostListShown(m!), 'the grouped list opens\n' + m!.screen())
      assert.ok(await hostListAction(m!, 'MORE', 'More options →'), 'MORE offers More options →\n' + m!.screen())
    }
    assert.ok(await waitFor(() => m!.screen().includes(text), 15000), text + '\n' + m!.screen() + '\n' + daemonLog)
  }
  const choose = async (text: string) => {
    let before: string | undefined
    let moves = 0
    assert.ok(await waitFor(() => {
      const selected = m!.lines().find(line => line.includes('› ')) ?? ''
      if (selected.includes(text)) return true
      if (selected !== before && moves < 80) { before = selected; moves++; m!.push(KEY.down) }
      return false
    }, 20000), 'selection reaches ' + text + '\n' + m!.screen())
    m!.push(KEY.enter)
    if (text === 'Rent a GPU') {
      await screen('Rent from which vendor?')
      check('where-first rental offers all three vendors', ['Runpod', 'Vast.ai', 'Lambda'].every(label => m!.screen().includes(label)))
      await choose('Runpod')
    }
  }
  const capture = async (name: string) => {
    if (!frames) return
    writeFileSync(join(frames, name + '.txt'), m!.screen())
    const grid = m!.lines().map((line, y) => Array.from(line.padEnd(120)).map((c, x) => { const style = m!.styleAt(x, y); return { c, bg: style?.bg ?? 'default', fg: style?.fg ?? 'default', bold: style?.bold ?? false } }))
    const path = join(frames, name + '.json'); writeFileSync(path, JSON.stringify({ grid, cols: 120, rows: 44 }))
    await gridToPng(path, join(frames, name + '.png'))
  }
  await screen('Where should the model run?'); await choose('Rent a GPU')
  await screen('Runpod API key'); m.push(rp.key); await screen('********'); m.push(KEY.enter)
  await screen('Optional spending budget'); m.push(KEY.enter)
  await screen('live Runpod stock')
  const api = new RunpodClient(rp.key, rp.baseUrl)
  const offers = await api.offers(new AbortController().signal)
  const payload = await (await fetch(rp.baseUrl + '/catalog/gpus?include=AVAILABILITY&product=POD&cloud=SECURE&count=1&minCudaVersion=13.0', { headers: { Authorization: 'Bearer ' + rp.key } })).json()
  assert.deepEqual(payload, liveCatalogue)
  assert.deepEqual(offers.filter(row => row.recipe.engine !== 'tensorfold').map(row => row.recipe.id).sort(), ['nemotron35-super-gguf-rtx-pro-6000', 'nemotron35-super-nvfp4-rtx-pro-6000', 'qwen38-27b-rtx-pro-6000'])
  assert.deepEqual(offers.filter(row => row.recipe.engine === 'tensorfold').map(row => row.recipe.id).sort(), ['tensorfold-nemotron-lightning-a100', 'tensorfold-nemotron-lightning-rtx-pro-6000', 'tensorfold-qwen35-2b-a100', 'tensorfold-qwen35-2b-rtx-pro-6000', 'tensorfold-qwen38-27b-a100', 'tensorfold-qwen38-27b-rtx-pro-6000'])
  check('catalogue is the live snapshot, including zero Secure prices and the live RTX PRO 6000 name', liveCatalogue.gpus.some((gpu: any) => gpu.price.secure === 0) && offers.filter(row => row.recipe.engine !== 'tensorfold').every(row => row.price === 2.49) && offers.filter(row => row.recipe.engine === 'tensorfold').every(row => row.price === (row.gpuId.includes('A100') ? 1.79 : 2.49)))
  check('no paid action before price confirmation', rp.state.creates === 0)
  await choose('UD-Q3_K_XL'); await screen('Choose a GPU shape'); await choose('UD-Q3_K_XL'); await screen('Confirm the hourly price'); await screen('Weights:'); check('rental consent omits engine-build narration', !m!.screen().includes('no engine build') && !m!.screen().includes('20–90')); await choose('Confirm $2.49/hr')
  check('rental is recorded before popup dismissal', await waitFor(() => hostRecords().length === 1, 15000))
  const id = hostRecords()[0]!.id; workers.add(id)
  const generation = readHostRecord(id)!.generation
  m.push(KEY.esc)
  check('Escape closes the popup immediately', await waitFor(() => !popup.isSettingsPopupOpen(), 5000))
  check('the built daemon starts a detached setup worker after Escape', await waitFor(() => readHostRecord(id)?.jobState === 'running', 20000))
  const service = reconcileRecord(join(f.home, 'host'), 'host-' + id)!
  check('setup lives in the project Service owner, not the popup process', service.spec.lifecycle === 'project' && service.pid !== process.pid && service.pid !== daemon!.pid)
  check('worker advances and tails the engine log while popup is closed', await waitFor(() => readHostRecord(id)?.step?.startsWith('downloading weights') ?? false, 15000))
  open(); await screen('Where should the model run?'); await choose(id); await screen('Machine controls'); await screen('downloading weights on the machine'); await screen('so far')
  await capture('01-mid-job')
  check('reopening shows live progress without restarting', readHostRecord(id)!.generation === generation && readHostRecord(id)!.jobState === 'running')
  m.push('\x1b[<0;1;44M\x1b[<0;1;44m')
  check('click outside closes only the window', await waitFor(() => !popup.isSettingsPopupOpen(), 5000))
  check('outside click leaves the job running', readHostRecord(id)!.jobState === 'running')
  daemon!.kill('SIGTERM')
  check('daemon exits for the restart test', await waitFor(() => daemon!.exitCode !== null || daemon!.signalCode !== null, 15000))
  check('project-owned setup survives even its launching daemon exiting', reconcileRecord(join(f.home, 'host'), 'host-' + id)?.pid === service.pid)
  daemonLog = ''; startDaemon(); check('replacement daemon starts', await waitFor(() => daemonLog.includes('control socket up'), 20000))
  config.hold = false; config.log += 'MERCURY_STEP starting engine\n'; save()
  check('closed popup job reaches ready on the built worker', await waitFor(() => readHostRecord(id)?.jobState === 'ready', 25000))
  const ready = readHostRecord(id)!
  assert.deepEqual(ready.steps!.filter(row => !row.step.startsWith('downloading weights on the machine ·') && !row.step.startsWith('tunnel on ')).map(row => row.step), ['waiting for SSH', 'checking engine', 'using prebuilt engine', 'downloading weights on the machine', 'starting engine', 'ready'])
  check('durable step sequence and local log survive runner ownership changes', readFileSync(ready.log!, 'utf8').includes('fixture weights are downloading'))
  const settings = JSON.parse(readFileSync(join(f.home, 'settings.json'), 'utf8'))
  const { getContextWindowForModel } = await import('../../src/models/facts/capabilities.ts')
  check('background registration keeps the llama.cpp dialect', settings.compatProvider[ready.provider!].dialect === 'llamacpp')
  await refreshCompatCatalogues({ force: true })
  check('/model can enumerate the registered server and per-slot context window through the settings watcher', await waitFor(() => namedCompatModelOptions().some(row => row.value === 'compat/' + ready.provider + '/' + f.model) && getContextWindowForModel('compat/' + ready.provider + '/' + f.model) === 131072, 10000))
  resetCommandQueue(); deliverHostNotices('other-session')
  check('notice is addressed to the renting session, not the focused stranger', getCommandQueue().length === 0)
  deliverHostNotices('rental-session')
  check('ready notice reaches the session completion channel', getCommandQueue().some(row => row.mode === 'task-notification' && String(row.value).includes('ready · /model') && String(row.value).includes('/model compat/' + ready.provider + '/') && String(row.value).includes('so far')))
  deliverHostNotices('rental-session'); check('one ready notice, not one per popup open', getCommandQueue().length === 1)
  open(); await screen('Where should the model run?'); await choose(id); await screen('ready'); await capture('02-ready')
  await choose('Stop ·'); await screen('Confirm stop'); check('Stop has a separate confirmation', rp.state.stops === 0)
  await choose('Confirm stop'); check('Stop releases compute but retains the pod disk', await waitFor(() => rp.state.stops === 1 && !m!.screen().includes('Confirm stop') && m!.screen().includes('Stopped · compute ended'), 15000) && rp.state.pods.has(id))
  await choose('Terminate'); await screen('Confirm terminate'); check('Terminate has a separate confirmation', rp.state.deletes === 0)
  await choose('Confirm terminate'); await screen('Machine terminated'); m.push(KEY.esc)
  assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'the terminated pod window closes before the next rental opens')
  check('terminated pod is verified absent', !readHostRecord(id) && !rp.state.pods.has(id))
  const stalled = { ...ready, id: 'fixture-stalled', name: 'fixture-stalled', jobState: 'running' as const, generation: 'stall-generation', step: 'building llama.cpp', advancedAt: Date.now() - 250, error: undefined }
  const { writeHostRecord, removeHostRecord } = await import('../../src/models/hosting/store.ts')
  writeHostRecord(stalled)
  await sweepHostJobs({ stallMs: 100, alive: () => true }); deliverHostNotices('rental-session')
  check('stalled progress raises the notice within a scaled window', getCommandQueue().some(row => String(row.value).includes('fixture-stalled · setup stalled at building llama.cpp')))
  patchHostRecord(stalled.id, { generation: 'dead-generation', advancedAt: Date.now() }); await sweepHostJobs({ alive: () => false }); deliverHostNotices('rental-session')
  check('a vanished job reports stalled without waiting ten minutes', readHostRecord(stalled.id)?.jobState === 'failed' && getCommandQueue().filter(row => String(row.value).includes('fixture-stalled · setup stalled')).length === 2)
  removeHostRecord(stalled.id)
  const dropped = { ...ready, id: 'fixture-dropped', name: 'fixture-dropped', jobState: 'ready' as const, generation: 'dropped-generation', step: 'ready', advancedAt: Date.now(), error: undefined }
  writeHostRecord(dropped)
  await sweepHostJobs({ alive: () => false }); deliverHostNotices('rental-session')
  const droppedWords = getCommandQueue().map(row => String(row.value)).find(words => words.includes('fixture-dropped')) ?? ''
  check('a job process that ends after READY says the tunnel is down, that the pod still bills, and how to reconnect — never "setup stalled at ready"', readHostRecord(dropped.id)?.jobState === 'failed' && droppedWords.includes('the tunnel to the pod closed') && droppedWords.includes('it bills $' + dropped.price.toFixed(2) + '/hr while it runs') && droppedWords.includes('Resume to reconnect, Terminate to stop the bill') && !droppedWords.includes('setup stalled at ready'))
  removeHostRecord(dropped.id)
  for (const [name, watchVendors] of [['watch-one', ['vast']], ['watch-three', ['runpod', 'vast', 'lambda']]] as const) {
    writeHostRecord({ ...ready, id: name, name, jobKind: 'watch' as const, jobState: 'running' as const, generation: name + '-generation', step: 'watching for stock', advancedAt: Date.now() - 250, error: undefined, watchVendors: [...watchVendors], provider: undefined })
    await sweepHostJobs({ stallMs: 100, alive: () => true }); deliverHostNotices('rental-session')
    const words = getCommandQueue().map(row => String(row.value)).find(text => text.includes(name + ' · stock watch has not read')) ?? ''
    check('a stalled watch names the stock it stopped reading (' + watchVendors.length + ' provider' + (watchVendors.length === 1 ? '' : 's') + ')', words.includes(watchVendors.length === 1 ? 'has not read Vast.ai’s stock since' : 'has not read any provider’s stock since') && words.includes('/llmhost → Machines I’m paying for → Cancel'))
    removeHostRecord(name)
  }
  config.failLaunch = true; save()
  open(); await screen('Where should the model run?'); await choose('Rent a GPU'); await screen('Optional spending budget'); m.push(KEY.enter); await screen('live Runpod stock'); await choose('UD-Q3_K_XL'); await screen('Choose a GPU shape'); await choose('UD-Q3_K_XL'); await screen('Confirm the hourly price'); await choose('Confirm $2.49/hr')
  check('failure rental recorded', await waitFor(() => hostRecords().length === 1, 15000))
  const failedId = hostRecords()[0]!.id; workers.add(failedId)
  check('outer launch failure pauses durably', await waitFor(() => readHostRecord(failedId)?.jobState === 'paused', 20000))
  check('the guard leaves the paused rental up and billing', readHostRecord(failedId)?.status !== 'TERMINATED' && rp.state.pods.has(failedId) && rp.state.deletes === 1)
  await screen('launch.log'); await screen('setup paused'); await capture('03-launch-failure')
  deliverHostNotices('rental-session')
  check('the launch failure notice names the cause, machine, ongoing bill and both actions', getCommandQueue().some(row => ['launch.log: fixture outer launch permission denied', 'Runpod pod ' + failedId, '$2.49/hr still billing', 'Resume or Terminate in /llmhost'].every(words => String(row.value).includes(words))))
  await choose('Terminate'); await screen('Confirm terminate'); await choose('Confirm terminate'); await screen('Machine terminated')
  check('only the explicit Terminate deletes the paused rental', !rp.state.pods.has(failedId) && rp.state.deletes === 2)
  config.failLaunch = false; save(); m.push(KEY.esc)
  check('the failed rental window closes', await waitFor(() => !popup.isSettingsPopupOpen(), 5000))
  open(); await screen('Where should the model run?'); await choose('Rent a GPU'); await screen('Optional spending budget'); m.push(KEY.enter); await screen('live Runpod stock'); await choose('UD-Q3_K_XL'); await screen('Choose a GPU shape'); await choose('UD-Q3_K_XL'); await screen('Confirm the hourly price'); await choose('Confirm $2.49/hr')
  check('a fresh explicitly confirmed rental reaches ready after the failed pod was deleted', await waitFor(() => hostRecords().some(row => row.id !== failedId && row.jobState === 'ready'), 25000) && rp.state.creates === 3)
  workers.add(hostRecords().find(row => row.id !== failedId && row.jobState === 'ready')!.id)
  await choose('Terminate'); await screen('Confirm terminate'); await choose('Confirm terminate'); await screen('Machine terminated'); m.push(KEY.esc)
  check('the pod window closes before the watch leg', await waitFor(() => !popup.isSettingsPopupOpen(), 5000))
  const watchRoad = createHostRoad({ apiBaseUrl: rp.baseUrl, sessionId: 'rental-session', pauseMs: 200 })
  rp.state.noStock = true
  popup.openSettingsPopup(llmHostPopupRequest(watchRoad))
  await screen('Where should the model run?'); await choose('Rent a GPU'); await screen('Optional spending budget'); m.push(KEY.enter)
  await screen('live Runpod stock'); await choose('GLM-5.3-Flash'); await screen('Watch for stock and rent at this price or less ($8.99/hr)'); await choose('Watch for stock and rent at this price or less')
  await screen('Cancel · stop watching for stock'); m.push(KEY.esc)
  check('Escape closes the watch window and leaves the watch running', await waitFor(() => !popup.isSettingsPopupOpen(), 5000) && hostRecords().filter(row => row.jobKind === 'watch').length === 1)
  const watch = hostRecords().find(row => row.jobKind === 'watch')!; workers.add(watch.id)
  check('the built daemon runs the stock watch as a project service', await waitFor(() => readHostRecord(watch.id)?.jobState === 'running', 20000) && reconcileRecord(join(f.home, 'host'), 'host-' + watch.id)?.spec.lifecycle === 'project')
  const watchService = reconcileRecord(join(f.home, 'host'), 'host-' + watch.id)!
  const readsBeforeRestart = rp.state.catalogReads
  check('the watch polls Runpod while no window is open', await waitFor(() => rp.state.catalogReads >= readsBeforeRestart + 3, 15000))
  daemon!.kill('SIGTERM')
  check('daemon exits under a running watch', await waitFor(() => daemon!.exitCode !== null || daemon!.signalCode !== null, 15000))
  const readsWithoutDaemon = rp.state.catalogReads
  check('the watch survives its daemon: same process, same generation, still polling', await waitFor(() => rp.state.catalogReads >= readsWithoutDaemon + 3, 15000) && reconcileRecord(join(f.home, 'host'), 'host-' + watch.id)?.pid === watchService.pid && readHostRecord(watch.id)?.generation === watch.generation && readHostRecord(watch.id)?.jobState === 'running')
  daemonLog = ''; startDaemon(); check('replacement daemon starts under the watch', await waitFor(() => daemonLog.includes('control socket up'), 20000))
  resetCommandQueue()
  rp.state.noStock = false; rp.state.stockAfterReads = rp.state.catalogReads
  check('after the restart the watch rents on the first stocked read and the replacement daemon runs its setup to ready', await waitFor(() => hostRecords().some(row => row.watchedFrom === watch.id && row.jobState === 'ready'), 30000))
  const rented = hostRecords().find(row => row.watchedFrom === watch.id)!; workers.add(rented.id)
  check('the watch-rented pod is recorded like a door rental and its setup runs in its own project service', rented.sessionId === 'rental-session' && rented.sshKey === join(f.home, 'host', 'keys', 'id_ed25519') && rented.workspace === process.cwd() && reconcileRecord(join(f.home, 'host'), 'host-' + rented.id)?.spec.lifecycle === 'project' && !readHostRecord(watch.id) && rp.state.creates === 4)
  deliverHostNotices('rental-session')
  const { taskNoticeBlock } = await import('../../src/engine/message-shapes/noticeRows.ts')
  const { isHeldNotice } = await import('../../src/screen/composer/input-core/command-queue.ts')
  check('the rented notice reaches the renting session on the settled-task road', getCommandQueue().some(row => isHeldNotice(row) && taskNoticeBlock(String(row.value))?.lines.join('\n') === 'Rented GLM-5.3-Flash · 1× B300 · $8.99/hr in EU-NL-1 · setting up'))
  open(); await screen('Where should the model run?'); await choose(rented.id); await screen('Machine controls'); await choose('Terminate'); await screen('Confirm terminate'); await choose('Confirm terminate'); await screen('Machine terminated')
  rp.state.stockAfterReads = 0
  const calls = readFileSync(join(f.home, 'ssh-fixture-calls.jsonl'), 'utf8')
  check('detached image workers send no source-build command', !calls.includes('cmake') && !calls.includes('git clone') && calls.includes('MERCURY_PREBUILT_ENGINE') && calls.includes('llama-server'))
  check('API key never appears in command, URL, log, settings or pod record', !calls.includes(rp.key) && !JSON.stringify(rp.requests).includes(rp.key) && !JSON.stringify(settings).includes(rp.key) && !JSON.stringify(ready).includes(rp.key))
  console.log('HOST JOB DRIVE GREEN — ' + checks + ' checks; built daemon + project worker, real popup, live-shape REST fixture and SSH process shim; zero billable calls')
} finally {
  m?.unmount()
  for (const id of workers) await stopHostSetup(id)
  daemon?.kill('SIGTERM')
  if (daemon) await waitFor(() => daemon!.exitCode !== null || daemon!.signalCode !== null, 15000)
  if (frames) writeFileSync(join(frames, 'daemon.log'), daemonLog)
  await settingsChangeDetector.dispose()
  await rp.close(); f.close()
  if (previousRecipes === undefined) delete process.env.MERCURY_HOST_RECIPES_FILE
  else process.env.MERCURY_HOST_RECIPES_FILE = previousRecipes
}
