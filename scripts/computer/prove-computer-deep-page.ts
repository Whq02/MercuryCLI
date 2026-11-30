#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'
import type { DesktopTree } from '../../src/integrations/desktop/driver.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')

type Frame = { x: number; y: number; width: number; height: number }
type Node = { role: string; title?: string; value?: string; frame?: Frame; focused?: boolean; children?: Node[] }

const scratch = scratchDir('deep-page')
const bounds: Frame = { x: 0, y: 0, width: 1200, height: 800 }
const WALK_CAP = 2000
const WALK_DEPTH = 128
const REACH_CAP = 12000
const FORM_DEPTH = 40
const NOTES = 24

const wrapped = (node: Node, levels: number): Node => (levels === 0 ? node : { role: 'AXGroup', frame: node.frame, children: [wrapped(node, levels - 1)] })
const at = (depth: number, node: Node): Node => wrapped(node, depth - FORM_DEPTH - 1)

function campaign(more: Node[] = []): Node[] {
  const form: Node = { role: 'AXGroup', frame: { x: 280, y: 120, width: 900, height: 660 }, children: [
    at(41, { role: 'AXPopUpButton', title: 'Bidding strategy', value: 'Maximize clicks', frame: { x: 300, y: 140, width: 240, height: 28 } }),
    at(50, { role: 'AXTextField', title: 'Campaign name', frame: { x: 300, y: 200, width: 400, height: 28 } }),
    at(50, { role: 'AXCheckBox', title: 'Include Search partners', value: '1', frame: { x: 300, y: 260, width: 24, height: 24 } }),
    at(50, { role: 'AXButton', title: 'Continue', frame: { x: 300, y: 320, width: 120, height: 32 } }),
    at(80, { role: 'AXTextField', title: 'Daily budget', value: '25.00', frame: { x: 300, y: 380, width: 200, height: 28 } }),
    at(80, { role: 'AXCheckBox', title: 'Enhanced conversions', frame: { x: 300, y: 440, width: 24, height: 24 } }),
    at(80, { role: 'AXButton', title: 'Save draft', frame: { x: 300, y: 500, width: 120, height: 32 } }),
    ...Array.from({ length: NOTES }, (_, index) => at(60, { role: 'AXStaticText', value: `Location option ${index}`, frame: { x: 740 + (index % 4) * 110, y: 140 + Math.floor(index / 4) * 60, width: 100, height: 20 } })),
    ...more,
  ] }
  return [{ role: 'AXWindow', title: 'New campaign - Browser', focused: true, frame: bounds, children: [
    { role: 'AXToolbar', frame: { x: 0, y: 40, width: 1200, height: 40 }, children: [
      { role: 'AXTextField', title: 'Address and search bar', value: 'ads.example/campaigns/new', frame: { x: 130, y: 46, width: 800, height: 28 } },
    ] },
    wrapped({ role: 'AXWebArea', title: 'New campaign', frame: { x: 0, y: 80, width: 1200, height: 720 }, children: [
      { role: 'AXLink', title: 'Overview', frame: { x: 40, y: 140, width: 120, height: 24 } },
      wrapped(form, FORM_DEPTH - 6),
    ] }, 3),
  ] }]
}

let serial = 0
async function stage(name: string, tree: Node[]) {
  const path = join(scratch, `${name}.json`)
  writeFileSync(path, JSON.stringify({
    displays: [{ index: 0, id: 'proof', originX: 0, originY: 0, width: 1200, height: 800, scale: 1, primary: true }],
    frontmost: { identity: 'com.example.Browser', name: 'Browser', pid: 700, windowId: name, title: 'New campaign - Browser', bounds },
    cursor: { x: 10, y: 10 },
    tree,
  }))
  const context = toolContext()
  session.forgetDesktopOwner(ownerOf(context))
  process.env.MERCURY_DESKTOP_FAKE_SCENE = path
  resetDesktopDriverForTest()
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') throw new Error(resolution.note)
  const driver = resolution.driver
  const walks: Array<{ count: number; depth: number; elements: number; truncated: boolean }> = []
  const trees: DesktopTree[] = []
  const clicks: Array<{ x: number; y: number }> = []
  const whole = driver.accessibilityTree.bind(driver)
  driver.accessibilityTree = async (app, limits, signal) => {
    const answer = await whole(app, limits, signal)
    if (answer.ok) {
      walks.push({ count: limits.count, depth: limits.depth, elements: answer.value.elements.length, truncated: answer.value.truncated })
      trees.push(answer.value)
    }
    return answer
  }
  const press = driver.click.bind(driver)
  driver.click = async (point, button, count, signal) => {
    clicks.push({ x: point.x, y: point.y })
    return press(point, button, count, signal)
  }
  const call = async (input: Record<string, unknown>) => resultOf(await ComputerTool.call(input as never, context, allowEverything, toolUseTurn(`deep-page-${++serial}`, 'Computer', input) as never))
  return { call, walks, trees, clicks, driver, whole }
}

