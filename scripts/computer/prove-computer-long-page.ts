#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'
import type { CanUseToolFn } from '../../src/tools/kit/tool.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const { desktopAbortedAnswer } = await import('../../src/integrations/desktop/driver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
const { addTreeRef } = await import('../../src/tools/computer/screenMap.ts')
const { heldTargetWords } = await import('../../src/tools/computer/call/words.ts')

type Frame = { x: number; y: number; width: number; height: number }
type Node = { role: string; title?: string; value?: string; frame?: Frame; focused?: boolean; children?: Node[] }

const scratch = scratchDir('long-page')
const bounds: Frame = { x: 0, y: 0, width: 1200, height: 800 }
const POSTS = 100
const VAST_POSTS = 450
const WALK_CAP = 2000
const WALK_DEPTH = 128
const REACH_CAP = 12000
const REACH_DEPTH = 128

const wrapped = (node: Node, levels: number): Node => (levels === 0 ? node : { role: 'AXGroup', frame: node.frame, children: [wrapped(node, levels - 1)] })
const filler = (frame: Frame, count: number): Node[] => Array.from({ length: count }, () => ({ role: 'AXGroup', frame }))

function post(index: number): Node {
  const y = 140 + index * 90
  const frame = { x: 300, y, width: 600, height: 86 }
  return wrapped({ role: 'AXGroup (AXArticle)', frame, children: [
    { role: 'AXLink', title: `Author ${index}`, frame: { x: 310, y: y + 4, width: 120, height: 18 } },
    wrapped({ role: 'AXStaticText', value: `Post ${index} tells its news`, frame: { x: 310, y: y + 26, width: 560, height: 36 } }, 6),
    wrapped({ role: 'AXButton', title: `Like post ${index}`, frame: { x: 310, y: y + 64, width: 60, height: 18 } }, 6),
    ...filler(frame, 11),
  ] }, 3)
}

function browserWindow(page: Node[]): Node[] {
  return [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXGroup', frame: { x: 0, y: 0, width: 1200, height: 40 }, children: [
      { role: 'AXRadioButton (AXTabButton)', title: 'Feed', frame: { x: 80, y: 6, width: 200, height: 28 } },
      { role: 'AXRadioButton (AXTabButton)', title: 'Inbox - your sign-in code is 000000', frame: { x: 290, y: 6, width: 200, height: 28 } },
    ] },
    { role: 'AXToolbar', frame: { x: 0, y: 40, width: 1200, height: 40 }, children: [
      { role: 'AXButton', title: 'Reload', frame: { x: 90, y: 46, width: 28, height: 28 } },
      { role: 'AXTextField', title: 'Address and search bar', value: 'feed.example/home', frame: { x: 130, y: 46, width: 800, height: 28 } },
    ] },
    wrapped({ role: 'AXWebArea', title: 'Feed', frame: { x: 0, y: 80, width: 1200, height: 720 }, children: page }, 3),
    { role: 'AXButton', title: 'Sign-in codes', frame: { x: 1100, y: 46, width: 80, height: 28 } },
  ] }]
}

const feedOf = (posts: number): Node[] => [
  { role: 'AXLink', title: 'Home', frame: { x: 40, y: 140, width: 120, height: 24 } },
  { role: 'AXLink', title: 'Explore', frame: { x: 40, y: 180, width: 120, height: 24 } },
  ...Array.from({ length: posts }, (_, index) => post(index)),
  { role: 'AXLink', title: 'Release day draws a crowd', frame: { x: 950, y: 200, width: 220, height: 24 } },
]
const feed = feedOf(POSTS)
const vast = feedOf(VAST_POSTS)

function sceneFile(name: string, tree: Node[], windowId = 'feed'): string {
  const path = join(scratch, `${name}.json`)
  writeFileSync(path, JSON.stringify({
    displays: [{ index: 0, id: 'proof', originX: 0, originY: 0, width: 1200, height: 800, scale: 1, primary: true }],
    frontmost: { identity: 'com.example.Browser', name: 'Browser', pid: 700, windowId, title: 'Feed - Browser', bounds },
    cursor: { x: 10, y: 10 },
    tree,
  }))
  return path
}

let serial = 0
async function stage(scene: string) {
  const context = toolContext()
  session.forgetDesktopOwner(ownerOf(context))
  const walks: Array<{ count: number; depth: number; elements: number; truncated: boolean }> = []
  const clicks: Array<{ x: number; y: number }> = []
  const drags: Array<{ from: { x: number; y: number }; to: { x: number; y: number } }> = []
  const show = (file: string): void => {
    process.env.MERCURY_DESKTOP_FAKE_SCENE = file
    resetDesktopDriverForTest()
    const resolution = resolveDesktopDriver()
    if (resolution.state !== 'ok') throw new Error(resolution.note)
    const whole = resolution.driver.accessibilityTree.bind(resolution.driver)
    resolution.driver.accessibilityTree = async (app, limits, signal) => {
      const tree = await whole(app, limits, signal)
      if (tree.ok) walks.push({ count: limits.count, depth: limits.depth, elements: tree.value.elements.length, truncated: tree.value.truncated })
      return tree
    }
    const press = resolution.driver.click.bind(resolution.driver)
    resolution.driver.click = async (point, button, count, signal) => {
      clicks.push({ x: point.x, y: point.y })
      return press(point, button, count, signal)
    }
    const pull = resolution.driver.drag.bind(resolution.driver)
    resolution.driver.drag = async (from, to, button, signal) => {
      drags.push({ from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } })
      return pull(from, to, button, signal)
    }
  }
  show(scene)
  const call = async (input: Record<string, unknown>, consent: CanUseToolFn = allowEverything) => resultOf(await ComputerTool.call(input as never, context, consent, toolUseTurn(`long-page-${++serial}`, 'Computer', input) as never))
  return { call, walks, clicks, drags, show, owner: ownerOf(context), abort: () => context.abortController.abort() }
}

