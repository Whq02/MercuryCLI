#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { armScratch, check, cleanup, FAILING_SERVER, FAKE_SERVER, finish, fixtureServer, openToolDoor, section, TS_PROBE_FILES, writeProject } from './lspProofDoor.ts'

console.log('prove-lsp-failure-words — every LSP tool failure the model receives says what happened and what helps')
console.log('  which server, for which language; why it could not answer (its own last line, the timeout, no typescript,')
console.log('  invalid arguments); the result carries isError on a real failure; the collapsed line shows the cause;')
console.log('  nothing in the words invites a blind retry')

const scratch = armScratch('lsp-failure-words')
const project = writeProject(scratch, 'project', TS_PROBE_FILES)
const lib = path.join(project, 'lib.ts')
const main = path.join(project, 'main.ts')
const pidFile = path.join(scratch, 'pids')
const spawns = (): number => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).length : 0)
const retryWords = /backing off|retry|re-run|try again/i

type Door = Awaited<ReturnType<typeof openToolDoor>>
async function withServer(mode: string, extra: Record<string, unknown>, body: (door: Door) => Promise<void>): Promise<void> {
  process.env.MERCURY_LSP_SERVERS = JSON.stringify({
    ...fixtureServer('fixture-ts', FAILING_SERVER, { FAILING_LSP_MODE: mode, FAILING_LSP_PID_FILE: pidFile }, '.ts', 'typescript', extra),
  })
  const door = await openToolDoor(project)
  try {
    await body(door)
  } finally {
    await door.close()
  }
}

section('§1 the server refuses to start: the words name the server, the language, its own reason and what helps')
await withServer('refuse-initialize', {}, async door => {
  const before = spawns()
  const out = await door.drive({ operation: 'diagnostics', paths: [lib, main] })
  check('the result is an error (isError true)', out.isError === true, out.text.slice(0, 200))
  check('the outcome is failed', (out.data as { outcome?: string } | null)?.outcome === 'failed', JSON.stringify(out.data?.outcome))
  check('it says nothing was checked', /^0 of 2 file\(s\) checked/.test(out.text), out.text.split('\n')[0] ?? '')
  check('it names the server and its language', /the TypeScript language server \(env:fixture-ts\)/.test(out.text), out.text)
  check('it says the server did not start, with the server’s own reason', /did not start: no resolvable 'typescript' package from workspace root \/fixture-project/.test(out.text), out.text)
  check('it says what helps: install typescript, or the project’s own type check', /What helps: install typescript in the project \(npm install -D typescript\), or check the files with npm run typecheck/.test(out.text), out.text)
  check('it does not invite a retry', !retryWords.test(out.text), out.text)
  check('one spawn served the whole call (the second file did not respawn)', spawns() - before === 1, `spawns=${spawns() - before}`)
  const single = await door.drive({ operation: 'diagnostics', filePath: lib })
  check('the single-file diagnostics op says the same: not checked, the server, the reason, what helps', single.isError === true && /lib\.ts was not checked: Not tried: the TypeScript language server \(env:fixture-ts\) did not start 1 time in a row — no resolvable/.test(single.text) && /What helps: install typescript/.test(single.text), single.text)
  const definition = await door.drive({ operation: 'goToDefinition', filePath: main, line: 2, character: 14 })
  check('a base operation says it was not run, the server and the reason', definition.isError === true && /Not tried: the TypeScript language server \(env:fixture-ts\) did not start 1 time in a row — no resolvable/.test(definition.text) && /first call after/.test(definition.text), definition.text)
})

section('§2 the server exits before it answers: its own last line is the reason')
await withServer('exit-before-initialize', {}, async door => {
  const out = await door.drive({ operation: 'diagnostics', paths: [lib] })
  check('isError true', out.isError === true)
  check('the words carry the server’s own last line', /server said: fixture-ts: the typescript compiler is missing from this machine/.test(out.text), out.text)
  check('…and say it exited rather than started', /did not start: exited/.test(out.text), out.text)
  check('no retry invitation', !retryWords.test(out.text), out.text)
})

section('§3 the server never answers initialize: the words say it timed out, in seconds')
await withServer('never-initialize', { startupTimeout: 700 }, async door => {
  const t0 = Date.now()
  const out = await door.drive({ operation: 'diagnostics', paths: [lib] })
  const elapsed = Date.now() - t0
  check('isError true', out.isError === true)
  check(`the call settled at the startup budget (${elapsed} ms)`, elapsed >= 600 && elapsed < 6000)
  check('the words say it did not start within 0.7 s', /did not start: did not start within 0\.7 s|did not start within 0\.7 s/.test(out.text), out.text)
  check('the remedy is the project type check (installing a package is not claimed to fix a timeout)', /check the files with npm run typecheck/.test(out.text) && !/install typescript/.test(out.text), out.text)
})

