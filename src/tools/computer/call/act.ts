import { basename } from 'node:path'
import { pollUntil } from '../../../platform/async/deadline.js'
import { sleep } from '../../../platform/async/sleep.js'
import type {
  DesktopAnswer,
  DesktopApplication,
  DesktopDriver,
  DesktopError,
  DesktopModifier,
  DesktopPoint,
  DesktopTree,
  DesktopTreeElement,
} from '../../../integrations/desktop/driver.js'
import { isKeyChordRefusal, parseKeyChord } from '../keyChord.js'
import { bearsPage, contains, readObservation, withOrdinal } from '../fastRoad.js'
import { scrollsAtCentre, targetWords } from '../../kit/meta/computer.js'
import { dialogCounts, dialogKey } from '../waitCondition.js'
import {
  FIELD_VALUE_CHARS,
  FILE_CLOSE_MS,
  FILE_DIALOG_MS,
  FILE_KEY_GAP_MS,
  FILL_READ_GAP_MS,
  FILL_READ_MS,
  FILL_SELECT_MS,
  type Input,
  type ModelModifier,
  TREE_DEPTH_CAP,
  TREE_LIMIT_CAP,
  WAIT_CAP_MS,
  clamp,
} from './schema.js'
import type { ActPlan } from './plan.js'

function startWords(input: Input, centre?: { x: number; y: number }): string {
  if (scrollsAtCentre(input)) return `the centre of the last screenshot${centre ? ` (${centre.x}, ${centre.y})` : ''}`
  return input.ref !== undefined ? `ref:${input.ref}` : input.target ? targetWords(input.target) : `(${input.x}, ${input.y})`
}

function endWords(input: Input): string {
  return input.toTarget ? targetWords(input.toTarget) : `(${input.toX}, ${input.toY})`
}

export function pixelWordsOf(input: Input, point: DesktopPoint, plan: ActPlan): string {
  if (plan.target !== null && point === plan.target) return `${endWords(input)}`
  return `${startWords(input, plan.centre)}`
}

function modifierWords(modifiers: readonly ModelModifier[] | undefined): string {
  return modifiers && modifiers.length > 0 ? ` +${modifiers.join('+')}` : ''
}

export function actDetail(input: Input): string {
  switch (input.action) {
    case 'click':
    case 'doubleClick':
    case 'rightClick':
    case 'move':
      return ` ${startWords(input)}${modifierWords(input.modifiers)}`
    case 'drag':
      return ` ${startWords(input)} → ${endWords(input)}${modifierWords(input.modifiers)}`
    case 'scroll':
      return ` by ${input.dx ?? 0}, ${input.dy ?? 0} at ${startWords(input)}${modifierWords(input.modifiers)}`
    case 'focusApp':
      return ` ${input.focusApp?.name ?? ''}`
    case 'type':
      return ` ${(input.text ?? '').length} chars`
    case 'fill':
      return ` ${startWords(input)} ${(input.text ?? '').length} chars`
    case 'file':
      return ` ${startWords(input)} ← ${basename(input.path ?? '')}`
    case 'key':
    case 'hold':
      return ` ${input.key ?? ''}`
    default:
      return ''
  }
}

export function faultNote(note: string): string {
  if (!note.includes('\n') && !note.includes('Command failed:')) return note
  const lines = note.split('\n').map(line => line.trim())
  const head = lines[0]!.replace(/:?\s*Command failed:.*$/, '').trim()
  const reason = lines.find(line => /^[A-Za-z]*Error:\s/.test(line))?.replace(/^[A-Za-z]*Error:\s*/, '').replace(/\/[^\s'"`)]+/g, '<path>')
  const code = /\bcode:\s*'([^']+)'/.exec(note)?.[1]
  return `${head || 'the native reader failed'}${reason ? ` — ${reason}` : ''}${code ? ` (${code})` : ''}`.slice(0, 300)
}

export function faultText(action: string, error: DesktopError): string {
  return `${action} failed: ${faultNote(error.note)}${error.remedy ? ` — ${error.remedy}` : ''}`
}

export type ActWords = { ok: true; words: string } | { ok: false; aborted: boolean; text: string }

