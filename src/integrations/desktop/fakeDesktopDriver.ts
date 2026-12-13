import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { pngChunk } from '../../platform/images/imageProcessorJs.js'
import { ansiToPng } from './ansiToPng.js'
import {
  TREE_UNANSWERED_REASON,
  desktopAbortedAnswer,
  displaysFingerprint,
  isDesktopKey,
  type DesktopActReceipt,
  type DesktopAnswer,
  type DesktopApplication,
  type DesktopBounds,
  type DesktopButton,
  type DesktopCapture,
  type DesktopCursor,
  type DesktopDisplay,
  type DesktopDisplays,
  type DesktopDriver,
  type DesktopDriverFacts,
  type DesktopError,
  type DesktopGrant,
  type DesktopHeld,
  type DesktopKeyReading,
  type DesktopModifier,
  type DesktopPermissions,
  type DesktopPoint,
  type DesktopScrollReceipt,
  type DesktopSessionKind,
  type DesktopTree,
  type DesktopTreeElement,
  type DesktopTreeLimits,
  type DesktopTypeOptions,
  type DesktopValueReceipt,
  type DesktopClickablePoint,
  type DesktopCompanionLaunch,
} from './driver.js'
import { COMPANION_MARK } from './companionWire.js'
import { GRANTS, SESSION_KINDS } from './nativeDriver.js'
import { bundleWebEngine } from './webEngine.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { sleep } from '../../platform/async/sleep.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

interface FakeTreeNode {
  role: string
  title?: string | null
  value?: string | null
  frame?: DesktopBounds | null
  children?: FakeTreeNode[]
  focused?: boolean
  actions?: string[]
  settable?: boolean
  wheel?: boolean
  visibleFrame?: DesktopBounds
  offscreen?: boolean
  clickablePoint?: DesktopPoint | null
  focusOnClick?: boolean
  unanswered?: boolean
}

interface FakeSceneSwitch {
  afterActs: number
  frontmost: DesktopApplication
}

interface FakeScene {
  displays: DesktopDisplay[]
  spanning?: boolean
  frontmost: DesktopApplication
  focusedWindow?: DesktopApplication
  cursor: DesktopPoint
  lines: string[]
  noise?: boolean
  switches: FakeSceneSwitch[]
  holdMs: number
  captureMs?: number
  holdClickUntilAbort?: number
  ownTerminal: DesktopApplication | null
  permissions: DesktopPermissions
  tree: FakeTreeNode[]
  keyLagMs?: number
  companion?: FakeCompanion
}

interface FakeCompanion {
  script: string
  state: string
}

interface FakeCompanionState {
  mark: DesktopPoint | null
  shown: boolean
  private: boolean
  keyAt: number | null
  taken: boolean
}

