import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, fakeSshRunner } from './runpodFixture.mjs'
import { cursorLine, hostListPick, hostListSettled, runningRow } from './hostList.ts'
import { RETIRED_ENGINE_POD_RECIPE, earlierBankEntry, earlierHomeFiles, earlierPodRecord } from '../identity/forbidden-retired-engine.ts'
import { ggufBytes, plainModelHeader } from '../local-setup/fixtures/ggufFixture.mjs'
import type { LlmHostQuestion, LlmHostRoad } from '../../src/models/llm-host/index.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const f = await llmhostFixture()
const HOME = f.home
const POD = 'earlier-pod'
const PRICE = 0.89
const rp = await runpodFixture()
const nativeFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.origin === 'https://api.runpod.io') return nativeFetch(new Request(rp.baseUrl.replace('/v2', '') + url.pathname + url.search, request))
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') throw new Error('This proof only permits loopback fixtures')
  return nativeFetch(request)
}, nativeFetch)
let mounted: Mounted | undefined
let checks = 0
const WHERE = 'a pod record of an earlier release is read by hostRecords in src/models/hosting/store.ts, listed by the paid-pods rows in src/models/hosting/door.ts, and stopped and terminated by the machine controls in src/models/hosting/index.ts; a host box it left is read by listBoxes in src/models/hosting/boxes.ts; a Bank entry it left is read by readBankRegistry, bankedHostRecipes and unservedBankEntries in src/models/hosting/bank.ts, listed by bankGroup in src/models/hosting/doorList.ts and forgotten by the unserved: choice in src/models/hosting/door.ts'
const check = (name: string, truth: unknown, detail = ''): void => { assert.ok(truth, name + ' — ' + detail + ' — ' + WHERE); checks++; console.log('PASS ' + name) }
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
  const { writeStoredRunpodApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { hostRecords, readHostRecord } = await import('../../src/models/hosting/store.ts')
  const { currentHostRecipes, hostRecipeOfRecord } = await import('../../src/models/hosting/recipesFile.ts')
  const { listBoxes } = await import('../../src/models/hosting/boxes.ts')
  const bank = await import('../../src/models/hosting/bank.ts')
  const { ggufLocalRecipe } = await import('../../src/models/local-setup/ggufModels.ts')
  const { readSetupBank } = await import('../../src/models/local-setup/setupList.ts')
  const helper = await import('../../src/models/roads/local/helperModel.ts')
  const GIB = 1024 ** 3
  const BANK = join(HOME, 'model-bank')
  const WEIGHTS_4B = 'Qwen3.5-4B-Q4_K_M.gguf'
  const gguf = ggufBytes(plainModelHeader({ architecture: 'qwen35', window: 262_144, layers: 4, embedding: 2560, vocab: 248_320, kvHeads: 4, ffn: 9728 }))
  const recipe4b = ggufLocalRecipe('unsloth/Qwen3.5-4B-GGUF', 'a'.repeat(40), 'Q4_K_M', [{ path: WEIGHTS_4B, size: gguf.length, sha256: createHash('sha256').update(gguf).digest('hex') }], 48 * GIB)
  bank.rememberBankFolder(BANK)
  mkdirSync(bank.bankModelPath(BANK, recipe4b), { recursive: true })
  writeFileSync(join(bank.bankModelPath(BANK, recipe4b), WEIGHTS_4B), gguf)
  await bank.sealBank(recipe4b, BANK, new AbortController().signal)
  const left = earlierBankEntry(BANK)
  const registryFile = join(HOME, 'host', 'bank.json')
  const registry = JSON.parse(readFileSync(registryFile, 'utf8')) as { models: Record<string, unknown> }
  mkdirSync(left.entry.path as string, { recursive: true })
  writeFileSync(join(left.entry.path as string, 'model.safetensors'), 'weights of an earlier release')
  writeFileSync(registryFile, JSON.stringify({ ...registry, models: { ...registry.models, [left.key]: left.entry } }) + '\n', { mode: 0o600 })
  const leftName = basename(left.entry.path as string)
  writeStoredRunpodApiKey(rp.key)
  const since = new Date(Date.now() - 2 * 3600_000).toISOString()
  rp.state.pods.set(POD, { id: POD, name: 'mercury-' + POD, status: 'RUNNING', cost: PRICE, createdAt: since, startedAt: since })
  const files = { ...earlierHomeFiles(POD), ['host/pods/' + POD + '.json']: JSON.stringify(earlierPodRecord(POD, since, PRICE)) + '\n' }
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(HOME, path)), { recursive: true }); writeFileSync(join(HOME, path), text, { mode: 0o600 }) }

  const record = readHostRecord(POD)!
  check('the record an earlier release wrote is read whole', hostRecords().length === 1 && record.recipe === RETIRED_ENGINE_POD_RECIPE.id && record.status === 'RUNNING' && record.price === PRICE, JSON.stringify(hostRecords()))
  check('its recipe is no recipe of this release: not in the catalogue, and its saved row is not read as one', hostRecipeOfRecord(record) === undefined && !currentHostRecipes().some(recipe => recipe.id === record.recipe))
  let boxes: string
  try { boxes = JSON.stringify(listBoxes().map(box => box.name)) } catch (error) { boxes = 'threw: ' + String(error).slice(0, 300) }
  check('the host box it left beside the record does not stop the computers from being listed', boxes === '[]', boxes)

  let banked: string
  try { banked = JSON.stringify({ folder: bank.bankFolder(), recipes: bank.bankedHostRecipes(BANK).map(recipe => recipe.id), unserved: bank.unservedBankEntries(BANK) }) } catch (error) { banked = 'threw: ' + String(error).slice(0, 300) }
  check('one Bank entry of a recipe this release does not have leaves the registry readable: the folder, the banked 4B and the entry by its own folder and size', banked === JSON.stringify({ folder: BANK, recipes: [recipe4b.id], unserved: [{ key: left.key, name: leftName, path: left.entry.path, bytes: left.entry.bytes }] }), banked)
  const fourB = helper.helperModelChoices({ usable: 36 * GIB, session: null, twoBOnDisk: false }).find(choice => choice.size === '4b')
  check('the helper still finds the banked 4B', fourB?.available === true && fourB.label === '4B (llama.cpp)', JSON.stringify(fourB))
  const setupBank = await readSetupBank({ line: '', machine: { limitBytes: 36 * GIB, source: 'the proof' }, engines: [], fetches: false, ollama: false }, { home: HOME, cwd: HOME, totalMemoryBytes: 48 * GIB })
  const setupRows = setupBank.rows.filter(row => row.action !== true)
  check('/localsetup’s Bank group opens and lists what it can serve: the 4B, and not the entry it cannot', setupRows.length === 1 && setupRows[0]!.id === 'bank:' + recipe4b.id && !setupRows.some(row => row.name.includes(leftName)), JSON.stringify({ status: setupBank.heading.status, rows: setupRows.map(row => [row.id, row.name]) }))

  const ssh = fakeSshRunner('http://127.0.0.1:9', hostRunner)
  const road = createHostRoad({ apiBaseUrl: rp.baseUrl, runner: ssh.runner, sessionId: 'earlier-pod-proof', startJob: () => {} })
  let question: LlmHostQuestion | undefined
  const watched: LlmHostRoad = (ask, emit, signal) => road(plan => { question = plan; return ask(plan) }, emit, signal)
  const open = (): void => { question = undefined; popup.openSettingsPopup(llmHostPopupRequest(watched)) }
  const list = () => question?.step === 'door-models' ? question.list : undefined
  const listShown = async () => assert.ok(await waitFor(() => hostListSettled(list()) && cursorLine(mounted!) !== '', 15000), 'the grouped list opens and every vendor answers\n' + mounted!.screen())
  const heading = async (needle: string) => assert.ok(await waitFor(() => mounted!.lines().slice(0, 4).join(' ').includes(needle), 15000), 'question reaches ' + needle + '\n' + mounted!.screen())
  const until = async (needle: string) => assert.ok(await waitFor(() => mounted!.screen().includes(needle), 15000), 'screen reaches ' + needle + '\n' + mounted!.screen())
  const selected = () => mounted!.lines().find(line => line.includes('› ')) ?? ''
  const walk = async (needle: string) => {
    for (let n = 0; n < 40; n++) {
      const before = selected()
      if (before.includes(needle)) return
      mounted!.push(KEY.down)
      assert.ok(await waitFor(() => selected() !== before, 3000), 'selection reaches ' + needle + '\n' + mounted!.screen())
    }
    throw new Error('Choice not found: ' + needle)
  }
  const choose = async (needle: string) => { await walk(needle); mounted!.push(KEY.enter) }
  const close = async () => { mounted!.push(KEY.esc); assert.ok(await waitFor(() => !popup.isSettingsPopupOpen(), 5000), 'the /llmhost popup did not close within 5000 ms after Esc') }
  mounted = await mountOffscreen(React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(Box, { flexDirection: 'column', width: 120, height: 44 }, React.createElement(SettingsPopupSlot)))), 120, 44)

  const shown = (): string => mounted!.screen().split('\n').filter(line => line.trim() !== '' && !/^ │\s+│$/.test(line)).join('\n')
  const said = (): string => mounted!.screen().replace(/[│\s]+/g, ' ')
  open(); await listShown()
  const running = list()!.groups.find(group => group.id === 'host:running')
  check('/llmhost lists it under RUNNING with what it costs now and so far', running !== undefined && running.status.startsWith('1 model · $0.89/hr now · ~$1.78 so far') && runningRow(list(), POD)?.line.includes('· running · $0.89/hr · 120 min · ~$1.78 so far') === true && cursorLine(mounted).includes('$0.89/hr') && cursorLine(mounted).includes('1× RTX 5090'), JSON.stringify(running) + '\n' + shown())
  const bankGroup = () => list()!.groups.find(group => group.id === 'host:bank')
  const leftRow = () => bankGroup()?.rows.find(row => row.value === 'unserved:' + leftName)
  check('BANK lists both: the 4B, and the entry no recipe serves by its own folder and size, counted in the group’s models and bytes', bankGroup()?.status.includes(' · 2 models · 16 GB') === true && bankGroup()!.rows.some(row => row.value === 'banked:' + recipe4b.id) && leftRow()?.line === leftName + ' · 16 GB · on this drive only · no recipe serves it', JSON.stringify(bankGroup()))
  assert.ok(await hostListPick(mounted, list, 'pods'), 'RUNNING offers Machines I’m paying for\n' + mounted.screen())
  await heading('Machines I’m paying for')
  check('Machines I’m paying for lists it with its vendor, price, time and spend', shown().includes('Runpod: 1 pod') && shown().includes('Runpod pod ' + POD + ' · mercury-' + POD + ' · running · $0.89/hr · 120 min · ~$1.78 so far + storage'), shown())
  await choose(POD); await heading('Machine controls')
  check('its controls offer Stop and Terminate with the price and the spend', shown().includes('Stop · keep the disk (storage still bills)') && shown().includes('Terminate · delete the machine and its disk') && /\$0\.89\/hr · 2h 0m \d+s elapsed · ~\$1\.78 so far \+ storage/.test(shown()), shown())
  await choose('Stop'); await heading('Stop · keep the disk'); await choose('Confirm stop')
  assert.ok(await waitFor(() => rp.state.stops === 1 && readHostRecord(POD)?.status === 'EXITED' && shown().includes('Stopped · compute ended'), 15000), 'Stop reaches the vendor and the record\n' + shown())
  check('Stop stops it at the vendor once: the record reads EXITED, the screen says compute ended and the disk bills until Terminate, and nothing was deleted', rp.state.stops === 1 && rp.state.deletes === 0 && rp.state.creates === 0 && shown().includes('Stopped · compute ended; disk storage still bills until Terminate.') && shown().includes('· $0.00/hr'), shown())
  await choose('Terminate'); await heading('Terminate · delete the machine and its disk')
  check('Terminate asks first, naming the pod and what is deleted', shown().includes('mercury-' + POD + ' · ' + POD) && shown().includes('Permanently delete this pod and everything on its volume disk.') && rp.state.deletes === 0, shown())
  await choose('Confirm terminate')
  assert.ok(await waitFor(() => rp.state.deletes === 1 && readHostRecord(POD) === undefined && shown().includes('Machine terminated'), 15000), 'Terminate reaches the vendor and the record\n' + shown() + JSON.stringify(readHostRecord(POD)))
  check('Terminate deletes it at the vendor once, its record leaves the paid list, and the screen says the machine and its disk are gone', rp.state.deletes === 1 && !rp.state.pods.has(POD) && hostRecords().length === 0 && shown().includes('Machine terminated · its disk is deleted'), shown() + JSON.stringify(hostRecords()))
  await close()
  open(); await listShown()
  assert.ok(await hostListPick(mounted, list, 'unserved:' + leftName), 'BANK offers the entry no recipe serves and ↵ opens it\n' + mounted.screen())
  await heading(leftName)
  check('↵ on that entry says where it is, how large, that no recipe serves it, and that forgetting keeps the folder', said().includes(join('model-bank', leftName) + ' · 16 GB') && said().includes('No recipe of this release serves these weights. Forgetting takes them off the Bank’s list; the folder stays on the drive.') && said().includes('Forget · the folder stays on the drive') && said().includes('Keep it listed'), shown())
  await choose('Forget')
  assert.ok(await waitFor(() => hostListSettled(list()) && bankGroup() !== undefined && leftRow() === undefined, 15000), 'the list comes back without the forgotten entry\n' + shown())
  const after = JSON.parse(readFileSync(registryFile, 'utf8')) as { folder: string; models: Record<string, unknown> }
  check('Forget takes the entry off the Bank’s list and out of the registry; its folder and the banked 4B stay', !(left.key in after.models) && Object.keys(after.models).length === 1 && after.folder === BANK && existsSync(join(left.entry.path as string, 'model.safetensors')) && bankGroup()!.status.includes(' · 1 model · ') && bank.bankedHostRecipes(BANK).length === 1 && said().includes(leftName + ' is off the Bank’s list · '), shown())
  check('what the earlier release left beside the record stays as it was written: nothing is rewritten, moved or deleted', Object.entries(earlierHomeFiles(POD)).every(([path, text]) => existsSync(join(HOME, path)) && readFileSync(join(HOME, path), 'utf8') === text), Object.keys(earlierHomeFiles(POD)).filter(path => !existsSync(join(HOME, path)) || readFileSync(join(HOME, path), 'utf8') !== earlierHomeFiles(POD)[path]).join(', '))
} finally {
  mounted?.unmount()
  rp.close?.()
  f.close()
  globalThis.fetch = nativeFetch
}
console.log('EARLIER POD KEPT GREEN — ' + checks + ' checks; only loopback responses, no real pods')
process.exit(0)