class ActRun {
  fault: ActWords | null = null
  constructor(
    readonly driver: DesktopDriver,
    readonly action: string,
    readonly signal: AbortSignal,
  ) {}

  async step<T>(answer: Promise<DesktopAnswer<T>>): Promise<T | null> {
    const settled = await answer
    if (settled.ok) return settled.value
    this.fault =
      settled.error.kind === 'aborted'
        ? { ok: false, aborted: true, text: '' }
        : { ok: false, aborted: false, text: faultText(this.action, settled.error) }
    return null
  }

  async tap(keys: string): Promise<boolean> {
    const chord = parseKeyChord(keys)
    if (isKeyChordRefusal(chord)) {
      this.fault = { ok: false, aborted: false, text: `${this.action} failed: ${chord.reason}` }
      return false
    }
    return (await this.step(this.driver.keyTap(chord.key, chord.modifiers, this.signal))) !== null
  }

  async down(modifiers: readonly DesktopModifier[]): Promise<boolean> {
    for (const modifier of modifiers) {
      if ((await this.step(this.driver.keyDown(modifier, this.signal))) === null) return false
    }
    return true
  }

  async up(modifiers: readonly DesktopModifier[]): Promise<boolean> {
    for (const modifier of [...modifiers].reverse()) {
      if ((await this.step(this.driver.keyUp(modifier, this.signal))) === null) return false
    }
    return true
  }

  failed(): ActWords {
    return this.fault ?? { ok: false, aborted: false, text: `${this.action} failed: the desktop driver answered nothing` }
  }
}

function scrolledWords(plan: ActPlan): string {
  return `${plan.scrolled ? ` · scrolled into view first (${plan.scrolled})` : ''}${plan.aimed ? ` · ${plan.aimed}` : ''}${plan.returned ? ` · ${plan.returned}` : ''}`
}

export function pointWords(point: DesktopPoint): string {
  return `(${point.x}, ${point.y}) pt`
}

