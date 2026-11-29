#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext } from './computerToolKit.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const { FakeDesktopDriver } = await import('../../src/integrations/desktop/fakeDesktopDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { TYPING_HOLD_MS } = await import('../../src/screen/cockpit/typingActivity.ts')
type ComputerInput = import('../../src/tools/computer/ComputerTool.ts').Input

const QUIET = TYPING_HOLD_MS
const AT_ONCE = QUIET / 2
const POST_MS = 12
const LAG_MS = 1.2
const FRONT_MS = 5
const scratch = scratchDir('operator-pause')
const bounds = { x: 100, y: 100, width: 900, height: 600 }
const scene = join(scratch, 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'pause', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds },
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  holdMs: POST_MS,
  keyLagMs: LAG_MS,
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } },
    { role: 'AXTextArea', title: 'Body', value: '', focused: true, frame: { x: 140, y: 200, width: 800, height: 400 } },
  ] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const fake = resolved.driver
if (!(fake instanceof FakeDesktopDriver)) throw new Error('the stand-in driver did not resolve')
const keyboard = fake.keyboard
const base = toolContext()
session.forgetDesktopOwner(ownerOf(base))
let serial = 0
const call = async (input: ComputerInput) => {
  const parent = createAssistantMessage({ content: [{ type: 'tool_use', id: `pause-${++serial}`, name: 'Computer', input }] })
  return resultOf(await ComputerTool.call(input, base, allowEverything, parent))
}
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const quietFor = async (holdMs = POST_MS, lagMs = LAG_MS) => {
  await sleep(QUIET + 200)
  fake.scene.holdMs = holdMs
  fake.scene.keyLagMs = lagMs
}
const ms = (n: number) => `${Math.round(n)} ms`
const key = (k: string): ComputerInput => ({ action: 'key', key: k })
const steps = (...of: ComputerInput[]): ComputerInput => ({ action: 'sequence', capture: false, settleMs: 0, steps: of })
const afterOwnKey = (nth: number, ...pressesAfterMs: number[]) => {
  let seen = 0
  keyboard.onOwnKey = () => {
    if (++seen !== nth) return
    keyboard.onOwnKey = null
    for (const after of pressesAfterMs) setTimeout(() => keyboard.pressOperatorKey(), after)
  }
}
const run = async (input: ComputerInput) => {
  const ownFrom = keyboard.ownKeyTimes.length
  const hisFrom = keyboard.operatorKeyTimes.length
  const answer = await call(input)
  return { answer, own: keyboard.ownKeyTimes.slice(ownFrom), his: keyboard.operatorKeyTimes.slice(hisFrom) }
}
const idleOf = fake.keyboardIdleMs.bind(fake)
let idleReads = 0
fake.keyboardIdleMs = async () => {
  idleReads += 1
  return idleOf()
}
const frontOf = fake.frontmostApplication.bind(fake)
let frontReadsSinceKey = 0
let pressAtFrontRead = 0
fake.frontmostApplication = async () => {
  if (++frontReadsSinceKey === pressAtFrontRead) {
    pressAtFrontRead = 0
    keyboard.pressOperatorKey()
  }
  await sleep(FRONT_MS)
  return frontOf()
}
const tapKey = fake.keyTap.bind(fake)
const postLengths: number[] = []
fake.keyTap = async (...args) => {
  const from = performance.now()
  const answer = await tapKey(...args)
  postLengths.push(performance.now() - from)
  frontReadsSinceKey = 0
  return answer
}

section('§1 no key of his: the next input goes at once (the saving)')
{
  await quietFor()
  idleReads = 0
  const five = await run(steps(key('cmd+l'), key('Enter'), key('Tab'), key('PageDown'), key('Home')))
  const gaps = five.own.slice(1).map((at, i) => at - five.own[i]!)
  check('five keys in one sequence: each input after the first goes at once', five.answer.outcome === 'succeeded' && gaps.length === 4 && gaps.every(gap => gap < AT_ONCE), `${gaps.map(ms).join(' · ')} · ${five.answer.result.split('\n')[0]}`)
  check('and the idle is read 15 times: twice before each input as on 1.1.1, and once before each key is posted', idleReads === 15, `${idleReads} reads`)
  console.log(`  one key post here takes ${postLengths[0]!.toFixed(1)} ms, its key reaches the idle reading ${LAG_MS} ms after it is posted, and a look at the front application takes ${FRONT_MS} ms (a MacBook Air: 9 to 19 ms, about 1.2 ms, about 80 ms)`)
  await quietFor()
  const walk = await run(steps(key('cmd+l'), { action: 'type', text: 'localhost' }, key('Enter'), key('Tab'), key('PageDown')))
  const [chord, firstTyped] = walk.own
  const [lastTyped, enter, tab, pageDown] = walk.own.slice(9)
  check('the five keys walked on a real Mac: the text at once after cmd+l, Enter a full quiet after the typed text, then at once', walk.answer.outcome === 'succeeded' && walk.own.length === 13 && firstTyped! - chord! < AT_ONCE && enter! - lastTyped! >= QUIET && tab! - enter! < AT_ONCE && pageDown! - tab! < AT_ONCE, `${walk.own.length} key events · text ${ms(firstTyped! - chord!)} after cmd+l · Enter ${ms(enter! - lastTyped!)} after the last typed character · ${ms(tab! - enter!)} · ${ms(pageDown! - tab!)}`)
}

