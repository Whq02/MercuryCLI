import { childEnded } from '../lib/processGroup.ts'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { skipProof } from '../lib/captureDriver.ts'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cloud-sshd')
let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000 })
if (available.status !== 0) {
  skipProof('llmhost-rental-host-key', `Docker is not reachable (${(available.error ? String(available.error) : available.stderr || available.stdout).trim().split('\n')[0] ?? 'no answer'})`)
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const work = mkdtempSync(join(tmpdir(), 'llmhost-rental-key-'))
const config = join(work, 'config')
const home = join(work, 'home')
const repo = join(work, 'repo')
const keyPath = join(work, 'id_ed25519')
const boxName = `mercury-rental-key-${randomUUID().slice(0, 8)}`
let containerStarted = false

const FAKE_VLLM = `#!/usr/bin/perl
use strict;
use warnings;
use Socket;
if (@ARGV && $ARGV[0] eq "--version") { print "0.35.0\\n"; exit 0; }
my $port = 30000;
my $served = "proof/model";
for (my $i = 0; $i < @ARGV; $i++) {
  $port = int($ARGV[$i+1]) if $ARGV[$i] eq "--port" && $i+1 < @ARGV;
  $served = $ARGV[$i+1] if $ARGV[$i] eq "--served-model-name" && $i+1 < @ARGV;
}
socket(my $srv, PF_INET, SOCK_STREAM, getprotobyname("tcp")) or die $!;
setsockopt($srv, SOL_SOCKET, SO_REUSEADDR, 1) or die $!;
bind($srv, sockaddr_in($port, inet_aton("127.0.0.1"))) or die $!;
listen($srv, 16) or die $!;
while (accept(my $cli, $srv)) {
  my $req = "";
  while (my $line = <$cli>) {
    $req .= $line;
    last if $line =~ /^\\r?\\n$/;
  }
  my ($method, $path) = $req =~ /^(\\S+)\\s+(\\S+)/;
  my ($len) = $req =~ /Content-Length:\\s*(\\d+)/i;
  if ($len && $len > 0) { my $buf; read($cli, $buf, $len); }
  $path ||= "/";
  my ($code, $ct, $body) = ("200 OK", "text/plain", "ok");
  if ($path eq "/v1/models") {
    $ct = "application/json";
    $body = "{\\"object\\":\\"list\\",\\"data\\":[{\\"id\\":\\"$served\\",\\"owned_by\\":\\"vllm\\",\\"max_model_len\\":32768}]}";
  } elsif ($path eq "/v1/chat/completions") {
    $ct = "text/event-stream";
    $body = "data: {\\"id\\":\\"cmpl-1\\",\\"object\\":\\"chat.completion.chunk\\",\\"model\\":\\"$served\\",\\"choices\\":[{\\"index\\":0,\\"delta\\":{\\"role\\":\\"assistant\\",\\"content\\":\\"ok\\"},\\"finish_reason\\":null}]}\\n\\n"
          . "data: {\\"id\\":\\"cmpl-1\\",\\"object\\":\\"chat.completion.chunk\\",\\"model\\":\\"$served\\",\\"choices\\":[{\\"index\\":0,\\"delta\\":{},\\"finish_reason\\":\\"stop\\"}],\\"usage\\":{\\"prompt_tokens\\":5,\\"completion_tokens\\":2,\\"total_tokens\\":7}}\\n\\n"
          . "data: [DONE]\\n\\n";
  } elsif ($path ne "/health") {
    ($code, $body) = ("404 Not Found", "not found");
  }
  print $cli "HTTP/1.1 $code\\r\\nContent-Type: $ct\\r\\nContent-Length: " . length($body) . "\\r\\nConnection: close\\r\\n\\r\\n$body";
  close($cli);
}
`

const activePods = new Map<number, { id: number; label: string; port: number }>()
const vastServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const json = (status: number, body: unknown): void => {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }).end(text)
  }
  const single = /^\/api\/v0\/instances\/(\d+)\/$/.exec(url.pathname)
  if (single && req.method === 'GET') {
    const row = activePods.get(Number(single[1]))
    if (!row) return json(200, { instances: null })
    return json(200, {
      instances: {
        id: row.id,
        label: row.label,
        actual_status: 'running',
        dph_total: 0.25,
        start_date: Math.floor(Date.now() / 1000) - 5,
        public_ipaddr: '127.0.0.1',
        ports: { '22/tcp': [{ HostPort: String(row.port) }] },
      },
    })
  }
  if (single && req.method === 'DELETE') {
    activePods.delete(Number(single[1]))
    return json(200, { success: true })
  }
  if (url.pathname === '/api/v1/instances/' && req.method === 'GET') {
    const rows = [...activePods.values()].map(row => ({
      id: row.id,
      label: row.label,
      actual_status: 'running',
      dph_total: 0.25,
      start_date: Math.floor(Date.now() / 1000) - 5,
      public_ipaddr: '127.0.0.1',
      ports: { '22/tcp': [{ HostPort: String(row.port) }] },
    }))
    return json(200, { success: true, instances: rows, instances_found: rows.length, total_instances: rows.length, next_token: null })
  }
  if (url.pathname === '/api/v0/ssh/' && req.method === 'GET') return json(200, { ssh_keys: [] })
  if (url.pathname === '/api/v0/ssh/' && req.method === 'POST') return json(200, { success: true, key: { public_key: readFileSync(keyPath + '.pub', 'utf8').trim() } })
  json(404, { error: 'not_found' })
})

