#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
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
const HINT = 'on the OpenRouter chat road the reasoning_details a reply carried go back, joined and in order, on the assistant message of the next request: read joinReasoningDetails, keepReasoningDetails and replayReasoningDetails in src/models/roads/openrouter/openrouterReasoningDetails.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `openrouter-reasoning-details-${process.pid}`)
const cwd = join(SCRATCH, 'work')
const config = join(SCRATCH, 'config')
for (const made of [cwd, config, join(SCRATCH, 'os-home'), join(SCRATCH, 'tmp')]) mkdirSync(made, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

type WireRow = { role?: string; content?: unknown; tool_calls?: unknown[]; reasoning_details?: unknown; tool_call_id?: string }
const MODEL = 'anthropic/claude-sonnet-4.6'
const CALL = 'call_read_notes'
const STREAMED = [
  [{ type: 'reasoning.text', text: 'The notes are ', format: 'anthropic-claude-v1', index: 0 }],
  [{ type: 'reasoning.text', text: 'in one file.', format: 'anthropic-claude-v1', index: 0 }],
  [{ type: 'reasoning.text', text: '', signature: 'signature-of-the-first-block', format: 'anthropic-claude-v1', index: 0 }],
  [{ type: 'reasoning.encrypted', data: 'b3BhcXVlLWJ5dGVz', id: 'reasoning-encrypted-1', format: 'anthropic-claude-v1', index: 1 }],
]
const WHOLE = [
  { type: 'reasoning.text', text: 'The notes are in one file.', signature: 'signature-of-the-first-block', format: 'anthropic-claude-v1', index: 0 },
  { type: 'reasoning.encrypted', data: 'b3BhcXVlLWJ5dGVz', id: 'reasoning-encrypted-1', format: 'anthropic-claude-v1', index: 1 },
]
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const chunk = (delta: unknown, finish: string | null = null): string => sse({ id: 'gen-1', object: 'chat.completion.chunk', created: 0, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })

seedFirstRun(config, [cwd])
writeFileSync(join(config, 'settings.json'), '{}')
writeFileSync(join(cwd, 'notes.txt'), 'one line of notes\n')
const asked: WireRow[][] = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0] ?? ''
    if (req.method !== 'POST' || !path.endsWith('/chat/completions')) {
      res.writeHead(path.endsWith('/models') ? 200 : 404, { 'content-type': 'application/json' })
      res.end(JSON.stringify(path.endsWith('/models') ? { data: [] } : {}))
      return
    }
    let rows: WireRow[] = []
    try {
      rows = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages?: WireRow[] }).messages ?? []
    } catch {
      rows = []
    }
    asked.push(rows)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (rows.some(row => row.role === 'tool' && row.tool_call_id === CALL)) {
      res.write(chunk({ role: 'assistant', content: 'the notes hold one line' }))
      res.write(chunk({}, 'stop'))
      res.end('data: [DONE]\n\n')
      return
    }
    for (const details of STREAMED) res.write(chunk({ role: 'assistant', reasoning_details: details }))
    res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: CALL, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(cwd, 'notes.txt') }) } }] }))
    res.write(chunk({}, 'tool_calls'))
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
  MERCURY_AUTO_COMPACT: '0',
  MERCURY_TOOL_DEFER: '0',
  BROWSER: '/usr/bin/true',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  OPENROUTER_API_KEY: 'proof-key-openrouter-not-real',
  MERCURY_OPENROUTER_API_BASE: `${base}/api/v1`,
}
const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
  const child = spawn(NODE, [DIST, 'run', '--model', `openrouter/${MODEL}`, '--mode', 'sovereign', '--format', 'rows', 'say what the notes hold'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', piece => { stdout += String(piece) })
  child.stderr.on('data', piece => { stderr += String(piece) })
  const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
  child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
})
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

const continuation = asked.find(rows => rows.some(row => row.role === 'tool' && row.tool_call_id === CALL)) ?? []
const replied = continuation.find(row => row.role === 'assistant' && Array.isArray(row.tool_calls))
check('the run reads the file and ends completed on the chat road', ran.exit === 0 && ran.stdout.includes('the notes hold one line') && asked.length === 2, `exit ${ran.exit}, ${asked.length} chat requests; ${ran.stderr.slice(-400)}`)
check('the continuation carries the assistant message with its tool call', replied !== undefined, JSON.stringify(continuation.map(row => row.role)))
check('that message carries the reasoning_details it was given, joined from the stream and in their order', isDeepStrictEqual(replied?.reasoning_details, WHOLE), `sent: ${JSON.stringify(replied?.reasoning_details)}`)
check('no other row of the continuation carries any', continuation.filter(row => row.reasoning_details !== undefined).length <= 1)

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