const refOf = (listing: string, words: string): number => Number(/\[(\d+)\]/.exec(listing.split('\n').find(line => line.includes(words)) ?? '')?.[1])
const rowsOf = (listing: string): string[] => listing.split('\n').filter(line => /^\s*\[\d+\]/.test(line))

section('a browser window on a long feed: the walk reads its 2000 elements and stops, and the listing shows the rows in view')
const long = await stage(sceneFile('feed', browserWindow(feed)))
const tree = await long.call({ action: 'tree', depth: 32, limit: 500 })
const listed = rowsOf(tree.result)
check('the scene is the one meant: the walk was asked for its caps, came back cut at 2000 elements, and far fewer rows than the limit of 500 are listed', tree.outcome === 'succeeded' && long.walks.at(-1)?.count === WALK_CAP && long.walks.at(-1)?.elements === WALK_CAP && long.walks.at(-1)?.truncated === true && listed.length > 20 && listed.length < 100 && tree.result.includes('truncated:'), JSON.stringify([long.walks.at(-1), listed.length, tree.result.slice(0, 200)]))

section('a ref names one element: an act by ref is not refused because the tree was cut')
{
  const ref = refOf(tree.result, '"Like post 3"')
  const clicked = await long.call({ action: 'click', ref, capture: false })
  check('click by the ref of a row the tree listed lands on that row', Number.isInteger(ref) && clicked.outcome === 'succeeded' && clicked.result.includes('(340, 483) pt') && !clicked.result.includes('truncated'), `ref ${ref}: ${clicked.result}`)
  const again = await long.call({ action: 'tree', depth: 32, limit: 500 })
  const under = await long.call({ action: 'tree', root: refOf(again.result, 'AXWebArea "Feed"'), depth: 32, limit: 500 })
  check('tree under a root given by ref lists that part, and only that part', under.outcome === 'succeeded' && rowsOf(under.result).some(row => row.includes('"Like post 3"')) && !rowsOf(under.result).some(row => row.includes('"Reload"')), under.result.slice(0, 300))
  const found = await long.call({ action: 'find', root: refOf(under.result, 'AXWebArea "Feed"'), target: { role: 'AXButton' }, limit: 500 })
  check('find under a root given by ref answers the matches of that part', found.outcome === 'succeeded' && rowsOf(found.result).some(row => row.includes('"Like post 0"')) && !rowsOf(found.result).some(row => row.includes('"Reload"')), found.result.slice(0, 300))
  const stale = await long.call({ action: 'click', ref: 9999, capture: false })
  check('a ref the latest tree never gave is still refused, by its own sentence', stale.outcome === 'failed' && stale.result.includes('ref:9999: no element of the latest tree matches it now'), stale.result)
  const kept = await long.call({ action: 'tree', root: refOf(again.result, 'AXWebArea "Feed"') })
  check('a root ref an earlier listing gave still roots the tree at its own element while the page reads as it did', kept.outcome === 'succeeded' && /\[\d+\] AXWebArea "Feed"/.test(kept.result) && rowsOf(kept.result).some(row => row.includes('"Like post 3"')) && !rowsOf(kept.result).some(row => row.includes('"Reload"')), kept.result.slice(0, 300))
  const gone = await long.call({ action: 'tree', root: 9999 })
  check('a root ref no listing gave keeps its sentence, word for word', gone.outcome === 'failed' && gone.result === 'tree refused: ref:9999: 0 matches in a truncated tree — read tree or take a screenshot', gone.result)
}

