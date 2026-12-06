#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { bundledMetadata, bundledPayloads } from '../../src/integrations/extensions/bundled/content.generated.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const BUNDLED_NAMES = Object.keys(bundledPayloads).sort()
const CRAFT_NAMES = BUNDLED_NAMES.filter(name => name !== 'mercury-media' && name !== 'paraphrase')
const CRAFT_PINS: Record<string, string> = { filmcraft: '0.21.0', lightcraft: '0.22.0', photocraft: '0.23.1' }
const INSTALLED = `installed (${8 + BUNDLED_NAMES.length})`
const FRESH_INSTALLED = `installed (${BUNDLED_NAMES.length})`
const ON_NAMES = ['deploy-kit', 'notes-sync', 'quiet-notes', 'review-tools', ...CRAFT_NAMES].sort()

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'mercury-extui-surface-')))
const TEMPLATE = join(SCRATCH, 'home-template')
const CWD = join(SCRATCH, 'project')
const CWD_FRESH = join(SCRATCH, 'project-fresh')
const CWD_LONG = join(SCRATCH, 'project-long')
mkdirSync(TEMPLATE, { recursive: true })
mkdirSync(CWD, { recursive: true })
mkdirSync(CWD_FRESH, { recursive: true })
mkdirSync(CWD_LONG, { recursive: true })
process.env.MERCURY_CONFIG_DIR = TEMPLATE
process.env.MERCURY_RENDER_CWD = CWD
delete process.env.NODE_ENV
delete process.env.CI

