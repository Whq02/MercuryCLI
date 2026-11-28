import { createHash } from 'node:crypto'
import type { DesktopApplication, DesktopBounds, DesktopCapture, DesktopDisplay, DesktopPoint, DesktopTree, DesktopTreeElement } from '../../integrations/desktop/driver.js'
import type { ScreenMap } from '../../integrations/desktop/desktopSession.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'

export type { ScreenMap }

type PixelOutside = { outside: true; imageWidth: number; imageHeight: number }

export function isPixelOutside(value: DesktopPoint | PixelOutside): value is PixelOutside {
  return 'outside' in value && value.outside === true
}

export function pointOfPixel(map: ScreenMap, x: number, y: number): DesktopPoint | PixelOutside {
  const inside =
    Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < map.imageWidth && y < map.imageHeight
  if (!inside) return { outside: true, imageWidth: map.imageWidth, imageHeight: map.imageHeight }
  return {
    x: Math.min(map.originX + map.pointWidth - 1, Math.round(map.originX + (x * map.pointWidth) / map.imageWidth)),
    y: Math.min(map.originY + map.pointHeight - 1, Math.round(map.originY + (y * map.pointHeight) / map.imageHeight)),
  }
}

export function pixelOfPoint(map: ScreenMap, point: DesktopPoint): { x: number; y: number } {
  return {
    x: Math.round(((point.x - map.originX) * map.imageWidth) / map.pointWidth),
    y: Math.round(((point.y - map.originY) * map.imageHeight) / map.pointHeight),
  }
}

export function pixelOnScreen(map: ScreenMap, pixel: { x: number; y: number }): boolean {
  return pixel.x >= 0 && pixel.y >= 0 && pixel.x < map.imageWidth && pixel.y < map.imageHeight
}

export function boundsOfPixels(map: ScreenMap, region: { x: number; y: number; width: number; height: number }) {
  return {
    x: map.originX + region.x * map.pointWidth / map.imageWidth,
    y: map.originY + region.y * map.pointHeight / map.imageHeight,
    width: region.width * map.pointWidth / map.imageWidth,
    height: region.height * map.pointHeight / map.imageHeight,
  }
}

export function screenMapOfCapture(
  toolUseId: string,
  capture: Pick<DesktopCapture, 'display' | 'displayId' | 'originX' | 'originY' | 'capturedAt'>,
  display: Pick<DesktopDisplay, 'width' | 'height'>,
  image: { width: number; height: number },
): ScreenMap {
  return {
    toolUseId,
    display: capture.display,
    displayId: capture.displayId,
    originX: capture.originX,
    originY: capture.originY,
    pointWidth: display.width,
    pointHeight: display.height,
    imageWidth: image.width,
    imageHeight: image.height,
    capturedAt: capture.capturedAt,
  }
}

export function screenMapSizeWords(map: Pick<ScreenMap, 'imageWidth' | 'imageHeight' | 'pointWidth' | 'pointHeight'>): string {
  return `${map.imageWidth}×${map.imageHeight} px of ${map.pointWidth}×${map.pointHeight} pt`
}

interface OutlineElement extends DesktopTreeElement {
  ref: number
  sourceIndices: number[]
}

export interface DesktopOutline extends DesktopTree {
  elements: OutlineElement[]
  cut: string | null
}