const rowsOf = (listing: string): string[] => listing.split('\n').filter(line => /^\s*\[\d+\]/.test(line)).map(line => line.replace(/^\s*\[\d+\] /, ''))
const cutOf = (text: string): string => (text.split('\n').find(line => line.startsWith('truncated:')) ?? 'no truncated line').replace(/, \d+ ms/, ', N ms')
const atCaps = (walks: Array<{ count: number }>) => walks.filter(walk => walk.count >= WALK_CAP)
const json = (value: unknown): string => JSON.stringify(value)

const CONTROLS = [
  'AXTextField "Address and search bar" "ads.example/campaigns/new"',
  'AXPopUpButton "Bidding strategy" "Maximize clicks"',
  'AXTextField "Campaign name" ""',
  'AXCheckBox "Include Search partners" "1"',
  'AXTextField "Daily budget" "25.00"',
  'AXCheckBox "Enhanced conversions" ""',
]
const NAMED = ['"Bidding strategy"', '"Campaign name"', '"Include Search partners"', '"Continue"', '"Daily budget"', '"Enhanced conversions"', '"Save draft"', '"Location option 23"']
const WHOLE = { count: WALK_CAP, depth: WALK_DEPTH, elements: 675, truncated: false }

section('a campaign form whose controls sit 41, 50 and 80 levels down, 675 elements in all: the reads list them, and nothing is cut at depth 32')
{
  const page = await stage('campaign', campaign())
  const fields = await page.call({ action: 'fields' })
  check('the scene is the one meant: the walk was asked for depth 128 and 2000 elements and read all 675, none cut', json(page.walks) === json([WHOLE]), json(page.walks))
  check('fields lists the menu at depth 41, the text input and checkbox at depth 50 and the text input and checkbox at depth 80, each with its value, and names no cut', fields.outcome === 'succeeded' && json(rowsOf(fields.result)) === json(CONTROLS) && fields.result.includes('fields: Browser — 6 controls') && cutOf(fields.result) === 'no truncated line', fields.result)
  const buttons = await page.call({ action: 'find', target: { role: 'AXButton' } })
  check('find by role lists the buttons at depth 50 and 80, and names no cut', buttons.outcome === 'succeeded' && json(rowsOf(buttons.result)) === json(['AXButton "Continue"', 'AXButton "Save draft"']) && cutOf(buttons.result) === 'no truncated line', buttons.result)
  const budget = await page.call({ action: 'find', target: { text: 'budget' } })
  check('find by text answers the input at depth 80', budget.outcome === 'succeeded' && json(rowsOf(budget.result)) === json(['AXTextField "Daily budget" "25.00"']) && cutOf(budget.result) === 'no truncated line', budget.result)
  const deepest = await page.call({ action: 'tree', depth: 128 })
  check('tree at depth 128 lists every control and line of text of the form, with no cut and no clamp', deepest.outcome === 'succeeded' && NAMED.every(name => deepest.result.includes(name)) && rowsOf(deepest.result).length === 36 && cutOf(deepest.result) === 'no truncated line' && !deepest.result.includes('clamped:'), deepest.result)
  const plain = await page.call({ action: 'tree' })
  check('tree with no depth given lists the same 36 rows: its default of 12 counts the levels it keeps, and an empty wrapper is not one', plain.outcome === 'succeeded' && json(rowsOf(plain.result)) === json(rowsOf(deepest.result)) && cutOf(plain.result) === 'no truncated line', plain.result)
  const waited = await page.call({ action: 'wait', until: { role: 'AXButton', name: 'Save draft' }, durationMs: 300, capture: false })
  check('wait until the button at depth 80 is found is met', waited.outcome === 'succeeded' && waited.result.includes('wait found AXButton "Save draft" · met after '), waited.result)
  const read = await page.call({ action: 'read', target: { role: 'AXTextField', name: 'Daily budget' } })
  check('read by name answers the value of the input at depth 80', read.outcome === 'succeeded' && read.result.includes('read "Daily budget": "25.00"'), read.result)
  let from = page.walks.length
  const clicked = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Continue' }, capture: false })
  check('a click by name on the button at depth 50 is done on the one walk at the caps: no further walk is asked for', clicked.outcome === 'succeeded' && json(page.clicks) === json([{ x: 360, y: 336 }]) && json(atCaps(page.walks.slice(from))) === json([WHOLE]), `${clicked.result} ${json(page.clicks)} ${json(page.walks.slice(from))}`)
  const verified = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Continue' }, verify: true, capture: false })
  check('verify on that click compares two whole reads of the window, the one after as deep as the one before', verified.outcome === 'succeeded' && verified.result.includes('no observed change in the tree') && !verified.result.includes('verification unknown'), verified.result)
  from = page.walks.length
  const filled = await page.call({ action: 'fill', target: { role: 'AXTextField', name: 'Campaign name' }, text: 'Winter sale', capture: false })
  check('a fill by name on the input at depth 50 sets its value by the value road, which a whole first walk leaves open: it rests on a pack whose own lookup reads to depth 128 too, and the field is not clicked', filled.outcome === 'succeeded' && filled.result.startsWith('fill AXTextField "Campaign name" ← 11 chars → value "Winter sale"') && page.clicks.length === 2 && json(atCaps(page.walks.slice(from))) === json([WHOLE]), `${filled.result} ${json(page.clicks)} ${json(page.walks.slice(from))}`)
}

