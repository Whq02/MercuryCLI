import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeBox } from '../../src/models/hosting/boxes.js'
import { openRunnerLease, runnerSpec, readRunnerRecord, listRunnerRecords, releaseRunnerRecord } from '../../src/models/hosting/compute/lease.js'
import { hostRunner } from '../../src/models/hosting/ssh.js'
import { runCloudCi } from '../../src/models/hosting/compute/ci.js'

if (process.argv[2] === '--drop-client') {
  const lease = await openRunnerLease(runnerSpec('box:proof', { maxMs: Number(process.argv[3]), idleMs: 60_000 }), hostRunner, new AbortController().signal)
  process.stdout.write(lease.id + '\n')
  await new Promise(() => {})
}
async function dropClient(maxMs: number): Promise<string> {
  const child = spawn(process.execPath, [import.meta.filename, '--drop-client', String(maxMs)], { stdio: ['ignore', 'pipe', 'inherit'] })
  let id = ''
  const stopped = new Promise<void>((resolve, reject) => { child.on('error', reject); child.on('close', (_code, signal) => signal === 'SIGKILL' ? resolve() : reject(new Error('Client did not die during the lease'))) })
  child.stdout.setEncoding('utf8').on('data', text => { id += text; if (id.includes('\n')) child.kill('SIGKILL') })
  await stopped; return id.trim()
}
const root = mkdtempSync(join(tmpdir(), 'cloud-ci-proof-'))
const box = 'cloud-ci-' + randomUUID().slice(0, 12)
const image = process.env.MERCURY_CI_PROOF_IMAGE ?? 'mercury-w2-linux-native:arm64'
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
try {
  git('init', '-q'); git('config', 'user.name', 'CI'); git('config', 'user.email', 'ci@localhost')
  writeFileSync(join(root, 'removed'), 'not in the selected commit'); git('add', '.'); git('commit', '-qm', 'parent')
  const parent = git('rev-parse', 'HEAD'); git('rm', '-q', 'removed'); writeFileSync(join(root, 'tracked'), 'clean'); git('add', '.'); git('commit', '-qm', 'base')
  const head = git('rev-parse', 'HEAD'); writeFileSync(join(root, 'tracked'), 'patch'); writeFileSync(join(root, '.env'), 'untracked')
  git('remote', 'add', 'origin', 'https://not-a-credential.invalid/fixture')
  mkdirSync(join(root, 'bin')); const ssh = join(root, 'bin', 'ssh')
  writeFileSync(ssh, `#!/bin/sh\ntest -z "\${CI_LOCAL_ONLY_SENTINEL-}" || exit 32\nfor arg do cmd=$arg; done\nexec docker exec -i ${box} sh -c "$cmd"\n`); chmodSync(ssh, 0o755)
  process.env.PATH = join(root, 'bin') + ':' + process.env.PATH
  process.env.CI_LOCAL_ONLY_SENTINEL = 'never-remote'
  writeBox({ name: 'proof', kind: 'ssh', target: { host: box }, os: 'linux', arch: 'aarch64', home: '/home/gate', memoryGb: 4, unifiedMemory: false, gpus: [], engines: [], bankPaths: [], discoveredAt: new Date().toISOString() })
  docker('run', '-d', '--name', box, '--entrypoint', 'sleep', image, '300')
  const invoke = async (command: string, ...flags: string[]) => {
    const rows: Array<Record<string, unknown>> = []
    const code = await runCloudCi(['--target', 'box:proof', '--shards', '2', ...flags, '--', '/bin/sh', '-ec', command], { cwd: root, signal: AbortSignal.timeout(60_000), write: line => { rows.push(JSON.parse(line)) } })
    return { code, rows }
  }
  const first = await invoke(`test "$(git rev-parse HEAD)" = ${head}; if git cat-file -e ${parent} 2>/dev/null; then exit 31; fi; test -z "$(git remote)"; test ! -f .env; test -z "\${CI_LOCAL_ONLY_SENTINEL-}"; test "$(cat tracked)" = patch; test ! -f exclusive; touch exclusive; mkdir -p "$XDG_CACHE_HOME"; touch "$XDG_CACHE_HOME/kept-$CI_SHARD_INDEX"; echo real-linux-"$(uname -s)"`)
  assert.equal(first.code, 0, JSON.stringify(first.rows)); assert.equal(first.rows.filter(row => row.type === 'verdict' && row.code === 0).length, 2); assert.match(JSON.stringify(first.rows), /real-linux-Linux/)
  const next = await invoke('test -f "$XDG_CACHE_HOME/kept-$CI_SHARD_INDEX"; test "$CI_SHARD_INDEX" = 0 || exit 17')
  assert.notEqual(next.code, 0); assert.equal(next.rows.filter(row => row.type === 'verdict' && row.code === 17).length, 1)
  const expired = await invoke('cd /; exec sleep 37', '--max-seconds', '3').then(r => r.code, e => { assert.match(String(e), /deadline/i); return 1 }); assert.notEqual(expired, 0)
  const idle = await openRunnerLease(runnerSpec('box:proof', { idleMs: 1000 }), hostRunner, AbortSignal.timeout(15_000)); await new Promise<void>(resolve => idle.signal.addEventListener('abort', () => resolve())); await idle.release('operator'); assert.equal(readRunnerRecord(idle.id).reason, 'idle')
  assert.equal(docker('exec', box, 'sh', '-c', "ps -eo comm,args | grep '^sleep *sleep 37$' || true"), '')
  const lost = await dropClient(60_000)
  assert.ok(listRunnerRecords().some(r => r.id === lost && r.status === 'running'))
  await releaseRunnerRecord(lost, 'operator'); assert.equal(readRunnerRecord(lost).status, 'released')
  const orphan = await dropClient(3000)
  docker('exec', box, 'sh', '-ec', `d=/tmp/mercury-${orphan}; test -d "$d"; timeout 8 sh -c 'while test -d "$1"; do sleep 0.1; done' sh "$d"`)
  await releaseRunnerRecord(orphan, 'deadline')
  assert.equal(docker('exec', box, 'sh', '-c', 'find /tmp -maxdepth 1 -name "mercury-run-*"'), '')
  console.log('Git tip + tracked patch only, isolated Linux shards, cache reuse, nonzero verdict, idle teardown: PASS')
} finally {
  try { docker('rm', '-f', box) } finally { rmSync(root, { recursive: true, force: true }) }
}
