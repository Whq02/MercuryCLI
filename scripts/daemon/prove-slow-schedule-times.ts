#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ask, frameOf, SESSION, startGateDaemon, stopGateDaemon } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { untilAsync } from '../lib/untilAsync.ts'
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

const minuteWords = 'At minutes 0, 7, 14, 21, 28, 35, 42, 49, 56 of every hour'
const minutes = await schedule('UTC', '2026-04-01T12:56:00Z', { cron: '*/7 * * * *' })
check('a raw seven-minute step names the minutes in each hour', minutes.includes(minuteWords), minutes)
const hours = await schedule('UTC', '2026-04-01T20:00:00Z', { cron: '0 */5 * * *' })
check('a raw five-hour step names the times in each day', hours.includes('Every day at 12:00 AM, 5:00 AM, 10:00 AM, 3:00 PM, 8:00 PM'), hours)
const gap = await schedule('Pacific/Chatham', '2026-09-26T13:45:00Z', { cron: '0 3 * * *', recurring: false })
check('a 03:00 cron in the Chatham spring gap takes the first valid minute', gap.includes('27 Sept 2026 03:45'), gap)
const fold = await schedule('Pacific/Chatham', '2026-04-04T14:00:00Z', { cron: '45 3 * * *', recurring: false })
check('the first unrepeated minute after the autumn fold still matches', fold.includes('5 Apr 2026 03:45'), fold)

const repeated = await schedule('Europe/London', '2026-10-25T01:00:00Z', { at: '2026-10-25T01:30' })
check('a one-shot at 01:30 can still take the second 01:30 in London', repeated.includes('25 Oct 2026 01:30 GMT'), repeated)
const skipped = await schedule('Europe/London', '2026-03-29T00:00:00Z', { at: '2026-03-29T01:00' })
check('a one-shot in the spring gap asks for a real time', skipped.includes('the clocks skip that time'), skipped)

