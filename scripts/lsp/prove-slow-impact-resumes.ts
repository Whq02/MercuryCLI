#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { ruleRoot } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import type { HostedRunner } from '../lib/runnerHost.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'semanticReach in src/tools/lsp/workspace/semantic.ts reads an impact investigation as ordered chunks under one per-call budget and a 256-chunk cap, filters declarations for each request as it merges, and reads every pending dependent program of a symbol batch in one mercury/projectUses request; recall/keep in src/tools/lsp/workspace/evidence.ts reuse a chunk only when its source, the ecosystem files measuring walks (vendor and dist included, a folder that cannot be listed by its own stat), program inputs (ProjectUseReport.files from readProjectUses in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts), read decisions and server generation still match, admit holds the store to 512 chunks and 16 MB, and passOf pages chunks that cannot be kept'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'impact-resume-')))
const repo = join(scratch, 'repo')
const marks = join(scratch, 'marks')
const serverLog = join(scratch, 'stand-in.log')
const readerLog = join(scratch, 'readers.log')
const version = join(scratch, 'stand-in.version')
mkdirSync(marks, { recursive: true })
writeFileSync(serverLog, '')
writeFileSync(readerLog, '')
writeFileSync(version, 'v1')

const put = (path: string, text: string): string => {
  const file = join(repo, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
const tsconfig = (include: string[], extra: Record<string, unknown> = {}): string => JSON.stringify({ compilerOptions: { noLib: true, types: [], ...extra }, include })

const server = join(scratch, 'stand-in.cjs')
writeFileSync(server, [
  "const fs = require('fs')",
  "const path = require('path')",
  "const { fileURLToPath, pathToFileURL } = require('url')",
  'const [logPath, versionPath, marks] = process.argv.slice(2)',
  "const log = line => fs.appendFileSync(logPath, line + '\\n')",
  'const mark = name => path.join(marks, name)',
  "const named = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''",
  'const texts = new Map()',
  'let root = process.cwd()',
  'let buf = Buffer.alloc(0)',
  "const send = msg => { const body = Buffer.from(JSON.stringify(msg)); fs.writeSync(1, 'Content-Length: ' + body.length + '\\r\\n\\r\\n'); fs.writeSync(1, body) }",
  "const textOf = uri => texts.has(uri) ? texts.get(uri) : fs.readFileSync(fileURLToPath(uri), 'utf8')",
  "const listed = dir => { try { const hidden = named(mark('blocked-listing')); if (hidden && path.relative(hidden, dir) === '') return []; return fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] } }",
  "const sources = dir => listed(dir).flatMap(entry => entry.isDirectory() ? (entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sources(path.join(dir, entry.name))) : entry.name.endsWith('.py') ? [path.join(dir, entry.name)] : [])",
  "const symbols = uri => textOf(uri).split('\\n').flatMap((line, at) => { const hit = /^def (\\w+)\\(/.exec(line); const bound = /^(\\w+) = [A-Za-z_]\\w*$/.exec(line); return hit ? [{ name: hit[1], kind: 12, range: { start: { line: at, character: 0 }, end: { line: at, character: line.length } }, selectionRange: { start: { line: at, character: 4 }, end: { line: at, character: 4 + hit[1].length } } }] : bound ? [{ name: bound[1], kind: 13, range: { start: { line: at, character: 0 }, end: { line: at, character: line.length } }, selectionRange: { start: { line: at, character: 0 }, end: { line: at, character: bound[1].length } } }] : [] })",
  "const wordAt = (uri, at) => { const line = textOf(uri).split('\\n')[at.line] || ''; for (const hit of line.matchAll(/\\w+/g)) if (hit.index <= at.character && at.character <= hit.index + hit[0].length) return hit[0]; return '' }",
  "const uses = name => sources(root).flatMap(file => fs.readFileSync(file, 'utf8').split('\\n').flatMap((line, at) => line.startsWith('def ' + name + '(') ? [] : [...line.matchAll(new RegExp('\\\\b' + name + '\\\\b', 'g'))].map(hit => ({ uri: pathToFileURL(file).href, range: { start: { line: at, character: hit.index }, end: { line: at, character: hit.index + name.length } } }))))",
  "setInterval(() => { if (fs.existsSync(mark('stop'))) { fs.rmSync(mark('stop')); log('stopping'); process.exit(0) } }, 50)",
  'async function references(params) {',
  '  const name = wordAt(params.textDocument.uri, params.position)',
  "  log('references ' + path.basename(fileURLToPath(params.textDocument.uri)) + ' ' + name)",
  "  if (fs.existsSync(mark('touch'))) { const edit = JSON.parse(fs.readFileSync(mark('touch'), 'utf8')); fs.rmSync(mark('touch')); fs.appendFileSync(edit.file, edit.text); log('touched ' + path.basename(edit.file)) }",
  "  if (named(mark('hold')) === name) { log('held ' + name); while (fs.existsSync(mark('hold'))) await new Promise(done => setTimeout(done, 50)) }",
  "  if (named(mark('slow')) === name) { fs.rmSync(mark('slow')); log('slow ' + name); await new Promise(done => setTimeout(done, 25000)) }",
  "  if (/^b\\d$/.test(name) && fs.existsSync(mark('big'))) { const big = JSON.parse(fs.readFileSync(mark('big'), 'utf8')); return Array.from({ length: big.count }, (_, line) => ({ uri: big.uri, range: { start: { line, character: 0 }, end: { line, character: 2 } } })) }",
  '  return uses(name)',
  '}',
  'async function answer(msg) {',
  "  if (msg.method === 'initialize') { const seen = msg.params.workspaceFolders?.[0]?.uri ?? msg.params.rootUri; if (seen) root = fileURLToPath(seen); const at = named(versionPath); log('initialize ' + at); return { capabilities: { textDocumentSync: 1, documentSymbolProvider: true, referencesProvider: true }, serverInfo: { name: 'stand-in', version: at } } }",
  "  if (msg.method === 'textDocument/documentSymbol') { log('documentSymbol ' + path.basename(fileURLToPath(msg.params.textDocument.uri))); return symbols(msg.params.textDocument.uri) }",
  "  if (msg.method === 'textDocument/references') return references(msg.params)",
  '  return null',
  '}',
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
  "    Promise.resolve(answer(msg)).then(result => send({ jsonrpc: '2.0', id: msg.id, result }), error => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(error) } }))",
  '  }',
  '})',
  '',
].join('\n'))

const edit = join(marks, 'edit')
const realTypescript = require.resolve('typescript')
put('node_modules/typescript/package.json', JSON.stringify({ name: 'typescript', version: JSON.parse(readFileSync(join(dirname(realTypescript), '..', 'package.json'), 'utf8')).version, main: 'lib/typescript.js' }))
put('node_modules/typescript/lib/typescript.js', [
  "const fs = require('fs')",
  "const threads = require('worker_threads')",
  `const real = require(${JSON.stringify(realTypescript)})`,
  "if (!threads.isMainThread && process.argv.includes('--project-uses') && threads.workerData) {",
  `  fs.appendFileSync(${JSON.stringify(readerLog)}, JSON.stringify({ config: threads.workerData.configs.join(','), positions: threads.workerData.positions.length }) + '\\n')`,
  `  if (fs.existsSync(${JSON.stringify(edit)})) {`,
  `    const change = JSON.parse(fs.readFileSync(${JSON.stringify(edit)}, 'utf8'))`,
  `    fs.rmSync(${JSON.stringify(edit)})`,
  '    const read = fs.readFileSync',
  '    let done = false',
  '    fs.readFileSync = function (file, ...rest) {',
  '      const text = read.call(fs, file, ...rest)',
  '      if (!done && String(file) === change.file) {',
  '        done = true',
  '        fs.writeFileSync(change.file, change.text)',
  `        fs.appendFileSync(${JSON.stringify(readerLog)}, JSON.stringify({ edited: change.file }) + '\\n')`,
  '      }',
  '      return text',
  '    }',
  "    require('module').syncBuiltinESMExports()",
  '  }',
  '}',
  'module.exports = real',
  '',
].join('\n'))

put('package.json', JSON.stringify({ name: 'shop', private: true, workspaces: ['packages/*'] }))
put('packages/api/package.json', JSON.stringify({ name: 'api' }))
put('packages/api/tsconfig.json', tsconfig(['src']))
const price = put('packages/api/src/price.ts', Array.from({ length: 8 }, (_, i) => `export function f${i + 1}(value: number) { return value + ${i + 1} }\n`).join(''))
put('packages/store/package.json', JSON.stringify({ name: 'store', dependencies: { api: 'workspace:*' } }))
const storeConfig = put('packages/store/tsconfig.json', tsconfig(['src', '../api/src']))
put('packages/store/src/cart.ts', 'import { f1, f2 } from "../../api/src/price"\nexport function total() { return f1(1) + f2(2) }\n')
const viewManifest = put('packages/view/package.json', JSON.stringify({ name: 'view', dependencies: { api: 'workspace:*' } }))
put('packages/view/tsconfig.json', tsconfig(['src', '../api/src']))
const page = put('packages/view/src/page.ts', 'import { f3 } from "../../api/src/price"\nexport function show() { return f3(3) }\n')
const core = put('packages/core/src/core.ts', 'export function base(value: number) { return value }\n')
put('packages/core/package.json', JSON.stringify({ name: 'core' }))
put('packages/core/tsconfig.json', tsconfig(['src']))
for (let i = 1; i <= 9; i++) {
  put(`packages/u${i}/package.json`, JSON.stringify({ name: `u${i}`, dependencies: { core: 'workspace:*' } }))
  put(`packages/u${i}/tsconfig.json`, tsconfig(['src', '../core/src']))
  put(`packages/u${i}/src/use.ts`, `import { base } from "../../core/src/core"\nexport function run${i}() { return base(${i}) }\n`)
}
const pyproject = put('lib/pyproject.toml', '[project]\nname = "calc"\n')
const calc = put('lib/calc.py', 'def area(w, h):\n    return w * h\ndef perimeter(w, h):\n    return 2 * (w + h)\ndef volume(w, h, d):\n    return w * h * d\n')
const useCalc = put('lib/use_calc.py', 'from calc import area\nprint(area(2, 3))\n')
put('many/pyproject.toml', '[project]\nname = "many"\n')
const names = Array.from({ length: 30 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`)
const many = put('many/many.py', names.map(name => `def ${name}(x):\n    return x\n`).join(''))
put('many/use_many.py', 'from many import m01, m30\nm01(1)\nm30(2)\n')
put('slow/pyproject.toml', '[project]\nname = "slow"\n')
const slow = put('slow/slow.py', 'def s1(x):\n    return x\ndef s2(x):\n    return s1(x)\ndef s3(x):\n    return s2(x)\n')
const filler = (dir: string, count: number): string[] => Array.from({ length: count }, (_, i) => put(`${dir}/e${String(i + 1).padStart(3, '0')}.py`, 'VALUE = 1\n'))
put('caps/pyproject.toml', '[project]\nname = "caps"\n')
const sized = Array.from({ length: 8 }, (_, k) => put(`caps/d${k + 1}.py`, Array.from({ length: 24 }, (_, i) => `def d${k + 1}_${i + 1}(x):\n    return x\n`).join('')))
const capped = [...filler('caps', 200), ...sized]
put('more/pyproject.toml', '[project]\nname = "more"\n')
const more = filler('more', 260)
const vendorUse = put('vendor/pkg/vuse.py', 'from calc import area\narea(1, 1)\n')
put('c/pyproject.toml', '[project]\nname = "c"\n')
const cpy = put('c/c.py', 'def area2(w, h):\n    return w * h\narea2 = area2\nprint(area2(1, 2))\n')
put('packages/multi/package.json', JSON.stringify({ name: 'multi' }))
put('packages/multi/tsconfig.json', tsconfig(['src']))
const multi = put('packages/multi/src/multi.ts', 'export function f1(value: number) { return value + 1 }\nconst f2 = f1\nexport default f2\nexport { f1 as alias }\nexport const f3 = f1(2)\n')
const locked = dirname(put('locked/hidden.py', 'from many import m01\nm01(5)\n'))
const secret = dirname(put('secret/s.py', 'from many import m02\nm02(6)\n'))
put('big/pyproject.toml', '[project]\nname = "big"\n')
const big = put('big/big.py', 'def b1(x):\n    return x\ndef b2(x):\n    return x\ndef b3(x):\n    return x\n')
const bigUse = put('big/use_big.py', 'VALUE = 1\n')
const wideNames = names.map(name => name.replace('m', 'wide'))
const wide = put('many/wide.py', wideNames.map(name => 'def ' + name + '(x):\n    return x\n').join(''))
const wideCalls = put('many/use_wide.py', wideNames.map(name => (name + '(1)\n').repeat(9)).join(''))

const blockedListing = join(marks, 'blocked-listing')
const simulateListing = process.platform === 'win32' || process.getuid?.() === 0
const listingLoader = join(scratch, 'listing.mjs')
if (simulateListing) writeFileSync(listingLoader, [
  "import { existsSync } from 'node:fs'",
  "import fs from 'node:fs/promises'",
  "import { syncBuiltinESMExports } from 'node:module'",
  "import { relative } from 'node:path'",
  `const locked = ${JSON.stringify(locked)}`,
  `const blocked = ${JSON.stringify(blockedListing)}`,
  "const shut = path => typeof path === 'string' && relative(locked, path) === '' && existsSync(blocked)",
  "const refused = what => Object.assign(new Error('cannot ' + what + ' fixture directory'), { code: 'EACCES' })",
  'const list = fs.readdir',
  'const enter = fs.access',
  'fs.readdir = async (dir, ...args) => {',
  "  if (shut(dir)) throw refused('list')",
  '  return list(dir, ...args)',
  '}',
  'fs.access = async (path, mode, ...args) => {',
  "  if (mode && shut(path)) throw refused('enter')",
  '  return enter(path, mode, ...args)',
  '}',
  'syncBuiltinESMExports()',
].join('\n'))
const blockListing = (blocked: boolean): void => {
  if (!simulateListing) chmodSync(locked, blocked ? 0o000 : 0o755)
  else if (blocked) writeFileSync(blockedListing, locked)
  else rmSync(blockedListing, { force: true })
}

const env = {
  MERCURY_LSP_SERVERS: JSON.stringify({ 'stand-in': { command: 'node', args: [server, serverLog, version, marks], extensionToLanguage: { '.py': 'python' } } }),
  MERCURY_LSP_PYTHON: '0',
  MERCURY_LSP_WEB: '0',
  MERCURY_LSP_CPP: '0',
}

let failures = 0
function check(label: string, ok: boolean, detail?: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 2400)} — ${FIX}`}`)
}

type Answer = { said: string; refused: boolean; ms: number }
type Target = string[] | { paths: string[]; limit: number } | { filePath: string; line: number; character: number }
type Ask = (target: Target, during?: (runner: HostedRunner) => Promise<void>) => Promise<Answer>
type Tools = { id: string; name: string; input: Record<string, unknown> }[]
const ROUNDS = 64

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(block => String((block as { text?: unknown }).text ?? '')).join('') : ''
}

async function session<T>(use: (ask: Ask) => Promise<T>, world = builtWorld(), extra: Record<string, string> = {}): Promise<T> {
  const scripted = Array.from({ length: ROUNDS }, (_, r) => ({
    call: { kind: 'stream', blocks: [], gapMs: 0, tools: [] as Tools, whenSaid: `Impact round ${r}.` },
    done: { kind: 'text', text: `Impact round ${r} is done.`, whenBody: `toolu_impact_r${r}_c0` },
  }) satisfies { call: ScriptedTurn; done: ScriptedTurn })
  return withFixtureRunner([...scripted.flatMap(turn => [turn.call, turn.done]), handoffTurn()], async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'deny' }))
    let round = 0
    const run = async (tool: { name: string; input: Record<string, unknown> }, during?: (runner: HostedRunner) => Promise<void>): Promise<Answer> => {
      const r = round++
      const id = `toolu_impact_r${r}_c0`
      scripted[r]!.call.tools.push({ id, ...tool })
      const started = Date.now()
      await runner.prompt(`Impact round ${r}.`)
      if (during) {
        await during(runner)
        scripted[r]!.done.whenBody = `${id} interrupted`
      }
      await runner.waitFor(`round ${r} ends`, row => row.type === 'outcome' && row.turn === r + 1, 180_000)
      const ms = Date.now() - started
      for (const request of api.messageRequests()) {
        for (const message of (request.body as { messages?: { content?: unknown }[] } | null)?.messages ?? []) {
          if (!Array.isArray(message.content)) continue
          for (const block of message.content as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
            if (block.type === 'tool_result' && block.tool_use_id === id) return { said: textOf(block.content), refused: block.is_error === true, ms }
          }
        }
      }
      return { said: '', refused: false, ms }
    }
    await run({ name: 'ToolSearch', input: { query: 'select:LspRead' } })
    return use((target, during) => run({ name: 'LspRead', input: { operation: 'impact', ...(Array.isArray(target) ? { paths: target } : target) } }, during))
  }, { world, cwd: repo, env: { ...env, ...extra } })
}

const linesOf = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter(Boolean)
const watch = (file: string): (() => string[]) => {
  const from = linesOf(file).length
  return () => linesOf(file).slice(from)
}
const evidence = (said: string) => {
  const line = said.split('\n').find(row => row.startsWith('Evidence: ')) ?? ''
  const count = (words: string): number => Number(new RegExp(`(\\d+) ${words}`).exec(line)?.[1] ?? 0)
  return { line, total: count('chunk\\(s\\):'), reused: count('reused'), read: count('read now'), left: count('left for a repeat'), earlier: count('shown by an earlier call'), capped: count('past the cap') }
}
const body = (said: string): string => said.split('\n').filter(row => !row.startsWith('Evidence: ')).join('\n')
const quiet = (): void => Bun.sleepSync(2_200)
const asked = (rows: string[], kind: string): string[] => rows.filter(row => row.startsWith(`${kind} `)).map(row => row.slice(kind.length + 1))
const readers = (rows: string[]): string[][] => rows.map(row => JSON.parse(row) as { config?: string }).flatMap(row => row.config ? [row.config.split(',').map(path => path.slice(repo.length + 1).replaceAll('\\', '/'))] : [])
const settle = async (what: () => boolean, ms: number): Promise<boolean> => {
  for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(50)) if (what()) return true
  return what()
}
const show = (label: string, said: string): void => console.log(`--- ${label}\n${said.split('\n').filter(row => !/: no declaration positions returned$/.test(row)).join('\n')}\n---`)

try {
  const pair = [calc, price]
  const world = builtWorld()
  const settings = join(world.home, '.mercury', 'settings.json')
  const resumed = await session(async ask => {
    quiet()
    let server = watch(serverLog)
    let programs = watch(readerLog)
    const cold = await ask(pair)
    const coldServer = server()
    const coldPrograms = readers(programs())
    show('cold investigation of lib/calc.py and packages/api/src/price.ts', cold.said)
    check('a cold investigation reads every chunk once and names them', !cold.refused && evidence(cold.said).total === 15 && evidence(cold.said).read === 15 && evidence(cold.said).reused === 0 && !/not read yet|past the/.test(cold.said) && cold.said.includes('caller total — packages/store/src/cart.ts:2:') && cold.said.includes('caller show — packages/view/src/page.ts:2:') && cold.said.includes('lib/use_calc.py:2:7'), cold.said)
    check('the cold read asks the Python server for its symbols, then each reference in declaration order, and reads both dependent programs in one reader process', asked(coldServer, 'documentSymbol').join() === 'calc.py' && asked(coldServer, 'references').join() === 'calc.py area,calc.py perimeter,calc.py volume' && coldPrograms.length === 1 && coldPrograms.flat().sort().join() === 'packages/store/tsconfig.json,packages/view/tsconfig.json', `${coldServer.join('\n')}\n${coldPrograms.join('\n')}`)

    server = watch(serverLog)
    programs = watch(readerLog)
    const warm = await ask(pair)
    check('a warm repeat reuses every chunk, sends no request, starts no program read and gives the same answer', evidence(warm.said).reused === 15 && evidence(warm.said).read === 0 && body(warm.said) === body(cold.said) && server().length === 0 && readers(programs()).length === 0, `${warm.said}\n${server().join('\n')}`)

    const recheck = async (label: string, change: () => void, expect: { reused: number; read: number; asked: string[]; programs: string[]; holds?: (said: string) => boolean }): Promise<Answer & { rows: string[] }> => {
      change()
      quiet()
      server = watch(serverLog)
      programs = watch(readerLog)
      const answer = await ask(pair)
      const rows = server()
      const read = readers(programs())
      const seen = evidence(answer.said)
      const requests = rows.filter(row => !/^(?:initialize|stopping) /.test(`${row} `)).map(row => row.split(' ').slice(0, 2).join(' '))
      check(label, !answer.refused && seen.reused === expect.reused && seen.read === expect.read && seen.left === 0 && requests.join() === expect.asked.join() && read.length === (expect.programs.length ? 1 : 0) && read.flat().sort().join() === expect.programs.join() && (expect.holds?.(answer.said) ?? true), `${seen.line}\n${rows.join('\n')}\n${read.join('\n')}\n${answer.said}`)
      return { ...answer, rows }
    }
    const calcRefs = ['references calc.py', 'references calc.py', 'references calc.py']
    await recheck('source: editing the investigated Python file reads its symbols and references again and reuses the eleven TypeScript chunks', () => writeFileSync(calc, readFileSync(calc, 'utf8').replace('return w * h\n', 'return h * w\n')), { reused: 11, read: 4, asked: ['documentSymbol calc.py', ...calcRefs], programs: [] })
    await recheck('import: a new import and call in one dependent package re-reads that program and the TypeScript references; the other program, the outline and the Python chunks are reused', () => writeFileSync(page, 'import { f3, f4 } from "../../api/src/price"\nexport function show() { return f3(3) + f4(4) }\n'), { reused: 6, read: 9, asked: [], programs: ['packages/view/tsconfig.json'], holds: said => said.split('\n').filter(row => row.includes('packages/view/src/page.ts:')).length === 4 })
    await recheck('config: a changed tsconfig re-reads only its own program and the TypeScript references', () => writeFileSync(storeConfig, tsconfig(['src', '../api/src'], { strict: true })), { reused: 6, read: 9, asked: [], programs: ['packages/store/tsconfig.json'] })
    await recheck('dependency manifest: a changed pyproject.toml re-reads the Python references and reuses its unchanged outline and every TypeScript chunk', () => writeFileSync(pyproject, '[project]\nname = "calc"\ndependencies = ["attrs"]\n'), { reused: 12, read: 3, asked: calcRefs, programs: [] })
    await recheck('dependency manifest: a changed package.json re-reads every dependent program and the TypeScript references, and reuses the Python chunks', () => writeFileSync(viewManifest, JSON.stringify({ name: 'view', dependencies: { api: 'workspace:*' }, devDependencies: { vitest: '1' } })), { reused: 5, read: 10, asked: [], programs: ['packages/store/tsconfig.json', 'packages/view/tsconfig.json'] })
    await recheck('changed during read: a Python file edited while the server reads references is in the answer of this call', () => {
      writeFileSync(useCalc, 'from calc import area\nprint(area(2, 3))\nprint(perimeter(1, 1))\n')
      writeFileSync(join(marks, 'touch'), JSON.stringify({ file: useCalc, text: 'print(volume(1, 2, 3))\n' }))
    }, { reused: 12, read: 3, asked: ['references calc.py', 'touched use_calc.py', 'references calc.py', 'references calc.py'], programs: [] })
    await recheck('changed during read: the next call reads that Python ecosystem again instead of trusting the read made while it changed', () => undefined, { reused: 12, read: 3, asked: calcRefs, programs: [], holds: said => said.includes('lib/use_calc.py:4:7') })
    await recheck('changed during read: a program file edited while its dependent program is read is shown from that read but not kept', () => {
      writeFileSync(page, 'import { f3, f6 } from "../../api/src/price"\nexport function show() { return f3(3) + f6(6) }\n')
      writeFileSync(edit, JSON.stringify({ file: page, text: 'import { f3, f5 } from "../../api/src/price"\nexport function show() { return f3(3) }\nexport function more() { return f5(5) }\n' }))
    }, { reused: 6, read: 9, asked: [], programs: ['packages/view/tsconfig.json'], holds: said => !said.includes('caller more') })
    await recheck('changed during read: the next call reads that program again and finds the edited use instead of reusing the read made while the file changed', () => undefined, { reused: 6, read: 9, asked: [], programs: ['packages/view/tsconfig.json'], holds: said => said.includes('caller more — packages/view/src/page.ts:3:') })
    await recheck('vendor: a moved line in a vendored Python file re-reads the Python references and shows the uses where they now are', () => writeFileSync(vendorUse, '\nfrom calc import area\narea(1, 1)\n'), { reused: 12, read: 3, asked: calcRefs, programs: [], holds: said => said.includes('vendor/pkg/vuse.py:2:18') && said.includes('vendor/pkg/vuse.py:3:1') && !said.includes('vendor/pkg/vuse.py:1:18') })
    await recheck('vendor: a removed vendored Python file re-reads the Python references and its uses are gone', () => rmSync(vendorUse), { reused: 12, read: 3, asked: calcRefs, programs: [], holds: said => !said.includes('vendor/pkg/vuse.py') })
    await recheck('vendor: a new vendored Python file re-reads the Python references and shows its use', () => put('vendor/pkg/fresh.py', 'from calc import area\n\n\narea(7, 7)\n'), { reused: 12, read: 3, asked: calcRefs, programs: [], holds: said => said.includes('vendor/pkg/fresh.py:4:1') })
    await recheck('vendor: a new TypeScript caller in a vendor folder re-reads the TypeScript references and both programs, in one reader, and shows the caller', () => put('packages/api/src/vendor/legacy.ts', 'import { f1 } from "../price"\nexport function legacy() { return f1(9) }\n'), { reused: 5, read: 10, asked: [], programs: ['packages/store/tsconfig.json', 'packages/view/tsconfig.json'], holds: said => said.includes('caller legacy — packages/api/src/vendor/legacy.ts:2:') })
    const restarted = await recheck('toolchain: a restarted Python server at a new version reads its chunks again and the TypeScript chunks are reused', () => {
      writeFileSync(version, 'v2')
      writeFileSync(join(marks, 'stop'), '')
    }, { reused: 11, read: 4, asked: ['documentSymbol calc.py', ...calcRefs], programs: [] })
    const whole = linesOf(serverLog)
    const start = whole.lastIndexOf('initialize v2')
    check('toolchain: the server stopped, started again at v2, and only then was asked for symbols and references', whole[start - 1] === 'stopping' && restarted.rows.join() === ['initialize v2', 'documentSymbol calc.py', 'references calc.py area', 'references calc.py perimeter', 'references calc.py volume'].join(), restarted.rows.join('\n'))
    writeFileSync(settings, JSON.stringify({ guardrails: { deny: [`Read(${ruleRoot(page)})`] } }))
    await Bun.sleep(2_500)
    const denied = await recheck('scope: a read deny on a cited file re-reads only the program that cited it and never shows or reuses its locations', () => undefined, { reused: 14, read: 1, asked: [], programs: ['packages/view/tsconfig.json'], holds: said => !said.includes('packages/view/src/page.ts:') && /\d+ locations outside the readable workspace omitted/.test(said) })
    await recheck('scope: a repeat under the deny reads that program again rather than reuse evidence that withheld a path', () => undefined, { reused: 14, read: 1, asked: [], programs: ['packages/view/tsconfig.json'], holds: said => body(said) === body(denied.said) })

    writeFileSync(join(marks, 'hold'), 'm05')
    server = watch(serverLog)
    let held = false
    const cut = await ask([many], async runner => {
      held = await settle(() => server().includes('held m05'), 60_000)
      await runner.request('turn/interrupt', {}, 10_000)
      rmSync(join(marks, 'hold'), { force: true })
    })
    const beforeCut = server()
    check('abort: the investigation was interrupted while the server held the fifth reference', held && asked(beforeCut, 'documentSymbol').join() === 'many.py' && asked(beforeCut, 'references').join() === names.slice(0, 5).map(name => `many.py ${name}`).join(), `${beforeCut.join('\n')}\n${cut.said}`)
    quiet()
    server = watch(serverLog)
    const first = await ask([many])
    const firstServer = server()
    check('abort: the repeat reuses the outline and the four symbols read before the interrupt and resumes at the cut symbol, in order', asked(firstServer, 'documentSymbol').length === 0 && asked(firstServer, 'references').join() === names.slice(4, 28).map(name => `many.py ${name}`).join() && evidence(first.said).reused === 5 && evidence(first.said).read === 24 && evidence(first.said).left === 2, `${firstServer.join('\n')}\n${first.said}`)
    check('per-call bound: 24 symbols are read and the rest is left for a repeat, said as progress a repeat makes', first.said.startsWith('Partial: ') && first.said.includes('2 chunk(s) not read yet: one call reads up to 24 symbols and 8 dependent programs in 20 s; repeat this request in this session to continue') && !first.said.includes('past the'), first.said)
    server = watch(serverLog)
    const second = await ask([many])
    const secondServer = server()
    check('per-call bound: the repeat reads the last two symbols in order and nothing else', asked(secondServer, 'references').join() === names.slice(28).map(name => `many.py ${name}`).join() && asked(secondServer, 'documentSymbol').length === 0 && evidence(second.said).reused === 29 && evidence(second.said).read === 2 && evidence(second.said).left === 0 && !second.said.includes('not read yet'), `${secondServer.join('\n')}\n${second.said}`)
    show('many.py after the interrupt and two repeats', second.said)

    programs = watch(readerLog)
    const coreFirst = await ask([core])
    const coreRead = readers(programs())
    check('program bound: one reader process reads eight dependent programs in order and the ninth is left for a repeat', coreRead.length === 1 && coreRead.flat().join() === Array.from({ length: 8 }, (_, i) => `packages/u${i + 1}/tsconfig.json`).join() && evidence(coreFirst.said).read === 10 && evidence(coreFirst.said).left === 1 && coreFirst.said.includes('u9 (packages/u9/tsconfig.json): not read yet: repeat this request in this session to continue'), `${coreRead.join('\n')}\n${coreFirst.said}`)
    programs = watch(readerLog)
    const coreSecond = await ask([core])
    check('program bound: the repeat reads only the ninth program and every caller is found', readers(programs()).flat().join() === 'packages/u9/tsconfig.json' && evidence(coreSecond.said).reused === 10 && evidence(coreSecond.said).read === 1 && Array.from({ length: 9 }, (_, i) => `caller run${i + 1} — packages/u${i + 1}/src/use.ts:2:`).every(row => coreSecond.said.includes(row)) && !coreSecond.said.includes('not read yet'), coreSecond.said)

    writeFileSync(join(marks, 'slow'), 's2')
    quiet()
    server = watch(serverLog)
    const timed = await ask([slow])
    check('time bound: the symbol still reading at 20 s is cut and left for a repeat with the one after it, while the symbol read before the cut is answered', timed.ms >= 19_000 && evidence(timed.said).read === 2 && evidence(timed.said).left === 2 && timed.said.includes('repeat this request in this session to continue') && timed.said.includes('slow/slow.py:4:12') && !timed.said.includes('slow/slow.py:6:12'), `${timed.ms} ms\n${server().join('\n')}\n${timed.said}`)
    server = watch(serverLog)
    const untimed = await ask([slow])
    check('time bound: the repeat keeps the symbol read before the cut and resumes at the cut symbol', asked(server(), 'references').join() === 'slow.py s2,slow.py s3' && evidence(untimed.said).reused === 2 && evidence(untimed.said).read === 2 && untimed.said.includes('slow/slow.py:4:12') && untimed.said.includes('slow/slow.py:6:12'), `${server().join('\n')}\n${untimed.said}`)

    quiet()
    const capRuns: Answer[] = []
    const capServer = watch(serverLog)
    for (let i = 0; i < 3; i++) capRuns.push(await ask(capped))
    const capRows = capServer()
    const seen = capRuns.map(run => evidence(run.said))
    show('the first capped investigation', capRuns[0]!.said)
    check('hard cap: 256 chunks are planned; the 24 past the cap are named as never read, apart from the 29 left that a repeat reads', seen[0]!.total === 256 && seen[0]!.read === 227 && seen[0]!.left === 29 && seen[0]!.capped === 24 && capRuns[0]!.said.includes('24 chunk(s) past the 256-chunk cap are never read, not even on a repeat; ask about fewer files or one symbol') && capRuns[0]!.said.includes('29 chunk(s) not read yet'), `${seen[0]!.line}\n${capRuns[0]!.said.slice(0, 2000)}`)
    check('hard cap: repeats read the left chunks one call at a time while the capped count stays', seen[1]!.reused === 227 && seen[1]!.read === 24 && seen[1]!.left === 5 && seen[1]!.capped === 24 && seen[2]!.reused === 251 && seen[2]!.read === 5 && seen[2]!.left === 0 && seen[2]!.capped === 24 && !capRuns[2]!.said.includes('not read yet') && capRuns[2]!.said.includes('past the 256-chunk cap'), seen.map(row => row.line).join('\n'))
    check('hard cap: no request ever names a file past the cap', !capRows.some(row => /\bd[4-8](?:\.py|_\d)|\bd3_(?:[6-9]|1\d|2[0-4])\b/.test(row)) && asked(capRows, 'documentSymbol').length === 203 && asked(capRows, 'references').length === 53, `${asked(capRows, 'documentSymbol').length} outlines, ${asked(capRows, 'references').length} references`)

    const fillLog = watch(serverLog)
    const fillRows: string[] = []
    let filled = 0
    for (let pass = 0; pass < 4 && filled < 256; pass++) {
      const answer = await ask(more)
      const row = evidence(answer.said)
      fillRows.push(`${answer.ms} ms: ${row.line}`)
      const progress = row.total === 256 && row.capped === 4 && row.reused === filled && row.read > 0 && row.reused + row.read + row.left === 256
      if (!progress || (row.left > 0 && !answer.said.includes('repeat this request in this session to continue'))) {
        fillRows.push(answer.said.slice(0, 1200))
        break
      }
      filled += row.read
    }
    const filledNames = asked(fillLog(), 'documentSymbol')
    check('store bound: a second investigation reads and keeps all 256 outlines, resuming after a deadline without rereading completed outlines', filled === 256 && filledNames.length >= 256 && new Set(filledNames).size === 256 && !filledNames.some(name => !more.slice(0, 256).some(file => file.endsWith(name))), fillRows.join('\n'))
    server = watch(serverLog)
    const evicted = await ask([many])
    check('store bound: chunks pushed out of the 512-chunk store are read again, never trusted from memory', asked(server(), 'documentSymbol').join() === 'many.py' && asked(server(), 'references').length === 24 && evidence(evicted.said).reused === 0 && evidence(evicted.said).read === 25 && evidence(evicted.said).left === 6, `${server().join('\n')}\n${evicted.said}`)

    writeFileSync(many, readFileSync(many, 'utf8'))
    server = watch(serverLog)
    const edited = await ask([many])
    const editedServer = server()
    check('recent edit: a call made right after an edit waits for the file to settle, then reads and keeps 25 chunks and leaves six', edited.ms >= 2_000 && evidence(edited.said).read === 25 && evidence(edited.said).left === 6 && asked(editedServer, 'references').join() === names.slice(0, 24).map(name => `many.py ${name}`).join(), `${edited.ms} ms\n${evidence(edited.said).line}\n${editedServer.join('\n')}`)
    server = watch(serverLog)
    const afterEdit = await ask([many])
    const afterEditServer = server()
    check('recent edit: the immediate repeat reuses those 25 chunks and reads only the last six symbols', evidence(afterEdit.said).reused === 25 && evidence(afterEdit.said).read === 6 && evidence(afterEdit.said).left === 0 && asked(afterEditServer, 'references').join() === names.slice(24).map(name => `many.py ${name}`).join(), `${evidence(afterEdit.said).line}\n${afterEditServer.join('\n')}`)
    return second
  }, world)

  const fresh = await session(async ask => {
    quiet()
    await ask([many])
    return ask([many])
  })
  check('abort: the interrupted and resumed investigation ends with the same answer as an uninterrupted one', body(resumed.said) === body(fresh.said) && evidence(fresh.said).left === 0, `${resumed.said}\n=====\n${fresh.said}`)

  const points = [{ filePath: cpy, line: 1, character: 5 }, { filePath: multi, line: 1, character: 17 }]
  const ownDeclaration = ['c/c.py:3:1', 'packages/multi/src/multi.ts:4:16']
  const symbolFirst = await session(async ask => {
    quiet()
    const symbols: Answer[] = []
    for (const point of points) symbols.push(await ask(point))
    const wholes: Answer[] = []
    for (const point of points) wholes.push(await ask([point.filePath]))
    return { symbols, wholes }
  })
  const wholeFirst = await session(async ask => {
    quiet()
    const wholes: Answer[] = []
    for (const point of points) wholes.push(await ask([point.filePath]))
    const symbols: Answer[] = []
    for (const point of points) symbols.push(await ask(point))
    return { symbols, wholes }
  })
  for (const [index, language] of ['Python', 'TypeScript'].entries()) {
    const coldSymbol = symbolFirst.symbols[index]!.said
    const coldWhole = wholeFirst.wholes[index]!.said
    const wholeAfter = symbolFirst.wholes[index]!.said
    const symbolAfter = wholeFirst.symbols[index]!.said
    check(`declarations: in ${language}, the one-symbol answer shows a use at another declaration of its file that the whole-file answer leaves out`, coldSymbol.includes(ownDeclaration[index]!) && !coldWhole.includes(ownDeclaration[index]!), `${coldSymbol}\n=====\n${coldWhole}`)
    check(`declarations: in ${language}, the whole file asked after one of its symbols reuses that symbol and answers as a cold whole-file call`, evidence(wholeAfter).reused === 1 && body(wholeAfter) === body(coldWhole), `${wholeAfter}\n=====\n${coldWhole}`)
    check(`declarations: in ${language}, one symbol asked after its whole file reuses it and answers as a cold one-symbol call`, evidence(symbolAfter).reused === 1 && body(symbolAfter) === body(coldSymbol), `${symbolAfter}\n=====\n${coldSymbol}`)
  }

  const repeated = async (ask: Ask) => {
    const runs: Answer[] = []
    const rows: string[][] = []
    for (let i = 0; i < 3; i++) {
      const seen = watch(serverLog)
      runs.push(await ask([many]))
      rows.push(asked(seen(), 'references'))
    }
    return { runs, rows, seen: runs.map(run => evidence(run.said)) }
  }
  const refsOf = (from: number, to?: number): string => names.slice(from, to).map(name => `many.py ${name}`).join()
  blockListing(true)
  try {
    await session(async ask => {
      quiet()
      const { runs, rows, seen } = await repeated(ask)
      check('unlistable folder: with a folder that cannot be listed in the workspace the first call reads and keeps 25 chunks, leaves six and names the folder', seen[0]!.read === 25 && seen[0]!.left === 6 && runs[0]!.said.includes('could not list locked'), runs[0]!.said)
      check('unlistable folder: the repeat reuses them and reads only the last six symbols, and the next repeat reuses all 31', seen[1]!.reused === 25 && seen[1]!.read === 6 && seen[1]!.left === 0 && rows[1]!.join() === refsOf(24) && seen[2]!.reused === 31 && seen[2]!.read === 0, seen.map(row => row.line).join('\n'))
      blockListing(false)
      quiet()
      const reopened = await ask([many])
      check('unlistable folder: once it can be listed again the references are read again and the use inside it is shown', evidence(reopened.said).reused === 1 && evidence(reopened.said).read === 24 && reopened.said.includes('locked/hidden.py:2:1'), reopened.said)
    }, builtWorld(), simulateListing ? { NODE_OPTIONS: '--import=' + pathToFileURL(listingLoader).href } : {})
  } finally {
    blockListing(false)
  }

  const deniedWorld = builtWorld()
  writeFileSync(join(deniedWorld.home, '.mercury', 'settings.json'), JSON.stringify({ guardrails: { deny: [`Read(${ruleRoot(secret)}/**)`] } }))
  await session(async ask => {
    quiet()
    const { runs, rows, seen } = await repeated(ask)
    check('read-denied folder: the first call reads the outline and 24 symbols, cannot keep the references and leaves six', seen[0]!.reused === 0 && seen[0]!.read === 25 && seen[0]!.left === 6 && runs[0]!.said.includes('directory not readable: secret'), runs[0]!.said)
    check('read-denied folder: the repeat reads only the last six symbols, names the 24 the first call showed, and is done', rows[1]!.join() === refsOf(24) && seen[1]!.reused === 1 && seen[1]!.read === 6 && seen[1]!.earlier === 24 && seen[1]!.left === 0 && runs[1]!.said.includes('24 chunk(s) shown by an earlier call of this request were not read again') && !runs[1]!.said.includes('not read yet'), `${rows[1]!.join()}\n${runs[1]!.said}`)
    check('read-denied folder: the next repeat starts a new pass and reads the references again rather than trust evidence it cannot check', rows[2]!.join() === refsOf(0, 24) && seen[2]!.reused === 1 && seen[2]!.read === 24 && seen[2]!.left === 6 && seen[2]!.earlier === 0, seen[2]!.line)
    check('read-denied folder: no location inside it is shown, and the omission is said', runs.every(run => !run.said.includes('secret/')) && /\d+ locations outside the readable workspace omitted/.test(runs[0]!.said), runs[0]!.said)
    const pages = async (limit: number, interleaved: boolean): Promise<void> => {
      const locations: number[] = []
      const trail: string[] = []
      let more = true
      for (let at = 0; at < 5 && more; at++) {
        const calls = watch(serverLog)
        const { said } = await ask({ paths: [wide], limit })
        const rows = [...said.matchAll(/use_wide\.py:(\d+):1\b/g)].map(row => Number(row[1]))
        locations.push(...rows)
        const read = asked(calls(), 'references')
        trail.push(`${evidence(said).line} ${read[0]} .. ${read.at(-1)} (${rows.length} locations)`)
        if (at === 1 && !interleaved) check(`page of ${limit}: a repeat starts at the partly shown symbol and reaches the last one`, read[0] === 'wide.py ' + wideNames[Math.floor(limit / 9)] && read.at(-1) === 'wide.py wide30', trail.join('\n'))
        more = said.includes('repeat this request in this session to continue')
      }
      check(`page of ${limit}: all 270 ${interleaved ? 'interleaved' : 'consecutive'} uses are shown once before the last page stops offering a repeat`, !more && locations.length === 270 && locations.sort((a, b) => a - b).every((line, i) => line === i + 1), trail.join('\n'))
    }
    await pages(100, false)
    await pages(200, false)
    await ask([wide])
    writeFileSync(wideCalls, wideNames.map(name => name + '(1)\n').join('').repeat(9))
    await pages(100, true)
  }, deniedWorld)

  let count = 0
  for (let bytes = 0; bytes < 7 * 1024 * 1024; count++) bytes += JSON.stringify([bigUse, count, 0]).length + 1
  writeFileSync(join(marks, 'big'), JSON.stringify({ uri: pathToFileURL(bigUse).href, count }))
  await session(async ask => {
    quiet()
    const at = async (n: number) => {
      const seen = watch(serverLog)
      const answer = await ask({ filePath: big, line: 2 * n - 1, character: 5 })
      return { seen: evidence(answer.said), asked: asked(seen(), 'references') }
    }
    const trail = (rows: Awaited<ReturnType<typeof at>>[]): string => rows.map(row => `${row.seen.line} ${row.asked.join()}`).join('\n')
    const one = await at(1)
    const two = await at(2)
    const again = await at(1)
    check(`16 MB bound: two chunks of ${count} locations, about 7 MB each, are kept, and the first is reused without a request`, one.seen.read === 1 && two.seen.read === 1 && again.seen.reused === 1 && again.asked.length === 0, trail([one, two, again]))
    const three = await at(3)
    const kept = await at(1)
    const evicted = await at(2)
    check('16 MB bound: a third 7 MB chunk pushes out the least recently used one and keeps the one reused just before it', three.seen.read === 1 && kept.seen.reused === 1 && kept.asked.length === 0 && evicted.seen.read === 1 && evicted.asked.join() === 'big.py b2', trail([three, kept, evicted]))
    const unicode = put('big/' + '界'.repeat(76) + '.py', 'b1(1)\n'.repeat(70_000))
    writeFileSync(join(marks, 'big'), JSON.stringify({ uri: pathToFileURL(unicode).href, count: 70_000 }))
    const first = await ask({ filePath: big, line: 1, character: 5 })
    const calls = watch(serverLog)
    const againWide = await ask({ filePath: big, line: 1, character: 5 })
    check('16 MB in UTF-8: an oversize chunk with a Unicode path is read again and only its next locations are shown', first.said.includes('70000 location(s)') && first.said.includes('界.py:1:1') && evidence(againWide.said).read === 1 && asked(calls(), 'references').join() === 'big.py b1' && againWide.said.includes('界.py:101:1') && !againWide.said.includes('界.py:1:1'), evidence(first.said).line + '\n' + evidence(againWide.said).line)
  })
} finally {
  blockListing(false)
  removeScratch(scratch)
}
console.log(`impact resumes: ${failures} failed`)
process.exit(failures ? 1 : 0)
