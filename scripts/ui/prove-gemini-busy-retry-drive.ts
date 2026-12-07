#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn } from '../providers/gemini-ai-plan/seed.ts'

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const ROOT = resolve(import.meta.dir, '../..')
const DIST = resolve(arg('--dist') ?? join(ROOT, 'dist/mercury.mjs'))
const FRAMES = arg('--frames')
const SIZES_ARG = arg('--sizes')
const SIZES = (SIZES_ARG ?? '120x40,80x21').split(',').map(size => size.split('x').map(Number) as [number, number])
const WORLDS = (arg('--worlds') ?? 'spent,recover,stop').split(',')
const ROADS = (arg('--roads') ?? 'gemini,ai-plan').split(',')
if (!existsSync(DIST)) {
  console.error(`✗ ${DIST} missing — run \`bun run build.ts\` first, or name a bundle with --dist`)
  process.exit(1)
}
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : join('bin', 'node'))
const node = existsSync(vendoredNode) ? vendoredNode : 'node'

const WORLD_ROOT = existsSync('/private/tmp/mw') ? '/private/tmp/mw' : realpathSync(tmpdir())
mkdirSync(WORLD_ROOT, { recursive: true })
const SCRATCH = realpathSync(mkdtempSync(join(WORLD_ROOT, 'gemini-busy-')))
const work = join(SCRATCH, 'work')
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'README.md'), '# busy retry fixture\n')
process.env.MERCURY_CONFIG_DIR = join(SCRATCH, 'import-home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
delete process.env.NODE_ENV
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_OAUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'HF_TOKEN', 'DEEPSEEK_API_KEY', 'MERCURY_MODEL', 'MERCURY_BUSY_RETRY_SCALE']) {
  delete process.env[k]
}
const { recordSignIn } = await import('../../src/models/sign-in/account-ledger/signInLedger.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = '', fixHint = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond && fixHint ? ` — fix: ${fixHint}` : ''}`)
}
if (FRAMES !== undefined) mkdirSync(FRAMES, { recursive: true })