section('a form that goes on past depth 128: the reads list what the walk reached and say the walk stopped at depth 128')
{
  const TAIL = ' — act on a row shown here by its ref, or use a screenshot for the rest'
  const BOUND = 'depth 128, the deepest a walk reads, unlisted levels included · walk: 851 elements, depth 128, N ms'
  const page = await stage('campaign-past-128', campaign([
    at(140, { role: 'AXTextField', title: 'Tracking template', frame: { x: 300, y: 560, width: 400, height: 28 } }),
    at(140, { role: 'AXButton', title: 'Advanced options', frame: { x: 300, y: 620, width: 160, height: 32 } }),
  ]))
  const deepest = await page.call({ action: 'tree', depth: 128 })
  check('the scene is the one meant: the walk at depth 128 read 851 elements and came back cut by depth, not by its 2000 elements', json(page.walks) === json([{ count: WALK_CAP, depth: WALK_DEPTH, elements: 851, truncated: true }]), json(page.walks))
  check('tree at depth 128 lists the controls at depth 41, 50 and 80, not the two at depth 140, and names depth 128 with the walk\'s numbers', deepest.outcome === 'succeeded' && NAMED.every(name => deepest.result.includes(name)) && !deepest.result.includes('Tracking template') && !deepest.result.includes('Advanced options') && cutOf(deepest.result) === `truncated: the tree goes on past ${BOUND}${TAIL}`, deepest.result)
  const fields = await page.call({ action: 'fields' })
  check('fields lists the same six controls, not the input at depth 140, and says more controls lie past depth 128', fields.outcome === 'succeeded' && json(rowsOf(fields.result)) === json(CONTROLS) && cutOf(fields.result) === `truncated: more controls past ${BOUND}${TAIL}`, fields.result)
  const buttons = await page.call({ action: 'find', target: { role: 'AXButton' } })
  check('find lists the two buttons the walk reached, not the one at depth 140, and names depth 128', buttons.outcome === 'succeeded' && json(rowsOf(buttons.result)) === json(['AXButton "Continue"', 'AXButton "Save draft"']) && cutOf(buttons.result) === `truncated: the tree goes on past ${BOUND}${TAIL}`, buttons.result)
  const from = page.walks.length
  const named = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Advanced options' }, capture: false })
  check('a click by the name of the button at depth 140 is refused with that bound and nothing is clicked: the further walk reads to depth 128 as well and came back cut too', named.outcome === 'failed' && page.clicks.length === 0 && named.result.replace(/, \d+ ms/, ', N ms').startsWith(`click refused: AXButton "Advanced options": 0 matches in the part walked (the tree goes on past ${BOUND}) — nearest 3 by text\n`) && json(atCaps(page.walks.slice(from))) === json([{ count: WALK_CAP, depth: WALK_DEPTH, elements: 851, truncated: true }, { count: REACH_CAP, depth: WALK_DEPTH, elements: 851, truncated: true }]), `${named.result} ${json(page.clicks)} ${json(page.walks.slice(from))}`)
}

