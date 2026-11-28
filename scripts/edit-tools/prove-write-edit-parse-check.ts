#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scratch = mkdtempSync(join(tmpdir(), 'write-edit-parse-check-'))
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
delete process.env.MERCURY_HOME
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))
process.env.MERCURY_BARE = '1'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.BROWSER = '/usr/bin/true'
delete process.env.MERCURY_EDIT_HUNKS
delete process.env.MERCURY_CHANGE_RECEIPTS
delete process.env.MERCURY_EDIT_STALE_RECOVERY
delete process.env.NODE_ENV

const engineDir = join(scratch, 'engine')
mkdirSync(engineDir)
const repo = join(import.meta.dir, '../..')
const vscodeDir = join(repo, 'node_modules/@vscode/tree-sitter-wasm/wasm')
const { GRAMMAR_REGISTRY, GRAMMAR_ENGINE_RUNTIME_FILES } = await import('../../src/platform/grammars/grammarRegistry.ts')
for (const file of GRAMMAR_ENGINE_RUNTIME_FILES) copyFileSync(join(vscodeDir, file), join(engineDir, file))
for (const grammar of GRAMMAR_REGISTRY) {
  const from = grammar.source === 'grammar-pack' ? join(repo, 'vendor/grammars/extracted') : vscodeDir
  copyFileSync(join(from, grammar.wasm), join(engineDir, grammar.wasm))
}
process.env.MERCURY_TREESITTER_VENDOR_DIR = engineDir
const { _resetGrammarEngineForTesting } = await import('../../src/platform/grammars/grammarFacility.ts')
const { _resetSeenLinesForTesting } = await import('../../src/tools/engines/change-transaction/seenLines.ts')
const { EditTool } = await import('../../src/tools/edit/EditTool.ts')
const { WriteTool } = await import('../../src/tools/write/WriteTool.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const parseCheckModule = await import('../../src/tools/write/parseCheck.ts')

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  const parseCheckHint = 'to fix, change checkIntroducedParseError in src/tools/write/parseCheck.ts (what it reports, and when it stays silent) or its callers src/tools/write/call/call.ts and src/tools/edit/call/call.ts (whether the write or edit lands and carries the parse error)'
  console.log(
    `  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail.length > 500 ? `${detail.slice(0, 500)}…` : detail} | ` : ''}${parseCheckHint}` : ''}`,
  )
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

