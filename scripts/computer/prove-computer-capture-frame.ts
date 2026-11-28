#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolResultTurn, toolUseTurn } from './computerToolKit.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')

const scratch = scratchDir('capture-frame')
const bounds = { x: 100, y: 100, width: 900, height: 600 }
const app = { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds }
const scene = join(scratch, 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'frame', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: app,
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } },
    { role: 'AXTextArea', title: 'Body', value: 'text', frame: { x: 140, y: 200, width: 800, height: 400 } },
  ] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
resolved.driver.findApplication = async () => ({ ok: true, value: app })
resolved.driver.activateApplication = async target => ({ ok: true, value: target })
const base = toolContext()
session.forgetDesktopOwner(ownerOf(base))
const messages: unknown[] = []
let serial = 0
const call = async (input: Record<string, unknown>) => {
  const id = `frame-${++serial}`
  const parent = toolUseTurn(id, 'Computer', input)
  const answer = (await ComputerTool.call(input as never, { ...base, messages: [...messages] } as never, allowEverything, parent as never)) as { data: Record<string, unknown> }
  const out = resultOf(answer)
  messages.push(parent, toolResultTurn(ComputerTool.mapToolResultToToolResultBlockParam(answer.data as never, typeof out.screen?.toolUseId === 'string' ? out.screen.toolUseId : id)))
  return out
}
const WINDOW = 'coordinates now refer to this window'
const DISPLAY = 'of 1440×900 pt'
const framed = (result: string) => (result.includes(WINDOW) ? 'window' : result.includes(DISPLAY) ? 'display' : 'none')
const search = { role: 'AXButton', name: 'Search' }

section('§1 with no screenshot taken yet, a sequence captures the front window, as before')
{
  const seq = await call({ action: 'sequence', steps: [{ action: 'click', target: search }] })
  check('the sequence capture is window-framed', seq.outcome === 'succeeded' && framed(seq.result) === 'window', seq.result)
}

section('§2 after a full-display screenshot, the act captures keep the display frame')
{
  const full = await call({ action: 'screenshot', full: true })
  check('the full screenshot is display-framed', full.outcome === 'succeeded' && framed(full.result) === 'display', full.result)
  const seq = await call({ action: 'sequence', steps: [{ action: 'click', target: search }] })
  check("a sequence's own capture keeps the display frame (it was the front window before)", seq.outcome === 'succeeded' && framed(seq.result) === 'display', seq.result)
  const act = await call({ action: 'click', target: search, capture: true })
  check("a click's own capture (capture:true) keeps it too", act.outcome === 'succeeded' && framed(act.result) === 'display', act.result)
  const waited = await call({ action: 'wait', durationMs: 50, capture: true })
  check("a wait's own capture keeps it", waited.outcome === 'succeeded' && framed(waited.result) === 'display', waited.result)
  const focused = await call({ action: 'focusApp', focusApp: { name: 'Notes' }, capture: true })
  check("a focusApp's own capture keeps it", focused.outcome === 'succeeded' && framed(focused.result) === 'display', focused.result)
  const told = await call({ action: 'click', target: search, capture: true, full: false })
  check('…unless the act says otherwise (full:false gives the front window)', told.outcome === 'succeeded' && framed(told.result) === 'window', told.result)
  const seqTold = await call({ action: 'sequence', steps: [{ action: 'click', target: search }], full: false })
  check('a sequence can say otherwise too (full is now one of its fields)', seqTold.outcome === 'succeeded' && framed(seqTold.result) === 'window', seqTold.result)
}

section('§3 what sets the frame and what does not')
{
  await call({ action: 'screenshot', full: true })
  const zoom = await call({ action: 'screenshot', region: { x: 0, y: 0, width: 200, height: 120 } })
  check('a region screenshot zooms in', zoom.outcome === 'succeeded', zoom.result)
  const seq = await call({ action: 'sequence', steps: [{ action: 'click', target: search }] })
  check('…and leaves the chosen frame as it was: the next sequence capture is still display-framed', seq.outcome === 'succeeded' && framed(seq.result) === 'display', seq.result)
  const plain = await call({ action: 'screenshot' })
  check('a plain screenshot chooses the front window', plain.outcome === 'succeeded' && framed(plain.result) === 'window', plain.result)
  const after = await call({ action: 'sequence', steps: [{ action: 'click', target: search }] })
  check('…and the next sequence capture follows it', after.outcome === 'succeeded' && framed(after.result) === 'window', after.result)
  const byIndex = await call({ action: 'screenshot', display: 0 })
  const onDisplay = await call({ action: 'click', target: search, capture: true })
  check("a screenshot of a display by its index chooses that display: the next act's capture is display-framed", byIndex.outcome === 'succeeded' && framed(byIndex.result) === 'display' && onDisplay.outcome === 'succeeded' && framed(onDisplay.result) === 'display', `${byIndex.result}\n${onDisplay.result}`)
  const offDisplay = await call({ action: 'click', target: search, capture: true, full: false })
  check('…and full:false on the act gives the front window there too', offDisplay.outcome === 'succeeded' && framed(offDisplay.result) === 'window', offDisplay.result)
  await call({ action: 'screenshot' })
}