const GEMINI_MODEL = 'gemini-3.5-flash'
const WARM_PROMPT = 'warm up'
const WARM_ANSWER = 'ROAD-WARM-ANSWER'
const PROMPT = 'say the word'
const ANSWER = 'ROAD-BUSY-ANSWER'
const ACCESS = 'ya29.fixture-secret-access-busy'
const REFRESH = '1//fixture-secret-refresh-busy'
type Seen = { n: number; atMs: number; status: number }
const requests: Seen[] = []
let refusalsBeforeAnswer = Infinity
let worldRequests = 0
const SLOW_ANSWER_MS = 1500
const AI_PLAN_MODEL = 'gemini-4-neon'
const AI_PLAN_PROMPT = 'read the readme with the tool'
const AI_PLAN_REPLY = 'AI-PLAN-REPLY'
const AI_PLAN_ACCESS = 'ya29.fixture-secret-access-ai-plan'
const AI_PLAN_SIGNATURE = 'fixture-ai-plan-thought-signature'
const AI_PLAN_RELEASE = /^\d+\.\d+\.\d+/.exec(String((JSON.parse(readFileSync(join(dirname(DIST), 'manifest.json'), 'utf8')) as { version?: unknown }).version))?.[0]
type PlanSeen = { headers: IncomingMessage['headers']; body: { model?: string; store?: boolean; input?: Array<Record<string, unknown>> } }
const planSeen: PlanSeen[] = []
const planFrame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
type Road = {
  name: string
  provider: string
  model: string
  tag: string
  status: number
  code: string
  busyWords: string
  busyFragment: string
  env: (base: string) => Record<string, string>
  list: (url: string) => unknown | undefined
  modelRoad: (url: string) => boolean
  refuse: (res: ServerResponse) => void
  answer: (res: ServerResponse, text: string) => void
}
const roads: Road[] = [
  {
    name: 'gemini',
    provider: 'Gemini',
    model: GEMINI_MODEL,
    tag: '[compat:gemini]',
    status: 503,
    code: 'api-UNAVAILABLE',
    busyWords: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
    busyFragment: 'high demand',
    env: base => ({ MERCURY_GEMINI_API_BASE: `${base}/v1beta`, MERCURY_GEMINI_OAUTH_AUTH_BASE: `${base}/google/authorize`, MERCURY_GEMINI_OAUTH_TOKEN_BASE: `${base}/google/token` }),
    list: url => (url === '/v1beta/models' ? { models: [{ name: `models/${GEMINI_MODEL}`, displayName: 'Gemini fixture', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 100000, outputTokenLimit: 8192 }] } : undefined),
    modelRoad: url => url === `/v1beta/models/${GEMINI_MODEL}:streamGenerateContent`,
    refuse: res => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 503, message: roads[0]!.busyWords, status: 'UNAVAILABLE' } }))
    },
    answer: (res, text) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] } }] }))
      res.end(sse({ candidates: [{ index: 0, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 9, totalTokenCount: 30 } }))
    },
  },
  {
    name: 'openai',
    provider: 'OpenAI',
    model: 'gpt-5.6-sol',
    tag: '[openai]',
    status: 503,
    code: 'openai-server_error',
    busyWords: 'The requested model is temporarily overloaded.',
    busyFragment: 'temporarily overloaded',
    env: base => ({ OPENAI_API_KEY: 'fixture-openai-key', MERCURY_OPENAI_API_BASE: `${base}/openai/v1` }),
    list: url => (url === '/openai/v1/models' ? { data: [{ id: 'gpt-5.6-sol', supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true }] } : undefined),
    modelRoad: url => url === '/openai/v1/responses',
    refuse: res => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'server_error', message: roads[1]!.busyWords } }))
    },
    answer: (res, text) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(sse({ type: 'response.created', response: { id: 'resp_fixture' } }))
      res.write(sse({ type: 'response.output_text.delta', delta: text }))
      res.write(sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }))
      res.end(sse({ type: 'response.completed', response: { id: 'resp_fixture', usage: { input_tokens: 12, output_tokens: 8, input_tokens_details: { cached_tokens: 0 } } } }))
    },
  },
  {
    name: 'deepseek',
    provider: 'DeepSeek',
    model: 'deepseek-chat',
    tag: '[compat:deepseek]',
    status: 503,
    code: 'http-503',
    busyWords: 'The server is overloaded due to high traffic. Please retry your request after a brief wait.',
    busyFragment: 'overloaded due to high traffic',
    env: base => ({ DEEPSEEK_API_KEY: 'fixture-deepseek-key', MERCURY_DEEPSEEK_API_BASE: `${base}/deepseek` }),
    list: url => (url === '/deepseek/models' ? { object: 'list', data: [{ id: 'deepseek-chat', object: 'model', owned_by: 'deepseek' }] } : undefined),
    modelRoad: url => url === '/deepseek/chat/completions',
    refuse: res => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: roads[2]!.busyWords } }))
    },
    answer: (res, text) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(sse({ choices: [{ delta: { role: 'assistant' } }] }))
      res.write(sse({ choices: [{ delta: { content: text } }] }))
      res.write(sse({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 8 } }))
      res.end('data: [DONE]\n\n')
    },
  },
]
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c as Buffer))
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'POST' && url === '/v1beta/interactions:createPerUserQuota') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as PlanSeen['body']
      planSeen.push({ headers: req.headers, body })
      const result = body.input?.find(step => step.type === 'function_result')
      const frames = result === undefined
        ? [
            { event_type: 'interaction.created', interaction: { id: 'v1_ai_plan_call', status: 'in_progress' } },
            { event_type: 'step.start', index: 0, step: { type: 'thought' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: AI_PLAN_SIGNATURE } },
            { event_type: 'step.stop', index: 0 },
            { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'call-ai-plan-read', name: 'Read', arguments: {} } },
            { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: JSON.stringify({ file_path: join(work, 'README.md') }) } },
            { event_type: 'step.stop', index: 1 },
            { event_type: 'interaction.completed', interaction: { id: 'v1_ai_plan_call', status: 'requires_action', usage: { total_input_tokens: 40, total_output_tokens: 9, total_thought_tokens: 5, total_cached_tokens: 0 } } },
          ]
        : [
            { event_type: 'interaction.created', interaction: { id: 'v1_ai_plan_reply', status: 'in_progress' } },
            { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: `${AI_PLAN_REPLY}: the readme names a busy retry fixture` } },
            { event_type: 'step.stop', index: 0 },
            { event_type: 'interaction.completed', interaction: { id: 'v1_ai_plan_reply', status: 'completed', usage: { total_input_tokens: 60, total_output_tokens: 12, total_thought_tokens: 0, total_cached_tokens: 0 } } },
          ]
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`${frames.map(planFrame).join('')}event: done\ndata: [DONE]\n\n`)
      return
    }
    if (req.method === 'POST' && url === '/google/token') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ access_token: ACCESS, expires_in: 3600 }))
      return
    }
    for (const road of roads) {
      const listed = req.method === 'GET' ? road.list(url) : undefined
      if (listed !== undefined) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(listed))
        return
      }
      if (req.method === 'POST' && road.modelRoad(url)) {
        const n = requests.length + 1
        const nthInWorld = ++worldRequests
        const warm = nthInWorld === 1
        const refused = !warm && nthInWorld - 1 <= refusalsBeforeAnswer
        requests.push({ n, atMs: Date.now(), status: refused ? road.status : 200 })
        const answer = (): void => (refused ? road.refuse(res) : road.answer(res, warm ? WARM_ANSWER : ANSWER))
        if (nthInWorld > 2) setTimeout(answer, SLOW_ANSWER_MS)
        else answer()
        return
      }
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
const port = await new Promise<number>(resolveRun => {
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    resolveRun(typeof address === 'object' && address !== null ? address.port : 0)
  })
})
const base = `http://127.0.0.1:${port}`

