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
const HINT = 'a saved DeepSeek name that DeepSeek has discontinued runs as the model DeepSeek routes it to: read DEEPSEEK_RETIRED_ALIASES in src/models/facts/pins/deepseekPins.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `deepseek-retired-names-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const SERVED = ['deepseek-v4-pro', 'deepseek-flash']
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const sent: string[] = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: SERVED.map(id => ({ id, object: 'model', owned_by: 'deepseek' })) }))
      return
    }
    let model = ''
    try {
      model = String((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: unknown }).model ?? '')
    } catch {
      model = ''
    }
    sent.push(model)
    if (!SERVED.includes(model)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Model Not Exist', type: 'invalid_request_error', param: null, code: 'invalid_request_error' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'fixture', model, choices: [{ index: 0, delta: { role: 'assistant', content: `${model} answers` }, finish_reason: null }] }))
    res.write(sse({ id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }))
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function run(model: string): Promise<{ exit: number | null; session: string; answer: string; sent: string[]; stderr: string }> {
  const dir = join(SCRATCH, model)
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
    DEEPSEEK_API_KEY: 'proof-key-deepseek-not-real',
    MERCURY_DEEPSEEK_API_BASE: base,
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
  return { exit: ran.exit, session: String(rows.find(row => row.type === 'session')?.model ?? ''), answer: String(rows.find(row => row.type === 'outcome')?.answer ?? ''), sent: sent.slice(from), stderr: ran.stderr }
}

for (const name of ['deepseek-chat', 'deepseek-reasoner']) {
  const ran = await run(name)
  check(`a session saved on ${name} runs as deepseek-flash and is answered`, ran.exit === 0 && ran.session === 'deepseek-flash' && ran.answer === 'deepseek-flash answers', `exit ${ran.exit}, session ${ran.session}, answer ${JSON.stringify(ran.answer)}; ${ran.stderr.slice(-300)}`)
  check(`the discontinued name ${name} is not sent to DeepSeek`, ran.sent.length > 0 && ran.sent.every(model => model === 'deepseek-flash'), `sent: ${ran.sent.join(', ')}`)
}
const kept = await run('deepseek-v4-pro')
check('a name DeepSeek still serves is sent as it is', kept.exit === 0 && kept.sent.every(model => model === 'deepseek-v4-pro') && kept.answer === 'deepseek-v4-pro answers', `sent: ${kept.sent.join(', ')}`)
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
