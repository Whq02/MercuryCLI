import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, resolveCaptureDriver, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000 })
if (available.status !== 0) {
  skipProof('cloud-vast-network-watch', 'Docker is not reachable on this machine')
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const here = dirname(fileURLToPath(import.meta.url))
const fixture = join(here, 'fixtures', 'cloud-sshd')
const image = `mercury-cloud-sshd:${createHash('sha256').update(readFileSync(join(fixture, 'Dockerfile'))).update(readFileSync(join(fixture, 'serve.sh'))).digest('hex').slice(0, 12)}`
const container = `mercury-cloud-vast-watch-${randomUUID().slice(0, 8)}`
const work = mkdtempSync(join(tmpdir(), 'cloud-vast-watch-'))
const home = join(work, 'home'), config = join(work, 'config'), repo = join(work, 'repo')
for (const dir of [home, config, repo]) mkdirSync(dir, { recursive: true })

type LiveInstance = { id: number; label: string; dph_total: number; start_date: number }
type ChargeMode = 'bound' | 'recover' | 'blind' | 'none'

const sshKeys: string[] = []
const live = new Map<number, LiveInstance>()
const destroyed: number[] = []
let nextContract = 80001
let chargeMode: ChargeMode = 'none'
let chargeCalls = 0
let sshPort = 0
let instanceReads = 0
let unansweredReads: Array<'dropped' | 503> = []

const offers = [
  { id: 70001, gpu_name: 'RTX 4090', gpu_ram: 24576, num_gpus: 1, dph_total: 0.05, dph_base: 0.04, storage_cost: 0.1, inet_up_cost: 0.01, inet_down_cost: 0.01, is_bid: false, verification: 'verified', reliability2: 0.999, reliability: 0.999, direct_port_count: 10, rentable: true, rented: false, cuda_max_good: 12.4, disk_space: 100, geolocation: 'US', datacenter: true, machine_id: 101 },
  { id: 70002, gpu_name: 'RTX 4090', gpu_ram: 24576, num_gpus: 1, dph_total: 0.08, dph_base: 0.07, storage_cost: 0.1, inet_up_cost: 0, inet_down_cost: 0, is_bid: false, verification: 'verified', reliability2: 0.999, reliability: 0.999, direct_port_count: 10, rentable: true, rented: false, cuda_max_good: 12.4, disk_space: 100, geolocation: 'US', datacenter: true, machine_id: 102 },
]

const vast = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) }
    if (req.headers.authorization !== 'Bearer vast-proof-key') return json(401, { success: false, msg: 'bad key' })

    if (req.method === 'POST' && url.pathname === '/api/v0/bundles/') {
      const body = JSON.parse(raw || '{}') as { ask_contract_id?: { eq?: number } }
      const asked = body.ask_contract_id?.eq
      return json(200, { offers: asked === undefined ? offers : offers.filter(offer => offer.id === asked) })
    }
    if (req.method === 'GET' && url.pathname === '/api/v0/ssh/') {
      return json(200, { ssh_keys: sshKeys.map(key => ({ key })) })
    }
    if (req.method === 'POST' && url.pathname === '/api/v0/ssh/') {
      const body = JSON.parse(raw || '{}') as { ssh_key: string }
      if (!sshKeys.includes(body.ssh_key)) {
        sshKeys.push(body.ssh_key)
        execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'mkdir -p -m 700 /root/.ssh && cat >> /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys'], { input: body.ssh_key + '\n' })
      }
      return json(200, { success: true, key: { public_key: body.ssh_key } })
    }
    const askMatch = /^\/api\/v0\/asks\/(\d+)\/$/.exec(url.pathname)
    if (req.method === 'PUT' && askMatch) {
      const offer = offers.find(row => row.id === Number(askMatch[1]))
      if (!offer) return json(404, { success: false, error: 'no_such_ask', msg: 'gone' })
      const body = JSON.parse(raw || '{}') as { label?: string; env?: Record<string, string> }
      const id = nextContract++
      const proof = body.env?.MERCURY_RENTAL_PROOF ?? ''
      execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'cat > /run/mercury-rental-proof && chmod 600 /run/mercury-rental-proof && touch /run/mercury-onstart-ready'], { input: proof })
      live.set(id, { id, label: body.label ?? String(id), dph_total: offer.dph_total, start_date: Date.now() / 1000 })
      return json(200, { success: true, new_contract: id })
    }
    const instMatch = /^\/api\/v0\/instances\/(\d+)\/$/.exec(url.pathname)
    if (req.method === 'GET' && instMatch) {
      const row = live.get(Number(instMatch[1]))
      if (!row) return json(200, { instances: null })
      const unanswered = ++instanceReads > 1 ? unansweredReads.shift() : undefined
      if (unanswered === 'dropped') return void req.socket.destroy()
      if (unanswered !== undefined) return json(unanswered, { success: false, msg: 'temporarily unavailable' })
      return json(200, { instances: { ...row, actual_status: 'running', public_ipaddr: '127.0.0.1', ports: { '22/tcp': [{ HostIp: '0.0.0.0', HostPort: String(sshPort) }] } } })
    }
    if (req.method === 'DELETE' && instMatch) {
      const id = Number(instMatch[1])
      live.delete(id)
      destroyed.push(id)
      return json(200, { success: true })
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/instances/') {
      const rows = [...live.values()].map(row => ({ ...row, actual_status: 'running', public_ipaddr: '127.0.0.1', ports: { '22/tcp': [{ HostIp: '0.0.0.0', HostPort: String(sshPort) }] } }))
      return json(200, { success: true, instances: rows, instances_found: rows.length, total_instances: rows.length, next_token: null })
    }
    if (req.method === 'GET' && url.pathname === '/api/v0/charges') {
      res.writeHead(301, { location: `/api/v0/charges/${url.search}` }).end()
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/v0/charges/') {
      chargeCalls++
      const current = [...live.values()].at(-1)
      const otherRow = { source: 'instance-99999999', amount: 16.5, items: [{ type: 'bwd', amount: 12.5 }, { type: 'bwu', amount: 4.0 }] }
      if (chargeMode === 'blind') return json(500, { success: false, msg: 'billing store unavailable' })
      if (chargeMode === 'recover') {
        if (chargeCalls <= 3) return json(500, { success: false, msg: 'temporary billing blip' })
        const row = current ? [{ source: `instance-${current.id}`, amount: 0.002, items: [{ type: 'bwd', amount: 0.002 }, { type: 'bwu', amount: 0 }] }] : []
        return json(200, { success: true, results: [otherRow, ...row], next_token: null })
      }
      if (chargeMode === 'bound') {
        const items = chargeCalls < 3
          ? [{ type: 'bwd', amount: 0.003 }, { type: 'bwu', amount: 0.001 }]
          : [{ type: 'bwd', amount: 0.008 }, { type: 'bwu', amount: 0.004 }]
        const row = current ? [{ source: `instance-${current.id}`, amount: items[0]!.amount + items[1]!.amount, items }] : []
        return json(200, { success: true, results: [otherRow, ...row], next_token: null })
      }
      return json(200, { success: true, results: [otherRow], next_token: null })
    }
    json(404, { success: false, msg: `unhandled ${req.method} ${url.pathname}` })
  })
})
await new Promise<void>(listening => vast.listen(0, '127.0.0.1', listening))
const vastPort = (vast.address() as { port: number }).port

