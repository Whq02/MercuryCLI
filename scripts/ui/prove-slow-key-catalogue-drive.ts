#!/usr/bin/env bun
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const ROOT = resolve(import.meta.dir, '../..')
const DIST = resolve(arg('--dist') ?? join(ROOT, 'dist/mercury.mjs'))
const OUT = arg('--frames')
const SIZES = (arg('--sizes') ?? '120x40,80x21,80x14,82x17').split(',').map(size => size.split('x').map(Number) as [number, number])
const FAMILIES = (arg('--families') ?? 'zai,moonshot,kimi').split(',')
const WORLDS_AT_ONCE = 3
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'key-catalogue-')))
const node = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(node) ? node : 'node'
const found = resolveCaptureDriver()
if (found.kind === 'unavailable') throw new Error(found.remedy)
const driver = found
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (OUT) mkdirSync(OUT, { recursive: true })
const DEAD = 'http://127.0.0.1:1'
const KEY = 'proof-key-ci-gate-not-a-real-key'
let failures = 0
let checks = 0
const checkInto = (lines: string[]) => (label: string, ok: boolean, detail = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  lines.push(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!ok && hint ? ` — ${hint}` : ''}`)
}
const catalogueHint = 'the live-catalogue admission of a model id is in src/models/roads/catalogueAdmission.ts (modelNotOfferedByCatalogue and the refusal paths beside it) and the provider catalogue readers under src/models/roads; the captures and wire ledger are kept under the worlds path printed at the end'
type Grid = Array<Array<{ c?: string }>>
type Payload = { grid: Grid; marks?: Array<{ label: string; grid: Grid }>; sendReceipts?: unknown[]; endReason?: string }
const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)
async function world(family: string, cols: number, rows: number): Promise<string[]> {
  const lines: string[] = []
  const check = checkInto(lines)
  const tag = `${family}-${cols}x${rows}`
  const home = join(SCRATCH, tag)
  const cwd = join(home, 'work')
  mkdirSync(cwd, { recursive: true })
  process.env.ANTHROPIC_API_KEY = KEY
  seedFirstRun(home, [cwd])
  writeFileSync(join(home, 'settings.json'), '{}')
  const provider = family === 'zai' ? 'zai' : 'moonshot'
  const retired = family === 'zai' ? 'glm-5.3' : 'kimi-k3'
  const pinned = family === 'zai' ? 'glm-5.4' : 'kimi-k3'
  const next = family === 'zai' ? 'glm-fixture-next' : 'kimi-fixture-next'
  const kept = family === 'zai' ? 'glm-5.2' : 'kimi-k2.6'
  const live = { object: 'list', data: [
    { id: kept, object: 'model', owned_by: provider, created: 100, context_length: 262144, supports_image_in: false, supports_video_in: false, supports_reasoning: true },
    { id: next, object: 'model', owned_by: provider, created: 200, context_length: 524288, supports_image_in: true, supports_video_in: true, supports_reasoning: true },
  ] }
  writeFileSync(join(home, '.sign-ins.json'), JSON.stringify({ version: 1, signIns: { [provider]: { kind: family === 'kimi' ? 'oauth' : 'api-key', at: Date.now() } } }))
  if (family === 'kimi') writeFileSync(join(home, '.moonshot-auth.json'), JSON.stringify({ version: 1, region: 'global', tokens: { accessToken: KEY, refreshToken: 'fixture-refresh', accessTokenExpiresAtMs: Date.now() + 86400000 } }), { mode: 0o600 })
  else writeFileSync(join(home, '.provider-secrets.json'), JSON.stringify({ version: 1, [family === 'zai' ? 'zaiApiKey' : 'moonshotApiKey']: KEY }), { mode: 0o600 })
  const ledger = join(home, 'wire.jsonl')
  writeFileSync(ledger, '')
  const wire: Array<{ method: string; url: string; model?: string; status: number }> = []
  let listMode = 'live'
  let serveRetired = false
  const fixture = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://fixture').pathname
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
      const isList = req.method === 'GET' && path.endsWith('/models')
      const isChat = req.method === 'POST' && path.endsWith('/chat/completions')
      const served = live.data.some(row => row.id === body.model) || (serveRetired && body.model === pinned)
      const status = req.headers.authorization !== `Bearer ${KEY}` ? 401 : isList ? listMode === 'unreachable' ? 503 : 200 : isChat && served ? 200 : 404
      const hit = { method: req.method ?? '', url: path, ...(typeof body.model === 'string' ? { model: body.model } : {}), status }
      wire.push(hit)
      appendFileSync(ledger, JSON.stringify(hit) + '\n')
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 'resource_not_found_error', message: `fixture refuses retired model ${body.model ?? path}` } }))
      } else if (isList) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(listMode === 'empty' ? { object: 'list', data: [] } : listMode === 'changed' ? { data: [{ renamed_id: next }] } : live))
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: unknown, finish_reason: string | null, usage?: unknown): string => `data: ${JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', created: 200, model: body.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`
        res.end(chunk({ role: 'assistant', content: 'fixture catalogue answer' }, null) + chunk({}, 'stop', { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }) + 'data: [DONE]\n\n')
      }
    })
  })
  await new Promise<void>(resolvePort => fixture.listen(0, '127.0.0.1', resolvePort))
  try {
    const address = fixture.address()
    if (!address || typeof address === 'string') throw new Error('fixture has no port')
    const base = `http://127.0.0.1:${address.port}`
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: home, TMPDIR: '.',
      VSHOT_SLOTS: process.env.VSHOT_SLOTS,
      MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE,
      TERM: 'xterm-256color', LANG: 'en_US.UTF-8', COLORTERM: 'truecolor',
      MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true',
      ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: DEAD, MERCURY_ANTHROPIC_OAUTH_BASE: DEAD,
      MERCURY_OPENAI_API_BASE: DEAD, MERCURY_OPENAI_AUTH_BASE: DEAD, MERCURY_OPENAI_CHATGPT_BASE: DEAD,
      MERCURY_OPENROUTER_API_BASE: DEAD, MERCURY_OPENROUTER_AUTH_BASE: DEAD,
      MERCURY_GEMINI_API_BASE: DEAD, MERCURY_GEMINI_OAUTH_AUTH_BASE: DEAD, MERCURY_GEMINI_OAUTH_TOKEN_BASE: DEAD,
      MERCURY_ZAI_API_BASE: family === 'zai' ? `${base}/zai` : DEAD,
      MERCURY_MOONSHOT_API_BASE: family === 'moonshot' ? `${base}/platform/v1` : DEAD,
      MERCURY_MOONSHOT_CODING_BASE: family === 'kimi' ? `${base}/coding/v1` : DEAD,
      MERCURY_MOONSHOT_OAUTH_BASE: DEAD, MERCURY_DEEPSEEK_API_BASE: DEAD,
      MERCURY_HUGGINGFACE_API_BASE: DEAD, MERCURY_HUGGINGFACE_HUB_BASE: DEAD, MERCURY_UPDATE_API_BASE_URL: DEAD,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_HOME: join(home, 'proof-home'), MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'), MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0',
      MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
      MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_TERMINAL_TITLE: '0', MERCURY_UPDATE_NOTICE: '0', MERCURY_OPERATOR: 'sam', MERCURY_CAP_FAILOVER: '0',
    }
    if (process.argv.includes('--print-control')) {
      const modelsUrl = `${base}/${family === 'zai' ? 'zai' : family === 'kimi' ? 'coding/v1' : 'platform/v1'}/models`
      const response = await fetch(modelsUrl, { headers: { authorization: `Bearer ${KEY}` } })
      const listed = await response.json() as typeof live
      const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolveRun => {
        execFile(NODE, [DIST, 'run', '--model', next, '--format', 'json', 'hello'], { env, cwd, windowsHide: true, timeout: vshotBudgetMs(60000) }, (error, stdout, stderr) => resolveRun({ code: error ? Number(error.code) || 1 : 0, stdout, stderr }))
      })
      const output = JSON.stringify({ modelsUrl, listStatus: response.status, listed, ...result, wire }, null, 2)
      writeFileSync(join(OUT ?? home, `${tag}-control.json`), output)
      check(`${tag}: the fixture lists the next id and lacks the typed default`, listed.data.some(row => row.id === next) && listed.data.every(row => row.id !== retired))
      check(`${tag}: naming the served id succeeds on the same bundle and credential`, result.code === 0 && result.stdout.includes('fixture catalogue answer'), output, 'the control run (node dist/mercury.mjs run --model <served id>) failed against the fixture: fix the fixture or the provider base env before reading the matrix')
      return lines
    }
    const runPrintMatrix = async (): Promise<void> => {
      if (family === 'zai') {
        const rows = [
          ['DEEPSEEK', 'deepseek-v4-pro'], ['MINIMAX', 'MiniMax-M4'], ['COHERE', 'command-a-plus-05-2026'],
          ['TOGETHER', 'together/moonshotai/Kimi-K3'], ['GROQ', 'groq/openai/gpt-oss-120b'],
          ['CEREBRAS', 'cerebras/gpt-oss-120b'], ['FIREWORKS', 'fireworks/accounts/fireworks/models/kimi-k3'],
        ] as const
        for (const [name, model] of rows) {
          const path = `/${name.toLowerCase()}`
          wire.length = 0
          listMode = 'empty'
          const childEnv = { ...env, [`${name}_API_KEY`]: KEY, [`MERCURY_${name}_API_BASE`]: `${base}${path}` }
          const words = await new Promise<string>(done => {
            execFile(NODE, [DIST, 'run', '--model', model, '--format', 'rows', 'hello'], { env: childEnv, cwd, windowsHide: true, timeout: vshotBudgetMs(60000) }, (_error, stdout, stderr) => done(stdout + stderr))
          })
          check(`${name}: the account's empty list leaves even a known model unavailable`, wire.some(hit => hit.url === `${path}/models` && hit.status === 200) && !wire.some(hit => hit.url.endsWith('/chat/completions')) && words.includes('model list is empty'), JSON.stringify({ wire, said: words.slice(-250) }), catalogueHint)
        }
        listMode = 'live'
      }
      const cases = family === 'zai' ? [
        { name: 'default', expected: next },
        { name: 'explicit', model: kept, expected: kept },
        { name: 'saved', saved: kept, expected: kept },
        { name: 'environment', envModel: kept, expected: kept },
        { name: 'retired', model: retired, providerReason: true },
        { name: 'empty', model: next, list: 'empty', refused: true },
        { name: 'schema change', list: 'changed', oldServed: true, expected: pinned },
        { name: 'unreachable', model: next, list: 'unreachable', expected: next },
        { name: 'unread-default', list: 'unreachable', oldServed: true, expected: pinned },
        { name: 'traffic-off', model: next, dark: true, expected: next },
      ] : [
        { name: 'default', expected: next },
        { name: 'explicit', model: kept, expected: kept },
        { name: 'saved', saved: kept, expected: kept },
        { name: 'environment', envModel: kept, expected: kept },
        { name: 'retired', model: retired, refused: true },
        { name: 'empty', model: next, list: 'empty', refused: true },
        { name: 'unreachable', model: next, list: 'unreachable', expected: next, degraded: true },
        { name: 'unread-default', list: 'unreachable', oldServed: true, unreadDefault: true },
        { name: 'traffic-off', model: next, dark: true, expected: next, degraded: true },
      ]
      for (const test of cases as Array<{ name: string; model?: string; expected?: string; saved?: string; envModel?: string; list?: string; oldServed?: boolean; refused?: boolean; degraded?: boolean; dark?: boolean; unreadDefault?: boolean; providerReason?: boolean }>) {
        wire.splice(0)
        listMode = test.list ?? 'live'
        serveRetired = test.oldServed ?? false
        writeFileSync(join(home, 'settings.json'), JSON.stringify(test.saved ? { engine: { model: test.saved } } : {}))
        const childEnv = { ...env, ...(test.envModel ? { MERCURY_MODEL: test.envModel } : {}), ...(test.dark ? { MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : {}) }
        const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolveRun => {
          execFile(NODE, [DIST, 'run', ...(test.model ? ['--model', test.model] : []), '--format', 'rows', 'hello'], { env: childEnv, cwd, windowsHide: true, timeout: vshotBudgetMs(60000) }, (error, stdout, stderr) => resolveRun({ code: error ? Number(error.code) || 1 : 0, stdout, stderr }))
        })
        writeFileSync(join(OUT ?? home, `${tag}-${test.name}.json`), JSON.stringify({ test, ...result, wire }, null, 2))
        const chats = wire.filter(hit => hit.url.endsWith('/chat/completions'))
        if (test.providerReason) {
          const words = result.stdout
          check(`${tag} ${test.name}: a typed id the list lacks reaches the wire and Z.AI's own refusal follows the status (Mercury refuses nothing before Z.AI does)`, chats.some(hit => hit.model === retired && hit.status === 404) && words.includes('http-404') && words.includes('fixture refuses retired model') && words.indexOf('http-404') < words.indexOf('fixture refuses retired model'), JSON.stringify({ chats, stdout: words.slice(-400) }), catalogueHint)
        } else if (test.unreadDefault) {
          check(`${tag} ${test.name}: a signed-in account whose list cannot be read never defaults onto a typed id (no chat on ${retired}, no fixture answer)`, !chats.some(hit => hit.model === retired) && !result.stdout.includes('fixture catalogue answer'), JSON.stringify({ chats, stdout: result.stdout }), catalogueHint)
        } else if (test.refused) {
          check(`${tag} ${test.name}: refusal precedes every chat request`, chats.length === 0 && (test.list === 'empty' && family === 'zai' ? result.stdout.includes('model list is empty') : result.stdout.includes('is not offered by the') && result.stdout.includes('live catalogue')), JSON.stringify({ chats, stdout: result.stdout }), catalogueHint)
        } else {
          check(`${tag} ${test.name}: the chosen id reaches its own wire and answers`, chats.some(hit => hit.model === test.expected && hit.status === 200) && result.stdout.includes('fixture catalogue answer'), JSON.stringify({ chats, stdout: result.stdout }), catalogueHint)
        }
        if (test.degraded) check(`${tag} ${test.name}: degraded admission is visible`, result.stdout.includes('live model catalogue is unavailable') && result.stdout.includes('proceeding with'), result.stdout, catalogueHint)
        if (test.dark) check(`${tag}: traffic off makes no models request`, !wire.some(hit => hit.url.endsWith('/models')))
      }
    }
    if (process.argv.includes('--print-matrix')) {
      await runPrintMatrix()
      return lines
    }
    const out = join(home, 'grid.json')
    const cfg = join(home, 'cfg.json')
    const landed = cols >= 100 && rows >= 26 ? '← back' : '1 session on'
    const ready = cols >= 100 && rows >= 26 ? 'ready · ' : '1 session on'
    const sends = [
      { requireAwait: true, awaitText: 'New Session', minTick: 5, awaitSettleTicks: 3, data: '', mark: 'birth' },
      { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { requireAwait: true, awaitText: landed, minTick: 10, awaitSettleTicks: 3, data: 'hello\r', mark: 'default' },
      { requireAwait: true, awaitText: 'fixture ', minTick: 4, awaitSettleTicks: 3, data: '', mark: 'chat' },
      { requireAwait: true, awaitText: ready, minTick: 3, awaitSettleTicks: 3, data: '/model\r' },
      { requireAwait: true, awaitText: '↑↓', minTick: 5, awaitSettleTicks: 3, data: '', mark: 'picker' },
    ]
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST], cwd, cols, rows, total: 400, sends, out, stableTicks: 4 }))
    const status = await new Promise<number>((resolveCapture, reject) => {
      execFile(driver.python, [captureEngineEntry(driver, ROOT), cfg], { env, cwd, windowsHide: true, timeout: vshotBudgetMs(180000) }, (error, stdout, stderr) => {
        writeFileSync(join(home, 'capture.log'), stdout + stderr)
        if (error && !existsSync(out)) reject(new Error(`${error}\n${stderr}`))
        else resolveCapture(error ? Number(error.code) || 1 : 0)
      })
    })
    const payload = JSON.parse(readFileSync(out, 'utf8')) as Payload
    const marks = new Map((payload.marks ?? []).map(mark => [mark.label, text(mark.grid)]))
    if (OUT) {
      for (const [label, screen] of marks) writeFileSync(join(OUT, `${tag}-${label}.txt`), screen + '\n')
      writeFileSync(join(OUT, `${tag}-final.txt`), text(payload.grid) + '\n')
      writeFileSync(join(OUT, `${tag}-grid.json`), JSON.stringify(payload))
      writeFileSync(join(OUT, `${tag}-wire.jsonl`), readFileSync(ledger))
    }
    const chat = wire.find(hit => hit.url.endsWith('/chat/completions'))
    const picker = marks.get('picker') ?? text(payload.grid)
    const liveName = family === 'zai' ? 'GLM Fixture Next' : 'Kimi Fixture Next'
    check(`${tag}: the drive reached every state`, status === 0 && payload.sendReceipts?.length === sends.length, `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`, 'a send awaited text that never appeared: read capture.log in the world path printed at the end and the saved frames, and fix the screen text the sends wait for in this script or the screen that stopped rendering it')
    check(`${tag}: the provider list was fetched`, wire.some(hit => hit.url.endsWith('/models') && hit.status === 200), JSON.stringify(wire), catalogueHint)
    check(`${tag}: the fresh default requests the newest served id`, chat?.model === next, JSON.stringify(chat), catalogueHint)
    check(`${tag}: the first chat succeeds`, marks.get('chat')?.includes('fixture catalogue answer') === true)
    check(`${tag}: the picker includes the untyped live id`, picker.includes(next) || picker.includes(liveName), picker, catalogueHint)
    check(`${tag}: the picker excludes the retired typed row`, !picker.includes(retired) && !picker.includes(family === 'zai' ? 'GLM-5.3' : 'Kimi K3'))
    check(`${tag}: catalogue and chat use the credential's own base`, wire.filter(hit => hit.url.endsWith('/models') || hit.url.endsWith('/chat/completions')).every(hit => hit.url.startsWith(family === 'zai' ? '/zai/' : family === 'kimi' ? '/coding/v1/' : '/platform/v1/')))
    if (cols === SIZES[0]?.[0] && rows === SIZES[0]?.[1]) await runPrintMatrix()
  } finally {
    fixture.closeAllConnections()
    await new Promise<void>(resolveClose => fixture.close(() => resolveClose()))
  }
  return lines
}
const worlds = FAMILIES.flatMap(family => SIZES.map(([cols, rows]) => ({ family, cols, rows })))
let taken = 0
await Promise.all(Array.from({ length: Math.min(WORLDS_AT_ONCE, worlds.length) }, async () => {
  while (taken < worlds.length) {
    const { family, cols, rows } = worlds[taken++]!
    for (const line of await world(family, cols, rows)) console.log(line)
  }
}))
console.log(`${checks} checks, ${failures} failures; worlds kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