function seedHome(name: string, road: Road): string {
  const home = join(SCRATCH, name)
  mkdirSync(home, { recursive: true })
  seedFirstRun(home, [work])
  writeFileSync(join(home, 'settings.json'), '{}\n')
  if (road.name === 'gemini') {
    const authFile = join(home, '.gemini-auth.json')
    writeFileSync(
      authFile,
      JSON.stringify({
        version: 1,
        preferredSource: 'oauth',
        client: { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' },
        tokens: {
          accessToken: ACCESS,
          refreshToken: REFRESH,
          accessTokenExpiresAtMs: Date.now() + 3600000,
          scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever',
        },
      }, null, 2) + '\n',
      { mode: 0o600 },
    )
    chmodSync(authFile, 0o600)
    recordSignIn('gemini', 'oauth', { home })
  }
  return home
}

function childEnv(home: string, scale: string, road: Road): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HOME: join(home, 'proof-home'),
    MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_UPDATE_NOTICE: '0',
    MERCURY_OPERATOR: 'sam',
    DEBUG: '1',
    MERCURY_MODEL: road.model,
    MERCURY_BUSY_RETRY_SCALE: scale,
    MERCURY_GEMINI_API_BASE: 'http://127.0.0.1:9/gemini',
    MERCURY_GEMINI_OAUTH_AUTH_BASE: 'http://127.0.0.1:9/google/authorize',
    MERCURY_GEMINI_OAUTH_TOKEN_BASE: 'http://127.0.0.1:9/google/token',
    MERCURY_OPENAI_API_BASE: 'http://127.0.0.1:9/openai',
    MERCURY_OPENAI_AUTH_BASE: 'http://127.0.0.1:9',
    MERCURY_OPENAI_CHATGPT_BASE: 'http://127.0.0.1:9/chatgpt',
    MERCURY_DEEPSEEK_API_BASE: 'http://127.0.0.1:9/deepseek',
    MERCURY_ANTHROPIC_OAUTH_BASE: 'http://127.0.0.1:1',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    OPENROUTER_API_KEY: '',
    DEEPSEEK_API_KEY: '',
    BROWSER: '/usr/bin/true',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    COLORTERM: 'truecolor',
    ...road.env(base),
  }
  delete env.NODE_ENV
  delete env.ANTHROPIC_AUTH_TOKEN
  return env
}

type Send = Record<string, unknown>
type Cell = { c?: string }
type Grid = Cell[][]
type Mark = { label: string; atMs: number; grid: Grid }
const gridText = (grid: Grid): string =>
  grid.map(row => row.map(c => (typeof c === 'object' && c !== null ? (c.c ?? ' ') : String(c))).join('').trimEnd()).join('\n')
async function capture(tag: string, home: string, scale: string, road: Road, cols: number, rows: number, sends: Send[], readyText: string): Promise<{ marks: Record<string, string>; markMs: Record<string, number>; final: string; sends: number; receipts: number; spawnedAtMs: number }> {
  const dir = join(SCRATCH, `capture-${tag}`)
  mkdirSync(dir, { recursive: true })
  const cfgPath = join(dir, 'cfg.json')
  const outPath = join(dir, 'grid.json')
  writeFileSync(cfgPath, JSON.stringify({ argv: [node, DIST], cwd: work, cols, rows, total: 600, sends, readyText: [readyText], stableTicks: 4, out: outPath }))
  const spawnedAtMs = Date.now()
  const refusal = await new Promise<string | null>((resolveRun, rejectRun) => {
    execFile(driver.python, [captureEngineEntry(driver, ROOT), cfgPath], { env: childEnv(home, scale, road), timeout: vshotBudgetMs(300_000) }, (error, _stdout, stderr) => {
      if (error && !existsSync(outPath)) rejectRun(new Error(`${String(error)}\n${stderr}`))
      else resolveRun(error ? String(stderr).split('\n').find(line => line.includes('[vshot]')) ?? String(error) : null)
    })
  })
  if (refusal !== null) console.log(`  (the capture ended refused: ${refusal.slice(0, 160)})`)
  const payload = JSON.parse(readFileSync(outPath, 'utf8')) as { grid: Grid; sendReceipts?: unknown[]; marks?: Mark[] }
  const marks: Record<string, string> = {}
  const markMs: Record<string, number> = {}
  for (const m of payload.marks ?? []) {
    marks[m.label] = gridText(m.grid)
    markMs[m.label] = m.atMs
  }
  const final = gridText(payload.grid)
  if (FRAMES !== undefined) {
    for (const [label, text] of Object.entries(marks)) writeFileSync(join(FRAMES, `${tag}-${label}.txt`), text + '\n')
    writeFileSync(join(FRAMES, `${tag}-final.txt`), final + '\n')
  }
  return { marks, markMs, final, sends: sends.length, receipts: Array.isArray(payload.sendReceipts) ? payload.sendReceipts.length : 0, spawnedAtMs }
}

