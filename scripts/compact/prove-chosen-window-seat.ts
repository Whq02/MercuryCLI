#!/usr/bin/env bun
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import type { Frame } from '../lib/rows.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { closeWorld, DIST, LEAD_GATE, LEAD_MODEL, makeTally, makeWorld, NODE, sleep } from '../crew/crew-world.ts'

if (process.env.MERCURY_CONFIG_DIR) process.env.TMPDIR = process.env.MERCURY_CONFIG_DIR
const SEAT_MODEL = 'claude-fable-5-2'
const SEAT_GATE = 'fable-5-2'
const FOLD = 'Write the running record of this conversation'
const CHOSEN = 100_000
const CHOSEN_FOLD_LINE = 64_500
const STEP = 10_000
const BASE = 11_048
const ROUNDS = 40
const REPORTED = BASE + STEP * ROUNDS
const TOLD = 'no longer fits the 100,000-token auto-compact window with room for a reply, and could not be folded to fit, so it carries on under its model\'s own 1,000,000-token window. /config changes the window.'
const WHERE = 'holdBlockingLimit in src/engine/loop/turn/makeRequest.ts must send a seat\'s request its model\'s own window holds, and overWindowNotice in src/engine/compaction/overflowRecovery.ts must tell the seat\'s lead once through enqueueCrewmateReceiptRow'

const note = (round: number, index: number): string => `Round ${round} note ${index + 1}: module ${(index * 7919 + round) % 1000} changed and its ${(index * 31) % 97} checks pass.`
const notes = (round: number, chars: number): string => {
  const out: string[] = []
  for (let index = 0, size = 0; size < chars; index++) {
    const line = note(round, index)
    out.push(line)
    size += line.length + 1
  }
  return out.join(' ')
}
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, model: LEAD_MODEL, whenModel: LEAD_GATE }) as ScriptedTurn
const seat = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, model: SEAT_MODEL, whenModel: SEAT_GATE }) as ScriptedTurn

const tally = makeTally('prove-chosen-window-seat')
const gate = mkdtempSync(join(tmpdir(), 'chosen-window-seat-gate-'))
const flag = join(gate, 'go')
const step = (round: number): ScriptedTurn =>
  seat({
    kind: 'tool_use',
    name: 'Bash',
    preText: notes(round, 24_000),
    input: round < ROUNDS ? { command: 'true', description: `Step ${round}` } : { command: `until [ -f '${flag}' ]; do sleep 0.2; done; printf HELD`, description: 'Wait for the word' },
    usage: { input_tokens: BASE + STEP * (round - 1), output_tokens: STEP },
  })
