#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor } from '../lib/settingsPopupHarness.ts'
import { AIR_8, GIB, MAC_48, WIN_16, deadPid, endProcess, goneWithin, plantEngine, reporter } from './fixtures/world.ts'

const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const FRAMES = argAfter('--frames')
if (FRAMES !== undefined) mkdirSync(FRAMES, { recursive: true })
const home = pinScratchHome('copyedit-panel')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the panel in src/screen/copyedit/CopyeditPanel.tsx, its rows in src/screen/copyedit/copyeditRows.ts or its facts in src/screen/copyedit/copyeditFacts.ts')

const React = await import('react')
const h = React.createElement
const { enableConfigs, getGlobalConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { Box } = await import('../../src/screen/themedRenderer.ts')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
const { CopyeditPanel } = await import('../../src/screen/copyedit/CopyeditPanel.tsx')
const { readCopyeditFacts } = await import('../../src/screen/copyedit/copyeditFacts.ts')
const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { copyeditFit, copyeditNeededBytes } = await import('../../src/tools/copyedit/engines/local/fit.ts')
const { gibWords } = await import('../../src/models/local-server/localServerMemory.ts')
const { sleep } = await import('../../src/platform/async/sleep.ts')
type Row = import('../../src/tools/copyedit/engine.ts').CopyeditEngineRow
type FileState = import('../../src/tools/copyedit/engines/local/files.ts').CopyeditFileState

const bank = join(home, 'mercury-model-bank')
const rows: readonly Row[] = COPYEDIT_ROWS
const local = rows
const q8 = local.find(row => row.file.includes('Q8_0'))!
const q6 = local.find(row => row.file.includes('Q6_K'))!
const smallest = local.find(row => row.file.includes('IQ2_XS'))!
const save = (name: string, columns: number, lines: string[]): void => {
  if (FRAMES !== undefined) writeFileSync(join(FRAMES, `${name}-${columns}.txt`), lines.map(line => line.replace(/\s+$/, '')).join('\n') + '\n')
}
const shell = (columns: number, rowsTall: number, child: unknown): unknown => h(AppStateProvider as never, {}, h(ThemeProvider as never, {}, h(Box, { flexDirection: 'column', width: columns, height: rowsTall, justifyContent: 'center' }, child as never)))
type World = { sent: string[]; installed: string[]; remembered: string[]; closed: Array<string | undefined>; states: Record<string, FileState>; read: number; on?: string; disconnected?: string; available?: number; voice?: { path: string; pairs: Array<{ bland: string; words: string }> } | { error: string } }
const world = (states: Record<string, FileState>, on?: string): World => ({ sent: [], installed: [], remembered: [], closed: [], states, read: 0, ...(on !== undefined ? { on } : {}) })
const io = (machine: typeof MAC_48, w: World) => ({
  facts: () => {
    w.read++
    return readCopyeditFacts({ rows, machine, bank, on: w.on, disconnected: w.disconnected, voice: w.voice, available: w.available ?? machine.ramBytes, state: (row: Row) => w.states[row.id] ?? 'absent' })
  },
  install: async (row: Row) => {
    w.installed.push(row.id)
    w.states[row.id] = 'ready'
  },
  send: async (words: string) => {
    w.sent.push(words)
    return { state: 'accepted' as const }
  },
  remember: (id: string) => {
    w.remembered.push(id)
  },
})
type Redraw = { hold: number; holder: { redraw?: () => void; draws?: number } }
const Redrawing = ({ seams, hold, holder, onDone }: Redraw & { seams: ReturnType<typeof io>; onDone: (words?: string) => void }): unknown => {
  const [draws, setDraws] = React.useState(0)
  holder.draws = draws
  holder.redraw = () => setDraws(count => count + 1)
  const install = async (row: Row, _progress: (words: string) => void, signal: AbortSignal): Promise<void> => {
    setDraws(count => count + 1)
    await sleep(hold, signal)
    signal.throwIfAborted()
    await seams.install(row)
  }
  return h(CopyeditPanel as never, { onDone, io: { ...seams, install } } as never)
}
const open = async (machine: typeof MAC_48, w: World, columns: number, tall: number, redrawn?: Redraw) => {
  const onDone = (words?: string): void => {
    w.closed.push(words)
  }
  const panel = redrawn === undefined ? h(CopyeditPanel as never, { onDone, io: io(machine, w) } as never) : h(Redrawing as never, { ...redrawn, seams: io(machine, w), onDone } as never)
  const m = await mountOffscreen(shell(columns, tall, panel), columns, tall)
  await waitFor(() => m.lines().some(line => line.includes(q8.label)), 10_000)
  await settle(200)
  return m
}
const flat = (lines: string[]): string => lines.map(line => line.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ').trim()).join('\n')
const isRow = (line: string, label: string): boolean => line.includes(`${label} `) && /\d GB /.test(line)
const lineOf = (lines: string[], label: string): string => flat(lines).split('\n').find(line => isRow(line, label)) ?? ''
const hintOf = (lines: string[]): string => flat(lines).split('\n').find(line => line.startsWith('needs ') && line.includes('is free right now')) ?? ''
const press = async (m: { push: (data: string) => void }, key: string, times = 1): Promise<void> => {
  for (let at = 0; at < times; at++) {
    m.push(key)
    await settle(120)
  }
}

section('a large machine (48 GB): rows with size, memory, fit and state; the best fit marked')
for (const [columns, tall] of [[140, 44], [100, 30]] as const) {
  const w = world({ [q8.id]: 'ready', [q6.id]: 'unchecked' }, q8.id)
  const m = await open(MAC_48, w, columns, tall)
  const lines = m.lines()
  save('large', columns, lines)
  const text = flat(lines)
  check(`${columns} wide: the panel is Mercury · copyedit`, text.includes('Mercury · copyedit'), text.slice(0, 300))
  check(`${columns} wide: it shows this machine's memory`, /48(\.0)? GiB memory/.test(text) && /37\.4 GiB/.test(text), text.slice(0, 400))
  check(`${columns} wide: it says Copyedit is on and with which engine`, new RegExp(`Copyedit is on[^\\n]*${q8.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text), text.slice(0, 400))
  for (const row of local) {
    const line = lineOf(lines, row.label)
    check(`${columns} wide: ${row.label} shows its size on disk and that it fits`, line.includes(row.label) && /\d+(\.\d)? GB/.test(line) && /\bfits\b/.test(line) && !/does not fit/.test(line), line)
  }
  check(`${columns} wide: the downloaded row says so`, /\bdownloaded\b/.test(lineOf(lines, q8.label)) && !/not downloaded/.test(lineOf(lines, q8.label)), lineOf(lines, q8.label))
  check(`${columns} wide: a row whose file is not there says not downloaded`, /not downloaded/.test(lineOf(lines, smallest.label)), lineOf(lines, smallest.label))
  check(`${columns} wide: a file found in the Bank and not yet checked says so`, /in the Bank/.test(lineOf(lines, q6.label)), lineOf(lines, q6.label))
  check(`${columns} wide: the best fit is marked on Q8_0 and nowhere else`, /best fit/.test(lineOf(lines, q8.label)) && text.split('best fit').length === 2, lineOf(lines, q8.label))
  check(`${columns} wide: its first line names its subject: Copyedit rewrites your text on this machine`, text.includes('Copyedit rewrites your text on this machine.') && !/Scribbr/.test(text), text.slice(0, 500))
  check(`${columns} wide: a machine with room and a GPU is told nothing of /paraphrase`, !/paraphrase/.test(text) && !/slow/.test(text) && !/close other apps/.test(text), text.slice(0, 500))
  check(`${columns} wide: every row says the memory it needs`, local.every(row => /needs \d+(\.\d)? GiB/.test(lineOf(lines, row.label))), text)
  check(`${columns} wide: a row turns Copyedit off`, /Off/.test(text) && /turn Copyedit off/i.test(text), text.slice(-500))
  check(`${columns} wide: the focused row's card says the memory it needs`, /needs \d+(\.\d)? GiB/.test(text), text)
  m.unmount()
}

section('a voice set: one line says which voice and how many examples it holds; with none, no line')
{
  const quiet = world({ [q8.id]: 'ready' }, q8.id)
  const plain = await open(MAC_48, quiet, 120, 40)
  check('with no voice the panel has no voice line', !/Voice:|voice cannot be read/.test(flat(plain.lines())), flat(plain.lines()).slice(0, 600))
  plain.unmount()
  const voiced = world({ [q8.id]: 'ready' }, q8.id)
  voiced.voice = { path: '/writing/voice.json', pairs: [{ bland: 'A plain line.', words: 'Mine.' }, { bland: 'Another plain line.', words: 'Also mine.' }] }
  const m = await open(MAC_48, voiced, 120, 40)
  save('voice', 120, m.lines())
  check('the panel says which voice is set and how many examples it holds', flat(m.lines()).includes('Voice: /writing/voice.json, 2 examples.'), flat(m.lines()).slice(0, 600))
  m.unmount()
  const broken = world({ [q8.id]: 'ready' }, q8.id)
  broken.voice = { error: '/writing/gone.json does not exist' }
  const b = await open(MAC_48, broken, 120, 40)
  check('a voice that cannot be read says so and what to do', flat(b.lines()).replace(/\n/g, ' ').includes('The voice cannot be read: /writing/gone.json does not exist. /copyedit voice <file> sets another, and /copyedit voice off clears it.'), flat(b.lines()).slice(0, 800))
  b.unmount()
}

section('a small machine (8 GB): what does not fit says so, the best fit moves')
{
  const w = { ...world({}), available: 1.4 * GIB }
  const m = await open(AIR_8, w, 120, 40)
  const lines = m.lines()
  save('small', 120, lines)
  const text = flat(lines)
  check('it shows 8 GiB and what a model can use', /8(\.0)? GiB memory/.test(text) && /5\.3 GiB/.test(text), text.slice(0, 400))
  check('it says Copyedit is off', /Copyedit is off/.test(text), text.slice(0, 400))
  check('Q8_0 does not fit', /does not fit/.test(lineOf(lines, q8.label)), lineOf(lines, q8.label))
  const joined = text.replace(/\n/g, ' ')
  check('the smallest humanizer fits and no row is marked the best fit: 8 GB leaves no room beside an engine', /\bfits\b/.test(lineOf(lines, smallest.label)) && !/best fit/.test(text), lineOf(lines, smallest.label))
  check('with 1.4 GiB free, the line under the small file under the cursor says what it needs, what is free right now and to close other apps first, and no line above the rows says it again', hintOf(lines) === `needs 4.3 GiB free and ${gibWords(1.4 * GIB)} is free right now: close other apps before a rewrite` && !/free on this machine/.test(joined), joined.slice(0, 900))
  check('it names /paraphrase and how to turn it on', /\/paraphrase/.test(joined) && /enable paraphrase in \/extensions \(press space on paraphrase\)/.test(joined), joined.slice(0, 700))
  check('a machine with a GPU is told nothing about speed', !/slow/.test(text), text.slice(0, 500))
  check('the cursor opens on the best fit', lineOf(lines, smallest.label).includes('❯') || /^[›❯>]/.test(lineOf(lines, smallest.label)), lineOf(lines, smallest.label))

  section('enter on a row that needs a download asks once, with its size and where it goes')
  await press(m, KEY.enter)
  const ask = flat(m.lines())
  save('ask', 120, m.lines())
  check('the ask names the size and the folder', /3\.9 GB/.test(ask) && ask.replace(/\n/g, '').includes(join(bank, 'jialinyyzz--humanizer')), ask.slice(-700))
  check('nothing was downloaded or sent yet', w.installed.length === 0 && w.sent.length === 0)
  await press(m, KEY.esc)
  check('esc at the ask goes back: nothing downloaded, nothing sent, the panel still open', w.installed.length === 0 && w.sent.length === 0 && w.closed.length === 0 && flat(m.lines()).includes(q8.label))
  await press(m, KEY.enter)
  await press(m, KEY.enter)
  await waitFor(() => w.sent.length > 0, 5000)
  check('enter twice downloads it once', w.installed.join() === smallest.id, w.installed.join())
  check('the pick is remembered', w.remembered.join() === smallest.id, w.remembered.join())
  check('the session is told to use it', w.sent.join() === `/copyedit use ${smallest.id}`, w.sent.join())
  check('the panel closes', w.closed.length === 1)
  m.unmount()
}

section('a machine whose GPU cannot be read: no best fit, one line says so and that the processor alone is slow, /paraphrase named')
{
  const w = world({})
  const m = await open({ ramBytes: 32 * 1024 ** 3, usableBytes: 22.4 * 1024 ** 3 }, w, 120, 40)
  const joined = flat(m.lines()).replace(/\n/g, ' ')
  save('unread', 120, m.lines())
  check('no row is marked the best fit', !/best fit/.test(joined), joined.slice(0, 700))
  check('one line says Mercury cannot read this GPU and that the processor alone is slow', joined.includes("Mercury cannot read this machine's GPU, and a rewrite on the processor alone is slow."), joined.slice(0, 700))
  check('it names /paraphrase', /\/paraphrase/.test(joined), joined.slice(0, 700))
  m.unmount()
}

section('a machine with the memory and no GPU: no best fit, a slow rewrite said, /paraphrase named, rows still pickable')
{
  const w = world({})
  const m = await open(WIN_16, w, 120, 40)
  const lines = m.lines()
  save('nogpu', 120, lines)
  const text = flat(lines)
  const joined = text.replace(/\n/g, ' ')
  check('no row is marked the best fit', !/best fit/.test(text), text)
  check('it says a rewrite will be slow here', /a rewrite will be slow here/.test(joined), joined.slice(0, 700))
  check('it names /paraphrase and how to turn it on', /\/paraphrase/.test(joined) && /enable paraphrase in \/extensions \(press space on paraphrase\)/.test(joined), joined.slice(0, 700))
  check('it says plainly that /paraphrase sends the text to Scribbr\'s site', /\/paraphrase, which sends your text to Scribbr's site to rewrite it/.test(joined), joined.slice(0, 700))
  check('the rows that fit its memory say fits', /\bfits\b/.test(lineOf(lines, smallest.label)) && !/does not fit/.test(lineOf(lines, q6.label)) && /does not fit/.test(lineOf(lines, q8.label)), lineOf(lines, smallest.label))
  check('the cursor opens on the smallest file that fits', lineOf(lines, smallest.label).includes('❯'), lineOf(lines, smallest.label))
  await press(m, KEY.enter)
  check('enter on it asks to download it: the row is pickable', /3\.9 GB/.test(flat(m.lines())) && w.sent.length === 0, flat(m.lines()).slice(-500))
  await press(m, KEY.enter)
  await waitFor(() => w.sent.length > 0, 5000)
  check('a second enter downloads it and turns Copyedit on with it', w.installed.join() === smallest.id && w.sent.join() === `/copyedit use ${smallest.id}`, JSON.stringify(w))
  m.unmount()
}

section('enter on a row that does not fit: the fit\'s sentence, nothing downloaded')
{
  const w = world({})
  const m = await open(AIR_8, w, 120, 40)
  const first = flat(m.lines()).split('\n').findIndex(line => isRow(line, q8.label))
  const at = flat(m.lines()).split('\n').findIndex(line => isRow(line, smallest.label))
  await press(m, KEY.up, at - first)
  await press(m, KEY.enter)
  const text = flat(m.lines()).replace(/\n/g, ' ')
  check('the panel says the fit\'s sentence', text.includes(copyeditFit(q8, AIR_8).sentence.slice(0, 40)), text.slice(-600))
  check('nothing was downloaded, sent or remembered', w.installed.length === 0 && w.sent.length === 0 && w.remembered.length === 0)

  section('escape leaves everything as it was')
  await press(m, KEY.esc)
  check('the panel closes with nothing sent, remembered or downloaded', w.closed.length === 1 && w.sent.length === 0 && w.remembered.length === 0 && w.installed.length === 0)
  check('the settings hold no engine', getGlobalConfig().copyeditEngine === undefined, String(getGlobalConfig().copyeditEngine))
  m.unmount()
}

section('enter on a downloaded row picks it at once; the off row turns Copyedit off')
{
  const w = world({ [q8.id]: 'ready' })
  const m = await open(MAC_48, w, 120, 40)
  await press(m, KEY.enter)
  await waitFor(() => w.sent.length > 0, 5000)
  check('no ask, no download: the session is told to use it', w.installed.length === 0 && w.sent.join() === `/copyedit use ${q8.id}` && w.remembered.join() === q8.id, JSON.stringify(w))
  m.unmount()
  const again = world({ [q8.id]: 'ready' }, q8.id)
  const n = await open(MAC_48, again, 120, 40)
  await press(n, KEY.down, rows.length)
  await press(n, KEY.enter)
  await waitFor(() => again.sent.length > 0, 5000)
  check('the off row tells the session to turn it off and keeps the remembered engine', again.sent.join() === '/copyedit off' && again.remembered.length === 0 && again.closed.length === 1, JSON.stringify(again))
  n.unmount()
}

section('mounted as the product mounts it, its seams a new object at every draw: a check or a download runs to its end')
const stopped = (m: { lines: () => string[] }): boolean => flat(m.lines()).includes('Stopped')
{
  const w = world({ [q8.id]: 'unchecked' })
  const m = await open(MAC_48, w, 120, 40, { hold: 300, holder: {} })
  check('the cursor opens on the file in the Bank, whose card says enter checks it and turns Copyedit on only if it is the engine\'s', flat(m.lines()).includes("↵ checks the file, with no download, and turns Copyedit on if it is the engine's"), flat(m.lines()).slice(-600))
  check('the card promises no digest check, which a link or a file of another size never gets', !flat(m.lines()).includes('digest'), flat(m.lines()).slice(-600))
  await press(m, KEY.enter)
  await waitFor(() => w.sent.length > 0 || stopped(m), 5000)
  check('a file in the Bank: enter runs the check to its end', w.installed.join() === q8.id, JSON.stringify(w))
  check('the engine is remembered, the session is told to use it and the panel closes', w.remembered.join() === q8.id && w.sent.join() === `/copyedit use ${q8.id}` && w.closed.length === 1, JSON.stringify(w))
  check('the panel never says Stopped', !stopped(m), flat(m.lines()).slice(-400))
  m.unmount()
}
{
  const w = world({})
  const m = await open(MAC_48, w, 120, 40, { hold: 300, holder: {} })
  await press(m, KEY.enter)
  check('a file not downloaded: enter asks first', flat(m.lines()).replace(/\n/g, ' ').includes(`Download ${q8.label},`), flat(m.lines()).slice(-600))
  await press(m, KEY.enter)
  await waitFor(() => w.sent.length > 0 || stopped(m), 5000)
  check('enter again: the download runs to its end, the engine is remembered and the session is told to use it', w.installed.join() === q8.id && w.remembered.join() === q8.id && w.sent.join() === `/copyedit use ${q8.id}` && w.closed.length === 1, JSON.stringify(w))
  check('the panel never says Stopped', !stopped(m), flat(m.lines()).slice(-400))
  m.unmount()
}

section('the facts are read once at open, however often the panel is redrawn')
{
  const w = world({ [q8.id]: 'ready' })
  const holder: Redraw['holder'] = {}
  const m = await open(MAC_48, w, 120, 40, { hold: 0, holder })
  for (let draw = 0; draw < 5; draw++) {
    holder.redraw?.()
    await settle(60)
  }
  check('five redraws, one read', holder.draws === 5 && w.read === 1, `${holder.draws} redraws, ${w.read} reads`)
  m.unmount()
}

section('a row that fits this machine but needs more than is free now says so under the cursor, by the start check\'s reading')
{
  const short = { ...world({}), available: 6 * GIB }
  const m = await open(WIN_16, short, 120, 40)
  await press(m, KEY.up, 3)
  const want = `needs ${gibWords(copyeditNeededBytes(q6))} free and ${gibWords(6 * GIB)} is free right now: close other apps before a rewrite`
  check('on a 16 GB machine with 6 GiB free, the hint under Q6_K gives what it needs and what is free now', lineOf(m.lines(), q6.label).includes('❯') && hintOf(m.lines()) === want, `${want} · ${flat(m.lines()).slice(-700)}`)
  check('the row still says fits, and its card still says what Enter does', /\bfits\b/.test(lineOf(m.lines(), q6.label)) && !/does not fit/.test(lineOf(m.lines(), q6.label)) && flat(m.lines()).includes('↵ downloads'), flat(m.lines()).slice(-700))
  await press(m, KEY.down, 3)
  check('under a row that needs less than is free there is no hint', lineOf(m.lines(), smallest.label).includes('❯') && hintOf(m.lines()) === '', flat(m.lines()).slice(-700))
  m.unmount()
  const roomy = { ...world({}), available: 12 * GIB }
  const n = await open(WIN_16, roomy, 120, 40)
  await press(n, KEY.up, 3)
  check('with 12 GiB free, Q6_K reads as today: its card and no hint', lineOf(n.lines(), q6.label).includes('❯') && hintOf(n.lines()) === '' && flat(n.lines()).includes('↵ downloads'), flat(n.lines()).slice(-700))
  n.unmount()
  const whole = `needs ${gibWords(copyeditNeededBytes(q6))} free and ${gibWords(10 * GIB)} is free right now: close other apps before a rewrite`
  for (const columns of [100, 93, 80]) {
    const p = await open(WIN_16, { ...world({}), available: 10 * GIB }, columns, 40)
    await press(p, KEY.up, 3)
    check(`${columns} columns wide (100 is the narrowest full layout; a pane beside the panel leaves it less, 93 in the Windows box's 120-column console): the line with the widest figures is never cut, the whole sentence is there, wrapped or not`, lineOf(p.lines(), q6.label).includes('❯') && flat(p.lines()).replace(/\s+/g, ' ').includes(whole), `${whole} · ${flat(p.lines()).slice(-700)}`)
    p.unmount()
  }
  const running = { ...world({ [q6.id]: 'ready' }, q6.id), available: 6 * GIB }
  const o = await open(WIN_16, running, 120, 40)
  check('this session\'s own engine gets no hint: its process may hold the memory that is not free', lineOf(o.lines(), q6.label).includes('❯') && hintOf(o.lines()) === '' && flat(o.lines()).includes("this session's engine"), flat(o.lines()).slice(-700))
  o.unmount()
}

section('escape while a check runs stops it and says so')
{
  const w = world({ [q8.id]: 'unchecked' })
  const m = await open(MAC_48, w, 120, 40, { hold: 10_000, holder: {} })
  await press(m, KEY.enter)
  check('while the check runs the footer says esc stops it', flat(m.lines()).includes('esc stops'), flat(m.lines()).slice(-300))
  await press(m, KEY.esc)
  await waitFor(() => stopped(m), 5000)
  const said = flat(m.lines()).replace(/\n/g, ' ')
  check('escape stops the check and says so', said.includes(`Stopped: ${q8.label} is not ready`), said.slice(-400))
  check('nothing is checked, remembered or sent, and the panel stays open', w.installed.length === 0 && w.remembered.length === 0 && w.sent.length === 0 && w.closed.length === 0, JSON.stringify(w))
  m.unmount()
}

section('the Bank\'s drive is not connected: the question before a download says so and where the file would go')
{
  const w = { ...world({}), disconnected: '/Volumes/AWAY/mercury-model-bank' }
  const m = await open(MAC_48, w, 120, 40)
  await press(m, KEY.down, 1)
  await press(m, KEY.enter)
  const ask = flat(m.lines()).replace(/\n/g, '')
  check('the question says the Bank is not connected', ask.includes('The Bank at /Volumes/AWAY/mercury-model-bank is not connected'), ask.slice(-500))
  check('and where this download would go', ask.includes(`to ${join(bank, 'jialinyyzz--humanizer')} instead?`.replace(/ /g, '')) || flat(m.lines()).replace(/\n/g, ' ').replace(/\s+/g, '').includes(`to${join(bank, 'jialinyyzz--humanizer')}instead?`), ask.slice(-500))
  check('nothing was downloaded yet', w.installed.length === 0 && w.sent.length === 0)
  m.unmount()
}

section('the panel shows an error it meets while reading, and Escape closes it')
{
  const w = world({})
  const m = await mountOffscreen(shell(120, 40, h(CopyeditPanel as never, { onDone: (words?: string) => { w.closed.push(words) }, io: { facts: async () => { throw new Error('EACCES: permission denied, stat /Volumes/Shut/mercury-model-bank') } } } as never)), 120, 40)
  await waitFor(() => m.lines().some(line => line.includes('Mercury · copyedit')), 10_000).catch(() => undefined)
  await settle(200)
  const shown = flat(m.lines()).replace(/\n/g, ' ')
  check('the frame says what went wrong and what to do', shown.includes('Mercury · copyedit') && shown.includes('EACCES: permission denied, stat /Volumes/Shut/mercury-model-bank') && /\/copyedit/.test(shown), shown.slice(0, 600))
  await press(m, KEY.esc)
  check('Escape closes it', w.closed.length === 1, JSON.stringify(w.closed))
  m.unmount()
}

section('opening the panel stops an engine a killed Mercury left behind')
{
  const { getCwd } = await import('../../src/platform/files/cwd.ts')
  const orphan = await plantEngine(getCwd(), 'copyedit-0rphan02', await deadPid())
  const kept = await plantEngine(getCwd(), 'copyedit-0wned002', process.pid)
  const m = await open(MAC_48, world({}), 120, 40)
  check('the engine whose owner is gone is stopped', await goneWithin(orphan, 8000), String(orphan))
  check('the engine of a live owner is left running', !(await goneWithin(kept, 300)), String(kept))
  m.unmount()
  await endProcess(orphan)
  await endProcess(kept)
}

await releaseScratchHome(home)
done('prove-copyedit-panel')
