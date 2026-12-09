import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const RECORDING = join(import.meta.dir, 'claude-signin-road.json')
const SESSION = '44444444-4444-4444-8444-444444444444'
const RUNTIME_HEADERS = /^(host|connection|content-length|accept-encoding|accept-language|sec-fetch-mode):/i
const HINT = 'the road is isAnthropicSignInRoad() in src/models/roads/anthropic/signInRoad.ts; the marks are the session header in anthropicClientFactory.ts, the beta in getAllModelBetas/getMergedBetas (src/models/facts/capabilities.ts) and the line in getAttributionHeader (src/models/roads/attributionHeader.ts)'

type Seen = { method: string; url: string; headers: string[]; body: string }
type Road = 'signin' | 'api-key' | 'auth-token' | 'key-command' | 'relay'

function builtCli(): string {
  const pinned = process.env.MERCURY_PROOF_DIST
  if (pinned !== undefined) return pinned
  const dist = join(ROOT, 'dist', 'mercury.mjs')
  const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'src', 'build.ts'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const stamped = existsSync(join(ROOT, 'dist', '.build-tree')) ? readFileSync(join(ROOT, 'dist', '.build-tree'), 'utf8').trim() : ''
  if (!existsSync(dist) || stamped !== tree || dirty !== '') {
    console.log(`❌ key-road marks: ${dist} is not a build of this tree: run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
    process.exit(1)
  }
  return dist
}

async function drive(cli: string, road: Road): Promise<{ seen: Seen[]; code: number | null; out: string; err: string }> {
  const seen: Seen[] = []
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'key-road-home-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'key-road-cwd-')))
  const steady = (text: string): string => text
    .replaceAll(home, '<home>')
    .replaceAll(cwd, '<cwd>')
    .replaceAll(cwd.replace(/[^A-Za-z0-9]/g, '-'), '<cwd as a project name>')
    .replace(/Today's date is \d{4}-\d{2}-\d{2}\./g, "Today's date is <date>.")
    .replace(/(- (?:Platform|Shell|OS Version): )[^\\"]*/g, '$1<host>')
  const sse = (events: Array<[string, unknown]>): string => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  const standIn = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const headers: string[] = []
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const header = `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`
        if (!RUNTIME_HEADERS.test(header)) headers.push(steady(header).replace(/^(user-agent: mercury\/)\S+/i, '$1<version>'))
      }
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers, body: steady(body) })
      if (!(req.url ?? '').includes('/v1/messages')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      const asked = JSON.parse(body || '{}') as { stream?: boolean; model?: string }
      const usage = { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      const message = { id: 'msg_marks', type: 'message', role: 'assistant', model: asked.model ?? 'claude', content: [], stop_reason: null, stop_sequence: null, usage }
      if (asked.stream !== true) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([
        ['message_start', { type: 'message_start', message }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
        ['message_stop', { type: 'message_stop' }],
      ]))
    })
  })
  await new Promise<void>(done => standIn.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${(standIn.address() as { port: number }).port}`
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    TMPDIR: tmpdir(),
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_ANTHROPIC_OAUTH_BASE: base,
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    BROWSER: '/usr/bin/true',
    ANTHROPIC_BASE_URL: road === 'relay' ? `${base}/relay` : base,
  }
  if (road === 'signin') {
    writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-subscriber', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' } }))
  } else if (road === 'api-key' || road === 'relay') env.ANTHROPIC_API_KEY = 'marks-key'
  else if (road === 'auth-token') env.ANTHROPIC_AUTH_TOKEN = 'marks-token'
  else {
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ credentials: { keyCommand: 'echo marks-command-key' } }))
  }
  const child = spawn(nodeBinPath(), [cli, 'run', '--session-id', SESSION, '--model', 'claude-opus-4-8', '-'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  child.stdin.end('Say OK.\n')
  const code = await new Promise<number | null>(done => child.on('close', done))
  standIn.closeAllConnections()
  await new Promise<void>(done => standIn.close(() => done()))
  removeScratch(home)
  removeScratch(cwd)
  return { seen, code, out, err }
}

const marksIn = (seen: Seen[]): string[] => seen.flatMap(row => [
  ...row.headers.filter(header => /^x-claude-code-session-id:/i.test(header)).map(() => `${row.url}: session header`),
  ...row.headers.filter(header => /^anthropic-beta:/i.test(header) && header.includes('claude-code-20250219')).map(() => `${row.url}: beta`),
  ...(row.body.includes('x-anthropic-billing-header') ? [`${row.url}: billing line`] : []),
])

let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)} — ${HINT}`}`)
}

