#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-config-compact-tail-row')

let failures = 0
const rowHint = 'the "Recent turns kept on compact" row (configFoldRows in src/screen/settings/config/configRowsView.tsx) must stand beside the Auto-compact window row, show compactTailTokens of the global config (30k when unset), step it by 5,000 between 5,000 and 200,000 and write each step at once; getFoldTailTokenBudget in src/engine/compaction-window/autoFoldWindow.ts must read the same setting'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail ? `${detail} — ` : ''}${rowHint}`}`)
}

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const store = await import('../../src/screen/cockpit/settingsPopup.js')
const { configPopupRequest } = await import('../../src/commands/config/config.js')
const { CONFIG_POPUP_HINT, CONFIG_ROW_MARK } = await import('../../src/screen/settings/Config.js')
const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
enableConfigs()
const { getGlobalMercuryFile } = await import('../../src/platform/environment/env.js')
const { getFoldTailTokenBudget, foldTailBudgetAt, resolveAutoFoldWindow } = await import('../../src/engine/compaction-window/autoFoldWindow.js')

const COLS = 178
const ROWS = 51
const LEFT = 34
const TOP = 4
const ROW = 'Recent turns kept on compact'
const MODEL = 'claude-opus-4-8'

const innerRow = (m: Mounted, at: number): string => Array.from(m.lines()[TOP + 6 + at] ?? '').slice(LEFT + 2, LEFT + 108).join('').trim()
const firstRow = (m: Mounted): string => innerRow(m, 0)
const shown = (m: Mounted): string => firstRow(m).replace(`${CONFIG_ROW_MARK} ${ROW}`, '').trim()
const onDisk = (): number | undefined => {
  const file = getGlobalMercuryFile()
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { compactTailTokens?: number }).compactTailTokens : undefined
}

async function openPopup(): Promise<Mounted> {
  const element = React.createElement(
    AppStateProvider as never,
    {},
    React.createElement(ThemeProvider as never, {}, React.createElement(Box, { flexDirection: 'column', width: COLS, height: ROWS }, React.createElement(SettingsPopupSlot, { overlay: true }))),
  )
  const m = await mountOffscreen(element, COLS, ROWS)
  store.openSettingsPopup(configPopupRequest({ messages: [], options: {} } as never))
  await waitFor(() => m.screen().includes(CONFIG_POPUP_HINT), 4000)
  await settle(120)
  return m
}
async function selectRow(m: Mounted): Promise<void> {
  m.push('/')
  await settle(60)
  for (const ch of 'kept on compact') {
    m.push(ch)
    await settle(25)
  }
  await settle(100)
  m.push(KEY.down)
  await settle(120)
}
async function closeAndUnmount(m: Mounted): Promise<void> {
  m.push(KEY.esc)
  await settle(120)
  m.unmount()
  await settle(40)
}
async function openOn(saved: number | undefined): Promise<Mounted> {
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: saved }))
  const m = await openPopup()
  await selectRow(m)
  return m
}
async function press(m: Mounted, key: string, times: number): Promise<{ disk: Array<number | null>; words: string[] }> {
  const disk: Array<number | null> = []
  const words: string[] = []
  for (let n = 0; n < times; n++) {
    m.push(key)
    await settle(200)
    disk.push(onDisk() ?? null)
    words.push(shown(m))
  }
  return { disk, words }
}