const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')
const CAPTURE_DIR = process.env.MERCURY_EXTUI_CAPTURE_DIR ?? null
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true })

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
const { resolveCaptureDriver } = await import('../lib/captureDriver.ts')
const scenarios = await import('../ui/renderScenarios.ts')
const { getProjectDir } = await import('../../src/sessions/transcripts/sessionStoragePortable.ts')
const core = {
  sources: await import('../../src/integrations/extensions/sources.ts'),
  install: await import('../../src/integrations/extensions/install.ts'),
  blocklist: await import('../../src/integrations/extensions/blocklist.ts'),
  records: await import('../../src/integrations/extensions/records.ts'),
  paths: await import('../../src/integrations/extensions/paths.ts'),
  card: await import('../../src/integrations/extensions/card.ts'),
  manifest: await import('../../src/integrations/extensions/manifest.ts'),
}

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` — ${hint}` : ''}`)
}

const SRC = join(SCRATCH, 'src-crew-tools')
const ESC = '\u001b'
const DOWN = `${ESC}[B`

type Manifest = Record<string, unknown>
function writeExtension(root: string, manifest: Manifest): void {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'mercury-extension.json'), JSON.stringify(manifest, null, 2))
}

const REVIEW_12: Manifest = {
  name: 'review-tools',
  version: '1.2.0',
  description: 'code review hooks for the crew',
  contributes: {
    hooks: { 'tool.after': [{ match: 'Write|Edit', run: 'true', timeout: 30 }] },
  },
  needs: { binaries: ['node'] },
}
const REVIEW_13: Manifest = {
  ...REVIEW_12,
  version: '1.3.0',
  contributes: {
    hooks: {
      'tool.after': [{ match: 'Write|Edit', run: 'true', timeout: 30 }],
      'turn.answer': [{ run: 'true', timeout: 60 }],
    },
  },
}
const SPARE: Manifest = {
  name: 'spare-tool',
  version: '0.3.0',
  description: 'a spare tool nobody installed yet',
  contributes: { hooks: { 'turn.answer': [{ run: 'true', timeout: 10 }] } },
  needs: { env: ['SPARE_TOKEN'] },
}

function catalogueJson(reviewVersion: string): string {
  return JSON.stringify(
    {
      name: 'crew-tools',
      description: 'the surface prover source',
      extensions: [
        { name: 'review-tools', version: reviewVersion, description: 'code review hooks for the crew', path: './review-tools' },
        { name: 'deploy-kit', version: '0.4.1', description: 'deploy runbooks for the platform crew', path: './deploy-kit' },
        { name: 'notes-sync', version: '2.0.0', description: 'sync your notes folder', path: './notes-sync' },
        { name: 'quiet-notes', version: '1.0.0', description: 'quiet notes in the corner', path: './quiet-notes' },
        { name: 'docs-lint', version: '0.9.2', description: 'a prose linter', path: './docs-lint' },
        { name: 'sketchy', version: '1.0.0', description: 'a sketchy one for the blocklist', path: './sketchy' },
        { name: 'spare-tool', version: '0.3.0', description: 'a spare tool nobody installed yet', path: './spare-tool' },
      ],
    },
    null,
    2,
  )
}

async function seedTemplate(): Promise<void> {
  mkdirSync(SRC, { recursive: true })
  writeExtension(join(SRC, 'review-tools'), REVIEW_12)
  writeExtension(join(SRC, 'deploy-kit'), {
    name: 'deploy-kit',
    version: '0.4.1',
    description: 'deploy runbooks for the platform crew',
    needs: { binaries: ['missing-bin-fx'] },
  })
  writeExtension(join(SRC, 'notes-sync'), { name: 'notes-sync', version: '2.0.0', description: 'sync your notes folder' })
  writeExtension(join(SRC, 'quiet-notes'), { name: 'quiet-notes', version: '1.0.0', description: 'quiet notes in the corner' })
  writeExtension(join(SRC, 'docs-lint'), { name: 'docs-lint', version: '0.9.2', description: 'a prose linter' })
  writeExtension(join(SRC, 'sketchy'), { name: 'sketchy', version: '1.0.0', description: 'a sketchy one for the blocklist' })
  writeExtension(join(SRC, 'spare-tool'), SPARE)
  writeFileSync(join(SRC, 'mercury-extensions.json'), catalogueJson('1.2.0'))

  const added = await core.sources.addSource(SRC)
  if (!added.ok) throw new Error(`fixture addSource failed: ${added.reason}`)
  const label = added.label
  for (const name of ['review-tools', 'deploy-kit', 'notes-sync', 'quiet-notes', 'docs-lint', 'sketchy']) {
    const installed = await core.install.installFromSource(label, name)
    if (!installed.ok) throw new Error(`fixture install ${name} failed: ${installed.reason}`)
  }
  for (const name of ['review-tools', 'deploy-kit', 'notes-sync', 'quiet-notes', 'sketchy']) {
    const approved = core.install.approve(`${name}@${label}`)
    if (!approved.ok) throw new Error(`fixture approve ${name} failed: ${approved.reason}`)
  }
  const blocked = core.blocklist.block(`sketchy@${label}`)
  if (!blocked.ok) throw new Error(`fixture block failed: ${blocked.error}`)
  const notesRecord = core.records.installedOrEmpty()[`notes-sync@${label}`]
  if (!notesRecord) throw new Error('fixture: notes-sync record missing')
  appendFileSync(join(notesRecord.path, 'mercury-extension.json'), '\n')
  writeExtension(join(SRC, 'review-tools'), REVIEW_13)
  writeFileSync(join(SRC, 'mercury-extensions.json'), catalogueJson('1.3.0'))

  const eightDays = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
  const oneDay = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const smallCatalogue = (name: string): string =>
    JSON.stringify({ name, extensions: [{ name: `${name}-tool`, version: '1.0.0', description: 'from the cache', git: 'https://git.example.org/x/y.git' }] })
  for (const [label2, record] of [
    ['ada-notes', { kind: 'git', where: 'https://git.example.org/ada/notes.git', ref: null, addedAt: eightDays, checkedAt: eightDays, commit: 'aaaaaaa', lastError: null }],
    ['ghost-tools', { kind: 'git', where: 'https://git.example.org/ghost/tools.git', ref: null, addedAt: oneDay, checkedAt: oneDay, commit: 'bbbbbbb', lastError: 'host unreachable' }],
    ['fresh-tools', { kind: 'archive', where: join(SCRATCH, 'fresh-tools.zip'), ref: null, addedAt: oneDay, checkedAt: null, commit: null, lastError: null }],
  ] as const) {
    const cache = core.paths.getSourceCacheDir(label2)
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'mercury-extensions.json'), smallCatalogue(label2))
    const current = core.records.sourcesOrEmpty()
    core.records.writeSources({ ...current, [label2]: record as never })
  }

  writeExtension(join(CWD, '.mercury', 'extensions', 'scratch-tools'), {
    name: 'scratch-tools',
    version: '0.1.0',
    description: 'the project folder extension',
  })
  writeFileSync(
    join(CWD, '.mercury', 'settings.json'),
    JSON.stringify({ extensions: { wanted: [{ name: 'wanted-tool', source: 'https://git.example.org/eve/wanted-tool.git' }] } }, null, 2),
  )

  seedFirstRun(TEMPLATE, [CWD])
  scenarios.writeSyntheticSession('short')
}

type Send = Record<string, unknown>
type Drive = {
  id: string
  cols: number
  rows: number
  theme?: 'dark'
  freshHome?: boolean
  project?: string
  prepare?: (home: string) => void
  sends: Send[]
  ready: string
  total?: number
  assert: (text: string, lines: string[]) => void
}

function g(needle: string, data: string, extra: Send = {}): Send {
  return { requireAwait: true, awaitText: needle, awaitSettleTicks: 2, data, ...extra }
}

const openBoard: Send[] = [
  { atTick: 140, awaitRaw: `${ESC}[?2004h`, minTick: 30, data: '/extensions' },
  { afterPrevTicks: 6, data: '\r' },
]

const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') {
  removeScratch(SCRATCH)
  console.log(`prove-extensions-surface: SKIPPED — the drives need the POSIX pty capture driver; this host has ${driver.kind === 'unavailable' ? `none (${driver.reason}; ${driver.remedy})` : driver.kind}`)
  process.exit(0)
}

function runDrive(drive: Drive): Promise<{ text: string; lines: string[]; status: number; tail: string }> {
  const home = join(SCRATCH, `home-${drive.id}`)
  const project = drive.project ?? CWD_FRESH
  if (drive.freshHome) {
    mkdirSync(home, { recursive: true })
    seedFirstRun(home, [project])
    const from = getProjectDir(CWD)
    const to = join(home, relative(TEMPLATE, getProjectDir(project)))
    mkdirSync(to, { recursive: true })
    for (const name of readdirSync(from)) {
      const body = readFileSync(join(from, name), 'utf8')
      writeFileSync(join(to, name), body.split(JSON.stringify(CWD).slice(1, -1)).join(JSON.stringify(project).slice(1, -1)))
    }
  } else {
    cpSync(TEMPLATE, home, { recursive: true })
  }
  drive.prepare?.(home)
  const cfgPath = join(SCRATCH, `cfg-${drive.id}.json`)
  const outPath = join(SCRATCH, `grid-${drive.id}.json`)
  const cfg = {
    argv: ['node', BIN, '--resume', scenarios.SID],
    cwd: drive.freshHome ? project : CWD,
    cols: drive.cols,
    rows: drive.rows,
    sends: drive.sends,
    readyText: drive.ready,
    readySettleTicks: 2,
    total: drive.total ?? 480,
    out: outPath,
  }
  writeFileSync(cfgPath, JSON.stringify(cfg))
  return new Promise(resolvePromise => {
    const child = spawn(driver.python, [join(REPO, 'scripts', 'ui', 'vshot.py'), cfgPath], {
      env: {
        ...process.env,
        MERCURY_CONFIG_DIR: home,
        MERCURY_LIVE_GLYPHS: '0',
        ...(drive.theme === 'dark' ? { MERCURY_THEME_PIN: 'dark' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let tail = ''
    child.stdout.on('data', d => (tail = (tail + String(d)).slice(-500)))
    child.stderr.on('data', d => (tail = (tail + String(d)).slice(-500)))
    child.on('close', status => {
      let text = ''
      let lines: string[] = []
      try {
        const grid = JSON.parse(readFileSync(outPath, 'utf8')) as { grid: Array<Array<{ c: string }>> }
        lines = grid.grid.map(row => row.map(cell => cell.c).join(''))
        text = lines.join('\n')
        if (CAPTURE_DIR) writeFileSync(join(CAPTURE_DIR, `${drive.id}.txt`), lines.map(l => l.replace(/\s+$/, '')).join('\n') + '\n')
      } catch {
      }
      resolvePromise({ text, lines, status: status ?? 1, tail })
    })
  })
}

async function runAll(all: Drive[], concurrency: number): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, all.length) }, async () => {
    while (next < all.length) {
      const drive = all[next]!
      next++
      const started = Date.now()
      const result = await runDrive(drive)
      const seconds = ((Date.now() - started) / 1000).toFixed(0)
      console.log(`\n── ${drive.id} (${drive.cols}x${drive.rows}${drive.theme ? ' · dark' : ''}) ${seconds}s`)
      if (result.status !== 0 || result.text === '') {
        check(`${drive.id}: capture ran`, false, result.tail.slice(-260).replace(/\n/g, ' ') + ' (the drive runs dist/mercury.mjs through scripts/ui/vshot.py: rebuild with bun run build.ts, then read the tail above)')
        continue
      }
      const ready = result.text.includes(drive.ready)
      check(`${drive.id}: reached its end state`, ready, ready ? '' : `missing needle: ${drive.ready} (the drive's sends never reached this screen; check the sends and the board in src/screen/extensions/ExtensionsBoard.tsx)`)
      if (ready) drive.assert(result.text, result.lines)
    }
  })
  await Promise.all(workers)
}

