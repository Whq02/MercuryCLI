#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolResultTurn, toolUseTurn } from './computerToolKit.ts'
import type { ToolUseContext } from '../../src/tools/kit/tool.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
const { imageDimensionsFromHeader } = await import('../../src/platform/images/imageProcessorJs.ts')

type Size = { width: number; height: number }
type Tier = { model: string; edge: number; tokens: number; words: string }
type Frame = { x: number; y: number; width: number; height: number }

const LATER: Tier = { model: 'claude-sonnet-5', edge: 2576, tokens: 4784, words: 'a 4.7-and-later model (2,576 px, 4,784 patches)' }
const EARLIER: Tier = { model: 'claude-sonnet-4-6', edge: 1568, tokens: 1568, words: 'a model before 4.7 (1,568 px, 1,568 patches)' }
const PATCH = 28

const patches = (size: Size): number => Math.ceil(size.width / PATCH) * Math.ceil(size.height / PATCH)
const fits = (size: Size, tier: Tier): boolean => Math.ceil(size.width / PATCH) * PATCH <= tier.edge && Math.ceil(size.height / PATCH) * PATCH <= tier.edge && patches(size) <= tier.tokens
const words = (size: Size): string => `${size.width}×${size.height} (${patches(size).toLocaleString('en-US')} patches)`

function halfToEven(value: number): number {
  const floor = Math.floor(value)
  const rest = value - floor
  if (rest !== 0.5) return rest < 0.5 ? floor : floor + 1
  return floor % 2 === 0 ? floor : floor + 1
}

function providerSees(sent: Size, tier: Tier): Size {
  if (fits(sent, tier)) return sent
  const wide = sent.width >= sent.height
  const long = wide ? sent.width : sent.height
  const ratio = long / (wide ? sent.height : sent.width)
  const at = (edge: number): Size => {
    const short = Math.max(halfToEven(edge / ratio), 1)
    return wide ? { width: edge, height: short } : { width: short, height: edge }
  }
  let low = 1
  let high = long
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (fits(at(middle), tier)) low = middle
    else high = middle
  }
  return at(low)
}

const scratch = scratchDir('picture-budget')

function sceneFile(name: string, display: Size & { scale: number }, window: Frame): string {
  const path = join(scratch, `${name}.json`)
  writeFileSync(path, JSON.stringify({
    displays: [{ index: 0, id: name, originX: 0, originY: 0, width: display.width, height: display.height, scale: display.scale, primary: true }],
    frontmost: { identity: 'com.example.Browser', name: 'Browser', pid: 700, windowId: name, title: 'Chat', bounds: window },
    cursor: { x: 10, y: 10 },
    tree: [{ role: 'AXWindow', title: 'Chat', focused: true, frame: window, children: [{ role: 'AXButton', title: 'Send', frame: { x: window.x + 40, y: window.y + 40, width: 60, height: 24 } }] }],
  }))
  return path
}

let serial = 0

async function capture(scene: string, model: string, input: Record<string, unknown>) {
  process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
  resetDesktopDriverForTest()
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') throw new Error(resolution.note)
  const base = toolContext({ model })
  session.forgetDesktopOwner(ownerOf(base))
  const id = `picture-${++serial}`
  const parent = toolUseTurn(id, 'Computer', input)
  const output = (await ComputerTool.call(input as never, base, allowEverything, parent as never)).data
  const block = ComputerTool.mapToolResultToToolResultBlockParam(output, output.screen?.toolUseId ?? id)
  const pictures = typeof block.content === 'string' ? [] : block.content.flatMap(part => (part.type === 'image' ? [part.source.data] : []))
  const header = pictures[0] === undefined ? null : imageDimensionsFromHeader(Buffer.from(pictures[0], 'base64'))
  if (header === null || output.screen === undefined) throw new Error(`no picture came back: ${output.result}`)
  const context: ToolUseContext = { ...base, messages: [...base.messages, parent, toolResultTurn(block)] }
  return { result: output.result, screen: output.screen, context, driver: resolution.driver, sent: { width: header.width, height: header.height } }
}

const laptop = { width: 1470, height: 956, scale: 2 }
const laptopWindow: Frame = { x: 0, y: 31, width: 1470, height: 925 }
const desk = { width: 1920, height: 1080, scale: 1 }
const deskWindow: Frame = { x: 0, y: 30, width: 1920, height: 960 }
const whole = (display: Size): Frame => ({ x: 0, y: 0, width: display.width, height: display.height })

