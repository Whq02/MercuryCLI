import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runnerComputeSeconds } from '../../src/models/hosting/costs.js'
import { modalSandboxAction, modalComputeRate } from '../../src/models/hosting/compute/rental.js'

assert.throws(() => runnerComputeSeconds(0, modalComputeRate, 1000), /cannot buy/)
assert.throws(() => runnerComputeSeconds(NaN, 0, 1000), /finite/)
assert.equal(runnerComputeSeconds(1, modalComputeRate, 86_400_000), 9476)
const seconds = runnerComputeSeconds(0.0002, modalComputeRate, 90_000)
assert.ok(seconds > 0 && modalComputeRate * seconds / 3600 <= 0.0002 && modalComputeRate * (seconds + 1) / 3600 > 0.0002)
const dir = mkdtempSync(join(tmpdir(), 'modal-sandbox-contract-'))
try {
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
  const run = (...args: string[]) => execFileSync('python3', ['-c', modalSandboxAction, ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, MODAL_TOKEN_SECRET: 'fixture-local-only' } })
  const result = JSON.parse(run('open', 'run-fixture', 'im-fixture', 'ssh-ed25519 AAAAtest', String(seconds), '2', 'warm-cache'))
  assert.equal(result.id, 'sb-fixture'); const [argv, request] = JSON.parse(readFileSync(join(dir, 'request'), 'utf8'))
  assert.equal(request.timeout, seconds); assert.equal(request.idle_timeout, 2); assert.deepEqual(request.cpu, [2, 2]); assert.deepEqual(request.memory, [4096, 4096]); assert.equal(request.include_oidc_identity_token, false); assert.deepEqual(request.volumes, { '/mercury-cache': 'warm-cache' }); assert.ok(!JSON.stringify([argv, request]).includes('fixture-local-only'))
  run('end', 'sb-fixture'); assert.equal(readFileSync(join(dir, 'terminated'), 'utf8'), '1')
  console.log('Compute-cap admission/floor, provider-enforced lifetime, existing cache volume, isolated creation payload and verified termination: PASS')
} finally { rmSync(dir, { recursive: true, force: true }) }