function has(id: string, text: string, needle: string): void {
  const flat = text.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
  const found = text.includes(needle) || flat.includes(needle)
  check(`${id}: paints '${needle.length > 64 ? needle.slice(0, 64) + '…' : needle}'`, found, found ? '' : 'the grid does not carry this text; change the word the /extensions screen paints in src/screen/extensions/ (ExtensionsBoard.tsx, ExtensionView.tsx, SourceView.tsx, ApprovalCardView.tsx, board/), or the needle here')
}
function hasNot(id: string, text: string, needle: string, why: string): void {
  const absent = !text.includes(needle)
  check(`${id}: never paints '${needle}' (${why})`, absent, absent ? '' : `the grid carries '${needle}' (${why}); stop painting it in src/screen/extensions/`)
}

const P_WORD = ['plug', 'in'].join('')
const M_WORD = ['market', 'place'].join('')

function noRetiredWords(id: string, text: string): void {
  const low = text.toLowerCase()
  const clean = !low.includes(P_WORD) && !low.includes(M_WORD)
  check(`${id}: no retired vocabulary on the grid`, clean, clean ? '' : 'a retired word is on the grid; rename it in the text under src/screen/extensions/ or src/integrations/extensions/')
}

function installedColumnsAligned(id: string, lines: string[]): void {
  const header = lines.find(l => l.includes('state') && l.includes('name') && l.includes('ver') && l.includes('from'))
  check(`${id}: the installed column header row paints`, header !== undefined, header !== undefined ? '' : 'no row carries state, name, ver and from; the installed columns are in src/screen/extensions/board/columns.tsx')
  if (!header) return
  const x = (word: string): number => header.indexOf(word)
  check(
    `${id}: columns sit at the spec widths (state→name 12 · name→ver 18 · ver→from 9)`,
    x('name') - x('state') === 12 && x('ver') - x('name') === 18 && x('from') - x('ver') === 9,
    `state@${x('state')} name@${x('name')} ver@${x('ver')} from@${x('from')}`,
    'change the column widths in src/screen/extensions/board/columns.tsx',
  )
  const stateX = x('state')
  const aligned = lines.filter(l => l.search(/[●◑✕◐○◇◉]/) === stateX)
  check(`${id}: eight state glyphs open the state column`, aligned.length >= 8, `${aligned.length} aligned rows`, 'every state glyph must open the state column (src/screen/extensions/board/columns.tsx, rowWords.ts)')
}

const drives: Drive[] = []

