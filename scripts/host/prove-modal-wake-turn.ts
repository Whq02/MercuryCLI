import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { waitFor } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { modalFixture } from './modalFixture.mjs'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
process.env.MERCURY_BUSY_RETRY_SCALE = '0.02'
const model = 'Qwen/Qwen3.8-27B-FP8'
const f = await llmhostFixture({ model })
f.state.dialect = 'sglang'
const modal = await modalFixture(f.baseUrl)
const originalFetch = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)) { escaped.push(url.origin); throw new Error('The wake proof permits loopback stand-ins only') }
  return originalFetch(input, init)
}, originalFetch)
let checks = 0
let failures = 0
const check = (name: string, truth: unknown, detail = ''): void => {
  checks++
  if (!truth) failures++
  console.log((truth ? 'PASS ' : 'FAIL ') + name + (truth ? '' : ' — ' + (detail ? detail + ' — ' : '') + 'the wake is hostWaking in src/models/hosting/wake.ts, called from src/models/roads/openaicompat/compatCallModel.ts; the catalogue guard is refreshCompatCatalogues in compatCatalogue.ts'))
}

const id = 'mercury-0a1b2c3d-4e5'
const name = 'pod-' + id
const turnModel = 'compat/' + name + '/' + model
const bearer = 'wk-proofwake00000000000000.ws-proofwake00000000000000'
modal.state.tokens.set(bearer.split('.')[0], { name: id, secret: bearer.split('.')[1] })
modal.state.apps.set(id + ':1', { app_id: 'ap-proofwake0000000000000', object_id: 'fu-proofwake0000000000000', description: id, state: 'deployed', tasks: 0, created_at: new Date().toISOString(), stopped_at: null, startup_timeout: 5462, gpu: 'H200:1', awakeAt: 0 })
const { writeHostRecord } = await import(f.root + '/src/models/hosting/store.ts')
writeHostRecord({ vendor: 'modal', id, name: 'Qwen3.8-27B', recipe: 'qwen38-27b-h200', price: 4.9896, startedAt: new Date().toISOString(), status: 'RUNNING', provider: name, jobState: 'ready' })
const { updateSettingsForSource } = await import(f.root + '/src/platform/settings/settings.ts')
const written = updateSettingsForSource('userSettings', { compatProvider: { [name]: { baseUrl: modal.proxyOrigin + '/v1', label: name, dialect: 'sglang', sessionAffinityHeader: 'x-session-id', hostPodId: id } }, models: { [turnModel]: { contextWindow: 262144 } } })
if (written.error) throw written.error
const { writeStoredCompatApiKey } = await import(f.root + '/src/models/sign-in/account-ledger/providerSecrets.ts')
writeStoredCompatApiKey(bearer, name)

const { refreshCompatCatalogues, namedCompatModelOptions } = await import(f.root + '/src/models/roads/openaicompat/compatCatalogue.ts')
const { readCatalogueIfPending } = await import(f.root + '/src/models/roads/catalogueOnDemand.ts')
const { configuredCompatEndpoints } = await import(f.root + '/src/models/roads/openaicompat/compatAccounts.ts')
const { compatCallModel } = await import(f.root + '/src/models/roads/openaicompat/compatCallModel.ts')
const { statusLine } = await import(f.root + '/src/screen/chat/SwitchboardTagBar.tsx')
const { asSystemPrompt } = await import(f.root + '/src/engine/system-prompt/systemPromptType.ts')

const requests = (path: string): number => modal.state.serverRequests.filter((row: { path: string }) => row.path === path).length
const turnRequests = (): number => requests('/v1/chat/completions')
const wakeAsks = (): number => requests('/v1/models')
const forgetLastTurn = (): void => rmSync(join(process.env.MERCURY_CONFIG_DIR!, 'cache', 'compat-prefix'), { recursive: true, force: true })
type Event = { type: string; subtype?: string; isApiErrorMessage?: boolean; message?: { content: unknown } }
const turn = async (signal: AbortSignal, waits: unknown[]): Promise<Event[]> => {
  const out: Event[] = []
  for await (const event of compatCallModel({ messages: [f.createUserMessage({ content: 'hello fixture' })], tools: [], systemPrompt: asSystemPrompt(['Fixture system']), thinkingConfig: { type: 'disabled' }, signal, options: { model: turnModel, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [], onWait: (wait: unknown) => { waits.push(wait) } } } as never)) out.push(event as Event)
  return out
}
const answered = (events: Event[]): boolean => events.some(event => event.type === 'assistant' && !event.isApiErrorMessage && JSON.stringify(event.message?.content).includes('LLMHOST-READY'))
const redLines = (events: Event[]): string[] => events.filter(event => event.type === 'assistant' && event.isApiErrorMessage).map(event => JSON.stringify(event.message?.content))
const errorRows = (events: Event[]): Event[] => events.filter(event => event.type === 'system' && event.subtype === 'api_error')

