#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { ownerOf, toolContext } from './computerToolKit.ts'

delete process.env.NODE_ENV
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { EvalTool } = await import('../../src/tools/eval/EvalTool.ts')
const { evalKernelManager } = await import('../../src/tools/engines/eval-kernels/kernelManager.ts')
const { runToolUse } = await import('../../src/engine/tool-dispatch/toolExecution.ts')
const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { unwrapToolUseError } = await import('../../src/engine/message-shapes/rejectionText.ts')
const { createRunnerAsks } = await import('../../src/daemon/runner/runnerAsks.ts')
const { createPeer } = await import('../../src/daemon/runner-wire/peer.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const { FakeDesktopDriver } = await import('../../src/integrations/desktop/fakeDesktopDriver.ts')
const { desktopClaimHeld } = await import('../../src/integrations/desktop/desktopClaim.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
type ToolUseContext = import('../../src/tools/kit/tool.ts').ToolUseContext
type CanUseToolFn = import('../../src/tools/kit/tool.ts').CanUseToolFn
type DesktopApplication = import('../../src/integrations/desktop/driver.ts').DesktopApplication
type ComputerInput = import('../../src/tools/computer/ComputerTool.ts').Input

const bounds = { x: 100, y: 100, width: 900, height: 600 }
const notes: DesktopApplication = { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds }
const editor: DesktopApplication = { identity: 'com.example.Editor', name: 'Editor', pid: 4646, windowId: 'editor', title: 'Notes', bounds }
const terminal: DesktopApplication = { identity: 'com.example.Terminal', name: 'Terminal', pid: 4100, windowId: '101', title: 'mercury', bounds: { x: 0, y: 700, width: 1440, height: 200 } }
const scene = join(scratchDir('cell-guards'), 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'cell', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: notes,
  ownTerminal: terminal,
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [{ role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } }] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const driver = resolved.driver
if (!(driver instanceof FakeDesktopDriver)) throw new Error('the stand-in driver did not resolve')
const fake = driver

let front = notes
let frontAfterFirstKey: DesktopApplication | null = null
let frontAtCard: DesktopApplication | null = null
let abortAfterKeyDown: AbortController | null = null
fake.frontmostApplication = async () => ({ ok: true, value: { ...front } })
const tapKey = fake.keyTap.bind(fake)
fake.keyTap = async (...args) => {
  const answer = await tapKey(...args)
  if (frontAfterFirstKey !== null) {
    front = frontAfterFirstKey
    frontAfterFirstKey = null
  }
  return answer
}
const pressKey = fake.keyDown.bind(fake)
fake.keyDown = async (...args) => {
  const answer = await pressKey(...args)
  const controller = abortAfterKeyDown
  abortAfterKeyDown = null
  if (controller !== null) setTimeout(() => controller.abort(), 150)
  return answer
}
const INPUTS = new Set(['keyTap', 'typeText', 'keyDown', 'keyUp', 'click', 'releaseAll'])
const acted = (from: number): string => fake.acts.slice(from).filter(act => INPUTS.has(act.act)).map(act => act.act).join(',')

const toHost = new PassThrough()
const toRunner = new PassThrough()
const runner = createPeer({ input: toRunner, output: toHost, side: 'runner', log() {} })
const host = createPeer({ input: toHost, output: toRunner, side: 'host', log() {} })
const capabilities = { holds_asks: true, elicitation: false, partial_rows: false }
runner.onRequest('initialize', () => ({ protocol: 1, runner: { version: '1.0.0', pid: process.pid }, session_id: 'sess-cell-guards' }))
await host.request('initialize', { protocol: 1, host: { name: 'proof', version: '1' }, capabilities })
const cards: string[] = []
let refusals: Array<string | null> = []
host.onRequest('permission/request', params => {
  cards.push(`${params.tool_name} ${JSON.stringify(params.input)}`)
  if (frontAtCard !== null) {
    front = frontAtCard
    frontAtCard = null
  }
  const refusal = refusals.shift() ?? null
  return refusal === null ? { outcome: 'allow' as const } : { outcome: 'deny' as const, message: refusal }
})
const sessionDoor = createRunnerAsks(runner, () => capabilities).createCanUseTool()
let doorCalls = 0
const door: CanUseToolFn = (...args) => {
  doorCalls += 1
  return sessionDoor(...args)
}

let serial = 0
function sessionOf(options: { deny?: string[]; controller?: AbortController } = {}): ToolUseContext {
  const seed = toolContext(options)
  const appState = { ...seed.getAppState(), sessionHooks: new Map() }
  const context: ToolUseContext = { ...seed, getAppState: () => appState, options: { ...seed.options, tools: [ComputerTool, EvalTool] } }
  session.forgetDesktopOwner(ownerOf(context))
  return context
}

interface Told {
  answers: string[]
  stopped: string | null
}

async function lone(context: ToolUseContext, inputs: ComputerInput[]): Promise<Told> {
  const answers: string[] = []
  for (const input of inputs) {
    const id = `toolu_lone_${++serial}`
    const block = { type: 'tool_use' as const, id, name: 'Computer', input }
    const parent = createAssistantMessage({ content: [block] })
    for await (const update of runToolUse(block, parent, door, context)) {
      const content = update.message?.type === 'user' ? update.message.message.content : undefined
      if (!Array.isArray(content)) continue
      for (const part of content) {
        if (part.type !== 'tool_result' || part.tool_use_id !== id) continue
        const text = typeof part.content === 'string' ? part.content : (part.content ?? []).map(piece => (piece.type === 'text' ? piece.text : '')).join('\n')
        if (part.is_error === true) return { answers, stopped: unwrapToolUseError(text) }
        answers.push(text)
      }
    }
  }
  return { answers, stopped: null }
}

async function runCell(context: ToolUseContext, code: string, onAnswer: () => void = () => undefined) {
  const toolUseId = `toolu_cell_${++serial}`
  const input = { language: 'js' as const, code }
  const parent = createAssistantMessage({ content: [{ type: 'tool_use', id: toolUseId, name: 'Eval', input }] })
  return (await EvalTool.call(input, { ...context, toolUseId }, door, parent, progress => {
    if (progress.data.kind === 'nested' && progress.data.message.type === 'user') onAnswer()
  })).data
}

async function cell(context: ToolUseContext, inputs: ComputerInput[]): Promise<Told> {
  const out = await runCell(context, `{ const answers = []; try { for (const input of ${JSON.stringify(inputs)}) answers.push(await tool.Computer(input)) } finally { console.log(JSON.stringify(answers)) } }`)
  const printed: unknown = JSON.parse(out.stdout.text.trim().split('\n').at(-1) ?? '[]')
  return { answers: Array.isArray(printed) ? printed.map(String) : [], stopped: out.status === 'ok' ? null : out.error?.value ?? out.status }
}

interface Scene {
  deny?: string[]
  front?: DesktopApplication
  frontAfterFirstKey?: DesktopApplication
  frontAtCard?: DesktopApplication
  cards?: Array<string | null>
  inputs: ComputerInput[]
}

async function both(scene: Scene) {
  const rounds = []
  for (const road of [cell, lone]) {
    front = scene.front ?? notes
    frontAfterFirstKey = scene.frontAfterFirstKey ?? null
    frontAtCard = scene.frontAtCard ?? null
    refusals = [...(scene.cards ?? [])]
    cards.length = 0
    doorCalls = 0
    const from = fake.acts.length
    const told = await road(sessionOf({ deny: scene.deny }), scene.inputs)
    rounds.push({ told, doorCalls, cards: [...cards], acted: acted(from) })
  }
  front = notes
  const [inCell, alone] = [rounds[0]!, rounds[1]!]
  const parts = (round: typeof inCell): string[] => [...round.told.answers.map(answer => `an answer ${JSON.stringify(answer.replace(/\[\d+\] /g, '[n] '))}`), `stopped ${JSON.stringify(round.told.stopped)}`, `door ${round.doorCalls}`, `cards ${JSON.stringify(round.cards)}`, `acted ${round.acted}`]
  const alonePart = parts(alone)
  const apart = parts(inCell).flatMap((part, at) => (part === alonePart[at] ? [] : [`in a cell ${part} · alone ${alonePart[at]}`]))
  return { inCell, same: apart.length === 0 && parts(inCell).length === alonePart.length, seen: apart.length === 0 ? `in a cell: ${parts(inCell).join(' · ')}` : apart.join(' · ') }
}

const tab: ComputerInput = { action: 'key', key: 'Tab', capture: false }
const typed = (text: string): ComputerInput => ({ action: 'type', text, capture: false })

try {
  section('§1 each call\'s answer returns to the cell, and the session is asked by its one door as for a lone call')
  {
    const { inCell, same, seen } = await both({ inputs: [{ action: 'find', target: { role: 'AXButton' } }, tab, typed('hi'), { action: 'frontmost' }] })
    check('four calls in one cell: four answers come back, the first naming the control it found', inCell.told.stopped === null && inCell.told.answers.length === 4 && inCell.told.answers[0]!.includes('"Search"') && inCell.told.answers[1]!.startsWith('key Tab') && inCell.told.answers[2]!.startsWith('type 2 chars') && inCell.told.answers[3]!.includes('Notes'), seen)
    check('each answer is the lone call\'s, word for word (a row\'s number aside: it counts on across the reads of one session)', same, seen)
    check('the door is asked once a call, and the operator sees one card, for the session\'s first act, naming that act', inCell.doorCalls === 4 && inCell.cards.length === 1 && inCell.cards[0] === 'Computer {"action":"find","target":{"role":"AXButton"}}' && inCell.acted === 'keyTap,typeText', seen)
  }

  section('§2 a denial stops the cell with the denial\'s own sentence, and nothing after it runs')
  {
    const ruled = await both({ deny: ['Computer(app:com.example.Notes)'], inputs: [tab, typed('after')] })
    check('a deny rule: the cell stops with the rule\'s sentence, nothing is sent to the screen, the second call is never made', ruled.inCell.told.stopped === 'Driving Notes (com.example.Notes) is denied by the rule Computer(app:com.example.Notes) in the project local settings.' && ruled.inCell.told.answers.length === 0 && ruled.inCell.acted === '' && ruled.inCell.doorCalls === 1 && ruled.inCell.cards.length === 0 && ruled.same, ruled.seen)
    const refused = await both({ cards: ['not that window'], inputs: [tab, typed('after')] })
    check('the operator\'s No at the card: the cell stops with his words, nothing is sent, the second call is never made', refused.inCell.told.stopped === 'not that window' && refused.inCell.acted === '' && refused.inCell.doorCalls === 1 && refused.inCell.cards.length === 1 && refused.same, refused.seen)
  }

  section('§3 the guards refuse inside a cell as outside')
  {
    const own = await both({ front: terminal, inputs: [typed('x'), tab] })
    check('the session\'s own terminal in front: the cell stops with the own-terminal sentence and types nothing', own.inCell.told.stopped === 'type refused: the application in front is the terminal running this session — a keystroke there would land in this conversation; switch to the target application first' && own.inCell.acted === '' && own.same, own.seen)
    const ungranted = await both({ frontAfterFirstKey: editor, cards: [null, 'not that application'], inputs: [tab, tab] })
    check('an application the session was not granted comes to the front: the next act asks for it, and his No stops the cell there', ungranted.inCell.told.answers.length === 1 && ungranted.inCell.told.stopped === 'not that application' && ungranted.inCell.cards.length === 2 && ungranted.inCell.acted === 'keyTap' && ungranted.same, ungranted.seen)
    const unseen = await both({ inputs: [{ action: 'screenshot' }, { action: 'click', x: 10, y: 10, capture: false }] })
    check('a click by pixels after a screenshot taken in the same cell: refused, the model has not seen that picture, and nothing is clicked', unseen.inCell.told.answers.length === 1 && unseen.inCell.told.stopped === 'click refused: the last screenshot is no longer in the conversation — coordinates are pixels of a screenshot you can see; take a new one first' && unseen.inCell.acted === '', `stopped ${JSON.stringify(unseen.inCell.told.stopped)} · acted ${unseen.inCell.acted}`)
    const moved = await both({ frontAtCard: editor, inputs: [tab, typed('after')] })
    check('the screen moves to another application while the card is up: the act is refused, and the cell does not go on to type into it', moved.inCell.told.stopped === 'key refused: the screen moved from Notes (com.example.Notes) to Editor (com.example.Editor) between the permission check and the act — nothing done; take a screenshot and re-issue' && moved.inCell.acted === '' && moved.inCell.doorCalls === 1 && moved.same, moved.seen)
  }

  section('§4 an abort stops the cell between two acts and releases what is held')
  {
    const between = new AbortController()
    cards.length = 0
    doorCalls = 0
    let from = fake.acts.length
    let started = performance.now()
    const stopped = await runCell(sessionOf({ controller: between }), `{ await tool.Computer(${JSON.stringify(tab)}); await new Promise(done => setTimeout(done, 5000)); await tool.Computer(${JSON.stringify(typed('never'))}) }`, () => setTimeout(() => between.abort(), 150))
    check('an abort after the first act\'s answer came back: the cell ends cancelled, the second act is never asked for and nothing more reaches the screen', stopped.status === 'cancelled' && performance.now() - started < 3000 && doorCalls === 1 && acted(from) === 'keyTap', `${stopped.status} ${stopped.error?.value ?? ''} after ${Math.round(performance.now() - started)} ms · door ${doorCalls} · ${acted(from)}`)
    check('and the claim on the screen is let go', !desktopClaimHeld())
    const during = new AbortController()
    abortAfterKeyDown = during
    from = fake.acts.length
    started = performance.now()
    const held = await runCell(sessionOf({ controller: during }), `{ await tool.Computer({ action: 'hold', key: 'a', durationMs: 5000 }) }`)
    const still = await fake.held()
    check('an abort while a key is held down by a cell\'s act: the cell stops and the key is released at once', held.status !== 'ok' && performance.now() - started < 3000 && still.ok && still.value.keys.length === 0 && acted(from) === 'keyDown,releaseAll', `${held.status} ${held.error?.value ?? ''} after ${Math.round(performance.now() - started)} ms · held ${JSON.stringify(still)} · ${acted(from)}`)
    check('and the claim on the screen is let go', !desktopClaimHeld())
  }
} finally {
  await evalKernelManager.disposeAll()
  host.end()
  runner.end()
}

check('no kernel left behind', evalKernelManager.kernelCount() === 0)
finish('prove-computer-cell-guards')