section('a walk that stopped at its own bound says which bound, in the walk\'s numbers, and advises only what can work')
{
  const TAIL = ' — act on a row shown here by its ref, or use a screenshot for the rest'
  const COUNT = 'truncated: the tree goes on past the 2000 elements a walk reads at most, unlisted ones included · walk: 2000 elements, depth 16, N ms' + TAIL
  const DEPTH = 'truncated: the tree goes on past depth 128, the deepest a walk reads, unlisted levels included · walk: 130 elements, depth 128, N ms' + TAIL
  const last = (text: string): string => (text.split('\n').find(line => line.startsWith('truncated:')) ?? 'no truncated line').replace(/, \d+ ms/, ', N ms')
  check('the tree read at limit 500 and depth 32 names the 2000 elements the walk read, not the 500 it was asked to list, with the walk\'s three numbers', last(tree.result) === COUNT && /walk: 2000 elements, depth 16, \d+ ms/.test(tree.result), last(tree.result))
  const other = await long.call({ action: 'tree', limit: 400 })
  check('at limit 400 the sentence is the same: the number asked for was never the bound', last(other.result) === COUNT, last(other.result))
  const found = await long.call({ action: 'find', target: { role: 'AXLink' } })
  check('a find on that page says the same of its own listing', found.outcome === 'succeeded' && last(found.result) === COUNT, last(found.result))
  const fields = await long.call({ action: 'fields' })
  check('a fields read says the same with its own opening', last(fields.result) === COUNT.replace('the tree goes on past', 'more controls past'), last(fields.result))
  const deep = await stage(sceneFile('deep', [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Reload', frame: { x: 90, y: 46, width: 28, height: 28 } },
    wrapped({ role: 'AXButton', title: 'Far down', frame: { x: 300, y: 300, width: 80, height: 20 } }, 140),
  ] }]))
  const sunk = await deep.call({ action: 'tree' })
  check('a walk that met an element at depth 128 with more under it names the depth, and the row beneath is not listed', sunk.outcome === 'succeeded' && deep.walks.at(-1)!.elements < WALK_CAP && last(sunk.result) === DEPTH && !sunk.result.includes('Far down'), `${JSON.stringify(deep.walks.at(-1))} ${last(sunk.result)}`)
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') throw new Error(resolution.note)
  const read = resolution.driver.accessibilityTree.bind(resolution.driver)
  const front = resolution.driver.frontmostApplication.bind(resolution.driver)
  let walked = false
  resolution.driver.accessibilityTree = async (app, limits, signal) => {
    const answer = await read(app, limits, signal)
    walked = true
    return answer
  }
  resolution.driver.frontmostApplication = async () => {
    if (walked) await new Promise(resolve => setTimeout(resolve, 400))
    return front()
  }
  const lagged = await deep.call({ action: 'tree' })
  resolution.driver.frontmostApplication = front
  check('the milliseconds are the walk\'s own: a slow answer to which window is in front, asked after the walk, is not counted in them', Number(/walk: 130 elements, depth 128, (\d+) ms/.exec(lagged.result)?.[1]) < 200, lagged.result.split('\n').find(line => line.startsWith('truncated:')) ?? lagged.result)
  resolution.driver.accessibilityTree = async (app, limits, signal) => {
    const answer = await read(app, limits, signal)
    return answer.ok ? { ok: true, value: { ...answer.value, truncated: true, reason: 'the walk stopped after 6000 ms' } } : answer
  }
  const slow = await deep.call({ action: 'tree' })
  check('a walk that ran out of time keeps its reason, gains its numbers and loses the advice to raise a limit', last(slow.result) === 'truncated: the tree goes on past the walk stopped after 6000 ms · walk: 130 elements, depth 128, N ms' + TAIL, last(slow.result))
  const whole = await stage(sceneFile('short', browserWindow(feed.slice(0, 12))))
  const cut = await whole.call({ action: 'tree', limit: 5 })
  const raised = await whole.call({ action: 'tree', limit: 500 })
  check('a listing cut by the limit asked for keeps its sentence byte for byte, and there the advice works: the same read at a higher limit is whole', whole.walks.at(-1)?.truncated === false && last(cut.result) === 'truncated: the tree goes on past the limit of 5 elements or depth 12 — narrow with root or find, raise limit or depth to read more, or act on what is shown' && !raised.result.includes('truncated:'), `${last(cut.result)} | ${last(raised.result)}`)
}

const CUT = '(the tree goes on past the 2000 elements a walk reads at most, unlisted ones included · walk: 2000 elements, depth 16, N ms)'
const timed = (text: string): string => text.replace(/, \d+ ms/, ', N ms')
const further = (walks: Array<{ count: number }>): number => walks.filter(walk => walk.count === REACH_CAP).length
const ASIDE = 'the application did not answer'

