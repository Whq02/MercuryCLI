#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'
import {
  MIGRATED_TOOL_VIEW_PREFIXES,
  STAGE0_TOOL_VIEW_RATCHET_BASELINE,
  stageToolViewLintFixtures,
} from '../lib/toolViewParity.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OXLINT_BIN = join(REPO, 'node_modules', '.bin', 'oxlint')
const CONFIG_PATH = join(REPO, 'scripts', 'lint', 'oxlint.json')
const RATCHET_PATH = join(REPO, 'scripts', 'lint', 'ratchet.json')
const MAX_TERMINAL_CHECK_FILES = 16
const MAX_BARE_CREATE_REQUIRE_FILES = 1
const MAX_TOOL_VIEW_COUPLING_FILES = STAGE0_TOOL_VIEW_RATCHET_BASELINE.size

type OxlintDiag = {
  code?: string
  filename?: string
  message?: string
  severity?: string
}

type OxlintJson = {
  diagnostics?: OxlintDiag[]
}

type Ratchet = {
  noTerminalNameCheck: string[]
  noBareCreateRequire: string[]
  noToolViewCoupling: string[]
}

type OverrideEntry = {
  files: string[]
  rules: Record<string, unknown>
}

type OxlintConfig = {
  jsPlugins?: string[]
  ignorePatterns?: string[]
  categories?: Record<string, unknown>
  rules?: Record<string, unknown>
  overrides?: OverrideEntry[]
}

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function runOxlint(configPath: string, targets: string[], cwd = REPO): { status: number; diagnostics: OxlintDiag[]; raw: string; ms: number } {
  const t0 = performance.now()
  const r = spawnSync(
    OXLINT_BIN,
    ['-c', configPath, '--disable-nested-config', '--ignore-pattern', 'src/integrations/extensions/bundled/**', '--format', 'json', ...targets],
    {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
    },
  )
  const ms = Math.round(performance.now() - t0)
  const stdout = r.stdout ?? ''
  const stderr = r.stderr ?? ''
  let diagnostics: OxlintDiag[] = []
  try {
    const parsed = JSON.parse(stdout) as OxlintJson
    diagnostics = parsed.diagnostics ?? []
  } catch {
    diagnostics = []
  }
  return { status: r.status ?? 1, diagnostics, raw: `${stdout}\n${stderr}`.trim(), ms }
}

check('oxlint config exists at scripts/lint/oxlint.json', existsSync(CONFIG_PATH), CONFIG_PATH)
check('ratchet file exists at scripts/lint/ratchet.json', existsSync(RATCHET_PATH), RATCHET_PATH)