const scene = await makeWorld('chosen-window-seat', [
  lead({ kind: 'tool_use', name: 'Crewmate', input: { name: 'lane', run_in_background: true, model: SEAT_MODEL, crewmate_type: 'mercury-crew', description: 'Lane far over the window', prompt: 'Work through every step, then report.' } }),
  lead({ kind: 'text', text: 'LAUNCHED' }),
  ...Array.from({ length: 6 }, () => lead({ kind: 'text', text: 'LEAD-MORE' })),
  ...Array.from({ length: ROUNDS }, (_, index) => step(index + 1)),
  seat({ kind: 'text', text: `<summary>${notes(99, 480_000)}</summary>`, whenBody: FOLD, stopReason: 'end_turn' }),
  seat({ kind: 'tool_use', name: 'Bash', input: { command: 'printf AFTER', description: 'One more step' }, usage: { input_tokens: 185_000, output_tokens: 40 } }),
  seat({ kind: 'text', text: 'LANE-DONE', usage: { input_tokens: 186_000, output_tokens: 40 } }),
  ...Array.from({ length: 4 }, (_, index) => seat({ kind: 'text', text: 'LANE-MORE', usage: { input_tokens: 187_000 + index * 500, output_tokens: 40 } })),
])
const frames: Frame[] = []
let rowsOut = ''
let leadErr = ''
const host = hostRunner({
  node: NODE,
  dist: DIST,
  argv: ['--model', LEAD_MODEL, '--allowed-tools', 'Crewmate', 'Bash', '--mode', 'sovereign'],
  cwd: scene.project,
  env: scene.env as Record<string, string | undefined>,
  home: scene.env.MERCURY_CONFIG_DIR ?? scene.project,
  raw: text => {
    rowsOut += text
  },
  onRow: frame => frames.push(frame),
})
host.child.stderr!.on('data', (chunk: Buffer) => {
  leadErr += chunk.toString('utf8')
})
void host.initialize().catch(() => undefined)
let leadDone = false
const leadExited = new Promise<number | null>(resolveExit => host.child.on('close', code => {
  leadDone = true
  resolveExit(code)
}))
const waitFor = async (label: string, test: () => boolean | Promise<boolean>, timeoutMs = 180_000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (!(await test())) {
    if (leadDone || Date.now() >= deadline) {
      console.log(`  [WAIT TIMEOUT] ${label}\n--- rows tail ---\n${rowsOut.slice(-1500)}\n--- stderr tail ---\n${leadErr.slice(-800)}`)
      return false
    }
    await sleep(50)
  }
  return true
}
type Request = { raw: string; body: { model?: string } }
const requestsOf = (model: string): Request[] => (scene.fixture.messageRequests() as Request[]).filter(request => request.body.model === model)
const summariesOf = (model: string): Request[] => requestsOf(model).filter(request => request.raw.includes(FOLD))
const turnsOf = (model: string): Request[] => requestsOf(model).filter(request => !request.raw.includes(FOLD))
const tokensOf = (request: Request | undefined): number => (request === undefined ? Number.NaN : Math.ceil(request.raw.length / 4))
const count = (text: string, words: string): number => text.split(words).length - 1
const foldPoint = async (): Promise<number> => {
  const facts = (await host.peer.request('session/facts', {} as never, { deadlineMs: 15_000 }).catch(() => null)) as { usage?: { context?: { compact_at_pct?: number | null; window?: number } } } | null
  const context = facts?.usage?.context
  return context === undefined || context.compact_at_pct === null || context.compact_at_pct === undefined || context.window === undefined ? Number.NaN : Math.round((context.compact_at_pct * context.window) / 100)
}
const choose = (window: number): void => {
  const file = join(scene.config, '.mercury.json')
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), autoCompactWindow: window }))
}