section('§2 the tolerance is the measured length of the tool\'s own key post, counted from the moment that post returned')
{
  await quietFor()
  afterOwnKey(1, 100)
  const later = await run(steps(key('Tab'), { action: 'wait', durationMs: 250 }, key('Tab')))
  check(`a key of his 100 ms after the tool's key, past the tolerance, is his: the next input waits ${QUIET} ms from his key`, later.answer.outcome === 'succeeded' && later.his.length === 1 && later.own.length === 2 && later.own[1]! - later.his[0]! >= QUIET, `${ms(later.own[1]! - later.his[0]!)} after his key, which landed ${ms(later.his[0]! - later.own[0]!)} after the tool's`)
  await quietFor()
  afterOwnKey(1, 3, 100)
  const pressed = await run(steps(key('cmd+l'), { action: 'wait', durationMs: 250 }, key('Tab')))
  check('his key pressed inside the tolerance of a chord and released after it: the next input waits the full quiet from the release', pressed.answer.outcome === 'succeeded' && pressed.his.length === 2 && pressed.own[1]! - pressed.his[1]! >= QUIET, `${ms(pressed.own[1]! - pressed.his[1]!)} after his release; pressed ${ms(pressed.his[0]! - pressed.own[0]!)} and released ${ms(pressed.his[1]! - pressed.own[0]!)} after the tool's key`)
  await quietFor(200, 180)
  afterOwnKey(1, 150, 276)
  const anchored = await run(steps(key('Tab'), { action: 'wait', durationMs: 450 }, key('Tab')))
  check('his key pressed before the tool\'s slow key shows in the idle reading and released past the tolerance of that post: the release is his, the next input waits the full quiet from it', anchored.answer.outcome === 'succeeded' && anchored.his.length === 2 && anchored.his[0]! < anchored.own[0]! && anchored.own[1]! - anchored.his[1]! >= QUIET, `${ms(anchored.own[1]! - anchored.his[1]!)} after his release; a post of ${postLengths.at(-2)!.toFixed(0)} ms whose key showed 180 ms after it, his key pressed ${ms(anchored.own[0]! - anchored.his[0]!)} before that and released ${ms(anchored.his[1]! - anchored.own[0]!)} after`)
}

section('§3 a key of his is his, whenever it lands: the next input waits the full quiet from HIS key')
{
  await quietFor()
  afterOwnKey(1, 300)
  const after = await run(steps(key('Tab'), { action: 'wait', durationMs: 500 }, key('Tab')))
  check('a key of his 300 ms after the tool\'s key landed between the two inputs', after.his.length === 1 && after.own.length === 2 && after.his[0]! > after.own[0]! && after.his[0]! < after.own[1]!, `${after.his.length} of his, ${after.own.length} of the tool's`)
  check(`the second input waited ${QUIET} ms from his key, not from the tool's`, after.answer.outcome === 'succeeded' && after.own[1]! - after.his[0]! >= QUIET && after.own[1]! - after.his[0]! < QUIET + 400, `${ms(after.own[1]! - after.his[0]!)} after his key, ${ms(after.own[1]! - after.own[0]!)} after the tool's`)
  await quietFor()
  keyboard.onOwnKey = () => {
    keyboard.onOwnKey = null
    pressAtFrontRead = 3
  }
  const before = await run(steps(key('Tab'), key('Tab'), key('Tab')))
  check('a key of his after the last look at the keyboard before the tool\'s second key is not forgotten once that key is posted: the third input waits the full quiet from his key', before.answer.outcome === 'succeeded' && before.his.length === 1 && before.own.length === 3 && before.his[0]! < before.own[1]! && before.own[1]! - before.own[0]! < AT_ONCE && before.own[2]! - before.his[0]! >= QUIET, `the second key ${ms(before.own[1]! - before.his[0]!)} after his key, the third ${ms(before.own[2]! - before.his[0]!)} after it`)
}

