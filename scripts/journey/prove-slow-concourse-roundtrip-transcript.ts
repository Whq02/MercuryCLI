#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'

const driver = posixCaptureDriverOrSkip('concourse-roundtrip-transcript')
const REPO = path.resolve(import.meta.dir, '../..')
const DIST = path.join(REPO, 'dist/mercury.mjs')
const VSHOT = path.join(REPO, 'scripts/ui/vshot.py')
const BUN = process.env.BUN || Bun.which('bun') || process.execPath

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

if (!existsSync(DIST)) {
  console.log('FAIL dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const RUN_HOME = path.join(realpathSync(tmpdir()), `mercury-roundtrip-${process.pid}`)
const WORK = path.join(RUN_HOME, 'work')
const PROBE_KEY = 'sk-ant-roundtrip-probe-key'
rmSync(RUN_HOME, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })
writeFileSync(
  path.join(RUN_HOME, '.mercury.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    showCritter: true,
    lastOnboardingVersion: '99.0.0',
    numStartups: 10,
    theme: 'dark',
    projects: { [WORK]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    customApiKeyResponses: { approved: [PROBE_KEY.slice(-20)], rejected: [] },
    switchboardCapacity: { askedAt: Date.now(), allowed: true, recommendedSeats: 5 },
  }),
)
writeFileSync(path.join(RUN_HOME, 'settings.json'), JSON.stringify({}))

const captureFile = path.join(RUN_HOME, 'wire.jsonl')
writeFileSync(captureFile, '')
const fixture = spawn(BUN, ['run', path.join(import.meta.dir, 'roundtrip-fixture-server.ts'), captureFile], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
const port = await new Promise<number>((resolve, reject) => {
  const killer = setTimeout(() => reject(new Error('fixture never printed PORT')), 15_000)
  let buffer = ''
  fixture.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const m = /PORT (\d+)/.exec(buffer)
    if (m) {
      clearTimeout(killer)
      resolve(Number(m[1]))
    }
  })
  fixture.on('exit', code => reject(new Error(`fixture exited early (${code})`)))
}).catch(err => {
  console.log(`FAIL ${String(err)}`)
  process.exit(1)
})
const base = `http://127.0.0.1:${port}`

const reap = (): void => {
  try {
    fixture.kill('SIGTERM')
  } catch {
  }
  if (failures === 0) {
    try {
      rmSync(RUN_HOME, { recursive: true, force: true })
    } catch {
    }
  } else {
    console.log(`[forensics] world kept: ${RUN_HOME}`)
  }
}
process.on('exit', reap)

console.log('============================================================')
console.log(' concourse round trip — the newest reply row on trial')
console.log('============================================================')

