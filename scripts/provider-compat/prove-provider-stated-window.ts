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
const HINT = 'a length limit a provider states in its refusal is the window for that model and credential until Mercury restarts, and the person is told once: read withinStatedWindow in src/models/roads/callModelRouter.ts, src/models/roads/providerStatedWindow.ts and resolveContextWindow in src/models/facts/capabilities.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `provider-stated-window-${process.pid}`)
const cwd = join(SCRATCH, 'work')
const config = join(SCRATCH, 'config')
for (const made of [cwd, config, join(SCRATCH, 'os-home'), join(SCRATCH, 'tmp')]) mkdirSync(made, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const MODEL = 'qwen-3.8-27b'
const SERVED = 65_536
const FILES = 8
const DONE = 'every file was read'
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
seedFirstRun(config, [cwd])
writeFileSync(join(config, 'settings.json'), '{}')
for (let file = 1; file <= FILES; file++) writeFileSync(join(cwd, `part${file}.txt`), Array.from({ length: 1100 }, (_, line) => `part ${file} line ${line} holds a few plain words for the count`).join('\n'))

const served: Array<{ tokens: number; refused: boolean; tools: boolean }> = []
let asked = 0
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model', created: 0, owned_by: 'Cerebras' }] }))
      return
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    const tokens = Math.ceil(raw.length / 4)
    let body: { tools?: unknown[]; model?: string } = {}
    try {
      body = JSON.parse(raw) as { tools?: unknown[]; model?: string }
    } catch {
      body = {}
    }
    const tools = Array.isArray(body.tools) && body.tools.length > 0
    const refused = tokens > SERVED
    served.push({ tokens, refused, tools })
    if (refused) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: `This model's maximum context length is ${SERVED} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`, type: 'invalid_request_error', param: 'messages', code: 'context_length_exceeded' }))
      return
    }
    const chunk = (delta: unknown, finish: string | null): string => sse({ id: 'chat', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish === null ? {} : { usage: { prompt_tokens: tokens, completion_tokens: 8, total_tokens: tokens + 8 } }) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (tools && asked < FILES) {
      asked++
      res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_part_${asked}_${served.length}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(cwd, `part${asked}.txt`) }) } }] }, null))
      res.write(chunk({}, 'tool_calls'))
    } else {
      res.write(chunk({ role: 'assistant', content: tools ? DONE : 'The files read so far hold plain numbered lines; the rest are still to read.' }, null))
      res.write(chunk({}, 'stop'))
    }
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: join(SCRATCH, 'os-home'),
  TMPDIR: join(SCRATCH, 'tmp'),
  LANG: 'en_US.UTF-8',
  TERM: 'xterm-256color',
  MERCURY_CONFIG_DIR: config,
  MERCURY_DAEMON_DIR: join(SCRATCH, 'daemon'),
  MERCURY_HEALTH_STATE_DIR: join(SCRATCH, 'health'),
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_BOOT_PREFLIGHT: '0',
  MERCURY_TURN_RECEIPT: '0',
  MERCURY_VERIFY_EVIDENCE: '0',
  BROWSER: '/usr/bin/true',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  CEREBRAS_API_KEY: 'proof-key-cerebras-not-real',
  MERCURY_CEREBRAS_API_BASE: `${base}/v1`,
}
const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
  const child = spawn(NODE, [DIST, 'run', '--model', `cerebras/${MODEL}`, '--mode', 'sovereign', '--format', 'rows', 'read every part file, one at a time, then say so'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', piece => { stdout += String(piece) })
  child.stderr.on('data', piece => { stderr += String(piece) })
  const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 240_000)
  child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
})
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
  try {
    return [JSON.parse(line) as Record<string, unknown>]
  } catch {
    return []
  }
})
const outcome = rows.find(row => row.type === 'outcome')
const notices = rows.filter(row => row.type === 'notice').map(row => String(row.text ?? ''))
const told = notices.filter(text => text.includes('stated a limit of 65,536 tokens'))
const refusals = served.filter(row => row.refused).length
const shape = served.map(row => `${row.refused ? 'refused' : 'served'} ${row.tokens}`).join(', ')
check('the run reads every file and ends completed', ran.exit === 0 && outcome?.status === 'completed' && outcome.answer === DONE && asked === FILES, `exit ${ran.exit}, outcome ${JSON.stringify(outcome?.status)} ${JSON.stringify(outcome?.answer)}, ${asked} of ${FILES} files asked; ${ran.stderr.slice(-300)}`)
check('the provider refuses for length once, and the turn that met it goes on', refusals === 1, `${refusals} refusals: ${shape}`)
check('after that refusal no request is sent above the limit it stated', served.slice(served.findIndex(row => row.refused) + 1).every(row => row.tokens <= SERVED), shape)
check('the person is told once what limit is in force and why', told.length === 1 && told[0]!.includes('where 131,072 was assumed'), JSON.stringify(notices).slice(0, 600))

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