try {
  for (const dir of [config, home, repo, join(config, 'host', 'pods'), join(config, 'host', 'logs')]) mkdirSync(dir, { recursive: true })
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath])
  chmodSync(keyPath, 0o600)
  seedFirstRun(config, [repo])
  writeFileSync(join(config, '.provider-secrets.json'), JSON.stringify({ vastApiKey: 'vast-proof-key' }), { mode: 0o600 })

  const image = `mercury-cloud-sshd:${createHash('sha256').update(readFileSync(join(FIXTURE, 'Dockerfile'))).update(readFileSync(join(FIXTURE, 'serve.sh'))).digest('hex').slice(0, 12)}`
  if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0) docker('build', '-q', '-t', image, FIXTURE)
  const entry = `set -eu; install -d -m 700 -o ci -g ci /home/ci/.ssh; install -m 600 -o ci -g ci /proof.pub /home/ci/.ssh/authorized_keys; install -d -m 700 /root/.ssh /workspace; install -m 600 /proof.pub /root/.ssh/authorized_keys; ssh-keygen -A >/dev/null; exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no`
  docker('run', '-d', '--name', boxName, '-p', '127.0.0.1::22', '-v', `${keyPath}.pub:/proof.pub:ro`, '--entrypoint', '/bin/sh', image, '-c', entry)
  containerStarted = true
  const sshPort = Number(docker('port', boxName, '22/tcp').split(':').at(-1))
  docker('exec', boxName, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')

  const setupBins = [
    "cat > /usr/local/bin/hf <<'SH'\n#!/bin/sh\nexit 0\nSH",
    "cat > /usr/local/bin/python3 <<'SH'\n#!/bin/sh\nexit 0\nSH",
    "cat > /usr/local/bin/curl <<'SH'\n#!/bin/sh\nfor u; do :; done\ncase \"$u\" in */health) echo ok ;; */v1/models) echo '{\"object\":\"list\",\"data\":[{\"id\":\"proof/model\"}]}' ;; *) exit 22 ;; esac\nSH",
    'cat > /usr/local/bin/vllm',
    'chmod +x /usr/local/bin/hf /usr/local/bin/python3 /usr/local/bin/curl /usr/local/bin/vllm',
  ].join('\n')
  execFileSync('docker', ['exec', '-i', boxName, 'sh', '-c', setupBins], { input: FAKE_VLLM, stdio: ['pipe', 'pipe', 'pipe'] })
  await new Promise<void>(resolve => vastServer.listen(0, '127.0.0.1', resolve))
  const vastPort = (vastServer.address() as { port: number }).port
  const apiBaseUrl = `http://127.0.0.1:${vastPort}/api/v0`

  const dist = builtDist()
  const node = nodeBinPath()
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' }
  const knownPath = join(config, 'host', 'known_hosts')
  const podKeyPath = (id: string): string => join(config, 'host', 'pod-keys', `${id}.known_hosts`)
  const podRecordPath = (id: string): string => join(config, 'host', 'pods', `${id}.json`)

  const makeRecipe = (id: string) => ({
    id,
    label: 'Proof Model · BF16',
    model: 'proof/model',
    gpu: 'RTX 3090',
    count: 1,
    vramGb: 24,
    diskGb: 30,
    weightsGb: 1,
    engine: 'vllm',
    image: 'vllm/vllm-openai:v0.35.0',
    cuda: '13.0',
    flags: [],
    source: 'https://huggingface.co/proof/model',
    verification: 'documented · proof',
    verified: { by: 'documented', on: '2026-12-09', source: 'https://huggingface.co/proof/model' },
    context: 32768,
    contextPerSlot: 32768,
  })

  const runWorkerUntil = async (id: string, generation: string, wantStates: string[], timeoutMs = 45_000): Promise<Record<string, unknown> | undefined> => {
    const child = spawn(node, [dist, '--mercury-host-job', id, generation], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const end = Date.now() + timeoutMs
    try {
      while (Date.now() < end) {
        if (existsSync(podRecordPath(id))) {
          const rec = JSON.parse(readFileSync(podRecordPath(id), 'utf8')) as Record<string, unknown>
          if (wantStates.includes(String(rec.jobState ?? ''))) return rec
        }
        if (childEnded(child)) {
          if (existsSync(podRecordPath(id))) return JSON.parse(readFileSync(podRecordPath(id), 'utf8')) as Record<string, unknown>
          return { exited: child.exitCode, out }
        }
        await new Promise(r => setTimeout(r, 250))
      }
      return existsSync(podRecordPath(id)) ? { timedOut: true, ...(JSON.parse(readFileSync(podRecordPath(id), 'utf8')) as Record<string, unknown>), out } : { timedOut: true, out }
    } finally {
      child.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 300))
    }
  }

  const seedPod = (id: string, gen: string, extra: Record<string, unknown> = {}): void => {
    const now = Date.now()
    writeFileSync(podRecordPath(id), JSON.stringify({
      vendor: 'vast',
      id,
      name: `mercury-pod-${id}`,
      recipe: `proof-${id}`,
      recipeRow: makeRecipe(`proof-${id}`),
      weightsSource: { kind: 'huggingface' },
      price: 0.25,
      startedAt: new Date(now).toISOString(),
      status: 'RUNNING',
      workspace: repo,
      sshKey: keyPath,
      apiBaseUrl,
      jobKind: 'setup',
      generation: gen,
      jobState: 'queued',
      jobStartedAt: now,
      advancedAt: now,
      step: 'waiting for SSH',
      log: join(config, 'host', 'logs', `${id}.log`),
      steps: [{ step: 'waiting for SSH', at: now }],
      ...extra,
    }))
  }

  const rotateHostKey = (): string => {
    docker('exec', boxName, 'sh', '-c', 'rm -f /etc/ssh/ssh_host_* && ssh-keygen -A >/dev/null && kill -HUP 1')
    docker('exec', boxName, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
    return /SHA256:\S+/.exec(docker('exec', boxName, 'ssh-keygen', '-lf', '/etc/ssh/ssh_host_ed25519_key.pub'))![0]!
  }

  const keyA = /SHA256:\S+/.exec(docker('exec', boxName, 'ssh-keygen', '-lf', '/etc/ssh/ssh_host_ed25519_key.pub'))![0]!
  activePods.set(1001, { id: 1001, label: 'mercury-pod-1001', port: sshPort })
  seedPod('1001', 'gen-1001-a')
  const first = await runWorkerUntil('1001', 'gen-1001-a', ['ready', 'paused', 'failed'])
  const firstPinned = podKeyPath('1001')
  check('rental 1 reaches ready, pins its key in its own pod-keys file, and does not write the shared host/known_hosts', first?.jobState === 'ready' && existsSync(firstPinned) && readFileSync(firstPinned, 'utf8').trim().length > 0 && (!existsSync(knownPath) || !readFileSync(knownPath, 'utf8').includes(`:${sshPort}`)), { first, firstPinnedExists: existsSync(firstPinned), knownExists: existsSync(knownPath) })

  activePods.delete(1001)
  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true'], { stdio: 'ignore' })
  seedPod('1001', 'gen-1001-end', { target: first?.target })
  const ended = await runWorkerUntil('1001', 'gen-1001-end', ['failed', 'stopped'])
  check('ending rental 1 removes its per-pod pinned known_hosts file', ended?.status === 'TERMINATED' && !existsSync(firstPinned), { ended, firstPinnedExists: existsSync(firstPinned) })
  const keyB = rotateHostKey()
  activePods.set(1002, { id: 1002, label: 'mercury-pod-1002', port: sshPort })
  seedPod('1002', 'gen-1002-a')
  const second = await runWorkerUntil('1002', 'gen-1002-a', ['ready', 'paused', 'failed'])
  const secondPinned = podKeyPath('1002')
  check('rental 2 on the same host:port with a rotated host key is not refused and reaches ready', keyB !== keyA && second?.jobState === 'ready' && existsSync(secondPinned), { keyA, keyB, second })

  const keyC = rotateHostKey()
  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true'], { stdio: 'ignore' })
  seedPod('1002', 'gen-1002-mitm', { target: second?.target })
  const mitm = await runWorkerUntil('1002', 'gen-1002-mitm', ['ready', 'paused', 'failed'], 12_000)
  check('a host key change mid-rental on the same active pod is still refused (never reaches ready)', keyC !== keyB && mitm?.jobState !== 'ready', { mitm })

  const add = (name: string) => spawnSync(node, [dist, 'host', 'add', name, '--ssh', '127.0.0.1', '--port', String(sshPort), '--user', 'ci', '--key', keyPath, '--os', 'linux'], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 })
  const saved = add('savedbox')
  const keyD = rotateHostKey()
  const refused = add('savedbox2')
  check('a machine saved with mercury host add still writes host/known_hosts and still refuses a changed host key', saved.status === 0 && existsSync(knownPath) && keyD !== keyC && refused.status === 1 && refused.stdout.includes('its host key has changed') && !existsSync(join(config, 'host', 'boxes', 'savedbox2.json')), { savedStatus: saved.status, savedErr: String(saved.error ?? ''), saved: saved.stdout + saved.stderr, refusedStatus: refused.status, refused: refused.stdout + refused.stderr })
} finally {
  vastServer.close()
  if (containerStarted) spawnSync('docker', ['rm', '-f', boxName], { stdio: 'ignore' })
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ llmhost rental host key: per-pod pinned keys clean up on end, recycled Vast.ai addresses connect cleanly, and saved boxes still refuse changed keys' : `❌ llmhost rental host key: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
