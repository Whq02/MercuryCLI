import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { runCloudCi } from '../../../../src/models/hosting/compute/ci.js'
import { runnerSpec } from '../../../../src/models/hosting/compute/admission.js'
import { modalDefaultImageFacts, MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS, prepareVastRental, readCachedModalDefaultImage, rent, endRental, unconfirmedVastRentalNotices, type ModalRentalProgress } from '../../../../src/models/hosting/compute/rental.js'
import { withCommitSnapshot } from '../../../../src/models/hosting/compute/sync.js'
import { appendRunnerEvent, readRunnerEvents } from '../../../../src/models/hosting/compute/events.js'
import { hostDirectory } from '../../../../src/models/hosting/store.js'
import { listRunnerRecords, type RunnerRecord } from '../../../../src/models/hosting/compute/lease.js'
import { writeStoredModalToken, writeStoredVastApiKey } from '../../../../src/models/sign-in/account-ledger/providerSecrets.js'
import { HOST_VENDOR_INFO } from '../../../../src/models/hosting/vendors/vendor.js'
import { VastClient, vastHonestHostWatchdogOnstart } from '../../../../src/models/hosting/vendors/vast.js'
import { vastFixture } from '../../vastFixture.mjs'
import type { HostRunner } from '../../../../src/models/hosting/ssh.js'
import { venvPythonPath } from '../../../../src/platform/host-os/programs.js'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { modalComputeRate, runnerComputeSeconds } from '../../../../src/models/hosting/costs.js'
import { fileURLToPath } from 'node:url'