function readCompanionState(path: string): FakeCompanionState | null {
  let parsed: unknown
  try {
    const data = readFileSync(path, 'utf8')
    if (path.endsWith('.jsonl')) {
      const end = data.lastIndexOf('\n')
      if (end < 0) return null
      parsed = JSON.parse(data.slice(data.lastIndexOf('\n', end - 1) + 1, end))
    } else parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const mark = isRecord(parsed.mark) && finiteNumber(parsed.mark.x) && finiteNumber(parsed.mark.y) ? { x: parsed.mark.x, y: parsed.mark.y } : null
  return { mark, taken: parsed.taken === true, shown: parsed.shown === true, private: parsed.private === true, keyAt: finiteNumber(parsed.keyAt) ? parsed.keyAt : null }
}

const FAKE_DRIVER_VERSION = 'fixture'

const FAKE_SCENE_DEFAULT: FakeScene = {
  displays: [{ index: 0, id: 'fixture-1', originX: 0, originY: 0, width: 1440, height: 900, scale: process.platform === 'win32' ? 1 : 2, primary: true }],
  frontmost: { identity: 'com.example.TextEdit', name: 'TextEdit', pid: 4200, title: 'Untitled', bounds: { x: 100, y: 100, width: 800, height: 600 } },
  cursor: { x: 720, y: 450 },
  lines: ['Untitled — TextEdit', 'The quick brown fox jumps over the lazy dog.', 'A second line of the document.'],
  switches: [],
  holdMs: 0,
  ownTerminal: { identity: 'com.example.Terminal', name: 'Terminal', pid: 4100, title: 'mercury', windowId: '101', bounds: { x: 0, y: 700, width: 1440, height: 200 } },
  permissions: { session: 'desktop', screenCapture: 'granted', input: 'granted', reason: null },
  tree: [
    {
      role: 'AXWindow',
      title: 'Untitled',
      frame: { x: 100, y: 100, width: 800, height: 600 },
      children: [
        { role: 'AXToolbar', frame: { x: 100, y: 128, width: 800, height: 40 }, children: [{ role: 'AXButton', title: 'Bold', frame: { x: 112, y: 134, width: 28, height: 28 } }] },
        { role: 'AXScrollArea', frame: { x: 100, y: 168, width: 800, height: 532 }, children: [{ role: 'AXTextArea', value: 'The quick brown fox jumps over the lazy dog.\nA second line of the document.', frame: { x: 100, y: 168, width: 785, height: 532 } }] },
      ],
    },
    { role: 'AXMenuBar', frame: { x: 0, y: 0, width: 1440, height: 24 }, children: [{ role: 'AXMenuBarItem', title: 'File', frame: { x: 70, y: 0, width: 36, height: 24 }, children: [{ role: 'AXMenu', children: [{ role: 'AXMenuItem', title: 'Save' }] }] }] },
  ],
}

type FakeActKind =
  | 'capture'
  | 'accessibilityTree'
  | 'mouseMove'
  | 'mouseDown'
  | 'mouseUp'
  | 'click'
  | 'drag'
  | 'scroll'
  | 'keyTap'
  | 'keyDown'
  | 'keyUp'
  | 'typeText'
  | 'scrollToVisible'
  | 'setValue'
  | 'clickablePoint'
  | 'releaseAll'

type FakeActOutcome = 'done' | 'aborted'

interface FakeAct {
  act: FakeActKind
  at: number
  outcome: FakeActOutcome
  detail: Record<string, unknown>
}

type FakeSceneRead = { state: 'ok'; scene: FakeScene } | { state: 'unavailable'; note: string }

type FakeDesktopDriverResolution = { state: 'ok'; driver: FakeDesktopDriver } | { state: 'unavailable'; note: string }

const BUTTONS: readonly DesktopButton[] = ['left', 'right', 'middle']
const MODIFIERS: readonly DesktopModifier[] = ['shift', 'control', 'alt', 'super']
const SCENE_ACTS: ReadonlySet<FakeActKind> = new Set(['mouseMove', 'mouseDown', 'mouseUp', 'click', 'drag', 'scroll', 'keyTap', 'keyDown', 'keyUp', 'typeText', 'scrollToVisible', 'setValue'])
const GRANT_REMEDY = 'the fake driver reads its grants from the scene: set permissions.screenCapture and permissions.input to granted and permissions.session to desktop'
const ELEMENT_NOT_UNIQUE = 'the element is no longer unique in a complete window tree — read tree again'
const WHEEL_FAILED = 'the element has no scroll-into-view action and the wheel did not bring it into view'
const VALUE_UNSUPPORTED = 'the element does not accept a value through the accessibility API — type into it instead'
const SECURE_NOT_READ_BACK = 'a secure field is not read back'
const wheelWords = (x: number, y: number): string => `scrolled with the wheel at (${x}, ${y}) — the cursor moved`
const SCROLL_ACTION = 'AXScrollToVisible'
const VALUE_ROLES = /^AX(TextField|TextArea|SearchField|ComboBox)/
const CANVAS_BACKGROUND = Buffer.from([30, 30, 30, 255])
const TYPE_GAP_DEFAULT_MS = 4

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isText = (value: unknown): value is string => typeof value === 'string'

function boundsProblem(value: unknown, at: string): string | null {
  if (value === null) return null
  if (!isRecord(value)) return `${at} must be null or a record with x, y, width and height`
  for (const field of ['x', 'y', 'width', 'height']) {
    if (!finiteNumber(value[field])) return `${at}.${field} must be a finite number`
  }
  return null
}

function applicationProblem(value: unknown, at: string): string | null {
  if (!isRecord(value)) return `${at} must be a record with identity, name, pid, title and bounds`
  if (!isText(value.identity) || value.identity === '') return `${at}.identity must be a non-empty string`
  if (!isText(value.name) || value.name === '') return `${at}.name must be a non-empty string`
  if (!(value.pid === null || value.pid === undefined || finiteNumber(value.pid))) return `${at}.pid must be a number or null`
  if (!(value.title === null || value.title === undefined || isText(value.title))) return `${at}.title must be a string or null`
  if (!(value.windowId === null || value.windowId === undefined || (isText(value.windowId) && value.windowId !== ''))) return `${at}.windowId must be a non-empty string or null`
  if (!(value.tty === null || value.tty === undefined || (isText(value.tty) && value.tty !== ''))) return `${at}.tty must be a non-empty string or null`
  if (!(value.bundlePath === null || value.bundlePath === undefined || (isText(value.bundlePath) && value.bundlePath !== ''))) return `${at}.bundlePath must be a non-empty string or null`
  return boundsProblem(value.bounds ?? null, `${at}.bounds`)
}

function displayProblem(value: unknown, at: string, position: number): string | null {
  if (!isRecord(value)) return `${at} must be a display record`
  if (value.index !== position) return `${at}.index must be ${position} (the position in the list)`
  if (!isText(value.id) || value.id === '') return `${at}.id must be a non-empty string`
  for (const field of ['originX', 'originY']) {
    if (!finiteNumber(value[field])) return `${at}.${field} must be a finite number`
  }
  for (const field of ['width', 'height', 'scale']) {
    const number = value[field]
    if (!finiteNumber(number) || number <= 0) return `${at}.${field} must be a positive number`
  }
  if (typeof value.primary !== 'boolean') return `${at}.primary must be true or false`
  if (value.work !== undefined) {
    const problem = boundsProblem(value.work, `${at}.work`)
    if (problem !== null) return problem
  }
  return null
}

function treeProblem(value: unknown, at: string): string | null {
  if (!Array.isArray(value)) return `${at} must be a list of elements`
  for (let i = 0; i < value.length; i++) {
    const node: unknown = value[i]
    if (!isRecord(node)) return `${at}[${i}] must be an element record with a role`
    if (!isText(node.role) || node.role === '') return `${at}[${i}].role must be a non-empty string`
    if (!(node.title === null || node.title === undefined || isText(node.title))) return `${at}[${i}].title must be a string or null`
    if (!(node.value === null || node.value === undefined || isText(node.value))) return `${at}[${i}].value must be a string or null`
    const frame = boundsProblem(node.frame ?? null, `${at}[${i}].frame`)
    if (frame !== null) return frame
    if (node.actions !== undefined && !(Array.isArray(node.actions) && node.actions.every(isText))) return `${at}[${i}].actions must be a list of action names`
    if (node.settable !== undefined && typeof node.settable !== 'boolean') return `${at}[${i}].settable must be true or false`
    if (node.wheel !== undefined && typeof node.wheel !== 'boolean') return `${at}[${i}].wheel must be true or false`
    if (node.offscreen !== undefined && typeof node.offscreen !== 'boolean') return `${at}[${i}].offscreen must be true or false`
    if (node.focusOnClick !== undefined && typeof node.focusOnClick !== 'boolean') return `${at}[${i}].focusOnClick must be true or false`
    if (node.unanswered !== undefined && typeof node.unanswered !== 'boolean') return `${at}[${i}].unanswered must be true or false`
    if (node.clickablePoint !== undefined && node.clickablePoint !== null && !(isRecord(node.clickablePoint) && finiteNumber(node.clickablePoint.x) && finiteNumber(node.clickablePoint.y))) return `${at}[${i}].clickablePoint must be null or a point with x and y`
    if (node.children !== undefined) {
      const problem = treeProblem(node.children, `${at}[${i}].children`)
      if (problem !== null) return problem
    }
  }
  return null
}

function fakeSceneProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'the scene must be a JSON object'
  if (value.tree !== undefined) {
    const problem = treeProblem(value.tree, 'tree')
    if (problem !== null) return problem
  }
  if (value.displays !== undefined) {
    if (!Array.isArray(value.displays) || value.displays.length === 0) return 'displays must be a non-empty list'
    for (let i = 0; i < value.displays.length; i++) {
      const problem = displayProblem(value.displays[i], `displays[${i}]`, i)
      if (problem !== null) return problem
    }
  }
  if (value.frontmost !== undefined) {
    const problem = applicationProblem(value.frontmost, 'frontmost')
    if (problem !== null) return problem
  }
  if (value.focusedWindow !== undefined) {
    const problem = applicationProblem(value.focusedWindow, 'focusedWindow')
    if (problem !== null) return problem
  }
  if (value.cursor !== undefined) {
    if (!isRecord(value.cursor) || !finiteNumber(value.cursor.x) || !finiteNumber(value.cursor.y)) return 'cursor must be a record with finite x and y'
  }
  if (value.lines !== undefined) {
    if (!Array.isArray(value.lines) || !value.lines.every(isText)) return 'lines must be a list of strings'
  }
  if (value.noise !== undefined && typeof value.noise !== 'boolean') return 'noise must be true or false'
  if (value.spanning !== undefined && typeof value.spanning !== 'boolean') return 'spanning must be true or false'
  if (value.keyLagMs !== undefined && (!finiteNumber(value.keyLagMs) || value.keyLagMs < 0)) return 'keyLagMs must be a number of milliseconds, zero or more'
  if (value.companion !== undefined && !(isRecord(value.companion) && isText(value.companion.script) && value.companion.script !== '' && isText(value.companion.state) && value.companion.state !== '')) return 'companion must be a record with script (the stand-in bar to run) and state (the file it writes its pane to)'
  if (value.switches !== undefined) {
    if (!Array.isArray(value.switches)) return 'switches must be a list'
    for (let i = 0; i < value.switches.length; i++) {
      const entry: unknown = value.switches[i]
      if (!isRecord(entry)) return `switches[${i}] must be a record with afterActs and frontmost`
      if (!finiteNumber(entry.afterActs) || entry.afterActs < 0 || !Number.isInteger(entry.afterActs)) return `switches[${i}].afterActs must be a whole number`
      const problem = applicationProblem(entry.frontmost, `switches[${i}].frontmost`)
      if (problem !== null) return problem
    }
  }
  if (value.captureMs !== undefined && (!finiteNumber(value.captureMs) || value.captureMs < 0)) return 'captureMs must be a number of milliseconds, zero or more'
  if (value.holdMs !== undefined) {
    if (!finiteNumber(value.holdMs) || value.holdMs < 0) return 'holdMs must be a number of milliseconds, zero or more'
  }
  if (value.holdClickUntilAbort !== undefined && (!finiteNumber(value.holdClickUntilAbort) || !Number.isSafeInteger(value.holdClickUntilAbort) || value.holdClickUntilAbort < 1)) return 'holdClickUntilAbort must be a positive click number'
  if (value.ownTerminal !== undefined && value.ownTerminal !== null) {
    const problem = applicationProblem(value.ownTerminal, 'ownTerminal')
    if (problem !== null) return problem
  }
  if (value.permissions !== undefined) {
    const permissions = value.permissions
    if (!isRecord(permissions)) return 'permissions must be a record with session, screenCapture, input and reason'
    if (!isText(permissions.session) || !isOneOf(SESSION_KINDS, permissions.session)) return `permissions.session must be one of ${SESSION_KINDS.join(', ')}`
    for (const field of ['screenCapture', 'input']) {
      const grant = permissions[field]
      if (!isText(grant) || !isOneOf(GRANTS, grant)) return `permissions.${field} must be one of ${GRANTS.join(', ')}`
    }
    if (!(permissions.reason === null || permissions.reason === undefined || isText(permissions.reason))) return 'permissions.reason must be a string or null'
  }
  return null
}