console.log('§1 the row stands beside the Auto-compact window row and shows the setting')
{
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: undefined }))
  const m = await openPopup()
  const head = [0, 1, 2].map(at => innerRow(m, at))
  check('the list opens Auto-compact, Auto-compact window, then this row', head[0]!.startsWith(`${CONFIG_ROW_MARK} Auto-compact`) && head[1]!.startsWith('Auto-compact window') && head[2]!.startsWith(ROW), JSON.stringify(head))
  await closeAndUnmount(m)
  const found = await openOn(undefined)
  check('the row answers its search name', firstRow(found).startsWith(`${CONFIG_ROW_MARK} ${ROW}`), firstRow(found))
  check('an absent setting shows the default, 30k', shown(found) === '30k', firstRow(found))
  check('the row says what it is, what it costs and how to move it, in a sentence', /keeps word for word/.test(found.screen().replace(/\s+/g, ' ')) && /refills the context sooner/.test(found.screen().replace(/\s+/g, ' ')) && /move it by 5k/.test(found.screen().replace(/\s+/g, ' ')), found.screen().replace(/\s+/g, ' ').slice(0, 600))
  await closeAndUnmount(found)
  const saved = await openOn(45_000)
  check('a saved 45,000 shows 45k', shown(saved) === '45k', firstRow(saved))
  await closeAndUnmount(saved)
  const hand = await openOn(12_345)
  check('a hand-set value that is not a step shows as what it is', shown(hand) === '12.3k', firstRow(hand))
  await closeAndUnmount(hand)
}

console.log('§2 → and ← move it by 5,000 and each step is written at once')
{
  const m = await openOn(undefined)
  const up = await press(m, KEY.right, 3)
  check('→ walks 35k, 40k, 45k and the file holds each as it is shown', JSON.stringify(up.words) === JSON.stringify(['35k', '40k', '45k']) && JSON.stringify(up.disk) === JSON.stringify([35_000, 40_000, 45_000]), JSON.stringify(up))
  const down = await press(m, KEY.left, 5)
  check('← walks back through the default to 20k', JSON.stringify(down.words) === JSON.stringify(['40k', '35k', '30k', '25k', '20k']) && down.disk.at(-1) === 20_000, JSON.stringify(down))
  await closeAndUnmount(m)
  const floor = await openOn(10_000)
  const low = await press(floor, KEY.left, 3)
  check('it stops at 5,000', JSON.stringify(low.words) === JSON.stringify(['5k', '5k', '5k']) && low.disk.every(value => value === 5_000), JSON.stringify(low))
  await closeAndUnmount(floor)
  const ceiling = await openOn(195_000)
  const high = await press(ceiling, KEY.right, 2)
  check('it stops at 200,000', JSON.stringify(high.words) === JSON.stringify(['200k', '200k']) && high.disk.every(value => value === 200_000), JSON.stringify(high))
  await closeAndUnmount(ceiling)
}

console.log('§3 ↵ keeps the steps and esc takes them back; the fold reads what is kept')
{
  const dropped = await openOn(undefined)
  await press(dropped, KEY.right, 2)
  dropped.push(KEY.esc)
  await settle(200)
  check('esc takes the steps back: the file holds no setting again', onDisk() === undefined, String(onDisk() ?? null))
  dropped.unmount()
  await settle(40)
  const m = await openOn(undefined)
  await press(m, KEY.right, 2)
  m.push(KEY.enter)
  await settle(300)
  m.unmount()
  await settle(40)
  const window = resolveAutoFoldWindow(MODEL).window
  check(`after two steps up and ↵ the fold keeps what the curve gives 40,000 at the window of ${MODEL}`, onDisk() === 40_000 && getFoldTailTokenBudget(MODEL) === foldTailBudgetAt(window, 40_000) && getFoldTailTokenBudget(MODEL) > foldTailBudgetAt(window, 30_000), JSON.stringify({ disk: onDisk() ?? null, budget: getFoldTailTokenBudget(MODEL), window }))
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: undefined }))
  check('the absent setting keeps the default', getFoldTailTokenBudget(MODEL) === foldTailBudgetAt(window, 30_000), String(getFoldTailTokenBudget(MODEL)))
}

await releaseScratchHome(HOME)
if (failures > 0) {
  console.error(`\nprove-config-compact-tail-row: ${failures} FAILED`)
  process.exit(1)
}
console.log('\nprove-config-compact-tail-row: all green')
