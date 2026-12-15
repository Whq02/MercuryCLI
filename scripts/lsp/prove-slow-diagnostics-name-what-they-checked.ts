#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import stripAnsi from 'strip-ansi'
import ts from 'typescript'
import { CancellationTokenSource } from 'vscode-jsonrpc'
import { createLSPClient } from '../../src/integrations/lsp/LSPClient.ts'
import { projectUseInput, type ProjectUseReport } from '../../src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts'
import { SidecarState } from '../../src/integrations/lsp/ts-sidecar/sidecar/state.ts'
import { withDeadline } from '../../src/platform/async/deadline.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { goProofEnvironment, lspToolchain } from '../lib/lspToolchain.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { listedCommandLine, processGone } from '../lib/seatForensics.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'opWorkspaceDiagnostics in src/tools/lsp/mercury-ops/workspaceDiagnostics.ts says "all clean" only when every path asked for was checked, and names what was left out on a line of its own; opDiagnostics in src/tools/lsp/mercury-ops/diagnostics.ts says "is clean" only when every server that claims the file reported (failed and unheard of pullFileDiagnostics in src/tools/lsp/mercury-ops/pull.ts)'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'diagnostics-scope-')))
const server = join(scratch, 'stand-in-server.cjs')
writeFileSync(server, [
  "const fs = require('fs')",
  'const manner = process.argv[2]',
  'const texts = new Map()',
  'let buf = Buffer.alloc(0)',
  "const send = msg => { const body = Buffer.from(JSON.stringify(msg)); fs.writeSync(1, 'Content-Length: ' + body.length + '\\r\\n\\r\\n'); fs.writeSync(1, body) }",
  "const flagged = uri => (texts.get(uri) || '').includes('FLAG') ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }, severity: 1, source: 'stand-in', message: 'this line is flagged' }] : []",
  "process.stdin.on('data', chunk => {",
  '  buf = Buffer.concat([buf, chunk])',
  '  for (;;) {',
  "    const head = buf.indexOf('\\r\\n\\r\\n')",
  '    if (head < 0) return',
  '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.slice(0, head).toString())[1])',
  '    if (buf.length < head + 4 + len) return',
  '    const msg = JSON.parse(buf.slice(head + 4, head + 4 + len).toString())',
  '    buf = buf.slice(head + 4 + len)',
  "    if (msg.method === 'textDocument/didOpen') texts.set(msg.params.textDocument.uri, msg.params.textDocument.text)",
  "    if (msg.method === 'textDocument/didChange') texts.set(msg.params.textDocument.uri, msg.params.contentChanges[msg.params.contentChanges.length - 1].text)",
  "    if (msg.method === 'exit') process.exit(0)",
  '    if (msg.id === undefined) continue',
  "    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1, callHierarchyProvider: manner === 'empty-index', ...(manner === 'publishes-nothing' ? {} : { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } }) } } })",
  "    else if (manner === 'empty-index' && (msg.method === 'textDocument/references' || msg.method === 'textDocument/prepareCallHierarchy')) send({ jsonrpc: '2.0', id: msg.id, result: [] })",
  "    else if (msg.method === 'textDocument/diagnostic' && manner === 'refuses') send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'the stand-in cannot answer' } })",
  "    else if (msg.method === 'textDocument/diagnostic') send({ jsonrpc: '2.0', id: msg.id, result: { kind: 'full', items: flagged(msg.params.textDocument.uri) } })",
  "    else send({ jsonrpc: '2.0', id: msg.id, result: null })",
  '  }',
  '})',
  '',
].join('\n'))

const project = join(scratch, 'project')
const outside = join(scratch, 'outside.zz')
writeFileSync(outside, 'FLAG approved outside file\n')
const many = join(project, 'many')
const few = join(project, 'few')
const dirty = join(project, 'dirty')
const shared = join(project, 'shared')
for (const dir of [many, few, dirty, shared]) mkdirSync(dir, { recursive: true })
writeFileSync(join(shared, 'refused.yy'), 'plain\n')
writeFileSync(join(shared, 'unheard.xx'), 'plain\n')
for (let i = 1; i <= 501; i++) writeFileSync(join(many, `n${String(i).padStart(3, '0')}.zz`), i === 501 ? 'FLAG past the first batch\n' : 'plain\n')
for (const name of ['a.zz', 'b.zz', 'c.zz']) writeFileSync(join(few, name), 'plain\n')
writeFileSync(join(few, 'README.md'), '# not a claimed file\n')
writeFileSync(join(dirty, 'bad.zz'), 'FLAG here\n')

const types = join(project, 'types')
mkdirSync(types)
writeFileSync(join(types, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, declaration: true } }))
const sample = join(types, 'a.ts')
writeFileSync(sample, 'import { good } from "./b"\nexport const value: number = "text"\nexport const missing = unknownName\nexport const dependent: number = good\n')
writeFileSync(join(types, 'b.ts'), 'export const good = 1\n')

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 900)} — ${FIX}`}`)
}