for (const [cols, rows] of [
  [120, 40],
  [100, 30],
] as const) {
  const sz = `${cols}x${rows}`

  drives.push({
    id: `fresh-installed-${sz}`,
    cols,
    rows,
    freshHome: true,
    sends: [...openBoard],
    ready: FRESH_INSTALLED,
    assert: text => {
      const id = `fresh-installed-${sz}`
      has(id, text, FRESH_INSTALLED)
      has(id, text, 'sources (0)')
      for (const name of BUNDLED_NAMES) has(id, text, name)
      for (const [name, version] of Object.entries(CRAFT_PINS)) has(id, text, `${name} ${version} mercury`)
      has(id, text, '○ off')
      has(id, text, 'mercury')
      has(id, text, '● on')
      hasNot(id, text, 'no extensions yet', 'bundled extensions are available without installing an app')
      has(id, text, 'a source')
      has(id, text, 'esc close')
      has(id, text, '↑↓ select')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `fresh-sources-${sz}`,
    cols,
    rows,
    freshHome: true,
    sends: [...openBoard, g(FRESH_INSTALLED, '\t')],
    ready: '○ no sources',
    assert: text => {
      const id = `fresh-sources-${sz}`
      has(id, text, '○ no sources')
      has(id, text, 'a adds a git URL, a folder or an archive')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `installed-seven-states-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('quiet-notes'))),
      g(INSTALLED, ' '),
    ],
    ready: 'turned off · r reloads',
    assert: (text, lines) => {
      const id = `installed-seven-states-${sz}`
      has(id, text, INSTALLED)
      has(id, text, 'sources (4)')
      has(id, text, '● on')
      has(id, text, '◑ partial')
      has(id, text, '↵ details')
      has(id, text, '✕ broken')
      hasNot(id, text, 'not on PATH', 'the reason lives behind the row, in its details')
      has(id, text, '◐ reload')
      has(id, text, 'turned off · r reloads')
      has(id, text, '○ off')
      has(id, text, 'not approved · i approves')
      has(id, text, '◇ found')
      has(id, text, cols >= 120 ? '.mercury/extensions · i i' : '.mercury/extensions · i installs')
      has(id, text, 'proposed · i fetches')
      has(id, text, '◉ blocked')
      has(id, text, 'b unblocks')
      has(id, text, '↑ 1.3.0 available')
      has(id, text, 'space on')
      has(id, text, 'x uninstall')
      has(id, text, 'r reload')
      installedColumnsAligned(id, lines)
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `reload-settles-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('quiet-notes'))),
      g(INSTALLED, ' '),
      g('turned off · r reloads', 'r'),
    ],
    ready: 'extensions: ',
    assert: text => {
      const id = `reload-settles-${sz}`
      hasNot(id, text, 'turned off · r reloads', 'the pending row settled')
      has(id, text, '○ off')
      check(`${id}: the reload counts line paints`, /extensions: \d+ on · \d+ partial · \d+ broken/.test(text), '', "the reload line must read 'extensions: N on · N partial · N broken'; it is built in src/integrations/extensions/reload.ts")
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `sources-four-states-${sz}`,
    cols,
    rows,
    sends: [...openBoard, g(INSTALLED, '\t')],
    ready: '↻ stale',
    assert: (text, lines) => {
      const id = `sources-four-states-${sz}`
      has(id, text, '● ok')
      has(id, text, '↻ stale')
      has(id, text, '✕ unreach')
      has(id, text, '○ unchecked')
      has(id, text, 'host unreachable')
      has(id, text, 'crew-tools')
      const header = lines.find(l => l.includes('source') && l.includes('kind') && l.includes('where'))
      check(`${id}: the sources column header paints`, header !== undefined, header !== undefined ? '' : 'no row carries source, kind and where; the sources columns are in src/screen/extensions/board/columns.tsx')
      has(id, text, 'a add')
      has(id, text, 'u refresh')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `source-view-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, '\t'),
      g('↻ stale', DOWN),
      g('↻ stale', '\r'),
      g('spare-tool', DOWN + DOWN + DOWN + DOWN + DOWN + DOWN),
    ],
    ready: 'spare-tool',
    assert: (text, lines) => {
      const id = `source-view-${sz}`
      has(id, text, '7 offered')
      has(id, text, 'review-tools')
      has(id, text, '1.3.0')
      has(id, text, 'a spare tool nobody installed yet')
      check(`${id}: the not-installed entry paints '—'`, lines.some(l => /—\s+spare-tool/.test(l)), '', 'a source entry that is not installed must show — in the version column; see src/screen/extensions/SourceView.tsx')
      has(id, text, 'esc back to sources')
      has(id, text, 'i install')
      hasNot(id, text, 'U update', 'the not-installed row has no update')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `extension-view-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('review-tools'))),
      g(INSTALLED, '\r'),
    ],
    ready: 'tool.after',
    assert: text => {
      const id = `extension-view-${sz}`
      has(id, text, 'review-tools 1.2.0')
      has(id, text, String(REVIEW_12.description))
      has(id, text, '● on')
      has(id, text, 'hooks')
      has(id, text, 'tool.after')
      has(id, text, '(30s)')
      has(id, text, 'node ✓')
      has(id, text, '↑ 1.3.0 available · U applies')
      has(id, text, 'esc back')
      has(id, text, 'space off')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `card-plain-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, '\t'),
      g('↻ stale', DOWN),
      g('↻ stale', '\r'),
      g('spare-tool', DOWN),
      g('spare-tool', DOWN),
      g('spare-tool', DOWN),
      g('spare-tool', DOWN),
      g('spare-tool', DOWN),
      g('spare-tool', DOWN),
      g('spare-tool', 'i'),
    ],
    ready: 'nothing above runs until you approve',
    total: 520,
    assert: text => {
      const id = `card-plain-${sz}`
      const parsed = core.manifest.parseManifestValue(SPARE)
      check(`${id}: the fixture manifest parses`, parsed.ok, '', 'parseManifestValue in src/integrations/extensions/manifest.ts refused the SPARE manifest at the top of this file')
      if (parsed.ok) {
        const expected = core.card.approvalCardLines({
          manifest: parsed.manifest,
          root: '/fixture-root',
          kind: 'install',
          from: { label: 'crew-tools', where: SRC },
          optionSet: () => false,
        })
        const gridFlat = text.replace(/\s+/g, ' ')
        for (const line of expected.slice(1)) {
          if (line === '') continue
          if (line.startsWith('from ')) continue
          const flat = line.replace(/\s+/g, ' ').trim()
          check(`${id}: card line verbatim · '${flat.slice(0, 52)}'`, gridFlat.includes(flat), '', 'the approval card on the grid must carry every line approvalCardLines returns (src/integrations/extensions/card.ts); see src/screen/extensions/ApprovalCardView.tsx')
        }
      }
      has(id, text, 'approve spare-tool 0.3.0')
      has(id, text, 'from')
      has(id, text, 'crew-tools')
      has(id, text, 'runs on your machine')
      has(id, text, 'reaches the model')
      has(id, text, 'needs')
      has(id, text, 'SPARE_TOKEN ✕ unset')
      has(id, text, '↵ approve')
      has(id, text, 'p approve for this project only')
      has(id, text, 'k keep installed, off')
      has(id, text, 'esc back')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `card-diff-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('review-tools'))),
      g('↑ 1.3.0 available', 'U'),
    ],
    ready: 'nothing above runs until you approve',
    total: 520,
    assert: text => {
      const id = `card-diff-${sz}`
      has(id, text, 'approve review-tools 1.2.0 → 1.3.0')
      has(id, text, 'changes')
      has(id, text, '+1 runs')
      has(id, text, '+ hook')
      has(id, text, 'turn.answer')
      has(id, text, '(60s)')
      has(id, text, '↵ approve')
      has(id, text, 'k keep 1.2.0 (removes the fetched 1.3.0)')
      has(id, text, 'esc back (same as k)')
      hasNot(id, text, 'p approve for this project only', 'an update carries the existing switch')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `uninstall-confirm-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('review-tools'))),
      g(INSTALLED, 'x'),
    ],
    ready: 'uninstall review-tools',
    assert: text => {
      const id = `uninstall-confirm-${sz}`
      has(id, text, 'uninstall review-tools 1.2.0 (crew-tools)')
      has(id, text, 'esc cancel')
      check(
        `${id}: offers ↵ (no data folder) or the y/k data pair`,
        text.includes('↵ uninstall') || (text.includes('y delete data') && text.includes('k keep data')),
        '',
        'the uninstall confirm painted neither pair; see src/screen/extensions/ExtensionsBoard.tsx',
      )
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `remove-source-confirm-${sz}`,
    cols,
    rows,
    sends: [...openBoard, g(INSTALLED, '\t'), g('↻ stale', DOWN), g('↻ stale', 'x')],
    ready: 'remove crew-tools?',
    assert: text => {
      const id = `remove-source-confirm-${sz}`
      has(id, text, 'remove crew-tools?')
      has(id, text, 'installed from it')
      has(id, text, '↵ remove the source only')
      has(id, text, 'y also uninstall them')
      has(id, text, 'esc cancel')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `fetch-confirm-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(6 + BUNDLED_NAMES.length)),
      g(INSTALLED, 'i'),
    ],
    ready: 'fetch wanted-tool',
    assert: text => {
      const id = `fetch-confirm-${sz}`
      has(id, text, 'fetch wanted-tool from https://git.example.org/eve/wanted-tool.git to inspect?')
      has(id, text, '↵ fetch')
      has(id, text, 'esc not now')
      noRetiredWords(id, text)
    },
  })

  drives.push({
    id: `esc-cascade-${sz}`,
    cols,
    rows,
    sends: [
      ...openBoard,
      g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('review-tools'))),
      g(INSTALLED, '\r'),
      g('tool.after', ESC),
      g(INSTALLED, ESC),
    ],
    ready: '❯',
    assert: text => {
      const id = `esc-cascade-${sz}`
      hasNot(id, text, INSTALLED, 'the board closed back to the Chat')
      check(`${id}: the composer is home`, text.includes('❯'), '', 'two esc presses on the extension view must close the /extensions board back to the chat composer; see src/screen/extensions/ExtensionsBoard.tsx')
    },
  })
}