section('by name on a cut walk: the window is read once more, to depth 128 and 12000 elements, and the act is done when that read is whole and holds one match')
{
  const page = await stage(sceneFile('feed-reach', browserWindow(feed)))
  const named = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('a click by a name that one row of the whole window answers is done, on that row', named.outcome === 'succeeded' && JSON.stringify(page.clicks) === JSON.stringify([{ x: 340, y: 483 }]), `${named.result} ${JSON.stringify(page.clicks)}`)
  check('the scene is the one meant: the first walk came back cut at its 2000 elements, and one further walk, asked for depth 128 and 12000 elements, read the window whole', JSON.stringify(page.walks.filter(walk => walk.count >= WALK_CAP)) === JSON.stringify([{ count: WALK_CAP, depth: WALK_DEPTH, elements: WALK_CAP, truncated: true }, { count: REACH_CAP, depth: REACH_DEPTH, elements: 3016, truncated: false }]), JSON.stringify(page.walks))
  const beyond = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Release day' }, capture: false })
  check('a name that only a row past the first 2000 elements answers is clicked on that row', beyond.outcome === 'succeeded' && JSON.stringify(page.clicks) === JSON.stringify([{ x: 340, y: 483 }, { x: 1060, y: 212 }]), `${beyond.result} ${JSON.stringify(page.clicks)}`)
  const many = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Author 1' }, capture: false })
  check('two or more matches are refused as on a whole walk, the candidates listed, and nothing is clicked', many.outcome === 'failed' && page.clicks.length === 2 && many.result.startsWith('click refused: AXLink text="Author 1": 11 matches (ambiguous) — choose target.nth (1-based)\n[1] AXLink "Author 1" ') && many.result.includes('[8] AXLink "Author 16"'), `${many.result} ${JSON.stringify(page.clicks)}`)
  const first = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Author 1', nth: 1 }, capture: false })
  check('an nth among them is done on the row it names', first.outcome === 'succeeded' && JSON.stringify(page.clicks.slice(2)) === JSON.stringify([{ x: 370, y: 243 }]), `${first.result} ${JSON.stringify(page.clicks)}`)
  const pulled = await page.call({ action: 'drag', target: { role: 'AXButton', name: 'Like post 2' }, toTarget: { role: 'AXButton', name: 'Like post 5' }, capture: false })
  check('a drag with both ends by name is done from the one row to the other', pulled.outcome === 'succeeded' && JSON.stringify(page.drags) === JSON.stringify([{ from: { x: 340, y: 393 }, to: { x: 340, y: 663 } }]), `${pulled.result} ${JSON.stringify(page.drags)}`)
  const asked = further(page.walks)
  const listing = await page.call({ action: 'tree', depth: 32, limit: 500 })
  const byRef = await page.call({ action: 'click', ref: refOf(listing.result, '"Like post 2"'), capture: false })
  check('each of those five calls by name asked for one further walk, and a tree read and a click by ref ask for none', asked === 5 && byRef.outcome === 'succeeded' && further(page.walks) === asked, `${asked} ${further(page.walks)} ${byRef.result}`)
  const below = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 90' }, capture: false })
  check('a row past the first 2000 elements that lies below the view is scrolled into view and clicked there: the read after the scroll goes as far as the one that found the row', below.outcome === 'succeeded' && below.result.includes('scrolled into view first') && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 400 }) && further(page.walks) === asked + 2, `${below.result} ${JSON.stringify(page.clicks.at(-1))} ${further(page.walks)}`)
  const twin = await stage(sceneFile('feed-twin', browserWindow([...feed, { role: 'AXButton', title: 'Like post 3', frame: { x: 950, y: 300, width: 60, height: 18 } }])))
  const two = await twin.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('a second match past the first 2000 elements is found: the click is refused as ambiguous with both rows listed, and nothing is clicked', two.outcome === 'failed' && twin.clicks.length === 0 && two.result === 'click refused: AXButton "Like post 3": 2 matches (ambiguous) — choose target.nth (1-based)\n[1] AXButton "Like post 3" (340,483)pt\n[2] AXButton "Like post 3" (980,309)pt', `${two.result} ${JSON.stringify(twin.clicks)}`)
  const other = await twin.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3', nth: 2 }, capture: false })
  check('nth: 2 then clicks the second of them', other.outcome === 'succeeded' && JSON.stringify(twin.clicks) === JSON.stringify([{ x: 980, y: 309 }]), `${other.result} ${JSON.stringify(twin.clicks)}`)
  const deep = await stage(sceneFile('deep-by-name', [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Reload', frame: { x: 90, y: 46, width: 28, height: 28 } },
    wrapped({ role: 'AXButton', title: 'Far down', frame: { x: 300, y: 300, width: 80, height: 20 } }, 40),
  ] }]))
  const sunk = await deep.call({ action: 'click', target: { role: 'AXButton', name: 'Far down' }, depth: 32, capture: false })
  check('a name that only a row deeper than the depth 32 the call asked for answers is clicked on that row: the first walk stopped at depth 32, the further one read the 44 elements whole', sunk.outcome === 'succeeded' && JSON.stringify(deep.clicks) === JSON.stringify([{ x: 340, y: 310 }]) && JSON.stringify(deep.walks.filter(walk => walk.count >= WALK_CAP)) === JSON.stringify([{ count: WALK_CAP, depth: 32, elements: 34, truncated: true }, { count: REACH_CAP, depth: REACH_DEPTH, elements: 44, truncated: false }]), `${sunk.result} ${JSON.stringify(deep.clicks)} ${JSON.stringify(deep.walks)}`)
  const questions: string[] = []
  const host: CanUseToolFn = async (_tool, _input, _context, _turn, _toolUseId, forced) => {
    if (forced?.behavior === 'ask' && forced.message.includes('human-verification challenge')) questions.push(forced.message)
    return { behavior: 'allow' }
  }
  const guarded = await stage(sceneFile('feed-challenge', browserWindow([...feed, { role: 'AXCheckBox', title: 'I\'m not a robot', frame: { x: 950, y: 400, width: 200, height: 30 } }])))
  const tried = await guarded.call({ action: 'click', target: { role: 'AXCheckBox', name: 'I\'m not a robot' }, capture: false }, host)
  check('a human-verification challenge that only the further walk reads is still the operator\'s question: the click by its name asks once, and is done on the yes', tried.outcome === 'succeeded' && questions.length === 1 && JSON.stringify(guarded.clicks) === JSON.stringify([{ x: 1050, y: 415 }]), `${tried.result} ${JSON.stringify(questions)} ${JSON.stringify(guarded.clicks)}`)
}

