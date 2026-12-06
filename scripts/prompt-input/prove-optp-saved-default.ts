#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const ROOT = join(import.meta.dir, '..', '..')
process.chdir(ROOT)
const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const DIST = resolve(argument('--dist') ?? join(ROOT, 'dist', 'mercury.mjs'))

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail.slice(0, 300)}` : ''}${!cond && hint ? ` — to fix: ${hint}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

const SAVED = 'saved as your default'
const READY_ROW = /ready · .+? · (max|xhigh|high|medium|low)\b/
const EFFORT_ROW = /effort: ([a-z]+) · \/effort to change/

section('§1 by construction — the picker pick and /model share the one owner of the saved default')
{
}

section('§1b by construction — the notice names the word the status chip names')
{
  const modulePath = join(ROOT, 'src', 'screen', 'composer', 'composerEffortNotice.ts')
  check('the composer owns an effort-notice module beside the chip label', existsSync(modulePath), modulePath, 'restore src/screen/composer/composerEffortNotice.ts')
  if (existsSync(modulePath)) {
    const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
    enableConfigs()
    const { composerEffortLabel, composerEffortNotice } = await import('../../src/screen/composer/composerEffortNotice.ts')
    const model = 'claude-opus-5-5'
    const table: Array<[string, Parameters<typeof composerEffortNotice>[0]]> = [
      ['a seat word with the screen state reset (the picker pick)', { model, seatEffort: 'max', sentEffort: undefined, effortValue: undefined, bornEffort: null }],
      ['a seat word beside a screen word', { model, seatEffort: 'max', sentEffort: undefined, effortValue: 'high', bornEffort: null }],
      ['the sent word over the seat word', { model, seatEffort: 'max', sentEffort: 'high', effortValue: undefined, bornEffort: null }],
      ['a born word with no seat', { model, seatEffort: null, sentEffort: undefined, effortValue: undefined, bornEffort: 'max' }],
      ['no seat, the screen word', { model, seatEffort: null, sentEffort: undefined, effortValue: 'low', bornEffort: null }],
      ['no seat, no word (the model default)', { model, seatEffort: null, sentEffort: undefined, effortValue: undefined, bornEffort: null }],
    ]
    for (const [label, facts] of table) {
      const chip = composerEffortLabel(facts)
      const notice = composerEffortNotice(facts)
      const word = notice === undefined ? undefined : EFFORT_ROW.exec(notice)?.[1]
      check(`${label}: the notice carries the chip's word (${chip})`, chip !== undefined && word === chip, `notice ${JSON.stringify(notice)} chip ${JSON.stringify(chip)}`, 'composerEffortNotice and composerEffortLabel in src/screen/composer/composerEffortNotice.ts must name the same effort word')
    }
    check('a model without an effort axis has no notice', composerEffortNotice({ model: 'claude-haiku-4-5-20251001', seatEffort: 'max', sentEffort: undefined, effortValue: 'max', bornEffort: null }) === undefined, '', 'composerEffortNotice in src/screen/composer/composerEffortNotice.ts must return undefined for a model without an effort axis')
  }
}