const fixtures = join(scratch, 'fixtures')
mkdirSync(fixtures)
type Entry = { content: string; timestamp: number; offset?: number; limit?: number; isPartialView?: boolean }
type Ctx = { readFileState: Map<string, Entry> }
function makeContext(): Ctx {
  return {
    readFileState: new Map<string, Entry>(),
    userModified: false,
    updateFileHistoryState: () => {},
    dynamicSkillDirTriggers: new Set<string>(),
    nestedMemoryAttachmentTriggers: new Set<string>(),
    abortController: new AbortController(),
    getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
  } as never as Ctx
}
const PARENT = { uuid: '00000000-0000-0000-0000-000000000087', message: { id: 'msg_fixture' } }
type Verdict = { ok: true; text: string; isError: boolean; data: Record<string, unknown> } | { ok: false; message: string }
async function run(tool: unknown, input: Record<string, unknown>, ctx: Ctx, id: string): Promise<Verdict> {
  const t = tool as { validateInput?: Function; call: Function; mapToolResultToToolResultBlockParam: Function }
  if (t.validateInput) {
    const verdict = await t.validateInput(input, ctx)
    if (verdict.result === false) return { ok: false, message: String(verdict.message) }
  }
  try {
    const out = await t.call(input, ctx, null, PARENT)
    const block = t.mapToolResultToToolResultBlockParam(out.data, id)
    return { ok: true, text: typeof block.content === 'string' ? block.content : '', isError: block.is_error === true, data: out.data }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

section('P1. JSON/YAML/TOML writes and edits surface introduced parse errors when no LSP covers the file')
{
  _resetSeenLinesForTesting()
  const ctx = makeContext()

  const jsonPath = join(fixtures, 'broken.json')
  const wJson = await run(WriteTool, { file_path: jsonPath, content: '{\n  "name": "app",\n}\n' }, ctx, 'tu_wjson')
  check(
    'P1a creating an invalid JSON file surfaces a JSON parse error in the Write result',
    wJson.ok && /JSON parse error/i.test(wJson.text),
    wJson.ok ? wJson.text : wJson.message,
  )

  const yamlPath = join(fixtures, 'config.yaml')
  const wYamlGood = await run(WriteTool, { file_path: yamlPath, content: 'name: app\nitems:\n  - one\n' }, ctx, 'tu_wyaml1')
  check(
    'P1b creating a valid YAML file carries no parse error',
    wYamlGood.ok && !/parse error/i.test(wYamlGood.text),
    wYamlGood.ok ? wYamlGood.text : wYamlGood.message,
  )
  const eYamlBad = await run(
    EditTool,
    { file_path: yamlPath, old_string: '  - one', new_string: '  - [unclosed' },
    ctx,
    'tu_eyaml',
  )
  check(
    'P1c editing a valid YAML file into invalid syntax surfaces a YAML parse error in the Edit result',
    eYamlBad.ok && /YAML parse error/i.test(eYamlBad.text),
    eYamlBad.ok ? eYamlBad.text : eYamlBad.message,
  )

  const tomlPath = join(fixtures, 'settings.toml')
  const wTomlGood = await run(WriteTool, { file_path: tomlPath, content: 'port = 8080\nhost = "localhost"\n' }, ctx, 'tu_wtoml1')
  check(
    'P1d creating a valid TOML file carries no parse error',
    wTomlGood.ok && !/parse error/i.test(wTomlGood.text),
    wTomlGood.ok ? wTomlGood.text : wTomlGood.message,
  )
  const eTomlBad = await run(
    EditTool,
    { file_path: tomlPath, old_string: 'port = 8080', new_string: 'port = ' },
    ctx,
    'tu_etoml',
  )
  check(
    'P1e editing a valid TOML file into invalid syntax surfaces a TOML parse error with its line in the Edit result (the shipped TOML grammar, not a Bun global)',
    eTomlBad.ok && /TOML parse error at line 1: ERROR \(the edit introduced it\)/.test(eTomlBad.text),
    eTomlBad.ok ? eTomlBad.text : eTomlBad.message,
  )
}

section('P2. Pre-existing identical parse errors and LSP-covered files stay silent')
{
  _resetSeenLinesForTesting()
  const ctx = makeContext()
  const preBrokenPath = join(fixtures, 'already-broken.json')
  writeFileSync(preBrokenPath, '{\n  "a": 1,\n  "b": 2,\n}\n')
  await run(ReadTool, { file_path: preBrokenPath }, ctx, 'tu_rpre')
  const eSameErr = await run(
    EditTool,
    { file_path: preBrokenPath, old_string: '"a": 1', new_string: '"a": 10' },
    ctx,
    'tu_esame',
  )
  check(
    'P2a editing a file whose pre-existing parse error message is unchanged does not report it as introduced',
    eSameErr.ok && !/parse error/i.test(eSameErr.text),
    eSameErr.ok ? eSameErr.text : eSameErr.message,
  )

  check(
    'P2b when an LSP server covers the file (hasLspServer=true), the in-process check yields to LSP and returns undefined',
    parseCheckModule !== null &&
      await parseCheckModule.checkIntroducedParseError(join(fixtures, 'x.json'), '{"a":1}', '{"a":}', true) === undefined,
    parseCheckModule === null ? 'parseCheck.ts missing' : 'returned non-undefined when hasLspServer=true',
  )

  const shiftedTomlPath = join(fixtures, 'shifted-error.toml')
  const tomlLines = Array.from({ length: 19 }, (_, i) => `key_${i + 1} = ${i + 1}`)
  tomlLines.push('broken_line = ')
  writeFileSync(shiftedTomlPath, `${tomlLines.join('\n')}\n`)
  await run(ReadTool, { file_path: shiftedTomlPath }, ctx, 'tu_rshift')
  const eShifted = await run(
    EditTool,
    {
      file_path: shiftedTomlPath,
      old_string: 'key_3 = 3',
      new_string: 'key_3 = 30\nkey_3_extra = 31',
    },
    ctx,
    'tu_eshift',
  )
  check(
    'P2c editing at line 3 above a pre-existing TOML syntax error at line 20 (shifting its line number) stays silent',
    eShifted.ok && !/parse error/i.test(eShifted.text),
    eShifted.ok ? eShifted.text : eShifted.message,
  )
}

section('P3. Plain-path control: Write and Edit treat paths carrying !, ::, or : outside a container spelling as ordinary filesystem paths')
{
  _resetSeenLinesForTesting()
  const ctx = makeContext()
  for (const [idx, suffix] of ['notes!entry.txt', 'draft::entry.txt', 'todo:users'].entries()) {
    const plainTarget = join(fixtures, suffix)
    const w = await run(WriteTool, { file_path: plainTarget, content: `alpha-${idx}\n` }, ctx, `tu_wplain_${idx}`)
    const e = await run(
      EditTool,
      { file_path: plainTarget, old_string: `alpha-${idx}`, new_string: `beta-${idx}` },
      ctx,
      `tu_eplain_${idx}`,
    )
    check(
      `P3_${idx + 1} Write and Edit on ${suffix} operate on the literal filesystem path`,
      w.ok && e.ok && existsSync(plainTarget) && readFileSync(plainTarget, 'utf8') === `beta-${idx}\n`,
      !w.ok ? w.message : !e.ok ? e.message : existsSync(plainTarget) ? readFileSync(plainTarget, 'utf8') : 'no file at the literal path',
    )
  }
}

section('P4. Source-language diagnostics use the shipped grammar packs after Write and Edit')
const sourceCases = [
  { language: 'TypeScript', file: 'greet.ts', good: 'export function greet() {\n  return 1;\n}\n', old: '\n}\n', replacement: '\n', line: 2, node: 'missing }' },
  { language: 'Python', file: 'greet.py', good: 'def greet():\n    if True:\n        return 1\n    else:\n        return 2\n', old: '    else:', replacement: '  else:', line: 4, node: 'ERROR' },
  { language: 'Rust', file: 'greet.rs', good: 'fn greet() {\n    let x = 1;\n}\n', old: '= 1', replacement: '=', line: 2, node: 'ERROR' },
  { language: 'Go', file: 'greet.go', good: 'package main\nfunc greet() {\n    x := 1\n}\n', old: ':= 1', replacement: ':=', line: 3, node: 'missing identifier' },
  { language: 'C', file: 'greet.c', good: 'int greet() {\n    return 1;\n}\n', old: '\n}\n', replacement: '\n', line: 2, node: 'missing }' },
]
for (const row of sourceCases) {
  _resetSeenLinesForTesting()
  const ctx = makeContext()
  const file = join(fixtures, row.file)
  const broken = row.good.replace(row.old, row.replacement)
  const good = await run(WriteTool, { file_path: file, content: row.good }, ctx, `good-${row.file}`)
  check(`${row.language}: valid Write has no parse error`, good.ok && !good.isError && good.data.parseError === undefined, JSON.stringify(good))
  const edited = await run(EditTool, { file_path: file, old_string: row.old, new_string: row.replacement }, ctx, `edit-${row.file}`)
  const expected = `${row.language} parse error at line ${row.line}: ${row.node}`
  check(`${row.language}: Edit names the language, exact line and error node`,
    edited.ok && edited.text.includes(expected) && typeof edited.data.parseError === 'string' && edited.data.parseError.includes('(the edit introduced it)'), JSON.stringify(edited))
  check(`${row.language}: invalid Edit still lands`, edited.ok && !edited.isError && readFileSync(file, 'utf8') === broken)
  const same = await run(EditTool, { file_path: file, old_string: 'greet', new_string: 'greet_again' }, ctx, `same-${row.file}`)
  check(`${row.language}: an unrelated edit with the same existing error stays silent`, same.ok && !same.isError && same.data.parseError === undefined, JSON.stringify(same))
  const moved = await run(WriteTool, { file_path: file, content: `\n\n${broken}` }, ctx, `shift-${row.file}`)
  check(`${row.language}: shifting an existing error changes no diagnostic`, moved.ok && !moved.isError && moved.data.parseError === undefined, JSON.stringify(moved))
  const newFile = join(fixtures, `new-${row.file}`)
  const written = await run(WriteTool, { file_path: newFile, content: broken }, ctx, `new-${row.file}`)
  check(`${row.language}: a new invalid Write names the same language, line and node`, written.ok && !written.isError && written.text.includes(expected) && readFileSync(newFile, 'utf8') === broken, JSON.stringify(written))
  check(`${row.language}: LSP coverage remains authoritative`, await parseCheckModule.checkIntroducedParseError(file, row.good, broken, true) === undefined)
}

section('P5. New errors are compared against the whole existing set, independent of file reads')
{
  const file = join(fixtures, 'not-on-disk.ts')
  const before = 'const first = ;\nconst second = ;\nconst third = ;\nconst fourth = ;\n'
  const after = `${before}const fifth = ;\n`
  const added = await parseCheckModule.checkIntroducedParseError(file, before, after, false)
  check('a fifth error is new even when four identical errors already exist',
    typeof added === 'string' && added.startsWith('TypeScript parse error at line 5:'), String(added))
  check('removing an error does not introduce a diagnostic', await parseCheckModule.checkIntroducedParseError(file, after, before, false) === undefined)
  const changed = await parseCheckModule.checkIntroducedParseError(file, before, `${before}function incomplete() {\n`, false)
  check('a different error after existing errors is reported', typeof changed === 'string' && /TypeScript parse error at line 5:/.test(changed), String(changed))
  check('in-memory parsing did not read or create a source file', !existsSync(file))
}

section('P5b. A language server configured for the file that is not running does not silence the parse check; a running one still does')
{
  const lifecycle = await import('../../src/integrations/lsp/serverManagerLifecycle.ts')
  process.env.MERCURY_LSP_SERVERS = JSON.stringify({
    'never-starts': { command: join(scratch, 'no-such-server'), extensionToLanguage: { '.ts': 'typescript' } },
    runs: { command: process.execPath, args: [join(repo, 'scripts/lsp/fixtures/fake-lsp-server.mjs')], extensionToLanguage: { '.tsx': 'typescriptreact' }, shutdownTimeout: 1500 },
  })
  delete process.env.MERCURY_BARE
  lifecycle.initializeLspServerManager()
  process.env.MERCURY_BARE = '1'
  await lifecycle.waitForInitialization()
  const manager = lifecycle.getLspServerManager()
  const states = (path: string): string => JSON.stringify((manager?.getServersForFile(path) ?? []).map(server => [server.name, server.state]))
  try {
    _resetSeenLinesForTesting()
    const ctx = makeContext()
    const good = 'export function greet() {\n  return 1;\n}\n'
    const broken = 'export function greet() {\n  return 1;\n\n'
    const down = join(fixtures, 'server-down.ts')
    const written = await run(WriteTool, { file_path: down, content: good }, ctx, 'down-good')
    const edited = await run(EditTool, { file_path: down, old_string: '\n}\n', new_string: '\n\n' }, ctx, 'down-bad')
    const claimants = manager?.getServersForFile(down) ?? []
    check('the scene: the configured server claims the file, failed to start, and no claimant of the file is running',
      claimants.some(server => server.name === 'env:never-starts' && server.state === 'error') && claimants.every(server => server.state !== 'running'), states(down))
    check('the Edit that broke the file says so in its answer',
      written.ok && edited.ok && !edited.isError && edited.text.includes('TypeScript parse error at line 2: missing } (the edit introduced it)') && readFileSync(down, 'utf8') === broken, JSON.stringify(edited))
    const direct = await parseCheckModule.checkIntroducedParseError(down, good, broken)
    check('checkIntroducedParseError with hasLspServer omitted reports it',
      typeof direct === 'string' && direct.includes('TypeScript parse error at line 2') && direct.includes('(the edit introduced it)'), String(direct))
    const up = join(fixtures, 'server-up.tsx')
    await manager?.ensureServerStarted(up)
    check('the control scene: a claimant of the second file is running', (manager?.getServersForFile(up) ?? []).some(server => server.name === 'env:runs' && server.state === 'running'), states(up))
    check('a claimant that is running still silences the in-process check: the server is the one voice',
      await parseCheckModule.checkIntroducedParseError(up, good, broken) === undefined)
  } finally {
    await lifecycle.shutdownLspServerManager()
    delete process.env.MERCURY_LSP_SERVERS
  }
}

section('P6. An unavailable grammar is silence, never a refused edit or write')
{
  const empty = join(scratch, 'empty-engine')
  mkdirSync(empty)
  process.env.MERCURY_TREESITTER_VENDOR_DIR = empty
  _resetGrammarEngineForTesting()
  _resetSeenLinesForTesting()
  const ctx = makeContext()
  const file = join(fixtures, 'unavailable.ts')
  const written = await run(WriteTool, { file_path: file, content: 'function greet() { return 1; }\n' }, ctx, 'unavailable-good')
  const edited = await run(EditTool, { file_path: file, old_string: '{ return 1; }', new_string: '{ return 1;' }, ctx, 'unavailable-bad')
  check('the Edit lands without parse feedback when the engine is unavailable',
    written.ok && edited.ok && !edited.isError && edited.data.parseError === undefined && readFileSync(file, 'utf8') === 'function greet() { return 1;\n', JSON.stringify(edited))
  const newFile = join(fixtures, 'unavailable-new.rs')
  const invalidWrite = await run(WriteTool, { file_path: newFile, content: 'fn broken( {\n' }, ctx, 'unavailable-new')
  check('the invalid Write also lands without parse feedback', invalidWrite.ok && !invalidWrite.isError && invalidWrite.data.parseError === undefined && readFileSync(newFile, 'utf8') === 'fn broken( {\n', JSON.stringify(invalidWrite))
  const json = await parseCheckModule.checkIntroducedParseError(join(fixtures, 'unavailable.json'), '{}', '{', false)
  check('JSON feedback is independent of grammar availability', typeof json === 'string' && json.startsWith('JSON parse error:'), String(json))
  delete process.env.MERCURY_TREESITTER_VENDOR_DIR
  _resetGrammarEngineForTesting()
}

section('P7. SKILL.md writes keep their content and report frontmatter and description problems')
{
  const ctx = makeContext()
  const file = join(fixtures, 'SKILL.md')
  const missing = await run(WriteTool, { file_path: file, content: '# Run the checks\n' }, ctx, 'skill-missing')
  check('missing frontmatter is advisory after Write', missing.ok && !missing.isError && /SKILL.md.*frontmatter/i.test(missing.text))
  const long = `---\ndescription: ${'word '.repeat(60)}\n---\nRun the checks.\n`
  const written = await run(WriteTool, { file_path: file, content: long }, ctx, 'skill-long')
  check('long description names the listing budget without refusing the Write', written.ok && !written.isError && /description.*250/.test(written.text) && readFileSync(file, 'utf8') === long)
  const valid = '---\ndescription: Run the checks when asked to verify a change.\n---\nRun the checks.\n'
  check('a valid skill stays silent', await parseCheckModule.checkIntroducedParseError(file, null, valid, false) === undefined)
  check('an unchanged description warning stays silent', await parseCheckModule.checkIntroducedParseError(file, long, long + '\n', false) === undefined)
  check('description must be text', /description/.test(await parseCheckModule.checkIntroducedParseError(file, null, '---\ndescription: [a, b]\n---\nBody\n', false) ?? ''))
  check('malformed YAML is named', /frontmatter/.test(await parseCheckModule.checkIntroducedParseError(file, null, '---\ndescription:\n  - [\n---\nBody\n', false) ?? ''))
  check('ordinary markdown is not a skill', await parseCheckModule.checkIntroducedParseError(join(fixtures, 'notes.md'), null, '# Notes\n', false) === undefined)
}
rmSync(scratch, { recursive: true, force: true })
console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