const FACE: Send = { data: '\r', atTick: 999, awaitText: 'New Session', requireAwait: true, minTick: 8, awaitSettleTicks: 4, awaitStableTicks: 3 }
const linesWith = (frame: string, needle: string): string[] => frame.split('\n').filter(line => line.includes(needle)).map(line => line.trim())
const count = (frame: string, needle: string): number => frame.split(needle).length - 1
const retryLineOf = (frame: string): { seconds: number; attempt: number; of: number } | null => {
  const m = /Retrying in (\d+) seconds?… \(attempt (\d+)\/(\d+)\)/.exec(frame) ?? /Retrying now… \(attempt (\d+)\/(\d+)\)/.exec(frame)
  if (!m) return null
  return m.length === 4 ? { seconds: Number(m[1]), attempt: Number(m[2]), of: Number(m[3]) } : { seconds: 0, attempt: Number(m[1]), of: Number(m[2]) }
}
const debugLinesOf = (home: string): string[] => {
  const debugDir = join(home, 'debug')
  return existsSync(debugDir) ? readdirSync(debugDir).filter(name => name.endsWith('.txt')).flatMap(name => readFileSync(join(debugDir, name), 'utf8').split('\n')) : []
}
async function retryDebugLines(home: string, isAttempt: (line: string) => boolean, expected: number): Promise<string[]> {
  const deadline = Date.now() + vshotBudgetMs(30_000)
  let lines = debugLinesOf(home)
  while (lines.filter(isAttempt).length < expected && Date.now() < deadline) {
    await new Promise(resolveWait => setTimeout(resolveWait, 50))
    lines = debugLinesOf(home)
  }
  return lines
}
const sizesFor = (road: Road): Array<[number, number]> => (SIZES_ARG !== undefined || road.name === 'gemini' ? SIZES : [SIZES[0]!])

console.log("a provider's 'try again later' refusal is retried quietly on a growing wait on every road; the retry line only past the quiet window, the red line only when the ladder is spent, one calm line naming the provider on a recovery, and the operator's stop ends a wait at once — the built cockpit in a PTY")
console.log(`  bundle ${DIST}\n  fixture ${base}\n  scratch ${SCRATCH}`)

