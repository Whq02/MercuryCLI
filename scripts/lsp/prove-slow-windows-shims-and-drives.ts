#!/usr/bin/env bun
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtDist } from '../lib/builtProduct.ts'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'
import { executionAlias, spawnCensus } from '../lib/executionAlias.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const PROOF = 'prove-slow-windows-shims-and-drives'
if (process.platform !== 'win32') skipProof(PROOF, 'drive letters, .cmd and .bat programs and App Execution Aliases are Windows only')
const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const LAUNCH = 'startClient in src/integrations/lsp/LSPClient.ts starts every server through spawnPlanOf in src/platform/processes/spawnPlan.ts, which runs a .cmd or .bat program through one quoted cmd.exe line, and finds the program on the PATH the server is given, a relative entry or command read from the folder the server starts in'
const IDENTITY = 'normalizeWorkspaceEdit in src/integrations/lsp/workspaceEditApply.ts gives a file URI that names a Windows drive one spelling, and runLspOperation in src/tools/lsp/call.ts hands the operations their paths with an upper-case drive'
const DOCUMENT = 'LSPServerManager in src/integrations/lsp/LSPServerManager.ts names every document by documentUri in src/platform/host-os/paths.ts, so a path spelled with a lower-case drive and the same path with an upper-case drive are one document with one version sequence'
const PYTHON = 'probeRoad in src/integrations/ide/pythonProject.ts probes a .bat or .cmd Python through spawnPlanOf and keeps the interpreter it reports, and asks storePythonInstallerAlias in src/platform/host-os/programs.ts before it starts any other candidate'

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'windows-shims-')))
const drive = scratch[0]!.toUpperCase()
const lower = (path: string): string => path.replace(/^[A-Za-z]:/, `${drive.toLowerCase()}:`)
const upper = (path: string): string => path.replace(/^[A-Za-z]:/, `${drive}:`)
const project = join(scratch, 'My Projét [lsp] (one)')
const serverHome = join(scratch, 'stand in (server)')
const shims = join(scratch, 'py shims')
const stage = join(scratch, 'aliases')
const sub = join(project, 'sub dir')
const parentBin = join(project, 'bin')
const childBin = join(sub, 'bin')
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: string, hint: string): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} | ${hint}`}`)
}

