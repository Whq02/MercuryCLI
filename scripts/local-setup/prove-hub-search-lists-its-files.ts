#!/usr/bin/env bun
import { loopbackFetch } from './fixtures/loopbackFetch.ts'
import { proofHome } from '../lib/hermetic.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'
import { mountOffscreen, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { ggufBytes, plainModelHeader } from './fixtures/ggufFixture.mjs'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
pinRecorderTerminal()
for (const name of ['MERCURY_CRITTER_IDLE', 'MERCURY_CRITTER_GAZE', 'MERCURY_CRITTER_SLEEP', 'MERCURY_LIVE_CLOCK', 'MERCURY_LIVE_GLYPHS', 'MERCURY_RECESS']) process.env[name] = '0'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.FORCE_COLOR = '3'
delete process.env.MERCURY_LOCAL_BASE_URL
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const GiB = 1024 ** 3
const REPO = 'fixture/Twin-GGUF'
const NAME = 'Twin-GGUF'
const OTHER = 'fixture/Twin-Instruct-GGUF'
const IDLE_MS = 3_000
const FRAMES = process.argv.indexOf('--frames') >= 0 ? process.argv[process.argv.indexOf('--frames') + 1] : undefined
const WHERE = 'matchesPickerFilter in src/models/facts/modelPickerGroups.ts filters the rows; searchSetupHub in src/models/local-setup/setupList.ts finds them; onFilter in src/commands/localsetup/SetupList.tsx asks the hub'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${WHERE}`}`)
  if (!ok) failures++
}

const header = plainModelHeader({ architecture: 'llama', window: 131072, layers: 32, embedding: 4096, vocab: 128256, kvHeads: 8, ffn: 14336 })
const files: [string, Buffer][] = [['Twin-Q4_K_M.gguf', ggufBytes(header)], ['Twin-Q8_0.gguf', ggufBytes(header)]]
const revision = 'd'.repeat(40)
const hits: string[] = []
const hub = createServer((req, res) => {
  hits.push(req.url!)
  const url = new URL(req.url!, 'http://127.0.0.1')
  const json = (data: unknown): void => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)) }
  if (url.pathname === '/api/models' && url.searchParams.get('search') === NAME) {
    return json([REPO, OTHER].map((id, at) => ({ id, downloads: 100 - at, pipeline_tag: 'text-generation', tags: ['gguf'], siblings: files.map(([path]) => ({ rfilename: path })) })))
  }
  if (url.pathname === `/api/models/${REPO}`) return json({ sha: revision })
  if (url.pathname === `/api/models/${REPO}/tree/${revision}`) return json(files.map(([path, data]) => ({ type: 'file', path, size: data.length, lfs: { size: data.length, oid: createHash('sha256').update(data).digest('hex') } })))
  const file = files.find(([path]) => url.pathname === `/${REPO}/resolve/${revision}/${path}`)
  if (file) { res.writeHead(206); res.end(file[1]); return }
  res.writeHead(404).end()
})
await new Promise<void>(resolve => hub.listen(0, '127.0.0.1', resolve))
const seam = {
  fetchImpl: loopbackFetch,
  home: proofHome,
  configHome: proofHome,
  cwd: proofHome,
  platform: 'darwin',
  totalMemoryBytes: 48 * GiB,
  availableMemory: async () => 40 * GiB,
  machine: { limitBytes: 38 * GiB, source: "Metal's working set" },
  exists: (path: string) => path.startsWith(proofHome),
  which: async () => undefined,
  currentModel: () => 'local/old',
  hubBase: 'http://127.0.0.1:' + (hub.address() as { port: number }).port,
}

const React = await import('react')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
const command = await import('../../src/commands/localsetup/localsetup.tsx')
const { readSetupMachine, searchSetupHub } = await import('../../src/models/local-setup/setupList.ts')
const slot = React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(SettingsPopupSlot, { overlay: true })))

