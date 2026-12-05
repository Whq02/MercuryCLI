import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinSourceRef, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, liveCatalogue } from './runpodFixture.mjs'
import { hfFixture, fixtureRepos } from './hfFixture.mjs'
import type { LlmHostQuestion } from '../../src/models/llm-host/index.ts'
import { cursorLine, hostListFocus, hostListRow, hostListSettled, hostListType, lineShows } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
pinSourceRef()
const f = await llmhostFixture()
process.env.HOME = f.home
const rp = await runpodFixture()
const hf = await hfFixture()
process.env.MERCURY_HOST_HF_API_BASE = hf.baseUrl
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
  const base = shipped.recipes.find((row: any) => row.id === 'deepseek41-b200')
  const privateName = 'DeepSeek-V4.1-Flash UNCENSORED (dealignai)'
  const foundName = 'dealignai/DeepSeek-V4.1-Flash-1017-EXL3-2.9bpw-UNCENSORED'
  const privateRow = { ...base, id: 'private-deepseek', label: privateName, model: 'fixture/private-deepseek', verified: { by: 'documented', on: '2026-10-22', source: 'https://huggingface.co/fixture/private-deepseek' } }
  const unverified = { ...base, id: 'saved-search-deepseek', label: foundName + ' · EXL3', model: foundName, gpu: 'H100', count: 1, vramGb: 80, verified: { by: 'unverified', on: '2026-10-22', source: 'https://huggingface.co/' + foundName, note: "derived from the repo's config and file list; nobody has booted this recipe" }, verification: 'unverified · derived from the repo · vLLM (EXL3) · not booted' }
  const measured = { ...privateRow, id: 'measured-deepseek', label: 'DeepSeek measured', model: 'fixture/measured-deepseek', verified: { ...privateRow.verified, by: 'measured' } }
  const inStock = { ...privateRow, id: 'documented-in-stock', label: 'DeepSeek documented stock', model: 'fixture/documented-stock', gpu: 'H100', count: 2, vramGb: 80 }
  const privateUnverified = { ...privateRow, id: 'private-unverified', label: 'DeepSeek private experiment', verified: { ...privateRow.verified, by: 'unverified' } }
  const recipeFile = join(f.home, 'recipes.json')
  writeFileSync(recipeFile, JSON.stringify({ version: shipped.version, publishedAt: shipped.publishedAt, recipes: [unverified, privateRow, measured, inStock, privateUnverified] }))
  process.env.MERCURY_HOST_RECIPES_FILE = recipeFile
  rp.state.customGpus = [{ ...liveCatalogue.gpus.find((row: any) => row.id === 'NVIDIA H100 80GB HBM3'), availability: 'HIGH', dataCenters: [{ id: 'EU-NL-1', availability: 'HIGH' }] }]
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { writeStoredRunpodApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { derivedHfRecipe, forgetDerivedHfRecipes } = await import('../../src/models/hosting/hfRecipes.ts')
  const { forgetSessionHostRecipes } = await import('../../src/models/hosting/recipesFile.ts')
  writeStoredRunpodApiKey(rp.key)
  const frameAt = process.argv.indexOf('--frames')
  const frames = frameAt < 0 ? undefined : process.argv[frameAt + 1]
  if (frames) mkdirSync(frames, { recursive: true })
  for (const width of [120, 80]) {
    forgetDerivedHfRecipes(); forgetSessionHostRecipes()
    let question: LlmHostQuestion | undefined
    const implementation = createHostRoad({ apiBaseUrl: rp.baseUrl, sessionId: 'trust-' + width, runner: { run: async () => '', tunnel: () => { throw new Error('No tunnel is needed') } }, startJob: () => { throw new Error('No rental is allowed') } })
    const height = width === 80 ? 24 : 40
    mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width, height }, React.createElement(SettingsPopupSlot)))), width, height)
    popup.openSettingsPopup(llmHostPopupRequest((ask, emit, signal) => implementation(plan => { question = plan; return ask(plan) }, emit, signal)))
    const screen = () => mounted!.screen()
    const flat = () => screen().replace(/[│\s]+/g, ' ')
    const step = async (value: string) => assert.ok(await waitFor(() => question?.step === value && screen().includes(question.title.slice(0, 20)), 15000), value + '\n' + screen())
    const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
    const select = async (value: string) => {
      const row = question!.rows!.find(row => row.value === value)
      assert.ok(row, value)
      const title = row.label.split('\n').at(-1)!.slice(0, 28)
      for (const key of [KEY.down, KEY.up]) for (let n = 0; n < 30 && !selected().includes(title); n++) { const before = selected(); mounted!.push(key); if (!await waitFor(() => selected() !== before, 1000)) break }
      assert.ok(selected().includes(title), value + '\n' + screen())
    }
    const choose = async (value: string) => { await select(value); mounted!.push(KEY.enter) }
    const capture = async (name: string) => {
      if (!frames) return
      writeFileSync(join(frames, width + '-' + name + '.txt'), screen())
      const grid = mounted!.lines().map(line => Array.from(line.padEnd(width)).map(c => ({ c, bg: 'default', fg: 'default', bold: false })))
      const file = join(frames, width + '-' + name + '.json')
      writeFileSync(file, JSON.stringify({ grid, cols: width, rows: height }))
      const { gridToPng } = await import('../ui/gridToPng.ts')
      await gridToPng(file, join(frames, width + '-' + name + '.png'))
    }
    assert.ok(await waitFor(() => question?.step === 'door-models' && hostListSettled(question.list) && cursorLine(mounted!) !== '', 15000), 'door-models\n' + screen())
    const list = () => question?.step === 'door-models' ? question.list : undefined
    const runpod = () => list()!.groups.find(group => group.id === 'host:runpod')!
    const listOn = async (value: string) => { const row = hostListRow(list(), value); assert.ok(row, value + '\n' + screen()); assert.ok(await hostListFocus(mounted!, () => lineShows(mounted!, hostListRow(list(), value)?.line ?? '\u0000')), 'the cursor reaches ' + value + '\n' + screen()) }
    assert.ok(list()!.groups.find(group => group.id === 'host:more')!.rows.some(row => row.value === 'keys'), 'the vendor keys stand under MORE')
    const modelRows = runpod().rows
    const own = [foundName, inStock.label, measured.label, privateName, privateUnverified.label]
    assert.deepEqual(modelRows.map(row => row.name).filter(name => own.includes(name)), own, 'the private models keep their order inside RUNPOD: in stock by price, then no stock by tier, the unverified one last')
    assert.ok(modelRows.length > own.length && modelRows.at(-1)!.name === privateUnverified.label, 'the shipped models are listed beside the private ones and the unverified private model closes the list')
    const stocked = modelRows.filter(row => row.dim !== true)
    const priceOf = (row: { price: string }): number => Number(/\$([\d.]+)\/hr/.exec(row.price)?.[1])
    assert.ok(stocked.length >= 3 && modelRows.slice(0, stocked.length).every(row => row.dim !== true) && modelRows.slice(stocked.length).every(row => row.weights === 'out of stock') && stocked.every((row, index) => index === 0 || priceOf(row) >= priceOf(stocked[index - 1]!)), 'in-stock rows lead by price and out-of-stock rows follow')
    const tied = stocked.filter(row => priceOf(row) === priceOf(stocked.find(row => row.name === foundName)!))
    assert.ok(tied.length >= 2 && tied.at(-1)!.name === foundName && !tied[0]!.line.includes(' · private · '), 'tier only breaks ties: at one price a shipped recipe leads and the unverified one closes')
    assert.ok(modelRows.every(row => !/\b(measured|documented|community|unverified|verified)\b/i.test(row.line.slice(row.line.indexOf(' · ') + 3))), 'model descriptions carry no verification tier')
    assert.ok(cursorLine(mounted!).includes(stocked[0]!.name.slice(0, 12)), 'the cursor opens on the cheapest in-stock model\n' + screen())
    await listOn(stocked.find(row => row.name === foundName)!.value)
    assert.ok(flat().includes('EXL3') && !flat().includes('not booted by Mercury'), 'saved rows retain format without provenance\n' + screen())
    await capture('saved-search')
    assert.ok(await hostListType(mounted!, 'deepseek'), 'the search shows deepseek\n' + screen())
    assert.ok(await waitFor(() => hostListRow(list(), 'hf:' + fixtureRepos.gguf.id) !== undefined, 15000), `HF live search did not list hf:${fixtureRepos.gguf.id} within 15000ms; check host model trust search`)
    const groups = list()!.groups.map(group => group.id)
    assert.ok(groups.includes('host:runpod') && groups.indexOf('host:runpod') < groups.indexOf('host:hf') && runpod().rows.some(row => row.name === privateName), `account row ${privateName} did not sort ahead of hf:${fixtureRepos.gguf.id}; check host model sort order`)
    await listOn('hf:' + fixtureRepos.gguf.id)
    assert.ok(flat().includes('GGUF Q4_K_M') && !flat().includes('not booted by Mercury'), `live search row missing GGUF Q4_K_M format or showed provenance stamp (width=${width}); check host model row formatting`)
    await capture('live-search')
    mounted!.push(KEY.enter); await step('door-model')
    assert.equal(derivedHfRecipe(fixtureRepos.gguf.id)!.recipe.label, fixtureRepos.gguf.id + ' · GGUF Q4_K_M')
    assert.ok(await waitFor(() => question?.rows?.some(row => row.value === 'rent:runpod:0') === true, 15000), 'the model screen offers Runpod once its stock answers\n' + screen())
    await choose('rent:runpod:0'); await step('rent-confirm')
    assert.ok(question!.found.includes('GGUF Q4_K_M') && !question!.found.includes('not booted by Mercury'), `rent-confirm missing GGUF Q4_K_M or showed provenance stamp (found=${question!.found.slice(0, 160)}); check rent-confirm copy`)
    assert.equal(rp.state.creates, 0)
    await capture('rental-confirm')
    mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), `model-trust popup did not close within 5000ms after Esc (width=${width}); check popup close`); mounted.unmount(); mounted = undefined
    console.log('PASS RUNPOD lists its models in stock and price order, ties by tier, with the cheapest selected at ' + width + '; format labels remain, no provenance stamp and nothing rented')
  }
  assert.equal(escaped.length, 0)
} finally { mounted?.unmount(); await rp.close(); await hf.close(); f.close(); globalThis.fetch = fetchBefore }
