import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const ROOT = join(import.meta.dir, '..', '..')
const FIXTURE = join(import.meta.dir, 'fixtures', 'cloud-sshd')
const CANARY = `canary-provider-key-${randomUUID()}`
const MODEL = 'claude-opus-4-8'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000 })
if (available.status !== 0) {
  console.log(`  [SKIP] cloud key stays home: Docker is not reachable on this machine (docker info: ${(available.error ? String(available.error) : available.stderr || available.stdout).trim().split('\n')[0] ?? 'no answer'})`)
  process.exit(0)
}

const dist = builtDist()
const node = nodeBinPath()
const work = mkdtempSync(join(tmpdir(), 'cloud-key-'))
const home = join(work, 'home'), config = join(work, 'config'), repo = join(work, 'repo'), key = join(work, 'id_ed25519')
for (const dir of [home, config, repo]) mkdirSync(dir)
const image = `mercury-cloud-sshd:${createHash('sha256').update(readFileSync(join(FIXTURE, 'Dockerfile'))).update(readFileSync(join(FIXTURE, 'serve.sh'))).digest('hex').slice(0, 12)}`
const box = `mercury-cloud-proof-${randomUUID().slice(0, 8)}`

type Held = { release: () => void; request: IncomingMessage }
const calls: { key: string | undefined }[] = []
let holding = false
const held: Held[] = []
const sse = (events: [string, unknown][]): string => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', async () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    calls.push({ key: request.headers['x-api-key'] as string | undefined })
    if (holding) await new Promise<void>(release => { held.push({ release, request }) })
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string; stream?: boolean }
    const usage = { input_tokens: 1200, output_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    const message = { id: `msg_${calls.length}`, type: 'message', role: 'assistant', model: asked.model ?? MODEL, content: [], stop_reason: null, stop_sequence: null, usage }
    if (asked.stream !== true) return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(sse([
      ['message_start', { type: 'message_start', message }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } }],
      ['message_stop', { type: 'message_stop' }],
    ]))
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))
const providerUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}`

const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true', TERM: 'dumb', ANTHROPIC_API_KEY: CANARY, ANTHROPIC_BASE_URL: providerUrl }
const mercury = (...args: string[]) => spawnSync(node, [dist, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 })
type Run = { code: number | null; rows: Record<string, unknown>[]; stray: string[]; err: string }
const agent = (task: string): { ended: Promise<Run>; rows: Record<string, unknown>[] } => {
  const rows: Record<string, unknown>[] = [], stray: string[] = []
  const child = spawn(node, [dist, 'cloud', 'agent', '--target', 'box:proof', '--model-budget', '1', '--model', MODEL, '--max-seconds', '600', '--', task], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    out += text
    const lines = out.split('\n')
    out = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { stray.push(line) }
    }
  })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { err += text })
  return { rows, ended: new Promise(done => child.on('close', code => done({ code, rows, stray, err }))) }
}
const until = async (what: string, ready: () => boolean, ms = 180_000): Promise<void> => {
  const end = Date.now() + ms
  while (!ready()) {
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`)
    await new Promise(tick => setTimeout(tick, 100))
  }
}
const canaryOnBox = (): string => execFileSync('docker', ['exec', '-i', box, 'sh', '-c', 'umask 077; cat > /root/.canary; grep -rl -s -F -f /root/.canary / --exclude-dir=proc --exclude-dir=sys --exclude=.canary; for p in /proc/[0-9]*; do grep -l -s -F -f /root/.canary "$p/environ" "$p/cmdline"; done; rm -f /root/.canary'], { input: CANARY, encoding: 'utf8' }).trim()
const rowsOf = (run: { rows: Record<string, unknown>[] }, type: string) => run.rows.filter(row => row.type === type)
const outcomeCost = (run: { rows: Record<string, unknown>[] }): number => rowsOf(run, 'agent').map(row => row.row as { type?: string; cost_usd?: number } | undefined).filter(row => row?.type === 'outcome').reduce((sum, row) => sum + (row?.cost_usd ?? 0), 0)

