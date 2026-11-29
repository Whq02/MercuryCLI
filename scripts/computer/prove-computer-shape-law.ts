#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, pointOfPixelOn, toolContext } from './computerToolKit.ts'

delete process.env.NODE_ENV
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { runToolUse } = await import('../../src/engine/tool-dispatch/toolExecution.ts')
const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { unwrapToolUseError } = await import('../../src/engine/message-shapes/rejectionText.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const { FakeDesktopDriver } = await import('../../src/integrations/desktop/fakeDesktopDriver.ts')
const { WEB_CONTENT_NOTICE } = await import('../../src/tools/shell/webContent.ts')
const { TYPING_HOLD_MS } = await import('../../src/screen/cockpit/typingActivity.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
type ToolUseContext = import('../../src/tools/kit/tool.ts').ToolUseContext
type Message = import('../../src/engine/message-shapes/message.ts').Message
type DesktopApplication = import('../../src/integrations/desktop/driver.ts').DesktopApplication
type ScreenMap = import('../../src/integrations/desktop/desktopSession.ts').ScreenMap
type Call = Record<string, unknown>

const bounds = { x: 100, y: 100, width: 900, height: 600 }
const notes: DesktopApplication = { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds }
const terminal: DesktopApplication = { identity: 'com.example.Terminal', name: 'Terminal', pid: 4100, windowId: '101', title: 'mercury', bounds: { x: 0, y: 720, width: 1440, height: 180 } }
const scene = join(scratchDir('shape-law'), 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'shape', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: notes,
  ownTerminal: terminal,
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  keyLagMs: 1,
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } },
    { role: 'AXStaticText', title: 'Status', value: 'three notes, one unsaved', frame: { x: 240, y: 150, width: 300, height: 24 } },
    { role: 'AXTextField', title: 'Title', value: 'Groceries', frame: { x: 140, y: 200, width: 400, height: 24 } },
    { role: 'AXTextArea', title: 'Body', value: 'milk', focused: true, frame: { x: 140, y: 240, width: 800, height: 400 } },
  ] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const driver = resolved.driver
if (!(driver instanceof FakeDesktopDriver)) throw new Error('the stand-in driver did not resolve')
const fake = driver
let front = notes
let own = terminal
fake.frontmostApplication = async () => ({ ok: true, value: { ...front } })
fake.ownTerminalApplication = async () => ({ ok: true, value: { ...own } })

let serial = 0
let context: ToolUseContext = toolContext()
function freshSession(): void {
  const seed = toolContext()
  const appState = { ...seed.getAppState(), sessionHooks: new Map() }
  context = { ...seed, getAppState: () => appState, options: { ...seed.options, tools: [ComputerTool] } }
  session.forgetDesktopOwner(ownerOf(context))
}

const READS_OF_THE_DRIVER = new Set(['accessibilityTree', 'capture'])
interface Told {
  text: string
  refused: boolean
  images: number
  sent: string[]
  read: number
  scrolledAt: unknown
}

async function ask(input: Call): Promise<Told> {
  const id = `toolu_shape_${++serial}`
  const block = { type: 'tool_use' as const, id, name: 'Computer', input }
  const parent = createAssistantMessage({ content: [block] })
  const from = fake.acts.length
  const turns: Message[] = [parent]
  const told = { text: '', refused: false, images: 0 }
  for await (const update of runToolUse(block, parent, allowEverything, context)) {
    const message = update.message
    const content = message?.type === 'user' ? message.message.content : undefined
    if (message === undefined || !Array.isArray(content)) continue
    for (const part of content) {
      if (part.type !== 'tool_result' || part.tool_use_id !== id) continue
      const pieces = typeof part.content === 'string' ? [{ type: 'text' as const, text: part.content }] : (part.content ?? [])
      const text = pieces.map(piece => (piece.type === 'text' ? piece.text : '')).filter(Boolean).join('\n')
      told.refused = part.is_error === true
      told.text = told.refused ? unwrapToolUseError(text) : text
      told.images = pieces.filter(piece => piece.type === 'image').length
      turns.push(message)
    }
  }
  context = { ...context, messages: [...context.messages, ...turns] }
  const acts = fake.acts.slice(from)
  return { ...told, sent: acts.filter(act => !READS_OF_THE_DRIVER.has(act.act)).map(act => act.act), read: acts.filter(act => READS_OF_THE_DRIVER.has(act.act)).length, scrolledAt: acts.find(act => act.act === 'scroll')?.detail.at }
}