section('by name on a cut walk the further walk is trusted only when it is whole and agrees with the part walked; otherwise the answer is the one a cut walk always gave')
{
  const driverOf = () => {
    const resolution = resolveDesktopDriver()
    if (resolution.state !== 'ok') throw new Error(resolution.note)
    return resolution.driver
  }
  const at = (y: number): Frame => ({ x: 300, y, width: 80, height: 20 })
  const straddle = await stage(sceneFile('straddle', [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Save', frame: at(100) },
    wrapped({ role: 'AXButton', title: 'Save', frame: at(200) }, 40),
    { role: 'AXButton', title: 'Save', frame: at(300) },
  ] }]))
  const driver = driverOf()
  const read = driver.accessibilityTree.bind(driver)
  driver.accessibilityTree = async (app, limits, signal) => {
    const answer = await read(app, limits, signal)
    return answer.ok && limits.count === REACH_CAP ? { ok: true, value: { ...answer.value, truncated: true, reason: 'the walk stopped after 6000 ms' } } : answer
  }
  const listed = await straddle.call({ action: 'click', target: { role: 'AXButton', name: 'Save' }, depth: 32, capture: false })
  driver.accessibilityTree = read
  const picked = await straddle.call({ action: 'click', target: { role: 'AXButton', name: 'Save', nth: 2 }, depth: 32, capture: false })
  check('an nth read from a listing of the part walked never lands on a row that listing did not show: with a row of the same name, deeper than the depth 32 the calls asked for, standing between the two listed, nth: 2 is not done and hands over the second row listed', listed.result === 'click refused: AXButton "Save": 2 matches (ambiguous) — choose target.nth (1-based)\n[1] AXButton "Save" (340,110)pt\n[2] AXButton "Save" (340,310)pt' && picked.outcome === 'failed' && straddle.clicks.length === 0 && further(straddle.walks) === 2 && /^click not done: AXButton "Save" nth=2: match 2 of 2 in the part walked .*\n\[\d+\] AXButton "Save" \(340,310\)pt$/.test(picked.result), `${listed.result} | ${picked.result} ${JSON.stringify(straddle.clicks)} ${further(straddle.walks)}`)
  const frail = await stage(sceneFile('feed-frail', browserWindow(feed)))
  const frailDriver = driverOf()
  const frailRead = frailDriver.accessibilityTree.bind(frailDriver)
  frailDriver.accessibilityTree = async (app, limits, signal) => (limits.count === REACH_CAP ? { ok: false, error: { kind: 'display', note: ASIDE } } : frailRead(app, limits, signal))
  const kept = await frail.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('a further walk that fails leaves the answer of the part walked, word for word', kept.outcome === 'failed' && frail.clicks.length === 0 && !kept.result.includes(ASIDE) && timed(kept.result).startsWith(`click not done: AXButton "Like post 3": 1 match in the part walked ${CUT}, so a second match further on is not ruled out — act on it by ref\n[`), kept.result)
  const stopped = await stage(sceneFile('feed-stopped', browserWindow(feed)))
  const stoppedDriver = driverOf()
  const stoppedRead = stoppedDriver.accessibilityTree.bind(stoppedDriver)
  stoppedDriver.accessibilityTree = async (app, limits, signal) => {
    if (limits.count !== REACH_CAP) return stoppedRead(app, limits, signal)
    stopped.abort()
    return desktopAbortedAnswer()
  }
  const halted = await stopped.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('an interrupt during the further walk ends the call as an interrupt during the first walk does, and nothing is clicked', halted.outcome === 'failed' && stopped.clicks.length === 0 && halted.result === 'click failed: the act was interrupted before it completed; every held key and button was released', `${halted.result} ${JSON.stringify(stopped.clicks)}`)
  const timedOut = await stage(sceneFile('feed-timed-out', browserWindow(feed)))
  const slowDriver = driverOf()
  const slowRead = slowDriver.accessibilityTree.bind(slowDriver)
  slowDriver.accessibilityTree = async (app, limits, signal) => {
    const answer = await slowRead(app, limits, signal)
    return answer.ok && limits.count === WALK_CAP ? { ok: true, value: { ...answer.value, reason: 'the walk stopped after 6000 ms' } } : answer
  }
  const slow = await timedOut.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('a first walk that ran out of time is not followed by a further one', slow.outcome === 'failed' && timedOut.clicks.length === 0 && further(timedOut.walks) === 0 && timed(slow.result).startsWith('click not done: AXButton "Like post 3": 1 match in the part walked (the tree goes on past the walk stopped after 6000 ms · walk: 2000 elements, depth 16, N ms), so a second match further on is not ruled out — act on it by ref\n['), `${slow.result} ${further(timedOut.walks)}`)
  const far = await stage(sceneFile('straddle-far-end', [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Save', frame: at(100) },
    wrapped({ role: 'AXButton', title: 'Save', frame: at(200) }, 40),
    { role: 'AXButton', title: 'Save', frame: at(300) },
    { role: 'AXButton', title: 'Open', frame: at(400) },
  ] }]))
  const dragged = await far.call({ action: 'drag', target: { role: 'AXButton', name: 'Open' }, toTarget: { role: 'AXButton', name: 'Save', nth: 2 }, depth: 32, capture: false })
  check('the far end of a drag is held to the same agreement: with the start agreeing and the far end\'s name straddled by a row deeper than the depth 32 the call asked for, nothing is dragged and the answer is the part walked\'s', dragged.outcome === 'failed' && far.drags.length === 0 && further(far.walks) === 1 && dragged.result.startsWith('drag not done: AXButton "Open": 1 match in the part walked '), `${dragged.result} ${JSON.stringify(far.drags)} ${further(far.walks)}`)
  const heavy = await stage(sceneFile('feed-fill', browserWindow(feed)))
  const heavyDriver = driverOf()
  const sent: string[] = []
  heavyDriver.setValue = async () => {
    sent.push('setValue')
    return { ok: false, error: { kind: 'defect', note: 'the element is no longer unique in a complete window tree — read tree again' } }
  }
  const type = heavyDriver.typeText.bind(heavyDriver)
  heavyDriver.typeText = async (text, options, signal) => {
    sent.push(`type ${text}`)
    return type(text, options, signal)
  }
  const tap = heavyDriver.keyTap.bind(heavyDriver)
  heavyDriver.keyTap = async (key, modifiers, signal) => {
    sent.push(`key ${key}`)
    return tap(key, modifiers, signal)
  }
  const filled = await heavy.call({ action: 'fill', target: { role: 'AXTextField', name: 'Address and search bar' }, text: 'x.example', capture: false })
  check('fill by a name the further walk settled goes by keys, since a pack\'s value road may answer "no longer unique" there: a click on the field, select all, the text, the value road is not tried, and the value is read back by a lookup that reads as far as the further walk', filled.outcome === 'succeeded' && JSON.stringify(heavy.clicks) === JSON.stringify([{ x: 530, y: 60 }]) && JSON.stringify(sent) === JSON.stringify(['key a', 'type x.example']) && filled.result.startsWith('fill AXTextField "Address and search bar" ← 9 chars by keystrokes → value "x.example"'), `${filled.result} ${JSON.stringify(heavy.clicks)} ${JSON.stringify(sent)}`)
}

