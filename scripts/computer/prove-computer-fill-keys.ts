#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'
import type { DesktopActReceipt, DesktopAnswer } from '../../src/integrations/desktop/driver.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')

type Frame = { x: number; y: number; width: number; height: number }
type Node = { role: string; title?: string; value?: string; frame?: Frame; focused?: boolean; settable?: boolean; focusOnClick?: boolean; children?: Node[] }
interface Page {
  obeysAfterMs: number
  early: number[]
  rewrite?: (typed: string) => string
  shownAfterMs?: number
  caret?: number
  ignores?: boolean
  lineAt?: number
  wholeOnSecond?: boolean
}
interface Shape {
  bundlePath?: string
  surface?: boolean
  clipped?: boolean
  beside?: Node[]
  pageFocused?: boolean
  lookup?: boolean
  interruptAfterMs?: number
}

const scratch = scratchDir('fill-keys')
const bounds: Frame = { x: 0, y: 0, width: 1200, height: 800 }
const hostPlatform = process.platform
const asPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true })
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const BOX = 'AXComboBox "Search Wikipedia"'
const field = (role: string, title: string, value: string, extra: Partial<Node> = {}): Node => ({ role, title, value, frame: { x: 300, y: 200, width: 400, height: 30 }, settable: false, focusOnClick: true, ...extra })
const box = (value: string, extra: Partial<Node> = {}): Node => field('AXComboBox', 'Search Wikipedia', value, extra)
const SLOW: Page = { obeysAfterMs: 150, early: [3] }
const AT_ONCE: Page = { obeysAfterMs: 0, early: [0] }
const BUSY = Number.POSITIVE_INFINITY
const TREE_VALUE_CHARS = 300

const engine = join(scratch, 'Engine.app')
mkdirSync(engine, { recursive: true })
writeFileSync(join(engine, 'icudtl.dat'), '')
writeFileSync(join(engine, 'resources.pak'), '')
const native = join(scratch, 'Native.app')
mkdirSync(native, { recursive: true })

