#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { controlFrame } from '../../src/engine/connector/daemon/controlCarrier.ts'
import { BAR_REPORT_MS } from '../../src/integrations/desktop/companionPresence.ts'
import { validateUuid } from '../../src/platform/primitives/uuid.ts'
import { actLog, check, daemonOf, drive, endLeg, finish, joined, netlines, nonLoopback, OPENING, PAST_CARD_HOLD_TICKS, printFrame, requireCaptureDriver, ROOT, rowsHaving, scratch, section, sessionFiles, SIZES, startLeg, type Leg } from './computerDriveKit.ts'

const driver = requireCaptureDriver('computer-drives', ['posix-pty', 'windows-conpty'])
const CARD_NEEDLE = 'the first act this session'

for (const size of SIZES) {
  section(`the interrupt drive at ${size.cols}×${size.rows}`)
  const leg = await startLeg(
    `interrupt-${size.cols}`,
    [
      { kind: 'tool_use', preText: 'Looking at the screen.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Clicking the document.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'Typing.\n', name: 'Computer', input: { action: 'type', text: 'hello' } },
      { kind: 'tool_use', preText: 'Pressing enter.\n', name: 'Computer', input: { action: 'key', key: 'Enter' } },
      { kind: 'text', text: 'Done.' },
    ],
    { holdClickUntilAbort: 1 },
  )
  const res = await drive(driver, leg, size, [
    ...OPENING('click and type'),
    { requireAwait: true, awaitText: CARD_NEEDLE, awaitStableTicks: 2, awaitSettleTicks: PAST_CARD_HOLD_TICKS, mark: 'card', data: '\r' },
    { requireAwait: true, awaitText: 'hands off', awaitStableTicks: 1, mark: 'driving', data: '\x1b' },
    { requireAwait: true, awaitText: 'interrupted', awaitPattern: '\\A(?![\\s\\S]*hands off)', awaitStableTicks: 3, mark: 'interrupted', data: 'z' },
    { requireAwait: true, awaitText: 'z', awaitPattern: '(?m)[❯›>]\\s?z(\\s|$)', mark: 'typed', data: '' },
  ], 240, {}, 'interrupted')
  await endLeg(leg)
  check(`${size.cols}: the drive delivered every send`, res.status === 0, `vshot ${res.status} · ${res.endReason} · ${res.stderr.slice(-400)} · a send never landed: see which awaited text did not appear in the frame printed above`)
  const driving = res.marks.driving ?? []
  check(`${size.cols}: the footer was up when esc landed`, rowsHaving(driving, 'hands off'), `the driving footer (DRIVING_FOOTER_PREFIX in src/integrations/desktop/desktopSession.ts) was not on screen when esc was sent · ${driving.filter(r => r.includes('hands off')).join(' · ')}`)
  const interrupted = res.marks.interrupted ?? []
  printFrame(`${size.cols}×${size.rows} interrupted`, interrupted)
  const text = joined(interrupted)
  check(`${size.cols}: the transcript row names the interruption (whole words, wrapped or not)`, text.includes('interrupted by the operator') && text.includes('released'), `the interrupted row comes from interruptedText in src/tools/computer/call/words.ts, used by src/tools/computer/roads/act.ts · ${text.slice(0, 400)}`)
  check(`${size.cols}: the footer is gone`, !rowsHaving(interrupted, 'hands off'), 'the driving footer in src/integrations/desktop/desktopSession.ts must clear when the act is interrupted')
  check(`${size.cols}: no type or key row followed`, !text.includes('Computer type') && !text.includes('Computer key') && !text.includes('Done.'), `the act loop in src/tools/computer/roads/act.ts must end the turn after the interrupt · ${text.slice(0, 400)}`)
  const typed = res.marks.typed ?? []
  printFrame(`${size.cols}×${size.rows} typed`, typed)
  check(`${size.cols}: the composer took a typed character afterwards`, typed.some(r => /[❯›>]\s?z(\s|$)/.test(r)), `the composer must take input again after the interrupt · ${typed.filter(r => /[❯›>]/.test(r)).join(' · ')}`)
  const log = actLog(leg.log).map(a => `${a.act}:${a.outcome}`)
  check(`${size.cols}: the log ends with the aborted click then releaseAll, and no typeText`, log.slice(-2).join(',') === 'click:aborted,releaseAll:done' && !log.some(l => l.startsWith('typeText')), `an interrupt must abort the act and call driver.releaseAll in src/tools/computer/roads/act.ts · ${log.join(',')}`)
  check(`${size.cols}: nothing left loopback`, nonLoopback(netlines(leg.netlog)).length === 0, `a non-loopback connection was made during the drive: ${nonLoopback(netlines(leg.netlog)).join(' · ')}`)
}

const PILOT = 'computerpilot@mercury'
const OFF = 'Computer Pilot is off. /computerpilot brings it back.'
const noQuestion = (text: string): boolean => !text.includes('Add a small message bar') && !text.includes('not now')
const ADDED = 'Added. The bar appears while Mercury uses your screen.'
const SEEN = 'Computer Pilot is not shown in this session: Mercury could see it in its screenshots here.'
const LINE = 'make the glass blue instead'

interface BarEvent { at: number; sentAt?: number; started?: number; exited?: number; code?: number; in?: string; out?: string; frame?: { type: string; items?: Array<{ mine: boolean; text: string }>; id?: number; applied?: boolean }; id?: number }

function barLeg(tag: string, turns: Parameters<typeof startLeg>[1], { cwd = ROOT, holdClickUntilAbort }: { cwd?: string; holdClickUntilAbort?: number } = {}): Promise<Leg & { bar: string; barState: string }> {
  const barState = join(scratch, `${tag}-bar-state.jsonl`)
  return startLeg(tag, turns, { holdMs: 800, captureMs: 0, holdClickUntilAbort, keyLagMs: 0, companion: { script: join(ROOT, 'scripts', 'computer', 'companionStandIn.mjs'), state: barState } }, cwd).then(leg => {
    writeFileSync(join(leg.home, 'settings.json'), JSON.stringify({ guardrails: { sovereignConsentSeen: true } }))
    return { ...leg, bar: join(scratch, `${tag}-bar.jsonl`), barState }
  })
}

const barEvents = (path: string): BarEvent[] => netlines(path).map(line => JSON.parse(line) as BarEvent)
async function barSettled(path: string): Promise<BarEvent[]> {
  for (let waited = 0; waited < 3000 && barEvents(path).length > 0 && barEvents(path).at(-1)?.exited === undefined; waited += 100) await Bun.sleep(100)
  return barEvents(path)
}
const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const barEnv = (leg: Leg & { bar: string }, plan: string): Record<string, string> => ({ MERCURY_SKIP_PERMISSIONS: '1', PROOF_BAR_LOG: leg.bar, PROOF_BAR_PLAN: plan, PROOF_BAR_TEXT: LINE, PROOF_BAR_SEND_AFTER: 'Third move.' })
const modelHeard = (leg: Leg): string => leg.fixture.requests.map(r => r.raw).join('\n')
const roads: number[] = []
const roadMisses: string[] = []
function roadTimes(leg: Leg): { times: Promise<number[]>; stop(): void } {
  let stopped = false
  const times = (async (): Promise<number[]> => {
    const timed: number[] = []
    while (!stopped && timed.length < 20) {
      const session = sessionFiles(join(leg.home, 'projects')).find(path => validateUuid(basename(path, '.jsonl')) !== null)
      const from = performance.now()
      const reply = session === undefined
        ? null
        : await Promise.resolve()
            .then(() => daemonOf(leg, { ...controlFrame('screenCompanion', basename(session, '.jsonl'), { companion: { took: [1] } }), proto: MERCURY_DAEMON_PROTO }))
            .catch((error: unknown): Record<string, unknown> => ({ ok: false, error: String(error) }))
      if (reply?.ok === true && reply.outcome === 'applied') timed.push(performance.now() - from)
      else if (reply !== null) roadMisses.push(String(reply.error ?? reply.detail ?? JSON.stringify(reply)).slice(0, 160))
      await Bun.sleep(reply?.ok === true ? 50 : 100)
    }
    return timed
  })()
  return { times, stop: () => (stopped = true) }
}
const COMMAND = (line: string): unknown[] => [
  { atTick: 40, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
  { requireAwait: true, awaitText: '1 session on', awaitStableTicks: 2, data: line },
  { afterPrevTicks: 3, data: '\r' },
]

if (process.platform === 'darwin' || process.platform === 'win32') {
  const size = SIZES[0]!
  section('Computer Pilot: a local turn, Off, a line and a Stop, and a bar the screenshots can still see')
  for (const sovereign of [true, false]) {
    const mode = sovereign ? 'sovereign' : 'ask'
    const leg = await barLeg(`pilot-first-${mode}`, [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'text', text: 'Layer settled.' },
    ])
    const res = await drive(driver, leg, size, [
      ...OPENING('move the layer'),
      ...(sovereign ? [] : [{ requireAwait: true, awaitText: CARD_NEEDLE, awaitStableTicks: 2, awaitSettleTicks: PAST_CARD_HOLD_TICKS, mark: 'permission', data: '\r' }]),
      { requireAwait: true, awaitText: 'hands off', awaitStableTicks: 1, mark: 'driving', data: '' },
      { requireAwait: true, awaitText: 'Layer settled.', awaitStableTicks: 2, mark: 'end', data: '' },
    ], 200, { ...barEnv(leg, 'quiet'), MERCURY_SKIP_PERMISSIONS: sovereign ? '1' : undefined }, 'Layer settled.').finally(() => endLeg(leg))
    const events = await barSettled(leg.bar)
    const frames = joined(Object.values(res.marks).flat())
    const why = `${res.endReason} · ${events.map(e => e.in ?? e.out ?? '').join(' ')} · ${joined(res.final).slice(-400)}`
    check(`pilot: the first local act in ${mode} shows the bar without a question`, res.status === 0 && noQuestion(frames) && events.some(e => e.in === 'show') && events.some(e => e.in === 'lines'), why)
    check(`pilot: ${mode} keeps its ordinary act permission and completes the click`, joined(res.marks.permission ?? []).includes(CARD_NEEDLE) === !sovereign && actLog(leg.log).some(a => a.act === 'click' && a.outcome === 'done'), why)
    check(`pilot: in ${mode} no word of the bar reaches the model`, modelHeard(leg).includes('move the layer') && !/computer ?pilot|message bar/i.test(modelHeard(leg)), modelHeard(leg).slice(-400))
  }
  {
    const leg = await barLeg('pilot-switch', [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'text', text: 'Layer settled.' },
      { kind: 'tool_use', preText: 'Reading the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving again.\n', name: 'Computer', input: { action: 'click', x: 420, y: 220 } },
      { kind: 'text', text: 'Moved again.' },
    ])
    const res = await drive(driver, leg, size, [
      ...OPENING('move the layer'),
      { requireAwait: true, awaitText: OFF, awaitStableTicks: 1, mark: 'removed', data: '' },
      { requireAwait: true, awaitText: 'Layer settled.', awaitStableTicks: 2, data: 'move it again' },
      { requireAwait: true, awaitText: '❯ move it again', data: '\r' },
      { requireAwait: true, awaitText: 'Moved again.', awaitStableTicks: 2, mark: 'again', data: '/computerpilot' },
      { requireAwait: true, awaitText: '❯ /computerpilot', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: ADDED, awaitStableTicks: 1, mark: 'added', data: '/computerpilot' },
      { requireAwait: true, awaitText: '❯ /computerpilot', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: 'Computer Pilot is on.', awaitStableTicks: 1, mark: 'on', data: '/computerpilot off' },
      { requireAwait: true, awaitText: '❯ /computerpilot off', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: 'Removed. Computer use goes on as before.', awaitStableTicks: 1, mark: 'off', data: '' },
    ], 320, barEnv(leg, 'off'), 'Removed. Computer use goes on as before.').finally(() => endLeg(leg))
    const { sendReceipts } = JSON.parse(readFileSync(join(scratch, `${leg.tag}-${size.cols}x${size.rows}-grid.json`), 'utf8')) as { sendReceipts: Array<{ ts: number }> }
    const enabledAt = sendReceipts?.[OPENING('').length + 4]?.ts ?? Number.NaN
    const allEvents = await barSettled(leg.bar)
    const events = allEvents.filter(event => event.at < enabledAt)
    const frame = (mark: string): string => joined(res.marks[mark] ?? [])
    const why = `${res.endReason} · ${allEvents.map(e => `${e.in ?? e.out ?? (e.started ? 'start' : 'exit')}@${e.at - enabledAt}`).join(' ')} relative to re-enable · ${joined(res.final).slice(-500)}`
    check('pilot: the drive delivered every send', res.status === 0, why)
    check('pilot: Off on the bar ends it and says once how to bring it back', events.some(e => e.out === 'off') && events.some(e => e.in === 'ended') && events.at(-1)?.exited !== undefined && frame('removed').split(OFF).length === 2, why)
    check('pilot: Off persists on the next use while both acts still run', events.filter(e => e.started !== undefined).length === 1 && actLog(leg.log).filter(a => a.act === 'click' && a.outcome === 'done').length === 2 && frame('again').includes('Moved again.'), why)
    check('pilot: /computerpilot alone adds it while it is off', frame('added').includes(`${ADDED} /computerpilot off removes it.`), frame('added'))
    check('pilot: /computerpilot alone says it is on while it is on', frame('on').includes('Computer Pilot is on. /computerpilot off removes it.'), frame('on'))
    check('pilot: /computerpilot off removes it', frame('off').includes('Removed. Computer use goes on as before.'), frame('off'))
  }
  {
    const leg = await barLeg('pilot-add', [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'Letting it settle.\n', name: 'Computer', input: { action: 'wait', durationMs: 4000 } },
      { kind: 'tool_use', preText: 'Second move.\n', name: 'Computer', input: { action: 'click', x: 420, y: 220 } },
      { kind: 'tool_use', preText: 'Third move.\n', name: 'Computer', input: { action: 'click', x: 440, y: 240 } },
      { kind: 'text', text: 'Layer settled.' },
      { kind: 'text', text: 'The glass turns blue.' },
    ], { holdClickUntilAbort: 3 })
    const res = await drive(driver, leg, size, [
      ...OPENING('<b>move the layer</b>'),
      { requireAwait: true, awaitText: 'interrupted', awaitStableTicks: 3, mark: 'end', data: '' },
    ], 300, barEnv(leg, 'add'), 'interrupted').finally(() => endLeg(leg))
    const events = await barSettled(leg.bar)
    const order = events.flatMap(e => (e.in !== undefined ? [`in:${e.in}`] : e.out !== undefined ? [`out:${e.out}`] : []))
    const first = (name: string): number => order.indexOf(name)
    const why = `${res.endReason} · ${order.filter(step => step !== 'out:took').join(' ')} · ${joined(res.marks.end ?? res.final).slice(-500)}`
    const acts = actLog(leg.log).map(a => `${a.act}:${a.outcome}`)
    printFrame('pilot added and stopped', res.marks.end ?? res.final)
    check('pilot: the bar is available without an answer', noQuestion(joined(res.final)) && first('in:show') > 0, why)
    check('pilot: the bar starts with the screen taken and shows nothing before the second step of its check', first('in:hello') === 0 && first('out:ready') < first('in:mark') && first('in:mark') < first('out:probe') && first('out:probe') < first('in:protect') && first('in:protect') < first('in:show') && order.indexOf('in:lines') > first('in:show') && !order.slice(0, Math.max(0, first('in:show'))).some(step => step === 'in:lines' || step === 'in:accepted'), why)
    const before = (items: Array<{ text: string }> | undefined, a: string, b: string): boolean => (items ?? []).findIndex(item => item.text.includes(a)) >= 0 && (items ?? []).findIndex(item => item.text.includes(a)) < (items ?? []).findIndex(item => item.text.includes(b))
    check('pilot: the lines are the last four, oldest first, his and Mercury\'s', events.filter(e => e.in === 'lines').every(e => (e.frame?.items?.length ?? 0) <= 4) && events.some(e => e.in === 'lines' && before(e.frame?.items, 'Moving the layer.', 'Second move.')) && events.some(e => e.in === 'lines' && e.frame?.items?.some(item => item.mine && item.text.includes(LINE))), why)
    check('pilot: his own line in markup started the bar and is among its lines as he typed it', events.some(e => e.in === 'lines' && e.frame?.items?.some(item => item.mine && item.text === '<b>move the layer</b>')), why)
    const typedFrom = events.find(e => e.out === 'took')?.at ?? Infinity
    const secondAt = events.find(e => e.in === 'lines' && JSON.stringify(e.frame?.items ?? []).includes('Second move.'))?.at ?? -Infinity
    check('pilot: his keys to the bar hold no act: the second move ran while he typed in it', typedFrom < secondAt && acts.filter(a => a === 'click:done').length >= 2 && !joined(res.final).includes('the operator is typing'), `${acts.join(',')} · ${why}`)
    const transcript = sessionFiles(join(leg.home, 'projects')).flatMap(path => netlines(path)).map(line => JSON.parse(line) as { actor?: { role?: string }; payload?: { kind?: string; content?: unknown } })
    const delivered = transcript.filter(row => row.payload?.kind === 'input' && JSON.stringify(row.payload.content ?? '').includes(LINE))
    check('pilot: a send repeated with its id reached the session once and the same words sent again as a new line reached it again: two lines, each his own, and each ticked once', delivered.length === 2 && delivered.every(row => row.actor?.role === 'operator') && events.filter(e => e.in === 'accepted' && e.frame?.id === 1).length === 1 && events.filter(e => e.in === 'accepted' && e.frame?.id === 2).length === 1, `${delivered.length} delivered as ${delivered.map(row => row.actor?.role).join(',')} · ${why}`)
    const clicks = actLog(leg.log).filter(a => a.act === 'click').map(a => a.outcome)
    const afterSecond = acts.slice(acts.indexOf('click:done', acts.indexOf('click:done') + 1) + 1)
    check('pilot: Stop took the road esc takes: the turn was interrupted, the first two clicks done, the third aborted or never begun, and after the second nothing done but reads and the release', joined(res.marks.end ?? []).includes('interrupted') && clicks.length <= 3 && clicks.slice(0, 2).join(',') === 'done,done' && (clicks[2] === undefined || clicks[2] === 'aborted') && afterSecond.every(a => !a.endsWith(':done') || /^(accessibilityTree|capture|releaseAll):/.test(a)) && events.some(e => e.in === 'stopped' && e.frame?.applied === true), `${acts.join(',')} · ${why}`)
    const pid = events.find(e => e.started !== undefined)?.started
    check('pilot: the bar lived only while the session held the screen, and no process of it is left', pid !== undefined && events.at(-1)?.exited === pid && !alive(pid), why)
    check('pilot: no word of the bar reaches the model', !/computer ?pilot|message bar/i.test(modelHeard(leg)), modelHeard(leg).slice(-400))
  }
  for (const [every, lag, ms] of [[40, 85, 1000], [40, 85, 4100], [120, 170, 1000], [120, 170, 4100], [33, 300, 4100]] as const) {
    const tag = `pilot-typing-${every}-${ms}`
    const keyCount = Math.ceil(ms / every)
    const leg = await barLeg(tag, [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Attempt one.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'Attempt two.\n', name: 'Computer', input: { action: 'wait', durationMs: 600 } },
      { kind: 'tool_use', preText: 'Moving it while he types.\n', name: 'Computer', input: { action: 'click', x: 420, y: 220 } },
      { kind: 'tool_use', preText: 'Observing the result.\n', name: 'Computer', input: { action: 'wait', durationMs: ms } },
      { kind: 'text', text: 'Typed through.' },
    ])
    const road = roadTimes(leg)
    const res = await drive(driver, leg, size, [
      ...OPENING('move the layer'),
      { requireAwait: true, awaitText: 'Typed through.', awaitStableTicks: 2, data: '' },
    ], 240, { ...barEnv(leg, 'burst'), PROOF_BAR_SEND_AFTER: 'Attempt two.', PROOF_BAR_BURST: `${every}:${lag}:${keyCount}` }, 'Typed through.').finally(() => road.stop())
    await endLeg(leg)
    const times = await road.times
    if (times.length > 0) roads.push(...times)
    const events = await barSettled(leg.bar)
    const took = events.filter(e => e.out === 'took')
    const pressed = netlines(leg.barState).map(line => (JSON.parse(line) as { keyAt: number | null }).keyAt).filter(at => at !== null)
    const sameKeys = pressed.length === keyCount && pressed.every((at, index) => took[index]?.at === at)
    const rows = sessionFiles(join(leg.home, 'projects')).filter(path => !path.endsWith('.receipts.jsonl')).flatMap(path => netlines(path)).map(line => JSON.parse(line) as { occurredAt?: string; payload?: { content?: unknown } })
    const parts = rows.flatMap(row => (Array.isArray(row.payload?.content) ? (row.payload.content as Array<{ kind?: string; callId?: string; input?: { x?: number }; body?: string | Array<{ kind: string; text?: string }> }>).map(part => ({ at: Date.parse(row.occurredAt ?? ''), part })) : []))
    const asked = parts.find(p => p.part.kind === 'tool-use' && p.part.input?.x === 420)
    const reply = parts.find(p => p.part.kind === 'tool-result' && p.part.callId === asked?.part.callId)
    const body = reply?.part.body
    const result = typeof body === 'string' ? body : body?.find(part => part.kind === 'text')?.text
    const clicks = actLog(leg.log).filter(a => a.act === 'click').map(a => a.outcome)
    const typedFrom = took[0]?.at ?? Number.NaN
    const lastReport = took.at(-1)?.sentAt ?? Number.NaN
    const why = `${res.endReason} · driver ${pressed.length}/${keyCount} keys every ${every} ms, bar ${took.length} reports ${lag} ms late, matching times ${sameKeys}, exit ${events.at(-1)?.code ?? 'unseen'} · the act asked ${(asked?.at ?? Number.NaN) - typedFrom} ms into the typing, answered ${(reply?.at ?? Number.NaN) - lastReport} ms after the last report · clicks ${clicks.join(',')}`
    console.log(`  ${why}`)
    check(`pilot: an act asked while he types into the bar for ${ms / 1000} s, a key every ${every} ms and each report ${lag} ms late, runs without waiting out the burst or being refused`, res.status === 0 && sameKeys && took.length === keyCount && asked !== undefined && asked.at > typedFrom && asked.at < (took.at(-1)?.at ?? Number.NaN) && reply !== undefined && (ms === 1000 || reply.at < lastReport) && clicks.join(',') === 'done,done' && !joined(res.final).includes('the operator is typing'), `${why} · second click: ${result ?? 'no text result'}`)
  }
  {
    const sorted = [...roads].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
    const worst = sorted.at(-1) ?? Number.NaN
    console.log(`  the road from this window's daemon to the session's runner and back, ${sorted.length} times during live turns: median ${median.toFixed(1)} ms, worst ${worst.toFixed(1)} ms; reports do not gate the delivered-key clock`)
    check(`pilot: the report's road was timed during the turns, and its worst is well inside the ${BAR_REPORT_MS} ms reporting bound`, sorted.length >= 40 && worst * 4 < BAR_REPORT_MS, `${sorted.length} round trips, median ${median.toFixed(1)} ms, worst ${worst.toFixed(1)} ms · ${[...new Set(roadMisses)].slice(0, 3).join(' · ')}`)
  }
  {
    const leg = await barLeg('pilot-seen', [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'text', text: 'Layer settled.' },
    ])
    const res = await drive(driver, leg, size, [
      ...OPENING('move the layer'),
      { requireAwait: true, awaitText: SEEN, awaitStableTicks: 1, data: '' },
      { requireAwait: true, awaitText: 'Layer settled.', awaitStableTicks: 3, mark: 'end', data: '' },
    ], 200, barEnv(leg, 'unswitched'), 'Layer settled.').finally(() => endLeg(leg))
    const events = await barSettled(leg.bar)
    const text = joined(res.marks.end ?? res.final)
    const why = `${res.endReason} · ${events.map(e => e.in ?? e.out ?? '').join(' ')} · ${text.slice(-500)}`
    printFrame('pilot seen by the screenshots', res.marks.end ?? res.final)
    check('pilot: even a refused bar asks no question', noQuestion(text), why)
    check('pilot: a bar the screenshots still see is never shown: no word reaches it and it is closed', events.some(e => e.in === 'protect') && !events.some(e => e.in === 'show' || e.in === 'lines') && events.some(e => e.in === 'close'), why)
    check('pilot: the terminal says why, once', text.split(SEEN).length === 2, why)
    check('pilot: the act ran as it does without the bar', actLog(leg.log).some(a => a.act === 'click' && a.outcome === 'done'), why)
  }
  {
    const leg = await barLeg('pilot-off', [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'Letting it settle.\n', name: 'Computer', input: { action: 'wait', durationMs: 6000 } },
      { kind: 'tool_use', preText: 'After disable.\n', name: 'Computer', input: { action: 'click', x: 420, y: 220 } },
      { kind: 'text', text: 'Layer done.' },
    ])
    const res = await drive(driver, leg, size, [
      ...OPENING('move the layer'),
      { requireAwait: true, awaitText: 'Letting it settle.', awaitStableTicks: 1, awaitSettleTicks: 12, data: '/computerpilot off' },
      { requireAwait: true, awaitText: '❯ /computerpilot off', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: 'Removed. Computer use goes on as before.', awaitStableTicks: 1, mark: 'off', data: '' },
      { requireAwait: true, awaitText: 'Layer done.', awaitStableTicks: 2, mark: 'end', data: '' },
    ], 300, barEnv(leg, 'quiet'), 'Layer done.').finally(() => endLeg(leg))
    const events = await barSettled(leg.bar)
    const receipts = (JSON.parse(readFileSync(join(scratch, `${leg.tag}-${size.cols}x${size.rows}-grid.json`), 'utf8')) as { sendReceipts?: Array<{ ts: number }> }).sendReceipts ?? []
    const entered = receipts[OPENING('').length + 1]?.ts ?? Number.NaN
    const answered = receipts[OPENING('').length + 2]?.ts ?? Number.NaN
    const after = events.filter(e => e.at >= entered)
    const pid = events.find(e => e.started !== undefined)?.started
    const exited = events.find(e => e.exited !== undefined)
    const why = `${res.endReason} · ${events.map(e => `${e.in ?? e.out ?? (e.started === undefined ? 'exit' : 'start')}@${e.at - entered}`).join(' ')} · answered @${answered - entered} · ${joined(res.final).slice(-300)}`
    check('pilot: /computerpilot off while the bar is showing ends it before it says it is off: the bar got its end and nothing else, and its process was gone first', res.status === 0 && events.some(e => e.in === 'show' && e.at < entered) && after.filter(e => e.in !== undefined).every(e => e.in === 'ended') && exited !== undefined && exited.at <= answered && !alive(pid), why)
    check('pilot: and computer use goes on without it', actLog(leg.log).filter(a => a.act === 'click' && a.outcome === 'done').length === 2 && !events.some(e => e.in === 'avoid' && e.at >= entered), why)
  }
  {
    const leg = await barLeg('pilot-two-windows', [
      { kind: 'tool_use', preText: 'Looking at the canvas.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving the layer.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'Letting it settle.\n', name: 'Computer', input: { action: 'wait', durationMs: 10000 } },
      { kind: 'tool_use', preText: 'After disable.\n', name: 'Computer', input: { action: 'click', x: 420, y: 220 } },
      { kind: 'text', text: 'Layer done.' },
    ])
    const second = drive(driver, { ...leg, tag: `${leg.tag}-second` }, size, [
      ...OPENING('move the layer'),
      { requireAwait: true, awaitText: 'Layer done.', awaitStableTicks: 2, data: '' },
    ], 220, barEnv(leg, 'quiet'), 'Layer done.')
    for (let waited = 0; waited < 60_000 && !barEvents(leg.bar).some(e => e.in === 'show'); waited += 100) await Bun.sleep(100)
    const first = drive(driver, { ...leg, tag: `${leg.tag}-first` }, size, [
      { atTick: 40, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { requireAwait: true, awaitText: 'Type a prompt', awaitStableTicks: 2, data: '/computerpilot off' },
      { afterPrevTicks: 3, data: '\r' },
      { requireAwait: true, awaitText: 'Removed.', awaitStableTicks: 1, data: '' },
    ], 120, barEnv(leg, 'quiet'), 'Removed.')
    const [one, two] = await Promise.all([first, second]).finally(() => endLeg(leg))
    const events = await barSettled(leg.bar)
    const receipts = (JSON.parse(readFileSync(join(scratch, `${leg.tag}-first-${size.cols}x${size.rows}-grid.json`), 'utf8')) as { sendReceipts?: Array<{ ts: number }> }).sendReceipts ?? []
    const entered = receipts[2]?.ts ?? Number.NaN
    const ended = events.find(e => e.exited !== undefined)
    const took = ended === undefined ? Number.NaN : ended.at - entered
    const why = `${one.endReason}/${two.endReason} · ${events.map(e => `${e.in ?? e.out ?? (e.started === undefined ? 'exit' : 'start')}@${e.at - entered}`).join(' ')}`
    console.log(`  the second window's bar ended ${took} ms after /computerpilot off in the first`)
    const afterEnter = events.filter(e => e.at >= entered && e.in !== undefined).map(e => e.in)
    check('pilot: /computerpilot off in one window ends the bar of another window of the same home by its settings watcher, within the watcher\'s own time, while that window\'s turn still holds the screen', one.status === 0 && two.status === 0 && events.some(e => e.in === 'show' && e.at < entered) && afterEnter.includes('ended') && !afterEnter.slice(0, afterEnter.indexOf('ended')).includes('held') && took >= 0 && took <= 2500 && !alive(events.find(e => e.started !== undefined)?.started), why)
  }
  {
    const leg = await startLeg('pilot-old-pack', [{ kind: 'text', text: 'Nothing to do.' }], { holdMs: 800, keyLagMs: 0 })
    writeFileSync(join(leg.home, 'settings.json'), JSON.stringify({ guardrails: { sovereignConsentSeen: true } }))
    const older = 'This install cannot show the bar yet: its desktop pack is older than the bar.'
    const res = await drive(driver, leg, size, [
      ...COMMAND('/computerpilot on'),
      { requireAwait: true, awaitText: older, awaitStableTicks: 2, mark: 'said', data: '' },
    ], 120, { MERCURY_SKIP_PERMISSIONS: '1' }, older).finally(() => endLeg(leg))
    const said = joined(res.marks.said ?? res.final)
    check('pilot: /computerpilot on where the desktop pack cannot start a bar says so and what would change it, never "Added"', said.includes(older) && !said.includes('Added.'), said.slice(-400))
  }
  for (const local of [true, false]) {
    const project = join(scratch, `project-${local ? 'on' : 'off'}`)
    mkdirSync(join(project, '.mercury'), { recursive: true })
    writeFileSync(join(project, '.mercury', 'settings.local.json'), JSON.stringify({ extensions: { enabled: { [PILOT]: local } } }))
    const leg = await barLeg(`pilot-project-${local ? 'on' : 'off'}`, [{ kind: 'text', text: 'Nothing to do.' }], { cwd: project })
    const stays = `Computer Pilot stays ${local ? 'on' : 'off'} in this project:`
    const res = await drive(driver, leg, size, [
      ...COMMAND(local ? '/computerpilot off' : '/computerpilot on'),
      { requireAwait: true, awaitText: stays, awaitStableTicks: 2, mark: 'said', data: '' },
    ], 120, barEnv(leg, 'quiet'), stays).finally(() => endLeg(leg))
    const said = joined(res.marks.said ?? res.final)
    check(local
      ? 'pilot: /computerpilot off where this project\'s own settings turn the bar on says it stays on and where, never "Removed"'
      : 'pilot: /computerpilot on where this project\'s own settings turn the bar off says it stays off and where, never "Added"', said.includes(stays) && said.includes('settings.local.json') && !said.includes('Removed.') && !said.includes('Added.'), said.slice(-400))
  }
  {
    const leg = await barLeg('pilot-queued', [
      { kind: 'text', text: 'Local complete.' },
      { kind: 'tool_use', preText: 'External screen.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'External move.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'tool_use', preText: 'External dwell.\n', name: 'Computer', input: { action: 'wait', durationMs: 4000 } },
      { kind: 'tool_use', preText: 'External later.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'text', text: 'External done.' },
    ])
    const ended = (path: string): number[] => netlines(path).map(line => JSON.parse(line) as { occurredAt?: string; payload?: { metaKind?: string } }).filter(row => row.payload?.metaKind === 'turn-end').map(row => Date.parse(row.occurredAt ?? ''))
    const transcript = (): string | undefined => sessionFiles(join(leg.home, 'projects')).find(path => !path.endsWith('.receipts.jsonl') && ended(path).length > 0)
    const outside = (async (): Promise<string> => {
      for (let waited = 0; waited < 90_000 && transcript() === undefined; waited += 100) await Bun.sleep(100)
      const found = transcript()
      if (found === undefined) return 'the first turn never ended'
      const reply = await daemonOf(leg, { op: 'sessionDispatch', proto: MERCURY_DAEMON_PROTO, clientMessageId: randomUUID(), workspaceDir: leg.cwd, prompt: 'External turn', by: 'operator', targetSessionId: basename(found, '.jsonl') })
      return reply.ok === true ? 'sent' : JSON.stringify(reply)
    })()
    const res = await drive(driver, leg, size, [
      ...OPENING('Local start'),
      { requireAwait: true, awaitText: 'External dwell.', awaitStableTicks: 1, data: 'A queued local line' },
      { requireAwait: true, awaitText: '❯ A queued local line', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: 'External done.', awaitStableTicks: 1, awaitSettleTicks: 4, mark: 'end', data: '' },
    ], 300, barEnv(leg, 'quiet'), 'External done.').finally(() => endLeg(leg))
    const sent = await outside
    const events = await barSettled(leg.bar)
    const found = transcript()
    const rows = found === undefined ? [] : netlines(found).map(line => JSON.parse(line) as { payload?: { attachmentType?: string; fields?: { prompt?: string } } })
    const queued = rows.filter(row => row.payload?.attachmentType === 'queued_command' && row.payload.fields?.prompt === 'A queued local line').length
    const turnEnds = found === undefined ? [] : ended(found)
    const why = `${sent} · ${res.endReason} · ${events.map(e => e.in ?? e.out ?? (e.started === undefined ? 'exit' : 'start')).join(' ')} · ends ${turnEnds.join(',')} · queued ${queued} · ${joined(res.final).slice(-300)}`
    check('pilot: a line typed here while a turn begun elsewhere holds the screen waits in that turn and begins none', sent === 'sent' && res.status === 0 && queued === 1 && turnEnds.length === 2, why)
    check('pilot: and no bar starts for that turn', events.filter(e => e.started !== undefined).length === 0, why)
  }
  {
    const leg = await barLeg('pilot-elsewhere', [
      { kind: 'tool_use', preText: 'Waiting.\n', name: 'Computer', input: { action: 'wait', durationMs: 3000 } },
      { kind: 'text', text: 'Ready.' },
      { kind: 'tool_use', preText: 'Looking from afar.\n', name: 'Computer', input: { action: 'screenshot' } },
      { kind: 'tool_use', preText: 'Moving it from afar.\n', name: 'Computer', input: { action: 'click', x: 400, y: 200 } },
      { kind: 'text', text: 'Moved from afar.' },
    ])
    const outside = (async (): Promise<string> => {
      const ended = (path: string): boolean => netlines(path).some(line => (JSON.parse(line) as { payload?: { kind?: string; metaKind?: string } }).payload?.metaKind === 'turn-end')
      const transcript = (): string | undefined => sessionFiles(join(leg.home, 'projects')).find(path => !path.endsWith('.receipts.jsonl') && ended(path))
      for (let waited = 0; waited < 90_000 && transcript() === undefined; waited += 100) await Bun.sleep(100)
      const found = transcript()
      if (found === undefined) return 'the first turn never ended'
      const reply = await daemonOf(leg, { op: 'sessionDispatch', proto: MERCURY_DAEMON_PROTO, clientMessageId: randomUUID(), workspaceDir: leg.cwd, prompt: '<div>move the layer</div>', by: 'operator', targetSessionId: basename(found, '.jsonl') })
      return reply.ok === true ? 'sent' : JSON.stringify(reply)
    })()
    const res = await drive(driver, leg, size, [
      ...OPENING('get ready'),
      { requireAwait: true, awaitText: 'Waiting.', awaitStableTicks: 1, data: 'and stay ready' },
      { requireAwait: true, awaitText: 'and stay ready', awaitStableTicks: 1, data: '\r' },
      { requireAwait: true, awaitText: 'Moved from afar.', awaitStableTicks: 3, mark: 'end', data: '' },
    ], 300, barEnv(leg, 'add'), 'Moved from afar.').finally(() => endLeg(leg))
    const sent = await outside
    const events = await barSettled(leg.bar)
    const text = joined(res.marks.end ?? res.final)
    printFrame('pilot: a turn started from elsewhere', res.marks.end ?? res.final)
    check('pilot: a line in markup from outside the window started the second turn', sent === 'sent' && res.status === 0, `${sent} · ${res.endReason} · ${text.slice(-400)}`)
    check('pilot: the screen taken in a turn started from elsewhere shows no bar and asks nothing, though a line of this window was taken in the turn before', events.length === 0 && actLog(leg.log).some(a => a.act === 'click' && a.outcome === 'done') && noQuestion(text), `${events.map(e => e.in ?? e.out ?? e.started ?? '').join(' ')} · ${text.slice(-400)}`)
  }
}

finish('prove-slow-computer-interrupt-drive')