section('by name on a page too long for the further walk too: nothing is done on one match, and its ref is handed over; two matches and no match are refused as before')
{
  const page = await stage(sceneFile('vast-by-name', browserWindow(vast)))
  const listing = await page.call({ action: 'tree', depth: 32, limit: 500 })
  const earlier = refOf(listing.result, '"Like post 2"')
  const named = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  const handed = Number(/\n\[(\d+)\] AXButton "Like post 3" \(340,483\)pt$/.exec(named.result)?.[1])
  check('a click by a name that one row answers is not done, says why with the walk\'s numbers, and gives that row its ref', named.outcome === 'failed' && page.clicks.length === 0 && timed(named.result).startsWith(`click not done: AXButton "Like post 3": 1 match in the part walked ${CUT}, so a second match further on is not ruled out — act on it by ref\n[`) && Number.isInteger(handed), named.result)
  check('the scene is the one meant: the further walk was asked for depth 128 and 12000 elements and came back cut too', JSON.stringify(page.walks.filter(walk => walk.count === REACH_CAP)) === JSON.stringify([{ count: REACH_CAP, depth: REACH_DEPTH, elements: REACH_CAP, truncated: true }]), JSON.stringify(page.walks))
  const byRef = await page.call({ action: 'click', ref: handed, capture: false })
  check('the next call acts on it by that ref', byRef.outcome === 'succeeded' && JSON.stringify(page.clicks) === JSON.stringify([{ x: 340, y: 483 }]), `${byRef.result} ${JSON.stringify(page.clicks)}`)
  const old = await page.call({ action: 'click', ref: earlier, capture: false })
  check('a ref the tree gave before that answer still stands', old.outcome === 'succeeded' && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 393 }), `${old.result} ${JSON.stringify(page.clicks)}`)
  const second = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Author 1', nth: 2 }, capture: false })
  check('an nth that names one of the matches found is not done either: the answer says which match of how many, that the rest may hold others, and gives that match its ref', second.outcome === 'failed' && page.clicks.length === 2 && timed(second.result).startsWith(`click not done: AXLink text="Author 1" nth=2: match 2 of 11 in the part walked ${CUT}; the part not walked may hold others — act on it by ref\n[`) && /\n\[\d+\] AXLink "Author 10" /.test(second.result) && !second.result.includes('1 match') && !second.result.includes('second match'), second.result)
  const many = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Author 1' }, capture: false })
  check('two or more matches are refused as on a whole walk, the candidates listed', many.outcome === 'failed' && page.clicks.length === 2 && many.result.startsWith('click refused: AXLink text="Author 1": 11 matches (ambiguous) — choose target.nth (1-based)\n[1] AXLink "Author 1" ') && many.result.includes('[8] AXLink "Author 16"'), many.result)
  const none = await page.call({ action: 'click', target: { role: 'AXLink', text: 'Release day' }, capture: false })
  check('a name that nothing in the part walked answers is refused with the bound that cut the walk', none.outcome === 'failed' && page.clicks.length === 2 && timed(none.result).startsWith(`click refused: AXLink text="Release day": 0 matches in the part walked ${CUT} — nearest 3 by text\n`), none.result)
  const rooted = await page.call({ action: 'tree', root: { role: 'AXWebArea' } })
  const area = Number(/\n\[(\d+)\] AXWebArea "Feed" /.exec(rooted.result)?.[1])
  const under = await page.call({ action: 'tree', root: area, limit: 500 })
  check('a root given by name is answered the same way, and the tree under its ref lists the page', rooted.outcome === 'failed' && timed(rooted.result).startsWith(`tree not done: AXWebArea: 1 match in the part walked ${CUT}, so a second match further on is not ruled out — act on it by ref\n[`) && under.outcome === 'succeeded' && rowsOf(under.result).some(row => row.includes('"Like post 3"')), `${rooted.result} | ${under.result.slice(0, 200)}`)
  const lower = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 40' }, capture: false })
  const walked = further(page.walks)
  const reached = await page.call({ action: 'click', ref: Number(/\n\[(\d+)\] AXButton "Like post 40" /.exec(lower.result)?.[1]), capture: false })
  check('a click by the ref of a row below the view scrolls it into view and reads the window again at the caps, as it always did: the read after a scroll goes further only where the further walk stood in', reached.outcome === 'succeeded' && reached.result.includes('scrolled into view first') && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 400 }) && further(page.walks) === walked, `${lower.result} | ${reached.result} ${further(page.walks)} ${walked}`)
  const short = await stage(sceneFile('short-by-name', browserWindow(feed.slice(0, 12))))
  const direct = await short.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  check('on a walk that is whole a click by name acts at once, as before, and asks for no further walk', short.walks.find(walk => walk.count === WALK_CAP)?.truncated === false && further(short.walks) === 0 && direct.outcome === 'succeeded' && JSON.stringify(short.clicks) === JSON.stringify([{ x: 340, y: 483 }]), `${direct.result} ${JSON.stringify(short.clicks)}`)
}