let started = false
try {
  docker('build', '-q', '-t', image, fixture)
  docker('run', '-d', '--name', container, '-p', '127.0.0.1::22', image, 'sh', '-c', 'ssh-keygen -A >/dev/null && exec /usr/sbin/sshd -D -e -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no')
  started = true
  docker('exec', container, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
  sshPort = Number(docker('port', container, '22/tcp').split(':').pop()!)

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '-q'); git('config', 'user.name', 'Proof'); git('config', 'user.email', 'proof@localhost')
  writeFileSync(join(repo, 'README.md'), '# vast watch proof\n'); git('add', '.'); git('commit', '-qm', 'base')
  seedFirstRun(config, [repo])
  writeFileSync(join(config, '.provider-secrets.json'), JSON.stringify({ vastApiKey: 'vast-proof-key' }), { mode: 0o600 })

  const dist = builtDist()
  const node = nodeBinPath()
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: tmpdir(),
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_VAST_API_BASE: `http://127.0.0.1:${vastPort}/api/v0`,
    MERCURY_VAST_WATCH_SCALE: '0.004',
    BROWSER: '/usr/bin/true',
    TERM: 'dumb',
  }
  const setMode = (mode: 'ask' | 'auto') => writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode } }))
  const run = (...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> => new Promise(done => {
    const child = spawn(node, [dist, ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('close', status => { clearTimeout(timer); done({ status, stdout, stderr }) })
  })
  const atTerminal = async (typed: string, ...args: string[]): Promise<{ status: number; stdout: string }> => {
    let stdout = ''
    const child = Bun.spawn([node, dist, ...args], { cwd: repo, env, terminal: { cols: 400, rows: 50, data: (_t: unknown, bytes: Uint8Array) => { stdout += Buffer.from(bytes).toString('utf8') } } })
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
    child.terminal!.write(typed)
    const status = await child.exited
    clearTimeout(timer)
    return { status, stdout }
  }
  type Row = { type: string; words?: string; reason?: string; text?: string; runner?: string }
  const rowsOf = (out: string): Row[] => out.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)
  const recordOf = (runner: string): { status: string; reason?: string } => JSON.parse(readFileSync(join(config, 'host', 'runners', `${runner}.json`), 'utf8')) as { status: string; reason?: string }

  setMode('auto')
  const wrongTarget = await run('cloud', 'ci', '--target', 'box:proof', '--max-network-usd', '0.5', '--', 'true')
  check('--max-network-usd is refused on a non-Vast target before starting', wrongTarget.status === 1 && wrongTarget.stdout.includes('--max-network-usd applies only to --target vast.'), { status: wrongTarget.status, out: wrongTarget.stdout })

  setMode('ask')
  const card = await atTerminal('n\n', 'cloud', 'ci', '--target', 'vast', '--max-network-usd', '0.05', '--', 'true')
  const agentCard = await atTerminal('n\n', 'cloud', 'agent', '--target', 'vast', '--max-network-usd', '0.25', '--model-budget', '1', '--model', 'claude-opus-4-8', '--', 'Say hi.')
  check('the Vast.ai ci and agent cards name the network bound, 15 s check, 5 min blind stop, between-checks caveat, and free-network alternative, and a no rents nothing', card.status === 0 && card.stdout.includes('Mercury checks Vast.ai’s charges every 15 s and destroys the machine at $0.05 or after 5 min unable to read them · traffic billed between checks, or while this computer is gone, can pass it') && card.stdout.includes('--target vast:70002') && card.stdout.includes('(watched to $0.05)') && agentCard.status === 0 && agentCard.stdout.includes('Mercury checks Vast.ai’s charges every 15 s and destroys the machine at $0.25 or after 5 min unable to read them · traffic billed between checks, or while this computer is gone, can pass it') && agentCard.stdout.includes('(watched to $0.25)') && live.size === 0 && destroyed.length === 0, { ci: card.stdout, agent: agentCard.stdout })

  setMode('auto')
  chargeMode = 'bound'; chargeCalls = 0
  const hit = await run('cloud', 'ci', '--json', '--target', 'vast', '--max-network-usd', '0.01', '--', 'sh', '-c', 'sleep 60')
  const hitRows = rowsOf(hit.stdout) as (Row & { instanceId?: string; ratePerHourUsd?: number })[]
  const hitLeaseIdx = hitRows.findIndex(row => row.type === 'lease')
  const waitSshIdx = hitRows.findIndex(row => row.type === 'vast-waiting-ssh')
  const checkIdIdx = hitRows.findIndex(row => row.type === 'vast-checking-identity')
  const hitRunner = String(hitRows[hitLeaseIdx]?.runner ?? '')
  check('in --json / piped mode, rental progress rows (vast-waiting-ssh with runner, instanceId and ratePerHourUsd, then vast-checking-identity) are written before lease so callers see liveness during boot wait', waitSshIdx >= 0 && checkIdIdx > waitSshIdx && hitLeaseIdx > checkIdIdx && hitRows[waitSshIdx]?.runner === hitRunner && hitRows[waitSshIdx]?.instanceId === '80001' && hitRows[waitSshIdx]?.ratePerHourUsd === 0.05 && hitRows[checkIdIdx]?.runner === hitRunner && hitRows[checkIdIdx]?.instanceId === '80001', { waitSshIdx, checkIdIdx, hitLeaseIdx, head: hitRows.slice(0, 4) })
  const hitFailedIdx = hitRows.findIndex(row => row.type === 'failed')
  const hitFinishedIdx = hitRows.findIndex(row => row.type === 'finished')
  const hitRecord = hitRunner ? recordOf(hitRunner) : undefined
  check('when the instance crosses --max-network-usd (ignoring a second instance on the same account with $16.50), Mercury stops the run, destroys the machine, confirms it gone, writes failed before finished (network-limit), and saves reason network-limit', hit.status === 1 && chargeCalls >= 3 && live.size === 0 && destroyed.includes(80001) && hitFailedIdx >= 0 && hitFinishedIdx > hitFailedIdx && hitRows[hitFailedIdx]?.words === 'vast · network charges reached $0.012 (limit $0.01: $0.004 out, $0.008 in) · Mercury stopped the run and destroyed the machine' && hitRows[hitFinishedIdx]?.reason === 'network-limit' && hitRecord?.status === 'released' && hitRecord.reason === 'network-limit', { status: hit.status, chargeCalls, live: live.size, destroyed, hitRows, hitRecord, err: hit.stderr.slice(-300) })

  chargeMode = 'recover'; chargeCalls = 0
  const rec = await run('cloud', 'ci', '--json', '--target', 'vast', '--max-network-usd', '0.50', '--', 'sh', '-c', 'sleep 0.6; echo recovered-ok')
  const recRows = rowsOf(rec.stdout)
  const recWarnings = recRows.filter(row => row.type === 'warning')
  check('when reading charges fails three times in a row then recovers, Mercury warns once and lets the run finish normally', rec.status === 0 && chargeCalls >= 4 && live.size === 0 && recWarnings.length === 1 && (recWarnings[0]?.words ?? '').includes('could not read Vast.ai network charges (3 tries in a row:') && recRows.some(row => row.type === 'log' && (row.text ?? '').includes('recovered-ok')) && recRows.some(row => row.type === 'finished' && row.reason === 'completed'), { status: rec.status, chargeCalls, recWarnings, recRows: recRows.slice(-8), err: rec.stderr.slice(-300) })

  chargeMode = 'blind'; chargeCalls = 0
  const blind = await run('cloud', 'ci', '--json', '--target', 'vast', '--max-network-usd', '0.50', '--', 'sh', '-c', 'sleep 60')
  const blindRows = rowsOf(blind.stdout)
  const blindWarnings = blindRows.filter(row => row.type === 'warning')
  const blindFailedIdx = blindRows.findIndex(row => row.type === 'failed')
  const blindFinishedIdx = blindRows.findIndex(row => row.type === 'finished')
  const blindRunner = String(blindRows[0]?.runner ?? '')
  const blindRecord = blindRunner ? recordOf(blindRunner) : undefined
  check('when reading charges stays blind for 5 minutes (scaled clock), Mercury warns once at 3 misses, then stops the run, destroys the machine, confirms it gone, and writes failed before finished (network-limit)', blind.status === 1 && live.size === 0 && destroyed.includes(80003) && blindWarnings.length === 1 && blindFailedIdx >= 0 && blindFinishedIdx > blindFailedIdx && /^vast · could not read Vast\.ai network charges for 5 min \(.+\) · Mercury stopped the run and destroyed the machine$/.test(blindRows[blindFailedIdx]?.words ?? '') && blindRows[blindFinishedIdx]?.reason === 'network-limit' && blindRecord?.status === 'released' && blindRecord.reason === 'network-limit', { status: blind.status, chargeCalls, blindWarnings, blindRows, blindRecord, err: blind.stderr.slice(-300) })

  chargeMode = 'bound'; chargeCalls = 0
  const free = await run('cloud', 'ci', '--json', '--target', 'vast:70002', '--', 'sh', '-c', 'sleep 0.35; echo free-ok')
  const freeRows = rowsOf(free.stdout)
  check('a free-network Vast.ai rental is not watched: zero requests to /api/v0/charges and the run completes normally', free.status === 0 && chargeCalls === 0 && live.size === 0 && freeRows.some(row => row.type === 'log' && (row.text ?? '').includes('free-ok')) && freeRows.some(row => row.type === 'finished' && row.reason === 'completed'), { status: free.status, chargeCalls, freeRows, err: free.stderr.slice(-300) })

  instanceReads = 0; unansweredReads = ['dropped', 'dropped', 503]
  const outage = await run('cloud', 'ci', '--json', '--target', 'vast:70002', '--', 'sh', '-c', 'echo after-the-outage')
  const outageRows = rowsOf(outage.stdout)
  const outageSteps = outageRows.map(row => row.type).filter(type => type.startsWith('vast-'))
  const notAnswering = outageRows.filter(row => row.type === 'vast-not-answering')
  check('a start whose status reads go unanswered three times running while it waits for the machine (two dropped connections, then HTTP 503) says so in one vast-not-answering row with the cause, waits for the machine again once Vast.ai answers, runs the command, and destroys the machine once, at the end', outage.status === 0 && unansweredReads.length === 0 && JSON.stringify(outageSteps.slice(0, 4)) === JSON.stringify(['vast-waiting-ssh', 'vast-not-answering', 'vast-waiting-ssh', 'vast-checking-identity']) && notAnswering.length === 1 && /^Vast\.ai GET \/api\/v0\/instances\/80005\/ failed · /.test(notAnswering[0]?.words ?? '') && outageRows.some(row => row.type === 'log' && (row.text ?? '').includes('after-the-outage')) && outageRows.some(row => row.type === 'finished' && row.reason === 'completed') && !outageRows.some(row => row.type === 'failed') && live.size === 0 && destroyed.filter(id => id === 80005).length === 1, { status: outage.status, left: unansweredReads, outageSteps, notAnswering, destroyed, tail: outageRows.slice(-4), err: outage.stderr.slice(-300) })

  const runnersDir = join(config, 'host', 'runners')
  check('every started runner record exists and ended released', existsSync(runnersDir) && readdirSync(runnersDir).filter(name => name.endsWith('.json')).length === 5, { files: existsSync(runnersDir) ? readdirSync(runnersDir) : [] })

  const driver = process.platform === 'win32' ? undefined : resolveCaptureDriver()
  if (driver && driver.kind !== 'unavailable') {
    mkdirSync(join(repo, '.github', 'workflows'), { recursive: true })
    writeFileSync(join(repo, 'Dockerfile'), 'FROM debian:12\n')
    writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: sleep 60\n')
    git('add', '.'); git('commit', '-qm', 'ci')
    const PANEL_KEY = 'proof-key-cloud-vast-panel-not-a-real-key-0001'
    const seeded = JSON.parse(readFileSync(join(config, '.mercury.json'), 'utf8')) as { primaryApiKey?: string; customApiKeyResponses?: { approved?: string[] } }
    seeded.primaryApiKey = PANEL_KEY
    seeded.customApiKeyResponses = { approved: [...(seeded.customApiKeyResponses?.approved ?? []), PANEL_KEY.slice(-20)] }
    writeFileSync(join(config, '.mercury.json'), JSON.stringify(seeded))
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'ask' }, guardrails: { allow: ['Bash'] }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
    const BARE_CI = `'${node}' '${dist}' cloud ci`
    const api = await startFixtureApi([
      { kind: 'text', text: 'FIRST-REPLY' },
      { kind: 'text', text: 'VAST-READY' },
      { kind: 'tool_use', name: 'Bash', input: { command: BARE_CI, description: 'cloud CI' } },
      { kind: 'text', text: 'LIMIT-SEEN' },
      { kind: 'tool_use', name: 'Bash', input: { command: `${BARE_CI} run --target vast:70002 --max-seconds 1800 --setup 'touch ci-ready' -- sh -ec 'test -f ci-ready'`, description: 'budget CI' } },
      { kind: 'text', text: 'BUDGET-RAN' },
      { kind: 'text', text: 'ok', whenBody: '{"role":"user","content":"test"}' },
    ], { jsonForNonStream: true })
    try {
      chargeMode = 'bound'; chargeCalls = 0
      const ESC = '\x1b', DOWN = `${ESC}[B`, BS = '\x7f'
      const gate = (awaitText: string, data: string, mark?: string) => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) })
      const sends = [
        { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' },
        gate('? for shortcuts', 'hello\r'),
        gate('FIRST-REPLY', '/cloud\r'),
        gate('↵ set it up', '\r'),
        gate('› Let the agent handle it', DOWN),
        gate('› Manual setup', '\r'),
        gate('This project’s CI', DOWN),
        gate('› Save it and go on', '\r'),
        gate('Which machine?', DOWN + DOWN),
        gate('› Vast.ai', '\r'),
        gate('Vast.ai offer id', '\r'),
        gate('Hourly price ceiling, in USD', BS.repeat(8) + '0.30\r'),
        gate('Network charge limit, in USD', BS.repeat(8) + '0.01\r'),
        gate('How many runs may this session start?', BS + '1\r'),
        gate('Grant this session CI runs', DOWN, 'panel-grant'),
        gate('› Grant 1 run on vast', '\r'),
        gate('CI is set up for this session on vast', ESC),
        gate('VAST-READY', 'run it\r'),
        gate('LIMIT-SEEN', '/cloud\r', 'panel-done'),
        gate('0 of 1 run left', '\r'),
        gate('› Let the agent handle it', '\r'),
        gate('Which provider?', DOWN),
        gate('› Vast.ai', '\r'),
        gate('Total budget for Vast.ai, in USD', '0.04\r'),
        gate('Give this chat $0.04 for CI on Vast.ai?', DOWN),
        gate('› Give $0.04 and start CI', '\r'),
        gate('Gave this chat $0.04', ESC),
        gate('BUDGET-RAN', ''),
      ]
      const out = join(work, 'panel.json'), cfg = join(work, 'panel.cfg.json')
      writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 50, total: 1200, sends, readyText: 'BUDGET-RAN', readySettleTicks: 3, stableTicks: 3, out }))
      const panelEnv: NodeJS.ProcessEnv = { ...env, LANG: 'en_US.UTF-8', ANTHROPIC_BASE_URL: api.url, MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }
      delete panelEnv.TERM
      const engine = spawn(driver.python, [captureEngineEntry(driver, REPO_ROOT), cfg], { env: panelEnv, stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      engine.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      const wall = setTimeout(() => { stderr += '\nthe capture wall was reached'; engine.kill('SIGKILL') }, vshotBudgetMs(180_000))
      const status = await new Promise<number | null>(done => engine.on('exit', code => { clearTimeout(wall); done(code) }))
      reapDaemonFoldersSync([config])
      type Grid = Array<Array<{ c: string }>>
      const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }> } : null
      const grantGrid = captured?.marks?.find(mark => mark.label === 'panel-grant')?.grid ?? []
      const grantText = grantGrid.map(row => row.map(cell => cell.c).join('').trimEnd()).flatMap(line => { const m = /^.{24}│ │ (.*?)\s*│ │/.exec(line); return m ? [m[1]!] : [] }).join(' ').replace(/\s+/g, ' ')
      const bodies = api.messageRequests().map(request => JSON.stringify(request.body))
      const readyBody = bodies.find(body => body.includes('Reply with one line saying CI is ready')) ?? ''
      const readyNote = /Action: run [^"]*?start nothing now\./.exec(readyBody.replaceAll('\\n', '\n'))?.[0] ?? ''
      type Block = { type?: string; text?: string; content?: unknown }
      const toolResults = api.messageRequests().flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => Array.isArray(message.content) ? (message.content as Block[]).filter(block => block.type === 'tool_result').map(block => typeof block.content === 'string' ? block.content : (block.content as Block[]).map(part => part.text ?? '').join('')) : []))
      const limitResult = toolResults.find(text => text.includes('network charges')) ?? toolResults.join(' || ')
      check('the /cloud CI grant carries --max-network-usd onto the card and the granted run, reports bare-ssh in the ready note, and stops and destroys the machine at the chosen bound', status === 0 && grantText.includes('destroys the machine at $0.01 or after 5 min unable to read them') && readyNote.includes('bare-ssh') && !readyNote.includes('Dockerfile') && live.size === 0 && destroyed.includes(80006) && limitResult.includes('network charges reached $0.012 (limit $0.01: $0.004 out, $0.008 in)') && limitResult.split('network charges reached').length === 2, { status, grantText: grantText.slice(0, 1200), readyNote, limitResult, destroyed, stderr: stderr.slice(-400) })
      const budgetResult = toolResults.find(text => text.includes('CI started on vast:70002')) ?? ''
      check('on a four-cent budget the chat can choose its setup and command, hold exactly thirty minutes at the free-network price, and get back unused time on confirmed destruction', budgetResult.includes('$0.04 reserved · $0.00 left') && budgetResult.includes('shard 1/1: pass') && budgetResult.includes('spent (estimated) · $0.00 reserved') && destroyed.filter(id => id === 80007).length === 1, { budgetResult, destroyed, stderr: stderr.slice(-400) })
    } finally {
      await api.close()
    }
  }
} finally {
  vast.closeAllConnections()
  vast.close()
  if (started) spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ cloud vast network watch: priced-network Vast.ai runs watch /api/v0/charges, warn on 3 misses, stop and destroy at the bound or 5 min blind, ignore other instances, and skip free-network offers; a start outlasts status reads that Vast.ai leaves unanswered' : `❌ cloud vast network watch: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