section('§4 the server starts but refuses the diagnostic request: the method and its reason')
await withServer('refuse-diagnostics', {}, async door => {
  const out = await door.drive({ operation: 'diagnostics', paths: [lib, main] })
  check('isError true', out.isError === true)
  check('the words name the request and the server’s reason', /did not answer textDocument\/diagnostic: .*fixture compiler failure/.test(out.text), out.text)
  check('no retry invitation', !retryWords.test(out.text), out.text)
})

section('§5 the request times out: the words say so in seconds, and nothing invites a retry')
await withServer('never-answer-diagnostics', { requestTimeout: 700 }, async door => {
  const out = await door.drive({ operation: 'diagnostics', filePath: lib })
  check('isError true', out.isError === true)
  check('the words say the server got no answer within 0.7 s', /did not answer textDocument\/diagnostic: got no answer within 0\.7s/.test(out.text), out.text)
  check('no retry invitation (the old sentence said "retry, or restart it")', !retryWords.test(out.text), out.text)
})

section('§6 no server claims the files: the words say why and what would provide one')
{
  process.env.MERCURY_LSP_SERVERS = JSON.stringify(fixtureServer('other', FAKE_SERVER, { FAKE_LSP_MODE: 'normal' }, '.fake', 'fake'))
  const door = await openToolDoor(project)
  const out = await door.drive({ operation: 'diagnostics', paths: [lib, main] })
  check('isError true (red on the base: "No claimed files to check — every path was unclaimed or unreadable", isError false)', out.isError === true, out.text)
  check('it names the extension and the files', /no language server claims '\.ts' files in this session \(lib\.ts, main\.ts\)/.test(out.text), out.text)
  check('it says what helps: install typescript, or the project’s own type check', /What helps: install typescript in the project \(npm install -D typescript\), or check the files with npm run typecheck/.test(out.text), out.text)
  const single = await door.drive({ operation: 'diagnostics', filePath: lib })
  check('the single-file op says not checked, with the same help', single.isError === true && /lib\.ts was not checked: no language server claims '\.ts' files/.test(single.text) && /What helps: install typescript/.test(single.text), single.text)
  const missing = await door.drive({ operation: 'diagnostics', paths: [path.join(project, 'absent.ts')] })
  check('a path that does not exist is named as not found', missing.isError === true && /absent\.ts: not found or unreadable/.test(missing.text), missing.text)
  mkdirSync(path.join(project, 'my.app'), { recursive: true })
  writeFileSync(path.join(project, 'my.app', 'Makefile'), 'all:\n\techo hi\n')
  writeFileSync(path.join(project, 'Main.TS'), 'export const main = 1\n')
  const noExtension = await door.drive({ operation: 'hover', filePath: path.join(project, 'my.app', 'Makefile'), line: 1, character: 1 })
  check('a file with no extension under a dotted folder is named by its basename, never by the dot in the folder name (".app/Makefile")', noExtension.isError === true && /no language server claims 'Makefile' files in this session/.test(noExtension.text) && !noExtension.text.includes('.app/'), noExtension.text)
  const upper = await door.drive({ operation: 'hover', filePath: path.join(project, 'Main.TS'), line: 1, character: 14 })
  check('an upper-case extension is lower-cased, so the TypeScript help still applies', upper.isError === true && /no language server claims '\.ts' files in this session/.test(upper.text) && /What helps: install typescript/.test(upper.text), upper.text)
  await door.close()
}

section('§7 invalid arguments: the cause, the valid shape, and that the same arguments will fail again')
{
  const door = await openToolDoor(project)
  const verdict = await door.drive({ operation: 'diagnostics' })
  check('refused', verdict.isError)
  check('the first words name the operation and the missing choice', /diagnostics requires paths/.test(verdict.text) && /neither was given/.test(verdict.text), verdict.text)
  check('the valid shape is spelled out', verdict.text.includes('{"operation":"diagnostics","paths":["/absolute/path/a.ts","/absolute/path/src"]}'), verdict.text)
  check('the refusal says no server was asked', verdict.text.includes('Nothing was sent to a language server.'), verdict.text)
  const rename = await door.driveNamed('LspRename', { filePath: lib, line: 1, character: 14 })
  check('rename without newName: the schema names the required argument', rename.isError && /required parameter `newName` is missing/.test(rename.text), rename.text)
  const typed = await door.drive({ operation: 'diagnostics', paths: 42 })
  check('a wrong type keeps its detail', typed.isError && /paths/.test(typed.text) && /array/.test(typed.text), typed.text)
  await door.close()
}