section('a ref on a cut walk acts only while the rows around it read as they did when the tree was read')
{
  const CHANGED = 'its row or the rows around it changed since the tree was read — read the tree again'
  const row = (slot: number, id: number, words = `Post ${id} tells its news`): Node => {
    const y = 140 + slot * 90
    const frame = { x: 300, y, width: 600, height: 86 }
    return wrapped({ role: 'AXGroup (AXArticle)', frame, children: [
      { role: 'AXLink', title: `Author ${id}`, frame: { x: 310, y: y + 4, width: 120, height: 18 } },
      wrapped({ role: 'AXStaticText', value: words, frame: { x: 310, y: y + 26, width: 560, height: 36 } }, 6),
      wrapped({ role: 'AXButton', title: 'Like', frame: { x: 310, y: y + 64, width: 60, height: 18 } }, 6),
      ...filler(frame, 11),
    ] }, 3)
  }
  const list = (ids: number[], reworded = -1): Node[] => browserWindow(ids.map((id, slot) => (id === reworded ? row(slot, id, `Post ${id} was written again`) : row(slot, id))))
  const ids = Array.from({ length: POSTS }, (_, index) => index)
  const likeUnder = (listing: string, words: string): number => {
    const lines = listing.split('\n')
    return Number(/\[(\d+)\] AXButton "Like"/.exec(lines.slice(lines.findIndex(line => line.includes(words))).find(line => line.includes('AXButton "Like"')) ?? '')?.[1])
  }
  const refused = (answer: { outcome: string; result: string }, ref: number): boolean => answer.outcome === 'failed' && answer.result === `click refused: ref:${ref}: ${CHANGED}`
  const asRead = sceneFile('rows-as-read', list(ids))
  const page = await stage(asRead)
  const listing = await page.call({ action: 'tree', depth: 32, limit: 500 })
  const like = likeUnder(listing.result, '"Post 3 tells its news"')
  const words = refOf(listing.result, '"Post 3 tells its news"')
  const before = likeUnder(listing.result, '"Post 2 tells its news"')
  const further = likeUnder(listing.result, '"Post 6 tells its news"')
  check('the scene is the one meant: rows of one shape, each with a button of the same name, on a walk cut at its 2000 elements', page.walks.at(-1)?.truncated === true && page.walks.at(-1)?.elements === WALK_CAP && [like, words, before, further].every(Number.isInteger) && new Set([like, words, before, further]).size === 4 && rowsOf(listing.result).filter(line => line.includes('AXButton "Like"')).length > 5, listing.result.slice(0, 300))
  page.show(sceneFile('rows-one-put-in-above', list([1000, ...ids.slice(0, POSTS - 1)])))
  const above = await page.call({ action: 'click', ref: like, capture: false })
  check('with one row put in above, the ref of the fourth row\'s button clicks nothing: the button now at that place is the third row\'s', refused(above, like) && page.clicks.length === 0, `${above.result} ${JSON.stringify(page.clicks)}`)
  page.show(sceneFile('rows-scrolled-by-one', list(ids.map(id => id + 1))))
  const scrolled = await page.call({ action: 'click', ref: like, capture: false })
  check('with the list scrolled by one row, the same', refused(scrolled, like) && page.clicks.length === 0, `${scrolled.result} ${JSON.stringify(page.clicks)}`)
  const rooted = await page.call({ action: 'tree', root: words })
  check('a root given by such a ref is refused with the same sentence', rooted.outcome === 'failed' && rooted.result === `tree refused: ref:${words}: ${CHANGED}`, rooted.result)
  const unread = await page.call({ action: 'read', ref: words })
  check('a read by such a ref is refused with the same sentence', unread.outcome === 'failed' && unread.result === `read refused: read ref ${words}: ${CHANGED}`, unread.result)
  page.show(asRead)
  const same = await page.call({ action: 'click', ref: like, capture: false })
  check('with the list as it was read, the same ref acts on its row', same.outcome === 'succeeded' && JSON.stringify(page.clicks) === JSON.stringify([{ x: 340, y: 483 }]), `${same.result} ${JSON.stringify(page.clicks)}`)
  page.show(sceneFile('rows-one-written-again', list(ids, 3)))
  const own = await page.call({ action: 'click', ref: words, capture: false })
  const beside = await page.call({ action: 'click', ref: like, capture: false })
  const ahead = await page.call({ action: 'click', ref: before, capture: false })
  check('with one row\'s words written again and nothing moved, the ref of those words clicks nothing, and neither does the ref of the button after them nor of the button before them', refused(own, words) && refused(beside, like) && refused(ahead, before) && page.clicks.length === 1, `${own.result} | ${beside.result} | ${ahead.result} ${JSON.stringify(page.clicks)}`)
  const far = await page.call({ action: 'click', ref: further, capture: false })
  check('and a ref three rows further down, whose own rows read as they did, still acts', far.outcome === 'succeeded' && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 753 }), `${far.result} ${JSON.stringify(page.clicks)}`)
  const fewIds = ids.slice(0, 6)
  const few = await stage(sceneFile('few-rows-as-read', list(fewIds)))
  const wholeListing = await few.call({ action: 'tree', depth: 32, limit: 500 })
  const wholeLike = likeUnder(wholeListing.result, '"Post 3 tells its news"')
  few.show(sceneFile('few-rows-one-written-again', list(fewIds, 4)))
  const beside4 = await few.call({ action: 'click', ref: wholeLike, capture: false })
  check('on a walk that is whole a ref acts as it always did, though the row after it reads differently', few.walks.find(walk => walk.count === WALK_CAP)?.truncated === false && beside4.outcome === 'succeeded' && JSON.stringify(few.clicks) === JSON.stringify([{ x: 340, y: 483 }]), `${beside4.result} ${JSON.stringify(few.clicks)}`)
  few.show(sceneFile('few-rows-one-put-in-above', list([1000, ...fewIds])))
  const grown = await few.call({ action: 'click', ref: wholeLike, capture: false })
  check('and there a row put in above ends the ref with the sentence it always had', grown.outcome === 'failed' && few.clicks.length === 1 && grown.result.startsWith(`click refused: ref:${wholeLike}: no element of the latest tree matches it now — read the tree or find again`), `${grown.result} ${JSON.stringify(few.clicks)}`)
}