const plain = (text: string): string => text.split('\n').filter(line => line !== WEB_CONTENT_NOTICE).join('\n').replace(/\[\d+\] /g, '[n] ').replace(/\S+\.png/g, '<png>').replace(/after \d+ms/g, 'after Nms')
const seen = (told: Told): string => `${told.refused ? 'REFUSED' : 'answered'} · sent ${told.sent.join(',') || 'nothing'} · ${told.images} images\n${told.text}`
const note = (action: string, ...ignored: string[]): string => `ignored: ${ignored.join(', ')} — this ${action} does not use ${ignored.length === 1 ? 'it' : 'them'}`
const target = { role: 'AXButton', name: 'Search' }

freshSession()
const opening = await ask({ action: 'screenshot' })
const map = session.screenOf(ownerOf(context))
if (map === null || opening.refused) throw new Error(`the opening screenshot did not land: ${opening.text}`)
const centre = { x: Math.floor(map.imageWidth / 2), y: Math.floor(map.imageHeight / 2) }
const centrePoint = pointOfPixelOn({ ...map }, centre.x, centre.y)

section('(a) a read given a parameter it does not use runs without it and says so in one line')
{
  const reads: Array<[string, Call, Call, string[], string?]> = [
    ['tree with a capture, a label and the flags a model sends as false', { action: 'tree', capture: true, full: false, pixels: false, label: 'Inspect', depth: 8, limit: 300, all: false, points: true, clipboard: false, scope: 'window', verify: false }, { action: 'tree', pixels: false, depth: 8, limit: 300, all: false, points: true, scope: 'window' }, ['capture', 'full', 'label', 'verify', 'clipboard']],
    ['frontmost with capture, full, pixels, label, all and scope', { action: 'frontmost', capture: true, full: false, pixels: false, label: 'Identify', all: false, scope: 'window' }, { action: 'frontmost' }, ['capture', 'full', 'pixels', 'label', 'scope', 'all']],
    ['cursor with a capture and a label', { action: 'cursor', capture: true, label: 'where' }, { action: 'cursor' }, ['capture', 'label']],
    ['displays with full and depth', { action: 'displays', full: true, depth: 3 }, { action: 'displays' }, ['full', 'depth']],
    ['find with a label', { action: 'find', label: 'Find controls', target, points: true, scope: 'window' }, { action: 'find', target, points: true, scope: 'window' }, ['label']],
    ['fields with a label and capture:false', { action: 'fields', label: 'fields', capture: false }, { action: 'fields' }, ['capture', 'label']],
    ['read with a label, verify and a scale', { action: 'read', target: { name: 'Status' }, label: 'status', verify: true, scale: 1 }, { action: 'read', target: { name: 'Status' } }, ['scale', 'label', 'verify']],
    ['screenshot with all and scope', { action: 'screenshot', full: false, pixels: false, scale: 1, label: 'Inspect', all: false, scope: 'window' }, { action: 'screenshot', full: false, pixels: false, scale: 1, label: 'Inspect' }, ['scope', 'all']],
    ['screenshot with capture', { action: 'screenshot', capture: true, full: true, scale: 1 }, { action: 'screenshot', full: true, scale: 1 }, ['capture']],
    ['screenshot with a tree depth', { action: 'screenshot', depth: 2 }, { action: 'screenshot' }, ['depth']],
    ['screenshot with settleMs: the line names the action that waits', { action: 'screenshot', settleMs: 1000 }, { action: 'screenshot' }, ['settleMs'], '; wait is the action that waits'],
    ['a timed wait with pixels beside its capture', { action: 'wait', durationMs: 20, capture: true, full: false, pixels: false, label: 'Wait' }, { action: 'wait', durationMs: 20, capture: true, full: false, label: 'Wait' }, ['pixels']],
    ['a wait until with a label and no capture', { action: 'wait', durationMs: 300, capture: false, label: 'Wait', until: { text: 'three notes' } }, { action: 'wait', durationMs: 300, capture: false, until: { text: 'three notes' } }, ['label']],
    ['a timed wait with tree limits', { action: 'wait', durationMs: 20, depth: 3, limit: 10 }, { action: 'wait', durationMs: 20 }, ['depth', 'limit']],
  ]
  for (const [name, given, clean, ignored, tail] of reads) {
    await ask(clean)
    const bare = await ask(clean)
    const told = await ask(given)
    const line = `${note(String(given.action), ...ignored)}${tail ?? ''}`
    check(`${name}: it runs, answers what the same call without them answers, and one line more names every one`, !told.refused && !bare.refused && plain(told.text) === `${plain(bare.text)}\n${line}` && told.images === bare.images && told.read === bare.read, `${seen(told)}\nWITHOUT THEM: ${seen(bare)}\nTHE LINE: ${line}`)
    check(`${name}: nothing is sent to the screen`, told.sent.length === 0, told.sent.join(','))
  }
  const step = await ask({ action: 'sequence', capture: false, steps: [{ action: 'tree', label: 'in a step', verify: false }, { action: 'screenshot', all: true }] })
  check('as steps of a sequence: each step\'s own line says what it did not use, the screenshot step\'s too', !step.refused && step.text.includes('sequence 2/2 completed') && step.text.includes(note('tree', 'label', 'verify')) && step.text.includes(note('screenshot', 'all')) && step.sent.length === 0, seen(step))
  const meant: Array<[Call, string]> = [
    [{ action: 'tree', target }, 'tree does not take target'],
    [{ action: 'tree', x: 1 }, 'tree does not take x'],
    [{ action: 'tree', clipboard: true }, 'tree does not take clipboard'],
    [{ action: 'tree', region: { x: 0, y: 0, width: 10, height: 10 } }, 'tree does not take region'],
    [{ action: 'screenshot', key: 'Enter' }, 'screenshot does not take key'],
    [{ action: 'screenshot', durationMs: 100 }, 'screenshot does not take durationMs'],
    [{ action: 'frontmost', x: 1, y: 1 }, 'frontmost does not take x'],
    [{ action: 'cursor', text: 'a' }, 'cursor does not take text'],
    [{ action: 'read', target: { name: 'Status' }, scope: 'app' }, 'read does not take scope'],
    [{ action: 'wait', until: { text: 'Status' }, all: true }, 'wait does not take all'],
    [{ action: 'wait', durationMs: 10, display: 0 }, 'wait does not take display'],
  ]
  for (const [given, sentence] of meant) {
    const told = await ask(given)
    check(`${JSON.stringify(given)}: a parameter that says WHAT to read, or carries an act, is not dropped: refused as before, nothing read`, told.refused && told.text === sentence && told.sent.length === 0 && told.read === 0, seen(told))
  }
}

