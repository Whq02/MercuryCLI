#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
const { TYPING_HOLD_MS } = await import('../../src/screen/cockpit/typingActivity.ts')
const pause = (await import('../../src/tools/computer/operatorPause.ts')) as { ownKeyPostForProof?: () => { startedAt: number; endedAt: number; lengthMs: number } | null }
const ownKeyPostForProof = pause.ownKeyPostForProof ?? (() => null)

const QUIET = TYPING_HOLD_MS
const AT_ONCE = QUIET / 2
const scratch = scratchDir('operator-pause')
const bounds = { x: 100, y: 100, width: 900, height: 600 }
const app = { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds }
const scene = join(scratch, 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'pause', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: app,
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  keyboardIdle: true,
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } },
    { role: 'AXTextArea', title: 'Body', value: '', focused: true, frame: { x: 140, y: 200, width: 800, height: 400 } },
  ] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const fake = resolved.driver as unknown as { pressOperatorKey(): number; ownKeyTimes: number[]; operatorKeyTimes: number[]; onOwnKey: ((at: number) => void) | null }
const base = toolContext()
session.forgetDesktopOwner(ownerOf(base))
let serial = 0
const call = async (input: Record<string, unknown>) => {
  const id = `pause-${++serial}`
  const answer = (await ComputerTool.call(input as never, { ...base, messages: [] } as never, allowEverything, toolUseTurn(id, 'Computer', input) as never)) as { data: Record<string, unknown> }
  return resultOf(answer)
}
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const quietFor = () => sleep(QUIET + 200)
const ms = (n: number) => `${Math.round(n)} ms`
const ownSince = (from: number) => fake.ownKeyTimes.slice(from)
const gapsOf = (times: number[]) => times.slice(1).map((t, i) => t - times[i]!)
const key = (k: string) => ({ action: 'key', key: k })
const afterOwnKey = (delayMs: number, presses = 1, pressGapMs = 0) => {
  fake.onOwnKey = () => {
    fake.onOwnKey = null
    for (let i = 0; i < presses; i++) setTimeout(() => fake.pressOperatorKey(), delayMs + i * pressGapMs)
  }
}

section('§1 (c): the tolerance is the measured window of the tool\'s own post, not a constant')
{
  await quietFor()
  const one = await call({ ...key('Tab'), capture: false })
  const post = ownKeyPostForProof()
  check('a key post leaves its measured window', one.outcome === 'succeeded' && post !== null && post.endedAt >= post.startedAt, `${one.result} · ${JSON.stringify(post)}`)
  if (post !== null) console.log(`  one key post here: its own measured length ${post.lengthMs.toFixed(3)} ms; its window, from the clock read before it to where the reading shows its key plus that length, ${(post.endedAt - post.startedAt).toFixed(3)} ms`)
  const from = fake.ownKeyTimes.length
  const typed = await call({ action: 'type', text: 'localhost', capture: false })
  const chars = ownSince(from)
  check('typed text of nine characters takes its gaps between characters', typed.outcome === 'succeeded' && chars.length === 9, `${typed.result} · ${chars.length} key events`)
  console.log(`  …its own length, first character to last: ${ms(chars.at(-1)! - chars[0]!)}`)
  check('(e) and leaves no window that explains a reading: a key of his could fall whole between its characters', ownKeyPostForProof() === null, JSON.stringify(ownKeyPostForProof()))
}

section('§2 no key of his: the next input goes at once (the saving)')
{
  await quietFor()
  let from = fake.ownKeyTimes.length
  const five = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [key('cmd+l'), key('Enter'), key('Tab'), key('PageDown'), key('Home')] })
  let gaps = gapsOf(ownSince(from))
  check('five keys in one sequence: each input after the first goes at once', five.outcome === 'succeeded' && gaps.length === 4 && gaps.every(g => g < AT_ONCE), `${gaps.map(ms).join(' · ')} · ${five.result.split('\n')[0]}`)
  await quietFor()
  from = fake.ownKeyTimes.length
  const walk = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [key('cmd+l'), { action: 'type', text: 'localhost' }, key('Enter'), key('Tab'), key('PageDown')] })
  const times = ownSince(from)
  const starts = [times[0]!, times[1]!, times[10]!, times[11]!, times[12]!]
  gaps = gapsOf(starts)
  const typedEnd = times[9]!
  check("R273's five keys: at once after cmd+l, Enter waits out the quiet after the typed text (e), then at once", walk.outcome === 'succeeded' && times.length === 13 && gaps[0]! < AT_ONCE && starts[2]! - typedEnd >= QUIET && gaps[2]! < AT_ONCE && gaps[3]! < AT_ONCE, `${gaps.map(ms).join(' · ')} · Enter ${ms(starts[2]! - typedEnd)} after the last typed character`)
}

