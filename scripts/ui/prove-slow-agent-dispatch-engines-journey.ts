#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { posixCaptureDriverOrSkip, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'

const driver = posixCaptureDriverOrSkip('agent-dispatch-engines-journey')

let failures = 0
const enginesJourneyFailHint = 'to fix, change the /logins zai save in storeZaiApiKeyLogin (receipt text, models-list proof, key file) in src/models/roads/zai/zaiLogin.ts or the key prompt in src/models/sign-in/flow-cards/ZaiConnect.tsx; rebuild with bun run build.ts if dist/mercury.mjs is stale'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} · ` : ''}${enginesJourneyFailHint}` : ''}`)
}

const ROOT = join(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  skipProof('agent-dispatch-engines-journey', 'dist/mercury.mjs absent — build first (the gate prebuilds)')
}

const KEY = 'zai-journey-proof-key-123456'
const modelsListReads: string[] = []
const zaiFixture = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && path === '/v4/models') {
      modelsListReads.push(request.headers.get('authorization') ?? '')
      return Response.json({ object: 'list', data: [{ id: 'glm-5.3', object: 'model', owned_by: 'zai' }, { id: 'glm-5.3-flash', object: 'model', owned_by: 'zai' }] })
    }
    return Response.json({ error: { code: '404', message: 'unexpected fixture road' } }, { status: 404 })
  },
})

interface CaptureResult {
  text: string
  flat: string
  sends: number
  receipts: number
  marks: Record<string, string>
}

function runVshot(cfgPath: string, env: Record<string, string>): Promise<string> {
  return new Promise(resolve => {
    const child = spawn(driver.python, [join(ROOT, 'scripts', 'ui', 'vshot.py'), cfgPath], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    const wall = setTimeout(() => { stderr += '\ncapture deadline exceeded'; child.kill('SIGKILL') }, vshotBudgetMs(180_000))
    child.on('error', err => {
      clearTimeout(wall)
      resolve(String(err))
    })
    child.on('close', code => {
      clearTimeout(wall)
      resolve(code === 0 ? '' : (stderr.trim() || `vshot exited ${code}`))
    })
  })
}

async function capture(cfg: Record<string, unknown>, env: Record<string, string>): Promise<CaptureResult> {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-journey-cfg-'))
  const cfgPath = join(dir, 'cfg.json')
  const outPath = join(dir, 'grid.json')
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, out: outPath }))
  type Grid = Array<Array<{ c?: string }>>
  const gridText = (grid: Grid): string =>
    grid
      .map(row => row.map(c => (typeof c === 'object' && c !== null ? (c.c ?? ' ') : String(c))).join('').trimEnd())
      .join('\n')
  type Payload = { grid: Grid; sendReceipts?: unknown[]; marks?: Array<{ label: string; grid: Grid }> }
  const refusal = await runVshot(cfgPath, env)
  if (refusal !== '') {
    console.log(`  [FAIL] the capture settled — ${refusal.split('\n')[0]} · a send awaited text that never painted, so compare the frames printed below with the awaitText of the send in this file that was not delivered, and rebuild with bun run build.ts if dist/mercury.mjs is stale`)
    if (existsSync(outPath)) {
      const partial = JSON.parse(readFileSync(outPath, 'utf8')) as Payload
      for (const m of partial.marks ?? []) {
        console.log(`\n── the ${m.label} frame (mark) ──`)
        for (const row of gridText(m.grid).split('\n')) console.log(`│ ${row}`)
      }
      console.log(`\n── the final grid (${Array.isArray(partial.sendReceipts) ? partial.sendReceipts.length : 0} of ${Array.isArray(cfg.sends) ? cfg.sends.length : 0} sends delivered) ──`)
      for (const row of gridText(partial.grid).split('\n')) console.log(`│ ${row}`)
    }
    process.exit(1)
  }
  const payload = JSON.parse(readFileSync(outPath, 'utf8')) as Payload
  const text = gridText(payload.grid)
  const marks: Record<string, string> = {}
  for (const m of payload.marks ?? []) marks[m.label] = gridText(m.grid).replace(/\s+/g, ' ')
  return {
    text,
    flat: text.replace(/\s+/g, ' '),
    marks,
    sends: Array.isArray(cfg.sends) ? cfg.sends.length : 0,
    receipts: Array.isArray(payload.sendReceipts) ? payload.sendReceipts.length : 0,
  }
}

function seedHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'orbit-journey-home-'))
  writeFileSync(
    join(home, '.config.json'),
    JSON.stringify({
      theme: 'dark',
      hasCompletedOnboarding: true,
      showCritter: true,
      projects: { [ROOT]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      ...(process.env.ANTHROPIC_API_KEY
        ? { customApiKeyResponses: { approved: [process.env.ANTHROPIC_API_KEY.slice(-20)], rejected: [] } }
        : {}),
    }),
  )
  return home
}

function baseEnv(home: string): Record<string, string> {
  return {
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_CRITTER_GAZE: '0',
    OPENAI_API_KEY: '',
    MERCURY_ZAI_API_BASE: `http://127.0.0.1:${zaiFixture.port}/v4`,
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
  }
}

