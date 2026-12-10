#!/usr/bin/env bun
// gate-watch: src/engine/loop/turn/turnHistory.ts src/engine/loop/turn/noToolReply.ts src/engine/loop/turn/afterTools.ts src/engine/loop/turn/makeRequest.ts src/engine/loop/turn/readStream.ts src/engine/turn-entry/stopHooks.ts src/models/roads/anthropic/prefixLedger.ts src/models/roads/anthropic/thinkingBinding.ts scripts/lib/fixtureApi.ts
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bootLead, closeWorld, DIST, NODE } from '../crew/crew-world.ts'
import { seedFirstRun, FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { handoffTurn, isHandoffRequest, startFixtureApi, type CapturedRequest } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const MODEL = 'claude-opus-5-5'
const WHERE =
  'every row joining a turn history must go through appendTurnHistoryRow (src/engine/loop/turn/turnHistory.ts) so live wire history and resumed disk history never diverge; prefixLedger.ts must not flag kept-on-wire dropped_thinking as removed reasoning; retractDiscardedAttempt must not count discarded stream attempts; and end_user_binding_mismatch / organization_binding_mismatch are lawful account switches (info, never warn, counted apart from Mercury rewrites)'

let failures = 0
let checks = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}

type Body = { model?: string; system?: unknown; tools?: unknown; messages?: Array<{ role?: string; content?: unknown }> }

function withoutCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCacheControl)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'cache_control') continue
      out[k] = k === 'input' || k === 'input_schema' ? v : withoutCacheControl(v)
    }
    return out
  }
  return value
}

function thinkingBlocksOf(body: Body): number {
  let count = 0
  for (const row of body.messages ?? []) {
    if (!Array.isArray(row.content)) continue
    for (const block of row.content as Array<{ type?: string }>) {
      if (block.type === 'thinking' || block.type === 'redacted_thinking') count++
    }
  }
  return count
}

function prefixDiff(before: Body, after: Body): string | null {
  if (JSON.stringify(withoutCacheControl(before.system)) !== JSON.stringify(withoutCacheControl(after.system))) {
    return 'system differs'
  }
  if (JSON.stringify(withoutCacheControl(before.tools)) !== JSON.stringify(withoutCacheControl(after.tools))) {
    return 'tools differs'
  }
  const pm = before.messages ?? []
  const cm = after.messages ?? []
  if (cm.length < pm.length) return `messages shrank (${pm.length} -> ${cm.length})`
  for (let i = 0; i < pm.length; i++) {
    const a = JSON.stringify(withoutCacheControl(pm[i]))
    const b = JSON.stringify(withoutCacheControl(cm[i]))
    if (a !== b) return `messages[${i}] differs: before=${a.slice(0, 180)} after=${b.slice(0, 180)}`
  }
  return null
}

function readLedger(configDir: string): Record<string, any> | null {
  const path = join(configDir, 'preserved-thinking.json')
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>
}

function healthRow(stdout: string, id: string): { id: string; status: string; evidence: string; detail?: string; fix?: string } | undefined {
  const parsed = JSON.parse(stdout) as { sections?: Array<{ checks?: Array<{ id: string; status: string; evidence: string; detail?: string; fix?: string }> }> }
  for (const sec of parsed.sections ?? []) {
    const hit = sec.checks?.find(c => c.id === id)
    if (hit !== undefined) return hit
  }
  return undefined
}

async function runCli(
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 90_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return await new Promise((resolveRun, rejectRun) => {
    const child = spawn(NODE, [DIST, ...argv], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectRun(new Error(`timeout running mercury ${argv.join(' ')}\nstdout: ${stdout.slice(-800)}\nstderr: ${stderr.slice(-800)}`))
    }, timeoutMs)
    child.stdout.on('data', d => { stdout += d.toString('utf8') })
    child.stderr.on('data', d => { stderr += d.toString('utf8') })
    child.on('error', err => { clearTimeout(timer); rejectRun(err) })
    child.on('close', code => { clearTimeout(timer); resolveRun({ code: code ?? -1, stdout, stderr }) })
  })
}

function sessionIdFromRows(stdout: string): string | null {
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    try {
      const frame = JSON.parse(line) as { session_id?: string; sessionId?: string }
      if (typeof frame.session_id === 'string' && frame.session_id.length > 0) return frame.session_id
      if (typeof frame.sessionId === 'string' && frame.sessionId.length > 0) return frame.sessionId
    } catch {}
  }
  return null
}

