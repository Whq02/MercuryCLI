import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinSourceRef, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { runpodFixture, liveCatalogue } from './runpodFixture.mjs'
import { vastFixture } from './vastFixture.mjs'
import { lambdaFixture } from './lambdaFixture.mjs'
import { hfFixture } from './hfFixture.mjs'
import { cursorLine as cursorOf, frameLine as frameOf, hostListFocus, hostListType, lineShows, modelScreenSettled, searchLine as searchOf } from './hostList.ts'
import type { LlmHostList, LlmHostQuestion, LlmHostRoad } from '../../src/models/llm-host/index.ts'

const home = process.env.MERCURY_CONFIG_DIR
if (!home) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
pinSourceRef()
const at = process.argv.indexOf('--frames')
const frames = at < 0 ? undefined : process.argv[at + 1]
if (frames) mkdirSync(frames, { recursive: true })
const READ_MS = 6000
const CTRL = { u: '\x15', w: '\x17', e: '\x05' }
const rp = await runpodFixture()
const vast = await vastFixture()
const lambda = await lambdaFixture()
const hf = await hfFixture()
process.env.MERCURY_HOST_HF_API_BASE = hf.baseUrl
const originOf = (base: string): string => new URL(base).origin
const vendorOf = (url: URL): string | undefined => url.origin === originOf(rp.baseUrl) ? 'runpod' : url.origin === originOf(vast.baseUrl) ? 'vast' : url.origin === originOf(lambda.baseUrl) ? 'lambda' : undefined
const gates = new Map<string, { held: Promise<void>; release: () => void }>()
const hold = (vendor: string, path = ''): void => { let release = (): void => {}; const held = new Promise<void>(resolve => { release = resolve }); gates.set(vendor + path, { held, release: () => { gates.delete(vendor + path); release() } }) }
const release = (vendor: string, path = ''): void => gates.get(vendor + path)?.release()
const nativeFetch = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  const base = ({ 'https://api.runpod.io': rp.baseUrl.replace('/v2', ''), 'https://console.vast.ai': vast.baseUrl.replace('/api/v0', ''), 'https://cloud.lambda.ai': lambda.baseUrl.replace('/api/v1', '') } as Record<string, string>)[url.origin]
  const target = base ? new URL(base + url.pathname + url.search) : url
  if (target.hostname !== '127.0.0.1' && target.hostname !== '[::1]') { escaped.push(target.origin); throw new Error('The grouped-list proof permits loopback stand-ins only') }
  const vendor = vendorOf(target)
  const gate = vendor === undefined ? undefined : gates.get(vendor + target.pathname) ?? gates.get(vendor)
  if (gate) await gate.held
  return nativeFetch(base ? new Request(target, request) : request)
}, nativeFetch)
let mounted: Mounted | undefined
let checks = 0
try {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { runLlmHost } = await import('../../src/models/llm-host/index.ts')
  const { saveVendorKey, vendorClient, vendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  const { currentHostRecipes, currentPrivateHostRecipes, rememberSessionHostRecipe } = await import('../../src/models/hosting/recipesFile.ts')
  const bank = await import('../../src/models/hosting/bank.ts')
  const { writeKeptVolume } = await import('../../src/models/hosting/volumes.ts')
  const { writeBox } = await import('../../src/models/hosting/boxes.ts')
  const { updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')

  const recipes = currentHostRecipes()
  const titles = [...new Set(recipes.filter(recipe => !(recipe.verified.by === 'unverified' && recipe.id.startsWith('hf-'))).map(recipe => recipe.label.split(' · ')[0]!))]
  const nemotron = recipes.find(recipe => recipe.id === 'nemotron35-super-gguf-rtx-pro-6000')!
  const folder = bank.rememberBankFolder(join(home, 'bank'))
  const tiny = { ...recipes.find(recipe => recipe.id === 'qwen38-27b-rtx-pro-6000')!, id: 'tiny-bank', label: 'Tiny bank · GGUF Q4_K_M', model: 'fixture/tiny-bank', engine: 'llamacpp' as const, weightFile: 'tiny.gguf', weightsGb: 0.000004, weightManifest: undefined }
  rememberSessionHostRecipe(tiny)
  const tinyPath = bank.bankModelPath(folder, tiny)
  mkdirSync(tinyPath, { recursive: true }); writeFileSync(join(tinyPath, 'tiny.gguf'), 'fixture weights')
  await bank.sealBank(tiny, folder, new AbortController().signal)
  await bank.verifyBank(tiny, folder, new AbortController().signal)
  writeBox({ name: 'fixture-mac', kind: 'this-computer', os: 'darwin', arch: 'arm64', home: join(home, 'box'), memoryGb: 48, unifiedMemory: true, gpus: [], engines: [], bankPaths: [], discoveredAt: new Date().toISOString() })

  const queued: string[] = []
  let question: LlmHostQuestion | undefined
  let asked = 0
  const implementation = createHostRoad({ apiBaseUrl: rp.baseUrl, vendorApiBaseUrls: { vast: vast.baseUrl, lambda: lambda.baseUrl }, sessionId: 'grouped-list-proof', startJob: record => { queued.push(record.id) }, screenReadMs: READ_MS })
  const drawn: LlmHostQuestion[] = []
  const road: LlmHostRoad = (ask, emit, signal) => implementation(plan => { question = plan; asked++; drawn.push(plan); return ask(plan) }, emit, signal)
  let width = 120
  let height = 40
  const where = ' — change the groups in doorList (src/models/hosting/doorList.ts), the road in runModelDoor (src/models/hosting/door.ts) or the list in LlmHostDialog (src/commands/llmhost/LlmHostDialog.tsx) so this holds'
  const screen = (): string => mounted?.screen() ?? ''
  const lines = (): string[] => mounted?.lines() ?? []
  const check = (name: string, truth: unknown): void => { assert.ok(truth, name + where + '\n' + screen()); checks++; console.log('PASS ' + name) }
  const list = (): LlmHostList | undefined => question?.step === 'door-models' ? question.list : undefined
  const group = (id: string) => list()?.groups.find(entry => entry.id === id)
  const row = (value: string) => list()?.groups.flatMap(entry => entry.rows).find(entry => entry.value === value)
  const frameLine = (): string => frameOf(mounted!)
  const cursorLine = (): string => cursorOf(mounted!)
  const searchLine = (): string => searchOf(mounted!)
  const shows = (text: string): boolean => lineShows(mounted!, text)
  const headingText = (id: string): string => { const entry = group(id)!; return entry.name + (entry.status ? ' · ' + entry.status : '') }
  const step = async (name: string, ms = 15000): Promise<void> => { assert.ok(await waitFor(() => question?.step === name && screen().includes('Mercury · llmhost'), ms), 'the road reaches ' + name + where + '\n' + screen()); if (name === 'door-models') await waitFor(() => cursorLine() !== '', 5000) }
  const focus = async (label: string, want: () => boolean): Promise<void> => { assert.ok(await hostListFocus(mounted!, want), 'the cursor reaches ' + label + where + '\n' + screen()) }
  const focusRow = (value: string): Promise<void> => focus(value, () => row(value) !== undefined && shows(row(value)!.line))
  const focusHeading = (id: string): Promise<void> => focus(id, () => group(id) !== undefined && shows(headingText(id)))
  const type = async (text: string): Promise<void> => { assert.ok(await hostListType(mounted!, text), 'the search shows ' + text + where + '\n' + screen()) }
  const keysShown = (): boolean => [rp.key, vast.key, lambda.key, 'fixture-wrong-lambda-key'].every(key => !screen().includes(key))
  const legend = (): string => lines().find(line => line.includes('↑↓ select')) ?? ''
  const chosen = (): string => lines().find(line => line.includes('› ')) ?? ''
  const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
  const readingStatus = 'key connected · reading stock and prices…'
  const capture = (name: string): void => {
    check(name + ' has intact borders, no render error and no key on screen', screen().includes('╰') && !screen().includes('RENDER ERROR') && keysShown())
    if (frames) writeFileSync(join(frames, name + '.txt'), screen())
  }
  const mount = async (columns: number, rows: number): Promise<void> => { width = columns; height = rows; mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width, height }, React.createElement(SettingsPopupSlot)))), width, height) }
  const open = async (): Promise<void> => { question = undefined; popup.openSettingsPopup(llmHostPopupRequest(road)); await step('door-models') }
  const close = async (): Promise<void> => { mounted!.push(KEY.esc); if (popup.isSettingsPopupOpen() && !await waitFor(() => !popup.isSettingsPopupOpen(), 1500)) mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'esc closes the popup' + where + '\n' + screen()) }
  const vendorReads = (): number => rp.requests.length + vast.requests.length + lambda.requests.length

  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    await mount(columns, rows)
    await open()
    capture(columns + 'x' + rows + '-no-key')
    check(columns + '×' + rows + ': with no vendor keyed, one MODELS group lists every model with its shape and window and no price', group('host:models')?.status === 'attach a key to see stock and prices' && titles.every(title => row(title) !== undefined) && group('host:models')!.rows.every(entry => entry.needs !== '' && entry.price === '') && screen().includes('MODELS · attach a key to see stock and prices'))
    check(columns + '×' + rows + ': every vendor is one folded heading that says how to attach it, and no vendor is called', ['host:runpod', 'host:vast', 'host:lambda', 'host:hyperstack', 'host:verda', 'host:digitalocean'].every(id => group(id)?.folded === true && group(id)!.rows.length === 0 && group(id)!.status === 'no key — ↵ attaches one') && group('host:huggingface')?.status === 'not signed in — ↵ signs in' && vendorReads() === 0)
    await close()
    mounted!.unmount(); mounted = undefined
  }
  await mount(120, 40)
  await open()
  await type('gemma')
  check('the search matches the MODELS group by name', await waitFor(() => screen().includes('MODELS · 1 of ' + group('host:models')!.rows.length) && cursorLine().includes('Gemma 4 31B'), 3000))
  mounted!.push(KEY.enter)
  await step('door-model')
  check('↵ on a MODELS row opens that model’s screen with no key', question!.title === 'Gemma 4 31B')
  await close()
  mounted!.unmount(); mounted = undefined

  saveVendorKey('runpod', rp.key)
  saveVendorKey('vast', vast.key)
  const since = new Date(Date.now() - 3600_000).toISOString()
  const a100 = liveCatalogue.gpus.find((gpu: { id: string }) => /A100/.test(gpu.id)) ?? liveCatalogue.gpus[0]
  rp.state.pods.set('fixture-running', { id: 'fixture-running', name: 'mercury-qwen', status: 'RUNNING', cost: a100.price.secure, createdAt: since, startedAt: since })
  writeKeptVolume({ id: 'fixture-volume-kept', name: 'mercury-weights-kept', model: nemotron.model, include: nemotron.include ?? '', recipeRow: nemotron, kind: 'global', dataCenter: 'EU-RO-1', size: 100, price: 7, createdAt: since, state: 'kept' })

  await mount(120, 40)
  hold('runpod'); hold('vast')
  const opened = Date.now()
  await open()
  capture('120x40-first-paint')
  check('the first screen paints before any vendor answers, with a group for every place', Date.now() - opened < READ_MS && ['host:runpod', 'host:vast', 'host:lambda', 'host:hyperstack', 'host:verda', 'host:digitalocean', 'host:huggingface', 'host:computers', 'host:bank', 'host:private', 'host:more'].every(id => group(id) !== undefined) && group('host:models') === undefined)
  check('the keyed vendors say they are reading', group('host:runpod')!.status === 'key connected · reading stock and prices…' && group('host:vast')!.status === 'key connected · reading stock and prices…' && screen().includes('RUNPOD · key connected · reading stock and prices…'))
  release('runpod')
  check('RUNPOD fills with its models and prices while VAST.AI still reads', await waitFor(() => /models? in stock/.test(group('host:runpod')?.status ?? '') && group('host:runpod')!.rows.some(entry => entry.price.startsWith('$')), 10000) && group('host:vast')!.status === 'key connected · reading stock and prices…')
  check('the running pod stands under RUNNING with its price now', await waitFor(() => group('host:running')?.rows.some(entry => entry.value === 'pod:fixture-running' && entry.price === '$' + a100.price.secure.toFixed(2) + '/hr') === true, 5000))
  release('vast')
  check('VAST.AI fills in its turn', await waitFor(() => /models? in stock/.test(group('host:vast')?.status ?? ''), 15000))
  const onRunpod = row('open:runpod:' + nemotron.id)
  const onVast = row('open:vast:' + nemotron.id)
  check('one recipe stands under two vendors at two prices: $2.49/hr on Runpod, $1.21/hr on Vast.ai', onRunpod?.price === '$2.49/hr' && onVast?.price === '$1.21/hr' && screen().includes('$2.49/hr') && screen().includes('$1.21/hr'))
  check('the kept volume shows on its row and in RUNPOD’s heading', onRunpod!.weights.startsWith('kept volume · ~') && group('host:runpod')!.status.includes('1 kept volume'))
  check('LAMBDA is one folded line, and its stand-in had no request', group('host:lambda')?.folded === true && screen().includes('LAMBDA · no key — ↵ attaches one') && lambda.requests.length === 0)
  check('the planted Bank model stands under BANK with its check date', group('host:bank')?.rows.some(entry => entry.value === 'banked:tiny-bank' && entry.needs.includes('checked')) === true)
  check('MY COMPUTERS lists what fits this computer at $0.00/hr', group('host:computers')?.status === 'this computer · 48 GB · no key needed' && group('host:computers')!.rows.some(entry => entry.value.startsWith('box:fixture-mac:') && entry.price === '$0.00/hr' && entry.dim !== true))
  check('opening the screen rents nothing', rp.state.creates === 0 && vast.state.creates === 0 && lambda.state.creates === 0 && queued.length === 0)
  capture('120x40-two-keys')

  await focusRow(group('host:runpod')!.rows[0]!.value)
  const standing = list()!
  const keeps = (shown: LlmHostList | undefined): boolean => shown !== undefined && standing.groups.every(entry => entry.rows.every(item => shown.groups.find(other => other.id === entry.id)?.rows.some(other => other.value === item.value) === true))
  const cursorBefore = cursorLine()
  const paintedBefore = lines().filter(line => /\$\d+\.\d\d\/hr/.test(line) && !/[▾▸] /.test(line) && !line.includes('running'))
  const drawnBefore = drawn.length
  hold('runpod'); hold('vast')
  mounted!.push(CTRL.u)
  check('ctrl+u keeps every group’s rows and the cursor on its row while RUNPOD and VAST.AI are read again, and each heading says it is being read', await waitFor(() => group('host:runpod')?.status === readingStatus && group('host:vast')?.status === readingStatus, 5000) && keeps(list()) && cursorLine() === cursorBefore && paintedBefore.length > 0 && paintedBefore.every(line => lines().includes(line)))
  capture('120x40-refresh-reading')
  release('runpod'); release('vast')
  check('every list drawn until both answered kept every row, and the cursor is still on its row', await waitFor(() => /models? in stock/.test(group('host:runpod')?.status ?? '') && /models? in stock/.test(group('host:vast')?.status ?? ''), 15000) && drawn.slice(drawnBefore).every(plan => plan.step !== 'door-models' || keeps(plan.list)) && cursorLine() === cursorBefore)

  const still = screen()
  mounted!.push(CTRL.w); mounted!.push(CTRL.e)
  await waitFor(() => screen() !== still, 800)
  check('/model’s ctrl+w and ctrl+e do nothing here', screen() === still && question!.step === 'door-models')

  await focusHeading('host:runpod')
  mounted!.push(KEY.left)
  check('← folds RUNPOD to its heading', await waitFor(() => !lines().some(line => line.includes('$2.49/hr')) && cursorLine().includes('RUNPOD'), 3000))
  mounted!.push(KEY.right)
  check('→ unfolds it', await waitFor(() => lines().some(line => line.includes('$2.49/hr')), 3000))
  await focus('RUNPOD’s more line', () => frameLine().startsWith('↓ ') && cursorLine().includes('more'))
  const hidden = group('host:runpod')!.rows.filter(entry => entry.rest === true)
  mounted!.push(KEY.enter)
  check('↵ on ↓ N more shows the rest of RUNPOD', hidden.length > 0 && await waitFor(() => lines().some(line => line.includes(hidden[0]!.name.slice(0, 16))), 3000))

  await focusRow('banked:tiny-bank')
  capture('120x40-bank-row')
  await focusRow(group('host:computers')!.rows[0]!.value)
  capture('120x40-computers-row')

  await type('nemotron 3.5')
  check('the search reaches across groups, with N of M in each heading', await waitFor(() => /RUNPOD · 1 of \d+/.test(screen()) && /VAST\.AI · 1 of \d+/.test(screen()), 3000))
  capture('120x40-search')
  const readsBefore = rp.requests.length
  mounted!.push(CTRL.u)
  check('ctrl+u reads stock and prices again and leaves the search as typed', await waitFor(() => rp.requests.length > readsBefore, 5000) && searchLine().includes('/ nemotron 3.5') && question!.step === 'door-models')
  mounted!.push(KEY.esc)
  check('esc clears the search and keeps the popup', await waitFor(() => searchLine().includes('search a model or a Hugging Face repository'), 3000) && popup.isSettingsPopupOpen())

  await waitFor(() => row('open:vast:' + nemotron.id) !== undefined, 15000)
  await type('nemotron 3.5')
  await focusRow('open:vast:' + nemotron.id)
  mounted!.push(KEY.enter)
  await step('door-model')
  const rents = question!.rows!.filter(entry => entry.value.startsWith('rent:'))
  check('the model screen lands on the vendor’s offer the user came from', question!.initial !== undefined && rents.find(entry => entry.value === question!.initial)?.label.includes('Vast.ai') === true && await waitFor(() => lines().some(line => line.includes('› Rent · Vast.ai')), 3000))
  await close()
  mounted!.unmount(); mounted = undefined

  await mount(120, 40)
  await open()
  await waitFor(() => /models? in stock/.test(group('host:runpod')?.status ?? ''), 10000)
  await type('kimi')
  const kimi = group('host:runpod')!.rows.find(entry => entry.name === 'Kimi K3' && entry.value.startsWith('watch:'))
  check('an out-of-stock row is dimmed and says out of stock', kimi?.dim === true && kimi.weights === 'out of stock')
  await focusRow(kimi!.value)
  mounted!.push(KEY.enter)
  await step('door-model')
  check('↵ on an out-of-stock row opens its model screen on No stock · watch', question!.title === 'Kimi K3' && question!.initial === 'watch' && await waitFor(() => lines().some(line => line.includes('› No stock · watch')), 3000))
  mounted!.push(KEY.enter)
  await step('rent-confirm')
  check('↵ there opens the watch', question!.found.startsWith('Kimi K3') && question!.found.includes('watch for stock') && question!.rows!.some(entry => entry.value === 'ceiling'))
  await close()

  await open()
  await focusHeading('host:lambda')
  mounted!.push(KEY.enter)
  await step('lambda-key')
  const secret = async (text: string): Promise<void> => { const before = asked; mounted!.push(text); assert.ok(await waitFor(() => screen().includes('*'.repeat(8)), 3000), 'the key field masks the entry' + where + '\n' + screen()); mounted!.push(KEY.enter); assert.ok(await waitFor(() => asked > before, 15000), 'the card answers the key' + where + '\n' + screen()) }
  await secret('fixture-wrong-lambda-key')
  check('a refused key keeps the card open with Lambda’s own sentence and no Error: prefix', await waitFor(() => question!.step === 'lambda-key' && question!.found.endsWith(' · nothing was saved'), 10000) && !screen().includes('Error:') && vendorKey('lambda') === undefined)
  const before = asked
  mounted!.push(KEY.enter)
  check('an empty answer after a refusal asks again', await waitFor(() => asked > before && question!.step === 'lambda-key', 3000) && question!.found.endsWith(' · nothing was saved'))
  await secret(lambda.key)
  await step('door-models')
  check('the right key is saved and LAMBDA reads its stock', vendorKey('lambda') === lambda.key && await waitFor(() => group('host:lambda')?.status.startsWith('key connected') === true, 10000))
  await close()
  mounted!.unmount(); mounted = undefined

  saveVendorKey('lambda', null)
  await mount(120, 40)
  await open()
  await waitFor(() => /models? in stock/.test(group('host:runpod')?.status ?? '') && /models? in stock/.test(group('host:vast')?.status ?? ''), 15000)
  const gptOnVast = group('host:vast')!.rows.find(entry => entry.name === 'gpt-oss-120b')!
  await type('gpt-oss')
  await focusRow(gptOnVast.value)
  mounted!.push(KEY.enter)
  await step('door-model')
  await waitFor(() => modelScreenSettled(question!), 10000)
  for (let moves = 0; moves < 40 && !chosen().includes('› Connect Lambda →'); moves++) { const was = chosen(); mounted!.push(KEY.down); await waitFor(() => chosen() !== was, 1500) }
  assert.ok(chosen().includes('› Connect Lambda →'), 'gpt-oss-120b’s screen offers Connect Lambda →' + where + '\n' + screen())
  hold('lambda', '/api/v1/instance-types')
  mounted!.push(KEY.enter)
  await step('lambda-key')
  const cursors = new Set<string>()
  const sampler = setInterval(() => { if (lines().some(line => line.includes('Back to models'))) cursors.add(chosen().replace(/^.*?› /, '').replace(/\s*│\s*$/, '')) }, 5)
  await secret(lambda.key)
  check('a key attached from a model’s screen leaves the cursor on the row it was on while that vendor is read', await waitFor(() => question?.step === 'door-model' && /^reading .*Lambda…$/m.test(question.found), 10000) && await waitFor(() => chosen().includes('› Connect Lambda →'), 3000))
  release('lambda', '/api/v1/instance-types')
  const firstLambda = (): string => question?.rows?.find(entry => entry.value === 'rent:lambda:0')?.label ?? '\u0000'
  const landed = await waitFor(() => chosen().includes('› ' + firstLambda()), 10000)
  await pause(300)
  clearInterval(sampler)
  check('when Lambda answers the cursor is on its first rental row for this model, and no frame had it on Back to models or on no row', landed && cursors.size > 0 && [...cursors].every(text => text === 'Connect Lambda →' || text === firstLambda()))
  await close()
  mounted!.unmount(); mounted = undefined

  const lambdaTypes = lambda.state.types
  lambda.state.types = []
  hold('lambda', '/api/v1/instance-types')
  await mount(120, 40)
  await open()
  await focusHeading('host:lambda')
  const ownAct = (): boolean => legend().includes('↵ refresh stock and prices') && !/↵ (?:un)?fold/.test(legend())
  check('an empty group’s legend names its own action and no fold: LAMBDA while it is read', group('host:lambda')?.rows.length === 0 && group('host:lambda')!.status === readingStatus && await waitFor(ownAct, 3000))
  release('lambda', '/api/v1/instance-types')
  check('so does LAMBDA once it answers with nothing that fits', await waitFor(() => group('host:lambda')?.status === 'key connected · none of Mercury’s models fits what it offers now' && group('host:lambda')!.rows.length === 0, 10000) && await waitFor(ownAct, 3000))
  const lambdaStock = (): number => lambda.requests.filter((entry: { path: string }) => entry.path === '/api/v1/instance-types').length
  const stockBefore = lambdaStock()
  mounted!.push(KEY.enter)
  check('↵ on that heading does what its legend says: LAMBDA is read again, and the cursor stays on its heading', await waitFor(() => lambdaStock() > stockBefore, 5000) && question!.step === 'door-models' && await waitFor(() => shows(headingText('host:lambda')), 5000))
  await close()
  lambda.state.types = lambdaTypes
  mounted!.unmount(); mounted = undefined

  vast.state.failNext = [{ route: 'POST /api/v0/bundles/', status: 'timeout', times: 999 }, { route: 'GET /api/v1/instances/', status: 'timeout', times: 999 }]
  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    await mount(columns, rows)
    await open()
    await waitFor(() => /models? in stock/.test(group('host:runpod')?.status ?? ''), 10000)
    const runpodRow = group('host:runpod')!.rows[1]!
    await focusRow(runpodRow.value)
    check(columns + '×' + rows + ': a silent vendor says so after the deadline, while RUNPOD’s rows and the cursor stay', await waitFor(() => group('host:vast')?.status === 'did not answer in ' + Math.round(READ_MS / 1000) + ' s — ctrl+u tries again · ↵ shows why', READ_MS + 8000) && shows(runpodRow.line) && group('host:runpod')!.rows.length > 0)
    capture(columns + 'x' + rows + '-vast-silent')
    check(columns + '×' + rows + ': RUNNING names the unread vendor straight after its count, where a narrow heading keeps it', group('host:running')!.status.startsWith('1 model · Vast.ai unread · ') && lines().some(line => line.includes('RUNNING · 1 model · Vast.ai unread')))
    await focusRow('pod:fixture-running')
    const podLine = row('pod:fixture-running')!.line
    check(columns + '×' + rows + ': the focused line is whole, or ends with … after a whole clause and never inside a figure', frameLine() === podLine || frameLine().endsWith(' …') && podLine.startsWith(frameLine().slice(0, -2) + ' · '))
    capture(columns + 'x' + rows + '-running-row')
    await focusRow('banked:tiny-bank')
    capture(columns + 'x' + rows + '-bank-row')
    await focusRow(group('host:computers')!.rows[0]!.value)
    capture(columns + 'x' + rows + '-computers-row')
    await focusHeading('host:vast')
    mounted!.push(KEY.enter)
    await step('door-vendor-error')
    check(columns + '×' + rows + ': ↵ on the silent vendor shows why, and Back returns to the list', question!.found.startsWith('Vast.ai did not answer its stock read in ') && question!.rows!.some(entry => entry.value === 'retry'))
    await close()
    mounted!.unmount(); mounted = undefined
  }
  vast.state.failNext = null

  const { doorList } = await import('../../src/models/hosting/doorList.ts')
  const { LLM_HOST_WORDS } = await import('../../src/commands/llmhost/words.ts')
  const hfClient = vendorClient('huggingface', { key: 'fixture-hf-endpoint-key' })
  const endpoint = (id: string, status: string) => ({ id, name: id, status, cost: 2.4, createdAt: since, startedAt: since, vendor: 'huggingface' as const, stateWords: hfClient.stateWords!({ status, cost: 2.4 }) })
  const endpoints = doorList({ reads: new Map(), machines: new Map([['huggingface', { state: 'answered' as const, pods: [endpoint('mercury-ep-paused', 'EXITED'), endpoint('mercury-ep-live', 'RUNNING')] }]]), watches: [], records: [], providers: new Set(), recipes, boxes: [], kept: [], privateFile: currentPrivateHostRecipes(), search: undefined, readMs: READ_MS })
  const endpointRow = (id: string) => endpoints.groups.find(entry => entry.id === 'host:running')!.rows.find(entry => entry.value === 'pod:huggingface:' + id)!
  check('RUNNING’s state cell is the vendor’s short state and its line the vendor’s sentence', endpointRow('mercury-ep-paused').weights === 'paused' && endpointRow('mercury-ep-paused').line.startsWith('HF endpoint · paused · no compute bills') && endpointRow('mercury-ep-live').weights.startsWith('running ') && endpointRow('mercury-ep-live').line.startsWith('HF endpoint · $2.40/hr until Pause or Terminate'))
  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    await mount(columns, rows)
    popup.openSettingsPopup(llmHostPopupRequest(async ask => { await ask({ step: 'door-models', title: 'Which model?', found: '', willRun: '', search: { placeholder: LLM_HOST_WORDS.listSearch, query: '' }, list: endpoints }); return { ok: false, words: 'Kept things as they are.' } }))
    check(columns + '×' + rows + ': a paused endpoint reads paused at $0 now, a live one running at its price', await waitFor(() => lines().some(line => line.includes(' paused ') && line.includes('$0 now')) && lines().some(line => line.includes(' running ') && line.includes('$2.40/hr')), 5000))
    capture(columns + 'x' + rows + '-endpoint-states')
    await close()
    mounted!.unmount(); mounted = undefined
  }

  await mount(120, 40)
  const { default: screens } = await import('../../src/screen/renderer/instances.ts')
  const paints = (): { holdForSettle(): void; releaseSettleHold(flush: boolean): void } => ([...screens.values()].at(-1) as unknown as { scheduler: { holdForSettle(): void; releaseSettleHold(flush: boolean): void } }).scheduler
  const race = (title: string, rows: string[], initial: string): LlmHostQuestion => ({ step: 'door-model', title, found: '', willRun: '', initial, rows: rows.map(value => ({ value, label: value + ' row' })) })
  let reask: ((question: LlmHostQuestion) => Promise<string | null>) | undefined
  popup.openSettingsPopup(llmHostPopupRequest(async ask => { reask = ask; await ask(race('Race fixture', ['alpha', 'bravo', 'charlie'], 'alpha')); return { ok: true, words: 'done' } }))
  assert.ok(await waitFor(() => chosen().includes('alpha row'), 5000), 'the race fixture opens on alpha row\n' + screen())
  void reask!(race('Race fixture', ['zulu', 'alpha', 'bravo', 'charlie'], 'zulu')); mounted!.push(KEY.down)
  const unrendered = await waitFor(() => screen().includes('zulu row'), 3000)
  await pause(200)
  check('a key pressed while a re-asked screen is still unrendered moves from the row the user saw', unrendered && chosen().includes('bravo row'))
  void reask!(race('Race fixture two', ['alpha', 'bravo', 'charlie'], 'alpha'))
  assert.ok(await waitFor(() => screen().includes('Race fixture two') && chosen().includes('alpha row'), 3000), 'the second race fixture opens on alpha row\n' + screen())
  paints().holdForSettle()
  void reask!(race('Race fixture two', ['zulu', 'alpha', 'bravo', 'charlie'], 'zulu'))
  await pause(100)
  mounted!.push(KEY.down)
  paints().releaseSettleHold(true)
  const unpainted = await waitFor(() => screen().includes('zulu row'), 3000)
  await pause(200)
  check('a key pressed while a re-asked screen is rendered but not yet painted moves from the row the user saw', unpainted && chosen().includes('bravo row'))
  await close()
  mounted!.unmount(); mounted = undefined

  process.env.DEEPINFRA_API_KEY = 'fixture-deepinfra-key'
  assert.ifError(updateSettingsForSource('userSettings', { compatProvider: { 'my-server': { baseUrl: 'http://127.0.0.1:9/v1', label: 'my-server' } } }).error)
  let servers: LlmHostQuestion | undefined
  await runLlmHost(async plan => { servers ??= plan; return null }, () => {}, new AbortController().signal)
  delete process.env.DEEPINFRA_API_KEY
  check('the servers screen lists the user’s own endpoint and no key host whose variable is set', servers?.step === 'servers' && servers.rows!.some(entry => entry.value === 'my-server') && !servers.rows!.some(entry => entry.value === 'deepinfra'))

  check('nothing left the stand-ins and nothing was created anywhere', escaped.length === 0 && rp.state.creates === 0 && vast.state.creates === 0 && lambda.state.creates === 0 && queued.length === 0)
  console.log('LLMHOST GROUPS GREEN — ' + checks + ' checks; the real popup at 120×40 and 80×24 on loopback stand-ins; zero creates')
} finally { for (const gate of gates.values()) gate.release(); mounted?.unmount(); await rp.close(); await vast.close(); await lambda.close(); await hf.close(); globalThis.fetch = nativeFetch }