section('§8 the screen: the collapsed line shows the cause, and a failed result shows its words, not a count')
{
  const { enableConfigs } = await import(path.join(import.meta.dir, '../../src/platform/config/globalConfig.ts'))
  enableConfigs()
  const React = (await import('react')).default
  const { renderToString } = await import(path.join(import.meta.dir, '../../src/screen/renderer/staticRender.tsx'))
  const { renderToolUseErrorMessage, renderToolResultMessage } = await import(path.join(import.meta.dir, '../../src/tools/lsp/rows.tsx'))
  const tagged = '<tool_use_error>diagnostics requires paths (up to 500 files or directories) or filePath for one file; neither was given. Example: {"operation":"diagnostics","paths":["/absolute/path/a.ts","/absolute/path/src"]}. Nothing was sent to a language server.</tool_use_error>'
  const collapsed = await renderToString(React.createElement(React.Fragment, null, renderToolUseErrorMessage(tagged, { verbose: false })), 160)
  check('the collapsed error line names the cause', /LspRead: diagnostics requires paths/.test(collapsed), collapsed)
  check('…and no longer says the bare "LSP operation failed"', !/LSP operation failed/.test(collapsed), collapsed)
  const executorError = '<tool_use_error>LSP failed (issue):\nThe parameter `frobnicate` was not expected</tool_use_error>'
  const unknownKey = await renderToString(React.createElement(React.Fragment, null, renderToolUseErrorMessage(executorError, { verbose: false })), 200)
  check('an unknown-key refusal shows the key on one line', /frobnicate/.test(unknownKey) && !/\n\s*\n/.test(unknownKey.trim()), unknownKey)
  const failed = { operation: 'diagnostics', result: '0 of 2 file(s) checked — 0 error(s), 0 warning(s) in 0 file(s), 2 not checked\n  not checked: lib.ts — the TypeScript language server (env:fixture-ts) did not start: no resolvable typescript', filePath: '', resultCount: 0, fileCount: 2, outcome: 'failed' as const }
  const row = await renderToString(React.createElement(React.Fragment, null, renderToolResultMessage(failed as never, undefined, { verbose: false })), 160)
  check('a failed result shows its first line (red on the base: "Found 0 diagnostics")', /0 of 2 file\(s\) checked/.test(row) && !/Found 0/.test(row), row)
  check('…under the failed badge', /failed/.test(row), row)
}

section('§9 the healthy path is untouched: a server that answers gives diagnostics with no error')
await withServer('fail-then-ok', { env: { FAILING_LSP_MODE: 'fail-then-ok', FAILING_LSP_FAIL_TIMES: '0', FAILING_LSP_PID_FILE: pidFile } }, async door => {
  const out = await door.drive({ operation: 'diagnostics', paths: [lib, main] })
  check('isError false', out.isError === false, out.text)
  check('both files checked, one error found', /^2 of 2 file\(s\) checked — 1 error\(s\)/.test(out.text), out.text)
  check('the fixture’s diagnostic is listed', /main\.ts:2:14 fixture-ts 2322/.test(out.text), out.text)
})

section('a large refactor checks each file once in bounded parallel pulls, reporting in path order')
await withServer('slow-diagnostics', {}, async door => {
  const names = Array.from({ length: 120 }, (_, i) => `${String(i).padStart(3, '0')}.ts`)
  const bulk = writeProject(project, 'bulk', Object.fromEntries(names.map(name => [name, 'export {}\n'])))
  const start = performance.now()
  for (let i = 0; i < 100; i += 50) {
    await door.drive({ operation: 'diagnostics', paths: names.slice(i, i + 50).map(name => path.join(bulk, name)) })
  }
  console.log(`  100 files (two 50-file batches): ${Math.round(performance.now() - start)} ms`)
  const scan = await door.drive({ operation: 'diagnostics', paths: [bulk, path.join(bulk, names[0]!)] })
  const rows = [...scan.text.matchAll(/bulk\/(\d+\.ts):2:14 fixture-ts 2322 pending (\d+)/g)]
  const peak = Math.max(...rows.map(row => Number(row[2])))
  check('120 exact findings despite overlapping paths', !scan.isError && scan.text.startsWith('120 of 120 file(s) checked — 120 error(s)') && JSON.stringify(rows.map(row => row[1])) === JSON.stringify(names), scan.text.slice(0, 350))
  check('the server saw simultaneous but bounded pulls', peak > 1 && peak <= 8, `peak ${peak}`)
})