function baseEnv(dir: string, config: string, fixtureUrl: string): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    PATH: process.platform === 'win32' ? `${dirname(NODE)};${process.env.PATH ?? ''}` : `/usr/bin:/bin:${dirname(NODE)}`,
    TERM: 'dumb',
    MERCURY_CONFIG_DIR: config,
    MERCURY_DAEMON_DIR: join(dir, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_THINKING_BINDING: 'drop_block',
    BROWSER: '/usr/bin/true',
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: fixtureUrl,
    TMPDIR: tmpdir(),
  }
}

const mainReqs = (reqs: CapturedRequest[]): Body[] => reqs.filter(r => !isHandoffRequest(r)).map(r => r.body as Body)

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — prove-slow-kept-thinking-on-resume exceeded 240s')
  process.exit(1)
}, 240_000)
guard.unref?.()

section('Leg 1 (Class 3): stopHooks wire-bearing rows + mid-turn queued_command + ResumeCrewmate')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class3-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const settingsPath = join(config, 'settings.json')
  const prevSettings = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>) : {}
  const LEAD = 'claude-fable-5-1'
  const WORKER = MODEL
  const hookStarted = join(dir, 'hook-started')
  const hookGo = join(dir, 'hook-go')
  writeFileSync(
    settingsPath,
    JSON.stringify({
      ...prevSettings,
      events: {
        hooks: {
          'turn.answer': [
            {
              name: 'answer-note',
              run: `INPUT=$(cat); if echo "$INPUT" | grep -q "WORKER-FIRST-PART"; then touch '${hookStarted}'; while [ ! -f '${hookGo}' ]; do sleep 0.05; done; printf '{"context":"turn.answer hook context note"}'; fi`,
              timeout: 30,
            },
          ],
        },
      },
    }),
  )
  const fixture = await startFixtureApi(
    [
      {
        kind: 'tool_use',
        name: 'Crewmate',
        id: 'spawn_c3',
        input: {
          name: 'worker',
          description: 'Class 3 worker',
          prompt: 'Run the verification command and report.',
          model: WORKER,
          run_in_background: true,
        },
        thinking: 'lead spawn worker',
        model: LEAD,
        whenModel: LEAD,
      },
      {
        kind: 'tool_use',
        name: 'Bash',
        id: 'lead_wait_hook',
        input: { command: `while [ ! -f '${hookStarted}' ]; do sleep 0.05; done; echo HOOK_READY`, description: 'wait for worker stopHook' },
        thinking: 'lead waits for worker stopHook',
        model: LEAD,
        whenModel: LEAD,
      },
      {
        kind: 'tool_use',
        name: 'CrewBoard',
        id: 'lead_post_midturn',
        input: { op: 'post', kind: 'ask', mentions: ['worker'], text: '@worker Mid-turn board check right during stopHooks.' },
        thinking: 'lead posts mid-turn to worker',
        model: LEAD,
        whenModel: LEAD,
      },
      {
        kind: 'tool_use',
        name: 'Bash',
        id: 'lead_release',
        input: { command: `touch '${hookGo}'`, description: 'release worker stopHook' },
        thinking: 'lead releases worker stopHook',
        model: LEAD,
        whenModel: LEAD,
      },
      { kind: 'text', text: 'LEAD-TURN-1-DONE', thinking: 'lead waits for worker 1', model: LEAD, whenModel: LEAD },
      {
        kind: 'tool_use',
        name: 'ResumeCrewmate',
        id: 'lead_resume_worker',
        input: { to: 'worker', message: 'Final follow-up after disk resume.' },
        thinking: 'lead resumes worker',
        model: LEAD,
        whenModel: LEAD,
      },
      { kind: 'text', text: 'LEAD-TURN-2-DONE', thinking: 'lead waits for worker 2', model: LEAD, whenModel: LEAD },
      { kind: 'text', text: 'LEAD-ALL-DONE', thinking: 'lead all done', model: LEAD, whenModel: LEAD },

      {
        kind: 'tool_use',
        name: 'Bash',
        id: 'worker_masked_check',
        input: { command: 'bun test 2>&1 | cat || true', description: 'masked check triggers unscoredVerification' },
        thinking: 'worker turn 1 reasoning',
        model: WORKER,
        whenModel: WORKER,
      },
      { kind: 'text', text: 'WORKER-FIRST-PART', thinking: 'worker turn 2 reasoning', model: WORKER, whenModel: WORKER },
      { kind: 'text', text: 'WORKER-QUEUED-PART', thinking: 'worker turn 3 reasoning', model: WORKER, whenModel: WORKER },
      { kind: 'text', text: 'WORKER-RESUMED-PART', thinking: 'worker turn 4 reasoning', model: WORKER, whenModel: WORKER },
      handoffTurn(),
      handoffTurn(),
    ],
    { bindingCheck: true },
  )
  const env = baseEnv(dir, config, fixture.url)
  const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
  const session = bootLead(world, ['--sovereign'], ['Crewmate', 'ResumeCrewmate', 'CrewBoard', 'Bash'])
  try {
    session.submit('Spawn worker, send mid-turn board post while it checks, then resume it when done.', 'p1')
    await session.waitFor('worker completed resumed turn', () => {
      const wReqs = fixture.messageRequests().filter(r => !isHandoffRequest(r) && (r.body as Body).model === WORKER)
      return wReqs.length >= 4 && session.stdout().includes('LEAD-ALL-DONE')
    }, 90_000)
    check('class3: live session with crewmate resume ends cleanly', (await session.end()) === 0, session.stderr().slice(-400))
    const wReqs = fixture
      .messageRequests()
      .filter(r => !isHandoffRequest(r) && (r.body as Body).model === WORKER)
      .map(r => r.body as Body)
    const lastLive = wReqs[2]
    const firstResumed = wReqs[3]
    const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing worker requests (${wReqs.length})`
    check('class3: resumed crewmate request matches live prefix byte for byte (stopHooks rows carried identically)', diff === null, diff ?? '')
    check('class3: resumed crewmate request keeps every prior thinking block (>= 3)', firstResumed !== undefined && thinkingBlocksOf(firstResumed) >= 3, JSON.stringify({ thinking: firstResumed ? thinkingBlocksOf(firstResumed) : 0 }))
    const ledger = readLedger(config)
    check('class3: preserved-thinking ledger records nothing (0 drops, no rewrite)', ledger === null, JSON.stringify(ledger))
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}

section('Leg 2 (Class 4): noToolReply nudges (announcedStepNudge, maxOutputTokens, emptyReply) + resume')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class4-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: "I'll inspect README.md next to verify the contents.", stopReason: 'end_turn', thinking: 'class4 announced reasoning', model: MODEL },
      { kind: 'text', text: 'Partial answer cut at ceiling', stopReason: 'max_tokens', thinking: 'class4 max_tokens reasoning', model: MODEL },
      { kind: 'text', text: '', stopReason: 'end_turn', model: MODEL },
      { kind: 'text', text: 'NUDGES-COMPLETE', stopReason: 'end_turn', thinking: 'class4 settled reasoning', model: MODEL },
      { kind: 'text', text: 'RESUMED-CLASS4-DONE', stopReason: 'end_turn', thinking: 'class4 resumed reasoning', model: MODEL },
      handoffTurn(),
      handoffTurn(),
    ],
    { bindingCheck: true },
  )
  const env = baseEnv(dir, config, fixture.url)
  try {
    const first = await runCli(['run', '--sovereign', '--model', MODEL, '--format', 'rows', 'Check the repo and answer.'], project, env)
    const sid = sessionIdFromRows(first.stdout)
    const liveCount = mainReqs(fixture.messageRequests()).length
    check('class4: initial headless run completes all nudges', first.code === 0 && liveCount === 4 && sid !== null, JSON.stringify({ code: first.code, liveCount, sid, stderr: first.stderr.slice(-300) }))
    if (sid !== null) {
      const resumed = await runCli(['run', '--sovereign', '--model', MODEL, '--resume', sid, '--format', 'rows', 'Follow up after resume.'], project, env)
      check('class4: resumed run exits 0', resumed.code === 0, resumed.stderr.slice(-300))
    }
    const all = mainReqs(fixture.messageRequests())
    const lastLive = all[liveCount - 1]
    const firstResumed = all[liveCount]
    const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${liveCount} / ${all.length})`
    check('class4: resumed request matches live prefix byte for byte (all recovery nudges persisted)', diff === null, diff ?? '')
    check('class4: resumed request keeps all 3 prior thinking blocks', firstResumed !== undefined && thinkingBlocksOf(firstResumed) >= 3, JSON.stringify({ thinking: firstResumed ? thinkingBlocksOf(firstResumed) : 0 }))
    const ledger = readLedger(config)
    check('class4: preserved-thinking ledger records nothing (0 drops, no rewrite)', ledger === null, JSON.stringify(ledger))
  } finally {
    await fixture.close()
    removeScratch(dir)
  }
}