export function pointsInWords(text: string): DesktopPoint[] {
  return [...text.matchAll(/\((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\) pt/g)].map(match => ({ x: Number(match[1]), y: Number(match[2]) }))
}

const PANEL_ROLE = /^AXSheet\b|^AXWindow \(AX(?:System)?Dialog\)$/
const TEXT_ENTRY_ROLE = /^AX(?:TextField|TextArea|ComboBox|SearchField)\b/

type FileDialog = 'none' | 'open' | 'field'
type DialogWait = FileDialog | 'unmet' | 'unread'

function fileDialogKeys(path: string): Array<{ key: string } | { text: string }> {
  if (process.platform === 'win32') return [{ text: path }, { key: 'Enter' }]
  return [{ key: process.platform === 'darwin' ? 'cmd+shift+g' : 'ctrl+l' }, { text: path }, { key: 'Enter' }]
}

function panelRole(): RegExp | undefined {
  return process.platform === 'darwin' ? PANEL_ROLE : undefined
}

async function readWindow(driver: DesktopDriver, signal: AbortSignal): Promise<DesktopTree | null> {
  const front = await driver.frontmostApplication()
  if (!front.ok) return null
  const tree = await driver.accessibilityTree(front.value, { depth: TREE_DEPTH_CAP, count: TREE_LIMIT_CAP, scope: 'window' }, signal)
  return tree.ok ? tree.value : null
}

function fileDialog(tree: DesktopTree, baseline: ReadonlyMap<string, number>): FileDialog {
  const role = panelRole()
  const counts = dialogCounts(tree, role)
  const grew = (key: string): boolean => (counts.get(key) ?? 0) > (baseline.get(key) ?? 0)
  if (![...counts.keys()].some(grew)) return 'none'
  if (role === undefined) return 'open'
  let panel: number | null = null
  for (const element of tree.elements) {
    if (panel !== null && element.depth <= panel) panel = null
    if (panel === null && role.test(element.role) && grew(dialogKey(element))) panel = element.depth
    else if (panel !== null && element.focused === true && TEXT_ENTRY_ROLE.test(element.role)) return 'field'
  }
  return 'open'
}

function pathTaken(): (state: FileDialog) => boolean {
  let ready = Date.now() + FILE_KEY_GAP_MS * 2
  let last: FileDialog | null = null
  return state => {
    if (state === 'open' && last !== 'open') ready = Math.max(ready, Date.now() + FILE_KEY_GAP_MS)
    const taken = state === 'none' ? last === 'none' : state === 'open' && Date.now() >= ready
    last = state
    return taken
  }
}

async function awaitDialog(driver: DesktopDriver, signal: AbortSignal, wanted: (state: FileDialog) => boolean, deadline: number, baseline: ReadonlyMap<string, number>): Promise<DialogWait> {
  let read = false
  return pollUntil<DialogWait, 'unmet' | 'unread', 'unmet' | 'unread'>(
    async () => {
      const tree = await readWindow(driver, signal)
      const state = tree === null ? null : fileDialog(tree, baseline)
      read ||= state !== null
      if (state !== null && wanted(state)) return state
      if (signal.aborted) return read ? 'unmet' : 'unread'
      return undefined
    },
    left => Math.min(100, left),
    Math.max(0, deadline - Date.now()),
    () => (read ? 'unmet' : 'unread'),
    { signal, onAbort: () => (read ? 'unmet' : 'unread') },
  )
}

async function performFile(driver: DesktopDriver, input: Input, plan: ActPlan, signal: AbortSignal): Promise<ActWords> {
  const run = new ActRun(driver, 'file', signal)
  const path = input.path!
  const mac = process.platform === 'darwin'
  const seen = (await readWindow(driver, signal)) ?? plan.beforeTree
  const before = seen ? dialogCounts(seen, panelRole()) : new Map<string, number>()
  if (signal.aborted) return { ok: false, aborted: true, text: '' }
  if ((await run.step(driver.click(plan.point!, 'left', 1, signal))) === null) return run.failed()
  const pause = clamp(input.durationMs ?? FILE_DIALOG_MS, 0, WAIT_CAP_MS)
  const up = (): Promise<DialogWait> => awaitDialog(driver, signal, state => state !== 'none', Date.now() + pause, before)
  const gone = (state: FileDialog): boolean => state === 'none'
  let opened = await up()
  if (opened !== 'unread' && opened !== 'unmet') {
    await sleep(FILE_KEY_GAP_MS, signal)
    if (mac) opened = await up()
  }
  if (opened === 'unread') return { ok: false, aborted: signal.aborted, text: `file failed: the window's tree could not be read, so whether ${startWords(input)} opened a file dialog is unknown — nothing typed; take a screenshot and drive the dialog with key and type` }
  if (opened === 'unmet') return { ok: false, aborted: signal.aborted, text: `file failed: ${startWords(input)} opened no file dialog within ${pause}ms — nothing typed; take a screenshot and re-issue` }
  if (opened === 'field') return { ok: false, aborted: false, text: `file failed: ${startWords(input)} opened a dialog whose focus is a text field (a Save panel or a form), not a file-open dialog — nothing typed; take a screenshot` }
  for (const [at, step] of fileDialogKeys(path).entries()) {
    if (at > 0) await sleep(FILE_KEY_GAP_MS, signal)
    if ('key' in step ? !(await run.tap(step.key)) : (await run.step(driver.typeText(step.text, {}, signal))) === null) return run.failed()
  }
  const closed = Date.now() + FILE_CLOSE_MS
  const taken = await awaitDialog(driver, signal, mac ? pathTaken() : gone, mac ? closed : Date.now() + FILE_KEY_GAP_MS * 2, before)
  if ((mac ? taken === 'open' : taken !== 'none') && !(await run.tap('Enter'))) return run.failed()
  const left = await awaitDialog(driver, signal, gone, closed, before)
  if (left === 'unread') return { ok: false, aborted: signal.aborted, text: `file failed: the window's tree could not be read after ${path}, so whether the dialog closed is unknown — take a screenshot` }
  if (left === 'unmet') return { ok: false, aborted: signal.aborted, text: `file failed: the file dialog is still open after ${path} — it may not accept that path; take a screenshot` }
  return { ok: true, words: `file ${startWords(input)} ← ${basename(path)} → ${pointWords(plan.point!)}${scrolledWords(plan)} · the dialog opened and closed` }
}

function shown(text: string): string {
  return JSON.stringify(text.length > FIELD_VALUE_CHARS ? `${text.slice(0, FIELD_VALUE_CHARS)}…` : text)
}

function valueWords(value: string | null): string {
  return value === null ? 'value not read back' : `value ${shown(value)}`
}

function typedInto(was: string | null, text: string, held: string): boolean {
  if (!was || held.length !== was.length + text.length) return false
  for (let at = held.indexOf(text); at >= 0; at = held.indexOf(text, at + 1)) if (held.slice(0, at) + held.slice(at + text.length) === was) return true
  return false
}

async function heldValue(driver: DesktopDriver, front: DesktopApplication, element: DesktopTreeElement, point: DesktopPoint, signal: AbortSignal): Promise<string | null> {
  const focused = (await readObservation(driver, signal, false, undefined, front)).tree?.focused
  if (focused && focused.value !== null && focused.value.length <= FIELD_VALUE_CHARS && focused.frame !== null && TEXT_ENTRY_ROLE.test(focused.role) && !focused.role.includes('Secure') && contains(focused.frame, point)) return focused.value
  if (!driver.readElement) return null
  const read = await driver.readElement(front, element, signal)
  return read.ok && read.value ? read.value.text : null
}

async function performFill(driver: DesktopDriver, input: Input, plan: ActPlan, front: DesktopApplication, signal: AbortSignal): Promise<ActWords> {
  const run = new ActRun(driver, 'fill', signal)
  const element = plan.beforeTree ? withOrdinal(plan.beforeTree, plan.element!) : plan.element!
  const text = input.text!
  if (driver.setValue && plan.beforeLimits === undefined) {
    const set = await run.step(driver.setValue(front, element, text, signal))
    if (set === null) return run.failed()
    if (set.set && (set.value === null || set.value === text)) return { ok: true, words: `fill ${startWords(input)} ← ${text.length} chars → ${valueWords(set.value)}${set.note ? ` · ${set.note}` : ''}${scrolledWords(plan)}` }
  }
  if ((await run.step(driver.click(plan.point!, 'left', 1, signal))) === null) return run.failed()
  const chord = process.platform === 'darwin' ? 'cmd+a' : 'ctrl+a'
  const typed = async (waitMs: number, selects = 1): Promise<{ held: string | null } | null> => {
    for (let pressed = 0; pressed < selects; pressed++) if (!(await run.tap(chord))) return null
    if (waitMs > 0) await sleep(waitMs, signal)
    if ((await run.step(driver.typeText(text, {}, signal))) === null) return null
    let held: string | null = null
    await pollUntil(async () => {
      held = await heldValue(driver, front, element, plan.point!, signal)
      return held === text || held === null ? true : undefined
    }, FILL_READ_GAP_MS, FILL_READ_MS, () => false, { signal, onAbort: () => false })
    return { held }
  }
  const short = (held: string): boolean => held !== '' && held !== text && text.endsWith(held)
  const done = (held: string | null, how: string): ActWords => ({ ok: true, words: `fill ${startWords(input)} ← ${text.length} chars by keystrokes${how} → ${valueWords(held)}${scrolledWords(plan)}` })
  const undone = (held: string, times: string): ActWords => ({ ok: false, aborted: false, text: `fill failed: ${shown(text)} was typed into ${startWords(input)} by keystrokes${times} and the field holds ${shown(held)} — click the field, then send key ${chord} and type the text as separate calls` })
  const paged = process.platform === 'darwin' && (plan.beforeTree === undefined || bearsPage(front, plan.beforeTree) !== false)
  const first = await typed(paged ? FILL_SELECT_MS : 0)
  if (first === null) return run.failed()
  const left = first.held
  const keptLines = (held: string): boolean => paged && !/[\n\t]/.test(text) && held.split('\n').some((row, at, rows) => rows.includes(text) && at !== rows.indexOf(text) && (row.trim() !== '' || at < rows.indexOf(text)))
  if (left !== null && keptLines(left)) {
    const whole = await typed(FILL_SELECT_MS * 2, 2)
    if (whole === null) return run.failed()
    return whole.held !== null && keptLines(whole.held) ? undone(whole.held, ' twice') : done(whole.held, `, twice with select-all pressed twice (the first typing left ${shown(left)})`)
  }
  if (left === null || !((short(left) && /[\p{L}\p{N}]$/u.test(text.slice(0, -left.length))) || (paged && typedInto(element.value, text, left)))) return done(left, '')
  if (/[\n\t]/.test(text)) return undone(left, '')
  const second = await typed(FILL_SELECT_MS * 2)
  if (second === null) return run.failed()
  const now = second.held
  return now !== null && now !== left && (short(now) || typedInto(left, text, now)) ? undone(now, ' twice') : done(now, `, twice (the first typing left ${shown(left)})`)
}

export async function performAct(driver: DesktopDriver, input: Input, plan: ActPlan, front: DesktopApplication, signal: AbortSignal): Promise<ActWords> {
  const run = new ActRun(driver, input.action, signal)
  if (signal.aborted) return { ok: false, aborted: true, text: '' }
  switch (input.action) {
    case 'file':
      return performFile(driver, input, plan, signal)
    case 'fill':
      return performFill(driver, input, plan, front, signal)
    case 'click':
    case 'doubleClick':
    case 'rightClick': {
      if (!(await run.down(plan.modifiers))) return run.failed()
      const button = input.action === 'rightClick' ? 'right' : 'left'
      const count = input.action === 'doubleClick' ? 2 : input.action === 'click' ? (input.count ?? 1) as 1 | 2 | 3 : 1
      if ((await run.step(driver.click(plan.point!, button, count, signal))) === null) return run.failed()
      if (!(await run.up(plan.modifiers))) return run.failed()
      return { ok: true, words: `${input.action} ${startWords(input)}${input.count && input.count > 1 ? ` ×${input.count}` : ''}${modifierWords(input.modifiers)} → ${pointWords(plan.point!)}${scrolledWords(plan)}` }
    }
    case 'move': {
      if ((await run.step(driver.mouseMove(plan.point!, signal))) === null) return run.failed()
      return { ok: true, words: `move ${startWords(input)} → ${pointWords(plan.point!)}${scrolledWords(plan)}` }
    }
    case 'drag': {
      if (!(await run.down(plan.modifiers))) return run.failed()
      if ((await run.step(driver.drag(plan.point!, plan.target!, 'left', signal))) === null) return run.failed()
      if (!(await run.up(plan.modifiers))) return run.failed()
      return {
        ok: true,
        words: `drag ${startWords(input)} → ${endWords(input)}${modifierWords(input.modifiers)} · ${pointWords(plan.point!)} → ${pointWords(plan.target!)}${scrolledWords(plan)}`,
      }
    }
    case 'scroll': {
      if (!(await run.down(plan.modifiers))) return run.failed()
      if ((await run.step(driver.scroll(plan.point!, input.dx ?? 0, input.dy ?? 0, signal))) === null) return run.failed()
      if (!(await run.up(plan.modifiers))) return run.failed()
      return {
        ok: true,
        words: `scroll ${startWords(input, plan.centre)} by ${input.dx ?? 0}, ${input.dy ?? 0}${modifierWords(input.modifiers)} → ${pointWords(plan.point!)}${scrolledWords(plan)}`,
      }
    }
    case 'type': {
      if ((await run.step(driver.typeText(input.text!, {}, signal))) === null) return run.failed()
      return { ok: true, words: `type ${input.text!.length} chars` }
    }
    case 'key': {
      if ((await run.step(driver.keyTap(plan.chord!.key, plan.chord!.modifiers, signal))) === null) return run.failed()
      return { ok: true, words: `key ${input.key}` }
    }
    case 'hold': {
      const chord = plan.chord!
      if (!(await run.down(chord.modifiers))) return run.failed()
      if ((await run.step(driver.keyDown(chord.key, signal))) === null) return run.failed()
      await sleep(input.durationMs!, signal)
      if (signal.aborted) return { ok: false, aborted: true, text: '' }
      if ((await run.step(driver.keyUp(chord.key, signal))) === null) return run.failed()
      if (!(await run.up(chord.modifiers))) return run.failed()
      return { ok: true, words: `hold ${input.key} ${input.durationMs}ms` }
    }
    default:
      return { ok: false, aborted: false, text: `${input.action} is not an act` }
  }
}
