import '../lib/hermetic.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { runpodFixture, liveCatalogue } from './runpodFixture.mjs'
import { hfFixture } from './hfFixture.mjs'
import { gridToPng } from '../ui/gridToPng.ts'
import { cursorLine, hostListPick, hostListSettled, hostListType, searchLine } from './hostList.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
delete process.env.MERCURY_HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.BROWSER = '/usr/bin/true'
delete process.env.HF_TOKEN
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const option = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const frames = option('--frames')
if (frames) mkdirSync(frames, { recursive: true })
const rp = await runpodFixture()
const hf = await hfFixture()
process.env.MERCURY_HOST_HF_API_BASE = hf.baseUrl
const nativeFetch = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.origin === 'https://api.runpod.io') return nativeFetch(new Request(rp.baseUrl.replace('/v2', '') + url.pathname + url.search, request))
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') { escaped.push(url.origin); throw new Error('Search proof only permits loopback fixtures') }
  return nativeFetch(request)
}, nativeFetch)
let mounted: Mounted | undefined
let checks = 0
const check = (name: string, truth: unknown) => { assert.ok(truth, name + ' (change the popup in src/commands/llmhost/llmhost.tsx or the search rows in src/models/hosting/hfRecipes.ts so this holds)' + (mounted ? '\n' + mounted.screen() : '')); checks++; console.log('PASS ' + name) }
try {
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { writeStoredRunpodApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { HF_OFFLINE_WORDS, HF_GATED_WORDS, HF_NOT_CHAT_WORDS } = await import('../../src/models/hosting/hfRecipes.ts')
  const { LLM_HOST_WORDS } = await import('../../src/commands/llmhost/words.ts')
  writeStoredRunpodApiKey(rp.key)
  const h100 = liveCatalogue.gpus.find((row: any) => row.id === 'NVIDIA H100 80GB HBM3')!
  const b200 = liveCatalogue.gpus.find((row: any) => row.id === 'NVIDIA B200')!
  rp.state.customGpus = [{ ...h100, availability: 'HIGH', dataCenters: [{ id: 'EU-NL-1', availability: 'HIGH' }] }, { ...b200, availability: 'HIGH', dataCenters: [{ id: 'EU-NL-1', availability: 'HIGH' }] }]
  const queued: string[] = []
  const road = createHostRoad({ apiBaseUrl: rp.baseUrl, sessionId: 'search-proof', startJob: record => { queued.push(record.id) } })
  let question: import('../../src/models/llm-host/index.ts').LlmHostQuestion | undefined
  let width = 120
  const open = () => { question = undefined; popup.openSettingsPopup(llmHostPopupRequest((ask, emit, signal) => road(plan => { question = plan; return ask(plan) }, emit, signal))) }
  const list = () => question?.step === 'door-models' ? question.list : undefined
  const group = (id: string) => list()?.groups.find(entry => entry.id === id)
  const listShown = async () => assert.ok(await waitFor(() => hostListSettled(list()) && cursorLine(mounted!) !== '', 15000), 'the grouped list opens and Runpod answers\n' + screen())
  const pick = async (value: string) => assert.ok(await hostListPick(mounted!, list, value), 'the cursor reaches ' + value + ' and ↵ takes it\n' + screen())
  const search = async (text: string) => assert.ok(await hostListType(mounted!, text), 'the search shows ' + text + '\n' + screen())
  const onList = () => question?.step === 'door-models'
  const mount = async (columns: number) => {
    width = columns
    mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width: columns, height: 44 }, React.createElement(SettingsPopupSlot)))), columns, 44)
  }
  const screen = () => mounted!.screen()
  const until = async (needle: string, ms = 15000) => assert.ok(await waitFor(() => screen().includes(needle), ms), 'screen reaches ' + needle + '\n' + screen())
  const gone = async (needle: string, ms = 15000) => assert.ok(await waitFor(() => !screen().includes(needle), ms), 'screen drops ' + needle + '\n' + screen())
  const heading = async (needle: string) => assert.ok(await waitFor(() => mounted!.lines().slice(0, 4).join(' ').includes(needle), 15000), 'question reaches ' + needle + '\n' + screen())
  const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
  const choose = async (needle: string) => {
    for (let n = 0; n < 40; n++) {
      const before = selected()
      if (before.includes(needle)) { mounted!.push(KEY.enter); return }
      mounted!.push(KEY.down)
      assert.ok(await waitFor(() => selected() !== before, 3000), 'selection reaches ' + needle + '\n' + screen())
    }
    throw new Error('Choice not found: ' + needle)
  }
  const close = async () => { mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'the popup closes\n' + screen()) }
  const capture = async (name: string) => {
    const shot = screen()
    check(name + ' has an exit and no render error or key', shot.includes('esc') && !shot.includes('RENDER ERROR') && !shot.includes(rp.key) && !shot.includes(hf.token))
    if (!frames) return
    writeFileSync(join(frames, name + '.txt'), shot)
    const grid = mounted!.lines().map((line, y) => Array.from(line.padEnd(width)).map((c, x) => { const style = mounted!.styleAt(x, y); return { c, bg: style?.bg ?? 'default', fg: style?.fg ?? 'default', bold: style?.bold ?? false } }))
    const path = join(frames, name + '.json')
    writeFileSync(path, JSON.stringify({ grid, cols: width, rows: 44 }))
    await gridToPng(path, join(frames, name + '.png'))
  }
  const ggufRow = 'DeepSeek-V4.1-Flash-GGUF'
  const hfHeading = 'HUGGING FACE · 4 of 4'

  open(); await mount(120)
  await listShown()
  const first = cursorLine(mounted!)
  const inStock = group('host:runpod')!.rows.filter(row => row.dim !== true)
  const cheapest = Math.min(...inStock.map(row => Number(row.price.slice(1, -3))))
  const plain = screen()
  check('without a query the list holds the search line, every vendor, the computers, the Bank and MORE, and no Hugging Face results', plain.includes(LLM_HOST_WORDS.listSearch) && ['host:runpod', 'host:vast', 'host:huggingface', 'host:computers', 'host:bank', 'host:private', 'host:more'].every(id => group(id) !== undefined) && group('host:hf') === undefined && !plain.includes('HUGGING FACE ·'))
  check('the cursor starts on the cheapest in-stock model and no row carries a tier stamp', !/ · (measured|documented|community|unverified)\b/.test(plain) && inStock.length > 0 && inStock[0]!.price === '$' + cheapest.toFixed(2) + '/hr' && first.includes(inStock[0]!.name.slice(0, 12)))
  check('opening the door never creates a pod or reaches Hugging Face', rp.state.creates === 0 && hf.state.searches === 0)
  hf.state.delayMs = 1500
  await search('deepseek')
  assert.ok(await waitFor(() => !screen().includes('GLM-5.3-Flash') && screen().includes('DeepSeek-V4.1-Flash-1017'), 1000), 'the verified rows narrow at once\n' + screen())
  check('typing filters models by name across the groups', /RUNPOD · \d+ of \d+/.test(screen()) && screen().includes('DeepSeek-V4-Pro-0813') && !screen().includes('Qwen3.8') && searchLine(mounted!).includes('/ deepseek'))
  await until('Hugging Face · searching for “deepseek”…', 3000)
  assert.ok(await waitFor(() => hf.state.searches > 0, 3000), 'the search reaches Hugging Face while the note says it is searching\n' + screen())
  check('the note says Hugging Face is being searched while the request runs, and the verified rows stand', screen().includes('Hugging Face · searching for “deepseek”…') && screen().includes('DeepSeek-V4.1-Flash-1017') && hf.state.searches === 1)
  hf.state.delayMs = 300
  await until(hfHeading)
  const results = group('host:hf')!.rows
  const line = (id: string) => results.find(row => row.value === 'hf:' + id)?.line ?? ''
  check('search retains model facts and access without provenance', line('deepseek-ai/DeepSeek-V4.1-Flash-1017').includes('284B · safetensors FP8 · ↓ 3.4M · MIT') && line('unsloth/' + ggufRow).includes('284B · GGUF Q4_K_M · ↓ 412k · MIT') && line('mercury-bounties/deepseek-coder-v4-bounty').includes('gated') && results.some(row => row.line.includes(HF_NOT_CHAT_WORDS) && row.dim === true) && results.every(row => !row.line.includes('unverified')))
  check('the search fired once for the settled query, with the fields the rows need', hf.state.searches === 1 && hf.state.lastSearch?.query === 'deepseek' && hf.state.lastSearch!.params.includes('pipeline_tag=text-generation') && hf.state.lastSearch!.params.includes('sort=downloads'))
  check('the legend says what esc does while a query stands', screen().includes('esc clear'))
  await capture('120-search')
  await pick('hf:unsloth/' + ggufRow)
  await heading('unsloth/' + ggufRow); await until('Rent · Runpod')
  const model = screen().replace(/[│\s]+/g, ' ')
  check('model detail omits the provenance paragraph and false guard promise', !/RECIPE ·|not booted|terminated automatically/.test(model) && model.includes('120 GB'))
  check('the derived recipe keeps its hardware and live price', model.includes('2× H100') && model.includes('Rent · Runpod 2× H100 · $7.98/hr') && hf.state.trees === 1 && hf.state.configs === 0)
  check('model values remain visible', ['QUALITY', 'CONVERSATIONS × CONTEXT', 'THINKING', 'WEIGHTS'].every(word => model.includes(word)))
  await capture('120-model')
  await choose('Rent · Runpod')
  await heading('Confirm the hourly price')
  const confirm = screen().replace(/[│\s]+/g, ' ')
  check('derived rental consent retains shape, price, billing and Cancel', confirm.includes('2× H100') && confirm.includes('$7.98/hr') && confirm.includes('unsloth/' + ggufRow) && confirm.includes('Billing starts now') && confirm.includes('Cancel'))
  check('source selection remains visible without a tier label', confirm.includes('Weights: Hugging Face') && !confirm.includes('unverified'))
  await capture('120-confirm')
  await choose('Cancel')
  check('refusing the price creates nothing and queues nothing', rp.state.creates === 0 && queued.length === 0)
  await close()

  open(); await listShown()
  await search('deepseek'); await until(hfHeading)
  check('a new popup fetches afresh', hf.state.searches === 2)
  mounted!.push(KEY.esc)
  await gone(hfHeading); await until(LLM_HOST_WORDS.listSearching)
  check('esc with a query clears it: the full list and the placeholder return, nothing closes', popup.isSettingsPopupOpen() && group('host:hf') === undefined && screen().includes('RUNPOD · key connected') && hf.state.searches === 2)
  await search('deepseek'); await until(hfHeading)
  check('the same query in the same popup never refetches', hf.state.searches === 2)
  await pick('hf:mercury-bounties/deepseek-coder-v4-bounty')
  await until(HF_GATED_WORDS)
  check('a gated repo without a sign-in says sign in with /logins huggingface and stays on the list', onList() && screen().includes(HF_GATED_WORDS) && hf.state.trees === 1)
  const ocr = group('host:hf')!.rows.find(row => row.line.includes(HF_NOT_CHAT_WORDS))!
  await pick(ocr.value)
  await until(HF_NOT_CHAT_WORDS)
  check('a vision repo cannot be picked', onList() && hf.state.trees === 1)
  await pick('hf:unsloth/' + ggufRow)
  await heading('unsloth/' + ggufRow); await until('QUALITY')
  check('a repo picked before opens again without a second derivation', hf.state.trees === 1)
  await choose('Back to models'); await until(hfHeading)
  check('back to models keeps the query and its results without a refetch', onList() && searchLine(mounted!).includes('/ deepseek') && group('host:hf')!.rows.some(row => row.value === 'hf:unsloth/' + ggufRow) && !screen().includes('GLM-5.3-Flash') && hf.state.searches === 2)
  mounted!.push(KEY.esc); await until(LLM_HOST_WORDS.listSearching)
  await close()

  hf.state.down = true
  open(); await listShown()
  await search('deepseek'); await until(HF_OFFLINE_WORDS)
  const offline = screen()
  check('with Hugging Face down the verified rows stand and the note says so, never an error popup', offline.includes(HF_OFFLINE_WORDS) && offline.includes('DeepSeek-V4.1-Flash-1017') && offline.includes('DeepSeek-V4-Pro-0813') && !offline.includes('RENDER ERROR') && onList() && group('host:hf') === undefined)
  await capture('120-offline')
  mounted!.push(KEY.esc); await until(LLM_HOST_WORDS.listSearching)
  check('esc clears the query even when Hugging Face was down', popup.isSettingsPopupOpen() && !screen().includes(HF_OFFLINE_WORDS))
  await close()
  hf.state.down = false
  mounted!.unmount(); mounted = undefined

  open(); await mount(80); await listShown()
  await search('deepseek'); await until(hfHeading)
  check('80 columns: the search, the narrowed verified rows and the Hugging Face rows all fit', searchLine(mounted!).includes('/ deepseek') && screen().includes(hfHeading) && !screen().includes('GLM-5.3-Flash'))
  await capture('80-search')
  await pick('hf:unsloth/' + ggufRow)
  await heading('unsloth/' + ggufRow)
  await until('QUALITY')
  check('80 columns opens on model values rather than a provenance paragraph', screen().includes('QUALITY') && !screen().includes('RECIPE ·'))
  await capture('80-model')
  await close()
  check('all network requests stayed on loopback fixtures and no pod was ever created', escaped.length === 0 && rp.state.creates === 0)
  console.log('HOST SEARCH DRIVE GREEN — ' + checks + ' checks; real popup at 120 and 80 columns; loopback only; zero billable calls')
} finally { mounted?.unmount(); await rp.close(); await hf.close(); globalThis.fetch = nativeFetch }