function applicationFrom(value: Record<string, unknown>): DesktopApplication {
  const bounds = value.bounds
  const webEngine = isText(value.bundlePath) && value.bundlePath !== '' ? bundleWebEngine(value.bundlePath) : undefined
  return {
    identity: value.identity as string,
    name: value.name as string,
    pid: finiteNumber(value.pid) ? value.pid : null,
    title: isText(value.title) ? value.title : null,
    bounds: isRecord(bounds) ? { x: bounds.x as number, y: bounds.y as number, width: bounds.width as number, height: bounds.height as number } : null,
    windowId: isText(value.windowId) && value.windowId !== '' ? value.windowId : null,
    tty: isText(value.tty) && value.tty !== '' ? value.tty : null,
    ...(webEngine !== undefined ? { webEngine } : {}),
  }
}

function sceneFrom(value: Record<string, unknown>): FakeScene {
  const base = structuredClone(FAKE_SCENE_DEFAULT)
  if (Array.isArray(value.displays)) {
    base.displays = (value.displays as Array<Record<string, unknown>>).map(d => ({
      index: d.index as number,
      id: d.id as string,
      originX: d.originX as number,
      originY: d.originY as number,
      width: d.width as number,
      height: d.height as number,
      scale: d.scale as number,
      primary: d.primary as boolean,
      ...(isRecord(d.work) ? { work: { x: d.work.x as number, y: d.work.y as number, width: d.work.width as number, height: d.work.height as number } } : {}),
    }))
  }
  if (isRecord(value.frontmost)) base.frontmost = applicationFrom(value.frontmost)
  if (isRecord(value.focusedWindow)) base.focusedWindow = applicationFrom(value.focusedWindow)
  if (isRecord(value.cursor)) base.cursor = { x: value.cursor.x as number, y: value.cursor.y as number }
  if (Array.isArray(value.lines)) base.lines = [...(value.lines as string[])]
  if (typeof value.noise === 'boolean') base.noise = value.noise
  if (typeof value.spanning === 'boolean') base.spanning = value.spanning
  if (finiteNumber(value.keyLagMs)) base.keyLagMs = value.keyLagMs
  if (isRecord(value.companion)) base.companion = { script: value.companion.script as string, state: value.companion.state as string }
  if (Array.isArray(value.switches)) {
    base.switches = (value.switches as Array<Record<string, unknown>>).map(s => ({ afterActs: s.afterActs as number, frontmost: applicationFrom(s.frontmost as Record<string, unknown>) }))
  }
  if (finiteNumber(value.holdMs)) base.holdMs = value.holdMs
  if (finiteNumber(value.captureMs)) base.captureMs = value.captureMs
  if (finiteNumber(value.holdClickUntilAbort)) base.holdClickUntilAbort = value.holdClickUntilAbort
  if (value.ownTerminal === null) base.ownTerminal = null
  else if (isRecord(value.ownTerminal)) base.ownTerminal = applicationFrom(value.ownTerminal)
  if (isRecord(value.permissions)) {
    base.permissions = {
      session: value.permissions.session as DesktopSessionKind,
      screenCapture: value.permissions.screenCapture as DesktopGrant,
      input: value.permissions.input as DesktopGrant,
      reason: isText(value.permissions.reason) ? value.permissions.reason : null,
    }
  }
  if (Array.isArray(value.tree)) base.tree = structuredClone(value.tree as FakeTreeNode[])
  return base
}