section('Leg 3 (Class 5): kept-on-wire dropped_thinking causes no false-positive rewrite')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class5-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const droppedMiddle = [{ type: 'thinking_dropped', reason: 'organization_binding_mismatch', path: 'messages.3.content.0' }]
  const fixture = await startFixtureApi([
    { kind: 'text', text: 'TURN-1', thinking: 'c5 turn 1 intact reasoning', model: MODEL },
    { kind: 'text', text: 'TURN-2', thinking: 'c5 turn 2 dropped reasoning', model: MODEL },
    { kind: 'text', text: 'TURN-3', thinking: 'c5 turn 3 intact reasoning', inputTransformations: droppedMiddle, model: MODEL },
    { kind: 'text', text: 'TURN-4', thinking: 'c5 turn 4 intact reasoning', inputTransformations: droppedMiddle, model: MODEL },
    { kind: 'text', text: 'TURN-5', thinking: 'c5 turn 5 intact reasoning', inputTransformations: droppedMiddle, model: MODEL },
    handoffTurn(),
    handoffTurn(),
  ])
  const env = baseEnv(dir, config, fixture.url)
  const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
  const session = bootLead(world, ['--sovereign', '--model', MODEL], [])
  try {
    for (const n of [1, 2, 3, 4, 5]) {
      session.submit(`Turn ${n}`)
      await session.waitFor(`turn ${n}`, () => session.stdout().includes(`TURN-${n}`), 60_000)
    }
    check('class5: session ends cleanly', (await session.end()) === 0, session.stderr().slice(-300))
    const ledger = readLedger(config)
    check('class5: ledger does NOT report a false-positive rewrite on kept-on-wire dropped_thinking', ledger?.last?.kind !== 'rewrite', JSON.stringify(ledger))
    const health = await runCli(['health', '--json'], project, env)
    const row = healthRow(health.stdout, 'preserved-thinking')
    check('class5: mercury health preserved-thinking does not warn on kept-on-wire dropped block', row !== undefined && row.status !== 'warn', JSON.stringify(row))
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}

