#!/usr/bin/env bun
import { EventEmitter as NodeEventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'
import stringWidth from 'string-width'
import type { SeatStatusV1, SessionLiveV1 } from '../../src/engine/connector/seatLive.ts'
import type { RequestWaitV1 } from '../../src/models/roads/streamIdleBudget.ts'

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}
const ROOT = resolve(argument('--root') ?? join(import.meta.dir, '../..'))
const frameDir = argument('--frames')
const scratchHome = process.env.MERCURY_CONFIG_DIR === undefined ? mkdtempSync(join(tmpdir(), 'status-notice-fit-')) : null
if (scratchHome !== null) process.env.MERCURY_CONFIG_DIR = scratchHome
process.env.MERCURY_CREDENTIAL_STORE ??= 'file'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${!ok && hint ? ` — change: ${hint}` : ''}`)
}
const section = (title: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

const PROJECT = 'fixture-repo'
const ELLIPSIS = '…'

async function main(): Promise<void> {
  const src = (relative: string): string => join(ROOT, 'src', relative)
  const { enableConfigs } = await import(src('platform/settings/config.ts'))
  enableConfigs()
  const bar = await import(src('screen/chat/SwitchboardTagBar.tsx'))
  const { keyHintLabel } = await import(src('screen/widgets/keyHintLabel.ts'))
  const { IDLE_LIVE } = await import(src('engine/connector/seatLive.ts'))
  const { noSessionConnector } = await import(src('engine/connector/noSessionConnector.ts'))
  const slot = await import(src('engine/connector/focusedConnector.ts'))
  const ink = await import(src('screen/themedRenderer.ts'))
  const { default: StdinContext } = await import(src('screen/renderer/elements/StdinContext.ts'))
  const { AppStoreContext } = await import(src('screen/app-state/AppState.tsx'))
  const { createStore } = await import(src('platform/primitives/store.ts'))
  const { getDefaultAppState } = await import(src('screen/app-state/AppStateStore.ts'))
  const React = (await import(Bun.resolveSync('react', join(ROOT, 'src')))).default

  const t0 = 1_700_000_000_000
  const thinking: SessionLiveV1 = { ...IDLE_LIVE, inFlight: true, phase: 'thinking', agentsWaiting: 0, inProgressToolUseIDs: new Set<string>(), turnStartedAtMs: t0 }
  const waiting: SessionLiveV1 = { ...thinking, phase: 'waiting', agentsWaiting: 4 }
  const resting: SeatStatusV1 = { title: 'hello sol', projectLabel: PROJECT, interrupting: false, hardStopping: false, wait: null, quietMs: null, watchdogMs: 3_000, phaseMs: null, toolBudgetMs: null, stuck: false }
  const statusWith = (over: Partial<SeatStatusV1>): SeatStatusV1 => ({ ...resting, ...over })
  const coldWait: RequestWaitV1 = { kind: 'first-byte', cold: true, promptTokens: 62_000, model: 'Opus 5', budgetMs: 78_000, sinceMs: t0, attempt: 1 }
  const warmWait: RequestWaitV1 = { kind: 'first-byte', cold: false, promptTokens: 900, model: 'Opus 5', budgetMs: 360_000, sinceMs: t0, attempt: 1 }
  const retryWait: RequestWaitV1 = { kind: 'retry', attempt: 2, of: 5, reason: 'a 529', delayMs: 8_000, sinceMs: t0 }
  const reconnectWait: RequestWaitV1 = { kind: 'retry', attempt: 1, of: 6, reason: 'network unreachable (ENETUNREACH)', delayMs: 2_000, sinceMs: t0 }
  const SENTENCE = 'ingesting a 62k-token prompt on Opus 5'
  const COLD_PARTS = [SENTENCE, 'ingesting a 62k-token prompt', 'ingesting prompt', 'ingesting'] as const
  const coldPartForBudget = (budget: number): string => COLD_PARTS.find(part => stringWidth(part) <= budget) ?? 'ingesting'
  const notices: Array<[string, SessionLiveV1, SeatStatusV1]> = [
    ['cold ingest', thinking, statusWith({ wait: coldWait })],
    ['cold ingest past its budget', thinking, statusWith({ wait: coldWait, quietMs: 95_000 })],
    ['warm first byte', thinking, statusWith({ wait: warmWait, quietMs: 300_000 })],
    ['retry wait', thinking, statusWith({ wait: retryWait })],
    ['reconnect wait', thinking, statusWith({ wait: reconnectWait })],
    ['stuck', thinking, statusWith({ stuck: true, quietMs: 45_000, watchdogMs: 60_000 })],
    ['interrupting', thinking, statusWith({ interrupting: true })],
    ['interrupting again', thinking, statusWith({ interrupting: true, hardStopping: true })],
    ['waiting on crewmates', waiting, resting],
  ]

  section('S1 the words of every notice, pure: the ingest sentence is whole, and the fit rule keeps its tail clause')
  {
    const line = bar.statusLine(thinking, notices[0]![2])
    check('the cold ingest wait spells the prompt and the model, whole, and names no limit before five minutes of no activity', line === SENTENCE, line, 'statusLine in src/screen/chat/SwitchboardTagBar.tsx must spell the prompt size and the model for a cold wait, and no first-byte budget before five minutes of no activity')
    for (const [name, live, s] of notices) {
      const words = bar.statusLine(live, s)
      check(`${name}: the row has words`, words !== '', words, 'statusLine in src/screen/chat/SwitchboardTagBar.tsx must return words for this notice state')
    }
    const fixed = 1 + stringWidth(PROJECT) + 3 + 2 + stringWidth(bar.escBackHint(thinking, resting))
    check('at 150 columns the fit rule leaves the sentence untouched', bar.fitStatusLine(SENTENCE, 150, fixed) === SENTENCE, bar.fitStatusLine(SENTENCE, 150, fixed), 'fitStatusLine and statusLineBudget in src/screen/chat/SwitchboardTagBar.tsx must leave a line that fits untouched')
    const narrow = bar.fitStatusLine(SENTENCE, 60, fixed)
    const narrowBudget = bar.statusLineBudget(60, fixed)
    const narrowExpected = coldPartForBudget(narrowBudget)
    check('at 60 columns the fit rule drops whole parts of the sentence: no ellipsis, no word cut', narrow === narrowExpected && narrow !== SENTENCE && !narrow.includes(ELLIPSIS) && stringWidth(narrow) <= narrowBudget, `${JSON.stringify(narrow)} (expected ${JSON.stringify(narrowExpected)}, budget ${narrowBudget})`, 'fitStatusLine in src/screen/chat/SwitchboardTagBar.tsx and shortenRequestWaitLine in src/models/roads/streamIdleBudget.ts must drop whole parts and stay within statusLineBudget')
    const fixedOn = (platform: string): number => 1 + stringWidth(PROJECT) + 3 + 2 + stringWidth(keyHintLabel('esc interrupts · ⇧← back', platform))
    const offMacFixed = fixedOn('linux')
    const macNarrow = bar.fitStatusLine(SENTENCE, 60, fixedOn('macos'))
    const linuxNarrow = bar.fitStatusLine(SENTENCE, 60, offMacFixed)
    check('at 60 columns macOS keeps "ingesting prompt" and off-mac drops one more whole part to "ingesting"', macNarrow === 'ingesting prompt' && linuxNarrow === 'ingesting', `mac=${JSON.stringify(macNarrow)} linux=${JSON.stringify(linuxNarrow)}`, 'fitStatusLine in src/screen/chat/SwitchboardTagBar.tsx and shortenRequestWaitLine in src/models/roads/streamIdleBudget.ts must drop whole parts for each platform way-back label')
    const warm = bar.statusLine(thinking, notices[2]![2])
    const floor = bar.fitStatusLine(warm, 60, offMacFixed)
    check('off-mac the way back spells shift+ and the 60-column fixed cells are five wider: the warm wait quiet for five minutes hits the budget floor and the ellipsis still leads its tail', offMacFixed === fixedOn('macos') + 5 && floor.startsWith(ELLIPSIS) && floor.endsWith('5m so far') && stringWidth(floor) === bar.statusLineBudget(60, offMacFixed), `${floor} (budget ${bar.statusLineBudget(60, offMacFixed)})`, 'fitStatusLine and statusLineBudget in src/screen/chat/SwitchboardTagBar.tsx must put the ellipsis ahead of the tail clause at the budget floor, and keyHintLabel must spell shift+ off macOS')
  }

  const settle = async (): Promise<void> => {
    for (let index = 0; index < 6; index++) {
      ink.flushPendingSyncWork()
      await new Promise<void>(resolveTick => setTimeout(resolveTick, 5))
    }
  }
  type Seat = { setLive(next: SessionLiveV1): void; setStatus(next: SeatStatusV1): void }
  const WS = join(mkdtempSync(join(tmpdir(), 'status-notice-ws-')), 'mercury')
  mkdirSync(join(WS, '.git'), { recursive: true })
  writeFileSync(join(WS, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  let HEAD = 'fixture-model'
  function seatFixture(sessionId: string, initial: { live: SessionLiveV1; status: SeatStatusV1 }): Seat {
    const liveListeners = new Set<() => void>()
    const roster = { rows: [], mission: [], samples: [], reported: true }
    let live = initial.live
    let seatStatus = initial.status
    return Object.assign(Object.create(noSessionConnector()), {
      sessionId: () => sessionId,
      records: () => [],
      subscribeRecords: () => () => {},
      modelFacts: () => ({ effective: 'fixture-model', effectiveSource: 'live', main: 'fixture-model', setting: null, sessionPin: null, effort: null, effortSent: null, pendingSwitch: null }),
      subscribeModel: () => () => {},
      workspace: () => ({ cwd: WS, originalCwd: WS, projectRoot: WS }),
      workRoster: () => roster,
      subscribeWork: () => () => {},
      live: () => live,
      subscribeLive: (listener: () => void) => {
        liveListeners.add(listener)
        return () => {
          liveListeners.delete(listener)
        }
      },
      status: () => seatStatus,
      tail: () => ({ subscribe: () => () => {}, getSnapshot: () => null, read: () => null }),
      setLive(next: SessionLiveV1): void {
        live = next
        for (const listener of liveListeners) listener()
      },
      setStatus(next: SeatStatusV1): void {
        seatStatus = next
        for (const listener of liveListeners) listener()
      },
    }) as Seat
  }

  async function mount(columns: number, rows: number, element: unknown) {
    const emitter = new ink.EventEmitter()
    const stdin = Object.assign(new NodeEventEmitter(), { isTTY: true, isRaw: false, setRawMode() { return this }, setEncoding() { return this }, read() { return null }, unref() { return this }, ref() { return this }, pause() { return this }, resume() { return this } }) as unknown as NodeJS.ReadStream
    const stream = new PassThrough()
    stream.resume()
    const stdout = Object.assign(stream, { columns, rows }) as unknown as NodeJS.WriteStream
    const context = { stdin, setRawMode() {}, isRawModeSupported: true, internal_exitOnCtrlC: false, internal_eventEmitter: emitter, internal_querier: null }
    const store = createStore(getDefaultAppState())
    const node = React.createElement(StdinContext.Provider, { value: context }, React.createElement(AppStoreContext.Provider, { value: store }, element))
    let painted = (): void => {}
    const firstFrame = new Promise<void>(resolvePaint => { painted = resolvePaint })
    const instance = await ink.render(node, { stdin, stdout, patchConsole: false, exitOnCtrlC: false, onFrame: () => painted() })
    await firstFrame
    await settle()
    return {
      frame: (): string => stripAnsi(instance.lastFrame()).replace(/\n$/, ''),
      close(): void {
        instance.unmount()
        instance.cleanup()
        stream.destroy()
      },
    }
  }
  if (frameDir !== undefined) mkdirSync(frameDir, { recursive: true })
  const saveFrame = (name: string, frame: string): void => {
    if (frameDir !== undefined) writeFileSync(join(frameDir, `${name}.txt`), `${frame}\n`)
  }
  const quote = (frame: string): string => JSON.stringify(frame.replace(/ {3,}/g, m => ` <${m.length} blank> `))

  type Painted = { row: string; hint: string; words: string }
  async function paint(columns: number, rows: number, name: string | null, scenes: Array<[string, SessionLiveV1, SeatStatusV1]>): Promise<Map<string, Painted>> {
    const seat = seatFixture(`session-${columns}`, { live: IDLE_LIVE, status: resting })
    slot.setFocusedSessionConnector(seat)
    const mounted = await mount(columns, rows, React.createElement(bar.FocusedSessionStatusRow))
    const out = new Map<string, Painted>()
    const rested = mounted.frame()
    HEAD = /^ ready · (fixture-model(?: · \S+)?)(?:\s{2,}|$)/.exec(rested)?.[1] ?? HEAD
    check(`${columns}: the row rests before the turn (the drive's own starting frame)`, rested.trimStart().startsWith('ready') && !rested.includes(PROJECT), quote(rested), 'FocusedSessionStatusRow in src/screen/chat/SwitchboardTagBar.tsx must paint the resting row (ready, no project label) before a turn starts')
    for (const [label, live, s] of scenes) {
      seat.setLive(live)
      seat.setStatus(s)
      await settle()
      const row = mounted.frame()
      if (name !== null) saveFrame(`${name}-${columns}x${rows}-${label.replace(/[^a-z0-9]+/g, '-')}`, row)
      out.set(label, { row, hint: bar.escBackHint(live, s), words: bar.statusLine(live, s) })
      seat.setLive(IDLE_LIVE)
      seat.setStatus(resting)
      await settle()
    }
    mounted.close()
    slot._resetFocusedSessionConnectorForTesting()
    return out
  }
  const rightEdge = (painted: Painted, columns: number): boolean => {
    const trimmed = painted.row.trimEnd()
    return trimmed.endsWith(painted.hint) && stringWidth(trimmed) === columns - 1 && !painted.row.includes('\n')
  }
  const cutBare = (painted: Painted): boolean => {
    const shown = painted.row.slice(` ${HEAD} · `.length).split(/ {3,}/)[0] ?? ''
    return shown.length < painted.words.length && painted.words.startsWith(shown) && !shown.includes(ELLIPSIS)
  }
  const planOf = (painted: Painted, columns: number) => bar.statusRowPlan({ columns, head: HEAD, rest: painted.words, samples: [], folder: 'mercury', branch: 'main', backHint: painted.hint })
  const fixedOf = (painted: Painted, columns: number): number => planOf(painted, columns).fixedWidth
  const lawful = (label: string, painted: Painted, columns: number): void => {
    const plan = planOf(painted, columns)
    const fixed = plan.fixedWidth
    const fitted = plan.rest
    const whole = stringWidth(painted.words) <= bar.statusLineBudget(columns, fixed)
    const room = fixed + stringWidth(fitted) <= columns
    const fitHint = 'statusRowPlan, fitStatusLine and FocusedSessionStatusRow in src/screen/chat/SwitchboardTagBar.tsx must fit the words, the model, the folder and the way back into the columns without a bare cut'
    const detail = `${quote(painted.row)} fitted=${JSON.stringify(fitted)} right=${JSON.stringify(plan.right)}`
    if (fitted === '') check(`${label} @${columns}: no room for the words under the floor — they leave; the model leads and the way back stands`, painted.row.startsWith(` ${HEAD.slice(0, 3)}`) && !painted.row.includes(` · ${painted.words.slice(0, 6)}`) && rightEdge(painted, columns), detail, fitHint)
    else if (whole) check(`${label} @${columns}: the words paint whole after the model and effort, the way back at the right edge`, painted.row.startsWith(` ${HEAD} · ${painted.words}`) && !painted.row.includes(ELLIPSIS) && rightEdge(painted, columns), detail, fitHint)
    else if (room) check(`${label} @${columns}: the shortened words keep the tail clause, the way back at the right edge`, painted.row.startsWith(` ${HEAD} · ${fitted}`) && (fitted.includes(ELLIPSIS) || /^(?:ingesting|waiting|gives up after)\b/.test(fitted)) && fitted.endsWith(painted.words.slice(-4)) && rightEdge(painted, columns), detail, fitHint)
    else check(`${label} @${columns}: no room beside the fixed cells — the row's own end cut marks the cut and keeps the way back`, painted.row.startsWith(` ${HEAD.slice(0, 3)}`) && painted.row.includes(ELLIPSIS) && rightEdge(painted, columns), detail, fitHint)
    check(`${label} @${columns}: never a bare cut, within the width, one line`, (fitted === '' || !cutBare(painted)) && stringWidth(painted.row) <= columns && !painted.row.includes('\n'), quote(painted.row), fitHint)
  }

  section('S2 at 150 columns the cold ingest sentence paints whole after the resting row, the way back at the right edge')
  const wide = await paint(150, 34, 'status-row', notices)
  {
    const cold = wide.get('cold ingest')!
    check('the row reads the model and effort, the separator, the whole sentence, then the folder and branch', cold.row.startsWith(` ${HEAD} · ${SENTENCE}`) && cold.row.includes(' mercury ⌥ main  '), quote(cold.row), 'FocusedSessionStatusRow and statusRowPlan in src/screen/chat/SwitchboardTagBar.tsx must paint the whole sentence then the folder and branch at 150 columns')
    check('no bare cut: the words are never followed by blank columns before the way back', !cutBare(cold), quote(cold.row), 'statusRowPlan in src/screen/chat/SwitchboardTagBar.tsx must not leave the words cut with blank columns before the way back')
    check("the way back carries the esc clause and stands at the right edge", cold.hint === keyHintLabel('esc interrupts · ⇧← back') && rightEdge(cold, 150), quote(cold.row), 'escBackHint and the right-edge placement in src/screen/chat/SwitchboardTagBar.tsx must carry the esc clause at the last column')
    for (const [label] of notices) lawful(label, wide.get(label)!, 150)
  }

  section('S3 at 60 columns the words leave under the floor — the model and effort and the way back stand, never a bare cut')
  const tight = await paint(60, 21, 'status-row', notices)
  {
    const cold = tight.get('cold ingest')!
    const fitted = planOf(cold, 60).rest
    check('at 60 the words leave under the floor: the model and effort stand, the folder and branch gone, the way back at the right edge', fitted === '' && cold.row.startsWith(` ${HEAD}`) && !cold.row.includes('ingesting') && !cold.row.includes('mercury') && rightEdge(cold, 60), `${quote(cold.row)} fitted=${JSON.stringify(fitted)}`, 'statusRowPlan in src/screen/chat/SwitchboardTagBar.tsx must drop the words, the folder and the branch at 60 columns and keep the model and the way back')
    for (const [label] of notices) lawful(label, tight.get(label)!, 60)
  }

  section('S4 the frames at 178x51 and 80x21: the sentence whole where there is room, the rule where there is not')
  {
    const cold = notices.slice(0, 1)
    const roomy = (await paint(178, 51, 'status-row', cold)).get('cold ingest')!
    check('178: the sentence whole after the model and effort, the folder and branch, the way back at the right edge', roomy.row.startsWith(` ${HEAD} · ${SENTENCE}`) && roomy.row.includes(' mercury ⌥ main  ') && rightEdge(roomy, 178), quote(roomy.row), 'FocusedSessionStatusRow and statusRowPlan in src/screen/chat/SwitchboardTagBar.tsx must paint the whole sentence, the folder and branch, and the way back at 178 columns')
    const small = (await paint(80, 21, 'status-row', cold)).get('cold ingest')!
    const smallPlan = planOf(small, 80)
    const fitted = smallPlan.rest
    const smallExpected = coldPartForBudget(bar.statusLineBudget(80, smallPlan.fixedWidth))
    check("80: whole parts drop cleanly (no mid-word cut, no limit before five minutes of no activity), the way back at the right edge", small.row.startsWith(` ${HEAD} · ${fitted}`) && fitted === smallExpected && fitted !== SENTENCE && !fitted.includes(ELLIPSIS) && rightEdge(small, 80), `${quote(small.row)} fitted=${JSON.stringify(fitted)} expected=${JSON.stringify(smallExpected)}`, 'fitStatusLine and statusRowPlan in src/screen/chat/SwitchboardTagBar.tsx must drop whole parts at 80 columns')
  }
}

try {
  await main()
} finally {
  if (scratchHome !== null) rmSync(scratchHome, { recursive: true, force: true })
}

console.log(`\n ${checks} checks, ${failures} failures`)
console.log(failures === 0 ? 'prove-status-notice-fit: ALL LAWS HOLD' : `prove-status-notice-fit: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
