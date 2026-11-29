#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolResultTurn, toolUseTurn } from './computerToolKit.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')

const scratch = scratchDir('second-region')
const bounds = { x: 100, y: 100, width: 900, height: 600 }
writeFileSync(join(scratch, 'scene.json'), JSON.stringify({
  displays: [{ index: 0, id: 'zoom', originX: 0, originY: 0, width: 1440, height: 900, scale: 2, primary: true }],
  frontmost: { identity: 'com.example.Notes', name: 'Notes', pid: 4545, windowId: 'notes', title: 'Notes', bounds },
  cursor: { x: 400, y: 300 },
  lines: ['Notes'],
  tree: [{ role: 'AXWindow', title: 'Notes', focused: true, frame: bounds, children: [{ role: 'AXButton', title: 'Search', frame: { x: 140, y: 150, width: 80, height: 24 } }] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = join(scratch, 'scene.json')
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const base = toolContext()
let messages: unknown[] = []
let serial = 0
const fresh = () => {
  session.forgetDesktopOwner(ownerOf(base))
  messages = []
}
const call = async (input: Record<string, unknown>) => {
  const id = `zoom-${++serial}`
  const parent = toolUseTurn(id, 'Computer', input)
  const answer = (await ComputerTool.call(input as never, { ...base, messages: [...messages] } as never, allowEverything, parent as never)) as { data: Record<string, unknown> }
  const out = resultOf(answer)
  messages.push(parent, toolResultTurn(ComputerTool.mapToolResultToToolResultBlockParam(answer.data as never, typeof out.screen?.toolUseId === 'string' ? out.screen.toolUseId : id)))
  return out
}
const placed = (result: string): string => `${/\((\d+×\d+ px of \d+×\d+ pt)\)/.exec(result)?.[1] ?? 'no picture'} at origin ${/origin (-?[\d.]+,-?[\d.]+) pt/.exec(result)?.[1] ?? 'none'}`
const LAW = 'a region is measured in the last screenshot that was not a region: takeScreenshot in src/tools/computer/call/shot.ts'
const small = { x: 100, y: 100, width: 180, height: 18 }
const second = { x: 800, y: 500, width: 180, height: 18 }
const OUTSIDE = 'region is outside the last screenshot — use a positive rectangle inside its pixels'
const CUT_FROM = 'cut from the 1440×900 px screenshot a further region is measured in'

section('§1 two zooms of one full picture need no picture between them')
{
  fresh()
  const full = await call({ action: 'screenshot', full: true })
  check('the full picture is 1440×900 px, one pixel a point', full.outcome === 'succeeded' && full.result.includes('(1440×900 px of 1440×900 pt)'), full.result)
  const first = await call({ action: 'screenshot', region: small })
  check('a small zoom comes back at the display\'s own pixels from where it was asked', first.outcome === 'succeeded' && placed(first.result) === '360×36 px of 180×18 pt at origin 100,100', placed(first.result))
  const next = await call({ action: 'screenshot', region: second })
  check('a second zoom given in the full picture\'s pixels lands there (it was refused as outside the last screenshot)', next.outcome === 'succeeded' && placed(next.result) === '360×36 px of 180×18 pt at origin 800,500', `${placed(next.result)} · ${next.result} — ${LAW}`)
  const third = await call({ action: 'screenshot', region: { x: 20, y: 860, width: 90, height: 9 } })
  check('…and a third', third.outcome === 'succeeded' && placed(third.result) === '180×18 px of 90×9 pt at origin 20,860', placed(third.result))
}

section('§2 after a large zoom the second one lands where it was asked, whatever fits the zoom\'s own pixels')
{
  fresh()
  await call({ action: 'screenshot', full: true })
  const large = await call({ action: 'screenshot', region: { x: 0, y: 0, width: 600, height: 400 } })
  check('a zoom of 600×400 comes back 1200×800 px', large.outcome === 'succeeded' && placed(large.result) === '1200×800 px of 600×400 pt at origin 0,0', placed(large.result))
  const next = await call({ action: 'screenshot', region: second })
  check('the second zoom is the place asked in the full picture (it came back from origin 400,250, half the size, with no word)', next.outcome === 'succeeded' && placed(next.result) === '360×36 px of 180×18 pt at origin 800,500', `${placed(next.result)} — ${LAW}`)
}

section('§3 nothing silent: a zoom\'s line names the picture it was cut from, and a zoom of a zoom is read in that picture')
{
  fresh()
  await call({ action: 'screenshot', full: true })
  const large = await call({ action: 'screenshot', region: { x: 0, y: 0, width: 600, height: 400 } })
  check('the zoom\'s line says its origin, its size in points and the picture it was cut from', large.result.includes(`coordinates now refer to this region (origin 0,0 pt), ${CUT_FROM}`), large.result)
  const inner = await call({ action: 'screenshot', region: { x: 1000, y: 700, width: 200, height: 100 } })
  check('a box a model meant in the zoom\'s own 1200×800 pixels is read in the full picture: origin 1000,700, and its line says which picture', inner.outcome === 'succeeded' && placed(inner.result) === '400×200 px of 200×100 pt at origin 1000,700' && inner.result.includes(CUT_FROM), `${placed(inner.result)} · ${inner.result}`)
  await call({ action: 'screenshot', full: true })
  const wide = await call({ action: 'screenshot', region: { x: 0, y: 0, width: 1200, height: 800 } })
  const past = await call({ action: 'screenshot', region: { x: 1500, y: 1000, width: 200, height: 100 } })
  check('a box that fits a 2400×1600 px zoom and not the picture it was cut from is refused, and the refusal names that picture', wide.outcome === 'succeeded' && past.outcome === 'failed' && past.result.includes('region is outside the screenshot it zooms into (1440×900 px) — use a positive rectangle inside its pixels'), `${placed(wide.result)} · ${past.result}`)
  await call({ action: 'screenshot', full: true })
  const plain = await call({ action: 'screenshot', region: { x: 1400, y: 880, width: 100, height: 100 } })
  check('with no zoom between, a box outside the last screenshot keeps the released sentence', plain.outcome === 'failed' && plain.result.includes(OUTSIDE), plain.result)
}

section('§4 x and y are the last picture\'s, the zoom included; an act\'s own region is measured as a screenshot\'s is')
{
  fresh()
  await call({ action: 'screenshot', full: true })
  await call({ action: 'screenshot', region: small })
  const click = await call({ action: 'click', x: 20, y: 10, capture: true, region: second })
  check('a click at (20, 10) of the zoom lands at (110, 105) pt, and its own capture is the region asked in the full picture', click.outcome === 'succeeded' && click.result.includes('click (20, 10) → (110, 105) pt') && placed(click.result) === '360×36 px of 180×18 pt at origin 800,500', click.result)
  const outside = await call({ action: 'click', x: 700, y: 400, capture: false })
  check('a point outside the last picture, a zoom, is refused as before', outside.outcome === 'failed' && outside.result.includes('is outside the last screenshot (360×36 px)'), outside.result)
}

section('§5 a window picture is zoomed into the same way, and an act\'s own capture becomes the picture zoomed into')
{
  fresh()
  const window = await call({ action: 'screenshot' })
  check('a plain screenshot is the 900×600 window', window.outcome === 'succeeded' && window.result.includes('(900×600 px of 900×600 pt)'), window.result)
  await call({ action: 'screenshot', region: small })
  const next = await call({ action: 'screenshot', region: { x: 400, y: 250, width: 90, height: 9 } })
  check('a second zoom given in the window picture\'s pixels lands inside the window', next.outcome === 'succeeded' && placed(next.result) === '180×18 px of 90×9 pt at origin 500,350', `${placed(next.result)} — ${LAW}`)
  await call({ action: 'screenshot', full: true })
  await call({ action: 'screenshot', region: small })
  const act = await call({ action: 'key', key: 'Tab', capture: true })
  const after = await call({ action: 'screenshot', region: second })
  check('after a key\'s own capture of the display, a region is measured in that capture', act.outcome === 'succeeded' && act.result.includes('(1440×900 px of 1440×900 pt)') && placed(after.result) === '360×36 px of 180×18 pt at origin 800,500', `${act.result}\n${after.result}`)
}

section('§6 the picture zoomed into must still be one the model can see')
{
  fresh()
  const none = await call({ action: 'screenshot', region: small })
  check('with no screenshot yet a region keeps the released answer', none.outcome === 'failed' && none.result.includes('region requires a screenshot first — its rectangle uses pixels of the last screenshot'), none.result)
  await call({ action: 'screenshot', full: true })
  const kept = messages.length
  await call({ action: 'screenshot', region: small })
  messages = messages.slice(kept)
  const gone = await call({ action: 'screenshot', region: second })
  check('the full picture has left the conversation and the zoom has not: a further region is refused as a click by a picture that is gone', gone.outcome === 'failed' && gone.result.includes('the last screenshot is no longer in the conversation'), `${gone.result} — the picture a region is measured in is held to the guard a pixel is: takeScreenshot in src/tools/computer/call/shot.ts`)
}

section('§6b a screenshot a cell took, re-keyed to the call that carries it, is still the picture a region is measured in')
{
  fresh()
  const id = `zoom-${++serial}`
  const input = { action: 'screenshot', full: true }
  const answer = (await ComputerTool.call(input as never, { ...base, messages: [] } as never, allowEverything, toolUseTurn(id, 'Computer', input) as never)) as { data: Record<string, unknown> }
  const rekeyed = session.rekeyScreenshot(ownerOf(base), id, 'carrier-1')
  messages.push(toolUseTurn('carrier-1', 'Computer', input), toolResultTurn(ComputerTool.mapToolResultToToolResultBlockParam(answer.data as never, 'carrier-1')))
  const first = await call({ action: 'screenshot', region: small })
  const next = await call({ action: 'screenshot', region: second })
  check('two zooms of it land where asked', rekeyed && first.outcome === 'succeeded' && placed(first.result) === '360×36 px of 180×18 pt at origin 100,100' && placed(next.result) === '360×36 px of 180×18 pt at origin 800,500', `${rekeyed} · ${first.result}\n${next.result} — the picture zoomed into follows its screenshot's new id: rekeyScreenshot in src/integrations/desktop/desktopSession.ts`)
}

section('§7 the words')
{
  const words = (ComputerTool.inputJSONSchema as { properties: { region: { description: string } } }).properties.region.description
  check('the region field says which picture its box is measured in', words === 'Capture box in pixels of the last screenshot that was not a region.', words)
}

finish('prove-computer-second-region')