function flattenTree(root: FakeTreeNode, limits: DesktopTreeLimits): DesktopTree {
  const elements: DesktopTreeElement[] = []
  let truncated = false
  let unanswered = false
  const stack: Array<{ node: FakeTreeNode; depth: number }> = [{ node: root, depth: 0 }]
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!
    if (elements.length >= limits.count) {
      truncated = true
      break
    }
    const frame = node.frame ?? null
    elements.push({ depth, role: node.role, title: isText(node.title) && node.title !== '' ? node.title : null, value: isText(node.value) && node.value !== '' ? node.value : null, frame: frame ? { ...frame } : null, ...(typeof node.focused === 'boolean' ? { focused: node.focused } : {}), ...(typeof node.offscreen === 'boolean' ? { offscreen: node.offscreen } : {}) })
    const children = node.children ?? []
    if (node.unanswered === true) {
      truncated = true
      unanswered ||= depth < limits.depth
    } else if (depth < limits.depth) {
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i]!, depth: depth + 1 })
    } else if (children.length > 0) {
      truncated = true
    }
  }
  return { elements, truncated, reason: unanswered ? TREE_UNANSWERED_REASON : null }
}

function readFakeScene(path: string): FakeSceneRead {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return { state: 'unavailable', note: `the scene file ${path} cannot be read (${(error as Error).message})` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { state: 'unavailable', note: `the scene file ${path} is not JSON (${(error as Error).message})` }
  }
  const problem = fakeSceneProblem(parsed)
  if (problem !== null) return { state: 'unavailable', note: `the scene file ${path} is malformed: ${problem}` }
  return { state: 'ok', scene: sceneFrom(parsed as Record<string, unknown>) }
}

export function fakeDesktopDriverFromEnvironment(): FakeDesktopDriverResolution {
  const scenePath = (flagEnv('MERCURY_DESKTOP_FAKE_SCENE') ?? '').trim()
  const logPath = (flagEnv('MERCURY_DESKTOP_FAKE_LOG') ?? '').trim()
  const log = logPath === '' ? null : logPath
  if (scenePath === '') return { state: 'ok', driver: new FakeDesktopDriver(FAKE_SCENE_DEFAULT, log) }
  const read = readFakeScene(scenePath)
  if (read.state === 'unavailable') return { state: 'unavailable', note: `MERCURY_DESKTOP_FAKE_SCENE: ${read.note}` }
  return { state: 'ok', driver: new FakeDesktopDriver(read.scene, log) }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function encodePng(pixels: Buffer, width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4
  const raw = Buffer.alloc(height * (1 + stride))
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (1 + stride) + 1, y * stride, (y + 1) * stride)
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 1 })), pngChunk('IEND', new Uint8Array(0))])
}

function pngDimensions(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

interface DecodedPng {
  width: number
  height: number
  pixels: Buffer
}

function decodePng(png: Buffer): DecodedPng {
  const size = pngDimensions(png)
  if (size === null) throw new Error('the glyph image is not a PNG')
  const parts: Buffer[] = []
  let offset = 8
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') parts.push(png.subarray(offset + 8, offset + 8 + length))
    if (type === 'IEND') break
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(parts))
  const stride = size.width * 4
  const pixels = Buffer.alloc(size.width * size.height * 4)
  for (let y = 0; y < size.height; y++) {
    const row = y * (1 + stride)
    if (raw[row] !== 0) throw new Error('the glyph image uses a row filter the fake driver does not read')
    raw.copy(pixels, y * stride, row + 1, row + 1 + stride)
  }
  return { width: size.width, height: size.height, pixels }
}

function paintMark(canvas: Buffer, width: number, height: number, origin: DesktopPoint, scale: number, at: DesktopPoint): void {
  const cell = COMPANION_MARK.cell * (process.platform === 'win32' ? 1 : scale)
  const colours = [COMPANION_MARK.first, COMPANION_MARK.second].map(hex => [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)])
  for (let row = 0; row < COMPANION_MARK.rows; row++) {
    for (let column = 0; column < COMPANION_MARK.columns; column++) {
      const colour = colours[(row + column) % 2]!
      const left = Math.round((at.x - origin.x) * scale + column * cell)
      const top = Math.round((at.y - origin.y) * scale + row * cell)
      for (let y = Math.max(0, top); y < Math.min(height, top + cell); y++) {
        for (let x = Math.max(0, left); x < Math.min(width, left + cell); x++) {
          const at4 = (y * width + x) * 4
          canvas.set(colour, at4)
          canvas[at4 + 3] = 255
        }
      }
    }
  }
}

function composeCapture(text: string, width: number, height: number, scale: number, noise = false, mark: { origin: DesktopPoint; at: DesktopPoint } | null = null): Buffer {
  const glyphs = decodePng(ansiToPng(text, { scale: Math.max(1, Math.round(scale)) }))
  const canvas = Buffer.alloc(width * height * 4)
  canvas.fill(CANVAS_BACKGROUND)
  if (noise) {
    let seed = 1
    for (let at = 0; at < canvas.length; at += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      canvas[at] = seed & 255
      canvas[at + 1] = (seed >>> 8) & 255
      canvas[at + 2] = (seed >>> 16) & 255
      canvas[at + 3] = 255
    }
  }
  const rows = Math.min(glyphs.height, height)
  const rowBytes = Math.min(glyphs.width, width) * 4
  for (let y = 0; y < rows; y++) glyphs.pixels.copy(canvas, y * width * 4, y * glyphs.width * 4, y * glyphs.width * 4 + rowBytes)
  if (mark !== null) paintMark(canvas, width, height, mark.origin, scale, mark.at)
  return encodePng(canvas, width, height)
}

const answer = <T>(value: T): DesktopAnswer<T> => ({ ok: true, value })
const refusal = <T>(error: DesktopError): DesktopAnswer<T> => ({ ok: false, error })
const titleOf = (node: FakeTreeNode): string | null => (isText(node.title) && node.title !== '' ? node.title : null)
const sceneNodes = (nodes: FakeTreeNode[]): FakeTreeNode[] => nodes.flatMap(node => [node, ...sceneNodes(node.children ?? [])])
const inputError = (note: string): DesktopError => ({ kind: 'input', note })
const grantHolds = (grant: DesktopGrant): boolean => grant === 'granted' || grant === 'not-required'
const inside = (point: DesktopPoint, bounds: DesktopBounds): boolean =>
  point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height
const pointError = (point: DesktopPoint): DesktopError | null =>
  isRecord(point) && finiteNumber(point.x) && finiteNumber(point.y) ? null : inputError(`a point needs finite x and y, not ${JSON.stringify(point)}`)
const buttonError = (button: DesktopButton): DesktopError | null => (BUTTONS.includes(button) ? null : inputError(`no such button: ${String(button)}`))
const keyError = (key: string): DesktopError | null => (isDesktopKey(key) ? null : inputError(`no such key: ${key}`))
const selectAllModifier = (): DesktopModifier => (process.platform === 'darwin' ? 'super' : 'control')