function declarationPaths(): void {
  const root = 'C:/related/packages/api'
  const key = `${root}/tsconfig.json`
  const source = `${root}/src/price.ts`
  const native = source.replaceAll('/', '\\')
  const text = 'export const price = 1'
  const st = new SidecarState(ts, root)
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ configFilePath: key, noLib: true, declaration: true, rootDir: `${root}/src`, outDir: `${root}/out` }),
    getScriptFileNames: () => [native],
    getScriptVersion: () => '1',
    getScriptSnapshot: () => ts.ScriptSnapshot.fromString(text),
    getCurrentDirectory: () => root,
    getDefaultLibFileName: () => '',
    fileExists: name => name === source || name === native,
    readFile: () => text,
  })
  try {
    const project = { key, rootDir: root, service, fileNames: new Set([native]), extraRoots: new Set<string>() }
    const outputs = (file: string) => projectUseInput({ configs: [], positions: [] }, () => ({ st, file, text, project, offset: 0 }), ts.sys.getExecutingFilePath()).outputs
    const expected = `${root}/out/price.d.ts`
    const mixed = outputs(source)
    const windows = outputs(native)
    check('a Windows project finds the declaration output with either source spelling and never for an unlisted file', mixed.join() === expected && windows.join() === expected && !outputs(`${root}/src/other.ts`).length, JSON.stringify({ mixed, windows }))
  } finally {
    service.dispose()
  }
}

const diagnostics = (...paths: string[]): ToolCall => ({ name: 'LspRead', input: { operation: 'diagnostics', paths } })
const diagnosticsOf = (filePath: string): ToolCall => ({ name: 'LspRead', input: { operation: 'diagnostics', filePath } })
const standIn = (extensions: string[], manner?: string): Record<string, unknown> => ({ command: 'node', args: manner === undefined ? [server] : [server, manner], extensionToLanguage: Object.fromEntries(extensions.map(extension => [extension, extension.slice(1)])) })
const servers = { 'stand-in': standIn(['.zz', '.yy', '.xx']), 'stand-in-refuses': standIn(['.yy'], 'refuses'), 'stand-in-publishes-nothing': standIn(['.xx'], 'publishes-nothing') }

async function checkRow(path: string): Promise<string> {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const { runWithCwdOverride } = await import('../../src/platform/files/cwd.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { projectCheck } = await import('../../src/tools/lsp/workspace/check.ts')
  const { lspToolViews } = await import('../../src/screen/tool-views/lsp.tsx')
  const { renderToAnsiStringSettled } = await import('../../src/screen/renderer/staticRender.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
  const context = { getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }), abortController: new AbortController() }
  const runs = () => { throw new Error('a check that cannot run asked to run a command') }
  const checked = await runWithCwdOverride(project, () => projectCheck([path], project, context as never, runs as never))
  const row = lspToolViews.find(view => view.name === 'LspRead')!.renderToolResultMessage!({ operation: 'check', filePath: '', ...checked }, [], { verbose: false })
  const page = React.createElement(AppStateProvider, { initialState: getDefaultAppState(), children: React.createElement(ThemeProvider, { initialState: 'dark', children: row as React.ReactElement }) })
  return stripAnsi(await renderToAnsiStringSettled(page, 100)).replace(/\s+/g, ' ').trim()
}