section('(b) an input given a parameter it does not take is refused as before, and nothing reaches the screen')
{
  const inputs: Array<[Call, string]> = [
    [{ action: 'click', settleMs: 300, capture: true, full: false, pixels: false, label: 'Select', ref: 3, count: 1, scope: 'window', verify: true }, 'click does not take scope'],
    [{ action: 'key', key: 'Enter', settleMs: 500, capture: true, full: false, pixels: false, label: 'Open', ref: 3, verify: true }, 'key does not take ref'],
    [{ action: 'drag', x: 10, y: 10, toX: 20, toY: 20, durationMs: 800, settleMs: 600 }, 'drag does not take durationMs'],
    [{ action: 'click', x: 10, y: 10, limit: 2 }, 'click does not take limit'],
    [{ action: 'type', text: 'a', full: true }, 'type does not take full'],
    [{ action: 'key', key: 'Enter', pixels: false }, 'key does not take pixels'],
    [{ action: 'click', x: 10, y: 10, scale: 1 }, 'click does not take scale'],
    [{ action: 'hold', key: 'a', durationMs: 60, clipboard: false }, 'hold does not take clipboard'],
    [{ action: 'click', x: 10, y: 10, text: 'a' }, 'click does not take text'],
    [{ action: 'fill', target: { name: 'Title' }, text: 'a', all: false }, 'fill does not take all'],
    [{ action: 'sequence', settleMs: 500, capture: true, label: 'Archive', steps: [{ action: 'click', x: 10, y: 10, settleMs: 300, label: 'a', count: 1 }] }, 'sequence step 1: put capture, region, scale and settleMs on the sequence'],
    [{ action: 'sequence', steps: [{ action: 'click', x: 10, y: 10, scope: 'window' }] }, 'sequence step 1: click does not take scope'],
  ]
  for (const [given, sentence] of inputs) {
    const told = await ask(given)
    check(`${String(given.action)}: ${sentence}`, told.refused && told.text === sentence && told.sent.length === 0, seen(told))
  }
}