const ALPHA_TAIL = 'ALPHA-TAIL-DONE'
const TERRA = 'SIGMA-TERRA-9'
const out = path.join(RUN_HOME, 'grid.json')
const tee = path.join(RUN_HOME, 'frames.tee')
const cfg = {
  argv: ['node', DIST],
  cwd: WORK,
  sends: [
    { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { requireAwait: true, minTick: 10, awaitText: '? for shortcuts', data: 'run the alpha turn\r' },
    { requireAwait: true, minTick: 5, awaitText: 'SIGMA-ALPHA-7', data: '/model gpt-5.6-sol\r' },
    { requireAwait: true, minTick: 10, awaitText: ALPHA_TAIL, data: 'run the terra turn\r' },
    { requireAwait: true, minTick: 10, awaitText: TERRA, awaitSettleTicks: 5, data: '/concourse\r' },
    { requireAwait: true, awaitText: 'status & title', awaitSettleTicks: 30, data: '\x1b' },
  ],
  readyText: ['? for shortcuts'],
  stableTicks: 6,
  total: 400,
  cols: 140,
  rows: 40,
  out,
}
const cfgPath = path.join(RUN_HOME, 'cfg.json')
writeFileSync(cfgPath, JSON.stringify(cfg))

const childEnv: NodeJS.ProcessEnv = {
  ...process.env,
  VSHOT_TEE: tee,
  MERCURY_CONFIG_DIR: RUN_HOME,
  ANTHROPIC_API_KEY: PROBE_KEY,
  ANTHROPIC_BASE_URL: base,
  OPENAI_API_KEY: 'sk-test-roundtrip-openai',
  MERCURY_OPENAI_API_BASE: `${base}/openai/v1`,
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_BOOT_PREFLIGHT: '0',
  MERCURY_LIVE_GLYPHS: '0',
  MERCURY_CRITTER_GAZE: '0',
  MERCURY_TURN_RECEIPT: '0',
  MERCURY_VERIFY_EVIDENCE: '0',
  MERCURY_HEALTH_STATE_DIR: path.join(RUN_HOME, 'health-state'),
  MERCURY_DAEMON_DIR: path.join(RUN_HOME, 'daemon'),
  MERCURY_HOME: path.join(RUN_HOME, 'proof-home'),
}
delete childEnv.NODE_ENV
delete childEnv.ANTHROPIC_AUTH_TOKEN

const res = spawnSync(driver.python, [VSHOT, cfgPath], {
  encoding: 'utf-8',
  timeout: vshotBudgetMs(240_000),
  cwd: WORK,
  env: childEnv,
})
let gridText = ''
if (existsSync(out)) {
  const payload = JSON.parse(readFileSync(out, 'utf8')) as { grid: Array<Array<{ c: string }>> }
  gridText = payload.grid.map(r => r.map(c => c.c || ' ').join('')).join('\n')
}

const CENSUS = `
import struct
import pyte
screen = pyte.Screen(140, 40)
stream = pyte.ByteStream(screen)
board_with_reply = 0
board_frames = 0
with open(${JSON.stringify(tee)}, 'rb') as f:
    cur = None
    def census():
        global board_with_reply, board_frames
        rows = screen.display
        board = any('status & title' in r for r in rows)
        if board:
            board_frames += 1
            if any(${JSON.stringify(TERRA)} in r for r in rows):
                board_with_reply += 1
    while True:
        hdr = f.read(8)
        if len(hdr) < 8:
            break
        tick, n = struct.unpack('>II', hdr)
        data = f.read(n)
        if cur is not None and tick != cur:
            census()
        cur = tick
        stream.feed(data)
    census()
print(f'BOARD {board_frames} WITHREPLY {board_with_reply}')
`
const census = spawnSync(driver.python, ['-c', CENSUS], { encoding: 'utf-8', timeout: vshotBudgetMs(120_000) })
const m = /BOARD (\d+) WITHREPLY (\d+)/.exec(census.stdout ?? '')
const boardFrames = m ? Number(m[1]) : -1
const boardWithReply = m ? Number(m[2]) : -1

{
  type WireRow = { kind: string; model?: string; at: number }
  const wire: WireRow[] = existsSync(captureFile)
    ? readFileSync(captureFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l) as WireRow)
    : []
  const openaiTurns = wire.filter(r => r.kind === 'openai')
  const anthropicMainTurns = wire.filter(r => r.kind === 'anthropic' && !String(r.model ?? '').includes('haiku'))
  check(
    'R0 the terra turn reached the OpenAI lane (the fixture served POST /responses once)',
    openaiTurns.length === 1,
    `wire: ${wire.map(r => `${r.kind}${r.model ? `:${r.model}` : ''}`).join(' · ') || '(no wire log)'} | fix: after /model gpt-5.6-sol the next turn must go to the OpenAI lane exactly once; read the wire log ${captureFile} and the kept world named under [forensics]`,
  )
  check(
    'R0 the previous provider served ONE main turn (alpha) — the switched turn never rode it',
    anthropicMainTurns.length === 1,
    `anthropic main-model requests: ${anthropicMainTurns.length} | fix: the alpha turn must be the only main-model request on the previous provider; the switched turn must not go out on it (read ${captureFile})`,
  )
}
check(
  'R1 the newest assistant reply survived the round trip (painted after esc)',
  gridText.includes(TERRA),
  `vshot status=${res.status}\n${gridText.split('\n').slice(-16).join('\n')}\nfix: after /concourse and esc the newest reply must paint again; grid at ${out}, frames at ${tee}, stderr: ${(res.stderr ?? '').slice(-400)}`,
)
check('R2 the ctx meter did not reset to em-dash', !/ctx — /.test(gridText), gridText.split('\n').filter(l => l.includes('ctx')).join('\n') + ' | fix: the ctx meter must keep its token count after the concourse round trip; grid at ' + out)
check(
  "R3 the board's live viewer painted the main Chat transcript (no blank mirror)",
  boardFrames > 0 && boardWithReply > 0,
  `board frames=${boardFrames} with reply=${boardWithReply} census='${(census.stdout ?? census.stderr ?? '').trim()}' | fix: the board frames (SESSIONS) must show the ${TERRA} reply in the live viewer; see SessionMirror in src/screen/concourse/SessionMirror.tsx and useWorkerTranscriptFold in src/screen/concourse/workerTranscriptFold.ts, frames at ${tee}`,
)

{
  const projectsDir = path.join(RUN_HOME, 'projects')
  let hit = false
  let scanned = 0
  if (existsSync(projectsDir)) {
    for (const dir of readdirSync(projectsDir)) {
      const full = path.join(projectsDir, dir)
      for (const file of readdirSync(full)) {
        if (!file.endsWith('.jsonl')) continue
        scanned++
        if (readFileSync(path.join(full, file), 'utf8').includes(TERRA)) hit = true
      }
    }
  }
  check('R4 the reply text is in the persisted session log', hit, `${scanned} transcript file(s) scanned under ${projectsDir} | fix: the reply ${TERRA} must be appended to the session transcript .jsonl under projects/ before the turn ends`)
}

console.log(failures === 0 ? '\nprove-concourse-roundtrip-transcript: ALL LAWS HOLD' : `\nprove-concourse-roundtrip-transcript: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
