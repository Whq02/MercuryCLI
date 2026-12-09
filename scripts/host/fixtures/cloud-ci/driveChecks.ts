import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeBox } from '../../../../src/models/hosting/boxes.js'
import { openRunnerLease, runnerSpec, readRunnerRecord, listRunnerRecords, markRunnerStopping, releaseRunnerRecord } from '../../../../src/models/hosting/compute/lease.js'
import { appendRunnerEvent, readRunnerEvents } from '../../../../src/models/hosting/compute/events.js'
import { hostRunner } from '../../../../src/models/hosting/ssh.js'
import { exerciseContainers } from './containers.js'
import { closeWorkspace, publishRunnerPid, workspaceFor } from '../../../../src/models/hosting/compute/workspace.js'
import { runCloudCi } from '../../../../src/models/hosting/compute/ci.js'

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
const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 15_000 })
if (available.status !== 0) { console.log('[SKIP] cloud Linux drive: docker info: ' + (available.error?.message ?? available.stderr.trim())); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), 'cloud-ci-proof-'))
process.env.MERCURY_CONFIG_DIR = join(root, 'config')
const box = 'cloud-ci-' + randomUUID().slice(0, 12)
const image = 'mercury-ci-proof:' + box
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
let started = false, built = false
try {
  docker('build', '-q', '-t', image, import.meta.dirname); built = true
  exerciseContainers(image)
  git('init', '-q'); git('config', 'user.name', 'CI'); git('config', 'user.email', 'ci@localhost')
  writeFileSync(join(root, 'removed'), 'not in the selected commit'); git('add', '.'); git('commit', '-qm', 'parent')
  const parent = git('rev-parse', 'HEAD'); git('rm', '-q', 'removed'); writeFileSync(join(root, 'tracked'), 'clean'); git('add', '.'); git('commit', '-qm', 'base')
  const head = git('rev-parse', 'HEAD'); writeFileSync(join(root, 'tracked'), 'patch'); writeFileSync(join(root, '.env'), 'untracked'); writeFileSync(join(root, 'MERCURY.local.md'), 'local only'); mkdirSync(join(root, '.mercury')); writeFileSync(join(root, '.mercury', 'settings.json'), '{}')
  git('remote', 'add', 'origin', 'https://not-a-credential.invalid/fixture')
  const key = join(root, 'ssh-identity')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]); process.env.CI_LOCAL_ONLY_SENTINEL = 'never-remote'
  docker('run', '-d', '--name', box, '-p', '127.0.0.1::22', '-v', key + '.pub:/proof.pub:ro', image); started = true
  docker('exec', box, 'timeout', '20', 'sh', '-ec', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
  const race = 'run-' + randomUUID(), place = workspaceFor(race), close = closeWorkspace(race)
  assert.equal(close.includes('/bin/kill'), false, 'closeWorkspace must use shell builtin kill so slim Debian without procps still tears down')
  docker('exec', '-u', 'ci', box, 'sh', '-ec', `mkdir "$2"; echo 2147483647 > "$2/watch"; peer=$1; cat() { sh -ec "$peer"; command cat "$@"; }; eval "$peer"`, 'sh', close, place)
  docker('exec', '-u', 'ci', box, 'sh', '-ec', 'mkdir "$2"; echo 2147483647 > "$2/watch"; chmod 000 "$2/watch"; if sh -ec "$1"; then exit 1; fi; test -d "$2"; chmod 600 "$2/watch"; sh -ec "$1"', 'sh', close, place)
  docker('exec', '-u', 'ci', box, 'sh', '-ec', 'mkdir "$2"; if sh -ec "trap \"\" XFSZ; ulimit -f 0; $1"; then exit 1; fi; test ! -e "$2/watch"; sh -ec "$3"', 'sh', publishRunnerPid(place, 'watch'), place, close)
  console.log('Concurrent close accepts a vanished watch file, not an unreadable one: PASS')
  const port = Number(docker('port', box, '22/tcp').split(':').pop())
  writeBox({ name: 'proof', kind: 'ssh', target: { host: '127.0.0.1', port, user: 'ci', key }, os: 'linux', arch: 'linux', home: '/home/ci', memoryGb: 4, unifiedMemory: false, gpus: [], engines: [], bankPaths: [], discoveredAt: new Date().toISOString() })
  const invoke = async (command: string, ...flags: string[]) => {
    const rows: Array<Record<string, unknown>> = []
    const code = await runCloudCi(['--target', 'box:proof', '--shards', '2', ...flags, '--', '/bin/sh', '-ec', command], { cwd: root, signal: AbortSignal.timeout(60_000), write: line => { rows.push(JSON.parse(line)) } })
    return { code, rows }
  }
  const first = await invoke(`test "$(git rev-parse HEAD)" = ${head}; if git cat-file -e ${parent} 2>/dev/null; then exit 31; fi; test -z "$(git remote)"; test ! -f .env; test ! -e MERCURY.local.md; test ! -e .mercury; test -z "\${CI_LOCAL_ONLY_SENTINEL-}"; test "$(cat tracked)" = patch; test ! -f exclusive; touch exclusive; mkdir -p "$XDG_CACHE_HOME"; touch "$XDG_CACHE_HOME/kept-$CI_SHARD_INDEX"; echo real-linux-"$(uname -s)"`)
  assert.equal(first.code, 0, JSON.stringify(first.rows)); assert.equal(first.rows.filter(row => row.type === 'verdict' && row.code === 0).length, 2); assert.match(JSON.stringify(first.rows), /real-linux-Linux/)
  const id = String(first.rows[0]!.runner), tail = readRunnerEvents(id)
  assert.deepEqual(tail.lines.map(line => JSON.parse(line)), first.rows)
  assert.equal(first.rows.at(-1)?.estimatedComputeUsd, 0)
  appendRunnerEvent(id, 'board receipt'); assert.deepEqual(readRunnerEvents(id, tail.next).lines, ['board receipt'])
  appendRunnerEvent(id, 'x'.repeat(80 * 1024)); assert.equal(JSON.parse(readRunnerEvents(id, tail.next + 1).lines[0]!).type, 'omitted')
  for (let i = 0; i < 24; i++) appendRunnerEvent(id, String(i) + 'x'.repeat(57 * 1024))
  assert.equal(JSON.parse(readRunnerEvents(id).lines[0]!).reason, 'before the retained log tail')
  const next = await invoke('test -f "$XDG_CACHE_HOME/kept-$CI_SHARD_INDEX"; test "$CI_SHARD_INDEX" = 0 || exit 17')
  assert.notEqual(next.code, 0); assert.equal(next.rows.filter(row => row.type === 'verdict' && row.code === 17).length, 1)
  const expired = await invoke('cd /; exec sleep 37', '--max-seconds', '3').then(r => r.code, e => { assert.match(String(e), /deadline/i); return 1 }); assert.notEqual(expired, 0)
  const idle = await openRunnerLease(runnerSpec('box:proof', { idleMs: 1000 }), hostRunner, AbortSignal.timeout(15_000)); await new Promise<void>(resolve => idle.signal.addEventListener('abort', () => resolve())); await idle.release('operator'); assert.equal(readRunnerRecord(idle.id).reason, 'idle')
  assert.equal(docker('exec', box, 'sh', '-c', "ps -eo comm,args | grep '^sleep *sleep 37$' || true"), '')
  const detached = execFileSync(process.execPath, [join(import.meta.dirname, 'detachClient.ts')], { encoding: 'utf8', timeout: 10_000 }).trim()
  assert.equal(readRunnerRecord(detached).status, 'running'); docker('exec', box, 'test', '-d', `/tmp/mercury-${detached}`)
  await releaseRunnerRecord(detached, 'operator'); assert.equal(readRunnerRecord(detached).status, 'released')
  console.log('Detached controller exits with no local timers, cancellation or finally teardown; the stored lease can still be released: PASS')
  const lost = await dropClient(60_000)
  assert.ok(listRunnerRecords().some(r => r.id === lost && r.status === 'running'))
  await releaseRunnerRecord(lost, 'operator'); assert.equal(readRunnerRecord(lost).status, 'released')
  const orphan = await dropClient(3000)
  docker('exec', box, 'sh', '-ec', `d=/tmp/mercury-${orphan}; test -d "$d"; timeout 8 sh -c 'while test -d "$1"; do sleep 0.1; done' sh "$d"`)
  await releaseRunnerRecord(orphan, 'deadline')
  assert.equal(docker('exec', box, 'sh', '-c', 'find /tmp -maxdepth 1 -name "mercury-run-*"'), '')
  const fakeUserKnown = join(root, 'user-known-hosts')
  const wrongKey = join(root, 'wrong-host-key')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', wrongKey])
  const wrongPub = readFileSync(wrongKey + '.pub', 'utf8').trim().split(' ').slice(0, 2).join(' ')
  writeFileSync(fakeUserKnown, `[127.0.0.1]:${port} ${wrongPub}\n`, { mode: 0o600 })
  const { remote } = await import('../../../../src/models/hosting/compute/transport.js')
  const freshConfig = join(root, 'fresh-config'); mkdirSync(freshConfig, { recursive: true })
  const savedCfg = process.env.MERCURY_CONFIG_DIR
  process.env.MERCURY_CONFIG_DIR = freshConfig
  try {
    await assert.rejects(remote({ host: '127.0.0.1', port, user: 'ci', key, extraKnownHostsFile: fakeUserKnown }, 'echo IMPOSTOR', { signal: AbortSignal.timeout(10_000) }), /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i)
    console.log('P2: a host key contradicting the user known_hosts is refused even when Mercury has not seen the address: PASS')
  } finally { process.env.MERCURY_CONFIG_DIR = savedCfg }
  const agentOut = execFileSync('ssh-agent', ['-s'], { encoding: 'utf8' })
  const agentSock = /SSH_AUTH_SOCK=([^;]+);/.exec(agentOut)?.[1]
  const agentPid = Number(/SSH_AGENT_PID=(\d+);/.exec(agentOut)?.[1])
  if (agentSock && agentPid) {
    const savedSock = process.env.SSH_AUTH_SOCK
    try {
      execFileSync('ssh-add', [key], { env: { ...process.env, SSH_AUTH_SOCK: agentSock }, stdio: 'ignore' })
      process.env.SSH_AUTH_SOCK = agentSock
      const agentCheck = await remote({ host: '127.0.0.1', port, user: 'ci' }, 'uname -s && test -z "${SSH_AUTH_SOCK-}" && echo no-fwd', { signal: AbortSignal.timeout(10_000) })
      assert.equal(agentCheck, 'Linux\nno-fwd')
      console.log('#2151: SSH_AUTH_SOCK reaches ssh for auth while ForwardAgent=no keeps the agent off the box: PASS')
    } finally {
      if (savedSock === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = savedSock
      try { process.kill(agentPid, 'SIGTERM') } catch {}
    }
  }
  const downRows: Record<string, unknown>[] = []
  const downCi = runCloudCi(['--target', 'box:proof', '--shards', '1', '--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo ci-started; sleep 30'], { cwd: root, signal: AbortSignal.timeout(30_000), write: line => { downRows.push(JSON.parse(line)) } })
  const downWait = Date.now() + 15_000
  while (Date.now() < downWait && !downRows.some(r => r.type === 'log' && String(r.text).includes('ci-started'))) await new Promise(r => setTimeout(r, 100))
  const downId = String(downRows[0]?.runner ?? '')
  assert.ok(downId.startsWith('run-'), 'CI run emitted lease id before down')
  markRunnerStopping(downId, 'operator')
  await releaseRunnerRecord(downId, 'operator')
  await downCi.catch(() => 1)
  assert.equal(downRows.filter(r => r.type === 'verdict').length, 0, 'down must not emit command failed verdict')
  assert.ok(!downRows.some(r => r.type === 'log' && /setsid: child/.test(String(r.text))), 'setsid teardown line must not leak as command output')
  assert.equal(downRows.at(-1)?.type, 'finished')
  assert.equal(downRows.at(-1)?.reason, 'operator')
  assert.equal(readRunnerRecord(downId).status, 'released')
  assert.equal(readRunnerRecord(downId).reason, 'operator')
  console.log('#2592: cloud down during ci suppresses setsid noise and verdict and records operator: PASS')
  const { filterRelaySshConfig, followRunner, relaySshArgs } = await import('../../../../src/models/agent-host/local/runnerSession.js')
  const { execute } = await import('../../../../src/models/hosting/compute/transport.js')
  const aliasCfgDir = join(root, 'alias-config'); mkdirSync(join(aliasCfgDir, 'host'), { recursive: true })
  const aliasKnown = join(aliasCfgDir, 'host', 'known_hosts')
  writeFileSync(aliasKnown, `rtalias ${wrongPub}\n`, { mode: 0o600 })
  const aliasBefore = readFileSync(aliasKnown, 'utf8')
  const aliasSshCfg = join(root, 'alias-ssh-config')
  writeFileSync(aliasSshCfg, `Host aliasbox\n  HostName 127.0.0.1\n  Port ${port}\n  User ci\n  IdentityFile ${key}\n  HostKeyAlias rtalias\n`, { mode: 0o600 })
  const aliasResolved = execFileSync('ssh', ['-G', '-F', aliasSshCfg, 'aliasbox'], { encoding: 'utf8' })
  const aliasFiltered = join(root, 'alias-filtered-config')
  writeFileSync(aliasFiltered, filterRelaySshConfig(aliasResolved), { mode: 0o600 })
  process.env.MERCURY_CONFIG_DIR = aliasCfgDir
  try {
    const aliasRun = await execute('ssh', [...relaySshArgs({ host: 'aliasbox', extraKnownHostsFile: '/dev/null' }, aliasFiltered, '/tmp/no-sock', 9), 'echo IMPOSTOR'], { signal: AbortSignal.timeout(10_000) })
    assert.notEqual(aliasRun.code, 0, 'follow connection must refuse impostor under HostKeyAlias')
    assert.match(aliasRun.stderr, /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i)
    assert.equal(readFileSync(aliasKnown, 'utf8'), aliasBefore, 'Mercury known_hosts must stay unchanged after HostKeyAlias refusal')
    console.log('#2640/#2651: follow connection refuses impostor under HostKeyAlias and leaves known_hosts unchanged: PASS')
    const unknownCfgDir = join(root, 'unknown-follow-config'); mkdirSync(join(unknownCfgDir, 'host'), { recursive: true })
    process.env.MERCURY_CONFIG_DIR = unknownCfgDir
    await assert.rejects(
      followRunner({ id: 'run-unknown', target: { host: '127.0.0.1', port, user: 'ci', key, extraKnownHostsFile: '/dev/null' }, workdir: '/tmp/mercury-run-unknown', worktree: '/tmp/mercury-run-unknown/worktree' }, 9, { offset: () => 0, rows: () => {}, waiting: () => {} }, AbortSignal.timeout(10_000)),
      /SSH refused the runner’s host key/i,
    )
    assert.equal(existsSync(join(unknownCfgDir, 'host', 'known_hosts')), false, 'StrictHostKeyChecking=yes on follow must never learn a new key')
    console.log('#2651: followRunner to an address with no saved key refuses in words and saves nothing: PASS')
  } finally { process.env.MERCURY_CONFIG_DIR = savedCfg }
  console.log('Git tip + tracked patch only, isolated Linux shards, cache reuse, nonzero verdict, idle teardown: PASS')
} finally {
  try { if (started) docker('rm', '-f', box) } finally { try { if (built) docker('image', 'rm', image) } finally { rmSync(root, { recursive: true, force: true }) } }
}