section('a capture the provider would shrink again is sent at a size the model sees as sent, so a coordinate the model names lands where it points')
{
  const cases: Array<{ name: string; scene: string; tier: Tier; input: Record<string, unknown>; frame: Frame; taken: Size }> = [
    { name: 'a 2x laptop, full:true at scale 1', scene: sceneFile('laptop-later-full', laptop, laptopWindow), tier: LATER, input: { action: 'screenshot', full: true, scale: 1 }, frame: whole(laptop), taken: { width: 2940, height: 1912 } },
    { name: 'a 2x laptop, the front window', scene: sceneFile('laptop-earlier-window', laptop, laptopWindow), tier: EARLIER, input: { action: 'screenshot' }, frame: laptopWindow, taken: { width: 1470, height: 925 } },
    { name: 'a 2x laptop, full:true at scale 1', scene: sceneFile('laptop-earlier-full', laptop, laptopWindow), tier: EARLIER, input: { action: 'screenshot', full: true, scale: 1 }, frame: whole(laptop), taken: { width: 2940, height: 1912 } },
    { name: 'a 2x laptop, full:true at its own default', scene: sceneFile('laptop-earlier-full-default', laptop, laptopWindow), tier: EARLIER, input: { action: 'screenshot', full: true }, frame: whole(laptop), taken: { width: 1470, height: 956 } },
    { name: 'a 1x display of 1920×1080, full:true', scene: sceneFile('desk-earlier-full', desk, deskWindow), tier: EARLIER, input: { action: 'screenshot', full: true }, frame: whole(desk), taken: { width: 1920, height: 1080 } },
    { name: 'a 1x display of 1920×1080, full:true', scene: sceneFile('desk-dated-full', desk, deskWindow), tier: { ...EARLIER, model: 'claude-sonnet-4-20250514', words: 'claude-sonnet-4-20250514, a dated id of a model before 4.7' }, input: { action: 'screenshot', full: true }, frame: whole(desk), taken: { width: 1920, height: 1080 } },
    { name: 'a 1x display of 1920×1080, the front window', scene: sceneFile('desk-earlier-window', desk, deskWindow), tier: EARLIER, input: { action: 'screenshot' }, frame: deskWindow, taken: { width: 1920, height: 960 } },
    { name: 'a 2x laptop, full:true at scale 1', scene: sceneFile('laptop-gateway-full', laptop, laptopWindow), tier: { ...LATER, model: 'us.anthropic.claude-opus-5-v1:0', words: "us.anthropic.claude-opus-5-v1:0, a 4.7-and-later model behind a gateway's prefix" }, input: { action: 'screenshot', full: true, scale: 1 }, frame: whole(laptop), taken: { width: 2940, height: 1912 } },
    ...[
      { name: 'a 1x display of 1280×960, full:true', display: { width: 1280, height: 960, scale: 1 }, window: { x: 0, y: 30, width: 1280, height: 900 }, tier: EARLIER, input: { action: 'screenshot', full: true }, frame: { x: 0, y: 0, width: 1280, height: 960 }, taken: { width: 1280, height: 960 } },
      { name: 'a 2x laptop, a front window of 1400×875 pt', display: laptop, window: { x: 0, y: 31, width: 1400, height: 875 }, tier: EARLIER, input: { action: 'screenshot' }, frame: { x: 0, y: 31, width: 1400, height: 875 }, taken: { width: 1400, height: 875 } },
      { name: 'a 2x laptop, a front window of 1431×859 pt', display: laptop, window: { x: 0, y: 31, width: 1431, height: 859 }, tier: EARLIER, input: { action: 'screenshot' }, frame: { x: 0, y: 31, width: 1431, height: 859 }, taken: { width: 1431, height: 859 } },
      { name: 'a 2x laptop, a front window of 1222×767 pt at scale 1', display: laptop, window: { x: 0, y: 31, width: 1222, height: 767 }, tier: LATER, input: { action: 'screenshot', scale: 1 }, frame: { x: 0, y: 31, width: 1222, height: 767 }, taken: { width: 2444, height: 1534 } },
    ].map((entry, at) => ({ ...entry, scene: sceneFile(`over-the-count-under-its-area-${at}`, entry.display, entry.window) })),
  ]
  for (const entry of cases) {
    const { result, screen, context, driver, sent } = await capture(entry.scene, entry.tier.model, entry.input)
    const seen = providerSees(sent, entry.tier)
    const told = `${entry.name}, ${entry.tier.words}`
    check(`${told}: the picture sent is inside both of the provider's limits, so the model sees it as sent`, fits(sent, entry.tier), `sent ${words(sent)}, the model sees ${words(seen)} — fit a tool result's picture to the tier's patch count as well as its long edge: resolveCaps in src/platform/images/imageResizer.ts, nativePatches in src/models/roads/mediaLimits.ts`)
    check(`${told}: the frame an act maps by is the picture's own size`, screen.imageWidth === sent.width && screen.imageHeight === sent.height, `map ${screen.imageWidth}×${screen.imageHeight}, picture ${sent.width}×${sent.height}`)
    const point = { action: 'click', x: seen.width - 1, y: seen.height - 1, settleMs: 0 }
    const clicked = resultOf(await ComputerTool.call(point as never, context, allowEverything, toolUseTurn(`picture-${++serial}`, 'Computer', point) as never))
    const cursor = await driver.cursor()
    const short = cursor.ok ? { x: entry.frame.x + entry.frame.width - 1 - cursor.value.x, y: entry.frame.y + entry.frame.height - 1 - cursor.value.y } : { x: Number.NaN, y: Number.NaN }
    check(`${told}: a click at the far corner of the picture the model sees lands on the far corner of the capture, not short of it`, clicked.outcome === 'succeeded' && Math.abs(short.x) <= 1 && Math.abs(short.y) <= 1, `lands ${short.x} pt short across and ${short.y} pt short down (sent ${words(sent)}, seen ${words(seen)}): ${clicked.result.split('\n')[0]}`)
    const kept = providerSees(entry.taken, entry.tier)
    check(`${told}: the picture keeps what the provider's own rule would have left of the capture, at least 96 of every 100 of its patches`, patches(sent) >= patches(kept) * 0.96, `sent ${words(sent)}, the provider's rule leaves ${words(kept)} of ${words(entry.taken)}`)
    check(`${told}: the answer gives the picture's size and says it was resized for the model route`, result.includes(`(${sent.width}×${sent.height} px of `) && result.includes('resized for the model route'), result.split('\n').find(line => line.startsWith('screenshot:')) ?? result)
  }
}

