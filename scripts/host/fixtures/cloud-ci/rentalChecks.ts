import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { runCloudCi } from '../../../../src/models/hosting/compute/ci.js'
import { runnerSpec } from '../../../../src/models/hosting/compute/admission.js'
import { withCommitSnapshot } from '../../../../src/models/hosting/compute/sync.js'
import { appendRunnerEvent, readRunnerEvents } from '../../../../src/models/hosting/compute/events.js'
import { hostDirectory } from '../../../../src/models/hosting/store.js'
import { listRunnerRecords, type RunnerRecord } from '../../../../src/models/hosting/compute/lease.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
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
class App:
 @staticmethod
 def lookup(name,create_if_missing=False): return name
class Image:
 @staticmethod
 def from_id(id): return id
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
 def from_id(id): assert id=='sb-fixture'; return Sandbox()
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
  assert.equal(request.timeout, seconds); assert.equal(request.idle_timeout, 2); assert.deepEqual(request.cpu, [2, 2]); assert.deepEqual(request.memory, [4096, 4096]); assert.equal(request.include_oidc_identity_token, false); assert.deepEqual(request.volumes, { '/mercury-cache': 'warm-cache' }); assert.ok(!JSON.stringify([argv, request]).includes('fixture-local-only')); assert.ok(JSON.stringify(argv).includes('-o ClientAliveInterval=15 -o ClientAliveCountMax=4'))
  run('end', 'sb-fixture'); assert.equal(readFileSync(join(dir, 'terminated'), 'utf8'), '1')
  console.log('Compute-cap admission/floor, provider-enforced lifetime, existing cache volume, isolated creation payload and verified termination: PASS')
} finally { rmSync(dir, { recursive: true, force: true }) }
