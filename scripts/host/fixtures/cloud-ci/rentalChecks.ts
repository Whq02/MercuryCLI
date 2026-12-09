import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { runCloudCi } from '../../../../src/models/hosting/compute/ci.js'
import { runnerSpec } from '../../../../src/models/hosting/compute/admission.js'
import { modalDefaultImageFacts, MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS, readCachedModalDefaultImage, rent, endRental, type ModalRentalProgress } from '../../../../src/models/hosting/compute/rental.js'
import { withCommitSnapshot } from '../../../../src/models/hosting/compute/sync.js'
import { appendRunnerEvent, readRunnerEvents } from '../../../../src/models/hosting/compute/events.js'
import { hostDirectory } from '../../../../src/models/hosting/store.js'
import { listRunnerRecords, type RunnerRecord } from '../../../../src/models/hosting/compute/lease.js'
import { writeStoredModalToken } from '../../../../src/models/sign-in/account-ledger/providerSecrets.js'
import type { HostRunner } from '../../../../src/models/hosting/ssh.js'
import { venvPythonPath } from '../../../../src/platform/host-os/programs.js'
import { randomUUID } from 'node:crypto'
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
  for (const provider of ['lambda', 'digitalocean', 'runpod', 'vast', 'hyperstack', 'verda']) assert.throws(() => runnerSpec(provider), /mercury host add/)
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
    const standinRunner: HostRunner = {
      async run(command, args, _signal, _timeoutMs, env) {
        if (command === 'ssh-keygen') {
          if (args[0] === '-y') return 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIfixtureKey mercury-host\n'
          const fileAt = args.indexOf('-f')
          writeFileSync(args[fileAt + 1]!, 'fixture-private-key', { mode: 0o600 })
          return ''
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
    assert.deepEqual(buildReq.packages, ['git', 'openssh-server', 'ca-certificates', 'procps'])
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
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile
    if (prevCredStore === undefined) delete process.env.MERCURY_CREDENTIAL_STORE; else process.env.MERCURY_CREDENTIAL_STORE = prevCredStore
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