console.log('============================================================')
console.log(' engines setup journey (real PTY, hermetic)')
console.log('============================================================')

{
  const home = seedHome()
  const env = baseEnv(home)
  const { text, sends, receipts, marks } = await capture(
    {
      cols: 80,
      rows: 72,
      total: 200,
      argv: ['node', DIST],
      sends: [
        { data: '\r', atTick: 999, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, requireAwait: true, minTick: 8, awaitSettleTicks: 3, awaitStableTicks: 3 },
        { data: '\r', atTick: 999, awaitText: '1 session on', requireAwait: true, repeatEveryTicks: 5 },
        { data: '/logins zai\r', atTick: 999, awaitText: '1 session on', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
        { data: '\r', atTick: 999, awaitText: 'GLM (Z.AI)', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
        { data: '\r', atTick: 999, awaitText: 'GLM Coding Plan key', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
        { data: KEY, atTick: 999, awaitText: 'Key:', requireAwait: true, minTick: 2, awaitSettleTicks: 2 },
        { data: '\r', afterPrevTicks: 4 },
        { data: '\r', atTick: 999, awaitText: 'press Enter to continue', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'receipt' },
        { data: 'Q', atTick: 999, awaitText: 'stored (auth-scoped, mode 600)', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'report' },
      ],
      readyText: ['stored (auth-scoped, mode 600)'],
      stableTicks: 6,
    },
    env,
  )
  console.log('\nkey journey — /logins zai, default-on engines')
  check('first paint unregressed: every send became due (the composer painted its placeholder)', sends > 0 && receipts === sends)
  check('save receipt names the auth-scoped store', (marks.receipt ?? '').includes('GLM Coding Plan key stored (auth-scoped, mode 600)'), (marks.receipt ?? '(no receipt frame)').slice(0, 200))
  check('the key was proven on the loopback models list with the pasted value as the bearer before it was stored, and the receipt counts the two GLM models listed', modelsListReads.length >= 1 && modelsListReads.every(bearer => bearer === `Bearer ${KEY}`) && (marks.receipt ?? '').includes('2 GLM models listed for the key'), `${modelsListReads.length} list read(s) · ${(marks.receipt ?? '').slice(0, 200)}`)
  check('the key VALUE never survives to the final grid', !text.includes(KEY))
  const report = marks.report ?? ''
  check('the receipt lands on the chat as the one-line notice, the store named, the value absent', report.includes('GLM Coding Plan key stored (auth-scoped, mode 600)') && !report.includes(KEY), report ? report.slice(0, 200) : '(no report frame)')
  check('FIRST-KEY-KEPT: the post-receipt keypress landed in the composer', /❯ *Q/.test(text))

  const secretsPath = join(home, '.provider-secrets.json')
  check('stored file exists under the scratch auth scope', existsSync(secretsPath))
  if (existsSync(secretsPath)) {
    check('stored file mode 600', (statSync(secretsPath).mode & 0o777) === 0o600, (statSync(secretsPath).mode & 0o777).toString(8))
    check('stored file holds the key (round-trip)', readFileSync(secretsPath, 'utf8').includes(KEY))
  }
  if (failures > 0) {
    console.log('\n── the report frame (mark) ──')
    console.log(report ? report.slice(0, 1200) : '(no report frame)')
    console.log('\n── the final grid ──')
    for (const row of text.split('\n')) console.log(`│ ${row}`)
  }
}


zaiFixture.stop(true)
console.log('\n' + '═'.repeat(76))
if (failures === 0) console.log('ENGINES JOURNEY GREEN')
else console.log(`${failures} ENGINES JOURNEY CHECK(S) FAILED`)
console.log('═'.repeat(76))
process.exit(failures === 0 ? 0 : 1)
