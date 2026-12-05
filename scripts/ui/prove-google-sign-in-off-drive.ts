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

const REPO = join(import.meta.dir, '..', '..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const BIN = arg('--dist') ?? join(REPO, 'dist', 'mercury.mjs')
const FRAMES = arg('--frames')
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'google-sign-in-off-drive-')))
const CWD = join(ROOT, 'project')
mkdirSync(CWD)
const NODE = existsSync(vendoredNodeIn(dirname(BIN))) ? vendoredNodeIn(dirname(BIN)) : 'node'
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') throw new Error(`capture unavailable: ${driver.kind}`)
const ESC = '\x1b'
const click = `${ESC}[<0;{X};{Y}M${ESC}[<0;{X};{Y}m`
const GEMINI_ROW = 'Google Gemini — Google sign-in, API key'
const PLAN_ROW = "Sign in with Google — your plan's quota"
type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('')).join('\n')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` ${detail}` : ''}`)
}
function gate(awaitText: string, data: string, mark?: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function faceGate(data: string, mark?: string): Send {
  return { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function witness(awaitText: string, mark: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data: '', mark }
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
function startFixture(): Promise<{ port: number; hits: string[]; close: () => void }> {
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(`${req.method ?? ''} ${req.url ?? ''}`)
    req.on('data', () => {})
    req.on('end', () => {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('the stand-in answers nothing')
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
const flat = (text: string): string => text.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ').trim()
function rightPane(text: string): string {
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
const STORED_PLAN = JSON.stringify({ version: 1, plan: { tokens: { accessToken: 'ya29.stored-plan-access', refreshToken: '1//stored-plan-refresh', accessTokenExpiresAtMs: 1 }, projectId: 'project-fixture-123', email: 'plan@example.invalid', tier: { paid: { id: 'g1-pro-tier', name: 'Google AI Pro' } }, tierReadAtMs: 1 }, preferredSource: 'plan' }, null, 2) + '\n'

const fixture = await startFixture()
const opened = join(ROOT, 'browser-opened.txt')
const browser = join(ROOT, 'browser.sh')
writeFileSync(browser, ['#!/bin/sh', `printf '%s\\n' "$1" >> '${opened}'`, 'exit 0', ''].join('\n'))
chmodSync(browser, 0o755)
try {
  const base = `http://127.0.0.1:${fixture.port}`
  console.log(`bundle ${BIN}; scratch ${ROOT}; every Google address points at the stand-in on ${base}, and the browser is a script that writes the address down`)
  for (const leg of ['off', 'on'] as const) {
    const cols = 120
    const rows = 40
    const id = `${leg}-${cols}x${rows}`
    const home = join(ROOT, id)
    seedFirstRun(home, [CWD])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } }, ...(leg === 'on' ? { credentials: { googleSignInAtOwnRisk: true } } : {}) }))
    if (leg === 'off') writeFileSync(join(home, '.gemini-auth.json'), STORED_PLAN, { mode: 0o600 })
    const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: browser, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_HOME: join(home, 'home'), MERCURY_HEALTH_STATE_DIR: join(home, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode', MERCURY_GEMINI_API_BASE: `${base}/v1beta`, MERCURY_GEMINI_OAUTH_TOKEN_BASE: `${base}/token`, MERCURY_GEMINI_OAUTH_AUTH_BASE: `${base}/auth`, MERCURY_GOOGLE_USERINFO_BASE: base, MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE: base, MERCURY_ANTIGRAVITY_MANIFEST_BASE: base }
    for (const k of ['ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV']) delete env[k]
    const answerNeedle = leg === 'off' ? 'Sign in with Google is off' : 'If nothing opened, visit:'
    const backNeedle = leg === 'off' ? 'state: not signed in' : '↵ pick · esc back'
    const sends: Send[] = [
      { ...faceGate(click, 'face'), targetText: 'Logins/Keys' },
      gate('❯ Logins/Keys', '\r'),
      { ...gate('↵ sign in · tab to search · esc back', click, 'landed'), targetText: GEMINI_ROW },
      gate(`❯ ${GEMINI_ROW}`, '\r'),
      gate(PLAN_ROW, '\r', 'card'),
      witness(answerNeedle, 'answer'),
      gate(answerNeedle, ESC),
      witness(backNeedle, 'after'),
    ]
    const out = join(ROOT, `${id}.json`)
    const cfg = join(ROOT, `${id}.cfg.json`)
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols, rows, total: 360, sends, readyText: backNeedle, stableTicks: 3, out }))
    const hitsBefore = fixture.hits.length
    const result = await capture(cfg, env, vshotBudgetMs(180_000))
    await endOwnedDaemon(home)
    const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { grid: Grid; marks?: Array<{ label: string; grid: Grid }> } : null
    const marks = new Map(captured?.marks?.map(m => [m.label, textOf(m.grid)]) ?? [])
    const excerpt = (text: string): string => text.split('\n').filter(l => l.trim()).slice(0, 12).join('\n')
    if (FRAMES) {
      mkdirSync(FRAMES, { recursive: true })
      if (captured) writeFileSync(join(FRAMES, `${id}.json`), JSON.stringify(captured))
      for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${id}-${mark}.txt`), text + '\n')
    }
    const hits = fixture.hits.slice(hitsBefore)
    const browserSaw = existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n').filter(Boolean) : []
    check(`${id}: every send delivered`, result.status === 0, `${result.stderr.slice(-800)} · the capture engine exited early or hit its wall; a gate text it awaited never painted; rerun with --frames <dir> and read the marks`)
    const card = marks.get('card') ?? ''
    check(`${id}: Logins → Google Gemini shows the Sign in with Google row where it stands, first on the card`, card.includes(PLAN_ROW) && card.indexOf(PLAN_ROW) < card.indexOf('API key — the easiest'), excerpt(card))
    const answer = rightPane(marks.get('answer') ?? '')
    if (leg === 'off') {
      const words = `Sign in with Google is off: Google's terms do not permit a third-party tool to use it. To turn it on at your own risk, set credentials.googleSignInAtOwnRisk to true in ${join(home, 'settings.json')}. A Gemini API key works today.`
      check(`${id}: picking it answers the one message on the screen (read with the pane's wraps taken out, a long scratch path wraps inside itself)`, answer.replace(/\s+/g, '').includes(words.replace(/\s+/g, '')), `${excerpt(marks.get('answer') ?? '')} · the words are googleSignInOffWords in src/models/roads/gemini/googleSignIn.ts and the door is startHandlesRunOf in src/screen/boot-face/logins/runs.ts`)
      check(`${id}: no browser opened, nothing was sent, the stored sign-in is on disk byte for byte`, browserSaw.length === 0 && hits.length === 0 && readFileSync(join(home, '.gemini-auth.json'), 'utf8') === STORED_PLAN && !existsSync(join(home, '.antigravity-client-contract.json')), `browser ${JSON.stringify(browserSaw)} · stand-in ${JSON.stringify(hits)} · the off road must start nothing: beginGeminiPlanBrowserConnect in src/models/roads/gemini/geminiAccounts.ts`)
    } else {
      check(`${id}: with the setting on, picking it begins the sign-in: the wait pane with the address`, answer.includes("Sign in with Google: Google's sign-in page opens in your browser") && answer.includes('If nothing opened, visit:') && answer.includes(`${base}/auth?`), `${excerpt(marks.get('answer') ?? '')} · the wait pane is the gemini-plan leg in src/screen/boot-face/logins/flowLines.ts`)
      check(`${id}: the browser was handed the stand-in's authorize address, and the only request was the manifest read at the stand-in`, browserSaw.length === 1 && browserSaw[0]!.startsWith(`${base}/auth?`) && hits.every(hit => hit.startsWith('GET /manifest/')), `browser ${JSON.stringify(browserSaw)} · stand-in ${JSON.stringify(hits)}`)
    }
    check(`${id}: esc leaves the Logins screen standing`, flat(marks.get('after') ?? '').includes('Google Gemini'), excerpt(marks.get('after') ?? ''))
  }
} finally {
  fixture.close()
  rmSync(ROOT, { recursive: true, force: true })
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