section('(c) find takes text, role and name beside target as its target\'s')
{
  const same: Array<[Call, Call]> = [
    [{ action: 'find', text: 'Search' }, { action: 'find', target: { text: 'Search' } }],
    [{ action: 'find', role: 'AXButton', limit: 60 }, { action: 'find', target: { role: 'AXButton' }, limit: 60 }],
    [{ action: 'find', role: 'AXButton', name: 'Search' }, { action: 'find', target }],
    [{ action: 'find', text: 'Search', target: { text: 'Search', role: 'AXButton' } }, { action: 'find', target: { text: 'Search', role: 'AXButton' } }],
    [{ action: 'find', role: 'AXButton', target: { name: 'Search' } }, { action: 'find', target }],
  ]
  for (const [given, canonical] of same) {
    const want = await ask(canonical)
    const told = await ask(given)
    check(`${JSON.stringify(given)} answers as ${JSON.stringify(canonical)}, with no line added`, !told.refused && !want.refused && want.text.includes('"Search"') && plain(told.text) === plain(want.text) && told.sent.length === 0, `${seen(told)}\nTHE TARGET FORM: ${seen(want)}`)
  }
  const twice = await ask({ action: 'find', text: 'Search', target: { text: 'Status' } })
  check('the two forms naming different texts: refused, and nothing is read', twice.refused && twice.text === 'find has text twice, in target and beside it, and the two differ — give it once' && twice.read === 0, seen(twice))
  const blank = await ask({ action: 'find', text: '   ' })
  check('a blank text is refused as a blank target is', blank.refused && blank.text === 'a target needs a nonempty role, name or text — read tree first' && blank.read === 0, seen(blank))
  const none = await ask({ action: 'find' })
  check('find with no target at all is refused as before', none.refused && none.text === 'find requires target (role, name or text)', seen(none))
  const stepped = await ask({ action: 'sequence', capture: false, steps: [{ action: 'find', text: 'Search' }] })
  check('as a step of a sequence it finds the same control', !stepped.refused && stepped.text.includes('sequence 1/1 completed') && stepped.text.includes('AXButton "Search"'), seen(stepped))
  for (const [given, sentence] of [
    [{ action: 'tree', role: 'AXButton' }, 'tree does not take role'],
    [{ action: 'read', text: 'Status' }, 'read does not take text'],
    [{ action: 'click', role: 'AXButton', name: 'Search' }, 'click does not take role'],
  ] as Array<[Call, string]>) {
    const told = await ask(given)
    check(`${JSON.stringify(given)}: only find takes them there: ${sentence}`, told.refused && told.text === sentence && told.sent.length === 0 && told.read === 0, seen(told))
  }
  const offeredBy = (node: unknown): Record<string, unknown> => (typeof node === 'object' && node !== null && 'properties' in node && typeof node.properties === 'object' && node.properties !== null ? { ...node.properties } : {})
  const offered = offeredBy(ComputerTool.inputJSONSchema)
  const steps = offered.steps
  const stepOffered = offeredBy(typeof steps === 'object' && steps !== null && 'items' in steps ? steps.items : undefined)
  const bytes = Buffer.byteLength(JSON.stringify(ComputerTool.inputJSONSchema))
  check('the schema the model reads offers no role or name beside target, at the top or in a step: one form is taught', 'target' in offered && !('role' in offered) && !('name' in offered) && 'target' in stepOffered && !('role' in stepOffered) && !('name' in stepOffered) && bytes <= 8150, `${Object.keys(offered).join(',')} · ${bytes} bytes`)
}

