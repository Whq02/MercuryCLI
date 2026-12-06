#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-config-compact-window-row')

let failures = 0
const compactRowHint = 'the Auto-compact window row in src/screen/settings/Config.tsx must show and step the autoCompactWindow rung in the global config, and resolveAutoCompactWindow in src/engine/compaction/autoFold.ts must read the same setting'
function check(label: string, ok: boolean, detail = '', hint = compactRowHint): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${ok ? '' : ` — ${hint}`}`)
}

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider, getDefaultAppState } = await import('../../src/screen/app-state/AppState.js')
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

const innerRow = (m: Mounted, at: number): string => Array.from(m.lines()[TOP + 6 + at] ?? '').slice(LEFT + 2, LEFT + 108).join('').trim()
const firstRow = (m: Mounted): string => innerRow(m, 0)
const shown = (m: Mounted): string => firstRow(m).replace(`${CONFIG_ROW_MARK} ${ROW}`, '').trim()

async function openPopup(model?: string): Promise<Mounted> {
  const element = React.createElement(
    AppStateProvider as never,
    model === undefined ? {} : { initialState: { ...getDefaultAppState(), engineModel: model } },
    React.createElement(ThemeProvider as never, {}, React.createElement(Box, { flexDirection: 'column', width: COLS, height: ROWS }, React.createElement(SettingsPopupSlot, { overlay: true }))),
  )
  const m = await mountOffscreen(element, COLS, ROWS)
  store.openSettingsPopup(configPopupRequest({ messages: [], options: {} } as never))
  await waitFor(() => m.screen().includes(CONFIG_POPUP_HINT), 4000)
  await settle(120)
  return m
}

async function selectRow(m: Mounted, words = 'compact window'): Promise<void> {
  m.push('/')
  await settle(60)
  for (const ch of words) {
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
const { WINDOW_REST_MS } = await import('../../src/screen/settings/config/usePendingWindow.js')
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

console.log(`§2c with no Enter, the value is written once the row has rested on it for ${WINDOW_REST_MS / 1000} seconds`)
{
  const m = await openOn(undefined)
  await press(m, KEY.right, 2)
  await settle(WINDOW_REST_MS - 3_000)
  const early = onDisk() ?? null
  await settle(5_000)
  const rested = early === null && onDisk() === 200_000 && shown(m) === '200k'
  check('a pending 200k is still unwritten 17 seconds on, and written by 22 seconds, when the row shows 200k as saved', rested, told(rested, { at17s: early, at22s: onDisk() ?? null, row: firstRow(m) }))
  await closeAndUnmount(m)
}

console.log('§2d a walk from auto through 100K to 500K inside 20 seconds never writes 100K')
{
  const m = await openOn(undefined)
  const seen = new Set<number | null>()
  const watch = setInterval(() => seen.add(onDisk() ?? null), 100)
  for (let step = 0; step < 5; step++) {
    m.push(KEY.right)
    await settle(1_000)
  }
  await settle(WINDOW_REST_MS + 1_500)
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

const { getFoldTailTokenBudget, foldTailBudgetAt, resolveAutoFoldWindow: windowOf } = await import('../../src/engine/compaction-window/autoFoldWindow.js')
const TAIL_ROW = 'Recent turns kept on compact'
const TAIL_MODEL = 'claude-opus-4-8'
const tailHint = 'the "Recent turns kept on compact" row (configFoldRows in src/screen/settings/config/configRowsView.tsx) must stand beside the Auto-compact window row, show compactTailTokens of the global config (30k when unset), step it by 5,000 between 5,000 and 200,000 and write each step at once; getFoldTailTokenBudget in src/engine/compaction-window/autoFoldWindow.ts must read the same setting'
const tailShown = (m: Mounted): string => firstRow(m).replace(`${CONFIG_ROW_MARK} ${TAIL_ROW}`, '').trim()
const tailOnDisk = (): number | undefined => {
  const file = getGlobalMercuryFile()
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { compactTailTokens?: number }).compactTailTokens : undefined
}
async function openOnTail(saved: number | undefined, model: string = TAIL_MODEL): Promise<Mounted> {
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: saved }))
  const m = await openPopup(model)
  await selectRow(m, 'kept on compact')
  return m
}
async function pressTail(m: Mounted, key: string, times: number): Promise<{ disk: Array<number | null>; words: string[] }> {
  const disk: Array<number | null> = []
  const words: string[] = []
  for (let n = 0; n < times; n++) {
    m.push(key)
    await settle(200)
    disk.push(tailOnDisk() ?? null)
    words.push(tailShown(m))
  }
  return { disk, words }
}

console.log('§4 the row beside it, Recent turns kept on compact, shows the setting')
{
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: undefined }))
  const m = await openPopup()
  const head = [0, 1, 2].map(at => innerRow(m, at))
  check('the list opens Auto-compact, Auto-compact window, then this row', head[0]!.startsWith(`${CONFIG_ROW_MARK} Auto-compact`) && head[1]!.startsWith('Auto-compact window') && head[2]!.startsWith(TAIL_ROW), JSON.stringify(head), tailHint)
  await closeAndUnmount(m)
  const found = await openOnTail(undefined)
  check('the row answers its search name', firstRow(found).startsWith(`${CONFIG_ROW_MARK} ${TAIL_ROW}`), firstRow(found), tailHint)
  check('an absent setting shows the default, 30k', tailShown(found) === '30k', firstRow(found), tailHint)
  const words = found.screen().replace(/\s+/g, ' ')
  check('the row says what it is, what it costs and how to move it, in a sentence', /keeps word for word/.test(words) && /refills the context sooner/.test(words) && /move it by 5k/.test(words), words.slice(0, 600), tailHint)
  await closeAndUnmount(found)
  const saved = await openOnTail(45_000)
  check('a saved 45,000 shows 45k', tailShown(saved) === '45k', firstRow(saved), tailHint)
  await closeAndUnmount(saved)
  const hand = await openOnTail(12_345)
  check('a hand-set value that is not a step shows as what it is', tailShown(hand) === '12.3k', firstRow(hand), tailHint)
  await closeAndUnmount(hand)
}

console.log('§5 → and ← move it by 5,000 and each step is written at once')
{
  const m = await openOnTail(undefined)
  const up = await pressTail(m, KEY.right, 3)
  check('→ walks 35k, 40k, 45k and the file holds each as it is shown', JSON.stringify(up.words) === JSON.stringify(['35k', '40k', '45k']) && JSON.stringify(up.disk) === JSON.stringify([35_000, 40_000, 45_000]), JSON.stringify(up), tailHint)
  const down = await pressTail(m, KEY.left, 5)
  check('← walks back through the default to 20k', JSON.stringify(down.words) === JSON.stringify(['40k', '35k', '30k', '25k', '20k']) && down.disk.at(-1) === 20_000, JSON.stringify(down), tailHint)
  await closeAndUnmount(m)
  const floor = await openOnTail(10_000)
  const low = await pressTail(floor, KEY.left, 3)
  check('it stops at 5,000', JSON.stringify(low.words) === JSON.stringify(['5k', '5k', '5k']) && low.disk.every(value => value === 5_000), JSON.stringify(low), tailHint)
  await closeAndUnmount(floor)
  const ceiling = await openOnTail(195_000)
  const high = await pressTail(ceiling, KEY.right, 2)
  check('it stops at 200,000', JSON.stringify(high.words) === JSON.stringify(['200k', '200k']) && high.disk.every(value => value === 200_000), JSON.stringify(high), tailHint)
  await closeAndUnmount(ceiling)
}

console.log('§6 ↵ keeps the steps and esc takes them back; the fold reads what is kept')
{
  const dropped = await openOnTail(undefined)
  await pressTail(dropped, KEY.right, 2)
  dropped.push(KEY.esc)
  await settle(200)
  check('esc takes the steps back: the file holds no setting again', tailOnDisk() === undefined, String(tailOnDisk() ?? null), tailHint)
  dropped.unmount()
  await settle(40)
  const m = await openOnTail(undefined)
  await pressTail(m, KEY.right, 2)
  m.push(KEY.enter)
  await settle(300)
  m.unmount()
  await settle(40)
  const window = windowOf(TAIL_MODEL).window
  check(`after two steps up and ↵ the fold keeps what the curve gives 40,000 at the window of ${TAIL_MODEL}`, tailOnDisk() === 40_000 && getFoldTailTokenBudget(TAIL_MODEL) === foldTailBudgetAt(window, 40_000) && getFoldTailTokenBudget(TAIL_MODEL) > foldTailBudgetAt(window, 30_000), JSON.stringify({ disk: tailOnDisk() ?? null, budget: getFoldTailTokenBudget(TAIL_MODEL), window }), tailHint)
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: undefined }))
  check('the absent setting keeps the default', getFoldTailTokenBudget(TAIL_MODEL) === foldTailBudgetAt(window, 30_000), String(getFoldTailTokenBudget(TAIL_MODEL)), tailHint)
}

console.log('§7 the value says what this session keeps, and a step back onto the default leaves no setting behind')
{
  const { formatTokens } = await import('../../src/platform/text/format.js')
  const NARROW_MODEL = 'claude-opus-4-6'
  const narrow = windowOf(NARROW_MODEL).window
  const kept = (setting: number): string => formatTokens(foldTailBudgetAt(narrow, setting))
  const sessionHint = `the row's value (configFoldRows in src/screen/settings/config/configRowsView.tsx) must add " · this session: <tokens>" when the session model's window keeps less than the setting (foldTailBudgetAt at resolveAutoFoldWindow(model).window, src/engine/compaction-window/autoFoldWindow.ts), and say the setting alone when it keeps all of it; Config.tsx passes the session's model`
  const setByYou = (m: Mounted): number => Number(/(\d+) set by you/.exec(m.screen())?.[1] ?? -1)
  const defaultHint = 'a step that lands on the default (configFoldRows in src/screen/settings/config/configRowsView.tsx) must drop compactTailTokens from the global config, as the Auto-compact window row drops its key at auto, and a hand-set value must step to the next multiple of 5,000 so the default can be reached'
  const wide = await openOnTail(undefined)
  check(`on ${TAIL_MODEL}, whose window keeps the whole setting, the value is the setting alone`, tailShown(wide) === '30k', firstRow(wide), sessionHint)
  await closeAndUnmount(wide)
  const m = await openOnTail(undefined, NARROW_MODEL)
  check(`on ${NARROW_MODEL} (a ${formatTokens(narrow)} window) the value says the setting and what this session keeps`, kept(30_000) !== '30k' && tailShown(m) === `30k · this session: ${kept(30_000)}`, firstRow(m), sessionHint)
  const up = await pressTail(m, KEY.right, 1)
  check('a step moves both figures', up.words[0] === `35k · this session: ${kept(35_000)}`, JSON.stringify(up), sessionHint)
  await closeAndUnmount(m)
  const back = await openOnTail(undefined)
  const before = setByYou(back)
  const stepped = await pressTail(back, KEY.right, 1)
  const counted = setByYou(back)
  const home = await pressTail(back, KEY.left, 1)
  check('one step up is a setting of yours; the step back onto 30k drops the key and the header counts it no more', stepped.disk[0] === 35_000 && counted === before + 1 && home.words[0] === '30k' && home.disk[0] === null && setByYou(back) === before, JSON.stringify({ stepped, home, header: [before, counted, setByYou(back)] }), defaultHint)
  await closeAndUnmount(back)
  const above = await openOnTail(35_000)
  const down = await pressTail(above, KEY.left, 1)
  check('a saved 35,000 stepped down lands on the default and is dropped too', down.words[0] === '30k' && down.disk[0] === null, JSON.stringify(down), defaultHint)
  await closeAndUnmount(above)
  const hand = await openOnTail(12_345)
  const snapped = await pressTail(hand, KEY.right, 4)
  check('a hand-set 12,345 steps to the next multiples of 5,000 and reaches the default', JSON.stringify(snapped.words) === JSON.stringify(['15k', '20k', '25k', '30k']) && snapped.disk.at(-1) === null, JSON.stringify(snapped), defaultHint)
  await closeAndUnmount(hand)
  const handDown = await openOnTail(12_345)
  const lower = await pressTail(handDown, KEY.left, 1)
  check('…and down to the multiple below it', lower.words[0] === '10k' && lower.disk[0] === 10_000, JSON.stringify(lower), defaultHint)
  await closeAndUnmount(handDown)
  saveGlobalConfig(prev => ({ ...prev, compactTailTokens: undefined }))
}


await releaseScratchHome(HOME)
if (failures > 0) {
  console.error(`\nprove-config-compact-window-row: ${failures} FAILED`)
  process.exit(1)
}
console.log('\nprove-config-compact-window-row: all green')
