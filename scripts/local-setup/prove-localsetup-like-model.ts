import { LOOPBACK_REFUSAL, loopbackFetch, plantOutsideFetch } from './fixtures/loopbackFetch.ts'
import { proofHome } from '../lib/hermetic.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'
import { KEY, mountOffscreen, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import stringWidth from 'string-width'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { delimiter, join } from 'node:path'
import { ggufBytes, plainModelHeader, qwen4DraftHead, qwen4Header } from './fixtures/ggufFixture.mjs'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
pinRecorderTerminal()
for (const name of ['MERCURY_CRITTER_IDLE', 'MERCURY_CRITTER_GAZE', 'MERCURY_CRITTER_SLEEP', 'MERCURY_LIVE_CLOCK', 'MERCURY_LIVE_GLYPHS', 'MERCURY_RECESS']) process.env[name] = '0'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.FORCE_COLOR = '3'
delete process.env.MERCURY_LOCAL_BASE_URL
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const MiB = 1024 ** 2
const GiB = 1024 ** 3
const METAL = 38_338 * MiB
const MACHINE = 48 * GiB
const MEASURED_WAKE_MS = 16_000
const standIn = join(import.meta.dir, 'fixtures/gguf-server.mjs')
const results: { label: string; ok: boolean; detail: string }[] = []
async function point(label: string, fix: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
    results.push({ label, ok: true, detail: '' })
    console.log(`  [PASS] ${label}`)
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 400)
    results.push({ label, ok: false, detail })
    console.log(`  [FAIL] ${label} — ${detail} — fix: ${fix}`)
  }
}
function expect(cond: boolean, words: string): asserts cond {
  if (!cond) throw new Error(words)
}

type Event = { type: string; line?: string; state?: string; words?: string; reason?: string; ready?: { model: string; toolCalled: boolean; ok: boolean } }
type Ask = { line: string; words: string; choices: { value: string; words: string; short?: string; input?: string; note?: string }[] }
type Answer = { value: string; text?: string } | 'stop'
interface Drive { events: Event[]; asks: Ask[]; lines: Record<string, Event>; done?: Event; notes: string[] }

const free = async (): Promise<number> => {
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return port
}

const bank = join(proofHome, 'bank')
const qwenDir = join(bank, 'unsloth--Qwen4-35B-A3B-GGUF')
const qwenFirst = 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf'
const qwenFiles: [string, Buffer][] = [[qwenFirst, ggufBytes(qwen4Header.shards[0])], ['UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf', ggufBytes(qwen4Header.shards[1])], ['mmproj-F16.gguf', ggufBytes(qwen4Header.projector)]]
const smallHeader = plainModelHeader({ architecture: 'llama', window: 131072, layers: 32, embedding: 4096, vocab: 128256, kvHeads: 8, ffn: 14336 })
const bigHeader = plainModelHeader({ architecture: 'llama', window: 131072, layers: 80, embedding: 8192, vocab: 128256, kvHeads: 8, ffn: 28672 })
const plant = (dir: string, files: [string, Buffer][]): void => {
  for (const [path, data] of files) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), data)
  }
}
const draftHeadFile: [string, Buffer] = ['MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf', ggufBytes(qwen4DraftHead)]
plant(qwenDir, [...qwenFiles, draftHeadFile])
plant(join(bank, 'fixture--Small-GGUF'), [['Small-Q6_K.gguf', ggufBytes(smallHeader)]])
plant(join(bank, 'fixture--Big-GGUF'), [['Big-Q4_K_M.gguf', ggufBytes(bigHeader)]])
const diskDir = join(bank, 'fixture-Disk-GGUF')
const diskFiles: [string, Buffer][] = [['Q8_0/Disk-Q8_0.gguf', ggufBytes(smallHeader)]]
plant(diskDir, diskFiles)

const hubRepo = 'fixture/Disk-GGUF'
const draftRepo = 'fixture/Qwen4-GGUF'
const twinRepo = 'fixture/Twin-GGUF'
const twinName = 'Twin-GGUF'
const twinOther = 'fixture/Twin-Instruct-GGUF'
const hubGoneRepo = 'fixture/None-GGUF'
const hubDeadName = 'Offline-GGUF'
const hubNoneName = 'Nothing-GGUF'
const twinFiles: [string, Buffer][] = [['Twin-Q4_K_M.gguf', ggufBytes(smallHeader)], ['Twin-Q8_0.gguf', ggufBytes(smallHeader)]]
const manyRepo = 'fixture/Many-GGUF'
const manyQuants = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q5_K_S', 'Q5_0', 'Q4_K_M', 'Q4_K_S', 'Q4_0', 'Q3_K_L', 'Q3_K_M', 'Q3_K_S', 'Q2_K']
const manyUnread = 'Q5_0'
const manyFiles: [string, Buffer][] = manyQuants.map(quant => [`Many-${quant}.gguf`, ggufBytes(smallHeader)])
const manyReads = { now: 0, most: 0 }
const MANY_HEADER_MS = 120
const hubRepos: Record<string, [string, Buffer][]> = { [hubRepo]: diskFiles, [draftRepo]: [...qwenFiles, draftHeadFile], [twinRepo]: twinFiles, [manyRepo]: manyFiles }
const hubRevision = 'c'.repeat(40)
const hubSaid = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'hub-search-2026-12-06.json'), 'utf8')) as Record<string, { id: string; downloads: number; pipeline_tag?: string }[]>
const hubSaidName = 'Qwen3.5-2B'
const hubHits: string[] = []
const hubHold: { on: boolean; release?: () => void } = { on: false }
const weightsAsked = (): string[] => hubHits.filter(hit => hit.includes('/resolve/'))
const hub = createServer((req, res) => {
  hubHits.push(req.url!)
  const url = new URL(req.url!, 'http://127.0.0.1')
  const json = (data: unknown): void => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)) }
  if (url.pathname === '/api/models' && url.searchParams.get('search') === twinName) return json([twinRepo, twinOther].map((id, at) => ({ id, downloads: 100 - at, pipeline_tag: 'text-generation', tags: ['gguf'], siblings: twinFiles.map(([path]) => ({ rfilename: path })) })))
  if (url.pathname === '/api/models' && url.searchParams.get('search') === hubNoneName) return json([])
  if (url.pathname === '/api/models' && url.searchParams.get('search') === hubSaidName && url.searchParams.get('pipeline_tag') === 'text-generation') return json(hubSaid['pipeline_tag=text-generation'])
  if (url.pathname === '/api/models' && url.searchParams.get('pipeline_tag') === null && url.searchParams.get('filter') === 'gguf') {
    const said = url.searchParams.get('search') === hubSaidName ? hubSaid['filter=gguf'] : url.searchParams.get('search') === 'whisper' ? hubSaid['whisper filter=gguf'] : undefined
    if (said !== undefined) return json(said)
  }
  for (const [repo, files] of Object.entries(hubRepos)) {
    if (url.pathname === '/api/models/' + repo && repo === twinRepo && hubHold.on) { hubHold.release = () => json({ sha: hubRevision }); return }
    if (url.pathname === '/api/models/' + repo) return json({ sha: hubRevision })
    if (url.pathname === '/api/models/' + repo + '/tree/' + hubRevision) return json(files.map(([path, data]) => ({ type: 'file', path, size: data.length, lfs: { size: data.length, oid: createHash('sha256').update(data).digest('hex') } })))
    const file = files.find(([path]) => url.pathname === '/' + repo + '/resolve/' + hubRevision + '/' + path)
    if (file && repo === manyRepo) {
      manyReads.now += 1
      manyReads.most = Math.max(manyReads.most, manyReads.now)
      setTimeout(() => {
        manyReads.now -= 1
        res.writeHead(file[0].includes(manyUnread) ? 500 : 206)
        res.end(file[1])
      }, MANY_HEADER_MS)
      return
    }
    if (file) { res.writeHead(206); res.end(file[1]); return }
  }
  res.writeHead(404).end()
})
await new Promise<void>(resolve => hub.listen(0, '127.0.0.1', resolve))
const hubBase = 'http://127.0.0.1:' + (hub.address() as { port: number }).port

const tools = join(proofHome, 'tools')
mkdirSync(tools, { recursive: true })
const engineScript = (path: string, build: string, extra: string[] = []): string => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${standIn}" --stand-in-build ${build} ${extra.join(' ')} "$@"\n`)
  chmodSync(path, 0o755)
  return path
}
const capture = join(proofHome, 'server.jsonl')
const captured = (): { args?: string[]; request?: { messages: { role: string; content: unknown }[]; tools?: unknown[]; model: string }; asleep?: boolean; broken?: boolean }[] => (existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
const argsOf = (rows = captured()): string[] => rows.filter(row => row.args).at(-1)?.args ?? []
const flagValue = (args: string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)

let downloads = 0
let windowWrites = 0
let switched = ''
const seam = (port: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  fetchImpl: loopbackFetch,
  home: proofHome,
  configHome: proofHome,
  cwd: proofHome,
  platform: 'darwin',
  totalMemoryBytes: MACHINE,
  availableMemory: async () => 40 * GiB,
  machine: { limitBytes: METAL, source: "Metal's working set" },
  serverCommand: process.execPath,
  serverArgs: [standIn, '--capture', capture],
  port,
  startWaitMs: 8000,
  sleep: async () => {},
  exists: (path: string) => path.startsWith(proofHome) || path === process.execPath,
  which: async () => undefined,
  currentModel: () => 'local/old',
  focusedConnector: () => ({ carrier: 'daemon', setModel: async (setting: string | null) => { switched = setting ?? ''; return { state: 'applied' } } }),
  persist: () => ({ sentence: 'saved' }),
  writeWindow: () => { windowWrites++ },
  bankRunner: { tunnel() { throw new Error('no tunnel') }, async run() { downloads++; throw new Error('the Bank downloader was called') } },
  hubBase,
  ...over,
})

async function drive(pick: unknown, answer: (ask: Ask) => Answer, io: Record<string, unknown>): Promise<Drive> {
  const { runGgufChecklist } = await import('../../src/models/local-setup/ggufRoad.ts')
  const run: Drive = { events: [], asks: [], lines: {}, notes: [] }
  const asked = engineAsked.length
  for await (const event of runGgufChecklist(pick as never, async ask => { run.asks.push(ask as Ask); return answer(ask as Ask) }, io as never)) {
    const row = event as Event
    run.events.push(row)
    if (row.type === 'line') run.lines[row.line!] = row
    if (row.type === 'note') run.notes.push(row.words!)
    if (row.type === 'done') run.done = row
  }
  if (engineAsked.length > asked) throw new Error(`the engine line asked "${engineAsked.slice(asked).join(' | ')}", which a proof never answers on its own`)
  return run
}
const engineAsked: string[] = []
const keep = (ask: Ask): Answer => {
  if (ask.line !== 'engine') return { value: ask.choices[0]!.value }
  engineAsked.push(ask.words)
  return 'stop'
}
async function stopServers(): Promise<void> {
  const { stopService } = await import('../../src/tools/engines/project-services/serviceManager.ts')
  await stopService(proofHome, 'local-gguf').catch(() => undefined)
}
async function bankRecipe(): Promise<unknown> {
  const { rememberBankFolder, sealBank, bankedHostRecipes } = await import('../../src/models/hosting/bank.ts')
  const { HOST_RECIPES } = await import('../../src/models/hosting/recipes.ts')
  const { hostRecipeSchema } = await import('../../src/models/hosting/recipesFile.ts')
  rememberBankFolder(bank)
  const template = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
  const row = (id: string, model: string, weightFile: string, quant: string, weightsGb: number, mmproj?: string) => hostRecipeSchema.parse({ image: template.image, cuda: template.cuda, install: template.install, engine: 'llamacpp', gpu: 'local', count: 1, vramGb: weightsGb, diskGb: weightsGb, id, label: model + ' · ' + quant, model, weightFile, ...(mmproj ? { mmproj } : {}), include: weightFile, weightsGb, source: 'https://huggingface.co/' + model, verification: 'planted for the proof', verified: { by: 'unverified', source: 'https://huggingface.co/' + model }, flags: [] })
  const recipes = [row('planted-qwen4', 'unsloth/Qwen4-35B-A3B-GGUF', qwenFirst, 'UD-Q4_K_XL', 37.14, 'mmproj-F16.gguf'), row('planted-small', 'fixture/Small-GGUF', 'Small-Q6_K.gguf', 'Q6_K', 6.6), row('planted-big', 'fixture/Big-GGUF', 'Big-Q4_K_M.gguf', 'Q4_K_M', 44)]
  for (const recipe of recipes) if (!bankedHostRecipes(bank).some(known => known.id === recipe.id)) await sealBank(recipe, bank, new AbortController().signal)
  return recipes[0]
}