let started = false
try {
  docker('build', '-q', '-t', image, FIXTURE)
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  docker('run', '-d', '--name', box, '-p', '127.0.0.1::22', '-v', `${key}.pub:/proof.pub:ro`, image)
  started = true
  docker('exec', box, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
  const port = docker('port', box, '22/tcp').split(':').pop()!
  const platform = docker('exec', box, 'uname', '-m') === 'x86_64' ? 'linux-x64' : 'linux-arm64'

  const lock = JSON.parse(readFileSync(join(ROOT, 'vendor', 'node.lock.json'), 'utf8')) as { platforms: Record<string, { archive: string }>; libraries: Record<string, { name: string; platforms: Record<string, { sha256: string }> }> }
  const runtime = join(config, 'host', 'runner-runtime')
  mkdirSync(runtime, { recursive: true })
  copyFileSync(join(ROOT, 'vendor', 'node', 'archive', lock.platforms[platform]!.archive), join(runtime, lock.platforms[platform]!.archive))
  for (const [path, library] of Object.entries(lock.libraries)) copyFileSync(join(ROOT, 'vendor', 'node', 'extracted', platform, ...path.split('/')), join(runtime, `${library.name}-${platform}-${library.platforms[platform]!.sha256.slice(0, 16)}`))

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '-q'); git('config', 'user.name', 'Proof'); git('config', 'user.email', 'proof@localhost')
  writeFileSync(join(repo, 'README.md'), '# proof\n'); git('add', '.'); git('commit', '-qm', 'base')
  const added = mercury('host', 'add', 'proof', '--ssh', '127.0.0.1', '--port', port, '--user', 'ci', '--key', key, '--os', 'linux')
  if (added.status !== 0) throw new Error(`mercury host add failed: ${added.stdout}${added.stderr}`)
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' } }))

  const first = agent('Reply with the word Done.')
  const finished = await first.ended
  const model = rowsOf(finished, 'model').at(-1) as { calls?: number; spentUsd?: number } | undefined
  check('a cloud agent on the Linux box finishes, its model call made by this computer with the key', finished.code === 0 && rowsOf(finished, 'finished').some(row => row.reason === 'completed') && finished.stray.length === 0 && calls.length === 1 && calls[0]!.key === CANARY, { code: finished.code, calls: calls.length, stray: finished.stray, err: finished.err.slice(-600), rows: finished.rows.filter(row => row.type !== 'agent') })
  check('the relay\'s ledger reads what the runner\'s own session priced from the provider\'s usage', model?.calls === 1 && (model.spentUsd ?? 0) > 0 && Math.abs((model.spentUsd ?? 0) - outcomeCost(finished)) < 1e-9, { model, runnerPriced: outcomeCost(finished) })

  holding = true
  const second = agent('Reply with the word Done.')
  await until('the second agent\'s model call', () => held.length === 1)
  const live = canaryOnBox()
  const id = String(second.rows.find(row => typeof row.runner === 'string')?.runner)
  const down = mercury('cloud', 'down', id)
  const ended = await second.ended
  for (const call of held.splice(0)) call.release()
  await new Promise(settle => setTimeout(settle, 3000))
  const after = canaryOnBox()
  const leftovers = docker('exec', box, 'sh', '-c', 'ls -d /tmp/mercury-* 2>/dev/null; ps -eo user=,args= | grep "^ci " | grep -v "ps -eo"; true')
  check('no byte of the provider key is in a file, an environment or an argument on the box, while an agent runs or after', live === '' && after === '' && !JSON.stringify(first.rows).includes(CANARY) && !JSON.stringify(second.rows).includes(CANARY), { live, after })
  check('mercury cloud down from another process ends the agent with rows alone on its output, the relay starts no further call, and nothing of the runner is left on the box', down.status === 0 && ended.code !== 0 && rowsOf(ended, 'finished').some(row => row.reason === 'operator') && ended.stray.length === 0 && calls.length === 2 && leftovers === '', { down: down.stdout + down.stderr, code: ended.code, stray: ended.stray, calls: calls.length, leftovers, rows: ended.rows.filter(row => row.type !== 'agent') })
} finally {
  for (const call of held.splice(0)) call.release()
  provider.closeAllConnections()
  provider.close()
  if (started) spawnSync('docker', ['rm', '-f', box], { stdio: 'ignore' })
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ cloud key stays home: the provider key never reaches the runner, the ledger is the provider\'s usage, and down ends the agent' : `❌ cloud key stays home: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