try {
  await readCatalogueIfPending('openai-compat', { force: true })
  await refreshCompatCatalogues({ force: true })
  const rows = namedCompatModelOptions()
  await refreshCompatCatalogues({ force: true, name })
  check('with the model asleep, the catalogue reads of a boot and of /model send nothing to its address, and its /model row comes from the recipe', modal.state.serverRequests.length === 0 && modal.state.coldStarts === 0 && rows.some((row: { value: string }) => row.value === turnModel), modal.state.serverRequests.length + ' requests reached the Server: ' + JSON.stringify(modal.state.serverRequests.map((row: { path: string }) => row.path)))

  modal.sleep(id)
  modal.state.wakeMs = 3000
  const coldBefore = modal.state.coldStarts
  const waits: unknown[] = []
  const first = await turn(new AbortController().signal, waits)
  const loading = waits[0] as { kind?: string; phase?: string } | undefined
  const drawn = loading?.kind === 'first-byte' && loading.phase === 'loading' ? statusLine({ inFlight: true } as never, { wait: loading, waitAgeMs: 12_000, quietMs: 12_000, runner: null, hardStopping: false, interrupting: false } as never) : ''
  check('a turn on the sleeping model waits on one loading line that says it is waking on Modal and billed from now, with no error row and no countdown', drawn === 'loading Qwen/Qwen3.8-27B-FP8 (31 GB) · waking on Modal · billed from now · 12s so far' && waits[1] === null && errorRows(first).length === 0 && !JSON.stringify(first).includes('Retrying in'), 'drawn: ' + JSON.stringify(drawn) + ' · error rows: ' + errorRows(first).length + ' · red lines: ' + redLines(first).join(' | '))
  check('then the turn is answered and reaches the Server exactly once', answered(first) && redLines(first).length === 0 && turnRequests() === 1 && modal.state.coldStarts === coldBefore + 1, turnRequests() + ' turn requests · ' + redLines(first).join(' | '))

  const asksAfterWake = wakeAsks()
  const second = await turn(new AbortController().signal, [])
  const third = await turn(new AbortController().signal, [])
  check('the next turns inside the idle window ask the Server nothing first', answered(second) && answered(third) && wakeAsks() === asksAfterWake && turnRequests() === 3, (wakeAsks() - asksAfterWake) + ' asks · ' + turnRequests() + ' turn requests')

  forgetLastTurn()
  const asksBefore = wakeAsks()
  const awake = [await turn(new AbortController().signal, []), await turn(new AbortController().signal, []), await turn(new AbortController().signal, [])]
  check('three turns in a row on an awake model with no turn remembered ask once at most', awake.every(answered) && wakeAsks() - asksBefore <= 1 && turnRequests() === 6, (wakeAsks() - asksBefore) + ' asks')

  forgetLastTurn()
  modal.sleep(id)
  modal.state.wakeMs = 60_000
  const controller = new AbortController()
  const escWaits: unknown[] = []
  const sentBefore = turnRequests()
  const pending = turn(controller.signal, escWaits)
  const shown = await waitFor(() => escWaits.length > 0, 10_000)
  controller.abort()
  const stopped = await pending
  check('esc ends the wait and nothing is sent', shown && escWaits.at(-1) === null && turnRequests() === sentBefore && redLines(stopped).length === 0 && !answered(stopped), turnRequests() - sentBefore + ' turn requests · ' + redLines(stopped).join(' | '))

  forgetLastTurn()
  modal.sleep(id)
  const { hostWaking } = await import(f.root + '/src/models/hosting/wake.ts')
  const endpoint = configuredCompatEndpoints().find((row: { name: string }) => row.name === name)
  const late = (await hostWaking(endpoint, bearer, new AbortController().signal))?.lateWords ?? ''
  check('if it does not wake in time the turn says it was not sent, that it may still be starting and billing, and where to look', late === 'Qwen/Qwen3.8-27B-FP8 on Modal did not answer within 91 min of waking, so the turn was not sent. It may still be starting, and it bills while it does · /llmhost shows its state and Logs, and Terminate ends it.', late)
  const { sweepHostIdle } = await import(f.root + '/src/models/hosting/idle.ts')
  const { hostRecords } = await import(f.root + '/src/models/hosting/store.ts')
  const sentBeforeSweep = modal.state.serverRequests.length
  const released: string[] = []
  const verdicts = await sweepHostIdle({ now: Date.now() + 3 * 3600_000, records: hostRecords().filter((row: { id: string }) => row.id === id), lastTurnAt: () => Date.now() - 3600_000, release: async (row: { id: string }) => { released.push(row.id) } })
  check('three idle hours on, the sweep leaves the sleeping Modal server alone: still listed, nothing sent, Terminate stays the user’s', verdicts.length === 0 && released.length === 0 && hostRecords().some((row: { id: string }) => row.id === id) && modal.state.serverRequests.length === sentBeforeSweep, released.join(', ') + ' was ended; the sweep decides in readIdleSince, src/models/hosting/idle.ts')
  const { getContextWindowForModel } = await import(f.root + '/src/models/facts/capabilities.ts')
  check('with the model asleep, its /model row carries the window saved when it was ready', getContextWindowForModel(turnModel) === 262144 && modal.state.serverRequests.length === sentBeforeSweep, String(getContextWindowForModel(turnModel)))
  check('nothing left loopback', escaped.length === 0, escaped.join(', '))
} finally {
  globalThis.fetch = originalFetch
  await modal.close()
  f.close()
}
console.log(failures ? 'MODAL WAKE RED — ' + failures + ' failing of ' + checks : 'MODAL WAKE GREEN — ' + checks + ' checks; a stand-in Modal Server on loopback')
if (failures) process.exit(1)