const work = mkdtempSync(join(tmpdir(), 'prove-oxlint-guardrails-'))
try {
  if (existsSync(CONFIG_PATH) && existsSync(RATCHET_PATH)) {
    const badFile = join(work, 'violations.ts')
    writeFileSync(
      badFile,
      [
        "import Anthropic from '@anthropic-ai/sdk'",
        "import OpenAI from 'openai'",
        "import { render } from 'ink'",
        "import { setTimeout as delay } from 'node:timers/promises'",
        "import { createRequire } from 'node:module'",
        "import { neverRead } from './nowhere.ts'",
        'const env: Record<string, string | undefined> = {}',
        'export const termDot = env.TERM_PROGRAM',
        "export const termIdx = env['WT_SESSION']",
        'export const { KITTY_WINDOW_ID } = env',
        'const req = createRequire(import.meta.url)',
        "export const bareReq = req('chalk')",
        "export const bareResolve = createRequire(import.meta.url).resolve('@img/sharp-darwin-arm64/sharp.node')",
        '// forbidden line comment',
        '/* forbidden block comment */',
        '// @ts-ignore',
        'export const ignored: number = "x"',
        'export function badDebug(): void { debugger }',
        "export const badEval = eval('1')",
        'export const ADMISSION_SHARE = 0.7',
        'export const METAL_DEFAULT_WORKING_SET = 0.75',
        'export const badMetalLimit = (totalMemoryBytes: number) => Math.round(totalMemoryBytes * 0.75)',
        "export const metalProbe = 'recommendedMaxWorkingSetSize'",
        "export const smiProbe = '--query-gpu=memory.total'",
        'export const badCutMarker = `[... ${10} characters omitted]`',
        'export function generatePreview(x: string): string { return x }',
        'export const keepImports = [Anthropic, OpenAI, render, delay]',
      ].join('\n') + '\n',
    )

    const badRun = runOxlint(CONFIG_PATH, [badFile])
    const codes = new Map<string, number>()
    for (const d of badRun.diagnostics) {
      if (d.code) codes.set(d.code, (codes.get(d.code) ?? 0) + 1)
    }
    const summary = [...codes.entries()].map(([k, v]) => `${k}=${v}`).join(', ')

    check('violations fixture exits non-zero', badRun.status !== 0, `rc=${badRun.status}`)
    check('bans retired npm packages via eslint(no-restricted-imports)', (codes.get('eslint(no-restricted-imports)') ?? 0) >= 4, summary)
    check('bans terminal-name checks via mercury(no-terminal-name-check)', (codes.get('mercury(no-terminal-name-check)') ?? 0) >= 3, summary)
    check('bans bare createRequire(import.meta.url) via mercury(no-bare-create-require)', (codes.get('mercury(no-bare-create-require)') ?? 0) >= 2, summary)
    check('bans code comments via mercury(no-code-comments)', (codes.get('mercury(no-code-comments)') ?? 0) >= 2, summary)
    check('bans ts-ignore via typescript(ban-ts-comment)', (codes.get('typescript(ban-ts-comment)') ?? 0) >= 1, summary)
    check('bans debugger via eslint(no-debugger)', (codes.get('eslint(no-debugger)') ?? 0) >= 1, summary)
    check('bans eval via eslint(no-eval)', (codes.get('eslint(no-eval)') ?? 0) >= 1, summary)
    check('bans an import nothing reads via mercury(no-unused-imports)', (codes.get('mercury(no-unused-imports)') ?? 0) === 1, `${summary} — the rule is no-unused-imports in the rules module scripts/lint/oxlint.json loads`)
    check('bans parallel local-fit sizing outside src/models/local-fit/ via mercury(no-local-fit-outside-module)', (codes.get('mercury(no-local-fit-outside-module)') ?? 0) >= 5, summary)
    check('bans ad-hoc model-facing cuts via mercury(no-adhoc-model-cut)', (codes.get('mercury(no-adhoc-model-cut)') ?? 0) >= 2, summary)

    const cleanFile = join(work, 'clean.ts')
    writeFileSync(
      cleanFile,
      [
        '#!/usr/bin/env bun',
        '/// <reference types="node" />',
        "import { createRequire } from 'node:module'",
        "import type { Stats } from 'node:fs'",
        'const req = createRequire(import.meta.url)',
        'export const none: Stats | null = null',
        "export const sqlite = req('node:sqlite')",
        "export const bunSqlite = req('bun:sqlite')",
        "export const localMod = req('./local.js')",
        "export const resolvedMod = createRequire('/abs/path/addon.node')('addon')",
        "export const url = 'https://example.com/a//b'",
        'export const ok = 1',
      ].join('\n') + '\n',
    )

    const cleanRun = runOxlint(CONFIG_PATH, [cleanFile])
    check(
      'clean fixture passes with 0 violations (allows node:/bun:/relative createRequire, shebang, URLs)',
      cleanRun.status === 0 && cleanRun.diagnostics.length === 0,
      `rc=${cleanRun.status} diags=${JSON.stringify(cleanRun.diagnostics).slice(0, 240)}`,
    )

    const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as OxlintConfig
    const ratchet = JSON.parse(readFileSync(RATCHET_PATH, 'utf8')) as Ratchet

    check(
      `terminal-name ratchet ceiling holds (${ratchet.noTerminalNameCheck.length} <= ${MAX_TERMINAL_CHECK_FILES})`,
      ratchet.noTerminalNameCheck.length <= MAX_TERMINAL_CHECK_FILES,
      `found ${ratchet.noTerminalNameCheck.length}`,
    )
    check(
      `bare-createRequire ratchet ceiling holds (${ratchet.noBareCreateRequire.length} <= ${MAX_BARE_CREATE_REQUIRE_FILES})`,
      ratchet.noBareCreateRequire.length <= MAX_BARE_CREATE_REQUIRE_FILES,
      `found ${ratchet.noBareCreateRequire.length}`,
    )
    check(
      `tool-view-coupling ratchet equals frozen baseline count (${ratchet.noToolViewCoupling.length} === ${MAX_TOOL_VIEW_COUPLING_FILES})`,
      ratchet.noToolViewCoupling.length === MAX_TOOL_VIEW_COUPLING_FILES,
      `found ${ratchet.noToolViewCoupling.length}, expected ${MAX_TOOL_VIEW_COUPLING_FILES} (remove cured files from STAGE0_TOOL_VIEW_RATCHET_BASELINE too so they cannot come back)`,
    )
    const addedToRatchet = ratchet.noToolViewCoupling.filter(f => !STAGE0_TOOL_VIEW_RATCHET_BASELINE.has(f))
    check(
      'tool-view-coupling ratchet has no path outside the frozen baseline (no 1-for-1 path swaps)',
      addedToRatchet.length === 0,
      `unlisted files in ratchet: ${addedToRatchet.join(', ')}`,
    )
    const missingFromRatchet = [...STAGE0_TOOL_VIEW_RATCHET_BASELINE].filter(f => !ratchet.noToolViewCoupling.includes(f))
    check(
      'frozen baseline has no cured files left behind (cured files removed from both ratchet and baseline)',
      missingFromRatchet.length === 0,
      `remove cured files from STAGE0_TOOL_VIEW_RATCHET_BASELINE: ${missingFromRatchet.join(', ')}`,
    )
    const migratedInRatchet = ratchet.noToolViewCoupling.filter(f =>
      MIGRATED_TOOL_VIEW_PREFIXES.some(prefix => f.startsWith(prefix)),
    )
    check(
      'migrated tool families and tool-views have zero entries in tool-view-coupling ratchet',
      migratedInRatchet.length === 0,
      `found migrated paths in ratchet: ${migratedInRatchet.join(', ')}`,
    )
    const overrides = config.overrides ?? []
    const norm = (p: string): string => p.replace(/^\*\*\//, '')
    const termOverrides = overrides
      .filter(o => o.rules['mercury/no-terminal-name-check'] === 'off')
      .flatMap(o => o.files.map(norm))
      .sort()
    const capabilityTable = /belongs in (\S+)\.$/.exec(badRun.diagnostics.find(d => d.code === 'mercury(no-terminal-name-check)')?.message ?? '')?.[1] ?? ''
    const expectedTermOverrides = [...ratchet.noTerminalNameCheck, capabilityTable].sort()
    check(
      'oxlint terminal-name overrides equal ratchet list plus the capability table the rule sends authors to',
      JSON.stringify(termOverrides) === JSON.stringify(expectedTermOverrides),
      `config=${termOverrides.length} expected=${expectedTermOverrides.length}`,
    )

    const reqOverrides = overrides
      .filter(o => o.rules['mercury/no-bare-create-require'] === 'off')
      .flatMap(o => o.files.map(norm))
      .sort()
    const expectedReqOverrides = [...ratchet.noBareCreateRequire].sort()
    check(
      'oxlint bare-createRequire overrides equal ratchet list',
      JSON.stringify(reqOverrides) === JSON.stringify(expectedReqOverrides),
      `config=${reqOverrides.length} expected=${expectedReqOverrides.length}`,
    )
    const toolViewOverrides = overrides
      .filter(o => o.rules['mercury/no-tool-view-coupling'] === 'off')
      .flatMap(o => o.files.map(norm))
      .sort()
    const expectedToolViewOverrides = [...ratchet.noToolViewCoupling].sort()
    check(
      'oxlint tool-view-coupling overrides equal ratchet list',
      JSON.stringify(toolViewOverrides) === JSON.stringify(expectedToolViewOverrides),
      `config=${toolViewOverrides.length} expected=${expectedToolViewOverrides.length}`,
    )

    const strictCfgPath = join(work, 'oxlint-no-overrides.json')
    const resolvedPlugins = (config.jsPlugins ?? []).map(p => resolve(dirname(CONFIG_PATH), p))
    writeFileSync(
      strictCfgPath,
      JSON.stringify({
        jsPlugins: resolvedPlugins,
        categories: config.categories,
        rules: config.rules,
      }),
    )

    if (ratchet.noTerminalNameCheck.length > 0) {
      const termProbe = runOxlint(strictCfgPath, ratchet.noTerminalNameCheck)
      const hitFiles = new Set(
        termProbe.diagnostics
          .filter(d => d.code === 'mercury(no-terminal-name-check)' && d.filename)
          .map(d => d.filename!.replace(/\\/g, '/')),
      )
      const stale = ratchet.noTerminalNameCheck.filter(f => !hitFiles.has(f))
      check(
        'every file in noTerminalNameCheck ratchet still violates (no stale exceptions)',
        stale.length === 0,
        `remove cured files from ratchet.json and oxlint.json: ${stale.join(', ')}`,
      )
    }

    if (ratchet.noBareCreateRequire.length > 0) {
      const reqProbe = runOxlint(strictCfgPath, ratchet.noBareCreateRequire)
      const hitFiles = new Set(
        reqProbe.diagnostics
          .filter(d => d.code === 'mercury(no-bare-create-require)' && d.filename)
          .map(d => d.filename!.replace(/\\/g, '/')),
      )
      const stale = ratchet.noBareCreateRequire.filter(f => !hitFiles.has(f))
      check(
        'every file in noBareCreateRequire ratchet still violates (no stale exceptions)',
        stale.length === 0,
        `remove cured files from ratchet.json and oxlint.json: ${stale.join(', ')}`,
      )
    }

    if (ratchet.noToolViewCoupling.length > 0) {
      const tvProbe = runOxlint(strictCfgPath, ratchet.noToolViewCoupling)
      const hitFiles = new Set(
        tvProbe.diagnostics
          .filter(d => d.code === 'mercury(no-tool-view-coupling)' && d.filename)
          .map(d => d.filename!.replace(/\\/g, '/')),
      )
      const stale = ratchet.noToolViewCoupling.filter(f => !hitFiles.has(f))
      check(
        'every file in noToolViewCoupling ratchet still violates (no stale exceptions)',
        stale.length === 0,
        `remove cured files from ratchet.json and oxlint.json: ${stale.join(', ')}`,
      )
    }

    const tvTree = join(work, 'tv-tree')
    const tvFixtures = await stageToolViewLintFixtures(tvTree)
    const tvRun = runOxlint(strictCfgPath, tvFixtures, tvTree)
    const tvHits = new Set(
      tvRun.diagnostics
        .filter(d => d.code === 'mercury(no-tool-view-coupling)' && d.filename)
        .map(d => d.filename!.replace(/\\/g, '/').split('/').pop()),
    )
    check('no-tool-view-coupling refuses React value import under tools', tvHits.has('badReact.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses screen value import under tools', tvHits.has('badScreen.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses permissions/cards value import under tools', tvHits.has('badPermImport.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses .tsx file under tools', tvHits.has('badJsx.tsx'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses createRequire React import under tools', tvHits.has('badCreateRequire.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses dynamic import("react") under tools', tvHits.has('badDynamicImport.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses allowed tool leaf importing non-leaf tool module', tvHits.has('badLeaf.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses tool execution value import under screen', tvHits.has('badExec.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses notebook.ts import under screen (not an allowed leaf)', tvHits.has('badNotebook.ts'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses tool execution value import under permissions/cards', tvHits.has('badPermCard.tsx'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses tool execution value import in any non-screen .tsx (engine/user-input)', tvHits.has('badUi.tsx'), tvRun.raw.slice(0, 240))
    check('no-tool-view-coupling refuses tool execution value import in boot/App.tsx', tvHits.has('App.tsx'), tvRun.raw.slice(0, 240))
    check(
      'no-tool-view-coupling allows import type across the boundary + pure meta leaves',
      !tvHits.has('cleanTool.ts') && !tvHits.has('cleanLeaf.ts') && !tvHits.has('cleanView.ts'),
      tvRun.raw.slice(0, 240),
    )

    const tree = join(work, 'tree')
    const suite = join(tree, 'scripts', 'suite', 'deep')
    for (const dir of [join(tree, 'scripts', 'lint'), join(tree, 'src', 'kitbox'), suite]) mkdirSync(dir, { recursive: true })
    for (const file of ['mercury-plugin.mjs', 'oxlint-tests.json']) copyFileSync(join(REPO, 'scripts', 'lint', file), join(tree, 'scripts', 'lint', file))
    writeFileSync(join(tree, 'src', 'kitbox', 'kit.ts'), 'export const kit = 1\n')
    writeFileSync(join(suite, 'kitLoader.ts'), "export const kit = await import(join(import.meta.dir, '../../../src/kitbox/kit.ts'))\n")
    writeFileSync(join(suite, 'kitReader.ts'), "export const surface = readFileSync(new URL('../../../src/kitbox/kit.ts', import.meta.url), 'utf8')\n")
    const reaching: Record<string, string> = {
      'prove-loader.ts': "const root = join(import.meta.dir, '..', '..', '..')\nconst load = (file: string) => import(join(root, file))\nawait load('src/kitbox/kit.ts')\n",
      'prove-source-root.ts': "const root = join(import.meta.dir, '../../../src')\nawait import(join(root, 'kitbox/kit.ts'))\n",
      'prove-joined-root.ts': "const ROOT = resolve(import.meta.dir, '..', '..', '..')\nconst T = join(ROOT, 'src') + '/'\n",
      'prove-joined-segments.ts': "readFileSync(join(copy, 'src', 'kitbox', 'kit.ts'))\n",
      'prove-child-code.ts': "spawnSync(process.execPath, ['-e', `await import('${ROOT}/src/kitbox/kit.ts')`])\n",
      'prove-cwd-code.ts': "spawnSync(process.execPath, ['-e', \"await import('./src/kitbox/kit.ts')\"])\n",
      'prove-read.ts': "readFileSync(new URL('../../../src/kitbox/kit.ts', import.meta.url), 'utf8')\n",
      'prove-helper.ts': "import { kit } from './kitLoader.ts'\nconsole.log(kit)\n",
      'prove-spawned-helper.ts': "spawnSync(process.execPath, [join(import.meta.dir, 'kitLoader.ts')])\n",
    }
    for (const [name, text] of Object.entries(reaching)) writeFileSync(join(suite, name), text)
    writeFileSync(
      join(suite, 'prove-honest.ts'),
      "import { surface } from './kitReader.ts'\nmkdirSync(join(work, 'src'))\nwriteFileSync(join(work, 'src', 'a.ts'), '')\nconst listed = ['src/a.ts', '../../sdk/src/index.ts']\nconst said = notices.includes('src/kitbox')\nconsole.log(surface, listed, said, 'fix it in src/kitbox/kit.ts')\n",
    )
    const sourceRun = runOxlint(join(tree, 'scripts', 'lint', 'oxlint-tests.json'), ['scripts'], tree)
    const refused = new Set(sourceRun.diagnostics.filter(d => d.code === 'mercury(no-source-in-tests)').map(d => d.filename!.replace(/\\/g, '/').split('/').pop()))
    for (const name of Object.keys(reaching)) check(`no-source-in-tests refuses ${name}`, refused.has(name), sourceRun.raw.slice(0, 240))
    check('no-source-in-tests passes a test that only names src/ as a fixture path, a search word or a hint, and imports tooling that reads src/', !refused.has('prove-honest.ts'), sourceRun.raw.slice(0, 240))

    const prefixBad = join(work, 'prefix-bad.ts')
    writeFileSync(prefixBad, "systemPromptSection('leaky_scratch', () => scratchpadLineFor(), 'project')\n")
    const prefixGood = join(work, 'prefix-good.ts')
    writeFileSync(prefixGood, "systemPromptSection('ok_scratch', () => scratchpadLineFor(), 'session')\n")
    const prefixRun = runOxlint(CONFIG_PATH, [prefixBad, prefixGood])
    const prefixBadHits = prefixRun.diagnostics.filter(d => d.code === 'mercury(shared-prefix-section-class)' && d.filename?.endsWith('prefix-bad.ts'))
    const prefixGoodHits = prefixRun.diagnostics.filter(d => d.code === 'mercury(shared-prefix-section-class)' && d.filename?.endsWith('prefix-good.ts'))
    check('shared-prefix-section-class refuses leaky_scratch declared as project and names it', prefixBadHits.length === 1 && (prefixBadHits[0]?.message ?? '').includes('leaky_scratch'), JSON.stringify(prefixBadHits))
    check('shared-prefix-section-class passes ok_scratch declared as session', prefixGoodHits.length === 0, JSON.stringify(prefixGoodHits))

    const turnDirReal = join(work, 's' + 'rc', 'engine', 'loop', 'turn')
    mkdirSync(turnDirReal, { recursive: true })
    const turnBad = join(turnDirReal, 'badTurn.ts')
    writeFileSync(
      turnBad,
      [
        "const nudge = createUserMessage({ content: 'go', isMeta: true })",
        'const next = { messages: [...prev, nudge, createUserMessage({ content: "x", isMeta: true }), ...[nudge]] }',
        "function* f(emit: any, row: any, turnRecords: any[], nextMessages: any[], iter: any) {",
        "  turnRecords.push(row)",
        "  nextMessages.push(nudge)",
        "  iter.toolResults.push(row)",
        "  nextMessages.concat([row])",
        "  yield* runStopHookGate(gen, [], emit)",
        "  const forged = row as RecordedHistoryRow",
        "  yield emit({ kind: 'hook_message', message: row })",
        "  yield emit({ kind: 'attachment', message: row })",
        '  void forged',
        '}',
        'void next; void f',
        '',
      ].join('\n'),
    )
    const turnGood = join(turnDirReal, 'goodTurn.ts')
    writeFileSync(
      turnGood,
      [
        "function* f(emit: any, target: any[], row: any) {",
        "  const nudge = createUserMessage({ content: 'go', isMeta: true })",
        "  yield* appendTurnHistoryRow(target, nudge, 'announced_step_nudge', emit)",
        "  yield emit({ kind: 'attachment', message: createAttachmentMessage({ type: 'max_turns_reached', maxTurns: 1, turnCount: 1 }) })",
        '  return { messages: [...target] }',
        '}',
        'void f',
        '',
      ].join('\n'),
    )
    const turnRun = runOxlint(CONFIG_PATH, [turnBad, turnGood])
    const turnBadHits = turnRun.diagnostics.filter(d => d.code === 'mercury(turn-history-through-append)' && d.filename?.endsWith('badTurn.ts'))
    const turnGoodHits = turnRun.diagnostics.filter(d => d.code === 'mercury(turn-history-through-append)' && d.filename?.endsWith('goodTurn.ts'))
    check(
      'turn-history-through-append refuses direct history mutations (k1/k3 push/concat), throwaway [] targets (k2), RecordedHistoryRow casts, hook_message/attachment emit, and bare messages: [...] rows',
      turnBadHits.length === 11 && turnBadHits.every(d => (d.message ?? '').includes('appendTurnHistoryRow')),
      JSON.stringify(turnBadHits),
    )
    check('turn-history-through-append passes appendTurnHistoryRow and terminal max_turns_reached', turnGoodHits.length === 0, JSON.stringify(turnGoodHits))

    const treeRun = runOxlint(CONFIG_PATH, ['src'])
    check(
      `full src/ lint passes with 0 violations (${treeRun.ms} ms)`,
      treeRun.status === 0 && treeRun.diagnostics.length === 0,
      `rc=${treeRun.status} violations=${treeRun.diagnostics.length} sample=${JSON.stringify(treeRun.diagnostics.slice(0, 3)).slice(0, 240)}`,
    )
  }
} finally {
  removeScratch(work)
}

if (failures > 0) {
  console.log(`FAIL prove-oxlint-guardrails: ${failures} failure(s)`)
  process.exit(1)
}
console.log('PASS prove-oxlint-guardrails: all oxlint rules, controls, ratchets, and src/ pass')