section('§2 pty — opt+p, ↓, ↵: the choice is the saved default, the receipt says so, and no notice names another effort')
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') {
  console.log(`  [SKIP] the pty leg needs the posix capture driver (${driver.kind})`)
} else if (!existsSync(DIST)) {
  console.log(`  [SKIP] ${DIST} missing — the pty leg needs a build`)
} else {
  const vendoredNode = vendoredNodeIn(join(ROOT, 'dist'))
  const nodeBin = existsSync(vendoredNode) ? vendoredNode : (Bun.which('node') ?? 'node')
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'optp-saved-default-')))
  const shimDir = join(scratch, 'bin')
  mkdirSync(shimDir, { recursive: true })
  for (const exe of ['git', 'ssh']) {
    const shim = join(shimDir, exe)
    writeFileSync(shim, '#!/bin/sh\nexit 128\n')
    chmodSync(shim, 0o755)
  }
  const project = join(scratch, 'proj')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'README.md'), '# fixture project\n')
  const home = join(scratch, 'home-optp')
  seedFirstRun(home, [project])
  const settingsPath = join(home, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ engine: { effort: 'max' } }))

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
    HOME: join(scratch, 'home'),
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_OPERATOR: 'sam',
    USER: 'sam',
    TERM: 'xterm-256color',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_UPDATE_NOTICE: '0',
    ANTHROPIC_API_KEY: 'fixture-key-000',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    BROWSER: '/usr/bin/true',
  }
  for (const key of [
    'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'HF_TOKEN',
    'ZAI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'MERCURY_CONCOURSE', 'MERCURY_CONCOURSE_FIXTURE', 'NODE_ENV', 'CI',
    'VSHOT_ACTIVE', 'MERCURY_CRITTER', 'MERCURY_MODEL', 'MERCURY_EFFORT_LEVEL',
  ]) {
    delete env[key]
  }
  mkdirSync(env.HOME!, { recursive: true })

  type Cell = { c: string }
  type Mark = { label: string; grid: Cell[][] }
  const ESC = '\x1b'
  const PROMPT = 'Type a prompt'
  const PICKER = 'Applies to this and future sessions'
  const on = (needle: string, data: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    atTick: 199,
    awaitText: needle,
    minTick: 1,
    requireAwait: true,
    data,
    ...extra,
  })
  const sends: Record<string, unknown>[] = [
    { atTick: 80, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, requireAwait: true, data: '\r' },
    on(PROMPT, '', { awaitPattern: READY_ROW.source, awaitSettleTicks: 3, mark: 'idle' }),
    on(PROMPT, `${ESC}p`, { awaitSettleTicks: 1 }),
    on(PICKER, `${ESC}[B`, { awaitSettleTicks: 1 }),
    on(PICKER, '', { awaitSettleTicks: 1, mark: 'picker' }),
    on(PICKER, '\r', { awaitSettleTicks: 1 }),
    on(PROMPT, '', { awaitSettleTicks: 3, mark: 'picked' }),
    on('Set model to', '', { awaitSettleTicks: 2, mark: 'switched' }),
    on(PROMPT, '', { awaitSettleTicks: 8, mark: 'picked-later' }),
    on(PROMPT, '', { awaitSettleTicks: 8, mark: 'picked-latest' }),
  ]
  const gridPath = join(scratch, 'optp.json')
  const cfgPath = join(scratch, 'optp-cfg.json')
  writeFileSync(
    cfgPath,
    JSON.stringify({
      argv: [nodeBin, DIST, '--chat'],
      cwd: project,
      sends,
      total: 220,
      readyText: [PROMPT],
      cols: 120,
      rows: 40,
      out: gridPath,
      title: 'optp-saved-default',
    }),
  )
  const res = spawnSync(driver.python, [captureEngineEntry(driver, ROOT), cfgPath], {
    env,
    cwd: project,
    encoding: 'utf8',
    timeout: vshotBudgetMs(150_000),
  })
  check('the capture ran', res.status === 0 && existsSync(gridPath), `status ${res.status}: ${(res.stderr ?? '').slice(-400)}`, 'run bun run build.ts so dist/mercury.mjs exists, then read the stderr above for why the pty capture driver failed')
  if (res.status === 0 && existsSync(gridPath)) {
    const payload = JSON.parse(readFileSync(gridPath, 'utf8')) as { marks?: Mark[] }
    const marks = new Map((payload.marks ?? []).map(m => [m.label, m]))
    const rows = (grid: Cell[][]): string[] => grid.map(row => row.map(c => c.c || ' ').join('').trimEnd())
    const idle = marks.get('idle')
    const picker = marks.get('picker')
    const switched = marks.get('switched')
    check('the hosted chat is admitted before the picker opens', idle !== undefined && rows(idle.grid).some(r => READY_ROW.test(r)), idle ? rows(idle.grid).filter(r => r.includes('ready')).join(' | ') : 'no mark', 'the chat never showed its ready row (ready · model · effort) before opt+p was sent; check the boot and chat start-up path in the built dist/mercury.mjs')
    const pickedRow = picker === undefined ? undefined : rows(picker.grid).find(r => /❯\s+(?:\d+\.\s+)?claude-/.test(r))
    const pickedId = pickedRow === undefined ? undefined : /❯\s+(?:\d+\.\s+)?(\S+)/.exec(pickedRow)?.[1]
    check('the picker opened on opt+p and ↓ moved the cursor to a model row', pickedId !== undefined && pickedId.startsWith('claude-'), pickedRow ?? 'no ❯ row', 'opt+p should open the model picker (src/screen/model-picker/ModelPicker.tsx, opened through modelDoorsSurfaceOf in src/screen/composer/composerModelDoorsParts.tsx) and the down key should land on a claude- row')
    const receipts = switched === undefined ? [] : rows(switched.grid).filter(r => r.includes('Set model to'))
    check('the receipt names the pick as the saved default, as /model does (the transcript ack row beside it carries the plain words)', receipts.some(r => r.includes(SAVED)), receipts.join(' | ') || 'no receipt', 'the Set model to notice is built in applyModelSelectionOf in src/screen/composer/composerModelDoorsParts.tsx and takes its saved wording from persistModelChoice in src/commands/model/persistModelChoice.ts; make the opt+p pick call it with persist true')
    const settings = existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as { engine?: { model?: string; effort?: string } }) : {}
    check('the settings carry the pick as the default model', pickedId !== undefined && settings.engine?.model === pickedId, `settings ${JSON.stringify(settings)} picked ${JSON.stringify(pickedId)}`, 'the opt+p pick must write engine.model through persistModelChoice in src/commands/model/persistModelChoice.ts, as /model does')
    check('the saved effort is untouched by a model pick', settings.engine?.effort === 'max', JSON.stringify(settings), 'a model pick must change engine.model only; persistModelChoice in src/commands/model/persistModelChoice.ts should not write engine.effort')
    const statusWord = (grid: Cell[][]): string | undefined => {
      for (const row of rows(grid)) {
        const hit = READY_ROW.exec(row)
        if (hit) return hit[1]
      }
      return undefined
    }
    const noticeWord = (grid: Cell[][]): string | undefined => {
      for (const row of rows(grid)) {
        const hit = EFFORT_ROW.exec(row)
        if (hit) return hit[1]
      }
      return undefined
    }
    const after = ['picked', 'switched', 'picked-later', 'picked-latest'].map(label => marks.get(label)).filter((m): m is Mark => m !== undefined)
    check('the hosted chat booted with an empty composer', idle !== undefined && rows(idle.grid).some(r => r.includes(PROMPT)), idle ? rows(idle.grid).filter(r => r.includes('❯')).join(' | ') : 'no mark', 'the chat did not boot to an empty composer; check the rebuilt dist/mercury.mjs --chat')
    check('the session has landed at max before the picker opens', idle !== undefined && statusWord(idle.grid) === 'max', idle ? rows(idle.grid).filter(r => READY_ROW.test(r)).join(' | ') : 'no mark', 'the settings.json engine.effort max did not reach the status row; check the status chip label in src/screen/composer/composerEffortNotice.ts')
    check('the four readings after the pick were taken', after.length === 4, after.map(m => m.label).join(','), 'a mark was not captured; the sends script of this test timed out waiting for the picker or the model switch')
    const status = after.map(m => statusWord(m.grid))
    check('the status row carries the seat word max after the pick', status.every(w => w === 'max'), after.map(m => rows(m.grid).filter(r => r.includes('ready ·')).join(' | ')).join(' || '), 'the picker pick moved the status chip off max; check composerEffortLabel in src/screen/composer/composerEffortNotice.ts')
    const seen = after.map(m => ({ label: m.label, word: noticeWord(m.grid), status: statusWord(m.grid) }))
    check(
      'no effort notice after the pick names a word the status row does not show',
      seen.every(s => s.word === undefined || s.word === s.status),
      seen.map(s => `${s.label}: notice ${JSON.stringify(s.word)} status ${JSON.stringify(s.status)}`).join(' · '),
      'composerEffortNotice in src/screen/composer/composerEffortNotice.ts must name the word composerEffortLabel shows',
    )
    check('the switch itself was announced', switched !== undefined && rows(switched.grid).some(r => r.includes('Set model to')), switched ? rows(switched.grid).filter(r => r.includes('model')).join(' | ') : 'no mark', 'the Set model to line never appeared after the pick; the model switch announcement is missing')
    writeFileSync(join(scratch, 'switched.txt'), switched ? rows(switched.grid).join('\n') : '')
    console.log(`  frames: ${scratch}`)
  }
}

console.log(failures === 0 ? '\nALL LAWS HOLD' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
