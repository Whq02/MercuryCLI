#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveCaptureDriver } from '../lib/captureDriver.js'
import { closedLoopbackPort } from './journeyFixtures.js'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = process.env.MERCURY_JOURNEY_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.log(`prove-update-plain-command: SKIPPED — ${DIST} is not built`)
  process.exit(0)
}
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') {
  console.log(`prove-update-plain-command: SKIPPED — a console on stdin needs the POSIX pty driver (this host: ${driver.kind})`)
  process.exit(0)
}
const python = driver.python

const NOTE = 'stdout is not attached to a terminal'
const scratch = mkdtempSync(join(tmpdir(), 'update-plain-command-'))
const home = join(scratch, 'home')
const configHome = join(home, '.mercury')
const versionsDir = join(scratch, 'versions')
for (const p of [home, configHome, versionsDir]) mkdirSync(p, { recursive: true })
const DEAD_BASE = `http://127.0.0.1:${await closedLoopbackPort()}`

let failures = 0
const PLAIN_FIX_HINT = 'to fix, change refuseTerminalMismatch in src/boot/main/bootFlags.ts (it prints the note about a terminal) so the update verbs and --help skip it, and build dist/mercury.mjs again with bun run build.ts before rerunning'
const TYPED_FIX_HINT = 'to fix, start startCapturingEarlyInput in src/boot/entrypoints/dispatch.ts only when the arguments start a session (startsASession): the capture puts the console in raw mode and reads it dry, and only the composer hands the keys back; then build dist/mercury.mjs again with bun run build.ts before rerunning'
function check(label: string, cond: boolean, detail = '', hint = PLAIN_FIX_HINT): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${hint}${detail ? ` — ${detail.slice(0, 400)}` : ''}`}`)
}

const PTY_STDIN = [
  'import fcntl, json, os, pty, subprocess, sys',
  'master, slave = pty.openpty()',
  'os.write(master, sys.argv[1].encode())',
  'p = subprocess.run(sys.argv[2:], stdin=slave, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)',
  'fcntl.fcntl(slave, fcntl.F_SETFL, os.O_NONBLOCK)',
  'try:',
  "  unread = os.read(slave, 4096).decode('utf8', 'replace')",
  'except BlockingIOError:',
  "  unread = ''",
  'os.close(slave); os.close(master)',
  "print(json.dumps({'code': p.returncode, 'stdout': p.stdout.decode('utf8', 'replace'), 'stderr': p.stderr.decode('utf8', 'replace'), 'unread': unread}))",
].join('\n')

type ConsoleRun = { code: number; stdout: string; stderr: string; unread: string }

function consoleOnStdinOnly(args: string[], typed = ''): ConsoleRun {
  const res = spawnSync(python, ['-c', PTY_STDIN, typed, 'node', DIST, ...args], {
    encoding: 'utf8',
    timeout: 150_000,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      MERCURY_CONFIG_DIR: configHome,
      MERCURY_VERSIONS_DIR: versionsDir,
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_UPDATE_API_BASE_URL: DEAD_BASE,
      MERCURY_UPDATE_NOTICE: '0',
      ANTHROPIC_API_KEY: 'proof-key-ci-gate-not-a-real-key',
      ANTHROPIC_BASE_URL: DEAD_BASE,
      CI: '1',
      TERM: 'dumb',
    },
  })
  const line = (res.stdout ?? '').trim().split('\n').pop() ?? ''
  try {
    return JSON.parse(line) as ConsoleRun
  } catch {
    return { code: -1, stdout: res.stdout ?? '', stderr: `${res.stderr ?? ''}\n${String(res.error ?? '')}`, unread: '' }
  }
}

console.log('§1 `mercury update`, a console on stdin and its output captured (a scheduled task, a CI job, a detached run): no word about terminals')
for (const args of [['update', '--check'], ['update', '--status'], ['update', '--check', '--json']]) {
  const r = consoleOnStdinOnly(args)
  const all = `${r.stdout}\n${r.stderr}`
  check(`${args.join(' ')} answers as itself (exit ${r.code})`, r.code === 0 || r.code === 1, all)
  check(`${args.join(' ')} prints no non-interactive note`, !all.includes(NOTE) && !all.includes('non-interactive') && !all.includes('Pass run to silence'), all)
  check(`${args.join(' ')} says what it did`, /update check|update available|installed|channel|could not be reached/.test(all), all)
}

console.log('§2 the note stays with the chat entry, where a session would have started')
{
  const r = consoleOnStdinOnly(['--fork'])
  check('the chat entry with its output captured prints the note before its own refusal', r.stderr.includes(NOTE) && r.stderr.includes('--fork requires mercury run') && r.stderr.indexOf(NOTE) < r.stderr.indexOf('--fork requires'), r.stderr)
}

console.log('§3 the help page captured to a file carries no note either')
{
  const r = consoleOnStdinOnly(['--help'])
  check('mercury --help prints its page and nothing about terminals', r.code === 0 && r.stdout.includes('Usage:') && !`${r.stdout}\n${r.stderr}`.includes(NOTE), `${r.stdout.slice(0, 120)} · ${r.stderr}`)
}

console.log('§4 a line typed while a verb with no composer runs is left in the console for the shell that started it')
{
  const TYPED = 'echo typed-while-it-ran\n'
  for (const args of [['update', '--status'], ['health']]) {
    const r = consoleOnStdinOnly(args, TYPED)
    check(`${args.join(' ')} reads none of the line typed on its console`, r.unread === TYPED, `left in the console: ${JSON.stringify(r.unread)} · exit ${r.code}`, TYPED_FIX_HINT)
  }
}

rmSync(scratch, { recursive: true, force: true })
console.log(`\nprove-update-plain-command: ${failures === 0 ? 'green' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
