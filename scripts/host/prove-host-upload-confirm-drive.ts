import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { vastFixture } from './vastFixture.mjs'
import { lambdaFixture } from './lambdaFixture.mjs'
import type { LlmHostQuestion } from '../../src/models/llm-host/index.ts'
import { cursorLine, hostListOpen, hostListSettled, modelScreenSettled } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const f = await llmhostFixture()
process.env.HOME = f.home
if (process.platform === 'win32') process.env.USERPROFILE = f.home
const vast = await vastFixture()
const lambda = await lambdaFixture()
const fetchBefore = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (!['127.0.0.1', '[::1]'].includes(url.hostname)) { escaped.push(url.origin); throw new Error('Only loopback fixtures are allowed') }
  return fetchBefore(request)
}, fetchBefore)
let mounted: Mounted | undefined
try {
  const shipped = JSON.parse(readFileSync(join(f.root, 'assets/host/recipes.json'), 'utf8'))
  const data = Buffer.from('fixture upload weights')
  const digest = createHash('sha256').update(data).digest('hex')
  const recipe = { ...shipped.recipes.find((row: any) => row.id === 'gpt-oss-120b-h100'), id: 'upload-fixture', label: 'Upload fixture · MXFP4', model: 'fixture/upload', weightsGb: data.length / 1e9, weightManifest: { model: 'fixture/upload', include: '', revision: 'a'.repeat(40), files: [{ path: 'weights.bin', size: data.length, sha256: digest }] } }
  const file = join(f.home, 'recipes.json')
  writeFileSync(file, JSON.stringify({ version: shipped.version, publishedAt: shipped.publishedAt, recipes: [recipe] }))
  process.env.MERCURY_HOST_RECIPES_FILE = file
  vast.state.customOffers = [{ id: 101, gpu_name: 'H100', gpu_ram: 80 * 1024, num_gpus: 1, dph_total: 1.2, verification: 'verified', reliability2: 0.999, reliability: 0.999, direct_port_count: 1, rentable: true, rented: false, cuda_max_good: 13, disk_space: 2000, machine_id: 9101 }]
  const bank = await import('../../src/models/hosting/bank.ts')
  const safe = await import('../../src/models/hosting/keepSafe.ts')
  const folder = bank.rememberBankFolder(join(f.home, 'mercury-model-bank'))
  const path = bank.bankModelFolder(folder, recipe)
  mkdirSync(path)
  writeFileSync(join(path, 'weights.bin'), data)
  writeFileSync(join(path, 'SHA256SUMS'), digest + '  weights.bin\n')
  const { saveVendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  saveVendorKey('vast', vast.key); saveVendorKey('lambda', lambda.key)
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  for (const width of [120, 80]) {
    safe.rememberBankUpload(recipe, undefined)
    let question: LlmHostQuestion | undefined
    const road = createHostRoad({ sessionId: 'upload-' + width, vendorApiBaseUrls: { vast: vast.baseUrl, lambda: lambda.baseUrl }, runner: { run: async () => { throw new Error('No process is needed') }, tunnel: () => { throw new Error('No tunnel is needed') } }, startJob: () => { throw new Error('No rental is allowed') } })
    const height = width === 80 ? 24 : 40
    mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width, height }, React.createElement(SettingsPopupSlot)))), width, height)
    const screen = () => mounted!.screen()
    const step = async (name: string) => assert.ok(await waitFor(() => question?.step === name && (name === 'door-models' ? hostListSettled(question.list) && cursorLine(mounted!) !== '' : (name !== 'door-model' || modelScreenSettled(question)) && screen().includes(question.title.slice(0, 20))), 15000), name + '\n' + screen())
    const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
    const choose = async (value: string) => {
      const row = question!.rows!.find(row => row.value === value)
      assert.ok(row, value)
      const title = row.label.split('\n').at(-1)!.slice(0, 22)
      for (const key of [KEY.down, KEY.up]) for (let i = 0; i < 30 && !selected().includes(title); i++) { const before = selected(); mounted!.push(key); if (!await waitFor(() => selected() !== before, 500)) break }
      assert.ok(selected().includes(title), value + '\n' + screen())
      mounted!.push(KEY.enter)
    }
    const open = async () => { popup.openSettingsPopup(llmHostPopupRequest((ask, emit, signal) => road(plan => { question = plan; return ask(plan) }, emit, signal))); await step('door-models'); assert.ok(await hostListOpen(mounted!, 'Upload fixture'), 'the list opens Upload fixture\n' + screen()); await step('door-model') }
    const close = async () => { mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'upload-confirm settings popup did not close within 5000ms after Esc; check host popup close handler') }
    await open()
    mounted!.push('k'); await step('bank-keep-safe')
    await choose('upload'); await step('bank-upload-speed'); mounted!.push('25'); assert.ok(await waitFor(() => screen().includes('25'), 3000), `bank-upload-speed input did not paint '25' within 3000ms; check host bank upload prompt`); mounted!.push(KEY.enter)
    await step('bank-upload-confirm')
    assert.ok(question!.willRun.includes('bills throughout the upload'), `bank-upload-confirm missing billing notice (willRun=${String(question!.willRun).slice(0, 140)}); check host bank upload confirm`)
    await choose('upload'); await step('door-model')
    assert.equal(safe.bankUploadPreference(recipe)?.bytesPerSecond, 25e6 / 8)
    for (const label of ['Vast.ai', 'Lambda']) {
      const row = question!.rows!.find(row => row.label.startsWith('Rent · ' + label))!
      assert.ok(row, `door-model rows missing Rent · ${label} option (rows=${question!.rows!.map(r => r.label).join('; ').slice(0, 180)}); check host rental rows`)
      assert.ok(row.label.includes('1× H100 · $') && row.label.includes('/hr') && !/uploads|downloads/.test(row.label), 'the rental row names its shape and hourly price without transfer narration')
      assert.ok(question!.found.includes('WEIGHTS · 0 KB · banked on ' + join('~', 'mercury-model-bank')), 'the weights summary names the banked files without promising a download')
      await choose(row.value); await step('rent-confirm')
      assert.equal(question!.rows!.find(row => row.value === 'weights-source')!.label, 'Weights: Bank · ' + join('~', 'mercury-model-bank') + ' · upload ' + safe.bankUploadEstimate(recipe) + ' — change', 'the confirmation weights row matches the saved upload choice')
      assert.ok(question!.willRun.includes('Billing starts now and continues after closing.'), 'the upload confirmation says when billing starts')
      assert.equal(vast.state.creates + lambda.state.creates, 0)
      await close(); await open()
    }
    await close()
    const volumes = await import('../../src/models/hosting/volumes.ts')
    for (const [state, machineId, sourceWords] of [['preparing', 9101, 'Weights: Vast.ai volume 20199999 · machine 9101 · downloads first'], ['kept', 9101, 'Weights: Vast.ai volume 20199999 · machine 9101 · ~'], ['kept', 9999, 'Weights: Bank · ' + join('~', 'mercury-model-bank') + ' · upload ']] as const) {
      vast.state.volumes.set(20199999, { id: 20199999, label: 'fixture-kept', machine_id: machineId, disk_space: 20, storage_cost: 0.2, status: 'active', start_date: 1792490400 })
      volumes.writeKeptVolume({ id: '20199999', name: 'fixture-kept', model: recipe.model, include: '', recipeRow: recipe, kind: 'vast', machineId, dataCenter: 'Vast.ai machine ' + machineId, size: 20, price: 4, storageCost: 0.2, createdAt: new Date().toISOString(), state })
      await open()
      const row = question!.rows!.find(row => row.label.startsWith('Rent · Vast.ai'))!
      assert.ok(row.label.includes('1× H100 · $') && row.label.includes('machine 9101') && !/uploads|downloads|boots/.test(row.label), 'the rental row keeps the machine and price without transfer narration')
      await choose(row.value); await step('rent-confirm')
      const source = question!.rows!.find(row => row.value === 'weights-source')!.label
      assert.ok(source.startsWith(sourceWords), source)
      if (machineId === 9101) assert.ok(source.includes('$4.00/month') && (state === 'preparing' || / · ~\d+ min/.test(source)), 'the selected volume names its bill and either download or boot time')
      if (machineId === 9999) assert.ok(question!.lines!.some(line => line.includes('lives on machine 9999, not this one (9101); it stays there and bills')), 'the confirmation keeps the other machine’s volume bill visible')
      assert.equal(vast.state.creates + lambda.state.creates, 0)
      await close()
    }
    vast.state.volumes.clear(); volumes.removeKeptVolumeRecord('20199999')
    mounted.unmount(); mounted = undefined
    console.log('PASS k keep safe on the fresh model and saved first-boot upload confirms for Vast.ai/Lambda at ' + width + ' columns; no rentals')
  }
  assert.equal(escaped.length, 0)
} finally { mounted?.unmount(); await vast.close(); await lambda.close(); f.close(); globalThis.fetch = fetchBefore }