section('command-backed actions send edits through the same transaction as literal edits')
process.env.MERCURY_LSP_SERVERS = JSON.stringify(fixtureServer('command', FAILING_SERVER, { FAILING_LSP_MODE: 'command-action' }, '.ts', 'typescript'))
{
  const door = await openToolDoor(project, 'LspCodeAction')
  try {
    const initial = readFileSync(lib, 'utf8')
    const select = { filePath: lib, line: 1, character: 1, actionIndex: 0 }
    const resolved = await door.drive({ ...select, actionIndex: 3 })
    check('command-bearing literals resolve to edits without data or an executable command', typeof resolved.data?.plan === 'string' && resolved.text.includes('// resolved') && readFileSync(lib, 'utf8') === initial, resolved.text)
    const preview = await door.drive(select)
    if (process.platform === 'win32' || (process.platform === 'linux' && /write confinement unavailable/.test(preview.text))) {
      check('unavailable write confinement fails closed', preview.isError && /write confinement unavailable/.test(preview.text), preview.text)
    } else {
      check('preview captures the reverse request and writes nothing', typeof preview.data?.plan === 'string' && readFileSync(lib, 'utf8') === initial, preview.text)
      const unread = await door.drive({ ...select, apply: true })
      check('an unread command target is refused without a write', /read-before-edit/.test(unread.text) && readFileSync(lib, 'utf8') === initial, unread.text)
      const stale = await door.drive({ ...select, apply: true, plan: 'lsp-stale' })
      check('a stale command plan writes nothing', /no longer matches/.test(stale.text) && readFileSync(lib, 'utf8') === initial, stale.text)
      for (const apply of [false, true]) {
        const double = await door.drive({ ...select, actionIndex: 2, apply, plan: preview.data?.plan })
        check(`two reverse edits are refused before either write, apply=${apply}`, /multiple workspace edits/.test(double.text) && readFileSync(lib, 'utf8') === initial, double.text)
      }
      const applied = await door.drive({ ...select, apply: true, plan: preview.data?.plan })
      check('the previewed command edit applies through the transaction', applied.data?.applied === true && readFileSync(lib, 'utf8') === '// fixed\n' + initial, applied.text)
      const none = await door.drive({ ...select, actionIndex: 1 })
      check('command with no reverse request is reported honestly', /emitted no workspace edit/.test(none.text), none.text)
    }
    check('the server cannot write an unreviewed neighbouring file', !existsSync(path.join(project, 'unreviewed.txt')))
    const { bwrapReadOnlyArgs, classifyBwrapStartFailure } = await import(path.join(import.meta.dir, '../../src/integrations/lsp/readOnlyLspLaunch.ts'))
    const modernBwrap = bwrapReadOnlyArgs('tsserver', ['--stdio'], true)
    check('bubblewrap >=0.8 argv pairs --disable-userns with --unshare-user and keeps read-only confinement', modernBwrap.includes('--unshare-all') && modernBwrap.includes('--unshare-user') && modernBwrap.includes('--disable-userns') && modernBwrap.includes('--ro-bind') && modernBwrap.includes('--seccomp') && modernBwrap.includes('--cap-drop'), modernBwrap.join(' '))
    const legacyBwrap = bwrapReadOnlyArgs('tsserver', ['--stdio'], false)
    check('bubblewrap <0.8 argv omits --disable-userns and keeps --unshare-all, --ro-bind, --cap-drop, --seccomp', legacyBwrap.includes('--unshare-all') && !legacyBwrap.includes('--disable-userns') && legacyBwrap.includes('--ro-bind') && legacyBwrap.includes('--seccomp') && legacyBwrap.includes('--cap-drop'), legacyBwrap.join(' '))
    const bwrapDenied = classifyBwrapStartFailure('LSP server ts:code-action crashed with exit code 1 — server said: bwrap: No permissions to create new namespace')
    check('a bubblewrap failure before the server starts maps to write confinement unavailable', bwrapDenied !== null && /write confinement unavailable: bwrap: No permissions/.test(bwrapDenied.message), bwrapDenied?.message ?? 'null')
    check('a normal language-server crash is not reclassified as a bubblewrap refusal', classifyBwrapStartFailure('LSP server ts:code-action crashed with exit code 1 — server said: fixture-ts: missing compiler') === null)
  } finally { await door.close() }
}

cleanup(scratch)
finish('prove-lsp-failure-words')