section('a drag\'s far end by name on a cut walk, and a ref handed over in another window')
{
  const page = await stage(sceneFile('feed-drag', browserWindow(feed)))
  const listing = await page.call({ action: 'tree', depth: 32, limit: 500 })
  const from = refOf(listing.result, '"Like post 2"')
  const far = await page.call({ action: 'drag', ref: from, toTarget: { role: 'AXButton', name: 'Like post 5' }, capture: false })
  check('a drag whose far end is one match by name on a cut walk is not done, and is not told to act by a ref the far end cannot take', far.outcome === 'failed' && page.drags.length === 0 && far.result.replace(/, \d+ ms/, ', N ms') === 'drag refused: AXButton "Like post 5": 1 match in the part walked (the tree goes on past the 2000 elements a walk reads at most, unlisted ones included · walk: 2000 elements, depth 16, N ms), so a second match further on is not ruled out — the far end of a drag takes no ref: give it as toX/toY from a screenshot', far.result)
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') throw new Error(resolution.note)
  const front = await resolution.driver.frontmostApplication()
  if (!front.ok) throw new Error(front.error.note)
  const walked = await resolution.driver.accessibilityTree(front.value, { depth: 32, count: WALK_CAP, scope: 'window' }, new AbortController().signal)
  if (!walked.ok) throw new Error(walked.error.note)
  const copy = { ...walked.value.elements[5]! }
  const attempt = <T,>(run: () => T): T | string => {
    try {
      return run()
    } catch (error) {
      return String(error)
    }
  }
  const stranger = attempt(() => addTreeRef(page.owner, { ...front.value, windowId: 'elsewhere' }, walked.value, copy))
  const stillThere = await page.call({ action: 'click', ref: from, capture: false })
  check('neither that refusal nor a ref asked for an element that is not in the tree, in another window, touches the refs the tree gave', stranger === null && stillThere.outcome === 'succeeded' && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 393 }), `${String(stranger)} | ${stillThere.result}`)
  const lone = attempt(() => heldTargetWords('click', page.owner, front.value, walked.value, { name: 'Like post 3' }, { element: copy, of: 1 }, { count: WALK_CAP, depth: 32, elements: WALK_CAP, deepest: 16, ms: 1 }, null))
  check('an answer that has no ref to hand over says so, and sends the model to the tree', lone === 'click refused: "Like post 3": 1 match in the part walked (the tree goes on past the 2000 elements a walk reads at most, unlisted ones included · walk: 2000 elements, depth 16, 1 ms), so a second match further on is not ruled out — read the tree and act on its row by ref', String(lone))
  page.show(sceneFile('vast-other-window', browserWindow(vast), 'other'))
  const handedOver = await page.call({ action: 'click', target: { role: 'AXButton', name: 'Like post 3' }, capture: false })
  const fresh = Number(/\n\[(\d+)\] AXButton "Like post 3" /.exec(handedOver.result)?.[1])
  const old = await page.call({ action: 'click', ref: from, capture: false })
  const now = await page.call({ action: 'click', ref: fresh, capture: false })
  check('a ref handed over in another window ends the refs of the window before it, and acts itself', handedOver.outcome === 'failed' && old.outcome === 'failed' && old.result.startsWith(`click refused: ref:${from}: no element of the latest tree matches it now`) && now.outcome === 'succeeded' && JSON.stringify(page.clicks.at(-1)) === JSON.stringify({ x: 340, y: 483 }), `${old.result} | ${now.result}`)
}

section('the nearest matches of a refusal come from the page, not from the browser\'s own furniture')
{
  const OTHER_TAB = 'Inbox - your sign-in code is 000000'
  const shown = await stage(sceneFile('short-nearest', browserWindow(feed.slice(0, 12))))
  const missed = await shown.call({ action: 'click', target: { text: 'Sign in code' }, capture: false })
  const near = missed.result.split('\n').slice(1)
  check('a name that matches nothing in a window that shows a page lists three neighbours, every one a row of the page, and no other tab\'s title', missed.outcome === 'failed' && missed.result.startsWith('click refused: text="Sign in code": 0 matches — nearest 3 by text\n') && near.length === 3 && near.every(row => /^\[\d\] AX(?:Link|StaticText|Button) "(?:Home|Explore|Author \d+|Post \d+ tells its news|Like post \d+)" /.test(row)) && !missed.result.includes(OTHER_TAB) && !missed.result.includes('Sign-in codes') && !missed.result.includes('Reload') && !missed.result.includes('feed.example'), missed.result)
  const blank = await stage(sceneFile('blank-page', browserWindow([])))
  const nothing = await blank.call({ action: 'click', target: { text: 'Sign in code' }, capture: false })
  check('with nothing named under the web area the sentence ends as it does with no neighbours', nothing.outcome === 'failed' && nothing.result === 'click refused: text="Sign in code": 0 matches — read tree or take a screenshot', nothing.result)
  const tabbed = await shown.call({ action: 'tree', limit: 500 })
  check('the tree itself still lists the tab strip, as before', tabbed.outcome === 'succeeded' && tabbed.result.includes(`"${OTHER_TAB}"`), tabbed.result.slice(0, 300))
  const plain = await stage(sceneFile('no-page', [{ role: 'AXWindow', title: 'Feed - Browser', focused: true, frame: bounds, children: [
    { role: 'AXButton', title: 'Sign in', frame: { x: 90, y: 46, width: 80, height: 28 } },
    { role: 'AXButton', title: 'Send code', frame: { x: 190, y: 46, width: 80, height: 28 } },
  ] }]))
  const windowed = await plain.call({ action: 'click', target: { text: 'Sign in code' }, capture: false })
  check('a window that holds no web area draws its neighbours from the whole window, as before', windowed.outcome === 'failed' && windowed.result.includes('nearest 3 by text') && windowed.result.includes('AXButton "Sign in"') && windowed.result.includes('AXButton "Send code"') && windowed.result.includes('AXWindow "Feed - Browser"'), windowed.result)
}

finish('prove-computer-long-page')