section('a window no deeper than 32 levels is walked as it always was')
{
  const page = await stage('shallow', [{ role: 'AXWindow', title: 'New campaign - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Reload', frame: { x: 90, y: 46, width: 28, height: 28 } },
    wrapped({ role: 'AXButton', title: 'Continue', frame: { x: 300, y: 320, width: 120, height: 32 } }, 30),
  ] }])
  const listing = await page.call({ action: 'tree' })
  const front = await page.driver.frontmostApplication()
  if (!front.ok) throw new Error(front.error.note)
  const before = await page.whole(front.value, { depth: 32, count: WALK_CAP, scope: 'window' }, new AbortController().signal)
  if (!before.ok) throw new Error(before.error.note)
  check('the walk at depth 128 answers the same 34 elements, in the same order, as a walk of that window at depth 32, and neither is cut', listing.outcome === 'succeeded' && before.value.elements.length === 34 && before.value.truncated === false && page.trees.at(-1)?.truncated === false && json(page.trees.at(-1)?.elements) === json(before.value.elements) && rowsOf(listing.result).some(row => row === 'AXButton "Continue"') && cutOf(listing.result) === 'no truncated line', `${json(page.walks)} ${listing.result}`)
}

section('controls under 50 named groups, each a level the outline keeps: find reaches them with no depth given, and tree keeps its 12 levels')
{
  const KEPT_CUT = ' — narrow with root or find, raise limit or depth to read more, or act on what is shown'
  const stepped = (inner: Node[], step: number): Node => ({ role: 'AXGroup (AXApplicationGroup)', title: `Step ${step}`, frame: { x: 280, y: 120, width: 900, height: 660 }, children: step === 50 ? inner : [stepped(inner, step + 1)] })
  const page = await stage('named-groups', [{ role: 'AXWindow', title: 'New campaign - Browser', focused: true, frame: bounds, children: [
    { role: 'AXWebArea', title: 'New campaign', frame: { x: 0, y: 80, width: 1200, height: 720 }, children: [stepped([
      { role: 'AXTextField', title: 'Deep input', frame: { x: 300, y: 200, width: 400, height: 28 } },
      { role: 'AXCheckBox', title: 'Deep checkbox', frame: { x: 300, y: 260, width: 24, height: 24 } },
      { role: 'AXButton', title: 'Deep button', frame: { x: 300, y: 320, width: 120, height: 32 } },
    ], 1)] },
  ] }])
  const found = await page.call({ action: 'find', name: 'Deep button' })
  check('the scene is the one meant: the walk read the 56 elements whole, the button at depth 53 with every level above it named', json(page.walks) === json([{ count: WALK_CAP, depth: WALK_DEPTH, elements: 56, truncated: false }]) && page.trees.at(-1)?.elements.at(-1)?.depth === 53, json(page.walks))
  check('find by a name alone, with no depth given, answers the button and names no cut', found.outcome === 'succeeded' && json(rowsOf(found.result)) === json(['AXButton "Deep button"']) && found.result.includes('tree: Browser — 1 element to depth 53') && cutOf(found.result) === 'no truncated line', found.result)
  const two = await page.call({ action: 'find', target: { text: 'Deep' }, limit: 2 })
  check('find with a limit of 2 and no depth lists the first two of its three matches and says the limit cut it, at depth 128', two.outcome === 'succeeded' && json(rowsOf(two.result)) === json(['AXTextField "Deep input"', 'AXCheckBox "Deep checkbox"']) && cutOf(two.result) === `truncated: the tree goes on past the limit of 2 elements or depth 128${KEPT_CUT}`, two.result)
  const twelve = await page.call({ action: 'find', name: 'Deep button', depth: 12 })
  check('find with a depth of 12 given keeps to it: no row, and the cut names that depth', twelve.outcome === 'succeeded' && rowsOf(twelve.result).length === 0 && cutOf(twelve.result) === `truncated: the tree goes on past the limit of 400 elements or depth 12${KEPT_CUT}`, twelve.result)
  const fields = await page.call({ action: 'fields' })
  check('fields lists the input and the checkbox, as it did', fields.outcome === 'succeeded' && json(rowsOf(fields.result)) === json(['AXTextField "Deep input" ""', 'AXCheckBox "Deep checkbox" ""']) && cutOf(fields.result) === 'no truncated line', fields.result)
  const plain = await page.call({ action: 'tree' })
  check('tree with no depth given keeps its 12 levels: 13 rows, none of the three controls, and the cut names depth 12', plain.outcome === 'succeeded' && rowsOf(plain.result).length === 13 && !plain.result.includes('"Deep ') && cutOf(plain.result) === `truncated: the tree goes on past the limit of 400 elements or depth 12${KEPT_CUT}`, plain.result)
  const deepest = await page.call({ action: 'tree', depth: 128 })
  check('tree at depth 128 lists all 56 rows, the three controls among them, and names no cut', deepest.outcome === 'succeeded' && rowsOf(deepest.result).length === 56 && ['"Deep input"', '"Deep checkbox"', '"Deep button"'].every(name => deepest.result.includes(name)) && cutOf(deepest.result) === 'no truncated line', deepest.result)
}

finish('prove-computer-deep-page')
