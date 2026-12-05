import { KEY, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import type { LlmHostList, LlmHostListRow } from '../../src/models/llm-host/index.ts'

export const hostListSettled = (list: LlmHostList | undefined): list is LlmHostList => list !== undefined && list.groups.every(group => !/\breading\b/.test(group.status))
export const hostListRow = (list: LlmHostList | undefined, value: string): LlmHostListRow | undefined => list?.groups.flatMap(group => group.rows).find(row => row.value === value)
export const unsettled = (): Promise<never> => new Promise(() => {})
export const runningRow = (list: LlmHostList | undefined, id: string): LlmHostListRow | undefined => list?.groups.find(group => group.id === 'host:running')?.rows.find(row => row.value.endsWith(':' + id))
export const modelScreenSettled = (plan: { found: string }): boolean => !/^reading .*…$/m.test(plan.found)

export const cursorLine = (mounted: Mounted): string => mounted.lines().find(line => line.includes('❯')) ?? ''
export const searchLine = (mounted: Mounted): string => mounted.lines().find(line => /│\s+\/ /.test(line)) ?? ''
export const frameLine = (mounted: Mounted): string => {
  const all = mounted.lines()
  const top = all.findIndex(line => line.includes('Mercury · llmhost'))
  return (all[top + 1] ?? '').replace(/^\s*│\s?/, '').replace(/\s*│\s*$/, '')
}
export const lineShows = (mounted: Mounted, text: string): boolean => {
  const shown = frameLine(mounted).replace(/ ?…$/, '')
  return shown !== '' && text.startsWith(shown)
}

export async function hostListType(mounted: Mounted, text: string): Promise<boolean> {
  mounted.push(text[0]!)
  if (!await waitFor(() => searchLine(mounted).includes('/ ' + text[0]), 3000)) return false
  if (text.length > 1) mounted.push(text.slice(1))
  return waitFor(() => searchLine(mounted).includes('/ ' + text), 3000)
}

export async function hostListFocus(mounted: Mounted, want: () => boolean): Promise<boolean> {
  for (const key of [KEY.down, KEY.up]) {
    for (let moves = 0; moves < 120 && !want(); moves++) {
      const before = cursorLine(mounted) + frameLine(mounted)
      mounted.push(key)
      if (!await waitFor(() => cursorLine(mounted) + frameLine(mounted) !== before, 1500)) break
    }
  }
  return want()
}

const headingOf = (list: () => LlmHostList | undefined, id: string) => (): string => { const group = list()?.groups.find(entry => entry.id === id); return group ? group.name + (group.status ? ' · ' + group.status : '') : '\u0000' }

export async function hostListPick(mounted: Mounted, list: () => LlmHostList | undefined, value: string): Promise<boolean> {
  const owner = list()?.groups.find(group => group.rows.some(row => row.value === value))
  if (!owner) return false
  const on = (): boolean => lineShows(mounted, hostListRow(list(), value)?.line ?? '\u0000')
  if (!await hostListFocus(mounted, on)) {
    const heading = headingOf(list, owner.id)
    if (!await hostListFocus(mounted, () => lineShows(mounted, heading()))) return false
    mounted.push(KEY.right)
    if (!await hostListFocus(mounted, on)) return false
  }
  mounted.push(KEY.enter)
  return true
}

export async function hostListHeading(mounted: Mounted, list: () => LlmHostList | undefined, id: string): Promise<boolean> {
  const heading = headingOf(list, id)
  if (!await hostListFocus(mounted, () => lineShows(mounted, heading()))) return false
  mounted.push(KEY.enter)
  return true
}

export async function hostListOpen(mounted: Mounted, title: string): Promise<boolean> {
  if (!await hostListType(mounted, title)) return false
  if (!await hostListFocus(mounted, () => frameLine(mounted).startsWith(title) || cursorLine(mounted).includes(title))) return false
  mounted.push(KEY.enter)
  return true
}

export async function hostListShown(mounted: Mounted, ms = 15000): Promise<boolean> {
  return waitFor(() => /│\s+\/ /.test(searchLine(mounted)) && cursorLine(mounted) !== '' && !mounted.screen().includes('reading stock and prices'), ms)
}

export async function hostListAction(mounted: Mounted, group: string, name: string): Promise<boolean> {
  const on = (): boolean => cursorLine(mounted).includes(name)
  if (!await hostListFocus(mounted, on)) {
    if (!await hostListFocus(mounted, () => cursorLine(mounted).includes(group + ' ·'))) return false
    mounted.push(KEY.right)
    if (!await hostListFocus(mounted, on)) return false
  }
  mounted.push(KEY.enter)
  return true
}
