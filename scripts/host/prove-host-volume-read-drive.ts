import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinSourceRef, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture } from './runpodFixture.mjs'
import { vastFixture } from './vastFixture.mjs'
import type { LlmHostQuestion } from '../../src/models/llm-host/index.ts'
import { cursorLine, hostListHeading, hostListPick, hostListSettled } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
pinSourceRef()
const f = await llmhostFixture()
process.env.HOME = f.home
const rp = await runpodFixture()
const vast = await vastFixture()
const originalFetch = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (!['127.0.0.1', '[::1]'].includes(url.hostname)) { escaped.push(url.origin); throw new Error('Only loopback fixtures are allowed') }
  return originalFetch(request)
}, originalFetch)
let mounted: Mounted | undefined
try {
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { saveVendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  const { rememberBankFolder } = await import('../../src/models/hosting/bank.ts')
  const { HOST_RECIPES } = await import('../../src/models/hosting/recipes.ts')
  const recipes = join(f.home, 'recipes.json')
  writeFileSync(recipes, JSON.stringify({ version: 2, publishedAt: '2026-10-22', recipes: [HOST_RECIPES.find(row => row.id === 'gpt-oss-120b-h100')] }))
  process.env.MERCURY_HOST_RECIPES_FILE = recipes
  rememberBankFolder(join(f.home, 'mercury-model-bank'))
  const frameAt = process.argv.indexOf('--frames')
  const frames = frameAt < 0 ? undefined : process.argv[frameAt + 1]
  if (frames) mkdirSync(frames, { recursive: true })
  for (const width of [120, 80]) for (const [vendor, label, fixture] of [['runpod', 'Runpod', rp], ['vast', 'Vast.ai', vast]] as const) {
    saveVendorKey('runpod', null)
    saveVendorKey('vast', null)
    saveVendorKey(vendor, 'fixture-rejected-' + width + '-' + vendor)
    let question: LlmHostQuestion | undefined
    const notices: string[] = []
    const implementation = createHostRoad({ apiBaseUrl: rp.baseUrl, vendorApiBaseUrls: { vast: vast.baseUrl }, sessionId: 'volume-reads-' + width + '-' + vendor, runner: { run: async () => '', tunnel: () => { throw new Error('No tunnel is needed') } } })
    const height = width === 120 ? 40 : 24
    mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width, height }, React.createElement(SettingsPopupSlot)))), width, height)
    const screen = () => mounted!.screen()
    const flat = () => screen().replace(/[│\s]+/g, ' ')
    const step = async (name: string) => assert.ok(await waitFor(() => question?.step === name && (name === 'door-models' ? hostListSettled(question.list) && cursorLine(mounted!) !== '' : screen().includes(question.title.slice(0, 20))), 15000), name + '\n' + screen())
    const list = () => question?.step === 'door-models' ? question.list : undefined
    const open = async () => { popup.openSettingsPopup(llmHostPopupRequest((ask, emit, signal) => implementation(plan => { question = plan; return ask(plan) }, event => { notices.push(event.words); emit(event) }, signal))); await step('door-models') }
    const close = async () => { mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), `${label}: settings popup did not close within 5000ms after Esc; check popup close`) }
    const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
    const choose = async (value: string) => {
      const row = question!.rows!.find(row => row.value === value)
      assert.ok(row, value)
      const title = row.label.split('\n').at(-1)!.slice(0, 20)
      for (const key of [KEY.down, KEY.up]) for (let i = 0; i < question!.rows!.length && !selected().includes(title); i++) { const before = selected(); mounted!.push(key); if (!await waitFor(() => selected() !== before, 500)) break }
      assert.ok(selected().includes(title), value + '\n' + screen())
      mounted!.push(KEY.enter)
    }
    const reads = () => fixture.requests.length
    await open()
    const before = reads()
    assert.ok(before > 0, `${label}: opening door-models sent 0 requests to vendor fixture; check host vendor read`)
    assert.ok(await hostListHeading(mounted!, list, 'host:bank'), 'BANK\'s heading opens the Bank\n' + screen()); await step('door-bank')
    const afterBank = reads()
    assert.equal(afterBank, before + 1, label + ' checks volumes independently of the rejected machine read, once')
    assert.equal(notices.length, 0, label + ' has one summary, not a second raw volume notice')
    assert.equal(flat().split(label + ': could not be read (HTTP 401)').length - 1, 1)
    assert.ok(!flat().includes('GET /'), `${label}: door-bank summary leaked raw HTTP request line GET /; check vendor error formatting`)
    await choose('vendor-error:' + vendor); await step('door-vendor-error')
    assert.ok(question!.found.includes('HTTP 401'), `${label}: door-vendor-error detail missing HTTP 401 status (found=${question!.found.slice(0, 140)}); check vendor error view`)
    assert.ok(!question!.found.includes('fixture-rejected'), `${label}: door-vendor-error detail leaked raw rejected API key; check vendor error redaction`)
    await close(); await open(); assert.ok(await hostListPick(mounted!, list, 'pods'), 'RUNNING offers Machines I’m paying for\n' + screen()); await step('paid-pods')
    assert.equal(reads(), afterBank, label + ' paid list must not retry either rejected operation until the credential changes')
    assert.ok(question!.found.includes(label + ': unread'), `${label}: paid-pods summary missing '${label}: unread' status (found=${question!.found.slice(0, 140)}); check paid-pods summary`)
    assert.equal(notices.length, 0)
    if (frames) {
      writeFileSync(join(frames, width + '-' + vendor + '.txt'), screen())
      const grid = mounted!.lines().map(line => Array.from(line.padEnd(width)).map(c => ({ c, bg: 'default', fg: 'default', bold: false })))
      const file = join(frames, width + '-' + vendor + '.json')
      writeFileSync(file, JSON.stringify({ grid, cols: width, rows: height }))
      const { gridToPng } = await import('../ui/gridToPng.ts')
      await gridToPng(file, join(frames, width + '-' + vendor + '.png'))
    }
    await close()
    saveVendorKey(vendor, fixture.key)
    await open(); assert.ok(await hostListHeading(mounted!, list, 'host:bank'), 'BANK\'s heading opens the Bank\n' + screen()); await step('door-bank')
    assert.ok(reads() > before, `${label}: saving valid vendor key did not resume volume reads (reads=${reads()}, before=${before}); check vendor read cache invalidation`)
    assert.ok(!question!.found.includes('could not be read'), `${label}: door-bank still showed 'could not be read' after saving valid key; check vendor read cache`)
    await close(); mounted.unmount(); mounted = undefined
    console.log('PASS ' + label + ' at ' + width + ': machine and volume reads fail independently, each stays parked, HTTP detail preserved, changed key resumes reads')
  }
  assert.equal(escaped.length, 0)
  assert.equal(rp.state.creates + vast.state.creates + rp.state.volumeCreates + vast.state.volumeCreates, 0)
  console.log('HOST VOLUME READ DRIVE GREEN — all reads stayed on loopback; no rentals or volumes created')
} finally { mounted?.unmount(); await rp.close(); await vast.close(); f.close(); globalThis.fetch = originalFetch }
