import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { ownerOnlyFile } from '../lib/ownerOnly.ts'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { VastClient, VAST_KEY_NOTICE, VAST_STORAGE_NOTICE, VAST_GPU_NAMES } from '../../src/models/hosting/vendors/vast.ts'
import { LambdaClient, LAMBDA_KEY_NOTICE, LAMBDA_STORAGE_NOTICE, LAMBDA_USER_DATA, lambdaGpu } from '../../src/models/hosting/vendors/lambda.ts'
import { HostCreateError, HostVendorHttpError, VendorApi, keyMaterial } from '../../src/models/hosting/vendors/http.ts'
import { z } from 'zod/v4'
import { runpodVendor, type HostVendor } from '../../src/models/hosting/vendors/vendor.ts'
import { RunpodClient } from '../../src/models/hosting/runpod.ts'
import { HOST_RECIPES, recipeFits } from '../../src/models/hosting/recipes.ts'
import { vastFixture } from './vastFixture.mjs'
import { lambdaFixture } from './lambdaFixture.mjs'
import { runpodFixture } from './runpodFixture.mjs'

const home = process.env.MERCURY_CONFIG_DIR
assert.ok(home && !resolve(home).startsWith(join(homedir(), '.mercury')), 'a scratch config home outside the real config is required')
mkdirSync(home, { recursive: true })
let checks = 0
const check = (name: string, value: unknown) => { assert.ok(value, name); checks++; console.log('PASS ' + name) }
const signal = () => new AbortController().signal
const key = 'ssh-ed25519 Zml4dHVyZS1wdWJsaWM= mercury-fixture'
const lambdaKeyName = 'mercury-host-' + createHash('sha256').update(keyMaterial(key)).digest('hex').slice(0, 16)
const originalFetch = globalThis.fetch
const fetches: { url: string; init?: RequestInit }[] = []
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'proof traffic stays on loopback')
  fetches.push({ url: String(url), init })
  return originalFetch(input, init)
}) as typeof fetch
const recipeFile = join(home, 'vendor-recipes.json')
const previousRecipes = process.env.MERCURY_HOST_RECIPES_FILE
const fixtureRecipe = { ...HOST_RECIPES.find(row => row.id === 'glm53-flash-b200-community')!, vramGb: 180 }
const override = () => {
  writeFileSync(recipeFile, JSON.stringify({ version: 1, publishedAt: '2026-10-20', recipes: [fixtureRecipe] }))
  process.env.MERCURY_HOST_RECIPES_FILE = recipeFile
}
const resetRecipes = () => { if (previousRecipes === undefined) delete process.env.MERCURY_HOST_RECIPES_FILE; else process.env.MERCURY_HOST_RECIPES_FILE = previousRecipes }
const expectFailure = async (work: () => Promise<unknown>, pattern: RegExp): Promise<Error> => {
  try { await work() } catch (error) { assert.ok(error instanceof Error, `expected thrown Error matching ${pattern}, got ${typeof error}; check vendor client error wrapping`); assert.match(error.message, pattern); return error }
  throw new Error('Expected failure: ' + pattern)
}
try {
  const { HOST_VENDORS, vendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  check('the rental registry includes all eight adapters', HOST_VENDORS.join(',') === 'runpod,vast,lambda,huggingface,hyperstack,verda,digitalocean,modal')
  const secrets = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { hfEndpointsFixture } = await import('./hfEndpointsFixture.mjs')
  const { HuggingfaceClient } = await import('../../src/models/hosting/vendors/huggingface.ts')
  const hf = await hfEndpointsFixture()
  try {
    const managed: HostVendor = new HuggingfaceClient(hf.key, hf.baseUrl)
    check('HF implements the managed contract without root disk or SSH', managed.vendor === 'huggingface' && managed.capabilities.managed && managed.capabilities.stop && managed.capabilities.persistentDisk === 'none' && Boolean(managed.managedEndpoint))
    check('HF lists real shapes and does not offer B200 stock', (await managed.offers(signal())).every(row => row.recipe.gpu !== 'B200') && managed.shapes().length > 0)
  } finally { await hf.close() }
  const signIns = (): string | null => (existsSync(join(home, '.sign-ins.json')) ? readFileSync(join(home, '.sign-ins.json'), 'utf8') : null)
  const signInsBefore = signIns()
  secrets.writeStoredRunpodApiKey('fixture-runpod-preserved')
  secrets.writeStoredVastApiKey(' fixture-vast ')
  secrets.writeStoredLambdaApiKey(' fixture-lambda ')
  check('both key slots trim, coexist and preserve the Runpod key', secrets.readStoredVastApiKey() === 'fixture-vast' && secrets.readStoredLambdaApiKey() === 'fixture-lambda' && secrets.readStoredRunpodApiKey() === 'fixture-runpod-preserved')
  check('vendor keys use the private auth-scoped store', secrets.providerSecretsPathForDisplay().startsWith(resolve(home)) && ownerOnlyFile(secrets.providerSecretsPathForDisplay()))
  secrets.writeStoredVastApiKey(null); secrets.writeStoredLambdaApiKey(' ')
  check('keys clear independently without losing another vendor', secrets.readStoredVastApiKey() === undefined && secrets.readStoredLambdaApiKey() === undefined && secrets.readStoredRunpodApiKey() === 'fixture-runpod-preserved')
  check('no vendor secrets select a model family', signIns() === signInsBefore)
  secrets.writeStoredHuggingfaceApiKey('fixture-hf-shared-token')
  check('HF rental reads the existing login token without another key slot', vendorKey('huggingface') === 'fixture-hf-shared-token')
  secrets.writeStoredHuggingfaceApiKey(null)

  const vast = await vastFixture()
  const lambda = await lambdaFixture()
  const runpod = await runpodFixture()
  try {
    const v = new VastClient(vast.key, vast.baseUrl)
    const l = new LambdaClient(lambda.key, lambda.baseUrl)
    const vendors: HostVendor[] = [runpodVendor(new RunpodClient(runpod.key, runpod.baseUrl)), v, l]
    check('Runpod, Vast.ai and Lambda implement one typed contract', vendors.map(row => row.vendor).join(',') === 'runpod,vast,lambda' && vendors.every(row => row.label && row.keyHelp.startsWith('Create') && Array.isArray(row.shapes())))
    check('Runpod wrapper retains bound instance methods', (await vendors[0]!.pods()).length === 0)
    check('capabilities and words describe root-disk deletion and no Lambda stop', v.capabilities.stop && !l.capabilities.stop && !v.capabilities.dataCenters && l.capabilities.dataCenters && v.capabilities.persistentDisk === 'root' && l.capabilities.persistentDisk === 'root' && /Terminate deletes the disk/.test(VAST_STORAGE_NOTICE) && /No Stop/.test(LAMBDA_STORAGE_NOTICE))
    check('the key notices say that renting adds Mercury’s public key to the account and where to remove it', VAST_KEY_NOTICE.includes('Adds an SSH key to your Vast.ai account') && VAST_KEY_NOTICE.includes('https://cloud.vast.ai/manage-keys/') && LAMBDA_KEY_NOTICE.includes('Adds an SSH key to your Lambda account') && /Remove it in the console/.test(LAMBDA_KEY_NOTICE))
    for (const Client of [VastClient, LambdaClient]) for (const base of ['https://example.com/api/v1', 'http://localhost/api/v1', 'https://cloud.lambda.ai/api/v1?key=bad', 'https://user:pass@cloud.lambda.ai/api/v1']) assert.throws(() => new Client('fixture', base))
    check('vendor credentials cannot be sent to arbitrary origins or URL credentials', true)

    check('Vast reads the current instance-list shape on v1 without moving the v0 routes', (await v.pods()).length === 0 && vast.requests.at(-1)!.path === '/api/v1/instances/')
    const offers = await v.offers(signal())
    check('Vast tags each hosting type from the datacenter boolean without filtering out community hosts', offers.some(row => row.gpuId === 'NVIDIA H200' && row.hostingType === 'datacenter') && offers.some(row => row.gpuId === 'NVIDIA RTX PRO 6000 Blackwell' && row.hostingType === 'community host') && vast.requests.filter(row => row.path.endsWith('/bundles/')).every(row => !('datacenter' in row.body)))
    const legacy = new VendorApi('Vast.ai', vast.key, vast.baseUrl, 'https://console.vast.ai/api/v0', [410], {})
    const retired = await expectFailure(() => legacy.request('/instances/', z.unknown()), /Vast\.ai retired this route \(\/api\/v0\/instances\/ is deprecated\. Use \/api\/v1\/instances\/ instead\.\); Mercury needs an update — nothing was rented by this request/)
    check('a deliberately retired route names the update and preserves HTTP 410 without claiming existing rentals ended', retired instanceof HostVendorHttpError && retired.status === 410 && retired.message.includes('Check existing instances') && vast.state.creates === 0)
    const v1 = new VastClient(vast.key, vast.baseUrl.replace('/api/v0', '/api/v1'))
    check('either official version base selects the route’s explicit version', (await v1.pods()).length === 0 && (await v1.offers(signal())).length > 0 && vast.requests.at(-1)!.path === '/api/v0/bundles/')
    for (const base of ['https://console.vast.ai/api/v2', 'https://console.vast.ai/api/v1/other', 'http://console.vast.ai/api/v1', 'https://console.vast.ai.evil.invalid/api/v1', 'https://console.vast.ai/api/v1?key=bad', 'https://user:pass@console.vast.ai/api/v1']) assert.throws(() => new VastClient('fixture', base))
    check('both Vast versions keep the exact origin and API-base allow-list', true)
    await expectFailure(() => v.create(offers[0]!, 'not-a-public-key', 'bad-key'), /OpenSSH public key/)
    check('Vast validates SSH key before any rent request', vast.state.creates === 0)
    const b200 = offers.find(row => row.recipe.id === 'glm53-flash-b200-community')!
    check('Vast uses total dph_total including allocated disk, not price times count', b200 && b200.price === 9.28 && b200.recipe.count === 4)
    check('Vast GPU map preserves per-GPU memory and Blackwell identity', offers.some(row => row.recipe.id === 'qwen38-27b-h200') && offers.some(row => row.gpuId === 'NVIDIA RTX PRO 6000 Blackwell') && VAST_GPU_NAMES['B300'] === 'NVIDIA B300' && offers.every(row => recipeFits(row.recipe, row.gpuId, row.recipe.vramGb, row.recipe.count)))
    check('Vast searches verified rentable reliable direct-SSH on-demand capacity and CUDA/disk floors', vast.requests.filter(row => row.path.endsWith('/bundles/')).every(row => row.body.verified.eq === true && row.body.reliability.gte === 0.99 && row.body.direct_port_count.gte === 1 && row.body.cuda_max_good.gte === 13 && row.body.type === 'ondemand' && row.body.allocated_storage === row.body.disk_space.gte && row.body.num_gpus.eq > 0))
    check('Vast searches with the group’s smallest per-GPU memory floor in MiB, as the REST field is measured (24 GB for the TensorFold cards, 80 GB and up for the SGLang shapes)', vast.requests.filter(row => row.path.endsWith('/bundles/')).every(row => Number.isInteger(row.body.gpu_ram.gte) && row.body.gpu_ram.gte >= Math.floor(24 * 1e9 / 1048576) && row.body.gpu_ram.gte <= Math.floor(288 * 1e9 / 1048576)) && vast.requests.filter(row => row.path.endsWith('/bundles/')).some(row => row.body.gpu_ram.gte === Math.floor(24 * 1e9 / 1048576)) && vast.requests.filter(row => row.path.endsWith('/bundles/')).some(row => row.body.gpu_ram.gte >= Math.floor(80 * 1e9 / 1048576)))
    const p = await v.create(b200, key, 'mercury-vast')
    const create = vast.requests.find(row => row.path.startsWith('/api/v0/asks/'))!
    const keyRequests = vast.requests.filter(row => row.path === '/api/v0/ssh/')
    check('Vast registers Mercury’s public key on the account before the rent: one list read, one POST of the key, both ahead of the PUT', vast.state.keyCreates === 1 && keyRequests.map(row => row.method).join(',') === 'GET,POST' && keyRequests[1]!.body.ssh_key === key && vast.requests.indexOf(keyRequests[1]!) < vast.requests.indexOf(create))
    check('Vast rents exact offer once with recipe image/disk, ssh_direct and a workspace-only onstart; the key rides the account, not the environment', create.path === '/api/v0/asks/103/' && create.body.image === b200.recipe.image && create.body.disk === b200.recipe.diskGb && create.body.runtype === 'ssh_direct' && create.body.cancel_unavail === true && typeof create.body.env === 'object' && !('PUBLIC_KEY' in create.body.env) && create.body.env.HF_HOME === '/workspace/huggingface' && create.body.onstart === 'mkdir -p /workspace && touch /root/.no_auto_tmux' && !create.body.onstart.includes('openssh-server') && !('price' in create.body) && vast.state.creates === 1)
    check('Vast returns the direct root SSH address from the public IP and the 22/tcp port mapping, never the proxy host, and the current pod price', p.id === '7001' && p.status === 'RUNNING' && p.ssh?.direct?.host === '127.0.0.1' && p.ssh.direct.port === 2222 && p.ssh.direct.username === 'root' && p.cost === 9.315 && !JSON.stringify(p).includes('fixture.invalid'))
    vast.state.noDirect = true
    check('an instance with no 22/tcp mapping yet has no direct address rather than the proxy’s', (await v.get(p.id)).ssh?.direct === null)
    vast.state.noDirect = false
    const again = await v.create(b200, key.replace('mercury-fixture', 'another-comment'), 'mercury-vast-2')
    check('a second rent with the same key material registers nothing twice: the account list already holds it', vast.state.keyCreates === 1 && vast.requests.filter(row => row.path === '/api/v0/ssh/' && row.method === 'POST').length === 1 && again.id === '7002')
    await v.terminate(again.id)
    check('Vast requests and reads real log endpoint without forwarding credentials to log storage', (await v.logs(p.id)).includes('[redacted]') && vast.requests.filter(row => row.path.startsWith('/fixture-logs/')).every(row => !row.authorization))
    vast.state.logUrl = 'https://example.com/log'
    check('Vast log URL is constrained rather than an arbitrary fetch', /unavailable/.test(await v.logs(p.id)))
    const stopped = await v.stop(p.id)
    check('Vast stop maps observed stopped state, withholds direct SSH while stopped, and retains instance disk', stopped.status === 'EXITED' && stopped.ssh?.direct === null && vast.state.stops === 1 && vast.state.pods.has(Number(p.id)))
    vast.state.provisioningRead = true
    const loadingPod = await v.get(p.id)
    check('Vast loading instance with null start_date parses cleanly and withholds direct SSH until running', loadingPod.status === 'LOADING' && loadingPod.ssh?.direct === null && loadingPod.createdAt === '')
    vast.state.plainTextError = true
    const plainErr = await expectFailure(() => v.pods(), /HTTP 429.*API requests too frequent: endpoint threshold=4\.5/)
    vast.state.plainTextError = false
    vast.state.messageOnlyError = true
    const msgErr = await expectFailure(() => v.pods(), /HTTP 400.*Offer unavailable/)
    vast.state.messageOnlyError = false
    check('Vast plain-text 429 and top-level message error bodies preserve detail and redact key', !plainErr.message.includes(vast.key) && !msgErr.message.includes(vast.key))
    await v.terminate(p.id)
    check('Vast termination is verified with a current v1 list read', vast.state.deletes === 2 && !vast.state.pods.size && vast.requests.at(-1)!.path === '/api/v1/instances/')
    check('Vast watch chooses a fitting recipe at the exact price ceiling', (await v.watchOffer(b200.recipe, b200.price))?.recipe.id === b200.recipe.id && await v.watchOffer(b200.recipe, b200.price - 0.0001) === undefined)
    vast.state.noStock = true
    check('Vast no-stock clears stale shapes', (await v.offers(signal())).length === 0 && v.shapes().length === 0)
    vast.state.noStock = false
    const safe = { id: 101, gpu_name: 'H200', gpu_ram: 141 * 1024, num_gpus: 1, dph_total: 2, verification: 'verified', reliability2: 0.999, direct_port_count: 1, rentable: true, rented: false, cuda_max_good: 13, disk_space: 2000 }
    check('a 140 GiB row is 150 decimal GB and fits a 141 GB recipe: MiB are not read as GB', ((vast.state.customOffers = [{ ...safe, gpu_ram: 140 * 1024, geolocation: null, reliability: null }]), (await v.offers(signal())).some(row => row.gpuId === 'NVIDIA H200' && row.recipe.vramGb > 140)))
    for (const patch of [{ verification: 'unverified' }, { reliability2: 0.98 }, { direct_port_count: 0 }, { gpu_ram: 131 * 1024 }, { cuda_max_good: 12.9 }, { disk_space: 10 }, { rentable: false }, { rented: true }, { gpu_name: 'RTX 6000 Ada' }]) {
      vast.state.customOffers = [{ ...safe, ...patch }]
      check('Vast locally rejects unsafe or non-fitting row ' + Object.keys(patch)[0], !(await v.offers(signal())).length)
    }
    check('an unmapped GPU name is named in the offers note instead of vanishing', v.offersNote() === 'Skipped 1 Vast.ai offer whose GPU name Mercury does not map: RTX 6000 Ada ×1.')
    vast.state.customOffers = [{ ...safe, id: 201, gpu_name: 'H100 NVL', gpu_ram: 94 * 1024 }, { ...safe, id: 202, gpu_name: 'RTX PRO 6000 Max-Q', gpu_ram: 96 * 1024 }, { ...safe, id: 203, gpu_name: 'GB10', gpu_ram: 128 * 1024 }]
    const editions = await v.offers(signal())
    check('an H100 NVL and an RTX PRO 6000 Max-Q, as Vast.ai names them, are offered as the H100 and the Blackwell card the recipes name', editions.some(row => row.gpuId === 'NVIDIA H100' && row.recipe.gpu === 'H100') && editions.some(row => row.gpuId === 'NVIDIA RTX PRO 6000 Blackwell' && row.recipe.gpu === 'RTX PRO 6000'))
    check('a system no recipe serves stays named in the note, and it alone', v.offersNote() === 'Skipped 1 Vast.ai offer whose GPU name Mercury does not map: GB10 ×1.')
    vast.state.customOffers = [{ ...safe, id: 204, gpu_name: 'H100 NVL', gpu_ram: 70 * 1024 }, { ...safe, id: 205, gpu_name: 'RTX PRO 6000 Max-Q', gpu_ram: 80 * 1024 }]
    check('each is still held to the memory its recipe needs', (await v.offers(signal())).length === 0 && v.offersNote() === '')
    vast.state.customOffers = [safe]
    check('a mapped catalogue leaves the note empty', (await v.offers(signal())).length > 0 && v.offersNote() === '')
    vast.state.customOffers = null
    await expectFailure(() => v.create({ ...b200 }, key, 'cloned'), /unchanged offer/)
    check('unbound copied offers cannot select a different paid resource', vast.state.creates === 2)

    const shipped = await l.offers(signal())
    check('Lambda 180 GB B200 instances satisfy only the shipped B200 rows that ask 180 GB on 1, 4 or 8 GPUs and its 1x 80 GB H100 instance only the one-GPU gpt-oss-120b row, never a row asking more memory, more GPUs or more disk', shipped.length > 0 && shipped.every(row => (row.recipe.gpu === 'B200' && row.recipe.vramGb <= 180 && (row.recipe.count === 1 || row.recipe.count === 4 || row.recipe.count === 8) && row.recipe.diskGb <= (row.recipe.count === 8 ? 22528 : 11264)) || (row.recipe.gpu === 'H100' && row.recipe.id === 'gpt-oss-120b-h100' && row.recipe.count === 1 && row.recipe.vramGb <= 80 && row.recipe.diskGb <= 2816)) && shipped.some(row => row.recipe.id === 'gpt-oss-120b-h100') && HOST_RECIPES.some(row => row.vramGb > 180) && !shipped.some(row => row.recipe.vramGb > 180))
    override()
    const regional = await l.offers(signal())
    const privateRows = regional.filter(row => row.recipe.id === fixtureRecipe.id)
    const first = privateRows[0]!
    check('Lambda maps documented type-list shape to one fitting offer per stocked region for the private recipe, which joins the shipped catalogue and replaces the shipped row of its id', privateRows.length === 2 && privateRows.every(row => row.price === 11.96 && row.recipe.vramGb === 180 && recipeFits(row.recipe, row.gpuId, 180, 4)) && privateRows.map(row => row.dataCenter).join(',') === 'us-east-1,us-west-1' && regional.length > 2 && regional.every(row => row.recipe.id !== fixtureRecipe.id || row.recipe.vramGb === 180))
    check('Lambda reads per-GPU VRAM from description, not system RAM or a guessed GPU capacity', lambdaGpu('H100 (80 GB SXM5)')?.memory === 80 && lambdaGpu('B200') === undefined)
    lambda.state.bootIp = '127.0.0.1'
    const launched = await l.create(first, key, 'mercury-lambda')
    lambda.state.bootIp = null
    const launch = lambda.requests.find(row => row.path.endsWith('/launch'))!
    check('Lambda registers exactly one key named mercury-host- plus the key’s fingerprint and launches with region/type/that key/cloud-init', lambda.state.keyCreates === 1 && lambda.state.keys[0]!.name === lambdaKeyName && launch.body.instance_type_name === 'gpu_4x_b200' && launch.body.region_name === first.dataCenter && launch.body.ssh_key_names.join(',') === lambdaKeyName && launch.body.user_data === LAMBDA_USER_DATA && !launch.body.file_system_names && !launch.body.image)
    const cloudInit = JSON.parse(LAMBDA_USER_DATA.split('\n').slice(1).join('\n'))
    check('Lambda cloud-init prepares writable root workspace and VM container execution', cloudInit.packages.includes('tmux') && cloudInit.packages.includes('curl') && cloudInit.runcmd.some((cmd: string[]) => cmd.join(' ') === 'chown ubuntu:ubuntu /workspace') && cloudInit.runcmd.some((cmd: string[]) => cmd.join(' ') === 'usermod -aG docker ubuntu'))
    check('Lambda create returns the accepted instance while it boots, withholding direct SSH even when an IP is already assigned, with the launch time as its creation time', launched.id === 'lambda-1' && launched.status === 'BOOTING' && launched.ssh?.direct === null && !Number.isNaN(Date.parse(launched.createdAt)) && lambda.requests.filter(row => row.path === '/api/v1/instances/' + launched.id).length === 1)
    const active = await l.get(launched.id)
    check('a later read maps active to RUNNING with ubuntu SSH on port 22, the first-healthy time and the whole-instance cost', active.status === 'RUNNING' && active.ssh?.direct?.username === 'ubuntu' && active.ssh.direct.port === 22 && active.ssh.direct.host === '127.0.0.1' && active.cost === 11.96 && active.startedAt === '2026-10-20T09:00:00Z')
    const beforeStop = lambda.requests.length
    await expectFailure(() => l.stop(launched.id), /Lambda has no stop.*terminate.*deletes/)
    check('Lambda stop refuses without making any request', lambda.requests.length === beforeStop)
    const second = await l.create(first, key.replace('mercury-fixture', 'another-comment'), 'second')
    check('Lambda key registration is idempotent by name and key material', lambda.state.keyCreates === 1 && lambda.state.creates === 2)
    const launches = lambda.requests.filter(row => row.path.endsWith('/launch'))
    check('Lambda launch bucket spaces actual launch arrivals by twelve seconds', launches[1]!.at - launches[0]!.at >= 11750)
    await l.terminate(launched.id); await l.terminate(second.id)
    check('Lambda termination is verified by subsequent instance-list reads', lambda.state.deletes === 2 && !lambda.state.pods.size && lambda.requests.at(-1)!.path === '/api/v1/instances')
    const concurrent = new LambdaClient(lambda.key, lambda.baseUrl)
    await Promise.all([l.pods(), concurrent.pods(), l.get('missing').catch(() => {})])
    check('Lambda one-token request bucket also serializes concurrent clients for the same key', lambda.requests.slice(1).every((row, index) => row.at - lambda.requests[index]!.at >= 750) && lambda.requests.at(-1)!.at - lambda.requests[0]!.at >= (lambda.requests.length - 1) * 1000 - 500 && /one launch per 12 seconds/.test(l.rateLimitPolicy()))
    lambda.state.noStock = true
    check('Lambda no-stock preserves fitting shapes without sellable regions', !(await l.offers(signal())).length && l.shapes().some(row => row.recipe.id === fixtureRecipe.id) && l.shapes().every(row => row.availability === 'NONE'))
    lambda.state.noStock = false
    const originalTypes = lambda.state.types
    for (const patch of [{ gpu_description: 'B200 (179 GB SXM6)' }, { specs: { ...originalTypes[0]!.specs, storage_gib: 10 } }, { specs: { ...originalTypes[0]!.specs, gpus: 8 } }, { architecture: 'aarch64' }, { gpu_description: 'B200' }]) {
      lambda.state.types = [{ ...originalTypes[0]!, ...patch }]
      check('Lambda rejects non-fitting or unverified hardware for the private recipe ' + JSON.stringify(patch), !(await l.offers(signal())).some(row => row.recipe.id === fixtureRecipe.id))
    }
    check('a GPU description with no stated memory is named in the offers note instead of vanishing', l.offersNote() === 'Skipped 1 Lambda instance type whose GPU description states no memory: B200.')
    lambda.state.types = [...originalTypes, { ...originalTypes[0]!, name: 'cpu_only', gpu_description: 'None (0 GB)', specs: { ...originalTypes[0]!.specs, gpus: 0, storage_gib: 0 } }]
    check('a readable catalogue leaves the note empty and ignores zero-GPU entries without failing schema validation', (await l.offers(signal())).filter(row => row.recipe.id === fixtureRecipe.id).length === 2 && l.offersNote() === '')
    lambda.state.types = originalTypes
    await expectFailure(() => l.create(first, 'ssh-ed25519 ' + 'A'.repeat(4100), 'oversized-key'), /4096|OpenSSH public key/)
    check('Lambda watch respects the whole-instance price ceiling', (await l.watchOffer(fixtureRecipe, 11.96))?.price === 11.96 && await l.watchOffer(fixtureRecipe, 11.95) === undefined)
    lambda.state.keys[0]!.public_key = 'ssh-ed25519 ZGlmZmVyZW50'
    const beforeConflict = lambda.state.creates
    await expectFailure(() => l.create(first, key, 'conflicting-key'), /different public key.*no launch was sent/)
    check('a conflicting mercury-host key never launches an inaccessible VM', lambda.state.creates === beforeConflict)
    const rateStart = lambda.requests.length
    lambda.state.rateLimited = true; lambda.state.retryAfter = '2'
    const rateError = await expectFailure(() => l.pods(), /HTTP 429/)
    lambda.state.rateLimited = false
    await l.pods()
    check('Lambda Retry-After delays the next request and strips the key', lambda.requests[rateStart + 1]!.at - lambda.requests[rateStart]!.at >= 1980 && !rateError.message.includes(lambda.key))
  } finally { await Promise.all([vast.close(), lambda.close(), runpod.close()]); resetRecipes() }

  const pages = await vastFixture()
  try {
    const client = new VastClient(pages.key, pages.baseUrl, { readyTimeoutMs: 50, pollMs: 1 })
    for (let id = 1; id <= 60; id++) pages.state.pods.set(id, { id, label: 'paged-' + id, actual_status: 'running', start_date: 1792490400, dph_total: 2, public_ipaddr: '127.0.0.1' })
    const pods = await client.pods()
    check('Vast reads every 25-row page in ID order with opaque after_token cursors and no column truncation', pods.length === 60 && pods[0]!.id === '1' && pods.at(-1)!.id === '60' && pages.requests.length === 3 && pages.requests.every(row => row.path === '/api/v1/instances/' && row.query.limit === '25' && row.query.order_by === '[{"col":"id","dir":"asc"}]' && !row.query.select_cols) && !pages.requests[0]!.query.after_token && pages.requests.slice(1).every(row => row.query.after_token))
    const before = pages.requests.length
    pages.state.holdTerminate = true
    await expectFailure(() => client.terminate('60'), /termination is not verified/)
    check('an instance on the third page prevents a false termination verdict after one DELETE', pages.state.deletes === 1 && pages.state.pods.has(60) && pages.requests.slice(before).filter(row => row.method === 'GET').length >= 3)
    pages.state.holdTerminate = false
    await client.terminate('60')
    check('termination completes only after every current page proves absence', pages.state.deletes === 2 && !pages.state.pods.has(60) && pages.requests.at(-1)!.query.after_token)
    const first = pages.state.pods.get(1)
    for (const reply of [
      { success: true, instances: [first], instances_found: 1, total_instances: 59, next_token: null },
      { success: true, instances: [first], instances_found: 2, total_instances: 1, next_token: null },
      { success: true, instances: [first], instances_found: 1, total_instances: 59, next_token: Buffer.from(JSON.stringify({ values: { id: 1 } })).toString('base64') },
    ]) {
      pages.state.listResponse = reply
      await expectFailure(() => client.pods(), /incomplete instance list/)
      check('Vast rejects incomplete totals, page counts and repeated pages rather than returning a partial list', true)
    }
    pages.state.listResponse = { success: false, instances: [], instances_found: 0, total_instances: 0, next_token: null }
    await expectFailure(() => client.pods(), /in a shape Mercury does not read \(an object with success, instances, instances_found, total_instances, next_token\); Mercury needs an update/)
    check('a failed v1 envelope is not mistaken for an empty account, and the words name the shape Vast answered with', true)
  } finally { await pages.close() }
  override()
  const backoff = await vastFixture()
  try {
    backoff.state.rateLimited = 'once'
    const client = new VastClient(backoff.key, backoff.baseUrl)
    check('Vast search backs off a documented refusal without renting', (await client.offers(signal())).length > 0 && backoff.requests[1]!.at - backoff.requests[0]!.at >= 4980 && backoff.state.creates === 0)
  } finally { await backoff.close() }
  for (const kind of ['vast', 'lambda'] as const) {
    await Promise.all(['concurrent', 'uncertain', 'wrong-key'].map(async mode => {
      const fixture = kind === 'vast' ? await vastFixture() : await lambdaFixture()
      const Client = kind === 'vast' ? VastClient : LambdaClient
      try {
        const first = new Client(fixture.key, fixture.baseUrl)
        const second = new Client(fixture.key, fixture.baseUrl)
        const a = (await first.offers(signal()))[0]!
        const b = (await second.offers(signal()))[0]!
        if (kind === 'lambda') fixture.state.bootReads = 0
        fixture.state.ambiguousKey = mode === 'uncertain'
        fixture.state.mismatchKey = mode === 'wrong-key'
        if (mode === 'wrong-key') {
          await expectFailure(() => first.create(a, key, 'wrong-key'), /did not confirm/)
          check(kind + ' unconfirmed SSH-key response sends no rent', fixture.state.creates === 0)
        } else {
          const pods = mode === 'concurrent' ? await Promise.all([first.create(a, key, 'first'), second.create(b, key, 'second')]) : [await first.create(a, key, 'uncertain')]
          check(kind + ' ' + mode + ' key registration is verified without duplicate POST', fixture.state.keyCreates === 1 && fixture.state.keys.length === 1 && pods.every(pod => pod.ssh?.direct))
        }
      } finally { await fixture.close() }
    }))
  }
  for (const kind of ['vast', 'lambda'] as const) {
    await Promise.all(['disconnect', 'timeout', 'malformed', 'unreadable', 'server', 'stockLoss', 'rateLimited', 'unexpected-status', 'readback', 'still-listed'].map(async mode => {
      const fixture = kind === 'vast' ? await vastFixture() : await lambdaFixture()
      const Client = kind === 'vast' ? VastClient : LambdaClient
      const client = new Client(fixture.key, fixture.baseUrl, { requestTimeoutMs: 1500, readyTimeoutMs: 1500, pollMs: 20 })
      try {
        const offer = (await client.offers(signal()))[0]!
        assert.ok(offer, `${kind} (${mode}) returned empty offers list; check ${kind} client offers fixture`)
        if (kind === 'lambda') fixture.state.keys = [{ id: 'key-1', name: lambdaKeyName, public_key: key }]
        if (['disconnect', 'timeout', 'malformed', 'unreadable', 'server'].includes(mode)) fixture.state.ambiguousCreate = mode === 'server' ? true : mode
        if (mode === 'stockLoss') fixture.state.stockLoss = true
        if (mode === 'unexpected-status') fixture.state.createStatus = 409
        if (mode === 'readback') fixture.state.badRead = true
        if (mode === 'still-listed' && kind === 'lambda') fixture.state.bootReads = 0
        if (mode === 'rateLimited') fixture.state.createStatus = 429
        if (mode === 'still-listed') {
          const pod = await client.create(offer, key, 'held-termination')
          fixture.state.holdTerminate = true
          await expectFailure(() => client.terminate(pod.id), /./)
          check(kind + ' never declares termination while list still contains the instance', fixture.state.pods.size === 1 && fixture.state.deletes === 1)
          return
        }
        const refused = mode === 'stockLoss' || mode === 'rateLimited'
        const error = await expectFailure(() => client.create(offer, key, 'money-law'), refused ? /refused it; nothing was rented/ : mode === 'readback' ? /created instance .*reading it back failed; it is billing\. No second create was sent/ : /instance may exist.*no second create.*Check the instance list/)
        check(kind + ' ' + mode + ' classifies outcome without replay or key exposure', error instanceof HostCreateError && error.outcome === (refused ? 'refused' : 'ambiguous') && fixture.state.creates === 1 && !error.message.includes(fixture.key))
        if (mode === 'readback') check(kind + ' readback failure retains accepted instance ID', error instanceof HostCreateError && error.instanceId === [...fixture.state.pods.keys()].map(String)[0])
        if (!refused && mode !== 'unexpected-status') check(kind + ' ambiguous response leaves the actual rental discoverable', fixture.state.pods.size === 1 && (await client.pods()).length === 1)
        if (!refused && mode !== 'unexpected-status' && mode !== 'readback') {
          const next = await expectFailure(() => client.create(offer, key, 'money-law-2'), /created money-law \(ID .+\) from the earlier unanswered request; it is billing\. No new rental was sent/)
          check(kind + ' ' + mode + ': the next rent on this account finds the unanswered create in the list and refuses, sending no second create', next instanceof HostCreateError && next.outcome === 'refused' && fixture.state.creates === 1)
        }
        if (mode === 'unexpected-status') {
          const next = await expectFailure(() => client.create(offer, key, 'money-law-2'), /got no clear answer and the instance list does not show it yet; no new rental was sent\. Check the instance list again in a minute/)
          check(kind + ' unexpected-status: inside the settle window an unlisted uncertain create still blocks the next rent', next instanceof HostCreateError && next.outcome === 'refused' && fixture.state.creates === 1)
          const settled = new Client(fixture.key, fixture.baseUrl, { requestTimeoutMs: 1500, readyTimeoutMs: 1500, pollMs: 20, settleMs: 1 })
          const later = (await settled.offers(signal()))[0]!
          await expectFailure(() => settled.create(later, key, 'money-law-3'), /instance may exist/)
          check(kind + ' unexpected-status: past the settle window an unlisted uncertain create is forgotten and the next rent is sent once', fixture.state.creates === 2)
        }
        check(kind + ' create uses a fresh non-keepalive connection', fixture.requests.filter(row => row.path.includes('/asks/') || row.path.endsWith('/launch')).every(row => row.connection === 'close') && fetches.filter(row => row.url.startsWith(fixture.baseUrl) && (row.url.includes('/asks/') || row.url.endsWith('/launch'))).every(row => row.init?.keepalive === false))
      } finally { await fixture.close() }
    }))
  }
  check('all vendor proof requests stayed on loopback', fetches.length > 0)
  console.log('HOST VENDORS GREEN — ' + checks + ' checks; loopback APIs, no account resources or billable requests')
} finally {
  globalThis.fetch = originalFetch
  resetRecipes()
  rmSync(recipeFile, { force: true })
  const stored = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  stored.writeStoredVastApiKey(null)
  stored.writeStoredLambdaApiKey(null)
  stored.writeStoredHuggingfaceApiKey(null)
}