section('§4 the schema and the words')
{
  for (const action of ['sequence', 'wait', 'focusApp'] as const) {
    const input = action === 'sequence' ? { action, steps: [{ action: 'click', target: search }], full: true } : action === 'wait' ? { action, durationMs: 100, full: true } : { action, focusApp: { name: 'Notes' }, full: true }
    const verdict = (await ComputerTool.validateInput!(input as never, base)) as { result: boolean; message?: string }
    check(`${action} takes full`, verdict.result === true, JSON.stringify(verdict))
  }
  const words = (ComputerTool.inputJSONSchema as { properties: { full: { description: string } } }).properties.full.description
  check("the full field says the captures keep the last screenshot's frame", words.includes("keep the last screenshot's frame"), words)
}

const size = (result: string): string => /\((\d+×\d+) px of/.exec(result)?.[1] ?? 'none'

section('§5 the scale is kept with the frame (a scale that is not the default of any frame)')
{
  const quarter = await call({ action: 'screenshot', full: true, scale: 0.25 })
  check('a full screenshot at scale 0.25 is 720×450', quarter.outcome === 'succeeded' && framed(quarter.result) === 'display' && size(quarter.result) === '720×450', quarter.result)
  const seq = await call({ action: 'sequence', steps: [{ action: 'click', target: search }] })
  check("a sequence's own capture keeps the display frame and the 0.25 scale (the same picture size)", seq.outcome === 'succeeded' && framed(seq.result) === 'display' && size(seq.result) === size(quarter.result), `${size(quarter.result)} → ${size(seq.result)}: ${seq.result}`)
  const act = await call({ action: 'click', target: search, capture: true })
  check("a click's own capture keeps them too", act.outcome === 'succeeded' && framed(act.result) === 'display' && size(act.result) === size(quarter.result), `${size(quarter.result)} → ${size(act.result)}: ${act.result}`)
  const told = await call({ action: 'click', target: search, capture: true, scale: 0.5 })
  check('…unless the act sets its own scale: the frame stays, the size is its own', told.outcome === 'succeeded' && framed(told.result) === 'display' && size(told.result) === '1440×900', `${size(quarter.result)} → ${size(told.result)}: ${told.result}`)
  const next = await call({ action: 'click', target: search, capture: true })
  check("…and an act's own scale chooses nothing: the next capture is at the screenshot's scale again", next.outcome === 'succeeded' && size(next.result) === size(quarter.result), `${size(next.result)}: ${next.result}`)
  const plainly = await call({ action: 'click', target: search, capture: true, full: false })
  check('full:false on an act gives the front window at its own default scale, not the kept one', plainly.outcome === 'succeeded' && framed(plainly.result) === 'window' && size(plainly.result) === '900×600', `${size(plainly.result)}: ${plainly.result}`)
  const window = await call({ action: 'screenshot', scale: 0.25 })
  const windowAct = await call({ action: 'click', target: search, capture: true })
  check("a window screenshot's scale is kept the same way", window.outcome === 'succeeded' && framed(windowAct.result) === 'window' && size(windowAct.result) === size(window.result) && size(window.result) === '450×300', `${size(window.result)} → ${size(windowAct.result)}: ${windowAct.result}`)
}

section('§6 a screenshot step inside a sequence sets the frame as a screenshot call does')
{
  await call({ action: 'screenshot' })
  const inSequence = await call({ action: 'sequence', steps: [{ action: 'screenshot', full: true, scale: 0.25 }] })
  check("the sequence's screenshot step is display-framed", inSequence.outcome === 'succeeded' && framed(inSequence.result) === 'display', inSequence.result)
  const act = await call({ action: 'click', target: search, capture: true })
  check("the next act's own capture keeps the frame and scale that step chose", act.outcome === 'succeeded' && framed(act.result) === 'display' && size(act.result) === size(inSequence.result), `${size(inSequence.result)} → ${size(act.result)}: ${act.result}`)
}

finish('prove-computer-capture-frame')
