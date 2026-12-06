import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, fakeSshRunner } from './runpodFixture.mjs'
import { vastFixture } from './vastFixture.mjs'
import { lambdaFixture } from './lambdaFixture.mjs'
import { hfEndpointsFixture } from './hfEndpointsFixture.mjs'
import { hyperstackFixture } from './hyperstackFixture.mjs'
import { verdaFixture } from './verdaFixture.mjs'
import { digitaloceanFixture } from './digitaloceanFixture.mjs'
import { gridToPng } from '../ui/gridToPng.ts'
import { hostListAction, hostListOpen, hostListShown } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const option = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const frames = option('--frames')
if (frames) mkdirSync(frames, { recursive: true })
const f = await llmhostFixture()
const rp = await runpodFixture()
const vast = await vastFixture()
const lambda = await lambdaFixture()
const hf = await hfEndpointsFixture()
const hyperstack = await hyperstackFixture()
const verda = await verdaFixture()
const digitalocean = await digitaloceanFixture()
digitalocean.state.linkOrigin = 'https://api.digitalocean.com'
lambda.state.types.push({ name: 'gpu_1x_rtxpro6000', description: '1x RTX PRO 6000', gpu_description: 'NVIDIA RTX PRO 6000 Blackwell (96 GB)', price_cents_per_hour: 210, specs: { vcpus: 32, memory_gib: 256, storage_gib: 2000, gpus: 1 }, architecture: 'x86_64' })
const nativeFetch = globalThis.fetch
const escaped: string[] = []
let denyVastStock = false
let denyVastPods = false
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  const base = ({ 'https://api.runpod.io': rp.baseUrl.replace('/v2', ''), 'https://console.vast.ai': vast.baseUrl.replace('/api/v0', ''), 'https://cloud.lambda.ai': lambda.baseUrl.replace('/api/v1', ''), 'https://api.endpoints.huggingface.cloud': hf.origin, 'https://huggingface.co': hf.origin, 'https://infrahub-api.nexgencloud.com': hyperstack.origin, 'https://api.verda.com': verda.origin, 'https://api.digitalocean.com': digitalocean.origin } as Record<string, string>)[url.origin]
  if (url.origin === 'https://console.vast.ai' && (denyVastStock && url.pathname === '/api/v0/bundles/' || denyVastPods && url.pathname === '/api/v1/instances/')) return Response.json({ error: 'fixture list unavailable' }, { status: 503 })
  if (base) return nativeFetch(new Request(base + url.pathname + url.search, request))
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') { escaped.push(url.origin); throw new Error('Vendor road proof only permits loopback fixtures') }
  return nativeFetch(input, init)
}, nativeFetch)
let mounted: Mounted | undefined
let ssh: ReturnType<typeof fakeSshRunner> | undefined
let checks = 0
const check = (name: string, truth: unknown) => { assert.ok(truth, name); checks++; console.log('PASS ' + name) }
try {
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { hostRunner } = await import('../../src/models/hosting/ssh.ts')
  const { runHostJob } = await import('../../src/models/hosting/worker.ts')
  const { hostRecords, readHostRecord } = await import('../../src/models/hosting/store.ts')
  const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.ts')
  const { namedCompatModelOptions } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  const { retuneHostEngine, defaultTune } = await import('../../src/models/hosting/tune.ts')
  const { currentHostRecipes } = await import('../../src/models/hosting/recipesFile.ts')
  ssh = fakeSshRunner(f.baseUrl, hostRunner)
  let fail = false
  const runner = { ...ssh.runner, run: async (...args: Parameters<typeof hostRunner.run>) => {
    if (fail && args[0] === 'ssh') throw new Error('fixture setup failure')
    if (args[0] === 'ssh' && args[1].at(-1)?.includes('nvidia-smi')) return 'NVIDIA RTX PRO 6000 Blackwell, 98304\nDOCKER_ENGINE_PRESENT\n'
    return ssh!.runner.run(...args)
  } }
  const jobs: Promise<void>[] = []
  const road = createHostRoad({ vendorApiBaseUrls: { huggingface: hf.baseUrl }, runner, pauseMs: 10, readyTimeoutMs: 2000, sessionId: 'vendor-road-proof', startJob: record => { jobs.push(runHostJob(record.id, record.generation!, { runner, pauseMs: 10, timeoutMs: 2000, keepAlive: false })) } })
  let width = 120
  const open = () => popup.openSettingsPopup(llmHostPopupRequest(road))
  const mount = async (columns: number) => {
    width = columns
    mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(KeybindingSetup, {}, React.createElement(Box, { flexDirection: 'column', width: columns, height: 44 }, React.createElement(SettingsPopupSlot))))), columns, 44)
  }
  const until = async (needle: string) => assert.ok(await waitFor(() => mounted!.screen().includes(needle), 30000), 'screen reaches ' + needle + '\n' + mounted!.screen())
  const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
  const select = async (needle: string, key: string = KEY.down) => {
    for (const way of [key, key === KEY.down ? KEY.up : KEY.down]) {
      for (let n = 0; n < 50 && !selected().includes(needle); n++) {
        const before = selected()
        mounted!.push(way)
        if (!await waitFor(() => selected() !== before, 3000)) break
      }
    }
    assert.ok(selected().includes(needle), 'selection reaches ' + needle + '\n' + mounted!.screen())
  }
  const choose = async (needle: string, key: string = KEY.down) => { await select(needle, key); mounted!.push(KEY.enter) }
  const close = async () => { mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'vendor-road settings popup did not close within 5000ms after Esc; check popup close') }
  const shown = async () => assert.ok(await hostListShown(mounted!), 'the grouped list opens\n' + mounted!.screen())
  const model = async () => { await shown(); assert.ok(await hostListOpen(mounted!, 'Qwen3.8-27B'), 'the list opens Qwen3.8-27B\n' + mounted!.screen()); await until('WEIGHTS') }
  const paid = async () => { await shown(); assert.ok(await hostListAction(mounted!, 'RUNNING', 'Machines I’m paying for →'), 'RUNNING offers Machines I’m paying for →\n' + mounted!.screen()) }
  const capture = async (name: string) => {
    if (!frames) return
    writeFileSync(join(frames, name + '.txt'), mounted!.screen())
    const grid = mounted!.lines().map((line, y) => Array.from(line.padEnd(width)).map((c, x) => { const style = mounted!.styleAt(x, y); return { c, bg: style?.bg ?? 'default', fg: style?.fg ?? 'default', bold: style?.bold ?? false } }))
    const path = join(frames, name + '.json')
    writeFileSync(path, JSON.stringify({ grid, cols: width, rows: 44 }))
    await gridToPng(path, join(frames, name + '.png'))
  }
  open(); await mount(120); await model()
  check('WHERE offers all seven disconnected vendors', ['Connect Runpod', 'Connect Vast.ai', 'Connect Lambda', 'Connect Hugging Face', 'Connect Hyperstack', 'Connect Verda', 'Connect DigitalOcean'].every(label => mounted!.screen().includes(label)))
  const { vendorClient, runpodOnly } = await import('../../src/models/hosting/vendors/client.ts')
  await capture('120-three-vendors')
  await close(); mounted!.unmount(); await mount(80)
  open(); await model(); await capture('80-three-vendors')
  for (const [vendor, label, fixture] of [['vast', 'Vast.ai', vast], ['lambda', 'Lambda', lambda], ['hyperstack', 'Hyperstack', hyperstack], ['verda', 'Verda', verda], ['digitalocean', 'DigitalOcean', digitalocean]] as const) {
    await choose('Connect ' + label); await until(label + ' API key'); mounted!.push(fixture.key); await until('********'); mounted!.push(KEY.enter)
    await until('WEIGHTS'); await select('Rent · ' + label); check(label + ' offers appear after key validation', mounted!.lines().some(line => line.includes('Rent · ' + label) && /\$[\d.]+\/hr/.test(line)))
    if (vendor === 'vast') check('Vast offer rows display their hosting type beside the price', /\$[\d.]+\/hr · (datacenter|community host)/.test(mounted!.screen().replace(/[│\s]+/g, ' ')))
    if (vendor === 'verda' || vendor === 'digitalocean') { await close(); open(); await model(); continue }
    await choose('Rent · ' + label); await until('Confirm the hourly price')
    if (mounted!.screen().includes('Saved quality has no stock')) {
      await choose('Tune:'); await until('QUALITY ·'); mounted!.push(KEY.up); assert.ok(await waitFor(() => selected().includes('1× H200'), 3000), `${label}: Tune quality cursor did not reach 1× H200 within 3000ms (selected=${selected()}); check runTune`); mounted!.push(KEY.enter); await until('CONVERSATIONS × CONTEXT'); mounted!.push(KEY.enter)
      await until('THINKING ·'); mounted!.push(KEY.enter); await until('Confirm tune'); await choose('Confirm · save'); await until('Confirm the hourly price')
    }
    await capture('80-' + vendor + '-confirmation')
    const confirmation = mounted!.screen().replace(/[│\s]+/g, ' ')
    check(label + ' confirms before creating', fixture.state.creates === 0 && confirmation.includes('Billing starts now'))
    check(label + ' says the storage terms and Tune summary once', confirmation.split('Billing starts now').length - 1 === 1 && confirmation.split('Tune:').length - 1 === 1 && confirmation.includes('disk'))
    check(label + ' discloses key registration, storage and failure cleanup', confirmation.includes('SSH key') && confirmation.includes('Terminate') && confirmation.includes('Setup failures pause'))
    await choose('Confirm $'); await until('Machine controls')
    check(label + ' queues and reaches ready', await waitFor(() => hostRecords().some(record => record.vendor === vendor && record.jobState === 'ready'), 30000))
    const record = hostRecords().find(record => record.vendor === vendor)!
    check(label + ' registers its model', Boolean(record.provider) && configuredCompatEndpoints().some(endpoint => endpoint.name === record.provider) && namedCompatModelOptions().some(row => row.value === 'compat/' + record.provider + '/' + f.model))
    check(label + ' saved key routes reads through its own API', (await vendorClient(record).get(record.id)).id === record.id)
    assert.throws(() => runpodOnly(vendorClient(record), 'Fast-load weights disks'), /Runpod-only/)
    assert.throws(() => runpodOnly(vendorClient(record), 'Clusters'), /Runpod-only/)
    check(label + ' explicitly refuses Runpod-only reload, disks and clusters', (await retuneHostEngine(record, defaultTune(currentHostRecipes().find(row => row.id === record.recipe)!), runner)).words.includes('Runpod-only'))
    if (vendor === 'lambda') {
      check('Lambda offers no Stop', !mounted!.screen().includes('Stop ·'))
      check('Lambda waits for cloud-init and launches the recipe in Docker as ubuntu', record.target?.user === 'ubuntu' && ssh!.commands.some((row: any) => row.args?.at(-1)?.includes('cloud-init status --wait')) && ssh!.commands.some((row: any) => row.args?.at(-1)?.includes('docker run --rm --gpus all')))
    } else if (vendor === 'vast') check('Vast uses direct root SSH', record.target?.user === 'root' && record.target?.port === 2222)
    else check(label + ' uses VM startup readiness and Docker without Stop', !mounted!.screen().includes('Stop ·') && record.target?.port === 22 && ssh!.commands.some((row: any) => row.args?.at(-1)?.includes('/workspace/.mercury-vm-ready')) && ssh!.commands.some((row: any) => row.args?.at(-1)?.includes('docker run --rm --gpus all')))
    await choose('Logs'); await until('Engine log'); await until('installing · building llama.cpp · downloading weights')
    check(label + ' Logs shows the engine log from the machine, not the vendor container log', !((fixture as { requests?: { path: string }[] }).requests ?? []).some(row => /logs/.test(row.path)))
    mounted!.push(KEY.esc); await until('Machine controls')
    if (vendor === 'vast') {
      await choose('Stop ·'); await until('Confirm stop'); await choose('Confirm stop'); await until('Stopped · compute ended')
      check('Vast Stop retains the instance and verifies stopped state', vast.state.stops === 1 && vast.state.pods.size === 1 && readHostRecord(record.id)?.status === 'EXITED')
    }
    await close(); open(); await paid(); await until(record.id)
    check('Paid machines use the vendor’s own noun for ' + label, mounted!.screen().includes(label + ' instance ' + record.id))
    await choose(record.id); await until('Machine controls'); await choose('Terminate'); await until('Confirm terminate'); await choose('Confirm terminate'); await until('Machine terminated')
    check(label + ' termination uses the right client and verifies absence', fixture.state.deletes === 1 && fixture.state.pods.size === 0 && !readHostRecord(record.id))
    await close(); open(); await model()
  }
  await choose('Connect Hugging Face'); await until('Use saved sign-in')
  check('HF reuses the existing login door without a new token dialog', mounted!.screen().includes('Hugging Face sign-in') && mounted!.screen().includes('Sign in') && !mounted!.screen().includes('Hugging Face API key'))
  await choose('Sign in'); await until('Sign in with Hugging Face')
  check('HF Connect embeds the existing login choices', mounted!.screen().includes('device code') && mounted!.screen().includes('Paste a token'))
  mounted!.push(KEY.esc); await until('WEIGHTS'); await choose('Connect Hugging Face'); await until('Use saved sign-in')
  const { writeStoredHuggingfaceApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  writeStoredHuggingfaceApiKey(hf.key)
  await choose('Use saved sign-in'); await until('WEIGHTS'); await select('Rent · Hugging Face')
  await capture('80-hf-offer')
  const sshBefore = ssh!.commands.length
  await choose('Rent · Hugging Face'); await until('Confirm the hourly price')
  await capture('80-hf-confirmation')
  const hfConfirm = mounted!.screen().replace(/[│\s]+/g, ' ')
  check('HF confirms managed billing without SSH or disk claims', hf.state.creates === 0 && hfConfirm.includes('billed by the minute') && hfConfirm.includes('No SSH or weights disk') && hfConfirm.includes('Pause ends compute billing'))
  await choose('Confirm $'); await until('Machine controls')
  check('HF popup rental reaches READY on its real managed worker', await waitFor(() => hostRecords().some(row => row.vendor === 'huggingface' && row.jobState === 'ready'), 15000))
  const hfRecord = hostRecords().find(row => row.vendor === 'huggingface')!
  check('HF setup never invokes SSH and registers a compat provider', ssh!.commands.length === sshBefore && configuredCompatEndpoints().some(row => row.name === hfRecord.provider && row.baseUrl === hf.origin + '/v1'))
  await choose('Pause'); await until('Confirm stop'); await choose('Confirm stop'); await until('paused · no compute bills')
  check('HF pause keeps endpoint with no compute bill', hf.state.pauses === 1 && hf.state.pods.size === 1)
  await choose('Resume'); await until('Confirm resume'); await choose('Confirm resume')
  check('HF resume uses the endpoint API', await waitFor(() => hf.state.resumes === 1, 5000))
  await choose('Terminate'); await until('Confirm terminate'); await choose('Confirm terminate'); await until('HF endpoint terminated')
  check('HF terminate verifies absence through its own listing', hf.state.deletes === 1 && hf.state.pods.size === 0 && !readHostRecord(hfRecord.id))
  await close(); open(); await model()
  fail = true
  await choose('Rent · Vast.ai'); await until('Confirm the hourly price'); await choose('Confirm $')
  check('Failed Vast setup pauses with the instance still billing', await waitFor(() => hostRecords().some(row => row.vendor === 'vast' && row.jobState === 'paused'), 15000) && vast.state.deletes === 1 && vast.state.pods.size === 1)
  await Promise.all(jobs)
  check('Failed Vast setup names the cause, bill and both choices', hostRecords().some(row => row.vendor === 'vast' && row.jobState === 'paused' && row.error?.includes('fixture setup failure') && row.error.includes('/hr still billing') && row.error.includes('Resume or Terminate in /llmhost')))
  await choose('Terminate'); await until('Confirm terminate'); await choose('Confirm terminate'); await until('Machine terminated')
  check('the explicit Terminate deletes the paused Vast instance', vast.state.deletes === 2 && vast.state.pods.size === 0)
  await close(); open(); await model()
  await choose('Connect Runpod'); await until('Runpod API key'); mounted!.push(rp.key); await until('********'); mounted!.push(KEY.enter)
  await until('Rent · Vast.ai'); await select('Rent · Runpod')
  for (const label of ['Rent · Runpod', 'Rent · Vast.ai', 'Rent · Lambda', 'Rent · Hugging Face', 'Rent · Hyperstack', 'Rent · Verda', 'Rent · DigitalOcean']) {
    await close(); open(); await model(); await select(label)
    check(label + ' has a selectable WHERE rental row', selected().includes(label))
  }
  await capture('80-connected-three-vendors')
  await close(); mounted!.unmount(); await mount(120)
  open(); await model(); await until('Rent · Runpod'); await capture('120-connected-three-vendors')
  await close(); denyVastStock = true
  open(); await until('VAST.AI · could not be read'); await model()
  check('Unreadable Vast stock keeps the other rental rows', ['Rent · Runpod', 'Rent · Lambda'].every(label => mounted!.screen().includes(label)))
  await close(); denyVastStock = false; denyVastPods = true
  open(); await until('Vast.ai unread')
  await paid(); await until('Vast.ai: unread')
  check('Unreadable paid list is named, not presented as a complete zero', mounted!.screen().includes('Vast.ai: unread'))
  await close(); denyVastPods = false
  open(); await shown(); assert.ok(await hostListAction(mounted!, 'MORE', 'More options →'), 'MORE offers More options →\n' + mounted!.screen()); await until('Where should the model run?'); await choose('Rent a GPU'); await until('Rent from which vendor?')
  check('Other options offer all seven vendors', ['Runpod', 'Vast.ai', 'Lambda', 'Hugging Face', 'Hyperstack', 'Verda', 'DigitalOcean'].every(label => mounted!.screen().includes(label)))
  await choose('Lambda'); await until('Optional spending budget'); mounted!.push(KEY.enter); await until('live Lambda stock')
  check('Where-first Lambda stock is never labelled Runpod or Secure Cloud', !mounted!.screen().includes('Secure Cloud') && !mounted!.screen().includes('live Runpod stock'))
  await close()
  writeFileSync(join(f.home, 'host', 'pods', 'old-record.json'), JSON.stringify({ id: 'old-record', name: 'old', recipe: 'qwen38-27b-rtx-pro-6000', price: 1, startedAt: new Date().toISOString(), status: 'EXITED' }))
  check('Records without a vendor read as Runpod', readHostRecord('old-record')?.vendor === 'runpod')
  check('No Runpod create or cleanup is used for other vendors', rp.state.creates === 0 && rp.state.deletes === 0)
  check('All network requests stay on loopback fixtures', escaped.length === 0)
  console.log('VENDOR ROAD DRIVE GREEN — ' + checks + ' checks; real popup, seven fixture providers, setup workers and model registration; zero billable calls')
} finally { mounted?.unmount(); (await import('../../src/screen/keys/loadUserBindings.ts')).disposeKeybindingWatcher(); ssh?.close(); await rp.close(); await vast.close(); await lambda.close(); await hf.close(); await hyperstack.close(); await verda.close(); await digitalocean.close(); f.close(); globalThis.fetch = nativeFetch }
