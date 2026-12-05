import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ownerOnlyFile } from '../lib/ownerOnly.ts'
import { KEY, mountOffscreen, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { modalFixture } from './modalFixture.mjs'
import { cursorLine, hostListAction, hostListFocus, hostListShown } from './hostList.ts'

if (process.platform === 'win32') {
  console.log('not read on Windows: the stand-in modal and Python are POSIX shell scripts')
  process.exit(0)
}
assert.ok(process.env.MERCURY_CONFIG_DIR, 'scratch MERCURY_CONFIG_DIR required')
delete process.env.MERCURY_HOME
const f = await llmhostFixture()
const modal = await modalFixture(f.baseUrl)
const originalFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname), 'only loopback fixtures: ' + url.origin)
  return originalFetch(input, init)
}, originalFetch)
let mounted: Mounted | undefined
let checks = 0
const check = (name: string, value: unknown, where = 'the Modal vendor is src/models/hosting/vendors/modal.ts, its registry lines vendors/client.ts and vendor.ts, the worker src/models/hosting/worker.ts') => { assert.ok(value, name + ' — ' + where); checks++; console.log('PASS modal ' + name) }
const signal = new AbortController().signal
const failure = async (work: () => Promise<unknown>): Promise<string> => { try { await work() } catch (error) { return error instanceof Error ? error.message : String(error) } throw new Error('expected a failure') }
const words: string[] = []
const exportLines = 'export MODAL_TOKEN_ID=' + modal.tokenId + '\nexport MODAL_TOKEN_SECRET=' + modal.tokenSecret + '\n'
const home = join(modal.dir, 'home')
mkdirSync(home)
writeFileSync(join(home, '.modal.toml'), '[planted]\ntoken_id = "ak-plantedhometoken000000"\ntoken_secret = "as-plantedhometoken000000"\nactive = true\n')
const path = process.env.PATH
Object.assign(process.env, { HOME: home, MODAL_SERVER_URL: 'https://planted.invalid', MODAL_PROFILE: 'planted', MODAL_ENVIRONMENT: 'planted', MODAL_TOKEN_ID: 'ak-plantedenvtoken0000000' })
try {
  const registry = await import(f.root + '/src/models/hosting/vendors/client.ts')
  check('Modal is a vendor of /llmhost', registry.HOST_VENDORS.includes('modal'))
  const { ModalClient, MODAL_CLI_PINS } = await import(f.root + '/src/models/hosting/vendors/modal.ts')
  const { HOST_VENDOR_INFO } = await import(f.root + '/src/models/hosting/vendors/vendor.ts')
  const join2 = HOST_VENDOR_INFO.modal.joinKey!
  const { hostDirectory, hostRecords, removeHostRecord, writeHostRecord } = await import(f.root + '/src/models/hosting/store.ts')
  const modalHome = join(home, '.local', 'share', 'mercury-host', 'modal')
  const proxyKey = (id: string) => join(hostDirectory(), 'modal-proxy', id + '.key')

  check('the two export lines pasted together are one token', (join2(exportLines, undefined) as any).key === modal.key)
  check('modal token set and a pair split by a space read the same', (join2('modal token set --token-id ' + modal.tokenId + ' --token-secret ' + modal.tokenSecret, undefined) as any).key === modal.key && (join2(modal.tokenId + ' ' + modal.tokenSecret, undefined) as any).key === modal.key)
  const idAlone = join2('export MODAL_TOKEN_ID=' + modal.tokenId, undefined) as any
  check('the token ID alone is kept and the card asks for the secret', idAlone.words === 'That is the token ID. Paste the secret (as-…) to go with it.' && !idAlone.words.includes(modal.tokenId) && (join2('export MODAL_TOKEN_SECRET=' + modal.tokenSecret, idAlone.kept) as any).key === modal.key)
  const secretAlone = join2(modal.tokenSecret, undefined) as any
  check('the secret alone is kept and the card asks for the ID', secretAlone.words === 'That is the token secret. Paste the ID (ak-…) to go with it.' && !secretAlone.words.includes(modal.tokenSecret) && (join2(modal.tokenId, secretAlone.kept) as any).key === modal.key)
  assert.throws(() => registry.saveVendorKey('modal', 'export MODAL_TOKEN_ID=' + modal.tokenId), /That is the token ID\./)
  check('a half saves nothing', registry.vendorKey('modal') === undefined)

  const progress: string[] = []
  process.env.PATH = modal.bins.old
  words.push(await failure(() => registry.vendorSetup('modal', signal)))
  check('with no Python 3.11 to 3.15 the setup says what to install and installs nothing', words.at(-1) === 'Modal’s tool needs Python 3.11 to 3.15, and none was found on this computer. Install one (https://www.python.org/downloads/), then choose Modal again. Nothing was installed.' && !existsSync(join(modalHome, 'venv')) && modal.state.calls.every(call => call.role === 'python3'))
  process.env.PATH = modal.bins.full + ':' + path
  const setup = await registry.vendorSetup('modal', signal)
  check('the setup says what it installs, where, how big and with which Python before anything is installed', setup.words === 'Modal’s own tool, modal 1.7.0 with the 28 packages it needs, each pinned (about 60 MB), goes into ' + join(modalHome, 'venv') + ', made with Python 3.15 at ' + join(modal.bins.full, 'python3.15') + ' and pip from PyPI. Mercury runs it for every Modal step; nothing else on this computer changes.' && modal.state.venvs === 0)
  modal.state.failPip = true
  words.push(await failure(() => setup.run(signal, (words: string) => progress.push(words))))
  check('a failed install names the Python and pip’s last line and leaves no venv behind', words.at(-1)!.includes(join(modal.bins.full, 'python3.15') + ' (Python 3.15) failed: ERROR: No matching distribution found for modal==1.7.0 · nothing was left behind') && !existsSync(join(modalHome, 'venv')))
  modal.state.failPip = false
  await setup.run(signal, (words: string) => progress.push(words))
  const pip = modal.state.pipCalls.at(-1)!
  check('the install pins modal 1.7.0 and every package beside it through a constraints file, and says each step', pip.includes('modal==1.7.0') && pip[pip.indexOf('-c') + 1] === join(modalHome, 'constraints.txt') && modal.state.constraints.at(-1) === MODAL_CLI_PINS.join('\n') + '\n' && MODAL_CLI_PINS.length === 29 && existsSync(join(modalHome, 'venv', '.mercury-modal')) && progress.at(-2) === 'installing modal 1.7.0 and its 28 pinned packages with pip')
  check('once installed there is nothing to set up', await registry.vendorSetup('modal', signal) === undefined)
  await new ModalClient(modal.key).checkKey(signal)
  const cliCalls = () => modal.state.calls.filter(call => call.role === 'venv' && call.argv.slice(0, 3).join(' ') === '-I -m modal' && call.argv[3] !== '--version')
  check('the token reaches Modal’s tool in its environment only, with Mercury’s own empty config and no planted name', cliCalls().length === 1 && cliCalls().every(call => call.env.MODAL_TOKEN_ID === modal.tokenId && call.env.MODAL_TOKEN_SECRET === modal.tokenSecret && call.env.MODAL_CONFIG_PATH === join(modalHome, 'modal.toml') && call.env.MODAL_TRACEBACK === '1' && !('MODAL_SERVER_URL' in call.env) && !('MODAL_PROFILE' in call.env) && !('MODAL_ENVIRONMENT' in call.env)) && readFileSync(join(modalHome, 'modal.toml'), 'utf8') === '' && ownerOnlyFile(join(modalHome, 'modal.toml')))

  words.push(await failure(() => new ModalClient(modal.tokenId + ':as-wrongsecret0000000000000').checkKey(signal)))
  check('a refused token says what to do', words.at(-1) === 'Modal refused this token. Make a new one at https://modal.com/settings/tokens and paste both parts. Nothing was saved.')
  modal.state.mode = 'deny'
  words.push(await failure(() => new ModalClient(modal.key).checkKey(signal)))
  check('a token with no access says what to do', words.at(-1) === 'Modal knows this token but gives it no access to this workspace. Make one with access at https://modal.com/settings/tokens and paste both parts. Nothing was saved.')
  modal.state.mode = 'unreachable'
  words.push(await failure(() => new ModalClient(modal.key).checkKey(signal)))
  check('a Modal that cannot be reached says what to do', words.at(-1) === 'Modal did not answer in 30 s. Nothing was saved. Check the connection and paste the token again.')
  modal.state.mode = 'silent'
  words.push(await failure(() => new ModalClient(modal.key, { requestTimeoutMs: 600 }).checkKey(signal)))
  check('a Modal that never answers is given up and says what to do', words.at(-1) === 'Modal did not answer in 30 s. Nothing was saved. Check the connection and paste the token again.')
  modal.state.mode = ''
  modal.state.oddShape = true
  words.push(await failure(() => new ModalClient(modal.key).pods(signal)))
  check('an app list in a shape Mercury does not read is refused, not taken as an empty account', /shape Mercury does not read/.test(words.at(-1)!))
  modal.state.oddShape = false

  const client = new ModalClient(modal.key, { pollMs: 5, readyTimeoutMs: 2000 })
  const offers = await client.offers(signal)
  check('offers are Mercury’s recipes at Modal’s GPU list price, by the second', offers.find((row: any) => row.recipe.id === 'qwen38-27b-h200')?.price === 0.001386 * 3600 && offers.find((row: any) => row.recipe.id === 'gpt-oss-120b-h100')?.price === 0.001192 * 3600 && offers.find((row: any) => row.recipe.id === 'mimo26-flash-h200')?.price === 0.001386 * 3600 * 4)
  check('B300, B200, RTX PRO 6000, several machines and TensorFold are left out and named', offers.length > 0 && offers.every((row: any) => ['H200', 'H100'].includes(row.recipe.gpu) && (row.recipe.nodes ?? 1) === 1 && row.recipe.engine !== 'tensorfold') && ['B300', 'B200', 'RTX PRO 6000', 'several machines', 'TensorFold', 'sleeps after 15 min idle'].every(word => client.offersNote().includes(word)))
  check('the confirm lines say the price is the GPU’s list price with its date and what the idle tail costs', client.priceLines(4.99).join(' ').includes('$4.99/hr: the GPU list price of 4 Dec 2026, billed by the second, + CPU and memory as used') && client.priceLines(4.99)[1].includes('stays up 15 min (about $1.25), then sleeps at $0'))

  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const { llmHostPopupRequest } = await import('../../src/commands/llmhost/llmhost.tsx')
  const { createHostRoad } = await import(f.root + '/src/models/hosting/index.ts')
  const { runHostJob } = await import(f.root + '/src/models/hosting/worker.ts')
  const { configuredCompatEndpoints } = await import(f.root + '/src/models/roads/openaicompat/compatAccounts.ts')
  const jobs: Promise<void>[] = []
  const road = createHostRoad({ pauseMs: 5, readyTimeoutMs: 2000, sessionId: 'modal-fixture', startJob: (record: any) => jobs.push(runHostJob(record.id, record.generation, { pauseMs: 5, timeoutMs: 8000 })) })
  const scene = (columns: number) => React.createElement(AppStateProvider, {}, React.createElement(ThemeProvider, {}, React.createElement(KeybindingSetup, {}, React.createElement(Box, { flexDirection: 'column', width: columns, height: 44 }, React.createElement(SettingsPopupSlot)))))
  mounted = await mountOffscreen(scene(120), 120, 44)
  const until = async (needle: string) => assert.ok(await waitFor(() => mounted!.screen().includes(needle), 20000), 'screen reaches ' + needle + '\n' + mounted!.screen())
  const choose = async (needle: string) => {
    for (const key of [KEY.down, KEY.up]) {
      for (let n = 0; n < 100; n++) {
        const selected = mounted!.lines().find(line => line.includes('› ')) ?? ''
        if (selected.includes(needle)) { mounted!.push(KEY.enter); return }
        mounted!.push(key)
        if (!await waitFor(() => (mounted!.lines().find(line => line.includes('› ')) ?? '') !== selected, 3000)) break
      }
    }
    throw new Error('Choice not found: ' + needle + '\n' + mounted!.screen())
  }
  const screens: string[] = []
  const seen = () => { screens.push(mounted!.screen()); return mounted!.screen().replace(/[│\s]+/g, ' ') }
  popup.openSettingsPopup(llmHostPopupRequest(road)); await until('❯'); mounted.push('q'); await until('/ q'); mounted.push('wen3.8-27b')
  assert.ok(await hostListFocus(mounted, () => cursorLine(mounted!).includes('Qwen3.8-27B')), 'the search lands on Qwen3.8-27B\n' + mounted.screen())
  mounted.push(KEY.enter); await until('WEIGHTS')
  await choose('Connect Modal'); await until('Create a token at https://modal.com/settings/tokens')
  check('the attach card says where to make the token and what to paste', seen().includes('Create a token at https://modal.com/settings/tokens. Paste its ID (ak-…) and secret (as-…) together; Modal shows the secret once.'))
  mounted.push('\x1b[200~' + exportLines + '\x1b[201~'); await waitFor(() => false, 300); seen(); mounted.push(KEY.enter)
  await until('Rent · Modal')
  check('the two export lines pasted at once are kept as one token', registry.vendorKey('modal') === modal.key)
  await choose('Rent · Modal 1× H200'); await until('Confirm the hourly price')
  const confirm = seen()
  check('the confirm step names the tool, the token’s path, the idle end and the Volume before anything is made', confirm.includes('Mercury runs Modal’s own command-line tool from its folder') && confirm.includes('It sleeps after 15 min idle and costs $0 asleep.') && confirm.includes('Modal Volume named for the model') && modal.state.deploys.length === 0)
  await choose('Confirm $4.99/hr'); await until('Machine controls')
  check('the worker reaches ready and registers the model', await waitFor(() => hostRecords().some((row: any) => row.vendor === 'modal' && row.jobState === 'ready'), 15000))
  const record = hostRecords().find((row: any) => row.vendor === 'modal' && row.jobState === 'ready')!
  const deploy = modal.state.deploys[0]!
  const cmd = String(deploy.set['--cmd'])
  const script = cmd.replace(/^-c '/, '').replace(/'$/, '').replaceAll("'\\''", "'")
  check('the Server is deployed from the recipe’s own image and engine on 0.0.0.0:30000 as one argument list', deploy.set['--image'] === 'docker.io/lmsysorg/sglang:latest' && deploy.set['--port'] === '30000' && deploy.set['--entrypoint'] === 'bash' && cmd.startsWith("-c '") && cmd.endsWith("'") && script.includes("'sglang' 'serve' '--model-path' '/workspace/mercury-host/qwen38-27b-h200/weights'") && script.includes("'--host' '0.0.0.0' '--port' '30000'") && deploy.args.includes('-y'))
  check('it sleeps after 15 min idle on one container, on the recipe’s GPU, with its weights on a Volume named for the model', deploy.set['--gpu'] === 'H200:1' && deploy.set['--target-concurrency'] === 'none' && deploy.set['--scaledown-window'] === '900' && deploy.set['--volume'] === 'mercury-qwen-qwen3.8-27b-fp8:/workspace/mercury-host/qwen38-27b-h200' && deploy.set['--app-name'] === record.id && Number(deploy.set['--startup-timeout']) >= 5400)
  const bearer = readFileSync(proxyKey(record.id), 'utf8').trim()
  check('the endpoint is reached only with its own proxy token, kept owner-only', modal.state.tokens.size === 1 && ownerOnlyFile(proxyKey(record.id)) && bearer.startsWith([...modal.state.tokens.keys()][0] + '.') && modal.state.coldStarts === 1 && configuredCompatEndpoints().some((row: any) => row.name === record.provider && row.baseUrl === modal.proxyOrigin + '/v1'))
  const before = modal.state.serverRequests.length
  const settled = await Promise.race([Promise.all(jobs).then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 1500))])
  check('after ready the worker never polls the Server, so it can sleep', settled && modal.state.serverRequests.length === before)
  const awake = await client.get(record.id, signal)
  check('awake, the row bills the GPU list price and says until when', awake.status === 'RUNNING' && awake.cost === record.price && JSON.stringify(client.stateWords(awake)) === JSON.stringify({ state: 'awake', words: 'Modal server · awake · $4.99/hr until 15 min after the last request' }))
  modal.sleep(record.id)
  const asleep = (await client.pods(signal)).find((row: any) => row.id === record.id)
  check('asleep, the row costs $0 now and the user’s own apps are not Mercury’s', asleep?.status === 'EXITED' && asleep.cost === 0 && JSON.stringify(client.stateWords(asleep)) === JSON.stringify({ state: 'asleep · wakes on a request', words: 'Modal server · asleep · $0 now · the next request wakes it' }) && !(await client.pods(signal)).some((row: any) => row.name === 'my-own-app'))
  const waking = await client.resume(record.id)
  check('picking a sleeping model wakes it', waking.status === 'PROVISIONING' && JSON.stringify(client.stateWords(waking)) === JSON.stringify({ state: 'waking', words: 'Modal server · waking · billed from now' }) && modal.state.coldStarts === 2 && await waitFor(() => false, 80) === false && (await client.resume(record.id)).status === 'RUNNING')
  const app = modal.appNamed(record.id)
  const hour = new Date(Math.floor(Date.parse(record.startedAt) / 3600_000) * 3600_000).toISOString().slice(0, 19)
  const next = new Date(Date.parse(hour + 'Z') + 3600_000).toISOString().slice(0, 19)
  modal.state.billing.push({ object_id: app.app_id, description: record.id, environment: 'main', interval_start: hour, cost: '0.41' }, { object_id: app.app_id, description: record.id, environment: 'main', interval_start: next, cost: '0.10' }, { object_id: 'ap-someoneelse00000000000', description: 'my-own-app', environment: 'main', interval_start: hour, cost: '9.99' })
  const spend = await client.spend(record.id, signal)
  check('the cost so far is Modal’s own report for this app, with the hour it runs to', Math.abs(spend.usd - 0.51) < 1e-9 && spend.through === new Date(Date.parse(next + 'Z') + 3600_000).toISOString())
  const closePopup = async () => {
    for (let n = 0; n < 4 && popup.isSettingsPopupOpen(); n++) { mounted!.push(KEY.esc); await waitFor(() => !popup.isSettingsPopupOpen(), 1500) }
    assert.ok(!popup.isSettingsPopupOpen(), 'esc closes the popup\n' + mounted!.screen())
  }
  const paidList = async () => { popup.openSettingsPopup(llmHostPopupRequest(road)); await until('❯'); assert.ok(await hostListAction(mounted!, 'MORE', 'More options'), 'the list reaches More options\n' + mounted!.screen()); await until('Where should the model run?'); await choose('Machines I’m paying for'); await until('Modal: ') }
  const modalHeading = async (): Promise<string> => {
    popup.openSettingsPopup(llmHostPopupRequest(road)); assert.ok(await hostListShown(mounted!), 'the list settles\n' + mounted!.screen())
    assert.ok(await hostListFocus(mounted!, () => cursorLine(mounted!).includes('MODAL ·')), 'the cursor reaches the MODAL heading\n' + mounted!.screen())
    const line = cursorLine(mounted!).replace(/^[\s│]*❯\s/, '').replace(/[\s│]+$/, '')
    await closePopup()
    return line
  }
  const through = new Date(spend.through).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  await choose('Close'); await until('/llmhost → Machines')
  check('closing the controls with the model awake says until when it bills, and names no Stop', seen().includes(record.id + ' · Modal server · awake · $4.99/hr until 15 min after the last request · /llmhost → Machines I’m paying for') && !seen().includes('Stop or Terminate'))
  await closePopup(); await paidList()
  check('Machines I’m paying for reads it awake, with Modal’s own figure so far', seen().includes('Modal server · awake · $4.99/hr until 15 min after the last request · ' + record.id + ' · $0.51 billed through ' + through) && !seen().includes('so far + storage'))
  check('Machines I’m paying for counts it as one Modal server', /Modal: 1 server(?!s)/.test(seen()))
  await closePopup()
  modal.sleep(record.id)
  const coldBefore = modal.state.coldStarts
  await paidList()
  check('asleep, the same row reads $0 now and no storage bill', seen().includes('Modal server · asleep · $0 now · the next request wakes it · ' + record.id + ' · $0.51 billed through ' + through) && !seen().includes('storage still bills'))
  await choose('Modal server'); await until('Wake it')
  await waitFor(() => false, 1200)
  check('its controls offer to wake it, and to close leaving it asleep at $0', seen().includes('Wake it · billed from now') && seen().includes('Close · leave it asleep at $0') && !seen().includes('Resume endpoint'))
  await choose('Wake it'); await until('Wake Modal server')
  check('waking asks first, with its price and when it sleeps again, and sends nothing before the answer', seen().includes('Its first request starts the container at $4.99/hr, billed by the second from now, + CPU and memory as used; it sleeps again 15 min after the last request.') && seen().includes('Confirm wake') && !seen().includes('HF resumes') && modal.state.coldStarts === coldBefore)
  await choose('Cancel'); await until('Close · leave it asleep at $0')
  await choose('Close · leave it asleep at $0'); await until('/llmhost → Machines')
  check('closing with the model asleep says nothing bills and claims no disk', seen().includes(record.id + ' · Modal server · asleep · $0 now · the next request wakes it · /llmhost → Machines I’m paying for') && !seen().includes('disk storage still bills') && modal.state.coldStarts === coldBefore)
  const volume = 'mercury-qwen-qwen3.8-27b-fp8'
  const volumePrice = '$0.09 a GiB a month with 1 TiB a month free'
  const volumeRow = 'Modal Volume ' + volume + ' · Qwen/Qwen3.8-27B-FP8 · 31 GB · ' + volumePrice + ' · weights'
  const deletes = () => modal.state.calls.filter((call: any) => call.argv.slice(3, 5).join(' ') === 'volume delete').length
  const volumeWhere = 'the Volume rows and their delete step are src/models/hosting/modalVolumes.ts, listed and routed by the paid list in src/models/hosting/index.ts, its users read from Modal by volumeUse and worded by modalVolumeUseWords in src/models/hosting/vendors/modal.ts'
  modal.state.volumes.get(volume).files.push({ filename: 'model-00001-of-00002.safetensors', size: 20_000_000_000 }, { filename: 'model-00002-of-00002.safetensors', size: 10_890_049_597 })
  await closePopup(); await paidList()
  check('Machines I’m paying for lists the Volume with its size and price, and the server that uses it', seen().includes(volumeRow + ' · used by server ' + record.id), volumeWhere)
  await choose('Modal Volume'); await until('Terminate it first')
  check('and does not delete it while that server lives: it says to Terminate first', seen().includes('The Modal server ' + record.id + ' uses the Volume ' + volume + '. Terminate it first; nothing was deleted.') && /Terminate it first/.test(await failure(() => client.deleteKeptVolume(volume, signal))) && modal.state.volumes.has(volume) && deletes() === 0, volumeWhere)
  await closePopup(); await paidList(); await choose('Modal server'); await until('Wake it')
  const controls = seen()
  await choose('Terminate'); await until('Confirm terminate')
  const confirming = seen()
  await choose('Confirm terminate'); await until('terminated')
  const ended = seen()
  check('ending stops the app, deletes its proxy token and reads both back before saying nothing bills', app.state === 'stopped' && modal.state.tokens.size === 0 && !existsSync(proxyKey(record.id)) && !hostRecords().some((row: any) => row.id === record.id) && !configuredCompatEndpoints().some((row: any) => row.name === record.provider) && mounted.screen().includes('no compute bills'))
  check('Terminate on a Modal row, its confirmation and its result name the Volume that stays and what it costs', controls.includes('Terminate · Volume ' + volume + ' stays · ' + volumePrice) && !controls.includes('Terminate · delete') && confirming.includes('Stops the server and deletes its proxy token. The weights stay on the Modal Volume ' + volume + ', ' + volumePrice + ', until you delete it in Machines I’m paying for.') && !confirming.includes('Permanently delete') && ended.includes('Modal server terminated · no compute bills · the weights stay on the Modal Volume ' + volume + ', ' + volumePrice + ' · Machines I’m paying for deletes it.') && modal.state.volumes.has(volume), 'the words are controlWords().terminate in src/models/hosting/vendors/modal.ts, read by the controls, the confirmation and the end in src/models/hosting/index.ts')
  const kept = await client.keptVolumes(signal)
  check('the weights stay on a Volume named for the model after the end, with what it holds', kept.length === 1 && kept[0].name === volume && kept[0].model === 'Qwen/Qwen3.8-27B-FP8' && kept[0].bytes === 30_890_049_597)
  const headingAt = (shown: number) => ['MODAL', 'token connected', '1 kept volume', 'sleeps after 15 min idle', '$0 asleep', 'billed by the second', 'GPU list prices of 4 Dec 2026'].slice(0, 3 + shown).join(' · ')
  await closePopup()
  const wide = await modalHeading()
  mounted.unmount(); mounted = await mountOffscreen(scene(100), 100, 44)
  const narrow = await modalHeading()
  check('MODAL’s heading is whole at 120 columns and at 100: a clause that cannot stand whole is not drawn, the price date first', wide === headingAt(3) && narrow === headingAt(2), 'its clauses are HOST_VENDOR_INFO.modal.heading in src/models/hosting/vendors/vendor.ts, drawn whole or not at all by headingWords in src/models/facts/modelPickerGroups.ts · read at 120: ' + wide + ' · at 100: ' + narrow)
  const stray = await client.create((await client.offers(signal)).find((row: any) => row.recipe.id === 'qwen38-27b-h200')!, '', 'mercury-5ca1ab1e-0ff')
  await paidList()
  const strayList = seen()
  await choose('Modal Volume'); assert.ok(await waitFor(() => /nothing was deleted|Delete Modal Volume\?/.test(mounted!.screen().replace(/[│\s]+/g, ' ')), 20000), 'the Volume’s ↵ answers\n' + mounted.screen())
  check('a Mercury server Modal lists with no record in this profile blocks the delete, named on the row and in the refusal', strayList.includes(volumeRow + ' · may be used by server ' + stray.id) && seen().includes('Modal lists the Mercury server ' + stray.id + ', and this profile cannot tell which Volume it uses. Terminate it in Machines I’m paying for, or delete the Volume ' + volume + ' from the profile that rented it; nothing was deleted.') && modal.state.volumes.has(volume) && deletes() === 0, volumeWhere)
  await closePopup(); await client.terminate(stray.id)
  const ghost = 'mercury-0dd0dd0d-0dd'
  writeHostRecord({ ...record, id: ghost, name: ghost, provider: undefined, status: 'TERMINATED', jobState: 'failed', step: 'pod no longer listed' })
  registry.saveVendorKey('lambda', 'fixture-unread-lambda-key')
  await paidList()
  check('a TERMINATED record whose app Modal does not list, kept while Lambda is unread, uses nothing: the row names no server', seen().includes('Lambda: unread') && hostRecords().some((row: any) => row.id === ghost) && seen().includes(volumeRow) && !seen().includes('used by server'), volumeWhere)
  await choose('Modal Volume'); await until('Delete Modal Volume?')
  const asked = seen()
  await choose('Confirm Delete Modal Volume'); await until('Modal Volume deleted')
  check('it is deleted by the step a Runpod or Vast.ai disk takes, which says Modal may still bill deleted data for up to four days', asked.includes('The weights are gone after deletion; the next rental downloads them again. Modal may still bill the deleted data for up to four days.') && asked.includes('Confirm Delete Modal Volume') && seen().includes('Modal Volume deleted · verified absent from the volume list · Modal may still bill its data for up to four days · the next rental downloads the weights again.') && !modal.state.volumes.has(volume) && deletes() === 1, volumeWhere)
  removeHostRecord(ghost); registry.saveVendorKey('lambda', null)
  check('the Volume goes only when asked, and is read back gone', (await client.keptVolumes(signal)).length === 0 && /only the Volumes it named/.test(await failure(() => client.deleteKeptVolume('my-own-volume', signal))))

  const again = (await client.offers(signal)).find((row: any) => row.recipe.id === 'qwen38-27b-h200')!
  const held = await client.create(again, '', 'mercury-a1b2c3d4-e5f')
  modal.state.holdStop = true
  words.push(await failure(() => new ModalClient(modal.key, { pollMs: 5, readyTimeoutMs: 100 }).terminate(held.id)))
  check('a stop Modal does not confirm says so and what to check', /not confirmed and it may still bill\. Check https:\/\/modal\.com\/apps and Terminate again\./.test(words.at(-1)!))
  modal.state.holdStop = false
  modal.appNamed(held.id).state = 'stopped'
  await client.terminate(held.id)
  check('an app Modal already stopped counts as stopped', modal.state.tokens.size === 0)
  const odd = await client.create(again, '', 'mercury-0f9e8d7c-b6a')
  modal.state.oddShape = true
  words.push(await failure(() => client.terminate(odd.id)))
  modal.state.oddShape = false
  check('ending rests on Mercury’s own app name: the stop and the token’s deletion go out even when the list cannot be read', modal.appNamed(odd.id).state === 'stopped' && modal.state.tokens.size === 0 && /did not confirm/.test(words.at(-1)!))

  renameSync(join(modalHome, 'venv'), join(modalHome, 'venv-aside'))
  const venvsBefore = modal.state.venvs
  words.push(await failure(() => new ModalClient(modal.key).pods(signal)))
  check('with a token saved and the tool gone, a read installs nothing and says what to do', words.at(-1) === 'Modal’s tool (modal 1.7.0) is not installed in Mercury’s folder · ↵ on MODAL in /llmhost installs it' && modal.state.venvs === venvsBefore && Boolean(await registry.vendorSetup('modal', signal)) && modal.state.venvs === venvsBefore)
  renameSync(join(modalHome, 'venv-aside'), join(modalHome, 'venv'))
  const secrets = await import(f.root + '/src/models/sign-in/account-ledger/providerSecrets.ts')
  check('the token is stored once, as ID:secret, owner-only', ownerOnlyFile(secrets.providerSecretsPathForDisplay()) && secrets.readStoredModalToken() === modal.key)
  const shown = [...words, ...screens, ...hostRecords().map((row: any) => JSON.stringify(row)), ...modal.state.calls.map((call: any) => call.argv.join(' '))].join('\n')
  check('neither half of the token is ever on a command line, a screen, a record or a word', !shown.includes(modal.tokenSecret) && !shown.includes(modal.tokenId))
  check('Modal’s tool only ever used the token Mercury gave it', (modal.state.usedTokens ?? []).length > 0 && modal.state.usedTokens.every((token: string) => token === modal.key || token === modal.tokenId + ':as-wrongsecret0000000000000'))
  registry.saveVendorKey('modal', null)
  check('the token can be removed on its own', registry.vendorKey('modal') === undefined)
  console.log('MODAL DRIVE GREEN — ' + checks + ' checks; a stand-in modal and Python on loopback; nothing reached Modal')
} finally {
  process.env.PATH = path
  mounted?.unmount(); (await import('../../src/screen/keys/loadUserBindings.ts')).disposeKeybindingWatcher(); await modal.close(); f.close(); globalThis.fetch = originalFetch
}