class FakeKeyboard {
  readonly ownKeyTimes: number[] = []
  readonly operatorKeyTimes: number[] = []
  onOwnKey: (() => void) | null = null

  constructor(private readonly scene: FakeScene) {}

  idleMs(): number | null {
    if (this.scene.keyLagMs === undefined) return null
    const now = performance.now()
    return now - Math.max(now - 60_000, ...this.ownKeyTimes.filter(at => at <= now), ...this.operatorKeyTimes)
  }

  pressOperatorKey(): number {
    const at = performance.now()
    this.operatorKeyTimes.push(at)
    return at
  }

  post(): void {
    if (this.scene.keyLagMs === undefined) return
    this.ownKeyTimes.push(performance.now() + this.scene.keyLagMs)
    this.onOwnKey?.()
  }

  async type(text: string, gapMs: number): Promise<void> {
    if (this.scene.keyLagMs === undefined) return
    const chars = [...text]
    for (const [i] of chars.entries()) {
      this.post()
      if (gapMs > 0 && i + 1 < chars.length) await sleep(gapMs)
    }
  }
}

class FakeDesktopDriver implements DesktopDriver {
  readonly kind = 'fake' as const
  readonly acts: FakeAct[] = []
  readonly scene: FakeScene
  private readonly logPath: string | null
  cursorAt: DesktopPoint
  sceneActs = 0
  captures = 0
  heldButtons: DesktopButton[] = []
  private heldKeys: string[] = []
  private typingInto: FakeTreeNode | null = null
  private selectedAll = false
  closed = false
  readonly keyboard: FakeKeyboard

  constructor(scene: FakeScene, log: string | null) {
    this.scene = structuredClone(scene)
    this.keyboard = new FakeKeyboard(this.scene)
    this.logPath = log
    this.cursorAt = { ...this.scene.cursor }
  }

  describe(): DesktopDriverFacts {
    return { kind: 'fake', version: FAKE_DRIVER_VERSION, platform: `${process.platform}-${process.arch}`, source: 'fake' }
  }

  async keyboardIdleMs(): Promise<DesktopKeyReading | null> {
    const idle = this.keyboard.idleMs()
    const state = this.scene.companion === undefined ? null : readCompanionState(this.scene.companion.state)
    if (state?.taken) {
      const last = this.keyboard.operatorKeyTimes.at(-1)
      return { operatorIdleMs: last === undefined ? 60_000 : performance.now() - last }
    }
    const keyAt = state?.keyAt ?? null
    if (idle === null || keyAt === null) return idle
    const idleMs = Math.max(0, Date.now() - keyAt)
    return idleMs < idle ? { idleMs, keyAt } : idle
  }

  companion(): DesktopCompanionLaunch | null {
    const companion = this.scene.companion
    return companion === undefined ? null : { command: process.execPath, args: [companion.script, companion.state] }
  }
  async permissions(): Promise<DesktopAnswer<DesktopPermissions>> {
    return answer({ ...this.scene.permissions })
  }

  permissionsNow(): DesktopAnswer<DesktopPermissions> {
    return answer({ ...this.scene.permissions })
  }

  async requestPermissions(): Promise<DesktopAnswer<DesktopPermissions>> {
    return answer({ ...this.scene.permissions })
  }

  async displays(): Promise<DesktopAnswer<DesktopDisplays>> {
    const displays = this.scene.displays.map(d => ({ ...d }))
    return answer({ displays, fingerprint: displaysFingerprint(displays), spanning: this.scene.spanning ?? true })
  }

  capture(display: number, signal: AbortSignal): Promise<DesktopAnswer<DesktopCapture>> {
    return fakeCapture.call(this, display, signal)
  }

  async frontmostApplication(): Promise<DesktopAnswer<DesktopApplication>> {
    let current = this.scene.focusedWindow ?? this.scene.frontmost
    for (const s of this.scene.switches) if (s.afterActs <= this.sceneActs) current = s.frontmost
    return answer({ ...current, bounds: current.bounds ? { ...current.bounds } : null })
  }

  async ownTerminalApplication(): Promise<DesktopAnswer<DesktopApplication | null>> {
    const terminal = this.scene.ownTerminal
    return answer(terminal ? { ...terminal, bounds: terminal.bounds ? { ...terminal.bounds } : null } : null)
  }

  accessibilityTree(app: DesktopApplication, limits: DesktopTreeLimits, signal: AbortSignal): Promise<DesktopAnswer<DesktopTree>> {
    return fakeAccessibilityTree.call(this, app, limits, signal)
  }

  async readElement(app: DesktopApplication, element: DesktopTreeElement, signal: AbortSignal): Promise<DesktopAnswer<import('./driver.js').DesktopFocusedText | null>> {
    const tree = await this.accessibilityTree(app, { depth: 128, count: 12000, scope: 'window' }, signal)
    if (!tree.ok) return tree
    const matches = tree.value.elements.filter(row => row.role === element.role && row.title === element.title && JSON.stringify(row.frame) === JSON.stringify(element.frame))
    if (tree.value.truncated || matches.length !== 1) return refusal(inputError(ELEMENT_NOT_UNIQUE))
    const selected = matches[0]!
    if (selected.role.includes('Secure')) return refusal(inputError('secure fields cannot be read'))
    let text = selected.value ?? ''
    if (selected.value === null && !/^AX(TextField|TextArea|SearchField)/.test(selected.role)) {
      const start = tree.value.elements.indexOf(selected)
      let end = start + 1
      while (end < tree.value.elements.length && tree.value.elements[end]!.depth > selected.depth) end++
      text = tree.value.elements.slice(start, end).filter(row => !row.role.includes('Secure')).map(row => row.title && row.value && row.title !== row.value ? `${row.title}: ${row.value}` : row.value ?? row.title ?? '').filter(Boolean).join('\n')
    }
    return answer({ text: text.slice(0, 20000), role: selected.role, title: selected.title, truncated: text.length > 20000 })
  }

  scrollToVisible(app: DesktopApplication, element: DesktopTreeElement, signal: AbortSignal): Promise<DesktopAnswer<DesktopScrollReceipt>> {
    return fakeScrollToVisible.call(this, app, element, signal)
  }