const WIDE_KEPT = ['installed-seven-states-120x40', 'card-plain-120x40']
drives.splice(0, drives.length, ...drives.filter(drive => drive.cols !== 120 || WIDE_KEPT.includes(drive.id)))

for (const anchor of ['installed-seven-states', 'card-plain'] as const) {
  const base = drives.find(d => d.id === `${anchor}-120x40`)!
  drives.push({ ...base, id: `${anchor}-120x40-dark`, theme: 'dark' })
}

drives.push({
  id: 'rebind-single-120x40',
  cols: 120,
  rows: 40,
  prepare: home =>
    writeFileSync(
      join(home, 'keybindings.json'),
      JSON.stringify({ bindings: [{ context: 'Extensions', bindings: { t: 'extensions:toggle' } }] }),
    ),
  sends: [...openBoard, g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('quiet-notes'))), g(INSTALLED, 't')],
  ready: 'turned off · r reloads',
  assert: text => {
    const id = 'rebind-single-120x40'
    has(id, text, '◐ reload')
    has(id, text, 'turned off · r reloads')
    has(id, text, 't on')
  },
})

drives.push({
  id: 'rebind-chord-declined-120x40',
  cols: 120,
  rows: 40,
  prepare: home =>
    writeFileSync(
      join(home, 'keybindings.json'),
      JSON.stringify({ bindings: [{ context: 'Extensions', bindings: { 'ctrl+x t': 'extensions:toggle' } }] }),
    ),
  sends: [
    ...openBoard,
    g(INSTALLED, DOWN.repeat(ON_NAMES.indexOf('quiet-notes'))),
    g(INSTALLED, ' '),
  ],
  ready: 'single keys',
  assert: text => {
    const id = 'rebind-chord-declined-120x40'
    has(id, text, "extensions:toggle is bound to 'ctrl+x t'")
    has(id, text, 'single keys')
    has(id, text, 'keybindings.json')
    hasNot(id, text, '◐ reload', 'the declined action never fires on its default')
    hasNot(id, text, 'space off', 'a declined action is never advertised')
  },
})

const PARAPHRASE_ABOUT = bundledMetadata.paraphrase!.manifest.description

function paneBox(lines: string[]): { top: number; rows: string[] } {
  const top = lines.findIndex(line => line.indexOf('╭') > 0)
  if (top < 0) return { top: -1, rows: [] }
  const left = lines[top]!.indexOf('╭')
  const right = lines[top]!.indexOf('╮', left)
  const rows: string[] = []
  for (const line of lines.slice(top + 1)) {
    if (line[left] === '╰') break
    rows.push(line.slice(left + 1, right))
  }
  return { top, rows }
}

function paneUnderList(lines: string[]): string {
  return paneBox(lines).rows.join(' ').replace(/\s+/g, ' ')
}

function aboutHangs(rows: string[]): boolean {
  const at = rows.findIndex(row => /^\s*about\s/.test(row))
  if (at < 0) return false
  const column = rows[at]!.indexOf(PARAPHRASE_ABOUT.split(' ')[0]!)
  const later = rows.slice(at + 1).filter(row => row.trim() !== '' && PARAPHRASE_ABOUT.includes(row.trim()))
  return column > 0 && later.length > 0 && later.every(row => row.search(/\S/) === column)
}

for (const [cols, rows] of [
  [80, 30],
  [100, 30],
  [120, 40],
] as const) {
  const id = `paraphrase-pane-${cols}x${rows}`
  drives.push({
    id,
    cols,
    rows,
    freshHome: true,
    sends: [...openBoard, g(FRESH_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length - 1))],
    ready: '▸ ○ off       paraphrase',
    assert: (_text, lines) => {
      const box = paneBox(lines)
      const pane = paneUnderList(lines).trim()
      const fix = 'ExtensionSidePane in src/screen/extensions/board/SidePanes.tsx prints the description whole under its key, and NavigablePanes in src/screen/widgets/NavigablePanes.tsx gives the pane under the list the frame\'s spare rows before any row of the list (sideInfoLack)'
      check(`${id}: the side pane holds paraphrase's manifest description word for word`, pane.includes(PARAPHRASE_ABOUT), pane, fix)
      check(`${id}: and every line from its title to its switch line`, pane.startsWith('paraphrase 1.0.0 ') && pane.endsWith(' switch off'), pane, fix)
      check(`${id}: the description's later lines start under its first line's text`, aboutHangs(box.rows), box.rows.join(' | '), fix)
      if (cols < 120) {
        const listPart = lines.slice(0, box.top)
        check(`${id}: the list above the pane keeps every row in view`, BUNDLED_NAMES.every(name => listPart.some(line => line.includes(name))) && !listPart.some(line => line.includes('↑')), listPart.join(' | '), fix)
      }
    },
  })
}

const FILMCRAFT_ABOUT = bundledMetadata.filmcraft!.manifest.description
const flatGrid = (text: string): string => text.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ')
const NOTE_FIX = "toggleRow in src/screen/extensions/board/actions.ts sets the board's note to the extension's description when the switch turns on, and src/screen/extensions/board/slot.tsx wraps the note's rows"