try {
  for (const dir of [project, serverHome, shims, stage, parentBin, childBin]) mkdirSync(dir, { recursive: true })
  const log = join(serverHome, 'events.jsonl')
  const script = join(serverHome, 'stand-in.cjs')
  writeFileSync(script, String.raw`const fs = require('fs')
const { dirname } = require('path')
const { fileURLToPath } = require('url')
const home = (process.env.STAND_IN_HOME || dirname(process.execPath)).replace(/[\\/]+$/, '')
const texts = new Map()
let buf = Buffer.alloc(0)
const send = msg => { const body = Buffer.from(JSON.stringify(msg)); fs.writeSync(1, 'Content-Length: ' + body.length + '\r\n\r\n'); fs.writeSync(1, body) }
const lower = uri => uri.replace(/^file:\/\/\/([A-Za-z]):/, (_, letter) => 'file:///' + letter.toLowerCase() + ':')
const encoded = uri => { const path = fileURLToPath(uri).replace(/\\/g, '/'); return 'file:///' + path[0].toLowerCase() + '%3A' + path.slice(2).split('/').map(part => encodeURIComponent(part).replace(/[()!'*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/') }
const spans = (text, word) => text.split('\n').flatMap((line, i) => [...line.matchAll(new RegExp('\\b' + word + '\\b', 'g'))].map(m => ({ start: { line: i, character: m.index }, end: { line: i, character: m.index + word.length } })))
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    const head = buf.indexOf('\r\n\r\n')
    if (head < 0) return
    const len = Number(/Content-Length: (\d+)/i.exec(buf.slice(0, head).toString())[1])
    if (buf.length < head + 4 + len) return
    const msg = JSON.parse(buf.slice(head + 4, head + 4 + len).toString())
    buf = buf.slice(head + 4 + len)
    if (/^textDocument\/did/.test(msg.method)) fs.appendFileSync(__LOG__, JSON.stringify({ m: msg.method, uri: msg.params.textDocument.uri, v: msg.params.textDocument.version, home }) + '\n')
    if (msg.method === 'textDocument/didOpen') texts.set(msg.params.textDocument.uri, msg.params.textDocument.text)
    if (msg.method === 'textDocument/didChange') texts.set(msg.params.textDocument.uri, msg.params.contentChanges[msg.params.contentChanges.length - 1].text)
    if (msg.method === 'exit') process.exit(0)
    if (msg.id === undefined) continue
    const uri = msg.params && msg.params.textDocument && msg.params.textDocument.uri
    const text = texts.get(uri) || ''
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1, renameProvider: true, codeActionProvider: true } } })
    else if (msg.method === 'textDocument/rename') {
      const at = msg.params.position, word = /\w+/.exec(text.split('\n')[at.line].slice(at.character))[0]
      const [first, ...rest] = spans(text, word).map(range => ({ range, newText: msg.params.newName }))
      send({ jsonrpc: '2.0', id: msg.id, result: { changes: { [encoded(uri)]: [first], [lower(uri)]: rest } } })
    } else if (msg.method === 'textDocument/codeAction') {
      const r = msg.params.range, line = text.split('\n')[r.start.line] || '', picked = line.slice(r.start.character, r.end.character), indent = /^\s*/.exec(line)[0]
      send({ jsonrpc: '2.0', id: msg.id, result: picked ? [{ title: 'Extract into variable', kind: 'refactor.extract', edit: { changes: { [lower(uri)]: [{ range: { start: { line: r.start.line, character: 0 }, end: { line: r.start.line, character: 0 } }, newText: indent + 'let var_name = ' + picked + ';\n' }, { range: r, newText: 'var_name' }] } } }] : [] })
    } else send({ jsonrpc: '2.0', id: msg.id, result: null })
  }
})
`.replace('__LOG__', JSON.stringify(log)))
  const wrapper = `@echo off\r\nset "STAND_IN_HOME=%~dp0"\r\n"${nodeBinPath()}" "${script}" %*\r\n`
  writeFileSync(join(serverHome, 'stand-in.cmd'), wrapper)
  for (const bin of [childBin, parentBin]) {
    writeFileSync(join(bin, 'both-cmd.cmd'), wrapper)
    copyFileSync(nodeBinPath(), join(bin, 'both-exe.exe'))
  }
  writeFileSync(join(childBin, 'only-cmd.cmd'), wrapper)
  copyFileSync(nodeBinPath(), join(childBin, 'only-exe.exe'))
  for (const folder of [sub, parentBin]) {
    writeFileSync(join(folder, 'twin-cmd.cmd'), wrapper)
    copyFileSync(nodeBinPath(), join(folder, 'twin-exe.exe'))
  }
  writeFileSync(join(sub, 'here-cmd.cmd'), wrapper)
  copyFileSync(nodeBinPath(), join(sub, 'here-exe.exe'))

  const notes = join(project, 'notes.zz')
  const lib = join(project, 'lib.rs')
  const single = join(project, 'single.py')
  const twice = join(project, 'twice.zz')
  const again = join(project, 'again.zz')
  writeFileSync(notes, 'alpha beta alpha\n')
  writeFileSync(lib, 'pub fn plus(x: i32) -> i32 {\n    x + 1\n}\n\npub fn total(a: i32) -> i32 {\n    plus(a + 3)\n}\n')
  writeFileSync(single, 'def twice(x):\n    return x * 2\n')
  writeFileSync(twice, 'one two\n')
  writeFileSync(again, 'red green\n')
  const launches = [
    { label: 'a bare .cmd found only through a relative PATH entry (.\\bin) of the folder the server starts in', ext: '.ca', config: { command: 'only-cmd', env: { PATH: '.\\bin' } } },
    { label: 'a bare .cmd on a relative PATH entry (bin) that both the server folder and the folder Mercury runs in hold', ext: '.cb', config: { command: 'both-cmd', env: { PATH: 'bin' } } },
    { label: 'a bare .cmd on an absolute PATH entry', ext: '.cc', config: { command: 'only-cmd', env: { PATH: childBin } } },
    { label: 'a .cmd named by a path relative to the server folder (.\\bin\\only-cmd.cmd)', ext: '.cd', config: { command: '.\\bin\\only-cmd.cmd' } },
    { label: 'a bare .cmd whose env holds Path for the outer bin and PATH for ./bin, of which Node passes PATH', ext: '.ce', config: { command: 'both-cmd', env: { Path: parentBin, PATH: './bin' } } },
    { label: 'a bare .exe found only through a relative PATH entry (./bin) of the folder the server starts in', ext: '.ea', config: { command: 'only-exe', args: [script], env: { PATH: './bin' } } },
    { label: 'a bare .exe on a relative PATH entry (.\\bin) that both the server folder and the folder Mercury runs in hold', ext: '.eb', config: { command: 'both-exe', args: [script], env: { PATH: '.\\bin' } } },
    { label: 'a bare .exe on an absolute PATH entry', ext: '.ec', config: { command: 'only-exe', args: [script], env: { PATH: childBin } } },
    { label: 'an .exe named by a path relative to the server folder (./bin/only-exe.exe)', ext: '.ed', config: { command: './bin/only-exe.exe', args: [script] } },
    { label: 'a bare .exe whose env holds Path for the outer bin and PATH for bin, of which Node passes PATH', ext: '.ee', config: { command: 'both-exe', args: [script], env: { Path: parentBin, PATH: 'bin' } } },
  ].map(launch => ({ ...launch, file: join(sub, `case${launch.ext}`) }))
  const controls = [
    { label: 'a bare .cmd that only the server folder itself holds, on no PATH entry', ext: '.cf', config: { command: 'here-cmd', env: { PATH: parentBin } } },
    { label: 'a bare .cmd that the server folder itself and a PATH entry (the outer bin) both hold', ext: '.cg', config: { command: 'twin-cmd', env: { PATH: parentBin } } },
    { label: 'a bare .exe that only the server folder itself holds, on no PATH entry', ext: '.ef', config: { command: 'here-exe', args: [script], env: { PATH: parentBin } } },
    { label: 'a bare .exe that the server folder itself and a PATH entry (the outer bin) both hold', ext: '.eg', config: { command: 'twin-exe', args: [script], env: { PATH: parentBin } } },
  ].map(control => ({ ...control, file: join(sub, `case${control.ext}`) }))
  for (const { file } of [...launches, ...controls]) writeFileSync(file, 'alpha beta alpha\n')
  const servers = {
    drive: { command: nodeBinPath(), args: [script], extensionToLanguage: { '.rs': 'rust', '.py': 'python' } },
    shimmed: { command: join(serverHome, 'stand-in.cmd'), extensionToLanguage: { '.zz': 'zz' } },
    ...Object.fromEntries([...launches, ...controls].map(({ ext, config }) => [`launch${ext}`, { ...config, workspaceFolder: sub, extensionToLanguage: { [ext]: ext.slice(1) } }])),
  }

  const dist = builtDist()
  const python = join(dirname(dist), 'vendor', 'python', 'python.exe')
  const ropePack = existsSync(join(dirname(dist), 'vendor', 'rope', 'wheels.json'))
  writeFileSync(join(shims, 'python.bat'), `@echo off\r\n"${python}" %*\r\n`)
  const installer = join(stage, 'Microsoft.DesktopAppInstaller', 'AppInstallerPythonRedirector.exe')
  const aliases = join(stage, 'installer aliases')
  mkdirSync(dirname(installer), { recursive: true })
  mkdirSync(aliases)
  writeFileSync(installer, '')
  executionAlias(join(aliases, 'python3.exe'), installer)
  executionAlias(join(aliases, 'python.exe'), installer)
  const census = spawnCensus(stage)
  const pythonNames = ['python.exe', 'python3.exe', 'py.exe', 'python.bat', 'python3.bat', 'python.cmd', 'python3.cmd']
  const hostDirs = (process.env.PATH ?? '').split(';').filter(dir => dir !== '' && !/[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir) && !pythonNames.some(name => existsSync(join(dir, name))))

  const plan = (said: string | undefined): string => /plan: "(lsp-[0-9a-f]+)"/.exec(said ?? '')?.[1] ?? 'no plan printed'
  const rename = (filePath: string, line: number, character: number, newName: string, applied?: string): ToolCall => ({ name: 'LspRename', input: { filePath, line, character, newName, ...(applied ? { apply: true, plan: applied } : {}) } })
  const extract = (applied?: string): ToolCall => ({ name: 'LspCodeAction', input: { filePath: lib, refactor: 'extractVariable', line: 6, character: 13, endCharacter: 18, newName: 'amount', ...(applied ? { apply: true, plan: applied } : {}) } })
  const symbols = (filePath: string): ToolCall => ({ name: 'LspRead', input: { operation: 'documentSymbol', filePath } })
  const read = (file_path: string): ToolCall => ({ name: 'Read', input: { file_path } })
  const edit = (file_path: string, old_string: string, new_string: string): ToolCall => ({ name: 'Edit', input: { file_path, old_string, new_string } })
  const verdicts = await toolVerdicts([
    { calls: [{ name: 'ToolSearch', input: { query: 'select:LspRename,LspCodeAction,LspRead' } }] },
    { calls: [rename(notes, 1, 1, 'gamma')] },
    { calls: earlier => [rename(notes, 1, 1, 'gamma', plan(earlier[1]?.[0]?.said))] },
    { calls: [rename(lib, 1, 8, 'add_one')] },
    { calls: earlier => [rename(lib, 1, 8, 'add_one', plan(earlier[3]?.[0]?.said))] },
    { calls: [extract()] },
    { calls: earlier => [extract(plan(earlier[5]?.[0]?.said))] },
    { calls: [{ name: 'LspCodeAction', input: { filePath: single, refactor: 'extractVariable', line: 2, character: 12, endCharacter: 17, newName: 'doubled' } }] },
    ...[...launches, ...controls].map(({ file }) => ({ calls: [rename(file, 1, 1, 'gamma')] })),
    { calls: [symbols(lower(twice))] },
    { calls: [read(upper(twice))] },
    { calls: [edit(upper(twice), 'two', 'three')] },
    { calls: [read(lower(again))] },
    { calls: [edit(lower(again), 'green', 'blue')] },
    { calls: [symbols(upper(again))] },
    { calls: [read(upper(again))] },
    { calls: [edit(upper(again), 'blue', 'gray')] },
  ], { cwd: project, argv: ['--sovereign'], env: { PATH: [shims, aliases, dirname(nodeBinPath()), ...hostDirs].join(';'), ComSpec: process.env.ComSpec, NODE_OPTIONS: census.nodeOptions, MERCURY_LSP_SERVERS: JSON.stringify(servers) } })
  const said = (round: number): string => verdicts[round]?.[0]?.said ?? 'no answer'
  const documentRounds = 8 + launches.length + controls.length
  type Event = { m: string; uri: string; v?: number; home: string }
  const events = (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter(Boolean).map(line => JSON.parse(line) as Event)
  const sameFile = (uri: string, file: string): boolean => {
    try {
      return fileURLToPath(uri).toLowerCase() === file.toLowerCase()
    } catch {
      return false
    }
  }

  check('a language server behind a .cmd in a folder with spaces starts, and its rename previews with a plan', said(1).includes('notes.zz') && /plan: "lsp-/.test(said(1)), said(1).slice(0, 400), LAUNCH)
  check('the rename through that server applies with the plan it printed', readFileSync(notes, 'utf8') === 'gamma beta gamma\n', `${said(2).slice(0, 300)} | notes.zz reads ${JSON.stringify(readFileSync(notes, 'utf8'))}`, LAUNCH)
  const startedFrom = (file: string): string | undefined => {
    const home = events.find(event => event.m === 'textDocument/didOpen' && sameFile(event.uri, file))?.home
    return home === undefined ? undefined : resolve(home)
  }
  launches.forEach(({ label, file, ext }, at) => {
    const answer = said(8 + at)
    const home = startedFrom(file)
    check(`${label}: the program in the server folder's bin starts, and its rename previews with a plan`, answer.includes(`case${ext}`) && /plan: "lsp-/.test(answer) && home?.toLowerCase() === childBin.toLowerCase(), `${answer.slice(0, 300)} | started from ${home ?? 'no server opened the file'}`, LAUNCH)
  })
  const named = new Map([[sub, 'the server folder itself'], [parentBin, 'the outer bin on PATH'], [childBin, "the server folder's bin"]].map(([folder, name]) => [folder!.toLowerCase(), name!]))
  controls.forEach(({ label, file }, at) => {
    const home = startedFrom(file)
    console.log(`[INFO] ${label}: ${home === undefined ? `nothing started — ${said(8 + launches.length + at).split('\n')[0]!.slice(0, 200)}` : `started from ${named.get(home.toLowerCase()) ?? home}`}`)
  })
  check('edits a server names under two spellings of one spaced, accented, bracketed path (c%3A/ fully encoded and c:/) preview as one file', /across 1 file:/.test(said(3)) && /plan: "lsp-/.test(said(3)), said(3).slice(0, 400), IDENTITY)
  check('that rename applies both edits with its plan', readFileSync(lib, 'utf8').split('add_one').length === 3 && !readFileSync(lib, 'utf8').includes('plus'), `${said(4).slice(0, 300)} | lib.rs reads ${JSON.stringify(readFileSync(lib, 'utf8'))}`, IDENTITY)
  check('a named extraction answered with a lower-case drive URI previews instead of refusing the file as another one', said(5).includes('amount') && !said(5).includes('must affect only the source file'), said(5).slice(0, 400), IDENTITY)
  check('the named extraction applies with its plan', readFileSync(lib, 'utf8').includes('    let amount = a + 3;\n    add_one(amount)\n'), `${said(6).slice(0, 300)} | lib.rs reads ${JSON.stringify(readFileSync(lib, 'utf8'))}`, IDENTITY)
  const spellings = [...new Set(events.filter(event => event.m === 'textDocument/didOpen' && event.uri.endsWith('/lib.rs')).map(event => event.uri))]
  check(`the server is told about lib.rs under one URI, with the upper-case drive ${drive}: Mercury spells`, spellings.length === 1 && spellings[0]!.startsWith(`file:///${drive}:/`), spellings.join(' , ') || 'lib.rs was never opened', IDENTITY)
  const lifeOf = (file: string): Event[] => events.filter(event => (event.m === 'textDocument/didOpen' || event.m === 'textDocument/didChange') && sameFile(event.uri, file))
  const story = (file: string): string => lifeOf(file).map(event => `${event.m.slice('textDocument/'.length)} v${event.v} ${event.uri.slice(0, 11)}`).join(', ') || 'never opened'
  const oneDocument = (file: string): boolean => {
    const life = lifeOf(file)
    return life.filter(event => event.m === 'textDocument/didOpen').length === 1 && life.every((event, at) => at === 0 || (event.v ?? 0) > (life[at - 1]!.v ?? 0))
  }
  check(`a file read through LspRead on ${drive.toLowerCase()}:\\ and then edited through ${drive}:\\ is opened once and its versions rise`, oneDocument(twice) && readFileSync(twice, 'utf8') === 'one three\n', `${story(twice)} | ${said(documentRounds + 2).slice(0, 200)}`, DOCUMENT)
  check(`a file edited through ${drive.toLowerCase()}:\\, read through LspRead on ${drive}:\\ and edited through ${drive}:\\ is opened once and its versions rise`, oneDocument(again) && readFileSync(again, 'utf8') === 'red gray\n', `${story(again)} | ${said(documentRounds + 7).slice(0, 200)}`, DOCUMENT)

  if (ropePack) {
    noteProofSkip(PROOF, 'this build carries the Rope pack, which runs the Python Mercury ships without choosing a Python')
  } else {
    const ran = python.replaceAll('\\', '/')
    check('a Python reached through a .bat on PATH is the one Rope runs: the refusal names it as the Python Mercury ran for this project', said(7).includes(ran) && said(7).includes('the Python Mercury ran for this project'), said(7).slice(0, 400), PYTHON)
    const probes = census.spawned().filter(call => call.args.some(arg => arg.includes('sys.prefix')))
    const bare = probes.filter(call => /^python3?(\.exe)?$/i.test(call.file) || call.file.toLowerCase().startsWith(aliases.toLowerCase()))
    const viaShim = probes.filter(call => /(^|[\\/])cmd(\.exe)?$/i.test(call.file) && call.args.some(arg => arg.toLowerCase().includes(join(shims, 'python.bat').toLowerCase())))
    check("with a python.bat first on PATH and python3 and python behind it as App Execution Aliases to the Store's Python installer, no alias is started and the python.bat is probed through cmd.exe", bare.length === 0 && viaShim.length > 0, `probes started ${probes.map(call => call.file).join(', ') || 'nothing'}`, PYTHON)
  }
} finally {
  removeScratch(scratch)
}

console.log(`${PROOF}: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