section('Leg 4 (Class 6): stream cut after settled partial reasoning (retracted) + continuation + resume')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class6-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: 'TURN-1-OK', thinking: 'c6 turn 1 reasoning', model: MODEL },
      { kind: 'die', settled: [{ thinking: 'discarded attempt reasoning-only' }], deltas: [] },
      { kind: 'text', text: 'TURN-2-RETRIED', thinking: 'c6 turn 2 retried reasoning', model: MODEL },
      { kind: 'die', settled: [{ thinking: 'c6 turn 3 partial reasoning' }], deltas: ['partial-prefix'] },
      { kind: 'text', text: 'TURN-3-CONTINUED', thinking: 'c6 turn 3 continued reasoning', model: MODEL },
      { kind: 'text', text: 'TURN-4-RESUMED', thinking: 'c6 turn 4 resumed reasoning', model: MODEL },
      handoffTurn(),
      handoffTurn(),
    ],
    { bindingCheck: true },
  )
  const env = baseEnv(dir, config, fixture.url)
  const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
  const session = bootLead(world, ['--sovereign', '--model', MODEL], [])
  let sid: string | null = null
  try {
    session.submit('Turn 1')
    await session.waitFor('turn 1', () => session.stdout().includes('TURN-1-OK'), 60_000)
    session.submit('Turn 2 reasoning-only cut')
    await session.waitFor('turn 2 retried', () => session.stdout().includes('TURN-2-RETRIED'), 60_000)
    session.submit('Turn 3 partial-text cut')
    await session.waitFor('turn 3 continued', () => session.stdout().includes('TURN-3-CONTINUED'), 60_000)
    sid = sessionIdFromRows(session.stdout())
    check('class6: live session ends cleanly after both stream-cut recoveries', (await session.end()) === 0, session.stderr().slice(-300))
  } finally {
    await session.terminate()
  }
  const beforeCount = mainReqs(fixture.messageRequests()).length
  if (sid !== null) {
    const resumed = await runCli(['run', '--sovereign', '--model', MODEL, '--resume', sid, '--format', 'rows', 'Turn 4 after resume.'], project, env)
    check('class6: resumed run exits 0', resumed.code === 0, resumed.stderr.slice(-300))
  }
  const all = mainReqs(fixture.messageRequests())
  const lastLive = all[beforeCount - 1]
  const firstResumed = all[beforeCount]
  const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${beforeCount} / ${all.length})`
  check('class6: resumed request matches live prefix byte for byte', diff === null, diff ?? '')
  check('class6: discarded reasoning-only attempt never enters resumed request', firstResumed !== undefined && !JSON.stringify(firstResumed).includes('discarded attempt reasoning-only'), 'discarded reasoning leaked')
  const ledger = readLedger(config)
  check('class6: preserved-thinking ledger records nothing for retracted stream cut and continuation', ledger === null, JSON.stringify(ledger))
  await closeWorld(world)
}

section('Leg 5 (Classes 1 & 2): end_user_binding_mismatch & organization_binding_mismatch are lawful info')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class12-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const fixture = await startFixtureApi([
    { kind: 'text', text: 'T1', thinking: 'c12 t1 reasoning', model: MODEL },
    {
      kind: 'text',
      text: 'T2',
      thinking: 'c12 t2 reasoning',
      inputTransformations: [{ type: 'thinking_dropped', reason: 'end_user_binding_mismatch', path: 'messages.1.content.0' }],
      model: MODEL,
    },
    {
      kind: 'text',
      text: 'T3',
      thinking: 'c12 t3 reasoning',
      inputTransformations: [{ type: 'thinking_dropped', reason: 'organization_binding_mismatch', path: 'messages.3.content.0' }],
      model: MODEL,
    },
    { kind: 'text', text: 'T4-INDUCED', thinking: 'c12 t4 reasoning', model: MODEL },
    handoffTurn(),
    handoffTurn(),
  ])
  const env = baseEnv(dir, config, fixture.url)
  const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
  const session = bootLead(world, ['--sovereign', '--model', MODEL], [])
  try {
    session.submit('Turn 1')
    await session.waitFor('T1', () => session.stdout().includes('T1'), 60_000)
    session.submit('Turn 2')
    await session.waitFor('T2', () => session.stdout().includes('T2'), 60_000)
    session.submit('Turn 3')
    await session.waitFor('T3', () => session.stdout().includes('T3'), 60_000)
    check('class12: session ends cleanly', (await session.end()) === 0, session.stderr().slice(-300))
    const ledger = readLedger(config)
    check(
      'class12: both account/sign-in switches leave longestRun at 0 and unlawful drops at 0',
      ledger !== null &&
        ledger.last?.kind === 'lawful' &&
        ledger.last?.lawful === 'account-switch' &&
        ledger.longestRun === 0 &&
        (ledger.session?.drops ?? 0) === 0 &&
        (ledger.session?.accountSwitches ?? 0) === 2,
      JSON.stringify(ledger),
    )
    const health = await runCli(['health', '--json'], project, env)
    const row = healthRow(health.stdout, 'preserved-thinking')
    check(
      'class12: mercury health reads info in plain words (sign-in/account switch, nothing to do)',
      row !== undefined && row.status === 'info' && /sign-in|account/i.test(row.evidence) && /nothing to do|cannot be sent/i.test(row.evidence),
      JSON.stringify(row),
    )
    const sid = sessionIdFromRows(session.stdout())
    if (sid !== null) {
      const induced = await runCli(
        ['run', '--sovereign', '--model', MODEL, '--resume', sid, '--format', 'rows', 'Turn 4 with induced system edit.'],
        project,
        { ...env, MERCURY_PREFIX_INDUCE_EDIT: 'system' },
      )
      check('class12: induced Mercury rewrite run exits 0', induced.code === 0, induced.stderr.slice(-300))
      const afterHealth = await runCli(['health', '--json'], project, env)
      const warnRow = healthRow(afterHealth.stdout, 'preserved-thinking')
      check(
        'class12: a real Mercury rewrite warns and names the plain-English cause class (system prompt changed)',
        warnRow !== undefined && warnRow.status === 'warn' && warnRow.evidence.includes('system prompt changed'),
        JSON.stringify(warnRow),
      )
    }
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}

console.log(`\nprove-slow-kept-thinking-on-resume: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