assert.throws(() => runnerComputeSeconds(0, modalComputeRate, 1000), /cannot buy/)
assert.throws(() => runnerComputeSeconds(NaN, 0, 1000), /finite/)
assert.equal(runnerComputeSeconds(1, modalComputeRate, 86_400_000), 9476)
const seconds = runnerComputeSeconds(0.0002, modalComputeRate, 90_000)
assert.ok(seconds > 0 && modalComputeRate * seconds / 3600 <= 0.0002 && modalComputeRate * (seconds + 1) / 3600 > 0.0002)
const dir = mkdtempSync(join(tmpdir(), 'modal-sandbox-contract-'))
process.env.MERCURY_CONFIG_DIR = join(dir, 'config')
try {
  const seen: unknown[] = [], io = { cwd: join(dir, 'not-a-directory'), signal: AbortSignal.timeout(10_000), write: () => assert.fail('a declined plan produces no run events'), confirm: async (plan: unknown) => { seen.push(plan); return false } }
  const command = ['sh', '-c', 'echo "$1"', 'sh', '--target']
  assert.equal(await runCloudCi(['--target', 'box:proof', '--shards', '2', '--', ...command], io), 0)
  assert.equal(await runCloudCi(['--cap-usd', '0.25', '--target', 'modal:im-example', '--', ...command], io), 0)
  assert.deepEqual(seen, [{ target: 'box:proof', vendor: 'box', shards: 2, command }, { target: 'modal:im-example', vendor: 'modal', capUsd: 0.25, shards: 1, command }])
  for (const [flags, words] of [
    [['--target', 'box:proof', '--cap-usd', '1'], /omit --cap-usd/],
    [['--target', 'modal:im-example'], /Give --cap-usd/],
    [['--target', 'modal:im-example', '--cap-usd', 'NaN'], /finite/],
    [['--target', 'modal:im-example', '--cap-usd', '0.00000001'], /cannot buy/],
    [['--target', 'box:proof', '--shards', '0'], /1–64/],
  ] as const) await assert.rejects(runCloudCi([...flags, '--', ...command], io), words)
  assert.equal(seen.length, 2); assert.deepEqual(listRunnerRecords(), []); console.log('CI consent: one validated plan, original target and argv, no prompt for invalid plans, decline before Git or rental: PASS')
  assert.throws(() => runnerSpec('box:proof', { capUsd: 0 }), /omit --cap-usd/)
  assert.throws(() => runnerSpec('modal:im-fixture'), /Give --cap-usd/)
  for (const provider of ['lambda', 'digitalocean', 'runpod', 'hyperstack', 'verda']) assert.throws(() => runnerSpec(provider), /mercury host add/)
  let seamActive = false
  try {
    const vastParsed = runnerSpec('vast')
    assert.deepEqual(vastParsed, { vendor: 'vast', maxMs: 3600_000, idleMs: 300_000 })
    assert.deepEqual(runnerSpec('vast:102'), { vendor: 'vast', askId: 102, maxMs: 3600_000, idleMs: 300_000 })
    assert.throws(() => runnerSpec('vast', { capUsd: 1 }), /Vast\.ai has no stop of its own, so --cap-usd cannot be kept there/)
    assert.throws(() => runnerSpec('modal'), /Give --cap-usd/)
    assert.deepEqual(runnerSpec('modal', { capUsd: 1 }), { vendor: 'modal', capUsd: 1, maxMs: 3600_000, idleMs: 300_000, cacheVolume: undefined })
    seamActive = true
  } catch (error) {
    assert.match(String(error), /mercury host add/)
  }
  if (seamActive) console.log('Seam admission: bare modal, vast, vast:ID accepted; vast --cap-usd refused: PASS')
  const record: RunnerRecord = { id: 'run-' + randomUUID(), vendor: 'box', workdir: '/tmp/fixture', target: { host: 'fixture' }, startedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), status: 'released' }
  const runs = join(hostDirectory(), 'runners'); mkdirSync(runs, { recursive: true }); writeFileSync(join(runs, record.id + '.json'), JSON.stringify(record))
  assert.deepEqual(listRunnerRecords().find(row => row.id === record.id), record)
  appendRunnerEvent(record.id, 'first'); const tail = readRunnerEvents(record.id); appendRunnerEvent(record.id, 'second'); assert.deepEqual(readRunnerEvents(record.id, tail.next).lines, ['second'])
  const repo = join(dir, 'repo'), dest = join(dir, 'dest'); mkdirSync(repo); mkdirSync(dest)
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git(repo, 'init', '-q'); git(repo, 'config', 'user.name', 'test'); git(repo, 'config', 'user.email', 'test@example.invalid'); writeFileSync(join(repo, 'tracked'), 'parent'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'parent')
  const parent = git(repo, 'rev-parse', 'HEAD'); writeFileSync(join(repo, 'tracked'), 'clean'); git(repo, 'commit', '-qam', 'head'); writeFileSync(join(repo, 'tracked'), Buffer.from([0, 255, 17])); writeFileSync(join(repo, 'MERCURY.local.md'), 'canary')
  await withCommitSnapshot({ repo, commit: 'HEAD', trackedPatch: true }, AbortSignal.timeout(10_000), async ({ commit, pack, patch }) => {
    git(dest, 'init', '-q'); writeFileSync(join(dest, '.git/shallow'), commit + '\n'); execFileSync('git', ['index-pack', '--stdin'], { cwd: dest, input: readFileSync(pack) }); git(dest, 'checkout', '-q', '--detach', commit)
    assert.notEqual(spawnSync('git', ['cat-file', '-e', parent], { cwd: dest }).status, 0); assert.equal(git(dest, 'ls-files'), 'tracked'); assert.equal(git(dest, 'remote'), ''); git(dest, 'apply', '--binary', patch!); assert.deepEqual(readFileSync(join(dest, 'tracked')), Buffer.from([0, 255, 17]))
  })
  writeFileSync(join(dir, 'modal.py'), `import json,os
class NotFoundError(Exception):
 pass
class App:
 @staticmethod
 def lookup(name,create_if_missing=False): return name
class BuiltImage:
 def __init__(self,python_version=None):
  self.python_version=python_version
  self.packages=[]
  self.object_id=None
 def apt_install(self,*pkgs):
  self.packages.extend(pkgs); return self
 def build(self,app):
  count=int(open('build_count').read())+1 if os.path.exists('build_count') else 1
  open('build_count','w').write(str(count))
  self.object_id=f'im-default{count}'
  open('build_request','w').write(json.dumps(dict(app=app,python_version=self.python_version,packages=self.packages,id=self.object_id)))
  return self
class Image:
 @staticmethod
 def from_id(id):
  missing=set(open('missing_images').read().splitlines()) if os.path.exists('missing_images') else set()
  if id in missing: raise NotFoundError(f'Image {id} not found')
  return id
 @staticmethod
 def debian_slim(python_version=None): return BuiltImage(python_version)
class Volume:
 @staticmethod
 def from_name(name,create_if_missing=False): assert not create_if_missing; return name
class Probe:
 @staticmethod
 def with_tcp(port): return port
class Tunnel: tcp_socket=('127.0.0.1',2222)
class Proc:
 returncode=0
 def wait(self): return 0
 @property
 def stdout(self): return self
 def read(self): return 'ssh-ed25519 AAAAfixture'
class Sandbox:
 object_id='sb-fixture'
 @staticmethod
 def create(*args,**ks):
  open('request','w').write(json.dumps([args,ks])); return Sandbox()
 @staticmethod
 def from_id(id):
  if id=='sb-gone': raise NotFoundError('Sandbox sb-gone not found')
  assert id=='sb-fixture'; return Sandbox()
 def exec(self,*args): return Proc()
 def tunnels(self): return {22:Tunnel()}
 def wait_until_ready(self,**ks): pass
 def terminate(self,wait=False): assert wait; open('terminated','w').write('1'); return 0
 def poll(self): return 0 if os.path.exists('terminated') else None
`)
  const script = fileURLToPath(new URL('../../../../src/models/hosting/compute/modalSandbox.py', import.meta.url))
  const run = (...args: string[]) => execFileSync('python3', [script, ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, PYTHONPATH: dir, MODAL_TOKEN_SECRET: 'fixture-local-only' } })
  const result = JSON.parse(run('open', 'run-fixture', 'im-fixture', 'ssh-ed25519 AAAAtest', String(seconds), '2', 'warm-cache'))
  assert.equal(result.id, 'sb-fixture'); const [argv, request] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
  assert.equal(request.timeout, seconds); assert.equal(request.idle_timeout, 2); assert.deepEqual(request.cpu, [2, 2]); assert.deepEqual(request.memory, [4096, 4096]); assert.equal(request.include_oidc_identity_token, false); assert.deepEqual(request.volumes, { '/mercury-cache': 'warm-cache' }); assert.ok(!JSON.stringify([argv, request]).includes('fixture-local-only'))
  run('end', 'sb-fixture'); assert.equal(readFileSync(join(dir, 'terminated'), 'utf8'), '1')
  console.log('Compute-cap admission/floor, provider-enforced lifetime, existing cache volume, isolated creation payload and verified termination: PASS')

  const prevHome = process.env.HOME
  const prevUserProfile = process.env.USERPROFILE
  const prevCredStore = process.env.MERCURY_CREDENTIAL_STORE
  const fakeHome = join(dir, 'home')
  mkdirSync(fakeHome, { recursive: true })
  process.env.HOME = fakeHome
  process.env.USERPROFILE = fakeHome
  process.env.MERCURY_CREDENTIAL_STORE = 'file'
  try {
    const modalVenvDir = join(fakeHome, '.local', 'share', 'mercury-host', 'modal', 'venv')
    const modalPy = venvPythonPath(modalVenvDir)
    mkdirSync(dirname(modalPy), { recursive: true })
    writeFileSync(modalPy, '', { mode: 0o700 })
    writeFileSync(join(modalVenvDir, '.mercury-modal'), '1.7.0\n', { mode: 0o600 })
    writeStoredModalToken('ak-fixture1:as-fixturesecret1')

    const explicitFacts = modalDefaultImageFacts('im-explicit')
    assert.deepEqual(explicitFacts, { buildsDefaultImage: false, defaultImageBuildEstimateSeconds: 0, defaultImageCountsAgainstLimit: true })
    const beforeBuildFacts = modalDefaultImageFacts(undefined)
    assert.deepEqual(beforeBuildFacts, { buildsDefaultImage: true, defaultImageBuildEstimateSeconds: MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS, defaultImageCountsAgainstLimit: true })

    let clockMs = 1_700_000_000_000
    let buildAdvanceMs = 17_000
    let vastSshImpostor = false
    let vastSshScriptedErrors: string[] = []
    let vastSshCalls = 0
    let getLatestVastProof = () => ''
    const standinRunner: HostRunner = {
      async run(command, args, _signal, _timeoutMs, env) {
        if (command === 'ssh-keygen') {
          if (args[0] === '-y') return 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIfixtureKey mercury-host\n'
          const fileAt = args.indexOf('-f')
          writeFileSync(args[fileAt + 1]!, 'fixture-private-key', { mode: 0o600 })
          return ''
        }
        if (command === 'ssh') {
          vastSshCalls++
          assert.ok(args.includes('StrictHostKeyChecking=accept-new'))
          const khArg = args.find(value => value.startsWith('UserKnownHostsFile='))
          assert.ok(khArg && khArg.includes('runner-keys') && khArg.endsWith('.known_hosts'))
          const scriptArg = args.at(-1) ?? ''
          const match = /([0-9a-f]{64}) \| sha256sum/.exec(scriptArg)
          assert.ok(match)
          if (vastSshScriptedErrors.length > 0) throw new Error(vastSshScriptedErrors.shift()!)
          if (vastSshImpostor) return '0'.repeat(64) + '\n'
          const khPath = khArg.slice('UserKnownHostsFile='.length).replace(/^"|"$/g, '')
          writeFileSync(khPath, `[127.0.0.1]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIhost${randomUUID().slice(0, 8)}\n`, { mode: 0o600 })
          return createHash('sha256').update(`${getLatestVastProof()}:${match[1]}`).digest('hex') + '\n'
        }
        const opArgs = args.slice(3)
        if (opArgs[0] === 'ensure-image') clockMs += buildAdvanceMs
        const child = spawnSync('python3', ['-c', args[2]!, ...opArgs], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, PYTHONPATH: dir, ...(env ?? {}) } })
        if (child.status !== 0) throw new Error((child.stderr || child.stdout || 'python exited ' + child.status).trim())
        return child.stdout
      },
      tunnel() { throw new Error('no tunnel in stand-in') },
    }

    const progress1: ModalRentalProgress[] = []
    const beforeCreate1: { price: number; seconds: number }[] = []
    const rent1 = await rent(
      { vendor: 'modal', capUsd: 1, maxMs: 120_000, idleMs: 60_000 },
      'run-' + randomUUID(),
      standinRunner,
      AbortSignal.timeout(10_000),
      (price, secs) => beforeCreate1.push({ price, seconds: secs }),
      { onProgress: event => progress1.push(event), now: () => clockMs },
    )
    assert.equal(readFileSync(join(dir, 'build_count'), 'utf8'), '1')
    const buildReq = JSON.parse(readFileSync(join(dir, 'build_request'), 'utf8'))
    assert.equal(buildReq.app, 'mercury-cloud-runners')
    assert.equal(buildReq.python_version, '3.12')
    assert.deepEqual(buildReq.packages, ['git', 'openssh-server', 'ca-certificates', 'procps', 'libatomic1'])
    assert.deepEqual(progress1, [
      { type: 'image-build-start', estimatedSeconds: MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS },
      { type: 'image-build-done', imageId: 'im-default1', elapsedMs: 17_000 },
    ])
    const [, openReq1] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
    assert.equal(openReq1.image, 'im-default1')
    assert.equal(openReq1.timeout, 103)
    assert.equal(openReq1.idle_timeout, 60)
    assert.equal(rent1.seconds, 103)
    assert.equal(rent1.totalSeconds, 120)
    assert.equal(rent1.imageId, 'im-default1')
    assert.equal(rent1.imageBuilt, true)
    assert.equal(rent1.imageBuildMs, 17_000)
    assert.deepEqual(beforeCreate1, [{ price: modalComputeRate, seconds: 120 }])

    const cachePath = join(hostDirectory(), 'modal-default-image.json')
    if (process.platform !== 'win32') assert.equal(statSync(cachePath).mode & 0o777, 0o600)
    const cacheRaw = readFileSync(cachePath, 'utf8')
    assert.ok(!cacheRaw.includes('ak-fixture1') && !cacheRaw.includes('as-fixturesecret1'))
    assert.equal(readCachedModalDefaultImage(), 'im-default1')
    assert.deepEqual(modalDefaultImageFacts(undefined), {
      buildsDefaultImage: false,
      defaultImageBuildEstimateSeconds: 0,
      defaultImageCountsAgainstLimit: true,
      cachedImageId: 'im-default1',
    })

    const progress2: ModalRentalProgress[] = []
    const rent2 = await rent(
      { vendor: 'modal', capUsd: 1, maxMs: 120_000, idleMs: 60_000 },
      'run-' + randomUUID(),
      standinRunner,
      AbortSignal.timeout(10_000),
      () => {},
      { onProgress: event => progress2.push(event), now: () => clockMs },
    )
    assert.equal(readFileSync(join(dir, 'build_count'), 'utf8'), '1')
    assert.deepEqual(progress2, [])
    const [, openReq2] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
    assert.equal(openReq2.image, 'im-default1')
    assert.equal(openReq2.timeout, 120)
    assert.equal(rent2.imageBuilt, false)
    assert.equal(rent2.imageBuildMs, 0)

    writeFileSync(join(dir, 'missing_images'), 'im-default1\n')
    buildAdvanceMs = 11_000
    const progress3: ModalRentalProgress[] = []
    const rent3 = await rent(
      { vendor: 'modal', capUsd: 1, maxMs: 120_000, idleMs: 60_000 },
      'run-' + randomUUID(),
      standinRunner,
      AbortSignal.timeout(10_000),
      () => {},
      { onProgress: event => progress3.push(event), now: () => clockMs },
    )
    assert.equal(readFileSync(join(dir, 'build_count'), 'utf8'), '2')
    assert.deepEqual(progress3, [
      { type: 'image-build-start', estimatedSeconds: MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS },
      { type: 'image-build-done', imageId: 'im-default2', elapsedMs: 11_000 },
    ])
    const [, openReq3] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
    assert.equal(openReq3.image, 'im-default2')
    assert.equal(openReq3.timeout, 109)
    assert.equal(rent3.seconds, 109)
    assert.equal(rent3.imageId, 'im-default2')
    assert.equal(rent3.imageBuilt, true)
    assert.equal(readCachedModalDefaultImage(), 'im-default2')

    const rent4 = await rent(
      { vendor: 'modal', image: 'im-custom9', capUsd: 1, maxMs: 120_000, idleMs: 60_000 },
      'run-' + randomUUID(),
      standinRunner,
      AbortSignal.timeout(10_000),
      () => {},
      { now: () => clockMs },
    )
    assert.equal(readFileSync(join(dir, 'build_count'), 'utf8'), '2')
    const [, openReq4] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
    assert.equal(openReq4.image, 'im-custom9')
    assert.equal(rent4.imageId, 'im-custom9')
    assert.equal(rent4.imageBuilt, false)
    assert.equal(readCachedModalDefaultImage(), 'im-default2')

    writeStoredModalToken('ak-fixture2:as-fixturesecret2')
    assert.equal(modalDefaultImageFacts(undefined).buildsDefaultImage, true)
    buildAdvanceMs = 125_000
    rmSync(join(dir, 'request'), { force: true })
    await assert.rejects(
      rent(
        { vendor: 'modal', capUsd: 1, maxMs: 120_000, idleMs: 60_000 },
        'run-' + randomUUID(),
        standinRunner,
        AbortSignal.timeout(10_000),
        () => {},
        { now: () => clockMs },
      ),
      /used the whole compute limit/,
    )
    assert.equal(readFileSync(join(dir, 'build_count'), 'utf8'), '3')
    assert.equal(readCachedModalDefaultImage(), 'im-default3')
    assert.equal(modalDefaultImageFacts(undefined).buildsDefaultImage, false)
    assert.throws(() => readFileSync(join(dir, 'request'), 'utf8'))

    await endRental({ id: 'run-' + randomUUID(), vendor: 'modal', resourceId: 'sb-gone', workdir: '/tmp/x', startedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), pricePerHour: modalComputeRate, providerSeconds: 60, status: 'opening' }, standinRunner)
    console.log('Modal default image: build once and reuse, 0600 token-scoped cache, 404 recovery, build seconds counted against limit, explicit image untouched, three card facts: PASS')

    assert.equal(
      HOST_VENDOR_INFO.vast.keyHelp,
      'Create a Vast.ai API key at https://cloud.vast.ai/manage-keys/.\nVast.ai’s only own limit on spending is a prepaid balance with no card saved.',
    )

    const fixture = await vastFixture()
    const vastTiming = { pollMs: 20, readyTimeoutMs: 120, requestTimeoutMs: 5000 }
    try {
      writeStoredVastApiKey(fixture.key)
      getLatestVastProof = () => fixture.state.createBodies.at(-1)?.env?.MERCURY_RENTAL_PROOF ?? ''

      await assert.rejects(
        prepareVastRental({ vendor: 'vast', maxMs: 60_000, idleMs: 30_000 }, AbortSignal.timeout(5000), { vastBaseUrl: 'https://evil.example/api/v0' }),
        /official API URL only/,
      )
      assert.throws(() => vastHonestHostWatchdogOnstart(1_700_000_000, 'https://evil.example'), /official API URL only/)
      assert.equal(fixture.requests.length, 0)

      fixture.state.noStock = true
      await assert.rejects(
        prepareVastRental({ vendor: 'vast', maxMs: 60_000, idleMs: 30_000 }, AbortSignal.timeout(5000), { vastBaseUrl: fixture.baseUrl, timing: vastTiming }),
        /Vast\.ai lists no machine Mercury will rent right now: verified, on demand, reachable by SSH, its network free or at most \$0\.05 a GB\. Nothing was rented\./,
      )
      await assert.rejects(
        prepareVastRental({ vendor: 'vast', askId: 999, maxMs: 60_000, idleMs: 30_000 }, AbortSignal.timeout(5000), { vastBaseUrl: fixture.baseUrl, timing: vastTiming }),
        /Vast\.ai offer 999 is gone, or is not one Mercury will rent/,
      )
      fixture.state.noStock = false

      const prepared = await prepareVastRental({ vendor: 'vast', maxMs: 3_600_000, idleMs: 300_000 }, AbortSignal.timeout(5000), { vastBaseUrl: fixture.baseUrl, timing: vastTiming })
      const searchReq = fixture.requests.find(row => row.path === '/api/v0/bundles/' && row.method === 'POST')
      assert.equal(searchReq.body.type, 'ondemand')
      assert.equal(searchReq.body.allocated_storage, 30)
      assert.deepEqual(searchReq.body.verified, { eq: true })
      assert.deepEqual(searchReq.body.inet_up_cost, { lte: 0.05 })
      assert.deepEqual(searchReq.body.inet_down_cost, { lte: 0.05 })
      assert.equal(prepared.offer.id, 102)
      assert.equal(prepared.facts.vendor, 'vast')
      assert.equal(prepared.facts.target, 'vast')
      assert.equal(prepared.facts.ratePerHourUsd, prepared.offer.dphTotal)
      assert.equal(prepared.facts.rateIncludesDisk, true)
      assert.equal(prepared.facts.diskGb, 30)
      assert.equal(prepared.facts.networkFree, false)
      assert.equal(prepared.facts.fellBackToPricedNetwork, true)
      assert.equal(prepared.facts.networkExtra, true)
      assert.equal(prepared.facts.inetUpCostPerGb, 0.005)
      assert.equal(prepared.facts.inetDownCostPerGb, 0.005)
      assert.equal(prepared.facts.limitSeconds, 3600)
      assert.equal(prepared.facts.estimatedComputeUsd, prepared.offer.dphTotal)
      assert.equal(prepared.facts.isEstimateNotCap, true)
      assert.equal(prepared.facts.destroyOnEnd, true)
      assert.deepEqual(prepared.facts.unconfirmedNotices, [])

      const badCommon = { datacenter: true, verification: 'verified', reliability2: 0.999, reliability: 0.999, direct_port_count: 1, rentable: true, rented: false, cuda_max_good: 13, disk_space: 100, gpu_name: 'RTX_4090', gpu_ram: 24 * 1024, num_gpus: 1, dph_total: 0.5, dph_base: 0.45, inet_up_cost: 0.01, inet_down_cost: 0.01, storage_cost: 0.15, machine_id: 9200 }
      fixture.state.customOffers = [
        { ...badCommon, id: 201, inet_up_cost: 5 },
        { ...badCommon, id: 202, inet_down_cost: 5 },
        { ...badCommon, id: 203, inet_up_cost: undefined },
        { ...badCommon, id: 204, is_bid: true },
        { ...badCommon, id: 205, verification: 'unverified' },
        { ...badCommon, id: 206, reliability2: 0.95, reliability: 0.95 },
        { ...badCommon, id: 207, direct_port_count: 0 },
        { ...badCommon, id: 208, disk_space: 10 },
        { ...badCommon, id: 209, dph_base: 99, dph_total: 0.5 },
        { ...badCommon, id: 210, dph_total: 0.45, dph_base: 0.40, inet_up_cost: 0.01, inet_down_cost: 0.01 },
        { ...badCommon, id: 211, dph_total: 0.75, dph_base: 0.70, inet_up_cost: 0, inet_down_cost: 0 },
      ]
      const filtered = await prepared.client.computeOffers({}, AbortSignal.timeout(5000))
      assert.deepEqual(filtered.map(row => row.id), [211, 210])
      const freePrepared = await prepareVastRental({ vendor: 'vast', maxMs: 60_000, idleMs: 30_000 }, AbortSignal.timeout(5000), { vastBaseUrl: fixture.baseUrl, timing: vastTiming })
      assert.equal(freePrepared.offer.id, 211)
      assert.equal(freePrepared.facts.networkFree, true)
      assert.equal(freePrepared.facts.fellBackToPricedNetwork, false)
      assert.equal(freePrepared.facts.networkExtra, false)
      fixture.state.customOffers = null

      const endReasons = ['completed', 'failed', 'cancelled', 'deadline'] as const
      for (const endReason of endReasons) {
        const runId = 'run-' + randomUUID()
        const beforeCount = fixture.state.creates
        const opened = await rent(
          { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
          runId,
          standinRunner,
          AbortSignal.timeout(5000),
          () => {},
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000 },
        )
        assert.equal(fixture.state.creates, beforeCount + 1)
        const createReq = fixture.requests.filter(row => row.method === 'PUT' && row.path.startsWith('/api/v0/asks/')).at(-1)
        assert.equal(createReq.connection, 'close')
        assert.equal(createReq.body.image, 'vastai/base-image:@vastai-automatic-tag')
        assert.equal(createReq.body.runtype, 'ssh_direct')
        assert.equal(createReq.body.disk, 30)
        assert.equal(createReq.body.label, runId)
        assert.ok(createReq.body.onstart.length < 4048)
        assert.ok(createReq.body.onstart.includes(`DEADLINE=${opened.watchdogDeadlineEpoch}`))
        assert.ok(createReq.body.onstart.includes('git setsid timeout nohup kill sha256sum tar find sed cut tr grep curl'))
        assert.ok(createReq.body.onstart.includes('libatomic1'))
        assert.ok(createReq.body.onstart.includes('/run/mercury-onstart-ready'))
        assert.ok(typeof createReq.body.env.MERCURY_RENTAL_PROOF === 'string' && createReq.body.env.MERCURY_RENTAL_PROOF.length === 64)
        assert.ok(!JSON.stringify(createReq.body).includes(fixture.key))
        assert.ok(opened.target.pinnedHostsFile && existsSync(opened.target.pinnedHostsFile))
        if (process.platform !== 'win32') assert.equal(statSync(opened.target.pinnedHostsFile).mode & 0o777, 0o600)
        await endRental(
          { id: runId, vendor: 'vast', resourceId: opened.resourceId, pricePerHour: opened.pricePerHour, startedAt: new Date().toISOString(), expiresAt: opened.expiresAt, targetLabel: 'vast' },
          standinRunner,
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming },
        )
        assert.ok(!existsSync(opened.target.pinnedHostsFile), `per-rental known_hosts removed after ${endReason}`)
        const delReq = fixture.requests.filter(row => row.method === 'DELETE' && row.path === `/api/v0/instances/${opened.resourceId}/`).at(-1)
        assert.equal(delReq.connection, 'close', `destroy for ${endReason} uses fresh connection`)
        assert.equal(fixture.state.stops, 0, `never stop on ${endReason}`)
        assert.equal(fixture.state.pods.size, 0, `instance gone after ${endReason}`)
      }

      fixture.state.createdPrice = 5.0
      await assert.rejects(
        rent(
          { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
          'run-' + randomUUID(),
          standinRunner,
          AbortSignal.timeout(5000),
          () => {},
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000 },
        ),
        /Vast\.ai rented it at \$5\.00\/hr, above the \$1\.20\/hr you agreed to · Mercury destroyed it before sending anything, and Vast\.ai no longer lists it/,
      )
      fixture.state.createdPrice = undefined
      assert.equal(fixture.state.stops, 0)
      assert.equal(fixture.state.pods.size, 0)

      vastSshImpostor = true
      const impostorRunId = 'run-' + randomUUID()
      await assert.rejects(
        rent(
          { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
          impostorRunId,
          standinRunner,
          AbortSignal.timeout(5000),
          () => {},
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000 },
        ),
        /the machine that answered could not prove it is the one Vast\.ai rented to you, so nothing was sent to it · Mercury destroyed the rental, and Vast\.ai no longer lists it/,
      )
      vastSshImpostor = false
      assert.equal(fixture.state.stops, 0)
      assert.equal(fixture.state.pods.size, 0)
      assert.ok(!existsSync(join(hostDirectory(), 'runner-keys', impostorRunId + '.known_hosts')))

      vastSshCalls = 0
      vastSshScriptedErrors = ['ssh exited 255. Connection refused', 'ssh exited 255. Connection refused']
      const retryRunId = 'run-' + randomUUID()
      const retryProgress: string[] = []
      const retryRent = await rent(
        { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
        retryRunId,
        standinRunner,
        AbortSignal.timeout(5000),
        () => {},
        { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000, onProgress: event => retryProgress.push(event.type) },
      )
      assert.equal(vastSshCalls, 3)
      assert.ok(retryProgress.includes('vast-waiting-ssh') && retryProgress.includes('vast-checking-identity'))
      await endRental({ id: retryRunId, vendor: 'vast', resourceId: retryRent.resourceId, pricePerHour: retryRent.pricePerHour, startedAt: new Date().toISOString(), expiresAt: retryRent.expiresAt, targetLabel: 'vast' }, standinRunner, { vastBaseUrl: fixture.baseUrl, timing: vastTiming })

      vastSshCalls = 0
      vastSshScriptedErrors = ['ssh exited 2.', 'ssh exited 3.']
      const proofWaitRunId = 'run-' + randomUUID()
      const toolsProgress: string[] = []
      const proofWaitRent = await rent(
        { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
        proofWaitRunId,
        standinRunner,
        AbortSignal.timeout(5000),
        () => {},
        { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000, onProgress: event => toolsProgress.push(event.type) },
      )
      assert.equal(vastSshCalls, 3)
      assert.ok(toolsProgress.includes('vast-installing-tools'))
      await endRental({ id: proofWaitRunId, vendor: 'vast', resourceId: proofWaitRent.resourceId, pricePerHour: proofWaitRent.pricePerHour, startedAt: new Date().toISOString(), expiresAt: proofWaitRent.expiresAt, targetLabel: 'vast' }, standinRunner, { vastBaseUrl: fixture.baseUrl, timing: vastTiming })

      vastSshScriptedErrors = Array.from({ length: 200 }, () => 'ssh exited 255. Connection refused')
      await assert.rejects(
        rent(
          { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
          'run-' + randomUUID(),
          standinRunner,
          AbortSignal.timeout(5000),
          () => {},
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 15, readyTimeoutMs: 120 },
        ),
        /did not answer by SSH in .* so nothing was run\. Mercury destroyed it and Vast\.ai no longer lists it/,
      )
      vastSshScriptedErrors = []
      assert.equal(fixture.state.stops, 0)
      assert.equal(fixture.state.pods.size, 0)

      fixture.state.noDirect = true
      const abortBoot = new AbortController()
      setTimeout(() => abortBoot.abort(new Error('cancelled')), 50)
      await assert.rejects(
        rent(
          { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
          'run-' + randomUUID(),
          standinRunner,
          abortBoot.signal,
          () => {},
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 20, readyTimeoutMs: 2000 },
        ),
        /stopped by Ctrl\+C before the machine answered · Mercury destroyed it, and Vast\.ai no longer lists it/,
      )
      fixture.state.noDirect = false
      assert.equal(fixture.state.stops, 0)
      assert.equal(fixture.state.pods.size, 0)

      const unconfirmedId = 'run-' + randomUUID()
      const unconfirmedRent = await rent(
        { vendor: 'vast', maxMs: 60_000, idleMs: 30_000 },
        unconfirmedId,
        standinRunner,
        AbortSignal.timeout(5000),
        () => {},
        { vastBaseUrl: fixture.baseUrl, timing: vastTiming, readyPollMs: 10, readyTimeoutMs: 2000 },
      )
      fixture.state.holdTerminate = true
      await assert.rejects(
        endRental(
          { id: unconfirmedId, vendor: 'vast', resourceId: unconfirmedRent.resourceId, pricePerHour: unconfirmedRent.pricePerHour, startedAt: new Date().toISOString(), expiresAt: unconfirmedRent.expiresAt, targetLabel: 'vast' },
          standinRunner,
          { vastBaseUrl: fixture.baseUrl, timing: vastTiming },
        ),
        error => {
          const message = error instanceof Error ? error.message : String(error)
          assert.ok(message.includes('destroy sent; Vast.ai did not confirm'))
          assert.ok(message.includes(`it may still bill $${unconfirmedRent.pricePerHour.toFixed(2)}/hr`))
          assert.ok(message.includes(`Try again: mercury cloud down ${unconfirmedId} · it is also under /llmhost, Machines I’m paying for`))
          assert.ok(!/\bcap\b/i.test(message))
          return true
        },
      )
      const unconfirmedFile = join(hostDirectory(), 'vast-unconfirmed', unconfirmedId + '.json')
      assert.ok(existsSync(unconfirmedFile))
      if (process.platform !== 'win32') assert.equal(statSync(unconfirmedFile).mode & 0o777, 0o600)
      const expectedNotice = `Vast.ai instance ${unconfirmedRent.resourceId} from a cloud run may still be billing $${unconfirmedRent.pricePerHour.toFixed(2)}/hr · end it: mercury cloud down ${unconfirmedId}`
      assert.deepEqual(unconfirmedVastRentalNotices(), [expectedNotice])
      const nextStartPrepared = await prepareVastRental({ vendor: 'vast', maxMs: 60_000, idleMs: 30_000 }, AbortSignal.timeout(5000), { vastBaseUrl: fixture.baseUrl, timing: vastTiming })
      assert.deepEqual(nextStartPrepared.facts.unconfirmedNotices, [expectedNotice])
      const livePods = await nextStartPrepared.client.pods(AbortSignal.timeout(5000))
      const liveCloudPod = livePods.find(pod => pod.id === unconfirmedRent.resourceId)!
      const paidLine = nextStartPrepared.client.paidRow(liveCloudPod)
      assert.ok(paidLine.includes(`Vast.ai instance ${unconfirmedRent.resourceId} · cloud run · running · $1.20/hr`) && paidLine.includes(`so far · end it: mercury cloud down ${unconfirmedId}`))

      fixture.state.holdTerminate = false
      await endRental(
        { id: unconfirmedId, vendor: 'vast', resourceId: unconfirmedRent.resourceId, pricePerHour: unconfirmedRent.pricePerHour, startedAt: new Date().toISOString(), expiresAt: unconfirmedRent.expiresAt, targetLabel: 'vast' },
        standinRunner,
        { vastBaseUrl: fixture.baseUrl, timing: vastTiming },
      )
      assert.equal(fixture.state.pods.size, 0)
      assert.ok(!existsSync(unconfirmedFile))
      assert.ok(!existsSync(unconfirmedRent.target.pinnedHostsFile))
      assert.deepEqual(unconfirmedVastRentalNotices(), [])
      await endRental(
        { id: unconfirmedId, vendor: 'vast', resourceId: unconfirmedRent.resourceId, pricePerHour: unconfirmedRent.pricePerHour, startedAt: new Date().toISOString(), expiresAt: unconfirmedRent.expiresAt, targetLabel: 'vast' },
        standinRunner,
        { vastBaseUrl: fixture.baseUrl, timing: vastTiming },
      )

      if (process.platform !== 'win32') {
        const origin = new URL(fixture.baseUrl).origin
        const waitGone = async (podId: number, maxMs: number): Promise<number> => {
          const t0 = Date.now()
          while (fixture.state.pods.has(podId) && Date.now() - t0 < maxMs) await delay(50)
          return Date.now() - t0
        }

        fixture.state.pods.set(7099, { id: 7099, label: 'run-watchdog-1', actual_status: 'running', start_date: Math.floor(Date.now() / 1000), dph_total: 1.2, public_ipaddr: '127.0.0.1' })
        const deadline1 = Math.floor(Date.now() / 1000) + 2
        const onstart1 = vastHonestHostWatchdogOnstart(deadline1, origin)
        execFileSync('/bin/sh', ['-c', onstart1], { env: { PATH: process.env.PATH, CONTAINER_API_KEY: fixture.containerKey, CONTAINER_ID: '7099' } })
        assert.ok(fixture.state.pods.has(7099))
        await waitGone(7099, 5000)
        assert.ok(!fixture.state.pods.has(7099), 'honest-host watchdog destroyed instance at absolute deadline')
        const wdReq = fixture.requests.filter(row => row.method === 'DELETE' && row.path === '/api/v0/instances/7099/').at(-1)
        assert.equal(wdReq.authorization, 'Bearer ' + fixture.containerKey)
        assert.equal(fixture.state.stops, 0)

        fixture.state.pods.set(7100, { id: 7100, label: 'run-watchdog-restart', actual_status: 'running', start_date: Math.floor(Date.now() / 1000), dph_total: 1.2, public_ipaddr: '127.0.0.1' })
        const deadline2 = Math.floor(Date.now() / 1000) + 3
        const onstart2 = vastHonestHostWatchdogOnstart(deadline2, origin)
        const firstRun = spawn('/bin/sh', ['-c', onstart2.replace('nohup ', '').replace(/ &\s*$/, '')], { env: { PATH: process.env.PATH, CONTAINER_API_KEY: fixture.containerKey, CONTAINER_ID: '7100' }, stdio: 'ignore' })
        await delay(500)
        firstRun.kill('SIGKILL')
        await delay(700)
        assert.ok(fixture.state.pods.has(7100))
        const restartedAt = Date.now()
        execFileSync('/bin/sh', ['-c', onstart2], { env: { PATH: process.env.PATH, CONTAINER_API_KEY: fixture.containerKey, CONTAINER_ID: '7100' } })
        const afterRestartMs = await waitGone(7100, 4000)
        assert.ok(!fixture.state.pods.has(7100), 'restarted watchdog destroyed instance at original absolute deadline')
        assert.ok(Date.now() - restartedAt < 3200, `deadline stayed absolute across restart (${afterRestartMs}ms)`)

        fixture.state.pods.set(7101, { id: 7101, label: 'run-watchdog-past', actual_status: 'running', start_date: Math.floor(Date.now() / 1000), dph_total: 1.2, public_ipaddr: '127.0.0.1' })
        const pastOnstart = vastHonestHostWatchdogOnstart(Math.floor(Date.now() / 1000) - 5, origin)
        execFileSync('/bin/sh', ['-c', pastOnstart], { env: { PATH: process.env.PATH, CONTAINER_API_KEY: fixture.containerKey, CONTAINER_ID: '7101' } })
        const pastMs = await waitGone(7101, 2000)
        assert.ok(!fixture.state.pods.has(7101), `past-deadline restart destroyed immediately (${pastMs}ms)`)

        const hostileRunId = 'run-' + randomUUID()
        fixture.state.pods.set(7102, { id: 7102, label: hostileRunId, actual_status: 'running', start_date: Math.floor(Date.now() / 1000), dph_total: 1.2, public_ipaddr: '127.0.0.1' })
        writeFileSync(join(runs, hostileRunId + '.json'), JSON.stringify({ id: hostileRunId, vendor: 'vast', resourceId: '7102', pricePerHour: 1.2, workdir: '/tmp/mercury-' + hostileRunId, startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() - 1000).toISOString(), status: 'running' }))
        const blockedWatchdog = spawn('/bin/sh', ['-c', vastHonestHostWatchdogOnstart(Math.floor(Date.now() / 1000) + 10, origin).replace('nohup ', '').replace(/ &\s*$/, '')], { env: { PATH: process.env.PATH, CONTAINER_API_KEY: fixture.containerKey, CONTAINER_ID: '7102' }, stdio: 'ignore' })
        blockedWatchdog.kill('SIGKILL')
        assert.ok(fixture.state.pods.has(7102))
        assert.ok(unconfirmedVastRentalNotices().some(line => line.includes('Vast.ai instance 7102') && line.includes(`mercury cloud down ${hostileRunId}`)))
        rmSync(join(runs, hostileRunId + '.json'), { force: true })
        fixture.state.pods.delete(7102)
      }

      console.log('Vast.ai rental: honest-pricing filter, official URL guard, fresh-connection destroy on every end, unconfirmed record/next-start notice/llmhost row, absolute-deadline watchdog surviving restart, card facts: PASS')
    } finally {
      await fixture.close()
    }
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile
    if (prevCredStore === undefined) delete process.env.MERCURY_CREDENTIAL_STORE; else process.env.MERCURY_CREDENTIAL_STORE = prevCredStore
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