const cli = builtCli()
const signIn = await drive(cli, 'signin')
const recordings = existsSync(RECORDING) ? JSON.parse(readFileSync(RECORDING, 'utf8')) as Record<string, Seen[]> : {}
if (process.argv.includes('--write')) {
  writeFileSync(RECORDING, JSON.stringify({ ...recordings, [process.platform]: signIn.seen }, null, 1) + '\n')
  console.log(`wrote the ${process.platform} sign-in road recording to ${RECORDING}`)
  process.exit(signIn.code === 0 ? 0 : 1)
}

check('the Claude sign-in road answers through the built CLI', signIn.code === 0 && signIn.out.trim() === 'OK' && signIn.seen.some(row => row.url.startsWith('/v1/messages')), { code: signIn.code, out: signIn.out.slice(-200), err: signIn.err.slice(-400) })
check('the sign-in road carries all three marks on its turn', marksIn(signIn.seen).length === 3, marksIn(signIn.seen))
const kept = recordings[process.platform]
const apartFromRoster = (row: Seen): string => {
  if (!row.body.startsWith('{')) return JSON.stringify(row)
  const { tools: _tools, ...body } = JSON.parse(row.body) as { tools?: unknown; messages?: Array<{ content?: unknown }> }
  const messages = body.messages?.map(message => Array.isArray(message.content) ? { ...message, content: (message.content as Array<{ text?: unknown }>).filter(block => !(typeof block.text === 'string' && block.text.startsWith('<system-reminder>\nDeferred tools:'))) } : message)
  return JSON.stringify({ ...row, body: JSON.stringify(messages === undefined ? body : { ...body, messages }) })
}
if (kept === undefined) console.log(`  [NOTE] no ${process.platform} recording in ${RECORDING}; the byte-for-byte check runs where one was recorded (${Object.keys(recordings).join(', ') || 'none'})`)
else {
  const differs = signIn.seen.flatMap((row, at) => kept[at] !== undefined && apartFromRoster(row) === apartFromRoster(kept[at]) ? [] : [`request ${at + 1} (${row.method} ${row.url})`])
  check('the sign-in road sends every request as recorded on the dev tip, product headers in their order, all but its tool list and the deferred-tools reminder', signIn.seen.length === kept.length && differs.length === 0, { requests: signIn.seen.length, recorded: kept.length, differs })
}

for (const road of ['api-key', 'auth-token', 'key-command', 'relay'] as const) {
  const keyRoad = await drive(cli, road)
  const turns = keyRoad.seen.filter(row => row.url.includes('/v1/messages'))
  const systems = turns.map(row => (JSON.parse(row.body) as { system?: Array<{ text?: string }> }).system ?? [])
  check(`${road}: the turn goes out and is answered`, keyRoad.code === 0 && keyRoad.out.trim() === 'OK' && turns.length > 0, { code: keyRoad.code, out: keyRoad.out.slice(-200), err: keyRoad.err.slice(-400) })
  check(`${road}: no request carries the session header, the claude-code beta or the billing line`, marksIn(keyRoad.seen).length === 0, marksIn(keyRoad.seen))
  check(`${road}: the system has no empty block where the line was`, systems.every(system => system.length > 0 && system.every(block => (block.text ?? '') !== '')), systems.map(system => system.map(block => (block.text ?? '').slice(0, 40))))
}

console.log('\n' + '='.repeat(76))
if (failures > 0) {
  console.log(`❌ key-road marks: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ key-road marks: the sign-in road is as recorded on the dev tip but for its tool list and roster; the four key roads carry none of the three marks')