try {
  tally.section(`row 6 — a crewmate at ${REPORTED.toLocaleString('en-US')} tokens when a window of 100,000 is chosen, on a model that holds 1,000,000`)
  host.peer.request('queue/add', { type: 'prompt', content: 'Launch the lane.' } as never, { deadlineMs: 90_000 }).catch(() => undefined)
  const grown = await waitFor('the crewmate never reached its last step', () => turnsOf(SEAT_MODEL).length >= ROUNDS && frames.filter(frame => frame.type === 'tool_call' && frame.tool === 'Bash').length >= ROUNDS)
  tally.check(`the crewmate works through ${ROUNDS} steps under auto and waits in the last one, at ${REPORTED.toLocaleString('en-US')} tokens reported`, grown && summariesOf(SEAT_MODEL).length === 0, `${JSON.stringify({ turns: turnsOf(SEAT_MODEL).length, summaries: summariesOf(SEAT_MODEL).length })} — ${WHERE}`)
  const before = turnsOf(SEAT_MODEL).at(-1)
  choose(CHOSEN)
  const read = await waitFor('the session never read the chosen window', async () => (await foldPoint()) === CHOSEN_FOLD_LINE, 30_000)
  tally.check('the session reads the window chosen while the crewmate runs (fold point 64,500)', read, `${await foldPoint()} — ${WHERE}`)
  writeFileSync(flag, 'go')
  const done = await waitFor('the crewmate never finished', () => requestsOf(LEAD_MODEL).some(request => request.raw.includes('LANE-DONE')) || frames.some(frame => frame.type === 'task' && (frame.state === 'failed' || frame.state === 'completed')))
  await waitFor('the lead never heard of the crewmate\'s end', () => requestsOf(LEAD_MODEL).some(request => request.raw.includes('LANE-DONE') || request.raw.includes('Prompt is too long')), 30_000)
  const leadSaw = requestsOf(LEAD_MODEL).at(-1)?.raw ?? ''
  const after = turnsOf(SEAT_MODEL)
  tally.check('the crewmate\'s turn answers: it folds once, takes one more step and reports', done && leadSaw.includes('LANE-DONE') && !leadSaw.includes('Prompt is too long') && summariesOf(SEAT_MODEL).length === 1 && after.length === ROUNDS + 2, `${JSON.stringify({ done, summaries: summariesOf(SEAT_MODEL).length, turns: after.length, refused: /Prompt is too long[^"\\]{0,260}/.exec(leadSaw)?.[0] })} — ${WHERE}`)
  tally.check('its fold could not reach the chosen window and still landed smaller: the requests after it are over 77,000 tokens and under the one before', after.length === ROUNDS + 2 && tokensOf(after.at(-1)) >= 77_000 && tokensOf(after.at(-1)) < tokensOf(before), `${JSON.stringify({ before: tokensOf(before), after: after.slice(ROUNDS).map(tokensOf) })} — ${WHERE}`)
  tally.check('its lead is told once, in the house form of a crewmate note: status running, the seat named, both windows', count(leadSaw, TOLD) === 1 && /<status>running<\/status>[^<]*<summary>Crewmate \\"Lane far over the window\\" \(about [\d,]+ tokens\) no longer fits the 100,000-token/.test(leadSaw), `${JSON.stringify({ told: count(leadSaw, TOLD), near: /.{0,160}auto-compact window.{0,200}/.exec(leadSaw)?.[0] })} — ${WHERE}`)
  console.log(`  SAID to the lead: ${/Crewmate \\"Lane far over the window\\" \(about [^<]*/.exec(leadSaw)?.[0]?.replaceAll('\\"', '"') ?? ''}`)
  const taskId = frames.find(frame => frame.type === 'task' && frame.state === 'started')?.task_id
  for (const wake of [1, 2]) {
    const turnsBefore = turnsOf(SEAT_MODEL).length
    const endsBefore = frames.filter(frame => frame.type === 'task' && frame.state === 'ended').length
    const answer = await host.peer.request('agent/resume', { agent_id: taskId, note: `Carry on, wake ${wake}.` } as never, { deadlineMs: 30_000 }).catch((error: unknown) => ({ refused: String(error) }))
    const woke = await waitFor(`wake ${wake}: the seat never took its turn`, () => turnsOf(SEAT_MODEL).length > turnsBefore && frames.filter(frame => frame.type === 'task' && frame.state === 'ended').length > endsBefore, 90_000)
    tally.check(`wake ${wake}: the seat answers over the chosen window with no second fold`, woke && summariesOf(SEAT_MODEL).length === 1 && tokensOf(turnsOf(SEAT_MODEL).at(-1)) >= 77_000, `${JSON.stringify({ answer, woke, summaries: summariesOf(SEAT_MODEL).length, tokens: tokensOf(turnsOf(SEAT_MODEL).at(-1)) })} — the hold of src/engine/compaction/windowHold.ts must outlive a seat's run: its store is not a live one, so the end of a run leaves it`)
  }
  const leadTurns = requestsOf(LEAD_MODEL).length
  host.peer.request('queue/add', { type: 'prompt', content: 'Say where the lane stands.' } as never, { deadlineMs: 90_000 }).catch(() => undefined)
  const asked = await waitFor('the lead never took its last turn', () => requestsOf(LEAD_MODEL).length > leadTurns && (requestsOf(LEAD_MODEL).at(-1)?.raw ?? '').includes('Say where the lane stands.'), 90_000)
  const heard = requestsOf(LEAD_MODEL).at(-1)?.raw ?? ''
  tally.check('after two wakes the lead has still been told once', asked && count(heard, TOLD) === 1, `${JSON.stringify({ asked, told: count(heard, TOLD) })} — ${WHERE}`)
  const seatSaid = turnsOf(SEAT_MODEL).at(-1)?.raw ?? ''
  tally.check('the seat itself is told once: its last request, sent over the chosen window, holds the sentence no more than once', count(seatSaid, 'auto-compact window') <= 1, `${count(seatSaid, 'auto-compact window')} — ${WHERE}`)
} finally {
  host.child.kill('SIGTERM')
  await Promise.race([leadExited, sleep(60_000)])
  if (!leadDone) host.child.kill('SIGKILL')
  host.peer.close('the proof ended')
  await closeWorld(scene)
  rmSync(gate, { recursive: true, force: true })
}
tally.finish()