section('§4 typed text explains nothing: a key of his can fall whole between its characters')
{
  const typed = steps({ action: 'type', text: 'a longer line of text' }, key('Tab'))
  await quietFor()
  afterOwnKey(1, 10, 20)
  const whole = await run(typed)
  const wholeEnd = whole.own.at(-2)!
  check('his whole key, down and up, fell inside the typed text', whole.his.length === 2 && whole.his[0]! > whole.own[0]! && whole.his[1]! < wholeEnd, `his ${whole.his.map(at => ms(at - whole.own[0]!)).join(', ')} into text of ${ms(wholeEnd - whole.own[0]!)}`)
  check('the next input waited the full quiet', whole.answer.outcome === 'succeeded' && whole.own.at(-1)! - whole.his[1]! >= QUIET, `${ms(whole.own.at(-1)! - whole.his[1]!)} after his key`)
  await quietFor()
  afterOwnKey(1, 10, 170)
  const across = await run(typed)
  check('his key down inside the typed text, its key up after it: the next input waits the full quiet from his key up', across.answer.outcome === 'succeeded' && across.his.length === 2 && across.his[1]! > across.own.at(-2)! && across.own.at(-1)! - across.his[1]! >= QUIET, `${ms(across.own.at(-1)! - across.his[1]!)} after his key up, which landed ${ms(across.his[1]! - across.own.at(-2)!)} after the last typed character`)
  await quietFor(300)
  keyboard.onOwnKey = () => {
    keyboard.onOwnKey = null
    fake.scene.holdMs = 0
  }
  const stalled = await run(steps(key('Tab'), { action: 'type', text: 'ab' }, key('Tab')))
  const [slowKey, a, b, next] = stalled.own
  check('text typed inside the tolerance of a key whose post took 300 ms is still not explained: the next input waits the full quiet from its last character', stalled.answer.outcome === 'succeeded' && stalled.own.length === 4 && b! - slowKey! < 300 && next! - b! >= QUIET, `the text landed ${ms(a! - slowKey!)} and ${ms(b! - slowKey!)} after the key; the next input ${ms(next! - b!)} after it`)
}

section('§5 what a key post explains ends with its call: the first input of a call waits as before')
{
  await quietFor()
  const his = keyboard.pressOperatorKey()
  const typing = await run(steps(key('Tab'), key('Tab')))
  check('the first input of a sequence while he types waits the full quiet from his key; the second goes at once', typing.answer.outcome === 'succeeded' && typing.own[0]! - his >= QUIET && typing.own[1]! - typing.own[0]! < AT_ONCE, `${ms(typing.own[0]! - his)} after his key · ${ms(typing.own[1]! - typing.own[0]!)}`)
  await quietFor()
  const first = await run(steps(key('Tab'), key('Tab')))
  const again = await run(steps(key('Tab'), key('Tab')))
  const lone = await run(key('Tab'))
  check('a sequence right after a sequence: its first input waits the full quiet from the last key of the one before, its second goes at once', again.answer.outcome === 'succeeded' && again.own[0]! - first.own[1]! >= QUIET && again.own[1]! - again.own[0]! < AT_ONCE, `${ms(again.own[0]! - first.own[1]!)} · ${ms(again.own[1]! - again.own[0]!)}`)
  check('one key after a sequence waits the full quiet from the sequence\'s last key', lone.answer.outcome === 'succeeded' && lone.own[0]! - again.own[1]! >= QUIET, ms(lone.own[0]! - again.own[1]!))
  await quietFor()
  idleReads = 0
  const alone = await run(key('Tab'))
  check('a single key outside a sequence reads the idle twice, as on 1.1.1, and nothing more', alone.answer.outcome === 'succeeded' && idleReads === 2, `${idleReads} reads`)
}

section('§6 the pointer, and an act of several key posts')
{
  await quietFor()
  const clicked = await run(steps(key('Tab'), { action: 'click', target: { role: 'AXButton', name: 'Search' } }, key('Tab')))
  check('a click between two keys holds nothing: the key after it goes at once', clicked.answer.outcome === 'succeeded' && clicked.own.length === 2 && clicked.own[1]! - clicked.own[0]! < AT_ONCE, `${ms(clicked.own[1]! - clicked.own[0]!)} between the keys · ${clicked.answer.result.split('\n')[0]}`)
  await quietFor()
  afterOwnKey(2, 100, 200)
  const held = await run(steps(key('Tab'), { action: 'hold', key: 'a', durationMs: 400 }, key('Tab')))
  const [, down, up, after] = held.own
  check('a held key is posted in two parts: his whole key fell between its down and its up, and the next input waits the full quiet from his key', held.answer.outcome === 'succeeded' && held.own.length === 4 && held.his.length === 2 && held.his[0]! > down! && held.his[1]! < up! && after! - held.his[1]! >= QUIET, `his key ${ms(held.his[0]! - down!)} to ${ms(held.his[1]! - down!)} into a hold of ${ms(up! - down!)}; the next input ${ms(after! - held.his[1]!)} after his key`)
}

finish('prove-computer-operator-pause')