  async clickablePoint(app: DesktopApplication, element: DesktopTreeElement, signal: AbortSignal): Promise<DesktopAnswer<DesktopClickablePoint>> {
    const located = await this.locate(app, element, signal)
    if (!located.ok) return located
    const { node } = located.value
    if (node.clickablePoint === undefined) return refusal({ kind: 'unavailable', note: 'the scene names no clickable point for it' })
    this.record('clickablePoint', 'done', { app: app.identity, role: node.role, title: titleOf(node), point: node.clickablePoint })
    return answer(node.clickablePoint === null ? { point: null, road: null, note: 'UI Automation reports no clickable point for it and no point of its frame hits it (covered, or scrolled out of its pane)' } : { point: { ...node.clickablePoint }, road: 'native', note: null })
  }

  setValue(app: DesktopApplication, element: DesktopTreeElement, text: string, signal: AbortSignal): Promise<DesktopAnswer<DesktopValueReceipt>> {
    return fakeSetValue.call(this, app, element, text, signal)
  }

  async locate(app: DesktopApplication, element: DesktopTreeElement, signal: AbortSignal): Promise<DesktopAnswer<{ node: FakeTreeNode; window: FakeTreeNode | undefined }>> {
    const gate = this.actGate()
    if (gate !== null) return refusal(gate)
    const front = await this.frontmostApplication()
    if (!front.ok || front.value.identity !== app.identity) return refusal({ kind: 'display', note: `${app.name} is not the application in front of the fake scene` })
    if ((await this.hold(signal)) === 'aborted') return desktopAbortedAnswer()
    const window = this.scene.tree.find(node => node.role === 'AXWindow' && node.focused === true) ?? this.scene.tree.find(node => node.role === 'AXWindow' && node.title === app.title)
    const matches = sceneNodes(window ? [window] : this.scene.tree).filter(node => node.role === element.role && titleOf(node) === element.title && JSON.stringify(node.frame ?? null) === JSON.stringify(element.frame))
    const chosen = element.nth !== undefined ? matches[element.nth] : matches.length === 1 ? matches[0] : undefined
    if (chosen === undefined) return refusal(inputError(ELEMENT_NOT_UNIQUE))
    return answer({ node: chosen, window })
  }

  async cursor(): Promise<DesktopAnswer<DesktopCursor>> {
    return answer({ x: this.cursorAt.x, y: this.cursorAt.y, display: this.displayAt(this.cursorAt) })
  }

  async mouseMove(to: DesktopPoint, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = pointError(to)
    if (problem !== null) return refusal(problem)
    return this.act('mouseMove', { to: { ...to } }, signal, () => {
      this.cursorAt = { ...to }
      return { act: 'move', at: { ...to }, completedAt: Date.now() }
    })
  }

  async mouseDown(button: DesktopButton, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = buttonError(button)
    if (problem !== null) return refusal(problem)
    return this.act('mouseDown', { button }, signal, () => {
      if (!this.heldButtons.includes(button)) this.heldButtons.push(button)
      return { act: 'down', at: { ...this.cursorAt }, completedAt: Date.now() }
    })
  }

  async mouseUp(button: DesktopButton, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = buttonError(button)
    if (problem !== null) return refusal(problem)
    return this.act('mouseUp', { button }, signal, () => {
      this.heldButtons = this.heldButtons.filter(b => b !== button)
      return { act: 'up', at: { ...this.cursorAt }, completedAt: Date.now() }
    })
  }

  async click(at: DesktopPoint, button: DesktopButton, count: 1 | 2 | 3, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = pointError(at) ?? buttonError(button)
    if (problem !== null) return refusal(problem)
    if (count !== 1 && count !== 2 && count !== 3) return refusal(inputError(`a click count is 1, 2 or 3, not ${String(count)}`))
    return this.act('click', { at: { ...at }, button, count }, signal, () => {
      this.cursorAt = { ...at }
      const taker = sceneNodes(this.scene.tree).find(node => node.focusOnClick === true && node.frame && at.x >= node.frame.x && at.x <= node.frame.x + node.frame.width && at.y >= node.frame.y && at.y <= node.frame.y + node.frame.height)
      if (taker) {
        for (const node of sceneNodes(this.scene.tree)) if (!node.role.includes('Window') && node.focused) node.focused = false
        taker.focused = true
      }
      this.typingInto = sceneNodes(this.scene.tree).find(node => /^AX(TextField|TextArea|SearchField|ComboBox|SecureTextField)/.test(node.role) && node.frame !== undefined && node.frame !== null && inside(at, node.frame)) ?? null
      this.selectedAll = false
      return { act: 'click', at: { ...at }, completedAt: Date.now() }
    })
  }

  drag(from: DesktopPoint, to: DesktopPoint, button: DesktopButton, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    return fakeDrag.call(this, from, to, button, signal)
  }

  async scroll(at: DesktopPoint, deltaX: number, deltaY: number, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = pointError(at)
    if (problem !== null) return refusal(problem)
    if (!finiteNumber(deltaX) || !finiteNumber(deltaY)) return refusal(inputError(`scroll deltas must be finite numbers, not ${String(deltaX)}, ${String(deltaY)}`))
    return this.act('scroll', { at: { ...at }, deltaX, deltaY }, signal, () => {
      this.cursorAt = { ...at }
      return { act: 'scroll', at: { ...at }, completedAt: Date.now() }
    })
  }

  async keyTap(key: string, modifiers: DesktopModifier[], signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = keyError(key)
    if (problem !== null) return refusal(problem)
    for (const modifier of modifiers) if (!MODIFIERS.includes(modifier)) return refusal(inputError(`no such modifier: ${String(modifier)}`))
    return this.act('keyTap', { key, modifiers: [...modifiers] }, signal, () => {
      if (this.typingInto !== null && key === 'a' && modifiers.length === 1 && modifiers[0] === selectAllModifier()) this.selectedAll = true
      this.keyboard.post()
      return { act: 'keyTap', at: null, completedAt: Date.now() }
    })
  }

  async keyDown(key: string, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = keyError(key)
    if (problem !== null) return refusal(problem)
    return this.act('keyDown', { key }, signal, () => {
      if (!this.heldKeys.includes(key)) this.heldKeys.push(key)
      this.keyboard.post()
      return { act: 'keyDown', at: null, completedAt: Date.now() }
    })
  }

  async keyUp(key: string, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    const problem = keyError(key)
    if (problem !== null) return refusal(problem)
    return this.act('keyUp', { key }, signal, () => {
      this.heldKeys = this.heldKeys.filter(k => k !== key)
      this.keyboard.post()
      return { act: 'keyUp', at: null, completedAt: Date.now() }
    })
  }