let serial = 0
async function stage(name: string, control: Node, page: Page, platform: NodeJS.Platform = 'darwin', shape: Shape = {}) {
  const path = join(scratch, `${name}.json`)
  writeFileSync(path, JSON.stringify({
    displays: [{ index: 0, id: 'proof', originX: 0, originY: 0, width: 1200, height: 800, scale: 1, primary: true }],
    frontmost: { identity: 'com.example.Browser', name: 'Browser', pid: 700, windowId: 'haiku', title: 'Haiku - Browser', bounds, ...(shape.bundlePath ? { bundlePath: shape.bundlePath } : {}) },
    cursor: { x: 10, y: 10 },
    tree: [{ role: 'AXWindow', title: 'Haiku - Browser', focused: true, frame: bounds, children: [
      { role: 'AXWebArea', title: 'Haiku', frame: { x: 0, y: 80, width: 1200, height: 720 }, ...(shape.pageFocused ? { focused: true, value: 'the text of the page' } : {}), children: [...(shape.beside ?? []), control] },
    ] }],
  }))
  asPlatform(hostPlatform)
  const context = toolContext()
  session.forgetDesktopOwner(ownerOf(context))
  process.env.MERCURY_DESKTOP_FAKE_SCENE = path
  resetDesktopDriverForTest()
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') throw new Error(resolution.note)
  const driver = resolution.driver
  const sent: string[] = []
  const waits: number[] = []
  const press = driver.click.bind(driver)
  driver.click = async (point, button, count, signal) => {
    sent.push('click')
    return press(point, button, count, signal)
  }
  const tap = driver.keyTap.bind(driver)
  const type = driver.typeText.bind(driver)
  let chord: { at: number; early: number; modifiers: Parameters<typeof tap>[1] } | null = null
  let chords = 0
  let pending = 0
  let current = control.value ?? ''
  let shown: Promise<unknown> = Promise.resolve()
  driver.keyTap = async (key, modifiers, signal) => {
    if (key !== 'a' || modifiers.length !== 1) return tap(key, modifiers, signal)
    sent.push('select all')
    pending += 1
    chord = { at: Date.now(), early: page.early[Math.min(chords++, page.early.length - 1)]!, modifiers }
    if (shape.interruptAfterMs !== undefined) setTimeout(() => context.abortController.abort(), shape.interruptAfterMs)
    const receipt: DesktopAnswer<DesktopActReceipt> = { ok: true, value: { act: 'keyTap', at: null, completedAt: Date.now() } }
    return receipt
  }
  driver.typeText = async (text, options, signal) => {
    sent.push(`type ${text}`)
    const landing = chord
    chord = null
    const taps = pending
    pending = 0
    const arrives = page.rewrite ? page.rewrite(text) : text
    const waited = landing === null ? 0 : Date.now() - landing.at
    if (landing !== null) waits.push(waited)
    const land = async (): Promise<DesktopAnswer<DesktopActReceipt>> => {
      if (landing === null || page.ignores === true) return type(arrives, options, signal)
      if (page.lineAt !== undefined) {
        const rows = current.split('\n')
        const at = Math.min(page.lineAt, rows.length - 1)
        current = page.wholeOnSecond === true && taps > 1 ? arrives : [...rows.slice(0, at), arrives, ...rows.slice(at + 1)].join('\n')
        const selected = await tap('a', landing.modifiers, signal)
        return selected.ok ? type(current, options, signal) : selected
      }
      const early = waited >= page.obeysAfterMs ? 0 : Math.min(landing.early, arrives.length)
      const was = control.value ?? ''
      const inside = early === arrives.length && page.caret !== undefined
      if (inside) await tap('a', landing.modifiers, signal)
      if (early > 0) {
        const first = await type(inside ? `${was.slice(0, page.caret)}${arrives}${was.slice(page.caret)}` : arrives.slice(0, early), options, signal)
        if (!first.ok) return first
      }
      const selected = await tap('a', landing.modifiers, signal)
      if (!selected.ok || early === arrives.length) return selected
      return type(arrives.slice(early), options, signal)
    }
    if (page.shownAfterMs === undefined) return land()
    const after = page.shownAfterMs
    shown = shown.then(() => pause(after)).then(land)
    const receipt: DesktopAnswer<DesktopActReceipt> = { ok: true, value: { act: 'type', at: null, completedAt: Date.now() } }
    return receipt
  }
  const read = driver.accessibilityTree.bind(driver)
  const cut = (value: string | null): string | null => (shape.clipped === true && value !== null && value.length > TREE_VALUE_CHARS ? `${value.slice(0, TREE_VALUE_CHARS)}…` : value)
  if (shape.surface === true || shape.clipped === true) {
    driver.accessibilityTree = async (app, limits, signal) => {
      const answer = await read(app, limits, signal)
      if (!answer.ok) return answer
      const focused = answer.value.focused
      return { ok: true, value: { ...answer.value, ...(shape.surface === true ? { webSurface: true } : {}), ...(limits.observation === true && focused ? { focused: { ...focused, value: cut(focused.value) } } : {}) } }
    }
  }
  const lookups = { count: 0 }
  const look = driver.readElement?.bind(driver)
  driver.readElement = async (app, element, signal) => {
    lookups.count += 1
    if (shape.lookup === false || look === undefined) return { ok: false, error: { kind: 'defect', note: 'the element is no longer unique in a complete window tree — read tree again' } }
    return look(app, element, signal)
  }
  const held = async (): Promise<string> => {
    await shown
    const front = await driver.frontmostApplication()
    if (!front.ok) throw new Error(front.error.note)
    const tree = await read(front.value, { depth: 32, count: 2000, scope: 'window' }, new AbortController().signal)
    if (!tree.ok) throw new Error(tree.error.note)
    return tree.value.elements.find(row => row.title === control.title)?.value ?? ''
  }
  const fill = async (text: string) => {
    asPlatform(platform)
    const started = Date.now()
    const input = { action: 'fill', target: { role: control.role, name: control.title }, text, capture: false, settleMs: 0 }
    const answer = resultOf(await ComputerTool.call(input as never, context, allowEverything, toolUseTurn(`fill-keys-${++serial}`, 'Computer', input) as never))
    asPlatform(hostPlatform)
    return { ...answer, ms: Date.now() - started, held: await held() }
  }
  return { fill, sent, waits, lookups }
}