section('(d) scroll with no point scrolls at the centre of the last screenshot and says the point')
{
  await ask({ action: 'screenshot' })
  const pointed = await ask({ action: 'scroll', x: centre.x, y: centre.y, dy: 5, capture: false })
  const told = await ask({ action: 'scroll', dy: 5, capture: false })
  const head = `scroll the centre of the last screenshot (${centre.x}, ${centre.y}) by 0, 5 → (${centrePoint.x}, ${centrePoint.y}) pt`
  check('it scrolls where the same scroll given that pixel scrolls, once', !told.refused && told.sent.join(',') === 'scroll' && JSON.stringify(told.scrolledAt) === JSON.stringify(centrePoint) && JSON.stringify(pointed.scrolledAt) === JSON.stringify(centrePoint), `${seen(told)}\nat ${JSON.stringify(told.scrolledAt)} · the pixel form at ${JSON.stringify(pointed.scrolledAt)} · the centre ${JSON.stringify(centrePoint)}`)
  check('its first line says the pixel it used and the point it landed on', plain(told.text).startsWith(`${head} · `) && plain(pointed.text).startsWith(`scroll (${centre.x}, ${centre.y}) by 0, 5 → (${centrePoint.x}, ${centrePoint.y}) pt · `), `${told.text}\nTHE PIXEL FORM: ${pointed.text}`)
  const half = await ask({ action: 'scroll', x: 10, dy: 5 })
  check('half a point is refused as before', half.refused && half.text === 'scroll requires x and y (pixels of the last screenshot), or target from tree' && half.sent.length === 0, seen(half))
  const stepped = await ask({ action: 'sequence', capture: false, steps: [{ action: 'key', key: 'Tab' }, { action: 'scroll', dy: 3 }] })
  check('as a step of a sequence it scrolls at that centre and its line says so', !stepped.refused && stepped.sent.join(',') === 'keyTap,scroll' && JSON.stringify(stepped.scrolledAt) === JSON.stringify(centrePoint) && stepped.text.includes(`scroll the centre of the last screenshot (${centre.x}, ${centre.y}) by 0, 3 → `), seen(stepped))
  const unseen = await ask({ action: 'sequence', capture: false, steps: [{ action: 'screenshot', full: true }, { action: 'scroll', dy: 3 }] })
  check('after a screenshot step of the same sequence it is refused before any step runs: that frame has not been seen', unseen.refused && unseen.text === 'sequence step 2: scroll refused: the last screenshot was taken in this same message — you have not seen it; take the screenshot alone, then the region or the act' && unseen.sent.length === 0 && unseen.read === 0, seen(unseen))
  const visible = context.messages
  context = { ...context, messages: [] }
  const gone = await ask({ action: 'scroll', dy: 5 })
  check('the last screenshot no longer in the conversation: refused by the guard every pixel act has, nothing scrolled', gone.refused && gone.text === 'scroll refused: the last screenshot is no longer in the conversation — coordinates are pixels of a screenshot you can see; take a new one first' && gone.sent.length === 0, seen(gone))
  context = { ...context, messages: visible }
  own = { ...terminal, bounds: { x: centrePoint.x - 50, y: centrePoint.y - 50, width: 100, height: 100 } }
  front = { ...terminal, windowId: '202', title: 'another window', bounds: { x: 0, y: 0, width: 200, height: 100 } }
  const guarded = await ask({ action: 'scroll', dy: 5 })
  check('the centre inside the window of the session\'s own terminal: refused by the own-terminal guard, naming the pixel', guarded.refused && guarded.text === `scroll refused: the centre of the last screenshot (${centre.x}, ${centre.y}) is inside the window of the terminal running this session` && guarded.sent.length === 0, seen(guarded))
  own = terminal
  front = notes
  freshSession()
  const none = await ask({ action: 'scroll', dy: 5 })
  check('no screenshot taken yet: refused as before, word for word', none.refused && none.text === 'scroll requires x and y (pixels of the last screenshot), or target from tree' && none.sent.length === 0, seen(none))
  const noneStep = await ask({ action: 'sequence', steps: [{ action: 'scroll', dy: 5 }] })
  check('and as a step: refused as before', noneStep.refused && noneStep.text === 'sequence step 1: scroll requires x and y (pixels of the last screenshot), or target from tree' && noneStep.sent.length === 0, seen(noneStep))
  await ask({ action: 'screenshot' })
  const card = await ComputerTool.checkPermissions({ action: 'scroll', dy: 5 }, context)
  check('the card for a first act names where it will scroll', card.behavior === 'ask' && card.message.startsWith('Computer scroll by 0, 5 at the centre of the last screenshot in Notes (com.example.Notes) — the first act this session'), JSON.stringify(card).slice(0, 300))
  const rows = ([{ action: 'scroll', dy: 5 }, { action: 'scroll', dx: -3, dy: 5, modifiers: ['Control'] }, { action: 'scroll', ref: 7, dy: 5 }, { action: 'scroll', x: 450, y: 300, dy: 5 }] as const).map(input => String(ComputerTool.renderToolUseMessage(input, { verbose: false })))
  check('the tool\'s row, which the card paints over the application\'s name, names that place too; a scroll by a ref names its ref', rows.join(' | ') === 'scroll the centre of the last screenshot by 0, 5 | scroll the centre of the last screenshot by -3, 5 +Control | scroll ref 7 by 0, 5 | scroll (450, 300) by 0, 5' && rows.every(row => `  Computer ${row}`.length <= 80), rows.join(' | '))
  const start = { pixel: { x: 10, y: 20 }, target: { target }, ref: { ref: 58 } }
  const painted: Array<[Call, string]> = [
    ...(['click', 'doubleClick', 'rightClick', 'move'] as const).flatMap((action): Array<[Call, string]> => [
      [{ action, ...start.pixel }, `${action} (10, 20)`],
      [{ action, ...start.target }, `${action} AXButton "Search"`],
      [{ action, ...start.ref }, `${action} ref 58`],
    ]),
    [{ action: 'click', ...start.ref, count: 1 }, 'click ref 58 ×1'],
    [{ action: 'click', ...start.pixel, count: 2, modifiers: ['Shift'] }, 'click (10, 20) +Shift ×2'],
    [{ action: 'drag', ...start.pixel, toX: 30, toY: 40 }, 'drag (10, 20) → (30, 40)'],
    [{ action: 'drag', ...start.target, toTarget: { name: 'Bin' } }, 'drag AXButton "Search" → "Bin"'],
    [{ action: 'drag', ...start.ref, toTarget: { name: 'Bin' } }, 'drag ref 58 → "Bin"'],
    [{ action: 'drag', ...start.ref, toX: 30, toY: 40 }, 'drag ref 58 → (30, 40)'],
    [{ action: 'scroll', ...start.pixel, dy: 5 }, 'scroll (10, 20) by 0, 5'],
    [{ action: 'scroll', ...start.target, dy: 5 }, 'scroll AXButton "Search" by 0, 5'],
    [{ action: 'scroll', ...start.ref, dy: 5 }, 'scroll ref 58 by 0, 5'],
    [{ action: 'scroll', dy: 5 }, 'scroll the centre of the last screenshot by 0, 5'],
    [{ action: 'file', ...start.pixel, path: '/tmp/a.pdf' }, 'file (10, 20) ← a.pdf'],
    [{ action: 'file', ...start.target, path: '/tmp/a.pdf' }, 'file AXButton "Search" ← a.pdf'],
    [{ action: 'file', ...start.ref, path: '/tmp/a.pdf' }, 'file ref 58 ← a.pdf'],
    [{ action: 'fill', ...start.target, text: 'a' }, 'fill AXButton "Search" (1 chars)'],
    [{ action: 'fill', ...start.ref, text: 'a' }, 'fill ref 58 (1 chars)'],
  ]
  const wrong = painted.flatMap(([input, row]) => {
    const said = String(ComputerTool.renderToolUseMessage(input, { verbose: false }))
    return said === row && !said.includes('undefined') ? [] : [`${JSON.stringify(input)} paints ${JSON.stringify(said)}, not ${JSON.stringify(row)}`]
  })
  check(`every form of every pointer act's row (a pixel, a target, a ref, and for the scroll no point: ${painted.length} rows) paints its own start and none the word undefined`, wrong.length === 0, wrong.join(' · '))
  const pictures: Array<[string, Call[], (picture: ScreenMap) => boolean]> = [
    ['a picture whose pixels are not points (the whole display at scale 1)', [{ action: 'screenshot', full: true, scale: 1 }], picture => picture.region !== true && picture.imageWidth !== picture.pointWidth && picture.imageHeight !== picture.pointHeight],
    ['a region zoom of the window\'s picture', [{ action: 'screenshot' }, { action: 'screenshot', region: { x: 100, y: 100, width: 300, height: 200 } }], picture => picture.region === true],
  ]
  for (const [name, shots, made] of pictures) {
    for (const shot of shots) await ask(shot)
    const picture = session.screenOf(ownerOf(context))
    if (picture === null || !made(picture)) throw new Error(`the scene did not make ${name}: ${JSON.stringify(picture)}`)
    const pixel = { x: Math.floor(picture.imageWidth / 2), y: Math.floor(picture.imageHeight / 2) }
    const middle = { x: picture.originX + picture.pointWidth / 2, y: picture.originY + picture.pointHeight / 2 }
    const told = await ask({ action: 'scroll', dy: 2, capture: false, settleMs: 0 })
    const pointed = await ask({ action: 'scroll', x: pixel.x, y: pixel.y, dy: 2, capture: false, settleMs: 0 })
    const said = /^scroll the centre of the last screenshot \((\d+), (\d+)\) by 0, 2 → \((-?\d+), (-?\d+)\) pt · /.exec(plain(told.text))
    const saidPoint = said === null ? null : { x: Number(said[3]), y: Number(said[4]) }
    check(`${name}: the pixel said is the middle of that picture, the point said is the point scrolled and the middle of the picture's rectangle on the screen, and the same scroll given that pixel scrolls there`, !told.refused && said !== null && saidPoint !== null && Number(said[1]) === pixel.x && Number(said[2]) === pixel.y && JSON.stringify(told.scrolledAt) === JSON.stringify(saidPoint) && Math.abs(saidPoint.x - middle.x) <= 1 && Math.abs(saidPoint.y - middle.y) <= 1 && JSON.stringify(pointed.scrolledAt) === JSON.stringify(saidPoint), `the picture ${picture.imageWidth}×${picture.imageHeight} px of ${picture.pointWidth}×${picture.pointHeight} pt at ${picture.originX},${picture.originY} · its middle pixel (${pixel.x}, ${pixel.y}), on the screen (${middle.x}, ${middle.y}) pt · scrolled at ${JSON.stringify(told.scrolledAt)} · the pixel form at ${JSON.stringify(pointed.scrolledAt)}\n${seen(told)}`)
  }
}

