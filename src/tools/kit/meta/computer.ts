import type { Input } from '../../computer/call/schema.js'
import type { ElementTarget } from '../../computer/fastRoad.js'
import type { WaitCondition } from '../../computer/waitCondition.js'
import { COMPUTER_TOOL_NAME } from '../names/computer.js'
import type { ToolMeta } from '../toolMeta.js'

type ComputerAction = Input['action']

export const READ_ACTIONS: ReadonlySet<string> = new Set(['screenshot', 'wait', 'cursor', 'displays', 'frontmost', 'tree'])
export const FACT_ACTIONS: ReadonlySet<string> = new Set(['cursor', 'displays', 'frontmost'])
export const TREE_READS: ReadonlySet<string> = new Set(['tree', 'find', 'fields'])

const ACT_FIELDS = ['settleMs', 'capture', 'region', 'label', 'verify']
const TARGET_FIELDS = ['target', 'ref', 'depth', 'limit']
export const ACTION_FIELDS: Readonly<Record<ComputerAction, readonly string[]>> = {
  screenshot: ['display', 'label', 'region', 'full', 'pixels', 'scale'],
  click: ['x', 'y', 'modifiers', 'count', ...TARGET_FIELDS, ...ACT_FIELDS],
  doubleClick: ['x', 'y', 'modifiers', ...TARGET_FIELDS, ...ACT_FIELDS],
  rightClick: ['x', 'y', 'modifiers', ...TARGET_FIELDS, ...ACT_FIELDS],
  move: ['x', 'y', ...TARGET_FIELDS, ...ACT_FIELDS],
  drag: ['x', 'y', 'toX', 'toY', 'toTarget', 'modifiers', ...TARGET_FIELDS, ...ACT_FIELDS],
  scroll: ['x', 'y', 'dx', 'dy', 'modifiers', ...TARGET_FIELDS, ...ACT_FIELDS],
  type: ['text', ...ACT_FIELDS],
  key: ['key', ...ACT_FIELDS],
  hold: ['key', 'durationMs', ...ACT_FIELDS],
  wait: ['durationMs', 'until', 'depth', 'limit', 'scope', 'capture', 'region', 'scale', 'label', 'full'],
  cursor: [],
  displays: [],
  frontmost: [],
  read: ['target', 'ref', 'clipboard', 'depth', 'limit'],
  focusApp: ['focusApp', 'capture', 'settleMs', 'label', 'full'],
  tree: ['depth', 'limit', 'scope', 'pixels', 'root', 'all', 'points'],
  find: ['target', 'depth', 'limit', 'scope', 'root', 'all', 'points'],
  sequence: ['steps', 'settleMs', 'capture', 'region', 'scale', 'label', 'full'],
  file: ['x', 'y', 'path', 'durationMs', ...TARGET_FIELDS, ...ACT_FIELDS],
  fill: ['text', ...TARGET_FIELDS, ...ACT_FIELDS],
  fields: ['depth', 'limit', 'scope', 'root', 'all', 'points'],
}

export function permissionAction(input: Input): ComputerAction {
  return input.action === 'read' || input.action === 'find' || input.action === 'fields' || (input.action === 'wait' && input.until !== undefined) ? 'tree' : input.action
}

export function scrollsAtCentre(input: Input): boolean {
  return input.action === 'scroll' && input.x === undefined && input.y === undefined && input.target === undefined && input.ref === undefined
}

export function settledInput(given: Input): { input: Input; ignored: string[] } {
  const action = given.action
  const input: Input = { ...given }
  const named = (['role', 'name', 'text'] as const).filter(key => given[key] !== undefined)
  if (action === 'find' && named.length > 0 && named.every(key => given.target?.[key] === undefined || given.target[key] === given[key])) {
    input.target = { ...given.target }
    for (const key of named) {
      input.target[key] = given[key]
      delete input[key]
    }
  }
  const ignored: string[] = []
  if (!READ_ACTIONS.has(action) && !TREE_READS.has(action) && action !== 'read') return { input, ignored }
  const taken = ACTION_FIELDS[action]
  const walks = action !== 'screenshot' && !FACT_ACTIONS.has(action) && (action !== 'wait' || input.until !== undefined)
  const waitCaptures = input.capture === true || (input.until !== undefined && input.capture !== false)
  for (const field of ['capture', 'full', 'pixels', 'scale', 'label', 'settleMs', 'verify', 'clipboard', 'depth', 'limit', 'scope', 'all', 'points'] as const) {
    if (input[field] === undefined) continue
    const unused =
      field === 'label' && action === 'wait' ? !waitCaptures
      : field === 'clipboard' ? input.clipboard === false && !taken.includes(field)
      : field === 'depth' || field === 'limit' ? !walks
      : field === 'scope' || field === 'all' || field === 'points' ? !walks && !taken.includes(field)
      : !taken.includes(field)
    if (!unused) continue
    delete input[field]
    ignored.push(field)
  }
  return { input, ignored }
}

export function targetWords(target: ElementTarget): string {
  return [target.role, target.name === undefined ? undefined : JSON.stringify(target.name), target.text === undefined ? undefined : `text=${JSON.stringify(target.text)}`, target.nth === undefined ? undefined : `nth=${target.nth}`].filter(Boolean).join(' ')
}

export function waitConditionWords(until: WaitCondition): string {
  if (until.title !== undefined) return `title ${JSON.stringify(until.title)}`
  if (until.url !== undefined) return `url ${JSON.stringify(until.url)}`
  if (until.dialog === true) return until.gone ? 'dialog gone' : 'dialog open'
  if (until.focus !== undefined) return `focus ${until.focus}`
  return `${until.gone ? 'gone' : 'found'} ${targetWords(until)}`
}

export const COMPUTER_TOOL_META: ToolMeta<Input> = {
  name: COMPUTER_TOOL_NAME,
  userFacingName: () => 'Computer',
  isReadOnly(input) {
    return input?.action !== undefined && input.action !== 'sequence' && READ_ACTIONS.has(permissionAction({ ...input, action: input.action }))
  },
}
