#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-config-background-launch-row')
for (const k of ['MERCURY_CONCOURSE_WORKER', 'MERCURY_ENTER_MENU', 'MERCURY_BOOT_ENV_APPLIED', 'MERCURY_SESSION_SUBAGENTS']) delete process.env[k]

let failures = 0
function check(label: string, ok: boolean, detail = '', hint = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!ok && hint ? ` — ${hint}` : ''}`)
}

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const store = await import('../../src/screen/cockpit/settingsPopup.js')
const { configPopupRequest } = await import('../../src/commands/config/config.js')
const { CONFIG_POPUP_HINT, CONFIG_ROW_MARK } = await import('../../src/screen/settings/Config.js')
const { enableConfigs, getGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
const { evaluateLaunchAuthority } = await import('../../src/daemon/switchboard/launchAuthority.js')
const { updateConcourseWorkers } = await import('../../src/daemon/concourse-workers/concourseWorkers.js')
enableConfigs()

const COLS = 178
const ROWS = 51
const LEFT = 34
const TOP = 4
const LIST_FIRST = TOP + 6
const ROW = 'Crewmates while backgrounded'
const KEY_NAME = 'backgroundSessionsLaunchCrewmates'
const FILE = join(HOME, '.mercury.json')

const recDir = mkdtempSync(join(tmpdir(), 'config-bglaunch-records-'))
const sid = '550e8400-e29b-41d4-a716-4466554400e3'
updateConcourseWorkers(ws => {
  ws['concourse-w1'] = { schema: 1, runnerId: 'concourse-w1', sessionId: sid, workspaceId: HOME, isolation: 'exclusive', modelKey: 'claude-fable-5', spawnedAt: 1, lastLiveAt: Date.now() }
}, recDir)
const valve = () => evaluateLaunchAuthority('subagents', { roleEnvOn: true, dir: recDir, sessionId: sid })
const stored = (): unknown => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, unknown>)[KEY_NAME] : undefined)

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
const innerOf = (line: string): string => Array.from(line).slice(LEFT + 2, LEFT + 108).join('')
const listRows = (m: Mounted, count: number): string[] => Array.from({ length: count }, (_, i) => innerOf(m.lines()[LIST_FIRST + i] ?? '').trim())
const labelOf = (row: string): string => row.replace(`${CONFIG_ROW_MARK} `, '').slice(0, 34).trim()
const rowLine = (m: Mounted): string => listRows(m, 1)[0] ?? ''
const belowRow = (m: Mounted): string =>
  [TOP + 7, TOP + 8, TOP + 9, TOP + 10]
    .map(index => innerOf(m.lines()[index] ?? '').trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
const shown = (m: Mounted): string => rowLine(m).replace(`${CONFIG_ROW_MARK} ${ROW}`, '').trim()
async function search(m: Mounted, words: string): Promise<void> {
  m.push('/')
  await settle(60)
  for (const ch of words) {
    m.push(ch)
    await settle(25)
  }
  await settle(100)
  m.push(KEY.down)
  await settle(160)
}

{
  const { stringWidth } = await import('../../src/screen/renderer/stringWidth.js')
  const boot = await import('../../src/screen/boot-face/BootSettingsScreen.js')
  const { STARTUP_MENU } = await import('../../src/platform/substrate/startupMenu.js')
  const setting = await import('../../src/daemon/switchboard/backgroundLaunch.js')

  const COLS = 178
  const ROWS = 51
  const LABEL = setting.BACKGROUND_LAUNCH_LABEL
  const KEY_NAME = setting.BACKGROUND_LAUNCH_KEY
  const FILE = join(HOME, '.mercury.json')
  const stored = (): unknown => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, unknown>)[KEY_NAME] : undefined)
  const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()
  const has = (lines: string[], needle: string): boolean => lines.some(line => line.includes(needle))
  function paneLines(lines: string[]): string[] {
    const top = lines.findIndex(line => line.includes('╭') && line.includes('╮'))
    if (top < 0) return []
    const left = lines[top]!.indexOf('╭')
    const right = lines[top]!.indexOf('╮')
    const out: string[] = []
    for (let i = top; i < lines.length; i++) {
      const line = lines[i]!
      const ch = line[left]
      if (i > top && ch !== '│' && ch !== '╰' && line.slice(0, right + 1).trim() !== '') break
      out.push(line.slice(right + 1).trim())
    }
    return out
  }
  const paneText = (lines: string[]): string => collapse(paneLines(lines).join(' '))
  const rowOf = (lines: string[]): string => lines.find(line => new RegExp(`❯ ${LABEL}\\s+(?:on|off)\\s`).test(line)) ?? ''

  async function openBootFace(): Promise<Mounted> {
    const element = React.createElement(
      AppStateProvider as never,
      {},
      React.createElement(ThemeProvider as never, {}, React.createElement(boot.BootSettingsScreen as never, { fullScene: { columns: COLS, rows: ROWS }, onClose: () => {} })),
    )
    const m = await mountOffscreen(element, COLS, ROWS)
    await waitFor(() => m.screen().includes('TRUST COMBO'), 4000)
    await settle(250)
    return m
  }
  async function press(m: Mounted, data: string, ms = 120): Promise<void> {
    m.push(data)
    await settle(ms)
  }
  async function selectMarked(m: Mounted, mark: string, max = 60): Promise<boolean> {
    for (let i = 0; i < max; i++) {
      if (has(m.lines(), mark)) return true
      await press(m, KEY.down, 70)
    }
    return has(m.lines(), mark)
  }

  console.log('§1 the row joins the AGENTS group of the table: after Crewmates, before JEV, counted by the one composer')
  {
    const rows = boot.withJevRow(STARTUP_MENU)
    const at = rows.findIndex(row => row.env === KEY_NAME)
    check('the composer carries the row', at > 0, String(at), 'withJevRow in src/screen/boot-face/BootSettingsScreen.tsx must add BACKGROUND_LAUNCH_MENU_ROW from src/daemon/switchboard/backgroundLaunch.ts to the table')
    check('it follows the Crewmates row and precedes JEV, all three under agents', rows[at - 1]?.env === 'MERCURY_SESSION_SUBAGENTS' && rows[at - 1]?.group === 'agents' && rows[at + 1]?.env === 'jev' && rows[at]?.group === 'agents', rows.map(row => row.env).join(' '), 'withJevRow in src/screen/boot-face/BootSettingsScreen.tsx must place the row after the Crewmates row and before the JEV row, all in the agents group')
    check('the table grew by the two config-backed agents rows and nothing else', rows.length === STARTUP_MENU.length + 2, String(rows.length), 'withJevRow in src/screen/boot-face/BootSettingsScreen.tsx must add only the background launch row and the JEV row to STARTUP_MENU')
    check('the row is a live toggle, off by default, keyed by the leaf', rows[at]?.kind === 'toggle' && rows[at]?.defaultLabel === 'off' && rows[at]?.applicationClass === 'live' && rows[at]?.options.length === 1 && rows[at]?.options[0] === 'on', '', 'BACKGROUND_LAUNCH_MENU_ROW in src/daemon/switchboard/backgroundLaunch.ts must stay a live toggle with defaultLabel off and the single option on')
    check('every detail line fits the SETTING DETAIL text width, on and off', [true, false].every(on => boot.backgroundLaunchBootDetailLines(on).every(line => stringWidth(line) <= boot.JEV_BOOT_DETAIL_WIDTH)), boot.backgroundLaunchBootDetailLines(false).join(' | '), 'backgroundLaunchBootDetailLines in src/screen/boot-face/settings/detailLines.ts must wrap every line within JEV_BOOT_DETAIL_WIDTH')
  }

  console.log('§2 the Boot Settings face: the row selected, its detail pane, ↵ flips the one leaf, ⌫ returns to off')
  {
    check('a fresh home stores nothing for the leaf', stored() === undefined && setting.backgroundSessionsLaunchCrewmates() === false, '', 'backgroundSessionsLaunchCrewmates in src/daemon/switchboard/backgroundLaunch.ts must read false with nothing stored; look for state left in the scratch home')
    const m = await openBootFace()
    const found = await selectMarked(m, `❯ ${LABEL}`)
    check('↓ reaches the row', found, m.lines().filter(line => line.includes(LABEL)).join(' | '), 'the Boot Settings face in src/screen/boot-face/BootSettingsScreen.tsx must list the background launch row so that moving down reaches it')
    const lines = m.lines()
    const row = rowOf(lines)
    const rowAt = lines.indexOf(row)
    check('the row sits under AGENTS after Crewmates and before JEV', rowAt > 0 && /│\s+Crewmates\s/.test(lines[rowAt - 1] ?? '') && (lines[rowAt + 1] ?? '').includes('JEV'), `${lines[rowAt - 1] ?? ''} / ${row} / ${lines[rowAt + 1] ?? ''}`, 'withJevRow in src/screen/boot-face/BootSettingsScreen.tsx must keep the row directly after Crewmates and directly before JEV')
    check("the row's value column reads off", new RegExp(`❯ ${LABEL}\\s+off\\s`).test(row), row, 'the row value column must read off while the leaf is unset; see backgroundLaunchValueWords in src/daemon/switchboard/backgroundLaunch.ts')
    const pane = paneText(lines)
    check('the detail pane names what it controls in the operator\'s words', pane.includes('What it controls') && pane.includes('Whether a session left in the background may launch crewmates when its brief says so, as a focused one does.'), pane, 'the detail pane must show the controls text of BACKGROUND_LAUNCH_MENU_ROW in src/daemon/switchboard/backgroundLaunch.ts')
    check('the pane carries the current value and the detail lines (now: off (default), the doors)', pane.includes('Current value off') && pane.includes('now: off (default)') && pane.includes('doors: /config · Boot Menu (one switch)'), pane, 'backgroundLaunchBootDetailLines in src/screen/boot-face/settings/detailLines.ts must show the current value, the now line and the doors line')
    check('the pane lists the on and off effects, whole', pane.includes('When on') && pane.includes('launches crewmates without your visit') && pane.includes('its own switch still rules first') && pane.includes('When off') && pane.includes('waits for your visit or the crewmates-allowed tag') && pane.includes('the launch refusal names this row'), pane, 'the detail pane must show the on and off lists of BACKGROUND_LAUNCH_MENU_ROW in src/daemon/switchboard/backgroundLaunch.ts')
    check('no detail line is clipped with an ellipsis', !paneLines(lines).some(line => line.endsWith('…')), paneLines(lines).filter(line => line.endsWith('…')).join(' | '), 'shorten the detail lines in src/daemon/switchboard/backgroundLaunch.ts so none is clipped at the detail width')
    await press(m, KEY.enter, 300)
    check('↵ turns it on through the one writer: the file carries the leaf true', stored() === true && setting.backgroundSessionsLaunchCrewmates() === true, String(stored()), 'commitBackgroundLaunchOf in src/screen/boot-face/settings/commits.ts must write the leaf true through setBackgroundSessionsLaunchCrewmates when enter is pressed on the row')
    const after = m.lines()
    check('the value column now reads on', new RegExp(`❯ ${LABEL}\\s+on\\s`).test(rowOf(after)), rowOf(after), 'the Boot Settings face in src/screen/boot-face/BootSettingsScreen.tsx must re-read backgroundSessionsLaunchCrewmates after the commit')
    check("the status bar carries the owner's receipt", has(after, `${LABEL} on — backgrounded sessions launch as a focused one does`), after.slice(-3).join(' | '), 'backgroundLaunchReceiptWords in src/daemon/switchboard/backgroundLaunch.ts and commitBackgroundLaunchOf in src/screen/boot-face/settings/commits.ts must produce the status bar receipt')
    check('the pane now reads now: on', paneText(after).includes('now: on'), '', 'backgroundLaunchBootDetailLines in src/screen/boot-face/settings/detailLines.ts must be rebuilt with the new value after the commit')
    check('boot-env.json never carries the switch (the row is config-backed)', !existsSync(join(HOME, 'boot-env.json')) || !readFileSync(join(HOME, 'boot-env.json'), 'utf8').includes(KEY_NAME), '', 'the row is config-backed: its commit in src/screen/boot-face/settings/commits.ts must not write the key to boot-env.json')
    await press(m, KEY.enter, 300)
    check('a second ↵ turns it off and the key leaves the file', stored() === undefined && setting.backgroundSessionsLaunchCrewmates() === false && has(m.lines(), `${LABEL} off — backgrounded sessions wait for a visit or the tag`), m.lines().slice(-3).join(' | '), 'a second enter must turn the leaf off and remove the key through setBackgroundSessionsLaunchCrewmates in src/daemon/switchboard/backgroundLaunch.ts, with the off receipt in the status bar')
    await press(m, KEY.right, 300)
    check('→ turns it on again', stored() === true, '', 'the right arrow on the row must commit on through commitBackgroundLaunchOf in src/screen/boot-face/settings/commits.ts')
    await press(m, '\x7f', 300)
    check('⌫ returns the row to its default: off, the key gone', stored() === undefined && new RegExp(`❯ ${LABEL}\\s+off\\s`).test(rowOf(m.lines())), rowOf(m.lines()), 'backspace on the row must reset it to its default off and remove the key; see src/screen/boot-face/settings/commits.ts')
    m.unmount()
    await settle(60)
  }

  console.log('§3 the two doors are one switch: the boot face reads what /config wrote')
  {
    setting.setBackgroundSessionsLaunchCrewmates(true)
    const m = await openBootFace()
    await selectMarked(m, `❯ ${LABEL}`)
    check('the row reads on, written by the other door', new RegExp(`❯ ${LABEL}\\s+on\\s`).test(rowOf(m.lines())), rowOf(m.lines()), 'the Boot Settings face in src/screen/boot-face/BootSettingsScreen.tsx must read backgroundSessionsLaunchCrewmates from src/daemon/switchboard/backgroundLaunch.ts, the leaf /config writes')
    m.unmount()
    await settle(60)
    setting.setBackgroundSessionsLaunchCrewmates(false)
  }
}

console.log('§1 the row sits with the crewmate rows and reads off by default')
{
  const m = await openPopup()
  await search(m, 'crewmates')
  const labels = listRows(m, 8).filter(row => row !== '').map(labelOf)
  const at = labels.indexOf(ROW)
  check('the search for crewmates finds the row', at !== -1, labels.join(' | '), 'the row must be registered in src/screen/settings/config/configRowsCrew.tsx with the label BACKGROUND_LAUNCH_LABEL from src/daemon/switchboard/backgroundLaunch.ts')
  check('it follows Crewmates at once, the last of the crewmate default rows', at > 0 && labels[at - 1] === 'Crewmates at once', labels.join(' | '), 'move the row so it sits right after Crewmates at once in the crewmate rows of src/screen/settings/config/configRowsCrew.tsx')
  await search(m, '')
  m.push(KEY.esc)
  await settle(120)
  m.unmount()
  await settle(40)
}

console.log('§2 selected, the row explains itself; → turns it on and the valve admits a backgrounded worker at once')
{
  check('a fresh home stores nothing for the leaf', stored() === undefined, String(stored()), 'backgroundSessionsLaunchCrewmates must stay absent from the config file until the row is toggled; check src/daemon/switchboard/backgroundLaunch.ts')
  check('the valve refuses a backgrounded, unfocused, untagged worker while the setting is off', !valve().allowed, '', 'evaluateLaunchAuthority in src/daemon/switchboard/launchAuthority.ts must return allowed false for a background worker when backgroundSessionsLaunchCrewmates() is off')
  const m = await openPopup()
  await search(m, 'backgrounded')
  check('the row is the one selected', rowLine(m).startsWith(`${CONFIG_ROW_MARK} ${ROW}`), rowLine(m), 'the popup search then down must land on the row labelled BACKGROUND_LAUNCH_LABEL; check src/screen/settings/config/configRowsCrew.tsx and the search in src/screen/settings/Config.tsx')
  check('its value reads off', shown(m) === 'off', rowLine(m), 'the row value in src/screen/settings/config/configRowsCrew.tsx must come from backgroundLaunchValueWords for the default off setting')
  check('the selected row explains what it does and what stays as it was', belowRow(m).includes('whether a session you have left in the background may launch crewmates when its brief says so') && belowRow(m).includes("the session's own Crewmates switch still rules first") && belowRow(m).includes('doors: /config · Boot Menu (one switch)'), belowRow(m), 'the selected-row note must carry the text of BACKGROUND_LAUNCH_NOTE and BACKGROUND_LAUNCH_DOORS in src/daemon/switchboard/backgroundLaunch.ts, shown by src/screen/settings/config/configRowsCrew.tsx')
  m.push(KEY.right)
  await settle(200)
  check('→ turns it on: the row reads on', shown(m) === 'on', rowLine(m), 'the right key on the row must call setBackgroundSessionsLaunchCrewmates(true) from src/daemon/switchboard/backgroundLaunch.ts in src/screen/settings/config/configRowsCrew.tsx')
  check('the leaf is written true through its one writer', stored() === true && getGlobalConfig()[KEY_NAME] === true, String(stored()), 'setBackgroundSessionsLaunchCrewmates in src/daemon/switchboard/backgroundLaunch.ts must write the leaf through saveGlobalConfig in src/platform/config/globalConfig.ts')
  const admitted = valve()
  check('the valve now admits the same worker with the posture background-by-setting', admitted.allowed && admitted.posture === 'background-by-setting', JSON.stringify(admitted), 'evaluateLaunchAuthority in src/daemon/switchboard/launchAuthority.ts must read backgroundSessionsLaunchCrewmates() after the focused and tagged checks and return the background-by-setting posture')
  m.push(KEY.right)
  await settle(200)
  check('→ again turns it off: the row reads off and the leaf leaves the file', shown(m) === 'off' && stored() === undefined, `${rowLine(m)} · stored=${String(stored())}`, 'turning the row off must remove the leaf from the config file rather than store false; check setBackgroundSessionsLaunchCrewmates in src/daemon/switchboard/backgroundLaunch.ts')
  check('the valve refuses again', !valve().allowed, '', 'evaluateLaunchAuthority in src/daemon/switchboard/launchAuthority.ts must read the setting afresh each call, not cache it')
  m.push(KEY.right)
  await settle(200)
  check('on once more before the escape', stored() === true, '', 'the right key on the row in src/screen/settings/config/configRowsCrew.tsx must write the leaf true again')
  m.push(KEY.esc)
  await settle(200)
  check('esc reverts the unsaved change: the leaf is gone and the valve refuses', stored() === undefined && !valve().allowed, String(stored()), 'the escape revert in src/screen/settings/config/useConfigExits.ts must restore the leaf recorded by the row write in src/screen/settings/config/useConfigWrites.ts')
  m.push(KEY.esc)
  await settle(120)
  m.unmount()
  await settle(40)
}

console.log('§3 ↵ saves: the choice outlives the popup')
{
  const m = await openPopup()
  await search(m, 'backgrounded')
  m.push(KEY.right)
  await settle(200)
  m.push(KEY.enter)
  await settle(200)
  check('the popup closed on ↵', !m.screen().includes(CONFIG_POPUP_HINT), '', 'the enter key must save and close the popup; check saveAndClose in src/screen/settings/config/useConfigExits.ts')
  check('the leaf stays true after the save', stored() === true && valve().allowed, String(stored()), 'saveAndClose in src/screen/settings/config/useConfigExits.ts must keep the leaf written by the row, and evaluateLaunchAuthority in src/daemon/switchboard/launchAuthority.ts must then allow the worker')
  m.unmount()
  await settle(40)
}

releaseScratchHome(HOME)
console.log(failures === 0 ? '\nprove-config-background-launch-row: ALL LAWS HOLD' : `\nprove-config-background-launch-row: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
