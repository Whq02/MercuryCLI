#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
const QUESTION = 'May I delete the lock file now?'
const ARRIVED = 'Delete the lock file'
const REST = ' only after the migration has passed.'
const ASK_ID = 'toolu_ask_advisor'
const SEARCH_ID = 'toolu_load_advisor'
const HINT = 'a settled model call that ends in an API error is that error, whatever text came before it: read settleAssistantTurn in src/models/roads/callModelRouter.ts and liveAdvisorCall in src/models/advisor/advisorCall.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `advisor-cut-answer-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

type World = 'cut' | 'whole'
type Told = { type?: string; tool_use_id?: string; content?: unknown }
type Asked = { tools?: Array<{ name?: string }>; messages?: Array<{ content?: unknown }>; stream?: boolean }

const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const event = (type: string, body: unknown): string => `event: ${type}\n${sse(body)}`

function agentReply(res: ServerResponse, seq: number, block: { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown }): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(event('message_start', { type: 'message_start', message: { id: `msg_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
  if (block.type === 'text') {
    res.write(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    res.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } }))
  } else {
    res.write(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }))
    res.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }))
  }
  res.write(event('content_block_stop', { type: 'content_block_stop', index: 0 }))
  res.write(event('message_delta', { type: 'message_delta', delta: { stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { input_tokens: 8, output_tokens: 4 } }))
  res.end(event('message_stop', { type: 'message_stop' }))
}

function advisorReply(res: ServerResponse, world: World): void {
  const chunk = (delta: unknown, finish: string | null, usage?: unknown): string => sse({ id: 'chat_advisor', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(chunk({ role: 'assistant', content: ARRIVED }, null), () => {
    if (world === 'cut') {
      res.destroy()
      return
    }
    res.write(chunk({ content: REST }, null))
    res.write(chunk({}, 'stop', { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }))
    res.end('data: [DONE]\n\n')
  })
}

async function drive(world: World): Promise<{ exit: number | null; rows: Array<Record<string, unknown>>; advisorAsks: number; told: string; stderr: string }> {
  const dir = join(SCRATCH, world)
  const cwd = join(dir, 'work')
  const config = join(dir, 'config')
  for (const made of [cwd, config, join(dir, 'os-home'), join(dir, 'tmp')]) mkdirSync(made, { recursive: true })
  seedFirstRun(config, [cwd])
  const stored = join(config, '.mercury.json')
  writeFileSync(stored, JSON.stringify({ ...JSON.parse(readFileSync(stored, 'utf8')), advisor: { enabled: true } }))
  writeFileSync(join(config, 'settings.json'), '{}')
  let seq = 0
  let advisorAsks = 0
  let told = ''
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', piece => chunks.push(piece as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash', object: 'model' }] }))
        return
      }
      if (path.endsWith('/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ input_tokens: 10 }))
        return
      }
      if (path.endsWith('/chat/completions')) {
        advisorAsks++
        advisorReply(res, world)
        return
      }
      let asked: Asked = {}
      try {
        asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked
      } catch {
        asked = {}
      }
      const results = (asked.messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Told[]) : [])).filter(block => block.type === 'tool_result')
      const answer = results.find(block => block.tool_use_id === ASK_ID)
      if (answer !== undefined) {
        told = typeof answer.content === 'string' ? answer.content : JSON.stringify(answer.content)
        agentReply(res, ++seq, { type: 'text', text: 'done' })
        return
      }
      if (results.some(block => block.tool_use_id === SEARCH_ID)) {
        agentReply(res, ++seq, { type: 'tool_use', id: ASK_ID, name: 'AskAdvisor', input: { question: QUESTION } })
        return
      }
      if ((asked.tools ?? []).some(tool => tool.name === 'ToolSearch')) {
        agentReply(res, ++seq, { type: 'tool_use', id: SEARCH_ID, name: 'ToolSearch', input: { query: 'select:AskAdvisor' } })
        return
      }
      agentReply(res, ++seq, { type: 'text', text: 'ok' })
    })
  })
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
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
    MERCURY_AUTO_COMPACT: '0',
    BROWSER: '/usr/bin/true',
    ANTHROPIC_API_KEY: 'proof-key',
    ANTHROPIC_BASE_URL: base,
    DEEPSEEK_API_KEY: 'proof-key',
    MERCURY_DEEPSEEK_API_BASE: base,
    MERCURY_ADVISOR_MODEL: 'deepseek-flash',
  }
  const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', 'claude-sonnet-5', '--mode', 'sovereign', '--format', 'rows', '--advise', 'ask the advisor before you go on'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', piece => { stdout += String(piece) })
    child.stderr.on('data', piece => { stderr += String(piece) })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
  })
  await new Promise<void>(closed => server.close(() => closed()))
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })
  return { exit: ran.exit, rows, advisorAsks, told, stderr: ran.stderr }
}

const shown = (rows: Array<Record<string, unknown>>): string => String(rows.find(row => row.type === 'tool_result' && row.call_id === ASK_ID)?.output ?? '')
const ended = (rows: Array<Record<string, unknown>>): string => String(rows.find(row => row.type === 'outcome')?.status ?? '')

console.log('\nthe advisor\'s provider drops the stream after part of the answer')
const cut = await drive('cut')
check('the run ends completed', cut.exit === 0 && ended(cut.rows) === 'completed', `exit ${cut.exit}, outcome ${ended(cut.rows)}; ${cut.stderr.slice(-400)}`)
check('the advisor was asked once', cut.advisorAsks === 1, `asked ${cut.advisorAsks} times`)
check('the agent is told the advisor did not answer, with the provider\'s failure as the reason', cut.told.startsWith('The advisor did not answer: ') && /stream fault after partial content/.test(cut.told), `the agent was told: ${JSON.stringify(cut.told)}`)
check('the part that arrived is not handed to the agent as advice', !cut.told.includes(ARRIVED), `the agent was told: ${JSON.stringify(cut.told)}`)
check('the AskAdvisor row a program reads says the same', shown(cut.rows) === cut.told && cut.told !== '', `the row reads: ${JSON.stringify(shown(cut.rows))}`)

console.log('\nthe advisor\'s provider finishes the answer')
const whole = await drive('whole')
check('the run ends completed', whole.exit === 0 && ended(whole.rows) === 'completed', `exit ${whole.exit}, outcome ${ended(whole.rows)}; ${whole.stderr.slice(-400)}`)
check('the whole answer reaches the agent as the advisor\'s reply', whole.told === `${ARRIVED}${REST}` && shown(whole.rows) === whole.told, `the agent was told: ${JSON.stringify(whole.told)}`)

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; worlds kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
