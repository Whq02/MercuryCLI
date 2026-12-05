#!/usr/bin/env bun
import './fixtures/loopbackFetch.ts'
import { existsSync } from 'node:fs'
import stringWidth from 'string-width'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

if (existsSync('/private/tmp/mw')) process.env.TMPDIR = '/private/tmp/mw'
const home = pinScratchHome('local-setup-box-drive')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
for (const name of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|CLAUDE_|OPENAI_|ZAI_|OPENROUTER_|GOOGLE_|GEMINI_|MOONSHOT_|DEEPSEEK_|HF_|HUGGINGFACE_|TYPESAFE_)/.test(name)) delete process.env[name]
}
for (const name of ['MERCURY_HOME', 'MERCURY_SEATS', 'MERCURY_CRITTER', 'MERCURY_REDUCED_MOTION', 'MERCURY_LOCAL_BASE_URL']) delete process.env[name]
process.env.MERCURY_HOST_HF_API_BASE = 'http://127.0.0.1:9'

let failures = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${ok || !detail ? '' : ` — ${detail}`}${ok ? '' : ' — the /localsetup popup (SetupList and SetupInput in src/commands/localsetup/, shown by src/screen/overlays/SettingsPopupSlot.tsx) painted something other than this check expects; compare its rows, keys and footer with the constants at the top of this proof'}`)
}

const COLS = 110
const ROWS = 32
const CURSOR = '❯'
const LIST_KEYS = '→ ← fold · tab to search · esc keeps your model · pgup/pgdn page'
const SEARCH_KEYS = 'type to search'
const SEARCH_ESC = 'esc clears the search'
const ADDRESS_HEADING = 'A SERVER ALREADY RUNNING ·'
const ADDRESS_ENTER = '↵ connects one by its address'
const FIELD_KEYS = '↵ takes it · esc back to the list'
const ADDRESS_PLACEHOLDER = 'http://192.168.1.20:8080'
const FOLDER_PLACEHOLDER = '/Volumes/Drive/models'
const FOLDER_ROW = 'Another folder — ↵ chooses where the Bank lives'
const NO_BANK = 'BANK · no Bank folder'
const OLD_KEYS = ['s skip', '↵ run', '↑↓ scroll', 'esc stop', 'step 1 of 6']
const HOME = '\x1b[H'
const WALK = ['RUNNING HERE ·', 'BANK ·', 'HUGGING FACE ·', 'Search Hugging Face', 'OLLAMA ·']
const OLLAMA_KEYS = '↵ run · s skip · esc stop'

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
const config = await import('../../src/platform/settings/config.js')
config.enableConfigs()
const command = await import('../../src/commands/localsetup/localsetup.tsx')

const wrap = (element: unknown, cols: number, rows: number) => React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(Box, { flexDirection: 'column', width: cols, height: rows }, element as never)))
const bodyOf = (line: string): string => line.replace(/^\s*│\s?/, '').replace(/\s?│\s*$/, '').trimEnd()
const bodies = (m: Mounted): string[] => m.lines().map(bodyOf)
const shown = (m: Mounted): string => bodies(m).filter(line => line.trim() !== '').join(' | ')
const footer = (m: Mounted): string => bodies(m).filter(line => line.includes('↑↓ select') || line.includes(FIELD_KEYS)).join(' | ')
const marked = (m: Mounted): string[] => bodies(m).filter(line => line.trimStart().startsWith(CURSOR + ' '))
const fits = (name: string, m: Mounted, cols = COLS, rows = ROWS): void => check(`${name}: every row fits ${cols}x${rows} with no render error`, m.lines().length <= rows && m.lines().every(line => stringWidth(line) <= cols) && !m.screen().includes('RENDER ERROR'), `${m.lines().length} lines · widest ${Math.max(...m.lines().map(line => stringWidth(line)))}`)
async function walkTo(m: Mounted, words: string): Promise<boolean> {
  for (const key of [KEY.down, KEY.up]) {
    for (let step = 0; step < 40; step++) {
      if (marked(m).some(line => line.includes(words))) return true
      m.push(key)
      await settle(120)
    }
  }
  return false
}

async function open(cols = COLS, rows = ROWS): Promise<Mounted> {
  const m = await mountOffscreen(wrap(React.createElement(SettingsPopupSlot, { overlay: true }), cols, rows), cols, rows)
  const result = await command.call('', {} as never)
  check('/localsetup opens the shared popup and returns skip', result.type === 'skip' && popup.settingsPopupRequest()?.view === 'localsetup')
  check(`${cols}x${rows}: the list opens on its groups, every one read, with the cursor on the top one, RUNNING HERE`, await waitFor(() => m.screen().includes(NO_BANK) && (rows < ROWS || m.screen().includes(ADDRESS_HEADING)) && !m.screen().includes('reading…') && marked(m).some(line => line.includes(WALK[0]!)), 15000), shown(m))
  await settle(200)
  return m
}

try {
  console.log(`\n── a letter types into the search on the list; esc clears it, esc again closes (${COLS}x${ROWS}, the real readers, no network)`)
  const m = await open()
  fits('the list', m)
  check('the footer names the keys that fire on the list', footer(m).includes('↑↓ select · ↵ ') && footer(m).includes(LIST_KEYS), footer(m))
  check(`no key of the old steps is shown (${OLD_KEYS.join(', ')})`, !OLD_KEYS.some(words => m.screen().includes(words)), shown(m))
  check('one row carries the cursor when the list opens, as /model lands on one', marked(m).length === 1, marked(m).join(' | '))
  const first = marked(m)[0] ?? ''
  m.push(KEY.down)
  await settle(200)
  check('↓ moves that one cursor to the next row, and nothing else is marked', marked(m).length === 1 && marked(m)[0] !== first, `${first} → ${marked(m).join(' | ')}`)
  m.push('s')
  await settle(300)
  check('s lands in the search line: nothing is skipped, the list stands, the footer says esc clears the search', footer(m).includes(SEARCH_KEYS) && footer(m).includes(SEARCH_ESC) && bodies(m).some(line => /^\s*\/?\s*s\s*$/.test(line) || line.trim() === '/ s') && popup.settingsPopupRequest() !== null && !m.screen().includes('skipped'), `${footer(m)} · ${shown(m).slice(0, 300)}`)
  fits('the list with a search', m)
  m.push(KEY.esc)
  check('esc clears the search and leaves the popup open', await waitFor(() => footer(m).includes('esc keeps your model') && !footer(m).includes(SEARCH_ESC), 4000) && !bodies(m).some(line => line.trim() === '/ s') && popup.settingsPopupRequest() !== null, footer(m))
  m.push(KEY.esc)
  check('esc again closes the popup and keeps the model', await waitFor(() => popup.settingsPopupRequest() === null, 4000))
  m.unmount()

  console.log(`\n── ↵ on A SERVER ALREADY RUNNING opens the address field: its keys, its placeholder, a letter is text, esc goes back (${COLS}x${ROWS})`)
  const n = await open()
  check('the cursor reaches the heading and the footer says what ↵ does there', await walkTo(n, ADDRESS_HEADING) && footer(n).includes(ADDRESS_ENTER), `${marked(n).join(' | ')} · ${footer(n)}`)
  n.push(KEY.enter)
  check('↵ opens the field with its words, its placeholder and its keys, and no s skip', await waitFor(() => n.screen().includes('Type the address of a server that is already running') && n.screen().includes(ADDRESS_PLACEHOLDER) && footer(n).includes(FIELD_KEYS), 4000) && !n.screen().includes('s skip'), shown(n))
  fits('the address field', n)
  n.push('s')
  await settle(200)
  check('s typed in the field lands in it and the placeholder goes', bodies(n).some(line => line.trim() === 's') && !n.screen().includes(ADDRESS_PLACEHOLDER), shown(n))
  n.push(KEY.esc)
  check('esc goes back to the list, nothing connected, the popup open', await waitFor(() => n.screen().includes(ADDRESS_HEADING) && n.screen().includes(NO_BANK), 4000) && popup.settingsPopupRequest() !== null, shown(n))
  n.push(KEY.esc)
  check('esc on the list closes the popup', await waitFor(() => popup.settingsPopupRequest() === null, 4000))
  n.unmount()

  console.log(`\n── the BANK group of a home with no Bank: where it is made, and the folder row opens its field (${COLS}x${ROWS})`)
  const b = await open()
  check('the BANK heading says there is no Bank folder and where the first pull makes it', bodies(b).some(line => line.includes(NO_BANK) && line.includes('is made on the first pull')), bodies(b).filter(line => line.includes('BANK')).join(' | '))
  check('the cursor reaches the BANK heading and ↵ unfolds it to its folder row', await walkTo(b, 'BANK ·') && (b.push(KEY.enter), await waitFor(() => b.screen().includes(FOLDER_ROW), 4000)), shown(b))
  check('the cursor reaches the folder row and ↵ opens its field with its placeholder', await walkTo(b, 'Another folder') && (b.push(KEY.enter), await waitFor(() => b.screen().includes('Type the folder that holds your GGUF models') && b.screen().includes(FOLDER_PLACEHOLDER), 4000)), shown(b))
  fits('the folder field', b)
  b.push(KEY.esc)
  check('esc goes back to the list', await waitFor(() => b.screen().includes(NO_BANK), 4000) && popup.settingsPopupRequest() !== null, shown(b))
  b.push(KEY.esc)
  check('esc on the list closes the popup', await waitFor(() => popup.settingsPopupRequest() === null, 4000))
  b.unmount()

  if (process.platform === 'win32') console.log('\n── no TENSORFOLD group on win32, so its heading has nothing to say here')
  else {
    console.log(`\n── a world with no TensorFold: the TENSORFOLD heading says so, whatever this machine has installed (${COLS}x${ROWS})`)
    const t = await mountOffscreen(wrap(React.createElement(SettingsPopupSlot, { overlay: true }), COLS, ROWS), COLS, ROWS)
    popup.openSettingsPopup(command.localSetupPopupRequest(undefined, { seam: { exists: (path: string) => !/tensorfold/i.test(path) && existsSync(path) } } as never))
    check('with no TensorFold in its world, the TENSORFOLD heading says it is not installed', await waitFor(() => bodies(t).some(line => line.includes('TENSORFOLD ·') && line.includes('not installed')), 15000), bodies(t).filter(line => line.includes('TENSORFOLD')).join(' | ') || shown(t))
    popup.closeSettingsPopup()
    t.unmount()
  }

  for (const [cols, rows] of [[COLS, ROWS], [80, 21]] as const) {
    console.log(`\n── Home lands on the first group, ↓ walks the groups in order, ↵ on OLLAMA opens its own steps with their keys, esc comes back (${cols}x${rows}, the pty drive's walk)`)
    const o = await open(cols, rows)
    o.push(HOME)
    check(`${cols}x${rows}: Home keeps the cursor on the first group, RUNNING HERE`, await waitFor(() => marked(o).some(line => line.includes(WALK[0]!)), 4000), marked(o).join(' | '))
    for (const next of WALK.slice(1)) {
      o.push(KEY.down)
      check(`${cols}x${rows}: ↓ moves the cursor to ${next}`, await waitFor(() => marked(o).length === 1 && marked(o)[0]!.includes(next), 4000), marked(o).join(' | '))
    }
    o.push(KEY.enter)
    check(`${cols}x${rows}: ↵ on OLLAMA opens Ollama's steps, which keep their own keys, s skip among them`, await waitFor(() => o.screen().includes(OLLAMA_KEYS), 8000) && !o.screen().includes(ADDRESS_HEADING), shown(o))
    fits(`${cols}x${rows}: Ollama's steps`, o, cols, rows)
    o.push(KEY.esc)
    check(`${cols}x${rows}: esc stops the steps and says what ran`, await waitFor(() => o.screen().includes('not run · stopped here'), 4000), shown(o))
    o.push(KEY.esc)
    check(`${cols}x${rows}: esc on the ended steps closes the popup, as it did before the list`, await waitFor(() => popup.settingsPopupRequest() === null, 4000), shown(o))
    o.unmount()
  }
} finally {
  popup.closeSettingsPopup()
  await releaseScratchHome(home)
}
console.log(`prove-local-setup-box-drive: ${failures ? `${failures} FAILED` : 'ALL PASS'}`)
process.exit(failures ? 1 : 0)