export function interactiveRole(role: string): boolean {
  return /^(AX)?(Button|Cell|CheckBox|ColorWell|ComboBox|DateField|DisclosureTriangle|DockItem|Incrementor|Link|MenuButton|MenuItem|OutlineRow|PopUpButton|RadioButton|Row|ScrollBar|SearchField|Slider|Splitter|Tab|TextArea|TextField|ToggleButton|TreeItem)(?:$| \()/i.test(role)
}

export const FIELD_ROLES = /^(AX)?(TextField|TextArea|SearchField|SecureTextField|ComboBox|PopUpButton|MenuButton|CheckBox|RadioButton|Slider|DateField|TimeField|Incrementor|ToggleButton)(?:$| \()/i
function hasText(value: string | null): value is string {
  return value !== null && value.trim() !== ''
}

function visibleFrame(frame: DesktopBounds | null, bounds: DesktopBounds | null): boolean {
  if (frame === null) return true
  if (![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) || frame.width <= 0 || frame.height <= 0) return false
  return bounds === null || (frame.x < bounds.x + bounds.width && frame.x + frame.width > bounds.x && frame.y < bounds.y + bounds.height && frame.y + frame.height > bounds.y)
}

function textOf(element: DesktopTreeElement): string {
  return [element.title, element.value === element.title ? null : element.value].filter(value => value !== null).join(' ')
}

function mergedText(elements: DesktopTreeElement[]): DesktopTreeElement {
  const text = elements.map(textOf).join(' ').replace(/\s+/g, ' ').trim()
  const frames = elements.flatMap(element => element.frame ? [element.frame] : [])
  const left = Math.min(...frames.map(frame => frame.x))
  const top = Math.min(...frames.map(frame => frame.y))
  const right = Math.max(...frames.map(frame => frame.x + frame.width))
  const bottom = Math.max(...frames.map(frame => frame.y + frame.height))
  return { ...elements[0]!, title: text, value: null, frame: frames.length ? { x: left, y: top, width: right - left, height: bottom - top } : null }
}

export function outlineTree(tree: DesktopTree, bounds: DesktopBounds | null, options: { all?: boolean; root?: DesktopTreeElement; depth?: number; count?: number } = {}): DesktopOutline {
  const rows: OutlineElement[] = []
  const ancestors: Array<{ rawDepth: number; keptDepth: number; index: number; menu: boolean; value: string | null }> = []
  const sources = (options.root as OutlineElement | undefined)?.sourceIndices
  const start = sources?.[0] ?? (options.root ? tree.elements.indexOf(options.root) : 0)
  if (start < 0) return { ...tree, elements: [], cut: null }
  const rootDepth = options.root?.depth
  let previousParent = -2
  for (let index = start; index < tree.elements.length; index++) {
    const element = tree.elements[index]!
    if (rootDepth !== undefined && index > (sources?.at(-1) ?? start) && element.depth <= rootDepth) break
    while (ancestors.length && ancestors.at(-1)!.rawDepth >= element.depth) ancestors.pop()
    const parent = ancestors.at(-1)
    const menu = element.role === 'AXMenuBar' || parent?.menu === true
    const menuHidden = menu && (element.frame === null || element.frame.width <= 0 || element.frame.height <= 0)
    const visible = options.all || visibleFrame(element.frame, bounds)
    const duplicateText = !options.all && element.role === 'AXStaticText' && hasText(textOf(element)) && parent?.value === textOf(element)
    const keep = !menuHidden && visible && !duplicateText && (hasText(element.title) || hasText(element.value) || interactiveRole(element.role))
    const keptDepth = (parent?.keptDepth ?? -1) + (keep ? 1 : 0)
    const previous = rows.at(-1)
    const staticSibling = element.role === 'AXStaticText' && previous?.role === 'AXStaticText' && previousParent === (parent?.index ?? -1) && previous.sourceIndices.at(-1) === index - 1
    if (!menuHidden && visible && !duplicateText && staticSibling) {
      previous.sourceIndices.push(index)
      Object.assign(previous, mergedText(previous.sourceIndices.map(source => tree.elements[source]!)), { depth: previous.depth })
    } else if (keep) {
      rows.push({ ...element, depth: keptDepth, ref: rows.length + 1, sourceIndices: [index] })
      previousParent = parent?.index ?? -1
    }
    ancestors.push({ rawDepth: element.depth, keptDepth, index, menu, value: keep ? element.value : parent?.value ?? null })
  }
  const depth = options.depth ?? 12
  const count = options.count ?? 400
  const elements = rows.filter(row => row.depth <= depth).slice(0, count)
  const cut = elements.length !== rows.length
  return { ...tree, elements, truncated: tree.truncated || cut, cut: cut ? `the limit of ${count} elements or depth ${depth}` : null }
}

export function outlineRowWords(element: OutlineElement, map: ScreenMap | null = null, points = false): string {
  const parts = [`[${element.ref}]`, element.role]
  if (hasText(element.title)) parts.push(JSON.stringify(element.title))
  if (hasText(element.value) && element.value !== element.title) parts.push(JSON.stringify(element.value))
  if (points && element.frame && map) {
    const frame = element.frame
    const pixel = pixelOfPoint(map, { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 })
    if (pixelOnScreen(map, pixel)) parts.push(`(${pixel.x},${pixel.y})px`)
  }
  if (element.offscreen === true) parts.push('(scrolled out of view)')
  return `${'  '.repeat(element.depth)}${parts.join(' ')}`
}

function elementPaths(tree: DesktopTree): Array<{ path: string; counts: () => number[] }> {
  const ancestors: Array<{ depth: number; key: string; seen: Map<string, number>; children: { n: number }; counts: () => number[] }> = []
  const root = { seen: new Map<string, number>(), children: { n: 0 } }
  return tree.elements.map(element => {
    while (ancestors.length && ancestors.at(-1)!.depth >= element.depth) ancestors.pop()
    const parent = ancestors.at(-1)
    const shape = JSON.stringify([element.role, element.title, element.frame])
    const seen = parent?.seen ?? root.seen
    const siblings = parent?.children ?? root.children
    siblings.n += 1
    const ordinal = seen.get(shape) ?? 0
    seen.set(shape, ordinal + 1)
    const path = createHash('sha256').update(JSON.stringify([parent?.key, element.role, element.title, element.frame, ordinal])).digest('hex')
    const listedByScope = ancestors.length === 1
    const counts = (): number[] => [...(listedByScope ? [] : [seen.get(shape) ?? 1, siblings.n]), ...(parent?.counts() ?? [])]
    ancestors.push({ depth: element.depth, key: path, seen: new Map(), children: { n: 0 }, counts })
    return { path, counts }
  })
}

const AROUND_ROWS = 3
const TREE_REFS_KEPT = 2_000

function textsNear(tree: DesktopTree, index: number): string[][][] {
  return [-1, 1].map(step => {
    const found: string[][] = []
    for (let at = index + step; at >= 0 && at < tree.elements.length && found.length < AROUND_ROWS; at += step) {
      const words = [tree.elements[at]!.title, tree.elements[at]!.value].filter(hasText)
      if (words.length) found.push(words)
    }
    return found
  })
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function nameOf(element: DesktopTreeElement): string | null {
  const name = hasText(element.title) || FIELD_ROLES.test(element.role) ? element.title : element.value
  return hasText(name) ? JSON.stringify([element.role, name]) : null
}

function textsOf(tree: DesktopTree): string {
  return hashOf(tree.elements.flatMap(element => [element.title, element.value].filter(hasText)))
}

const PAGE_ROW = /^AX(?:Application|Window|WebArea)\b/

function containersOf(tree: DesktopTree, index: number): string {
  const above: Array<[string, string | null]> = []
  for (let at = index - 1, depth = tree.elements[index]!.depth; at >= 0 && depth > 0; at--) {
    const element = tree.elements[at]!
    if (element.depth >= depth) continue
    depth = element.depth
    if (!PAGE_ROW.test(element.role)) above.push([element.role, element.title])
  }
  return hashOf(above)
}

type TreeRefRow = { key: string; counts: number[]; around: string; beside: string; name: string | null; alone: string | null; texts: string }

function treeRefRows(tree: DesktopTree): (index: number) => TreeRefRow {
  const paths = elementPaths(tree)
  const texts = textsOf(tree)
  const named = new Map<string | null, number>()
  for (const element of tree.elements) named.set(nameOf(element), (named.get(nameOf(element)) ?? 0) + 1)
  return index => {
    const name = nameOf(tree.elements[index]!)
    const near = textsNear(tree, index)
    return { key: paths[index]!.path, counts: paths[index]!.counts(), around: hashOf([tree.elements[index]!.value, ...near]), beside: hashOf(near), name, alone: !tree.truncated && name !== null && named.get(name) === 1 ? containersOf(tree, index) : null, texts }
  }
}

const treeRefs = new OwnerScopedStore<{ next: number; read: number; window: string; refs: Map<number, TreeRefRow[]> }>({
  name: 'computer-tree-refs',
  create: () => ({ next: 1, read: 1, window: '', refs: new Map() }),
  dispose: state => { state.refs.clear() },
})
registerOwnerScopedStore(treeRefs)

function windowKey(app: DesktopApplication): string {
  return JSON.stringify([app.identity, app.pid, app.windowId, app.bounds])
}

function treeRefsOf(owner: OwnerKey, app: DesktopApplication) {
  const state = treeRefs.get(owner)
  if (state.window !== windowKey(app)) {
    state.window = windowKey(app)
    state.refs.clear()
  }
  return state
}

function keepRecentRefs(refs: Map<number, unknown>): void {
  for (const ref of refs.keys()) {
    if (refs.size <= TREE_REFS_KEPT) return
    refs.delete(ref)
  }
}

export function rememberTreeRefs(owner: OwnerKey, app: DesktopApplication, tree: DesktopTree, outline: DesktopOutline): void {
  const state = treeRefsOf(owner, app)
  if (outline.elements.length === 0) return
  state.read = state.next
  const row = treeRefRows(tree)
  for (const element of outline.elements) {
    element.ref = state.next++
    state.refs.set(element.ref, element.sourceIndices.map(row))
  }
  keepRecentRefs(state.refs)
}

export function addTreeRef(owner: OwnerKey, app: DesktopApplication, tree: DesktopTree, element: DesktopTreeElement): number | null {
  const index = tree.elements.indexOf(element)
  if (index < 0) return null
  const state = treeRefsOf(owner, app)
  const ref = state.next++
  state.refs.set(ref, [treeRefRows(tree)(index)])
  keepRecentRefs(state.refs)
  return ref
}

function refRows(owner: OwnerKey, app: DesktopApplication, tree: DesktopTree, ref: number): { matches: number[][]; changed: boolean } | null {
  const state = treeRefs.peek(owner)
  const keys = state?.window === windowKey(app) ? state.refs.get(ref) : undefined
  if (state === undefined || !keys?.length) return null
  const paths = elementPaths(tree)
  const texts = ref < state.read ? textsOf(tree) : null
  const rows = keys.map(entry => {
    const named = entry.alone !== null && !tree.truncated ? tree.elements.flatMap((element, index) => (nameOf(element) === entry.name ? [index] : [])) : []
    if (named.length === 1 && containersOf(tree, named[0]!) === entry.alone) return { indices: named, changed: false }
    const placed = paths.flatMap((row, index) => row.path === entry.key && row.counts().join(',') === entry.counts.join(',') ? [index] : [])
    if (texts !== null) return { indices: texts === entry.texts ? placed : [], changed: false }
    const changed = placed.some(index => {
      const near = textsNear(tree, index)
      return (tree.truncated && hashOf([tree.elements[index]!.value, ...near]) !== entry.around) || (nameOf(tree.elements[index]!) !== entry.name && hashOf(near) !== entry.beside)
    })
    return { indices: placed, changed }
  })
  return { matches: rows.map(row => row.indices), changed: rows.some(row => row.changed) }
}

export function treeRefChanged(owner: OwnerKey, app: DesktopApplication, tree: DesktopTree, ref: number): boolean {
  return refRows(owner, app, tree, ref)?.changed === true
}

export function resolveTreeRef(owner: OwnerKey, app: DesktopApplication, tree: DesktopTree, ref: number): DesktopTreeElement[] {
  const rows = refRows(owner, app, tree, ref)
  if (rows === null || rows.changed) return []
  const { matches } = rows
  if (matches.length === 1) return matches[0]!.map(index => tree.elements[index]!)
  if (matches.some(indices => indices.length !== 1)) return []
  const sourceIndices = matches.map(indices => indices[0]!)
  if (sourceIndices.some((index, offset) => offset > 0 && index !== sourceIndices[offset - 1]! + 1)) return []
  return [{ ...mergedText(sourceIndices.map(index => tree.elements[index]!)), sourceIndices, ref } as OutlineElement]
}