  async typeText(text: string, options: DesktopTypeOptions, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
    if (!isText(text)) return refusal(inputError('the text to type must be a string'))
    if (text === '') {
      const receipt: DesktopActReceipt = { act: 'type', at: null, completedAt: Date.now() }
      return answer(receipt)
    }
    const gapMs = options.gapMs ?? TYPE_GAP_DEFAULT_MS
    return this.act('typeText', { text, gapMs }, signal, () => {
      if (this.typingInto !== null) {
        this.typingInto.value = this.selectedAll ? text : `${isText(this.typingInto.value) ? this.typingInto.value : ''}${text}`
        this.selectedAll = false
      }
      return { act: 'type', at: null, completedAt: Date.now() }
    }, () => this.keyboard.type(text, gapMs))
  }

  async held(): Promise<DesktopAnswer<DesktopHeld>> {
    return answer({ buttons: [...this.heldButtons], keys: [...this.heldKeys] })
  }

  async releaseAll(): Promise<DesktopAnswer<DesktopHeld>> {
    const released: DesktopHeld = { buttons: [...this.heldButtons].reverse(), keys: [...this.heldKeys].reverse() }
    this.heldButtons = []
    this.heldKeys = []
    this.record('releaseAll', 'done', { buttons: [...released.buttons], keys: [...released.keys] })
    return answer(released)
  }

  async close(): Promise<void> {
    await this.releaseAll()
    this.closed = true
  }

  private displayAt(point: DesktopPoint): number | null {
    for (const d of this.scene.displays) {
      if (inside(point, { x: d.originX, y: d.originY, width: d.width, height: d.height })) return d.index
    }
    return null
  }

  actGate(): DesktopError | null {
    if (this.closed) return { kind: 'unavailable', note: 'the fake desktop driver is closed' }
    const permissions = this.scene.permissions
    if (permissions.session !== 'desktop') return { kind: 'session', note: permissions.reason ?? `the session is ${permissions.session}, not a desktop` }
    if (!grantHolds(permissions.input)) return { kind: 'permission', note: `input control is not granted — ${permissions.reason ?? permissions.input}`, remedy: GRANT_REMEDY }
    return null
  }

  private async act(kind: FakeActKind, detail: Record<string, unknown>, signal: AbortSignal, body: () => DesktopActReceipt, during?: () => Promise<void>): Promise<DesktopAnswer<DesktopActReceipt>> {
    const gate = this.actGate()
    if (gate !== null) return refusal(gate)
    const heldClick = this.scene.holdClickUntilAbort
    const untilAbort = kind === 'click' && heldClick !== undefined && this.acts.filter(a => a.act === 'click').length + 1 === heldClick
    if ((await this.hold(signal, untilAbort)) === 'aborted') {
      this.record(kind, 'aborted', detail)
      return desktopAbortedAnswer()
    }
    if (during !== undefined) await during()
    const receipt = body()
    if (SCENE_ACTS.has(kind)) this.sceneActs += 1
    this.record(kind, 'done', detail)
    return answer(receipt)
  }

