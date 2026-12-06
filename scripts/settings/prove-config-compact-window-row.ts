#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-config-compact-window-row')

let failures = 0
const compactRowHint = 'the Auto-compact window row in src/screen/settings/Config.tsx must show and step the autoCompactWindow rung in the global config, and resolveAutoCompactWindow in src/engine/compaction/autoFold.ts must read the same setting'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${ok ? '' : ` — ${compactRowHint}`}`)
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

const COLS = 178
const ROWS = 51
const LEFT = 34
const TOP = 4
const ROW = 'Auto-compact window'
const RUNGS = ['auto', '100k', '200k', '300k', '400k', '500k', '600k', '700k', '800k', '900k', '1m']
const PENDING = ' · applies on ↵ or in 20s'

function firstRow(m: Mounted): string {
  const inner = Array.from(m.lines()[TOP + 6] ?? '').slice(LEFT + 2, LEFT + 108).join('')
  return inner.trim()
}
const shown = (m: Mounted): string => firstRow(m).replace(`${CONFIG_ROW_MARK} ${ROW}`, '').trim()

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
  for (const ch of 'compact window') {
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

console.log('§1 the /config row exists and shows the saved rung')
{
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: undefined }))
  const m = await openPopup()
  await selectRow(m)
  check('the row answers its search name', firstRow(m).startsWith(`${CONFIG_ROW_MARK} ${ROW}`), firstRow(m))
  check('an absent setting shows auto', shown(m) === 'auto', firstRow(m))
  await closeAndUnmount(m)
}
{
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: 500_000 }))
  const m = await openPopup()
  await selectRow(m)
  check('a saved 500k shows 500k', shown(m) === '500k', firstRow(m))
  await closeAndUnmount(m)
}

const { getGlobalMercuryFile } = await import('../../src/platform/environment/env.js')
const { setWindowRestForTests } = await import('../../src/screen/settings/config/usePendingWindow.js')
const REST_MS = 3_000
setWindowRestForTests(REST_MS)
const onDisk = (): number | undefined => {
  const file = getGlobalMercuryFile()
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { autoCompactWindow?: number }).autoCompactWindow : undefined
}
const rowHint = 'the Auto-compact window row (src/screen/settings/config/configRowsView.tsx, usePendingWindow.ts) must step in 100,000s from auto to 1,000,000, write nothing on a step, write on Enter at once, and write after 20 seconds of rest'
const told = (ok: boolean, seen: unknown): string => (ok ? JSON.stringify(seen) : `${JSON.stringify(seen)} — ${rowHint}`)
async function openOn(saved: number | undefined): Promise<Mounted> {
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: saved }))
  const m = await openPopup()
  await selectRow(m)
  return m
}
async function press(m: Mounted, key: string, times: number, gapMs = 200): Promise<{ disk: Array<number | null>; words: string[] }> {
  const disk: Array<number | null> = []
  const words: string[] = []
  for (let n = 0; n < times; n++) {
    m.push(key)
    await settle(gapMs)
    disk.push(onDisk() ?? null)
    words.push(shown(m))
  }
  return { disk, words }
}

console.log('§2 the ladder is auto, 100K, 200K … 1M; a step changes what the row shows and writes nothing to the config file')
{
  const hand = await openOn(150_000)
  check('a hand-set window that is not a rung shows as what it is', shown(hand) === '150k', firstRow(hand))
  await closeAndUnmount(hand)
  const m = await openOn(undefined)
  const up = await press(m, KEY.right, 11)
  const upWords = [...RUNGS.slice(1), '1m'].map(rung => `${rung}${PENDING}`)
  const upOk = JSON.stringify(up.words) === JSON.stringify(upWords)
  check('→ walks auto, 100k, 200k … 1m and stays at 1m, each shown as not yet applied', upOk, told(upOk, up.words))
  const upQuiet = up.disk.every(value => value === null)
  check('none of the eleven presses writes the config file', upQuiet, told(upQuiet, up.disk))
  const down = await press(m, KEY.left, 11)
  const downQuiet = down.disk.every(value => value === null)
  const downOk = down.words.at(-1) === 'auto' && down.words[8] === `100k${PENDING}` && downQuiet
  check('← walks back down to auto, where nothing is pending, and writes nothing', downOk, told(downOk, { words: down.words.slice(-3), disk: down.disk }))
  await closeAndUnmount(m)
  const off = await openOn(150_000)
  const above = (await press(off, KEY.right, 1)).words[0]
  off.push(KEY.esc)
  await settle(200)
  const back = shown(off)
  const below = (await press(off, KEY.left, 1)).words[0]
  const besideOk = above === `200k${PENDING}` && back === '150k' && below === `100k${PENDING}` && onDisk() === 150_000
  check('from a hand-set 150k, → rests on 200k and ← rests on 100k, and the file still holds 150,000', besideOk, told(besideOk, { above, back, below, disk: onDisk() ?? null }))
  off.push(KEY.esc)
  await settle(200)
  await closeAndUnmount(off)
}

console.log('§2b Enter writes the value the row rests on at once; esc drops it; leaving the screen writes it')
{
  const m = await openOn(undefined)
  await press(m, KEY.right, 3)
  const before = onDisk() ?? null
  m.push(KEY.enter)
  await settle(300)
  const wrote = before === null && onDisk() === 300_000
  check('Enter on a pending 300k writes 300,000 to the config file at once', wrote, told(wrote, { before, after: onDisk() ?? null }))
  m.unmount()
  await settle(40)
  const other = await openOn(undefined)
  await press(other, KEY.right, 2)
  other.push(KEY.down)
  await settle(150)
  const moved = onDisk() ?? null
  other.push(KEY.enter)
  await settle(300)
  const carried = moved === null && onDisk() === 200_000
  check('moving to another row keeps the pending value, and Enter there writes it', carried, told(carried, { afterMove: moved, afterEnter: onDisk() ?? null }))
  other.unmount()
  await settle(40)
  const dropped = await openOn(undefined)
  await press(dropped, KEY.right, 2)
  dropped.push(KEY.esc)
  await settle(200)
  const kept = shown(dropped) === 'auto' && onDisk() === undefined && dropped.screen().includes(CONFIG_POPUP_HINT)
  check('esc drops a pending value: the row shows auto again, the file is untouched, the popup stays open', kept, told(kept, { row: firstRow(dropped), disk: onDisk() ?? null }))
  await closeAndUnmount(dropped)
  const left = await openOn(undefined)
  await press(left, KEY.right, 4)
  const pendingAtLeave = onDisk() ?? null
  left.unmount()
  await settle(150)
  const written = pendingAtLeave === null && onDisk() === 400_000
  check('leaving the screen with 400k pending writes 400,000 on the way out', written, told(written, { before: pendingAtLeave, after: onDisk() ?? null }))
}

console.log(`§2c with no Enter, the value is written once the row has rested on it for ${REST_MS / 1000} seconds`)
{
  const m = await openOn(undefined)
  await press(m, KEY.right, 2)
  await settle(REST_MS - 1_000)
  const early = onDisk() ?? null
  await settle(2_000)
  const rested = early === null && onDisk() === 200_000 && shown(m) === '200k'
  check(`a pending 200k is still unwritten ${(REST_MS - 1_000) / 1000} seconds on, and written by ${(REST_MS + 1_000) / 1000} seconds, when the row shows 200k as saved`, rested, told(rested, { early, late: onDisk() ?? null, row: firstRow(m) }))
  await closeAndUnmount(m)
}

console.log(`§2d a walk from auto through 100K to 500K, each step inside ${REST_MS / 1000} seconds, never writes 100K`)
{
  const m = await openOn(undefined)
  const seen = new Set<number | null>()
  const watch = setInterval(() => seen.add(onDisk() ?? null), 100)
  for (let step = 0; step < 5; step++) {
    m.push(KEY.right)
    await settle(500)
  }
  await settle(REST_MS + 1_500)
  clearInterval(watch)
  seen.add(onDisk() ?? null)
  const values = [...seen]
  const clean = values.length === 2 && values.includes(null) && values.includes(500_000)
  check('the config file held no window, then 500,000, and nothing between', clean, told(clean, values))
  await closeAndUnmount(m)
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: undefined }))
}

console.log('§3 the row writes what the auto-compact resolver reads')
{
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: 200_000 }))
  const { resolveAutoFoldWindow } = await import('../../src/engine/compaction/autoFold.js')
  const { getGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
  const resolved = resolveAutoFoldWindow('claude-sonnet-4-5', (getGlobalConfig() as { autoCompactWindow?: number }).autoCompactWindow)
  check('the resolver reads the row-written 200k as a settings-source window', resolved.source === 'settings' && resolved.configured === 200_000, JSON.stringify(resolved))
  saveGlobalConfig(prev => ({ ...prev, autoCompactWindow: undefined }))
  const auto = resolveAutoFoldWindow('claude-sonnet-4-5')
  check('the absent setting resolves as auto', auto.source === 'auto', JSON.stringify(auto))
}

setWindowRestForTests(null)
await releaseScratchHome(HOME)
if (failures > 0) {
  console.error(`\nprove-config-compact-window-row: ${failures} FAILED`)
  process.exit(1)
}
console.log('\nprove-config-compact-window-row: all green')