const typings = (sent: string[]): number => sent.filter(act => act.startsWith('type ')).length
const says = (answer: { result: string }): string => answer.result.split('\n')[0]!

section('on macOS a page obeys select-all only when its own process has answered the key: the text waits for that and lands whole')
{
  const slow = await stage('slow', box(' mend'), SLOW)
  const filled = await slow.fill('basho poems')
  console.log(`  the text started ${slow.waits.join(', ')} ms after select-all; the call took ${filled.ms} ms`)
  check('the field holds the whole text and none of what it held', filled.held === 'basho poems', JSON.stringify(filled.held))
  check('a fill is not answered as done while the field holds less than the text', !(filled.outcome === 'succeeded' && filled.held !== 'basho poems'), `${filled.outcome}: ${says(filled)} · the field holds ${JSON.stringify(filled.held)}`)
  check('the answer is the one a keystroke fill always gave, with the value read back', filled.outcome === 'succeeded' && says(filled).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "basho poems"`), says(filled))
  check('one click, one select-all and one typing were sent', JSON.stringify(slow.sent) === JSON.stringify(['click', 'select all', 'type basho poems']), JSON.stringify(slow.sent))
  check('the value was read from the field that holds the focus under the click, with no walk of the window for the target', slow.lookups.count === 0, String(slow.lookups.count))
  const empty = await stage('slow-empty', box(''), { ...SLOW, early: [2] })
  const first = await empty.fill('g4 mend')
  check('an empty field takes the whole text too', first.held === 'g4 mend' && first.outcome === 'succeeded' && typings(empty.sent) === 1, `${says(first)} · ${JSON.stringify(first.held)} · ${JSON.stringify(empty.sent)}`)
}

section('a page still busy when the text starts: the field is read back, the missing start is seen, and the text is typed once more after a longer wait')
{
  const busy = await stage('busy', box('old words'), { obeysAfterMs: BUSY, early: [3, 0] })
  const filled = await busy.fill('echo five')
  console.log(`  the text started ${busy.waits.join(', ')} ms after each select-all; the call took ${filled.ms} ms`)
  check('the field holds the whole text after the second typing', filled.held === 'echo five', JSON.stringify(filled.held))
  check('the answer says it was typed twice and what the first typing left', filled.outcome === 'succeeded' && says(filled).startsWith(`fill ${BOX} ← 9 chars by keystrokes, twice (the first typing left "o five") → value "echo five"`), says(filled))
  check('the second typing has a select-all of its own and no second click', JSON.stringify(busy.sent) === JSON.stringify(['click', 'select all', 'type echo five', 'select all', 'type echo five']), JSON.stringify(busy.sent))
  check('the second typing waits longer after its select-all than the first did: 350 ms or more', busy.waits.length === 2 && busy.waits[1]! >= 350, JSON.stringify(busy.waits))
  const unfound = await stage('busy-unfound', box('old words'), { obeysAfterMs: BUSY, early: [3, 0] }, 'darwin', { lookup: false })
  const seen = await unfound.fill('echo five')
  check('where the target cannot be looked up, the value is read from the field that holds the focus under the click: the missing start is seen there and put right', seen.held === 'echo five' && seen.outcome === 'succeeded' && typings(unfound.sent) === 2 && says(seen).startsWith(`fill ${BOX} ← 9 chars by keystrokes, twice (the first typing left "o five") → value "echo five"`), `${says(seen)} · ${JSON.stringify(unfound.sent)}`)
  const apart = await stage('busy-unfocused', box('old words', { focusOnClick: false }), { obeysAfterMs: BUSY, early: [1, 0] })
  const looked = await apart.fill('echo five')
  check('where no element reports the focus the missing start is seen in the target\'s own value, and put right the same way', looked.held === 'echo five' && looked.outcome === 'succeeded' && typings(apart.sent) === 2 && says(looked).startsWith(`fill ${BOX} ← 9 chars by keystrokes, twice (the first typing left "cho five") → value "echo five"`), `${says(looked)} · ${JSON.stringify(apart.sent)}`)
  const long = `${'a long sentence '.repeat(20)}ends here`
  const paragraph = await stage('busy-long', field('AXTextArea', 'Comment', 'old words'), { obeysAfterMs: BUSY, early: [3, 0] }, 'darwin', { clipped: true })
  const written = await paragraph.fill(long)
  check('a text longer than the 300 characters a tree row carries is compared whole, from the target: its missing start is seen and put right', long.length > TREE_VALUE_CHARS && written.held === long && written.outcome === 'succeeded' && typings(paragraph.sent) === 2 && says(written).includes('by keystrokes, twice (the first typing left "ong sentence '), `${says(written).slice(0, 200)} · ${typings(paragraph.sent)}`)
}

section('a select-all that lands after the whole text leaves what the field held with the text in it: on a macOS page that is seen and the text is typed once more')
{
  const kept = await stage('kept', box('old words'), { obeysAfterMs: BUSY, early: [99, 0] })
  const filled = await kept.fill('echo five')
  check('the field holds the text alone after the second typing, and the answer says what the first typing left', filled.held === 'echo five' && filled.outcome === 'succeeded' && typings(kept.sent) === 2 && says(filled).startsWith(`fill ${BOX} ← 9 chars by keystrokes, twice (the first typing left "old wordsecho five") → value "echo five"`), `${says(filled)} · ${JSON.stringify(kept.sent)} · ${JSON.stringify(filled.held)}`)
  const middle = await stage('kept-middle', box('haiku in english'), { obeysAfterMs: BUSY, early: [99, 0], caret: 6 })
  const inserted = await middle.fill('basho')
  check('a text that went in at the caret, in the middle of what the field held, is seen the same way', inserted.held === 'basho' && inserted.outcome === 'succeeded' && typings(middle.sent) === 2 && says(inserted).startsWith(`fill ${BOX} ← 5 chars by keystrokes, twice (the first typing left "haiku bashoin english") → value "basho"`), `${says(inserted)} · ${JSON.stringify(middle.sent)} · ${JSON.stringify(inserted.held)}`)
  const repeated = await stage('kept-repeated', box('basho and issa'), { obeysAfterMs: BUSY, early: [99, 0] })
  const again = await repeated.fill('basho')
  check('a text the field held already, further on than where the typed one went in, does not hide it', again.held === 'basho' && again.outcome === 'succeeded' && typings(repeated.sent) === 2 && says(again).startsWith(`fill ${BOX} ← 5 chars by keystrokes, twice (the first typing left "basho and issabasho") → value "basho"`), `${says(again)} · ${JSON.stringify(repeated.sent)} · ${JSON.stringify(again.held)}`)
  const prefixed = await stage('prefixed', box('+1 '), { ...AT_ONCE, rewrite: typed => `+1 ${typed}` })
  const dialled = await prefixed.fill('5551234')
  check('a field that keeps a start of its own is typed into once more, holds the same both times, and is answered with what it holds', dialled.outcome === 'succeeded' && typings(prefixed.sent) === 2 && says(dialled).startsWith(`fill ${BOX} ← 7 chars by keystrokes, twice (the first typing left "+1 5551234") → value "+1 5551234"`), `${says(dialled)} · ${JSON.stringify(prefixed.sent)}`)
  const deaf = await stage('deaf', box('old words'), { ...AT_ONCE, ignores: true })
  const grown = await deaf.fill('echo five')
  check('a field that never obeys select-all holds the text twice after the second typing: the answer is a failure that says what the field holds', grown.outcome === 'failed' && typings(deaf.sent) === 2 && grown.result === `fill failed: "echo five" was typed into ${BOX} by keystrokes twice and the field holds "old wordsecho fiveecho five" — click the field, then send key cmd+a and type the text as separate calls`, `${grown.result} · ${JSON.stringify(deaf.sent)}`)
  const doubling = await stage('doubling', box('abc'), { ...AT_ONCE, rewrite: typed => `${typed}${typed}` })
  const doubled = await doubling.fill('xyz')
  check('a value as long as what the field held and the text together, without being the one with the other in it, is answered as before', doubled.outcome === 'succeeded' && typings(doubling.sent) === 1 && says(doubled).startsWith(`fill ${BOX} ← 3 chars by keystrokes → value "xyzxyz"`), `${says(doubled)} · ${JSON.stringify(doubling.sent)}`)
}

section('an editor whose select-all takes only the line at the caret, as the Lexical playground on macOS does: the other lines it keeps are seen, and the fill is never answered as done while they stand')
{
  const WELCOME = 'Welcome to the playground\nIn case you were wondering\nThe playground is a demo'
  const editor = (value: string): Node => field('AXTextArea', 'Editor', value)
  const twice = await stage('line-twice', editor(WELCOME), { ...AT_ONCE, lineAt: 1, wholeOnSecond: true })
  const filled = await twice.fill('second longer note here')
  check('the field holds the text alone after a second typing with select-all pressed twice', filled.held === 'second longer note here', JSON.stringify(filled.held))
  check('the answer says it was typed twice, how, and what the first typing left', filled.outcome === 'succeeded' && says(filled).startsWith('fill AXTextArea "Editor" ← 23 chars by keystrokes, twice with select-all pressed twice (the first typing left "Welcome to the playground\\nsecond longer note here\\nThe playground is a demo") → value "second longer note here"'), says(filled))
  check('the second typing has two select-alls of its own and no second click', JSON.stringify(twice.sent) === JSON.stringify(['click', 'select all', 'type second longer note here', 'select all', 'select all', 'type second longer note here']), JSON.stringify(twice.sent))
  const stuck = await stage('line-never', editor(WELCOME), { ...AT_ONCE, lineAt: 1 })
  const kept = await stuck.fill('second longer note here')
  check('where select-all takes one line however often it is pressed, the fill is a failure that says what the field holds', kept.outcome === 'failed' && typings(stuck.sent) === 2 && kept.result.startsWith('fill failed: "second longer note here" was typed into AXTextArea "Editor" by keystrokes twice and the field holds "Welcome to the playground\\nsecond longer note here\\nThe playground is a demo" — '), `${kept.result} · ${JSON.stringify(stuck.sent)}`)
  const blank = await stage('line-blank', editor('An older line\n'), { ...AT_ONCE, lineAt: 0 })
  const trailed = await blank.fill('second longer note here')
  check('an editor that keeps a blank last line of its own has kept no line of text: the fill is typed once and answered done with what the field holds', trailed.outcome === 'succeeded' && typings(blank.sent) === 1 && trailed.held === 'second longer note here\n', `${says(trailed)} · ${JSON.stringify(blank.sent)}`)
  const leading = await stage('line-blank-first', editor('\nAn older line'), { ...AT_ONCE, lineAt: 1, wholeOnSecond: true })
  const led = await leading.fill('second longer note here')
  check('a blank line that stands before the text is one the old text left, as on the Lexical playground: the text is typed once more after two select-alls and the field holds it alone', led.held === 'second longer note here' && led.outcome === 'succeeded' && typings(leading.sent) === 2 && says(led).startsWith('fill AXTextArea "Editor" ← 23 chars by keystrokes, twice with select-all pressed twice (the first typing left "\\nsecond longer note here")'), `${says(led)} · ${JSON.stringify(leading.sent)} · ${JSON.stringify(led.held)}`)
}

section('an interrupt while the text waits ends the fill before any of it is typed')
{
  const stopped = await stage('interrupted', box(' mend'), SLOW, 'darwin', { interruptAfterMs: 50 })
  const halted = await stopped.fill('basho poems')
  check('the field holds what it held, and the answer is the interrupt\'s own sentence', halted.held === ' mend' && halted.outcome === 'failed' && halted.result === 'fill interrupted by the operator — the act in flight ended, held keys and buttons were released, nothing further was done', `${halted.result} · ${JSON.stringify(halted.held)}`)
}

section('a page that never obeys in time: after the second typing the fill is answered as it stands, never as done')
{
  const never = await stage('never', box(' mend'), { obeysAfterMs: BUSY, early: [3, 1] })
  const filled = await never.fill('basho poems')
  check('the answer is a failure that says what was typed, how often, and what the field holds', filled.outcome === 'failed' && filled.result === `fill failed: "basho poems" was typed into ${BOX} by keystrokes twice and the field holds "asho poems" — click the field, then send key cmd+a and type the text as separate calls`, filled.result)
  check('the text was typed twice and never a third time', typings(never.sent) === 2 && filled.held === 'asho poems', `${JSON.stringify(never.sent)} · ${JSON.stringify(filled.held)}`)
  const lines = await stage('lines', field('AXTextArea', 'Comment', ''), { obeysAfterMs: BUSY, early: [3] })
  const broken = await lines.fill('first line\nsecond')
  check('a text that carries a line break is never typed twice, since its keys can act on the page: the missing start is answered at once', broken.outcome === 'failed' && typings(lines.sent) === 1 && broken.result.startsWith('fill failed: "first line\\nsecond" was typed into AXTextArea "Comment" by keystrokes and the field holds "st line\\nsecond" — '), `${broken.result} · ${JSON.stringify(lines.sent)}`)
}

section('the value an application reports can arrive after the keys: it is read again for a moment before anything is concluded')
{
  const lagging = await stage('lagging', box(' mend'), { ...SLOW, shownAfterMs: 150 })
  const filled = await lagging.fill('basho poems')
  check('a whole text whose value shows 150 ms late is answered once it shows, with one typing', filled.outcome === 'succeeded' && typings(lagging.sent) === 1 && says(filled).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "basho poems"`), `${says(filled)} · ${JSON.stringify(lagging.sent)}`)
  const laggingShort = await stage('lagging-short', box(' mend'), { obeysAfterMs: BUSY, early: [3, 0], shownAfterMs: 150 })
  const mended = await laggingShort.fill('basho poems')
  check('a missing start whose value shows 150 ms late is still seen and put right', mended.held === 'basho poems' && mended.outcome === 'succeeded' && typings(laggingShort.sent) === 2 && says(mended).includes('by keystrokes, twice (the first typing left "ho poems")'), `${says(mended)} · ${JSON.stringify(laggingShort.sent)}`)
}

