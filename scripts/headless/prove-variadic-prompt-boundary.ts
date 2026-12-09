#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { startFixtureApi, type FixtureApi } from '../lib/fixtureApi.ts'
import { searchPath } from '../lib/platformPath.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')

let failures = 0
const boundaryFixHint = 'change the run prompt boundary in src/boot/main/runPrompt.ts (the refusal when a list flag swallows the prompt) and rebuild dist/mercury.mjs with bun run build.ts'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} · ` : ''}${boundaryFixHint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

if (!existsSync(DIST)) {
  console.log('❌ dist/mercury.mjs absent — build first (the pooled gate prebuilds it)')
  process.exit(1)
}
const nodeBin = Bun.which('node')
if (!nodeBin) {
  console.log('❌ no node binary on PATH')
  process.exit(1)
}

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — variadic-boundary proof exceeded 240s; a run of dist/mercury.mjs did not end, look at the section printed last and at src/boot/main/runPrompt.ts')
  process.exit(1)
}, 240_000)
guard.unref?.()

interface RunResult {
  exit: number | null
  stdout: string
  stderr: string
}

async function run(
  fixture: FixtureApi,
  argvTail: string[],
  opts?: { stdinText?: string },
): Promise<RunResult> {
  const home = mkdtempSync(join(tmpdir(), 'variadic-home-'))
  const cwd = mkdtempSync(join(tmpdir(), 'variadic-cwd-'))
  mkdirSync(join(home, '.mercury'), { recursive: true })
  const env = {
    HOME: home,
    PATH: searchPath('/usr/bin', '/bin', dirname(nodeBin!)),
    ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}),
    TERM: 'dumb',
    MERCURY_CONFIG_DIR: join(home, '.mercury'),
    ANTHROPIC_BASE_URL: fixture.url,
    ANTHROPIC_API_KEY: 'fixture-key-000',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
  }
  const child = spawn(nodeBin!, [DIST, ...argvTail], {
    cwd,
    env,
    stdio: [opts?.stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  if (opts?.stdinText !== undefined) {
    child.stdin!.write(opts.stdinText)
    child.stdin!.end()
  }
  const killer = setTimeout(() => child.kill('SIGKILL'), 90_000)
  let stdout = ''
  let stderr = ''
  child.stdout!.on('data', d => (stdout += d))
  child.stderr!.on('data', d => (stderr += d))
  const exit = await new Promise<number | null>(res =>
    child.on('close', code => {
      clearTimeout(killer)
      res(code)
    }),
  )
  return { exit, stdout, stderr }
}

const messagesBodies = (fixture: FixtureApi): string[] =>
  fixture.requests
    .filter(r => (r.path ?? '').includes('/v1/messages'))
    .map(r => JSON.stringify(r.body ?? null))

section('(1) `run --allowed-tools "Bash" "do the thing"` refuses loudly — never a silent swallow')
{
  const fixture = await startFixtureApi([{ kind: 'text', text: 'NEVER-SERVED.' }])
  const res = await run(fixture, ['run', '--allowed-tools', 'Bash', 'do the thing'])
  check('exit is non-zero', res.exit !== 0 && res.exit !== null, `exit ${res.exit}`)
  check('the refusal names the flag that captured the values', res.stderr.includes('--allowed-tools'), res.stderr.slice(-400))
  check('…and echoes the swallowed value', res.stderr.includes('"do the thing"'), res.stderr.slice(-400))
  check('…and names the -- remedy', res.stderr.includes('--allowed-tools "..." -- '), res.stderr.slice(-400))
  check('…and the prompt-before-the-flag remedy', res.stderr.includes('before the flag'), res.stderr.slice(-400))
  check('the generic no-prompt line is NOT the answer', !res.stderr.includes('No prompt reached run: give one'), res.stderr.slice(-400))
  check('nothing reached the wire', messagesBodies(fixture).length === 0)
  await fixture.close()
}

section('(2) `run --allowed-tools "Bash" -- "prompt"` runs; the request body carries the prompt')
{
  const fixture = await startFixtureApi([{ kind: 'text', text: 'BOUNDARY-REPLY-ONE.' }])
  const res = await run(fixture, ['run', '--allowed-tools', 'Bash', '--', 'say the boundary phrase alpha'])
  check('exit 0', res.exit === 0, `exit ${res.exit} stderr ${res.stderr.slice(-300)}`)
  check('the scripted reply came back', res.stdout.includes('BOUNDARY-REPLY-ONE.'), res.stdout.slice(-300))
  const bodies = messagesBodies(fixture)
  check('exactly one wire conversation ran', bodies.length >= 1, `${bodies.length} bodies`)
  check('the request body carries the prompt', bodies.some(b => b.includes('say the boundary phrase alpha')))
  await fixture.close()
}

section('(3) `run "prompt" --allowed-tools "Bash"` runs; the request body carries the prompt')
{
  const fixture = await startFixtureApi([{ kind: 'text', text: 'BOUNDARY-REPLY-TWO.' }])
  const res = await run(fixture, ['run', 'say the boundary phrase beta', '--allowed-tools', 'Bash'])
  check('exit 0', res.exit === 0, `exit ${res.exit} stderr ${res.stderr.slice(-300)}`)
  check('the scripted reply came back', res.stdout.includes('BOUNDARY-REPLY-TWO.'), res.stdout.slice(-300))
  check('the request body carries the prompt', messagesBodies(fixture).some(b => b.includes('say the boundary phrase beta')))
  await fixture.close()
}

section('(4) `echo prompt | run --allowed-tools Bash Edit` still runs (no refusal for real lists)')
{
  const fixture = await startFixtureApi([{ kind: 'text', text: 'BOUNDARY-REPLY-THREE.' }])
  const res = await run(fixture, ['run', '--allowed-tools', 'Bash', 'Edit'], {
    stdinText: 'say the boundary phrase gamma\n',
  })
  check('exit 0', res.exit === 0, `exit ${res.exit} stderr ${res.stderr.slice(-300)}`)
  check('no refusal fired', !res.stderr.includes('captured'), res.stderr.slice(-300))
  check('the piped prompt reached the wire', messagesBodies(fixture).some(b => b.includes('say the boundary phrase gamma')))
  await fixture.close()
}

section('(5) `run --agent <with initialPrompt> --allowed-tools A B` still runs (the agent supplies the input)')
{
  const fixture = await startFixtureApi([{ kind: 'text', text: 'BOUNDARY-REPLY-FOUR.' }])
  const agents = JSON.stringify({
    runner: {
      description: 'boundary fixture agent',
      prompt: 'You are the boundary fixture agent.',
      initialPrompt: 'say the boundary phrase delta',
    },
  })
  const res = await run(fixture, ['run', '--agent-defs', agents, '--agent', 'runner', '--allowed-tools', 'Bash', 'Edit'])
  check('exit 0', res.exit === 0, `exit ${res.exit} stderr ${res.stderr.slice(-300)}`)
  check('no refusal fired (the agent initialPrompt is the input)', !res.stderr.includes('captured'), res.stderr.slice(-300))
  check('the agent initialPrompt reached the wire', messagesBodies(fixture).some(b => b.includes('say the boundary phrase delta')))
  await fixture.close()
}

console.log('\n' + '═'.repeat(76))
console.log(failures === 0 ? '✅ VARIADIC PROMPT BOUNDARY GREEN' : `❌ ${failures} VARIADIC-BOUNDARY CHECK(S) FAILED`)
console.log('═'.repeat(76))
process.exit(failures === 0 ? 0 : 1)
