#!/usr/bin/env bun
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import figures from 'figures'
import stripAnsi from 'strip-ansi'
import stringWidth from 'string-width'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const frameDir = arg('--frames')
if (frameDir !== undefined) mkdirSync(frameDir, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'model-bare-list-rows-'))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
for (const spelling of ['MERCURY_CONFIG_DIR', 'MERCURY_HOME']) process.env[spelling] = home
for (const key of [
  'MERCURY_MODEL',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'ZAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'HF_TOKEN',
  'DEEPSEEK_API_KEY',
  'MOONSHOT_API_KEY',
  'KIMI_API_KEY',
  'MERCURY_OAUTH_TOKEN',
  'MERCURY_CUSTOM_MODEL_OPTION',
  'MERCURY_COMPAT_BASE_URL',
  'MERCURY_LOCAL_BASE_URL',
  'MERCURY_DEFAULT_OPUS_MODEL',
  'MERCURY_DEFAULT_SONNET_MODEL',
  'MERCURY_DEFAULT_FABLE_MODEL',
  'MERCURY_DEFAULT_HAIKU_MODEL',
  'MERCURY_DISABLE_1M_CONTEXT',
  'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'CI',
  'NODE_ENV',
]) {
  delete process.env[key]
}
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CRITTER_IDLE = '0'
process.env.MERCURY_CRITTER_GAZE = '0'
process.env.MERCURY_CRITTER_SLEEP = '0'
process.env.MERCURY_LIVE_CLOCK = '0'
process.env.MERCURY_LIVE_GLYPHS = '0'
process.env.BROWSER = '/usr/bin/true'
const DEAD = 'http://127.0.0.1:1'
for (const base of [
  'ANTHROPIC_BASE_URL',
  'MERCURY_ANTHROPIC_OAUTH_BASE',
  'MERCURY_OPENAI_CHATGPT_BASE',
  'MERCURY_OPENAI_AUTH_BASE',
  'MERCURY_OPENROUTER_API_BASE',
  'MERCURY_OPENROUTER_AUTH_BASE',
  'MERCURY_GEMINI_API_BASE',
  'MERCURY_GEMINI_OAUTH_AUTH_BASE',
  'MERCURY_GEMINI_OAUTH_TOKEN_BASE',
  'MERCURY_DEEPSEEK_API_BASE',
  'MERCURY_HUGGINGFACE_HUB_BASE',
  'MERCURY_HUGGINGFACE_API_BASE',
  'MERCURY_ZAI_API_BASE',
  'MERCURY_MOONSHOT_OAUTH_BASE',
  'MERCURY_MOONSHOT_API_BASE',
  'MERCURY_MOONSHOT_CODING_BASE',
  'MERCURY_UPDATE_API_BASE_URL',
]) {
  process.env[base] = DEAD
}
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
const OPENAI_KEY = 'fixture-openai-key-not-a-real-key'
process.env.OPENAI_API_KEY = OPENAI_KEY