drives.push({
  id: 'paraphrase-switched-on-80x24',
  cols: 80,
  rows: 24,
  freshHome: true,
  sends: [...openBoard, g(FRESH_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length - 1)), g('▸ ○ off       paraphrase', ' ')],
  ready: '◐ reload',
  assert: text => {
    const id = 'paraphrase-switched-on-80x24'
    check(`${id}: switched on from its row where no pane shows, the board holds paraphrase's manifest description word for word`, flatGrid(text).includes(PARAPHRASE_ABOUT), flatGrid(text), NOTE_FIX)
  },
})

drives.push({
  id: 'paraphrase-switched-on-80x30',
  cols: 80,
  rows: 30,
  freshHome: true,
  sends: [...openBoard, g(FRESH_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length - 1)), g('▸ ○ off       paraphrase', ' ')],
  ready: '◐ reload',
  assert: (text, lines) => {
    const id = 'paraphrase-switched-on-80x30'
    const pane = paneUnderList(lines).trim()
    check(`${id}: switched on, the pane under the list still holds every line from its title to its switch line`, pane.startsWith('paraphrase 1.0.0 ') && /\sswitch\s/.test(` ${pane} `) && pane.includes(PARAPHRASE_ABOUT), pane, NOTE_FIX)
    check(`${id}: and the board's note holds the description too`, flatGrid(text).split(PARAPHRASE_ABOUT).length > 2, flatGrid(text), NOTE_FIX)
  },
})

drives.push({
  id: 'filmcraft-switched-off-80x24',
  cols: 80,
  rows: 24,
  freshHome: true,
  sends: [...openBoard, g(FRESH_INSTALLED, ' ')],
  ready: '◐ reload',
  assert: text => {
    const id = 'filmcraft-switched-off-80x24'
    check(`${id}: a switch turned off sets no description on the board`, !flatGrid(text).includes(FILMCRAFT_ABOUT), flatGrid(text), NOTE_FIX)
  },
})

const NOTE_ROOM_FIX = 'the note in src/screen/extensions/board/slot.tsx takes from the list only the rows beyond the two the frame always keeps spare; NavigablePanes reserves composerSlot.rows'
const frameWhole = (lines: string[]): boolean => (lines[1] ?? '').startsWith('╭') && (lines.filter(line => line.trim() !== '').at(-1) ?? '').startsWith('╰')

drives.push({
  id: 'nothing-to-reload-80x24',
  cols: 80,
  rows: 24,
  freshHome: true,
  sends: [...openBoard, g(FRESH_INSTALLED, 'r')],
  ready: 'nothing to reload',
  assert: (text, lines) => {
    const id = 'nothing-to-reload-80x24'
    check(`${id}: the error note is whole`, flatGrid(text).includes('nothing to reload — the records match the running session'), flatGrid(text), NOTE_ROOM_FIX)
    check(`${id}: the list keeps every row it showed`, BUNDLED_NAMES.every(name => text.includes(name)), BUNDLED_NAMES.filter(name => !text.includes(name)).join(', '), NOTE_ROOM_FIX)
    check(`${id}: and the frame stays whole on the screen`, frameWhole(lines), `${lines[1] ?? ''} | ${lines.at(-1) ?? ''}`, NOTE_ROOM_FIX)
  },
})

drives.push({
  id: 'paraphrase-switched-on-long-list-80x24',
  cols: 80,
  rows: 24,
  sends: [...openBoard, g(INSTALLED, DOWN.repeat(9)), g('▸ ○ off       paraphrase', ' ')],
  ready: '◐ reload',
  assert: (text, lines) => {
    const id = 'paraphrase-switched-on-long-list-80x24'
    check(`${id}: over a list longer than the board, the note holds the description whole`, flatGrid(text).includes(PARAPHRASE_ABOUT), flatGrid(text), NOTE_ROOM_FIX)
    check(`${id}: and the footer and the whole frame stay on the screen`, frameWhole(lines) && text.includes('esc close'), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, NOTE_ROOM_FIX)
    check(`${id}: and the selected row stays in view`, lines.some(line => /▸ ◐ reload\s+paraphrase/.test(line)), '', NOTE_ROOM_FIX)
  },
})

const SOURCE_NOTE_FIX = 'ExtensionsBoard.tsx tells slotParts in src/screen/extensions/board/slot.tsx that the source view keeps one row spare, where an entry opened under a full list leaves one, so the note reserves every row beyond it'
const NOTE_CUT_FIX = "slotParts in src/screen/extensions/board/slot.tsx ends the third row of a note longer than three rows with '…'"
const NOTE_WIDTH_FIX = 'slotParts in src/screen/extensions/board/slot.tsx measures a note row with stringWidth (src/screen/renderer/stringWidth.ts), not its length'
const CARD_NOTE_FIX = "the card's onToggle in src/screen/extensions/ExtensionsBoard.tsx calls toggleRow (src/screen/extensions/board/actions.ts) without the description note, since the card shows the description itself"
const declinedChord = (home: string): void =>
  writeFileSync(join(home, 'keybindings.json'), JSON.stringify({ bindings: [{ context: 'Extensions', bindings: { 'ctrl+x t': 'extensions:toggle' } }] }))
const openBoardWith = (args: string): Send[] => [
  { atTick: 140, requireAwait: true, awaitRaw: `${ESC}[?2004h`, minTick: 30, data: `/extensions ${args}` },
  { requireAwait: true, awaitText: `/extensions ${args}`.slice(0, 16).replace(/[^\x20-\x7e].*$/, ''), awaitSettleTicks: 2, data: '\r' },
]
const noteRowsOf = (lines: string[]): string[] => lines.map(line => line.replace(/│/g, ' ').trim())
const OPENED_ROW_FIX = 'NavigablePanes in src/screen/widgets/NavigablePanes.tsx scrolls the opened row into view when an entry opens or closes, and when the opened entry grows or shrinks'
const NAME_LINE_FIX = "SourceView in src/screen/extensions/SourceView.tsx gives the opened entry's detail no name line of its own, as the detail's title already names it"
const FREE_ROWS_FIX = 'NavigablePanes in src/screen/widgets/NavigablePanes.tsx gives the side pane the spare rows a note leaves before any row of the list (composerSlot.paints, from slotParts in src/screen/extensions/board/slot.tsx)'
const LONG_NAME = 'delta-deploy'
const LONG_ABOUT = 'Deploy runbooks for the platform crew: each step names the service, the region and the way back, and a deploy stops at its first failed check so nothing half done is left behind.'
const LONG_INSTALLED = `installed (${BUNDLED_NAMES.length + 1})`
writeExtension(join(CWD_LONG, '.mercury', 'extensions', LONG_NAME), { name: LONG_NAME, version: '1.0.4', description: LONG_ABOUT })