section('(e) a sequence\'s full is its final capture\'s · (f) another tool\'s action names stay refused')
{
  freshSession()
  await ask({ action: 'screenshot' })
  const window = await ask({ action: 'sequence', steps: [{ action: 'key', key: 'Tab' }], settleMs: 0 })
  const whole = await ask({ action: 'sequence', steps: [{ action: 'key', key: 'Tab' }], full: true, settleMs: 0 })
  check('full on a sequence: its closing capture is the display, where it is the window without', !whole.refused && whole.images === 1 && /display 0 \(1440×900 px of 1440×900 pt\)/.test(whole.text) && !window.refused && /px of 900×600 pt\)/.test(window.text), `${seen(whole)}\nWITHOUT full: ${seen(window)}`)
  for (const given of [{ action: 'triple_click', x: 10, y: 10 }, { action: 'left_click_placeholder' }] as Call[]) {
    const told = await ask(given)
    check(`${String(given.action)} is no action of this tool: refused, nothing sent`, told.refused && told.text.includes('Parameter `action` must be one of:') && told.sent.length === 0, seen(told))
  }
}

section('what guards an act does not move')
{
  const outside = await ask({ action: 'click', x: 5000, y: 5000 })
  check('a click outside the last screenshot is refused', outside.refused && outside.text.startsWith('click refused: (5000, 5000) is outside the last screenshot (') && outside.sent.length === 0, seen(outside))
  const stale = await ask({ action: 'click', ref: 999 })
  check('a ref that no longer stands is refused', stale.refused && stale.text.startsWith('click refused: ref:999: no element of the latest tree matches it now — read the tree or find again') && stale.sent.length === 0, seen(stale))
  front = terminal
  const typed = await ask({ action: 'type', text: 'x', capture: false })
  check('typing with the session\'s own terminal in front is refused', typed.refused && typed.text.startsWith('type refused: the application in front is the terminal running this session') && typed.sent.length === 0, seen(typed))
  front = notes
  await ask({ action: 'screenshot' })
  const his = fake.keyboard.pressOperatorKey()
  const held = await ask({ action: 'scroll', dy: 1, capture: false, settleMs: 0 })
  const at = fake.acts.findLast(act => act.act === 'scroll')
  check(`a key of the operator's holds a scroll with no point for the full ${TYPING_HOLD_MS} ms, as any act`, !held.refused && held.sent.join(',') === 'scroll' && at !== undefined && performance.now() - his >= TYPING_HOLD_MS, `${Math.round(performance.now() - his)} ms after his key\n${seen(held)}`)
}

finish('prove-computer-shape-law')