const OTHER_GROUPS = ['RUNNING HERE ·', 'BANK ·', 'OLLAMA ·', 'TENSORFOLD ·', 'A SERVER ALREADY RUNNING ·']
const drawn = (m: Mounted): string[] => m.lines().map(line => line.replace(/^\s*│/, '').replace(/│\s*$/, '').trim()).filter(line => line !== '')
const listed = (m: Mounted, heading: string, rows: readonly string[]): string => {
  const lines = drawn(m)
  const at = lines.findIndex(line => line.includes('HUGGING FACE') && line.includes(heading))
  const missing = rows.filter(row => !lines.slice(at + 1).some(line => line.includes(row)))
  return at < 0 ? `no HUGGING FACE heading reads "${heading}"; the list draws: ${lines.slice(1, -1).join(' | ')}` : missing.length > 0 ? `under "${lines[at]}" ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not drawn; the list draws: ${lines.slice(at, -1).join(' | ')}` : ''
}
const keep = (m: Mounted, label: string): void => {
  if (FRAMES === undefined) return
  mkdirSync(FRAMES, { recursive: true })
  writeFileSync(join(FRAMES, `${label}.txt`), m.lines().join('\n') + '\n')
}
async function opened(repo?: string): Promise<Mounted> {
  const m = await mountOffscreen(slot, 120, 40)
  popup.openSettingsPopup(command.localSetupPopupRequest(undefined, { seam, ...(repo !== undefined ? { repo } : {}) } as never))
  await waitFor(() => m.screen().includes('HUGGING FACE') && !m.screen().includes('reading'), 20_000)
  await settle(1_000)
  return m
}
function closed(m: Mounted): Promise<void> {
  m.unmount()
  popup.closeSettingsPopup()
  return settle(200)
}
async function quiet(): Promise<number> {
  const from = hits.length
  await settle(IDLE_MS)
  return hits.length - from
}

console.log('============================================================')
console.log(' /localsetup: what a Hugging Face search finds is drawn under its heading')
console.log('============================================================')

const setup = await readSetupMachine(seam as never)
const answer = await searchSetupHub(REPO, setup, seam as never)
const fileRows = answer.rows.map(row => row.name)
check(`searchSetupHub answers ${REPO} with its two GGUF files under "${REPO} · 2 GGUF files"`, answer.heading.status === `${REPO} · 2 GGUF files` && fileRows.length === 2, `it answers "${answer.heading.status}" over ${fileRows.join(', ') || 'no rows'}`)

{
  const m = await opened()
  const idle = await quiet()
  check(`the list, open with nothing typed, asks the hub nothing more in ${IDLE_MS / 1000} s`, idle === 0, `${idle} hub asks while nothing was typed`)
  m.push(REPO)
  await waitFor(() => listed(m, answer.heading.status, fileRows) === '', 10_000)
  const typed = listed(m, answer.heading.status, fileRows)
  keep(m, 'typed-repository-id')
  check(`${REPO} typed into the search draws "HUGGING FACE · ${answer.heading.status}" and its two file rows (${fileRows.join(', ')})`, typed === '', typed)
  const others = drawn(m).filter(line => OTHER_GROUPS.some(group => line.includes(group)))
  check('the other groups keep their filtering: none of them draws a row or heading for the id, which none of their rows holds', others.length === 0, `drawn: ${others.join(' | ')}`)
  const asked = await quiet()
  check(`with ${REPO} in the search the hub is asked nothing more in ${IDLE_MS / 1000} s once its answer is drawn`, asked === 0, `${asked} hub asks for the same text: ${[...new Set(hits.slice(-asked))].join(' ')}`)
  await closed(m)
}
{
  const m = await opened(REPO)
  await waitFor(() => listed(m, answer.heading.status, fileRows) === '', 10_000)
  const argument = listed(m, answer.heading.status, fileRows)
  keep(m, 'repository-id-as-argument')
  check(`/localsetup ${REPO}, the id as the command's argument, draws the same heading and file rows`, argument === '', argument)
  await closed(m)
}
{
  const repos = [REPO, OTHER]
  const m = await opened()
  m.push(NAME)
  await waitFor(() => listed(m, `2 repositories for "${NAME}"`, repos) === '', 10_000)
  const named = listed(m, `2 repositories for "${NAME}"`, repos)
  keep(m, 'typed-name')
  check(`${NAME} typed as a name draws both repositories the search found, ${OTHER} among them though its id does not hold the text`, named === '', named)
  await closed(m)
}

hub.close()
if (failures > 0) {
  console.error(`\nprove-hub-search-lists-its-files: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-hub-search-lists-its-files: all green')
process.exit(0)