for (const [cols, rows] of [
  [80, 24],
  [100, 30],
  [120, 40],
] as const) {
  const id = `source-note-opened-entry-${cols}x${rows}`
  drives.push({
    id,
    cols,
    rows,
    prepare: declinedChord,
    sends: [...openBoardWith('crew-tools'), g('spare-tool', '\r')],
    ready: '←/esc back',
    assert: (text, lines) => {
      check(`${id}: the declined key's note stays on the source view`, flatGrid(text).includes("extensions:toggle is bound to 'ctrl+x t'"), flatGrid(text), SOURCE_NOTE_FIX)
      check(`${id}: with an entry opened under the note, the whole frame and its footer stay on the screen`, frameWhole(lines) && text.includes('←/esc back'), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, SOURCE_NOTE_FIX)
      if (cols === 80) check(`${id}: the note cut at three rows ends with '…'`, noteRowsOf(lines).some(row => row.startsWith('rebind it in keybindings.json under') && row.endsWith('…')), noteRowsOf(lines).filter(row => row !== '').join(' | '), NOTE_CUT_FIX)
      check(`${id}: the opened entry's row stays in view with its cursor`, lines.some(line => /▸ .*review-tools/.test(line)), lines.join(' | '), OPENED_ROW_FIX)
      check(`${id}: the opened entry's name line shows once`, text.split('review-tools 1.3.0').length - 1 === 1, `${text.split('review-tools 1.3.0').length - 1} times`, NAME_LINE_FIX)
    },
  })
}

drives.push({
  id: 'source-note-opened-last-entry-80x24',
  cols: 80,
  rows: 24,
  prepare: declinedChord,
  sends: [...openBoardWith('crew-tools'), g('spare-tool', DOWN.repeat(6)), g('▸ —', '\r')],
  ready: '←/esc back',
  assert: (text, lines) => {
    const id = 'source-note-opened-last-entry-80x24'
    check(`${id}: the last entry, opened, stays in view with its cursor`, lines.some(line => /▸ —\s+spare-tool/.test(line)), lines.join(' | '), OPENED_ROW_FIX)
    check(`${id}: and the whole frame stays on the screen`, frameWhole(lines) && text.includes('←/esc back'), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, OPENED_ROW_FIX)
    check(`${id}: and its name line shows once`, text.split('spare-tool 0.3.0').length - 1 === 1, `${text.split('spare-tool 0.3.0').length - 1} times`, NAME_LINE_FIX)
  },
})

for (const [cols, rows] of [
  [80, 24],
  [100, 30],
] as const) {
  const id = `long-about-one-row-note-${cols}x${rows}`
  drives.push({
    id,
    cols,
    rows,
    freshHome: true,
    project: CWD_LONG,
    sends: [...openBoard, g(LONG_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length)), g('▸ ◇ found', 'r')],
    ready: 'nothing to reload',
    assert: (_text, lines) => {
      const box = paneBox(lines)
      const listPart = box.top < 0 ? lines : lines.slice(0, box.top)
      const listRows = listPart.filter(line => [...BUNDLED_NAMES, LONG_NAME].some(name => line.includes(name)))
      check(`${id}: with a one-row note, the list keeps every row while rows stand free`, [...BUNDLED_NAMES, LONG_NAME].every(name => listRows.some(line => line.includes(name))) && !listRows.some(line => /[↑↓]/.test(line)), listPart.join(' | '), FREE_ROWS_FIX)
      if (box.top >= 0) check(`${id}: and the side pane still holds the long description`, paneUnderList(lines).includes(LONG_ABOUT), paneUnderList(lines), FREE_ROWS_FIX)
      check(`${id}: and the whole frame stays on the screen`, frameWhole(lines), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, FREE_ROWS_FIX)
    },
  })
}

drives.push({
  id: 'paraphrase-switched-on-64x24',
  cols: 64,
  rows: 24,
  freshHome: true,
  sends: [...openBoard, g(FRESH_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length - 1)), g('▸ ○ off       paraphrase', ' ')],
  ready: '◐ reload',
  assert: (_text, lines) => {
    const id = 'paraphrase-switched-on-64x24'
    const noteRows = noteRowsOf(lines)
    check(`${id}: a description longer than the note's three rows ends its third row with '…'`, noteRows.some(row => row.endsWith('…') && PARAPHRASE_ABOUT.includes(row.slice(0, -1))), noteRows.filter(row => row !== '').join(' | '), NOTE_CUT_FIX)
    check(`${id}: and the whole frame stays on the screen`, frameWhole(lines), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, NOTE_CUT_FIX)
  },
})

const WIDE_NAME = '拡張機能'.repeat(8)

for (const [cols, rows] of [
  [80, 24],
  [100, 30],
  [120, 40],
] as const) {
  const id = `wide-name-note-${cols}x${rows}`
  drives.push({
    id,
    cols,
    rows,
    freshHome: true,
    sends: openBoardWith(WIDE_NAME),
    ready: 'no extension or source named',
    assert: (text, lines) => {
      check(`${id}: a note in wide characters keeps every character, wrapped by its width`, flatGrid(text).replace(/ /g, '').includes(WIDE_NAME), flatGrid(text), NOTE_WIDTH_FIX)
      check(`${id}: and the whole frame stays on the screen`, frameWhole(lines), `${lines[1] ?? ''} | ${lines.slice(-3).join(' | ')}`, NOTE_WIDTH_FIX)
    },
  })
}