section('a field that takes the start of what is typed for itself is not a lost start')
{
  const chips = await stage('chips', box(''), { ...AT_ONCE, rewrite: typed => typed.slice(typed.lastIndexOf(', ') + 2) })
  const sentTo = await chips.fill('alice@example.com, bob@example.com')
  check('a field that turns what stands before a comma into a chip is typed into once and answered with what it holds, as before', sentTo.outcome === 'succeeded' && typings(chips.sent) === 1 && says(sentTo).startsWith(`fill ${BOX} ← 34 chars by keystrokes → value "bob@example.com"`), `${says(sentTo)} · ${JSON.stringify(chips.sent)}`)
  const heading = await stage('heading', field('AXTextArea', 'Body', ''), { ...AT_ONCE, rewrite: typed => typed.replace(/^# /, '') })
  const titled = await heading.fill('# Title')
  check('an editor that makes a heading of a typed mark the same', titled.outcome === 'succeeded' && typings(heading.sent) === 1 && says(titled).startsWith('fill AXTextArea "Body" ← 7 chars by keystrokes → value "Title"'), `${says(titled)} · ${JSON.stringify(heading.sent)}`)
  const dialling = await stage('dialling', box(''), { ...AT_ONCE, rewrite: typed => typed.replace(/^\+1/, '') })
  const phoned = await dialling.fill('+15551234567')
  check('a field that cuts inside a word by a rule of its own is typed into once more, holds the same both times, and is answered with what it holds', phoned.outcome === 'succeeded' && typings(dialling.sent) === 2 && says(phoned).startsWith(`fill ${BOX} ← 12 chars by keystrokes, twice (the first typing left "5551234567") → value "5551234567"`), `${says(phoned)} · ${JSON.stringify(dialling.sent)}`)
}

section('what a keystroke fill did before, it does as before')
{
  const upper = await stage('upper', box('old'), { ...AT_ONCE, rewrite: typed => typed.toUpperCase() })
  const shouted = await upper.fill('abc')
  check('a field that rewrites what is typed is typed into once and answered with the value it holds', shouted.outcome === 'succeeded' && typings(upper.sent) === 1 && says(shouted).startsWith(`fill ${BOX} ← 3 chars by keystrokes → value "ABC"`), `${says(shouted)} · ${JSON.stringify(upper.sent)}`)
  const mask = await stage('mask', box(''), { ...AT_ONCE, rewrite: typed => (typed.length === 10 ? `(${typed.slice(0, 3)}) ${typed.slice(3, 6)}-${typed.slice(6)}` : typed) })
  const phone = await mask.fill('5551234567')
  check('a field that formats a number the same', phone.outcome === 'succeeded' && typings(mask.sent) === 1 && says(phone).startsWith(`fill ${BOX} ← 10 chars by keystrokes → value "(555) 123-4567"`), `${says(phone)} · ${JSON.stringify(mask.sent)}`)
  const completing = await stage('completing', box(''), { ...AT_ONCE, rewrite: typed => `${typed}pedia.org` })
  const completed = await completing.fill('wiki')
  check('a field that completes what is typed the same', completed.outcome === 'succeeded' && typings(completing.sent) === 1 && says(completed).startsWith(`fill ${BOX} ← 4 chars by keystrokes → value "wikipedia.org"`), `${says(completed)} · ${JSON.stringify(completing.sent)}`)
  const limited = await stage('limited', box(''), { ...AT_ONCE, rewrite: typed => typed.slice(0, 4) })
  const capped = await limited.fill('basho poems')
  check('a field that keeps only the first characters the same', capped.outcome === 'succeeded' && typings(limited.sent) === 1 && says(capped).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "bash"`), `${says(capped)} · ${JSON.stringify(limited.sent)}`)
  const secret = await stage('secret', field('AXTextField (AXSecureTextField)', 'Password', ''), SLOW)
  const hidden = await secret.fill('hunter2')
  check('a secure field that holds the focus is typed into once and is not read back, from the focus or from the target, which is asked once', hidden.outcome === 'succeeded' && typings(secret.sent) === 1 && secret.lookups.count === 1 && says(hidden).startsWith('fill AXTextField (AXSecureTextField) "Password" ← 7 chars by keystrokes → value not read back') && !hidden.result.includes('hunter2'), `${says(hidden)} · ${JSON.stringify(secret.sent)} · ${secret.lookups.count}`)
  const unfocused = await stage('unfocused', box('old', { focusOnClick: false }), AT_ONCE)
  const looked = await unfocused.fill('basho poems')
  check('where no element reports the focus the value is read back from the target, as before', looked.outcome === 'succeeded' && looked.held === 'basho poems' && says(looked).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "basho poems"`), `${says(looked)} · ${JSON.stringify(looked.held)}`)
  const elsewhere = await stage('elsewhere', box('old', { focusOnClick: false }), AT_ONCE, 'darwin', { beside: [{ role: 'AXTextField', title: 'Another field', value: 'not this one', focused: true, frame: { x: 300, y: 400, width: 400, height: 30 } }] })
  const kept = await elsewhere.fill('basho poems')
  check('a text field that holds the focus somewhere else is not taken for the field: the value read back is the target\'s', kept.outcome === 'succeeded' && typings(elsewhere.sent) === 1 && says(kept).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "basho poems"`), `${says(kept)} · ${JSON.stringify(elsewhere.sent)}`)
  const around = await stage('around', box('old', { focusOnClick: false }), AT_ONCE, 'darwin', { pageFocused: true })
  const inside = await around.fill('basho poems')
  check('an element around the field that holds the focus and a value, but is no text field, is not taken for it either', inside.outcome === 'succeeded' && typings(around.sent) === 1 && says(inside).startsWith(`fill ${BOX} ← 11 chars by keystrokes → value "basho poems"`), `${says(inside)} · ${JSON.stringify(around.sent)}`)
  const settable = await stage('settable', box('old', { settable: true }), AT_ONCE)
  const set = await settable.fill('basho poems')
  check('a field that takes a value through the accessibility API gets no click and no key', set.outcome === 'succeeded' && settable.sent.length === 0 && says(set).startsWith(`fill ${BOX} ← 11 chars → value "basho poems"`), `${says(set)} · ${JSON.stringify(settable.sent)}`)
}

section('the wait is taken only where its cause is: on macOS, in a window that shows a page or may')
{
  for (const platform of ['linux', 'win32'] as const) {
    const off = await stage(`slow-${platform}`, box(' mend'), SLOW, platform)
    const filled = await off.fill('basho poems')
    console.log(`  ${platform}: the text started ${off.waits.join(', ')} ms after each select-all`)
    check(`${platform}: the text follows select-all at once, as before; on a page that answered late there too the missing start is seen and typed again`, filled.held === 'basho poems' && filled.outcome === 'succeeded' && typings(off.sent) === 2 && says(filled).includes('by keystrokes, twice (the first typing left "ho poems")') && off.waits[0]! < SLOW.obeysAfterMs, `${says(filled)} · ${JSON.stringify(off.sent)} · ${JSON.stringify(off.waits)}`)
  }
  const plain = await stage('native', box(' mend'), SLOW, 'darwin', { bundlePath: native })
  const direct = await plain.fill('basho poems')
  check('macOS, an application that is no web engine in a window the driver does not mark as a page: the text follows select-all at once, as before', direct.held === 'basho poems' && typings(plain.sent) === 2 && plain.waits[0]! < SLOW.obeysAfterMs, `${says(direct)} · ${JSON.stringify(plain.sent)} · ${JSON.stringify(plain.waits)}`)
  for (const [where, platform, shape] of [['linux', 'linux', {}], ['win32', 'win32', {}], ['macOS, an application that is no web engine', 'darwin', { bundlePath: native }]] as const) {
    const off = await stage(`kept-${platform}`, box('old words'), { ...AT_ONCE, ignores: true }, platform, shape)
    const added = await off.fill('echo five')
    check(`${where}: a field that holds what it held with the text added is typed into once and answered with what it holds, as before`, added.outcome === 'succeeded' && typings(off.sent) === 1 && says(added).startsWith(`fill ${BOX} ← 9 chars by keystrokes → value "old wordsecho five"`), `${says(added)} · ${JSON.stringify(off.sent)}`)
  }
  const shell = await stage('engine', box(' mend'), SLOW, 'darwin', { bundlePath: engine })
  const waited = await shell.fill('basho poems')
  check('macOS, a web engine application: the text waits', waited.held === 'basho poems' && typings(shell.sent) === 1 && shell.waits[0]! >= SLOW.obeysAfterMs, `${says(waited)} · ${JSON.stringify(shell.sent)} · ${JSON.stringify(shell.waits)}`)
  const safari = await stage('surface', box(' mend'), SLOW, 'darwin', { bundlePath: native, surface: true })
  const paged = await safari.fill('basho poems')
  check('macOS, an application that is no web engine in a window the driver marks as showing a page: the text waits', paged.held === 'basho poems' && typings(safari.sent) === 1 && safari.waits[0]! >= SLOW.obeysAfterMs, `${says(paged)} · ${JSON.stringify(safari.sent)} · ${JSON.stringify(safari.waits)}`)
  const unknown = await stage('unknown', box(' mend'), SLOW, 'darwin')
  const careful = await unknown.fill('basho poems')
  check('macOS, an application of unknown kind: the text waits', careful.held === 'basho poems' && typings(unknown.sent) === 1 && unknown.waits[0]! >= SLOW.obeysAfterMs, `${says(careful)} · ${JSON.stringify(unknown.sent)} · ${JSON.stringify(unknown.waits)}`)
}

asPlatform(hostPlatform)
finish('prove-computer-fill-keys')