const MARKER = 'live · unknown to mercury'
const SOURCE = 'OpenAI API key (env)'
const OPENAI_TITLE = ' OPENAI · '
const SOL = 'gpt-5.6-sol'
const TERRA = 'gpt-5.6-terra'
const NOVA = 'gpt-5.7-nova'
const KNOWN = [SOL, TERRA, NOVA]
const KNOWN_NAMES: Record<string, string> = { [SOL]: 'GPT-5.6 Sol', [TERRA]: 'GPT-5.6 Terra', [NOVA]: 'GPT-5.7 Nova' }
const WHISPER = 'whisper-1'
const TTS = 'tts-1'
const BARE_NAMES: Record<string, string> = { [WHISPER]: 'Whisper 1', [TTS]: 'TTS 1', 'dall-e-3': 'Dall E 3', 'text-embedding-3-large': 'Text Embedding 3 Large', 'omni-moderation-latest': 'Omni Moderation Latest', 'babbage-002': 'Babbage 002', 'gpt-image-1': 'GPT Image 1' }
const BARE = Object.keys(BARE_NAMES)
const UNSERVED = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6 Astra', 'GPT-6.1 Sol', 'GPT-6.1 Terra', 'GPT-6 Sol', 'GPT-6 Luna', 'GPT-5.6 Luna', 'GPT-5.6 Cyber', 'GPT-5.5', 'GPT-5.5 Pro', 'GPT-5.5 Cyber', 'GPT-5.4', 'GPT-5.4 Pro', 'GPT-5.4 Mini', 'GPT-5.4 nano']
const bareRow = (id: string): Record<string, unknown> => ({ id, object: 'model', created: 1_700_000_000, owned_by: 'system' })
const OPENAI_LIST = { object: 'list', data: [...KNOWN, ...BARE].map(bareRow) }
let openaiList = OPENAI_LIST
const MOONSHOT_LIST = { object: 'list', data: [
  { ...bareRow('nano-9'), created: 400, owned_by: 'moonshot' },
  { ...bareRow('kimi-for-coding'), created: 300, owned_by: 'moonshot', context_length: 262_144, display_name: 'Kimi for Coding' },
  { ...bareRow('k3'), created: 100, owned_by: 'moonshot' },
] }
const DEEPSEEK_LIST = { object: 'list', data: [bareRow('v4-flash'), bareRow('deepseek-v4-pro')] }
let requests = 0
const ledger = join(scratch, 'wire.jsonl')
writeFileSync(ledger, '')
const fixture = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://fixture').pathname
  const answer = (status: number, body: unknown): void => {
    appendFileSync(ledger, JSON.stringify({ method: req.method, path, status, at: Date.now() }) + '\n')
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') return answer(404, { error: { message: `fixture: no route ${req.method} ${path}` } })
  if (path === '/v1/models') {
    if (req.headers.authorization !== `Bearer ${OPENAI_KEY}`) return answer(401, { error: { message: 'fixture refuses the credential' } })
    requests++
    return answer(200, openaiList)
  }
  if (path === '/moonshot/v1/models') return answer(200, MOONSHOT_LIST)
  if (path === '/deepseek/models') return answer(200, DEEPSEEK_LIST)
  return answer(404, { error: { message: `fixture: no route ${path}` } })
})
await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
const address = fixture.address()
if (address === null || typeof address === 'string') throw new Error('fixture has no port')
const BASE = `http://127.0.0.1:${address.port}`
process.env.MERCURY_OPENAI_API_BASE = `${BASE}/v1`
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith(BASE)) return realFetch(input as never, init)
  return new Response(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `fixture: no list at ${url}` } }), { status: 404, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

;(await import('../../src/platform/settings/config.js')).enableConfigs()
const React = (await import('react')).default
const { render } = await import('../../src/screen/themedRenderer.ts')
const { AppStoreContext, getDefaultAppState } = await import('../../src/screen/app-state/AppState.tsx')
const { createStore } = await import('../../src/platform/primitives/store.ts')
const { call } = await import('../../src/commands/model/mercuryModel.tsx')
const catalogue = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const moonshot = await import('../../src/models/roads/moonshot/moonshotCatalogue.ts')
const deepseek = await import('../../src/models/roads/deepseek/deepseekCatalogue.ts')
const options = await import('../../src/models/catalogue/modelOptions.ts')
const { getModelOptions, isProviderActionRow, OPENAI_MODEL_GROUP, MOONSHOT_MODEL_GROUP, DEEPSEEK_MODEL_GROUP, ZAI_MODEL_GROUP } = options
const { resolveResource } = await import('../../src/integrations/resources/registry.ts')
const owner = (await import('../../src/engine/run-owner/resolveOwner.ts')).ownerFromToolUseContext({})
type RecordPage = { providers: { provider: string; models: { id: string; displayName: string }[] }[] }

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail?: string, fixHint?: string): void {
  checks++
  if (!cond) failures++
  const failText = [detail, fixHint].filter(Boolean).join(' — ')
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && failText ? ` — ${failText}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
const record = (words: string): void => console.log(`  [record] ${words}`)
const flush = (ms = 50): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const until = async (ok: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms
  while (!ok() && Date.now() < deadline) await flush(25)
  return ok()
}
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const linesOf = (frame: string): string[] => frame.split('\n')
const innerOf = (line: string): string => line.replace(/^\s*│ (?:│ )?/, '').replace(/\s*│(?: │)?\s*$/, '')
const isHeading = (text: string): boolean => /^[▾▸❯] [A-Z][A-Z0-9.\- ]* · /.test(text)
const isDoorLine = (text: string): boolean => /^ {2}\S.* · (?:\d+ live|\d+ of \d+)/.test(text) && !/ ctx\b/.test(text)
const isRowText = (text: string): boolean => /^(?:❯ | {2})\S/.test(text) && !isHeading(text) && !isDoorLine(text) && !/^ {2}[↑↓] \d+ more/.test(text) && !/^ {2}[╭╰─│]/.test(text) && !(text.includes(' · ') && text.trim().split(/ {2,}/).length === 1)
const rowText = (line: string): string => (line.includes('│ │ ') ? `  ${(line.split('│ │ ')[1] ?? '').replace(/\s*│ │\s*$/, '')}` : innerOf(line))
const cellsOf = (text: string): string[] => text.replace(/^(?:❯ | {2})/, '').trim().split(/ {2,}/)
const nameOfCells = (cells: string[]): string => (cells[0] === '—' ? cells[1] ?? '' : cells[0] ?? '')
const sameName = (painted: string, name: string): boolean => painted === name || (painted.endsWith('…') && name.startsWith(painted.slice(0, -1)))
const rowLines = (frame: string): string[] => linesOf(frame).filter(line => new RegExp(`│ (?:│ | {2}|${figures.pointer} )`).test(line) && isRowText(rowText(line)))
const rowNames = (frame: string): string[] => rowLines(frame).map(line => nameOfCells(cellsOf(rowText(line))))
const rowLine = (frame: string, name: string): string => rowLines(frame).find(line => sameName(nameOfCells(cellsOf(rowText(line))), name)) ?? ''
const hasRow = (frame: string, name: string): boolean => rowLine(frame, name) !== ''
const headingOf = (frame: string, title: string): string => innerOf(linesOf(frame).find(line => line.includes(title)) ?? '').trim()
const cardOf = (frame: string): string[] => {
  const lines = linesOf(frame)
  const at = lines.findIndex(line => {
    const text = innerOf(line)
    return text.startsWith(`${figures.pointer} `) && isRowText(text)
  })
  if (at < 0) return []
  const head = innerOf(lines[at]!).slice(figures.pointer.length + 1).trimEnd()
  const after = lines[at + 1]
  if (after === undefined) return [head]
  const sub = innerOf(after).trimEnd()
  const isTag = sub.startsWith('  ') && sub.trim() !== '' && !isRowText(sub) && !isHeading(sub) && !isDoorLine(sub) && !/^ {2}[↑↓] \d+ more/.test(sub)
  return isTag ? [head, sub.trim()] : [head]
}
const focusOf = (frame: string): string => {
  const head = cardOf(frame)[0]
  return head === undefined ? '' : nameOfCells(cellsOf(`  ${head}`))
}
const cardWords = (frame: string): string => (cardOf(frame)[1] ?? '').trim()
const ctxCell = (frame: string, name: string): string => cellsOf(rowText(rowLine(frame, name))).find(cell => / ctx$/.test(cell)) ?? ''
const blankCtx = (frame: string, ids: string[]): boolean => ids.every(id => hasRow(frame, BARE_NAMES[id]!) && ctxCell(frame, BARE_NAMES[id]!) === '')
const ctxWords = (frame: string, ids: string[]): string => ids.map(id => `${BARE_NAMES[id]} "${hasRow(frame, BARE_NAMES[id]!) ? ctxCell(frame, BARE_NAMES[id]!) : 'no row'}"`).join(' · ')
const NAME_HINT = 'the names this proof expects are BARE_NAMES in this file, the names modelChoiceOf (src/commands/model/picker/rows.ts) takes from deriveLiveModelName (src/models/facts/liveModelName.ts)'
const ctxCol = (frame: string, name: string): number => rowLine(frame, name).indexOf(ctxCell(frame, name))
const liveOf = (frame: string, title: string): number => Number(/· (\d+) live/.exec(headingOf(frame, title))?.[1] ?? -1)
const fits = (frame: string, columns: number, rows: number): boolean => linesOf(frame).length <= rows && linesOf(frame).every(line => stringWidth(line) <= columns)
const file = (name: string, frame: string): void => {
  if (frameDir !== undefined) writeFileSync(join(frameDir, `${name}.txt`), frame + '\n')
}
type Band = { columns: number; rows: number }
const BANDS: Band[] = [{ columns: 178, rows: 51 }, { columns: 80, rows: 21 }]
const tag = (band: Band): string => `${band.columns}x${band.rows}`
const openaiRows = () => getModelOptions().filter(o => o.group === OPENAI_MODEL_GROUP && !isProviderActionRow(o.value))
const liveOpenaiRows = () => openaiRows().filter(o => o.unavailable === undefined)

async function mount(model: string, band: Band) {
  const stdout = Object.assign(new PassThrough(), { columns: band.columns, rows: band.rows })
  stdout.resume()
  const input: string[] = []
  const stdin = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode() { return this }, setEncoding() { return this }, read() { return input.shift() ?? null }, readableLength: 0, unref() { return this }, ref() { return this }, pause() { return this }, resume() { return this } })
  const store = createStore({ ...getDefaultAppState(), engineModel: model }, () => {})
  const done: string[] = []
  const picker = await call((result?: string) => { done.push(result ?? '') }, { messages: [] } as never, '')
  const instance = await render(React.createElement(AppStoreContext.Provider, { value: store }, picker), { stdout: stdout as never, stdin: stdin as never, patchConsole: false })
  const frame = (): string => stripAnsi(instance.lastFrame()).replace(/\n$/, '')
  await until(() => /^\s*╰/.test(linesOf(frame()).at(-1) ?? '') && frame().includes('Mercury · model'), 5000)
  await flush(150)
  const press = async (keys: string, expectChange = true): Promise<boolean> => {
    const before = frame()
    input.push(keys)
    stdin.emit('readable')
    await until(() => frame() !== before, expectChange ? 2000 : 150)
    await flush(40)
    return frame() !== before
  }
  return { frame, press, done, unmount: () => instance.unmount() }
}

const primeOpenai = async (): Promise<void> => {
  catalogue.__resetOpenaiCatalogueForTest()
  const snapshot = await catalogue.refreshOpenaiCatalogue('api-key', { force: true })
  if (snapshot === null || snapshot.models.length === 0 || snapshot.lastError !== undefined) throw new Error(`the priming read did not land: ${JSON.stringify(snapshot)}`)
}

try {
  section('§1 the composer: every id of the bare list is a selectable OpenAI row, the parsed rows first, the unknown ones marked')
  {
    await primeOpenai()
    const availability = catalogue.getGptSeatAvailability()
    check('the bare list qualifies every id: the seat is ready with ten ids, the three gpt ids first', availability.state === 'ready' && availability.ids.join(',') === [...KNOWN, ...BARE].join(','), JSON.stringify(availability), 'getGptSeatAvailability in src/models/roads/openai/openaiCatalogue.ts must report ready with every id of the bare /v1/models list, the gpt ids first')
    const rows = openaiRows()
    const live = liveOpenaiRows()
    record(`the OpenAI section: ${rows.map(row => `${row.value}${row.description === '' ? '' : ` [${row.description}]`}${row.unavailable === undefined ? '' : ' (unavailable)'}`).join(' · ')}`)
    check('nothing filtered: the seven bare ids are selectable rows, in the list\'s order, after the three gpt rows', live.map(row => row.value).join(',') === [...KNOWN, ...BARE].join(','), live.map(row => row.value).join(','), 'getModelOptions in src/models/catalogue/modelOptions.ts must list every id of the bare list as a selectable OpenAI row, in the list order after the three gpt rows')
    check('the unserved pins still trail as visible-but-unavailable rows', rows.slice(live.length).map(row => row.label).join(',') === UNSERVED.join(',') && rows.slice(live.length).every(row => row.unavailable !== undefined), rows.slice(live.length).map(row => row.label).join(','), 'getModelOptions in src/models/catalogue/modelOptions.ts must keep the unserved pins after the live rows, each marked unavailable')
    const unknown = live.filter(row => BARE.includes(row.value))
    check(`each of the seven carries the marker "${MARKER}" as its words`, unknown.length === 7 && unknown.every(row => row.description === MARKER), unknown.map(row => `${row.value}:"${row.description}"`).join(' · '), 'getModelOptions in src/models/catalogue/modelOptions.ts must give each live id the catalogue does not know the description live · unknown to mercury (the MARKER constant in this file)')
    check('each unknown row is named by its raw id and stays selectable', unknown.every(row => row.label === row.value && row.unavailable === undefined), unknown.map(row => `${row.value}:${row.label}`).join(','), 'getModelOptions in src/models/catalogue/modelOptions.ts must label an unknown live row with its raw id and leave it selectable')
    check('each unknown row carries the typed live-unknown field and states no window (the bare list states none)', unknown.every(row => row.liveUnknown === true && row.statedContextWindow === undefined), unknown.map(row => `${row.value}:${String(row.liveUnknown)}/${String(row.statedContextWindow)}`).join(' · '), 'getModelOptions in src/models/catalogue/modelOptions.ts must set liveUnknown true and no statedContextWindow on an unknown row of the bare list')
    check('the model-facing description of an unknown row says it is listed live and unknown to the catalogue, never a GPT agent', unknown.every(row => (row.descriptionForModel ?? '').startsWith(`${row.value} (${row.value}) — listed live by the connected OpenAI API key`) && (row.descriptionForModel ?? '').includes("unknown to Mercury's catalogue") && !(row.descriptionForModel ?? '').includes('a GPT primary agent')), unknown[0]?.descriptionForModel, 'the descriptionForModel that getModelOptions (src/models/catalogue/modelOptions.ts) builds for an unknown OpenAI row must start with the id and say it is listed live by the key and unknown to the catalogue')
    const known = live.filter(row => KNOWN.includes(row.value))
    check('a known bare id is unmarked: the pinned rows and the grammar-only row alike carry no words', known.length === 3 && known.every(row => row.description === '' && row.liveUnknown === undefined) && known.map(row => row.label).join(',') === KNOWN.map(id => KNOWN_NAMES[id]).join(','), known.map(row => `${row.value}:"${row.description}"`).join(' · '), 'getModelOptions in src/models/catalogue/modelOptions.ts must leave the three known gpt rows with an empty description and no liveUnknown, labelled by their catalogue names')
    check('the known rows keep their model-facing description', known.every(row => (row.descriptionForModel ?? '').includes('a GPT primary agent from the live catalogue')))
    check('the marker is the one exception to the neutral grammar: every other model row of every group stays wordless', getModelOptions().filter(o => !isProviderActionRow(o.value) && o.description !== '').every(o => o.description === MARKER && BARE.includes(o.value)), getModelOptions().filter(o => !isProviderActionRow(o.value) && o.description !== '' && o.description !== MARKER).map(o => `${o.value}:${o.description}`).join(' · '), 'in getModelOptions (src/models/catalogue/modelOptions.ts) only the unknown OpenAI ids may carry a description; a row listed here gained words it must not have')
  }

  for (const band of BANDS) {
    section(`§2 ${tag(band)} the picker: the seven rows after the gpt rows, the heading counting them, the marker under the focused unknown row`)
    await primeOpenai()
    const before = requests
    const open = await mount('whisper-1', band)
    await until(() => requests > before, 2000)
    await flush(100)
    const frame = open.frame()
    file(`open-${tag(band)}-whisper`, frame)
    record(`${tag(band)} open · heading "${headingOf(frame, OPENAI_TITLE)}" · rows ${rowNames(frame).join(',')} · card "${cardOf(frame).join(' / ')}" · ${WHISPER} row "${cellsOf(rowText(rowLine(frame, BARE_NAMES[WHISPER]!))).join(' | ')}" · cells ${ctxWords(frame, [WHISPER, TTS])} ${KNOWN_NAMES[NOVA]} "${ctxCell(frame, KNOWN_NAMES[NOVA]!)}" · live ${liveOf(frame, OPENAI_TITLE)}`)
    check(`${tag(band)}: the open reads the list once and the frame fits`, requests === before + 1 && fits(frame, band.columns, band.rows), `requests ${requests - before}`, 'opening the picker (call in src/commands/model/mercuryModel.tsx) must read the OpenAI list exactly once and draw a frame that fits the band; see the frame record above')
    check(`${tag(band)}: the heading counts every live id, the seven included`, /^[▾❯] OPENAI · .+ · 10 live$/.test(headingOf(frame, OPENAI_TITLE)), headingOf(frame, OPENAI_TITLE), 'the OpenAI heading painted by the picker (src/commands/model/mercuryModel.tsx) must count all ten live ids, the seven unknown ones included')
    const painted = rowNames(frame)
    const order = [...KNOWN.map(id => KNOWN_NAMES[id]!), ...BARE.map(id => BARE_NAMES[id]!), ...UNSERVED]
    const shown = order.slice(0, 12)
    const hidden = order.length - shown.length
    const windowStart = order.findIndex(name => painted.length > 0 && sameName(painted[0]!, name))
    const inOrder = band.rows >= 40
      ? painted.length >= shown.length && shown.every((name, index) => sameName(painted[index]!, name)) && (hidden === 0 || frame.includes(`↓ ${hidden} more · ↵ unfolds the rest`))
      : painted.length >= 3 && painted.some(name => sameName(name, BARE_NAMES[WHISPER]!)) && windowStart >= 0 && windowStart <= KNOWN.length && painted.every((name, index) => order[windowStart + index] !== undefined && sameName(name, order[windowStart + index]!))
    check(`${tag(band)}: the rows paint in provenance order after the gpt rows${band.rows >= 40 ? ' (all seven, then the unserved pins; the top group shows twelve and names the rest)' : ' (the window around the current row)'}`, inOrder, painted.join(','), `the picker rows (src/commands/model/mercuryModel.tsx) must paint the gpt rows, then the bare ids in list order, then the unserved pins; compare with order in this file; ${NAME_HINT}`)
    const whisperCells = cellsOf(rowText(rowLine(frame, BARE_NAMES[WHISPER]!)))
    check(`${tag(band)}: the current mark sits on ${WHISPER}, a selectable row painted under its name with its raw id beside it`, focusOf(frame) === BARE_NAMES[WHISPER] && hasRow(frame, BARE_NAMES[WHISPER]!) && whisperCells.includes(WHISPER) && whisperCells.includes('current'), `${focusOf(frame)} · ${rowText(rowLine(frame, BARE_NAMES[WHISPER]!))}`, `the picker (src/commands/model/mercuryModel.tsx) must open on the current row ${WHISPER} and paint its name, its raw id and the current mark; ${NAME_HINT}`)
    check(`${tag(band)}: the focused unknown row carries the marker as its words`, cardWords(frame) === MARKER, `card "${cardOf(frame).join(' / ')}"`, 'the focused-row card of the picker (src/commands/model/mercuryModel.tsx) must show the description of an unknown row, the MARKER text')
    check(`${tag(band)}: the heading counts the seven as live`, liveOf(frame, OPENAI_TITLE) === liveOpenaiRows().length, `${liveOf(frame, OPENAI_TITLE)} vs ${liveOpenaiRows().length}`)
    check(`${tag(band)}: an unknown row's context cell is blank, focused or not — the resolver's borrowed default never paints`, blankCtx(frame, [WHISPER, TTS]), ctxWords(frame, [WHISPER, TTS]), `the picker (src/commands/model/mercuryModel.tsx) must leave the context cell of a liveUnknown row blank, never the resolver default; a row read "no row" is not painted under its name: ${NAME_HINT}`)
    check(`${tag(band)}: the known rows keep their column and the rows still align (one ctx column)`, ctxCell(frame, KNOWN_NAMES[NOVA]!) === '200k ctx' && ctxCol(frame, KNOWN_NAMES[NOVA]!) > 0 && rowNames(frame).filter(name => ctxCell(frame, name) !== '').every(name => ctxCol(frame, name) === ctxCol(frame, KNOWN_NAMES[NOVA]!)), `${KNOWN_NAMES[NOVA]} "${ctxCell(frame, KNOWN_NAMES[NOVA]!)}" · ctx columns ${rowNames(frame).filter(name => ctxCell(frame, name) !== '').map(name => `${name}:${ctxCol(frame, name)}`).join(' ')}`)
    await open.press('\x1b[B')
    const next = open.frame()
    file(`walk-${tag(band)}-tts`, next)
    check(`${tag(band)}: the marker follows the cursor onto the next unknown row`, focusOf(next) === BARE_NAMES[TTS] && cardWords(next) === MARKER, `focus "${focusOf(next)}" · card "${cardOf(next).join(' / ')}"`, `after the down key the picker (src/commands/model/mercuryModel.tsx) must move focus to ${TTS}, painted as ${BARE_NAMES[TTS]}, and show the MARKER words in the card; ${NAME_HINT}`)
    check(`${tag(band)}: the focused unknown row's cell stays blank on the walk`, blankCtx(next, [TTS, WHISPER]), ctxWords(next, [TTS, WHISPER]), `the picker (src/commands/model/mercuryModel.tsx) must keep the context cell of a liveUnknown row blank while the cursor walks; a row read "no row" is not painted under its name: ${NAME_HINT}`)
    await open.press('\x1b[A')
    await open.press('\x1b[A')
    const known = open.frame()
    file(`walk-${tag(band)}-nova`, known)
    check(`${tag(band)}: a known bare id carries no words under its card`, focusOf(known) === KNOWN_NAMES[NOVA] && cardWords(known) === '', `focus "${focusOf(known)}" · card "${cardOf(known).join(' / ')}"`)
    check(`${tag(band)}: a known bare id keeps its column when focused`, ctxCell(known, KNOWN_NAMES[NOVA]!) === '200k ctx', `${KNOWN_NAMES[NOVA]} "${ctxCell(known, KNOWN_NAMES[NOVA]!)}"`)
    check(`${tag(band)}: the walked frames fit`, fits(next, band.columns, band.rows) && fits(known, band.columns, band.rows))
    open.unmount()
  }

  section('§3 ↵ on an unknown row takes the road every row takes')
  {
    await primeOpenai()
    const settle = async (steps: number, name: string): Promise<{ answer: string; frame: string }> => {
      const pick = await mount(SOL, BANDS[0]!)
      await flush(150)
      for (let step = 0; step < steps; step++) await pick.press('\x1b[B')
      check(`the cursor reaches ${name} from the current gpt row`, focusOf(pick.frame()) === name, focusOf(pick.frame()), `the down key in the picker (src/commands/model/mercuryModel.tsx) must walk the rows in the order of this file; ${NAME_HINT}`)
      await pick.press('\r', false)
      await until(() => pick.done.length > 0, 3000)
      const frame = pick.frame()
      pick.unmount()
      return { answer: pick.done[0] ?? '', frame }
    }
    const known = await settle(1, KNOWN_NAMES[TERRA]!)
    const unknown = await settle(3, BARE_NAMES[WHISPER]!)
    record(`↵ on ${TERRA} settles "${known.answer}" · ↵ on ${WHISPER} settles "${unknown.answer}"`)
    check('↵ on the unknown row takes the very road a known row takes: the switch road answers both with one sentence, and the picker refuses neither as gated', unknown.answer !== '' && unknown.answer === known.answer && !unknown.frame.includes('not selectable') && !known.frame.includes('not selectable'), `known "${known.answer}" · unknown "${unknown.answer}"`, 'enter on an unknown row in the picker (src/commands/model/mercuryModel.tsx) must settle through the same switch road as a known row, with the same answer and no not selectable gate')
  }

  section('§4 the key lanes: a live id the family\'s pins module cannot name is marked after the known rows; the Z.AI pins never are')
  {
    process.env.MERCURY_MOONSHOT_API_BASE = `${BASE}/moonshot/v1`
    process.env.MERCURY_DEEPSEEK_API_BASE = `${BASE}/deepseek`
    process.env.MOONSHOT_API_KEY = 'fixture-moonshot-key-not-a-real-key'
    process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-key-not-a-real-key'
    process.env.ZAI_API_KEY = 'fixture-zai-key-not-a-real-key'
    moonshot.__resetMoonshotCatalogueForTest()
    deepseek.__resetDeepseekCatalogueForTest()
    const kimi = await moonshot.refreshMoonshotCatalogue({ force: true })
    const seek = await deepseek.refreshDeepseekCatalogue({ force: true })
    check('both fixture lists land', kimi?.models.length === 3 && seek?.models.length === 2 && kimi.lastError === undefined && seek.lastError === undefined, JSON.stringify([kimi, seek]), 'refreshMoonshotCatalogue and refreshDeepseekCatalogue (src/models/roads/moonshot/moonshotCatalogue.ts and src/models/roads/deepseek/deepseekCatalogue.ts) must read the fixture lists this script serves without lastError')
    const all = getModelOptions()
    const lane = (group: string) => all.filter(o => o.group === group && !isProviderActionRow(o.value))
    const kimiRows = lane(MOONSHOT_MODEL_GROUP)
    record(`Moonshot: ${kimiRows.map(row => `${row.value}${row.description === '' ? '' : ` [${row.description}]`}`).join(' · ')}`)
    check('Moonshot: the served rows lead newest first (no pinned head, 44az), both known and unmarked; the foreign id is marked and trails them', kimiRows.map(row => row.value).join(',') === 'kimi-for-coding,k3,nano-9' && kimiRows.slice(0, 2).every(row => row.description === '') && kimiRows[2]?.description === MARKER && kimiRows.every(row => row.unavailable === undefined), kimiRows.map(row => `${row.value}:"${row.description}"`).join(' · '))
    check('Moonshot: the marked row says it is listed live and unknown to the catalogue', (kimiRows[2]?.descriptionForModel ?? '').includes('listed live by the Moonshot account') && (kimiRows[2]?.descriptionForModel ?? '').includes("unknown to Mercury's catalogue"), kimiRows[2]?.descriptionForModel)
    const seekRows = lane(DEEPSEEK_MODEL_GROUP)
    record(`DeepSeek: ${seekRows.map(row => `${row.value}${row.description === '' ? '' : ` [${row.description}]`}`).join(' · ')}`)
    check('DeepSeek: the pinned id is unmarked, the unpinned live id is marked and trails it', seekRows.map(row => row.value).join(',') === 'deepseek-v4-pro,v4-flash' && seekRows[0]?.description === '' && seekRows[1]?.description === MARKER && seekRows.every(row => row.unavailable === undefined), seekRows.map(row => `${row.value}:"${row.description}"`).join(' · '))
    check('the counts the headings read count the marked rows too', moonshot.moonshotCatalogueSourceWords() === '3 models live' && deepseek.deepseekCatalogueSourceWords() === '2 models live', `${moonshot.moonshotCatalogueSourceWords()} · ${deepseek.deepseekCatalogueSourceWords()}`)
    check('the marked key-lane rows carry the typed live-unknown field; a window rides the typed field only where the list or a pin states one', kimiRows[2]?.liveUnknown === true && seekRows[1]?.liveUnknown === true && kimiRows[2]?.statedContextWindow === undefined && seekRows[1]?.statedContextWindow === undefined && kimiRows[0]?.liveUnknown === undefined && kimiRows[0]?.statedContextWindow === 262_144 && kimiRows[1]?.statedContextWindow === 1_048_576 && seekRows[0]?.statedContextWindow === 1_048_576, [...kimiRows, ...seekRows].map(row => `${row.value}:${String(row.liveUnknown)}/${String(row.statedContextWindow)}`).join(' · '))
    check('Z.AI: dated pins, no live list, nothing marked', lane(ZAI_MODEL_GROUP).length > 0 && lane(ZAI_MODEL_GROUP).every(row => row.description === ''))
    for (const key of ['MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'ZAI_API_KEY']) delete process.env[key]
    process.env.MERCURY_MOONSHOT_API_BASE = DEAD
    process.env.MERCURY_DEEPSEEK_API_BASE = DEAD
    moonshot.__resetMoonshotCatalogueForTest()
    deepseek.__resetDeepseekCatalogueForTest()
  }

  section('§5 the model record: mercury://models names each row with the name the picker paints')
  {
    await primeOpenai()
    const open = await mount(WHISPER, BANDS[0]!)
    await flush(150)
    const frame = open.frame()
    file(`record-${tag(BANDS[0]!)}-whisper`, frame)
    open.unmount()
    const ids = [...KNOWN, ...BARE]
    const nameOf = (id: string): string => KNOWN_NAMES[id] ?? BARE_NAMES[id]!
    const paintedOf = (id: string): string => nameOfCells(cellsOf(rowText(rowLines(frame).find(line => cellsOf(rowText(line)).includes(id)) ?? '')))
    const live = await resolveResource('mercury://models', { owner, cwd: scratch, engineModel: WHISPER })
    const text = live.state === 'ok' ? live.resource.text ?? '' : `state ${live.state}`
    const page = live.state === 'ok' ? (live.resource.structured as RecordPage).providers.find(provider => provider.provider === 'openai') : undefined
    const named = (id: string): string => page?.models.find(row => row.id === id)?.displayName ?? 'no row'
    const lineOf = (id: string): string => text.split('\n').find(line => line === `  ${id}` || line.startsWith(`  ${id}  `)) ?? 'no line'
    const hint = 'liveModelsReference in src/integrations/resources/adapters/models.ts names each row with pickerNameOf (src/commands/model/picker/rows.ts), the name modelChoiceOf and orderedModelChoices give that row in the picker'
    record(`the record's OpenAI rows: ${ids.map(id => `${id} "${named(id)}" (painted "${paintedOf(id)}")`).join(' · ')}`)
    const unlike = ids.filter(id => named(id) !== nameOf(id) || !sameName(paintedOf(id), named(id)))
    check('the record lists every id of the bare list on the OpenAI page, each under the name the picker paints', unlike.length === 0, unlike.map(id => `${id}: record "${named(id)}", painted "${paintedOf(id)}"`).join(' · '), hint)
    const unnamed = ids.filter(id => !lineOf(id).startsWith(`  ${id}  ${nameOf(id)}`))
    check('the text the model reads gives each id that name beside it', unnamed.length === 0, unnamed.map(id => lineOf(id).trim()).join(' | '), hint)
  }

  section('§6 two ids that one name would serve: the picker tells them apart, and the record names each as the picker paints it')
  {
    const TWIN = 'tts_1'
    const twins = [TTS, TWIN]
    openaiList = { object: 'list', data: [...KNOWN, ...twins].map(bareRow) }
    await primeOpenai()
    const open = await mount(SOL, BANDS[0]!)
    await flush(150)
    const frame = open.frame()
    file(`twins-${tag(BANDS[0]!)}`, frame)
    open.unmount()
    const paintedOf = (id: string): string => nameOfCells(cellsOf(rowText(rowLines(frame).find(line => cellsOf(rowText(line)).includes(id)) ?? '')))
    const live = await resolveResource('mercury://models', { owner, cwd: scratch, engineModel: SOL })
    openaiList = OPENAI_LIST
    const text = live.state === 'ok' ? live.resource.text ?? '' : `state ${live.state}`
    const page = live.state === 'ok' ? (live.resource.structured as RecordPage).providers.find(provider => provider.provider === 'openai') : undefined
    const named = (id: string): string => page?.models.find(row => row.id === id)?.displayName ?? 'no row'
    const lineOf = (id: string): string => text.split('\n').find(line => line === `  ${id}` || line.startsWith(`  ${id}  `)) ?? 'no line'
    const hint = 'liveModelsReference in src/integrations/resources/adapters/models.ts names each row with pickerNameOf (src/commands/model/picker/rows.ts), the names orderedModelChoices gives the picker rows, ties told apart by normalizePickerRows (src/models/facts/liveModelName.ts)'
    record(`the twins: ${twins.map(id => `${id} painted "${paintedOf(id)}", record "${named(id)}"`).join(' · ')}`)
    check('the picker paints the two ids of one group under two names', twins.every(id => paintedOf(id) !== '') && paintedOf(TTS) !== paintedOf(TWIN), twins.map(paintedOf).join(' | '), 'normalizePickerRows (src/models/facts/liveModelName.ts) tells apart two rows of one group that share a name')
    const unlike = twins.filter(id => !sameName(paintedOf(id), named(id)))
    check('the record names each of the two as the picker paints it', unlike.length === 0 && named(TTS) !== named(TWIN), twins.map(id => `${id}: record "${named(id)}", painted "${paintedOf(id)}"`).join(' · '), hint)
    const unnamed = twins.filter(id => !lineOf(id).startsWith(`  ${id}  ${named(id)}`))
    check('the text the model reads gives each of the two its own name beside its id', unnamed.length === 0 && named(TTS) !== named(TWIN), twins.map(id => lineOf(id).trim()).join(' | '), hint)
  }

} finally {
  globalThis.fetch = realFetch
  fixture.closeAllConnections()
  await new Promise<void>(resolve => fixture.close(() => resolve()))
  if (frameDir !== undefined) writeFileSync(join(frameDir, 'wire.jsonl'), readFileSync(ledger))
}
console.log(`\nprove-model-picker-bare-list-rows: ${checks} checks, ${failures === 0 ? 'green' : `${failures} failed`}; worlds kept at ${scratch}`)
process.exit(failures === 0 ? 0 : 1)