section('a capture already inside both limits is sent as it was')
{
  const cases: Array<{ name: string; scene: string; tier: Tier; input: Record<string, unknown>; size: Size }> = [
    { name: 'a 2x laptop, the front window', scene: sceneFile('laptop-later-window', laptop, laptopWindow), tier: LATER, input: { action: 'screenshot' }, size: { width: 1470, height: 925 } },
    { name: 'a 1x display of 1920×1080, full:true', scene: sceneFile('desk-later-full', desk, deskWindow), tier: LATER, input: { action: 'screenshot', full: true }, size: { width: 1920, height: 1080 } },
    { name: 'a 2x display of 1920×1080 pt, full:true at scale 1', scene: sceneFile('four-k-later-full', { width: 1920, height: 1080, scale: 2 }, deskWindow), tier: LATER, input: { action: 'screenshot', full: true, scale: 1 }, size: { width: 2576, height: 1449 } },
  ]
  for (const entry of cases) {
    const { sent } = await capture(entry.scene, entry.tier.model, entry.input)
    check(`${entry.name}, ${entry.tier.words}: ${entry.size.width}×${entry.size.height}, as on 1.1.1`, sent.width === entry.size.width && sent.height === entry.size.height && fits(sent, entry.tier), words(sent))
  }
}

section('a whole display or the front window is captured at one pixel a point unless a scale is given')
{
  const half = 'at scale 0.5 · scale 1.000 px/pt (native fraction 0.5)'
  const one = 'at scale 1 · scale 1.000 px/pt (native fraction 1)'
  const oneAndAHalf = { width: 1280, height: 720, scale: 1.5 }
  const cases: Array<{ name: string; scene: string; input: Record<string, unknown>; size: Size; says: string; model?: string }> = [
    { name: 'a 2x laptop, full:true', scene: sceneFile('laptop-whole', laptop, laptopWindow), input: { action: 'screenshot', full: true }, size: { width: 1470, height: 956 }, says: half },
    { name: 'a 2x laptop, display:0', scene: sceneFile('laptop-named', laptop, laptopWindow), input: { action: 'screenshot', display: 0 }, size: { width: 1470, height: 956 }, says: half },
    { name: 'a display of 1280×720 pt at 150%, full:true', scene: sceneFile('one-and-a-half', oneAndAHalf, { x: 0, y: 30, width: 1280, height: 660 }), input: { action: 'screenshot', full: true }, size: { width: 1280, height: 720 }, says: 'at scale 0.6667 · scale 1.000 px/pt (native fraction 0.6667)' },
    { name: 'a 1x display of 1920×1080, full:true', scene: sceneFile('desk-whole', desk, deskWindow), input: { action: 'screenshot', full: true }, size: { width: 1920, height: 1080 }, says: one },
    { name: 'a 2x laptop, full:true at scale 1', scene: sceneFile('laptop-every-pixel', laptop, laptopWindow), input: { action: 'screenshot', full: true, scale: 1 }, size: { width: 2377, height: 1546 }, says: 'at scale 1 · scale 1.617 px/pt (native fraction 1; resized for the model route)' },
    { name: 'a 2x laptop, the front window', scene: sceneFile('laptop-window', laptop, laptopWindow), input: { action: 'screenshot' }, size: { width: 1470, height: 925 }, says: half },
    { name: 'a 1x display of 1920×1080, the front window', scene: sceneFile('desk-window', desk, deskWindow), input: { action: 'screenshot' }, size: { width: 1920, height: 960 }, says: one },
    { name: 'a 1x display of 1920×1080, the front window, a Gemini model', scene: sceneFile('desk-window-gemini', desk, deskWindow), input: { action: 'screenshot' }, size: { width: 1920, height: 960 }, says: one, model: 'gemini-4-carbon-high' },
    { name: 'a 1x display of 1920×1080, the front window, a model before 4.7', scene: sceneFile('desk-window-earlier', desk, deskWindow), input: { action: 'screenshot' }, size: { width: 1568, height: 784 }, says: 'at scale 1 · scale 0.817 px/pt (native fraction 1; resized for the model route)', model: EARLIER.model },
    { name: 'a display of 1280×720 pt at 150%, the front window', scene: sceneFile('one-and-a-half-window', oneAndAHalf, { x: 0, y: 30, width: 1280, height: 660 }), input: { action: 'screenshot' }, size: { width: 1280, height: 660 }, says: 'at scale 0.6667 · scale 1.000 px/pt (native fraction 0.6667)' },
    { name: 'a 1x display of 1920×1080, the front window at scale 0.5', scene: sceneFile('desk-window-half', desk, deskWindow), input: { action: 'screenshot', scale: 0.5 }, size: { width: 960, height: 480 }, says: 'at scale 0.5 · scale 0.500 px/pt (native fraction 0.5)' },
  ]
  for (const entry of cases) {
    const { result, screen, context, driver, sent } = await capture(entry.scene, entry.model ?? LATER.model, entry.input)
    const line = result.split('\n').find(row => row.startsWith('screenshot:')) ?? result
    check(`${entry.name}: the picture is ${entry.size.width}×${entry.size.height} and its line says ${entry.says}`, sent.width === entry.size.width && sent.height === entry.size.height && line.includes(entry.says), `${words(sent)} · ${line} — the default factor of a capture is chosen in takeScreenshot in src/tools/computer/call/shot.ts`)
    const point = { action: 'click', x: sent.width - 1, y: sent.height - 1, settleMs: 0 }
    const clicked = resultOf(await ComputerTool.call(point as never, context, allowEverything, toolUseTurn(`picture-${++serial}`, 'Computer', point) as never))
    const cursor = await driver.cursor()
    const corner = { x: screen.originX + screen.pointWidth - 1, y: screen.originY + screen.pointHeight - 1 }
    check(`${entry.name}: a click at the picture's far corner lands on the far corner of what was captured`, clicked.outcome === 'succeeded' && cursor.ok && Math.abs(corner.x - cursor.value.x) <= 1 && Math.abs(corner.y - cursor.value.y) <= 1, `${cursor.ok ? `${cursor.value.x}, ${cursor.value.y}` : 'no cursor'} where (${corner.x}, ${corner.y}) pt is the corner: ${clicked.result.split('\n')[0]}`)
  }
  const whole = await capture(sceneFile('laptop-then-region', laptop, laptopWindow), LATER.model, { action: 'screenshot', full: true })
  const part = { action: 'screenshot', region: { x: 100, y: 80, width: 120, height: 60 } }
  const cropped = resultOf(await ComputerTool.call(part as never, whole.context, allowEverything, toolUseTurn(`picture-${++serial}`, 'Computer', part) as never))
  check('a region of that picture is still taken at every pixel: 240×120 px of the 120×60 pt it names', cropped.outcome === 'succeeded' && cropped.result.includes('(240×120 px of 120×60 pt) at scale 1 · scale 2.000 px/pt (native fraction 1)'), cropped.result)
}

finish('prove-computer-picture-budget')