try {
  declarationPaths()
  let cursor = ''
  const page = (): ToolCall => ({ name: 'LspRead', input: { operation: 'diagnostics', paths: [few], limit: 2, ...(cursor ? { cursor } : {}) } })
  const [, [capped], [mixed], [absent], [whole], [found], [refused, unheard, one], [both], [batch], [refreshed], [single], [first], [last], [invalid], [approved]] = await toolVerdicts(
    [
      { calls: [{ name: 'ToolSearch', input: { query: 'select:LspRead' } }] },
      { calls: [diagnostics(many)] },
      { calls: [diagnostics(few)] },
      { calls: [diagnostics(join(few, 'a.zz'), join(project, 'gone'))] },
      { calls: [diagnostics(join(few, 'a.zz'), join(few, 'b.zz'), join(few, 'c.zz'))] },
      { calls: [diagnostics(dirty)] },
      { calls: [diagnosticsOf(join(shared, 'refused.yy')), diagnosticsOf(join(shared, 'unheard.xx')), diagnosticsOf(join(few, 'a.zz'))] },
      { calls: [diagnostics(shared)] },
      { calls: [diagnostics(types)] },
      { calls: () => {
        writeFileSync(join(types, 'b.ts'), 'export const good = "wrong"\n')
        return [diagnostics(types)]
      } },
      { calls: [diagnosticsOf(sample)] },
      { calls: [page()] },
      { calls: earlier => {
        cursor = /cursor:"([^"]+)"/.exec(earlier.at(-1)?.[0]?.said ?? '')?.[1] ?? ''
        return [page()]
      } },
      { calls: () => {
        writeFileSync(join(few, 'd.zz'), 'plain\n')
        return [page()]
      } },
      { mode: 'default', calls: [diagnostics(outside)] },
    ],
    { cwd: project, answer: 'allow', env: { MERCURY_LSP_SERVERS: JSON.stringify(servers) } },
  )
  check('a cursor continues the original file set without repeating or asserting the earlier page clean', !!cursor && first?.said.includes('2 of 2 file(s) checked') === true && last?.said.includes('1 of 1 file(s) checked') === true && !last.said.includes('all clean') && !last.said.includes('cursor:'), `${first?.said}\n${last?.said}`)
  check('a changed file set invalidates the cursor', invalid?.said.includes('repeat without cursor') === true, invalid?.said)
  check('an approved explicit outside file is checked', approved !== undefined && approved.asked !== null && !approved.refused && approved.said.includes('this line is flagged'), `${approved?.asked} — ${approved?.said}`)
  const diagnosticLines = (text: string | undefined): string => (text ?? '').split('\n').filter(line => /^  (error|warning): types\/a.ts:/.test(line)).join('\n')
  check('a second batch sees an immediate dependency edit in its unchanged importer', refreshed?.said.includes('error: types/a.ts:4:14 mercury-ts 2322') === true, refreshed?.said)
  check('the TS batch reports the same errors, warnings, codes and positions as a document pull', batch?.said.includes('TypeScript project: 2 file(s) checked in batches') === true && diagnosticLines(batch.said).includes('mercury-ts 2322') && diagnosticLines(refreshed?.said) === diagnosticLines(single?.said), `${refreshed?.said}\n${single?.said}`)
  check('diagnostics reaches a finding beyond 500 in the same call', capped !== undefined && !capped.refused && capped.said.includes('501 of 501 file(s) checked') && capped.said.includes('error: many/n501.zz:1:1') && !capped.said.includes('clean'), capped?.said)
  check('the first line counts files missed as well as checked', mixed !== undefined && /^Partial: 3 checked, 1 not checked/.test(mixed.said), mixed?.said)
  check('a folder with a file no server claims: the three claimed files are checked, the fourth is named as not checked, and nothing says all clean', mixed !== undefined && mixed.said.includes('3 of 3 file(s) checked') && !mixed.said.includes('all clean') && mixed.said.includes('1 not claimed by any language server') && mixed.said.includes('README.md'), mixed?.said)
  check('a path that is not there: named as not found, and nothing says all clean', absent !== undefined && absent.said.includes('1 of 1 file(s) checked') && !absent.said.includes('all clean') && absent.said.includes('1 not found or unreadable') && absent.said.includes('gone'), absent?.said)
  check('every path asked for checked and nothing found: all clean', whole !== undefined && !whole.refused && whole.said.includes('3 of 3 file(s) checked') && whole.said.includes('all clean') && !whole.said.includes('Not checked'), whole?.said)
  check('a flagged file: its diagnostic is listed and nothing says clean', found !== undefined && found.said.includes('1 error(s)') && found.said.includes('this line is flagged') && !found.said.includes('clean'), found?.said)
  check('one file, one of its two servers refuses: the answer does not call the file clean and names the server', refused !== undefined && !refused.said.includes('is clean') && refused.said.includes('not known to be clean') && refused.said.includes('stand-in-refuses'), refused?.said)
  check('one file, one of its two servers publishes nothing: the answer does not call the file clean and names the server', unheard !== undefined && !unheard.said.includes('is clean') && unheard.said.includes('not known to be clean') && unheard.said.includes('no report: env:stand-in-publishes-nothing'), unheard?.said)
  check('one file, its only server answers with nothing found: the file is clean', one !== undefined && !one.refused && one.said.includes('a.zz is clean'), one?.said)
  check('a folder of files whose second server did not report: both are partly checked and nothing says all clean', both !== undefined && both.said.includes('2 of 2 file(s) checked (2 of them partly)') && !both.said.includes('all clean') && both.said.includes('partly checked: shared/refused.yy') && both.said.includes('partly checked: shared/unheard.xx — no report from env:stand-in-publishes-nothing'), both?.said)
  const impact = (input: Record<string, unknown> = {}): ToolCall => ({ name: 'LspRead', input: { operation: 'impact', ...input } })
  const checkProject = (path: string): ToolCall => ({ name: 'LspRead', input: { operation: 'check', paths: [path] } })
  const search = { name: 'ToolSearch', input: { query: 'select:LspRead,Transaction,ChangeSet' } }
  const localBin = resolve(dirname(fileURLToPath(import.meta.url)), '../../node_modules/.bin')
  const toolchain = lspToolchain(scratch, localBin + delimiter + (process.env.PATH ?? ''))
  const checkEnv = toolchain.env
  if (existsSync(join(localBin, process.platform === 'win32' ? 'tsc.cmd' : 'tsc'))) {
    const [, [denied]] = await toolVerdicts([{ calls: [search] }, { calls: [checkProject(types)] }], { cwd: project, argv: ['--sovereign', '--block-tools', 'Bash(tsc *)'], env: checkEnv })
    check('a Bash deny rule stops the project compiler even in sovereign mode', !!denied && /not run/i.test(denied.said) && /denied|refused|blocked|not allowed/i.test(denied.said) && !denied.said.includes('TS2322'), denied?.said)
    const [, [direct], [nested]] = await toolVerdicts([
      { calls: [search] },
      { calls: [{ name: 'Bash', input: { command: 'tsc -p tsconfig.json --noEmit --pretty false', cwd: types } }] },
      { calls: [checkProject(types)] },
    ], { cwd: project, argv: ['--mode', 'dontAsk'], env: checkEnv })
    check('an unattended checker cannot do more than the same Bash command', !!direct && !!nested && (!direct.said.includes('TS2322') ? !nested.said.includes('TS2322') && /denied|refused|not run|not allowed/i.test(nested.said) : nested.said.includes('TS2322')), `${direct?.said}\n${nested?.said}`)
    writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({ files: ['ok.ts'] }))
    writeFileSync(join(project, 'ok.ts'), 'export const ok = 1\n')
    const [, , [tsc], [record], [empty]] = await toolVerdicts([
      { calls: [search] },
      { calls: [{ name: 'Write', input: { file_path: join(project, 'changed.txt'), content: 'changed' } }] },
      { calls: [{ name: 'LspRead', input: { operation: 'check', filePath: join(types, 'tsconfig.json') } }] },
      { calls: [{ name: 'Transaction', input: { op: 'status' } }] },
      { calls: [{ name: 'LspRead', input: { operation: 'check', paths: [''] } }] },
    ], { cwd: project, argv: ['--sovereign'], env: checkEnv })
    check('an empty check path does not run the root compiler', !!empty && empty.refused && empty.said.includes('non-empty project path'), empty?.said)
    check('filePath selects the red TypeScript child even with a green root', !!tsc && tsc.said.includes('tsc -p tsconfig.json --noEmit --pretty false') && tsc.said.includes('error: types/a.ts:2:14 tsc TS2322'), tsc?.said)
    check('a failed checker reaches the transaction as a red check', !!record && record.said.includes('tsc') && /RED|failed/.test(record.said), record?.said)
  } else noteProofSkip('workspace-diagnostics', 'tsc is not installed; the TypeScript project checker is not driven')
  const broken = join(project, 'broken')
  const cli = join(broken, 'node_modules', 'pyright', 'index.js')
  mkdirSync(dirname(cli), { recursive: true })
  writeFileSync(join(broken, 'pyrightconfig.json'), '{}')
  writeFileSync(cli, 'console.error("discarded prefix" + ".".repeat(3000) + "compiler unavailable")\nconsole.error("choose a toolchain first")\nprocess.exitCode = 1\n')
  const changed = ['alpha', 'bravo', 'charlie', 'delta'].map(name => ({ op: 'create', file_path: join(types, `${name}.ts`), content: `export const ${name} = 1\n` }))
  const [, , [crash], [crashRecord], [checked], [written], [recent], , [closed]] = await toolVerdicts([
    { calls: [search] },
    { calls: [{ name: 'Write', input: { file_path: join(broken, 'changed.txt'), content: 'new' } }] },
    { calls: [checkProject(broken)] },
    { calls: [{ name: 'Transaction', input: { op: 'status' } }] },
    { calls: [impact()] },
    { calls: [{ name: 'ChangeSet', input: { op: 'apply', changes: changed } }] },
    { calls: [impact()] },
    { calls: [{ name: 'Transaction', input: { op: 'finish', verdict: 'abandoned' } }] },
    { calls: [impact()] },
  ], { cwd: project, argv: ['--sovereign'], env: checkEnv })
  const failure = crash?.said ?? ''
  check('a failed checker without locations leads with failure and shows its last two lines instead of a clean count', failure.startsWith('Check failed.') && failure.includes('(exit 1)') && failure.includes('Last output') && /compiler unavailable\r?\nchoose a toolchain first/.test(failure) && !failure.includes('discarded prefix') && !failure.includes('0 error(s)'), failure)
  check('the transaction is red even when the failed checker reported no locations', !!crashRecord && /pyright/i.test(crashRecord.said) && /RED|failed/.test(crashRecord.said), crashRecord?.said)
  check('a failed check also ends the previous set of transaction changes', !!checked && !checked.refused && checked.said.includes('No changes recorded since the last check'), checked?.said)
  const sources = recent?.said.split('\n').find(line => line.startsWith('Sources:')) ?? ''
  check('impact reads every landed path since the last check, not the three-name summary or the earlier write', !!written && !written.refused && changed.every(row => sources.includes(`types/${basename(row.file_path)}`)) && !sources.includes('changed.txt'), `${recent?.said}\n${written?.said}`)
  check('closing the transaction leaves no earlier paths for impact', !!closed && !closed.refused && closed.said.includes('No open transaction') && !closed.said.includes('delta.ts'), closed?.said)
  const unconfigured = join(project, 'cmake-unconfigured')
  mkdirSync(unconfigured)
  writeFileSync(join(unconfigured, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\nproject(demo C)\nadd_executable(demo main.c)\n')
  const notRun = await checkRow(unconfigured)
  check('a check that could not run never says Found 0 results: its row leads with what did not run and offers the detail', !notRun.includes('Found 0') && notRun.includes('Partial: 0 ran, 1 not run') && notRun.includes('to expand'), `${notRun} — LspResultSummary in src/screen/tool-views/lsp.tsx leads an outcome that is not known with its own first line and offers the detail whenever the result holds more than the row`)
  if (toolchain.rust) {
    const rust = join(project, 'rust')
    for (const name of ['one', 'two']) {
      mkdirSync(join(rust, name, 'src'), { recursive: true })
      writeFileSync(join(rust, name, 'Cargo.toml'), `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`)
    }
    writeFileSync(join(rust, 'Cargo.toml'), '[workspace]\nresolver = "2"\nmembers = ["one", "two"]\n')
    writeFileSync(join(rust, 'one/src/lib.rs'), 'pub fn good() -> u32 { 1 }\n')
    writeFileSync(join(rust, 'two/src/lib.rs'), 'pub mod invoice;\n')
    writeFileSync(join(rust, 'two/src/invoice.rs'), 'pub fn wrong() -> u32 { "text" }\n')
    const [, [cargo]] = await toolVerdicts([{ calls: [search] }, { calls: [checkProject(join(rust, 'one/Cargo.toml'))] }], { cwd: project, argv: ['--sovereign'], env: checkEnv })
    check(`Cargo from one member resolves a sibling module diagnostic from the workspace root (${toolchain.rust})`, !!cargo && /cargo check --workspace --all-targets --message-format\\?=json/.test(cargo.said) && /error: rust\/two\/src\/invoice.rs:1:\d+ rustc E0308/.test(cargo.said), cargo?.said)
  } else noteProofSkip('workspace-diagnostics', 'no usable rustc and cargo in the selected Rust toolchain; the Cargo workspace diagnostic is not driven')
  const python = join(project, 'python')
  mkdirSync(python)
  writeFileSync(join(python, 'pyrightconfig.json'), '{"typeCheckingMode":"standard"}')
  writeFileSync(join(python, 'wrong.py'), 'number: int = "text"\n')
  const roots = [python]
  const go = Bun.which('go') !== null
  if (go) {
    const workspace = join(project, 'modules')
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'go.work'), 'go 1.20\nuse (\n  ./one\n  ./two\n)\n')
    for (const name of ['one', 'two']) {
      mkdirSync(join(workspace, name))
      writeFileSync(join(workspace, name, 'go.mod'), `module example.org/${name}\n\ngo 1.20\n`)
      writeFileSync(join(workspace, name, 'value.go'), `package ${name}\nvar Value int = ${name === 'one' ? '1' : '"two"'}\n`)
    }
    roots.push(workspace)
  }
  const cmake = !!Bun.which('cmake') && !!(Bun.which('c++') || Bun.which('cl'))
  if (cmake) {
    const cpp = join(project, 'cpp')
    mkdirSync(cpp)
    writeFileSync(join(cpp, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.16)\nproject(example LANGUAGES CXX)\nadd_library(sample wrong.cpp)\n')
    writeFileSync(join(cpp, 'wrong.cpp'), 'int value = "text";\n')
    roots.push(cpp)
  }
  const [, , [multiple], [checks]] = await toolVerdicts([
    { calls: [search] },
    { calls: [{ name: 'Write', input: { file_path: join(project, 'other.txt'), content: 'new' } }, ...(cmake ? [{ name: 'Bash', input: { command: 'cmake -S cpp -B cpp/build' } }] : [])] },
    { calls: [{ name: 'LspRead', input: { operation: 'check', paths: roots } }] },
    { calls: [{ name: 'Transaction', input: { op: 'status' } }] },
  ], { cwd: project, argv: ['--sovereign'], env: { ...goProofEnvironment(scratch, join(scratch, 'go-cache'), scratch), ...checkEnv, GOMAXPROCS: '2' } })
  const said = multiple?.said ?? ''
  check('Pyright JSON becomes a one-based diagnostic from a bundled or installed checker', /error: python\/wrong.py:1:\d+ Pyright reportAssignmentType/.test(said), said)
  check('the transaction records the Python type check', !!checks && /pyright/i.test(checks.said) && /RED|failed/.test(checks.said), checks?.said)
  if (go) {
    check('both Go checks reach both modules and report the second module error', (said.split('\n')[0]!.match(/go build /g) ?? []).length === 2 && (said.split('\n')[0]!.match(/go vet /g) ?? []).length === 2 && /error: modules\/two\/value.go:2:\d+ go build/.test(said), said)
    check('the transaction includes build and vet for Go', !!checks && checks.said.includes('go build') && checks.said.includes('go vet'), checks?.said)
  } else noteProofSkip('workspace-diagnostics', 'Go is absent; the Go project checker is not driven')
  if (cmake) check('a configured CMake checker reports a real C++ compile error and records the build', /error: cpp\/wrong.cpp:1:\d+ (cmake|msvc)/.test(said) && checks?.said.includes('cmake --build') === true, `${said}\n${checks?.said}`)
  else noteProofSkip('workspace-diagnostics', 'CMake or a C++ compiler is absent; the C++ project checker is not driven')
  const repo = join(scratch, 'related')
  const put = (path: string, text: string): string => {
    const file = join(repo, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    return file
  }
  put('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'], devDependencies: { vitest: '1' } }))
  put('packages/api/package.json', '{"name":"api"}')
  put('packages/api/tsconfig.json', JSON.stringify({ compilerOptions: { noLib: true, declaration: true, rootDir: 'src', outDir: 'out' }, include: ['src'] }))
  const api = put('packages/api/src/price.ts', 'export function price(value: number) { return value + 1 }\n')
  put('packages/api/out/price.d.ts', 'export declare function price(value: number): number\n')
  put('packages/store/package.json', '{"name":"store","dependencies":{"api":"workspace:*"}}')
  put('packages/store/tsconfig.json', JSON.stringify({ compilerOptions: { noLib: true }, include: ['src', '../api/src'] }))
  put('packages/store/src/cart.ts', 'import { price as cost } from "../../api/src/price"\nexport function total() { return cost(1) }\n')
  put('packages/store/src/cart.test.ts', 'import { price } from "../../api/src/price"\nprice(2)\n')
  put('packages/view/package.json', '{"name":"view"}')
  put('packages/view/tsconfig.json', JSON.stringify({ compilerOptions: { noLib: true }, files: ['../api/out/price.d.ts'], references: [{ path: '../store' }] }))
  put('packages/other/package.json', '{"name":"unrelated"}')
  put('packages/other/src/price.test.ts', 'function price() { return 0 }\nprice()\n')
  put('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n[workspace.dependencies]\nbase = { path = "crates/base" }\n')
  put('crates/base/Cargo.toml', '[package]\nname = "base"\nversion = "0.1.0"\n')
  const rustSource = put('crates/base/src/lib.rs', 'pub fn value() -> i32 { 1 }\n')
  put('crates/service/Cargo.toml', '[package]\nname = "service"\nversion = "0.1.0"\n[dependencies]\nbase.workspace = true\n')
  put('crates/service/tests/amount.rs', 'use base::value;\n')
  put('go.work', 'go 1.20\nuse (\n ./numbers\n ./client\n)\n')
  put('numbers/go.mod', 'module example.org/numbers\n')
  const goSource = put('numbers/n.go', 'package numbers\nconst N = 1\n')
  put('client/go.mod', 'module example.org/client\n')
  put('client/n_test.go', 'package client\nimport "example.org/numbers"\n')
  put('pyproject.toml', '[tool.uv.workspace]\nmembers = ["libs/*"]\n')
  put('libs/api/pyproject.toml', '[project]\nname = "py-base"\n')
  const pythonSource = put('libs/api/src/pricing/total.py', 'def price():\n    return 1\n')
  put('libs/client/pyproject.toml', '[project]\nname = "py-client"\ndependencies = ["py_base>=1"]\n')
  put('libs/client/tests/test_invoice.py', 'from pricing.total import price\n')
  put('CMakeLists.txt', 'add_library(amount amount.cpp)\nadd_executable(invoice invoice.cpp)\ntarget_link_libraries(invoice PRIVATE amount)\nadd_test(NAME totals COMMAND invoice)\n')
  put('build/CMakeCache.txt', '')
  const cppSource = put('amount.cpp', 'int amount() { return 1; }\n')
  put('packages/standalone/package.json', '{"name":"standalone","devDependencies":{"jest":"1"}}')
  const jestSource = put('packages/standalone/price.js', 'export const price = 1\n')
  const jestTest = put('packages/standalone/instead.test.js', 'test("unrelated", () => {})\n')
  const vitestTest = put('packages/api/src/instead.test.ts', 'test("unrelated", () => {})\n')
  const [, [symbol], [file], [other], [jest], [vitest], [empty], , [edited], [inferred], [invalidPaths]] = await toolVerdicts([
    { calls: [search] },
    { calls: [impact({ filePath: api, line: 1, character: 17 })] },
    { calls: [impact({ paths: [api] })] },
    { calls: [impact({ paths: [rustSource, goSource, pythonSource, cppSource] })] },
    { calls: [impact({ paths: [jestSource, jestTest] })] },
    { calls: [impact({ paths: [api, vitestTest] })] },
    { calls: [impact({ filePath: pythonSource, line: 1, character: 5 })] },
    { calls: [{ name: 'Read', input: { file_path: api } }] },
    { calls: [{ name: 'Edit', input: { file_path: api, old_string: 'return value + 1', new_string: 'return value + 2' } }] },
    { calls: [impact()] },
    { calls: [impact({ paths: [] })] },
  ], { cwd: repo, argv: ['--sovereign', '--block-tools', 'Bash'], env: { MERCURY_LSP_SERVERS: JSON.stringify({ native: standIn(['.rs', '.go', '.cpp', '.py'], 'empty-index') }) } })
  check('impact without paths reads a live transaction and finds the changed API caller and tests without Bash', !!edited && !edited.refused && !!inferred && !inferred.refused && inferred.said.includes('Sources: packages/api/src/price.ts') && inferred.said.includes('caller total') && inferred.said.includes('vitest related --run'), `${inferred?.said}\n${edited?.said}`)
  check('an explicitly empty path list does not silently select transaction changes', invalidPaths?.refused === true && !invalidPaths.said.includes('caller total'), invalidPaths?.said)
  const reach = symbol?.said ?? ''
  check('a symbol reaches an aliased caller and its test in a separate TypeScript program', reach.includes('caller total') && reach.includes('packages/store/src/cart.ts:2:') && reach.includes('Tests with symbol uses: packages/store/src/cart.test.ts'), reach)
  check('impact names a top-level call once beside its relative location and keeps a named caller', reach.includes('caller top level — packages/store/src/cart.test.ts:2:1') && reach.includes('caller total — packages/store/src/cart.ts:2:') && !reach.includes('cart.test.ts — packages/store/src/cart.test.ts'), reach)
  check('the graph includes a transitive project reference, marks declarations-only and excludes unrelated same-name tests', reach.startsWith('Partial:') && reach.includes('Dependent packages (transitive): store, view') && reach.includes('declarations only') && !reach.includes('unrelated') && !reach.includes('other/src/price'), reach)
  check('a file selects the native related-test command without using Bash', !!file && !file.refused && file.said.includes('vitest related --run') && file.said.includes('packages/api/src/price.ts'), file?.said)
  check('Jest keeps the changed test alongside its related source search', !!jest && jest.said.includes('jest --findRelatedTests ./price.js') && jest.said.includes('jest --runTestsByPath ./instead.test.js'), jest?.said)
  check('Vitest keeps the changed test alongside its related source search from the workspace root', !!vitest && vitest.said.includes('vitest related --run ./packages/api/src/price.ts') && vitest.said.includes('vitest run ./packages/api/src/instead.test.ts'), vitest?.said)
  check('an empty server report leaves the dependency-only package unread and keeps its candidate test', !!empty && empty.said.startsWith('Partial: 1 of 1') && empty.said.split('\n')[0]!.includes('1 dependent package(s), 1 not read') && empty.said.includes('Dependencies only (not read): py-client') && empty.said.includes('python -m pytest ./tests/test_invoice.py'), empty?.said)
  const cross = other?.said ?? ''
  check('an inherited Cargo dependency selects the dependent package and its integration test', cross.includes('cargo test -p base -p service') && cross.includes('crates/service/tests/amount.rs'), cross)
  check('a go.work test import without a require selects the consumer package', cross.includes('example.org/client') && cross.includes('client/n_test.go') && cross.includes('go test .'), cross)
  check('uv dependencies and src imports select the exact Python test', cross.includes('py-client') && cross.includes('python -m pytest ./tests/test_invoice.py'), cross)
  check('literal CMake linkage reaches the matching CTest selection and says what it cannot see', cross.includes('invoice') && cross.includes('ctest -R') && cross.includes('totals') && cross.includes('literal CMake'), cross)
  if (toolchain.rust && toolchain.available('rust-analyzer', ['--version'])) {
    put('crates/service/src/lib.rs', 'pub fn invoice() -> i32 { base::value() }\n')
    put('rust-analyzer.toml', 'cachePriming.enable = false\n')
    put('rust-project.json', JSON.stringify({ crates: [
      { display_name: 'base', root_module: 'crates/base/src/lib.rs', edition: '2021', deps: [], cfg: [] },
      { display_name: 'service', root_module: 'crates/service/src/lib.rs', edition: '2021', deps: [{ crate: 0, name: 'base' }], cfg: [] },
    ] }))
    const question = impact({ filePath: rustSource, line: 1, character: 8 })
    const [, [cold], [warm]] = await toolVerdicts([{ calls: [search] }, { calls: [question] }, { calls: [question] }], { cwd: repo, argv: ['--sovereign', '--block-tools', 'Bash'], env: checkEnv })
    const sawCall = (text = ''): boolean => text.includes('caller invoice') && text.includes('crates/service/src/lib.rs:1:') && text.includes('1 dependent package(s), 0 not read')
    check('the first and next Rust impact reads both reach the caller in another crate', sawCall(cold?.said) && sawCall(warm?.said), `${cold?.said}\n${warm?.said}`)
  } else noteProofSkip('workspace-diagnostics', 'no usable rust-analyzer and Cargo toolchain; Rust impact is not driven')
  const marker = join(scratch, 'reader.pid')
  const hold = join(scratch, 'hold')
  const shim = join(scratch, 'observed-typescript.cjs')
  writeFileSync(shim, [
    `const fs = require('node:fs')`,
    `if (process.argv.includes('--project-uses')) {`,
    `  fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid))`,
    `  if (fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000)`,
    `}`,
    `module.exports = require(${JSON.stringify(require.resolve('typescript'))})`,
  ].join('\n'))
  const client = createLSPClient('mercury-ts')
  try {
    await client.start(nodeBinPath(), [builtDist(), '--lsp-ts-sidecar'], { cwd: repo, env: { ...process.env, MERCURY_CONFIG_DIR: join(scratch, 'sidecar') } })
    await client.initialize({ processId: process.pid, rootUri: pathToFileURL(repo).href, capabilities: {}, initializationOptions: { typescriptPath: shim } })
    const textDocument = { uri: pathToFileURL(api).href }
    const position = { line: 0, character: 16 }
    const configs = [join(repo, 'packages/store/tsconfig.json')]
    for (const mode of ['answer', 'cancellation', 'deadline', 'parent loss']) {
      rmSync(marker, { force: true })
      if (mode !== 'answer') writeFileSync(hold, mode)
      const source = new CancellationTokenSource()
      let settled = false
      const result = client.sendRequest<ProjectUseReport[]>('mercury/projectUses', { textDocument, positions: [position], configs }, source.token).finally(() => { settled = true })
      await untilAsync(() => settled || existsSync(marker) && !!readFileSync(marker, 'utf8'), 10_000, 20)
      const pid = existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : 0
      if (mode === 'parent loss') {
        const parent = client.pid
        const held = !!parent && pid > 0 && pid !== parent && !settled && listedCommandLine(pid).includes('--project-uses')
        if (held) {
          void result.catch(() => undefined)
          process.kill(parent, 'SIGKILL')
        }
        const gone = held && await untilAsync(() => processGone(pid), 3_000, 25)
        const reader = pid > 0 ? listedCommandLine(pid) : ''
        if (held && !gone && reader.includes('--project-uses')) process.kill(pid, 'SIGKILL')
        check('a held TypeScript reader dies with a sidecar killed without shutdown', gone && !reader, `reader ${pid}, held ${held}, gone ${gone}`)
        source.dispose()
        break
      }
      if (mode === 'cancellation' && pid) {
        const hover = await client.sendRequest('textDocument/hover', { textDocument, position })
        check('the sidecar answers hover while the project read is held', !!hover && !settled && listedCommandLine(pid).includes('--project-uses'), `reader ${pid}, hover ${JSON.stringify(hover)}`)
        source.cancel()
      }
      const [report] = await withDeadline(result, 12_000, () => { throw new Error(`project read did not end after ${mode}`) })
      source.dispose()
      const answered = mode === 'answer' ? report?.status === 'read' : report?.status === 'not read' && report.reason === (mode === 'cancellation' ? 'cancelled' : 'time limit')
      check(`the dependent TypeScript reader is gone after ${mode}`, answered && pid > 0 && pid !== client.pid && processGone(pid) && !listedCommandLine(pid), `reader ${pid}, sidecar ${client.pid}, ${JSON.stringify(report)}`)
    }
  } finally {
    await client.stop()
  }
} finally {
  removeScratch(scratch)
}
console.log(`diagnostics name what they checked: ${failures} failed`)
process.exit(failures ? 1 : 0)