try {
  const qwenRecipe = await bankRecipe().catch(error => { console.log(`  planting the Bank failed: ${error instanceof Error ? error.message : String(error)}`); return undefined })
  const { gibWords } = await import('../../src/models/local-server/localServerMemory.ts')
  const sizedModel = async (recipe: unknown): Promise<Record<string, any>> => {
    const { bankGgufModel } = await import('../../src/models/local-setup/ggufModels.ts')
    const { sizeGgufModel } = await import('../../src/models/local-setup/ggufSizing.ts')
    const { llamaEngineCandidates } = await import('../../src/models/local-setup/llamaEngine.ts')
    const io = seam(await free())
    return sizeGgufModel(await bankGgufModel(recipe as never, bank, MACHINE, 'darwin'), bank, (await llamaEngineCandidates(io as never))[0]!, METAL, io as never)
  }
  const qwenModel = (): Promise<Record<string, any>> => sizedModel(qwenRecipe)


  const React = await import('react')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
  const command = await import('../../src/commands/localsetup/localsetup.tsx')
  const slotIn = (host?: Record<string, unknown>) => React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(SettingsPopupSlot, { overlay: true, ...(host !== undefined ? { host: host as never } : {}) })))
  const screenAt = async (columns: number, rows: number, over: Record<string, unknown> = {}, host?: Record<string, unknown>, repo?: string): Promise<Mounted> => {
    const m = await mountOffscreen(slotIn(host), columns, rows)
    popup.openSettingsPopup(command.localSetupPopupRequest(undefined, { seam: seam(await free(), over), ...(repo !== undefined ? { repo } : {}) } as never))
    await waitFor(() => m.screen().includes('Qwen4-35B-A3B · UD') && !m.screen().includes('reading'), 20000)
    await settle(400)
    return m
  }
  const closeScreen = async (m: Mounted): Promise<void> => {
    m.unmount()
    popup.closeSettingsPopup()
    await settle(150)
  }
  const GROUPS = ['RUNNING HERE', 'BANK', 'HUGGING FACE', 'OLLAMA', 'A SERVER ALREADY RUNNING']
  const cursorLine = (m: Mounted): string => m.lines().find(line => /^\s*│?\s*❯ /.test(line)) ?? ''
  const walkTo = async (m: Mounted, words: string): Promise<boolean> => {
    for (const key of [KEY.down, KEY.up]) {
      for (let step = 0; step < 40; step++) {
        if (cursorLine(m).includes(words)) return true
        m.push(key)
        await settle(120)
      }
    }
    return false
  }

  await point('0 · /localsetup opens the shared popup and returns skip', 'call and localSetupPopupRequest in src/commands/localsetup/localsetup.tsx', async () => {
    const result = await command.call('', {} as never)
    expect(result.type === 'skip' && popup.settingsPopupRequest()?.view === 'localsetup', `the command answered ${result.type} and the popup is ${popup.settingsPopupRequest()?.view}`)
    popup.closeSettingsPopup()
  })

  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    await point(`1 · ${columns}×${rows}: the first screen opens on the models, grouped by where they come from, under the machine's own line, every row inside the width`, 'SetupList in src/commands/localsetup/SetupList.tsx and the readers in src/models/local-setup/setupList.ts', async () => {
      const m = await screenAt(columns, rows)
      try {
        const screen = m.screen()
        expect(screen.includes('THIS MAC · 48.0 GiB · 37.4 GiB for models'), 'the machine line is not drawn')
        const qwen = m.lines().find(line => line.includes('Qwen4-35B-A3B · UD'))
        expect(qwen?.includes('↵ works out what fits') === true, `before it is picked the Qwen 4 row reads "${qwen?.trim()}"`)
        expect(m.lines().length <= rows && m.lines().every(line => stringWidth(line) <= columns) && !screen.includes('RENDER ERROR'), `${m.lines().length} lines, widest ${Math.max(...m.lines().map(line => stringWidth(line)))}`)
        const seen = GROUPS.map(group => screen.indexOf(group + ' ·'))
        const drawn = seen.filter(index => index >= 0)
        for (let page = 0; page < 3 && seen.some(index => index < 0); page++) {
          m.push('\x1b[6~')
          await settle(300)
          GROUPS.forEach((group, i) => { if (seen[i]! < 0 && m.screen().includes(group + ' ·')) seen[i] = Number.MAX_SAFE_INTEGER - (GROUPS.length - i) })
        }
        expect(seen.every(index => index >= 0) && drawn.every((index, i) => i === 0 || index > drawn[i - 1]!), `the groups stand at ${seen.join(', ')} of ${GROUPS.join(', ')}`)
        expect(!['s skip', '↵ run', '↑↓ scroll', 'esc stop', 'step 1 of 6'].some(words => screen.includes(words)), 'a key of the old steps is still drawn')
      } finally { await closeScreen(m) }
    })
  }

  await point('2 · a model that does not fit stays on the list, dimmed, with what it needs; ↵ on it says so and the list stays', 'ggufRow in src/models/local-setup/setupList.ts and the none act in src/commands/localsetup/localsetup.tsx', async () => {
    const m = await screenAt(120, 40)
    try {
      const big = m.lines().find(line => line.includes('Big · Q4_K_M'))
      expect(big?.includes('does not fit · needs') === true, `the Big row reads "${big?.trim()}"`)
      expect(await walkTo(m, 'Big · Q4_K_M'), `the cursor never reached the Big row: ${cursorLine(m).trim()}`)
      m.push(KEY.enter)
      await settle(500)
      const lines = m.lines()
      expect(lines.some(line => line.includes('Big · Q4_K_M: does not fit · needs')) && lines.some(line => line.includes('BANK ·')) && !m.screen().includes('the window'), `after ↵ the screen reads: ${lines.filter(line => line.trim() !== '').slice(0, 4).join(' | ')}`)
    } finally { await closeScreen(m) }
  })

  await point('3 · ↵ on a Bank row reaches the checklist with no download; esc goes back to the list', 'the checklist phase of LocalSetupPopupBody (src/commands/localsetup/localsetup.tsx) and SetupChecklist', async () => {
    const before = downloads
    const m = await screenAt(120, 40)
    try {
      expect(await walkTo(m, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(m).trim()}`)
      m.push(KEY.enter)
      expect(await waitFor(() => m.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${m.lines().slice(1, 12).join(' | ')}`)
      const screen = m.screen()
      expect(screen.includes('✓ the model') && screen.includes('on this drive, checked') && screen.includes('1,048,576 tokens with a 4-bit cache · ↵ keeps it') && downloads === before && weightsAsked().length === 0, `the checklist reads: ${m.lines().filter(line => line.trim() !== '').slice(0, 12).join(' | ')} · ${downloads - before} downloads · ${weightsAsked().length} weight requests`)
      m.push(KEY.esc)
      expect(await waitFor(() => m.screen().includes('BANK ·') && !m.screen().includes('the window'), 15000), 'esc did not go back to the list')
    } finally { await closeScreen(m) }
  })

  for (const [current, row] of [['local/old', 'RUNNING HERE ·'], ['local/Small-Q6_K', 'Small · Q6_K']] as const) {
    await point(`22 · with ${current} as the session's model the list opens on ${row === 'RUNNING HERE ·' ? 'the top, RUNNING HERE' : 'that model\'s row'}, never where the reads happened to finish`, 'the landing of SetupList in src/commands/localsetup/SetupList.tsx and the rows\' selects in src/models/local-setup/setupList.ts', async () => {
      const m = await screenAt(80, 24, { currentModel: () => current })
      try {
        expect(await waitFor(() => cursorLine(m).includes(row), 5000), `the list opened with the cursor on "${cursorLine(m).trim()}"`)
      } finally { await closeScreen(m) }
    })
  }

  await point('4 · a letter types into the search, never skips; esc clears it, and esc again closes and keeps the model', 'the frame keys of MercuryModelPicker as SetupList draws it', async () => {
    const m = await screenAt(120, 40)
    try {
      m.push('s')
      await settle(300)
      expect(m.lines().some(line => /\/ s\b|^\s*│\s*s\s/.test(line) || line.includes('/ s')) && m.screen().includes('BANK'), `after s: ${m.lines().slice(3, 6).join(' | ')}`)
      m.push(KEY.esc)
      await settle(300)
      expect(popup.settingsPopupRequest() !== null, 'the first esc closed the popup instead of clearing the search')
      m.push(KEY.esc)
      expect(await waitFor(() => popup.settingsPopupRequest() === null, 5000) && switched === '', 'the second esc did not close the popup, or the model changed')
    } finally { await closeScreen(m) }
  })

  await point('5 · the fit: a 1,048,576-token GGUF on a 48 GB Mac fits at its trained window with the 4-bit cache, offers 524,288 at 8-bit and 262,144 at full precision, each line needs what llama-server projects for it, and once sized its row on the list says so', 'ggufProjectedFit and ggufOptionOf in src/models/local-setup/ggufFit.ts, sizeGgufModel in src/models/local-setup/ggufSizing.ts, ggufRow in src/models/local-setup/setupList.ts', async () => {
    const model = await qwenModel()
    expect(String(model.words).includes('fits · 1M ctx with a 4-bit cache'), `the row reads "${model.words}"`)
    const options = (model.derived?.options ?? []).map((option: { window: number; cache: string }) => `${option.window}:${option.cache}`)
    expect(options.join(' ') === '1048576:q4_0 524288:q8_0 262144:f16', `the window choices are ${options.join(' ') || 'none'}`)
    const chosen = model.derived.chosen
    expect(chosen.needBytes === (34_472 + 2_129) * MiB && chosen.takesBytes === (34_472 + 1_105) * MiB && chosen.limitBytes === 38_338 * MiB, `the trained window needs ${chosen.needBytes / MiB} MiB and takes ${chosen.takesBytes / MiB} of ${chosen.limitBytes / MiB}; llama-server projects 34,472 MiB, keeps 2,129 free (1,024 and the projector's 1,105) and counts 38,338`)
    const m = await screenAt(120, 40)
    try {
      const qwen = m.lines().find(line => line.includes('Qwen4-35B-A3B · UD'))
      expect(qwen?.includes('fits · 1M ctx with a 4-bit cache') === true && qwen.includes('1M ctx'), `once sized the Qwen 4 row reads "${qwen?.trim()}"`)
    } finally { await closeScreen(m) }
  })

  let port = await free()
  await point('6 · ↵ on a Bank row reaches the checklist with no download, starts the 1M model at its full window with the 4-bit cache, idle unload, the file\'s sampling and the table on the CPU, no draft head, and proves it with a tool call', 'runGgufChecklist in src/models/local-setup/ggufRoad.ts and ggufServerPlan in src/models/local-setup/ggufServer.ts', async () => {
    rmSync(capture, { force: true })
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port))
    expect(run.done?.reason === 'finished', `the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    expect(downloads === 0 && weightsAsked().length === 0, `weights were requested: ${downloads} downloads, ${weightsAsked().join(', ')}`)
    const windowAsk = run.asks.find(ask => ask.line === 'window')
    expect(windowAsk !== undefined, 'the window step did not offer its choices')
    expect(windowAsk.choices[0]!.words.startsWith('1,048,576 tokens with a 4-bit cache'), `the first window choice reads "${windowAsk.choices[0]!.words}"`)
    const args = argsOf()
    const expected: [string, string][] = [['--ctx-size', '1048576'], ['--cache-type-k', 'q4_0'], ['--cache-type-v', 'q4_0'], ['--sleep-idle-seconds', '900'], ['--temp', '1'], ['--top-p', '0.95'], ['--top-k', '20'], ['--override-tensor', 'per_layer_token_embd=CPU'], ['--load-mode', 'mmap'], ['--lazy-mode', 'on']]
    for (const [flag, value] of expected) expect(flagValue(args, flag) === value, `${flag} is ${flagValue(args, flag)} in ${args.join(' ')}`)
    expect(!args.includes('--spec-type') && !args.includes('--min-p'), `the start passed the draft head or a min_p the file does not give: ${args.join(' ')}`)
    expect(windowWrites === 0, 'the GGUF start wrote a Local model window setting')
    expect(/^MAGPIE-\d{4} · local\/Qwen4-35B-A3B-UD-Q4_K_XL · 1024k window \(served\) · reply in [\d.]+ s · read notes\.txt with a tool$/.test(run.lines.prove?.words ?? ''), `the proof line reads "${run.lines.prove?.words}"`)
    expect(switched === 'local/Qwen4-35B-A3B-UD-Q4_K_XL', `the session model became "${switched}"`)
  })
  await stopServers()

  await point('7 · today\'s start stays as the last choice, never the default, and picking it starts with exactly the arguments the base starts this model with', 'ggufChoices and ggufTodayOffered in src/models/local-setup/ggufModels.ts, the asBefore arguments in ggufServerPlan (src/models/local-setup/ggufServer.ts)', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'window' ? { value: ask.choices.at(-1)!.value } : keep(ask)), seam(port))
    const choices = run.asks.find(ask => ask.line === 'window')?.choices ?? []
    expect(choices.at(-1)?.words === '65,536 tokens at full precision with the draft head, as before', `the last window choice reads "${choices.at(-1)?.words}"`)
    expect(run.done?.reason === 'finished', `the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    const base = ['--model', join(qwenDir, qwenFirst), '--mmproj', join(qwenDir, 'mmproj-F16.gguf'), '--alias', 'Qwen4-35B-A3B-UD-Q4_K_XL', '--host', '127.0.0.1', '--port', String(port), '--jinja', '--spec-type', 'draft-mtp', '--n-gpu-layers', 'all', '--ctx-size', '65536', '--parallel', '1', '--flash-attn', 'on', '--cache-type-k', 'f16', '--cache-type-v', 'f16']
    const args = argsOf().slice(2)
    const at = base.findIndex((arg, index) => args[index] !== arg)
    expect(at < 0 && args.length === base.length, `today's start differs from the base's at argument ${at}: ${args.slice(Math.max(0, at - 2)).join(' ')}`)
  })
  await stopServers()

  await point('8 · the fit reaches every architecture: a file that is not Qwen 4 is sized by llama-server too and keeps the line it had first, and Qwen 4 keeps its largest window first', 'sizeGgufModel in src/models/local-setup/ggufSizing.ts, ggufChoices and ggufLargestFirst in src/models/local-setup/ggufModels.ts', async () => {
    const { ggufChoices } = await import('../../src/models/local-setup/ggufModels.ts')
    const { bankedHostRecipes } = await import('../../src/models/hosting/bank.ts')
    const other = await sizedModel(bankedHostRecipes(bank).find(recipe => recipe.id === 'planted-small')!)
    const kinds = ggufChoices(other as never).map(choice => choice.kind)
    expect(other.derived !== undefined && kinds[0] === 'today' && String(other.words).endsWith(' · fits · 128k ctx at full precision'), `the other architecture's row reads "${other.words}" and its choices are ${kinds.join(', ')}`)
    const qwen = await qwenModel()
    const options = (qwen.derived?.options ?? []).map((option: { window: number; cache: string }) => `${option.window}:${option.cache}`).join(' ')
    expect(options === '1048576:q4_0 524288:q8_0 262144:f16' && ggufChoices(qwen as never)[0]!.kind === 'derived' && qwen.derived.chosen.window === 1_048_576 && qwen.derived.chosen.cache === 'q4_0', `Qwen 4's windows are ${options || 'none'}`)
  })

  await point('9 · the engine: the first llama.cpp that loads the file is chosen, not the first found', 'llamaEngineFor in src/models/local-setup/llamaEngine.ts and the engine line of runGgufChecklist (src/models/local-setup/ggufRoad.ts)', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const old = engineScript(join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server'), '12774')
    const good = engineScript(join(tools, 'path/llama-server'), '12977')
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverCommand: undefined, serverArgs: undefined, which: async () => good }))
    rmSync(old, { force: true })
    expect(run.lines.engine?.words?.includes('b12977') === true, `the engine line reads "${run.lines.engine?.words}"`)
    expect(run.done?.reason === 'finished', `the checklist ended ${run.done?.reason}: ${run.done?.words}`)
  })
  await stopServers()

  await point('10 · no llama.cpp here loads the file: the engine line offers the pinned release with its size, refuses an archive whose sha256 differs and installs nothing, then fetches the right one into Mercury\'s folder and goes on', 'fetchLlamaRelease in src/models/local-engine/server/llama.ts, fetchLlamaEngine and llamaFetchWords in src/models/local-setup/llamaEngine.ts, the engine line of runGgufChecklist', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const stage = join(proofHome, 'release/llama-b13024')
    engineScript(join(stage, 'llama-server'), '13024')
    const archive = join(proofHome, 'release/llama-b13024-bin-macos-arm64.tar.gz')
    const packed = spawnSync('tar', ['-czf', archive, '-C', join(proofHome, 'release'), 'llama-b13024'])
    expect(packed.status === 0, `tar could not pack the stand-in release: ${packed.stderr}`)
    const bytes = readFileSync(archive)
    let served = bytes
    const release = createServer((_req, res) => { res.writeHead(200); res.end(served) })
    await new Promise<void>(resolve => release.listen(0, '127.0.0.1', resolve))
    const asset = { name: 'llama-b13024-bin-macos-arm64.tar.gz', url: 'http://127.0.0.1:' + (release.address() as { port: number }).port + '/llama-b13024-bin-macos-arm64.tar.gz', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const old = engineScript(join(tools, 'brew/llama-server'), '12774')
    const runtime = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server')
    try {
      served = Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from([bytes[bytes.length - 1]! ^ 1])])
      let fetches = 0
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => {
        if (ask.line !== 'engine') return keep(ask)
        fetches++
        if (fetches === 2) served = bytes
        return fetches <= 2 ? { value: 'fetch' } : 'stop'
      }, seam(port, { serverCommand: undefined, serverArgs: undefined, which: async () => old, release: { asset } }))
      const first = run.asks.find(ask => ask.line === 'engine')
      expect(first?.choices[0]?.words.includes('b13024') === true && first.choices[0]!.note?.includes('llama-b13024-bin-macos-arm64.tar.gz') === true && first.choices[0]!.note.includes('sha256'), `the engine line offers "${first?.choices[0]?.words}" with the note "${first?.choices[0]?.note}"`)
      expect(first.words.includes('b12969 or newer'), `the engine line says "${first.words}"`)
      const refused = run.asks[1]
      expect(refused?.words.includes('does not match its published sha256') === true && refused.words.includes('nothing was installed'), `after a bad archive the engine line says "${refused?.words}"`)
      expect(existsSync(runtime), `the fetched llama-server is not in ${runtime}`)
      expect(run.lines.engine?.words?.includes('b13024') === true && run.done?.reason === 'finished', `the engine line reads "${run.lines.engine?.words}" and the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    } finally {
      rmSync(old, { force: true })
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      await new Promise<void>(resolve => release.close(() => resolve()))
    }
  })
  await stopServers()

  await point('51 · a fetched llama-server the loader refuses: the engine line gives the loader\'s own line, the library\'s name whole, as the engine\'s install does, and the next look finds that binary in Mercury\'s folder and says the same of it, never "no llama.cpp on this machine"', 'fetchLlamaEngine and readLlamaEngine in src/models/local-setup/llamaEngine.ts say what llamaServerStartsOutcome (src/models/local-engine/server/llama.ts) says, and llamaEngineFor refuses such a binary in its words', async () => {
    port = await free()
    const LOADER = 'llama-server: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory'
    const stage = join(proofHome, 'unstartable/llama-b12977')
    mkdirSync(stage, { recursive: true })
    writeFileSync(join(stage, 'llama-server'), `#!/bin/sh\necho "${LOADER}" >&2\nexit 127\n`)
    chmodSync(join(stage, 'llama-server'), 0o755)
    utimesSync(join(stage, 'llama-server'), new Date('2026-01-02T03:04:05Z'), new Date('2026-01-02T03:04:05Z'))
    const archive = join(proofHome, 'unstartable/llama-b12977-bin-ubuntu-arm64.tar.gz')
    const packed = spawnSync('tar', ['-czf', archive, '-C', join(proofHome, 'unstartable'), 'llama-b12977'])
    expect(packed.status === 0, `tar could not pack the stand-in release: ${packed.stderr}`)
    const bytes = readFileSync(archive)
    const release = createServer((_req, res) => { res.writeHead(200); res.end(bytes) })
    await new Promise<void>(resolve => release.listen(0, '127.0.0.1', resolve))
    const asset = { name: 'llama-b12977-bin-ubuntu-arm64.tar.gz', url: 'http://127.0.0.1:' + (release.address() as { port: number }).port + '/llama-b12977-bin-ubuntu-arm64.tar.gz', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const runtime = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server')
    try {
      let asked = 0
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => {
        if (ask.line !== 'engine') return keep(ask)
        asked++
        return asked === 1 ? { value: 'fetch' } : asked === 2 ? { value: 'look' } : 'stop'
      }, seam(port, { serverCommand: undefined, serverArgs: undefined, which: async () => undefined, release: { asset } }))
      const [, afterFetch, afterLook] = run.asks.filter(ask => ask.line === 'engine')
      const says = `llama-server does not start on this machine (${LOADER})`
      expect(afterFetch?.words.includes(says) === true && !afterFetch.words.includes('name a llama-server instead'), `after the fetch the engine line says "${afterFetch?.words}"; the checklist ended ${run.done?.reason}: ${run.done?.words}`)
      expect(afterLook?.words.includes(says) === true && afterLook.words.includes(runtime) && !afterLook.words.includes('no llama.cpp on this machine'), `after looking again the engine line says "${afterLook?.words}"`)
    } finally {
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      await new Promise<void>(resolve => release.close(() => resolve()))
    }
  })
  await stopServers()

  await point('52 · a llama-server that states no release number is named and judged as Mercury\'s engine names and judges it: by its commit with "(build not stated)", never "b2"; the floor commit and a clone at the pin are taken as those builds, and the machine\'s line says the same', 'llamaEngineWords and llamaEngineFor in src/models/local-setup/llamaEngine.ts go through llamaCppWords and llamaStanding (src/models/local-engine/server/identity.ts); the machine line in readSetupMachine (src/models/local-setup/setupList.ts)', async () => {
    const { llamaEngineWords, llamaEngineFor } = await import('../../src/models/local-setup/llamaEngine.ts')
    const { llamaCppWords, LLAMACPP_RELEASE } = await import('../../src/models/local-engine/server/identity.ts')
    const { readSetupMachine } = await import('../../src/models/local-setup/setupList.ts')
    const said = [{ build: 2, commit: 'c37bd65' }, { build: 1, commit: '184f653' }, { build: 0 }, { build: 12977, commit: '1579b0254' }]
    const engineOf = (version: { build: number; commit?: string }): never => ({ path: '/x/llama-server', where: 'named', ...version, flags: new Set(['--sleep-idle-seconds']) }) as never
    const words = said.map(version => llamaEngineWords(engineOf(version)))
    const engines = said.map(version => `${llamaCppWords({ build: String(version.build), ...(version.commit !== undefined ? { commit: version.commit } : {}) })} (the llama-server you named)`)
    expect(words.join(' | ') === engines.join(' | ') && words[0] === 'llama.cpp c37bd65 (build not stated) (the llama-server you named)', `/localsetup says ${words.join(' | ')}; /model and /health say ${engines.join(' | ')}`)
    const { localGgufHeaders } = await import('../../src/models/local-setup/ggufModels.ts')
    const headers = await localGgufHeaders(join(bank, 'fixture--Small-GGUF'), 'Small-Q6_K.gguf')
    const standing = [{ build: 1, commit: '184f653' }, { build: 1, commit: LLAMACPP_RELEASE.commit.slice(0, 9) }, { build: 2, commit: 'c37bd65' }].map(version => {
      const choice = llamaEngineFor([engineOf(version)], headers as never)
      return choice.known !== undefined ? 'known' : choice.unchecked.length > 0 ? 'not checked' : 'refused'
    })
    expect(standing.join(', ') === 'known, known, not checked', `the floor commit, a clone at the pin and a build of neither are judged: ${standing.join(', ')}`)
    const floor = join(tools, 'floor/llama-server')
    mkdirSync(join(floor, '..'), { recursive: true })
    writeFileSync(floor, `#!/bin/sh\nif [ "$1" = --version ]; then echo "version: 1 (184f653)" >&2; exit 0; fi\nexec "${process.execPath}" "${standIn}" --stand-in-build 1 "$@"\n`)
    chmodSync(floor, 0o755)
    const line = (await readSetupMachine(seam(await free(), { serverCommand: undefined, serverArgs: undefined, which: async () => floor }) as never)).line
    rmSync(floor, { force: true })
    expect(line.includes('llama.cpp 184f653 (PATH)') && !line.includes('llama.cpp b1 '), `the machine's line reads "${line}"`)
  })

  await point('53 · the list says "↵ fetches llama.cpp" only where ↵ offers that fetch: no llama.cpp found and a release for this machine; with a llama.cpp found that Mercury cannot check, or with no release for the machine, the row says "↵ works out what fits"', 'the state of ggufRow and the machine read in readSetupMachine (src/models/local-setup/setupList.ts)', async () => {
    const { readSetupMachine, readSetupBank } = await import('../../src/models/local-setup/setupList.ts')
    const { LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
    const unstated = join(tools, 'unstated/llama-server')
    mkdirSync(join(unstated, '..'), { recursive: true })
    writeFileSync(unstated, `#!/bin/sh\nif [ "$1" = --version ]; then echo "version: 2 (c37bd65)" >&2; exit 0; fi\nexec "${process.execPath}" "${standIn}" --stand-in-build 2 "$@"\n`)
    chmodSync(unstated, 0o755)
    const stateOf = async (over: Record<string, unknown>): Promise<string> => {
      const io = seam(await free(), { serverCommand: undefined, serverArgs: undefined, ...over })
      const rows = (await readSetupBank(await readSetupMachine(io as never), io as never)).rows
      return rows.find(row => row.name.includes('Qwen4-35B-A3B'))?.state ?? 'no Qwen 4 row'
    }
    const asset = LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal']!
    const short = { needs: '2.38', has: '2.36', platform: 'linux', arch: 'arm64' }
    const states = [await stateOf({ which: async () => unstated, release: { asset } }), await stateOf({ which: async () => undefined, release: { short } }), await stateOf({ which: async () => undefined, release: { asset } })]
    rmSync(unstated, { force: true })
    expect(states.join(' | ') === '↵ works out what fits | ↵ works out what fits | ↵ fetches llama.cpp, then works out what fits', `a llama.cpp found that cannot be checked, none found and no release, none found and a release: ${states.join(' | ')}`)
  })

  await point('54 · off the Mac, before llama-server is asked, a file is refused for its size only against the device the found llama.cpp serves on: beside an 8 GiB NVIDIA card and 64 GiB of memory a CPU build is judged by the memory and a build that lists the card by the card less a tenth; with none found no file is refused for its size; a card larger than the PC\'s memory holds what the memory would not', 'readGgufMachine (src/models/local-setup/ggufFit.ts) gives the memory off the Mac, and llamaDevice (src/models/local-setup/llamaEngine.ts) gives a found build its card from its own --list-devices, read by llamaGpuOf (src/models/local-engine/server/llama.ts); the machine line and ggufRow in src/models/local-setup/setupList.ts go through it', async () => {
    const { readSetupMachine, readSetupBank } = await import('../../src/models/local-setup/setupList.ts')
    const smi = join(tools, 'card/nvidia-smi')
    mkdirSync(join(smi, '..'), { recursive: true })
    writeFileSync(smi, '#!/bin/sh\necho "NVIDIA GeForce RTX 3070, 8192"\n')
    chmodSync(smi, 0o755)
    const path = process.env.PATH
    process.env.PATH = join(smi, '..') + delimiter + path
    try {
      const sceneOf = async (over: Record<string, unknown>): Promise<string> => {
        const io = seam(await free(), { machine: undefined, ...over })
        const setup = await readSetupMachine(io as never)
        const rows = (await readSetupBank(setup, io as never)).rows
        const stateOf = (name: string): string => rows.find(row => row.name.includes(name))?.state ?? 'no row'
        return `${/· ([\d.]+ GiB for models) ·/.exec(setup.line)?.[1]} | Small ${stateOf('Small')} | Big ${stateOf('Big')}`
      }
      const beside = { platform: 'linux', totalMemoryBytes: 64 * GiB }
      const lists = (tag: string, mib: number): string[] => [standIn, '--capture', capture, '--stand-in-device', tag, '--stand-in-device-mib', String(mib)]
      const asset = { name: 'llama-b12977-bin-ubuntu-x64.tar.gz', url: 'http://127.0.0.1:9/llama-b12977-bin-ubuntu-x64.tar.gz', bytes: 1, sha256: '0'.repeat(64) }
      const unsized = '↵ works out what fits'
      const fetched = '↵ fetches llama.cpp, then works out what fits'
      const scenes: [string, string, string][] = [
        ['a CPU build beside the card', await sceneOf(beside), `64.0 GiB for models | Small ${unsized} | Big ${unsized}`],
        ['a build that lists the card', await sceneOf({ ...beside, serverArgs: lists('CUDA0', 8192) }), `7.2 GiB for models | Small ${unsized} | Big does not fit · needs 41.0 GiB of 7.2 GiB`],
        ['no llama.cpp found', await sceneOf({ ...beside, serverCommand: undefined, serverArgs: undefined, release: { asset } }), `64.0 GiB for models | Small ${fetched} | Big ${fetched}`],
        ['a PC with 32 GiB and a 48 GiB card', await sceneOf({ platform: 'win32', totalMemoryBytes: 32 * GiB, serverArgs: lists('CUDA0', 49152) }), `47.0 GiB for models | Small ${unsized} | Big ${unsized}`],
      ]
      const wrong = scenes.filter(([, read, held]) => read !== held)
      expect(wrong.length === 0, `${wrong.length} of ${scenes.length} scenes, ${wrong.map(([scene]) => scene).join(', ')}; the first reads "${wrong[0]?.[1]}", not "${wrong[0]?.[2]}"`)
    } finally {
      process.env.PATH = path
      rmSync(smi, { force: true })
    }
  })

  await point('56 · on a card a file is not refused for its size where llama-server keeps part of it off the card: a 6 GB file that carries per_layer_token_embd, which a build that takes --override-tensor reads from the CPU, is left for llama-server to answer on a 4 GiB card, and a 6 GB file without it is refused there', 'llamaSizeLimit in src/models/local-setup/llamaEngine.ts gives no size limit where ggufLazyOnCpu (src/models/local-setup/ggufModels.ts) says the build keeps a tensor on the CPU', async () => {
    const { readSetupMachine, readSetupBank } = await import('../../src/models/local-setup/setupList.ts')
    const lazy = { kv: smallHeader.kv, tensors: [...smallHeader.tensors, ['per_layer_token_embd.weight', 12, 256, 262144]] }
    const planted: [string, { kv: unknown; tensors: unknown[] }][] = [['Whole', smallHeader], ['Lazy', lazy]]
    const folders = planted.map(([name]) => join(bank, `fixture-${name}-GGUF`))
    try {
      for (const [at, [name, header]] of planted.entries()) {
        plant(folders[at]!, [[`${name}-Q8_0.gguf`, ggufBytes(header)]])
        truncateSync(join(folders[at]!, `${name}-Q8_0.gguf`), 6e9)
      }
      const io = seam(await free(), { machine: undefined, platform: 'win32', totalMemoryBytes: 16 * GiB, serverArgs: [standIn, '--capture', capture, '--stand-in-device', 'CUDA0', '--stand-in-device-mib', '4096'] })
      const rows = (await readSetupBank(await readSetupMachine(io as never), io as never)).rows
      const states = planted.map(([name]) => `${name} ${rows.find(row => row.name.includes(name))?.state ?? 'no row'}`).join(' | ')
      expect(states === 'Whole does not fit · needs 5.6 GiB of 3.6 GiB | Lazy ↵ works out what fits', `on a 4 GiB card the two 6 GB files read: ${states}`)
    } finally {
      for (const folder of folders) rmSync(folder, { recursive: true, force: true })
    }
  })

  await point('57 · on Windows a llama-server.exe that lacks the Visual C++ runtime is told its next step in this checklist: "then look again" for one Mercury finds, "then name it again" for one just named, and never "/model again", which stays the engine\'s own door\'s', 'readLlamaEngine and nameLlamaServer in src/models/local-setup/llamaEngine.ts give llamaServerStartsOutcome (src/models/local-engine/server/llama.ts) the retry of their own door', async () => {
    const { llamaEngineCandidates, llamaEngineFor, nameLlamaServer } = await import('../../src/models/local-setup/llamaEngine.ts')
    const { llamaServerStartsOutcome } = await import('../../src/models/local-engine/server/llama.ts')
    const { localGgufHeaders } = await import('../../src/models/local-setup/ggufModels.ts')
    const DLL_NOT_FOUND = 3221225781
    const NEEDS = 'llama-server.exe needs the Microsoft Visual C++ 2015-2022 x64 runtime (vc_redist.x64.exe from microsoft.com); install it, then '
    const exe = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server.exe')
    mkdirSync(join(exe, '..'), { recursive: true })
    writeFileSync(exe, '')
    try {
      const io = seam(await free(), { platform: 'win32', serverCommand: undefined, serverArgs: undefined, exec: async () => ({ rc: DLL_NOT_FOUND, stdout: '', stderr: '', lastLine: '' }) })
      const headers = await localGgufHeaders(join(bank, 'fixture--Small-GGUF'), 'Small-Q6_K.gguf')
      const found = llamaEngineFor(await llamaEngineCandidates(io as never), headers as never).refused.map(row => row.verdict.words).join(' | ')
      const named = await nameLlamaServer(exe, io as never).then(() => 'it was taken', error => (error as Error).message)
      const engines = llamaServerStartsOutcome({ code: DLL_NOT_FOUND }, 'win32')
      expect(found === NEEDS + 'look again' && named === `${exe}: ${NEEDS}name it again` && engines === NEEDS + '/model again', `found: "${found}" · named: "${named}" · the engine's door: "${engines}"`)
    } finally {
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
    }
  })

  await point("59 · on Windows this checklist looks for Mercury's own llama-server.exe where /model installs it, Mercury\\host under %LOCALAPPDATA%, and after it in ~\\.local\\share\\mercury-host, where an earlier Mercury put it; a fetch from here names the first folder", "llamaServerPaths and llamaFetchWords in src/models/local-setup/llamaEngine.ts take the folder from llamaRuntimeBins and llamaRuntimeBin (src/models/local-engine/server/llama.ts), the ones the engine's own install uses", async () => {
    const { llamaServerPaths, llamaFetchWords } = await import('../../src/models/local-setup/llamaEngine.ts')
    const { llamaRuntimeBin } = await import('../../src/models/local-engine/server/llama.ts')
    const { LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
    const landed = join(llamaRuntimeBin(proofHome, 'win32', {}), 'llama-server.exe')
    const earlier = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server.exe')
    for (const exe of [landed, earlier]) {
      mkdirSync(join(exe, '..'), { recursive: true })
      writeFileSync(exe, '')
    }
    try {
      const io = seam(await free(), { platform: 'win32', env: {}, serverCommand: undefined, serverArgs: undefined })
      const own = (await llamaServerPaths(io as never)).filter(row => row.where === 'mercury').map(row => row.path)
      const words = llamaFetchWords(LLAMACPP_RELEASE_ASSETS['win32-x64-cpu'], { home: proofHome, platform: 'win32', env: {} })
      expect(landed === join(proofHome, 'AppData/Local/Mercury/host/runtime/llama.cpp/build/bin/llama-server.exe') && own.join(' | ') === [landed, earlier].join(' | ') && words.endsWith(` · into ${join(landed, '..')}`), `Mercury's own: "${own.join(' | ')}" · the fetch: "${words}"`)
    } finally {
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      rmSync(join(proofHome, 'AppData'), { recursive: true, force: true })
    }
  })

  await point('58 · with two llama.cpps whose devices differ, the machine\'s line measures and names the one ↵ takes first, the first in the search\'s order, so the line and the rows under it are about one engine: a CPU build in Mercury\'s folder before a newer card build on PATH, and the other way round', 'the engine named and measured by readSetupMachine in src/models/local-setup/setupList.ts is the first startable one of llamaEngineCandidates, the order llamaEngineFor walks', async () => {
    const { readSetupMachine, readSetupBank } = await import('../../src/models/local-setup/setupList.ts')
    const own = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server')
    const onPath = join(tools, 'newer/llama-server')
    const card = ['--stand-in-device', 'CUDA0', '--stand-in-device-mib', '8192']
    const sceneOf = async (ownExtra: string[], pathExtra: string[]): Promise<string> => {
      engineScript(own, '13024', ownExtra)
      engineScript(onPath, '13100', pathExtra)
      const io = seam(await free(), { machine: undefined, platform: 'linux', totalMemoryBytes: 64 * GiB, serverCommand: undefined, serverArgs: undefined, which: async () => onPath })
      const setup = await readSetupMachine(io as never)
      const big = (await readSetupBank(setup, io as never)).rows.find(row => row.name.includes('Big'))?.state ?? 'no row'
      return `${/· ([\d.]+ GiB for models) ·/.exec(setup.line)?.[1]} | ${/llama\.cpp [^·]*\)/.exec(setup.line)?.[0]} | Big ${big}`
    }
    try {
      const cpuFirst = await sceneOf([], card)
      const cardFirst = await sceneOf(card, [])
      const held = ["64.0 GiB for models | llama.cpp b13024 (Mercury's own folder) | Big ↵ works out what fits", "7.2 GiB for models | llama.cpp b13024 (Mercury's own folder) | Big does not fit · needs 41.0 GiB of 7.2 GiB"]
      expect(cpuFirst === held[0] && cardFirst === held[1], `a CPU build first: "${cpuFirst}" · a card build first: "${cardFirst}"`)
    } finally {
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      rmSync(onPath, { force: true })
    }
  })

  await point('55 · once llama-server has answered for a line, the note and the start line are about the device that build serves on: on a card the note sets what the model takes against the card\'s share, never the memory\'s, and the start line does not hold the card\'s need against free memory', 'the note and the start line of runGgufChecklist in src/models/local-setup/ggufRoad.ts take the device llamaDevice (src/models/local-setup/llamaEngine.ts) gives the engine chosen', async () => {
    port = await free()
    const { bankedHostRecipes } = await import('../../src/models/hosting/bank.ts')
    const small = bankedHostRecipes(bank).find(recipe => recipe.id === 'planted-small')
    const run = await drive({ kind: 'bank', recipe: small }, keep, seam(port, { platform: 'linux', totalMemoryBytes: 64 * GiB, machine: undefined, availableMemory: async () => 2 * GiB, serverArgs: [standIn, '--capture', capture, '--stand-in-device', 'Vulkan0', '--stand-in-device-mib', '16384'] }))
    const starts = run.events.filter(event => event.type === 'line' && event.line === 'start').map(event => event.words)
    expect(run.done?.reason === 'finished', `the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    const noted = run.notes.length > 0 && run.notes.every(note => note.includes('of the 15.0 GiB for models'))
    expect(noted && !starts.some(words => words?.includes('free now')), `beside a 16 GiB card, with 64 GiB of memory and 2 GiB of it free, the note reads "${run.notes.join(' | ')}" and the start line read "${starts.join(' | ')}"`)
  })
  await stopServers()

  await point('11 · a llama-server the user names is checked with --version before it is remembered, then shown and forgettable', 'nameLlamaServer, namedLlamaServer and forgetLlamaServer in src/models/local-setup/llamaEngine.ts', async () => {
    const { nameLlamaServer, namedLlamaServer, forgetLlamaServer } = await import('../../src/models/local-setup/llamaEngine.ts')
    const notAServer = join(tools, 'not-a-server')
    writeFileSync(notAServer, '#!/bin/sh\necho hello\n')
    chmodSync(notAServer, 0o755)
    let refused = ''
    await nameLlamaServer(notAServer, seam(0) as never).catch((error: Error) => { refused = error.message })
    expect(refused.includes('did not answer --version') && namedLlamaServer() === undefined, `a file that is no llama-server was ${refused ? 'refused with: ' + refused : 'remembered'}`)
    const named = engineScript(join(tools, 'named/llama-server'), '12977')
    const engine = await nameLlamaServer(named, seam(0) as never)
    expect(engine.build === 12977 && namedLlamaServer() === named, `the named llama-server read as ${engine.build} and is remembered as ${namedLlamaServer()}`)
    forgetLlamaServer()
    expect(namedLlamaServer() === undefined, 'the named llama-server was not forgotten')
  })

  await point('12 · "Compute error." at the start is recovered with words, and four in a row end on what the picked window needs and that memory must be freed for it, then name the smaller window as a choice; nothing starts a smaller window', 'the start loop of runGgufChecklist (src/models/local-setup/ggufRoad.ts), ggufComputeFault in src/models/local-setup/ggufRecover.ts, ggufGaveUpWords in src/models/local-setup/ggufFault.ts', async () => {
    const broken = join(proofHome, 'broken-lives')
    rmSync(capture, { force: true })
    port = await free()
    writeFileSync(broken, '1')
    const once = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-broken', broken] }))
    const said = once.events.filter(event => event.type === 'line' && event.line === 'start').map(event => event.words).join(' | ')
    expect(said.includes('llama.cpp could not get its GPU memory · starting it again in 20 s (1 of 3)'), `the start line said: ${said}`)
    expect(once.done?.reason === 'finished' && once.lines.start?.words?.includes('started again once after it could not get its GPU memory') === true, `the start ended "${once.lines.start?.words}"`)
    await stopServers()
    port = await free()
    writeFileSync(broken, '4')
    rmSync(capture, { force: true })
    const four = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-broken', broken] }))
    const need = gibWords((await qwenModel()).derived.chosen.needBytes)
    expect(four.done?.reason === 'ended' && four.done.words!.startsWith(`1,048,576 tokens with a 4-bit cache needs ${need}: free memory for it`) && four.done.words!.includes('or choose 524,288 tokens with an 8-bit cache in /localsetup') && four.done.words!.includes('could not get its GPU memory 4 times in a row'), `four broken starts ended "${four.done?.words}"`)
    const windows = captured().filter(row => row.args).map(row => flagValue(row.args!, '--ctx-size'))
    expect(windows.length === 4 && windows.every(window => window === '1048576'), `the starts asked for the windows ${windows.join(', ')}`)
  })
  await stopServers()

  const turn = async (model: string): Promise<{ rows: Record<string, any>[]; ms: number }> => {
    const { localCallModel } = await import('../../src/models/roads/local/localCallModel.ts')
    const { refreshLocalDiscovery } = await import('../../src/models/roads/local/localDiscovery.ts')
    const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
    await refreshLocalDiscovery({ force: true })
    const started = Date.now()
    const rows: Record<string, any>[] = []
    for await (const row of localCallModel({ messages: [createUserMessage({ content: 'say ready' })] as never, systemPrompt: ['You are a fixture session.'] as never, thinkingConfig: { type: 'disabled' } as never, tools: [] as never, signal: new AbortController().signal, options: { model, querySource: 'user', getToolPermissionContext: async () => ({ mode: 'default' }) as never } as never })) rows.push(row as Record<string, any>)
    return { rows, ms: Date.now() - started }
  }
  const textOf = (rows: Record<string, any>[]): string => rows.filter(row => row.type === 'assistant').flatMap(row => (row.message?.content ?? []).map((block: { text?: string }) => block.text ?? '')).join('')

  await point('13 · "Compute error." on a later turn: a server Mercury started is started again once and the turn is sent again; a server it did not start gets words and is left alone', 'llamaCppTurn in src/models/roads/local/localCallModel.ts and restartGgufServer in src/models/local-setup/ggufRecover.ts', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const broken = join(proofHome, 'broken-lives')
    writeFileSync(broken, '0')
    const ready = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-broken', broken] }))
    expect(ready.done?.reason === 'finished', `the setup ended ${ready.done?.reason}: ${ready.done?.words}`)
    process.env.MERCURY_LOCAL_PROBE_TARGETS = 'llamacpp=http://127.0.0.1:' + port
    writeFileSync(broken + '.now', '')
    const lives = captured().filter(row => row.args).length
    const mine = await turn('local/Qwen4-35B-A3B-UD-Q4_K_XL')
    const notice = mine.rows.find(row => row.type === 'system' && String(row.error?.message ?? '').includes('Mercury starts the server it started at http://127.0.0.1:' + port + ' again in 20 s and sends the turn once more'))
    expect(notice !== undefined, `no restart notice; rows: ${mine.rows.map(row => row.type + (row.isApiErrorMessage ? '!' : '')).join(' ')}`)
    expect(captured().filter(row => row.args).length === lives + 1, 'the server was not started again')
    expect(textOf(mine.rows).includes('ready') && !mine.rows.some(row => row.isApiErrorMessage === true), `the resent turn answered "${textOf(mine.rows)}"`)
    await stopServers()
    const foreignPort = await free()
    writeFileSync(broken, '1')
    const foreign = Bun.spawn([process.execPath, standIn, '--model', join(qwenDir, qwenFirst), '--alias', 'Foreign', '--port', String(foreignPort), '--ctx-size', '8192', '--stand-in-broken', broken])
    try {
      await new Promise(resolve => setTimeout(resolve, 600))
      process.env.MERCURY_LOCAL_PROBE_TARGETS = 'llamacpp=http://127.0.0.1:' + foreignPort
      const theirs = await turn('local/Foreign')
      const error = theirs.rows.find(row => row.isApiErrorMessage === true)
      expect(error !== undefined && textOf([error]).includes('Mercury did not start the server at http://127.0.0.1:' + foreignPort + ', so it restarts nothing'), `the foreign server's turn said "${error ? textOf([error]) : 'nothing'}"`)
    } finally {
      foreign.kill()
      process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
    }
  })
  await stopServers()

  await point(`14 · a turn after the server slept waits for the load (${MEASURED_WAKE_MS / 1000} s, as measured) and completes`, 'the local first-byte law (localStreamLawFor in src/models/roads/localLiveness.ts) and --sleep-idle-seconds in ggufServerPlan', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-sleep-after-ms', '300', '--stand-in-wake-ms', String(MEASURED_WAKE_MS)] }))
    expect(flagValue(argsOf(), '--sleep-idle-seconds') === '900', `the server was started without idle unload: ${argsOf().join(' ')}`)
    expect(run.done?.reason === 'finished', `the setup ended ${run.done?.reason}: ${run.done?.words}`)
    await new Promise(resolve => setTimeout(resolve, 500))
    process.env.MERCURY_LOCAL_PROBE_TARGETS = 'llamacpp=http://127.0.0.1:' + port
    try {
      const woke = await turn('local/Qwen4-35B-A3B-UD-Q4_K_XL')
      expect(captured().some(row => row.asleep === true), 'the stand-in never slept')
      expect(woke.ms >= MEASURED_WAKE_MS && textOf(woke.rows).includes('ready') && !woke.rows.some(row => row.isApiErrorMessage === true), `after ${woke.ms} ms the turn answered "${textOf(woke.rows)}"`)
    } finally { process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none' }
  })
  await stopServers()

  await point('15 · a Hugging Face pick whose weights already sit under the Bank folder is not downloaded: it is checked against the repository\'s sha256, sealed, and served from where it lies', 'ggufOnDisk and adoptGgufOnDisk in src/models/local-setup/ggufFound.ts, the model line of runGgufChecklist', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const { listGgufModels } = await import('../../src/models/local-setup/ggufModels.ts')
    const { bankState } = await import('../../src/models/hosting/bank.ts')
    const listing = await listGgufModels(hubRepo, { base: hubBase, machineBytes: MACHINE, platform: 'darwin' })
    const model = listing.models[0]!
    const before = downloads
    const run = await drive({ kind: 'hub', repo: hubRepo, revision: hubRevision, model, projectors: listing.projectors }, keep, seam(port))
    expect(downloads === before, `the Bank downloader ran ${downloads - before} times`)
    expect(run.lines.model?.words?.includes('not downloaded again') === true, `the model line reads "${run.lines.model?.words}"`)
    expect(bankState(model.recipe, bank).banked && bankState(model.recipe, bank).check === 'manifest', `the Bank state is ${JSON.stringify(bankState(model.recipe, bank))}`)
    expect(flagValue(argsOf(), '--model') === join(diskDir, 'Q8_0/Disk-Q8_0.gguf'), `the server was given ${flagValue(argsOf(), '--model')}`)
  })
  await stopServers()

  await point('16 · a model that answers but does not call the tool finishes the setup, stays selected, and is told plainly', 'pickAndProve in src/models/local-setup/setupProve.ts', async () => {
    rmSync(capture, { force: true })
    port = await free()
    switched = ''
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-no-tools'] }))
    expect(run.done?.reason === 'finished', `the setup ended ${run.done?.reason}: ${run.done?.words}`)
    expect(run.lines.prove?.words?.includes("answers, but did not call the tool: Mercury's tools may not work with this model") === true, `the proof line reads "${run.lines.prove?.words}"`)
    expect(switched === 'local/Qwen4-35B-A3B-UD-Q4_K_XL', `the session model became "${switched}"`)
  })
  await stopServers()

  await point('17 · a server typed by its address is remembered with no credential, probed by discovery, and forgotten', 'rememberServerAddress and forgetGgufServer in src/models/local-setup/ggufServers.ts, localProbeTargets in src/models/roads/local/localDiscovery.ts', async () => {
    const { rememberServerAddress, forgetGgufServer } = await import('../../src/models/local-setup/ggufServers.ts')
    const { localProbeTargets } = await import('../../src/models/roads/local/localDiscovery.ts')
    let refused = ''
    try { rememberServerAddress('http://user:secret@192.168.1.20:8080', 'ollama') } catch (error) { refused = (error as Error).message }
    expect(refused.includes('Type an address such as'), `an address with a credential was ${refused ? 'refused with: ' + refused : 'kept'}`)
    rememberServerAddress('http://192.168.1.20:11434', 'ollama')
    const stored = readFileSync(join(proofHome, 'local-setup', 'gguf-servers.json'), 'utf8')
    expect(!stored.includes('secret'), 'the remembered file holds a credential')
    const targets = localProbeTargets({})
    expect(targets.some(target => target.kind === 'ollama' && target.root === 'http://192.168.1.20:11434'), `discovery probes ${targets.map(target => target.kind + '=' + target.root).join(', ')}`)
    forgetGgufServer('http://192.168.1.20:11434')
    expect(!localProbeTargets({}).some(target => target.root === 'http://192.168.1.20:11434'), 'the forgotten address is still probed')
  })
  await point('18 · a road that turns to the pinned fetch inside a proof is refused in words before anything leaves this machine, and nothing is installed', 'loopbackFetch in scripts/local-setup/fixtures/loopbackFetch.ts, the fetchImpl every local-setup proof hands the road, and fetchLlamaRelease in src/models/local-engine/server/llama.ts', async () => {
    rmSync(capture, { force: true })
    port = await free()
    const { LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
    const pinned = LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal']!
    const asset = { ...pinned, url: 'https://llamacpp.example.invalid/' + pinned.name }
    const old = engineScript(join(tools, 'brew/llama-server'), '12774')
    const runtime = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp')
    plantOutsideFetch(asset.url)
    try {
      let fetches = 0
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => {
        if (ask.line !== 'engine') return keep(ask)
        fetches++
        return fetches === 1 ? { value: 'fetch' } : 'stop'
      }, seam(port, { serverCommand: undefined, serverArgs: undefined, which: async () => old, release: { asset } }))
      const refused = run.asks[1]?.words ?? ''
      expect(refused.includes(`${LOOPBACK_REFUSAL} GET https://llamacpp.example.invalid/${pinned.name}`) && refused.includes('nothing was installed'), `after the fetch the engine line says "${refused}"`)
      expect(run.done?.reason === 'stopped' && !existsSync(runtime), `the checklist ended ${run.done?.reason}, and ${existsSync(runtime) ? runtime + ' was made' : 'nothing was installed'}`)
    } finally {
      rmSync(old, { force: true })
    }
  })
  await point('19 · a split file with a part missing ends on the model line, naming that part and why; no verdict on the engine and no fetch is asked', 'localGgufHeaders in src/models/local-setup/ggufModels.ts, and the engine line of runGgufChecklist (src/models/local-setup/ggufRoad.ts), which offers the fetch only after a real refusal', async () => {
    const second = join(qwenDir, 'UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf')
    renameSync(second, second + '.aside')
    try {
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(await free()))
      const words = run.lines.model?.words ?? ''
      expect(run.lines.model?.state === 'failed' && words.includes('part 2 of 2 (Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf) was not read: it is not in'), `the model line reads "${words}"`)
      expect(run.asks.length === 0 && run.done?.reason === 'ended' && !(run.done.words ?? '').includes('engine cannot load'), `the checklist asked "${run.asks.map(ask => ask.words).join(' | ')}" and ended ${run.done?.reason}: ${run.done?.words}`)
    } finally {
      renameSync(second + '.aside', second)
    }
  })

  for (const build of ['13024', '12969']) {
    await point(`20 · the engine line judges both parts of the two-part Qwen 4 at llama.cpp b${build}, ${build === '13024' ? 'the pinned build' : 'a build that is not the pin'}, and takes it`, 'localGgufHeaders in src/models/local-setup/ggufModels.ts, handing every part to llamaEngineFor in src/models/local-setup/llamaEngine.ts', async () => {
      rmSync(capture, { force: true })
      port = await free()
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), seam(port, { serverArgs: [standIn, '--capture', capture, '--stand-in-build', build] }))
      expect(run.lines.engine?.state === 'done' && run.lines.engine.words?.includes(`b${build}`) === true, `the engine line reads "${run.lines.engine?.words}"`)
    })
    await stopServers()
  }

  await point('21 · a llama-server older than the first build that loads the file is refused with both builds named, and the pinned fetch is offered', 'buildVerdict in src/models/hosting/ggufHeader.ts and the engine line of runGgufChecklist (src/models/local-setup/ggufRoad.ts)', async () => {
    const { LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
    const pinned = LLAMACPP_RELEASE_ASSETS['darwin-arm64-metal']!
    const asset = { ...pinned, url: 'https://llamacpp.example.invalid/' + pinned.name }
    const old = engineScript(join(tools, 'brew/llama-server'), '11146')
    try {
      const run = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'engine' ? 'stop' : keep(ask)), seam(await free(), { serverCommand: undefined, serverArgs: undefined, which: async () => old, release: { asset } }))
      const asked = run.asks.find(ask => ask.line === 'engine')
      expect(asked !== undefined && asked.words.includes('b11146') && asked.words.includes('b12969'), `the engine line says "${asked?.words}"`)
      expect(asked.choices[0]?.value === 'fetch' && asked.choices[0].note?.includes(pinned.name) === true, `the engine line offers "${asked.choices.map(choice => choice.words).join(' | ')}" with the note "${asked.choices[0]?.note}"`)
    } finally {
      rmSync(old, { force: true })
    }
  })

  await point('23 · less free than the picked window needs never refuses the start: ↵ at the window ask goes on, the start line says the need, what is free now and that other apps make room, whole at 80 columns, and the server starts at the window picked', 'SetupChecklist in src/commands/localsetup/SetupChecklist.tsx runs the road it was opened with; the start line of runGgufChecklist (src/models/local-setup/ggufRoad.ts); startGgufServer in src/models/local-setup/ggufServer.ts reads no free memory', async () => {
    rmSync(capture, { force: true })
    const need = gibWords((await qwenModel()).derived.chosen.needBytes)
    const room = `needs ${need}, 21.0 GiB free now · other apps make room`
    const m = await screenAt(80, 24, { availableMemory: async () => 21 * GiB, serverArgs: [standIn, '--capture', capture, '--stand-in-load-ms', '4000'] })
    try {
      expect(await walkTo(m, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(m).trim()}`)
      m.push(KEY.enter)
      expect(await waitFor(() => m.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${m.lines().filter(line => line.trim() !== '').slice(0, 10).join(' | ')}`)
      m.push(KEY.enter)
      expect(await waitFor(() => m.lines().some(line => line.includes('✓ the window  1,048,576 tokens with a 4-bit cache')), 10000), `↵ at the window ask did not go on: ${m.lines().filter(line => /the model|the engine|the window|start it/.test(line)).map(line => line.trim()).join(' | ')}`)
      const startRow = (): string => m.lines().find(line => line.includes('start it')) ?? ''
      expect(await waitFor(() => startRow().includes(room), 15000), `at 80 columns the start line reads "${startRow().trim()}", not "${room}"`)
      expect(await waitFor(() => m.screen().includes('ready · local/Qwen4-35B-A3B-UD-Q4_K_XL'), 20000), `the setup did not finish: ${m.lines().filter(line => line.trim() !== '').slice(-4).join(' | ')}`)
      expect(flagValue(argsOf(), '--ctx-size') === '1048576' && flagValue(argsOf(), '--cache-type-k') === 'q4_0', `the server was started with ${argsOf().join(' ')}`)
    } finally { await closeScreen(m) }
  })
  await stopServers()

  await point('24 · on Windows, where the share models may use was once what was free, 2 GiB free still offers the trained window first and starts it, the start line saying so', 'readGgufMachine in src/models/local-setup/ggufFit.ts takes no free memory; the start line of runGgufChecklist', async () => {
    rmSync(capture, { force: true })
    const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(await free(), { platform: 'win32', machine: undefined, availableMemory: async () => 2 * GiB }))
    const first = run.asks.find(ask => ask.line === 'window')?.choices[0]?.words
    expect(first?.startsWith('1,048,576 tokens ') === true, `the first window choice on Windows reads "${first}"; the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    const said = run.events.filter(event => event.type === 'line' && event.line === 'start').map(event => event.words).join(' | ')
    expect(said.includes('2.0 GiB free now · other apps make room'), `the start line said: ${said}`)
    expect(run.done?.reason === 'finished' && flagValue(argsOf(), '--ctx-size') === '1048576', `the checklist ended ${run.done?.reason}: ${run.done?.words} · --ctx-size ${flagValue(argsOf(), '--ctx-size')}`)
  })
  await stopServers()

  await point('25 · a file that holds only a model\'s draft head is no row: beside its model in a Bank folder and in a Hugging Face listing, the model is one row', 'ggufDraftHeadOnly in src/models/local-setup/ggufModels.ts, which ggufRow in src/models/local-setup/setupList.ts reads before it makes a row', async () => {
    const { readSetupMachine, readSetupBank, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
    const io = seam(await free())
    const setup = await readSetupMachine(io as never)
    const bankRead = await readSetupBank(setup, io as never)
    const names = bankRead.rows.filter(row => row.action !== true).map(row => row.name)
    expect(names.filter(name => name.includes('Qwen4-35B-A3B')).length === 1 && !names.some(name => name.includes('mtp-')), `the BANK rows are ${names.join(', ')}`)
    expect(bankRead.heading.status.includes(` · ${names.length} models · `), `the BANK heading reads "${bankRead.heading.status}" over ${names.length} rows`)
    const listing = await searchSetupHub(draftRepo, setup, io as never)
    const listed = listing.rows.map(row => row.name)
    expect(listed.length === 1 && listed[0]!.startsWith('Qwen4-35B-A3B'), `${draftRepo} lists ${listed.join(', ') || 'nothing'} under "${listing.heading.status}"`)
    const m = await screenAt(120, 40)
    try {
      expect(!m.screen().includes('mtp-'), `the list draws a draft head row: ${m.lines().filter(line => line.includes('mtp-')).join(' | ')}`)
    } finally { await closeScreen(m) }
  })

  await point('26 · the fit\'s reach asks no build: with a llama-server at b12990 on PATH and none in Mercury\'s folder, the window step offers what b13024 gets, 1,048,576 tokens with the 4-bit cache first, and ↵ starts it; no download is asked and the engine line names b12990', 'sizeGgufModel in src/models/local-setup/ggufSizing.ts, which asks the llama-server the engine line chose whatever its build', async () => {
    rmSync(join(proofHome, '.local'), { recursive: true, force: true })
    const windowsAt = async (build: string): Promise<{ run: Drive; offered: string[] }> => {
      rmSync(capture, { force: true })
      const server = engineScript(join(tools, `b${build}/llama-server`), build, ['--capture', capture])
      try {
        const run = await drive({ kind: 'bank', recipe: qwenRecipe }, keep, seam(await free(), { serverCommand: undefined, serverArgs: undefined, which: async () => server }))
        return { run, offered: run.asks.find(ask => ask.line === 'window')?.choices.map(choice => choice.words) ?? [] }
      } finally {
        await stopServers()
        rmSync(server, { force: true })
      }
    }
    const pinned = await windowsAt('13024')
    const later = await windowsAt('12990')
    expect(later.offered.join(' | ') === pinned.offered.join(' | ') && later.offered[0]?.startsWith('1,048,576 tokens with a 4-bit cache') === true, `at b12990 the window step offers ${later.offered.join(' | ') || 'nothing'}; at b13024 ${pinned.offered.join(' | ')}`)
    expect(later.run.lines.engine?.words?.includes('b12990') === true, `the engine line reads "${later.run.lines.engine?.words}"`)
    expect(later.run.done?.reason === 'finished' && flagValue(argsOf(), '--ctx-size') === '1048576' && flagValue(argsOf(), '--cache-type-k') === 'q4_0', `the checklist ended ${later.run.done?.reason}: ${later.run.done?.words} · started with ${argsOf().join(' ')}`)
  })

  const { bankedHostRecipes } = await import('../../src/models/hosting/bank.ts')
  const plain = bankedHostRecipes(bank).find(recipe => recipe.id === 'planted-small')!
  await point('27 · the window line says only what the start does: a file with no draft head and no worked-out windows reads "131,072 tokens at full precision", as its row does, and starts with no draft head; Qwen 4, which carries one beside its worked-out windows, keeps "with the draft head, as before"', 'windowChoiceWords in src/models/local-setup/ggufRoad.ts, and ggufCarriesDraftHead in src/models/local-setup/ggufModels.ts, the one test ggufServerPlan reads for --spec-type', async () => {
    rmSync(capture, { force: true })
    const run = await drive({ kind: 'bank', recipe: plain }, keep, seam(await free()))
    expect(run.lines.window?.words === '131,072 tokens at full precision' && !run.asks.some(ask => ask.line === 'window'), `the plain model's window line reads "${run.lines.window?.words}"${run.asks.some(ask => ask.line === 'window') ? ' after a question' : ''}`)
    expect(run.done?.reason === 'finished' && !argsOf().includes('--spec-type'), `the checklist ended ${run.done?.reason}: ${run.done?.words} · started with ${argsOf().join(' ')}`)
    await stopServers()
    const qwen = await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), seam(await free()))
    const last = qwen.asks.find(ask => ask.line === 'window')?.choices.at(-1)
    expect(last?.words === '65,536 tokens at full precision with the draft head, as before' && last.short === '65,536 as before', `Qwen 4's last window choice reads "${last?.words}" (short "${last?.short}")`)
  })
  await stopServers()

  const unboxed = (m: Mounted): string[] => m.lines().map(line => line.replace(/^\s*│/, '').replace(/│\s*$/, '').trim())
  const noteRows = (m: Mounted): string[] => {
    const lines = unboxed(m)
    const at = lines.findIndex(line => line.startsWith('It takes about'))
    const rows: string[] = []
    for (let i = at; at >= 0 && i < lines.length && lines[i] !== ''; i++) rows.push(lines[i]!)
    return rows
  }
  const titlesShown = (m: Mounted): boolean => ['the model', 'the engine', 'the window', 'start it', 'prove it'].every(title => unboxed(m).some(line => line.includes(title)))
  const qwenNote = (await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'window' ? 'stop' : keep(ask)), seam(await free()))).asks.find(ask => ask.line === 'window')?.choices[0]?.note ?? ''
  await stopServers()
  rmSync(capture, { force: true })
  const plainNote = (await drive({ kind: 'bank', recipe: plain }, keep, seam(await free()))).notes[0] ?? ''
  await stopServers()
  const appHost = { left: 25, top: 1, columns: 94, rows: 38, band: null, bandRows: 0, outerRows: undefined }
  for (const [columns, rows, host] of [[80, 24, undefined], [120, 40, appHost]] as const) {
    const size = `${columns}×${rows}${host !== undefined ? ' as the app lays it out beside the workbench' : ''}`
    await point(`28 · ${size}: the note under the lines is shown whole, wrapped, for Qwen 4's first window and for a plain model's start, and every line above keeps its row`, 'checklistRows in src/commands/localsetup/SetupChecklist.tsx wraps the note inside the row budget', async () => {
      const asked = await screenAt(columns, rows, {}, host)
      try {
        expect(await walkTo(asked, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(asked).trim()}`)
        asked.push(KEY.enter)
        expect(await waitFor(() => asked.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${unboxed(asked).filter(Boolean).slice(0, 12).join(' | ')}`)
        expect(qwenNote !== '' && noteRows(asked).join(' ') === qwenNote && titlesShown(asked) && asked.screen().includes('1,048,576 tokens with a 4-bit cache'), `at the window ask the note reads "${noteRows(asked).join(' / ')}", not "${qwenNote}"`)
      } finally { await closeScreen(asked) }
      rmSync(capture, { force: true })
      const done = await screenAt(columns, rows, {}, host)
      try {
        expect(await walkTo(done, 'Small · Q6_K'), `the cursor never reached the plain model's row: ${cursorLine(done).trim()}`)
        done.push(KEY.enter)
        expect(await waitFor(() => done.screen().includes('ready · local/Small-Q6_K'), 20000), `the plain model's setup did not finish: ${unboxed(done).filter(Boolean).slice(-6).join(' | ')}`)
        expect(plainNote !== '' && noteRows(done).join(' ') === plainNote && titlesShown(done), `after the start the note reads "${noteRows(done).join(' / ')}", not "${plainNote}"`)
      } finally {
        await closeScreen(done)
        await stopServers()
      }
    })
  }

  const squash = (text: string): string => text.replace(/\s+/g, '')
  const whole = (m: Mounted, text: string): boolean => squash(unboxed(m).join('')).includes(squash(text))
  const { LLAMACPP_RELEASE: pin, LLAMACPP_RELEASE_ASSETS: assets } = await import('../../src/models/local-engine/server/identity.ts')
  const fetchable = { ...assets['darwin-arm64-metal']!, url: 'https://llamacpp.example.invalid/' + assets['darwin-arm64-metal']!.name }
  for (const [columns, rows, host] of [[80, 21, undefined], [80, 22, undefined], [80, 24, undefined], [120, 40, appHost]] as const) {
    const size = `${columns}×${rows}${host !== undefined ? ' as the app lays it out beside the workbench' : ''}`
    await point(`29 · ${size}: nothing on the checklist is cut: Qwen 4's window choices, the engine question with one engine refused and one unchecked and the fetch's detail in its note, whole or not drawn at all, and a finished checklist's engine and prove lines are whole on screen`, 'checklistRows in src/commands/localsetup/SetupChecklist.tsx wraps every line and choice under the words column, and lets the lines not asked give way first; llamaFetchChoice in src/models/local-setup/llamaEngine.ts', async () => {
      const window = await screenAt(columns, rows, {}, host)
      try {
        expect(await walkTo(window, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(window).trim()}`)
        window.push(KEY.enter)
        expect(await waitFor(() => window.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${unboxed(window).filter(Boolean).slice(0, 12).join(' | ')}`)
        const cut = ['1,048,576 tokens with a 4-bit cache · ↵ keeps it', '524,288 with an 8-bit cache and the draft head · 262,144 at full precision with the draft head · 524,288 with an 8-bit cache · 262,144 at full precision · 65,536 as before'].filter(text => !whole(window, text))
        expect(cut.length === 0, `at the window ask these are not whole: ${cut.join(' | ')} · the screen: ${unboxed(window).filter(Boolean).join(' / ')}`)
      } finally { await closeScreen(window) }
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      const refused = engineScript(join(tools, 'brew/llama-server'), '11146')
      const unchecked = engineScript(join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server'), '1')
      const engines = { serverCommand: undefined, serverArgs: undefined, which: async () => refused, release: { asset: fetchable } }
      try {
        const asked = (await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'engine' ? 'stop' : keep(ask)), seam(await free(), engines))).asks.find(ask => ask.line === 'engine')
        expect(asked !== undefined && asked.words.includes('b11146') && asked.words.includes('does not say its build') && asked.choices[0]?.value === 'fetch', `the engine question reads "${asked?.words}" with "${asked?.choices.map(choice => choice.words).join(' | ')}"`)
        const short = (await drive({ kind: 'bank', recipe: qwenRecipe }, ask => (ask.line === 'engine' ? 'stop' : keep(ask)), seam(await free(), { ...engines, release: { short: { needs: '2.38', has: '2.36', platform: 'linux', arch: 'arm64' } } }))).asks.find(ask => ask.line === 'engine')
        expect(short !== undefined && !short.choices.some(choice => choice.value === 'fetch') && short.choices[0]?.words === `build llama.cpp ${pin.build} or newer from github.com/ggml-org/llama.cpp (its release needs glibc 2.38 on linux arm64 and this machine has glibc 2.36), then look again`, `where the machine's glibc is under what the release's build needs, the engine question offers "${short?.choices.map(choice => choice.words).join(' | ')}"`)
        const m = await screenAt(columns, rows, engines, host)
        try {
          expect(await walkTo(m, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(m).trim()}`)
          m.push(KEY.enter)
          expect(await waitFor(() => m.screen().includes('use a llama-server I name'), 20000), `the engine question never came: ${unboxed(m).filter(Boolean).slice(0, 12).join(' | ')}`)
          const cut = [asked.words, ...asked.choices.map(choice => choice.words)].filter(text => !whole(m, text))
          expect(cut.length === 0, `at the engine question these are not whole: ${cut.join(' | ')} · the screen: ${unboxed(m).filter(Boolean).join(' / ')}`)
          const note = asked.choices[0]!.note ?? ''
          expect(note.includes(fetchable.name) && note.includes(fetchable.sha256.slice(0, 12)) && note.includes(join(proofHome, '.local/share/mercury-host/runtime/llama.cpp')), `the fetch's note reads "${note}"`)
          expect(host === undefined || whole(m, note), `the fetch's note "${note}" is not whole on screen: ${unboxed(m).filter(Boolean).join(' / ')}`)
          expect(whole(m, note) || !unboxed(m).some(text => text.startsWith(fetchable.name)), `the fetch's note is drawn in part: ${unboxed(m).filter(Boolean).join(' / ')}`)
        } finally { await closeScreen(m) }
      } finally {
        rmSync(refused, { force: true })
        rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      }
      rmSync(capture, { force: true })
      const done = await screenAt(columns, rows, {}, host)
      try {
        expect(await walkTo(done, 'Small · Q6_K'), `the cursor never reached the plain model's row: ${cursorLine(done).trim()}`)
        done.push(KEY.enter)
        expect(await waitFor(() => done.screen().includes('ready · local/Small-Q6_K'), 20000), `the plain model's setup did not finish: ${unboxed(done).filter(Boolean).slice(-6).join(' | ')}`)
        const proved = unboxed(done).find(line => line.includes('prove it')) ?? ''
        const cut = ['llama.cpp b12977 (the llama-server you named) · new enough for this model', 'read notes.txt with a tool'].filter(text => !whole(done, text))
        expect(cut.length === 0 && /MAGPIE-\d{4}/.test(proved) && unboxed(done).filter(line => line === 'ready · local/Small-Q6_K · 128k window').length === 2, `the finished checklist does not stand whole (${cut.join(' | ')}): ${unboxed(done).filter(Boolean).join(' / ')}`)
      } finally {
        await closeScreen(done)
        await stopServers()
      }
    })
  }

  const { ggufGaveUpWords } = await import('../../src/models/local-setup/ggufFault.ts')
  for (const [columns, rows, host] of [[80, 21, undefined], [80, 24, undefined], [120, 40, appHost]] as const) {
    const size = `${columns}×${rows}${host !== undefined ? ' as the app lays it out beside the workbench' : ''}`
    await point(`30 · ${size}: a start that gives up ends on its whole sentence: the done line wraps, keeps its tone and weight on every row, and the five titles stand`, 'checklistRows in src/commands/localsetup/SetupChecklist.tsx wraps the done line and gives it way last', async () => {
      const broken = join(proofHome, 'broken-lives')
      writeFileSync(broken, '4')
      rmSync(capture, { force: true })
      const sentence = ggufGaveUpWords('1,048,576 tokens with a 4-bit cache', (await qwenModel()).derived.chosen.needBytes, 4, '524,288 tokens with an 8-bit cache')
      const m = await screenAt(columns, rows, { serverArgs: [standIn, '--capture', capture, '--stand-in-broken', broken] }, host)
      try {
        expect(await walkTo(m, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(m).trim()}`)
        m.push(KEY.enter)
        expect(await waitFor(() => m.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${unboxed(m).filter(Boolean).slice(0, 12).join(' | ')}`)
        m.push(KEY.enter)
        expect(await waitFor(() => m.screen().includes('↵ or esc closes'), 30000), `the start never ended: ${unboxed(m).filter(Boolean).join(' / ')}`)
        const raw = m.lines()
        const texts = unboxed(m)
        const first = texts.findLastIndex(text => text.startsWith(sentence.slice(0, 40)))
        const ending: number[] = []
        for (let at = first; first >= 0 && at < texts.length && texts[at] !== '' && texts[at] !== '↵ or esc closes'; at++) ending.push(at)
        expect(squash(ending.map(at => texts[at]).join('')) === squash(sentence), `the done line reads "${ending.map(at => texts[at]).join(' / ')}", not "${sentence}"`)
        const styleOf = (at: number, text: string) => m.styleAt(raw[at]!.indexOf(text), at)
        const marked = texts.findIndex(text => text.startsWith('✗ start it'))
        const failed = marked < 0 ? null : styleOf(marked, '✗')
        const worn = ending.map(at => styleOf(at, texts[at]!))
        expect(failed !== null && worn.every(style => style !== null && style.bold && style.fg === failed.fg), `the done line's rows are styled ${JSON.stringify(worn)}, the failed start line ${JSON.stringify(failed)}`)
        expect(titlesShown(m), `a title gave way: ${texts.filter(Boolean).join(' / ')}`)
      } finally {
        await closeScreen(m)
        await stopServers()
      }
    })
  }

  const uncheckedOnly = (): Record<string, unknown> => {
    rmSync(join(proofHome, '.local'), { recursive: true, force: true })
    engineScript(join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin/llama-server'), '1')
    const below = engineScript(join(tools, 'below-floor/llama-server'), '11146')
    return { serverCommand: undefined, serverArgs: undefined, which: async () => below }
  }
  for (const [columns, rows, host] of [[80, 24, undefined], [120, 40, appHost]] as const) {
    const size = `${columns}×${rows}${host !== undefined ? ' as the app lays it out beside the workbench' : ''}`
    await point(`31 · ${size}: a line that asks is marked ?, never ✗: the engine question of a plain model whose two engines Mercury cannot check, and Qwen 4's window question, each read "❯ ?", no line on screen is marked ✗, and the road sets no failed state on the line it asks about`, 'the mark of an asked line in checklistRows (src/commands/localsetup/SetupChecklist.tsx); the engine loop of runGgufChecklist (src/models/local-setup/ggufRoad.ts) sets no failed state before it asks', async () => {
      const engines = { ...uncheckedOnly(), release: { asset: fetchable } }
      try {
        const run = await drive({ kind: 'bank', recipe: plain }, ask => (ask.line === 'engine' ? 'stop' : keep(ask)), seam(await free(), engines))
        expect(run.asks.some(ask => ask.line === 'engine') && !run.events.some(event => event.type === 'line' && event.line === 'engine' && event.state === 'failed'), `the engine line was set failed around its question: ${run.events.filter(event => event.line === 'engine').map(event => `${event.state}: ${event.words}`).join(' | ')}`)
        const m = await screenAt(columns, rows, engines, host)
        try {
          expect(await walkTo(m, 'Small · Q6_K'), `the cursor never reached the plain model's row: ${cursorLine(m).trim()}`)
          m.push(KEY.enter)
          expect(await waitFor(() => m.screen().includes('use a llama-server I name'), 20000), `the engine question never came: ${unboxed(m).filter(Boolean).slice(0, 12).join(' | ')}`)
          expect(unboxed(m).some(text => text.startsWith('❯ ? the engine')) && !m.screen().includes('✗'), `at the engine question the screen reads: ${unboxed(m).filter(Boolean).join(' / ')}`)
        } finally { await closeScreen(m) }
      } finally { rmSync(join(proofHome, '.local'), { recursive: true, force: true }) }
      const window = await screenAt(columns, rows, {}, host)
      try {
        expect(await walkTo(window, 'Qwen4-35B-A3B · UD'), `the cursor never reached the Qwen 4 row: ${cursorLine(window).trim()}`)
        window.push(KEY.enter)
        expect(await waitFor(() => window.screen().includes('↵ keeps it'), 20000), `the checklist never asked the window: ${unboxed(window).filter(Boolean).slice(0, 12).join(' | ')}`)
        expect(unboxed(window).some(text => text.startsWith('❯ ? the window')) && !window.screen().includes('✗'), `at the window question the screen reads: ${unboxed(window).filter(Boolean).join(' / ')}`)
      } finally { await closeScreen(window) }
    })
  }

  const servedRelease = async (): Promise<{ asset: { name: string; url: string; bytes: number; sha256: string }; close: () => Promise<void> }> => {
    const stage = join(proofHome, 'release/llama-b12977')
    engineScript(join(stage, 'llama-server'), '12977')
    const archive = join(proofHome, 'release/llama-b12977-bin-macos-arm64.tar.gz')
    const packed = spawnSync('tar', ['-czf', archive, '-C', join(proofHome, 'release'), 'llama-b12977'])
    expect(packed.status === 0, `tar could not pack the stand-in release: ${packed.stderr}`)
    const bytes = readFileSync(archive)
    const release = createServer((_req, res) => { res.writeHead(200); res.end(bytes) })
    await new Promise<void>(resolve => release.listen(0, '127.0.0.1', resolve))
    const url = 'http://127.0.0.1:' + (release.address() as { port: number }).port + '/llama-b12977-bin-macos-arm64.tar.gz'
    return { asset: { name: 'llama-b12977-bin-macos-arm64.tar.gz', url, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, close: () => new Promise<void>(resolve => release.close(() => resolve())) }
  }
  await point('32 · while no engine is known for the file, the fetch is offered first: a plain model whose two engines Mercury cannot check gets the fetch as its first choice, ↵ takes it, and a second start of the same model asks nothing at the engine line', 'the fetch choice of the engine loop in runGgufChecklist (src/models/local-setup/ggufRoad.ts): offered whenever a release exists here and the pinned build loads the file', async () => {
    rmSync(capture, { force: true })
    const { asset, close } = await servedRelease()
    try {
      const engines = { ...uncheckedOnly(), release: { asset } }
      const first = await drive({ kind: 'bank', recipe: plain }, ask => (ask.line === 'engine' ? { value: ask.choices[0]!.value } : keep(ask)), seam(await free(), engines))
      const asked = first.asks.find(ask => ask.line === 'engine')
      expect(asked?.choices[0]?.value === 'fetch' && asked.choices.slice(1).some(choice => choice.words.includes('though Mercury cannot check it')), `the engine question offers ${asked?.choices.map(choice => choice.words).join(' | ') ?? 'nothing'}`)
      expect(first.done?.reason === 'finished' && first.lines.engine?.words?.includes('b12977') === true, `after ↵ on the fetch the checklist ended ${first.done?.reason}: ${first.done?.words} · the engine line reads "${first.lines.engine?.words}"`)
      await stopServers()
      const second = await drive({ kind: 'bank', recipe: plain }, keep, seam(await free(), { serverCommand: undefined, serverArgs: undefined, which: (engines as { which: unknown }).which, release: { asset } }))
      expect(!second.asks.some(ask => ask.line === 'engine') && second.done?.reason === 'finished', `the second start asked "${second.asks.map(ask => ask.words).join(' | ')}" and ended ${second.done?.reason}: ${second.done?.words}`)
    } finally {
      await stopServers()
      rmSync(join(proofHome, '.local'), { recursive: true, force: true })
      await close()
    }
  })

  const ownBuild = (path: string, built: string): string => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, `#!/bin/sh\nif [ "$1" = --version ]; then echo "version: 2 (c37bd65)" >&2; echo "built with ${built}" >&2; exit 0; fi\nexec "${process.execPath}" "${standIn}" --stand-in-build 2 "$@"\n`)
    chmodSync(path, 0o755)
    return path
  }
  const linked = join(proofHome, 'other-drive/llama.cpp-c37bd65/bin')
  const clearOwnFolder = (): void => {
    rmSync(join(proofHome, '.local'), { recursive: true, force: true })
    rmSync(join(proofHome, 'other-drive'), { recursive: true, force: true })
  }
  const ownFolder = (): { own: string; below: string } => {
    clearOwnFolder()
    const own = ownBuild(join(linked, 'llama-server'), 'Apple clang 17.0.0 for arm64-apple-darwin25')
    const folder = join(proofHome, '.local/share/mercury-host/runtime/llama.cpp/build/bin')
    mkdirSync(join(folder, '..'), { recursive: true })
    symlinkSync(linked, folder)
    return { own, below: engineScript(join(tools, 'below-floor/llama-server'), '11146') }
  }
  const fetchFirst = (ask: Ask): Answer => (ask.line === 'engine' ? { value: ask.choices[0]!.value } : keep(ask))
  await point('33 · the fetch never destroys a llama-server that stands in Mercury\'s own folder: a build there that states no release number, through a link to another drive as on the owner\'s Mac, is named in the fetch\'s note before ↵ as kept as llama-server.b2-c37bd65, and after the fetch stands under that name beside the release with the bytes and mode it had; a second fetch over a rebuilt one keeps that one as llama-server.b2-c37bd65-2 and leaves the first as it is', 'keptLlamaServer and the keep before the unpack in fetchLlamaRelease and keptLlamaServer (src/models/local-engine/server/llama.ts), and the note of llamaFetchChoice (src/models/local-setup/llamaEngine.ts)', async () => {
    rmSync(capture, { force: true })
    const { asset, close } = await servedRelease()
    const holds = (): string => readdirSync(linked).sort().join(', ')
    const noteOf = (run: Drive): string => run.asks.find(ask => ask.line === 'engine')?.choices[0]?.note ?? ''
    try {
      const { own, below } = ownFolder()
      const engines = { serverCommand: undefined, serverArgs: undefined, which: async () => below, release: { asset } }
      const was = { bytes: readFileSync(own), mode: statSync(own).mode }
      const first = await drive({ kind: 'bank', recipe: plain }, fetchFirst, seam(await free(), engines))
      const kept = join(linked, 'llama-server.b2-c37bd65')
      const keptAt = statSync(kept, { throwIfNoEntry: false })
      expect(keptAt !== undefined && keptAt.mode === was.mode && readFileSync(kept).equals(was.bytes), `after the fetch the linked folder holds ${holds()}${keptAt === undefined ? '' : `, llama-server.b2-c37bd65 with mode ${(keptAt.mode & 0o7777).toString(8)} and ${readFileSync(kept).equals(was.bytes) ? 'the bytes it had' : 'other bytes'}`} · before ↵ the fetch's note read "${noteOf(first)}"`)
      expect(noteOf(first).endsWith(' · the llama-server there is kept as llama-server.b2-c37bd65'), `before ↵ the fetch's note read "${noteOf(first)}"`)
      expect(first.done?.reason === 'finished' && first.lines.engine?.words?.includes('b12977') === true, `after ↵ on the fetch the checklist ended ${first.done?.reason}: ${first.done?.words}`)
      await stopServers()
      const rebuilt = readFileSync(ownBuild(join(linked, 'llama-server'), 'Apple clang 17.0.0 for arm64-apple-darwin25, built again'))
      const second = await drive({ kind: 'bank', recipe: plain }, fetchFirst, seam(await free(), engines))
      const left = statSync(kept)
      expect(left.mode === was.mode && left.mtimeMs === keptAt.mtimeMs && readFileSync(kept).equals(was.bytes), `the second fetch changed llama-server.b2-c37bd65: the linked folder holds ${holds()}`)
      const again = join(linked, 'llama-server.b2-c37bd65-2')
      expect(noteOf(second).endsWith(' · the llama-server there is kept as llama-server.b2-c37bd65-2') && existsSync(again) && readFileSync(again).equals(rebuilt), `before the second ↵ the fetch's note read "${noteOf(second)}"; after it the linked folder holds ${holds()}`)
      expect(second.done?.reason === 'finished', `after the second fetch the checklist ended ${second.done?.reason}: ${second.done?.words}`)
    } finally {
      await stopServers()
      clearOwnFolder()
      await close()
    }
  })

  const fetchedWords = "llama.cpp b12977 (Mercury's own folder) · new enough for this model"
  await point('34 · 80×24: after a fetch that kept the llama-server standing in Mercury\'s folder, the engine\'s finished line says the one that was there is kept and its name, whole on screen where the fetch\'s note could not stand', 'the engine\'s done line in runGgufChecklist (src/models/local-setup/ggufRoad.ts), from the name fetchLlamaRelease (src/models/local-engine/server/llama.ts) kept', async () => {
    rmSync(capture, { force: true })
    const { asset, close } = await servedRelease()
    try {
      const { below } = ownFolder()
      const m = await screenAt(80, 24, { serverCommand: undefined, serverArgs: undefined, which: async () => below, release: { asset } })
      try {
        expect(await walkTo(m, 'Small · Q6_K'), `the cursor never reached the plain model's row: ${cursorLine(m).trim()}`)
        m.push(KEY.enter)
        expect(await waitFor(() => m.screen().includes('use a llama-server I name'), 20000), `the engine question never came: ${unboxed(m).filter(Boolean).slice(0, 12).join(' | ')}`)
        m.push(KEY.enter)
        expect(await waitFor(() => m.screen().includes('ready · local/Small-Q6_K'), 30000), `the setup did not finish after ↵ on the fetch: ${unboxed(m).filter(Boolean).join(' / ')}`)
        expect(whole(m, `${fetchedWords} · the one that was there is kept as llama-server.b2-c37bd65`), `the finished checklist reads: ${unboxed(m).filter(Boolean).join(' / ')}`)
      } finally {
        await closeScreen(m)
        await stopServers()
      }
    } finally {
      clearOwnFolder()
      await close()
    }
  })

  await point(`35 · after a fetch with no llama-server standing in Mercury's folder, the engine's finished line is what it was, "${fetchedWords}"`, 'the engine\'s done line in runGgufChecklist (src/models/local-setup/ggufRoad.ts) adds the kept name only when the fetch kept one', async () => {
    rmSync(capture, { force: true })
    const { asset, close } = await servedRelease()
    try {
      clearOwnFolder()
      const below = engineScript(join(tools, 'below-floor/llama-server'), '11146')
      const run = await drive({ kind: 'bank', recipe: plain }, fetchFirst, seam(await free(), { serverCommand: undefined, serverArgs: undefined, which: async () => below, release: { asset } }))
      expect(run.done?.reason === 'finished' && run.lines.engine?.words === fetchedWords, `the engine line reads "${run.lines.engine?.words}" and the checklist ended ${run.done?.reason}: ${run.done?.words}`)
    } finally {
      await stopServers()
      clearOwnFolder()
      await close()
    }
  })

  {
    const HUB_FIX = 'matchesPickerFilter in src/models/facts/modelPickerGroups.ts filters the rows, searchSetupHub in src/models/local-setup/setupList.ts finds them, and onFilter in src/commands/localsetup/SetupList.tsx asks the hub'
    const HUB_IDLE_MS = 3_000
    const twinHeading = `${twinRepo} · 2 GGUF files`
    const twinRows = ['Twin · Q4_K_M', 'Twin · Q8_0']
    const drawn = (m: Mounted): string[] => m.lines().map(line => line.replace(/^\s*│/, '').replace(/│\s*$/, '').trim()).filter(line => line !== '')
    const typedId: string[] = []
    const unlisted = (m: Mounted, heading: string, rows: readonly string[]): string => {
      const lines = drawn(m)
      const at = lines.findIndex(line => line.includes('HUGGING FACE') && line.includes(heading))
      const missing = rows.filter(row => !lines.slice(at + 1).some(line => line.includes(row)))
      return at < 0 ? `no HUGGING FACE heading reads "${heading}"; the list draws: ${lines.slice(1, -1).join(' | ')}` : missing.length > 0 ? `under "${lines[at]}" ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not drawn; the list draws: ${lines.slice(at, -1).join(' | ')}` : ''
    }
    const hubAsksWhileIdle = async (): Promise<number> => {
      const from = hubHits.length
      await settle(HUB_IDLE_MS)
      return hubHits.length - from
    }
    await point(`36 · searchSetupHub answers ${twinRepo} with its two GGUF files under "${twinHeading}"`, HUB_FIX, async () => {
      const { readSetupMachine, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
      const io = seam(await free())
      const answer = await searchSetupHub(twinRepo, await readSetupMachine(io as never), io as never)
      expect(answer.heading.status === twinHeading && answer.rows.map(row => row.name).join(', ') === twinRows.join(', '), `it answers "${answer.heading.status}" over ${answer.rows.map(row => row.name).join(', ') || 'no rows'}`)
    })
    const screens: Mounted[] = []
    const typed = (): Mounted => screens[0]!
    try {
      await point(`37 · the list, open with nothing typed, asks the hub nothing more in ${HUB_IDLE_MS / 1000} s`, HUB_FIX, async () => {
        screens.push(await screenAt(120, 40))
        const idle = await hubAsksWhileIdle()
        expect(idle === 0, `${idle} hub asks while nothing was typed`)
      })
      await point(`38 · ${twinRepo} typed into the search draws "HUGGING FACE · ${twinHeading}" and its two file rows (${twinRows.join(', ')})`, HUB_FIX, async () => {
        typed().push(twinRepo)
        await waitFor(() => unlisted(typed(), twinHeading, twinRows) === '', 10_000)
        expect(unlisted(typed(), twinHeading, twinRows) === '', unlisted(typed(), twinHeading, twinRows))
      })
      await point('39 · the other groups keep their filtering: none of them draws a row or heading for the id, which none of their rows holds', HUB_FIX, async () => {
        const others = drawn(typed()).filter(line => GROUPS.some(group => group !== 'HUGGING FACE' && line.includes(group + ' ·')))
        expect(others.length === 0, `drawn: ${others.join(' | ')}`)
      })
      await point(`40 · with ${twinRepo} in the search the hub is asked nothing more in ${HUB_IDLE_MS / 1000} s once its answer is drawn`, HUB_FIX, async () => {
        const asked = await hubAsksWhileIdle()
        typedId.push(...drawn(typed()))
        expect(asked === 0, `${asked} hub asks for the same text: ${[...new Set(hubHits.slice(-asked))].join(' ')}`)
      })
    } finally {
      for (const m of screens) await closeScreen(m)
    }
    await point(`41 · /localsetup ${twinRepo}, the id as the command's argument, draws the same heading and file rows`, HUB_FIX, async () => {
      const m = await screenAt(120, 40, {}, undefined, twinRepo)
      try {
        await waitFor(() => unlisted(m, twinHeading, twinRows) === '', 10_000)
        expect(unlisted(m, twinHeading, twinRows) === '', unlisted(m, twinHeading, twinRows))
      } finally { await closeScreen(m) }
    })
    await point(`42 · ${twinName} typed as a name draws both repositories the search found, ${twinOther} among them though its id does not hold the text`, HUB_FIX, async () => {
      const m = await screenAt(120, 40)
      try {
        const heading = `2 repositories for "${twinName}"`
        m.push(twinName)
        await waitFor(() => unlisted(m, heading, [twinRepo, twinOther]) === '', 10_000)
        expect(unlisted(m, heading, [twinRepo, twinOther]) === '', unlisted(m, heading, [twinRepo, twinOther]))
      } finally { await closeScreen(m) }
    })
    await point(`43 · /localsetup ${twinRepo} on a slow hub, and ${twinName} typed before its answer: the typed search stays drawn when the argument's answer lands`, 'the opening read of SetupList (src/commands/localsetup/SetupList.tsx) draws the hub\'s answer only while nothing is typed into the search', async () => {
      const heading = `2 repositories for "${twinName}"`
      hubHold.on = true
      const m = await mountOffscreen(slotIn(), 120, 40)
      popup.openSettingsPopup(command.localSetupPopupRequest(undefined, { seam: seam(await free()), repo: twinRepo } as never))
      try {
        expect(await waitFor(() => hubHold.release !== undefined, 20_000), 'the argument\'s search never reached the hub')
        m.push(twinName)
        expect(await waitFor(() => unlisted(m, heading, [twinRepo, twinOther]) === '', 10_000), unlisted(m, heading, [twinRepo, twinOther]))
        const from = hubHits.length
        hubHold.release!()
        expect(await waitFor(() => hubHits.slice(from).some(hit => hit.includes('/tree/')), 10_000), 'the argument\'s search did not go on after its held answer')
        await settle(1_000)
        expect(unlisted(m, heading, [twinRepo, twinOther]) === '', `once the argument's answer landed: ${unlisted(m, heading, [twinRepo, twinOther])}`)
      } finally {
        hubHold.on = false
        hubHold.release = undefined
        await closeScreen(m)
      }
    })
    await point(`44 · ↵ on a repository a name search found gives what typing its id gives: the search field holds ${twinRepo}, the list is line for line the one point 38 typed, and esc clears the search`, 'select in SetupList (src/commands/localsetup/SetupList.tsx) opens the search on the id of a repository row', async () => {
      const m = await screenAt(120, 40)
      try {
        const heading = `2 repositories for "${twinName}"`
        m.push(twinName)
        expect(await waitFor(() => unlisted(m, heading, [twinRepo, twinOther]) === '', 10_000), unlisted(m, heading, [twinRepo, twinOther]))
        expect(await walkTo(m, twinRepo + ' '), `the cursor never reached the repository's row: ${cursorLine(m).trim()}`)
        m.push(KEY.enter)
        expect(await waitFor(() => drawn(m).join('\n') === typedId.join('\n'), 10_000), `after ↵ the list draws: ${drawn(m).slice(1, -1).join(' | ')}; with the id typed it drew: ${typedId.slice(1, -1).join(' | ')}`)
        m.push(KEY.esc)
        expect(await waitFor(() => !drawn(m).some(line => line.startsWith('/ ' + twinRepo)) && m.screen().includes('BANK ·'), 5_000) && popup.settingsPopupRequest() !== null, `after esc: ${drawn(m).slice(1, 6).join(' | ')}`)
      } finally { await closeScreen(m) }
    })
    await point('50 · with MERCURY_LOCAL_PROBE_TARGETS set and no hub named for a proof, the HUGGING FACE group says the search is off and names that variable, on the open list and for a typed name alike', 'HF_PROOF_WORDS in src/models/hosting/hfRecipes.ts takes the variable from the predicate\'s own words in src/models/roads/privacyLevel.ts', async () => {
      const prevHubBase = process.env.MERCURY_HOST_HF_API_BASE
      delete process.env.MERCURY_HOST_HF_API_BASE
      try {
        const { readSetupMachine, readSetupHub, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
        const io = { ...seam(await free()), hubBase: undefined }
        const machine = await readSetupMachine(io as never)
        const OFF = 'Hugging Face search is off while MERCURY_LOCAL_PROBE_TARGETS is set'
        const from = hubHits.length
        const open = (await readSetupHub(machine, io as never)).heading.status
        const typed = (await searchSetupHub(twinName, machine, io as never)).heading.status
        expect(open === `${OFF} · type a repository id to try again` && typed === OFF && hubHits.length === from, `the open list says "${open}", a typed name "${typed}", and the hub was asked ${hubHits.length - from} times`)
      } finally {
        if (prevHubBase !== undefined) process.env.MERCURY_HOST_HF_API_BASE = prevHubBase
      }
    })
    await point(`49 · ${hubSaidName} typed as a name lists the hub's most downloaded GGUF repositories of that name whatever pipeline tag they carry, as the hub answered on 2026-12-06: ${hubSaid['filter=gguf']![0]!.id} and ${hubSaid['filter=gguf']![1]!.id} first; and a name of speech models lists none of them`, 'the query searchSetupHub (src/models/local-setup/setupList.ts) hands searchHuggingFace (src/models/hosting/hfRecipes.ts), and the pipelines it keeps', async () => {
      const { readSetupMachine, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
      const io = seam(await free())
      const machine = await readSetupMachine(io as never)
      const chat = hubSaid['filter=gguf']!
      const m = await screenAt(120, 40)
      try {
        const heading = `${chat.length} repositories for "${hubSaidName}"`
        const top = chat.slice(0, 2).map(row => row.id.slice(0, 22))
        m.push(hubSaidName)
        await waitFor(() => unlisted(m, heading, top) === '', 10_000)
        expect(unlisted(m, heading, top) === '', unlisted(m, heading, top))
      } finally { await closeScreen(m) }
      const named = await searchSetupHub(hubSaidName, machine, io as never)
      expect(named.rows.map(row => row.name).join(' ') === chat.map(row => row.id).join(' '), `the search answers "${named.heading.status}" over ${named.rows.map(row => row.name).join(' ')}`)
      const speech = hubSaid['whisper filter=gguf']!
      const untagged = speech.filter(row => row.pipeline_tag === undefined).map(row => row.id)
      const whisper = await searchSetupHub('whisper', machine, io as never)
      expect(untagged.length === 2 && speech.length === 20 && whisper.rows.map(row => row.name).join(' ') === untagged.join(' '), `of the hub's ${speech.length} GGUF repositories for "whisper", ${speech.length - untagged.length} tagged as speech, the search lists: ${whisper.rows.map(row => row.name).join(' ')} under "${whisper.heading.status}"`)
    })
    await point(`48 · while the hub's answer to a search is out the HUGGING FACE heading reads "reading…" over the search row, and the repositories the name search found are off the list: ↵ on ${twinRepo} with the hub held, then its two files when the hub answers`, 'onFilter in SetupList (src/commands/localsetup/SetupList.tsx) draws the hub group as being read from the moment it asks', async () => {
      const m = await screenAt(120, 40)
      try {
        const heading = `2 repositories for "${twinName}"`
        m.push(twinName)
        expect(await waitFor(() => unlisted(m, heading, [twinRepo, twinOther]) === '', 10_000), unlisted(m, heading, [twinRepo, twinOther]))
        expect(await walkTo(m, twinRepo + ' '), `the cursor never reached the repository's row: ${cursorLine(m).trim()}`)
        hubHold.on = true
        m.push(KEY.enter)
        expect(await waitFor(() => hubHold.release !== undefined, 20_000), 'the search for the repository never reached the hub')
        await settle(300)
        const out = drawn(m)
        const hubLine = out.find(line => line.includes('HUGGING FACE')) ?? ''
        expect(hubLine.includes('reading…') && !out.some(line => line.includes('repositories for') || line.includes(twinOther)) && out.some(line => line.includes('Search Hugging Face')), `with the answer out the list draws: ${out.slice(1, -1).join(' | ')}`)
        hubHold.release!()
        expect(await waitFor(() => unlisted(m, twinHeading, twinRows) === '', 10_000), `once the hub answered: ${unlisted(m, twinHeading, twinRows)}`)
      } finally {
        hubHold.on = false
        hubHold.release = undefined
        await closeScreen(m)
      }
    })
    await point(`47 · ${manyRepo}, twelve files whose headers the hub takes ${MANY_HEADER_MS} ms each to give: they are read several at a time and never more than six, the rows stand in the listing's order, and the one header the hub refuses costs that row alone`, 'listGgufModels in src/models/local-setup/ggufModels.ts reads the files\' headers', async () => {
      const { readSetupMachine, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
      const io = seam(await free())
      manyReads.most = 0
      const answer = await searchSetupHub(manyRepo, await readSetupMachine(io as never), io as never)
      const names = answer.rows.map(row => row.name).join(', ')
      const unread = answer.rows.filter(row => row.dim).map(row => `${row.name}: ${row.state}`)
      expect(answer.heading.status === `${manyRepo} · 12 GGUF files` && names === manyQuants.map(quant => `Many · ${quant}`).join(', '), `it answers "${answer.heading.status}" over ${names || 'no rows'}`)
      expect(unread.length === 1 && unread[0]!.startsWith(`Many · ${manyUnread}: `), `the rows that say they were not read: ${unread.join(' | ') || 'none'}`)
      expect(manyReads.most > 1 && manyReads.most <= 6, `${manyReads.most} header${manyReads.most === 1 ? ' was' : 's were'} out at once at most`)
    })
    const SAID_FIX = 'searchSetupHub in src/models/local-setup/setupList.ts marks the search row under a heading with no found row by the text searched, so matchesPickerFilter (src/models/facts/modelPickerGroups.ts) keeps the heading'
    const unsaidWhenTyped = async (text: string): Promise<string> => {
      const { readSetupMachine, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
      const io = seam(await free())
      const said = (await searchSetupHub(text, await readSetupMachine(io as never), io as never)).heading.status
      const m = await screenAt(120, 40)
      try {
        const heading = (): boolean => drawn(m).some(line => line.includes('HUGGING FACE') && line.includes(said))
        m.push(text)
        await waitFor(heading, 10_000)
        return heading() ? '' : `the search for ${text} answers "${said}" and the list draws: ${drawn(m).slice(1, -1).join(' | ')}`
      } finally { await closeScreen(m) }
    }
    await point(`45 · a typed search that fails says why under HUGGING FACE: ${hubGoneRepo}, an id the hub does not have, and ${hubDeadName}, a name it does not answer`, SAID_FIX, async () => {
      for (const text of [hubGoneRepo, hubDeadName]) {
        const unsaid = await unsaidWhenTyped(text)
        expect(unsaid === '', unsaid)
      }
    })
    await point(`46 · a typed name that finds no repository says so under HUGGING FACE: ${hubNoneName}`, SAID_FIX, async () => {
      const unsaid = await unsaidWhenTyped(hubNoneName)
      expect(unsaid === '', unsaid)
    })
  }
} finally {
  await stopServers()
  await new Promise<void>(resolve => hub.close(() => resolve()))
}

const red = results.filter(result => !result.ok)
console.log(red.length === 0 ? `LOCALSETUP LIKE MODEL GREEN — ${results.length} points` : `LOCALSETUP LIKE MODEL RED — ${red.length} of ${results.length} points fail`)
process.exit(red.length === 0 ? 0 : 1)