  hold(signal: AbortSignal, untilAbort = false, ms = this.scene.holdMs): Promise<FakeActOutcome> {
    if (signal.aborted) return Promise.resolve('aborted')
    if (!untilAbort && ms <= 0) return Promise.resolve('done')
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const onAbort = (): void => {
        if (timer !== null) stopTimeout(timer)
        resolve('aborted')
      }
      if (!untilAbort) {
        timer = startTimeout(() => {
          signal.removeEventListener('abort', onAbort)
          resolve('done')
        }, ms)
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  record(act: FakeActKind, outcome: FakeActOutcome, detail: Record<string, unknown>): void {
    const entry: FakeAct = { act, at: this.acts.length + 1, outcome, detail }
    this.acts.push(entry)
    if (this.logPath === null) return
    mkdirSync(dirname(this.logPath), { recursive: true })
    appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`)
  }
}

async function fakeAccessibilityTree(this: FakeDesktopDriver, app: DesktopApplication, limits: DesktopTreeLimits, signal: AbortSignal): Promise<DesktopAnswer<DesktopTree>> {
  if (this.closed) return refusal({ kind: 'unavailable', note: 'the fake desktop driver is closed' })
  if (!Number.isInteger(limits.depth) || limits.depth < 0 || !Number.isInteger(limits.count) || limits.count < 1) return refusal(inputError(`the tree limits must be a whole depth and a count of at least one, not ${JSON.stringify(limits)}`))
  const permissions = this.scene.permissions
  if (permissions.session !== 'desktop') return refusal({ kind: 'session', note: permissions.reason ?? `the session is ${permissions.session}, not a desktop` })
  if (!grantHolds(permissions.input)) return refusal({ kind: 'permission', note: `Accessibility is not granted — ${permissions.reason ?? permissions.input}`, remedy: GRANT_REMEDY })
  const front = await this.frontmostApplication()
  if (!front.ok || front.value.identity !== app.identity) return refusal({ kind: 'display', note: `${app.name} is not the application in front of the fake scene` })
  if ((await this.hold(signal)) === 'aborted') {
    this.record('accessibilityTree', 'aborted', { app: app.identity, ...limits })
    return desktopAbortedAnswer()
  }
  const focused = this.scene.tree.find(node => node.role === 'AXWindow' && node.focused === true)
  const window = focused ?? this.scene.tree.find(node => node.role === 'AXWindow' && node.title === app.title)
  let children = this.scene.tree
  if (limits.scope === 'window' && window) children = [window]
  else if (limits.scope === 'app' && window) children = [window, ...children.filter(node => node !== window && node.role !== 'AXMenuBar'), ...children.filter(node => node.role === 'AXMenuBar')]
  const focusPath = (nodes: FakeTreeNode[]): FakeTreeNode[] => {
    for (const node of nodes) {
      if (node.focused && !node.role.includes('Window')) return [node]
      const path = focusPath(node.children ?? [])
      if (path.length) return [node, ...path]
    }
    return []
  }
  const path = focusPath(children)
  const focus = path.at(-1)
  const tree = flattenTree(limits.observation && window ? window : { role: 'AXApplication', title: app.name, children }, limits)
  tree.focused = focus ? flattenTree(focus, { depth: 0, count: 1 }).elements[0]! : null
  if (limits.observation) {
    for (const node of path.filter(node => /\b(?:AXApplicationDialog|AXSheet)\b/.test(node.role))) {
      const element = flattenTree(node, { depth: 0, count: 1 }).elements[0]!
      if (!tree.elements.some(row => row.role === element.role && row.title === element.title && JSON.stringify(row.frame) === JSON.stringify(element.frame))) tree.elements.push(element)
    }
  }
  if (limits.scope === 'window' && window) tree.scope = 'window'
  this.record('accessibilityTree', 'done', { app: app.identity, ...limits, elements: tree.elements.length, truncated: tree.truncated })
  return answer(tree)
}

async function fakeCapture(this: FakeDesktopDriver, display: number, signal: AbortSignal): Promise<DesktopAnswer<DesktopCapture>> {
  if (this.closed) return refusal({ kind: 'unavailable', note: 'the fake desktop driver is closed' })
  const permissions = this.scene.permissions
  if (permissions.session !== 'desktop') return refusal({ kind: 'session', note: permissions.reason ?? `the session is ${permissions.session}, not a desktop` })
  if (!grantHolds(permissions.screenCapture)) return refusal({ kind: 'permission', note: `screen capture is not granted — ${permissions.reason ?? permissions.screenCapture}`, remedy: GRANT_REMEDY })
  const record = Number.isInteger(display) ? this.scene.displays[display] : undefined
  if (record === undefined) return refusal({ kind: 'display', note: `no display ${display} — the scene has ${this.scene.displays.length}` })
  if ((await this.hold(signal, false, this.scene.captureMs)) === 'aborted') {
    this.record('capture', 'aborted', { display })
    return desktopAbortedAnswer()
  }
  const width = Math.round(record.width * record.scale)
  const height = Math.round(record.height * record.scale)
  let png: Buffer
  try {
    const bar = this.scene.companion === undefined ? null : readCompanionState(this.scene.companion.state)
    const mark = bar !== null && bar.shown && !bar.private && bar.mark !== null ? { origin: { x: record.originX, y: record.originY }, at: bar.mark } : null
    png = composeCapture([...this.scene.lines, `acts ${this.sceneActs} · captures ${this.captures}`].join('\n'), width, height, record.scale, this.scene.noise === true, mark)
  } catch (error) {
    return refusal({ kind: 'defect', note: `the fake driver could not paint the capture: ${(error as Error).message}` })
  }
  this.captures += 1
  const size = pngDimensions(png) ?? { width, height }
  this.record('capture', 'done', { display, width: size.width, height: size.height })
  return answer({
    png,
    width: size.width,
    height: size.height,
    scale: record.scale,
    display: record.index,
    displayId: record.id,
    originX: record.originX,
    originY: record.originY,
    capturedAt: Date.now(),
  })
}

async function fakeScrollToVisible(this: FakeDesktopDriver, app: DesktopApplication, element: DesktopTreeElement, signal: AbortSignal): Promise<DesktopAnswer<DesktopScrollReceipt>> {
  const located = await this.locate(app, element, signal)
  if (!located.ok) return located
  const { node, window } = located.value
  const detail = { app: app.identity, role: node.role, title: titleOf(node) }
  const road = node.actions === undefined || node.actions.includes(SCROLL_ACTION) ? 'action' : 'wheel'
  const viewport = window?.frame ?? app.bounds
  if (road === 'wheel' && node.wheel === false) {
    this.record('scrollToVisible', 'done', { ...detail, scrolled: false, road })
    return answer({ scrolled: false, road: null, frame: node.frame ? { ...node.frame } : null, note: WHEEL_FAILED })
  }
  let at: DesktopPoint | null = null
  if (node.frame && viewport) {
    const below = node.frame.y < viewport.y || node.frame.y + node.frame.height > viewport.y + viewport.height || node.frame.height <= 1
    const beside = node.frame.x < viewport.x || node.frame.x + node.frame.width > viewport.x + viewport.width
    if (road === 'wheel' && (below || beside)) {
      at = { x: Math.round(Math.min(Math.max(node.frame.x + node.frame.width / 2, viewport.x + 2), viewport.x + viewport.width - 2)), y: Math.round(viewport.y + viewport.height / 2) }
      this.cursorAt = { ...at }
    }
    if (below) node.frame = { ...node.frame, y: Math.round(viewport.y + (viewport.height - node.frame.height) / 2) }
    if (beside) node.frame = { ...node.frame, x: Math.round(viewport.x + (viewport.width - node.frame.width) / 2) }
    if (node.visibleFrame && (below || beside || node.offscreen === true)) node.frame = { ...node.visibleFrame }
  }
  if (node.offscreen === true && node.visibleFrame) node.offscreen = false
  this.sceneActs += 1
  this.record('scrollToVisible', 'done', { ...detail, scrolled: true, road, frame: node.frame ?? null, ...(at ? { at } : {}) })
  return answer({ scrolled: true, road, frame: node.frame ? { ...node.frame } : null, note: at ? wheelWords(at.x, at.y) : null })
}

async function fakeSetValue(this: FakeDesktopDriver, app: DesktopApplication, element: DesktopTreeElement, text: string, signal: AbortSignal): Promise<DesktopAnswer<DesktopValueReceipt>> {
  if (!isText(text)) return refusal(inputError('the value to set must be a string'))
  const located = await this.locate(app, element, signal)
  if (!located.ok) return located
  const { node } = located.value
  const detail = { app: app.identity, role: node.role, title: titleOf(node), chars: text.length }
  const secure = node.role.includes('Secure')
  if (!(node.settable ?? VALUE_ROLES.test(node.role))) {
    this.record('setValue', 'done', { ...detail, set: false })
    return answer({ set: false, value: !secure && isText(node.value) && node.value !== '' ? node.value : null, note: VALUE_UNSUPPORTED })
  }
  node.value = text
  this.sceneActs += 1
  this.record('setValue', 'done', { ...detail, set: true })
  if (secure) return answer({ set: true, value: null, note: SECURE_NOT_READ_BACK })
  return answer({ set: true, value: text === '' ? null : text, note: null })
}

async function fakeDrag(this: FakeDesktopDriver, from: DesktopPoint, to: DesktopPoint, button: DesktopButton, signal: AbortSignal): Promise<DesktopAnswer<DesktopActReceipt>> {
  const problem = pointError(from) ?? pointError(to) ?? buttonError(button)
  if (problem !== null) return refusal(problem)
  const gate = this.actGate()
  if (gate !== null) return refusal(gate)
  this.cursorAt = { ...from }
  if (!this.heldButtons.includes(button)) this.heldButtons.push(button)
  const outcome = await this.hold(signal)
  this.heldButtons = this.heldButtons.filter(b => b !== button)
  if (outcome === 'aborted') {
    this.record('drag', 'aborted', { from: { ...from }, to: { ...to }, button })
    return desktopAbortedAnswer()
  }
  this.cursorAt = { ...to }
  this.sceneActs += 1
  this.record('drag', 'done', { from: { ...from }, to: { ...to }, button })
  const receipt: DesktopActReceipt = { act: 'drag', at: { ...to }, completedAt: Date.now() }
  return answer(receipt)
}