for (const [cols, rows] of [
  [80, 24],
  [100, 30],
] as const) {
  const id = `paraphrase-on-from-its-card-${cols}x${rows}`
  drives.push({
    id,
    cols,
    rows,
    freshHome: true,
    sends: [
      ...openBoard,
      g(FRESH_INSTALLED, DOWN.repeat(BUNDLED_NAMES.length - 1)),
      g('▸ ○ off       paraphrase', '\r'),
      g('bundled with Mercury', ' '),
      g('space off', ESC),
    ],
    ready: '▸ ◐ reload    paraphrase',
    assert: (text, lines) => {
      const copies = flatGrid(text).split(PARAPHRASE_ABOUT).length - 1
      const inPane = paneUnderList(lines).includes(PARAPHRASE_ABOUT)
      check(
        `${id}: switched on from its card and back on the board, the board holds the description only where its pane shows it`,
        cols < 100 ? copies === 0 : copies === 1 && inPane,
        `${copies} cop${copies === 1 ? 'y' : 'ies'}, pane ${inPane ? 'holds it' : 'does not'}: ${flatGrid(text)}`,
        CARD_NOTE_FIX,
      )
    },
  })
}

console.log('============================================================')
console.log(' the /extensions surface — render-verified (prover 8)')
console.log('============================================================')
console.log(`scratch: ${SCRATCH}`)

await seedTemplate()

{
  const roster = await import('../../src/integrations/extensions/roster.ts')
  const { entries } = roster.computeRoster({ cwd: CWD })
  const states = new Set(entries.map(e => roster.trustStateOf(e)))
  check(
    'seed: the template roster carries on · off · found · blocked',
    states.has('on') && states.has('off') && states.has('found') && states.has('blocked'),
    [...states].join(','),
    'computeRoster and trustStateOf in src/integrations/extensions/roster.ts must yield these four states for the seeded fixtures',
  )
  check('seed: seven fixture entries plus shipped bundles (the proposal joins in the drives)', entries.length === 7 + BUNDLED_NAMES.length, String(entries.length), 'computeRoster in src/integrations/extensions/roster.ts must list the seven fixture entries plus the bundled ones')
}

const only = process.env.MERCURY_EXTUI_ONLY ?? ''
const selected = only ? drives.filter(d => d.id.includes(only)) : drives
if (only) console.log(`\n(partial matrix: ${selected.length}/${drives.length} drives match '${only}' — NOT a proof)`)
await runAll(selected, 3)

console.log('\n── the keybinding context (05 §2.3)')
{
  const { KEYBINDING_CONTEXTS } = await import('../../src/screen/keys/schema.ts')
  const { DEFAULT_BINDINGS } = await import('../../src/screen/keys/defaultBindings.ts')
  check('the Extensions context is declared', (KEYBINDING_CONTEXTS as readonly string[]).includes('Extensions'), '', "add 'Extensions' to KEYBINDING_CONTEXTS in src/screen/keys/schema.ts")
  const block = (DEFAULT_BINDINGS as Array<{ context: string; bindings: Record<string, string> }>).find(b => b.context === 'Extensions')
  check('the Extensions default block exists', block !== undefined, '', "add a context 'Extensions' block to DEFAULT_BINDINGS in src/screen/keys/defaultBindings.ts")
  if (block) {
    const wanted: Record<string, string> = {
      space: 'extensions:toggle',
      i: 'extensions:install',
      U: 'extensions:update',
      x: 'extensions:remove',
      b: 'extensions:block',
      o: 'extensions:options',
      a: 'extensions:add-source',
      u: 'extensions:refresh',
      r: 'extensions:reload',
      f: 'extensions:filter',
      P: 'extensions:previous',
    }
    for (const [chord, action] of Object.entries(wanted)) {
      check(`default '${chord}' → ${action}`, block.bindings[chord] === action, '', `bind '${chord}' to ${action} in the Extensions block of src/screen/keys/defaultBindings.ts`)
    }
    const { resolveExtensionsBindings } = await import('../../src/screen/extensions/bindings.ts')
    const resolved = resolveExtensionsBindings()
    for (const [chord, action] of Object.entries(wanted)) {
      const expected = chord === 'space' ? ' ' : chord
      check(`the resolver's default for ${action} is '${chord}'`, resolved.chars.get(action) === expected, '', `resolveExtensionsBindings in src/screen/extensions/bindings.ts resolved ${action} to '${String(resolved.chars.get(action))}'`)
    }

    const { resolveExtensionsBindings: resolveKb } = await import('../../src/screen/extensions/bindings.ts')
    const kbFile = join(TEMPLATE, 'keybindings.json')
    const withBindings = (bindings: Record<string, string | null>): ReturnType<typeof resolveKb> => {
      writeFileSync(kbFile, JSON.stringify({ bindings: [{ context: 'Extensions', bindings }] }))
      try {
        return resolveKb()
      } finally {
        rmSync(kbFile, { force: true })
      }
    }
    const upper = withBindings({ U: 'extensions:update' })
    check("a stored bare 'U' arms update on 'U' (case kept)", upper.chars.get('extensions:update') === 'U', '', 'resolveExtensionsBindings in src/screen/extensions/bindings.ts must keep the case of a stored bare U')
    check(
      "a stored bare 'U' leaves refresh on 'u' — no collision, nothing declined",
      upper.chars.get('extensions:refresh') === 'u' && upper.declined.length === 0,
      upper.declined.join(' | '),
    )
    const shifted = withBindings({ 'shift+u': 'extensions:update' })
    check("'shift+u' spells the same 'U'", shifted.chars.get('extensions:update') === 'U' && shifted.declined.length === 0, '', 'resolveExtensionsBindings in src/screen/extensions/bindings.ts must read shift+u as U; declined: ' + shifted.declined.join(' | '))
    const lower = withBindings({ u: 'extensions:update' })
    check(
      "a stored bare 'u' displaces refresh loudly",
      lower.chars.get('extensions:update') === 'u' && !lower.chars.has('extensions:refresh') && lower.declined.some(l => l.startsWith('extensions:refresh lost')),
      lower.declined.join(' | '),
    )
    const unbound = withBindings({ u: null })
    check(
      "an unbind of 'u' takes refresh alone (update keeps 'U')",
      !unbound.chars.has('extensions:refresh') && unbound.chars.get('extensions:update') === 'U' && unbound.declined.length === 1,
      unbound.declined.join(' | '),
    )
  }
}


removeScratch(SCRATCH)
console.log(`\n${failures === 0 ? '✅ EXTENSIONS SURFACE — GREEN' : `❌ ${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
