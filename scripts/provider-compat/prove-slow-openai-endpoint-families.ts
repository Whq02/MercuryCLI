#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const REPO = resolve(join(import.meta.dir, '..', '..'))
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const DIST = resolve(argAfter('--dist') ?? join(REPO, 'dist', 'mercury.mjs'))
const KEEP = process.argv.includes('--keep')
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : 'node'
const HINT = 'a row of OpenAI\'s model list whose id belongs to another endpoint (image generation, embeddings, realtime voice, audio, transcription, moderation) is not a session\'s model: read gptOtherEndpointOf in src/models/facts/pins/gptPins.ts and evaluateGptCandidate in src/models/roads/openai/openaiCatalogue.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${HINT}${detail ? ` | ${detail.slice(0, 900)}` : ''}` : ''}`)
}
if (!existsSync(DIST)) {
  console.log(`no bundle at ${DIST}`)
  process.exit(1)
}
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `openai-endpoint-families-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const OTHERS: Array<[string, string]> = [
  ['gpt-image-2.5-flare', 'image generation'],
  ['text-embedding-3-large', 'embeddings'],
  ['gpt-realtime-2.1', 'realtime voice'],
  ['gpt-live-1.1', 'realtime voice'],
  ['gpt-audio-1.5', 'audio'],
  ['gpt-transcribe', 'transcription'],
  ['omni-moderation-latest', 'moderation'],
]
const TEXT = ['gpt-5.6-sol', 'gpt-9-unheard']
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const sent: string[] = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [...TEXT, ...OTHERS.map(([id]) => id)].map(id => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'openai' })) }))
      return
    }
    if (req.method === 'POST' && url.endsWith('/responses')) {
      let model = ''
      try {
        model = String((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: unknown }).model ?? '')
      } catch {
        model = ''
      }
      sent.push(model)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end([
        sse({ type: 'response.created', response: { id: `resp_${sent.length}` } }),
        sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${model} answers` }] } }),
        sse({ type: 'response.completed', response: { id: `resp_${sent.length}`, usage: { input_tokens: 12, output_tokens: 6 } } }),
      ].join(''))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function run(model: string): Promise<{ exit: number | null; answer: string; said: string; sent: string[] }> {
  const dir = join(SCRATCH, model.replace(/[^a-z0-9]/gi, '_'))
  const cwd = join(dir, 'work')
  const config = join(dir, 'config')
  for (const made of [cwd, config, join(dir, 'os-home'), join(dir, 'tmp')]) mkdirSync(made, { recursive: true })
  seedFirstRun(config, [cwd])
  writeFileSync(join(config, 'settings.json'), '{}')
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(dir, 'os-home'),
    TMPDIR: join(dir, 'tmp'),
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    MERCURY_CONFIG_DIR: config,
    MERCURY_DAEMON_DIR: join(dir, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(dir, 'health'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    BROWSER: '/usr/bin/true',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    OPENAI_API_KEY: 'proof-key-openai-not-real',
    MERCURY_OPENAI_API_BASE: `${base}/v1`,
    MERCURY_OPENAI_CHATGPT_BASE: 'http://127.0.0.1:9',
    MERCURY_OPENAI_AUTH_BASE: 'http://127.0.0.1:9',
  }
  const from = sent.length
  const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', model, '--format', 'rows', 'say which model answers'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', piece => { stdout += String(piece) })
    child.stderr.on('data', piece => { stderr += String(piece) })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
  })
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })
  return { exit: ran.exit, answer: String(rows.find(row => row.type === 'outcome')?.answer ?? ''), said: `${ran.stdout}\n${ran.stderr}`, sent: sent.slice(from) }
}

for (const [id, endpoint] of OTHERS) {
  const ran = await run(id)
  check(`${id}, listed by the account, is refused as an OpenAI ${endpoint} model and nothing is sent for it`, ran.sent.length === 0 && ran.said.includes(`is an OpenAI ${endpoint} model`), `sent: ${ran.sent.join(', ') || 'nothing'}; said: ${ran.said.replace(/\s+/g, ' ').slice(-400)}`)
}
for (const id of TEXT) {
  const ran = await run(id)
  check(`${id}, a text id the account lists, is sent and answered`, ran.exit === 0 && ran.sent.includes(id) && ran.answer === `${id} answers`, `exit ${ran.exit}, sent: ${ran.sent.join(', ')}, answer ${JSON.stringify(ran.answer)}`)
}
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
