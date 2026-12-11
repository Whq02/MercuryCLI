#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bootLead, closeWorld, DIST, NODE } from '../crew/crew-world.ts'
import { seedFirstRun, FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { handoffTurn, isHandoffRequest, startFixtureApi, type CapturedRequest } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const MODEL = 'claude-opus-5-5'
const WHERE =
  'every row joining a turn history must go through appendTurnHistoryRow (src/engine/loop/turn/turnHistory.ts) so live wire history and resumed disk history never diverge; prefixLedger.ts must not flag kept-on-wire dropped_thinking as removed reasoning; retractDiscardedAttempt must not count discarded stream attempts; compaction side requests must not write the ledger; and end_user_binding_mismatch / organization_binding_mismatch are lawful account switches (info, never warn, never masking a prior fault)'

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

function transcriptsContain(configDir: string, needle: string): boolean {
  const root = join(configDir, 'projects')
  if (!existsSync(root)) return false
  const walk = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (walk(full)) return true
      } else if (entry.name.endsWith('.jsonl')) {
        if (readFileSync(full, 'utf8').includes(needle)) return true
      }
    }
    return false
  }
  return walk(root)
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

section('Leg 2 (Class 4): all noToolReply recovery nudges by name + resume')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-class4-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const chantText = 'Repeating prose sentence of fifty two characters!! '.repeat(12)
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: "I'll inspect README.md next to verify the contents.", stopReason: 'end_turn', thinking: 'c4 announced reasoning', model: MODEL },
      { kind: 'text', text: '', stopReason: 'end_turn', thinking: 'c4 reasoning-only with no visible text', model: MODEL },
      { kind: 'text', text: 'Partial answer cut at ceiling', stopReason: 'max_tokens', thinking: 'c4 max_tokens reasoning', model: MODEL },
      { kind: 'text', text: '', stopReason: 'end_turn', model: MODEL },
      {
        kind: 'stream',
        blocks: [{ type: 'thinking', deltas: ['c4 tool refusal reasoning'] }],
        gapMs: 1,
        stopReason: 'tool_use',
        model: MODEL,
        tools: [{ name: 'Read', input: {}, id: 'bad_json_call', rawInput: '{not valid json' }],
      },
      { kind: 'text', text: chantText, stopReason: 'end_turn', thinking: 'c4 chant reasoning', model: MODEL },
      { kind: 'text', text: 'ALL-NUDGES-COMPLETE', stopReason: 'end_turn', thinking: 'c4 settled reasoning', model: MODEL },
      { kind: 'text', text: 'RESUMED-CLASS4-DONE', stopReason: 'end_turn', thinking: 'c4 resumed reasoning', model: MODEL },
      handoffTurn(),
      handoffTurn(),
    ],
    { bindingCheck: true },
  )
  const env = baseEnv(dir, config, fixture.url)
  try {
    const first = await runCli(['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', '--format', 'rows', 'Check the repo and answer.'], project, env)
    const sid = sessionIdFromRows(first.stdout)
    const liveCount = mainReqs(fixture.messageRequests()).length
    check(
      'class4: initial headless run drives all 6 recovery nudges (announced, reasoning-only, max_tokens, empty, tool-refusal, chant)',
      first.code === 0 && liveCount === 7 && sid !== null,
      JSON.stringify({ code: first.code, liveCount, sid, stderr: first.stderr.slice(-300) }),
    )
    if (sid !== null) {
      const resumed = await runCli(['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', '--resume', sid, '--format', 'rows', 'Follow up after resume.'], project, env)
      check('class4: resumed run exits 0', resumed.code === 0, resumed.stderr.slice(-300))
    }
    const all = mainReqs(fixture.messageRequests())
    const lastLive = all[liveCount - 1]
    const firstResumed = all[liveCount]
    const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${liveCount} / ${all.length})`
    check('class4: resumed request matches live prefix byte for byte across all 6 nudges', diff === null, diff ?? '')
    check(
      'class4: resumed request keeps every live thinking block plus the settled turn block (5)',
      lastLive !== undefined && firstResumed !== undefined && thinkingBlocksOf(firstResumed) === thinkingBlocksOf(lastLive) + 1 && thinkingBlocksOf(firstResumed) === 5,
      JSON.stringify({ live: lastLive ? thinkingBlocksOf(lastLive) : 0, resumed: firstResumed ? thinkingBlocksOf(firstResumed) : 0 }),
    )
    const ledger = readLedger(config)
    check('class4: preserved-thinking ledger records nothing (0 drops, no rewrite)', ledger === null, JSON.stringify(ledger))
  } finally {
    await fixture.close()
    removeScratch(dir)
  }
}

section('Leg 2c: a reply cut at the output ceiling while still thinking, continued twice, then resumed')
{
  const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-cut-'))
  const config = join(dir, 'config')
  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# fixture\n')
  seedFirstRun(config, [project])
  const fixture = await startFixtureApi(
    [
      { kind: 'stream', blocks: [{ type: 'thinking', deltas: ['cut reasoning one'] }], gapMs: 1, stopReason: 'max_tokens', model: MODEL },
      { kind: 'text', text: '', stopReason: 'max_tokens', thinking: 'cut reasoning two', model: MODEL },
      { kind: 'text', text: 'CUT-CONTINUED', stopReason: 'end_turn', thinking: 'cut settled reasoning', model: MODEL },
      { kind: 'text', text: 'CUT-RESUMED', stopReason: 'end_turn', thinking: 'cut resumed reasoning', model: MODEL },
      handoffTurn(),
      handoffTurn(),
    ],
    { bindingCheck: true },
  )
  const env = baseEnv(dir, config, fixture.url)
  try {
    const first = await runCli(['run', '--sovereign', '--model', MODEL, '--format', 'rows', 'Think it through and answer.'], project, env)
    const sid = sessionIdFromRows(first.stdout)
    const liveCount = mainReqs(fixture.messageRequests()).length
    check(
      'cut: a reply cut at the ceiling while thinking is continued, twice, to its answer',
      first.code === 0 && liveCount === 3 && sid !== null && first.stdout.includes('CUT-CONTINUED'),
      JSON.stringify({ code: first.code, liveCount, sid, stderr: first.stderr.slice(-300) }),
    )
    if (sid !== null) {
      const resumed = await runCli(['run', '--sovereign', '--model', MODEL, '--resume', sid, '--format', 'rows', 'Follow up after resume.'], project, env)
      check('cut: resumed run exits 0', resumed.code === 0, resumed.stderr.slice(-300))
    }
    const all = mainReqs(fixture.messageRequests())
    const lastLive = all[liveCount - 1]
    const firstResumed = all[liveCount]
    const cutReplies = (lastLive?.messages ?? []).filter(row => row.role === 'assistant').map(row => (Array.isArray(row.content) ? (row.content as Array<{ type?: string; thinking?: string; text?: string }>) : []))
    check(
      'cut: the live continuation carries both cut replies, each as its reasoning followed by one line that says the output ran out',
      cutReplies.length === 2 &&
        cutReplies.every(blocks => blocks.length === 2 && blocks[0]?.type === 'thinking' && blocks[1]?.type === 'text' && (blocks[1].text ?? '').trim() !== '') &&
        cutReplies[0]?.[0]?.thinking === 'cut reasoning one' &&
        cutReplies[1]?.[0]?.thinking === 'cut reasoning two' &&
        cutReplies[0]?.[1]?.text === cutReplies[1]?.[1]?.text,
      JSON.stringify(cutReplies).slice(0, 600),
    )
    const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${liveCount} / ${all.length})`
    check('cut: resumed request matches live prefix byte for byte', diff === null, diff ?? '')
    check(
      'cut: resumed request keeps both cut reasonings and the settled one (3 thinking blocks)',
      lastLive !== undefined && firstResumed !== undefined && thinkingBlocksOf(lastLive) === 2 && thinkingBlocksOf(firstResumed) === 3,
      JSON.stringify({ live: lastLive ? thinkingBlocksOf(lastLive) : 0, resumed: firstResumed ? thinkingBlocksOf(firstResumed) : 0 }),
    )
    const ledger = readLedger(config)
    check('cut: preserved-thinking ledger records nothing (0 drops, no rewrite)', ledger === null, JSON.stringify(ledger))
  } finally {
    await fixture.close()
    removeScratch(dir)
  }
}
section('Leg 2b (Class 4 tool-loop rows): inline refusal, checkpoint/rewind, drained queue, max_turns closing')
{
  {
    const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-c4-tools-'))
    const config = join(dir, 'config')
    const project = join(dir, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'README.md'), '# fixture\n')
    seedFirstRun(config, [project])
    const fixture = await startFixtureApi(
      [
        {
          kind: 'stream',
          blocks: [{ type: 'thinking', deltas: ['c4b mixed tool reasoning'] }],
          gapMs: 1,
          stopReason: 'tool_use',
          model: MODEL,
          tools: [
            { name: 'Read', input: { file_path: 'README.md' }, id: 'ok_read_1' },
            { name: 'Read', input: {}, id: 'bad_read_1', rawInput: '{broken' },
          ],
        },
        { kind: 'tool_use', name: 'Checkpoint', id: 'cp_1', input: { goal: 'verify checkpoint settle guard' }, thinking: 'c4b checkpoint reasoning', model: MODEL },
        { kind: 'text', text: 'Tried ending with active checkpoint.', stopReason: 'end_turn', thinking: 'c4b pre-guard reasoning', model: MODEL },
        { kind: 'tool_use', name: 'Rewind', id: 'rw_1', input: { report: 'Checked README and verified checkpoint rewind.' }, thinking: 'c4b rewind reasoning', model: MODEL },
        { kind: 'text', text: 'TOOLS-AND-REWIND-DONE', stopReason: 'end_turn', thinking: 'c4b post-rewind reasoning', model: MODEL },
        { kind: 'text', text: 'RESUMED-TOOLS-DONE', stopReason: 'end_turn', thinking: 'c4b resumed reasoning', model: MODEL },
        handoffTurn(),
        handoffTurn(),
      ],
      { bindingCheck: true },
    )
    const env = baseEnv(dir, config, fixture.url)
    try {
      const first = await runCli(
        ['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', 'Checkpoint', 'Rewind', '--format', 'rows', 'Read README and checkpoint/rewind.'],
        project,
        env,
      )
      const sid = sessionIdFromRows(first.stdout)
      const liveCount = mainReqs(fixture.messageRequests()).length
      check(
        'class4b: inline tool refusal + checkpoint_settle_guard + rewind_record all complete',
        first.code === 0 && liveCount === 5 && sid !== null,
        JSON.stringify({ code: first.code, liveCount, sid, stderr: first.stderr.slice(-300) }),
      )
      if (sid !== null) {
        const resumed = await runCli(
          ['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', 'Checkpoint', 'Rewind', '--resume', sid, '--format', 'rows', 'Continue after rewind resume.'],
          project,
          env,
        )
        check('class4b: resumed run after rewind exits 0', resumed.code === 0, resumed.stderr.slice(-300))
      }
      const all = mainReqs(fixture.messageRequests())
      const lastLive = all[liveCount - 1]
      const firstResumed = all[liveCount]
      const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${liveCount} / ${all.length})`
      check('class4b: resumed request matches live prefix byte for byte after inline refusal + checkpoint/rewind', diff === null, diff ?? '')
      const ledger = readLedger(config)
      check('class4b: preserved-thinking ledger records nothing', ledger === null, JSON.stringify(ledger))
    } finally {
      await fixture.close()
      removeScratch(dir)
    }
  }

  {
    const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-c4-maxturns-'))
    const config = join(dir, 'config')
    const project = join(dir, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'README.md'), '# fixture\n')
    seedFirstRun(config, [project])
    const fixture = await startFixtureApi(
      [
        { kind: 'tool_use', name: 'Read', id: 'mt_read', input: { file_path: 'README.md' }, thinking: 'c4mt turn 1 reasoning', model: MODEL },
        { kind: 'text', text: 'CLOSING-TURN-ANSWER', stopReason: 'end_turn', thinking: 'c4mt closing reasoning', model: MODEL },
        { kind: 'text', text: 'RESUMED-AFTER-MAXTURNS', stopReason: 'end_turn', thinking: 'c4mt resumed reasoning', model: MODEL },
        handoffTurn(),
        handoffTurn(),
      ],
      { bindingCheck: true },
    )
    const env = baseEnv(dir, config, fixture.url)
    try {
      const first = await runCli(
        ['run', '--sovereign', '--model', MODEL, '--max-turns', '1', '--allowed-tools', 'Read', '--format', 'rows', 'Read README within one turn.'],
        project,
        env,
      )
      const sid = sessionIdFromRows(first.stdout)
      const liveCount = mainReqs(fixture.messageRequests()).length
      check(
        'class4b-maxturns: closing note turn runs and finishes with turn_limit',
        first.stdout.includes('CLOSING-TURN-ANSWER') && liveCount === 2 && sid !== null,
        JSON.stringify({ code: first.code, liveCount, sid }),
      )
      if (sid !== null) {
        const resumed = await runCli(
          ['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', '--resume', sid, '--format', 'rows', 'Follow up after max_turns resume.'],
          project,
          env,
        )
        check('class4b-maxturns: resumed run exits 0', resumed.code === 0, resumed.stderr.slice(-300))
      }
      const all = mainReqs(fixture.messageRequests())
      const lastLive = all[liveCount - 1]
      const firstResumed = all[liveCount]
      const diff = lastLive && firstResumed ? prefixDiff(lastLive, firstResumed) : `missing requests (${liveCount} / ${all.length})`
      check('class4b-maxturns: resumed request matches live prefix byte for byte (max_turns_closing persisted)', diff === null, diff ?? '')
      const ledger = readLedger(config)
      check('class4b-maxturns: preserved-thinking ledger records nothing', ledger === null, JSON.stringify(ledger))
    } finally {
      await fixture.close()
      removeScratch(dir)
    }
  }

  {
    const dir = mkdtempSync(join(tmpdir(), 'kept-thinking-c4-drain-'))
    const config = join(dir, 'config')
    const project = join(dir, 'project')
    mkdirSync(project)
    writeFileSync(join(project, 'README.md'), '# fixture\n')
    seedFirstRun(config, [project])
    const LEAD = 'claude-fable-5-1'
    const WORKER = MODEL
    const bashStarted = join(dir, 'drain-started')
    const bashGo = join(dir, 'drain-go')
    const fixture = await startFixtureApi(
      [
        {
          kind: 'tool_use',
          name: 'Crewmate',
          id: 'spawn_drain',
          input: { name: 'drainer', description: 'Drain worker', prompt: 'Run bash and answer.', model: WORKER, run_in_background: true },
          thinking: 'lead spawn drainer',
          model: LEAD,
          whenModel: LEAD,
        },
        {
          kind: 'tool_use',
          name: 'Bash',
          id: 'lead_wait_drain',
          input: { command: `while [ ! -f '${bashStarted}' ]; do sleep 0.05; done; echo DRAIN_READY`, description: 'wait for drainer bash' },
          thinking: 'lead waits for drainer',
          model: LEAD,
          whenModel: LEAD,
        },
        {
          kind: 'tool_use',
          name: 'CrewBoard',
          id: 'lead_post_drain',
          input: { op: 'post', kind: 'ask', mentions: ['drainer'], text: '@drainer Board post queued during tool execution.' },
          thinking: 'lead posts while drainer runs bash',
          model: LEAD,
          whenModel: LEAD,
        },
        {
          kind: 'tool_use',
          name: 'Bash',
          id: 'lead_release_drain',
          input: { command: `touch '${bashGo}'`, description: 'release drainer bash' },
          thinking: 'lead releases drainer',
          model: LEAD,
          whenModel: LEAD,
        },
        { kind: 'text', text: 'DRAIN-LEAD-1', thinking: 'lead 1 done', model: LEAD, whenModel: LEAD },
        {
          kind: 'tool_use',
          name: 'ResumeCrewmate',
          id: 'lead_resume_drain',
          input: { to: 'drainer', message: 'Resume after drained queued command.' },
          thinking: 'lead resumes drainer',
          model: LEAD,
          whenModel: LEAD,
        },
        { kind: 'text', text: 'DRAIN-LEAD-2', thinking: 'lead 2 done', model: LEAD, whenModel: LEAD },
        { kind: 'text', text: 'DRAIN-LEAD-ALL', thinking: 'lead all done', model: LEAD, whenModel: LEAD },

        {
          kind: 'tool_use',
          name: 'Bash',
          id: 'drainer_bash',
          input: { command: `touch '${bashStarted}'; while [ ! -f '${bashGo}' ]; do sleep 0.05; done; echo OK`, description: 'gated bash' },
          thinking: 'drainer turn 1 reasoning',
          model: WORKER,
          whenModel: WORKER,
        },
        { kind: 'text', text: 'DRAINER-DONE-1', thinking: 'drainer turn 2 reasoning', model: WORKER, whenModel: WORKER },
        { kind: 'text', text: 'DRAINER-RESUMED', thinking: 'drainer turn 3 reasoning', model: WORKER, whenModel: WORKER },
        handoffTurn(),
        handoffTurn(),
      ],
      { bindingCheck: true },
    )
    const env = baseEnv(dir, config, fixture.url)
    const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
    const session = bootLead(world, ['--sovereign'], ['Crewmate', 'ResumeCrewmate', 'CrewBoard', 'Bash'])
    try {
      session.submit('Spawn drainer and deliver board post mid-tool.', 'p1')
      await session.waitFor('drainer resumed', () => {
        const wReqs = fixture.messageRequests().filter(r => !isHandoffRequest(r) && (r.body as Body).model === WORKER)
        return wReqs.length >= 3 && session.stdout().includes('DRAIN-LEAD-ALL')
      }, 90_000)
      check('class4b-drain: session ends cleanly', (await session.end()) === 0, session.stderr().slice(-300))
      const wReqs = fixture.messageRequests().filter(r => !isHandoffRequest(r) && (r.body as Body).model === WORKER).map(r => r.body as Body)
      const diff = wReqs[1] && wReqs[2] ? prefixDiff(wReqs[1], wReqs[2]) : `missing worker reqs (${wReqs.length})`
      check('class4b-drain: resumed drainer matches live prefix byte for byte (drained_queued_command persisted)', diff === null, diff ?? '')
      const ledger = readLedger(config)
      check('class4b-drain: preserved-thinking ledger records nothing', ledger === null, JSON.stringify(ledger))
    } finally {
      await session.terminate()
      await closeWorld(world)
    }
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

section('Leg 4 (Class 6): discarded attempt with thinking_dropped retracted + continuation + resume')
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
      {
        kind: 'die',
        settled: [{ thinking: 'discarded attempt reasoning-only' }],
        deltas: [],
        inputTransformations: [{ type: 'thinking_dropped', reason: 'prefix_binding_mismatch', path: 'messages.1.content.0' }],
      },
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
    session.submit('Turn 2 reasoning-only cut with spurious drop')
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
  check('class6: discarded attempt wrote no dropped_thinking attachment to transcript', !transcriptsContain(config, 'dropped_thinking'), 'dropped_thinking leaked into transcript')
  const ledger = readLedger(config)
  check('class6: preserved-thinking ledger records nothing for retracted stream cut with spurious drop', ledger === null, JSON.stringify(ledger))
  await closeWorld(world)
}

section('Leg 5 (Classes 1 & 2): lawful info, fault->lawful stays warn, compaction side silent')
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
    {
      kind: 'text',
      text: 'T5-SWITCH-AFTER-FAULT',
      thinking: 'c12 t5 reasoning',
      inputTransformations: [{ type: 'thinking_dropped', reason: 'end_user_binding_mismatch', path: 'messages.7.content.0' }],
      model: MODEL,
    },
    handoffTurn(),
    handoffTurn(),
  ])
  const env = baseEnv(dir, config, fixture.url)
  const world = { dir, config, project, crews: join(dir, 'crews'), fixture, env }
  const session = bootLead(world, ['--sovereign', '--model', MODEL], [])
  try {
    session.submit('Turn 1')
    await session.waitFor('T1', () => session.stdout().includes('"answer":"T1"'), 60_000)
    session.submit('Turn 2')
    await session.waitFor('T2', () => session.stdout().includes('"answer":"T2"'), 60_000)
    session.submit('Turn 3')
    await session.waitFor('T3', () => session.stdout().includes('"answer":"T3"'), 60_000)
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
      const afterSwitch = await runCli(
        ['run', '--sovereign', '--model', MODEL, '--resume', sid, '--format', 'rows', 'Turn 5 lawful switch after fault.'],
        project,
        env,
      )
      check('class12: lawful switch after fault exits 0', afterSwitch.code === 0, afterSwitch.stderr.slice(-300))
      const stayWarnHealth = await runCli(['health', '--json'], project, env)
      const stayWarnRow = healthRow(stayWarnHealth.stdout, 'preserved-thinking')
      const finalLedger = readLedger(config)
      check(
        'class12: a lawful sign-in change after a real fault keeps health status at warn',
        stayWarnRow !== undefined && stayWarnRow.status === 'warn' && (finalLedger?.session?.accountSwitches ?? 0) === 3,
        JSON.stringify({ row: stayWarnRow, ledger: finalLedger }),
      )
    }
  } finally {
    await session.terminate()
    await closeWorld(world)
  }

  {
    const dir2 = mkdtempSync(join(tmpdir(), 'kept-thinking-side-'))
    const config2 = join(dir2, 'config')
    const project2 = join(dir2, 'project')
    mkdirSync(project2)
    writeFileSync(join(project2, 'note.txt'), 'synthetic note for compaction side check\n')
    seedFirstRun(config2, [project2])
    const fixture2 = await startFixtureApi([
      {
        kind: 'tool_use',
        name: 'Read',
        id: 'side_read',
        input: { file_path: 'note.txt' },
        thinking: 'side turn 1 reasoning',
        usage: { input_tokens: 150_000 },
        model: MODEL,
      },
      {
        kind: 'text',
        text: 'Where Work Stands: Read note.txt cleanly.',
        whenBody: 'Produce the summary now.',
        inputTransformations: [{ type: 'thinking_dropped', reason: 'prefix_binding_mismatch', path: 'messages.1.content.0' }],
        model: MODEL,
      },
      { kind: 'text', text: 'POST-COMPACT-DONE', thinking: 'side post-compact reasoning', model: MODEL },
      handoffTurn(),
      handoffTurn(),
    ])
    const env2: NodeJS.ProcessEnv = {
      ...baseEnv(dir2, config2, fixture2.url),
      MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '7',
      MERCURY_COMPACT_KEEP_TAIL: '0',
    }
    try {
      const r = await runCli(['run', '--sovereign', '--model', MODEL, '--allowed-tools', 'Read', '--format', 'rows', 'Read note.txt and report.'], project2, env2)
      const sawSummary = fixture2.messageRequests().some(req => req.raw.includes('Produce the summary now.'))
      const ledger2 = readLedger(config2)
      check(
        'class12-side: compaction side request reporting thinking_dropped does not write preserved-thinking.json',
        r.code === 0 && sawSummary && ledger2 === null,
        JSON.stringify({ code: r.code, sawSummary, ledger2 }),
      )
    } finally {
      await fixture2.close()
      removeScratch(dir2)
    }
  }
}

console.log(`\nprove-slow-kept-thinking-on-resume: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
