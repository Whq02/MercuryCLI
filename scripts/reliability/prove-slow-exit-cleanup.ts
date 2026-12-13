#!/usr/bin/env bun
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist, FIXTURE_MODEL } from '../lib/builtProduct.ts'
import { cueListener, fireCue } from '../lib/faultCue.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { driveKept, personEnv, place } from '../lib/windowDrive.ts'
import { readSessionWorkers } from '../../src/daemon/concourse-workers/store.ts'

const scratch = mkdtempSync(join(tmpdir(), 'exit-cleanup-'))
const answer = 'fixture-farewell'
let failed = 0
function check(label: string, holds: boolean, detail: unknown): void {
  if (!holds) failed++
  console.log(`[${holds ? 'PASS' : 'FAIL'}] ${label} — ${JSON.stringify(detail)}`)
}

function files(home: string) {
  const names = readdirSync(home, { recursive: true, encoding: 'utf8' })
  const text = (name: string): string => readFileSync(join(home, name), 'utf8')
  return {
    writerLocks: names.filter(name => name.endsWith('.writer.lock')).length,
    daemonLock: names.some(name => name.endsWith('daemon.lock')),
    halfWrites: names.filter(name => name.endsWith('.tmp')),
    draft: names.some(name => name.startsWith('drafts') && name.endsWith('.json') && text(name).includes('/exit')),
    transcript: names.some(name => name.startsWith('projects') && name.endsWith('.jsonl') && text(name).includes(answer)),
    config: Boolean(JSON.parse(text('.mercury.json'))),
  }
}

function finished(state: ReturnType<typeof files>): boolean {
  return state.writerLocks === 0 && !state.daemonLock && state.halfWrites.length === 0 && !state.draft && state.transcript && state.config
}

try {
  const control = place(scratch, 'nonzero', false)
  const probe = join(control.dir, 'exit.cjs')
  writeFileSync(probe, `require('node:fs').writeFileSync(require('node:path').join(__dirname, 'pid'), String(process.pid))
process.exit(37)
`)
  const observed = await driveKept(control, 'nonzero', [], { command: nodeBinPath(), argv: [probe], total: 100, budgetMs: 30_000 })
  const pid = Number(readFileSync(join(control.dir, 'pid'), 'utf8'))
  check('a successful capture reports the actual program exit 37, not zero for EOF', observed.code === 0 && observed.endReason === 'eof' && observed.exit === '37', { capture: observed.code, end: observed.endReason, exit: observed.exit })
  if (process.platform === 'win32') check('ConPTY ran the command itself, without another supervisor', observed.programPid === pid, { captured: observed.programPid, pid })

  const at = place(scratch, 'window')
  const api = await startFixtureApi([{ kind: 'text', text: answer }])
  try {
    const window = await driveKept(at, 'exit', [
      { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 4, data: '\r' },
      { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 5, data: 'say done' },
      { afterPrevTicks: 3, data: '\r' },
      { awaitText: answer, requireAwait: true, awaitSettleTicks: 5, data: '/exit', mark: 'answer' },
      { afterPrevTicks: 4, data: '\r' },
    ], { env: { HOME: at.home, USERPROFILE: at.home, ANTHROPIC_BASE_URL: api.url }, total: 300, budgetMs: 90_000 })
    check('ordinary /exit saves the answered session and exits 0', window.exit === '0' && window.endReason === 'eof' && window.seen(answer) && window.seen('Session saved'), { exit: window.exit, end: window.endReason })
    let state = files(at.home)
    const until = Date.now() + 15_000
    while (!finished(state) && Date.now() < until) {
      await Bun.sleep(100)
      state = files(at.home)
    }
    check('the window keeps the transcript and leaves no draft, writer, daemon lock or half-write', finished(state), state)
    const sessions = Object.values(readSessionWorkers(join(at.home, 'daemon'))).map(record => ({ parked: record.parkedAt !== undefined, pending: record.parkIntent !== undefined }))
    check('the final disk snapshot holds a parked session with no pending intent (not an ordering witness)', sessions.length === 1 && sessions[0]!.parked && !sessions[0]!.pending, sessions)
  } finally { await api.close() }

  const run = place(scratch, 'runner')
  const service = await startFixtureApi([{ kind: 'text', text: answer }])
  const preload = join(run.dir, 'cue.cjs')
  writeFileSync(preload, `delete process.env.NODE_OPTIONS\n${cueListener(run.dir, '() => process.exit(37)')}`)
  const env = personEnv(run.home, { HOME: run.home, USERPROFILE: run.home, ANTHROPIC_BASE_URL: service.url, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` })
  const runner = hostRunner({ dist: builtDist(), node: nodeBinPath(), home: run.home, cwd: run.work, env, argv: ['--model', FIXTURE_MODEL] })
  try {
    await runner.initialize()
    await runner.prompt('say done')
    await runner.waitFor('the answer', row => row.type === 'outcome', 30_000)
    const before = files(run.home)
    await fireCue(run.dir, runner.child.pid!)
    const status = await runner.exited
    const after = files(run.home)
    check('a direct process.exit keeps its code and releases the live writer lock synchronously', status === 37 && before.writerLocks === 1 && after.writerLocks === 0, { status, before: before.writerLocks, after: after.writerLocks })
    check('the runner leaves the completed transcript and configuration intact', finished(after), after)
  } finally {
    await runner.stop()
    await service.close()
  }
} finally { removeScratch(scratch) }
process.exitCode = failed ? 1 : 0
