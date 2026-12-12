import { childEnded } from '../lib/processGroup.ts'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(THIS_DIR, 'fixtures', 'cloud-sshd')
const REPO = join(THIS_DIR, '..', '..')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const DOWN = '\x1b[B'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000 })
if (available.status !== 0) {
  skipProof('llmhost-ssh-send', `Docker is not reachable (${(available.error ? String(available.error) : available.stderr || available.stdout).trim().split('\n')[0] ?? 'no answer'})`)
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

interface ProxyPolicy {
  cutAfterClientBytes?: number
  throttleBytesPerSec?: number
  cutOnConn?: number
}

function createTcpProxy(targetPort: number) {
  let policy: ProxyPolicy = {}
  let totalClientBytes = 0
  let connIndex = 0
  const activeSockets = new Set<Socket>()

  const server = createNetServer(client => {
    const myConn = ++connIndex
    let connClientBytes = 0
    const upstream = createConnection({ host: '127.0.0.1', port: targetPort })
    activeSockets.add(client)
    activeSockets.add(upstream)
    const drop = (): void => {
      client.destroy()
      upstream.destroy()
      activeSockets.delete(client)
      activeSockets.delete(upstream)
    }

    let pending: Buffer[] = []
    let draining = false
    const flushThrottled = (): void => {
      if (draining || pending.length === 0) return
      const bps = policy.throttleBytesPerSec
      if (!bps || bps <= 0) {
        while (pending.length > 0) {
          const chunk = pending.shift()!
          if (!upstream.destroyed) upstream.write(chunk)
        }
        return
      }
      draining = true
      const sliceSize = Math.max(256, Math.floor(bps / 20))
      const step = (): void => {
        if (upstream.destroyed || client.destroyed || pending.length === 0) {
          draining = false
          if (!client.destroyed && pending.length === 0) client.resume()
          return
        }
        const head = pending[0]!
        const piece = head.length <= sliceSize ? pending.shift()! : head.subarray(0, sliceSize)
        if (head.length > sliceSize) pending[0] = head.subarray(sliceSize)
        upstream.write(piece)
        const delayMs = Math.max(10, Math.round(piece.length * 1000 / bps))
        setTimeout(step, delayMs)
      }
      step()
    }

    client.on('data', (raw: Buffer | string) => {
      const chunk = typeof raw === 'string' ? Buffer.from(raw) : raw
      totalClientBytes += chunk.length
      connClientBytes += chunk.length
      if (policy.cutAfterClientBytes !== undefined && (!policy.cutOnConn || myConn >= policy.cutOnConn) && connClientBytes >= policy.cutAfterClientBytes) {
        const allow = Math.max(0, policy.cutAfterClientBytes - (connClientBytes - chunk.length))
        if (allow > 0 && !upstream.destroyed) upstream.write(chunk.subarray(0, allow))
        setTimeout(drop, 50)
        return
      }
      if (policy.throttleBytesPerSec && policy.throttleBytesPerSec > 0) {
        client.pause()
        pending.push(chunk)
        flushThrottled()
      } else if (!upstream.destroyed) {
        if (!upstream.write(chunk)) client.pause()
      }
    })
    upstream.on('drain', () => {
      if (!policy.throttleBytesPerSec && !client.destroyed) client.resume()
    })
    upstream.on('data', chunk => {
      if (!client.destroyed && !client.write(chunk)) upstream.pause()
    })
    client.on('drain', () => {
      if (!upstream.destroyed) upstream.resume()
    })
    client.on('end', () => {
      const waitDrain = (): void => {
        if (pending.length > 0 && !upstream.destroyed) setTimeout(waitDrain, 20)
        else if (!upstream.destroyed) upstream.end()
      }
      waitDrain()
    })
    upstream.on('end', () => { if (!client.destroyed) client.end() })
    client.on('error', drop)
    upstream.on('error', drop)
    client.on('close', () => { activeSockets.delete(client); upstream.destroy() })
    upstream.on('close', () => { activeSockets.delete(upstream); client.destroy() })
  })

  return {
    server,
    setPolicy(next: ProxyPolicy): void { policy = next },
    resetCounters(): void { totalClientBytes = 0; connIndex = 0 },
    clientBytes(): number { return totalClientBytes },
    closeAll(): void { for (const s of activeSockets) s.destroy(); activeSockets.clear(); server.close() },
  }
}

const work = mkdtempSync(join(tmpdir(), 'llmhost-ssh-send-'))
const config = join(work, 'config')
const home = join(work, 'home')
const repo = join(work, 'repo')
const noRsyncBin = join(work, 'bin-no-rsync')
const keyPath = join(work, 'id_ed25519')
const boxName = `mercury-ssh-send-${randomUUID().slice(0, 8)}`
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
const vastServer = createHttpServer((req, res) => {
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

let proxy: ReturnType<typeof createTcpProxy> | undefined

try {
  for (const dir of [config, home, repo, noRsyncBin, join(config, 'host', 'pods'), join(config, 'host', 'logs')]) mkdirSync(dir, { recursive: true })
  const node = nodeBinPath()
  const which = (bin: string): string => execFileSync('which', [bin], { encoding: 'utf8' }).trim()
  for (const bin of ['ssh', 'ssh-keygen', 'sh', 'bash', 'env', 'uname', 'ps', 'kill']) {
    try {
      const target = which(bin)
      symlinkSync(target, join(noRsyncBin, bin))
    } catch {}
  }
  symlinkSync(node, join(noRsyncBin, 'node'))

  const noRsyncProbe = spawnSync('sh', ['-c', 'command -v rsync'], { env: { PATH: noRsyncBin }, encoding: 'utf8' })
  check('local proof PATH contains ssh and excludes rsync', noRsyncProbe.status !== 0 && existsSync(join(noRsyncBin, 'ssh')), { status: noRsyncProbe.status, stdout: noRsyncProbe.stdout })

  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath])
  chmodSync(keyPath, 0o600)
  seedFirstRun(config, [repo])
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  writeFileSync(join(config, '.provider-secrets.json'), JSON.stringify({ vastApiKey: 'vast-proof-key' }), { mode: 0o600 })

  const image = `mercury-cloud-sshd:${createHash('sha256').update(readFileSync(join(FIXTURE, 'Dockerfile'))).update(readFileSync(join(FIXTURE, 'serve.sh'))).digest('hex').slice(0, 12)}`
  if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0) docker('build', '-q', '-t', image, FIXTURE)
  const entry = `set -eu; install -d -m 700 /root/.ssh /workspace; install -m 600 /proof.pub /root/.ssh/authorized_keys; ssh-keygen -A >/dev/null; exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no`
  docker('run', '-d', '--name', boxName, '-p', '127.0.0.1::22', '-v', `${keyPath}.pub:/proof.pub:ro`, '--entrypoint', '/bin/sh', image, '-c', entry)
  containerStarted = true
  const sshPort = Number(docker('port', boxName, '22/tcp').split(':').at(-1))
  docker('exec', boxName, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')

  const remoteRsync = spawnSync('docker', ['exec', boxName, 'sh', '-c', 'command -v rsync'], { encoding: 'utf8' })
  check('remote Docker sshd container has no rsync installed', remoteRsync.status !== 0, { status: remoteRsync.status, stdout: remoteRsync.stdout })

  const secretToken = `hf_proof_${randomUUID().replaceAll('-', '')}_${'S'.repeat(8192)}`
  const FAKE_PYTHON3 = `#!/usr/bin/perl
use strict;
use warnings;
if (@ARGV >= 2 && $ARGV[0] eq "-c" && $ARGV[1] eq "import huggingface_hub") { exit 0; }
if (@ARGV >= 2 && $ARGV[0] eq "-c" && $ARGV[1] =~ /MERCURY_PRIVATE_WEIGHTS/) {
  my ($dir) = $ARGV[1] =~ /root = pathlib\\.Path\\("([^"]+)"\\)/;
  my ($tok) = $ARGV[1] =~ /token_path = pathlib\\.Path\\("([^"]+)"\\)/;
  my ($repo) = $ARGV[1] =~ /repo_id="([^"]+)"/;
  die "missing token file $tok" unless $tok && -f $tok;
  open my $fh, '<', $tok or die $!;
  local $/;
  my $val = <$fh>;
  close $fh;
  $val =~ s/^\\s+|\\s+$//g;
  open my $expected_fh, '<', '/tmp/expected-hf-token' or die $!;
  my $expected = <$expected_fh>;
  close $expected_fh;
  $expected =~ s/^\\s+|\\s+$//g;
  die "token mismatch" unless $val eq $expected;
  unlink $tok or die "unlink failed: $!";
  system('mkdir', '-p', $dir) == 0 or die "mkdir failed";
  print "MERCURY_PRIVATE_WEIGHTS {\\"repo\\":\\"$repo\\"}\\n";
  exit 0;
}
exit 0;
`

  const setupBins = [
    "cat > /usr/local/bin/hf <<'SH'\n#!/bin/sh\nexit 0\nSH",
    "cat > /usr/local/bin/curl <<'SH'\n#!/bin/sh\nfor u; do :; done\ncase \"$u\" in */health) echo ok ;; */v1/models) echo '{\"object\":\"list\",\"data\":[{\"id\":\"proof/model\"}]}' ;; *) exit 22 ;; esac\nSH",
    "cat > /usr/local/bin/nvidia-smi <<'SH'\n#!/bin/sh\necho 'NVIDIA ProofGPU, 2048'\nSH",
    "cat > /usr/local/bin/docker <<'SH'\n#!/bin/sh\nif [ \"$1\" = \"info\" ]; then exit 0; fi\nif [ \"$1\" = \"run\" ]; then\n  while [ $# -gt 0 ]; do\n    if [ \"$1\" = \"-c\" ]; then shift; exec bash -c \"$1\"; fi\n    shift\n  done\nfi\nexit 0\nSH",
    'cat > /usr/local/bin/vllm',
    'chmod +x /usr/local/bin/hf /usr/local/bin/curl /usr/local/bin/nvidia-smi /usr/local/bin/docker /usr/local/bin/vllm',
  ].join('\n')
  execFileSync('docker', ['exec', '-i', boxName, 'sh', '-c', setupBins], { input: FAKE_VLLM, stdio: ['pipe', 'pipe', 'pipe'] })
  execFileSync('docker', ['exec', '-i', boxName, 'sh', '-c', 'cat > /usr/local/bin/python3 && chmod +x /usr/local/bin/python3'], { input: FAKE_PYTHON3, stdio: ['pipe', 'pipe', 'pipe'] })
  execFileSync('docker', ['exec', '-i', boxName, 'sh', '-c', 'cat > /tmp/expected-hf-token'], { input: secretToken, stdio: ['pipe', 'pipe', 'pipe'] })

  proxy = createTcpProxy(sshPort)
  await new Promise<void>(resolve => proxy!.server.listen(0, '127.0.0.1', resolve))
  const proxyPort = (proxy.server.address() as { port: number }).port

  await new Promise<void>(resolve => vastServer.listen(0, '127.0.0.1', resolve))
  const vastPort = (vastServer.address() as { port: number }).port
  const apiBaseUrl = `http://127.0.0.1:${vastPort}/api/v0`

  const dist = builtDist()
  const baseEnv: Record<string, string> = {
    PATH: noRsyncBin,
    HOME: home,
    TMPDIR: tmpdir(),
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
  }
  const podRecordPath = (id: string): string => join(config, 'host', 'pods', `${id}.json`)

  const bankRoot = join(work, 'bank')
  const modelDir = join(bankRoot, 'proof--model')
  mkdirSync(join(modelDir, 'sub'), { recursive: true })
  const shardSize = 3 * 1024 * 1024
  const shardData = randomBytes(shardSize)
  const configData = Buffer.from(JSON.stringify({ _name_or_path: 'proof/model', model_type: 'llama' }) + '\n')
  const vocabData = Buffer.from('{"tokens":["hello","world","%s","\\0","\'"]}\n')
  const allBytes = Buffer.alloc(512)
  for (let i = 0; i < 256; i++) {
    allBytes[i * 2] = i
    allBytes[i * 2 + 1] = 0x30 + (i % 8)
  }
  const emptyData = Buffer.alloc(0)
  const indexData = Buffer.from(JSON.stringify({ weight_map: { w: 'model.safetensors' } }) + '\n')
  const bankFilesData: Record<string, Buffer> = {
    'config.json': configData,
    'model.safetensors.index.json': indexData,
    'model.safetensors': shardData,
    'sub/vocab.json': vocabData,
    'sub/all-bytes.bin': allBytes,
    'sub/empty.txt': emptyData,
  }
  const bankSums: Record<string, string> = {}
  for (const [rel, buf] of Object.entries(bankFilesData)) {
    writeFileSync(join(modelDir, ...rel.split('/')), buf)
    bankSums[rel] = sha256Hex(buf)
  }
  const sumsText = Object.entries(bankSums).map(([rel, h]) => `${h}  ${rel}`).join('\n') + '\n'
  writeFileSync(join(modelDir, 'SHA256SUMS'), sumsText)
  const bankBytes = Object.values(bankFilesData).reduce((sum, buf) => sum + buf.length, 0)
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({
    folder: bankRoot,
    models: {
      'proof/model': {
        path: modelDir,
        bytes: bankBytes,
        verifiedAt: new Date().toISOString(),
        sha256: sha256Hex(sumsText),
        check: 'download',
      },
    },
  }))

  const makeRecipe = (id: string) => ({
    id,
    label: 'Proof Model · BF16',
    model: 'proof/model',
    gpu: 'PROOFGPU',
    count: 1,
    vramGb: 1,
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

  const seedPod = (id: string, gen: string, weightsSource: Record<string, unknown>, extra: Record<string, unknown> = {}): void => {
    const now = Date.now()
    writeFileSync(podRecordPath(id), JSON.stringify({
      vendor: 'vast',
      id,
      name: `mercury-pod-${id}`,
      recipe: `proof-${id}`,
      recipeRow: makeRecipe(`proof-${id}`),
      weightsSource,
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

  const runWorkerUntil = async (
    id: string,
    generation: string,
    wantStates: string[],
    opts: { timeoutMs?: number; extraEnv?: Record<string, string> } = {},
  ): Promise<Record<string, unknown> | undefined> => {
    const child = spawn(node, [dist, '--mercury-host-job', id, generation], {
      cwd: repo,
      env: { ...baseEnv, ...(opts.extraEnv ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const end = Date.now() + (opts.timeoutMs ?? 45_000)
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
        await new Promise(r => setTimeout(r, 200))
      }
      return existsSync(podRecordPath(id)) ? { timedOut: true, ...(JSON.parse(readFileSync(podRecordPath(id), 'utf8')) as Record<string, unknown>), out } : { timedOut: true, out }
    } finally {
      child.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 300))
    }
  }

  const verifyRemoteDir = (remoteDir: string): { ok: boolean; mismatches: string[] } => {
    const mismatches: string[] = []
    for (const [rel, expected] of Object.entries(bankSums)) {
      const got = docker('exec', boxName, 'sha256sum', `${remoteDir}/${rel}`).split(/\s+/)[0]
      if (got !== expected) mismatches.push(`${rel}: got=${got} expected=${expected}`)
    }
    return { ok: mismatches.length === 0, mismatches }
  }

  activePods.set(2001, { id: 2001, label: 'mercury-pod-2001', port: proxyPort })
  seedPod('2001', 'gen-bank-fresh', { kind: 'bank', folder: bankRoot })
  const freshBank = await runWorkerUntil('2001', 'gen-bank-fresh', ['ready', 'paused', 'failed'])
  const freshDir = '/workspace/mercury-host/proof-2001/bank-weights'
  const freshHashes = freshBank?.jobState === 'ready' ? verifyRemoteDir(freshDir) : { ok: false, mismatches: ['not ready'] }
  const uploadsPref = existsSync(join(config, 'host', 'bank-uploads.json')) ? JSON.parse(readFileSync(join(config, 'host', 'bank-uploads.json'), 'utf8')) as Record<string, { bytesPerSecond?: number; source?: string }> : {}
  const uploadRow = Object.values(uploadsPref)[0]
  const measuredBps = uploadRow?.bytesPerSecond ?? 0
  check(
    'Road 1a (keepSafe bank upload): uploads 3 MiB shard, JSON, nested, 0-byte, and all-256-byte binary without rsync, matching every SHA-256 and saving measured bytesPerSecond',
    freshBank?.jobState === 'ready' && freshHashes.ok && measuredBps > 0 && uploadRow?.source === 'transfer',
    { freshBank, freshHashes, uploadsPref },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true; rm -rf /workspace/mercury-host/proof-2002'], { stdio: 'ignore' })
  activePods.set(2002, { id: 2002, label: 'mercury-pod-2002', port: proxyPort })
  proxy.resetCounters()
  proxy.setPolicy({ cutAfterClientBytes: 600 * 1024 })
  seedPod('2002', 'gen-bank-cut', { kind: 'bank', folder: bankRoot })
  const cutRun = await runWorkerUntil('2002', 'gen-bank-cut', ['ready', 'paused', 'failed'])
  const cutRemotePath = '/workspace/mercury-host/proof-2002/bank-weights/model.safetensors'
  const partialSize = Number(docker('exec', boxName, 'sh', '-c', `test -f ${cutRemotePath} && wc -c < ${cutRemotePath} || echo 0`).trim())
  proxy.setPolicy({})
  proxy.resetCounters()
  activePods.set(2002, { id: 2002, label: 'mercury-pod-2002', port: proxyPort })
  seedPod('2002', 'gen-bank-resume', { kind: 'bank', folder: bankRoot })
  const resumeRun = await runWorkerUntil('2002', 'gen-bank-resume', ['ready', 'paused', 'failed'])
  const resumeWireBytes = proxy.clientBytes()
  const resumeHashes = resumeRun?.jobState === 'ready' ? verifyRemoteDir('/workspace/mercury-host/proof-2002/bank-weights') : { ok: false, mismatches: ['not ready'] }
  check(
    'Road 1b (mid-file cut & resume): cut leaves partial on machine and retry resumes from remote offset (sending fewer wire bytes than full shard) to matching SHA-256',
    cutRun?.jobState !== 'ready' && partialSize > 0 && partialSize < shardSize && resumeRun?.jobState === 'ready' && resumeHashes.ok && resumeWireBytes < shardSize,
    { cutState: cutRun?.jobState, partialSize, shardSize, resumeState: resumeRun?.jobState, resumeWireBytes, resumeHashes },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true'], { stdio: 'ignore' })
  docker('exec', boxName, 'sh', '-c', `dd if=/dev/zero of=${cutRemotePath} bs=1024 count=64 conv=notrunc status=none && truncate -s 1048576 ${cutRemotePath}`)
  seedPod('2002', 'gen-bank-bad-partial', { kind: 'bank', folder: bankRoot })
  const badPartialRun = await runWorkerUntil('2002', 'gen-bank-bad-partial', ['ready', 'paused', 'failed'])
  const badPartialHashes = badPartialRun?.jobState === 'ready' ? verifyRemoteDir('/workspace/mercury-host/proof-2002/bank-weights') : { ok: false, mismatches: ['not ready'] }
  const badPartialSteps = JSON.stringify(badPartialRun?.steps ?? [])
  check(
    'Road 1c-i (corrupted partial retry once): corrupted partial is detected by checksum, re-sent whole once, and ends matching SHA-256',
    badPartialRun?.jobState === 'ready' && badPartialHashes.ok && badPartialSteps.includes('re-sending 1 bank file whose checksum disagreed'),
    { state: badPartialRun?.jobState, badPartialHashes, badPartialSteps },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true'], { stdio: 'ignore' })
  docker('exec', boxName, 'sh', '-c', `rm -f /tmp/sha-calls; cat > /usr/local/bin/sha256sum <<'SH'\n#!/bin/sh\necho call >> /tmp/sha-calls\necho 'model.safetensors: FAILED'\nexit 1\nSH\nchmod +x /usr/local/bin/sha256sum`)
  seedPod('2002', 'gen-bank-no-loop', { kind: 'bank', folder: bankRoot })
  const noLoopRun = await runWorkerUntil('2002', 'gen-bank-no-loop', ['ready', 'paused', 'failed'])
  const shaCalls = Number(docker('exec', boxName, 'sh', '-c', 'wc -l < /tmp/sha-calls 2>/dev/null || echo 0').trim())
  docker('exec', boxName, 'rm', '-f', '/usr/local/bin/sha256sum', '/tmp/sha-calls')
  check(
    'Road 1c-ii (never loops): persistent checksum mismatch fails after exactly 1 retry (2 checksum checks total)',
    noLoopRun?.jobState !== 'ready' && shaCalls === 2,
    { state: noLoopRun?.jobState, step: noLoopRun?.step, shaCalls },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true; rm -rf /workspace/mercury-host/proof-2003'], { stdio: 'ignore' })
  activePods.set(2003, { id: 2003, label: 'mercury-pod-2003', port: proxyPort })
  proxy.resetCounters()
  proxy.setPolicy({ throttleBytesPerSec: 200 * 1024 })
  seedPod('2003', 'gen-bank-abort', { kind: 'bank', folder: bankRoot })
  const abortChild = spawn(node, [dist, '--mercury-host-job', '2003', 'gen-bank-abort'], { cwd: repo, env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  const abortRemotePath = '/workspace/mercury-host/proof-2003/bank-weights/model.safetensors'
  let abortPartial = 0
  const abortDeadline = Date.now() + 25_000
  while (Date.now() < abortDeadline) {
    abortPartial = Number(docker('exec', boxName, 'sh', '-c', `test -f ${abortRemotePath} && wc -c < ${abortRemotePath} || echo 0`).trim())
    if (abortPartial > 150_000 && abortPartial < shardSize) break
    await new Promise(r => setTimeout(r, 150))
  }
  abortChild.kill('SIGTERM')
  await new Promise<void>(resolve => {
    const t = setTimeout(resolve, 20_000)
    abortChild.once('exit', () => { clearTimeout(t); resolve() })
  })
  const sshLeft = (): string[] => execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8' }).split('\n').filter(line => line.includes(keyPath) && /\bssh\b/.test(line))
  let lingeringSsh = sshLeft()
  for (const end = Date.now() + 10_000; lingeringSsh.length > 0 && Date.now() < end; lingeringSsh = sshLeft()) await new Promise(r => setTimeout(r, 250))
  const partialAfterAbort = Number(docker('exec', boxName, 'sh', '-c', `test -f ${abortRemotePath} && wc -c < ${abortRemotePath} || echo 0`).trim())
  proxy.setPolicy({})
  activePods.set(2003, { id: 2003, label: 'mercury-pod-2003', port: proxyPort })
  seedPod('2003', 'gen-bank-after-abort', { kind: 'bank', folder: bankRoot })
  const afterAbortRun = await runWorkerUntil('2003', 'gen-bank-after-abort', ['ready', 'paused', 'failed'])
  const afterAbortHashes = afterAbortRun?.jobState === 'ready' ? verifyRemoteDir('/workspace/mercury-host/proof-2003/bank-weights') : { ok: false, mismatches: ['not ready'] }
  check(
    'Road 1d (abort): once the job has ended no ssh of the upload is left within 10 s, the part sent stays on the machine, and the next try carries on from it',
    abortPartial > 150_000 && abortPartial < shardSize && (abortChild.exitCode !== null || abortChild.signalCode !== null) && lingeringSsh.length === 0 && partialAfterAbort > 0 && partialAfterAbort < shardSize && afterAbortRun?.jobState === 'ready' && afterAbortHashes.ok,
    { abortPartial, partialAfterAbort, lingeringSsh, afterAbortState: afterAbortRun?.jobState, afterAbortHashes },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true; rm -rf /workspace/mercury-host/proof-2004'], { stdio: 'ignore' })
  activePods.set(2004, { id: 2004, label: 'mercury-pod-2004', port: proxyPort })
  proxy.resetCounters()
  proxy.setPolicy({ throttleBytesPerSec: 8 * 1024 })
  const directKnown = join(work, 'watcher.known_hosts')
  writeFileSync(directKnown, execFileSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(sshPort), '127.0.0.1'], { encoding: 'utf8' }), { mode: 0o600 })
  const tokenRemotePath = '/workspace/mercury-host/proof-2004/hf-token'
  const tokenPrefixA = secretToken.slice(0, 12)
  const tokenPrefixB = secretToken.slice(12, 28)
  const watcherScript = `
    needle='${tokenPrefixA}''${tokenPrefixB}'
    end=$(($(date +%s) + 30))
    while [ $(date +%s) -lt "$end" ]; do
      if [ -e ${tokenRemotePath} ]; then
        m=$(stat -c '%a' ${tokenRemotePath} 2>/dev/null || echo gone)
        s=$(wc -c < ${tokenRemotePath} 2>/dev/null || echo 0)
        echo "MODE:$m:$((s + 0))"
      fi
      for f in /proc/[0-9]*/cmdline; do
        case "$f" in /proc/$$/*) continue ;; esac
        if tr '\\0' ' ' < "$f" 2>/dev/null | grep -Fq "$needle"; then
          echo "ARGV_LEAK:$f:$(tr '\\0' ' ' < "$f" 2>/dev/null | cut -c1-80)"
        fi
      done
      sleep 0.01
    done
  `
  const watcher = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${directKnown}`, '-i', keyPath, '-p', String(sshPort), '-l', 'root', '127.0.0.1', watcherScript], { stdio: ['ignore', 'pipe', 'pipe'] })
  let watcherOut = ''
  watcher.stdout.on('data', d => { watcherOut += String(d) })
  let localArgvLeaked = false
  const localPsPoller = setInterval(() => {
    try {
      const ps = execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' })
      if (ps.includes(secretToken.slice(0, 40))) localArgvLeaked = true
    } catch {}
  }, 30)
  seedPod('2004', 'gen-private-repo', { kind: 'private-repo', repo: 'proof/private-model', bytes: 1024, files: 1 })
  const privateRun = await runWorkerUntil('2004', 'gen-private-repo', ['ready', 'paused', 'failed'], {
    timeoutMs: 45_000,
    extraEnv: { HF_TOKEN: secretToken },
  })
  clearInterval(localPsPoller)
  watcher.kill('SIGTERM')
  proxy.setPolicy({})
  const modeLines = watcherOut.split('\n').filter(line => line.startsWith('MODE:'))
  const observedModes = modeLines.map(line => line.split(':')[1]!).filter(m => m !== 'gone')
  const non600Modes = observedModes.filter(m => m !== '600')
  const remoteArgvLeaks = watcherOut.split('\n').filter(line => line.startsWith('ARGV_LEAK:'))
  const tokenLeft = docker('exec', boxName, 'sh', '-c', `test -e ${tokenRemotePath} && echo PRESENT || echo GONE`)
  check(
    'Road 2 (weightsSource private-repo sign-in): succeeds without rsync, hf-token is 0600 at every observed instant during slowed write, absent from every local & remote process argv, and removed afterwards',
    privateRun?.jobState === 'ready' && observedModes.length > 0 && non600Modes.length === 0 && remoteArgvLeaks.length === 0 && !localArgvLeaked && tokenLeft === 'GONE',
    { state: privateRun?.jobState, step: privateRun?.step, observedCount: observedModes.length, non600Modes, remoteArgvLeaks, localArgvLeaked, tokenLeft },
  )

  spawnSync('docker', ['exec', boxName, 'sh', '-c', 'pkill -f "[/]usr/local/bin/vllm" || true; rm -rf /workspace/mercury-host/proof-ssh-bank'], { stdio: 'ignore' })
  const road3Config = join(work, 'road3-config')
  mkdirSync(road3Config, { recursive: true })
  seedFirstRun(road3Config, [repo])
  writeFileSync(join(road3Config, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const recipesFile = join(work, 'proof-recipes.json')
  writeFileSync(recipesFile, JSON.stringify({ version: 3, publishedAt: '2026-12-09', recipes: [makeRecipe('proof-ssh-bank')] }))
  const driver = posixCaptureDriverOrSkip('llmhost ssh bank road')
  const out = join(work, 'ssh-bank-panel.json')
  const cfg = join(work, 'ssh-bank-panel.cfg.json')
  type Send = { requireAwait: true; awaitText: string; awaitPattern?: string; awaitSettleTicks: number; data: string; targetText?: string; mark?: string }
  const when = (awaitText: string, data: string, mark?: string): Send => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark === undefined ? {} : { mark }) })
  const sends: Send[] = [
    { ...when('↑↓', '\r'), awaitPattern: BOOT_FACE_READY },
    when('Type a prompt', '/llmhost\r'),
    { ...when('MORE', '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'), targetText: 'MORE' },
    when('❯', '\r'),
    { ...when('More options', '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'), targetText: 'More options' },
    when('❯ More options', '\r'),
    when('Where should the model run?', DOWN + DOWN),
    when('› A box I can reach by SSH', '\r'),
    when('SSH host or config alias', '127.0.0.1\r'),
    when('SSH user', 'root\r'),
    when('SSH port', `${sshPort}\r`),
    when('Private key path', `${keyPath}\r`),
    when('Models for this SSH box', DOWN),
    when('› Proof Model', '\r'),
    when('Local model bank folder', `${modelDir}\r`),
    when('Start this model on the SSH box', DOWN),
    when('› Start the model', '\r'),
    when('engine stays on the remote loopback interface', '', 'uploaded'),
  ]
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 90, total: 420, sends, readyText: 'engine stays on the remote loopback interface', readySettleTicks: 2, stableTicks: 2, out }))
  const road3Env = {
    ...baseEnv,
    MERCURY_CONFIG_DIR: road3Config,
    MERCURY_DAEMON_DIR: join(road3Config, 'daemon'),
    MERCURY_HOST_RECIPES_FILE: recipesFile,
    BROWSER: '/usr/bin/true',
    TERM: 'xterm-256color',
  }
  const road3 = spawnSync(driver.python, [captureEngineEntry(driver, REPO), cfg], { env: road3Env, encoding: 'utf8', timeout: vshotBudgetMs(180_000) })
  reapDaemonFoldersSync([road3Config])
  const road3Dir = '/workspace/mercury-host/proof-ssh-bank/weights'
  const road3Exists = docker('exec', boxName, 'sh', '-c', `test -f ${road3Dir}/model.safetensors && echo OK || echo MISSING`)
  const road3Hashes = road3Exists === 'OK' ? verifyRemoteDir(road3Dir) : { ok: false, mismatches: ['missing'] }
  check(
    'Road 3 (ssh.ts startHostEngine with bank): /llmhost SSH box bank upload succeeds without rsync and matches every SHA-256',
    road3.status === 0 && road3Exists === 'OK' && road3Hashes.ok,
    { status: road3.status, road3Exists, road3Hashes, stderr: road3.stderr.slice(-500) },
  )
} finally {
  proxy?.closeAll()
  vastServer.close()
  if (containerStarted) spawnSync('docker', ['rm', '-f', boxName], { stdio: 'ignore' })
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ llmhost ssh send: all three /llmhost roads transfer over SSH without rsync, resume mid-file cuts, retry corrupted partials once, keep hf-token 0600 off argv, and abort cleanly' : `❌ llmhost ssh send: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