await withFixtureRunner([
  { kind: 'tool_use', name: 'CronList', input: {} },
  { kind: 'text', text: 'Read the list.' },
], async (runner, api) => {
  const due = '2026-04-01T12:00:00.000Z'
  const roster = ['aaaabbbb', 'ccccdddd'].map(id => ({ id, kind: 'fire', when: 'Every day at noon', next_fire_ms: Date.parse(due) }))
  await runner.request('schedule/roster', { schedules: roster })
  await runner.prompt('show the schedules', { origin: { kind: 'saturn', fire: 'cron', scheduleId: 'aaaabbbb', firedAt: due } })
  await runner.waitFor('the list is read', row => row.type === 'outcome', 30_000)
  const request = api.messageRequests().find(row => row.raw.includes('"tool_result"'))
  const messages = (request?.body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []
  const answer = JSON.stringify(messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(block => block.type === 'tool_result')?.content ?? '')
  check('after a wake the list shows the outstanding fire as due', answer.includes('ccccdddd') && answer.includes(`due ${due}`), answer)
  check('only the fire already delivered to this session ages out of the list', !answer.includes('aaaabbbb') && answer.includes('1 fire row'), answer)
}, { env: clock('UTC', '2026-04-01T12:02:00Z') })

const scratch = mkdtempSync(join(tmpdir(), 'schedule-times-'))
const timeFile = join(scratch, 'time')
const tickClock = `import { readFileSync, existsSync } from 'node:fs'
  const clock = ${JSON.stringify(timeFile)}, now = Date.now, interval = globalThis.setInterval
  Date.now = () => existsSync(clock) ? Number(readFileSync(clock, 'utf8')) : now()
  globalThis.setInterval = (fn, ms, ...args) => interval(fn, ms === 30000 ? 3000 : ms, ...args)`
const daemon = await startGateDaemon(scratch, {
  TZ: 'UTC', NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(tickClock)}`,
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: FIXTURE_API_KEY, MERCURY_UPDATE_NOTICE: '0',
})
try {
  const answer = await ask(daemon.sock, {
    ...frameOf(daemon, 'sessionControl', 'set-schedule'),
    scheduleEdit: { op: 'add', schedule: { when: { kind: 'every', cron: '* * 31 4 *' }, action: { kind: 'fire', prompt: 'Check the calendar' } } },
  })
  check('the daemon explains that April has no 31st before accepting a recurrence', answer.error?.includes('no calendar date') === true, JSON.stringify(answer))

  const due = Date.UTC(2026, 2, 1)
  const modelKey = 'claude-opus-4-8'
  function job(id: string) {
    const birth = { workspaceDir: join(scratch, id), modelKey, presence: 'headless' }
    mkdirSync(birth.workspaceDir)
    const action = { kind: 'birth', birth }
    const schedule = {
      schema: 1, id, modelKey, action, when: { kind: 'every', cron: '* * * * *' },
      account: { family: 'anthropic', source: 'api-key' }, createdAt: due - 60_000, createdBy: 'operator',
    }
    const held = { scheduleId: id, dueAt: due, heldAt: due, reason: 'admission-refused', envelope: { scheduleId: id, dueAt: due, ...action } }
    return { schedule, held, workspace: birth.workspaceDir }
  }
  const session = job('aaaabbbb')
  const machine = job('ccccdddd')
  const paused = job('ddddaaaa')
  seedFirstRun(daemon.home, [daemon.cwd, session.workspace, machine.workspace, paused.workspace])
  const workersFile = join(daemon.home, 'daemon', 'concourse-workers.json')
  const boxFile = join(daemon.home, 'daemon', 'saturn-box-schedules.json')
  const record = {
    schema: 1, runnerId: 'r', sessionId: SESSION, workspaceId: daemon.cwd, modelKey, isolation: 'shared',
    parkedAt: due - 1, spawnedAt: due - 120_000, lastLiveAt: due - 1,
    schedules: [session.schedule, { ...paused.schedule, paused: true }], heldFires: [session.held, paused.held],
  }
  const marker = { ...machine.schedule, id: 'eeeeffff', when: { kind: 'at', atMs: due - 86_400_000 } }
  type Stored = { schedules: { lastFiredAt?: number }[]; heldFires?: { scheduleId: string }[] }
  const workers = (): { r: Stored } => JSON.parse(readFileSync(workersFile, 'utf8')).workers
  const box = (): Stored => JSON.parse(readFileSync(boxFile, 'utf8'))
  const born = (): number => Object.keys(workers()).length - 1
  writeFileSync(timeFile, String(due - 1))
  writeFileSync(workersFile, JSON.stringify({ version: 1, workers: { r: record } }))
  writeFileSync(boxFile, JSON.stringify({ version: 1, schedules: [machine.schedule, marker], heldFires: [machine.held] }))
  const ticked = await untilAsync(() => box().schedules.length === 1, 30_000)
  check('one millisecond before due all held jobs wait while the expired marker is spent', ticked && born() === 0 && box().heldFires?.length === 1 && workers().r.heldFires?.length === 2, JSON.stringify({ ticked, born: born() }))
  writeFileSync(timeFile, String(due))
  const fired = await untilAsync(() => box().schedules[0]?.lastFiredAt === due && workers().r.schedules[0]?.lastFiredAt === due && born() >= 2, 30_000)
  const waiting = workers().r.heldFires ?? []
  check('at the due time the two active holds give birth once each', fired && !box().heldFires?.length && !waiting.some(row => row.scheduleId === session.schedule.id), JSON.stringify({ fired, born: born() }))
  check('a paused schedule keeps its held birth', born() === 2 && waiting.length === 1 && waiting[0]?.scheduleId === paused.schedule.id, JSON.stringify({ waiting, born: born() }))
  rmSync(timeFile)
  const resumed = await ask(daemon.sock, {
    ...frameOf(daemon, 'sessionControl', 'set-schedule'), scheduleEdit: { op: 'resume', scheduleId: paused.schedule.id },
  })
  writeFileSync(timeFile, String(due + 1))
  const released = await untilAsync(() => (workers().r.schedules[1]?.lastFiredAt ?? 0) > due && born() === 3, 30_000)
  check('resuming releases the last birth', resumed.outcome === 'applied' && released && !workers().r.heldFires?.length, JSON.stringify({ resumed, released }))

  const store = JSON.parse(readFileSync(workersFile, 'utf8')) as { workers: Record<string, { sessionId: string; workspaceId: string; schedules?: unknown[]; heldFires?: unknown[] }> }
  const owner = Object.values(store.workers).find(row => row.workspaceId.endsWith(session.schedule.id))!
  const last = due + 120_000
  const saved = { ...session.schedule, id: '12345678', lastFiredAt: due, when: { kind: 'every', cron: '*/7 * * * *', spelling: 'Every 7 minutes' } }
  owner.schedules = [{ ...session.schedule, lastFiredAt: last }, { ...machine.schedule, lastFiredAt: last }, saved]
  owner.heldFires = [{ ...machine.held, heldAt: last + 60_000, dueAt: last + 60_000, envelope: { ...machine.held.envelope, dueAt: last + 60_000 } }]
  writeFileSync(workersFile, JSON.stringify(store))
  const asked = await ask(daemon.sock, { ...frameOf(daemon, 'sessionControl', 'session-facts'), sessionId: owner.sessionId })
  const facts = (): { when: string; nextFireMs: number | null }[] => JSON.parse(readFileSync(join(daemon.home, 'daemon', 'session-facts', `${owner.sessionId}.json`), 'utf8')).schedules ?? []
  const published = await untilAsync(() => facts().length === 3, 30_000)
  const times = published ? facts().map(row => row.nextFireMs) : []
  check('the published roster follows the last fire and shows no due time for a hold', asked.outcome === 'applied' && times[0] === last + 60_000 && times[1] === null, JSON.stringify({ asked, times }))
  check('a saved step has the same words when listed', published && facts()[2]?.when === minuteWords, JSON.stringify(facts()[2]))
} finally {
  rmSync(timeFile, { force: true })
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
  const board = async (when: string) => runArtifactArena({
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
      { awaitText: 'when:', text: when },
      { awaitText: when, text: '\r' },
      { awaitText: when, afterPrevMs: 400, text: 's' },
      { awaitText: 'schedule', afterPrevMs: 600, text: '' },
    ],
  })
  const run = await board('1am')
  try {
    const text = grabScreens(run, 140, 46, [-1])[0]!.rows.join('\n')
    check('the schedule board asks for a real time when London skips 1am', run.outcome.complete && text.includes('the clocks skip that time'), text.replace(/ +/g, ' '))
  } finally {
    run.cleanup()
  }
  const step = await board('every 7 minutes')
  try {
    const text = grabScreens(step, 140, 46, [-1])[0]!.rows.join(' ').replace(/[\s│]+/g, ' ')
    check('the board offers whole-hour divisors or a raw step', step.outcome.complete && text.includes('*/7 * * * *') && text.includes('does not divide') && text.includes('20, 30 minutes'), text)
  } finally {
    step.cleanup()
  }
}
process.exitCode = failures === 0 ? 0 : 1
