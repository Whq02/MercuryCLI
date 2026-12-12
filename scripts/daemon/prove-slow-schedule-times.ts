#!/usr/bin/env bun
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ask, frameOf, startGateDaemon, stopGateDaemon } from '../lib/controlGateDaemon.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { builtDist, withFixtureRunner } from '../lib/builtProduct.ts'
import { posixCaptureOrNoteSkip } from '../lib/captureDriver.ts'
import { grabScreens, runArtifactArena } from '../streaming/artifactArena.ts'

let failures = 0
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${ok ? '' : ` — ${detail.slice(-600)}`}`)
}

function clock(zone: string, at: string): Record<string, string> {
  const code = `Date.now = () => ${Date.parse(at)} + Math.floor(performance.now())`
  return { TZ: zone, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}` }
}

async function schedule(zone: string, at: string, input: Record<string, unknown>): Promise<string> {
  return withFixtureRunner([
    { kind: 'tool_use', name: 'CronCreate', input: { ...input, prompt: 'Check the calendar' } },
    { kind: 'text', text: 'Read the clock.' },
  ], async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    await runner.request('session/facts', {})
    await runner.prompt('set the time')
    await runner.waitFor('the tool answers', row => row.type === 'outcome', 30_000)
    const request = api.messageRequests().find(row => row.raw.includes('"tool_result"'))
    const messages = (request?.body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []
    const result = messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(block => block.type === 'tool_result')
    return result?.content === undefined ? runner.stderr() : JSON.stringify(result.content)
  }, { env: clock(zone, at) })
}

const leap = await schedule('UTC', '2096-02-29T12:00:00Z', { cron: '0 0 29 2 *' })
check('a leap-day recurrence can cross a century without a leap year', leap.includes('Queued, not confirmed'), leap)

const single = await schedule('UTC', '2096-02-29T12:00:00Z', { cron: '0 0 29 2 *', recurring: false })
check('a one-shot keeps its 366-day limit', single.includes('366 days') && single.includes('Nothing was scheduled'), single)

const gap = await schedule('Pacific/Chatham', '2026-09-26T13:45:00Z', { cron: '0 3 * * *', recurring: false })
check('a 03:00 cron in the Chatham spring gap takes the first valid minute', gap.includes('27 Sept 2026 03:45'), gap)
const fold = await schedule('Pacific/Chatham', '2026-04-04T14:00:00Z', { cron: '45 3 * * *', recurring: false })
check('the first unrepeated minute after the autumn fold still matches', fold.includes('5 Apr 2026 03:45'), fold)

const repeated = await schedule('Europe/London', '2026-10-25T01:00:00Z', { at: '2026-10-25T01:30' })
check('a one-shot at 01:30 can still take the second 01:30 in London', repeated.includes('25 Oct 2026 01:30 GMT'), repeated)
const skipped = await schedule('Europe/London', '2026-03-29T00:00:00Z', { at: '2026-03-29T01:00' })
check('a one-shot in the spring gap asks for a real time', skipped.includes('the clocks skip that time'), skipped)

const scratch = mkdtempSync(join(tmpdir(), 'schedule-times-'))
const daemon = await startGateDaemon(scratch, { TZ: 'UTC' })
try {
  const answer = await ask(daemon.sock, {
    ...frameOf(daemon, 'sessionControl', 'set-schedule'),
    scheduleEdit: { op: 'add', schedule: { when: { kind: 'every', cron: '* * 31 4 *' }, action: { kind: 'fire', prompt: 'Check the calendar' } } },
  })
  check('the daemon explains that April has no 31st before accepting a recurrence', answer.error?.includes('no calendar date') === true, JSON.stringify(answer))
} finally {
  await stopGateDaemon(daemon)
  removeScratch(scratch)
}

if (posixCaptureOrNoteSkip('schedule board time')) {
  const sunday = 31 - new Date(Date.UTC(2090, 2, 31)).getUTCDay()
  const beforeGap = Date.UTC(2090, 2, sunday, 0, 45)
  const onTypingTime = `if (process.stdin.isTTY) {
    process.stdin.on('data', function move(data) {
      if (!String(data).includes('1am')) return
      process.stdin.off('data', move)
      const start = performance.now()
      Date.now = () => ${beforeGap} + Math.floor(performance.now() - start)
    })
  }`
  const run = await runArtifactArena({
    distPath: builtDist(), cols: 140, rows: 46, seconds: 40, keep: true, endOnWalk: true,
    extraEnv: { TZ: 'Europe/London', MERCURY_UPDATE_NOTICE: '0', NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(onTypingTime)}` },
    turns: [{ kind: 'text', text: 'READY-NOW' }],
    sends: [
      { awaitText: 'Type a prompt', awaitAbsent: 'runner is starting', text: 'ready please' },
      { awaitText: 'ready please', text: '\r' },
      { awaitText: 'READY-NOW', text: '/schedule' },
      { awaitText: '/schedule', text: '\r' },
      { awaitText: 'no schedules', text: 'a' },
      { awaitText: 'say when', text: '\r' },
      { awaitText: 'when:', text: '1am' },
      { awaitText: '1am', text: '\r' },
      { awaitText: '1am', afterPrevMs: 400, text: 's' },
      { awaitText: 'schedule', afterPrevMs: 600, text: '' },
    ],
  })
  try {
    const text = grabScreens(run, 140, 46, [-1])[0]!.rows.join('\n')
    check('the schedule board asks for a real time when London skips 1am', run.outcome.complete && text.includes('the clocks skip that time'), text.replace(/ +/g, ' '))
  } finally {
    run.cleanup()
  }
}
process.exitCode = failures === 0 ? 0 : 1
