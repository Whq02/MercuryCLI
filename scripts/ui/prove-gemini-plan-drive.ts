#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'
import { installStandIn, metaOf, readStandInLog, sentBy } from '../antigravity/standIn.ts'

const REPO = join(import.meta.dir, '..', '..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const BIN = arg('--dist') ?? join(REPO, 'dist', 'mercury.mjs')
const FRAMES = arg('--frames')
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'gemini-plan-drive-')))
const CWD = join(ROOT, 'project')
mkdirSync(CWD)
const NODE = existsSync(vendoredNodeIn(dirname(BIN))) ? vendoredNodeIn(dirname(BIN)) : 'node'
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') throw new Error(`capture unavailable: ${driver.kind}`)
const ESC = '\x1b'
const SHIFT_RIGHT = `${ESC}[1;2C`
const click = `${ESC}[<0;{X};{Y}M${ESC}[<0;{X};{Y}m`
const PLAN_ROW = "Sign in with Google — your plan's quota: AI Pro, AI Ultra or a free account"
const GATE_LINE = "Check Google's latest terms for your plan · ↵ twice signs in"
const GEMINI_ROW = 'Google Gemini — Google sign-in, API key'
const EMAIL = 'owner@example.invalid'
type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('')).join('\n')
const gone = (words: string): string => `\\A(?![\\s\\S]*${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` ${detail}` : ''}`)
}
function gate(awaitText: string, data: string, mark?: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function witness(awaitText: string, mark: string, awaitPattern?: string): Send {
  return { requireAwait: true, awaitText, ...(awaitPattern ? { awaitPattern } : {}), awaitSettleTicks: 3, data: '', mark }
}
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function untilGone(pid: number, dir: string, ceilingMs: number): Promise<void> {
  if (!pidAlive(pid)) return
  try {
    for await (const _event of watch(dir, { signal: AbortSignal.timeout(ceilingMs) })) {
      if (!pidAlive(pid)) return
    }
  } catch {
  }
}
async function endOwnedDaemon(home: string): Promise<void> {
  const dir = join(home, 'daemon')
  const record = join(dir, 'daemon.json')
  if (!existsSync(record)) return
  let pid = 0
  try {
    pid = Number((JSON.parse(readFileSync(record, 'utf8')) as { pid?: number }).pid ?? 0)
  } catch {
    return
  }
  if (!Number.isInteger(pid) || pid <= 1) return
  await untilGone(pid, dir, vshotBudgetMs(10_000))
  if (!pidAlive(pid)) return
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
  }
  await untilGone(pid, dir, vshotBudgetMs(5_000))
}
type Hit = { method: string; url: string; auth: string; agent: string; body: string }
function startFixture(): Promise<{ port: number; hits: Hit[]; close: () => void }> {
  const hits: Hit[] = []
  const PRO = { id: 'g1-pro-tier', name: 'Google AI Pro' }
  const server = createServer((req, res) => {
    const url = req.url ?? ''
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      hits.push({ method: req.method ?? '', url, auth: String(req.headers.authorization ?? ''), agent: String(req.headers['user-agent'] ?? ''), body })
      const json = (status: number, value: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (url === '/token') {
        const form = Object.fromEntries(new URLSearchParams(body).entries())
        json(200, { access_token: `ya29.plan-fixture-${form.grant_type === 'refresh_token' ? 'refreshed' : 'first'}`, ...(form.grant_type === 'refresh_token' ? {} : { refresh_token: '1//refresh-fixture' }), expires_in: 3600, token_type: 'Bearer', scope: 'x' })
        return
      }
      if (url === '/oauth2/v2/userinfo') {
        json(200, { email: EMAIL, verified_email: true })
        return
      }
      if (!String(req.headers.authorization ?? '').startsWith('Bearer ya29.plan-fixture')) {
        json(401, { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } })
        return
      }
      if (url === '/v1internal:loadCodeAssist') {
        json(200, { currentTier: PRO, paidTier: PRO, allowedTiers: [{ id: 'free-tier', name: 'Free', isDefault: true }, PRO], cloudaicompanionProject: 'project-fixture-123' })
        return
      }
      if (url === '/v1internal:fetchAvailableModels') {
        json(200, { models: { 'gemini-4-argon': { displayName: 'Gemini 4 Argon', supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536, quotaInfo: { remainingFraction: 0.8, resetTime: '2026-10-15T00:00:00Z' } }, 'gemini-3.5-flash-low': { displayName: 'Gemini 3.5 Flash', supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536 } }, imageGenerationModelIds: [], agentModelSorts: [] })
        return
      }
      if (url === '/v1internal:streamGenerateContent?alt=sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end([
          `data: ${JSON.stringify({ response: { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK from the plan fixture.' }] } }] } })}\n\n`,
          `data: ${JSON.stringify({ response: { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 5, totalTokenCount: 12 } } })}\n\n`,
        ].join(''))
        return
      }
      json(404, { error: { code: 404, message: `no fixture road for ${url}`, status: 'NOT_FOUND' } })
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ port, hits, close: () => server.close() })
    })
  })
}
function capture(cfgPath: string, env: NodeJS.ProcessEnv, budgetMs: number): Promise<{ status: number | null; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(driver.python, [captureEngineEntry(driver, REPO), cfgPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.stdout.on('data', () => {})
    const wall = setTimeout(() => {
      stderr += '\nthe capture wall was reached; the engine was killed'
      child.kill('SIGKILL')
    }, budgetMs)
    child.on('exit', code => {
      clearTimeout(wall)
      resolve({ status: code, stderr })
    })
  })
}
const fixture = await startFixture()
const browser = join(ROOT, 'browser.sh')
writeFileSync(browser, ['#!/bin/sh', 'url="$1"', `state=$(printf '%s' "$url" | sed -n 's/.*[?&]state=\\([^&]*\\).*/\\1/p')`, `(i=0; while [ ! -s "$MERCURY_CLIPBOARD_FILE" ] && [ "$i" -lt 300 ]; do sleep 0.05; i=$((i + 1)); done; curl -s "http://127.0.0.1:51121/oauth-callback?code=OK&state=$state" >/dev/null 2>&1) &`, 'exit 0', ''].join('\n'))
chmodSync(browser, 0o755)
const anthropicSeen: string[] = []
const anthropic = createServer((req, res) => {
  anthropicSeen.push(`${req.method} ${req.url}`)
  req.resume()
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})
await new Promise<void>(resolve => anthropic.listen(0, '127.0.0.1', () => resolve()))
try {
  console.log(`bundle ${BIN}; scratch ${ROOT}; Google + Code Assist fixture on 127.0.0.1:${fixture.port}`)
  for (const [cols, rows] of [[120, 40], [178, 51]]) {
    const id = `plan-${cols}x${rows}`
    const home = join(ROOT, id)
    seedFirstRun(home, [CWD])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } }, engine: { roster: ['claude-opus-5', 'gemini'] } }))
    const base = `http://127.0.0.1:${fixture.port}`
    const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: browser, MERCURY_CLIPBOARD_FILE: join(home, 'clipboard.txt'), MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_HOME: join(home, 'home'), MERCURY_HEALTH_STATE_DIR: join(home, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode', MERCURY_GEMINI_API_BASE: 'http://127.0.0.1:1', MERCURY_GEMINI_OAUTH_TOKEN_BASE: `${base}/token`, MERCURY_GEMINI_OAUTH_AUTH_BASE: `${base}/auth`, MERCURY_GOOGLE_USERINFO_BASE: base, MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE: base, MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:1' }
    for (const k of ['ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV']) delete env[k]
    const sends: Send[] = [
      { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: SHIFT_RIGHT },
      gate('+ new · n', 'm'),
      { ...gate('Gemini — sign in', click, 'picker'), targetText: 'Gemini — sign in' },
      gate('Gemini — sign in', '\r', 'selected'),
      witness(`❯ ${GEMINI_ROW}`, 'landed'),
      gate('↵ sign in · tab to search · esc back', '\r'),
      witness("your plan's quota", 'card'),
      gate("your plan's quota", '\r'),
      gate(GATE_LINE, '\r', 'gated'),
      gate(GATE_LINE, '\r'),
      gate('If nothing opened, visit:', 'c', 'wait'),
      witness('Gemini connected: Google sign-in', 'receipt'),
      gate('↵ returns to the picker', '\r'),
      witness(`GEMINI · Google sign-in · ${EMAIL}`, 'returned'),
      gate('Gemini 4 Argon', '\r', 'picked'),
      witness('gemini-4-argon', 'model', gone('Mercury · model')),
      gate('+ new · n', ESC),
      witness('↑↓', 'end', BOOT_FACE_READY),
    ]
    const out = join(ROOT, `${id}.json`)
    const cfg = join(ROOT, `${id}.cfg.json`)
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols, rows, total: 560, sends, readyText: '>_     ↵     ↑↓', stableTicks: 3, out }))
    const hitsBefore = fixture.hits.length
    const result = await capture(cfg, env, vshotBudgetMs(280_000))
    await endOwnedDaemon(home)
    const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { grid: Grid; marks?: Array<{ label: string; grid: Grid }> } : null
    const marks = new Map(captured?.marks?.map(m => [m.label, textOf(m.grid)]) ?? [])
    const excerpt = (text: string): string => text.split('\n').filter(l => l.trim()).slice(0, 10).join('\n')
    const flat = (text: string): string => text.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ').trim()
    const rightPane = (text: string): string => {
      const rows = text.split('\n')
      const top = rows.findIndex(line => line.includes('╭') && line.includes('╮'))
      if (top < 0) return flat(text)
      const left = rows[top]!.indexOf('╭')
      const right = rows[top]!.indexOf('╮')
      const out: string[] = []
      for (let i = top; i < rows.length; i++) {
        const line = rows[i]!
        const ch = line[left]
        if (i > top && ch !== '│' && ch !== '╰' && line.slice(0, right + 1).trim() !== '') break
        out.push(line.slice(right + 1))
      }
      return out.join(' ').replace(/\s+/g, ' ').trim()
    }
    const hits = fixture.hits.slice(hitsBefore)
    if (FRAMES) {
      mkdirSync(FRAMES, { recursive: true })
      if (captured) writeFileSync(join(FRAMES, `${id}.json`), JSON.stringify(captured))
      for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${id}-${mark}.txt`), text + '\n')
    }
    check(`${id}: every send delivered`, result.status === 0, `${result.stderr.slice(-800)} · the capture engine exited early or hit its wall, so a send was never due; rerun with --frames <dir> and read the marks to see which screen stalled`)
    const landed = marks.get('landed') ?? ''
    check(`${id}: the sign-in layer opened on the Gemini family`, landed.includes('Families') && landed.includes(`❯ ${GEMINI_ROW}`), excerpt(landed))
    const card = marks.get('card') ?? ''
    check(`${id}: the Gemini card offers Sign in with Google first, the key second, the own client third`, card.includes(PLAN_ROW.slice(0, 40)) && card.indexOf('Sign in with Google') >= 0 && card.indexOf('Sign in with Google') < card.indexOf('API key — the easiest') && card.includes('Google account — six steps'), excerpt(card))
    const gated = marks.get('gated') ?? ''
    check(`${id}: the first ↵ on Sign in with Google shows the warning line whole under its row and starts nothing`, gated.split('\n').some(line => line.includes(`▲ ${GATE_LINE}`)) && gated.indexOf(GATE_LINE) > gated.indexOf("your plan's quota") && !gated.includes('If nothing opened, visit:'), `${excerpt(gated)} · the line is GEMINI_PLAN_GATE_LINE in src/models/sign-in/gemini-connect/geminiConnectGuide.ts, shown by the gemini pick in src/screen/boot-face/logins/picks.ts`)
    const wait = rightPane(marks.get('wait') ?? '')
    check(`${id}: the browser wait says what Sign in with Google is and where the page opened`, wait.includes("Sign in with Google: Google's sign-in page opens in your browser") && wait.includes("Google's own Antigravity client") && wait.includes('If nothing opened, visit:'), excerpt(marks.get('wait') ?? ''))
    const exchange = hits.find(h => h.url === '/token')
    check(`${id}: the loopback callback the browser completed was exchanged with the Antigravity client, then the e-mail and the tier read under the Antigravity User-Agent`, exchange !== undefined && exchange.body.includes('client_id=1071006060591') && exchange.body.includes('code_verifier=') && hits.some(h => h.url === '/oauth2/v2/userinfo') && hits.some(h => h.url === '/v1internal:loadCodeAssist' && h.agent.startsWith('antigravity/hub/') && h.body.includes('"ideType":"ANTIGRAVITY"')), `${hits.map(h => `${h.method} ${h.url} ua=${h.agent}`).join(' | ')} · the sign-in must exchange the code at /token with the Antigravity client and read userinfo and loadCodeAssist; see src/models/roads/gemini/geminiLogin.ts`)
    const receipt = rightPane(marks.get('receipt') ?? '')
    check(`${id}: the receipt names the e-mail, the tier, the active source and the roster count, and the family reads signed in`, receipt.includes(`Gemini connected: Google sign-in as ${EMAIL} on Google AI Pro — the active source`) && receipt.includes("Google's Code Assist endpoint under Google's own Antigravity client") && receipt.includes('2 chat model(s) on the roster') && flat(marks.get('receipt') ?? '').includes('Signed in 2 of'), `${excerpt(marks.get('receipt') ?? '')} · the receipt words come from the Google sign-in in src/models/roads/gemini/geminiLogin.ts`)
    check(`${id}: the roster was read with fetchAvailableModels under the Antigravity User-Agent`, hits.some(h => h.url === '/v1internal:fetchAvailableModels' && h.agent.startsWith('antigravity/hub/')), `${hits.map(h => `${h.url} ua=${h.agent}`).join(' | ')} · the roster call is in src/models/roads/gemini/geminiPlanAccess.ts and must send the antigravity/hub/ User-Agent`)
    const returned = flat(marks.get('returned') ?? '')
    check(`${id}: the picker that opened the door lists the roster under the Google sign-in with the e-mail, gemini-4-argon current with its stated window`, returned.includes(`GEMINI · Google sign-in · ${EMAIL} · 2 live`) && /Gemini 4 Argon gemini-4-argon current 1\.05M ctx/.test(returned) && /Gemini 3\.5 Flash \(L\S* gemini-3\.5-flash-low/.test(returned), excerpt(marks.get('returned') ?? ''))
    const model = flat(marks.get('model') ?? '')
    check(`${id}: ↵ on gemini-4-argon takes the roster row and the picker closes without a refusal`, !model.includes('Mercury · model') && !model.includes('API Error') && !model.includes('RENDER ERROR'), excerpt(marks.get('model') ?? ''))
    check(`${id}: nothing left the box for anything but the fixture`, hits.every(h => !h.url.includes('generativelanguage') && !h.url.includes('/openai/')), `${hits.map(h => h.url).join(' | ')} · a request left for a non-fixture Gemini road; the plan sign-in must use only the MERCURY_GEMINI_* and MERCURY_ANTIGRAVITY_* bases set in this drive`)
    const authFile = join(home, '.gemini-auth.json')
    const stored = existsSync(authFile) ? JSON.parse(readFileSync(authFile, 'utf8')) as { plan?: { projectId?: string; email?: string; tokens?: { refreshToken?: string } }; preferredSource?: string } : {}
    check(`${id}: the grant is stored auth-scoped with the project, the e-mail and a refresh token, as the active source`, stored.plan?.projectId === 'project-fixture-123' && stored.plan.email === EMAIL && stored.plan.tokens?.refreshToken === '1//refresh-fixture' && stored.preferredSource === 'plan', `${JSON.stringify({ ...stored, plan: stored.plan ? { ...stored.plan, tokens: 'masked' } : undefined })} · the stored grant is written by src/models/roads/gemini/geminiAccounts.ts and must carry projectId, email, a refresh token and preferredSource plan`)
  }
  const agyBin = join(ROOT, 'agy-bin')
  const agyHome = join(ROOT, 'agy-home')
  const preload = join(REPO, 'scripts', 'antigravity', 'drive-tripwire.cjs')
  const version = (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string }).version
  mkdirSync(agyHome, { recursive: true })
  installStandIn(agyBin, '1.5.25', NODE)
  writeFileSync(join(CWD, 'hello.txt'), 'hello\n')
  const AGY_ROW = "Google's agy 1.5.25 · ↵ starts a session with it"
  const PROMPT = 'Add agy to hello.txt'
  const worlds = [['picker', 120, 40, true, true], ['logins', 80, 24, false, true], ['logins', 100, 26, false, true], ['logins', 120, 40, true, true], ['logins', 100, 26, false, false], ['saved', 100, 26, false, false], ['saved', 100, 26, false, true]] as const
  for (const [door, cols, rows, paned, keyed] of worlds) {
    const id = `agy-${door}-${keyed ? '' : 'keyless-'}${cols}x${rows}`
    const home = join(ROOT, id)
    const agyLog = join(ROOT, `${id}.agy.jsonl`)
    const tripLog = join(ROOT, `${id}.trips.jsonl`)
    writeFileSync(tripLog, '')
    seedFirstRun(home, [CWD])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } }, ...(door === 'saved' ? { engine: { model: 'agy' } } : {}) }))
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${agyBin}:${process.env.PATH ?? ''}`, MERCURY_AGY_PATH: join(agyBin, 'agy'), HOME: agyHome, NODE_OPTIONS: `--require=${JSON.stringify(preload)}`, AGY_DRIVE_TRIPLOG: tripLog, STANDIN_AGY_LOG: agyLog, STANDIN_AGY_SCENARIO: 'turn', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(anthropic.address() as { port: number }).port}`, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_HOME: join(home, 'home'), MERCURY_HEALTH_STATE_DIR: join(home, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode' }
    for (const k of ['ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV']) delete env[k]
    if (!keyed) for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN']) delete env[k]
    const opening: Send[] = door === 'picker'
      ? [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: 'm' },
          { ...gate("Google's agy", click, 'picker'), targetText: "Google's agy" },
          gate("Google's agy", '\r', 'picked'),
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 6, data: '\r' },
        ]
      : door === 'saved'
        ? [{ requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' }]
        : [
            { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: click, targetText: 'Logins/Keys' },
            { afterPrevTicks: 4, data: '\r' },
            { ...gate('Google Gemini', click), targetText: 'Google Gemini' },
            { afterPrevTicks: 4, data: '\r' },
            gate(AGY_ROW, `${ESC}[B${ESC}[B${ESC}[B`, 'card'),
            gate(`❯ ${AGY_ROW}`, '\r', 'help'),
          ]
    const sends: Send[] = [...opening, gate('Type a prompt', `${PROMPT}\r`, 'chat'), witness(`Stand-in agy did: ${PROMPT}`, 'replied')]
    const out = join(ROOT, `${id}.json`)
    const cfg = join(ROOT, `${id}.cfg.json`)
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols, rows, total: 640, sends, readyText: 'ready · agy', stableTicks: 3, out }))
    const seenBefore = anthropicSeen.length
    const result = await capture(cfg, env, vshotBudgetMs(240_000))
    await endOwnedDaemon(home)
    const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { grid?: Grid; marks?: Array<{ label: string; grid: Grid }> } : null
    const marks = new Map(captured?.marks?.map(m => [m.label, textOf(m.grid)]) ?? [])
    if (FRAMES) for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${id}-${mark}.txt`), text + '\n')
    const flat = (text: string): string => text.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ').trim()
    const agyEntries = readStandInLog(agyLog)
    const sideCalls = anthropicSeen.slice(seenBefore)
    check(`${id}: every send delivered`, result.status === 0, `${result.stderr.slice(-800)} · rerun with --frames <dir> and read the marks to see which screen stalled`)
    const bornText = marks.get('chat') ?? (captured?.grid !== undefined ? textOf(captured.grid) : '')
    const born = flat(bornText)
    const bornLines = bornText.split('\n').filter(line => /model|agy|ready ·|▲|could not start|\/logins/.test(line)).map(line => flat(line)).join(' / ')
    const how = door === 'logins' ? '↵ on the row' : door === 'picker' ? 'New Session after the pick' : 'New Session with agy saved as the default before the launch'
    check(`${id}: the session is born on agy (${how}, ${keyed ? 'an Anthropic key in the home' : 'no key in the home'}): the card's model row, or its head at 80 columns, reads agy`, born.includes('model agy /model') || / · (ready · )?agy · /.test(born), `${bornLines} · agy keeps its own sign-in and needs no key of Mercury's, so the birth must carry it: bornSession and birthModelForSignedInFamily in src/daemon/switchboard/bornSession.ts, screenBirthModel in src/daemon/switchboard/bootBirthFacts.ts`)
    if (door === 'picker') {
      check(`${id}: the model picker lists Google's agy with the agy installed on PATH`, flat(marks.get('picker') ?? '').includes("Google's agy"), `${flat(marks.get('picker') ?? '').slice(0, 400)} · getAgyModelOptions in src/models/catalogue/agyModel.ts lists the row when agy is found`)
    } else if (door === 'logins') {
      const card = flat(marks.get('card') ?? '')
      check(`${id}: the Gemini pick ends with the whole Google's agy row, read when the pick opened, with no key pressed`, card.includes(AGY_ROW) && card.indexOf(AGY_ROW) > card.indexOf('Sign in with Google'), `${card.slice(0, 600)} · geminiPickOptions in src/screen/boot-face/logins/pickLines.ts appends agyConnectRow (src/models/sign-in/agy-connect/agyConnectRow.ts); the pick's lines must repaint when the read lands`)
      const pane = (marks.get('help') ?? '').split('\n').map(line => line.slice(Math.max(line.lastIndexOf('│'), line.lastIndexOf('╮'), line.lastIndexOf('╯')) + 1)).join(' ').replace(/\s+/g, ' ').trim()
      if (paned) check(`${id}: with the row focused the pane shows the agy help and no API-key directions`, pane.includes('Mercury starts the agy you installed and shows its work.') && pane.includes('agy signs you in and keeps the sign-in') && pane.includes("its agent, tools and quota are Google's.") && !pane.includes("API key:") && !pane.includes('aistudio.google.com'), `${pane.slice(0, 600)} · loginsPickPaneLines in src/screen/boot-face/logins/pickLines.ts shows AGY_HELP_LINE for the agy row`)
    }
    const replied = flat(marks.get('replied') ?? '')
    check(`${id}: a new session on agy shows agy's reply and its step`, replied.includes(`Stand-in agy did: ${PROMPT}`) && replied.includes('Edit hello.txt') && !replied.includes('API Error'), `${replied.slice(-600)} · the session's turn must go through agyTurnEvents (src/engine/loop/agyTurn.ts) in the built bundle`)
    check(`${id}: with agy's reply painted, nothing of the agy session went to another provider: the Anthropic recorder saw no request`, replied.includes(`Stand-in agy did: ${PROMPT}`) && sideCalls.length === 0, `${JSON.stringify(sideCalls)} · a side call of the agy session (the title mint in src/screen/concourse-model/sessionTitleMint.ts, any call through dispatchRoute in src/models/roads/callModelRouter.ts) must ask no model`)
    const info = (sentBy(agyEntries, 'initialize')[0]?.msg?.params as { clientInfo?: { name?: string; title?: string; version?: string } } | undefined)?.clientInfo
    check(`${id}: ACP identifies Mercury to agy with the build's version`, info?.name === 'mercury' && info.title === 'Mercury' && info.version === version, `${JSON.stringify(info)} · agyClientInfo in src/integrations/antigravity/agyClient.ts`)
    const evidence = readFileSync(tripLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { startedAcp?: boolean; refused?: string })
    const refused = evidence.flatMap(row => row.refused === undefined ? [] : [row.refused])
    check(`${id}: the runner started the named stand-in, without off-loopback traffic, keychain access, another agy, or a Mercury read under ~/.gemini`, evidence.some(row => row.startedAcp) && refused.length === 0, `${JSON.stringify(evidence)} · check the bundle child's NODE_OPTIONS and the refused operations in scripts/antigravity/drive-tripwire.cjs`)
    const prompts = sentBy(agyEntries, 'session/prompt').map(entry => (entry.msg?.params as { prompt?: unknown }).prompt)
    check(`${id}: the bundle sends agy the user's words alone, over \`agy acp --process-per-session\` with the bridge`, JSON.stringify(prompts) === JSON.stringify([[{ type: 'text', text: PROMPT }]]) && JSON.stringify(metaOf(agyEntries, 'started').find(entry => entry.argv?.[0] === 'acp')?.argv) === JSON.stringify(['acp', '--process-per-session']) && metaOf(agyEntries, 'mcp-tools').length === 1, `${JSON.stringify({ prompts, started: metaOf(agyEntries, 'started').map(entry => entry.argv) })} · openLink and agyPromptOf in src/engine/loop/agyTurn.ts`)
  }
} finally {
  fixture.close()
  anthropic.close()
  rmSync(ROOT, { recursive: true, force: true })
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