section('§3 (b): a key of his 300 ms after the tool\'s key: the next input waits the full quiet from HIS key')
{
  await quietFor()
  const from = fake.ownKeyTimes.length
  const hisFrom = fake.operatorKeyTimes.length
  afterOwnKey(300)
  const seq = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [key('Tab'), { action: 'wait', durationMs: 500 }, key('Tab')] })
  const [first, second] = ownSince(from)
  const his = fake.operatorKeyTimes.slice(hisFrom)[0]
  check('his key landed between the two inputs', his !== undefined && first !== undefined && second !== undefined && his > first && his < second, `${his} · ${first} · ${second}`)
  check(`the second input waited ${QUIET} ms from his key, not from the tool's`, seq.outcome === 'succeeded' && second! - his! >= QUIET && second! - his! < QUIET + 400, `${ms(second! - his!)} after his key, ${ms(second! - first!)} after the tool's`)
}

section("§4 a key of his inside the tool's own multi-key post: the next input waits")
{
  await quietFor()
  let from = fake.ownKeyTimes.length
  let hisFrom = fake.operatorKeyTimes.length
  afterOwnKey(10, 2, 10)
  let seq = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [{ action: 'type', text: 'a longer line of text' }, key('Tab')] })
  let own = ownSince(from)
  let his = fake.operatorKeyTimes.slice(hisFrom)
  const typedEnd = own.at(-2)!
  check('his whole key (down and up) fell inside the typed text', his.length === 2 && his[0]! > own[0]! && his[1]! < typedEnd, `his ${his.map(t => ms(t - own[0]!)).join(', ')} into a ${ms(typedEnd - own[0]!)} post`)
  check('the next input waited the full quiet', seq.outcome === 'succeeded' && own.at(-1)! - his[1]! >= QUIET, `${ms(own.at(-1)! - his[1]!)} after his key`)
  await quietFor()
  from = fake.ownKeyTimes.length
  hisFrom = fake.operatorKeyTimes.length
  afterOwnKey(10, 2, 100)
  seq = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [{ action: 'type', text: 'a longer line of text' }, key('Tab')] })
  own = ownSince(from)
  his = fake.operatorKeyTimes.slice(hisFrom)
  check('his key down inside the typed text, its key up after it: the next input waits the full quiet from his key up', seq.outcome === 'succeeded' && his.length === 2 && own.at(-1)! - his[1]! >= QUIET, `${ms(own.at(-1)! - his[1]!)} after his key up`)
  await quietFor()
  from = fake.ownKeyTimes.length
  hisFrom = fake.operatorKeyTimes.length
  afterOwnKey(1)
  seq = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [key('cmd+l'), { action: 'wait', durationMs: 50 }, key('Tab')] })
  own = ownSince(from)
  his = fake.operatorKeyTimes.slice(hisFrom)
  check('his key 1 ms after the tool\'s chord (cmd+l): the next input waits the full quiet from his key', seq.outcome === 'succeeded' && his.length === 1 && own.at(-1)! - his[0]! >= QUIET, `${ms(own.at(-1)! - his[0]!)} after his key`)
}

section('§5 (d): the first input of a call waits as before')
{
  await quietFor()
  const his = fake.pressOperatorKey()
  const from = fake.ownKeyTimes.length
  const typing = await call({ ...key('Tab'), capture: false })
  check('the first input while he types waits the full quiet from his key', typing.outcome === 'succeeded' && fake.ownKeyTimes[from]! - his >= QUIET, `${ms(fake.ownKeyTimes[from]! - his)} after his key`)
  await quietFor()
  await call({ ...key('Tab'), capture: false })
  const first = fake.ownKeyTimes.at(-1)!
  await call({ ...key('Tab'), capture: false })
  const next = fake.ownKeyTimes.at(-1)!
  check("the first input of the next call waits the full quiet from the tool's own last key of the call before (one key after a sequence)", next - first >= QUIET, `${ms(next - first)}`)
}

section('§6 the pointer, as it is')
{
  console.log('  the pause reads key down, key up and flags changed only (the pack\'s keyboard_idle_ms: event types 10, 11, 12): no pointer event of')
  console.log("  his holds an input and none of the tool's resets it; this change leaves that as it is")
  await quietFor()
  const from = fake.ownKeyTimes.length
  const t0 = performance.now()
  const seq = await call({ action: 'sequence', capture: false, settleMs: 0, steps: [key('Tab'), { action: 'click', target: { role: 'AXButton', name: 'Search' } }, key('Tab')] })
  const own = ownSince(from)
  check('a click between two keys holds nothing: the key after it goes at once', seq.outcome === 'succeeded' && own.length === 2 && own[1]! - own[0]! < AT_ONCE, `${ms(own[1]! - own[0]!)} between the keys · ${ms(performance.now() - t0)} for the call · ${seq.result.split('\n')[0]}`)
}

finish('prove-computer-operator-pause')