try {
  for (const road of roads.filter(candidate => ROADS.includes(candidate.name))) {
    const RED_LINE = `API Error: ${road.provider} stream failed (${road.code})`
    const CALM_LINE = `${road.provider} was busy · answered after`
    for (const [cols, rows] of sizesFor(road)) {
      const cockpit = cols >= 100 && rows >= 26
      const settled = cockpit ? '← back' : '1 session on'
      const idle = cockpit ? 'ready · ' : '1 session on'
      const boot: Send[] = [
        FACE,
        { data: '', atTick: 999, awaitText: settled, requireAwait: true, minTick: 4, awaitSettleTicks: 4, awaitStableTicks: 3, mark: 'boot' },
        { data: `${WARM_PROMPT}\r`, atTick: 999, awaitText: settled, requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
        { data: '', atTick: 999, awaitText: WARM_ANSWER, requireAwait: true, minTick: 2, awaitSettleTicks: 6, awaitStableTicks: 4, mark: 'warm' },
        { data: `${PROMPT}\r`, atTick: 999, awaitText: idle, requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
      ]
      for (const world of WORLDS) {
        const tag = `${road.name}-${cols}x${rows}-${world}`
        const home = seedHome(`home-${tag}`, road)
        console.log(`\n── ${tag}${cockpit ? '' : ' (the compact layout)'}`)
        const before = requests.length
        worldRequests = 0
        let sends: Send[]
        let scale: string
        let readyText: string
        if (world === 'spent') {
          refusalsBeforeAnswer = Infinity
          scale = '0.25'
          readyText = 'API Error'
          sends = [
            ...boot,
            { data: '', afterPrevTicks: 8, mark: 'quiet' },
            { data: '', atTick: 999, awaitText: 'Retrying', requireAwait: true, minTick: 2, awaitSettleTicks: 1, mark: 'retry' },
            { data: '', atTick: 999, awaitText: 'API Error', requireAwait: true, minTick: 2, awaitSettleTicks: 6, awaitStableTicks: 3, mark: 'spent' },
          ]
        } else if (world === 'recover') {
          refusalsBeforeAnswer = 2
          scale = '0.25'
          readyText = ANSWER
          sends = [
            ...boot,
            { data: '', afterPrevTicks: 3, mark: 'quiet' },
            { data: '', atTick: 999, awaitText: ANSWER, requireAwait: true, minTick: 2, awaitSettleTicks: 8, awaitStableTicks: 4, mark: 'landed' },
            { data: '\x0f', atTick: 999, awaitText: ANSWER, requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
            { data: '', atTick: 999, awaitText: `HTTP ${road.status}`, requireAwait: true, minTick: 3, awaitSettleTicks: 6, awaitStableTicks: 3, mark: 'expanded' },
          ]
        } else {
          refusalsBeforeAnswer = Infinity
          scale = '8'
          readyText = 'nterrupted'
          sends = [
            ...boot,
            { data: '\x1b', atTick: 999, awaitText: PROMPT, requireAwait: true, minTick: 2, awaitSettleTicks: 20, mark: 'stopping' },
            { data: '', atTick: 999, awaitText: 'nterrupted', requireAwait: true, minTick: 2, awaitSettleTicks: 10, awaitStableTicks: 4, mark: 'stopped' },
          ]
        }
        let shot: Awaited<ReturnType<typeof capture>>
        try {
          shot = await capture(tag, home, scale, road, cols, rows, sends, readyText)
        } catch (err) {
          check(`${tag}: the capture ran`, false, err instanceof Error ? err.message.slice(0, 400) : String(err), 'the PTY capture driver failed or timed out; run the printed bundle by hand and check scripts/lib/captureDriver.ts and that dist/mercury.mjs is built')
          continue
        }
        const seenAll = requests.slice(before)
        console.log(`  requests: ${JSON.stringify(seenAll.map(r => ({ n: r.n - before, status: r.status, atMs: r.atMs - shot.spawnedAtMs })))}`)
        check(`${tag}: every send became due`, shot.receipts === shot.sends, `${shot.receipts}/${shot.sends}`, 'a scripted keystroke never fired; the awaitText of a send in this file was not painted in the PTY, see the frames kept with --frames')
        check(`${tag}: the warm-up turn answered at once and painted`, seenAll[0]?.status === 200 && (shot.marks.warm ?? '').includes(WARM_ANSWER), `${seenAll[0]?.status}`, 'the first model request must be answered 200 and its answer painted; this is a plain turn before any busy retry, see the road call in src/models/roads')
        const seen = seenAll.slice(1)
        const isAttempt = (line: string): boolean => line.includes(`${road.tag} busy refusal `) && / — retry \d+ of \d+ after /.test(line)
        const debugLines = await retryDebugLines(home, isAttempt, world === 'spent' ? 6 : world === 'recover' ? 2 : 0)
        const attemptLines = debugLines.filter(isAttempt)
        if (world === 'spent') {
          const quiet = shot.marks.quiet ?? ''
          const quietAt = shot.spawnedAtMs + (shot.markMs.quiet ?? 0)
          check(`${tag}: the fixture had refused at least once before the quiet frame`, seen.some(r => r.status === road.status && r.atMs <= quietAt), `first refusal ${seen[0] ? seen[0].atMs - shot.spawnedAtMs : 'none'} ms, quiet frame ${shot.markMs.quiet} ms after the spawn`, 'the first request should hit the fixture before the quiet frame; the busy ladder in src/models/roads/busyRetry.ts and src/engine/requests/withRetry.ts must refuse and retry on the provider 503')
          check(`${tag}: nothing is painted inside the quiet window (no retry line, no red line, no ${road.status} words)`, !quiet.includes('Retrying') && !quiet.includes('API Error') && !quiet.includes(String(road.status)) && !quiet.includes(road.busyFragment), linesWith(quiet, 'Retry').concat(linesWith(quiet, 'API Error'), linesWith(quiet, road.busyFragment)).join(' | '), 'a busy refusal inside the quiet window must paint nothing; see the quiet window in src/engine/requests/withRetry.ts (step.quiet) and the retry message in src/screen/messages/SystemAPIErrorMessage.tsx')
          const retry = shot.marks.retry ?? ''
          const line = retryLineOf(retry)
          check(`${tag}: past the quiet window the retry line carries true seconds and true counts`, line !== null && line.seconds >= 1 && line.of >= 2 && line.attempt >= 2 && line.attempt <= line.of, line === null ? linesWith(retry, 'Retry').join(' | ') || '(no retry line)' : JSON.stringify(line), 'the retry line must read Retrying in N seconds (attempt a/b) with real values; see src/screen/messages/SystemAPIErrorMessage.tsx and the ladder in src/models/roads/busyRetry.ts')
          check(`${tag}: the retry line stands beside the provider's own words`, retry.includes(road.busyFragment), linesWith(retry, 'Error').join(' | '), 'the retry line must be shown with the provider words; see src/screen/messages/SystemAPIErrorMessage.tsx')
          const spent = shot.marks.spent ?? ''
          check(`${tag}: the spent ladder ends the turn with the red line, once, naming ${road.provider}`, count(spent, 'API Error') === 1 && spent.includes(`${road.provider} stayed busy`) && spent.includes(road.code), linesWith(spent, 'API Error').join(' | ') || '(no red line)', 'once the ladder is spent the turn must end with one red API Error line naming the provider; the text is built in the call model of that road (src/models/roads, the stayed busy through line) and the ladder is in busyRetry.ts')
          check(`${tag}: the retry line is gone once the red line stands`, !spent.includes('Retrying'), linesWith(spent, 'Retrying').join(' | '), 'the retry line must be cleared when the red line is painted; see src/screen/messages/SystemAPIErrorMessage.tsx')
          check(`${tag}: seven requests reached the fixture, every one refused`, seen.length === 7 && seen.every(r => r.status === road.status), `${seen.length} requests`, 'the ladder must make one request plus six retries, all refused; see the ladder in src/models/roads/busyRetry.ts and src/engine/requests/withRetry.ts')
          check(`${tag}: the debug log carries every retry with its wait`, attemptLines.length === 6, `${attemptLines.length} attempt lines among ${debugLines.length} debug lines`, 'withRetry in src/engine/requests/withRetry.ts must log one busy refusal line per retry with retry N of M after')
        } else if (world === 'recover') {
          const quiet = shot.marks.quiet ?? ''
          check(`${tag}: nothing is painted while the retries run (no retry line, no red line)`, !quiet.includes('Retrying') && !quiet.includes('API Error'), linesWith(quiet, 'Retry').concat(linesWith(quiet, 'API Error')).join(' | '), 'no retry or red line may be painted while retries run; see the quiet window in src/engine/requests/withRetry.ts and src/screen/messages/SystemAPIErrorMessage.tsx')
          const landed = shot.marks.landed ?? ''
          check(`${tag}: the answer landed`, landed.includes(ANSWER), landed.slice(-300), 'the third request is answered 200 and the answer must paint after two refusals; see the busy retry in src/engine/requests/withRetry.ts')
          check(`${tag}: the recovery paints the one calm line naming ${road.provider}`, count(landed, CALM_LINE) === 1 && /answered after \d+ retries \(\d+ s\)/.test(landed), linesWith(landed, 'busy').join(' | ') || '(no calm line)', 'a recovery must paint one calm line, provider was busy, answered after N retries (S s); see src/screen/messages/SystemTextMessage.tsx')
          check(`${tag}: no red line and no retry line in the default view`, !landed.includes('API Error') && !landed.includes('Retrying') && !landed.includes(RED_LINE), linesWith(landed, 'API Error').concat(linesWith(landed, 'Retrying')).join(' | '), 'a recovered turn must not leave the red or retry line in the default view; see src/screen/messages/SystemAPIErrorMessage.tsx and SystemTextMessage.tsx')
          check(`${tag}: no warning triangle names the refusal`, !landed.split('\n').some(line => line.includes('▲') && new RegExp(`busy|${road.status}|${escape(road.busyFragment)}`, 'i').test(line)), linesWith(landed, '▲').join(' | '), 'a recovered busy refusal must not raise a warning line; look for the code that adds a warning for the refusal under src/engine/requests/withRetry.ts')
          check(`${tag}: three requests reached the fixture, the third answered`, seen.length === 3 && seen[2]?.status === 200, JSON.stringify(seen.map(r => r.status)), 'the recover world refuses twice then answers; the ladder in src/models/roads/busyRetry.ts must retry exactly until the answer')
          const expanded = shot.marks.expanded ?? ''
          const expandedWords = expanded.split('\n').map(line => { const first = line.indexOf('│'); const last = line.lastIndexOf('│'); return first >= 0 && last > first ? line.slice(first + 1, last) : line }).join(' ').replace(/\s+/g, ' ')
          check(`${tag}: the expansion names the status, the provider's words and the waits`, expandedWords.includes(`HTTP ${road.status}`) && expandedWords.includes(road.busyFragment) && /retried after \d+ s/.test(expandedWords) && /request was answered/.test(expandedWords), linesWith(expanded, String(road.status)).concat(linesWith(expanded, 'retried')).join(' | '), 'the ctrl+o expansion must show HTTP status, the provider words, retried after N s and request was answered; see src/screen/messages/SystemTextMessage.tsx')
          check(`${tag}: the debug log carries both retries`, attemptLines.length === 2, `${attemptLines.length} attempt lines among ${debugLines.length} debug lines`, 'withRetry in src/engine/requests/withRetry.ts must log one busy refusal line per retry with retry N of M after')
        } else {
          const stopping = shot.marks.stopping ?? ''
          check(`${tag}: the stop landed inside a quiet wait (one refusal, nothing painted)`, seen.length >= 1 && !stopping.includes('Retrying') && !stopping.includes('API Error'), `${seen.length} requests; ${linesWith(stopping, 'Retry').concat(linesWith(stopping, 'API Error')).join(' | ')}`, 'the stop key must land during the first quiet wait; check the wait in src/engine/requests/withRetry.ts and MERCURY_BUSY_RETRY_SCALE in src/models/roads/busyRetry.ts')
          const stopped = shot.marks.stopped ?? ''
          check(`${tag}: the turn ended as interrupted, with no red line`, /nterrupted/.test(stopped) && !stopped.includes('API Error'), linesWith(stopped, 'API Error').join(' | ') || stopped.slice(-200), 'the operator stop must end a busy wait at once as Interrupted without a red line; see the wait in src/engine/requests/withRetry.ts')
          const stopAt = shot.spawnedAtMs + (shot.markMs.stopping ?? 0)
          check(`${tag}: no request left after the stop`, seen.every(r => r.atMs <= stopAt + 400), JSON.stringify(seen.map(r => r.atMs - stopAt)), 'the stop must cancel the pending retry wait; see src/engine/requests/withRetry.ts')
          check(`${tag}: exactly one request reached the fixture`, seen.length === 1, `${seen.length} requests`, 'after one refusal and the stop no second request may go out; see the retry wait in src/engine/requests/withRetry.ts')
        }
      }
    }
  }
  if (ROADS.includes('ai-plan')) {
    const [cols, rows] = [120, 40]
    for (const world of ['served', 'hidden'] as const) {
      const tag = `ai-plan-${cols}x${rows}-${world}`
      const road: Road = { ...roads[0]!, name: 'ai-plan', model: AI_PLAN_MODEL, env: base => ({ MERCURY_GEMINI_API_BASE: `${base}/v1beta`, ...(world === 'served' ? GEMINI_AI_PLAN_SEED_ENV : { MERCURY_GEMINI_AI_PLAN_CLIENT_ID: '', MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET: '' }) }) }
      const home = seedHome(`home-${tag}`, road)
      seedGeminiAiPlanSignIn(home, { accessToken: AI_PLAN_ACCESS, expiresAtMs: Date.now() + 3_600_000, preferred: true })
      console.log(`\n── ${tag}${world === 'served' ? ': a client in the environment, a tool call on gemini-4-neon and the reply after it' : ': the same stored sign-in with the client unset'}`)
      const before = planSeen.length
      const sends: Send[] = world === 'served'
        ? [
            FACE,
            { data: '', atTick: 999, awaitText: '← back', requireAwait: true, minTick: 4, awaitSettleTicks: 4, awaitStableTicks: 3, mark: 'boot' },
            { data: `${AI_PLAN_PROMPT}\r`, atTick: 999, awaitText: '← back', requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
            { data: '', atTick: 999, awaitText: AI_PLAN_REPLY, requireAwait: true, minTick: 2, awaitSettleTicks: 6, awaitStableTicks: 4, mark: 'replied' },
          ]
        : [
            FACE,
            { data: '', atTick: 999, awaitText: '← back', requireAwait: true, minTick: 4, awaitSettleTicks: 4, awaitStableTicks: 3, mark: 'boot' },
            { data: `${AI_PLAN_PROMPT}\r`, atTick: 999, awaitText: '← back', requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
            { data: '', afterPrevTicks: 20, mark: 'after' },
            { data: '/model\r', atTick: 999, awaitText: 'ready · ', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
            { data: '', atTick: 999, awaitText: '↑↓', requireAwait: true, minTick: 3, awaitSettleTicks: 3, awaitStableTicks: 3, mark: 'picker' },
          ]
      let shot: Awaited<ReturnType<typeof capture>>
      try {
        shot = await capture(tag, home, '1', road, cols, rows, sends, world === 'served' ? AI_PLAN_REPLY : '↑↓')
      } catch (err) {
        check(`${tag}: the capture ran`, false, err instanceof Error ? err.message.slice(0, 400) : String(err), 'the PTY capture driver failed or timed out; run the printed bundle by hand and check scripts/lib/captureDriver.ts and that dist/mercury.mjs is built')
        continue
      }
      const sent = planSeen.slice(before)
      check(`${tag}: every send became due`, shot.receipts === shot.sends, `${shot.receipts}/${shot.sends}`, 'a scripted keystroke never fired; the awaitText of a send in this file was not painted in the PTY, see the frames kept with --frames')
      if (world === 'served') {
        const replied = shot.marks.replied ?? shot.final
        const call = sent[1]?.body.input?.find(step => step.type === 'function_call')
        const result = sent[1]?.body.input?.find(step => step.type === 'function_result')
        check(`${tag}: the reply after the tool's result is painted`, replied.includes(AI_PLAN_REPLY), replied.slice(-400), 'the second request carries the Read result and is answered; see geminiAiPlanCallModel in src/models/roads/gemini/geminiCallModel.ts')
        check(`${tag}: two requests went to the plan's method, both on gemini-4-neon with store false`, sent.length === 2 && sent.every(entry => entry.body.model === AI_PLAN_MODEL && entry.body.store === false), JSON.stringify(sent.map(entry => [entry.body.model, entry.body.store])), 'the ai-plan source dispatches in geminiCallModel (src/models/roads/gemini/geminiCallModel.ts)')
        check(`${tag}: the bundle's User-Agent is exactly mercury/${AI_PLAN_RELEASE}`, AI_PLAN_RELEASE !== undefined && sent.length > 0 && sent.every(entry => entry.headers['user-agent'] === `mercury/${AI_PLAN_RELEASE}`), JSON.stringify(sent.map(entry => entry.headers['user-agent'])), 'the header is geminiAiPlanUserAgent in src/models/roads/gemini/geminiInteractionsClient.ts, from the bundle\'s MACRO.VERSION')
        check(`${tag}: each request carries the stored sign-in's bearer and no key header`, sent.length > 0 && sent.every(entry => entry.headers.authorization === `Bearer ${AI_PLAN_ACCESS}` && entry.headers['x-goog-api-key'] === undefined), JSON.stringify(sent.map(entry => [entry.headers.authorization === `Bearer ${AI_PLAN_ACCESS}`, entry.headers['x-goog-api-key'] ?? null])), 'geminiAiPlanIo reads the bearer from resolveGeminiRequestAuth (src/models/roads/gemini/geminiCallModel.ts)')
        check(`${tag}: the second request replays the signed thought and the call, then the Read result under the same call id`, call?.id === 'call-ai-plan-read' && call.name === 'Read' && result?.call_id === 'call-ai-plan-read' && result.name === 'Read' && String(result.result).includes('busy retry fixture') && sent[1]?.body.input?.some(step => step.type === 'thought' && step.signature === AI_PLAN_SIGNATURE) === true, JSON.stringify(sent[1]?.body.input), 'the replay is buildGeminiInteractionsRequest in src/models/roads/gemini/geminiInteractionsCodec.ts')
        check(`${tag}: the plan's indicator is on screen beside the model while it serves the session`, replied.includes('▸ Google AI Ultra plan'), replied.split('\n').filter(line => line.includes('Gemini')).join(' | '), 'the indicator is geminiPlanRideWords in src/models/roads/gemini/geminiCatalogue.ts, drawn by useDisplayedSessionModel')
      } else {
        const screens = [shot.marks.boot ?? '', shot.marks.after ?? '', shot.marks.picker ?? '', shot.final]
        check(`${tag}: nothing of the road is on screen, the session nor the model picker`, screens.every(screen => !screen.includes('AI Ultra') && !screen.includes('Gemini 4 Neon') && !screen.includes('Google AI Ultra plan')), screens.flatMap(screen => screen.split('\n').filter(line => /AI Ultra|Gemini 4 Neon/.test(line))).join(' | '), 'every AI plan row hangs on resolveGeminiAccount answering ai-plan, which needs geminiAiPlanClient (src/models/roads/gemini/geminiAccounts.ts)')
        check(`${tag}: nothing reached the plan's method`, sent.length === 0, `${sent.length} requests`, 'with no client the ai-plan source never resolves, so geminiCallModel must not reach the plan wire')
      }
    }
  }
} finally {
  server.close()
  if (failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
  else console.log(`[forensics] world kept: ${SCRATCH}`)
}

console.log(`\n${failures === 0 ? 'prove-gemini-busy-retry-drive: ALL LAWS HOLD' : `prove-gemini-busy-retry-drive: ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
